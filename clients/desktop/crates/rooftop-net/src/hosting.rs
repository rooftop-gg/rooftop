//! Owner-only self-hosted VPS management client (`/api/server/hosting*`).
//!
//! Strict isolation invariant: every call uses a fresh cookie-less HTTP client scoped strictly
//! to the standalone server's origin and authenticates ONLY with that server's Bearer token
//! (`welcome.upload` token). It NEVER reads, writes, or transmits `rooftop.gg` session cookies.

use anyhow::{Context, Result, anyhow};
use reqwest::header::{AUTHORIZATION, HeaderMap, HeaderValue};
use serde::Serialize;
use std::time::Duration;

use rooftop_core::protocol::{
    HostingAuthMethods, HostingSmtpConfig, HostingSnapshot, HostingUploadLimit, app_version,
};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostingSmtpSaveRequest {
    pub host: String,
    pub port: u16,
    pub secure: bool,
    #[serde(rename = "requireTLS")]
    pub require_tls: bool,
    pub from: String,
    pub user: String,
    pub pass: String,
    pub clear_pass: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct HostingAuthSavePayload {
    email_code: bool,
    email_password: bool,
    passkey: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
struct HostingBanPayload {
    on: bool,
}

fn hosting_client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(20))
        .user_agent(format!("Rooftop/{}", app_version()))
        .build()
        .context("build hosting client")
}

fn hosting_headers(token: &str, lang: &str) -> Result<HeaderMap> {
    let mut h = HeaderMap::new();
    let bearer = HeaderValue::from_str(&format!("Bearer {}", token.trim()))
        .context("invalid bearer token header")?;
    h.insert(AUTHORIZATION, bearer);
    if let Ok(v) = HeaderValue::from_str(&crate::account::RooftopHttp::device_header_value()) {
        h.insert("x-rooftop-device", v);
    }
    if let Ok(v) = HeaderValue::from_str(lang) {
        h.insert("x-lang", v);
    }
    Ok(h)
}

fn canonical_base(base: &str) -> Result<String> {
    let trimmed = base.trim().trim_end_matches('/');
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        Ok(trimmed.to_string())
    } else {
        rooftop_core::store::canonical_custom_server_url(base)
            .ok_or_else(|| anyhow!("invalid_server"))
    }
}

fn parse_error(status: u16, body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(msg) = v
            .get("error")
            .or_else(|| v.get("message"))
            .and_then(|x| x.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return msg.to_string();
        }
    }
    match status {
        401 => "unauthorized".to_string(),
        403 => "owner_required".to_string(),
        404 => "not_found".to_string(),
        429 => "busy".to_string(),
        _ => format!("http_{status}"),
    }
}

pub async fn fetch_hosting(base: &str, token: &str, lang: &str) -> Result<HostingSnapshot> {
    let origin = canonical_base(base)?;
    let client = hosting_client()?;
    let res = client
        .get(format!("{origin}/api/server/hosting"))
        .headers(hosting_headers(token, lang)?)
        .send()
        .await
        .context("GET /api/server/hosting")?;
    let status = res.status().as_u16();
    let body = res.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(anyhow!("{}", parse_error(status, &body)));
    }
    serde_json::from_str::<HostingSnapshot>(&body).context("parse HostingSnapshot")
}

pub async fn save_hosting_auth(
    base: &str,
    token: &str,
    lang: &str,
    auth: &HostingAuthMethods,
) -> Result<HostingAuthMethods> {
    let origin = canonical_base(base)?;
    let client = hosting_client()?;
    let payload = HostingAuthSavePayload {
        email_code: auth.email_code,
        email_password: auth.email_password,
        passkey: auth.passkey,
    };
    let res = client
        .post(format!("{origin}/api/server/hosting/auth-methods"))
        .headers(hosting_headers(token, lang)?)
        .json(&payload)
        .send()
        .await
        .context("POST /api/server/hosting/auth-methods")?;
    let status = res.status().as_u16();
    let body = res.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(anyhow!("{}", parse_error(status, &body)));
    }
    let v: serde_json::Value = serde_json::from_str(&body).context("parse auth-methods response")?;
    serde_json::from_value(v["authMethods"].clone()).context("parse updated HostingAuthMethods")
}

