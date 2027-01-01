use anyhow::{Context, Result, anyhow};
use parking_lot::Mutex;
use reqwest::header::{COOKIE, DATE, HeaderMap, HeaderValue, ORIGIN, SET_COOKIE};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use rooftop_core::protocol::{FileRef, FrontInfo, Gif, LinkPreview, app_version, audience_of};

// One file per subject (they were here: what was private is pub(super)).
mod cookies;
mod account_calls;
mod place_calls;
mod self_host_auth;
pub use self::place_calls::{SelfHostAuthMethods, SelfHostProbe};
pub use self::self_host_auth::SelfHostAuthOutcome;
mod services;
mod transcripts;

/// True only for first-party Rooftop-operated space servers (`*.rooftop.gg` over HTTPS or hosted under
/// the configured front domain + scheme + port), never untrusted third-party self-hosted servers.
pub(super) fn is_trusted_rooftop_host(base: &str, front_url: &str) -> bool {
    let Ok(target) = reqwest::Url::parse(base.trim()) else {
        return false;
    };
    let Some(host) = target.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    if target.scheme() == "https" && (host == "rooftop.gg" || host.ends_with(".rooftop.gg")) {
        return true;
    }
    if let Ok(front) = reqwest::Url::parse(front_url.trim())
        && let Some(fhost) = front.host_str().map(|h| h.to_ascii_lowercase())
        && target.scheme() == front.scheme()
        && target.port_or_known_default() == front.port_or_known_default()
    {
        let domain = fhost.strip_prefix("new.").unwrap_or(&fhost);
        if !domain.is_empty() && (host == domain || host.ends_with(&format!(".{domain}"))) {
            return true;
        }
    }
    false
}

/// Chunk size fed into hyper/reqwest while streaming file uploads so progress callbacks
/// track real socket writes smoothly instead of jumping in coarse per-file steps.
pub const UPLOAD_CHUNK_SIZE: usize = 16 * 1024;

/// Waits before asking again a server that could not check a file: often back at once, and nobody has to know.
const UNCHECKED_WAITS: [Duration; 2] = [Duration::from_millis(1500), Duration::from_millis(4000)];

/// The server could not check the file, which says nothing against the file. A server from before the code says it in words.
pub fn is_unchecked_upload(refusal: &str) -> bool {
    refusal.contains("scan_unavailable") || refusal.contains("antivirus unavailable")
}

/// What a failed upload calls for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UploadFate {
    /// The file itself is refused: never again.
    Refused,
    /// We may not send files there: only someone's tap tries again.
    Forbidden,
    /// No answer, or a server that cannot take it for now (401: its next welcome gives a new ticket).
    Later,
}

/// Reads the words of a failed upload (« … failed (415 Unsupported Media Type): … »).
pub fn upload_fate(error: &str) -> UploadFate {
    let status = error.split_once("failed (").and_then(|(_, rest)| rest.get(..3)).and_then(|code| code.parse::<u16>().ok());
    match status {
        Some(400 | 413 | 415 | 422) => UploadFate::Refused,
        Some(401 | 408 | 429) | None => UploadFate::Later,
        Some(400..500) => UploadFate::Forbidden,
        Some(_) => UploadFate::Later,
    }
}

/// Maps `(sent_bytes, total_bytes)` to a monotonic percentage in `0..=99` while streaming,
/// reaching `100` only once the server confirms the upload (`finalized == true`).
pub fn compute_upload_percent(sent_bytes: u64, total_bytes: u64, finalized: bool) -> u8 {
    if finalized {
        return 100;
    }
    if total_bytes == 0 {
        return 0;
    }
    let clamped = sent_bytes.min(total_bytes);
    ((clamped.saturating_mul(100)) / total_bytes).min(99) as u8
}

struct ProgressByteBody<F> {
    data: bytes::Bytes,
    offset: usize,
    chunk_size: usize,
    on_progress: Arc<Mutex<F>>,
}

impl<F> Unpin for ProgressByteBody<F> {}

