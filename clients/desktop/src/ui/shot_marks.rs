//! What is drawn on a feedback's screenshot (`src/shot-marks.ts`): circled in red, or hidden under a black box. Kept
//! beside the picture, in shares of its width and height, until it is sent: then the marks are part of its pixels.

use std::sync::Arc;

use gpui::{Bounds, PathBuilder, Pixels, RenderImage, Window, fill, point, px, rgb, size};

/// Red as a felt pen, whatever the theme and the picture under it.
const CIRCLE_RED: u32 = 0xFF3B30;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum MarkTool {
    #[default]
    Circle,
    Hide,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Mark {
    pub tool: MarkTool,
    points: Vec<(f32, f32)>,
}

impl Mark {
    pub fn begin(tool: MarkTool, at: (f32, f32)) -> Self {
        Self { tool, points: vec![inside(at)] }
    }

    /// A red line follows the mouse; a box goes from where it began to where it is.
    pub fn extend(&mut self, to: (f32, f32)) {
        if self.tool == MarkTool::Hide {
            self.points.truncate(1);
        }
        self.points.push(inside(to));
    }

    /// Left, top, right, bottom.
    fn edges(&self) -> (f32, f32, f32, f32) {
        let (a, b) = (self.points[0], self.points[self.points.len() - 1]);
        (a.0.min(b.0), a.1.min(b.1), a.0.max(b.0), a.1.max(b.1))
    }

    /// A press without a move is no mark.
    pub fn worth_keeping(&self) -> bool {
        if self.tool == MarkTool::Hide {
            let (left, top, right, bottom) = self.edges();
            return right - left > 0.004 && bottom - top > 0.004;
        }
        let from = self.points[0];
        self.points.iter().any(|p| (p.0 - from.0).abs() + (p.1 - from.1).abs() > 0.008)
    }
}

fn inside(at: (f32, f32)) -> (f32, f32) {
    (at.0.clamp(0., 1.), at.1.clamp(0., 1.))
}

fn line_width(width: f32, height: f32) -> f32 {
    (width.min(height) * 0.008).max(3.)
}

/// The marks over the picture on screen. The lines first: a box hides what is under it, a line included.
pub fn paint(marks: &[Mark], over: Bounds<Pixels>, window: &mut Window) {
    let (w, h) = (f32::from(over.size.width), f32::from(over.size.height));
    let at = |p: (f32, f32)| point(over.origin.x + px(p.0 * w), over.origin.y + px(p.1 * h));
    for mark in marks.iter().filter(|m| m.tool == MarkTool::Circle && m.points.len() > 1) {
        let mut line = PathBuilder::stroke(px(line_width(w, h)));
        line.move_to(at(mark.points[0]));
        for p in &mark.points[1..] {
            line.line_to(at(*p));
        }
        if let Ok(path) = line.build() {
            window.paint_path(path, rgb(CIRCLE_RED)); // design-ok: the pen's red
        }
    }
    for mark in marks.iter().filter(|m| m.tool == MarkTool::Hide) {
        let (left, top, right, bottom) = mark.edges();
        let corner = at((left, top));
        window.paint_quad(fill(Bounds::new(corner, size(px((right - left) * w), px((bottom - top) * h))), rgb(0x000000))); // design-ok: opaque black
    }
}

/// The picture with its marks in its pixels, and what is shown of it. An error rather than a picture whose hidden
/// parts would show.
pub fn burn(data_url: &str, marks: &[Mark]) -> Result<(String, Arc<RenderImage>), String> {
    let mut picture = crate::os_shell::decode_feedback_image(data_url)?;
    draw(&mut picture, marks);
    crate::os_shell::encode_feedback_image(image::DynamicImage::ImageRgb8(picture))
}

fn draw(picture: &mut image::RgbImage, marks: &[Mark]) {
    let (w, h) = (picture.width() as f32, picture.height() as f32);
    let half = line_width(w, h) / 2.;
    for mark in marks.iter().filter(|m| m.tool == MarkTool::Circle) {
        for pair in mark.points.windows(2) {
            let (a, b) = ((pair[0].0 * w, pair[0].1 * h), (pair[1].0 * w, pair[1].1 * h));
            let (x0, x1) = ((a.0.min(b.0) - half - 1.).max(0.) as u32, ((a.0.max(b.0) + half + 1.).ceil() as u32).min(picture.width()));
            let (y0, y1) = ((a.1.min(b.1) - half - 1.).max(0.) as u32, ((a.1.max(b.1) + half + 1.).ceil() as u32).min(picture.height()));
            for (x, y) in (y0..y1).flat_map(|y| (x0..x1).map(move |x| (x, y))) {
                let ink = (half + 0.5 - distance((x as f32 + 0.5, y as f32 + 0.5), a, b)).clamp(0., 1.);
                if ink > 0. {
                    let pixel = picture.get_pixel_mut(x, y);
                    for (i, shift) in [16, 8, 0].into_iter().enumerate() {
                        let red = ((CIRCLE_RED >> shift) & 0xFF) as f32;
                        let was = pixel.0[i] as f32;
                        pixel.0[i] = (was + (red - was) * ink).round() as u8;
                    }
                }
            }
        }
    }
    for mark in marks.iter().filter(|m| m.tool == MarkTool::Hide) {
        let (left, top, right, bottom) = mark.edges();
        // Whole pixels, outwards: no edge lets what is under it show through.
        let (x0, x1) = ((left * w).floor() as u32, ((right * w).ceil() as u32).min(picture.width()));
        let (y0, y1) = ((top * h).floor() as u32, ((bottom * h).ceil() as u32).min(picture.height()));
        for (x, y) in (y0..y1).flat_map(|y| (x0..x1).map(move |x| (x, y))) {
            picture.put_pixel(x, y, image::Rgb([0, 0, 0]));
        }
    }
}

/// From a point to a piece of line.
fn distance(p: (f32, f32), a: (f32, f32), b: (f32, f32)) -> f32 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let long = dx * dx + dy * dy;
    let along = if long > 0. { (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / long).clamp(0., 1.) } else { 0. };
    ((p.0 - a.0 - along * dx).powi(2) + (p.1 - a.1 - along * dy).powi(2)).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn box_from(a: (f32, f32), b: (f32, f32)) -> Mark {
        let mut mark = Mark::begin(MarkTool::Hide, a);
        mark.extend((0.9, 0.9));
        mark.extend(b);
        mark
    }

    /// A white picture sent with a box and a line: the box is black to its edges in the bytes that leave.
    #[test]
    fn what_is_hidden_is_black_in_the_picture_that_leaves() {
        let white = image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(400, 200, image::Rgb([255, 255, 255])));
        let (url, _) = crate::os_shell::encode_feedback_image(white).unwrap();
        let mut line = Mark::begin(MarkTool::Circle, (0.05, 0.05));
        line.extend((0.05, 0.95));
        let (burned, thumb) = burn(&url, &[box_from((0.75, 0.75), (0.25, 0.25)), line]).unwrap();
        assert_ne!(burned, url);
        let out = crate::os_shell::decode_feedback_image(&burned).unwrap();
        for (x, y) in (50..150).flat_map(|y| (100..300).map(move |x| (x, y))) {
            assert!(out.get_pixel(x, y).0.iter().all(|c| *c < 24), "({x}, {y}) shows {:?}", out.get_pixel(x, y));
        }
        let red = out.get_pixel(20, 100).0;
        assert!(red[0] > 200 && red[1] < 110, "the line is red: {red:?}");
        assert!(out.get_pixel(380, 20).0.iter().all(|c| *c > 235), "the rest is as it was");
        assert_eq!(u32::from(thumb.size(0).width), 400, "what is shown is the picture that leaves");
    }

    #[test]
    fn a_line_under_a_box_is_hidden_too() {
        let mut picture = image::RgbImage::from_pixel(100, 100, image::Rgb([255, 255, 255]));
        let mut line = Mark::begin(MarkTool::Circle, (0., 0.5));
        line.extend((1., 0.5));
        draw(&mut picture, &[box_from((0.2, 0.2), (0.8, 0.8)), line]);
        assert_eq!(picture.get_pixel(50, 50).0, [0, 0, 0]);
        assert_ne!(picture.get_pixel(5, 50).0, [255, 255, 255]);
    }

    #[test]
    fn a_press_without_a_move_is_no_mark() {
        for tool in [MarkTool::Circle, MarkTool::Hide] {
            let mut mark = Mark::begin(tool, (0.5, 0.5));
            assert!(!mark.worth_keeping());
            mark.extend((0.501, 0.501));
            assert!(!mark.worth_keeping());
            mark.extend((2., 0.9));
            assert!(mark.worth_keeping());
            assert_eq!(mark.points.last(), Some(&(1., 0.9)), "never out of the picture");
        }
    }

    #[test]
    fn a_picture_that_cannot_be_read_gives_an_error_never_the_original() {
        assert!(burn("data:image/jpeg;base64,AAAA", &[box_from((0., 0.), (1., 1.))]).is_err());
    }
}