pub async fn save_hosting_upload_limit(
    base: &str,
    token: &str,
    lang: &str,
    max_mb: u32,
) -> Result<HostingUploadLimit> {
    let origin = canonical_base(base)?;
    let client = hosting_client()?;
    let res = client
        .post(format!("{origin}/api/server/hosting/upload-limit"))
        .headers(hosting_headers(token, lang)?)
        .json(&serde_json::json!({ "maxMb": max_mb }))
        .send()
        .await
        .context("POST /api/server/hosting/upload-limit")?;
    let status = res.status().as_u16();
    let body = res.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(anyhow!("{}", parse_error(status, &body)));
    }
    let v: serde_json::Value = serde_json::from_str(&body).context("parse upload-limit response")?;
    serde_json::from_value(v["uploadLimit"].clone()).context("parse updated HostingUploadLimit")
}

pub async fn save_hosting_smtp(
    base: &str,
    token: &str,
    lang: &str,
    req: &HostingSmtpSaveRequest,
) -> Result<HostingSmtpConfig> {
    let origin = canonical_base(base)?;
    let client = hosting_client()?;
    let res = client
        .post(format!("{origin}/api/server/hosting/smtp"))
        .headers(hosting_headers(token, lang)?)
        .json(req)
        .send()
        .await
        .context("POST /api/server/hosting/smtp")?;
    let status = res.status().as_u16();
    let body = res.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(anyhow!("{}", parse_error(status, &body)));
    }
    let v: serde_json::Value = serde_json::from_str(&body).context("parse smtp save response")?;
    serde_json::from_value(v["smtp"].clone()).context("parse updated HostingSmtpConfig")
}

pub async fn clear_hosting_smtp(
    base: &str,
    token: &str,
    lang: &str,
) -> Result<HostingSmtpConfig> {
    let origin = canonical_base(base)?;
    let client = hosting_client()?;
    let res = client
        .delete(format!("{origin}/api/server/hosting/smtp"))
        .headers(hosting_headers(token, lang)?)
        .send()
        .await
        .context("DELETE /api/server/hosting/smtp")?;
    let status = res.status().as_u16();
    let body = res.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(anyhow!("{}", parse_error(status, &body)));
    }
    let v: serde_json::Value = serde_json::from_str(&body).context("parse smtp clear response")?;
    serde_json::from_value(v["smtp"].clone()).context("parse cleared HostingSmtpConfig")
}

pub async fn test_hosting_smtp(
    base: &str,
    token: &str,
    lang: &str,
    to: &str,
) -> Result<()> {
    let origin = canonical_base(base)?;
    let client = hosting_client()?;
    let res = client
        .post(format!("{origin}/api/server/hosting/smtp/test"))
        .headers(hosting_headers(token, lang)?)
        .json(&serde_json::json!({ "to": to.trim() }))
        .send()
        .await
        .context("POST /api/server/hosting/smtp/test")?;
    let status = res.status().as_u16();
    let body = res.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(anyhow!("{}", parse_error(status, &body)));
    }
    Ok(())
}

pub async fn set_hosting_account_ban(
    base: &str,
    token: &str,
    lang: &str,
    id: &str,
    on: bool,
) -> Result<()> {
    let origin = canonical_base(base)?;
    let client = hosting_client()?;
    let encoded_id = url::form_urlencoded::byte_serialize(id.as_bytes()).collect::<String>();
    let res = client
        .post(format!("{origin}/api/server/hosting/accounts/{encoded_id}/ban"))
        .headers(hosting_headers(token, lang)?)
        .json(&HostingBanPayload { on })
        .send()
        .await
        .context("POST /api/server/hosting/accounts/:id/ban")?;
    let status = res.status().as_u16();
    let body = res.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(anyhow!("{}", parse_error(status, &body)));
    }
    Ok(())
}

