//! Calls about one's account: signing in, the pass, devices, agents, pairing.
use super::*;

impl RooftopHttp {
    pub async fn get_account(&self, lang: &str) -> Result<AccountInfo> {
        let url = format!("{}/account", self.site_url);
        // Retry up to twice (with a brief yield) if a concurrent auth transition or cookie
        // rotation invalidated our in-flight snapshot (e.g. startup `get_pass` 401 clearing a dead
        // saved cookie, or sibling requests updating auxiliary cookies), so callers like
        // `bootstrap_account_session` still observe the authoritative state instead of dropping `auth_changed`.
        for attempt in 0..3 {
            if attempt > 0 {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            let (headers, epoch, rev) = self.account_headers_with_epoch(lang);
            let res = self
                .client
                .get(&url)
                .headers(headers)
                .send()
                .await
                .context("GET /account")?;
            let Some((expected_epoch, expected_rev)) =
                self.absorb_cookies(res.headers(), epoch, rev)
            else {
                if attempt < 2 {
                    continue;
                }
                return Err(anyhow!("auth_changed"));
            };
            let status = res.status();
            if !status.is_success() {
                return Err(anyhow!("account_http_{}", status.as_u16()));
            }
            let v: serde_json::Value = res.json().await.context("parse /account JSON")?;
            let info = parse_account_info(v);
            // Atomically verify epoch/rev AND clear any server-invalidated session under one lock.
            let mut st = self.cookie_state.lock();
            if st.auth_epoch != expected_epoch {
                drop(st);
                if attempt < 2 {
                    continue;
                }
                return Err(anyhow!("auth_changed"));
            }
            if !info.signed_in && st.header.is_some() {
                if st.cookie_rev != expected_rev {
                    drop(st);
                    if attempt < 2 {
                        continue;
                    }
                    return Err(anyhow!("auth_changed"));
                }
                st.header = None;
                st.cookie_rev = st.cookie_rev.saturating_add(1);
                st.name_revs.clear();
                st.auth_epoch = st.auth_epoch.wrapping_add(1);
                self.cookie_dirty.store(true, Ordering::Relaxed);
                self.pass_cache.lock().clear();
            }
            drop(st);
            return Ok(info);
        }
        Err(anyhow!("auth_changed"))
    }

    pub async fn send_otp(&self, email: &str, lang: &str) -> Result<u64> {
        let url = format!("{}/account/auth/email-otp/send-verification-otp", self.site_url);
        let (headers, epoch, rev) = self.account_headers_with_epoch(lang);
        let res = self
            .client
            .post(&url)
            .headers(headers)
            .json(&serde_json::json!({ "email": email.trim(), "type": "sign-in" }))
            .send()
            .await
            .context("POST send-verification-otp")?;
        let _ = self.absorb_cookies(res.headers(), epoch, rev);
        let status = res.status().as_u16();
        let body = res.text().await.unwrap_or_default();
        if status < 200 || status >= 300 {
            return Err(anyhow!("{}", parse_otp_send_error(status, &body)));
        }
        let cooldown_sec = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|v| v.get("cooldownSec").and_then(|n| n.as_u64()))
            .filter(|&s| s > 0 && s <= 300)
            .unwrap_or(30);
        Ok(cooldown_sec)
    }

