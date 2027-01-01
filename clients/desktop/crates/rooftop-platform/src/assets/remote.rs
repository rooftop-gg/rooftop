//! Pictures and files from the web: fetched within bounds, kept in caches, failures remembered.
use super::*;

pub(super) const MAX_REMOTE_IMAGE_BYTES: usize = 50 * 1024 * 1024;

pub const MAX_REMOTE_PDF_BYTES: usize = 50 * 1024 * 1024;

/// Separate bounded LRU pools keep large server member lists (500+ avatars) from evicting
/// server icons or visible chat media, eliminating re-fetch/flicker loops. Byte budgets cap
/// decoded animated WebP/GIF memory while keeping at least 32 max-size GIFs resident at once.
pub(super) const MAX_REMOTE_AVATAR_CACHE_ENTRIES: usize = 1024;

pub(super) const MAX_REMOTE_AVATAR_CACHE_BYTES: usize = 128 * 1024 * 1024;

pub(super) const MAX_REMOTE_MEDIA_CACHE_ENTRIES: usize = 256;

pub(super) const MAX_REMOTE_MEDIA_CACHE_BYTES: usize = 384 * 1024 * 1024;

pub(super) const MAX_FAILED_CACHE_ENTRIES: usize = 1024;

pub(super) static REMOTE_IMAGE_SEM: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(8);

pub(super) static REMOTE_MEDIA_CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();

pub(super) fn safe_media_client() -> &'static reqwest::Client {
    REMOTE_MEDIA_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= 5 || !is_safe_remote_media_url(attempt.url().as_str()) {
                    attempt.stop()
                } else {
                    attempt.follow()
                }
            }))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

/// Fetch a remote image using the SSRF-checked, size-bounded media client (used by the lightbox saver on cache miss).
pub async fn fetch_remote_image_bytes(url: &str) -> Option<Vec<u8>> {
    fetch_bounded_bytes(url, MAX_REMOTE_IMAGE_BYTES, std::time::Duration::from_secs(15)).await
}

/// Fetch a file for the viewer using the SSRF-checked, size-bounded media client.
pub async fn fetch_remote_file_bytes(url: &str, max_bytes: usize) -> Option<Vec<u8>> {
    fetch_bounded_bytes(url, max_bytes, std::time::Duration::from_secs(120)).await
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum FetchFailureKind {
    /// Offline, connect/timeout, 408/429/5xx: short bounded retry and cleared immediately on reconnect.
    Transient,
    /// 404/410/403/4xx, SSRF block, oversize, or invalid image bytes: longer backoff.
    Permanent,
}

pub(super) async fn fetch_bounded_image(
    _client: &reqwest::Client,
    url: &str,
) -> Result<Vec<u8>, FetchFailureKind> {
    fetch_bounded_bytes_classified(url, MAX_REMOTE_IMAGE_BYTES, std::time::Duration::from_secs(15))
        .await
}

pub(super) async fn fetch_bounded_bytes(
    url: &str,
    max_bytes: usize,
    timeout: std::time::Duration,
) -> Option<Vec<u8>> {
    fetch_bounded_bytes_classified(url, max_bytes, timeout).await.ok()
}

pub(super) async fn fetch_bounded_bytes_classified(
    url: &str,
    max_bytes: usize,
    timeout: std::time::Duration,
) -> Result<Vec<u8>, FetchFailureKind> {
    if !is_safe_remote_media_url(url) {
        return Err(FetchFailureKind::Permanent);
    }
    let mut resp = safe_media_client()
        .get(url)
        .timeout(timeout)
        .send()
        .await
        .map_err(|_| FetchFailureKind::Transient)?;
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let kind = if matches!(code, 408 | 429 | 500..=599) {
            FetchFailureKind::Transient
        } else {
            FetchFailureKind::Permanent
        };
        return Err(kind);
    }
    if !is_safe_remote_media_url(resp.url().as_str()) {
        return Err(FetchFailureKind::Permanent);
    }
    let expected_len = match resp.content_length() {
        Some(len) if len as usize > max_bytes => return Err(FetchFailureKind::Permanent),
        Some(len) => Some(len as usize),
        None => None,
    };
    let mut out = Vec::new();
    loop {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                if out.len().saturating_add(chunk.len()) > max_bytes {
                    return Err(FetchFailureKind::Permanent);
                }
                out.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(_) => return Err(FetchFailureKind::Transient),
        }
    }
    if let Some(len) = expected_len
        && out.len() != len
    {
        return Err(FetchFailureKind::Transient);
    }
    if out.is_empty() {
        Err(FetchFailureKind::Permanent)
    } else {
        Ok(out)
    }
}

pub(super) fn render_image_bytes(image: &RenderImage) -> usize {
    let frames = image.frame_count().max(1);
    let sz = image.size(0);
    (u32::from(sz.width) as usize)
        .saturating_mul(u32::from(sz.height) as usize)
        .saturating_mul(4)
        .saturating_mul(frames)
}

pub(super) struct RemoteCacheEntry {
    pub(super) image: Option<Arc<RenderImage>>,
    /// The picture's own size, when `image` is smaller.
    pub(super) natural: Option<(u32, u32)>,
    pub(super) bytes: usize,
    pub(super) last_used: u64,
}

pub(super) struct RemoteImageCache {
    pub(super) entries: HashMap<String, RemoteCacheEntry>,
    pub(super) cap: usize,
    pub(super) max_bytes: usize,
    pub(super) total_bytes: usize,
    pub(super) tick: u64,
}

