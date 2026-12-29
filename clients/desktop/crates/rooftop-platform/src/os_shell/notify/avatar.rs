//! The face shown in a notification, kept as a small picture on disk.

pub(super) fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

const NOTIF_AVATAR_CACHE_MAX: usize = 64;

fn cache_notification_avatar_in(
    dir: &std::path::Path,
    key: &str,
    bgra: &[u8],
    width: u32,
    height: u32,
) -> Option<std::path::PathBuf> {
    if width == 0 || height == 0 || bgra.len() < (width as usize).saturating_mul(height as usize).saturating_mul(4) {
        return None;
    }
    let _ = std::fs::create_dir_all(dir);
    let path = dir.join(format!("{:016x}.png", fnv1a64(key.as_bytes())));
    if path.exists() {
        return Some(path);
    }
    let mut rgba = Vec::with_capacity((width * height * 4) as usize);
    for px in bgra.chunks_exact(4).take((width * height) as usize) {
        rgba.extend_from_slice(&[px[2], px[1], px[0], px[3]]);
    }
    let mut img = image::RgbaImage::from_raw(width, height, rgba)?;
    if width > 96 || height > 96 {
        img = image::imageops::resize(&img, 96, 96, image::imageops::FilterType::Triangle);
    }
    let tmp = dir.join(format!("{:016x}.{}.tmp", fnv1a64(key.as_bytes()), std::process::id()));
    if img.save_with_format(&tmp, image::ImageFormat::Png).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return None;
    }
    if std::fs::rename(&tmp, &path).is_err() {
        let _ = std::fs::remove_file(&tmp);
        if path.exists() {
            return Some(path);
        }
        return None;
    }
    // Keep cache strictly bounded (oldest mtime evicted first).
    if let Ok(rd) = std::fs::read_dir(dir) {
        let mut entries: Vec<(std::time::SystemTime, std::path::PathBuf)> = rd
            .flatten()
            .filter_map(|e| {
                let p = e.path();
                if p.extension().and_then(|s| s.to_str()) != Some("png") {
                    return None;
                }
                let mt = e.metadata().ok()?.modified().unwrap_or(std::time::UNIX_EPOCH);
                Some((mt, p))
            })
            .collect();
        if entries.len() > NOTIF_AVATAR_CACHE_MAX {
            entries.sort_by_key(|(mt, _)| *mt);
            let drop_n = entries.len() - NOTIF_AVATAR_CACHE_MAX;
            for (_, p) in entries.into_iter().take(drop_n) {
                if p != path {
                    let _ = std::fs::remove_file(p);
                }
            }
        }
    }
    Some(path)
}

/// Write a decoded avatar image once to a bounded local PNG cache so OS notifications can display it.
pub fn cache_notification_avatar(key: &str, img: &gpui::RenderImage) -> Option<std::path::PathBuf> {
    let bytes = img.as_bytes(0)?;
    let sz = img.size(0);
    let w = u32::try_from(i32::from(sz.width)).ok()?;
    let h = u32::try_from(i32::from(sz.height)).ok()?;
    let mut dir = dirs::cache_dir().unwrap_or_else(std::env::temp_dir);
    dir.push("rooftop-native");
    dir.push("notif-avatars");
    cache_notification_avatar_in(&dir, key, bytes, w, h)
}

#[cfg(test)]
mod tests {
    use super::*;

#[test]
    fn cache_notification_avatar_writes_and_bounds_png_files() {
        let dir = std::env::temp_dir().join(format!("rooftop-notif-av-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let bgra = vec![255u8; 4 * 4 * 4];
        let first = cache_notification_avatar_in(&dir, "k0", &bgra, 4, 4).expect("png written");
        assert!(first.exists());
        for i in 1..=(NOTIF_AVATAR_CACHE_MAX + 5) {
            let _ = cache_notification_avatar_in(&dir, &format!("k{i}"), &bgra, 4, 4);
        }
        let count = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("png"))
            .count();
        assert!(count <= NOTIF_AVATAR_CACHE_MAX, "expected <= {NOTIF_AVATAR_CACHE_MAX}, got {count}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
