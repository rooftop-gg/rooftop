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

/// A decoded picture, and what it was before it was made smaller.
pub(super) struct Decoded {
    pub image: Arc<RenderImage>,
    /// Its own size, which the viewer lays it out with.
    pub natural: (u32, u32),
    pub is_reduced: bool,
}

/// `pixels`, of `N` channels, made to fit in `max` with its proportions: each pixel is the mean of those
/// it stands for, as in `DynamicImage::thumbnail`. A room opens on dozens of photos at once: the rows are
/// added up whole, which the compiler does many bytes at a time. Adding pixel by pixel took three times longer.
/// With four channels, a colour counts as much as it is seen: the black an empty pixel often holds would
/// darken the edges of a cut-out picture.
fn reduced<const N: usize>(pixels: &[u8], (w, h): (u32, u32), max: (u32, u32)) -> image::RgbaImage {
    let ratio = (f64::from(max.0) / f64::from(w)).min(f64::from(max.1) / f64::from(h));
    let side = |len: u32| ((f64::from(len) * ratio).round() as u32).clamp(1, len);
    let (to_w, to_h) = (side(w), side(h));
    let edge = |at: u32, from: u32, to: u32| (u64::from(at) * u64::from(from) / u64::from(to)) as usize;
    let ends: Vec<usize> = (1..=to_w).map(|x| edge(x, w, to_w) * N).collect();
    let stride = w as usize * N;
    let mut out = Vec::with_capacity(to_w as usize * to_h as usize * 4);
    let mut columns = vec![0u32; stride];
    for y in 0..to_h {
        columns.fill(0);
        let rows = edge(y, h, to_h)..edge(y + 1, h, to_h);
        for row in pixels[rows.start * stride..rows.end * stride].chunks_exact(stride) {
            if N == 4 {
                for (column, px) in columns.chunks_exact_mut(N).zip(row.chunks_exact(N)) {
                    let alpha = u32::from(px[3]);
                    for c in 0..3 {
                        column[c] += u32::from(px[c]) * alpha;
                    }
                    column[3] += alpha;
                }
            } else {
                for (column, v) in columns.iter_mut().zip(row) {
                    *column += u32::from(*v);
                }
            }
        }
        let mut from = 0;
        for &end in &ends {
            let count = ((end - from) / N * rows.len()) as u64;
            let mut sum = [0u64; N];
            for px in columns[from..end].chunks_exact(N) {
                for c in 0..N {
                    sum[c] += u64::from(px[c]);
                }
            }
            // What the colours were counted with.
            let mut weight = count;
            let mut px = [255u8; 4];
            if N == 4 {
                px[3] = ((sum[3] + count / 2) / count) as u8;
                weight = sum[3];
                if weight == 0 {
                    // Nothing to see, but the graphics card blends it with its neighbours: its own colour stays.
                    weight = count;
                    for row in rows.clone() {
                        for px in pixels[row * stride + from..row * stride + end].chunks_exact(N) {
                            for c in 0..3 {
                                sum[c] += u64::from(px[c]);
                            }
                        }
                    }
                }
            }
            for c in 0..3 {
                px[c] = ((sum[c] + weight / 2) / weight) as u8;
            }
            out.extend_from_slice(&px);
            from = end;
        }
    }
    image::RgbaImage::from_raw(to_w, to_h, out).unwrap_or_default()
}

/// A still picture made to fit in `max` when it is larger, with its proportions.
pub(super) fn within(picture: image::DynamicImage, max: (u32, u32)) -> image::RgbaImage {
    let size = (picture.width(), picture.height());
    match picture {
        whole if size.0 <= max.0 && size.1 <= max.1 => whole.into_rgba8(),
        // A photo, as a camera gives it: not made four channels wide first, 20 MB for nothing.
        image::DynamicImage::ImageRgb8(photo) => reduced::<3>(photo.as_raw(), size, max),
        other => reduced::<4>(other.into_rgba8().as_raw(), size, max),
    }
}

