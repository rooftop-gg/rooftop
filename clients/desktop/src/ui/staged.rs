//! Files about to be sent: picked, checked, and what is said when one cannot go.
use super::*;

/// Files per message, as the server keeps them (`shared/protocol/files.ts` `FILES_MAX`).
pub const MAX_STAGED_FILES: usize = 10;

/// Default server upload limit matching `shared/protocol/files.ts` (`UPLOAD_MAX = 1100 MiB`).
pub const MAX_UPLOAD_BYTES: u64 = 1100 * 1024 * 1024;

/// Single-request POST / one-shot E2EE cap matching `shared/protocol/files.ts` (`UPLOAD_E2EE_MAX = 100 MiB`).
pub const MAX_STANDARD_UPLOAD_BYTES: u64 = 100 * 1024 * 1024;

/// Above this size, keep files on disk and stream 8 MiB slices straight to R2 instead of holding 1100 MiB in RAM.
pub const DISK_STREAM_THRESHOLD_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Clone)]
pub struct StagedAttachment {
    pub id: u64,
    pub name: String,
    pub mime: &'static str,
    pub bytes: Arc<Vec<u8>>,
    /// Disk path for large files (>= 16 MiB) streamed without loading full bytes into RAM.
    pub disk_path: Option<std::path::PathBuf>,
    pub size: u64,
    pub is_image: bool,
    pub is_video: bool,
    pub thumb: Option<Arc<RenderImage>>,
    pub width: u32,
    pub height: u32,
    pub duration_sec: Option<u32>,
    pub spoiler: bool,
    pub alt: Option<String>,
    /// True when the user opts into sending the lossless/original image instead of the smart-compressed variant.
    pub hd: bool,
    /// Original unresized/uncompressed image bytes (kept when smart compression reduced size so HD toggle is instant).
    pub orig_bytes: Option<Arc<Vec<u8>>>,
    pub orig_name: Option<String>,
    pub orig_mime: Option<&'static str>,
    pub orig_size: u64,
}

impl StagedAttachment {
    /// True when this staged image was smart-compressed and can be toggled to HD / Original.
    pub fn can_toggle_hd(&self) -> bool {
        self.is_image && self.orig_bytes.is_some() && self.orig_size <= MAX_STANDARD_UPLOAD_BYTES
    }

    /// Size shown in the UI reflecting the active HD / Standard mode.
    pub fn active_size(&self) -> u64 {
        if self.hd && self.orig_bytes.is_some() { self.orig_size } else { self.size }
    }
}

#[derive(Default)]
pub struct StagedBatch {
    pub items: Vec<StagedAttachment>,
    pub skipped_dirs: usize,
    pub skipped_too_big: usize,
    pub skipped_empty: usize,
    pub truncated: usize,
}

/// Pure-Rust ISO-BMFF (`moov` -> `mvhd`) duration reader for MP4/MOV/M4V files.
/// Zero external C media decoders spawned (strictly honors `zero-click-media-guard`).
fn read_mp4_duration_sec(path: &std::path::Path) -> Option<u32> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(path).ok()?;
    let file_len = f.metadata().ok()?.len();
    let mut pos = 0u64;
    let mut hdr = [0u8; 16];
    for _ in 0..64 {
        if pos + 8 > file_len {
            break;
        }
        f.seek(SeekFrom::Start(pos)).ok()?;
        f.read_exact(&mut hdr[..8]).ok()?;
        let raw_size = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]) as u64;
        let kind = [hdr[4], hdr[5], hdr[6], hdr[7]];
        let (box_size, header_len) = if raw_size == 1 {
            if pos + 16 > file_len {
                break;
            }
            f.read_exact(&mut hdr[8..16]).ok()?;
            (u64::from_be_bytes([hdr[8], hdr[9], hdr[10], hdr[11], hdr[12], hdr[13], hdr[14], hdr[15]]), 16u64)
        } else if raw_size == 0 {
            (file_len.saturating_sub(pos), 8u64)
        } else {
            (raw_size, 8u64)
        };
        if box_size < header_len || pos + box_size > file_len {
            break;
        }
        if &kind == b"moov" {
            let mut inner = pos + header_len;
            let end = pos + box_size;
            for _ in 0..64 {
                if inner + 8 > end {
                    break;
                }
                f.seek(SeekFrom::Start(inner)).ok()?;
                f.read_exact(&mut hdr[..8]).ok()?;
                let sub_size = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]) as u64;
                let sub_kind = [hdr[4], hdr[5], hdr[6], hdr[7]];
                if sub_size < 8 || inner + sub_size > end {
                    break;
                }
                if &sub_kind == b"mvhd" && sub_size >= 28 {
                    let mut body = [0u8; 32];
                    let to_read = (sub_size - 8).min(32) as usize;
                    f.read_exact(&mut body[..to_read]).ok()?;
                    let version = body[0];
                    if version == 0 && to_read >= 20 {
                        let timescale = u32::from_be_bytes([body[12], body[13], body[14], body[15]]) as u64;
                        let duration = u32::from_be_bytes([body[16], body[17], body[18], body[19]]) as u64;
                        if timescale > 0 && duration > 0 {
                            return Some(((duration as f64) / (timescale as f64)).round() as u32);
                        }
                    } else if version == 1 && to_read >= 32 {
                        let timescale = u32::from_be_bytes([body[20], body[21], body[22], body[23]]) as u64;
                        let duration = u64::from_be_bytes([body[24], body[25], body[26], body[27], body[28], body[29], body[30], body[31]]);
                        if timescale > 0 && duration > 0 {
                            return Some(((duration as f64) / (timescale as f64)).round() as u32);
                        }
                    }
                    return None;
                }
                inner += sub_size;
            }
            return None;
        }
        pos += box_size;
    }
    None
}