impl RemoteImageCache {
    pub(super) fn new(cap: usize, max_bytes: usize) -> Self {
        Self {
            entries: HashMap::new(),
            cap: cap.max(1),
            max_bytes: max_bytes.max(1),
            total_bytes: 0,
            tick: 0,
        }
    }

    pub(super) fn next_tick(&mut self) -> u64 {
        self.tick = self.tick.wrapping_add(1);
        self.tick
    }

    pub(super) fn contains_key(&self, key: &str) -> bool {
        self.entries.contains_key(key)
    }

    /// The size of the picture at `key` before it was made smaller.
    pub(super) fn natural_size(&self, key: &str) -> Option<(u32, u32)> {
        let entry = self.entries.get(key)?;
        let image = entry.image.as_ref()?;
        Some(entry.natural.unwrap_or_else(|| {
            let size = image.size(0);
            (u32::from(size.width), u32::from(size.height))
        }))
    }

    pub(super) fn get(&mut self, key: &str) -> Option<Arc<RenderImage>> {
        let tick = self.next_tick();
        let entry = self.entries.get_mut(key)?;
        entry.last_used = tick;
        entry.image.clone()
    }

    pub(super) fn insert(
        &mut self,
        key: String,
        image: Option<Arc<RenderImage>>,
        retired: &mut Vec<Arc<RenderImage>>,
    ) {
        let new_bytes = image.as_deref().map(render_image_bytes).unwrap_or(0);
        if let Some(prev) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.bytes);
            if let Some(prev_img) = prev.image
                && !image.as_ref().is_some_and(|next| Arc::ptr_eq(&prev_img, next))
            {
                retired.push(prev_img);
            }
        }
        loop {
            let over_cap = self.entries.len() >= self.cap;
            let over_bytes = self.total_bytes.saturating_add(new_bytes) > self.max_bytes;
            if !over_cap && !over_bytes {
                break;
            }
            // Prefer evicting the least-recently-used decoded image over an in-flight fetch.
            let evict_key = self
                .entries
                .iter()
                .filter(|(_, e)| e.image.is_some())
                .min_by_key(|(_, e)| e.last_used)
                .map(|(k, _)| k.clone())
                .or_else(|| {
                    if over_cap {
                        self.entries
                            .iter()
                            .min_by_key(|(_, e)| e.last_used)
                            .map(|(k, _)| k.clone())
                    } else {
                        None
                    }
                });
            let Some(evict_key) = evict_key else {
                break;
            };
            if let Some(old) = self.entries.remove(&evict_key) {
                self.total_bytes = self.total_bytes.saturating_sub(old.bytes);
                if let Some(old_img) = old.image {
                    retired.push(old_img);
                }
            }
        }
        let tick = self.next_tick();
        self.total_bytes = self.total_bytes.saturating_add(new_bytes);
        self.entries.insert(
            key,
            RemoteCacheEntry {
                image,
                natural: None,
                bytes: new_bytes,
                last_used: tick,
            },
        );
    }

    pub(super) fn remove(&mut self, key: &str, retired: &mut Vec<Arc<RenderImage>>) {
        if let Some(old) = self.entries.remove(key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.bytes);
            if let Some(old_img) = old.image {
                retired.push(old_img);
            }
        }
    }
}

pub(super) struct FailedFetchEntry {
    pub(super) attempts: u32,
    pub(super) kind: FetchFailureKind,
    pub(super) retry_after: std::time::Instant,
}

pub(super) struct FailedFetchCache {
    pub(super) entries: HashMap<String, FailedFetchEntry>,
    pub(super) cap: usize,
}

impl FailedFetchCache {
    pub(super) fn new(cap: usize) -> Self {
        Self {
            entries: HashMap::new(),
            cap: cap.max(1),
        }
    }

    pub(super) fn backoff_for_attempt(kind: FetchFailureKind, attempts: u32) -> std::time::Duration {
        match kind {
            FetchFailureKind::Transient => match attempts {
                0 | 1 => std::time::Duration::from_secs(5),
                2 => std::time::Duration::from_secs(15),
                _ => std::time::Duration::from_secs(30),
            },
            FetchFailureKind::Permanent => match attempts {
                0 | 1 => std::time::Duration::from_secs(60),
                2 => std::time::Duration::from_secs(300),
                _ => std::time::Duration::from_secs(600),
            },
        }
    }

    pub(super) fn should_skip(&self, key: &str, now: std::time::Instant) -> bool {
        self.entries
            .get(key)
            .is_some_and(|e| now < e.retry_after)
    }

    pub(super) fn record_failure(&mut self, key: String, kind: FetchFailureKind, now: std::time::Instant) {
        if self.entries.len() >= self.cap && !self.entries.contains_key(&key) {
            if let Some(evict_key) = self
                .entries
                .iter()
                .min_by_key(|(_, e)| e.retry_after)
                .map(|(k, _)| k.clone())
            {
                self.entries.remove(&evict_key);
            }
        }
        let attempts = self
            .entries
            .get(&key)
            .map(|e| e.attempts.saturating_add(1))
            .unwrap_or(1);
        let retry_after = now + Self::backoff_for_attempt(kind, attempts);
        self.entries.insert(
            key,
            FailedFetchEntry {
                attempts,
                kind,
                retry_after,
            },
        );
    }

    pub(super) fn clear(&mut self, key: &str) {
        self.entries.remove(key);
    }

    pub(super) fn clear_transient(&mut self) {
        self.entries
            .retain(|_, entry| entry.kind == FetchFailureKind::Permanent);
    }
}
