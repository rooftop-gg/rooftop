//! The picture of the player drawn inside the app (Linux), and the mouse and keyboard sent back to it.

use std::sync::Arc;

use gpui::RenderImage;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WatchSurfaceStatus {
    #[default]
    Idle,
    Starting,
    Ready,
    Failed,
}

#[derive(Clone)]
pub struct WatchSurfaceFrame {
    pub image: Arc<RenderImage>,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub seq: u64,
}

#[derive(Debug, Clone)]
pub enum WatchInputEvent {
    MouseMove {
        x: f32,
        y: f32,
    },
    MouseDown {
        x: f32,
        y: f32,
        button: &'static str,
        click_count: i32,
    },
    MouseUp {
        x: f32,
        y: f32,
        button: &'static str,
        click_count: i32,
    },
    MouseWheel {
        x: f32,
        y: f32,
        delta_x: f32,
        delta_y: f32,
    },
    KeyDown {
        key: String,
        text: Option<String>,
        modifiers: i32,
    },
    KeyUp {
        key: String,
        modifiers: i32,
    },
    Resize {
        width: u32,
        height: u32,
    },
    Stop,
}

/// Maps a local pointer coordinate `(local_x, local_y)` inside a GPUI tile `(tile_w, tile_h)`
/// rendering a frame `(frame_w, frame_h)` with `ObjectFit::Contain` into exact CDP viewport pixels.
pub fn map_tile_point_to_viewport(
    local_x: f32,
    local_y: f32,
    tile_w: f32,
    tile_h: f32,
    frame_w: u32,
    frame_h: u32,
) -> Option<(f32, f32)> {
    if !local_x.is_finite()
        || !local_y.is_finite()
        || !tile_w.is_finite()
        || !tile_h.is_finite()
        || tile_w <= 0.0
        || tile_h <= 0.0
        || frame_w == 0
        || frame_h == 0
    {
        return None;
    }
    let fw = frame_w as f32;
    let fh = frame_h as f32;
    let scale = (tile_w / fw).min(tile_h / fh);
    if scale <= 0.0 {
        return None;
    }
    let rw = fw * scale;
    let rh = fh * scale;
    let ox = (tile_w - rw) * 0.5;
    let oy = (tile_h - rh) * 0.5;
    if local_x < ox || local_x > ox + rw || local_y < oy || local_y > oy + rh {
        return None;
    }
    let vx = ((local_x - ox) / scale).clamp(0.0, (fw - 1.0).max(0.0));
    let vy = ((local_y - oy) / scale).clamp(0.0, (fh - 1.0).max(0.0));
    Some((vx, vy))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tile_pointer_mapping_handles_contain_letterboxing() {
        assert_eq!(
            map_tile_point_to_viewport(640.0, 100.0, 1280.0, 1000.0, 1280, 720),
            None
        );
        let center = map_tile_point_to_viewport(640.0, 500.0, 1280.0, 1000.0, 1280, 720).unwrap();
        assert!((center.0 - 640.0).abs() < 0.5);
        assert!((center.1 - 360.0).abs() < 0.5);

        assert_eq!(
            map_tile_point_to_viewport(50.0, 360.0, 1600.0, 720.0, 1280, 720),
            None
        );
        let left_edge = map_tile_point_to_viewport(160.0, 360.0, 1600.0, 720.0, 1280, 720).unwrap();
        assert!(left_edge.0 < 1.0);
        assert!((left_edge.1 - 360.0).abs() < 0.5);
    }
}