    pub(super) async fn verify_otp_locked(
        &self,
        email: &str,
        otp: &str,
        lang: &str,
        initial_signout_epoch: u64,
    ) -> std::result::Result<AccountInfo, (Option<String>, anyhow::Error)> {
        let url = format!("{}/account/auth/sign-in/email-otp", self.site_url);
        let (headers, epoch, signout_epoch, rev) = self.account_headers_with_epochs(lang);
        if signout_epoch != initial_signout_epoch {
            return Err((None, anyhow!("sign_in_cancelled")));
        }
        let clean_otp: String = otp.chars().filter(|c| c.is_ascii_digit()).collect();
        let res = self
            .client
            .post(&url)
            .headers(headers)
            .json(&serde_json::json!({ "email": email.trim(), "otp": clean_otp }))
            .send()
            .await
            .context("POST sign-in/email-otp")
            .map_err(|e| (None, e))?;
        let status = res.status();
        if !status.is_success() {
            let _ = self.absorb_cookies(res.headers(), epoch, rev);
            let body = res.text().await.unwrap_or_default();
            return Err((None, anyhow!("{}", parse_otp_verify_error(status.as_u16(), &body))));
        }
        let otp_ops = Self::coalesce_set_cookies(res.headers());
        if !otp_ops.values().any(|v| v.is_some()) {
            return match self.absorb_signin_ops(otp_ops, initial_signout_epoch) {
                Err(SignInAbsorbErr::Cancelled(orphan)) => {
                    Err((orphan, anyhow!("sign_in_cancelled")))
                }
                _ => Err((None, anyhow!("missing_session_cookie"))),
            };
        }
        // Stage the candidate cookies and validate against GET /account (retrying once on a
        // transient network/5xx blip) BEFORE installing into `cookie_state`, so auxiliary-only OTP
        // cookies or a sustained outage never persist an unusable or orphaned session jar.
        let mut tmp = CookieState {
            header: None,
            cookie_rev: 0,
            name_revs: HashMap::new(),
            auth_epoch: 0,
            signout_epoch: 0,
        };
        Self::apply_cookie_ops(&mut tmp, otp_ops.clone());
        let Some(mut latest_cand) = tmp.header.clone() else {
            return Err((None, anyhow!("missing_session_cookie")));
        };
        let mut merged_ops = otp_ops.clone();
        let acct_url = format!("{}/account", self.site_url);
        let mut validated: Option<AccountInfo> = None;
        for attempt in 0..2 {
            if self.cookie_state.lock().signout_epoch != initial_signout_epoch {
                return Err((Some(latest_cand), anyhow!("sign_in_cancelled")));
            }
            if attempt > 0 {
                tokio::time::sleep(Duration::from_millis(300)).await;
                if self.cookie_state.lock().signout_epoch != initial_signout_epoch {
                    return Err((Some(latest_cand), anyhow!("sign_in_cancelled")));
                }
            }
            let acct_headers = self.base_account_headers(lang, Some(&latest_cand));
            let acct_res = match self.client.get(&acct_url).headers(acct_headers).send().await {
                Ok(r) => r,
                Err(_) if attempt == 0 => continue,
                Err(_) => return Err((Some(latest_cand), anyhow!("otp_session_fetch_failed"))),
            };
            let acct_ops = Self::coalesce_set_cookies(acct_res.headers());
            for (k, v) in acct_ops.clone() {
                merged_ops.insert(k, v);
            }
            Self::apply_cookie_ops(&mut tmp, acct_ops);
            if let Some(h) = tmp.header.clone() {
                latest_cand = h;
            }
            let acct_status = acct_res.status();
            if !acct_status.is_success() {
                if attempt == 0 && acct_status.is_server_error() {
                    continue;
                }
                return Err((Some(latest_cand), anyhow!("otp_session_fetch_failed")));
            }
            let v: serde_json::Value = match acct_res.json().await {
                Ok(v) => v,
                Err(_) if attempt == 0 => continue,
                Err(_) => return Err((Some(latest_cand), anyhow!("otp_session_fetch_failed"))),
            };
            validated = Some(parse_account_info(v));
            break;
        }
        let Some(info) = validated else {
            return Err((Some(latest_cand), anyhow!("otp_session_fetch_failed")));
        };
        if !info.signed_in {
            let clear_ops: HashMap<_, _> =
                otp_ops.into_iter().filter(|(_, v)| v.is_none()).collect();
            let _ = self.absorb_signin_ops(clear_ops, initial_signout_epoch);
            return Err((None, anyhow!("missing_session_cookie")));
        }
        match self.absorb_signin_ops(merged_ops, initial_signout_epoch) {
            Ok(()) => Ok(info),
            Err(SignInAbsorbErr::MissingCookie) => {
                Err((Some(latest_cand), anyhow!("missing_session_cookie")))
            }
            Err(SignInAbsorbErr::Cancelled(orphan)) => {
                Err((Some(orphan.unwrap_or(latest_cand)), anyhow!("sign_in_cancelled")))
            }
        }
    }

