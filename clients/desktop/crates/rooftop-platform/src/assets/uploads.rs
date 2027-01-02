//! A picture before it is sent: its metadata removed, its size bounded, an avatar cropped.
use super::*;

pub(super) fn build_orientation_app1(orientation: u16) -> [u8; 36] {
    let mut buf = [0u8; 36];
    buf[0] = 0xff;
    buf[1] = 0xe1;
    buf[2] = 0x00;
    buf[3] = 0x22;
    buf[4..10].copy_from_slice(b"Exif\0\0");
    buf[10..18].copy_from_slice(&[0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08]);
    buf[18..20].copy_from_slice(&[0x00, 0x01]);
    buf[20..28].copy_from_slice(&[0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01]);
    buf[28] = 0x00;
    buf[29] = (orientation & 0xff) as u8;
    buf
}

pub(super) fn strip_jpeg_metadata(bytes: &[u8]) -> Option<Vec<u8>> {
    if bytes.len() < 4 || bytes[0] != 0xff || bytes[1] != 0xd8 {
        return None;
    }
    let mut kept: Vec<&[u8]> = vec![&bytes[0..2]];
    let mut orientation: Option<u16> = None;
    let mut stripped_any = false;
    let mut pos = 2usize;

    while pos < bytes.len() {
        if bytes[pos] != 0xff {
            return None;
        }
        while pos < bytes.len() && bytes[pos] == 0xff {
            pos += 1;
        }
        if pos >= bytes.len() {
            return None;
        }
        let marker = bytes[pos];
        pos += 1;
        if marker == 0x01 || (0xd0..=0xd9).contains(&marker) {
            kept.push(&bytes[pos - 2..pos]);
            if marker == 0xd9 {
                break;
            }
            continue;
        }
        if marker == 0xda {
            if !stripped_any {
                return None;
            }
            let mut out = Vec::with_capacity(bytes.len());
            out.extend_from_slice(kept[0]);
            if let Some(ori) = orientation.filter(|&o| (2..=8).contains(&o)) {
                out.extend_from_slice(&build_orientation_app1(ori));
            }
            for seg in &kept[1..] {
                out.extend_from_slice(seg);
            }
            out.extend_from_slice(&bytes[pos - 2..]);
            return Some(out);
        }
        if pos + 2 > bytes.len() {
            return None;
        }
        let seg_len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
        if seg_len < 2 || pos + seg_len > bytes.len() {
            return None;
        }
        let payload = &bytes[pos + 2..pos + seg_len];
        let full_seg = &bytes[pos - 2..pos + seg_len];
        pos += seg_len;
        match marker {
            0xe1 => {
                if orientation.is_none() {
                    orientation = read_exif_orientation(payload);
                }
                stripped_any = true;
            }
            0xe2 => {
                if payload.starts_with(b"ICC_PROFILE\0") {
                    kept.push(full_seg);
                } else {
                    stripped_any = true;
                }
            }
            0xe0 | 0xee => kept.push(full_seg),
            0xe3..=0xef | 0xfe => stripped_any = true,
            _ => kept.push(full_seg),
        }
    }
    None
}

pub(super) fn strip_png_metadata(bytes: &[u8]) -> Option<Vec<u8>> {
    const SIG: [u8; 8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if bytes.len() < 8 || bytes[0..8] != SIG {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len());
    out.extend_from_slice(&SIG);
    let mut pos = 8usize;
    let mut stripped_any = false;
    let mut saw_iend = false;
    while pos + 12 <= bytes.len() {
        let len = u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]]) as usize;
        let total = len.checked_add(12)?;
        if pos.checked_add(total)? > bytes.len() {
            return None;
        }
        let ctype = &bytes[pos + 4..pos + 8];
        let critical = (ctype[0] & 0x20) == 0;
        let safe_ancillary = matches!(
            ctype,
            b"tRNS" | b"gAMA" | b"cHRM" | b"sRGB" | b"iCCP" | b"pHYs" | b"bKGD" | b"sBIT" | b"hIST"
                | b"acTL" | b"fcTL" | b"fdAT"
        );
        if critical || safe_ancillary {
            out.extend_from_slice(&bytes[pos..pos + total]);
        } else {
            stripped_any = true;
        }
        pos += total;
        if ctype == b"IEND" {
            saw_iend = true;
            if pos < bytes.len() {
                out.extend_from_slice(&bytes[pos..]);
            }
            break;
        }
    }
    (saw_iend && stripped_any).then_some(out)
}

