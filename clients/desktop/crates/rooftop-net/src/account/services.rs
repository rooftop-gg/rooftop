//! Calls to services: telemetry, errors, GIFs, link previews, uploads, translation, feedback, audio incidents.
use super::*;
use rooftop_core::event_log::{self, Noted};

/// What Windows noted, asked on a thread of its own: a log that never answers holds back neither the report nor a quit.
async fn last_end_noted(from_secs: u64, to_secs: u64) -> Noted {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let _ = std::thread::Builder::new().name("rooftop-event-log".to_string()).spawn(move || {
        let _ = tx.send(event_log::last_end(from_secs, to_secs));
    });
    match tokio::time::timeout(Duration::from_secs(5), rx).await {
        Ok(Ok(noted)) => noted,
        _ => Noted::Unread,
    }
}

impl RooftopHttp {
    pub async fn send_telemetry(&self, event: &str, detail: &str) {
        if self.front_url.is_empty() || event.is_empty() {
            return;
        }
        let Ok(token) = self.get_pass(&self.front_url, "fr").await else {
            return;
        };
        let system = if cfg!(target_os = "windows") {
            "native-win32"
        } else if cfg!(target_os = "macos") {
            "native-darwin"
        } else {
            "native-linux"
        };
        let url = format!("{}/api/telemetry", self.front_url);
        let payload = serde_json::json!({
            "event": event,
            "system": system,
            "detail": detail,
        })
        .to_string();
        let _ = self
            .client
            .post(&url)
            .timeout(Duration::from_secs(5))
            .header("authorization", format!("Bearer {token}"))
            .header("content-type", "text/plain")
            .body(payload)
            .send()
            .await;
    }

    /// Flush any persisted crash (`panic`, `native_crash`, or `dirty_exit`) from disk.
    /// Deletes `pending_crash.json` ONLY after the server confirms delivery with HTTP 2xx.
    pub fn flush_pending_crash_async(&self) {
        if !should_report_to_front(&self.front_url) {
            return;
        }
        let Some(dir) = rooftop_core::crash_guard::active_or_default_dir() else {
            return;
        };
        let Some(mut pending) = rooftop_core::crash_guard::read_valid_pending_crash(
            &dir,
            rooftop_core::crash_guard::now_epoch_secs(),
        ) else {
            return;
        };
        let client = self.client.clone();
        let url = format!("{}/api/report", self.front_url);
        tokio::spawn(async move {
            let flushed = pending.clone();
            if pending.opened_at_secs > 0 {
                let noted = last_end_noted(pending.opened_at_secs, pending.created_at_secs).await;
                pending.add_noted(&noted);
            }
            let clean = scrub_error_report_message(&pending.message);
            if clean.is_empty() {
                rooftop_core::crash_guard::clear_pending_crash_in(&dir);
                return;
            }
            let payload = build_error_report_json_with_meta(
                &pending.where_tag,
                &clean,
                &pending.version,
                &pending.system,
            );
            if let Ok(res) = client
                .post(&url)
                .timeout(Duration::from_secs(6))
                .header("content-type", "text/plain")
                .body(payload)
                .send()
                .await
            {
                // This session may have crashed in its turn meanwhile: its own report stays.
                let left = rooftop_core::crash_guard::read_valid_pending_crash(
                    &dir,
                    rooftop_core::crash_guard::now_epoch_secs(),
                );
                if res.status().is_success() && left.as_ref() == Some(&flushed) {
                    rooftop_core::crash_guard::clear_pending_crash_in(&dir);
                }
            }
        });
    }

    /// Fire-and-forget deduplicated client error report to `{front_url}/api/report` (same Zenhook
    /// errors channel Electron uses in `electron/main.ts:526`). Never runs against loopback/test
    /// servers, strips query/fragment tokens, and deduplicates identical `(where, prefix)` errors
    /// for 10 minutes per client so network loops never flood the errors channel.
    pub fn report_error_async(&self, where_tag: &'static str, message: impl Into<String>) {
        if !should_report_to_front(&self.front_url) {
            return;
        }
        let clean = scrub_error_report_message(&message.into());
        if clean.is_empty() {
            return;
        }
        let dedup_key = report_dedup_key(where_tag, &clean);
        {
            let mut seen = self.error_report_seen.lock();
            let now = Instant::now();
            if seen
                .get(&dedup_key)
                .is_some_and(|at| now.duration_since(*at) < Duration::from_secs(600))
            {
                return;
            }
            if seen.len() >= 64 {
                seen.retain(|_, at| now.duration_since(*at) < Duration::from_secs(600));
                if seen.len() >= 64 {
                    seen.clear();
                }
            }
            seen.insert(dedup_key, now);
        }
        let client = self.client.clone();
        let url = format!("{}/api/report", self.front_url);
        let payload = build_error_report_json(where_tag, &clean);
        tokio::spawn(async move {
            let _ = client
                .post(&url)
                .timeout(Duration::from_secs(5))
                .header("content-type", "text/plain")
                .body(payload)
                .send()
                .await;
        });
    }

