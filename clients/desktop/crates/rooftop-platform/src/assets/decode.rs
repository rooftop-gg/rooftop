//! Decoding a picture: animated or not, a thumbnail, turned the right way.
use super::*;

/// Maximum frames retained from an animated GIF/WebP (bounds RAM & GPU atlas footprint).
pub(super) const MAX_ANIMATED_FRAMES: usize = 180;

/// Maximum edge length for animated frames (downscaled proportionally when larger).
pub(super) const MAX_ANIMATED_EDGE: u32 = 320;

/// Total decoded RGBA pixel budget across all frames of one animation (~12 MB).
pub(super) const MAX_ANIMATED_BYTES: usize = 12 * 1024 * 1024;

pub fn rgba_to_bgra_in_place(rgba: &mut image::RgbaImage) {
    for px in rgba.pixels_mut() {
        let r = px.0[0];
        let b = px.0[2];
        px.0[0] = b;
        px.0[2] = r;
    }
}

pub(super) fn collect_animated_frames(frames_iter: image::Frames<'_>) -> Option<Arc<RenderImage>> {
    use image::imageops::{resize, FilterType::Triangle};
    // Limit decoder work separately from the retained frames. Fall back to the still image
    // for malformed or excessive animations instead of looping a misleading prefix.
    let mut pixels_left = 192_000_000u64;
    let mut frames = frames_iter.enumerate().peekable();
    let mut kept: Vec<(image::RgbaImage, u32)> = Vec::new();
    let mut stride = 1;
    let mut size = None;
    while let Some((index, frame)) = frames.next() {
        let frame = frame.ok()?;
        let (w, h) = frame.buffer().dimensions();
        if index >= 4096 || w == 0 || h == 0 {
            return None;
        }
        pixels_left = pixels_left.checked_sub(u64::from(w) * u64::from(h))?;
        let (num, den) = frame.delay().numer_denom_ms();
        let ms = if num == 0 || den == 0 { 100 } else { (num / den).max(1) };

        // Beyond the atlas frame limit, sample the whole timeline at half the rate.
        // Carry skipped time into the preceding frame and always show the last image.
        if kept.len() == MAX_ANIMATED_FRAMES {
            let mut pairs = std::mem::take(&mut kept).into_iter();
            while let Some((buf, delay)) = pairs.next() {
                kept.push((buf, delay.saturating_add(pairs.next()?.1)));
            }
            stride *= 2;
        }
        if index % stride != 0 && frames.peek().is_some() {
            let last = kept.last_mut()?;
            last.1 = last.1.saturating_add(ms);
            continue;
        }

        // Make room for another batch by shrinking all frames together. GPUI needs
        // a consistent canvas and the cache accounts for every frame at that size.
        let (mut width, mut height) = *size.get_or_insert_with(|| {
            let scale = (MAX_ANIMATED_EDGE as f64 / w.max(h) as f64).min(1.0);
            ((w as f64 * scale).round().max(1.) as u32, (h as f64 * scale).round().max(1.) as u32)
        });
        let bytes = width as usize * height as usize * 4;
        if bytes * (kept.len() + 1) > MAX_ANIMATED_BYTES {
            let capacity = (kept.len() * 2).min(MAX_ANIMATED_FRAMES);
            let scale = (MAX_ANIMATED_BYTES as f64 / (bytes * capacity) as f64).sqrt();
            width = (width as f64 * scale).max(1.) as u32;
            height = (height as f64 * scale).max(1.) as u32;
            size = Some((width, height));
            for (buf, _) in &mut kept {
                *buf = resize(buf, width, height, Triangle);
            }
        }
        let mut buf = frame.into_buffer();
        if buf.dimensions() != (width, height) {
            buf = resize(&buf, width, height, Triangle);
        }
        rgba_to_bgra_in_place(&mut buf);
        kept.push((buf, ms));
    }
    if kept.len() < 2 {
        return None;
    }
    let out: smallvec::SmallVec<[Frame; 1]> = kept.into_iter()
        .map(|(buf, ms)| Frame::from_parts(buf, 0, 0, image::Delay::from_numer_denom_ms(ms, 1)))
        .collect();
    Some(Arc::new(RenderImage::new(out)))
}