pub(super) fn strip_webp_metadata(bytes: &[u8]) -> Option<Vec<u8>> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return None;
    }
    let mut body = Vec::with_capacity(bytes.len() - 12);
    let mut pos = 12usize;
    let mut stripped_any = false;
    while pos + 8 <= bytes.len() {
        let fourcc = &bytes[pos..pos + 4];
        let size = u32::from_le_bytes([bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]]) as usize;
        let padded = size.checked_add(size & 1)?;
        let end = pos.checked_add(8)?.checked_add(padded)?;
        if end > bytes.len() {
            return None;
        }
        if fourcc == b"EXIF" || fourcc == b"XMP " {
            stripped_any = true;
        } else if fourcc == b"VP8X" && size >= 10 {
            let start = body.len();
            body.extend_from_slice(&bytes[pos..end]);
            if (body[start + 8] & 0x0c) != 0 {
                body[start + 8] &= !0x0c;
                stripped_any = true;
            }
        } else {
            body.extend_from_slice(&bytes[pos..end]);
        }
        pos = end;
    }
    if !stripped_any {
        return None;
    }
    let mut out = Vec::with_capacity(12 + body.len());
    out.extend_from_slice(b"RIFF");
    let riff_len = (4 + body.len()) as u32;
    out.extend_from_slice(&riff_len.to_le_bytes());
    out.extend_from_slice(b"WEBP");
    out.extend_from_slice(&body);
    Some(out)
}

/// Losslessly strip EXIF/GPS, XMP, IPTC, comments, and PNG metadata chunks before uploading images.
pub fn strip_image_metadata(bytes: Vec<u8>, mime: &str) -> Vec<u8> {
    match mime {
        "image/jpeg" => strip_jpeg_metadata(&bytes).unwrap_or(bytes),
        "image/png" => strip_png_metadata(&bytes).unwrap_or(bytes),
        "image/webp" => strip_webp_metadata(&bytes).unwrap_or(bytes),
        _ => bytes,
    }
}

/// Longest side allowed for normal-aspect static chat images before smart downscaling (matches Web/iOS/Android).
pub const MAX_UPLOAD_IMAGE_DIM: u32 = 2560;
/// Maximum pixel budget for ultra-tall/wide scrolling screenshots (aspect > 3:1) so text stays readable.
const MAX_UPLOAD_EXTREME_PIXELS: f64 = (MAX_UPLOAD_IMAGE_DIM as f64) * (MAX_UPLOAD_IMAGE_DIM as f64);
const MAX_UPLOAD_EXTREME_EDGE: u32 = 8192;
/// Byte threshold above which static uploads are smart-compressed (unified 600,000 bytes across all 4 clients).
pub const SMART_COMPRESS_THRESHOLD_BYTES: usize = 600_000;
const UPLOAD_JPEG_QUALITY: u8 = 85;

/// Compute aspect-safe target dimensions for smart upload downscaling:
/// - Standard aspect ratios (`<= 3:1`) cap the longest edge at `2560 px`.
/// - Ultra-tall or ultra-wide screenshots (`> 3:1`, e.g. `1080x12000`) bound total pixel area to
///   `2560*2560` and max edge to `8192 px` so narrow text remains legible.
pub fn compute_smart_target_dims(w: u32, h: u32) -> (u32, u32) {
    if w == 0 || h == 0 {
        return (w, h);
    }
    let long = w.max(h);
    let short = w.min(h);
    if long <= MAX_UPLOAD_IMAGE_DIM {
        return (w, h);
    }
    let ratio = long as f64 / short as f64;
    let scale = if ratio > 3.0 {
        let area_scale = (MAX_UPLOAD_EXTREME_PIXELS / ((w as f64) * (h as f64))).sqrt();
        let edge_scale = (MAX_UPLOAD_EXTREME_EDGE as f64) / (long as f64);
        area_scale.min(edge_scale).min(1.0)
    } else {
        (MAX_UPLOAD_IMAGE_DIM as f64) / (long as f64)
    };
    if scale >= 0.999 {
        return (w, h);
    }
    let nw = ((w as f64) * scale).round().max(1.0) as u32;
    let nh = ((h as f64) * scale).round().max(1.0) as u32;
    (nw, nh)
}