    pub async fn search_gifs_on(&self, base_url: &str, query: &str, lang: &str) -> Result<Vec<Gif>> {
        let origin = base_url.trim().trim_end_matches('/');
        let mut url = url::Url::parse(&format!("{origin}/api/gifs"))?;
        url.query_pairs_mut()
            .append_pair("q", query.trim())
            .append_pair("lang", lang);
        let res = self.client.get(url).send().await?;
        if !res.status().is_success() {
            return Ok(Vec::new());
        }
        let v: serde_json::Value = res.json().await.unwrap_or_default();
        Ok(serde_json::from_value(v["gifs"].clone()).unwrap_or_default())
    }

    pub async fn link_preview_on(&self, base_url: &str, target: &str) -> Result<Option<LinkPreview>> {
        let origin = base_url.trim().trim_end_matches('/');
        let mut url = url::Url::parse(&format!("{origin}/api/preview"))?;
        url.query_pairs_mut().append_pair("url", target);
        let res = self.client.get(url).send().await?;
        if !res.status().is_success() {
            return Ok(None);
        }
        let val: serde_json::Value = match res.json().await {
            Ok(v) => v,
            Err(_) => return Ok(None),
        };
        // `server/services/preview.ts` wraps payload in `{"preview": {...}}` (null when unavailable).
        let inner = match val.get("preview") {
            Some(p) if p.is_null() => return Ok(None),
            Some(p) => p.clone(),
            None => val,
        };
        let mut lp: LinkPreview = match serde_json::from_value(inner) {
            Ok(p) => p,
            Err(_) => return Ok(None),
        };
        if lp.url.is_empty() {
            lp.url = target.to_string();
        }
        if lp.site.is_none() {
            lp.site = lp.domain.clone();
        }
        if lp.title.is_none()
            && lp.description.is_none()
            && lp.image.is_none()
            && lp.author.is_none()
            && lp.handle.is_none()
            && lp.avatar.is_none()
        {
            return Ok(None);
        }
        Ok(Some(lp))
    }

    pub async fn upload_file(
        &self,
        base_url: &str,
        is_home: bool,
        upload_token: &str,
        bytes: Vec<u8>,
        filename: &str,
        content_type: &str,
        width: u32,
        height: u32,
    ) -> Result<FileRef> {
        self.upload_file_with_progress(
            base_url,
            is_home,
            upload_token,
            bytes,
            filename,
            content_type,
            width,
            height,
            |_, _| {},
        )
        .await
    }

