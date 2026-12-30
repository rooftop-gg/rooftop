//! Pixels: from one layout to another (BGRA, RGBA, NV12, YUYV, I420), smaller, or mirrored.

use livekit::webrtc::{
    native::yuv_helper,
    video_frame::{I420Buffer, VideoBuffer},
};

pub fn rgba_to_i420(rgba: &[u8], width: u32, height: u32) -> I420Buffer {
    rgba_to_i420_strided(rgba, width * 4, width, height)
        .unwrap_or_else(|| I420Buffer::new(width.max(2), height.max(2)))
}

pub fn rgba_to_i420_strided(
    rgba: &[u8],
    src_stride: u32,
    width: u32,
    height: u32,
) -> Option<I420Buffer> {
    if width == 0 || height == 0 || src_stride < width.saturating_mul(4) {
        return None;
    }
    let min_bytes = (src_stride as usize).checked_mul(height as usize)?;
    if rgba.len() < min_bytes {
        return None;
    }
    let mut i420 = I420Buffer::new(width, height);
    let (sy, su, sv) = i420.strides();
    let (y, u, v) = i420.data_mut();
    yuv_helper::abgr_to_i420(
        rgba,
        src_stride,
        y,
        sy,
        u,
        su,
        v,
        sv,
        width as i32,
        height as i32,
    );
    Some(i420)
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn bgra_to_i420_strided(
    bgra: &[u8],
    src_stride: u32,
    width: u32,
    height: u32,
) -> Option<I420Buffer> {
    if width == 0 || height == 0 || src_stride < width.saturating_mul(4) {
        return None;
    }
    let min_bytes = (src_stride as usize).checked_mul(height as usize)?;
    if bgra.len() < min_bytes {
        return None;
    }
    let mut i420 = I420Buffer::new(width, height);
    let (sy, su, sv) = i420.strides();
    let (y, u, v) = i420.data_mut();
    yuv_helper::argb_to_i420(
        bgra,
        src_stride,
        y,
        sy,
        u,
        su,
        v,
        sv,
        width as i32,
        height as i32,
    );
    Some(i420)
}

pub fn i420_to_bgra(i420: &I420Buffer) -> (u32, u32, Vec<u8>) {
    let w = i420.width();
    let h = i420.height();
    let Some(len) = (w as usize).checked_mul(h as usize).and_then(|px| px.checked_mul(4)) else {
        return (0, 0, Vec::new());
    };
    if len == 0 {
        return (w, h, Vec::new());
    }
    let (sy, su, sv) = i420.strides();
    let (y, u, v) = i420.data();
    // Skip zero-filling 8-33 MB before libyuv overwrites every single pixel unconditionally.
    let mut bgra = Vec::with_capacity(len);
    #[allow(clippy::uninit_vec)]
    unsafe {
        bgra.set_len(len);
    }
    yuv_helper::i420_to_argb(
        y,
        sy,
        u,
        su,
        v,
        sv,
        &mut bgra,
        w * 4,
        w as i32,
        h as i32,
    );
    (w, h, bgra)
}

unsafe extern "C" {
    /// SIMD-accelerated 4-channel scaler from statically linked `libyuv` (`libwebrtc`).
    /// Works identically on BGRA, BGRx, RGBA and RGBx because each 8-bit channel scales independently.
    fn ARGBScale(
        src_argb: *const u8,
        src_stride_argb: i32,
        src_width: i32,
        src_height: i32,
        dst_argb: *mut u8,
        dst_stride_argb: i32,
        dst_width: i32,
        dst_height: i32,
        filtering: i32,
    ) -> i32;
}

/// Downscale a 4-byte-per-pixel buffer (BGRA or RGBA) into a reused scratch buffer via libyuv SIMD
/// `ARGBScale` (`kFilterBilinear = 2`) BEFORE YUV conversion. On 4K -> 1080p capture this eliminates
/// the 12.4 MB 4K I420 allocation and converts 4x fewer pixels to YUV.
pub fn scale_argb_into(
    src: &[u8],
    src_stride: u32,
    src_w: u32,
    src_h: u32,
    dst_w: u32,
    dst_h: u32,
    scratch: &mut Vec<u8>,
) -> bool {
    if src_w == 0
        || src_h == 0
        || dst_w == 0
        || dst_h == 0
        || src_stride < src_w.saturating_mul(4)
    {
        return false;
    }
    let Some(min_src) = (src_stride as usize).checked_mul(src_h as usize) else {
        return false;
    };
    if src.len() < min_src {
        return false;
    }
    let Some(dst_stride) = dst_w.checked_mul(4) else {
        return false;
    };
    let Some(dst_len) = (dst_stride as usize).checked_mul(dst_h as usize) else {
        return false;
    };
    if scratch.len() != dst_len {
        scratch.resize(dst_len, 0);
    }
    let filter_mode = if dst_w < src_w || dst_h < src_h {
        3 // libyuv::kFilterBox: area-averaging filter preserves crisp text & edges when downscaling
    } else {
        2 // libyuv::kFilterBilinear
    };
    let rc = unsafe {
        ARGBScale(
            src.as_ptr(),
            src_stride as i32,
            src_w as i32,
            src_h as i32,
            scratch.as_mut_ptr(),
            dst_stride as i32,
            dst_w as i32,
            dst_h as i32,
            filter_mode,
        )
    };
    rc == 0
}

/// Convert strided 4-bpp BGRA/RGBA straight to target-sized I420: downscales via SIMD `ARGBScale`
/// into `scratch_scaled` before YUV conversion whenever source exceeds `max_w x max_h`.
pub(super) fn packed4_to_scaled_i420(
    raw: &[u8],
    src_stride: u32,
    w: u32,
    h: u32,
    max_w: u32,
    max_h: u32,
    is_bgra: bool,
    scratch_scaled: &mut Vec<u8>,
) -> Option<I420Buffer> {
    // libwebrtc gives a picture of one pixel for a window it cannot see (minimized, on another
    // workspace), and stops the whole app on a picture without any.
    if w < 2 || h < 2 {
        return None;
    }
    let (tw, th) = fit_aspect_even(w, h, max_w, max_h);
    if (tw < w || th < h) && scale_argb_into(raw, src_stride, w, h, tw, th, scratch_scaled) {
        if is_bgra {
            bgra_to_i420_strided(scratch_scaled, tw * 4, tw, th)
        } else {
            rgba_to_i420_strided(scratch_scaled, tw * 4, tw, th)
        }
    } else {
        let mut i420 = if is_bgra {
            bgra_to_i420_strided(raw, src_stride, w, h)?
        } else {
            rgba_to_i420_strided(raw, src_stride, w, h)?
        };
        if tw != w || th != h {
            i420 = i420.scale(tw as i32, th as i32);
        }
        Some(i420)
    }
}

/// Compute aspect-ratio-preserving even dimensions that fit inside `max_w x max_h`
/// (prevents stretching 16:10 MacBook displays, ultrawides, or portrait windows to 16:9).
pub fn fit_aspect_even(src_w: u32, src_h: u32, max_w: u32, max_h: u32) -> (u32, u32) {
    if src_w == 0 || src_h == 0 || max_w == 0 || max_h == 0 {
        return (2, 2);
    }
    let scale = (max_w as f64 / src_w as f64)
        .min(max_h as f64 / src_h as f64)
        .min(1.0);
    let w = (((src_w as f64 * scale).round() as u32) & !1).max(2);
    let h = (((src_h as f64 * scale).round() as u32) & !1).max(2);
    (w, h)
}

/// Convert an NV12 frame (tightly packed OR row-stride padded by Windows Media Foundation / AVFoundation)
/// directly to an `I420Buffer` without allocating RGBA or failing on padded row strides.
pub fn nv12_to_i420(data: &[u8], width: u32, height: u32) -> Option<I420Buffer> {
    let w = (width & !1) as usize;
    let h = (height & !1) as usize;
    if w < 2 || h < 2 {
        return None;
    }
    let packed = w.checked_mul(h)?.checked_mul(3)? / 2;
    if data.len() < packed {
        return None;
    }
    let aligned_h = (h + 15) & !15;
    let height_padded = w.checked_mul(aligned_h)?.checked_mul(3)? / 2;
    let (stride, uv_offset) = if data.len() == packed {
        (w, w.checked_mul(h)?)
    } else if aligned_h > h && data.len() == height_padded {
        // Common 16-line vertical alignment (e.g. 1920x1080 NV12 -> 1920x1088 Y plane).
        (w, w.checked_mul(aligned_h)?)
    } else if (data.len() * 2) % (h * 3) == 0 {
        let inferred = (data.len() * 2) / (h * 3);
        let s = if inferred >= w { inferred } else { w };
        (s, s.checked_mul(h)?)
    } else {
        (w, w.checked_mul(h)?)
    };
    let uv_rows = h / 2;
    if uv_offset.checked_add(stride.checked_mul(uv_rows)?)? > data.len() {
        return None;
    }

    let mut i420 = I420Buffer::new(w as u32, h as u32);
    let (sy, su, sv) = i420.strides();
    let (sy, su, sv) = (sy as usize, su as usize, sv as usize);
    let (y_dst, u_dst, v_dst) = i420.data_mut();
    for row in 0..h {
        let src = &data[row * stride..row * stride + w];
        y_dst[row * sy..row * sy + w].copy_from_slice(src);
    }
    let cw = w / 2;
    for row in 0..uv_rows {
        let src = &data[uv_offset + row * stride..uv_offset + row * stride + w];
        let u_row = &mut u_dst[row * su..row * su + cw];
        let v_row = &mut v_dst[row * sv..row * sv + cw];
        for col in 0..cw {
            u_row[col] = src[col * 2];
            v_row[col] = src[col * 2 + 1];
        }
    }
    Some(i420)
}

/// Convert a YUYV 4:2:2 frame (tightly packed OR row-stride padded) directly to `I420Buffer`.
pub fn yuyv_to_i420(data: &[u8], width: u32, height: u32) -> Option<I420Buffer> {
    let w = (width & !1) as usize;
    let h = (height & !1) as usize;
    if w < 2 || h < 2 {
        return None;
    }
    let row_min = w.checked_mul(2)?;
    let packed = row_min.checked_mul(h)?;
    if data.len() < packed {
        return None;
    }
    let stride = if data.len() == packed {
        row_min
    } else if data.len() % h == 0 {
        let inferred = data.len() / h;
        if inferred >= row_min { inferred } else { row_min }
    } else {
        row_min
    };
    if stride.checked_mul(h)? > data.len() {
        return None;
    }

    let mut i420 = I420Buffer::new(w as u32, h as u32);
    let (sy, su, sv) = i420.strides();
    let (sy, su, sv) = (sy as usize, su as usize, sv as usize);
    let (y_dst, u_dst, v_dst) = i420.data_mut();
    let cw = w / 2;
    for row in (0..h).step_by(2) {
        let r0 = &data[row * stride..row * stride + row_min];
        let r1 = &data[(row + 1) * stride..(row + 1) * stride + row_min];
        let (first_part, rest) = y_dst[(row * sy)..].split_at_mut(sy);
        let y0_dst = &mut first_part[..w];
        let y1_dst = &mut rest[..w];
        let u_row = &mut u_dst[(row / 2) * su..(row / 2) * su + cw];
        let v_row = &mut v_dst[(row / 2) * sv..(row / 2) * sv + cw];
        for col in 0..cw {
            let p = col * 4;
            y0_dst[col * 2] = r0[p];
            y0_dst[col * 2 + 1] = r0[p + 2];
            y1_dst[col * 2] = r1[p];
            y1_dst[col * 2 + 1] = r1[p + 2];
            u_row[col] = ((u16::from(r0[p + 1]) + u16::from(r1[p + 1]) + 1) >> 1) as u8;
            v_row[col] = ((u16::from(r0[p + 3]) + u16::from(r1[p + 3]) + 1) >> 1) as u8;
        }
    }
    Some(i420)
}

pub fn flip_rgba_horizontal_in_place(buf: &mut [u8], w: u32, h: u32) {
    let w = w as usize;
    let h = h as usize;
    let row_bytes = w * 4;
    if buf.len() < row_bytes * h {
        return;
    }
    for y in 0..h {
        let row = &mut buf[y * row_bytes..(y + 1) * row_bytes];
        for x in 0..(w / 2) {
            let l = x * 4;
            let r = (w - 1 - x) * 4;
            for c in 0..4 {
                row.swap(l + c, r + c);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_single_pixel_of_a_window_out_of_sight_is_no_picture() {
        let mut scratch = Vec::new();
        for (w, h) in [(1, 1), (1, 40), (40, 1), (0, 0)] {
            let raw = vec![0u8; 40 * 40 * 4];
            assert!(packed4_to_scaled_i420(&raw, 160, w, h, 1280, 720, true, &mut scratch).is_none());
        }
    }

    #[test]
    fn a_strided_bgra_frame_converts_without_its_padding() {
        // What the desktop capturer hands over: BGRA rows longer than the picture (here 64 px wide,
        // rows of 72 px), the extra bytes white. The picture is pure red.
        let (w, h, stride) = (64u32, 36u32, 72u32 * 4);
        let mut raw = vec![255u8; (stride * h) as usize];
        for row in 0..h {
            for col in 0..w {
                let p = (row * stride + col * 4) as usize;
                raw[p..p + 4].copy_from_slice(&[0, 0, 255, 255]); // B G R A
            }
        }
        let mut scratch = Vec::new();
        for (max_w, max_h, out_w, out_h) in [(1920, 1080, 64, 36), (32, 18, 32, 18)] {
            let i420 =
                packed4_to_scaled_i420(&raw, stride, w, h, max_w, max_h, true, &mut scratch)
                    .expect("converted");
            assert_eq!((i420.width(), i420.height()), (out_w, out_h));
            let (y, u, v) = i420.data();
            let (sy, _, _) = i420.strides();
            for row in 0..out_h as usize {
                for &luma in &y[row * sy as usize..row * sy as usize + out_w as usize] {
                    assert!((70..=95).contains(&luma), "red, not the white padding: Y={luma}");
                }
            }
            assert!(v[0] > 200 && u[0] < 128, "red chroma: U={} V={}", u[0], v[0]);
        }
    }

    #[test]
    fn horizontal_mirror_flips_rgba_pixels_in_place() {
        // 2x1 image: left pixel = red, right pixel = blue
        let mut px = vec![255, 0, 0, 255, 0, 0, 255, 255];
        flip_rgba_horizontal_in_place(&mut px, 2, 1);
        assert_eq!(px, vec![0, 0, 255, 255, 255, 0, 0, 255]);
    }

    #[test]
    fn rgba_to_i420_to_bgra_preserves_channel_order() {
        let w = 16u32;
        let h = 16u32;
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for _ in 0..(w * h) {
            rgba.extend_from_slice(&[101, 84, 250, 255]);
        }
        let i420 = rgba_to_i420(&rgba, w, h);
        let (ow, oh, bgra) = i420_to_bgra(&i420);
        assert_eq!((ow, oh), (w, h));
        let b = bgra[0] as i32;
        let g = bgra[1] as i32;
        let r = bgra[2] as i32;
        assert!((r - 101).abs() <= 10);
        assert!((g - 84).abs() <= 10);
        assert!((b - 250).abs() <= 10);
    }

    #[test]
    fn bgra_strided_handles_row_padding_and_preserves_colors() {
        let w = 16u32;
        let h = 16u32;
        let stride = w * 4 + 16; // 16 bytes trailing row padding (common in PipeWire/Wayland)
        let mut bgra = vec![0u8; (stride * h) as usize];
        for y in 0..h as usize {
            for x in 0..w as usize {
                let off = y * stride as usize + x * 4;
                bgra[off] = 240;     // B
                bgra[off + 1] = 80;  // G
                bgra[off + 2] = 40;  // R
                bgra[off + 3] = 255; // A
            }
        }
        let i420 = bgra_to_i420_strided(&bgra, stride, w, h).expect("strided conversion");
        let (ow, oh, out) = i420_to_bgra(&i420);
        assert_eq!((ow, oh), (w, h));
        assert!((out[0] as i32 - 240).abs() <= 10);
        assert!((out[1] as i32 - 80).abs() <= 10);
        assert!((out[2] as i32 - 40).abs() <= 10);
        assert!(bgra_to_i420_strided(&bgra[..10], stride, w, h).is_none());
    }

    #[test]
    fn nv12_to_i420_handles_packed_and_strided_buffers() {
        let (w, h) = (8u32, 4u32);
        // Packed NV12 (8x4 -> Y=32, UV=16, total=48)
        let mut packed = vec![0u8; 48];
        for i in 0..32 {
            packed[i] = 180;
        }
        for i in 0..8 {
            packed[32 + i * 2] = 90;  // U
            packed[32 + i * 2 + 1] = 200; // V
        }
        let i420 = nv12_to_i420(&packed, w, h).expect("packed nv12");
        assert_eq!((i420.width(), i420.height()), (w, h));
        let (y, u, v) = i420.data();
        assert_eq!(y[0], 180);
        assert_eq!(u[0], 90);
        assert_eq!(v[0], 200);

        // Row-stride padded NV12 (stride=16 for w=8, h=4 -> Y=64, UV=32, total=96)
        let mut strided = vec![0u8; 96];
        for row in 0..4 {
            for col in 0..8 {
                strided[row * 16 + col] = 140;
            }
        }
        for row in 0..2 {
            for col in 0..4 {
                strided[64 + row * 16 + col * 2] = 77;
                strided[64 + row * 16 + col * 2 + 1] = 211;
            }
        }
        let i420_s = nv12_to_i420(&strided, w, h).expect("strided nv12");
        let (ys, us, vs) = i420_s.data();
        assert_eq!(ys[0], 140);
        assert_eq!(us[0], 77);
        assert_eq!(vs[0], 211);

        // 16-line height-aligned NV12 (e.g. 8x10 -> Y plane padded to 16 rows: Y=128, UV=64, total=192)
        let (hw, hh) = (8u32, 10u32);
        let mut h_padded = vec![0u8; 8 * 16 * 3 / 2];
        for row in 0..10 {
            for col in 0..8 {
                h_padded[row * 8 + col] = 166;
            }
        }
        let uv_off = 8 * 16;
        for row in 0..5 {
            for col in 0..4 {
                h_padded[uv_off + row * 8 + col * 2] = 66;
                h_padded[uv_off + row * 8 + col * 2 + 1] = 222;
            }
        }
        let i420_h = nv12_to_i420(&h_padded, hw, hh).expect("height-aligned nv12");
        let (yh, uh, vh) = i420_h.data();
        assert_eq!(yh[0], 166);
        assert_eq!(uh[0], 66);
        assert_eq!(vh[0], 222);
    }

    #[test]
    fn yuyv_to_i420_handles_packed_and_strided_buffers() {
        let (w, h) = (4u32, 2u32);
        // Y0=100 U=80 Y1=120 V=200 repeated across 2 macro-pixels per row, with 4 bytes trailing row pad (stride=12)
        let mut strided = vec![0u8; 24];
        for row in 0..2 {
            let base = row * 12;
            strided[base..base + 8].copy_from_slice(&[100, 80, 120, 200, 100, 80, 120, 200]);
        }
        let i420 = yuyv_to_i420(&strided, w, h).expect("strided yuyv");
        let (y, u, v) = i420.data();
        assert_eq!(y[0], 100);
        assert_eq!(y[1], 120);
        assert_eq!(u[0], 80);
        assert_eq!(v[0], 200);
    }

    #[test]
    fn packed4_simd_downscale_converts_4k_to_1080p_preserving_color() {
        let (w, h) = (3840u32, 2160u32);
        let mut bgra = vec![0u8; (w * h * 4) as usize];
        for px in bgra.chunks_exact_mut(4) {
            px[0] = 250; // B
            px[1] = 84;  // G
            px[2] = 101; // R
            px[3] = 255;
        }
        let mut scratch = Vec::new();
        let i420 = packed4_to_scaled_i420(&bgra, w * 4, w, h, 1920, 1080, true, &mut scratch)
            .expect("scaled i420");
        assert_eq!(i420.width(), 1920);
        assert_eq!(i420.height(), 1080);
        let (_, _, out_bgra) = i420_to_bgra(&i420);
        let mid = (1080 / 2 * 1920 + 1920 / 2) * 4;
        assert!((out_bgra[mid + 2] as i32 - 101).abs() <= 12);
        assert!((out_bgra[mid + 1] as i32 - 84).abs() <= 12);
        assert!((out_bgra[mid] as i32 - 250).abs() <= 12);
    }
}