/// True when a JPEG carries an EXIF Orientation tag != 1 (rotated/mirrored phone photo).
fn jpeg_has_rotated_exif(bytes: &[u8]) -> bool {
    if bytes.len() < 16 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return false;
    }
    let mut i = 2usize;
    while i + 4 <= bytes.len() && bytes[i] == 0xFF {
        let marker = bytes[i + 1];
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        let seg_len = u16::from_be_bytes([bytes[i + 2], bytes[i + 3]]) as usize;
        if seg_len < 2 || i + 2 + seg_len > bytes.len() {
            break;
        }
        if marker == 0xE1 && seg_len >= 16 && &bytes[i + 4..i + 10] == b"Exif\0\0" {
            let tiff = &bytes[i + 10..i + 2 + seg_len];
            if tiff.len() >= 8 {
                let le = &tiff[0..2] == b"II";
                let be = &tiff[0..2] == b"MM";
                if le || be {
                    let u16_at = |o: usize| -> Option<u16> {
                        let s = tiff.get(o..o + 2)?;
                        Some(if le { u16::from_le_bytes([s[0], s[1]]) } else { u16::from_be_bytes([s[0], s[1]]) })
                    };
                    let u32_at = |o: usize| -> Option<u32> {
                        let s = tiff.get(o..o + 4)?;
                        Some(if le { u32::from_le_bytes([s[0], s[1], s[2], s[3]]) } else { u32::from_be_bytes([s[0], s[1], s[2], s[3]]) })
                    };
                    if let Some(ifd) = u32_at(4).map(|v| v as usize) {
                        if let Some(count) = u16_at(ifd) {
                            for idx in 0..usize::from(count).min(64) {
                                let entry = ifd + 2 + idx * 12;
                                if u16_at(entry) == Some(0x0112) {
                                    return u16_at(entry + 8).is_some_and(|v| v >= 2 && v <= 8);
                                }
                            }
                        }
                    }
                }
            }
        }
        i += 2 + seg_len;
    }
    false
}

/// Safe 0-click local video metadata probe (pure Rust header inspection; never spawns external decoders).
/// Server-side sandboxed poster extraction generates the video thumbnail on upload.
fn probe_local_video_thumb(path: &std::path::Path) -> (Option<Arc<RenderImage>>, u32, u32, Option<u32>) {
    (None, 0, 0, read_mp4_duration_sec(path))
}

