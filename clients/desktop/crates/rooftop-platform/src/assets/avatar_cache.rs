//! Deduplicated, bounded avatar caching and 3-state load resolution (`Image` / `Loading` / `Empty`).
//!
//! - Cross-server canonical keys deduplicate identical 32-hex Rooftop file IDs across `new.rooftop.gg`
//!   and hosted `*.rooftop.gg` spaces while isolating third-party hosts against cache poisoning.
//! - Bounded local disk cache (`<= 256` files, `<= 16 MiB`) eliminates cold-start re-downloads and
//!   network stalls across restarts while keeping disk usage strictly capped.
use super::*;
use std::path::{Path, PathBuf};

/// Strict disk cache bounds for downloaded square-cropped remote avatars.
pub(super) const AVATAR_DISK_CACHE_MAX_FILES: usize = 256;
pub(super) const AVATAR_DISK_CACHE_MAX_BYTES: u64 = 16 * 1024 * 1024;
pub(super) const AVATAR_DISK_CACHE_MAX_SINGLE: usize = 512 * 1024;

/// Render-ready state of an avatar surface: separates in-flight custom fetches (`Loading`) from real
/// fallbacks so a custom avatar NEVER flashes a wrong default anime portrait or generic icon.
#[derive(Clone, Default)]
pub enum ResolvedAvatar {
    /// Ready-to-paint image (preset, decoded custom upload, or deterministic default when unset).
    Image(Arc<RenderImage>),
    /// Custom avatar load is in flight: paint a neutral surface, never a wrong default avatar.
    Loading,
    /// No image available (webhook icon badge, server initial, or explicit empty frame).
    #[default]
    Empty,
}

impl ResolvedAvatar {
    pub fn image(&self) -> Option<&Arc<RenderImage>> {
        match self {
            Self::Image(im) => Some(im),
            Self::Loading | Self::Empty => None,
        }
    }

    pub fn into_image(self) -> Option<Arc<RenderImage>> {
        match self {
            Self::Image(im) => Some(im),
            Self::Loading | Self::Empty => None,
        }
    }

    pub fn is_loading(&self) -> bool {
        matches!(self, Self::Loading)
    }

    pub fn is_ready(&self) -> bool {
        matches!(self, Self::Image(_))
    }
}

/// Result of querying/scheduling a remote avatar fetch in `ImageLibrary`.
#[derive(Clone)]
pub enum AvatarFetchState {
    /// Decoded image is resident in memory.
    Ready(Arc<RenderImage>),
    /// Disk or HTTP fetch is in flight; `on_ready` will trigger a repaint when settled.
    Loading,
    /// URL is unsafe or fetch failed (in backoff): caller may safely fall back to its default.
    Failed,
}

fn is_hex32(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Extract a canonical cache key for a remote avatar URL.
///
/// All official `*.rooftop.gg` subdomains are served by Rooftop's single multi-tenant server using
/// shared HMAC-SHA256 content-addressed 32-hex file IDs (with hosted spaces proxying home avatars
/// under `/files/<id>`). Collapsing `https://new.rooftop.gg/home/files/<id>` and
/// `https://<space>.rooftop.gg/files/<id>` onto `rooftop:file:<id>` prevents duplicate downloads
/// and cross-space flicker, while third-party self-hosted servers stay strictly isolated per host.
pub fn canonical_avatar_cache_key(url_or_key: &str) -> String {
    let trimmed = url_or_key.trim();
    if trimmed.starts_with("rooftop:file:") || trimmed.starts_with("host:") || trimmed.starts_with("local:") {
        return trimmed.to_string();
    }
    let Ok(parsed) = url::Url::parse(trimmed) else {
        return trimmed.to_string();
    };
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return trimmed.to_string();
    }
    let path = parsed.path();
    let file_id = path
        .strip_prefix("/home/files/")
        .or_else(|| path.strip_prefix("/files/"))
        .filter(|id| is_hex32(id));
    let Some(id) = file_id else {
        return trimmed.to_string();
    };
    let id_lower = id.to_ascii_lowercase();
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    if parsed.scheme() == "https" && (host == "rooftop.gg" || host.ends_with(".rooftop.gg")) {
        return format!("rooftop:file:{id_lower}");
    }
    if host == "127.0.0.1" || host == "localhost" || host.ends_with(".places.test") {
        let port = parsed.port_or_known_default().unwrap_or(0);
        return format!("local:{port}:file:{id_lower}");
    }
    let port = parsed.port_or_known_default().unwrap_or(0);
    format!("host:{host}:{port}:file:{id_lower}")
}

/// True only for immutable content-addressed 32-hex file ID keys eligible for persistent disk caching.
/// Mutable URLs (e.g. `/avatar/<user>` or third-party CDNs) stay RAM-only so restarts refresh them.
pub(super) fn is_content_addressed_avatar_key(cache_key: &str) -> bool {
    cache_key.starts_with("rooftop:file:")
        || (cache_key.starts_with("host:") && cache_key.contains(":file:"))
        || (cache_key.starts_with("local:") && cache_key.contains(":file:"))
}