/// `DynamicImage::resize_exact`, for a picture that may have holes: it wants each colour multiplied by its alpha,
/// which no file holds. Without it, the black an empty pixel often holds darkens the edges of a cut-out picture.
pub(crate) fn resized_picture(picture: image::DynamicImage, (w, h): (u32, u32), filter: image::imageops::FilterType) -> image::DynamicImage {
    if !picture.color().has_alpha() {
        return picture.resize_exact(w, h, filter);
    }
    let source = picture.into_rgba8();
    if source.as_raw().chunks_exact(4).all(|px| px[3] == 255) {
        return image::DynamicImage::from(source).resize_exact(w, h, filter);
    }
    let (from_w, from_h) = source.dimensions();
    // Half of what 16 bits hold: a sharp filter goes over at an edge, and must not be cut there.
    const SEEN: u32 = 128;
    let mut weighted = vec![0u16; source.as_raw().len()];
    for (to, px) in weighted.chunks_exact_mut(4).zip(source.as_raw().chunks_exact(4)) {
        let alpha = u32::from(px[3]) * SEEN;
        for c in 0..3 {
            to[c] = ((u32::from(px[c]) * alpha + 127) / 255) as u16;
        }
        to[3] = alpha as u16;
    }
    let weighted = image::ImageBuffer::<image::Rgba<u16>, _>::from_raw(from_w, from_h, weighted).unwrap_or_default();
    let small = image::imageops::resize(&weighted, w, h, filter);
    let nearest = |at: u32, to: u32, from: u32| ((u64::from(at) * 2 + 1) * u64::from(from) / (u64::from(to) * 2)) as u32;
    let mut out = image::RgbaImage::new(w, h);
    for ((x, y, to), px) in out.enumerate_pixels_mut().zip(small.as_raw().chunks_exact(4)) {
        let seen = u32::from(px[3]);
        let alpha = ((seen + SEEN / 2) / SEEN).min(255) as u8;
        if alpha == 0 {
            // Nothing to see, but the graphics card blends it with its neighbours: its own colour stays.
            *to = *source.get_pixel(nearest(x, w, from_w), nearest(y, h, from_h));
            to.0[3] = 0;
            continue;
        }
        for c in 0..3 {
            to.0[c] = ((u32::from(px[c]) * 255 + seen / 2) / seen).min(255) as u8;
        }
        to.0[3] = alpha;
    }
    image::DynamicImage::from(out)
}

/// Decode encoded PNG/JPEG/WebP/GIF bytes into a GPUI `RenderImage` (converting RGBA -> BGRA).
/// Preserves multi-frame animation for GIF and animated WebP (KLIPY board + uploaded GIFs).
pub fn decode_bytes_to_render_image(bytes: &[u8]) -> Option<Arc<RenderImage>> {
    decode_within(bytes, None).map(|d| d.image)
}

/// The same, a still picture made to fit in `max` when it is larger. An animation is left as it is:
/// it has its own bounds.
pub(super) fn decode_within(bytes: &[u8], max: Option<(u32, u32)>) -> Option<Decoded> {
    let whole = |image: Arc<RenderImage>| {
        let size = image.size(0);
        Decoded { natural: (u32::from(size.width), u32::from(size.height)), image, is_reduced: false }
    };
    use image::{AnimationDecoder, ImageDecoder, Limits};
    let mut anim_limits = Limits::default();
    anim_limits.max_image_width = Some(4096);
    anim_limits.max_image_height = Some(4096);
    anim_limits.max_alloc = Some(64 * 1024 * 1024);

    if bytes.starts_with(b"GIF8") {
        if let Ok(mut dec) = image::codecs::gif::GifDecoder::new(std::io::Cursor::new(bytes)) {
            if dec.set_limits(anim_limits.clone()).is_ok() {
                if let Some(anim) = collect_animated_frames(dec.into_frames()) {
                    return Some(whole(anim));
                }
            }
        }
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        if let Ok(mut dec) = image::codecs::webp::WebPDecoder::new(std::io::Cursor::new(bytes)) {
            if dec.has_animation() && dec.set_limits(anim_limits).is_ok() {
                if let Some(anim) = collect_animated_frames(dec.into_frames()) {
                    return Some(whole(anim));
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
    let natural = (dyn_img.width(), dyn_img.height());
    let mut rgba = within(dyn_img, max.unwrap_or(natural));
    let is_reduced = rgba.dimensions() != natural;
    // GPUI RenderImage expects premultiplied/straight BGRA byte order.
    rgba_to_bgra_in_place(&mut rgba);
    let frame = Frame::new(rgba);
    Some(Decoded { image: Arc::new(RenderImage::new(smallvec![frame])), natural, is_reduced })
}

/// Decode an image into a crisp <= 256px BGRA thumbnail while returning the original `(width, height)`.
pub fn decode_thumbnail_to_render_image(bytes: &[u8]) -> Option<(Arc<RenderImage>, u32, u32)> {
    decode_preview_to_render_image(bytes, 256)
}

/// A still picture no larger than `max` on its longest side, with its size as it was: the right way up, both of them,
/// since that size goes with the picture to everyone it is sent to.
pub fn decode_preview_to_render_image(bytes: &[u8], max: u32) -> Option<(Arc<RenderImage>, u32, u32)> {
    let dyn_img = load_oriented_image(bytes).or_else(|| image::load_from_memory(bytes).ok())?;
    let (orig_w, orig_h) = (dyn_img.width(), dyn_img.height());
    let mut rgba = within(dyn_img, (max, max));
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