pub fn prepare_staged_attachments_from_paths_with_limit(
    paths: &[std::path::PathBuf],
    start_id: u64,
    slots: usize,
    max_upload_bytes: u64,
) -> StagedBatch {
    let effective_limit = if max_upload_bytes > 0 { max_upload_bytes } else { MAX_UPLOAD_BYTES };
    let mut batch = StagedBatch {
        items: Vec::new(),
        skipped_dirs: 0,
        skipped_too_big: 0,
        skipped_empty: 0,
        truncated: 0,
    };
    const MAX_HD_ORIG_SINGLE_BYTES: u64 = 16 * 1024 * 1024;
    const MAX_HD_ORIG_BATCH_BYTES: u64 = 64 * 1024 * 1024;
    let mut hd_orig_budget_used: u64 = 0;
    let mut next_id = start_id;
    for path in paths {
        if path.is_dir() {
            batch.skipped_dirs += 1;
            continue;
        }
        let Ok(meta) = std::fs::metadata(path) else {
            continue;
        };
        let len = meta.len();
        if len == 0 {
            batch.skipped_empty += 1;
            continue;
        }
        let raw_name = path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "file.bin".into());
        let raw_mime = os_shell::guess_mime(&raw_name);
        let is_image = raw_mime.starts_with("image/") && raw_mime != "image/svg+xml";
        let is_compressible_image = is_image && raw_mime != "image/gif";
        let is_video = raw_mime.starts_with("video/");
        // Images go through single-request POST for EXIF stripping (100 MiB cap);
        // all other file types (video, audio, archives, PDFs, 3D, docs) use the unified server upload limit.
        let pre_cap = if is_image {
            MAX_STANDARD_UPLOAD_BYTES.min(effective_limit)
        } else {
            effective_limit
        };
        if len > pre_cap {
            batch.skipped_too_big += 1;
            continue;
        }
        if batch.items.len() >= slots {
            batch.truncated += 1;
            continue;
        }
        let spoiler = crate::protocol::is_spoiler_filename(&raw_name);
        // Large non-image files (>= 16 MiB, up to 1100 MiB) stay disk-backed and stream directly to R2.
        if !is_image && len >= DISK_STREAM_THRESHOLD_BYTES {
            let (thumb, width, height, duration_sec) = if is_video {
                probe_local_video_thumb(path)
            } else {
                (None, 0, 0, None)
            };
            batch.items.push(StagedAttachment {
                id: next_id,
                name: raw_name,
                mime: raw_mime,
                bytes: Arc::new(Vec::new()),
                disk_path: Some(path.clone()),
                size: len,
                is_image: false,
                is_video,
                thumb,
                width,
                height,
                duration_sec,
                spoiler,
                alt: None,
                hd: false,
                orig_bytes: None,
                orig_name: None,
                orig_mime: None,
                orig_size: len,
            });
            next_id = next_id.wrapping_add(1);
            continue;
        }
        let Ok(raw_bytes) = std::fs::read(path) else {
            continue;
        };
        if raw_bytes.is_empty() {
            batch.skipped_empty += 1;
            continue;
        }
        let orig_len = raw_bytes.len() as u64;
        // Strip EXIF/GPS/camera metadata on the HD original copy too so toggling HD never leaks location.
        // Skip raw-strip HD when a JPEG has rotated EXIF orientation (so portrait photos are never sent sideways),
        // and bound total in-memory HD original backups to 64 MiB per batch.
        let hd_safe_mime = matches!(raw_mime, "image/png" | "image/jpeg" | "image/webp");
        let rotated_jpeg = raw_mime == "image/jpeg" && jpeg_has_rotated_exif(&raw_bytes);
        let orig_clone = if is_compressible_image
            && hd_safe_mime
            && !rotated_jpeg
            && orig_len > 600_000
            && orig_len <= MAX_HD_ORIG_SINGLE_BYTES
            && hd_orig_budget_used.saturating_add(orig_len) <= MAX_HD_ORIG_BATCH_BYTES
        {
            let cleaned_orig = crate::assets::strip_image_metadata(raw_bytes.clone(), raw_mime);
            hd_orig_budget_used = hd_orig_budget_used.saturating_add(cleaned_orig.len() as u64);
            Some(Arc::new(cleaned_orig))
        } else {
            None
        };
        let (bytes, name, mime) = if is_image {
            match crate::assets::normalize_image_for_upload(raw_bytes, raw_name.clone(), raw_mime) {
                Ok(norm) => norm,
                Err(_) => {
                    let Ok(orig) = std::fs::read(path) else {
                        continue;
                    };
                    (crate::assets::strip_image_metadata(orig, raw_mime), raw_name.clone(), raw_mime)
                }
            }
        } else {
            (raw_bytes, raw_name.clone(), raw_mime)
        };
        let final_cap = if is_image {
            MAX_STANDARD_UPLOAD_BYTES.min(effective_limit)
        } else {
            effective_limit
        };
        if bytes.len() as u64 > final_cap {
            batch.skipped_too_big += 1;
            continue;
        }
        let (thumb, width, height, duration_sec) = if is_image {
            match crate::assets::decode_thumbnail_to_render_image(&bytes) {
                Some((im, w, h)) => (Some(im), w, h, None),
                None => (None, 0, 0, None),
            }
        } else if is_video {
            probe_local_video_thumb(path)
        } else {
            (None, 0, 0, None)
        };
        let size = bytes.len() as u64;
        let keep_orig = orig_clone.filter(|orig| (orig.len() as u64) > size);
        let kept_orig_len = keep_orig.as_ref().map(|o| o.len() as u64).unwrap_or(size);
        batch.items.push(StagedAttachment {
            id: next_id,
            name,
            mime,
            bytes: Arc::new(bytes),
            disk_path: None,
            size,
            is_image,
            is_video,
            thumb,
            width,
            height,
            duration_sec,
            spoiler,
            alt: None,
            hd: false,
            orig_bytes: keep_orig.clone(),
            orig_name: keep_orig.as_ref().map(|_| raw_name),
            orig_mime: keep_orig.as_ref().map(|_| raw_mime),
            orig_size: kept_orig_len,
        });
        next_id = next_id.wrapping_add(1);
    }
    batch
}

