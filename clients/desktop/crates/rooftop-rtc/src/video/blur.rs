//! The blurred background behind a face.

use livekit::webrtc::video_frame::{I420Buffer, VideoBuffer};

/// Fast separable O(1)-per-pixel box blur on a single strided 8-bit plane.
fn box_blur_plane_in_place(plane: &mut [u8], stride: usize, w: usize, h: usize, radius: usize) {
    if w < 3 || h < 3 || radius == 0 || stride < w || plane.len() < (h - 1) * stride + w {
        return;
    }
    let mut tmp = vec![0u8; w * h];
    let r = radius.min(w - 1).min(h - 1);
    let win = (2 * r + 1) as u32;
    let half = win / 2;
    for y in 0..h {
        let row = &plane[y * stride..y * stride + w];
        let out_row = &mut tmp[y * w..(y + 1) * w];
        let mut sum: u32 = (r as u32 + 1) * row[0] as u32;
        for x in 1..=r {
            sum += row[x.min(w - 1)] as u32;
        }
        for x in 0..w {
            out_row[x] = ((sum + half) / win) as u8;
            let add_idx = (x + r + 1).min(w - 1);
            let sub_idx = x.saturating_sub(r);
            sum = sum + row[add_idx] as u32 - row[sub_idx] as u32;
        }
    }
    for x in 0..w {
        let mut sum: u32 = (r as u32 + 1) * tmp[x] as u32;
        for y in 1..=r {
            sum += tmp[y.min(h - 1) * w + x] as u32;
        }
        for y in 0..h {
            plane[y * stride + x] = ((sum + half) / win) as u8;
            let add_y = (y + r + 1).min(h - 1);
            let sub_y = y.saturating_sub(r);
            sum = sum + tmp[add_y * w + x] as u32 - tmp[sub_y * w + x] as u32;
        }
    }
}

/// Blend a single plane of `dst` with `blurred` using a feathered radial face/torso oval mask:
/// center stays 100% crisp, outer background is 100% softly blurred, smoothstep feather in between.
fn blend_radial_oval_plane(
    dst: &mut [u8],
    dst_stride: usize,
    blurred: &[u8],
    blur_stride: usize,
    w: usize,
    h: usize,
) {
    if w == 0 || h == 0 {
        return;
    }
    let inv_w = 1.0f32 / (w as f32);
    let inv_h = 1.0f32 / (h as f32);
    const CX: f32 = 0.50;
    const CY: f32 = 0.56;
    const INV_RX: f32 = 1.0 / 0.30;
    const INV_RY: f32 = 1.0 / 0.42;
    const INNER_D: f32 = 0.80;
    const INNER_D2: f32 = INNER_D * INNER_D;
    const OUTER_D: f32 = 1.40;
    const OUTER_D2: f32 = OUTER_D * OUTER_D;
    const INV_BAND: f32 = 1.0 / (OUTER_D - INNER_D);

    for y in 0..h {
        let ny = (y as f32 + 0.5) * inv_h;
        let dy = (ny - CY) * INV_RY;
        let dy2 = dy * dy;
        let d_row = &mut dst[y * dst_stride..y * dst_stride + w];
        let b_row = &blurred[y * blur_stride..y * blur_stride + w];
        if dy2 >= OUTER_D2 {
            d_row.copy_from_slice(b_row);
            continue;
        }
        for x in 0..w {
            let nx = (x as f32 + 0.5) * inv_w;
            let dx = (nx - CX) * INV_RX;
            let d2 = dx * dx + dy2;
            if d2 <= INNER_D2 {
                continue;
            }
            if d2 >= OUTER_D2 {
                d_row[x] = b_row[x];
            } else {
                let t = (d2.sqrt() - INNER_D) * INV_BAND;
                let s = t * t * (3.0 - 2.0 * t);
                let a = (s * 256.0 + 0.5) as u32;
                let inv_a = 256 - a;
                d_row[x] = ((d_row[x] as u32 * inv_a + b_row[x] as u32 * a) >> 8) as u8;
            }
        }
    }
}