    pub async fn verify_otp(
        &self,
        email: &str,
        otp: &str,
        lang: &str,
        expected_signout_epoch: u64,
    ) -> Result<AccountInfo> {
        // Use the caller's pre-spawn signout_epoch snapshot so a sign_out() between tokio::spawn
        // and the first poll cancels immediately instead of snapshotting the post-logout epoch.
        if self.cookie_state.lock().signout_epoch != expected_signout_epoch {
            return Err(anyhow!("sign_in_cancelled"));
        }
        let outcome = {
            // Serialize concurrent OTP verifications; sign_out() never waits on this lock so logout
            // bumps signout_epoch immediately and cancels an in-flight or queued verify_otp.
            let _auth_guard = self.auth_lock.lock().await;
            self.verify_otp_locked(email, otp, lang, expected_signout_epoch).await
        };
        match outcome {
            Ok(info) => {
                if self.cookie_state.lock().signout_epoch != expected_signout_epoch {
                    return Err(anyhow!("sign_in_cancelled"));
                }
                Ok(info)
            }
            Err((orphan, err)) => {
                if let Some(cookie) = orphan {
                    // Detach revocation AFTER dropping auth_lock so revocation retries never stall
                    // another sign-in or freeze the UI spinner during a network outage.
                    self.spawn_revoke_cookie(&cookie, lang);
                }
                if self.cookie_state.lock().signout_epoch != expected_signout_epoch {
                    return Err(anyhow!("sign_in_cancelled"));
                }
                Err(err)
            }
        }
    }

    pub async fn update_account(
        &self,
        name: Option<&str>,
        lang_pref: Option<&str>,
        lang: &str,
    ) -> Result<AccountInfo> {
        let url = format!("{}/account", self.site_url);
        let mut body = serde_json::Map::new();
        if let Some(n) = name {
            body.insert("name".into(), serde_json::Value::String(n.to_string()));
        }
        if let Some(l) = lang_pref {
            body.insert("lang".into(), serde_json::Value::String(l.to_string()));
        }
        let (headers, epoch, rev) = self.account_headers_with_epoch(lang);
        let res = self
            .client
            .post(&url)
            .headers(headers)
            .json(&body)
            .send()
            .await
            .context("POST /account")?;
        let expected_epoch = self.absorb_cookies(res.headers(), epoch, rev).map(|(ep, _)| ep);
        if !res.status().is_success() {
            let v: serde_json::Value = res.json().await.unwrap_or_default();
            let code = v["error"].as_str().unwrap_or("error").to_string();
            return Err(anyhow!(code));
        }
        let v: serde_json::Value = res.json().await.unwrap_or_default();
        let st = self.cookie_state.lock();
        if Some(st.auth_epoch) != expected_epoch {
            return Err(anyhow!("auth_changed"));
        }
        self.pass_cache.lock().clear();
        drop(st);
        Ok(parse_account_info(v))
    }

    pub async fn update_account_prefs(&self, prefs: &AccountPrefs, lang: &str) -> Result<AccountInfo> {
        if prefs.is_empty() {
            return Ok(AccountInfo::default());
        }
        let url = format!("{}/account", self.site_url);
        let body = serde_json::json!({ "prefs": prefs });
        let (headers, epoch, rev) = self.account_headers_with_epoch(lang);
        let res = self
            .client
            .post(&url)
            .headers(headers)
            .json(&body)
            .send()
            .await
            .context("POST /account prefs")?;
        let _ = self.absorb_cookies(res.headers(), epoch, rev);
        if !res.status().is_success() {
            let v: serde_json::Value = res.json().await.unwrap_or_default();
            let code = v["error"].as_str().unwrap_or("error").to_string();
            return Err(anyhow!(code));
        }
        let v: serde_json::Value = res.json().await.unwrap_or_default();
        Ok(parse_account_info(v))
    }

