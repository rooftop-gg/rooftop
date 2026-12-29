//! A picture as the app draws it, whole in its box.

use gpui::RenderImage;
use image::{Frame, RgbaImage};
use smallvec::smallvec;
use std::sync::Arc;

#[derive(Clone)]
pub struct DecodedVideoFrame {
    pub peer_id: String,
    pub peer_name: String,
    pub height: u32,
    pub fps: u32,
    pub image: Arc<RenderImage>,
    pub is_local: bool,
    pub is_camera: bool,
}

pub fn bgra_to_render_image(width: u32, height: u32, bgra: Vec<u8>) -> Option<Arc<RenderImage>> {
    let img = RgbaImage::from_raw(width, height, bgra)?;
    let frame = Frame::new(img);
    Some(Arc::new(RenderImage::new(smallvec![frame])))
}

/// A stream's or a camera's picture, whole in the box that holds it, with black bands where the shapes
/// differ. Laid out over the box (absolute, `inset_0`): in the flow, gpui gives an `img` the picture's
/// ratio, so a `size_full` picture whose box height is not fixed takes `height = width / ratio` and
/// overflows a container of another aspect ratio, getting clipped by `overflow_hidden`. The box must be `relative`.
pub fn whole_picture(image: Arc<RenderImage>) -> gpui::Img {
    use gpui::{ObjectFit, Styled, StyledImage};
    gpui::img(image)
        .absolute()
        .inset_0()
        .size_full()
        .object_fit(ObjectFit::Contain)
}

#[cfg(any(test, feature = "test-support"))]
thread_local! {
    /// Where each stream's picture was laid out in the last frames, by the streamer's name (tests only).
    pub static STREAM_PICTURES: std::cell::RefCell<Vec<(String, gpui::Bounds<gpui::Pixels>)>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

/// The box of a stream's picture, whose first child is that picture: tests read where it was laid out.
pub fn record_stream_picture(tile: gpui::Div, _name: &str) -> gpui::Div {
    #[cfg(any(test, feature = "test-support"))]
    {
        let name = _name.to_string();
        return tile.on_children_prepainted(move |b, _, _| {
            if let Some(pic) = b.first() {
                STREAM_PICTURES.with(|p| p.borrow_mut().push((name.clone(), *pic)));
            }
        });
    }
    #[cfg(not(any(test, feature = "test-support")))]
    tile
}