/// Said when the server on screen is no longer the one the file went to: what was to use it is not sent.
pub(super) fn upload_left_behind_text(w: Words) -> &'static str {
    w.t(
        "Tu as changé de serveur pendant le transfert : rien n'a été envoyé. Réessaie sur le serveur d'origine.",
        "You switched servers during the upload: nothing was sent. Try again on the original server.",
    )
}

/// Said when the connection is down as the file ends: what was to use it is not sent.
pub(super) fn upload_cut_off_text(w: Words) -> &'static str {
    w.t(
        "Connexion coupée pendant le transfert : rien n'a été envoyé. Réessaie une fois reconnecté.",
        "The connection dropped during the upload: nothing was sent. Try again once it is back.",
    )
}

pub(super) fn friendly_upload_error(raw: &str, w: Words) -> &'static str {
    let low = raw.to_ascii_lowercase();
    let code = |code: &str| low.contains(&format!("\"code\":\"{code}\""));
    if rooftop_net::account::is_unchecked_upload(&low) {
        w.t(
            "Nous n'avons pas pu vérifier ton fichier. Le problème vient de nous et nous sommes prévenus : réessaie dans un instant.",
            "We could not check your file. The problem is on our side and we have been alerted: try again in a moment.",
        )
    } else if code("file_empty") {
        w.t("Ce fichier est vide.", "This file is empty.")
    } else if code("malware") {
        w.t(
            "Ce fichier contient un virus : il n'a pas été envoyé.",
            "This file contains a virus: it was not sent.",
        )
    } else if code("active_content") {
        w.t(
            "Ce PDF contient des scripts ou des fichiers cachés : il n'a pas été envoyé. Exporte-le en PDF simple, puis réessaie.",
            "This PDF contains scripts or hidden files: it was not sent. Export it as a plain PDF, then try again.",
        )
    } else if code("archive_threat") {
        w.t(
            "Ce fichier est verrouillé, abîmé ou contient des programmes : il n'a pas été envoyé. Retire le mot de passe, les macros et les programmes, puis réessaie.",
            "This file is locked, damaged or contains programs: it was not sent. Remove the password, macros and programs, then try again.",
        )
    } else if low.contains("(422") || low.contains("security scan") || low.contains("file blocked") {
        w.t(
            "Fichier bloqué par le filtre de sécurité.",
            "File blocked by security scan.",
        )
    } else if low.contains("(415")
        || low.contains("unsupported file")
        || low.contains("unsupported media")
    {
        w.t(
            "Ce type de fichier n'est pas accepté. Autorisés : images, vidéos, sons, PDF, documents Office, textes, ZIP et modèles 3D.",
            "This file type is not accepted. Allowed: images, videos, audio, PDF, Office documents, text, ZIP and 3D models.",
        )
    } else if low.contains("(413") || low.contains("too large") {
        w.t("Fichier trop lourd pour la limite autorisée.", "File too large for the allowed limit.")
    } else if low.contains("(429") || low.contains("too many") || low.contains("rate limit") {
        w.t(
            "Trop d'envois, réessaie dans un instant.",
            "Too many uploads, try again in a moment.",
        )
    } else if low.contains("(401")
        || low.contains("(403")
        || low.contains("unauthorized")
        || low.contains("forbidden")
    {
        w.t(
            "Envoi non autorisé sur ce serveur.",
            "Upload not permitted on this server.",
        )
    } else if low.contains("timed out") || low.contains("timeout") {
        w.t("Envoi trop lent, réessaie.", "Upload timed out, try again.")
    } else {
        w.t("Envoi impossible, réessaie.", "Upload failed, try again.")
    }
}

/// The thread's scrollbar thumb in a track `track_h` tall: its top in the track, its height, and the list's
/// scroll range, or `None` while everything fits. The thumb is the view's share of the thread (Windows and
/// macOS scrollbars), never under 28 px: a 2 px thumb on a year of messages could not be taken (Fitts).
pub(crate) fn chat_thumb(list: &gpui::ListState, track_h: f32) -> Option<(f32, f32, f32)> {
    let max = f32::from(list.max_offset_for_scrollbar().y);
    let above = -f32::from(list.scroll_px_offset_for_scrollbar().y);
    motion::scroll_thumb(track_h, max, above).map(|(top, h)| (top, h, max))
}