    pub async fn get_pass(&self, target_url: &str, lang: &str) -> Result<String> {
        let aud = audience_of(target_url);
        {
            let st = self.cookie_state.lock();
            if st.header.is_some() {
                if let Some(cached) = self.pass_cache.lock().get(&aud) {
                    if cached.at.elapsed() < Duration::from_secs(240) {
                        return Ok(cached.token.clone());
                    }
                }
            }
        }
        let url = format!("{}/account/token", self.site_url);
        for attempt in 0..2 {
            let (headers, epoch, rev) = self.account_headers_with_epoch(lang);
            let res = self
                .client
                .post(&url)
                .headers(headers)
                .json(&serde_json::json!({ "aud": aud }))
                .send()
                .await
                .context("POST /account/token")?;
            let Some((expected_epoch, expected_rev)) =
                self.absorb_cookies(res.headers(), epoch, rev)
            else {
                return Err(anyhow!("auth_changed"));
            };
            let status = res.status();
            if status == reqwest::StatusCode::UNAUTHORIZED {
                // If a sibling updated cookies in flight (e.g. rotated session or touched an
                // auxiliary cookie), retry once with the fresh jar so a real rotation succeeds and
                // a genuinely dead session is cleared immediately on the retry.
                let retry_after_rev = {
                    let st = self.cookie_state.lock();
                    attempt == 0
                        && st.auth_epoch == expected_epoch
                        && st.cookie_rev != expected_rev
                        && st.header.is_some()
                };
                if retry_after_rev {
                    continue;
                }
                self.clear_invalidated_session(expected_epoch, expected_rev);
                return Err(anyhow!("no_token ({status})"));
            }
            if !status.is_success() {
                return Err(anyhow!("no_token ({status})"));
            }
            let v: serde_json::Value = res.json().await?;
            let token = v["token"]
                .as_str()
                .ok_or_else(|| anyhow!("missing token"))?
                .to_string();
            // Hold cookie_state lock across both the epoch check and pass_cache insert (same lock
            // order as set_cookie / absorb_cookies) so a concurrent sign-out cannot race with cache.
            let st = self.cookie_state.lock();
            if st.auth_epoch != expected_epoch || st.header.is_none() {
                return Err(anyhow!("auth_changed"));
            }
            self.pass_cache.lock().insert(
                aud,
                CachedPass {
                    token: token.clone(),
                    at: Instant::now(),
                },
            );
            drop(st);
            return Ok(token);
        }
        Err(anyhow!("no_token (401 Unauthorized)"))
    }

    /// Detached best-effort server-side session revocation (2 attempts checking HTTP 2xx) so
    /// logout and failed-login cleanup never block the UI spinner during network outages.
    pub fn spawn_revoke_cookie(&self, cookie: &str, lang: &str) {
        if cookie.is_empty() {
            return;
        }
        let h = self.base_account_headers(lang, Some(cookie));
        if !h.contains_key(COOKIE) {
            return;
        }
        let client = self.client.clone();
        let signout_url = format!("{}/account/signout", self.site_url);
        tokio::spawn(async move {
            for _ in 0..2 {
                if let Ok(r) = client
                    .post(&signout_url)
                    .headers(h.clone())
                    .json(&serde_json::json!({}))
                    .send()
                    .await
                {
                    if r.status().is_success() {
                        break;
                    }
                }
            }
        });
    }

    /// `reasons` and `why`: what the person said of it, both empty when they did not answer.
    pub async fn delete_account(&self, reasons: &[&str], why: &str, lang: &str) -> Result<()> {
        self.delete_account_with_diag(reasons, why, None, lang).await
    }

