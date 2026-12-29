//! Files and the computer: open, choose, save to Downloads, tell the type.

use std::path::PathBuf;

/// Validate and normalize an external `http://` or `https://` URL before handing it to the OS browser.
/// Rejects dangerous URI schemes (`file:`, `ms-msdt:`, `search-ms:`, `smb:`, `javascript:`, `data:`),
/// missing hosts, control characters, raw whitespace, and shell/quote metacharacters.
pub fn sanitize_external_url(target: &str) -> Option<String> {
    let trimmed = target.trim();
    if trimmed.is_empty() || trimmed.len() > 4096 {
        return None;
    }
    if trimmed.bytes().any(|b| {
        b <= 0x20 || b == 0x7f || matches!(b, b'"' | b'\'' | b'`' | b'\\' | b'<' | b'>')
    }) {
        return None;
    }
    let parsed = reqwest::Url::parse(trimmed).ok()?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return None;
    }
    if parsed.host_str().map(str::is_empty).unwrap_or(true) {
        return None;
    }
    Some(parsed.into())
}

/// Open an external `http://` or `https://` URL using the OS default browser.
/// Rejects dangerous URI schemes (`file:`, `ms-msdt:`, `search-ms:`, `smb:`, `javascript:`, etc.) and malformed URLs.
pub fn open_external(target: &str) {
    let Some(safe_url) = sanitize_external_url(target) else {
        rooftop_core::diag::log(format!(
            "blocked unsafe external URL: {}",
            target.trim().chars().take(32).collect::<String>()
        ));
        return;
    };
    std::thread::spawn(move || {
        let _ = open::that(safe_url);
    });
}

/// Strict allowlist of passive, non-executable media and document extensions safe to open with
/// the OS default viewer. Every other extension (`.exe`, `.bat`, `.cmd`, `.lnk`, `.command`,
/// `.terminal`, `.sh`, `.js`, `.vbs`, `.hta`, `.ps1`, `.msi`, `.dmg`, `.pkg`, `.desktop`,
/// `.html`, `.svg`, `.zip`, missing extensions) is revealed in its parent folder and NEVER executed.
pub fn is_safe_open_extension(filename: &str) -> bool {
    let Some(ext) = std::path::Path::new(filename)
        .extension()
        .and_then(|s| s.to_str())
    else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "pdf"
            | "txt"
            | "md"
            | "csv"
            | "json"
            | "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "gif"
            | "bmp"
            | "mp4"
            | "webm"
            | "mov"
            | "mp3"
            | "wav"
            | "ogg"
            | "flac"
            | "m4a"
            | "opus"
    )
}

/// Resolve the safe OS open target for a local path: regular directories (never macOS app bundles)
/// and passive allowlisted regular files open directly; symlinks, macOS bundles, executables, scripts,
/// archives, HTML, SVG, or unknown files reveal their containing directory instead.
pub fn safe_open_target(path: &std::path::Path) -> Option<PathBuf> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink() {
        return path.parent().map(std::path::Path::to_path_buf);
    }
    if meta.is_dir() {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let is_bundle = matches!(
            ext.as_str(),
            "app" | "bundle" | "framework" | "pkg" | "mpkg" | "workflow" | "action" | "prefpane" | "plugin"
        );
        return if is_bundle {
            path.parent().map(std::path::Path::to_path_buf)
        } else {
            Some(path.to_path_buf())
        };
    }
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    if is_safe_open_extension(name) {
        Some(path.to_path_buf())
    } else {
        path.parent().map(std::path::Path::to_path_buf)
    }
}

/// Open an existing local file or folder created by Rooftop via the OS default handler.
/// Enforces `is_safe_open_extension` centrally so untrusted or executable attachments reveal their
/// containing folder instead of executing via `ShellExecute` / `open` / `xdg-open`.
pub fn open_local_path(path: &str) {
    let p = std::path::PathBuf::from(path);
    let Some(target) = safe_open_target(&p) else {
        return;
    };
    std::thread::spawn(move || {
        let _ = open::that(target);
    });
}