    /// Upload an opaque client-side AES-256-GCM encrypted blob (`?encrypted=1`) to Home or Place.
    /// When the server exposes R2 presigned PUT (`?encrypted=1&presign=1`), streams the ciphertext
    /// straight to Cloudflare R2 so large encrypted clips/videos never touch VPS bandwidth; falls
    /// back seamlessly to direct POST on self-hosted servers without R2.
    pub async fn upload_encrypted_blob(
        &self,
        base_url: &str,
        is_home: bool,
        upload_token: &str,
        ciphertext: Vec<u8>,
    ) -> Result<FileRef> {
        let base_path = if is_home { "/api/home/files" } else { "/api/files" };
        let origin = base_url.trim_end_matches('/');

        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct EncPartSpec {
            part_number: u32,
            size: u64,
            put_url: String,
        }

        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct PresignReply {
            #[serde(default)]
            direct: bool,
            #[serde(default)]
            multipart: bool,
            #[serde(default)]
            id: String,
            #[serde(default)]
            upload_id: String,
            #[serde(default)]
            put_url: String,
            #[serde(default)]
            headers: std::collections::HashMap<String, String>,
            #[serde(default)]
            part_size: u64,
            #[serde(default)]
            parts: Vec<EncPartSpec>,
            #[serde(default)]
            expires_at: u64,
            #[serde(default)]
            confirm_token: String,
        }

        // Only negotiate direct-to-R2 presigned PUT (or multipart >= 16 MiB) for meaningful payloads (>= 64 KB)
        // so encrypted video/clip bytes stay off the VPS.
        const MULTIPART_THRESHOLD: usize = 16 * 1024 * 1024;
        if ciphertext.len() >= 64 * 1024 {
            let wants_mp = ciphertext.len() >= MULTIPART_THRESHOLD;
            let presign_url = format!("{origin}{base_path}?encrypted=1&presign=1");
            if let Ok(pre_res) = self
                .transfer_client
                .post(&presign_url)
                .timeout(Duration::from_secs(20))
                .header("authorization", format!("Bearer {upload_token}"))
                .json(&serde_json::json!({ "size": ciphertext.len(), "multipart": wants_mp }))
                .send()
                .await
            {
                if pre_res.status().is_success() {
                    if let Ok(grant) = pre_res.json::<PresignReply>().await {
                        if grant.direct && grant.multipart && !grant.upload_id.is_empty() && !grant.parts.is_empty() && grant.part_size > 0 {
                            let abort_enc = || {
                                let abort_url = format!("{origin}{base_path}?encrypted=1&abort=1");
                                let client = self.transfer_client.clone();
                                let tok = upload_token.to_string();
                                let body = serde_json::json!({
                                    "id": grant.id,
                                    "uploadId": grant.upload_id,
                                    "size": ciphertext.len(),
                                    "expiresAt": grant.expires_at,
                                    "confirmToken": grant.confirm_token,
                                });
                                async move {
                                    let _ = client
                                        .post(&abort_url)
                                        .timeout(Duration::from_secs(15))
                                        .header("authorization", format!("Bearer {tok}"))
                                        .json(&body)
                                        .send()
                                        .await;
                                }
                            };
                            let mut completed: Vec<serde_json::Value> = Vec::with_capacity(grant.parts.len());
                            let mut mp_err: Option<anyhow::Error> = None;
                            for part in &grant.parts {
                                let start = (u64::from(part.part_number - 1) * grant.part_size) as usize;
                                let end = (start + part.size as usize).min(ciphertext.len());
                                let slice = ciphertext[start..end].to_vec();
                                let mut put_url = part.put_url.clone();
                                let mut part_etag: Option<String> = None;
                                for attempt in 0..3u32 {
                                    let res = self
                                        .transfer_client
                                        .put(&put_url)
                                        .timeout(Duration::from_secs(180))
                                        .header(reqwest::header::CONTENT_LENGTH, slice.len() as u64)
                                        .body(slice.clone())
                                        .send()
                                        .await;
                                    match res {
                                        Ok(r) if r.status().is_success() => {
                                            if let Some(et) = r.headers().get("etag").and_then(|v| v.to_str().ok()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
                                                part_etag = Some(et);
                                                break;
                                            }
                                            mp_err = Some(anyhow!("missing encrypted part etag"));
                                        }
                                        Ok(r) if matches!(r.status().as_u16(), 400 | 403) && attempt < 2 => {
                                            let renew_url = format!("{origin}{base_path}?encrypted=1&presign_part=1");
                                            if let Ok(rr) = self
                                                .transfer_client
                                                .post(&renew_url)
                                                .timeout(Duration::from_secs(20))
                                                .header("authorization", format!("Bearer {upload_token}"))
                                                .json(&serde_json::json!({
                                                    "id": grant.id,
                                                    "uploadId": grant.upload_id,
                                                    "size": ciphertext.len(),
                                                    "expiresAt": grant.expires_at,
                                                    "confirmToken": grant.confirm_token,
                                                    "partNumber": part.part_number,
                                                }))
                                                .send()
                                                .await
                                            {
                                                if let Ok(v) = rr.json::<serde_json::Value>().await {
                                                    if let Some(u) = v.get("putUrl").and_then(|s| s.as_str()) {
                                                        put_url = u.to_string();
                                                    }
                                                }
                                            }
                                        }
                                        Ok(r) => mp_err = Some(anyhow!("encrypted part {} failed ({})", part.part_number, r.status())),
                                        Err(e) => mp_err = Some(anyhow!("encrypted part {} network error: {e}", part.part_number)),
                                    }
                                    if attempt < 2 {
                                        tokio::time::sleep(Duration::from_millis(600 * u64::from(attempt + 1))).await;
                                    }
                                }
                                if let Some(etag) = part_etag {
                                    mp_err = None;
                                    completed.push(serde_json::json!({ "partNumber": part.part_number, "etag": etag }));
                                } else {
                                    break;
                                }
                            }
                            if let Some(err) = mp_err {
                                abort_enc().await;
                                return Err(err);
                            }
                            let confirm_url = format!("{origin}{base_path}?encrypted=1&confirm=1");
                            let conf_res = self
                                .transfer_client
                                .post(&confirm_url)
                                .timeout(Duration::from_secs(60))
                                .header("authorization", format!("Bearer {upload_token}"))
                                .json(&serde_json::json!({
                                    "id": grant.id,
                                    "uploadId": grant.upload_id,
                                    "size": ciphertext.len(),
                                    "expiresAt": grant.expires_at,
                                    "confirmToken": grant.confirm_token,
                                    "parts": completed,
                                }))
                                .send()
                                .await;
                            match conf_res {
                                Ok(r) if r.status().is_success() => return Ok(r.json().await?),
                                Ok(r) => {
                                    let status = r.status();
                                    let text = r.text().await.unwrap_or_default();
                                    abort_enc().await;
                                    return Err(anyhow!("confirm encrypted multipart failed ({status}): {text}"));
                                }
                                Err(e) => {
                                    abort_enc().await;
                                    return Err(anyhow!("confirm encrypted multipart: {e}"));
                                }
                            }
                        }
                        if grant.direct && !grant.put_url.is_empty() && !grant.id.is_empty() {
                            let mut put = self
                                .transfer_client
                                .put(&grant.put_url)
                                .timeout(Duration::from_secs(300));
                            for (k, v) in &grant.headers {
                                put = put.header(k.as_str(), v.as_str());
                            }
                            let put_res = put
                                .body(ciphertext.clone())
                                .send()
                                .await
                                .context("direct R2 encrypted upload")?;
                            if put_res.status().is_success() {
                                let confirm_url = format!("{origin}{base_path}?encrypted=1&confirm=1");
                                let conf_res = self
                                    .transfer_client
                                    .post(&confirm_url)
                                    .timeout(Duration::from_secs(30))
                                    .header("authorization", format!("Bearer {upload_token}"))
                                    .json(&serde_json::json!({
                                        "id": grant.id,
                                        "size": ciphertext.len(),
                                        "expiresAt": grant.expires_at,
                                        "confirmToken": grant.confirm_token,
                                    }))
                                    .send()
                                    .await
                                    .context("confirm direct encrypted upload")?;
                                if conf_res.status().is_success() {
                                    return Ok(conf_res.json().await?);
                                }
                                let status = conf_res.status();
                                let text = conf_res.text().await.unwrap_or_default();
                                return Err(anyhow!("confirm encrypted upload failed ({status}): {text}"));
                            }
                            // If R2 PUT failed transiently, fall through to direct POST fallback only on 5xx/network;
                            // surface explicit client errors immediately.
                            let put_status = put_res.status();
                            if put_status.is_client_error() {
                                let text = put_res.text().await.unwrap_or_default();
                                return Err(anyhow!("direct storage upload failed ({put_status}): {text}"));
                            }
                        }
                    }
                } else if matches!(pre_res.status().as_u16(), 401 | 403 | 413 | 429 | 507) {
                    let status = pre_res.status();
                    let text = pre_res.text().await.unwrap_or_default();
                    return Err(anyhow!("upload encrypted blob failed ({status}): {text}"));
                }
            }
        }

        let url = format!("{origin}{base_path}?encrypted=1");
        let res = self
            .transfer_client
            .post(url)
            .timeout(Duration::from_secs(180))
            .header("authorization", format!("Bearer {upload_token}"))
            .header("content-type", "application/octet-stream")
            .body(ciphertext)
            .send()
            .await
            .context("upload encrypted blob")?;
        if !res.status().is_success() {
            let status = res.status();
            let text = res.text().await.unwrap_or_default();
            return Err(anyhow!("upload encrypted blob failed ({status}): {text}"));
        }
        Ok(res.json().await?)
    }

