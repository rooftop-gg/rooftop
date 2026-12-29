//! Sovereign per-server `/account` client for standalone self-hosted Rooftop servers.
//!
//! Strict isolation invariant: every call here uses a fresh, cookie-less HTTP client scoped
//! exclusively to the target self-hosted server's origin and NEVER reads, writes, or transmits
//! `rooftop.gg` session cookies or passes.
use super::*;

/// Result of authenticating against a standalone self-hosted server's own `/account` service.
#[derive(Debug, Clone)]
pub struct SelfHostAuthOutcome {
    /// Isolated session cookie (`rooftop.session_token=...`) scoped strictly to this server.
    pub cookie: String,
    /// Account handle on this server (None if the account has not chosen a handle yet).
    pub name: Option<String>,
    /// Fresh ES256 pass minted from `<base>/account/token` for `aud = audience_of(base)`.
    pub pass: Option<String>,
    /// Non-None when signed in, but setting the handle failed (e.g. `"taken"`, `"reserved"`, `"bad"`).
    pub handle_error: Option<String>,
}

fn selfhost_client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(15))
        .user_agent(format!("Rooftop/{}", app_version()))
        .build()
        .context("build self-host auth client")
}

fn selfhost_headers(_base: &str, lang: &str, cookie: Option<&str>) -> HeaderMap {
    let mut h = HeaderMap::new();
    // Native clients intentionally omit `Origin` and send `x-rooftop-device` so `server/account/service.ts`
    // accepts requests regardless of TLS termination behind Caddy, Nginx, Traefik, or tunnels.
    if let Ok(v) = HeaderValue::from_str(&RooftopHttp::device_header_value()) {
        h.insert("x-rooftop-device", v);
    }
    if let Ok(v) = HeaderValue::from_str(lang) {
        h.insert("x-lang", v);
    }
    if let Some(c) = cookie {
        if let Ok(v) = HeaderValue::from_str(c) {
            h.insert(COOKIE, v);
        }
    }
    h
}

fn extract_cookie_header(headers: &HeaderMap) -> Option<String> {
    let ops = RooftopHttp::coalesce_set_cookies(headers);
    let mut tmp = CookieState {
        header: None,
        cookie_rev: 0,
        name_revs: HashMap::new(),
        auth_epoch: 0,
        signout_epoch: 0,
    };
    RooftopHttp::apply_cookie_ops(&mut tmp, ops);
    tmp.header
}

fn parse_error_code(status: u16, body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(code) = v
            .get("error")
            .or_else(|| v.get("code"))
            .and_then(|x| x.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return code.to_string();
        }
    }
    match status {
        401 => "unauthorized".to_string(),
        403 => "forbidden".to_string(),
        404 => "not_supported".to_string(),
        409 => "exists".to_string(),
        429 => "busy".to_string(),
        _ => format!("http_{status}"),
    }
}

impl RooftopHttp {
    /// Authenticates (sign-in or sign-up) with Email + Password on a standalone self-hosted server.
    pub async fn selfhost_password_auth(
        &self,
        base: &str,
        email: &str,
        password: &str,
        sign_up: bool,
        desired_handle: Option<&str>,
        lang: &str,
    ) -> Result<SelfHostAuthOutcome> {
        let origin = rooftop_core::store::canonical_custom_server_url(base)
            .ok_or_else(|| anyhow!("invalid_server"))?;
        let client = selfhost_client()?;
        let endpoint = if sign_up {
            format!("{origin}/account/auth/password/sign-up")
        } else {
            format!("{origin}/account/auth/password/sign-in")
        };
        let res = client
            .post(&endpoint)
            .headers(selfhost_headers(&origin, lang, None))
            .json(&serde_json::json!({
                "email": email.trim(),
                "password": password,
            }))
            .send()
            .await
            .context("POST selfhost password auth")?;
        let status = res.status().as_u16();
        let cookie = extract_cookie_header(res.headers());
        let body = res.text().await.unwrap_or_default();
        if status < 200 || status >= 300 {
            return Err(anyhow!("{}", parse_error_code(status, &body)));
        }
        let Some(cookie) = cookie else {
            return Err(anyhow!("missing_session_cookie"));
        };
        self.selfhost_finalize_session(&client, &origin, cookie, desired_handle, lang)
            .await
    }

