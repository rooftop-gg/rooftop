//! Calls about servers: an invitation, a server of one's own, creating, leaving, what was missed.
use super::*;

/// Login methods advertised by a standalone self-hosted server in `GET /api/info` (`auth`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SelfHostAuthMethods {
    pub email_code: bool,
    pub email_password: bool,
    pub passkey: bool,
    pub email_code_ready: bool,
}

impl Default for SelfHostAuthMethods {
    fn default() -> Self {
        Self {
            email_code: true,
            email_password: true,
            passkey: true,
            email_code_ready: false,
        }
    }
}

/// Verified public metadata returned by `GET <base>/api/info` on a standalone self-hosted Rooftop server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SelfHostProbe {
    pub name: String,
    pub icon: Option<String>,
    pub password: bool,
    pub access: Option<String>,
    pub auth: SelfHostAuthMethods,
}

impl RooftopHttp {
    /// Fetch lightweight public `/api/info` for an invite card with zero cookies, no redirects, and SSRF guard.
    pub async fn fetch_invite_server_info(&self, base: &str) -> Option<rooftop_core::protocol::ServerInfo> {
        let trimmed = base.trim().trim_end_matches('/');
        if !rooftop_core::media_url::is_safe_remote_media_url(trimmed) {
            return None;
        }
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(6))
            .user_agent(format!("RooftopNative/{}", app_version()))
            .build()
            .ok()?;
        let url = format!("{trimmed}/api/info");
        let mut res = client.get(&url).send().await.ok()?;
        if !res.status().is_success() {
            return None;
        }
        if res.content_length().is_some_and(|n| n > 64 * 1024) {
            return None;
        }
        let mut bytes = Vec::new();
        while let Ok(Some(chunk)) = res.chunk().await {
            if bytes.len().saturating_add(chunk.len()) > 64 * 1024 {
                return None;
            }
            bytes.extend_from_slice(&chunk);
        }
        let info: rooftop_core::protocol::ServerInfo = serde_json::from_slice(&bytes).ok()?;
        if info.app != "rooftop" {
            return None;
        }
        Some(info)
    }

    /// Probe an arbitrary self-hosted Rooftop server (`GET <base>/api/info`) with zero cookies,
    /// no redirects, and a 64 KB response body cap.
    pub async fn probe_self_host(&self, base: &str) -> Result<SelfHostProbe> {
        let trimmed = base.trim().trim_end_matches('/');
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(8))
            .user_agent(format!("RooftopNative/{}", app_version()))
            .build()
            .context("build self-host probe client")?;
        let url = format!("{trimmed}/api/info");
        let mut res = client.get(&url).send().await.context("GET /api/info")?;
        if !res.status().is_success() {
            return Err(anyhow!("status {}", res.status()));
        }
        if res.content_length().is_some_and(|n| n > 64 * 1024) {
            return Err(anyhow!("info_too_large"));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = res.chunk().await.context("read /api/info")? {
            if bytes.len().saturating_add(chunk.len()) > 64 * 1024 {
                return Err(anyhow!("info_too_large"));
            }
            bytes.extend_from_slice(&chunk);
        }
        let v: serde_json::Value = serde_json::from_slice(&bytes).context("parse /api/info")?;
        if v["app"].as_str() != Some("rooftop") || v.get("places").is_some_and(|p| !p.is_null()) {
            return Err(anyhow!("not_rooftop"));
        }
        let name = v["name"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(64).collect::<String>())
            .unwrap_or_else(|| rooftop_core::store::custom_server_host(trimmed));
        let icon = v["icon"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
            .map(str::to_string);
        let password = v["password"].as_bool().unwrap_or(false);
        let access = v["access"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        let auth = if let Some(a) = v.get("auth").and_then(|x| x.as_object()) {
            SelfHostAuthMethods {
                email_code: a.get("emailCode").and_then(|x| x.as_bool()).unwrap_or(true),
                email_password: a.get("emailPassword").and_then(|x| x.as_bool()).unwrap_or(true),
                passkey: a.get("passkey").and_then(|x| x.as_bool()).unwrap_or(true),
                email_code_ready: a.get("emailCodeReady").and_then(|x| x.as_bool()).unwrap_or(false),
            }
        } else {
            SelfHostAuthMethods::default()
        };
        Ok(SelfHostProbe { name, icon, password, access, auth })
    }

    /// A new space, public or private, led by our account (`POST /api/places`): its address.
    pub async fn create_place(&self, name: &str, private: bool, lang: &str) -> Result<String> {
        let pass = self.get_pass(&self.front_url, lang).await?;
        let url = format!("{}/api/places", self.front_url);
        let res = self
            .client
            .post(&url)
            .bearer_auth(pass)
            .json(&serde_json::json!({ "name": name, "access": if private { "private" } else { "public" }, "lang": lang }))
            .send()
            .await
            .context("POST /api/places")?;
        let status = res.status();
        let v: serde_json::Value = res.json().await.unwrap_or_default();
        if !status.is_success() {
            let code = v["error"].as_str().unwrap_or("place");
            if code == "limit" {
                if let Some(max) = v["max"].as_u64() {
                    return Err(anyhow!("limit:{max}"));
                }
            }
            return Err(anyhow!("{code}"));
        }
        v["address"]
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| anyhow!("place"))
    }

    /// The public servers, those with people first (`GET /api/places`), or those a search finds.
    pub async fn public_places(&self, query: &str) -> Result<Vec<PublicPlace>> {
        #[derive(serde::Deserialize)]
        struct Answer {
            places: Vec<PublicPlace>,
        }
        let mut url = url::Url::parse(&format!("{}/api/places", self.front_url.trim_end_matches('/')))?;
        if !query.is_empty() {
            url.query_pairs_mut().append_pair("q", query);
        }
        let res = self.client.get(url).timeout(Duration::from_secs(8)).send().await.context("GET /api/places")?;
        Ok(res.error_for_status()?.json::<Answer>().await.context("parse /api/places")?.places)
    }

    /// We leave a space (`POST <space>/api/leave` with our pass): refused (`owner`) to whoever leads it.
    pub async fn leave_place(&self, base: &str, lang: &str) -> Result<()> {
        let pass = self.get_pass(base, lang).await?;
        let url = format!("{}/api/leave", base.trim_end_matches('/'));
        let res = self.client.post(&url).body(pass).send().await.context("POST /api/leave")?;
        match res.status().as_u16() {
            200..=299 => Ok(()),
            403 => Err(anyhow!("owner")),
            other => Err(anyhow!("leave ({other})")),
        }
    }

    pub async fn front_info(&self) -> Result<FrontInfo> {
        let url = format!("{}/api/info", self.front_url);
        let res = self.client.get(&url).send().await.context("GET front /api/info")?;
        Ok(res.json().await?)
    }

    /// Fetch multi-server Home Catch-up (`GET {front_url}/api/home/catchup`, falling back to
    /// `GET {fallback_base}/api/home/catchup` for standalone self-hosted servers).
    /// Returns `(response, from_fallback)`.
    pub async fn fetch_catchup(
        &self,
        fallback_base: &str,
        fallback_upload_token: Option<&str>,
        server_filter: Option<&str>,
    ) -> Result<(HomeCatchupResponse, bool)> {
        if self.current_cookie().is_some() && !self.front_url.trim().is_empty() {
            if let Ok(pass) = self.get_pass(&self.front_url, "fr").await {
                let mut url = url::Url::parse(&format!(
                    "{}/api/home/catchup",
                    self.front_url.trim_end_matches('/')
                ))?;
                {
                    let mut pairs = url.query_pairs_mut();
                    pairs.append_pair("limit", "40");
                    if let Some(slug) = server_filter.filter(|s| !s.trim().is_empty()) {
                        pairs.append_pair("server", slug);
                    }
                }
                if let Ok(res) = self
                    .client
                    .get(url)
                    .timeout(Duration::from_secs(10))
                    .header("authorization", format!("Bearer {pass}"))
                    .send()
                    .await
                {
                    if res.status().is_success() {
                        return Ok((res.json().await?, false));
                    }
                }
            }
        }
        let Some(token) = fallback_upload_token.filter(|t| !t.trim().is_empty()) else {
            return Err(anyhow!("catchup requires auth"));
        };
        let url = format!("{}/api/home/catchup?limit=40", fallback_base.trim_end_matches('/'));
        let res = self
            .client
            .get(&url)
            .timeout(Duration::from_secs(10))
            .header("authorization", format!("Bearer {token}"))
            .send()
            .await
            .context("fetch catchup")?;
        if !res.status().is_success() {
            let status = res.status();
            let text = res.text().await.unwrap_or_default();
            return Err(anyhow!("catchup failed ({status}): {text}"));
        }
        Ok((res.json().await?, true))
    }
}