    /// Like `delete_account`, optionally attaching anonymous redacted client diagnostics when answered.
    pub async fn delete_account_with_diag(
        &self,
        reasons: &[&str],
        why: &str,
        diag: Option<&str>,
        lang: &str,
    ) -> Result<()> {
        let mut body = serde_json::json!({});
        if !reasons.is_empty() {
            body["reasons"] = reasons.into();
        }
        if !why.is_empty() {
            body["why"] = why.into();
        }
        if (!reasons.is_empty() || !why.is_empty())
            && let Some(d) = diag.map(str::trim).filter(|s| !s.is_empty())
        {
            body["diag"] = d.into();
        }
        let url = format!("{}/account/delete", self.site_url);
        let (headers, epoch, _) = self.account_headers_with_epoch(lang);
        let res = self
            .client
            .post(&url)
            .headers(headers)
            .json(&body)
            .send()
            .await?;
        if !res.status().is_success() {
            let v: serde_json::Value = res.json().await.unwrap_or_default();
            return Err(anyhow!(v["error"].as_str().unwrap_or("delete_failed").to_string()));
        }
        // Only clear the local jar if we are still in the same auth_epoch; a concurrent sign-in
        // into another account must not be wiped by the deleted account's response.
        let mut st = self.cookie_state.lock();
        if st.auth_epoch == epoch {
            st.header = None;
            st.cookie_rev = st.cookie_rev.saturating_add(1);
            st.name_revs.clear();
            st.auth_epoch = st.auth_epoch.wrapping_add(1);
            st.signout_epoch = st.signout_epoch.wrapping_add(1);
            self.cookie_dirty.store(true, Ordering::Relaxed);
            self.pass_cache.lock().clear();
        }
        Ok(())
    }

    pub async fn list_devices(&self, lang: &str) -> Result<Vec<DeviceEntry>> {
        let url = format!("{}/account/devices", self.site_url);
        let (headers, epoch, rev) = self.account_headers_with_epoch(lang);
        let res = self
            .client
            .get(&url)
            .headers(headers)
            .send()
            .await?;
        let Some((expected_epoch, _)) = self.absorb_cookies(res.headers(), epoch, rev) else {
            return Err(anyhow!("auth_changed"));
        };
        if !res.status().is_success() {
            return Err(anyhow!("devices_http_{}", res.status().as_u16()));
        }
        let v: serde_json::Value = res.json().await.unwrap_or_default();
        if self.current_auth_epoch() != expected_epoch {
            return Err(anyhow!("auth_changed"));
        }
        let list = serde_json::from_value(v["devices"].clone()).unwrap_or_default();
        Ok(list)
    }

    pub async fn revoke_device(&self, id: &str, lang: &str) -> Result<()> {
        let url = format!("{}/account/devices/revoke", self.site_url);
        let (headers, epoch, rev) = self.account_headers_with_epoch(lang);
        let res = self
            .client
            .post(&url)
            .headers(headers)
            .json(&serde_json::json!({ "id": id }))
            .send()
            .await?;
        let _ = self.absorb_cookies(res.headers(), epoch, rev);
        if !res.status().is_success() {
            return Err(anyhow!("revoke_http_{}", res.status().as_u16()));
        }
        Ok(())
    }

    pub async fn revoke_other_devices(&self, lang: &str) -> Result<()> {
        let url = format!("{}/account/devices/revoke-others", self.site_url);
        let (headers, epoch, rev) = self.account_headers_with_epoch(lang);
        let res = self
            .client
            .post(&url)
            .headers(headers)
            .json(&serde_json::json!({}))
            .send()
            .await?;
        let _ = self.absorb_cookies(res.headers(), epoch, rev);
        if !res.status().is_success() {
            return Err(anyhow!("revoke_others_http_{}", res.status().as_u16()));
        }
        Ok(())
    }