    /// Upload a normalized <= 5 s mono 48 kHz Soundbox WAV to `/api/home/files?sound` (matching `src/runtime/home.ts`).
    pub async fn upload_sound(
        &self,
        base_url: &str,
        upload_token: &str,
        wav_bytes: Vec<u8>,
    ) -> Result<FileRef> {
        let url = format!("{}/api/home/files?sound", base_url.trim_end_matches('/'));
        let wav = bytes::Bytes::from(wav_bytes);
        let mut waits = UNCHECKED_WAITS.iter();
        loop {
            let res = self
                .transfer_client
                .post(&url)
                .timeout(Duration::from_secs(60))
                .header("authorization", format!("Bearer {upload_token}"))
                .header("content-type", "audio/wav")
                .body(wav.clone())
                .send()
                .await
                .context("upload sound")?;
            if res.status().is_success() {
                return Ok(res.json().await?);
            }
            let status = res.status();
            let text = res.text().await.unwrap_or_default();
            match waits.next() {
                Some(wait) if is_unchecked_upload(&text) => tokio::time::sleep(*wait).await,
                _ => return Err(anyhow!("upload sound failed ({status}): {text}")),
            }
        }
    }

    /// Translate a single chat message via `/api/translate` (OpenAI-compatible server proxy).
    pub async fn translate_text(
        &self,
        server_base: &str,
        lang: &str,
        text: &str,
        target_lang: &str,
    ) -> Result<TranslateReply> {
        let pass = self.translate_pass(lang).await?;
        self.post_translation(pass, server_base, text, target_lang).await
    }