/// True when a WebP container carries multi-frame animation (`VP8X` animation bit `0x02` or `ANIM`/`ANMF` chunk).
pub fn is_animated_webp(bytes: &[u8]) -> bool {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return false;
    }
    let mut pos = 12usize;
    while pos + 8 <= bytes.len() {
        let fourcc = &bytes[pos..pos + 4];
        let size = u32::from_le_bytes([bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]]) as usize;
        let Some(padded) = size.checked_add(size & 1) else { break };
        let Some(end) = pos.checked_add(8).and_then(|v| v.checked_add(padded)) else { break };
        if end > bytes.len() {
            break;
        }
        if fourcc == b"ANIM" || fourcc == b"ANMF" {
            return true;
        }
        if fourcc == b"VP8X" && size >= 1 && (bytes[pos + 8] & 0x02) != 0 {
            return true;
        }
        pos = end;
    }
    false
}

/// True when a PNG container is an APNG (`acTL` animation control chunk before `IDAT`).
pub fn is_animated_png(bytes: &[u8]) -> bool {
    const SIG: [u8; 8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if bytes.len() < 8 || bytes[0..8] != SIG {
        return false;
    }
    let mut pos = 8usize;
    while pos + 12 <= bytes.len() {
        let len = u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]]) as usize;
        let Some(total) = len.checked_add(12) else { break };
        let Some(end) = pos.checked_add(total) else { break };
        if end > bytes.len() {
            break;
        }
        let ctype = &bytes[pos + 4..pos + 8];
        if ctype == b"acTL" {
            return true;
        }
        if ctype == b"IDAT" || ctype == b"IEND" {
            break;
        }
        pos = end;
    }
    false
}

/// True when a decoded image carries any meaningfully translucent or transparent pixel (`alpha < 250`).
fn has_meaningful_alpha(img: &image::DynamicImage) -> bool {
    if !img.color().has_alpha() {
        return false;
    }
    img.to_rgba8().pixels().any(|p| p.0[3] < 250)
}

fn load_oriented_with_icc(bytes: &[u8]) -> Option<(image::DynamicImage, Option<Vec<u8>>)> {
    use image::ImageDecoder;
    let reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let mut decoder = reader.into_decoder().ok()?;
    let orientation = decoder.orientation().ok();
    let icc = decoder.icc_profile().ok().flatten();
    let mut dyn_img = image::DynamicImage::from_decoder(decoder).ok()?;
    if let Some(orient) = orientation {
        dyn_img.apply_orientation(orient);
    }
    Some((dyn_img, icc))
}

fn encode_smart_jpeg(img: &image::DynamicImage, icc: Option<&[u8]>) -> Option<Vec<u8>> {
    use image::ImageEncoder;
    let rgb = img.to_rgb8();
    let mut out = Vec::new();
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, UPLOAD_JPEG_QUALITY);
    if let Some(profile) = icc {
        let _ = enc.set_icc_profile(profile.to_vec());
    }
    enc.encode_image(&rgb).ok()?;
    Some(out)
}

fn encode_smart_png(img: &image::DynamicImage, icc: Option<&[u8]>) -> Option<Vec<u8>> {
    use image::ImageEncoder;
    let mut out = Vec::new();
    let mut enc = image::codecs::png::PngEncoder::new(&mut out);
    if let Some(profile) = icc {
        let _ = enc.set_icc_profile(profile.to_vec());
    }
    if img.color().has_alpha() {
        let rgba = img.to_rgba8();
        enc.write_image(&rgba, rgba.width(), rgba.height(), image::ExtendedColorType::Rgba8).ok()?;
    } else {
        let rgb = img.to_rgb8();
        enc.write_image(&rgb, rgb.width(), rgb.height(), image::ExtendedColorType::Rgb8).ok()?;
    }
    Some(out)
}

fn probe_image_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .ok()?
        .into_dimensions()
        .ok()
}