fn percent_decode_lossy(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = |b: u8| match b {
                b'0'..=b'9' => Some(b - b'0'),
                b'a'..=b'f' => Some(b - b'a' + 10),
                b'A'..=b'F' => Some(b - b'A' + 10),
                _ => None,
            };
            if let (Some(hi), Some(lo)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn is_windows_reserved_name(stem: &str) -> bool {
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn is_opaque_id_stem(stem: &str) -> bool {
    stem.len() >= 16 && stem.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-' || b == b'_')
}

/// Detect canonical image file extension from raw magic bytes (rejects HTML/error payloads and non-images).
pub fn detect_image_extension(bytes: &[u8]) -> Option<&'static str> {
    match image::guess_format(bytes).ok()? {
        image::ImageFormat::Png => Some("png"),
        image::ImageFormat::Jpeg => Some("jpg"),
        image::ImageFormat::WebP => Some("webp"),
        image::ImageFormat::Gif => Some("gif"),
        image::ImageFormat::Bmp => Some("bmp"),
        image::ImageFormat::Tiff => Some("tiff"),
        _ => None,
    }
}

/// Build a safe, traversal-free filename ending in `detected_ext` from an optional original name or image URL.
pub fn safe_image_download_filename(
    suggested_name: Option<&str>,
    url: &str,
    detected_ext: &str,
) -> String {
    let url_leaf = reqwest::Url::parse(url).ok().and_then(|u| {
        u.path_segments()
            .and_then(|segs| segs.filter(|s| !s.is_empty()).next_back())
            .map(percent_decode_lossy)
    });
    let (raw_candidate, from_url) = match suggested_name.map(str::trim).filter(|s| !s.is_empty()) {
        Some(name) => (Some(name.to_string()), false),
        None => (url_leaf, true),
    };
    let clean_stem = raw_candidate.and_then(|raw| {
        let leaf = raw.rsplit(['/', '\\']).next().unwrap_or("");
        let stripped: String = leaf
            .chars()
            .filter(|c| !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
            .collect();
        let trimmed = stripped.trim().trim_matches('.');
        if trimmed.is_empty() {
            return None;
        }
        // Strip any trailing extension so the saved file always carries the verified image extension.
        let stem_raw = match trimmed.rsplit_once('.') {
            Some((head, _)) if !head.trim_matches('.').is_empty() => head.trim().trim_matches('.'),
            _ => trimmed,
        };
        let stem: String = stem_raw.chars().take(80).collect::<String>().trim_end_matches([' ', '.']).to_string();
        if stem.is_empty() || is_windows_reserved_name(&stem) || (from_url && is_opaque_id_stem(&stem)) {
            None
        } else {
            Some(stem)
        }
    });
    let stem = clean_stem.unwrap_or_else(|| {
        format!("rooftop-{}", chrono::Local::now().format("%Y%m%d-%H%M%S"))
    });
    format!("{stem}.{detected_ext}")
}

/// Tag downloaded chat attachments with Windows NTFS Mark-of-the-Web (`ZoneId=3`, Internet Zone)
/// so Explorer and SmartScreen warn users if they later manually double-click the saved file.
/// Uses `canonicalize` (`\\?\` extended path on Windows) so trailing dots/spaces cannot bypass ADS writes.
#[cfg(target_os = "windows")]
pub fn mark_internet_origin(path: &std::path::Path) {
    let target = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let mut ads = target.into_os_string();
    ads.push(":Zone.Identifier");
    let _ = std::fs::write(ads, b"[ZoneTransfer]\r\nZoneId=3\r\n");
}

#[cfg(not(target_os = "windows"))]
pub fn mark_internet_origin(_path: &std::path::Path) {}

/// Atomically write `bytes` into `dir` under `filename`, appending ` (2)`, ` (3)`, ... to avoid overwriting existing files.
pub fn save_bytes_unique_in_dir(
    dir: &std::path::Path,
    filename: &str,
    bytes: &[u8],
) -> std::io::Result<PathBuf> {
    use std::io::Write;
    std::fs::create_dir_all(dir)?;
    let (stem, ext) = filename.rsplit_once('.').unwrap_or((filename, "png"));
    for n in 1..=999usize {
        let candidate = if n == 1 {
            format!("{stem}.{ext}")
        } else {
            format!("{stem} ({n}).{ext}")
        };
        let path = dir.join(candidate);
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                if let Err(err) = file.write_all(bytes).and_then(|()| file.flush()) {
                    let _ = std::fs::remove_file(&path);
                    return Err(err);
                }
                drop(file);
                mark_internet_origin(&path);
                return Ok(path);
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err),
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "too many conflicting image filenames",
    ))
}

/// Validate magic bytes and save a downloaded image into the user's Downloads folder without overwriting.
pub fn save_image_to_downloads(
    suggested_name: Option<&str>,
    url: &str,
    bytes: &[u8],
) -> Result<PathBuf, ()> {
    let ext = detect_image_extension(bytes).ok_or(())?;
    let dir = dirs::download_dir().or_else(dirs::home_dir).ok_or(())?;
    let filename = safe_image_download_filename(suggested_name, url, ext);
    save_bytes_unique_in_dir(&dir, &filename, bytes).map_err(|_| ())
}

/// Saves any other file read in the viewer under the name it was shown with. Nothing is opened.
pub fn save_file_to_downloads(shown_name: &str, bytes: &[u8]) -> Result<PathBuf, ()> {
    let dir = dirs::download_dir().or_else(dirs::home_dir).ok_or(())?;
    let ext: String = shown_name
        .rsplit_once('.')
        .map(|(_, e)| e.chars().filter(char::is_ascii_alphanumeric).take(10).collect())
        .filter(|e: &String| !e.is_empty())
        .unwrap_or_else(|| "bin".to_string());
    let filename = safe_image_download_filename(Some(shown_name), "", &ext);
    save_bytes_unique_in_dir(&dir, &filename, bytes).map_err(|_| ())
}

/// Open native OS file picker for chat attachments (up to 95 MB).
/// Open native OS file picker for chat attachments (supports selecting multiple files).
pub fn pick_attachment_files() -> Vec<PathBuf> {
    rfd::FileDialog::new()
        .set_title("Joindre des fichiers")
        .pick_files()
        .unwrap_or_default()
}

/// Open native OS file picker for avatar / room photos.
pub fn pick_image_file() -> Option<PathBuf> {
    // A driven test cannot click in the system's own window: it names the picture.
    #[cfg(debug_assertions)]
    if let Some(given) = std::env::var_os("ROOFTOP_TEST_PICK") {
        return Some(given.into());
    }
    rfd::FileDialog::new()
        .set_title("Choisir une image")
        .add_filter(
            "Images",
            &["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff"],
        )
        .pick_file()
}

/// Open native OS multi-file picker for adding manual feedback screenshots/images.
pub fn pick_feedback_image_files(title: &str) -> Vec<PathBuf> {
    rfd::FileDialog::new()
        .set_title(title)
        .add_filter(
            "Images",
            &["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff"],
        )
        .pick_files()
        .unwrap_or_default()
}

/// Open native OS file picker for attaching a short feedback video (MP4 / WebM / MOV, <= 12 MB).
pub fn pick_feedback_video_file(title: &str) -> Option<PathBuf> {
    rfd::FileDialog::new()
        .set_title(title)
        .add_filter("Vidéos courtes (MP4 / WebM / MOV)", &["mp4", "webm", "mov", "m4v"])
        .pick_file()
}

/// Open native OS file picker for custom Soundbox clips (<= 5s audio).
pub fn pick_sound_file() -> Option<PathBuf> {
    rfd::FileDialog::new()
        .set_title("Ajouter un son (max 5 s)")
        .add_filter(
            "Audio / Media",
            &[
                "mp3", "wav", "ogg", "oga", "opus", "m4a", "aac", "flac", "weba", "webm", "mp4",
                "mkv", "mka", "aif", "aiff", "caf",
            ],
        )
        .add_filter("Tous les fichiers", &["*"])
        .pick_file()
}

/// Guess MIME type from filename extension for chat uploads.
pub fn guess_mime(filename: &str) -> &'static str {
    let ext = filename
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "pdf" => "application/pdf",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "weba" => "audio/webm",
        "aif" | "aiff" => "audio/aiff",
        "zip" => "application/zip",
        "7z" => "application/x-7z-compressed",
        "rar" => "application/vnd.rar",
        "tar" => "application/x-tar",
        "gz" => "application/gzip",
        "json" => "application/json",
        "txt" | "md" | "log" | "csv" => "text/plain",
        "glb" => "model/gltf-binary",
        "gltf" => "model/gltf+json",
        "obj" => "model/obj",
        "fbx" => "application/vnd.autodesk.fbx",
        "stl" => "model/stl",
        "usdz" => "model/vnd.usdz+zip",
        "ply" => "model/ply",
        "3mf" => "model/3mf",
        "dae" => "model/vnd.collada+xml",
        "blend" => "application/x-blender",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_external_url_allows_only_strict_http_and_https() {
        assert_eq!(
            sanitize_external_url("https://rooftop.gg/privacy?lang=fr#top").as_deref(),
            Some("https://rooftop.gg/privacy?lang=fr#top")
        );
        assert_eq!(
            sanitize_external_url("  http://example.com/a%20b  ").as_deref(),
            Some("http://example.com/a%20b")
        );
        for bad in [
            "",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "ms-msdt:/id PCWDiagnostic",
            "smb://evil.example/share/pwn.exe",
            "data:text/html,<script>alert(1)</script>",
            "https://evil.example/a\" & calc.exe",
            "https://evil.example/a b",
            "https://evil.example/\ncmd",
            "https://evil.example/\\share",
            "https://",
        ] {
            assert_eq!(sanitize_external_url(bad), None, "must reject {bad:?}");
        }
    }

    #[test]
    fn open_local_path_refuses_executable_and_active_extensions() {
        let dir = std::env::temp_dir().join(format!(
            "rooftop-safe-open-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        for dangerous in [
            "notes.bat",
            "script.cmd",
            "payload.vbs",
            "launch.hta",
            "run.ps1",
            "app.exe",
            "code.js",
            "mac.command",
            "linux.desktop",
            "page.html",
            "vector.svg",
            "archive.zip",
            "noext",
        ] {
            assert!(!is_safe_open_extension(dangerous), "must block {dangerous}");
            let p = dir.join(dangerous);
            std::fs::write(&p, b"test").unwrap();
            assert_eq!(
                safe_open_target(&p).as_deref(),
                Some(dir.as_path()),
                "dangerous file {dangerous} must resolve to parent directory, never itself"
            );
        }

        for passive in ["photo.png", "doc.pdf", "readme.md", "notes.txt", "clip.mp4", "voice.ogg"] {
            assert!(is_safe_open_extension(passive), "must allow {passive}");
            let p = dir.join(passive);
            std::fs::write(&p, b"test").unwrap();
            assert_eq!(safe_open_target(&p).as_deref(), Some(p.as_path()));
        }

        assert_eq!(safe_open_target(&dir).as_deref(), Some(dir.as_path()));

        // macOS app bundles are directories on disk and must reveal their parent folder instead of launching.
        let fake_app = dir.join("Evil.app");
        std::fs::create_dir_all(&fake_app).unwrap();
        assert_eq!(safe_open_target(&fake_app).as_deref(), Some(dir.as_path()));

        #[cfg(unix)]
        {
            let link = dir.join("sneaky.png");
            std::os::unix::fs::symlink(dir.join("app.exe"), &link).unwrap();
            assert_eq!(
                safe_open_target(&link).as_deref(),
                Some(dir.as_path()),
                "symlink must resolve to parent directory, never follow target"
            );
        }

        let _ = std::fs::remove_dir_all(&dir);
    }
}