    /// The pass a translation is asked with; none without an account.
    pub async fn translate_pass(&self, lang: &str) -> Result<Option<String>> {
        if self.current_cookie().is_none() {
            return Ok(None);
        }
        self.get_pass(&self.front_url, lang).await.map(Some).map_err(|_| anyhow!("auth"))
    }

    /// Sends `text` to the server in clear, at once: what may take a while ([`Self::translate_pass`]) is done before.
    pub async fn post_translation(
        &self,
        pass: Option<String>,
        server_base: &str,
        text: &str,
        target_lang: &str,
    ) -> Result<TranslateReply> {
        let target_base = if pass.is_some() {
            self.front_url.as_str()
        } else {
            server_base
        };
        let url = format!("{}/api/translate", target_base.trim_end_matches('/'));
        let payload = serde_json::json!({
            "text": text,
            "targetLang": target_lang,
        });
        let mut req = self.client.post(&url).json(&payload);
        if let Some(tok) = pass {
            req = req.header("authorization", format!("Bearer {tok}"));
        }
        let res = req.send().await?;
        let status = res.status();
        let body: serde_json::Value = res.json().await.unwrap_or_default();
        if !status.is_success() {
            let err = body.get("error").and_then(|v| v.as_str()).unwrap_or("failed");
            let reason = body.get("reason").and_then(|v| v.as_str()).unwrap_or("");
            if err == "quota_user" && reason == "burst" {
                return Err(anyhow!("quota_burst"));
            }
            return Err(anyhow!("{err}"));
        }
        let translated = body
            .get("text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let same_language = body
            .get("sameLanguage")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        Ok(TranslateReply {
            text: translated,
            same_language,
        })
    }

    pub async fn send_feedback(
        &self,
        server_base: &str,
        id: &str,
        text: &str,
        version: &str,
        lang: &str,
        image_data_urls: &[String],
        video_data_url: Option<&str>,
        diagnostics: Option<&str>,
        spoken: bool,
    ) -> Result<()> {
        let is_loopback_target = reqwest::Url::parse(server_base)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
            .is_some_and(|h| h == "127.0.0.1" || h == "localhost" || h == "::1" || h == "[::1]");
        let (target_base, pass) = if self.current_cookie().is_some() {
            // Never fall back to a viewed third-party/self-hosted server when authenticated to Rooftop:
            // screenshots and diagnostics must only ever go to the canonical front host.
            let tok = self
                .get_pass(&self.front_url, lang)
                .await
                .context("failed to authenticate feedback request with Rooftop")?;
            (self.front_url.as_str(), Some(tok))
        } else if super::is_trusted_rooftop_host(server_base, &self.front_url) || is_loopback_target {
            (server_base, None)
        } else {
            return Err(anyhow!(
                "refused to send Rooftop feedback and diagnostics to untrusted server host"
            ));
        };
        let url = format!("{}/api/feedback", target_base.trim_end_matches('/'));
        let mut payload = serde_json::json!({
            // The same from one try to the next: the server files it once.
            "id": id,
            "text": text,
            "version": version,
            "platform": format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
            "view": "native-gpui",
            "source": "native",
            "spoken": spoken,
        });
        if let Some(obj) = payload.as_object_mut() {
            // Send screenshots once via `shots` (server reads `shots` first; omitting duplicate `shot` avoids
            // doubling payload size and hitting short timeouts on slow/Windows links).
            if !image_data_urls.is_empty() {
                let arr: Vec<serde_json::Value> = image_data_urls
                    .iter()
                    .map(|s| serde_json::Value::String(s.clone()))
                    .collect();
                obj.insert("shots".to_string(), serde_json::Value::Array(arr));
            }
            if let Some(vid) = video_data_url {
                if !vid.is_empty() {
                    obj.insert("video".to_string(), serde_json::Value::String(vid.to_string()));
                }
            }
            if let Some(diag) = diagnostics {
                if !diag.is_empty() {
                    obj.insert(
                        "diagnostics".to_string(),
                        serde_json::Value::String(diag.to_string()),
                    );
                }
            }
        }
        // Use the long-timeout `transfer_client` (30s) and retry once with a fresh connection on stale
        // pooled-socket resets or transient 502/503/504 rollouts (never retrying after a read timeout
        // to avoid duplicate submissions or long hangs).
        let mut last_err: Option<anyhow::Error> = None;
        for attempt in 0..2usize {
            let mut req = self
                .transfer_client
                .post(&url)
                .timeout(Duration::from_secs(30))
                .json(&payload);
            if let Some(tok) = pass.as_deref() {
                req = req.header("authorization", format!("Bearer {tok}"));
            }
            if attempt > 0 {
                req = req.header("connection", "close");
            }
            match req.send().await {
                Ok(res) if res.status().is_success() => return Ok(()),
                Ok(res) => {
                    let status = res.status();
                    let retryable = matches!(status.as_u16(), 502 | 503 | 504);
                    last_err = Some(anyhow!("feedback_http_{}", status.as_u16()));
                    if !retryable || attempt == 1 {
                        break;
                    }
                }
                Err(err) => {
                    let is_timeout = err.is_timeout();
                    let kind = if is_timeout {
                        "feedback_timeout"
                    } else {
                        "feedback_network"
                    };
                    last_err = Some(anyhow!("{kind}: {err}"));
                    if is_timeout || attempt == 1 {
                        break;
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(600)).await;
        }
        Err(last_err.unwrap_or_else(|| anyhow!("feedback_network")))
    }

    /// Automatically report a critical non-benign native audio friction incident to the front hub
    /// (`POST {front_url}/api/audio-incident`) with Bearer pass auth and full diagnostics snapshot.
    pub async fn send_audio_incident(
        &self,
        kind: &str,
        detail: &str,
        version: &str,
        diagnostics: &str,
    ) -> Result<()> {
        let pass = if self.current_cookie().is_some() {
            self.get_pass(&self.front_url, "fr").await.ok()
        } else {
            None
        };
        let url = format!(
            "{}/api/audio-incident",
            self.front_url.trim_end_matches('/')
        );
        let payload = serde_json::json!({
            "kind": kind,
            "detail": detail,
            "version": version,
            "platform": format!("rust-{}-{}", std::env::consts::OS, std::env::consts::ARCH),
            "view": "native-gpui",
            "diagnostics": diagnostics,
        });
        let mut req = self
            .client
            .post(&url)
            .timeout(Duration::from_secs(15))
            .json(&payload);
        if let Some(tok) = pass.as_deref() {
            req = req.header("authorization", format!("Bearer {tok}"));
        }
        let res = req.send().await.context("send_audio_incident")?;
        if !res.status().is_success() {
            return Err(anyhow!("audio_incident_http_{}", res.status().as_u16()));
        }
        Ok(())
    }
}