    /// Requests a 6-digit verification code from a standalone self-hosted server's `/account` service.
    pub async fn selfhost_send_otp(&self, base: &str, email: &str, lang: &str) -> Result<u64> {
        let origin = rooftop_core::store::canonical_custom_server_url(base)
            .ok_or_else(|| anyhow!("invalid_server"))?;
        let client = selfhost_client()?;
        let url = format!("{origin}/account/auth/email-otp/send-verification-otp");
        let res = client
            .post(&url)
            .headers(selfhost_headers(&origin, lang, None))
            .json(&serde_json::json!({
                "email": email.trim(),
                "type": "sign-in",
            }))
            .send()
            .await
            .context("POST selfhost send-verification-otp")?;
        let status = res.status().as_u16();
        let body = res.text().await.unwrap_or_default();
        if status < 200 || status >= 300 {
            return Err(anyhow!("{}", parse_otp_send_error(status, &body)));
        }
        let cooldown = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|v| v.get("cooldownSec").and_then(|n| n.as_u64()))
            .filter(|&s| s > 0 && s <= 300)
            .unwrap_or(30);
        Ok(cooldown)
    }

    /// Verifies a 6-digit OTP code on a standalone self-hosted server and mints a scoped local pass.
    pub async fn selfhost_verify_otp(
        &self,
        base: &str,
        email: &str,
        otp: &str,
        desired_handle: Option<&str>,
        lang: &str,
    ) -> Result<SelfHostAuthOutcome> {
        let origin = rooftop_core::store::canonical_custom_server_url(base)
            .ok_or_else(|| anyhow!("invalid_server"))?;
        let client = selfhost_client()?;
        let clean_otp: String = otp.chars().filter(|c| c.is_ascii_digit()).collect();
        let url = format!("{origin}/account/auth/sign-in/email-otp");
        let res = client
            .post(&url)
            .headers(selfhost_headers(&origin, lang, None))
            .json(&serde_json::json!({
                "email": email.trim(),
                "otp": clean_otp,
            }))
            .send()
            .await
            .context("POST selfhost sign-in/email-otp")?;
        let status = res.status().as_u16();
        let cookie = extract_cookie_header(res.headers());
        let body = res.text().await.unwrap_or_default();
        if status < 200 || status >= 300 {
            return Err(anyhow!("{}", parse_otp_verify_error(status, &body)));
        }
        let Some(cookie) = cookie else {
            return Err(anyhow!("missing_session_cookie"));
        };
        self.selfhost_finalize_session(&client, &origin, cookie, desired_handle, lang)
            .await
    }

    /// Sets the account handle on an already-authenticated standalone self-hosted server and mints a pass.
    pub async fn selfhost_set_handle(
        &self,
        base: &str,
        cookie: &str,
        handle: &str,
        lang: &str,
    ) -> Result<SelfHostAuthOutcome> {
        let origin = rooftop_core::store::canonical_custom_server_url(base)
            .ok_or_else(|| anyhow!("invalid_server"))?;
        let client = selfhost_client()?;
        let res = client
            .post(format!("{origin}/account"))
            .headers(selfhost_headers(&origin, lang, Some(cookie)))
            .json(&serde_json::json!({ "name": handle.trim() }))
            .send()
            .await
            .context("POST selfhost /account")?;
        let status = res.status().as_u16();
        let body = res.text().await.unwrap_or_default();
        if status < 200 || status >= 300 {
            return Ok(SelfHostAuthOutcome {
                cookie: cookie.to_string(),
                name: None,
                pass: None,
                handle_error: Some(parse_error_code(status, &body)),
            });
        }
        let info = serde_json::from_str::<serde_json::Value>(&body)
            .map(parse_account_info)
            .unwrap_or_default();
        let pass = self.selfhost_get_pass(&origin, cookie, lang).await?;
        Ok(SelfHostAuthOutcome {
            cookie: cookie.to_string(),
            name: info.name.or_else(|| Some(handle.trim().to_string())),
            pass: Some(pass),
            handle_error: None,
        })
    }

    /// Mints a fresh scoped ES256 pass directly from `<base>/account/token` using ONLY that server's
    /// isolated `cookie` (NEVER touches `rooftop.gg` cookies or cache).
    pub async fn selfhost_get_pass(&self, base: &str, cookie: &str, lang: &str) -> Result<String> {
        let origin = rooftop_core::store::canonical_custom_server_url(base)
            .ok_or_else(|| anyhow!("invalid_server"))?;
        let aud = audience_of(&origin);
        if aud.is_empty() {
            return Err(anyhow!("bad_audience"));
        }
        let client = selfhost_client()?;
        let res = client
            .post(format!("{origin}/account/token"))
            .headers(selfhost_headers(&origin, lang, Some(cookie)))
            .json(&serde_json::json!({ "aud": aud }))
            .send()
            .await
            .context("POST selfhost /account/token")?;
        let status = res.status().as_u16();
        let body = res.text().await.unwrap_or_default();
        if status == 401 {
            return Err(anyhow!("unauthorized"));
        }
        if status < 200 || status >= 300 {
            return Err(anyhow!("{}", parse_error_code(status, &body)));
        }
        let v: serde_json::Value = serde_json::from_str(&body).context("parse selfhost /account/token")?;
        v.get("token")
            .and_then(|t| t.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .ok_or_else(|| anyhow!("missing_token"))
    }

    /// Best-effort revocation of an isolated self-hosted server session when removing that server.
    pub async fn selfhost_sign_out(&self, base: &str, cookie: &str, lang: &str) {
        let Some(origin) = rooftop_core::store::canonical_custom_server_url(base) else {
            return;
        };
        let Ok(client) = selfhost_client() else {
            return;
        };
        let _ = client
            .post(format!("{origin}/account/signout"))
            .headers(selfhost_headers(&origin, lang, Some(cookie)))
            .json(&serde_json::json!({}))
            .send()
            .await;
    }

    async fn selfhost_finalize_session(
        &self,
        client: &reqwest::Client,
        origin: &str,
        cookie: String,
        desired_handle: Option<&str>,
        lang: &str,
    ) -> Result<SelfHostAuthOutcome> {
        let acct_res = client
            .get(format!("{origin}/account"))
            .headers(selfhost_headers(origin, lang, Some(&cookie)))
            .send()
            .await
            .context("GET selfhost /account")?;
        if !acct_res.status().is_success() {
            return Err(anyhow!("account_http_{}", acct_res.status().as_u16()));
        }
        let info = parse_account_info(acct_res.json().await.unwrap_or_default());
        if !info.signed_in {
            return Err(anyhow!("missing_session_cookie"));
        }
        let mut final_name = info.name.filter(|s| !s.trim().is_empty());
        if final_name.is_none() {
            if let Some(candidate) = desired_handle.map(str::trim).filter(|s| !s.is_empty()) {
                let set_res = client
                    .post(format!("{origin}/account"))
                    .headers(selfhost_headers(origin, lang, Some(&cookie)))
                    .json(&serde_json::json!({ "name": candidate }))
                    .send()
                    .await
                    .context("POST selfhost /account handle")?;
                let st = set_res.status().as_u16();
                let txt = set_res.text().await.unwrap_or_default();
                if st >= 200 && st < 300 {
                    let updated = serde_json::from_str::<serde_json::Value>(&txt)
                        .map(parse_account_info)
                        .unwrap_or_default();
                    final_name = updated.name.or_else(|| Some(candidate.to_string()));
                } else {
                    return Ok(SelfHostAuthOutcome {
                        cookie,
                        name: None,
                        pass: None,
                        handle_error: Some(parse_error_code(st, &txt)),
                    });
                }
            } else {
                return Ok(SelfHostAuthOutcome {
                    cookie,
                    name: None,
                    pass: None,
                    handle_error: Some("handle_required".to_string()),
                });
            }
        }
        let pass = self.selfhost_get_pass(origin, &cookie, lang).await?;
        Ok(SelfHostAuthOutcome {
            cookie,
            name: final_name,
            pass: Some(pass),
            handle_error: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    /// Spawn a local HTTP server capturing raw incoming requests so we prove zero rooftop.gg cookie leakage.
    async fn mock_selfhost_server(
        responses: Vec<(&'static str, &'static str)>,
    ) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let mut seen = Vec::new();
            for (status_headers, body) in responses {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = vec![0u8; 8192];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                seen.push(String::from_utf8_lossy(&buf[..n]).to_string());
                let resp = format!(
                    "HTTP/1.1 {status_headers}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
            seen
        });
        (format!("http://127.0.0.1:{}", addr.port()), handle)
    }

    #[tokio::test]
    async fn net_loopback_selfhost_auth_never_sends_rooftop_gg_cookie_and_mints_isolated_local_pass() {
        let http = RooftopHttp::new(
            "https://rooftop.gg".into(),
            "https://new.rooftop.gg".into(),
            "https://updates.rooftop.gg".into(),
            Some("rooftop.session_token=SUPER_SECRET_ROOFTOP_GG_COOKIE".into()),
        );
        let (base, reqs_handle) = mock_selfhost_server(vec![
            (
                "200 OK\r\nContent-Type: application/json\r\nSet-Cookie: rooftop.session_token=LOCAL_SELFHOST_TOK; Path=/; HttpOnly",
                r#"{"ok":true}"#,
            ),
            (
                "200 OK\r\nContent-Type: application/json",
                r#"{"signedIn":true,"name":null,"email":"alex@home.lan"}"#,
            ),
            (
                "200 OK\r\nContent-Type: application/json",
                r#"{"signedIn":true,"name":"AlexLocal"}"#,
            ),
            (
                "200 OK\r\nContent-Type: application/json",
                r#"{"token":"eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1MSJ9.sig"}"#,
            ),
        ])
        .await;

        let out = http
            .selfhost_password_auth(&base, "alex@home.lan", "StrongPass#2026", true, Some("AlexLocal"), "fr")
            .await
            .expect("selfhost password signup");
        assert_eq!(out.cookie, "rooftop.session_token=LOCAL_SELFHOST_TOK");
        assert_eq!(out.name.as_deref(), Some("AlexLocal"));
        assert_eq!(out.pass.as_deref(), Some("eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1MSJ9.sig"));
        assert_eq!(out.handle_error, None);
        // rooftop.gg cookie state must remain 100% untouched!
        assert_eq!(
            http.current_cookie().as_deref(),
            Some("rooftop.session_token=SUPER_SECRET_ROOFTOP_GG_COOKIE")
        );

        let raw_reqs = reqs_handle.await.unwrap();
        assert_eq!(raw_reqs.len(), 4);
        for req in &raw_reqs {
            assert!(
                !req.contains("SUPER_SECRET_ROOFTOP_GG_COOKIE"),
                "rooftop.gg session cookie MUST NEVER leak to self-hosted server: {req}"
            );
            assert!(
                req.to_ascii_lowercase().contains("x-rooftop-device:"),
                "native device header must be sent to satisfy server CSRF guard"
            );
        }
        assert!(raw_reqs[3].contains("LOCAL_SELFHOST_TOK"));
        assert!(raw_reqs[3].contains("\"aud\":\"127.0.0.1\""));
    }

    #[tokio::test]
    async fn net_loopback_selfhost_get_pass_returns_unauthorized_on_401_without_touching_rooftop_session() {
        let http = RooftopHttp::new(
            "https://rooftop.gg".into(),
            "https://new.rooftop.gg".into(),
            "https://updates.rooftop.gg".into(),
            Some("rooftop.session_token=ROOFTOP_KEEP_ME".into()),
        );
        let (base, reqs_handle) = mock_selfhost_server(vec![(
            "401 Unauthorized\r\nContent-Type: application/json",
            r#"{"error":"unauthorized"}"#,
        )])
        .await;
        let err = http
            .selfhost_get_pass(&base, "rooftop.session_token=STALE_LOCAL", "en")
            .await
            .unwrap_err();
        assert_eq!(err.to_string(), "unauthorized");
        assert_eq!(
            http.current_cookie().as_deref(),
            Some("rooftop.session_token=ROOFTOP_KEEP_ME")
        );
        let reqs = reqs_handle.await.unwrap();
        assert!(!reqs[0].contains("ROOFTOP_KEEP_ME"));
    }

    #[tokio::test]
    async fn net_loopback_live_selfhost_server_roundtrip() {
        let Ok(base) = std::env::var("ROOFTOP_LIVE_SELFHOST_URL") else {
            return;
        };
        let admin_key = std::env::var("ROOFTOP_LIVE_ADMIN_KEY").ok();
        let http = RooftopHttp::new(
            "https://rooftop.gg".into(),
            "https://new.rooftop.gg".into(),
            "https://updates.rooftop.gg".into(),
            Some("rooftop.session_token=ROOFTOP_GG_ISOLATED".into()),
        );
        let probe = http.probe_self_host(&base).await.expect("probe live standalone /api/info");
        assert!(probe.auth.email_password, "standalone server must expose emailPassword in /api/info");
        assert!(probe.auth.email_code, "standalone server must expose emailCode in /api/info");

        let out = http
            .selfhost_password_auth(&base, "founder@acme.local", "StrongPass#2026!", true, Some("AlexFounder"), "en")
            .await
            .expect("live standalone password sign-up + handle + ES256 pass");
        assert_eq!(out.name.as_deref(), Some("AlexFounder"));
        let pass = out.pass.as_deref().expect("live ES256 pass minted");
        assert_eq!(pass.split('.').count(), 3, "expected compact JWS pass");
        assert_eq!(
            http.current_cookie().as_deref(),
            Some("rooftop.session_token=ROOFTOP_GG_ISOLATED")
        );

        let ws_url = format!("{}/ws", base.replacen("http://", "ws://", 1).trim_end_matches('/'));
        let identity = rooftop_core::identity::Identity::generate_ephemeral();

        // 1. Anonymous WS Hello (no account pass) MUST be refused with `identity` (zero guest mode).
        {
            use futures_util::{SinkExt, StreamExt};
            let (mut ws, _) = tokio_tungstenite::connect_async(&ws_url).await.expect("connect ws anon");
            let ch = ws.next().await.expect("challenge").expect("ok challenge");
            let ch_msg: rooftop_core::protocol::ServerMessage =
                serde_json::from_str(ch.to_text().unwrap()).expect("parse challenge");
            let rooftop_core::protocol::ServerMessage::Challenge { nonce, .. } = ch_msg else {
                panic!("expected challenge first, got {ch_msg:?}");
            };
            let hello = rooftop_core::protocol::ClientMessage::Hello {
                protocol: rooftop_core::protocol::PROTOCOL,
                key: identity.public_key.clone(),
                signature: identity.sign_nonce(&nonce),
                name: "GuestTry".into(),
                password: None,
                invite: None,
                admin: None,
                account: None,
                device: rooftop_core::protocol::DeviceHint::this_app(),
                rejoin: false,
            };
            ws.send(tokio_tungstenite::tungstenite::Message::Text(
                serde_json::to_string(&hello).unwrap().into(),
            ))
            .await
            .unwrap();
            let resp = ws.next().await.expect("refused").expect("ok refused");
            let msg: rooftop_core::protocol::ServerMessage =
                serde_json::from_str(resp.to_text().unwrap()).expect("parse refused");
            match msg {
                rooftop_core::protocol::ServerMessage::Refused { reason, .. } => {
                    assert_eq!(reason, "identity", "anonymous guest must be refused with identity");
                }
                other => panic!("expected Refused(identity), got {other:?}"),
            }
        }

        // 2. Authenticated WS Hello with isolated local ES256 pass + #admin= key MUST Welcome as owner!
        {
            use futures_util::{SinkExt, StreamExt};
            let (mut ws, _) = tokio_tungstenite::connect_async(&ws_url).await.expect("connect ws auth");
            let ch = ws.next().await.expect("challenge").expect("ok challenge");
            let ch_msg: rooftop_core::protocol::ServerMessage =
                serde_json::from_str(ch.to_text().unwrap()).expect("parse challenge");
            let rooftop_core::protocol::ServerMessage::Challenge { nonce, .. } = ch_msg else {
                panic!("expected challenge first, got {ch_msg:?}");
            };
            let hello = rooftop_core::protocol::ClientMessage::Hello {
                protocol: rooftop_core::protocol::PROTOCOL,
                key: identity.public_key.clone(),
                signature: identity.sign_nonce(&nonce),
                name: "AlexFounder".into(),
                password: None,
                invite: None,
                admin: admin_key.clone(),
                account: Some(pass.to_string()),
                device: rooftop_core::protocol::DeviceHint::this_app(),
                rejoin: false,
            };
            ws.send(tokio_tungstenite::tungstenite::Message::Text(
                serde_json::to_string(&hello).unwrap().into(),
            ))
            .await
            .unwrap();
            let resp = ws.next().await.expect("welcome").expect("ok welcome");
            let msg: rooftop_core::protocol::ServerMessage =
                serde_json::from_str(resp.to_text().unwrap()).expect("parse welcome");
            match msg {
                rooftop_core::protocol::ServerMessage::Welcome { me, members, .. } => {
                    let mine = members
                        .iter()
                        .find(|m| m.id == me)
                        .expect("self member present in Welcome");
                    assert_eq!(mine.name, "AlexFounder");
                    if admin_key.is_some() {
                        assert!(mine.admin, "expected claimed owner admin=true, got {mine:?}");
                    }
                }
                other => panic!("expected Welcome, got {other:?}"),
            }
        }

        // 3. Sign out revokes the isolated local session so subsequent pass mint fails with unauthorized.
        http.selfhost_sign_out(&base, &out.cookie, "en").await;
        let err = http
            .selfhost_get_pass(&base, &out.cookie, "en")
            .await
            .expect_err("revoked local cookie must return unauthorized");
        assert_eq!(err.to_string(), "unauthorized");
    }
}