    pub async fn create_agent(&self, label: &str, scopes: &[&str], lang: &str) -> Result<(String, String)> {
        let url = format!("{}/account/agents", self.site_url);
        let (headers, epoch, rev) = self.account_headers_with_epoch(lang);
        let res = self
            .client
            .post(&url)
            .headers(headers)
            .json(&serde_json::json!({ "label": label, "scopes": scopes }))
            .send()
            .await?;
        let Some((expected_epoch, _)) = self.absorb_cookies(res.headers(), epoch, rev) else {
            return Err(anyhow!("auth_changed"));
        };
        if !res.status().is_success() {
            return Err(anyhow!("agent_create_failed"));
        }
        let v: serde_json::Value = res.json().await?;
        if self.current_auth_epoch() != expected_epoch {
            return Err(anyhow!("auth_changed"));
        }
        let id = v["id"].as_str().unwrap_or("").to_string();
        let token = v["token"].as_str().unwrap_or("").to_string();
        if id.is_empty() || token.is_empty() {
            return Err(anyhow!("agent_missing_token"));
        }
        Ok((id, token))
    }

    pub async fn rename_device(&self, id: &str, label: &str, lang: &str) -> Result<String> {
        let url = format!("{}/account/devices/rename", self.site_url);
        let (headers, epoch, rev) = self.account_headers_with_epoch(lang);
        let res = self
            .client
            .post(&url)
            .headers(headers)
            .json(&serde_json::json!({ "id": id, "label": label }))
            .send()
            .await
            .context("POST /account/devices/rename")?;
        let _ = self.absorb_cookies(res.headers(), epoch, rev);
        let status = res.status();
        let v: serde_json::Value = res.json().await.unwrap_or_default();
        if !status.is_success() {
            let err = v.get("error").and_then(|e| e.as_str()).unwrap_or("down");
            return Err(anyhow!("{err}"));
        }
        Ok(v.get("label")
            .and_then(|x| x.as_str())
            .unwrap_or(label)
            .to_string())
    }

    pub async fn pair_info(&self, code: &str, lang: &str) -> Result<(String, Vec<String>)> {
        let mut url = url::Url::parse(&format!("{}/account/agents/pair", self.site_url))?;
        url.query_pairs_mut().append_pair("code", code.trim());
        let (headers, epoch, rev) = self.account_headers_with_epoch(lang);
        let res = self
            .client
            .get(url)
            .headers(headers)
            .send()
            .await
            .context("GET /account/agents/pair")?;
        let Some((expected_epoch, _)) = self.absorb_cookies(res.headers(), epoch, rev) else {
            return Err(anyhow!("auth_changed"));
        };
        let status = res.status();
        let v: serde_json::Value = res.json().await.unwrap_or_default();
        if !status.is_success() {
            let err = v.get("error").and_then(|e| e.as_str()).unwrap_or("not_found");
            return Err(anyhow!("{err}"));
        }
        if self.current_auth_epoch() != expected_epoch {
            return Err(anyhow!("auth_changed"));
        }
        let label = v
            .get("label")
            .and_then(|x| x.as_str())
            .unwrap_or("Agent CLI")
            .to_string();
        let scopes = v
            .get("scopes")
            .and_then(|x| x.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|s| s.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        Ok((label, scopes))
    }

    pub async fn approve_pair(
        &self,
        code: &str,
        deny: bool,
        scopes: Option<&[String]>,
        lang: &str,
    ) -> Result<()> {
        let url = format!("{}/account/agents/pair/approve", self.site_url);
        let (headers, epoch, rev) = self.account_headers_with_epoch(lang);
        let mut payload = serde_json::json!({ "code": code.trim(), "deny": deny });
        if !deny && let Some(sc) = scopes {
            payload["scopes"] = serde_json::json!(sc);
        }
        let res = self
            .client
            .post(&url)
            .headers(headers)
            .json(&payload)
            .send()
            .await
            .context("POST /account/agents/pair/approve")?;
        let _ = self.absorb_cookies(res.headers(), epoch, rev);
        let status = res.status();
        let v: serde_json::Value = res.json().await.unwrap_or_default();
        if !status.is_success() {
            let err = v.get("error").and_then(|e| e.as_str()).unwrap_or("down");
            return Err(anyhow!("{err}"));
        }
        Ok(())
    }
}
