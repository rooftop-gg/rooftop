//! The original of a picture, sent when its sender asks for HD.
use super::*;

/// A picture as it is, ready to send: what it says of its place, its camera and its time removed, and named for what
/// its bytes are. One the server does not take (a BMP or TIFF from the clipboard) becomes a PNG, no pixel changed.
/// None when there is no original to offer: a GIF, which already leaves as it is; a photo whose pixels lie on their
/// side, already turned upright in its lighter version; or something that cannot be read.
pub fn original_for_upload(bytes: Vec<u8>, name: &str) -> Option<(Vec<u8>, String, &'static str)> {
    use image::{DynamicImage, ImageDecoder, ImageReader, metadata::Orientation};
    let known = detect_server_image_format(&bytes);
    if known.is_some_and(|(ext, _)| ext == "gif") {
        return None;
    }
    let mut decoder = ImageReader::new(std::io::Cursor::new(&bytes)).with_guessed_format().ok()?.into_decoder().ok()?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    if let Some((ext, mime)) = known {
        if orientation != Orientation::NoTransforms {
            return None;
        }
        drop(decoder);
        let is_named_so = name.rsplit_once('.').is_some_and(|(_, said)| {
            said.eq_ignore_ascii_case(ext) || (ext == "jpg" && said.eq_ignore_ascii_case("jpeg"))
        });
        let name = if is_named_so { name.to_string() } else { replace_file_extension(name, ext) };
        return Some((strip_image_metadata(bytes, mime), name, mime));
    }
    let colors = decoder.icc_profile().ok().flatten();
    let mut picture = DynamicImage::from_decoder(decoder).ok()?;
    picture.apply_orientation(orientation);
    let mut png = Vec::new();
    let mut encoder = image::codecs::png::PngEncoder::new(&mut png);
    if let Some(colors) = colors {
        let _ = image::ImageEncoder::set_icc_profile(&mut encoder, colors);
    }
    picture.write_with_encoder(encoder).ok()?;
    Some((png, replace_file_extension(name, "png"), "image/png"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::ImageFormat;

    fn picture() -> image::DynamicImage {
        image::DynamicImage::ImageRgba8(image::RgbaImage::from_fn(9, 5, |x, y| image::Rgba([x as u8 * 20, y as u8 * 40, 90, 255])))
    }

    fn encoded(format: ImageFormat) -> Vec<u8> {
        let mut out = Vec::new();
        let picture = if format == ImageFormat::Jpeg { picture().to_rgb8().into() } else { picture() };
        picture.write_to(&mut std::io::Cursor::new(&mut out), format).expect("a picture");
        out
    }

    /// The same JPEG, its pixels noted as lying this way.
    fn lying(way: u16) -> Vec<u8> {
        let photo = encoded(ImageFormat::Jpeg);
        [&photo[..2], &uploads::build_orientation_app1(way), &photo[2..]].concat()
    }

    #[test]
    fn what_the_server_does_not_take_becomes_a_png_with_the_same_pixels() {
        for format in [ImageFormat::Bmp, ImageFormat::Tiff] {
            let (png, name, mime) = original_for_upload(encoded(format), "clipboard.png").expect("an original");
            assert_eq!((name.as_str(), mime), ("clipboard.png", "image/png"));
            assert_eq!(detect_server_image_format(&png), Some(("png", "image/png")));
            assert!(image::load_from_memory(&png).unwrap().to_rgba8() == picture().to_rgba8(), "{format:?}");
        }
    }

    #[test]
    fn what_the_server_takes_keeps_its_bytes_and_is_named_for_what_it_is() {
        for (format, name, named, mime) in [
            (ImageFormat::Png, "a.PNG", "a.PNG", "image/png"),
            (ImageFormat::Jpeg, "a.jpeg", "a.jpeg", "image/jpeg"),
            (ImageFormat::Jpeg, "a.png", "a.jpg", "image/jpeg"),
            (ImageFormat::WebP, "a", "a.webp", "image/webp"),
        ] {
            let bytes = encoded(format);
            assert_eq!(original_for_upload(bytes.clone(), name), Some((bytes, named.to_string(), mime)));
        }
    }

    #[test]
    fn no_original_of_a_photo_on_its_side_an_animation_or_what_cannot_be_read() {
        assert!(original_for_upload(lying(1), "a.jpg").is_some());
        for way in 2..=8 {
            assert_eq!(original_for_upload(lying(way), "a.jpg"), None, "way {way}");
            assert_eq!(original_for_upload(lying(way), "a.png"), None, "way {way}, named otherwise");
        }
        let bmp = encoded(ImageFormat::Bmp);
        for broken in [Vec::new(), b"BM".to_vec(), bmp[..bmp.len() / 2].to_vec(), b"GIF89a\x01\x00\x01\x00\x00\x00\x00;".to_vec(), b"not a picture".to_vec()] {
            assert_eq!(original_for_upload(broken, "a.png"), None);
        }
    }
}