/// Ensure an image is in a format accepted by Rooftop's upload endpoint (PNG, JPEG, GIF, or WebP),
/// with metadata stripped and smart size-aware compression:
/// - Animated GIF, animated WebP, and APNG are never rasterized (animation preserved, metadata stripped).
/// - Static images `<= 2560 px` and `<= 600,000 B` keep their original lossless/native bytes after metadata stripping.
/// - Static images exceeding dimensions or `600,000 B` are downscaled (preserving Display P3/ICC color profile
///   and readable width on ultra-tall scrolling screenshots) and re-encoded (JPEG q85 when opaque; PNG preserving
///   alpha when transparent), never bloating unresized originals.
/// - Windows BMP and macOS TIFF clipboard captures are transcoded cleanly (PNG when small or alpha,
///   JPEG q85 when oversized opaque).
pub fn normalize_image_for_upload(
    bytes: Vec<u8>,
    name: String,
    _mime: &'static str,
) -> Result<(Vec<u8>, String, &'static str)> {
    if let Some((ext, server_mime)) = detect_server_image_format(&bytes) {
        let ext_matches = name
            .rsplit_once('.')
            .map(|(_, cur)| {
                let low = cur.to_ascii_lowercase();
                low == ext || (ext == "jpg" && low == "jpeg")
            })
            .unwrap_or(false);
        let out_name = if ext_matches {
            name.clone()
        } else {
            replace_file_extension(&name, ext)
        };
        let clean = strip_image_metadata(bytes, server_mime);
        let is_animated = server_mime == "image/gif"
            || (server_mime == "image/webp" && is_animated_webp(&clean))
            || (server_mime == "image/png" && is_animated_png(&clean));
        if is_animated {
            return Ok((clean, out_name, server_mime));
        }
        let dims = probe_image_dimensions(&clean);
        let needs_resize = dims.is_some_and(|(w, h)| compute_smart_target_dims(w, h) != (w, h));
        let heavy = clean.len() > SMART_COMPRESS_THRESHOLD_BYTES;
        if !needs_resize && !heavy {
            return Ok((clean, out_name, server_mime));
        }
        let Some((dyn_img, icc)) = load_oriented_with_icc(&clean)
            .or_else(|| image::load_from_memory(&clean).ok().map(|im| (im, None)))
        else {
            return Ok((clean, out_name, server_mime));
        };
        let (orig_w, orig_h) = (dyn_img.width(), dyn_img.height());
        let (tw, th) = compute_smart_target_dims(orig_w, orig_h);
        let resized = tw != orig_w || th != orig_h;
        let work = if resized {
            resized_picture(dyn_img, (tw, th), image::imageops::FilterType::Triangle)
        } else {
            dyn_img
        };
        if has_meaningful_alpha(&work) {
            if let Some(png_bytes) = encode_smart_png(&work, icc.as_deref()) {
                if resized || png_bytes.len() < clean.len() {
                    return Ok((png_bytes, replace_file_extension(&name, "png"), "image/png"));
                }
            }
            return Ok((clean, out_name, server_mime));
        }
        if let Some(jpeg_bytes) = encode_smart_jpeg(&work, icc.as_deref()) {
            if resized || jpeg_bytes.len() < clean.len() {
                if resized && server_mime == "image/png" {
                    if let Some(png_bytes) = encode_smart_png(&work, icc.as_deref()) {
                        if png_bytes.len() < jpeg_bytes.len() {
                            return Ok((png_bytes, replace_file_extension(&name, "png"), "image/png"));
                        }
                    }
                }
                return Ok((jpeg_bytes, replace_file_extension(&name, "jpg"), "image/jpeg"));
            }
        }
        return Ok((clean, out_name, server_mime));
    }

    let (dyn_img, icc) = load_oriented_with_icc(&bytes)
        .or_else(|| image::load_from_memory(&bytes).ok().map(|im| (im, None)))
        .ok_or_else(|| anyhow::anyhow!("unsupported image format"))?;
    let (tw, th) = compute_smart_target_dims(dyn_img.width(), dyn_img.height());
    let resized = tw != dyn_img.width() || th != dyn_img.height();
    let work = if resized {
        resized_picture(dyn_img, (tw, th), image::imageops::FilterType::Triangle)
    } else {
        dyn_img
    };
    let alpha = has_meaningful_alpha(&work);
    let png_bytes = encode_smart_png(&work, icc.as_deref())
        .ok_or_else(|| anyhow::anyhow!("png encode failed"))?;
    if !alpha && (resized || png_bytes.len() > SMART_COMPRESS_THRESHOLD_BYTES) {
        if let Some(jpeg_bytes) = encode_smart_jpeg(&work, icc.as_deref()) {
            if jpeg_bytes.len() < png_bytes.len() {
                return Ok((jpeg_bytes, replace_file_extension(&name, "jpg"), "image/jpeg"));
            }
        }
    }
    let out_name = replace_file_extension(&name, "png");
    Ok((png_bytes, out_name, "image/png"))
}