/// FIPS 180-4 SHA-256 (zero external crate dependency) for collision-resistant disk cache filenames.
pub(super) fn sha256_hex(input: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let bit_len = (input.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(((input.len() + 9 + 63) / 64) * 64);
    padded.extend_from_slice(input);
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    let mut out = String::with_capacity(64);
    for word in h {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{word:08x}");
    }
    out
}

pub(super) fn avatar_disk_filename(cache_key: &str) -> String {
    format!("{}.img", sha256_hex(cache_key.as_bytes()))
}

pub(super) fn default_avatar_disk_cache_dir() -> Option<PathBuf> {
    let mut dir = rooftop_core::store::cache_root()?;
    dir.push("rooftop-native");
    dir.push("avatar-cache");
    Some(dir)
}

pub(super) fn read_avatar_disk_cache(dir: &Path, cache_key: &str) -> Option<Vec<u8>> {
    let path = dir.join(avatar_disk_filename(cache_key));
    let meta = std::fs::metadata(&path).ok()?;
    let len = meta.len() as usize;
    if len == 0 || len > AVATAR_DISK_CACHE_MAX_SINGLE {
        let _ = std::fs::remove_file(&path);
        return None;
    }
    let bytes = std::fs::read(&path).ok()?;
    // Best-effort LRU touch so frequently viewed avatars survive eviction under the 256-file cap.
    if let Ok(file) = std::fs::OpenOptions::new().write(true).open(&path) {
        let _ = file.set_modified(std::time::SystemTime::now());
    }
    Some(bytes)
}

pub(super) fn remove_avatar_disk_cache(dir: &Path, cache_key: &str) {
    let path = dir.join(avatar_disk_filename(cache_key));
    let _ = std::fs::remove_file(&path);
}

/// Wipe all cached avatar image files from disk (invoked on sign-out so private spaces leave no trace).
pub(super) fn clear_avatar_disk_cache_dir(dir: &Path) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        let p = entry.path();
        if matches!(p.extension().and_then(|s| s.to_str()), Some("img" | "tmp")) {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// Compact raw avatar bytes if they exceed the single-entry disk cap (center-cropped <= 160px PNG).
pub(super) fn compact_avatar_bytes_for_disk(raw: &[u8]) -> Option<Vec<u8>> {
    if raw.is_empty() {
        return None;
    }
    if raw.len() <= AVATAR_DISK_CACHE_MAX_SINGLE {
        return Some(raw.to_vec());
    }
    let dyn_img = load_oriented_image(raw)?;
    let sized = square_avatar(dyn_img);
    let mut out = Vec::new();
    sized
        .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png)
        .ok()?;
    (out.len() <= AVATAR_DISK_CACHE_MAX_SINGLE).then_some(out)
}

pub(super) fn write_avatar_disk_cache_bounded(
    dir: &Path,
    cache_key: &str,
    raw: &[u8],
    max_files: usize,
    max_bytes: u64,
) -> Option<PathBuf> {
    let bytes = compact_avatar_bytes_for_disk(raw)?;
    if bytes.is_empty() || (bytes.len() as u64) > max_bytes {
        return None;
    }
    std::fs::create_dir_all(dir).ok()?;
    let final_name = avatar_disk_filename(cache_key);
    let final_path = dir.join(&final_name);
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = dir.join(format!("{final_name}.{}.{nonce}.tmp", std::process::id()));
    if std::fs::write(&tmp_path, &bytes).is_err() {
        let _ = std::fs::remove_file(&tmp_path);
        return None;
    }
    if std::fs::rename(&tmp_path, &final_path).is_err() {
        let _ = std::fs::remove_file(&tmp_path);
        if !final_path.exists() {
            return None;
        }
    }
    prune_avatar_disk_cache(dir, max_files, max_bytes);
    Some(final_path)
}

pub(super) fn prune_avatar_disk_cache(dir: &Path, max_files: usize, max_bytes: u64) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let now = std::time::SystemTime::now();
    let mut entries: Vec<(std::time::SystemTime, u64, PathBuf)> = rd
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            let ext = p.extension().and_then(|s| s.to_str());
            if ext == Some("tmp") {
                // Reap orphaned temporary files left behind by a hard crash (> 60 s old).
                if let Ok(meta) = e.metadata() {
                    if meta
                        .modified()
                        .ok()
                        .and_then(|mt| now.duration_since(mt).ok())
                        .is_some_and(|age| age.as_secs() > 60)
                    {
                        let _ = std::fs::remove_file(&p);
                    }
                }
                return None;
            }
            if ext != Some("img") {
                return None;
            }
            let meta = e.metadata().ok()?;
            let mt = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
            Some((mt, meta.len(), p))
        })
        .collect();
    let mut total_bytes: u64 = entries.iter().map(|(_, sz, _)| *sz).sum();
    if entries.len() <= max_files && total_bytes <= max_bytes {
        return;
    }
    entries.sort_by_key(|(mt, _, _)| *mt);
    let mut remaining = entries.len();
    for (_, sz, path) in entries {
        if remaining <= max_files && total_bytes <= max_bytes {
            break;
        }
        let _ = std::fs::remove_file(path);
        remaining = remaining.saturating_sub(1);
        total_bytes = total_bytes.saturating_sub(sz);
    }
}
