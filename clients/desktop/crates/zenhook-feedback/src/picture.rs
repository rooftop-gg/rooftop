//! Pictures small enough to send, and nothing in them but the picture.

use base64::{Engine, engine::general_purpose::STANDARD};
use image::{
    DynamicImage, ImageDecoder, ImageReader, RgbImage, RgbaImage, codecs::jpeg::JpegEncoder,
    imageops::FilterType,
};
use std::io::Cursor;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

const WIDEST: u32 = 1600;
const TALLEST: u32 = 2400;
/// The first that is light enough.
const QUALITIES: [u8; 5] = [85, 65, 45, 25, 5];
/// Characters of a data URL, so that six pictures fit in one send, whatever is on them.
const HEAVIEST: usize = 1_400_000;
const URL_START: &str = "data:image/jpeg;base64,";
const MOST_FILE_BYTES: usize = 25_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BadPicture {
    /// No pixel, or not the number of bytes its size says.
    Size,
    /// A file over 25 MB.
    TooLarge,
    /// Not a picture this build reads.
    Unreadable,
}

/// A JPEG that fits in 1600 x 2400 pixels. Cloning it copies no pixel.
#[derive(Clone, Debug)]
pub struct Picture {
    id: u64,
    jpeg: Arc<[u8]>,
    width: u32,
    height: u32,
}

impl Picture {
    /// A frame the app drew itself: 4 bytes a pixel, rows from the top, no padding.
    pub fn from_rgba(width: u32, height: u32, rgba: Vec<u8>) -> Result<Self, BadPicture> {
        if width == 0 || height == 0 {
            return Err(BadPicture::Size);
        }
        // Fails when the bytes are too few; too many mean a stride the caller forgot.
        let wanted = width as usize * height as usize * 4;
        if rgba.len() != wanted {
            return Err(BadPicture::Size);
        }
        let frame = RgbaImage::from_raw(width, height, rgba).ok_or(BadPicture::Size)?;
        Self::encode(DynamicImage::ImageRgba8(frame).to_rgb8())
    }

    /// A file the person chose, or pasted: JPEG or PNG, and what else the app's `image` reads.
    pub fn from_file_bytes(bytes: &[u8]) -> Result<Self, BadPicture> {
        if bytes.len() > MOST_FILE_BYTES {
            return Err(BadPicture::TooLarge);
        }
        let read = || {
            let mut decoder = ImageReader::new(Cursor::new(bytes))
                .with_guessed_format()
                .ok()?
                .into_decoder()
                .ok()?;
            // A phone writes which way is up beside the pixels, and that is not sent.
            let up = decoder.orientation().ok()?;
            let mut picture = DynamicImage::from_decoder(decoder).ok()?;
            picture.apply_orientation(up);
            Some(picture)
        };
        let picture = read().ok_or(BadPicture::Unreadable)?;
        if !picture.color().has_alpha() {
            return Self::encode(picture.to_rgb8());
        }
        let over_black = |p: &image::Rgba<u8>| {
            let [r, g, b, a] = p.0.map(u16::from);
            image::Rgb([r, g, b].map(|c| (c * a / 255) as u8))
        };
        let rgba = picture.to_rgba8();
        Self::encode(RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
            over_black(rgba.get_pixel(x, y))
        }))
    }

    fn encode(mut rgb: RgbImage) -> Result<Self, BadPicture> {
        let (width, height) = rgb.dimensions();
        if width == 0 || height == 0 {
            return Err(BadPicture::Size);
        }
        let (w, h) = (f64::from(width), f64::from(height));
        let fit = (f64::from(WIDEST) / w).min(f64::from(TALLEST) / h);
        if fit < 1.0 {
            let size = |side: f64| ((side * fit).round() as u32).max(1);
            rgb = image::imageops::resize(&rgb, size(w), size(h), FilterType::Triangle);
        }
        let mut jpeg = Vec::new();
        for quality in QUALITIES {
            jpeg.clear();
            JpegEncoder::new_with_quality(&mut jpeg, quality)
                .encode_image(&rgb)
                .map_err(|_| BadPicture::Size)?;
            if URL_START.len() + jpeg.len().div_ceil(3) * 4 <= HEAVIEST {
                break;
            }
        }
        static NEXT: AtomicU64 = AtomicU64::new(1);
        Ok(Self {
            id: NEXT.fetch_add(1, Ordering::Relaxed),
            jpeg: jpeg.into(),
            width: rgb.width(),
            height: rgb.height(),
        })
    }

    /// To name it in [`Feedback::remove_picture`](crate::Feedback::remove_picture).
    pub fn id(&self) -> u64 {
        self.id
    }

    pub fn size(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    pub fn jpeg(&self) -> &[u8] {
        &self.jpeg
    }

    /// Its pixels, for a toolkit that wants them: the person sees what leaves, not the original.
    pub fn rgba(&self) -> Vec<u8> {
        image::load_from_memory(&self.jpeg)
            .map(|p| p.to_rgba8().into_raw())
            .unwrap_or_default()
    }

    pub(crate) fn data_url(&self) -> String {
        URL_START.to_owned() + &STANDARD.encode(&self.jpeg)
    }
}
