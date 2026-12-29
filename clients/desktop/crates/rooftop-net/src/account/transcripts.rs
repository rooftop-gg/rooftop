//! The call that turns a spoken feedback note into words.
use super::*;

impl RooftopHttp {
    /// Sound of the feedback window, for the words in it. `path` is the shared module's, with what it asks.
    /// The front desk answers the account; without one, the server being visited does, by its older address.
    pub async fn feedback_words(&self, server_base: &str, path: &str, wav: Vec<u8>, timeout: Duration, lang: &str) -> Result<(u16, Vec<u8>)> {
        let is_loopback_target = reqwest::Url::parse(server_base)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
            .is_some_and(|h| h == "127.0.0.1" || h == "localhost" || h == "::1" || h == "[::1]");
        // `transfer_client`: a speech server waking up takes longer than the 12 s of the interactive API.
        let post = |url: String| {
            self.transfer_client
                .post(url)
                .timeout(timeout)
                .header("content-type", "application/octet-stream")
                .body(wav)
        };
        let req = if self.current_cookie().is_some() {
            // Never fall back to a viewed self-hosted server for dictated audio when signed in.
            let tok = self
                .get_pass(&self.front_url, lang)
                .await
                .context("failed to authenticate feedback transcription request")?;
            post(format!("{}{path}", self.front_url.trim_end_matches('/')))
                .header("authorization", format!("Bearer {tok}"))
        } else if super::is_trusted_rooftop_host(server_base, &self.front_url) || is_loopback_target {
            post(format!(
                "{}{}&kind=wav&commands=0",
                server_base.trim_end_matches('/'),
                path.replacen("/api/f/stt", "/api/feedback/stt", 1),
            ))
        } else {
            return Err(anyhow!(
                "refused to send dictated feedback audio to untrusted server host"
            ));
        };
        let res = req.send().await?;
        Ok((res.status().as_u16(), res.bytes().await?.to_vec()))
    }
}