impl<F> http_body::Body for ProgressByteBody<F>
where
    F: FnMut(u64, u64) + Send + 'static,
{
    type Data = bytes::Bytes;
    type Error = std::io::Error;

    fn poll_frame(
        mut self: std::pin::Pin<&mut Self>,
        _cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<std::result::Result<http_body::Frame<Self::Data>, Self::Error>>> {
        let total = self.data.len();
        if self.offset >= total {
            return std::task::Poll::Ready(None);
        }
        let end = (self.offset + self.chunk_size).min(total);
        // Zero-copy slice backed by the single Bytes buffer.
        let chunk = self.data.slice(self.offset..end);
        self.offset = end;
        (self.on_progress.lock())(self.offset as u64, total as u64);
        std::task::Poll::Ready(Some(Ok(http_body::Frame::data(chunk))))
    }

    fn is_end_stream(&self) -> bool {
        self.offset >= self.data.len()
    }

    fn size_hint(&self) -> http_body::SizeHint {
        http_body::SizeHint::with_exact(self.data.len().saturating_sub(self.offset) as u64)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct AccountPrefs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme: Option<String>,
    #[serde(default, rename = "fontSize", skip_serializing_if = "Option::is_none")]
    pub font_size: Option<u8>,
    #[serde(default, rename = "chatStyleView", skip_serializing_if = "Option::is_none")]
    pub chat_style_view: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ambiance: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent: Option<String>,
}

impl AccountPrefs {
    pub fn is_empty(&self) -> bool {
        self.theme.is_none()
            && self.font_size.is_none()
            && self.chat_style_view.is_none()
            && self.ambiance.is_none()
            && self.accent.is_none()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AccountInfo {
    #[serde(default, rename = "signedIn")]
    pub signed_in: bool,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub lang: Option<String>,
    #[serde(default)]
    pub prefs: Option<AccountPrefs>,
    #[serde(default, rename = "sessionId")]
    pub session_id: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    /// What to ask when this account is deleted; absent, nothing is.
    #[serde(default)]
    pub goodbye: Option<Goodbye>,
}

/// The server asks why someone deletes their account.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Goodbye {
    /// Without an answer, one email really goes to this person.
    pub mail: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceEntry {
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub os: String,
    #[serde(default)]
    pub current: bool,
    #[serde(default)]
    pub online: bool,
    #[serde(default)]
    pub room: Option<String>,
    #[serde(default, rename = "lastSeen")]
    pub last_seen: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct TranslateReply {
    pub text: String,
    pub same_language: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct CatchupLiveMember {
    pub name: String,
    pub avatar: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct CatchupChannelItem {
    #[serde(rename = "serverSlug")]
    pub server_slug: String,
    #[serde(rename = "serverName")]
    pub server_name: String,
    #[serde(rename = "serverIcon")]
    pub server_icon: Option<String>,
    #[serde(rename = "channelId")]
    pub channel_id: String,
    #[serde(rename = "textChannelId")]
    pub text_channel_id: String,
    #[serde(rename = "channelName")]
    pub channel_name: String,
    #[serde(rename = "channelKind")]
    pub channel_kind: String,
    pub unread: u32,
    pub mentions: u32,
    pub muted: bool,
    #[serde(rename = "lastMessageId")]
    pub last_message_id: Option<u64>,
    #[serde(rename = "lastAt")]
    pub last_at: u64,
    #[serde(rename = "lastAuthor")]
    pub last_author: Option<String>,
    #[serde(rename = "lastAuthorAvatar")]
    pub last_author_avatar: Option<String>,
    #[serde(rename = "lastAuthorIsWebhook", default)]
    pub last_author_is_webhook: bool,
    #[serde(rename = "lastAuthorColor", default)]
    pub last_author_color: Option<String>,
    #[serde(rename = "lastSnippet")]
    pub last_snippet: Option<String>,
    #[serde(rename = "lastMediaKind")]
    pub last_media_kind: Option<String>,
    #[serde(rename = "lastMediaUrl")]
    pub last_media_url: Option<String>,
    #[serde(rename = "lastMediaCount")]
    pub last_media_count: Option<u32>,
    #[serde(rename = "unreadAuthors")]
    pub unread_authors: Option<u32>,
    #[serde(rename = "liveCount")]
    pub live_count: u32,
    #[serde(rename = "liveMembers")]
    pub live_members: Vec<CatchupLiveMember>,
}

/// A public server, as the list of them says it.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct PublicPlace {
    pub slug: String,
    pub name: String,
    pub address: String,
    pub icon: Option<String>,
    pub banner: Option<String>,
    pub about: Option<String>,
    pub online: u32,
    pub voice: u32,
    pub members: u32,
    pub rooms: u32,
    pub tags: Vec<String>,
    pub region: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct CatchupServerSummary {
    pub slug: String,
    pub name: String,
    pub icon: Option<String>,
    pub unread: u32,
    pub mentions: u32,
    #[serde(rename = "liveCount")]
    pub live_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct HomeCatchupResponse {
    pub items: Vec<CatchupChannelItem>,
    pub servers: Vec<CatchupServerSummary>,
    #[serde(rename = "totalUnread")]
    pub total_unread: u32,
    #[serde(rename = "totalMentions")]
    pub total_mentions: u32,
    #[serde(rename = "generatedAt")]
    pub generated_at: u64,
}

struct CachedPass {
    token: String,
    at: Instant,
}

struct CookieState {
    header: Option<String>,
    /// Monotonic jar-wide revision (bumped on any cookie mutation) so a stale 401/signedIn:false
    /// from an older cookie revision never wipes a freshly rotated session cookie.
    cookie_rev: u64,
    /// Per-cookie revision (`name -> cookie_rev` at last change) so a concurrent auxiliary cookie
    /// update (e.g. `locale`) never blocks a sibling response from applying a rotated session
    /// cookie, while stale updates to the same cookie name are still dropped.
    name_revs: HashMap<String, u64>,
    /// Bumped on sign-out, sign-in, server-authoritative session expiry (401 / `signedIn:false`),
    /// or full cookie jar clearing (`Some -> None`).
    auth_epoch: u64,
    /// Bumped ONLY on explicit `set_cookie` (sign-out / manual reset), so a background
    /// request clearing an expired cookie cannot cancel an in-flight `verify_otp` sign-in.
    signout_epoch: u64,
}

#[derive(Debug, PartialEq, Eq)]
enum SignInAbsorbErr {
    Cancelled(Option<String>),
    MissingCookie,
}

#[derive(Clone)]
pub struct RooftopHttp {
    pub client: reqwest::Client,
    /// Long-timeout HTTP client for large binary transfers (chat uploads, custom Soundbox clips)
    /// so slow connections never fail on the 12s API timeout.
    pub transfer_client: reqwest::Client,
    /// Redirect-free HTTP client for auto-updater manifests and artifacts so update endpoints can
    /// never be redirected across origins or downgraded to cleartext HTTP.
    pub updater_client: reqwest::Client,
    pub site_url: String,
    pub front_url: String,
    pub updates_url: String,
    cookie_state: Arc<Mutex<CookieState>>,
    auth_lock: Arc<tokio::sync::Mutex<()>>,
    cookie_dirty: Arc<AtomicBool>,
    pass_cache: Arc<Mutex<HashMap<String, CachedPass>>>,
    error_report_seen: Arc<Mutex<HashMap<String, Instant>>>,
}

fn parse_account_info(v: serde_json::Value) -> AccountInfo {
    let signed_in = v.get("signedIn").and_then(|x| x.as_bool()).unwrap_or(false);
    let name = v
        .get("name")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty());
    let email = v
        .get("email")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty());
    let lang = v.get("lang").and_then(|x| x.as_str()).map(|s| s.to_string());
    let prefs = v
        .get("prefs")
        .and_then(|x| serde_json::from_value::<AccountPrefs>(x.clone()).ok())
        .filter(|p| !p.is_empty());
    let session_id = v
        .get("sessionId")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());
    let error = v
        .get("error")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());
    let goodbye = v.get("goodbye").and_then(|x| serde_json::from_value(x.clone()).ok());
    AccountInfo {
        signed_in,
        name,
        email,
        lang,
        prefs,
        session_id,
        error,
        goodbye,
    }
}

impl RooftopHttp {
    pub fn new(site_url: String, front_url: String, updates_url: String, saved_cookie: Option<String>) -> Self {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(12))
            .user_agent(format!("RooftopNative/{}", app_version()))
            .build()
            .expect("build reqwest client");
        // Do NOT set `read_timeout` here: in reqwest 0.12 `read_timeout` is armed at `send()`
        // before upload body transmission finishes, which would abort slow large uploads.
        // Updater downloads enforce their own per-chunk stall timeout via `tokio::time::timeout`.
        let transfer_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(1800))
            .user_agent(format!("RooftopNative/{}", app_version()))
            .build()
            .expect("build reqwest transfer client");
        let updater_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(1800))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(format!("RooftopNative/{}", app_version()))
            .build()
            .expect("build reqwest updater client");
        Self {
            client,
            transfer_client,
            updater_client,
            site_url: site_url.trim_end_matches('/').to_string(),
            front_url: front_url.trim_end_matches('/').to_string(),
            updates_url: updates_url.trim_end_matches('/').to_string(),
            cookie_state: Arc::new(Mutex::new(CookieState {
                header: saved_cookie,
                cookie_rev: 0,
                name_revs: HashMap::new(),
                auth_epoch: 0,
                signout_epoch: 0,
            })),
            auth_lock: Arc::new(tokio::sync::Mutex::new(())),
            cookie_dirty: Arc::new(AtomicBool::new(false)),
            pass_cache: Arc::new(Mutex::new(HashMap::new())),
            error_report_seen: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn upload_file_with_progress<F>(
        &self,
        base_url: &str,
        is_home: bool,
        upload_token: &str,
        bytes: Vec<u8>,
        filename: &str,
        content_type: &str,
        width: u32,
        height: u32,
        on_progress: F,
    ) -> Result<FileRef>
    where
        F: FnMut(u64, u64) + Send + 'static,
    {
        self.upload_file_source_with_progress(
            base_url,
            is_home,
            upload_token,
            Some(bytes),
            None,
            filename,
            content_type,
            width,
            height,
            on_progress,
        )
        .await
    }

    /// Upload a public file from either in-memory `bytes` or a `disk_path` (streaming 8 MiB slices straight
    /// from disk without buffering 1100 MiB in RAM). Negotiates direct-to-R2 presigned PUT (>= 256 KiB non-image)
    /// and resumable S3/R2 multipart (>= 16 MiB), falling back cleanly to POST on self-hosted servers.
    #[allow(clippy::too_many_arguments)]
    pub async fn upload_file_source_with_progress<F>(
        &self,
        base_url: &str,
        is_home: bool,
        upload_token: &str,
        bytes: Option<Vec<u8>>,
        disk_path: Option<std::path::PathBuf>,
        filename: &str,
        content_type: &str,
        width: u32,
        height: u32,
        on_progress: F,
    ) -> Result<FileRef>
    where
        F: FnMut(u64, u64) + Send + 'static,
    {
        let origin = base_url.trim_end_matches('/');
        let path = if is_home { "/api/home/files" } else { "/api/files" };
        let total_len: u64 = if let Some(ref p) = disk_path {
            tokio::fs::metadata(p).await.context("stat upload file")?.len()
        } else {
            bytes.as_ref().map(|b| b.len() as u64).unwrap_or(0)
        };
        let on_progress = Arc::new(Mutex::new(on_progress));

        const DIRECT_THRESHOLD: u64 = 256 * 1024;
        const MULTIPART_THRESHOLD: u64 = 16 * 1024 * 1024;
        let is_image = content_type.starts_with("image/");

        if total_len >= DIRECT_THRESHOLD && !is_image {
            #[derive(serde::Deserialize)]
            struct PartSpec {
                #[serde(rename = "partNumber")]
                part_number: u32,
                size: u64,
                #[serde(rename = "putUrl")]
                put_url: String,
            }
            #[derive(serde::Deserialize)]
            struct PresignGrant {
                #[serde(default)]
                direct: bool,
                #[serde(default)]
                multipart: bool,
                #[serde(default)]
                id: String,
                #[serde(rename = "uploadId", default)]
                upload_id: String,
                #[serde(rename = "contentType", default)]
                content_type: String,
                #[serde(rename = "putUrl", default)]
                put_url: String,
                #[serde(rename = "partSize", default)]
                part_size: u64,
                #[serde(default)]
                parts: Vec<PartSpec>,
                #[serde(rename = "expiresAt", default)]
                expires_at: u64,
                #[serde(rename = "confirmToken", default)]
                confirm_token: String,
            }

            let presign_url = format!("{origin}{path}?presign=1");
            let wants_mp = total_len >= MULTIPART_THRESHOLD;
            if let Ok(pre_res) = self
                .transfer_client
                .post(&presign_url)
                .timeout(Duration::from_secs(30))
                .header("authorization", format!("Bearer {upload_token}"))
                .json(&serde_json::json!({
                    "size": total_len,
                    "name": filename,
                    "contentType": content_type,
                    "width": width,
                    "height": height,
                    "multipart": wants_mp,
                }))
                .send()
                .await
            {
                let status = pre_res.status();
                if matches!(status.as_u16(), 401 | 403 | 413 | 429 | 507) {
                    let text = pre_res.text().await.unwrap_or_default();
                    return Err(anyhow!("upload failed ({status}): {text}"));
                }
                if status.is_success() {
                    if let Ok(grant) = pre_res.json::<PresignGrant>().await {
                        if grant.direct && grant.multipart && !grant.upload_id.is_empty() && !grant.parts.is_empty() && grant.part_size > 0 {
                            let abort_mp = || {
                                let abort_url = format!("{origin}{path}?abort=1");
                                let client = self.transfer_client.clone();
                                let tok = upload_token.to_string();
                                let body = serde_json::json!({
                                    "id": grant.id,
                                    "uploadId": grant.upload_id,
                                    "size": total_len,
                                    "contentType": grant.content_type,
                                    "name": filename,
                                    "width": width,
                                    "height": height,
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
                            let mut open_disk = if let Some(ref p) = disk_path {
                                let f = tokio::fs::File::open(p).await.context("open upload file")?;
                                let meta = f.metadata().await.context("stat open upload file")?;
                                Some((f, meta.len(), meta.modified().ok()))
                            } else {
                                None
                            };
                            let mut completed: Vec<serde_json::Value> = Vec::with_capacity(grant.parts.len());
                            let mut uploaded_total: u64 = 0;
                            let mut mp_err: Option<anyhow::Error> = None;
                            for part in &grant.parts {
                                let offset = u64::from(part.part_number - 1) * grant.part_size;
                                let len = part.size.min(total_len.saturating_sub(offset)) as usize;
                                let slice_bytes = if let Some((ref mut f, _, _)) = open_disk {
                                    use tokio::io::{AsyncReadExt, AsyncSeekExt};
                                    if let Err(e) = f.seek(std::io::SeekFrom::Start(offset)).await {
                                        mp_err = Some(anyhow!("seek upload file: {e}"));
                                        break;
                                    }
                                    let mut buf = vec![0u8; len];
                                    if let Err(e) = f.read_exact(&mut buf).await {
                                        mp_err = Some(anyhow!("read upload part: {e}"));
                                        break;
                                    }
                                    buf
                                } else if let Some(ref b) = bytes {
                                    let s = offset as usize;
                                    let e = (s + len).min(b.len());
                                    b[s..e].to_vec()
                                } else {
                                    mp_err = Some(anyhow!("missing upload payload"));
                                    break;
                                };
                                let mut put_url = part.put_url.clone();
                                let mut part_etag: Option<String> = None;
                                for attempt in 0..3u32 {
                                    let res = self
                                        .transfer_client
                                        .put(&put_url)
                                        .timeout(Duration::from_secs(180))
                                        .header(reqwest::header::CONTENT_LENGTH, slice_bytes.len() as u64)
                                        .body(slice_bytes.clone())
                                        .send()
                                        .await;
                                    match res {
                                        Ok(r) if r.status().is_success() => {
                                            if let Some(et) = r.headers().get("etag").and_then(|v| v.to_str().ok()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
                                                part_etag = Some(et);
                                                break;
                                            }
                                            mp_err = Some(anyhow!("missing part etag"));
                                        }
                                        Ok(r) if matches!(r.status().as_u16(), 400 | 403) && attempt < 2 => {
                                            let renew_url = format!("{origin}{path}?presign_part=1");
                                            if let Ok(rr) = self
                                                .transfer_client
                                                .post(&renew_url)
                                                .timeout(Duration::from_secs(20))
                                                .header("authorization", format!("Bearer {upload_token}"))
                                                .json(&serde_json::json!({
                                                    "id": grant.id,
                                                    "uploadId": grant.upload_id,
                                                    "size": total_len,
                                                    "contentType": grant.content_type,
                                                    "name": filename,
                                                    "width": width,
                                                    "height": height,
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
                                        Ok(r) => {
                                            mp_err = Some(anyhow!("part {} failed ({})", part.part_number, r.status()));
                                        }
                                        Err(e) => {
                                            mp_err = Some(anyhow!("part {} network error: {e}", part.part_number));
                                        }
                                    }
                                    if attempt < 2 {
                                        tokio::time::sleep(Duration::from_millis(600 * u64::from(attempt + 1))).await;
                                    }
                                }
                                if let Some(etag) = part_etag {
                                    mp_err = None;
                                    uploaded_total = uploaded_total.saturating_add(slice_bytes.len() as u64);
                                    (on_progress.lock())(uploaded_total, total_len);
                                    completed.push(serde_json::json!({ "partNumber": part.part_number, "etag": etag }));
                                } else {
                                    break;
                                }
                            }
                            // Detect file mutation mid-upload before confirming so a modified local file never produces a corrupt hybrid object.
                            if mp_err.is_none() {
                                if let Some((ref f, init_len, init_mtime)) = open_disk {
                                    if let Ok(now_meta) = f.metadata().await {
                                        if now_meta.len() != init_len || (init_mtime.is_some() && now_meta.modified().ok() != init_mtime) {
                                            mp_err = Some(anyhow!("source file changed during upload"));
                                        }
                                    }
                                }
                            }
                            if let Some(err) = mp_err {
                                abort_mp().await;
                                return Err(err);
                            }
                            let confirm_url = format!("{origin}{path}?confirm=1");
                            let conf_res = self
                                .transfer_client
                                .post(&confirm_url)
                                .timeout(Duration::from_secs(180))
                                .header("authorization", format!("Bearer {upload_token}"))
                                .json(&serde_json::json!({
                                    "id": grant.id,
                                    "uploadId": grant.upload_id,
                                    "size": total_len,
                                    "contentType": grant.content_type,
                                    "name": filename,
                                    "width": width,
                                    "height": height,
                                    "expiresAt": grant.expires_at,
                                    "confirmToken": grant.confirm_token,
                                    "parts": completed,
                                }))
                                .send()
                                .await;
                            match conf_res {
                                Ok(r) if r.status().is_success() => return Ok(r.json().await?),
                                Ok(r) => {
                                    let st = r.status();
                                    let txt = r.text().await.unwrap_or_default();
                                    abort_mp().await;
                                    return Err(anyhow!("upload failed ({st}): {txt}"));
                                }
                                Err(e) => {
                                    abort_mp().await;
                                    return Err(anyhow!("confirm multipart upload: {e}"));
                                }
                            }
                        } else if grant.direct && !grant.put_url.is_empty() && !grant.id.is_empty() {
                            let put_bytes = if let Some(ref p) = disk_path {
                                tokio::fs::read(p).await.context("read direct upload file")?
                            } else {
                                bytes.clone().unwrap_or_default()
                            };
                            let data = bytes::Bytes::from(put_bytes);
                            let body = ProgressByteBody {
                                data,
                                offset: 0,
                                chunk_size: UPLOAD_CHUNK_SIZE,
                                on_progress: Arc::clone(&on_progress),
                            };
                            let put_res = self
                                .transfer_client
                                .put(&grant.put_url)
                                .timeout(Duration::from_secs(900))
                                .header("content-type", if grant.content_type.is_empty() { content_type } else { grant.content_type.as_str() })
                                .header(reqwest::header::CONTENT_LENGTH, total_len)
                                .body(reqwest::Body::wrap(body))
                                .send()
                                .await
                                .context("direct R2 put")?;
                            if put_res.status().is_success() {
                                let confirm_url = format!("{origin}{path}?confirm=1");
                                let conf_res = self
                                    .transfer_client
                                    .post(&confirm_url)
                                    .timeout(Duration::from_secs(180))
                                    .header("authorization", format!("Bearer {upload_token}"))
                                    .json(&serde_json::json!({
                                        "id": grant.id,
                                        "size": total_len,
                                        "contentType": grant.content_type,
                                        "name": filename,
                                        "width": width,
                                        "height": height,
                                        "expiresAt": grant.expires_at,
                                        "confirmToken": grant.confirm_token,
                                    }))
                                    .send()
                                    .await
                                    .context("confirm direct upload")?;
                                if conf_res.status().is_success() {
                                    return Ok(conf_res.json().await?);
                                }
                                let st = conf_res.status();
                                let txt = conf_res.text().await.unwrap_or_default();
                                return Err(anyhow!("upload failed ({st}): {txt}"));
                            }
                        }
                    }
                }
            }
        }

        // Fallback: standard HTTP POST to origin (images, small files, or self-hosted servers without R2).
        let raw_bytes = if let Some(b) = bytes {
            b
        } else if let Some(ref p) = disk_path {
            tokio::fs::read(p).await.context("read fallback upload file")?
        } else {
            return Err(anyhow!("missing upload payload"));
        };
        let mut url = url::Url::parse(&format!("{origin}{path}"))?;
        url.query_pairs_mut()
            .append_pair("name", filename)
            .append_pair("w", &width.to_string())
            .append_pair("h", &height.to_string());
        let data = bytes::Bytes::from(raw_bytes);
        let mut waits = UNCHECKED_WAITS.iter();
        loop {
            let body = ProgressByteBody {
                data: data.clone(),
                offset: 0,
                chunk_size: UPLOAD_CHUNK_SIZE,
                on_progress: Arc::clone(&on_progress),
            };
            let res = self
                .transfer_client
                .post(url.clone())
                .timeout(Duration::from_secs(300))
                .header("authorization", format!("Bearer {upload_token}"))
                .header("content-type", content_type)
                .header(reqwest::header::CONTENT_LENGTH, total_len)
                .body(reqwest::Body::wrap(body))
                .send()
                .await
                .context("upload file")?;
            if res.status().is_success() {
                return Ok(res.json().await?);
            }
            let status = res.status();
            let text = res.text().await.unwrap_or_default();
            match waits.next() {
                Some(wait) if is_unchecked_upload(&text) => tokio::time::sleep(*wait).await,
                _ => return Err(anyhow!("upload failed ({status}): {text}")),
            }
        }
    }

}

#[cfg(test)]
mod tests;

pub fn parse_otp_send_error(status: u16, body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(body) {
        let retry_after = v
            .get("retryAfter")
            .and_then(|n| n.as_u64())
            .filter(|&s| s > 0);
        if status == 429 {
            return match retry_after {
                Some(sec) => format!("busy:{sec}"),
                None => "busy".to_string(),
            };
        }
        if let Some(code) = v.get("error").and_then(|e| e.as_str()) {
            return match code {
                "disposable" => "disposable".to_string(),
                "no_mx" => "no_mx".to_string(),
                "invalid" => "invalid".to_string(),
                "busy" => match retry_after {
                    Some(sec) => format!("busy:{sec}"),
                    None => "busy".to_string(),
                },
                "down" => "down".to_string(),
                _ => "otp_failed".to_string(),
            };
        }
    }
    if status == 429 {
        "busy".to_string()
    } else if status == 400 {
        "invalid".to_string()
    } else {
        "otp_failed".to_string()
    }
}

pub fn parse_otp_verify_error(status: u16, body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(body) {
        let err = v.get("error").and_then(|e| e.as_str()).unwrap_or("");
        let code = v.get("code").and_then(|c| c.as_str()).unwrap_or("");
        let retry_after = v.get("retryAfter").and_then(|n| n.as_u64()).filter(|&s| s > 0);
        let attempts_left = v.get("attemptsLeft").and_then(|n| n.as_u64());
        if err == "expired" || code == "OTP_EXPIRED" {
            return "expired".to_string();
        }
        if err == "max_attempts" {
            return "max_attempts".to_string();
        }
        if status == 429 || err == "busy" {
            return match retry_after {
                Some(sec) => format!("busy:{sec}"),
                None => "busy".to_string(),
            };
        }
        if err == "wrong" {
            return match attempts_left {
                Some(left) => format!("wrong_code:{left}"),
                None => "wrong_code".to_string(),
            };
        }
    }
    if status == 429 {
        "busy".to_string()
    } else if status >= 500 || status == 403 {
        format!("otp_http_{status}")
    } else {
        "wrong_code".to_string()
    }
}

pub fn should_report_to_front(front_url: &str) -> bool {
    let trimmed = front_url.trim();
    if trimmed.is_empty() {
        return false;
    }
    let Ok(parsed) = url::Url::parse(trimmed) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let h = host.trim_matches(['[', ']']).to_ascii_lowercase();
    !(h == "localhost"
        || h == "127.0.0.1"
        || h == "::1"
        || h == "10.0.2.2"
        || h.ends_with(".localhost"))
}

fn is_public_rooftop_or_loopback_host(host: &str) -> bool {
    let h = host.trim_matches(['[', ']']).to_ascii_lowercase();
    h == "rooftop.gg"
        || h.ends_with(".rooftop.gg")
        || h == "localhost"
        || h.ends_with(".localhost")
        || h == "127.0.0.1"
        || h == "::1"
        || h == "10.0.2.2"
}

fn scrub_url_word(word: &str) -> String {
    let Some(scheme_pos) = word.find("://") else {
        return word.to_string();
    };
    let cut = word[scheme_pos..]
        .find(['?', '#'])
        .map(|rel| scheme_pos + rel)
        .unwrap_or(word.len());
    let trimmed = &word[..cut];
    let after_scheme = scheme_pos + 3;
    let rest = &trimmed[after_scheme..];
    let auth_end_rel = rest
        .find(['/', ')', ']', ',', ';', '"', '\''])
        .unwrap_or(rest.len());
    let authority = &rest[..auth_end_rel];
    let tail = &rest[auth_end_rel..];
    let host_port = authority.rsplit_once('@').map(|(_, hp)| hp).unwrap_or(authority);
    let host = if host_port.starts_with('[') {
        host_port
            .find(']')
            .map(|end| &host_port[..=end])
            .unwrap_or(host_port)
    } else {
        host_port.split(':').next().unwrap_or(host_port)
    };
    if is_public_rooftop_or_loopback_host(host) && !authority.contains('@') {
        trimmed.to_string()
    } else {
        format!("{}<redacted-host>{tail}", &trimmed[..after_scheme])
    }
}

pub fn scrub_error_report_message(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(380));
    for word in raw.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        if word.contains("://") {
            out.push_str(&scrub_url_word(word));
        } else {
            out.push_str(word);
        }
        if out.len() >= 380 {
            break;
        }
    }
    out.chars().take(380).collect()
}

/// What makes two reports the same: their first words, or all that comes before « more: », where a report puts
/// the numbers that change each time.
fn report_dedup_key(where_tag: &str, clean: &str) -> String {
    match clean.split_once(" more: ") {
        Some((cause, _)) => format!("{where_tag}:{cause}"),
        None => format!("{where_tag}:{}", clean.chars().take(96).collect::<String>()),
    }
}

/// Stable, pseudonymous 16-hex installation identifier for deduplicating error telemetry
/// across distinct machines without sending hostnames, usernames, or hardware serials.
pub fn anonymous_telemetry_device_id() -> &'static str {
    static DEVICE_ID: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    DEVICE_ID.get_or_init(|| {
        #[cfg(not(test))]
        if let Some(dir) = rooftop_core::crash_guard::default_crash_dir() {
            return load_or_create_telemetry_id(&dir);
        }
        generate_anonymous_id()
    })
}

/// Atomically loads or creates the pseudonymous 16-hex installation ID inside `dir`.
/// Safe across concurrent first-launch processes (publish via exclusive temp + link/rename)
/// and enforces mode `0600` on Unix even if an older file existed with broader permissions.
pub fn load_or_create_telemetry_id(dir: &std::path::Path) -> String {
    let path = dir.join("telemetry_id");
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let clean = existing.trim();
        if clean.len() == 16 && clean.bytes().all(|b| b.is_ascii_hexdigit()) {
            enforce_private_mode(&path);
            return clean.to_ascii_lowercase();
        }
    }
    let generated = generate_anonymous_id();
    if std::fs::create_dir_all(dir).is_ok() {
        let tmp_name = format!(
            ".telemetry_id.{}.{}.tmp",
            std::process::id(),
            generate_anonymous_id()
        );
        let tmp_path = dir.join(tmp_name);
        if write_private_telemetry_id(&tmp_path, &generated).is_ok() {
            // Try non-clobbering link first so two concurrent first launches converge on one ID.
            let published = std::fs::hard_link(&tmp_path, &path).is_ok();
            if published {
                let _ = std::fs::remove_file(&tmp_path);
                enforce_private_mode(&path);
                return generated;
            }
            // If another process won the race with a valid ID, adopt theirs; otherwise overwrite corrupt file atomically.
            if let Ok(other) = std::fs::read_to_string(&path) {
                let clean = other.trim();
                if clean.len() == 16 && clean.bytes().all(|b| b.is_ascii_hexdigit()) {
                    let _ = std::fs::remove_file(&tmp_path);
                    enforce_private_mode(&path);
                    return clean.to_ascii_lowercase();
                }
            }
            if std::fs::rename(&tmp_path, &path).is_ok() {
                enforce_private_mode(&path);
                return generated;
            }
            let _ = std::fs::remove_file(&tmp_path);
        }
    }
    generated
}

fn generate_anonymous_id() -> String {
    use sha2::{Digest, Sha256};
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = Sha256::new();
    // Draw OS-seeded entropy via std::collections::hash_map::RandomState (cross-platform: getrandom/BCryptGenRandom).
    for i in 0u64..4 {
        let mut h = RandomState::new().build_hasher();
        h.write_u64(i);
        hasher.update(h.finish().to_le_bytes());
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    hasher.update(now.to_le_bytes());
    hasher.update(std::process::id().to_le_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(16);
    for b in &digest[..8] {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

fn enforce_private_mode(_path: &std::path::Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(_path, std::fs::Permissions::from_mode(0o600));
    }
}

fn write_private_telemetry_id(path: &std::path::Path, id: &str) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut f = std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(path)?;
        f.write_all(id.as_bytes())?;
        f.sync_all()
    }
    #[cfg(not(unix))]
    {
        std::fs::write(path, id)
    }
}

/// Shared JSON payload builder for BOTH live client errors and flushed disk crashes (`pending_crash.json`).
pub(super) fn build_error_report_json_with_meta(
    where_tag: &str,
    clean_message: &str,
    version: &str,
    system: &str,
) -> String {
    serde_json::json!({
        "where": where_tag.chars().take(40).collect::<String>(),
        "message": clean_message,
        "version": version.chars().take(24).collect::<String>(),
        "system": system.chars().take(32).collect::<String>(),
        "device": anonymous_telemetry_device_id(),
    })
    .to_string()
}

fn build_error_report_json(where_tag: &str, clean_message: &str) -> String {
    let sys = format!("rust-{}-{}", std::env::consts::OS, std::env::consts::ARCH);
    build_error_report_json_with_meta(where_tag, clean_message, &app_version().to_string(), &sys)
}

#[cfg(test)]
mod front_api_tests;

/// Convert low-level `send_feedback` transport/HTTP errors into clean localized user-facing copy
/// without leaking raw `reqwest` English URL strings in French UIs.
pub fn format_feedback_error(raw: &str, is_en: bool) -> String {
    if raw.starts_with("feedback_timeout") {
        return if is_en {
            "Request timed out. Please try again in a moment."
        } else {
            "Délai dépassé. Réessaie dans un instant."
        }
        .to_string();
    }
    if raw.starts_with("feedback_http_413") {
        return if is_en {
            "Attachments are too large. Remove an image and retry."
        } else {
            "Captures trop lourdes. Retire une image et réessaie."
        }
        .to_string();
    }
    if raw.starts_with("feedback_http_429") {
        return if is_en {
            "Too many submissions right now. Please wait a moment."
        } else {
            "Trop d'envois à la suite. Patiente un instant."
        }
        .to_string();
    }
    if raw.starts_with("feedback_http_") {
        let code = raw.trim_start_matches("feedback_http_");
        return if is_en {
            format!("Server error ({code}). Please try again in a moment.")
        } else {
            format!("Erreur serveur ({code}). Réessaie dans un instant.")
        };
    }
    if is_en {
        "Could not reach the server. Please try again in a moment."
    } else {
        "Impossible de joindre le serveur. Réessaie dans un instant."
    }
    .to_string()
}

/// Best-effort bounded report from the global panic hook (safe from any thread, including Tokio workers).
/// Always persists `pending_crash.json` to disk first, and deletes it ONLY if the immediate sync POST
/// succeeds (HTTP 2xx); otherwise the next launch flushes it reliably once online.
pub fn send_panic_report_sync(front_url: &str, message: &str) {
    static PANIC_REPORTED: AtomicBool = AtomicBool::new(false);
    if PANIC_REPORTED.swap(true, Ordering::AcqRel) {
        return;
    }
    let clean = scrub_error_report_message(message);
    if clean.is_empty() {
        return;
    }
    rooftop_core::crash_guard::persist_panic(&clean);
    if !should_report_to_front(front_url) {
        return;
    }
    let url = format!("{}/api/report", front_url.trim_end_matches('/'));
    let payload = build_error_report_json("panic", &clean);
    let _ = std::thread::Builder::new()
        .name("rooftop-panic-report".to_string())
        .spawn(move || {
            let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            else {
                return;
            };
            rt.block_on(async move {
                if let Ok(client) = reqwest::Client::builder()
                    .connect_timeout(Duration::from_millis(1000))
                    .timeout(Duration::from_millis(1500))
                    .build()
                {
                    if let Ok(res) = client
                        .post(&url)
                        .header("content-type", "text/plain")
                        .body(payload)
                        .send()
                        .await
                    {
                        if res.status().is_success() {
                            rooftop_core::crash_guard::clear_pending_crash();
                        }
                    }
                }
            });
            rt.shutdown_timeout(Duration::from_millis(200));
        })
        .and_then(|h| {
            let _ = h.join();
            Ok(())
        });
}

#[cfg(test)]
mod upload_progress_tests {
    use super::{ProgressByteBody, compute_upload_percent};
    use http_body::Body;
    use parking_lot::Mutex;
    use std::pin::Pin;
    use std::sync::Arc;
    use std::task::{Context, Poll};

    #[test]
    fn compute_upload_percent_progresses_smoothly_without_hardcoded_jumps() {
        assert_eq!(compute_upload_percent(0, 0, false), 0);
        assert_eq!(compute_upload_percent(0, 100_000, false), 0);
        assert_eq!(compute_upload_percent(1_000, 100_000, false), 1);
        assert_eq!(compute_upload_percent(27_500, 100_000, false), 27);
        assert_eq!(compute_upload_percent(99_999, 100_000, false), 99);
        assert_eq!(compute_upload_percent(100_000, 100_000, false), 99);
        assert_eq!(compute_upload_percent(100_000, 100_000, true), 100);
    }

    #[test]
    fn progress_byte_body_streams_all_bytes_in_chunks_with_exact_size_hint() {
        let payload: Vec<u8> = (0..50_000u32).map(|i| (i % 251) as u8).collect();
        let updates = Arc::new(Mutex::new(Vec::<(u64, u64)>::new()));
        let updates_cb = Arc::clone(&updates);
        let mut body = ProgressByteBody {
            data: bytes::Bytes::from(payload.clone()),
            offset: 0,
            chunk_size: 16 * 1024,
            on_progress: Arc::new(Mutex::new(move |sent, total| updates_cb.lock().push((sent, total)))),
        };
        assert_eq!(body.size_hint().exact(), Some(50_000));
        let waker = futures_util::task::noop_waker();
        let mut cx = Context::from_waker(&waker);
        let mut reassembled = Vec::new();
        loop {
            match Pin::new(&mut body).poll_frame(&mut cx) {
                Poll::Ready(Some(Ok(frame))) => {
                    if let Ok(data) = frame.into_data() {
                        reassembled.extend_from_slice(&data);
                    }
                }
                Poll::Ready(None) => break,
                other => panic!("unexpected poll result: {other:?}"),
            }
        }
        assert_eq!(reassembled, payload);
        assert!(body.is_end_stream());
        assert_eq!(body.size_hint().exact(), Some(0));
        assert_eq!(
            *updates.lock(),
            vec![
                (16_384, 50_000),
                (32_768, 50_000),
                (49_152, 50_000),
                (50_000, 50_000),
            ]
        );
    }

    #[test]
    fn trusted_rooftop_host_rejects_third_party_self_hosted_servers() {
        let front = "https://new.rooftop.gg";
        assert!(super::is_trusted_rooftop_host("https://rooftop.gg", front));
        assert!(super::is_trusted_rooftop_host("https://hub.rooftop.gg", front));
        assert!(!super::is_trusted_rooftop_host("http://hub.rooftop.gg", front));
        assert!(!super::is_trusted_rooftop_host("https://evil.example.com", front));
        assert!(!super::is_trusted_rooftop_host("https://rooftop.gg.evil.com", front));
    }

    #[tokio::test]
    async fn feedback_never_falls_back_to_untrusted_self_hosted_server() {
        let http = super::RooftopHttp::new(
            "https://127.0.0.1:1".into(),
            "https://127.0.0.1:1".into(),
            "https://127.0.0.1:1".into(),
            None,
        );
        // Signed-out feedback targeting an untrusted third-party server is refused immediately.
        let err = http
            .send_feedback("https://evil.example.com", "fb-1", "hi", "3514", "en", &[], None, None, false)
            .await
            .expect_err("must refuse untrusted third-party server");
        assert!(err.to_string().contains("untrusted"), "{err:#}");
        // Signed-in feedback whose get_pass fails MUST fail closed instead of falling back to server_base.
        http.set_cookie(Some("fake-session-cookie".into()));
        let err2 = http
            .send_feedback("https://evil.example.com", "fb-2", "hi", "3514", "en", &[], None, None, false)
            .await
            .expect_err("must fail closed when get_pass fails");
        assert!(err2.to_string().contains("authenticate feedback"), "{err2:#}");
    }
}