pub(super) const AVATAR_DECODE_MAX_PX: u32 = 160;

/// The middle square of a picture, at most `AVATAR_DECODE_MAX_PX` wide.
pub(super) fn square_avatar(dyn_img: image::DynamicImage) -> image::DynamicImage {
    let (w, h) = (dyn_img.width(), dyn_img.height());
    let side = w.min(h).max(1);
    let cropped = if w != h {
        dyn_img.crop_imm((w - side) / 2, (h - side) / 2, side, side)
    } else {
        dyn_img
    };
    if side > AVATAR_DECODE_MAX_PX {
        resized_picture(cropped, (AVATAR_DECODE_MAX_PX, AVATAR_DECODE_MAX_PX), image::imageops::FilterType::Triangle)
    } else {
        cropped
    }
}

/// Contrast classification for transparent icons (e.g. a black GitHub Octocat PNG on a dark theme,
/// or a white transparent emblem on a light theme) so UI surfaces can apply an adaptive plate only
/// when an uploaded icon would otherwise vanish into the active theme background.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ImageTone {
    #[default]
    Normal,
    DarkOnTransparent,
    LightOnTransparent,
}

/// Inspect RGBA8 pixels and classify transparent monochrome/near-black or near-white icons.
pub fn classify_rgba_tone(rgba: &[u8]) -> ImageTone {
    let total = rgba.len() / 4;
    if total == 0 {
        return ImageTone::Normal;
    }
    let mut transparent = 0usize;
    let mut opaque = 0usize;
    let mut luma_sum = 0.0f64;
    for px in rgba.chunks_exact(4) {
        let a = px[3];
        if a < 32 {
            transparent += 1;
        } else if a >= 128 {
            opaque += 1;
            let r = px[0] as f64 / 255.0;
            let g = px[1] as f64 / 255.0;
            let b = px[2] as f64 / 255.0;
            luma_sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
    }
    // Only apply contrast plates to genuinely transparent icons (>= 15% transparent, >= 3% visible ink).
    if transparent * 100 < total * 15 || opaque * 100 < total * 3 {
        return ImageTone::Normal;
    }
    let mean_luma = luma_sum / opaque as f64;
    if mean_luma < 0.24 {
        ImageTone::DarkOnTransparent
    } else if mean_luma > 0.82 {
        ImageTone::LightOnTransparent
    } else {
        ImageTone::Normal
    }
}

/// Center-crop and resize a user avatar or room icon image to a crisp square (<= 160px) BGRA `RenderImage`,
/// returning its transparent-contrast classification alongside the decoded frame.
pub fn decode_avatar_with_tone(bytes: &[u8]) -> Option<(Arc<RenderImage>, ImageTone)> {
    let dyn_img = load_oriented_image(bytes)?;
    let sized = square_avatar(dyn_img);
    let mut rgba = sized.to_rgba8();
    let tone = classify_rgba_tone(rgba.as_raw());
    rgba_to_bgra_in_place(&mut rgba);
    let frame = Frame::new(rgba);
    Some((Arc::new(RenderImage::new(smallvec![frame])), tone))
}

/// Center-crop and resize a user avatar image to a crisp square (<= 160px) BGRA `RenderImage`.
pub fn decode_avatar_to_render_image(bytes: &[u8]) -> Option<Arc<RenderImage>> {
    decode_avatar_with_tone(bytes).map(|(im, _)| im)
}

/// Decoded user photo ready for interactive circular avatar framing & zoom.
#[derive(Clone)]
pub struct AvatarCropPreview {
    pub src_w: u32,
    pub src_h: u32,
    pub preview: Arc<RenderImage>,
    pub source_bytes: Arc<Vec<u8>>,
}

/// Decode a picked photo into original dimensions + a <= 1024px BGRA preview for smooth 60 fps framing.
pub fn decode_avatar_crop_preview(bytes: Vec<u8>) -> Option<AvatarCropPreview> {
    let dyn_img = load_oriented_image(&bytes)?;
    let (src_w, src_h) = (dyn_img.width(), dyn_img.height());
    if src_w == 0 || src_h == 0 {
        return None;
    }
    let mut rgba = within(dyn_img, (1024, 1024));
    rgba_to_bgra_in_place(&mut rgba);
    let frame = Frame::new(rgba);
    Some(AvatarCropPreview {
        src_w,
        src_h,
        preview: Arc::new(RenderImage::new(smallvec![frame])),
        source_bytes: Arc::new(bytes),
    })
}

/// Exact 1:1 WYSIWYG crop rectangle `(x0, y0, side)` in source image pixels matching the interactive
/// circular avatar stage (`view_size`, `zoom` in `1.0..=3.5`, `pan_x`/`pan_y` in logical viewport px).
pub fn compute_avatar_crop_rect(
    src_w: u32,
    src_h: u32,
    view_size: f32,
    zoom: f32,
    pan_x: f32,
    pan_y: f32,
) -> (u32, u32, u32) {
    let sw = src_w.max(1) as f32;
    let sh = src_h.max(1) as f32;
    let z = zoom.clamp(1.0, 3.5);
    let base_scale = (view_size / sw).max(view_size / sh);
    let scale = base_scale * z;
    let disp_w = sw * scale;
    let disp_h = sh * scale;
    let max_px = ((disp_w - view_size) * 0.5).max(0.0);
    let max_py = ((disp_h - view_size) * 0.5).max(0.0);
    let clamped_x = pan_x.clamp(-max_px, max_px);
    let clamped_y = pan_y.clamp(-max_py, max_py);
    let left = (view_size - disp_w) * 0.5 + clamped_x;
    let top = (view_size - disp_h) * 0.5 + clamped_y;

    let raw_side = (view_size / scale).round().clamp(1.0, sw.min(sh)) as u32;
    let x0 = ((-left) / scale)
        .round()
        .clamp(0.0, src_w.saturating_sub(raw_side) as f32) as u32;
    let y0 = ((-top) / scale)
        .round()
        .clamp(0.0, src_h.saturating_sub(raw_side) as f32) as u32;
    let side = raw_side.min(src_w - x0).min(src_h - y0).max(1);
    (x0, y0, side)
}

/// Crop the exact user-framed square and resize to a crisp 512x512 avatar (JPEG 92 for opaque photos,
/// PNG when transparency is present). Runs off the UI thread.
pub fn crop_and_encode_avatar(
    bytes: &[u8],
    view_size: f32,
    zoom: f32,
    pan_x: f32,
    pan_y: f32,
) -> Option<(Vec<u8>, &'static str, &'static str)> {
    let dyn_img = load_oriented_image(bytes)?;
    let (x0, y0, side) = compute_avatar_crop_rect(
        dyn_img.width(),
        dyn_img.height(),
        view_size,
        zoom,
        pan_x,
        pan_y,
    );
    let cropped = dyn_img.crop_imm(x0, y0, side, side);
    let resized = resized_picture(cropped, (512, 512), image::imageops::FilterType::Lanczos3);
    let rgba = resized.to_rgba8();
    let has_alpha = rgba.pixels().any(|p| p.0[3] < 250);
    let mut out = Vec::new();
    if has_alpha {
        let mut cursor = std::io::Cursor::new(&mut out);
        resized
            .write_to(&mut cursor, image::ImageFormat::Png)
            .ok()?;
        Some((out, "avatar.png", "image/png"))
    } else {
        let rgb = resized.to_rgb8();
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 92);
        encoder.encode_image(&rgb).ok()?;
        Some((out, "avatar.jpg", "image/jpeg"))
    }
}

