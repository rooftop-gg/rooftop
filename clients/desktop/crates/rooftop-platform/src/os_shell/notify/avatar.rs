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

/// How these pictures are made. Another number, and those kept by an earlier version are made again.
const MADE: &str = "2";

fn file_name(key: &str) -> String {
    format!("{:016x}", fnv1a64(format!("{MADE}:{key}").as_bytes()))
}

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
    let path = dir.join(format!("{}.png", file_name(key)));
    if path.exists() {
        return Some(path);
    }
    let mut rgba = Vec::with_capacity((width * height * 4) as usize);
    for px in bgra.chunks_exact(4).take((width * height) as usize) {
        rgba.extend_from_slice(&[px[2], px[1], px[0], px[3]]);
    }
    let mut img = image::DynamicImage::from(image::RgbaImage::from_raw(width, height, rgba)?);
    if width > 96 || height > 96 {
        img = crate::assets::resized_picture(img, (96, 96), image::imageops::FilterType::Triangle);
    }
    let tmp = dir.join(format!("{}.{}.tmp", file_name(key), std::process::id()));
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

    /// An earlier version kept this face with a dark edge: it is not the one shown after the update.
    #[test]
    fn a_cut_out_face_has_no_dark_edge_even_when_an_earlier_version_kept_it() {
        let dir = std::env::temp_dir().join(format!("rooftop-notif-cut-out-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let earlier = dir.join(format!("{:016x}.png", fnv1a64(b"face")));
        image::RgbaImage::from_pixel(96, 96, image::Rgba([0, 0, 0, 255])).save(&earlier).unwrap();
        // BGRA: orange on the left, nothing on the right. The limit falls inside a pixel of the small one.
        let bgra: Vec<u8> = (0..160 * 160).flat_map(|i| if i % 160 < 81 { [40, 120, 250, 255] } else { [0; 4] }).collect();
        let made = cache_notification_avatar_in(&dir, "face", &bgra, 160, 160).expect("written");
        let face = image::open(&made).unwrap().to_rgba8();
        assert_eq!(face.dimensions(), (96, 96));
        assert!(face.pixels().any(|p| (16..240).contains(&p.0[3])), "a soft edge");
        for p in face.pixels().filter(|p| p.0[3] >= 16) {
            assert!(p.0.iter().zip([250u8, 120, 40]).all(|(a, b)| a.abs_diff(b) <= 4), "{p:?}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
