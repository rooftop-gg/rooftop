//! Files about to be sent: picked, checked, and what is said when one cannot go.
use super::*;

/// Files per message, as the server keeps them (`shared/protocol/files.ts` `FILES_MAX`).
pub const MAX_STAGED_FILES: usize = 10;

/// Server upload limit matching `shared/protocol/files.ts` (`MAX_UPLOAD_BYTES = 25 MB`).
pub const MAX_UPLOAD_BYTES: u64 = 25 * 1024 * 1024;

#[derive(Clone)]
pub struct StagedAttachment {
    pub id: u64,
    pub name: String,
    pub mime: &'static str,
    pub bytes: Arc<Vec<u8>>,
    pub size: u64,
    pub is_image: bool,
    pub is_video: bool,
    pub thumb: Option<Arc<RenderImage>>,
    pub width: u32,
    pub height: u32,
    pub spoiler: bool,
    pub alt: Option<String>,
}

#[derive(Default)]
pub struct StagedBatch {
    pub items: Vec<StagedAttachment>,
    pub skipped_dirs: usize,
    pub skipped_too_big: usize,
    pub skipped_empty: usize,
    pub truncated: usize,
}

pub fn prepare_staged_attachments_from_paths(
    paths: &[std::path::PathBuf],
    start_id: u64,
    slots: usize,
) -> StagedBatch {
    let mut batch = StagedBatch {
        items: Vec::new(),
        skipped_dirs: 0,
        skipped_too_big: 0,
        skipped_empty: 0,
        truncated: 0,
    };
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
        if len > MAX_UPLOAD_BYTES {
            batch.skipped_too_big += 1;
            continue;
        }
        if batch.items.len() >= slots {
            batch.truncated += 1;
            continue;
        }
        let Ok(bytes) = std::fs::read(path) else {
            continue;
        };
        if bytes.is_empty() {
            batch.skipped_empty += 1;
            continue;
        }
        let name = path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "file.bin".into());
        let mime = os_shell::guess_mime(&name);
        let is_image = mime.starts_with("image/") && mime != "image/svg+xml";
        let is_compressible_image = is_image && mime != "image/gif";
        let raw_cap = if is_compressible_image {
            64 * 1024 * 1024
        } else {
            MAX_UPLOAD_BYTES
        };
        if bytes.len() as u64 > raw_cap {
            batch.skipped_too_big += 1;
            continue;
        }
        let is_video = mime.starts_with("video/");
        let (bytes, name, mime) = if is_image {
            match crate::assets::normalize_image_for_upload(bytes, name, mime) {
                Ok(norm) => norm,
                Err(_) => {
                    // Re-read untouched bytes only if transcode failed; keep original upload attempt
                    // so server rejection surfaces a clean localized toast.
                    let Ok(orig) = std::fs::read(path) else {
                        continue;
                    };
                    let orig_name = path
                        .file_name()
                        .map(|s| s.to_string_lossy().to_string())
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| "file.bin".into());
                    let orig_mime = os_shell::guess_mime(&orig_name);
                    (orig, orig_name, orig_mime)
                }
            }
        } else {
            (bytes, name, mime)
        };
        if bytes.len() as u64 > MAX_UPLOAD_BYTES {
            batch.skipped_too_big += 1;
            continue;
        }
        let (thumb, width, height) = if is_image {
            match crate::assets::decode_thumbnail_to_render_image(&bytes) {
                Some((im, w, h)) => (Some(im), w, h),
                None => (None, 0, 0),
            }
        } else {
            (None, 0, 0)
        };
        let size = bytes.len() as u64;
        let spoiler = crate::protocol::is_spoiler_filename(&name);
        batch.items.push(StagedAttachment {
            id: next_id,
            name,
            mime,
            bytes: Arc::new(bytes),
            size,
            is_image,
            is_video,
            thumb,
            width,
            height,
            spoiler,
            alt: None,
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
        w.t("Fichier trop lourd (25 Mo max).", "File too large (25 MB max).")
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