/// Export the same 3:1 frame as the web editor, using the preview's transform on the original.
pub fn encode_server_banner(
    bytes: &[u8],
    (width, height, left, top): (f32, f32, f32, f32),
    view: f32,
) -> Option<Vec<u8>> {
    let source = load_oriented_image(bytes)?;
    let axis = |size: u32, shown: f32, offset: f32, frame: f32| {
        let scale = size as f32 / shown;
        let length = ((frame * scale).round() as u32).clamp(1, size);
        (((-offset * scale).round() as u32).min(size - length), length)
    };
    let (x, w) = axis(source.width(), width, left, view);
    let (y, h) = axis(source.height(), height, top, view / 3.);
    let banner = resized_picture(source.crop_imm(x, y, w, h), (1200, 400), image::imageops::FilterType::Lanczos3);
    let mut out = std::io::Cursor::new(Vec::new());
    banner.write_to(&mut out, image::ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

#[test]
fn banner_export_uses_the_selected_third_of_the_photo() {
    let image = image::RgbImage::from_fn(90, 90, |_, y| image::Rgb([if y < 30 { 255u8 } else { 0 }, 0, 0]));
    let mut src = std::io::Cursor::new(Vec::new());
    image.write_to(&mut src, image::ImageFormat::Png).unwrap();
    for (top, red) in [(0., 255), (-160., 0)] {
        let png = encode_server_banner(src.get_ref(), (240., 240., 0., top), 240.).unwrap();
        let result = image::load_from_memory(&png).unwrap().to_rgb8();
        assert_eq!(result.dimensions(), (1200, 400));
        assert_eq!(result.get_pixel(600, 200)[0], red);
    }
}

#[cfg(test)]
mod tone_tests {
    use super::*;

    #[test]
    fn classifies_transparent_dark_and_light_icons_without_touching_colorful_or_opaque() {
        let mut dark_icon = vec![0u8; 4 * 100];
        for i in 0..50 {
            dark_icon[i * 4] = 10;
            dark_icon[i * 4 + 1] = 12;
            dark_icon[i * 4 + 2] = 16;
            dark_icon[i * 4 + 3] = 255;
        }
        assert_eq!(classify_rgba_tone(&dark_icon), ImageTone::DarkOnTransparent);

        let mut light_icon = vec![0u8; 4 * 100];
        for i in 0..50 {
            light_icon[i * 4] = 245;
            light_icon[i * 4 + 1] = 245;
            light_icon[i * 4 + 2] = 250;
            light_icon[i * 4 + 3] = 255;
        }
        assert_eq!(classify_rgba_tone(&light_icon), ImageTone::LightOnTransparent);

        let mut opaque_dark = vec![0u8; 4 * 100];
        for i in 0..100 {
            opaque_dark[i * 4 + 3] = 255;
        }
        assert_eq!(classify_rgba_tone(&opaque_dark), ImageTone::Normal);

        let mut gold_icon = vec![0u8; 4 * 100];
        for i in 0..50 {
            gold_icon[i * 4] = 212;
            gold_icon[i * 4 + 1] = 155;
            gold_icon[i * 4 + 2] = 40;
            gold_icon[i * 4 + 3] = 255;
        }
        assert_eq!(classify_rgba_tone(&gold_icon), ImageTone::Normal);
    }
}

/// Crop before scaling so tall photos never need an oversized intermediate bitmap.
pub fn encode_room_banner(bytes: &[u8]) -> Option<Vec<u8>> {
    let source = super::decode::load_oriented_image(bytes)?;
    let (width, height) = (source.width(), source.height());
    let w = width.min(height.saturating_mul(8));
    let h = height.min((width / 8).max(1));
    let cropped = source.crop_imm((width - w) / 2, (height - h) / 2, w, h);
    let strip = resized_picture(cropped, (1600, 200), image::imageops::FilterType::Lanczos3);
    let mut out = std::io::Cursor::new(Vec::new());
    strip.write_to(&mut out, image::ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

#[test]
fn room_banner_keeps_the_center_of_portrait_and_panorama() {
    for (w, h) in [(80, 160), (320, 10)] {
        let source = image::RgbaImage::from_fn(w, h, |x, y| {
            let inside = x.abs_diff(w / 2) <= 40 && y.abs_diff(h / 2) <= 5;
            image::Rgba([if inside { 255u8 } else { 0 }, 0, 0, 255])
        });
        let mut out = std::io::Cursor::new(Vec::new());
        source.write_to(&mut out, image::ImageFormat::Png).unwrap();
        let bytes = encode_room_banner(out.get_ref()).unwrap();
        let strip = image::load_from_memory(&bytes).unwrap().to_rgba8();
        assert_eq!(strip.dimensions(), (1600, 200));
        assert!(strip.pixels().all(|p| p[0] == 255));
    }
    assert!(encode_room_banner(b"broken").is_none());
}