/// Fast, zero-dependency radial center-preserve background blur directly on an `I420Buffer`.
/// Downscales via SIMD `libyuv` (`I420Buffer::scale`), applies a 2-pass separable box blur,
/// upscales back, and blends only outside the centered face/torso oval with smooth feathering.
pub fn apply_radial_bg_blur_i420(i420: &mut I420Buffer) {
    let w = i420.width();
    let h = i420.height();
    if w < 16 || h < 16 {
        return;
    }
    let bw = ((w / 8).max(8) & !1).min(w);
    let bh = ((h / 8).max(8) & !1).min(h);
    let mut small = i420.scale(bw as i32, bh as i32);
    {
        let (sy, su, sv) = small.strides();
        let sw = small.width() as usize;
        let sh = small.height() as usize;
        let cw = sw.div_ceil(2);
        let ch = sh.div_ceil(2);
        let (y, u, v) = small.data_mut();
        for _ in 0..2 {
            box_blur_plane_in_place(y, sy as usize, sw, sh, 2);
            box_blur_plane_in_place(u, su as usize, cw, ch, 1);
            box_blur_plane_in_place(v, sv as usize, cw, ch, 1);
        }
    }
    let blurred = small.scale(w as i32, h as i32);
    let (dsy, dsu, dsv) = i420.strides();
    let (bsy, bsu, bsv) = blurred.strides();
    let (by, bu, bv) = blurred.data();
    let (dy, du, dv) = i420.data_mut();
    let uw = w as usize;
    let uh = h as usize;
    let cw = uw.div_ceil(2);
    let ch = uh.div_ceil(2);
    blend_radial_oval_plane(dy, dsy as usize, by, bsy as usize, uw, uh);
    blend_radial_oval_plane(du, dsu as usize, bu, bsu as usize, cw, ch);
    blend_radial_oval_plane(dv, dsv as usize, bv, bsv as usize, cw, ch);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn radial_bg_blur_preserves_dimensions_center_sharp_and_softens_borders() {
        // 128x96 high-contrast vertical stripes (alternating 20 / 235 luma every 2px).
        let (w, h) = (128u32, 96u32);
        let mut i420 = I420Buffer::new(w, h);
        let (sy, su, sv) = i420.strides();
        {
            let (y, u, v) = i420.data_mut();
            for row in 0..h as usize {
                for col in 0..w as usize {
                    y[row * sy as usize + col] = if (col / 2) % 2 == 0 { 20 } else { 235 };
                }
            }
            for row in 0..(h / 2) as usize {
                for col in 0..(w / 2) as usize {
                    u[row * su as usize + col] = 128;
                    v[row * sv as usize + col] = 128;
                }
            }
        }
        let orig_center: Vec<u8> = {
            let (y, _, _) = i420.data();
            let row = (h / 2) as usize;
            y[row * sy as usize + 56..row * sy as usize + 72].to_vec()
        };

        apply_radial_bg_blur_i420(&mut i420);

        assert_eq!((i420.width(), i420.height()), (w, h));
        let (y, _, _) = i420.data();
        let (sy, _, _) = i420.strides();
        // Center oval pixels must remain bit-exact sharp.
        let after_center = &y[(h / 2) as usize * sy as usize + 56..(h / 2) as usize * sy as usize + 72];
        assert_eq!(after_center, orig_center.as_slice(), "center oval must stay crisp");

        // Border stripes (top-left corner) must be strongly softened (low contrast vs 215 original).
        let border_row = &y[2 * sy as usize..2 * sy as usize + 16];
        let bmin = *border_row.iter().min().unwrap();
        let bmax = *border_row.iter().max().unwrap();
        assert!(
            bmax.saturating_sub(bmin) < 40,
            "border stripes should be softly blurred, got min={bmin} max={bmax}"
        );
    }
}