pub async fn delete_hosting_account(
    base: &str,
    token: &str,
    lang: &str,
    id: &str,
) -> Result<()> {
    let origin = canonical_base(base)?;
    let client = hosting_client()?;
    let encoded_id = url::form_urlencoded::byte_serialize(id.as_bytes()).collect::<String>();
    let res = client
        .delete(format!("{origin}/api/server/hosting/accounts/{encoded_id}"))
        .headers(hosting_headers(token, lang)?)
        .send()
        .await
        .context("DELETE /api/server/hosting/accounts/:id")?;
    let status = res.status().as_u16();
    let body = res.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(anyhow!("{}", parse_error(status, &body)));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    /// Exact wire payload returned by `server/host/hosting.ts` (`shared/protocol/rooms.ts`).
    const CANONICAL_SERVER_SNAPSHOT: &str = r#"{
        "version": "3514",
        "url": "https://chat.example.com",
        "upgradeCommand": "cd ~/rooftop && docker compose pull && docker compose up -d",
        "authMethods": {"emailCode": true, "emailPassword": true, "passkey": true, "source": "admin"},
        "smtp": {"configured": true, "source": "admin", "host": "smtp.example.com", "port": 587, "secure": false, "user": "mailer", "hasPass": true, "from": "Rooftop <noreply@example.com>"},
        "health": {"online": 2, "voice": 1, "streaming": 0, "accounts": 3, "voiceReady": true, "voiceNodes": [{"id": "local", "label": "Local", "up": true, "latencyMs": 12, "rooms": 1, "participants": 1}]},
        "accounts": [{"id": "r-owner-1", "name": "Alex", "email": "alex@example.com", "createdAt": 1700000000000, "role": "owner", "banned": false, "online": true}]
    }"#;

    #[test]
    fn hosting_contract_matches_server_protocol_exactly() {
        let snap: HostingSnapshot =
            serde_json::from_str(CANONICAL_SERVER_SNAPSHOT).expect("decode canonical server snapshot");
        assert_eq!(snap.version, "3514");
        assert_eq!(snap.url, "https://chat.example.com");
        assert!(snap.auth_methods.email_password);
        assert!(snap.auth_methods.email_code);
        assert_eq!(snap.auth_methods.source, "admin");
        assert!(snap.smtp.configured);
        assert!(!snap.smtp.secure);
        assert!(snap.smtp.has_pass);
        assert!(snap.health.voice_ready);
        assert_eq!(snap.health.voice_nodes[0].id, "local");
        assert_eq!(snap.accounts[0].role, "owner");

        // Verify write wire payloads match `server/host/hosting.ts` + `server/services/mail.ts`.
        let smtp_json = serde_json::to_value(&HostingSmtpSaveRequest {
            host: "smtp.example.com".into(),
            port: 465,
            secure: true,
            require_tls: false,
            from: "Rooftop <noreply@example.com>".into(),
            user: "mailer".into(),
            pass: "secret".into(),
            clear_pass: false,
        })
        .unwrap();
        assert_eq!(smtp_json["secure"], true);
        assert_eq!(smtp_json["requireTLS"], false);
        assert_eq!(smtp_json["pass"], "secret");
        assert_eq!(smtp_json["clearPass"], false);
        assert!(smtp_json.get("security").is_none());
        assert!(smtp_json.get("password").is_none());

        let ban_json = serde_json::to_value(&HostingBanPayload { on: true }).unwrap();
        assert_eq!(ban_json, serde_json::json!({ "on": true }));
    }

    #[tokio::test]
    async fn net_loopback_hosting_client_uses_only_bearer_token_and_decodes_snapshot() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = sock.read(&mut buf).await.unwrap_or(0);
            let raw = String::from_utf8_lossy(&buf[..n]).to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{CANONICAL_SERVER_SNAPSHOT}",
                CANONICAL_SERVER_SNAPSHOT.len()
            );
            let _ = sock.write_all(resp.as_bytes()).await;
            raw
        });

        let snap = fetch_hosting(&format!("http://127.0.0.1:{port}"), "tok_upload_123", "en")
            .await
            .expect("fetch hosting snapshot");
        let raw_req = server.await.unwrap();
        assert!(
            raw_req.contains("authorization: Bearer tok_upload_123")
                || raw_req.contains("Authorization: Bearer tok_upload_123")
        );
        assert!(!raw_req.to_ascii_lowercase().contains("cookie:"));
        assert_eq!(snap.version, "3514");
        assert!(snap.smtp.has_pass);
    }
}