/// Decode encoded PNG/JPEG/WebP/GIF bytes into a GPUI `RenderImage` (converting RGBA -> BGRA).
/// Preserves multi-frame animation for GIF and animated WebP (KLIPY board + uploaded GIFs).
pub fn decode_bytes_to_render_image(bytes: &[u8]) -> Option<Arc<RenderImage>> {
    use image::{AnimationDecoder, ImageDecoder, Limits};
    let mut anim_limits = Limits::default();
    anim_limits.max_image_width = Some(4096);
    anim_limits.max_image_height = Some(4096);
    anim_limits.max_alloc = Some(64 * 1024 * 1024);

    if bytes.starts_with(b"GIF8") {
        if let Ok(mut dec) = image::codecs::gif::GifDecoder::new(std::io::Cursor::new(bytes)) {
            if dec.set_limits(anim_limits.clone()).is_ok() {
                if let Some(anim) = collect_animated_frames(dec.into_frames()) {
                    return Some(anim);
                }
            }
        }
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        if let Ok(mut dec) = image::codecs::webp::WebPDecoder::new(std::io::Cursor::new(bytes)) {
            if dec.has_animation() && dec.set_limits(anim_limits).is_ok() {
                if let Some(anim) = collect_animated_frames(dec.into_frames()) {
                    return Some(anim);
                }
            }
        }
    }

    let dyn_img = load_oriented_image(bytes).or_else(|| image::load_from_memory(bytes).ok())?;
    let dyn_img = if dyn_img.width() > 4096 || dyn_img.height() > 4096 {
        dyn_img.resize(4096, 4096, image::imageops::FilterType::Triangle)
    } else {
        dyn_img
    };
    let mut rgba = dyn_img.to_rgba8();
    // GPUI RenderImage expects premultiplied/straight BGRA byte order.
    rgba_to_bgra_in_place(&mut rgba);
    let frame = Frame::new(rgba);
    Some(Arc::new(RenderImage::new(smallvec![frame])))
}

/// Decode an image into a crisp <= 256px BGRA thumbnail while returning the original `(width, height)`.
pub fn decode_thumbnail_to_render_image(bytes: &[u8]) -> Option<(Arc<RenderImage>, u32, u32)> {
    decode_preview_to_render_image(bytes, 256)
}

/// A still picture no larger than `max` on its longest side, with its size as it was.
pub fn decode_preview_to_render_image(bytes: &[u8], max: u32) -> Option<(Arc<RenderImage>, u32, u32)> {
    let dyn_img = image::load_from_memory(bytes).ok()?;
    let (orig_w, orig_h) = (dyn_img.width(), dyn_img.height());
    let thumb = if orig_w > max || orig_h > max {
        dyn_img.thumbnail(max, max)
    } else {
        dyn_img
    };
    let mut rgba = thumb.to_rgba8();
    rgba_to_bgra_in_place(&mut rgba);
    let frame = Frame::new(rgba);
    Some((Arc::new(RenderImage::new(smallvec![frame])), orig_w, orig_h))
}

/// Decode an image applying EXIF orientation so portrait phone photos never appear sideways.
pub(super) fn load_oriented_image(bytes: &[u8]) -> Option<image::DynamicImage> {
    use image::ImageDecoder;
    let reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let mut decoder = reader.into_decoder().ok()?;
    let orientation = decoder.orientation().ok();
    let mut dyn_img = image::DynamicImage::from_decoder(decoder).ok()?;
    if let Some(orient) = orientation {
        dyn_img.apply_orientation(orient);
    }
    Some(dyn_img)
}

/// Detect whether `bytes` already match one of the inline image formats accepted by the Rooftop
/// server (`server/files/kinds.ts:pictureType`: PNG, JPEG, GIF, WebP), returning `(ext, mime)`.
pub fn detect_server_image_format(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(&[0x89, 0x50, 0x4e, 0x47]) {
        Some(("png", "image/png"))
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some(("jpg", "image/jpeg"))
    } else if bytes.starts_with(&[0x47, 0x49, 0x46, 0x38]) {
        Some(("gif", "image/gif"))
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some(("webp", "image/webp"))
    } else {
        None
    }
}

pub(super) fn replace_file_extension(name: &str, new_ext: &str) -> String {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return format!("image.{new_ext}");
    }
    match trimmed.rsplit_once('.') {
        Some((stem, _)) if !stem.is_empty() => format!("{stem}.{new_ext}"),
        _ => format!("{trimmed}.{new_ext}"),
    }
}

pub(super) fn read_exif_orientation(payload: &[u8]) -> Option<u16> {
    if payload.len() < 14 || &payload[0..6] != b"Exif\0\0" {
        return None;
    }
    let tiff = &payload[6..];
    let little = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let u16_at = |off: usize| -> Option<u16> {
        let s: [u8; 2] = tiff.get(off..off + 2)?.try_into().ok()?;
        Some(if little { u16::from_le_bytes(s) } else { u16::from_be_bytes(s) })
    };
    let u32_at = |off: usize| -> Option<u32> {
        let s: [u8; 4] = tiff.get(off..off + 4)?.try_into().ok()?;
        Some(if little { u32::from_le_bytes(s) } else { u32::from_be_bytes(s) })
    };
    if u16_at(2)? != 0x002a {
        return None;
    }
    let ifd0 = u32_at(4)? as usize;
    if ifd0 < 8 {
        return None;
    }
    let count = u16_at(ifd0)? as usize;
    for i in 0..count {
        let entry = ifd0.checked_add(2)?.checked_add(i.checked_mul(12)?)?;
        if entry + 12 > tiff.len() {
            break;
        }
        if u16_at(entry)? == 0x0112 {
            if u16_at(entry + 2)? == 3 && u32_at(entry + 4)? >= 1 {
                let val = u16_at(entry + 8)?;
                return (1..=8).contains(&val).then_some(val);
            }
            return None;
        }
    }
    None
}
