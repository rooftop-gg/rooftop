use super::*;

#[test]
fn bundled_assets_and_avatars_decode_cleanly() {
    let assets = RooftopAssets;
    assert!(assets.load("icons/mic.svg").unwrap().is_some());
    assert!(assets.load("icons/house.svg").unwrap().is_some());
    assert!(assets.load("brand/rooftop-monogram-r.svg").unwrap().is_some());
    let lib = ImageLibrary::new();
    assert_eq!(lib.preset_count(), 32);
    for i in 0..32 {
        assert!(lib.preset_avatar(i).is_some(), "preset avatar {i} failed to decode");
    }
    assert_eq!(tint_of("Nova"), 7);
    assert_eq!(tint_of(" nova "), 7);
}

#[test]
fn avatar_crop_math_and_encode_produce_exact_512x512_framed_square() {
    // 400x200 landscape photo: left half blue, right half red.
    let mut src = image::RgbaImage::new(400, 200);
    for (x, _, px) in src.enumerate_pixels_mut() {
        *px = if x >= 200 {
            image::Rgba([230, 30, 30, 255])
        } else {
            image::Rgba([30, 60, 230, 255])
        };
    }
    let mut png_bytes = Vec::new();
    image::DynamicImage::ImageRgba8(src)
        .write_to(&mut std::io::Cursor::new(&mut png_bytes), image::ImageFormat::Png)
        .unwrap();

    // At zoom=1.0, view=240: disp_w=480, disp_h=240. Panning left by -120 shifts the right (red) half into frame!
    let (x0, y0, side) = compute_avatar_crop_rect(400, 200, 240.0, 1.0, -120.0, 0.0);
    assert_eq!((x0, y0, side), (200, 0, 200));

    let (encoded, fname, mime) =
        crop_and_encode_avatar(&png_bytes, 240.0, 1.0, -120.0, 0.0).expect("crop encode");
    assert_eq!(fname, "avatar.jpg");
    assert_eq!(mime, "image/jpeg");
    let out = image::load_from_memory(&encoded).expect("decode cropped").to_rgb8();
    assert_eq!((out.width(), out.height()), (512, 512));
    let center = out.get_pixel(256, 256);
    assert!(center.0[0] > 200 && center.0[2] < 60, "center must be red, got {:?}", center.0);
}

#[test]
fn normalize_image_transcodes_windows_bmp_and_macos_tiff_to_png() {
    let mut src = image::RgbaImage::new(8, 6);
    for px in src.pixels_mut() {
        *px = image::Rgba([40, 180, 90, 255]);
    }
    let dyn_img = image::DynamicImage::ImageRgba8(src);

    // Windows clipboard screenshot arrives as BMP bytes labeled clipboard.png
    let mut bmp_bytes = Vec::new();
    dyn_img
        .write_to(&mut std::io::Cursor::new(&mut bmp_bytes), image::ImageFormat::Bmp)
        .expect("encode bmp");
    assert!(bmp_bytes.starts_with(b"BM"));
    assert_eq!(detect_server_image_format(&bmp_bytes), None);

    let (out_bytes, out_name, out_mime) =
        normalize_image_for_upload(bmp_bytes, "clipboard.bmp".into(), "image/bmp")
            .expect("bmp -> png");
    assert_eq!(out_name, "clipboard.png");
    assert_eq!(out_mime, "image/png");
    assert_eq!(detect_server_image_format(&out_bytes), Some(("png", "image/png")));
    let decoded = image::load_from_memory(&out_bytes).expect("decode png").to_rgb8();
    assert_eq!((decoded.width(), decoded.height()), (8, 6));
    assert_eq!(decoded.get_pixel(4, 3).0, [40, 180, 90]);

    // macOS clipboard can arrive as TIFF bytes
    let mut tiff_bytes = Vec::new();
    dyn_img
        .write_to(&mut std::io::Cursor::new(&mut tiff_bytes), image::ImageFormat::Tiff)
        .expect("encode tiff");
    assert_eq!(detect_server_image_format(&tiff_bytes), None);
    let (tiff_out, tiff_name, tiff_mime) =
        normalize_image_for_upload(tiff_bytes, "capture.tiff".into(), "image/tiff")
            .expect("tiff -> png");
    assert_eq!(tiff_name, "capture.png");
    assert_eq!(tiff_mime, "image/png");
    assert_eq!(detect_server_image_format(&tiff_out), Some(("png", "image/png")));
}

#[test]
fn normalize_image_passes_through_supported_formats_and_rejects_garbage() {
    let mut src = image::RgbaImage::new(4, 4);
    for px in src.pixels_mut() {
        *px = image::Rgba([10, 20, 30, 255]);
    }
    let mut png_bytes = Vec::new();
    image::DynamicImage::ImageRgba8(src)
        .write_to(&mut std::io::Cursor::new(&mut png_bytes), image::ImageFormat::Png)
        .unwrap();
    let orig_png = png_bytes.clone();
    let (out, name, mime) =
        normalize_image_for_upload(png_bytes, "shot.png".into(), "image/png").unwrap();
    assert_eq!(out, orig_png);
    assert_eq!(name, "shot.png");
    assert_eq!(mime, "image/png");

    // Animated GIF bytes must pass through untouched with matching mime & extension.
    let gif_stub = b"GIF89a\x01\x00\x01\x00\x00\x00\x00;".to_vec();
    let (out, name, mime) =
        normalize_image_for_upload(gif_stub.clone(), "clip.png".into(), "image/png").unwrap();
    assert_eq!(out, gif_stub);
    assert_eq!(name, "clip.gif");
    assert_eq!(mime, "image/gif");

    // WebP header passes through untouched.
    let webp_stub = b"RIFF\x10\x00\x00\x00WEBPVP8 ".to_vec();
    let (out, name, mime) =
        normalize_image_for_upload(webp_stub.clone(), "photo.webp".into(), "image/webp")
            .unwrap();
    assert_eq!(out, webp_stub);
    assert_eq!(name, "photo.webp");
    assert_eq!(mime, "image/webp");

    // Garbage bytes must fail cleanly instead of uploading as image/png.
    assert!(normalize_image_for_upload(b"not an image".to_vec(), "bad.png".into(), "image/png").is_err());
}

#[test]
fn decode_bytes_preserves_multiframe_animated_gif() {
    let mut gif_bytes = Vec::new();
    {
        let mut enc = image::codecs::gif::GifEncoder::new(&mut gif_bytes);
        let colors = [[255u8, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]];
        for col in colors {
            let mut img = image::RgbaImage::new(4, 4);
            for px in img.pixels_mut() {
                *px = image::Rgba(col);
            }
            let frame = Frame::from_parts(img, 0, 0, image::Delay::from_numer_denom_ms(80, 1));
            enc.encode_frame(frame).expect("encode gif frame");
        }
    }
    let decoded = decode_bytes_to_render_image(&gif_bytes).expect("decode animated gif");
    assert_eq!(decoded.frame_count(), 3, "animated GIF must keep all frames");
    assert!(std::time::Duration::from(decoded.delay(0)).as_millis() >= 70);
}

#[cfg(target_os = "linux")]
#[test]
fn rooftop_emoji_font_covers_all_picker_and_fallback_beats_monochrome_dejavu() {
    let platform = gpui_platform::current_platform(true);
    let text_system = platform.text_system();
    let mut fonts: Vec<Cow<'static, [u8]>> =
        FONT_ASSETS.iter().map(|b| Cow::Borrowed(*b)).collect();
    fonts.push(Cow::Borrowed(ROOFTOP_EMOJI_FONT));
    text_system
        .add_fonts(fonts)
        .expect("load bundled Rooftop fonts + Rooftop Emoji");

    let rooftop_emoji_id = text_system
        .font_id(&gpui::Font {
            family: "Rooftop Emoji".into(),
            weight: gpui::FontWeight::MEDIUM,
            ..Default::default()
        })
        .expect("resolve bundled Rooftop Emoji font");
    let ui_font = rooftop_core::theme::rooftop_ui_font(gpui::FontWeight::MEDIUM);

    // 1. Every bundled core Rooftop Emoji glyph (including ZWJ sequences and all ISO country
    //    flags across all 26 regional indicators) must resolve directly to our bundled
    //    Rooftop Emoji color font as a single color emoji glyph (zero OS fallback / tofu).
    let core_bundled: &[&str] = &[
        "😀", "😂", "🤣", "🥰", "😍", "🫡", "🫠", "🤯", "🥳", "😎", "🥺", "🥹", "😭", "💀", "👻", "🤖",
        "👋", "👌", "✌️", "🤞", "👍", "👎", "👏", "🙌", "🫶", "🤝", "🙏", "💪", "👀", "🧠", "🤷", "🤦",
        "❤️", "🩷", "💔", "❤️‍🔥", "💯", "💥", "✨", "🔥", "⚡", "⭐", "✅", "❌", "⚠️", "🟢", "🔴",
        "🎮", "🎧", "🎤", "🎵", "🏆", "👑", "💎", "🎯", "🎉", "🎁", "⚽", "⚔️", "🛡️", "🚀",
        "🐶", "🐱", "🦊", "🐸", "🐧", "🦉", "🐺", "🐉", "🦄", "🌸", "🍀", "☀️", "🌙", "🌈", "❄️", "🌊",
        "🍕", "🍔", "🥐", "🥖", "🧀", "🍣", "🎂", "☕", "🍺", "🥂", "🍷",
        "💻", "📱", "💡", "⚙️", "🔒", "🔑", "🔔", "🔊", "📣", "🎺", "🥁", "🦗", "📯", "⬆️",
        "😮", "😢", "🏳️‍🌈",
        // ISO country flags across all 26 regional indicators (must never shadow as 2 letters)
        "🇫🇷", "🇧🇪", "🇨🇭", "🇨🇦", "🇺🇸", "🇬🇧", "🇪🇸", "🇵🇹", "🇩🇪", "🇮🇹", "🇯🇵", "🇰🇷", "🇧🇷", "🇪🇺",
        "🇵🇱", "🇳🇱", "🇲🇽", "🇦🇷", "🇹🇷", "🇺🇦", "🇸🇪", "🇳🇴", "🇲🇦", "🇩🇿", "🇹🇳", "🇦🇺", "🇮🇳", "🇨🇳",
        "🇿🇦", "🇻🇳", "🇶🇦", "🇮🇪", "🇬🇷", "🇷🇴", "🇽🇰", "🇼🇸", "🇾🇪",
    ];
    for sample in core_bundled {
        let line = text_system.layout_text(gpui::TextLayoutRequest {
            text: sample,
            font_size: px(20.0),
            runs: &[gpui::TextRun {
                len: sample.len(),
                font: ui_font.clone(),
                ..Default::default()
            }],
            options: Default::default(),
        });
        assert!(
            !line.paint_fragments.is_empty(),
            "expected shaped fragment for {sample:?}"
        );
        let frag = &line.paint_fragments[0];
        assert_eq!(
            frag.font_id, rooftop_emoji_id,
            "expected bundled Rooftop Emoji for {sample:?}, got {:?} ({} fragments)",
            frag.font_id,
            line.paint_fragments.len()
        );
        assert_eq!(
            frag.glyphs.len(),
            1,
            "expected single ligature/glyph for {sample:?}, got {} glyphs",
            frag.glyphs.len()
        );
        assert!(
            frag.glyphs[0].is_emoji,
            "expected color emoji glyph for {sample:?}"
        );
    }

    // 1b. Every single entry across the full Unicode 16.0 Emoji Picker catalog (1,906)
    //     must resolve directly to our bundled Rooftop Emoji color font as 1 color emoji glyph
    //     (zero OS fallback / zero mixed styles across Linux, macOS, and Windows).
    let emoji_font = rooftop_core::theme::rooftop_emoji_font();
    let rooftop_emoji_normal_id = text_system
        .font_id(&gpui::Font {
            family: "Rooftop Emoji".into(),
            weight: gpui::FontWeight::NORMAL,
            ..Default::default()
        })
        .expect("resolve bundled Rooftop Emoji font (Normal)");
    for cat in rooftop_core::emoji_catalog::EMOJI_CATEGORIES.iter() {
        for entry in &cat.emojis {
            let sample = entry.glyph.as_str();
            let line = text_system.layout_text(gpui::TextLayoutRequest {
                text: sample,
                font_size: px(20.0),
                runs: &[gpui::TextRun {
                    len: sample.len(),
                    font: emoji_font.clone(),
                    ..Default::default()
                }],
                options: Default::default(),
            });
            assert!(
                !line.paint_fragments.is_empty(),
                "expected shaped fragment for catalog emoji {sample:?}"
            );
            let frag = &line.paint_fragments[0];
            assert_eq!(
                frag.font_id, rooftop_emoji_normal_id,
                "expected bundled Rooftop Emoji for catalog emoji {sample:?}, got {:?} ({} fragments)",
                frag.font_id,
                line.paint_fragments.len()
            );
            assert_eq!(
                frag.glyphs.len(),
                1,
                "expected single color glyph for catalog emoji {sample:?}, got {} glyphs",
                frag.glyphs.len()
            );
            assert!(
                frag.glyphs[0].is_emoji,
                "expected color emoji glyph for catalog emoji {sample:?}"
            );
        }
    }

    // 2. Verify real rasterization of single-codepoint, ZWJ, and country-flag glyphs (including 🇵🇹).
    for sample in ["😂", "❤️", "❤️‍🔥", "🤯", "🇵🇹", "🇫🇷"] {
        let line = text_system.layout_text(gpui::TextLayoutRequest {
            text: sample,
            font_size: px(24.0),
            runs: &[gpui::TextRun {
                len: sample.len(),
                font: ui_font.clone(),
                ..Default::default()
            }],
            options: Default::default(),
        });
        let frag = &line.paint_fragments[0];
        let g = &frag.glyphs[0];
        let style = text_system.prepare_raster_style(gpui::RasterStyleRequest {
            font_id: frag.font_id,
            glyph_id: g.id,
            scene_color: gpui::rgb(0xFFFFFF),
            requested_mode: gpui::GlyphRenderMode::Color,
            foreground_dependency: gpui::ForegroundDependency::AlphaOnly,
        });
        let rast = text_system
            .rasterize_glyph(&gpui::RenderGlyphParams {
                font_id: frag.font_id,
                glyph_id: g.id,
                font_size: px(24.0),
                subpixel_variant: gpui::Point::default(),
                scale_factor: 1.0,
                raster_style: style,
            })
            .expect("rasterize Rooftop Emoji glyph");
        assert!(
            rast.size.width.0 > 8 && rast.size.height.0 > 8 && !rast.pixels.is_empty(),
            "expected non-empty color bitmap for {sample:?}"
        );
    }

    // 2b. Verify a real room label with leading and trailing non-legacy flags shapes each flag as 1 emoji glyph.
    let room_label = "🇵🇹 Português 🇵🇹";
    let room_line = text_system.layout_text(gpui::TextLayoutRequest {
        text: room_label,
        font_size: px(13.5),
        runs: &[gpui::TextRun {
            len: room_label.len(),
            font: ui_font.clone(),
            ..Default::default()
        }],
        options: Default::default(),
    });
    let flag_frags: Vec<_> = room_line
        .paint_fragments
        .iter()
        .filter(|f| f.font_id == rooftop_emoji_id)
        .collect();
    assert_eq!(
        flag_frags.len(),
        2,
        "expected leading and trailing 🇵🇹 flag fragments in {room_label:?}"
    );
    for frag in flag_frags {
        assert_eq!(frag.glyphs.len(), 1, "each 🇵🇹 in {room_label:?} must shape to 1 flag glyph");
        assert!(frag.glyphs[0].is_emoji);
    }

    // 3. Previously uncovered Unicode emojis, keycaps, subdivision flags, and real Fitzpatrick
    //    skin-tone sequences must resolve directly to our bundled Rooftop Emoji font as 1 color glyph.
    for sample in ["🦕", "🦔", "🦩", "1️⃣", "#️⃣", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "👍🏻", "👍🏽", "👍🏿", "👩🏽‍💻", "✌🏿", "👩🏽‍❤️‍👨🏽"] {
        let line = text_system.layout_text(gpui::TextLayoutRequest {
            text: sample,
            font_size: px(18.0),
            runs: &[gpui::TextRun {
                len: sample.len(),
                font: ui_font.clone(),
                ..Default::default()
            }],
            options: Default::default(),
        });
        assert!(!line.paint_fragments.is_empty(), "expected fragment for {sample:?}");
        let frag = &line.paint_fragments[0];
        assert_eq!(
            frag.font_id, rooftop_emoji_id,
            "expected bundled Rooftop Emoji for {sample:?}, got {:?} ({} fragments)",
            frag.font_id,
            line.paint_fragments.len()
        );
        assert_eq!(
            frag.glyphs.len(),
            1,
            "expected single color glyph for {sample:?}, got {} glyphs",
            frag.glyphs.len()
        );
        assert!(
            frag.glyphs[0].is_emoji,
            "expected color emoji glyph for {sample:?}"
        );
    }

    // 3b. Real Fitzpatrick skin tones must produce DISTINCT glyphs (never erased to yellow),
    //     and dark skin 👍🏿 must rasterize noticeably darker than yellow 👍.
    let raster_mean_luma = |sample: &str| -> (gpui::GlyphId, f32) {
        let line = text_system.layout_text(gpui::TextLayoutRequest {
            text: sample,
            font_size: px(24.0),
            runs: &[gpui::TextRun {
                len: sample.len(),
                font: ui_font.clone(),
                ..Default::default()
            }],
            options: Default::default(),
        });
        let frag = &line.paint_fragments[0];
        let g = &frag.glyphs[0];
        let style = text_system.prepare_raster_style(gpui::RasterStyleRequest {
            font_id: frag.font_id,
            glyph_id: g.id,
            scene_color: gpui::rgb(0xFFFFFF),
            requested_mode: gpui::GlyphRenderMode::Color,
            foreground_dependency: gpui::ForegroundDependency::AlphaOnly,
        });
        let rast = text_system
            .rasterize_glyph(&gpui::RenderGlyphParams {
                font_id: frag.font_id,
                glyph_id: g.id,
                font_size: px(24.0),
                subpixel_variant: gpui::Point::default(),
                scale_factor: 1.0,
                raster_style: style,
            })
            .expect("rasterize glyph");
        let mut sum = 0.0f64;
        let mut cnt = 0u64;
        for px in rast.pixels.chunks_exact(4) {
            if px[3] > 128 {
                sum += 0.299 * px[0] as f64 + 0.587 * px[1] as f64 + 0.114 * px[2] as f64;
                cnt += 1;
            }
        }
        assert!(cnt > 30, "expected visible opaque pixels for {sample:?}");
        (g.id, (sum / cnt as f64) as f32)
    };
    let (gid_yellow, luma_yellow) = raster_mean_luma("👍");
    let (gid_light, _luma_light) = raster_mean_luma("👍🏻");
    let (gid_med, _luma_med) = raster_mean_luma("👍🏽");
    let (gid_dark, luma_dark) = raster_mean_luma("👍🏿");
    let distinct_gids: std::collections::HashSet<_> =
        [gid_yellow, gid_light, gid_med, gid_dark].into_iter().collect();
    assert_eq!(distinct_gids.len(), 4, "Fitzpatrick tones must map to distinct color glyphs");
    assert!(
        luma_dark + 25.0 < luma_yellow,
        "👍🏿 (luma {luma_dark:.1}) must rasterize markedly darker than yellow 👍 (luma {luma_yellow:.1})"
    );

    // 3b2. Per-emoji skin alpha mattes must preserve non-skin yellow/blond/gold hair, hats, crowns,
    //      and halos identically on Fitzpatrick 5 dark-skin variants while darkening face skin!
    let sfnt_strike_png = |gid: u16| -> image::RgbaImage {
        let data = ROOFTOP_EMOJI_FONT;
        let ru16 = |o: usize| u16::from_be_bytes([data[o], data[o + 1]]);
        let ru32 = |o: usize| u32::from_be_bytes([data[o], data[o + 1], data[o + 2], data[o + 3]]);
        let n = ru16(4) as usize;
        let tbl = |tag: &[u8; 4]| -> usize {
            for i in 0..n {
                let r = 12 + i * 16;
                if &data[r..r + 4] == tag {
                    return ru32(r + 8) as usize;
                }
            }
            panic!("missing table");
        };
        let cblc = tbl(b"CBLC");
        let cbdt = tbl(b"CBDT");
        let idx_arr = ru32(cblc + 8) as usize;
        let rec = cblc + idx_arr;
        let first = ru16(rec);
        let sub = cblc + idx_arr + ru32(rec + 4) as usize;
        let base = ru32(sub + 4) as usize;
        let rel = ru32(sub + 8 + (gid - first) as usize * 4) as usize;
        let off = cbdt + base + rel;
        let len = ru32(off + 5) as usize;
        image::load_from_memory(&data[off + 9..off + 9 + len]).expect("decode strike").to_rgba8()
    };
    let shaped_gid = |sample: &str| -> u16 {
        let line = text_system.layout_text(gpui::TextLayoutRequest {
            text: sample,
            font_size: px(24.0),
            runs: &[gpui::TextRun { len: sample.len(), font: ui_font.clone(), ..Default::default() }],
            options: Default::default(),
        });
        assert_eq!(line.paint_fragments[0].glyphs.len(), 1, "expected 1 glyph for {sample:?}");
        line.paint_fragments[0].glyphs[0].id.0 as u16
    };
    // Strike PNG is 136x128 with 4px horizontal padding (x_strike = x_128 + 4)
    for (label, base_em, dark_em, prop_xy, face_xy) in [
        ("blond hair 👱🏿", "👱", "👱🏿", (68u32, 26u32), (68u32, 80u32)),
        ("hard hat 👷🏿", "👷", "👷🏿", (68, 28), (68, 72)),
        ("gold crown 👸🏿", "👸", "👸🏿", (68, 22), (68, 70)),
        ("gold halo 👼🏿", "👼", "👼🏿", (68, 20), (68, 74)),
    ] {
        let base_im = sfnt_strike_png(shaped_gid(base_em));
        let dark_im = sfnt_strike_png(shaped_gid(dark_em));
        let pb = base_im.get_pixel(prop_xy.0, prop_xy.1).0;
        let pd = dark_im.get_pixel(prop_xy.0, prop_xy.1).0;
        let prop_diff = (pb[0] as i32 - pd[0] as i32).abs()
            + (pb[1] as i32 - pd[1] as i32).abs()
            + (pb[2] as i32 - pd[2] as i32).abs();
        assert!(
            prop_diff <= 24,
            "{label}: non-skin prop at {prop_xy:?} must keep original color (base={pb:?}, dark={pd:?}, diff={prop_diff})"
        );
        let fb = base_im.get_pixel(face_xy.0, face_xy.1).0;
        let fd = dark_im.get_pixel(face_xy.0, face_xy.1).0;
        let fb_luma = 0.299 * fb[0] as f32 + 0.587 * fb[1] as f32 + 0.114 * fb[2] as f32;
        let fd_luma = 0.299 * fd[0] as f32 + 0.587 * fd[1] as f32 + 0.114 * fd[2] as f32;
        assert!(
            fd_luma + 80.0 < fb_luma,
            "{label}: face at {face_xy:?} must darken to Fitzpatrick 5 (base={fb:?}, dark={fd:?})"
        );
    }

    // 3c. Standalone visible components (Regional Indicators, skin swatches, hair components) AND
    //     ASCII keycap bases under `rooftop_emoji_font()` must NEVER render as invisible zero-width blanks.
    for standalone in ["🇬", "🇮", "🏽", "🦰", "0", "1", "9", "#", "*"] {
        let line = text_system.layout_text(gpui::TextLayoutRequest {
            text: standalone,
            font_size: px(22.0),
            runs: &[gpui::TextRun {
                len: standalone.len(),
                font: emoji_font.clone(),
                ..Default::default()
            }],
            options: Default::default(),
        });
        assert!(!line.paint_fragments.is_empty(), "expected fragment for standalone {standalone:?}");
        let frag = &line.paint_fragments[0];
        let g = &frag.glyphs[0];
        let style = text_system.prepare_raster_style(gpui::RasterStyleRequest {
            font_id: frag.font_id,
            glyph_id: g.id,
            scene_color: gpui::rgb(0xFFFFFF),
            requested_mode: gpui::GlyphRenderMode::Color,
            foreground_dependency: gpui::ForegroundDependency::AlphaOnly,
        });
        let rast = text_system
            .rasterize_glyph(&gpui::RenderGlyphParams {
                font_id: frag.font_id,
                glyph_id: g.id,
                font_size: px(22.0),
                subpixel_variant: gpui::Point::default(),
                scale_factor: 1.0,
                raster_style: style,
            })
            .expect("rasterize standalone component");
        let opaque = rast.pixels.chunks_exact(4).filter(|p| p[3] > 128).count();
        assert!(
            rast.size.width.0 > 6 && rast.size.height.0 > 6 && opaque > 20,
            "standalone {standalone:?} under rooftop_emoji_font() must rasterize visibly (w={}, h={}, opaque={opaque})",
            rast.size.width.0,
            rast.size.height.0
        );
    }

    // 4. ASCII digits and #* in normal UI text must stay crisp regular Barlow text, never emoji.
    let digits = "0123456789#*";
    let digit_line = text_system.layout_text(gpui::TextLayoutRequest {
        text: digits,
        font_size: px(14.0),
        runs: &[gpui::TextRun {
            len: digits.len(),
            font: ui_font,
            ..Default::default()
        }],
        options: Default::default(),
    });
    assert!(
        digit_line
            .paint_fragments
            .iter()
            .all(|frag| frag.glyphs.iter().all(|g| !g.is_emoji)),
        "expected ASCII digits and #* to stay regular text, not emoji"
    );

    // 5. Custom writing styles (Chronicle, Terminal, MSN, Impact) MUST keep digits and #* as
    //    regular colored text even when optional OS fonts are absent, while still shaping emojis
    //    with Rooftop Emoji.
    let sample = "https://x.com/jack/status/2134993653307236578 :: 2 K :: #1 *9 ✨";
    for style_font in rooftop_core::profiles::ChatFont::ALL {
        let Some(font) = style_font.gpui_font(gpui::FontWeight::NORMAL, rooftop_core::i18n::Lang::Fr) else {
            continue;
        };
        let shaped = text_system.layout_text(gpui::TextLayoutRequest {
            text: sample,
            font_size: px(14.0),
            runs: &[gpui::TextRun {
                len: sample.len(),
                font,
                ..Default::default()
            }],
            options: Default::default(),
        });
        let emoji_glyphs: usize = shaped
            .paint_fragments
            .iter()
            .flat_map(|frag| frag.glyphs.iter())
            .filter(|g| g.is_emoji)
            .count();
        assert_eq!(
            emoji_glyphs, 1,
            "ChatFont::{style_font:?} must shape only ✨ as emoji (never ASCII digits/#/*), got {emoji_glyphs} emoji glyphs"
        );
    }
}

#[test]
fn normalize_image_strips_jpeg_exif_gps_and_png_text() {
    // Minimal JPEG with APP1 EXIF containing fake GPS + COM comment
    let mut jpeg = vec![0xff, 0xd8];
    let payload = b"Exif\0\0GPS:48.8058,2.4375;iPhone";
    let seg_len = (payload.len() + 2) as u16;
    jpeg.extend_from_slice(&[0xff, 0xe1]);
    jpeg.extend_from_slice(&seg_len.to_be_bytes());
    jpeg.extend_from_slice(payload);
    let com = b"secret-host";
    jpeg.extend_from_slice(&[0xff, 0xfe]);
    jpeg.extend_from_slice(&((com.len() + 2) as u16).to_be_bytes());
    jpeg.extend_from_slice(com);
    jpeg.extend_from_slice(&[0xff, 0xda, 0x00, 0x04, 0x00, 0x00, 0xaa, 0xff, 0xd9]);

    let (clean, name, mime) =
        normalize_image_for_upload(jpeg, "photo.jpg".to_string(), "image/jpeg").unwrap();
    assert_eq!(name, "photo.jpg");
    assert_eq!(mime, "image/jpeg");
    assert!(!clean.windows(3).any(|w| w == b"GPS"));
    assert!(!clean.windows(11).any(|w| w == b"secret-host"));

    // Minimal PNG with tEXt chunk
    let mut png = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    let mut push_chunk = |t: &[u8; 4], d: &[u8]| {
        png.extend_from_slice(&(d.len() as u32).to_be_bytes());
        png.extend_from_slice(t);
        png.extend_from_slice(d);
        png.extend_from_slice(&[0, 0, 0, 0]);
    };
    push_chunk(b"IHDR", &[0u8; 13]);
    push_chunk(b"tEXt", b"Author\0SecretName");
    push_chunk(b"IDAT", &[1, 2, 3]);
    push_chunk(b"IEND", &[]);

    let (clean_png, _, mime_png) =
        normalize_image_for_upload(png, "shot.png".to_string(), "image/png").unwrap();
    assert_eq!(mime_png, "image/png");
    assert!(!clean_png.windows(10).any(|w| w == b"SecretName"));
    assert!(clean_png.windows(4).any(|w| w == b"IHDR"));
    assert!(clean_png.windows(4).any(|w| w == b"IEND"));
}

#[test]
fn early26_badge_assets_decode_with_expected_frames() {
    let front = early26_front_image().expect("front PNG should decode");
    let hover = early26_hover_image().expect("hover animated WebP should decode");
    let spin = early26_spin_image().expect("spin animated WebP should decode");
    assert_eq!(front.frame_count(), 1);
    assert_eq!(hover.frame_count(), 16);
    assert_eq!(spin.frame_count(), 16);
}

#[test]
fn o4b_badge_assets_decode_with_expected_frames() {
    let front = o4b_badge_front_image().expect("O4B front PNG should decode");
    let hover = o4b_badge_hover_image().expect("O4B hover animated WebP should decode");
    let spin = o4b_badge_spin_image().expect("O4B spin animated WebP should decode");
    assert_eq!(front.frame_count(), 1);
    assert_eq!(hover.frame_count(), 16);
    assert_eq!(spin.frame_count(), 16);
}

#[test]
fn werewolf_badge_assets_decode_with_expected_frames() {
    let front = werewolf_badge_front_image().expect("Werewolf front PNG should decode");
    let hover = werewolf_badge_hover_image().expect("Werewolf hover animated WebP should decode");
    let spin = werewolf_badge_spin_image().expect("Werewolf spin animated WebP should decode");
    assert_eq!(front.frame_count(), 1);
    assert_eq!(hover.frame_count(), 16);
    assert_eq!(spin.frame_count(), 16);
}

#[test]
fn lootbox_3d_assets_decode() {
    let closed = lootbox_closed_image().expect("closed lootbox WebP should decode");
    let cracked = lootbox_cracked_image().expect("cracked lootbox WebP should decode");
    let open = lootbox_open_image().expect("open lootbox WebP should decode");
    let open_empty = lootbox_open_empty_image().expect("empty open lootbox WebP should decode");
    assert_eq!(closed.frame_count(), 1);
    assert_eq!(cracked.frame_count(), 1);
    assert_eq!(open.frame_count(), 1);
    assert_eq!(open_empty.frame_count(), 1);
}

#[test]
fn emoji_font_interior_holes_are_transparent() {
    // Parse SFNT cmap (format 12) + CBLC/CBDT (format 17 PNG strike) directly from ROOFTOP_EMOJI_FONT.
    let data = ROOFTOP_EMOJI_FONT;
    let read_u16 = |off: usize| u16::from_be_bytes([data[off], data[off + 1]]);
    let read_u32 = |off: usize| u32::from_be_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]]);
    let num_tables = read_u16(4) as usize;
    let table = |tag: &[u8; 4]| -> (usize, usize) {
        for i in 0..num_tables {
            let rec = 12 + i * 16;
            if &data[rec..rec + 4] == tag {
                return (read_u32(rec + 8) as usize, read_u32(rec + 12) as usize);
            }
        }
        panic!("missing table {:?}", std::str::from_utf8(tag));
    };
    let (cmap_off, _) = table(b"cmap");
    let (cblc_off, _) = table(b"CBLC");
    let (cbdt_off, _) = table(b"CBDT");

    let glyph_id_for = |cp: u32| -> u16 {
        let nsub = read_u16(cmap_off + 2) as usize;
        for i in 0..nsub {
            let sub = cmap_off + read_u32(cmap_off + 4 + i * 8 + 4) as usize;
            if read_u16(sub) == 12 {
                let ngroups = read_u32(sub + 12) as usize;
                for g in 0..ngroups {
                    let base = sub + 16 + g * 12;
                    let start = read_u32(base);
                    let end = read_u32(base + 4);
                    let start_gid = read_u32(base + 8);
                    if cp >= start && cp <= end {
                        return (start_gid + (cp - start)) as u16;
                    }
                }
            }
        }
        panic!("codepoint U+{cp:X} missing from emoji font cmap");
    };

    let png_for_gid = |gid: u16| -> image::RgbaImage {
        let idx_array_off = read_u32(cblc_off + 8) as usize;
        let num_sub = read_u32(cblc_off + 16) as usize;
        for i in 0..num_sub {
            let rec = cblc_off + idx_array_off + i * 8;
            let first = read_u16(rec);
            let last = read_u16(rec + 2);
            if gid < first || gid > last {
                continue;
            }
            let sub = cblc_off + idx_array_off + read_u32(rec + 4) as usize;
            let idx_fmt = read_u16(sub);
            let img_fmt = read_u16(sub + 2);
            let img_base = read_u32(sub + 4) as usize;
            assert_eq!(img_fmt, 17, "expected CBDT format 17 PNG glyph");
            let rel_off = match idx_fmt {
                1 => read_u32(sub + 8 + (gid - first) as usize * 4) as usize,
                3 => read_u16(sub + 8 + (gid - first) as usize * 2) as usize,
                other => panic!("unexpected CBLC indexFormat {other}"),
            };
            let glyph_off = cbdt_off + img_base + rel_off;
            // Format 17: 5-byte SmallGlyphMetrics + 4-byte dataLen + PNG payload
            let png_len = read_u32(glyph_off + 5) as usize;
            let png_bytes = &data[glyph_off + 9..glyph_off + 9 + png_len];
            return image::load_from_memory(png_bytes)
                .expect("decode emoji PNG")
                .to_rgba8();
        }
        panic!("gid {gid} missing from CBLC/CBDT");
    };

    let count_opaque_white = |im: &image::RgbaImage| -> usize {
        im.pixels()
            .filter(|p| p[0] > 230 && p[1] > 230 && p[2] > 230 && p[3] > 200)
            .count()
    };

    // 💯 (U+1F4AF): both zero interiors must be transparent with 0 trapped opaque white pixels
    let hundred = png_for_gid(glyph_id_for(0x1F4AF));
    assert_eq!(hundred.get_pixel(56, 52)[3], 0, "💯 first zero hole must be transparent");
    assert_eq!(hundred.get_pixel(60, 48)[3], 0, "💯 first zero center must be transparent");
    assert_eq!(count_opaque_white(&hundred), 0, "💯 must have zero trapped opaque white pixels");

    // 🍩 (U+1F369): center donut hole must be transparent
    let donut = png_for_gid(glyph_id_for(0x1F369));
    assert_eq!(donut.get_pixel(67, 61)[3], 0, "🍩 donut hole must be transparent");
    assert!(count_opaque_white(&donut) < 80, "🍩 must not have trapped white hole background");

    // 🎺 (U+1F3BA): tubing interior gaps must have no trapped opaque white background
    let trumpet = png_for_gid(glyph_id_for(0x1F3BA));
    assert!(count_opaque_white(&trumpet) < 80, "🎺 must not have trapped white tubing gaps");

    // Trapped white background holes across handles, rings, buoys, sailboats, and hollow symbols
    // must be transparent while genuine painted white surfaces (e.g. sailboat sails) stay opaque.
    for (label, cp, x, y) in [
        ("🏺 amphora handle", 0x1F3FAu32, 38u32, 39u32),
        ("👜 handbag handle", 0x1F45C, 67, 30),
        ("💍 ring center", 0x1F48D, 67, 77),
        ("🛟 lifebuoy center", 0x1F6DF, 67, 63),
        ("⛵ sailboat boom gap", 0x26F5, 43, 88),
        ("⭕ hollow red circle", 0x2B55, 68, 64),
    ] {
        let im = png_for_gid(glyph_id_for(cp));
        assert_eq!(im.get_pixel(x, y)[3], 0, "{label} at ({x},{y}) must be transparent");
    }
    let sailboat = png_for_gid(glyph_id_for(0x26F5));
    assert!(sailboat.get_pixel(54, 53)[3] >= 250, "⛵ painted white sail must remain opaque");
}

#[test]
fn emoji_font_bundles_all_iso_country_flags() {
    // Cross-platform SFNT verification (Linux, macOS, Windows): all 26 regional indicators
    // (U+1F1E6..=U+1F1FF) and all ISO country-flag GSUB ligatures (including 🇵🇹) must be present
    // with valid CBDT format 17 PNG strikes so regional indicators never render as raw letters.
    let data = ROOFTOP_EMOJI_FONT;
    let read_u16 = |off: usize| u16::from_be_bytes([data[off], data[off + 1]]);
    let read_u32 = |off: usize| u32::from_be_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]]);
    let num_tables = read_u16(4) as usize;
    let table = |tag: &[u8; 4]| -> usize {
        for i in 0..num_tables {
            let rec = 12 + i * 16;
            if &data[rec..rec + 4] == tag {
                return read_u32(rec + 8) as usize;
            }
        }
        panic!("missing SFNT table {:?}", std::str::from_utf8(tag));
    };
    let cmap_off = table(b"cmap");
    let gsub_off = table(b"GSUB");
    let cblc_off = table(b"CBLC");
    let cbdt_off = table(b"CBDT");

    // Locate format 12 cmap subtable and resolve every regional indicator A..=Z.
    let mut ri_gids = [0u16; 26];
    let nsub = read_u16(cmap_off + 2) as usize;
    for i in 0..nsub {
        let sub = cmap_off + read_u32(cmap_off + 4 + i * 8 + 4) as usize;
        if read_u16(sub) != 12 {
            continue;
        }
        let ngroups = read_u32(sub + 12) as usize;
        for g in 0..ngroups {
            let base = sub + 16 + g * 12;
            let start = read_u32(base);
            let end = read_u32(base + 4);
            let start_gid = read_u32(base + 8);
            for (idx, slot) in ri_gids.iter_mut().enumerate() {
                let cp = 0x1F1E6 + idx as u32;
                if cp >= start && cp <= end {
                    *slot = (start_gid + (cp - start)) as u16;
                }
            }
        }
    }
    for (idx, &gid) in ri_gids.iter().enumerate() {
        let letter = (b'A' + idx as u8) as char;
        assert!(gid > 0, "missing regional indicator {letter} in ROOFTOP_EMOJI_FONT");
    }

    // Parse GSUB LookupType 4 (ligature) subtables for all 2-glyph regional-indicator pairs.
    let ri_set: std::collections::HashSet<u16> = ri_gids.into_iter().collect();
    let mut flag_ligs = std::collections::HashMap::<(u16, u16), u16>::new();
    let lookup_list = gsub_off + read_u16(gsub_off + 8) as usize;
    let lookup_count = read_u16(lookup_list) as usize;
    for li in 0..lookup_count {
        let lk = lookup_list + read_u16(lookup_list + 2 + li * 2) as usize;
        if read_u16(lk) != 4 {
            continue;
        }
        let sub_count = read_u16(lk + 4) as usize;
        for si in 0..sub_count {
            let st = lk + read_u16(lk + 6 + si * 2) as usize;
            let cov = st + read_u16(st + 2) as usize;
            let cov_fmt = read_u16(cov);
            let mut first_gids = Vec::new();
            if cov_fmt == 1 {
                let cnt = read_u16(cov + 2) as usize;
                for c in 0..cnt {
                    first_gids.push(read_u16(cov + 4 + c * 2));
                }
            } else if cov_fmt == 2 {
                let cnt = read_u16(cov + 2) as usize;
                for r in 0..cnt {
                    let start = read_u16(cov + 4 + r * 6);
                    let end = read_u16(cov + 6 + r * 6);
                    for g in start..=end {
                        first_gids.push(g);
                    }
                }
            }
            let set_count = read_u16(st + 4) as usize;
            assert_eq!(first_gids.len(), set_count);
            for (ci, &first_gid) in first_gids.iter().enumerate() {
                if !ri_set.contains(&first_gid) {
                    continue;
                }
                let lset = st + read_u16(st + 6 + ci * 2) as usize;
                let lcnt = read_u16(lset) as usize;
                for l in 0..lcnt {
                    let lig = lset + read_u16(lset + 2 + l * 2) as usize;
                    let lig_gid = read_u16(lig);
                    let comp_count = read_u16(lig + 2) as usize;
                    if comp_count == 2 {
                        let second_gid = read_u16(lig + 4);
                        if ri_set.contains(&second_gid) {
                            flag_ligs.insert((first_gid, second_gid), lig_gid);
                        }
                    }
                }
            }
        }
    }
    assert_eq!(
        flag_ligs.len(),
        259,
        "expected all 259 ISO country flag ligatures, got {}",
        flag_ligs.len()
    );

    let flag_gid = |code: &str| -> u16 {
        let b = code.as_bytes();
        let g1 = ri_gids[(b[0] - b'A') as usize];
        let g2 = ri_gids[(b[1] - b'A') as usize];
        *flag_ligs
            .get(&(g1, g2))
            .unwrap_or_else(|| panic!("missing ISO flag ligature for {code}"))
    };

    // Decode PT (🇵🇹) strike bitmap directly from CBLC/CBDT and verify crisp non-empty PNG.
    let pt_gid = flag_gid("PT");
    for code in ["FR", "GB", "DE", "ES", "PT", "BR", "EU", "PL", "NL", "TR", "UA", "MX", "MA", "JP", "KR", "US"] {
        assert!(flag_gid(code) > 0);
    }
    let idx_array_off = read_u32(cblc_off + 8) as usize;
    let rec = cblc_off + idx_array_off;
    let first = read_u16(rec);
    let last = read_u16(rec + 2);
    assert!(pt_gid >= first && pt_gid <= last, "PT glyph {pt_gid} out of CBLC range {first}..={last}");
    let sub = cblc_off + idx_array_off + read_u32(rec + 4) as usize;
    let img_base = read_u32(sub + 4) as usize;
    let rel_off = read_u32(sub + 8 + (pt_gid - first) as usize * 4) as usize;
    let glyph_off = cbdt_off + img_base + rel_off;
    let png_len = read_u32(glyph_off + 5) as usize;
    let img = image::load_from_memory(&data[glyph_off + 9..glyph_off + 9 + png_len])
        .expect("decode 🇵🇹 strike PNG")
        .to_rgba8();
    assert_eq!(img.dimensions(), (136, 128));
    assert!(img.pixels().filter(|p| p[3] > 200).count() > 5000);
}

#[test]
fn emoji_font_visible_components_have_real_bitmaps() {
    // Cross-platform SFNT invariant (Linux, macOS, Windows): every visible codepoint in `cmap`
    // (0-9#*, U+20E3, Regional Indicators A..Z, Fitzpatrick swatches, hair components) MUST have
    // a non-zero advance width and a real CBDT format 17 PNG bitmap; ONLY genuine invisible
    // format/tag controls (FE0F, 200D, E0020..E007F) may be zero-width.
    let data = ROOFTOP_EMOJI_FONT;
    let read_u16 = |off: usize| u16::from_be_bytes([data[off], data[off + 1]]);
    let read_u32 = |off: usize| u32::from_be_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]]);
    let num_tables = read_u16(4) as usize;
    let table = |tag: &[u8; 4]| -> usize {
        for i in 0..num_tables {
            let rec = 12 + i * 16;
            if &data[rec..rec + 4] == tag {
                return read_u32(rec + 8) as usize;
            }
        }
        panic!("missing SFNT table {:?}", std::str::from_utf8(tag));
    };
    let cmap_off = table(b"cmap");
    let cblc_off = table(b"CBLC");
    let cbdt_off = table(b"CBDT");

    let idx_array_off = read_u32(cblc_off + 8) as usize;
    let rec = cblc_off + idx_array_off;
    let first_bmp = read_u16(rec);
    let last_bmp = read_u16(rec + 2);
    let sub = cblc_off + idx_array_off + read_u32(rec + 4) as usize;
    let img_base = read_u32(sub + 4) as usize;

    let is_invisible_control = |cp: u32| -> bool {
        cp == 0xFE0F || cp == 0x200D || (0xE0020..=0xE007F).contains(&cp)
    };

    let nsub = read_u16(cmap_off + 2) as usize;
    let mut checked_visible = 0usize;
    for i in 0..nsub {
        let cmap_sub = cmap_off + read_u32(cmap_off + 4 + i * 8 + 4) as usize;
        if read_u16(cmap_sub) != 12 {
            continue;
        }
        let ngroups = read_u32(cmap_sub + 12) as usize;
        for g in 0..ngroups {
            let base = cmap_sub + 16 + g * 12;
            let start = read_u32(base);
            let end = read_u32(base + 4);
            let start_gid = read_u32(base + 8);
            for cp in start..=end {
                let gid = (start_gid + (cp - start)) as u16;
                if is_invisible_control(cp) {
                    continue;
                }
                assert!(
                    gid >= first_bmp && gid <= last_bmp,
                    "visible codepoint U+{cp:04X} (gid {gid}) must have a real CBDT bitmap (range {first_bmp}..={last_bmp})"
                );
                let rel_off = read_u32(sub + 8 + (gid - first_bmp) as usize * 4) as usize;
                let png_len = read_u32(cbdt_off + img_base + rel_off + 5) as usize;
                assert!(png_len > 60, "visible codepoint U+{cp:04X} has suspiciously tiny PNG ({png_len} bytes)");
                checked_visible += 1;
            }
        }
        break;
    }
    assert!(checked_visible >= 1400, "expected >= 1400 visible cmap codepoints, checked {checked_visible}");
}

/// gpui skips a glyph whose box (the font's widest advance by the line height) does not
/// cross the clip: a font that says its widest glyph is 0 wide loses the emoji drawn right on
/// the left edge of a clipped label (« 🇫🇷Français 🇫🇷 » read « Français 🇫🇷 » in the room list).
// Like the other text-system tests here, Linux only: macOS builds its platform on the main thread
// alone, which a test is not on (the 1813 Mac build). The font's width is checked everywhere by
// emoji_font_advance_width_max_prevents_leading_glyph_culling.
#[cfg(target_os = "linux")]
#[test]
fn rooftop_emoji_font_has_a_width_so_a_leading_emoji_is_not_culled() {
    let platform = gpui_platform::current_platform(true);
    let text_system = platform.text_system();
    text_system
        .add_fonts(vec![Cow::Borrowed(ROOFTOP_EMOJI_FONT)])
        .expect("load Rooftop Emoji");
    let id = text_system
        .font_id(&gpui::Font { family: "Rooftop Emoji".into(), ..Default::default() })
        .expect("resolve Rooftop Emoji");
    let glyph_box = text_system.font_metrics(id).bounding_box(px(13.5));
    let edge = gpui::point(px(80.), px(10.));
    let label_clip = gpui::Bounds::new(edge, gpui::size(px(120.), px(18.)));
    assert!(
        gpui::Bounds::new(edge, glyph_box.size).intersects(&label_clip),
        "an emoji on the clip's left edge must be painted, glyph box {glyph_box:?}"
    );
}

#[test]
fn emoji_font_advance_width_max_prevents_leading_glyph_culling() {
    let data = ROOFTOP_EMOJI_FONT;
    let read_u16 = |off: usize| u16::from_be_bytes([data[off], data[off + 1]]);
    let read_u32 = |off: usize| u32::from_be_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]]);
    let num_tables = read_u16(4) as usize;
    let mut hhea_off = None;
    for i in 0..num_tables {
        let rec = 12 + i * 16;
        if &data[rec..rec + 4] == b"hhea" {
            hhea_off = Some(read_u32(rec + 8) as usize);
            break;
        }
    }
    let hhea_off = hhea_off.expect("hhea table present");
    let advance_width_max = read_u16(hhea_off + 10);
    assert!(
        advance_width_max >= 2048,
        "hhea.advanceWidthMax ({advance_width_max}) must be non-zero so GPUI never culls leading emojis inside overflow_hidden containers"
    );

    #[cfg(target_os = "linux")]
    {
        let platform = gpui_platform::current_platform(true);
        let text_system = platform.text_system();
        let mut fonts: Vec<Cow<'static, [u8]>> =
            FONT_ASSETS.iter().map(|b| Cow::Borrowed(*b)).collect();
        fonts.push(Cow::Borrowed(ROOFTOP_EMOJI_FONT));
        text_system.add_fonts(fonts).expect("load fonts");
        let emoji_id = text_system
            .font_id(&gpui::Font {
                family: "Rooftop Emoji".into(),
                weight: gpui::FontWeight::MEDIUM,
                ..Default::default()
            })
            .expect("resolve Rooftop Emoji");
        let metrics = text_system.font_metrics(emoji_id);
        assert!(
            metrics.bounding_box.size.width > 1000.0,
            "Rooftop Emoji font bounding_box width ({}) must be positive",
            metrics.bounding_box.size.width
        );
    }
}

fn make_test_render_image_sized(w: u32, h: u32, seed: u8) -> Arc<RenderImage> {
    let mut img = image::RgbaImage::new(w, h);
    for px in img.pixels_mut() {
        *px = image::Rgba([seed, seed.wrapping_add(1), seed.wrapping_add(2), 255]);
    }
    Arc::new(RenderImage::new(smallvec![Frame::new(img)]))
}

fn make_test_render_image(seed: u8) -> Arc<RenderImage> {
    make_test_render_image_sized(2, 2, seed)
}

#[test]
fn image_library_caches_500_avatars_without_evicting_media_or_thrashing() {
    let lib = ImageLibrary::new();
    // Seed media images (server banners / chat images).
    for i in 0..16u8 {
        lib.cache_remote(
            format!("https://cdn.example/media/{i}.png"),
            make_test_render_image(i),
        );
    }
    // Populate 500 avatars (larger than the old 256 combined cap).
    for i in 0..500usize {
        lib.cache_remote_avatar(
            format!("https://cdn.example/avatar/{i}.png"),
            make_test_render_image((i % 251) as u8),
        );
    }
    // Every single avatar and every single media entry must remain resident.
    for i in 0..500usize {
        assert!(
            lib.get_remote(&format!("https://cdn.example/avatar/{i}.png"))
                .is_some(),
            "avatar {i} was unexpectedly evicted"
        );
    }
    for i in 0..16u8 {
        assert!(
            lib.get_remote(&format!("https://cdn.example/media/{i}.png"))
                .is_some(),
            "media {i} was unexpectedly evicted by avatars"
        );
    }
    assert!(lib.take_retired_images().is_empty());
}

#[test]
fn remote_image_cache_evicts_lru_ready_entry_and_retires_image() {
    let mut cache = RemoteImageCache::new(3, 1024 * 1024);
    let mut retired = Vec::new();
    let a = make_test_render_image(1);
    let b = make_test_render_image(2);
    let c = make_test_render_image(3);
    let d = make_test_render_image(4);
    cache.insert("a".into(), Some(a.clone()), &mut retired);
    cache.insert("b".into(), Some(b.clone()), &mut retired);
    cache.insert("c".into(), Some(c.clone()), &mut retired);
    // Touch "a" so "b" becomes the least recently used entry.
    assert!(cache.get("a").is_some());
    cache.insert("d".into(), Some(d.clone()), &mut retired);
    assert!(cache.get("a").is_some(), "recently read entry must stay cached");
    assert!(cache.get("b").is_none(), "LRU entry must be evicted");
    assert!(cache.get("c").is_some());
    assert!(cache.get("d").is_some());
    assert_eq!(retired.len(), 1, "evicted image must be queued for GPU drop");
}

#[test]
fn remote_image_cache_enforces_byte_budget_and_retires_lru_images() {
    // Each 64x64 BGRA frame is 16,384 bytes; budget of 36,000 bytes holds at most 2 images.
    let mut cache = RemoteImageCache::new(16, 36_000);
    let mut retired = Vec::new();
    let a = make_test_render_image_sized(64, 64, 1);
    let b = make_test_render_image_sized(64, 64, 2);
    let c = make_test_render_image_sized(64, 64, 3);
    cache.insert("a".into(), Some(a), &mut retired);
    cache.insert("b".into(), Some(b), &mut retired);
    assert_eq!(cache.total_bytes, 32_768);
    assert!(retired.is_empty());
    // Touch "a" so "b" is evicted when "c" exceeds the byte budget.
    assert!(cache.get("a").is_some());
    cache.insert("c".into(), Some(c), &mut retired);
    assert!(cache.get("a").is_some(), "recently read image must stay");
    assert!(cache.get("b").is_none(), "LRU image must be evicted by byte budget");
    assert!(cache.get("c").is_some());
    assert_eq!(cache.total_bytes, 32_768);
    assert_eq!(retired.len(), 1, "byte-evicted image must be retired for GPU drop");
}

#[test]
fn failed_fetch_cache_applies_exponential_backoff_and_clears_on_success() {
    let mut failed = FailedFetchCache::new(4);
    let t0 = std::time::Instant::now();
    assert!(!failed.should_skip("https://cdn.example/404.png", t0));

    // Permanent 404 backs off 60s -> 300s -> 600s.
    failed.record_failure(
        "https://cdn.example/404.png".into(),
        FetchFailureKind::Permanent,
        t0,
    );
    assert!(failed.should_skip(
        "https://cdn.example/404.png",
        t0 + std::time::Duration::from_secs(59)
    ));
    assert!(!failed.should_skip(
        "https://cdn.example/404.png",
        t0 + std::time::Duration::from_secs(60)
    ));

    let t1 = t0 + std::time::Duration::from_secs(61);
    failed.record_failure(
        "https://cdn.example/404.png".into(),
        FetchFailureKind::Permanent,
        t1,
    );
    assert!(failed.should_skip(
        "https://cdn.example/404.png",
        t1 + std::time::Duration::from_secs(299)
    ));
    assert!(!failed.should_skip(
        "https://cdn.example/404.png",
        t1 + std::time::Duration::from_secs(300)
    ));

    // Transient offline failure caps at 30s and is cleared immediately on reconnect.
    failed.record_failure(
        "https://cdn.example/offline.png".into(),
        FetchFailureKind::Transient,
        t1,
    );
    assert!(failed.should_skip(
        "https://cdn.example/offline.png",
        t1 + std::time::Duration::from_secs(4)
    ));
    assert!(!failed.should_skip(
        "https://cdn.example/offline.png",
        t1 + std::time::Duration::from_secs(5)
    ));
    failed.clear_transient();
    assert!(!failed.should_skip("https://cdn.example/offline.png", t1));
    assert!(
        failed.should_skip("https://cdn.example/404.png", t1),
        "clear_transient must keep permanent 404 suppression intact"
    );

    failed.clear("https://cdn.example/404.png");
    assert!(!failed.should_skip("https://cdn.example/404.png", t1));
}

#[test]
fn ambiance_presets_decode_and_custom_import_stays_bounded() {
    use rooftop_core::ambiance::{AMBIANCE_CUSTOM_MAX_BYTES, AmbianceKind};
    for kind in AmbianceKind::PRESETS {
        assert!(
            ambiance_preset_image(kind).is_some(),
            "built-in ambiance preset {kind:?} must decode"
        );
        assert!(
            ambiance_preset_backdrop_image(kind, 7.5).is_some(),
            "built-in bokeh backdrop {kind:?} must render"
        );
    }
    assert!(ambiance_preset_image(AmbianceKind::None).is_none());

    let tmp_dir = std::env::temp_dir().join(format!("rt-amb-test-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&tmp_dir);
    let src = tmp_dir.join("bright-4k.png");
    let dest = tmp_dir.join("ambiance-custom.jpg");
    // Oversized 2400x1350 bright white PNG -> must resize to <=1920x1080, <=2MB, luma ~1.0
    let img = image::RgbImage::from_pixel(2400, 1350, image::Rgb([250, 250, 250]));
    img.save(&src).expect("save synthetic png");

    let (custom_img, luma) =
        import_custom_ambiance_file_to(&src, &dest).expect("import custom ambiance");
    assert!(luma > 0.90, "expected bright bottom luma, got {luma}");
    assert_eq!(custom_img.thumb().size(0).width.0, 1920);
    assert_eq!(custom_img.thumb().size(0).height.0, 1080);
    let bokeh = custom_img.backdrop_for_blur(7.5);
    assert!(bokeh.size(0).width.0 <= AMBIANCE_BOKEH_MAX_W as i32);
    let saved_len = std::fs::metadata(&dest).expect("saved file").len() as usize;
    assert!(saved_len > 0 && saved_len <= AMBIANCE_CUSTOM_MAX_BYTES);

    let _ = std::fs::remove_dir_all(&tmp_dir);
}

#[test]
fn canonical_avatar_cache_key_deduplicates_rooftop_spaces_and_isolates_third_parties() {
    let fid = "0123456789abcdef0123456789abcdef";
    let home = canonical_avatar_cache_key(&format!("https://new.rooftop.gg/home/files/{fid}"));
    let hub = canonical_avatar_cache_key(&format!("https://hub.rooftop.gg/files/{fid}"));
    let squad = canonical_avatar_cache_key(&format!("https://squad.rooftop.gg/files/{fid}"));
    let upper = canonical_avatar_cache_key(&format!("https://SQUAD.rooftop.gg/files/{}", fid.to_uppercase()));
    assert_eq!(home, format!("rooftop:file:{fid}"));
    assert_eq!(hub, home, "hub and home must share one cache key");
    assert_eq!(squad, home, "hosted spaces and home must share one cache key");
    assert_eq!(upper, home, "case differences must normalize identically");

    // Third-party self-hosted server MUST NOT collide with official Rooftop cache entries.
    let evil = canonical_avatar_cache_key(&format!("https://evil.example/files/{fid}"));
    assert_ne!(evil, home);
    assert!(evil.starts_with("host:evil.example:"));

    // Query-bearing URLs or non-32-hex paths stay keyed by full URL and are never disk-persisted.
    let q = format!("https://new.rooftop.gg/home/files/{fid}?v=2");
    assert_eq!(canonical_avatar_cache_key(&q), q);
    assert!(is_content_addressed_avatar_key(&home));
    assert!(is_content_addressed_avatar_key(&evil));
    assert!(!is_content_addressed_avatar_key(&q));
    assert!(!is_content_addressed_avatar_key("https://cdn.example/avatar/alex.png"));
}

#[test]
fn image_library_cross_server_hit_and_bounded_disk_cache() {
    let dir = std::env::temp_dir().join(format!(
        "rt-avatar-disk-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let _ = std::fs::remove_dir_all(&dir);

    // 1. Cross-server RAM deduplication: caching from home immediately hits from squad & hub.
    let lib = ImageLibrary::with_disk_cache(Some(dir.clone()));
    let fid = "abcdef0123456789abcdef0123456789";
    let home_url = format!("https://new.rooftop.gg/home/files/{fid}");
    let squad_url = format!("https://squad.rooftop.gg/files/{fid}");
    let im = make_test_render_image_sized(32, 32, 7);
    lib.cache_remote_avatar(home_url.clone(), im.clone());
    let hit = lib
        .get_remote(&squad_url)
        .expect("squad URL must hit avatar cached from home URL");
    assert!(Arc::ptr_eq(&hit, &im));

    // 2. Bounded disk cache: enforces both file count cap and byte budget.
    let mut png_bytes = Vec::new();
    let sample = image::RgbaImage::from_pixel(16, 16, image::Rgba([80, 140, 220, 255]));
    sample
        .write_to(&mut std::io::Cursor::new(&mut png_bytes), image::ImageFormat::Png)
        .expect("encode test png");

    for i in 0..8 {
        let key = format!("rooftop:file:{i:032x}");
        let written = write_avatar_disk_cache_bounded(&dir, &key, &png_bytes, 4, 1024 * 1024);
        assert!(written.is_some());
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    let files: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("img"))
        .collect();
    assert!(files.len() <= 4, "disk cache file count must stay <= 4, got {}", files.len());

    // Byte budget cap: max_bytes smaller than 2 entries keeps <= 1 entry on disk.
    let single_len = png_bytes.len() as u64;
    let written = write_avatar_disk_cache_bounded(
        &dir,
        "rooftop:file:ffffffffffffffffffffffffffffffff",
        &png_bytes,
        16,
        single_len + 10,
    );
    assert!(written.is_some());
    let total_bytes: u64 = std::fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("img"))
        .filter_map(|e| e.metadata().ok().map(|m| m.len()))
        .sum();
    assert!(
        total_bytes <= single_len + 10,
        "disk cache total bytes ({total_bytes}) must stay within byte budget ({})",
        single_len + 10
    );

    // 3. Disk cache hit on a fresh ImageLibrary restores custom avatar without HTTP and wakes ALL
    //    concurrent callers deduplicated onto the same canonical key.
    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    let _g = rt.enter();
    let fresh = ImageLibrary::with_disk_cache(Some(dir.clone()));
    let disk_url_a = "https://hub.rooftop.gg/files/ffffffffffffffffffffffffffffffff".to_string();
    let disk_url_b = "https://new.rooftop.gg/home/files/ffffffffffffffffffffffffffffffff".to_string();
    let (tx1, rx1) = std::sync::mpsc::channel();
    let (tx2, rx2) = std::sync::mpsc::channel();
    let first = fresh.avatar_fetch_state(disk_url_a.clone(), reqwest::Client::new(), move || {
        let _ = tx1.send(());
    });
    assert!(matches!(first, AvatarFetchState::Loading), "cold RAM fetch must start in Loading state (never wrong default)");
    let second_caller = fresh.avatar_fetch_state(disk_url_b, reqwest::Client::new(), move || {
        let _ = tx2.send(());
    });
    assert!(matches!(second_caller, AvatarFetchState::Loading | AvatarFetchState::Ready(_)));
    rx1.recv_timeout(std::time::Duration::from_secs(2))
        .expect("disk cache load must wake primary UI callback");
    if matches!(second_caller, AvatarFetchState::Loading) {
        rx2.recv_timeout(std::time::Duration::from_secs(2))
            .expect("disk cache load must also wake deduplicated secondary callback");
    }
    let ready = fresh.avatar_fetch_state(disk_url_a, reqwest::Client::new(), || {});
    assert!(matches!(ready, AvatarFetchState::Ready(_)), "avatar must be Ready after disk load");

    // 4. Unsafe URL fails immediately without entering Loading state.
    let bad = fresh.avatar_fetch_state("http://169.254.169.254/latest".into(), reqwest::Client::new(), || {});
    assert!(matches!(bad, AvatarFetchState::Failed));

    // 5. SHA-256 disk filename matches NIST FIPS 180-4 test vector ("abc").
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );

    // 6. Per-URL failure isolation (hermetic via local disk cache): failing Space A must NOT
    //    poison Space B for the same 32-hex file ID.
    let space_fid = "11112222333344445555666677778888";
    let space_a = format!("https://alpha.rooftop.gg/files/{space_fid}");
    let space_b = format!("https://beta.rooftop.gg/files/{space_fid}");
    assert!(write_avatar_disk_cache_bounded(
        &dir,
        &canonical_avatar_cache_key(&space_b),
        &png_bytes,
        16,
        1024 * 1024,
    )
    .is_some());
    fresh.failed.lock().record_failure(
        space_a.clone(),
        FetchFailureKind::Permanent,
        std::time::Instant::now(),
    );
    assert!(matches!(
        fresh.avatar_fetch_state(space_a, reqwest::Client::new(), || {}),
        AvatarFetchState::Failed
    ));
    let (tx_b, rx_b) = std::sync::mpsc::channel();
    assert!(matches!(
        fresh.avatar_fetch_state(space_b.clone(), reqwest::Client::new(), move || {
            let _ = tx_b.send(());
        }),
        AvatarFetchState::Loading
    ));
    rx_b.recv_timeout(std::time::Duration::from_secs(2))
        .expect("Space B must load cleanly from local disk cache despite Space A failure");
    assert!(matches!(
        fresh.avatar_fetch_state(space_b, reqwest::Client::new(), || {}),
        AvatarFetchState::Ready(_)
    ));

    // 7. Synchronous cold-start disk hit for one-shot OS notifications + full clear on sign-out.
    let notif_lib = ImageLibrary::with_disk_cache(Some(dir.clone()));
    let sync_hit = notif_lib.get_or_load_cached_avatar(
        "https://hub.rooftop.gg/files/ffffffffffffffffffffffffffffffff",
    );
    assert!(sync_hit.is_some(), "sync disk cache read must hit persisted avatar");
    let before_epoch = notif_lib
        .avatar_epoch
        .load(std::sync::atomic::Ordering::SeqCst);
    notif_lib.clear_avatar_cache();
    assert!(
        notif_lib
            .avatar_epoch
            .load(std::sync::atomic::Ordering::SeqCst)
            > before_epoch,
        "clear_avatar_cache must advance avatar_epoch to invalidate in-flight tasks"
    );
    assert!(notif_lib
        .get_or_load_cached_avatar("https://hub.rooftop.gg/files/ffffffffffffffffffffffffffffffff")
        .is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_wide_photo_becomes_a_square_face_with_blue_first() {
    // Red on both sides, a blue square in the middle.
    let src = image::RgbaImage::from_fn(600, 200, |x, _| {
        if (200..400).contains(&x) { image::Rgba([10, 20, 250, 255]) } else { image::Rgba([250, 20, 10, 255]) }
    });
    let mut png = Vec::new();
    image::DynamicImage::ImageRgba8(src)
        .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
        .unwrap();

    let face = decode_avatar_to_render_image(&png).expect("face");
    assert_eq!((face.size(0).width.0, face.size(0).height.0), (160, 160));
    let bytes = face.as_bytes(0).expect("pixels");
    assert!(bytes.chunks_exact(4).all(|p| p == [250, 20, 10, 255]), "only the middle, blue first");

    let (thumb, w, h) = decode_thumbnail_to_render_image(&png).expect("thumbnail");
    assert_eq!((w, h), (600, 200));
    assert_eq!(&thumb.as_bytes(0).expect("pixels")[..4], &[10, 20, 250, 255], "red corner, blue first");

    let crop = decode_avatar_crop_preview(png).expect("preview");
    assert_eq!((crop.src_w, crop.src_h), (600, 200));
    assert_eq!(&crop.preview.as_bytes(0).expect("pixels")[..4], &[10, 20, 250, 255], "red corner, blue first");
}

#[test]
fn smart_upload_compression_downscales_heavy_opaque_and_preserves_alpha_and_animation() {
    // 1. Oversized noisy 3200x1800 opaque PNG -> downscaled to <= 2560 px and compressed to JPEG.
    let noisy = image::RgbImage::from_fn(3200, 1800, |x, y| {
        let h = x.wrapping_mul(2654435761) ^ y.wrapping_mul(2246822519);
        image::Rgb([(h & 0xff) as u8, ((h >> 8) & 0xff) as u8, ((h >> 16) & 0xff) as u8])
    });
    let mut big_png = Vec::new();
    image::DynamicImage::ImageRgb8(noisy)
        .write_to(&mut std::io::Cursor::new(&mut big_png), image::ImageFormat::Png)
        .unwrap();
    let orig_len = big_png.len();
    assert!(orig_len > SMART_COMPRESS_THRESHOLD_BYTES);
    let (out, out_name, out_mime) =
        normalize_image_for_upload(big_png, "screenshot.png".into(), "image/png").unwrap();
    assert_eq!(out_name, "screenshot.jpg");
    assert_eq!(out_mime, "image/jpeg");
    assert!(out.len() < orig_len / 2, "expected heavy 3200px PNG to shrink dramatically, got {} vs {}", out.len(), orig_len);
    let decoded = image::load_from_memory(&out).unwrap();
    assert!(decoded.width() <= MAX_UPLOAD_IMAGE_DIM && decoded.height() <= MAX_UPLOAD_IMAGE_DIM);
    assert_eq!(decoded.width(), 2560);
    assert_eq!(decoded.height(), 1440);

    // 2. Oversized transparent PNG -> resized while strictly preserving PNG + alpha channel (never black JPEG!).
    let alpha_img = image::RgbaImage::from_fn(3000, 1500, |x, y| {
        if x < 100 && y < 100 {
            image::Rgba([0, 0, 0, 0])
        } else {
            image::Rgba([(x % 251) as u8, (y % 251) as u8, 180, 255])
        }
    });
    let mut alpha_png = Vec::new();
    image::DynamicImage::ImageRgba8(alpha_img)
        .write_to(&mut std::io::Cursor::new(&mut alpha_png), image::ImageFormat::Png)
        .unwrap();
    let (a_out, a_name, a_mime) =
        normalize_image_for_upload(alpha_png, "logo.png".into(), "image/png").unwrap();
    assert_eq!(a_name, "logo.png");
    assert_eq!(a_mime, "image/png");
    let a_dec = image::load_from_memory(&a_out).unwrap().to_rgba8();
    assert_eq!(a_dec.dimensions(), (2560, 1280));
    assert_eq!(a_dec.get_pixel(10, 10).0[3], 0, "transparent pixels must stay transparent");

    // 3. Animated WebP header (VP8X animation bit 0x02) -> never rasterized, bytes preserved!
    let mut anim_webp = Vec::new();
    anim_webp.extend_from_slice(b"RIFF");
    anim_webp.extend_from_slice(&26u32.to_le_bytes());
    anim_webp.extend_from_slice(b"WEBP");
    anim_webp.extend_from_slice(b"VP8X");
    anim_webp.extend_from_slice(&10u32.to_le_bytes());
    anim_webp.extend_from_slice(&[0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert!(is_animated_webp(&anim_webp));
    let (w_out, w_name, w_mime) =
        normalize_image_for_upload(anim_webp.clone(), "anim.webp".into(), "image/webp").unwrap();
    assert_eq!(w_out, anim_webp);
    assert_eq!(w_name, "anim.webp");
    assert_eq!(w_mime, "image/webp");

    // 4. Extreme-aspect scrolling screenshot (1080x12000) must stay readable instead of shrinking to 230px wide!
    let (tw, th) = compute_smart_target_dims(1080, 12_000);
    assert!(tw >= 650, "scrolling screenshot width must stay legible, got {tw}x{th}");
    assert!(th <= 8192, "extreme edge must stay bounded <= 8192, got {tw}x{th}");
    assert_eq!(compute_smart_target_dims(3840, 2160), (2560, 1440));
    assert_eq!(compute_smart_target_dims(1920, 1080), (1920, 1080));
}

#[test]
fn ambiance_scrim_image_caches_by_params_and_bounds_cache_size() {
    let a1 = ambiance_scrim_image(0x0B0E18, 0.20, 0.15, 0.27, 0.13);
    let a2 = ambiance_scrim_image(0x0B0E18, 0.20, 0.15, 0.27, 0.13);
    assert!(
        std::sync::Arc::ptr_eq(&a1, &a2),
        "identical scrim parameters must reuse the cached GPU texture"
    );

    let b = ambiance_scrim_image(0x141824, 0.20, 0.15, 0.27, 0.13);
    assert!(
        !std::sync::Arc::ptr_eq(&a1, &b),
        "different tint must produce a distinct scrim texture"
    );

    // Fill past the 16-entry LRU bound and confirm the oldest entry was evicted.
    for i in 0..24u32 {
        let _ = ambiance_scrim_image(0x010101 * (i + 1), 0.18, 0.12, 0.25, 0.10);
    }
    let a3 = ambiance_scrim_image(0x0B0E18, 0.20, 0.15, 0.27, 0.13);
    assert!(
        !std::sync::Arc::ptr_eq(&a1, &a3),
        "scrim cache must evict older entries once bounded capacity is exceeded"
    );
}

#[test]
fn avatar_revision_increments_on_cache_mutation() {
    let lib = ImageLibrary::new();
    let rev0 = lib.avatar_revision();
    lib.clear_avatar_cache();
    let rev1 = lib.avatar_revision();
    assert!(rev1 > rev0, "clearing avatar cache must bump avatar_revision");
}

#[test]
fn long_gifs_keep_the_last_frame_and_full_loop_within_the_atlas_budget() {
    for (edge, count) in [(320, 40), (4, 201)] {
        let mut bytes = Vec::new();
        {
            let mut encoder = image::codecs::gif::GifEncoder::new(&mut bytes);
            for i in 0..count {
                let pixels = image::RgbaImage::from_pixel(edge, edge, image::Rgba([0, i as u8, 0, 255]));
                let delay = image::Delay::from_numer_denom_ms(if i == count - 1 { 170 } else { 40 }, 1);
                encoder.encode_frame(Frame::from_parts(pixels, 0, 0, delay)).unwrap();
            }
        }
        let gif = decode_bytes_to_render_image(&bytes).unwrap();
        let n = gif.frame_count();
        assert!(n > 1 && n <= MAX_ANIMATED_FRAMES);
        assert_eq!(gif.as_bytes(n - 1).unwrap()[1], (count - 1) as u8);
        let duration: u128 = (0..n).map(|i| std::time::Duration::from(gif.delay(i)).as_millis()).sum();
        assert_eq!(duration, (count - 1) * 40 + 170);
        assert!((0..n).map(|i| gif.as_bytes(i).unwrap().len()).sum::<usize>() <= MAX_ANIMATED_BYTES);
        assert!((0..n).all(|i| gif.size(i) == gif.size(0)));
        if count <= MAX_ANIMATED_FRAMES as u128 {
            assert_eq!(n as u128, count);
        }
    }
}

/// A still picture of this size, in bytes.
fn still_png(w: u32, h: u32) -> Vec<u8> {
    let mut png = std::io::Cursor::new(Vec::new());
    image::RgbaImage::from_pixel(w, h, image::Rgba([9, 90, 200, 255])).write_to(&mut png, image::ImageFormat::Png).unwrap();
    png.into_inner()
}

#[test]
fn a_picture_of_the_chat_is_kept_no_larger_than_shown() {
    let lib = Arc::new(ImageLibrary::new());
    let keep = |key: &str, bytes: &[u8]| {
        let (slot, bounds) = lib.claim_media_slot(key, PictureSize::Chat).expect("not asked yet");
        assert!(lib.claim_media_slot(key, PictureSize::Chat).is_none(), "asked once");
        let decoded = decode_within(bytes, bounds).expect("decoded");
        lib.settle_media_slot(key, slot, decoded);
    };
    let sizes = |key: &str| {
        let of = |im: Option<Arc<RenderImage>>| im.map(|im| (im.size(0).width.0, im.size(0).height.0));
        (of(lib.get_remote_chat(key)), of(lib.get_remote(key)), lib.natural_size(key))
    };

    keep("photo", &still_png(2560, 1920));
    assert_eq!(sizes("photo"), (Some((683, 512)), None, Some((2560, 1920))));
    keep("tall", &still_png(1080, 2400));
    assert_eq!(sizes("tall"), (Some((230, 512)), None, Some((1080, 2400))));
    // Small enough, it is the whole one: kept once, and never let go while the chat shows it.
    keep("small", &still_png(400, 300));
    lib.forget_whole("small");
    assert_eq!(sizes("small"), (Some((400, 300)), Some((400, 300)), Some((400, 300))));
    assert!(lib.claim_media_slot("small", PictureSize::Whole).is_none());

    // Enlarged: both are there, then the chat's alone.
    let (slot, bounds) = lib.claim_media_slot("photo", PictureSize::Whole).expect("the whole one is asked");
    assert_eq!(bounds, None);
    lib.settle_media_slot("photo", slot, decode_within(&still_png(2560, 1920), None).expect("decoded"));
    assert_eq!(sizes("photo"), (Some((683, 512)), Some((2560, 1920)), Some((2560, 1920))));
    lib.forget_whole("photo");
    assert_eq!(sizes("photo"), (Some((683, 512)), None, Some((2560, 1920))));
    assert_eq!(lib.take_retired_images().len(), 1, "it leaves the graphics card");

    // Closed before it came: not kept.
    let (slot, _) = lib.claim_media_slot("photo", PictureSize::Whole).expect("asked again");
    lib.forget_whole("photo");
    lib.settle_media_slot("photo", slot, decode_within(&still_png(2560, 1920), None).expect("decoded"));
    assert_eq!(sizes("photo").1, None);
    assert!(lib.remote_asked("photo") && !lib.remote_failed("photo"));

    // A denser screen: made again for it.
    lib.set_screen_scale(2.5);
    keep("photo", &still_png(2560, 1920));
    assert_eq!(sizes("photo").0, Some((1024, 768)));

    // The window changes screen while a photo is on its way: it is not taken for one of the new screen.
    let (slot, bounds) = lib.claim_media_slot("moved", PictureSize::Chat).expect("not asked yet");
    lib.set_screen_scale(1.0);
    lib.settle_media_slot("moved", slot, decode_within(&still_png(2560, 1920), bounds).expect("decoded"));
    assert_eq!(sizes("moved").0, None);
    lib.set_screen_scale(2.5);
    assert_eq!(sizes("moved").0, Some((1024, 768)));
}

/// A cut-out picture, made smaller: what is not seen does not tint what is.
#[test]
fn a_picture_with_holes_keeps_its_colours_when_made_smaller() {
    // Two pixels wide each: half seen, barely seen beside opaque, nothing seen.
    let picture = image::RgbaImage::from_fn(600, 200, |x, _| {
        image::Rgba(match (x / 200, x % 2) {
            (0, 0) | (1, 0) => [250, 120, 40, 255],
            (0, _) => [0, 0, 0, 0],
            (1, _) => [0, 0, 255, 51],
            _ => [240, 230, 220, 0],
        })
    });
    let mut png = std::io::Cursor::new(Vec::new());
    picture.write_to(&mut png, image::ImageFormat::Png).unwrap();
    let ours = decode_within(png.get_ref(), Some((300, 300))).expect("decoded").image;
    let row = &ours.as_bytes(0).expect("pixels")[..300 * 4];
    // BGRA.
    let at = |x: usize| [row[x * 4 + 2], row[x * 4 + 1], row[x * 4], row[x * 4 + 3]];
    assert_eq!(at(50), [250, 120, 40, 128], "the edge is not darkened");
    // (250 x 255 + 0 x 51) / 306, and so on.
    assert_eq!(at(150), [208, 100, 76, 153], "each counts as much as it is seen");
    assert_eq!(at(250), [240, 230, 220, 0], "an empty place keeps its own colour");
}

/// A photo and a picture with holes, made smaller: the right colours in the right places, to the last pixel.
#[test]
fn a_picture_made_smaller_looks_the_same() {
    let photo = image::RgbImage::from_fn(1601, 1207, |x, y| image::Rgb([(x / 7) as u8, (y / 5) as u8, if x > 800 { 200 } else { 20 }]));
    let holes = image::RgbaImage::from_fn(1601, 1207, |x, y| image::Rgba([(x / 7) as u8, 9, (y / 5) as u8, if y > 600 { 255 } else { 0 }]));
    for picture in [image::DynamicImage::from(photo), image::DynamicImage::from(holes)] {
        let mut png = std::io::Cursor::new(Vec::new());
        picture.write_to(&mut png, image::ImageFormat::Png).unwrap();
        let ours = decode_within(png.get_ref(), Some((1024, 512))).expect("decoded");
        let theirs = picture.thumbnail(1024, 512).to_rgba8();
        assert_eq!((ours.image.size(0).width.0 as u32, ours.image.size(0).height.0 as u32), theirs.dimensions());
        let apart = ours.image.as_bytes(0).expect("pixels").chunks_exact(4).zip(theirs.pixels());
        // BGRA on our side. A wall between two colours may fall one pixel further.
        let far = apart.filter(|(a, b)| [a[2], a[1], a[0], a[3]].iter().zip(b.0).any(|(a, b)| a.abs_diff(b) > 3)).count();
        assert!(far <= 1100, "{far} pixels differ");
    }
}

/// An orange disc cut out of nothing, as an editing tool saves it: what is not seen is black.
fn cut_out(w: u32, h: u32) -> Vec<u8> {
    let (cx, cy, r) = (w as f32 / 2., h as f32 / 2., w.min(h) as f32 * 0.4);
    let disc = image::RgbaImage::from_fn(w, h, |x, y| {
        let seen = (x as f32 - cx).hypot(y as f32 - cy) < r;
        image::Rgba(if seen { [250, 120, 40, 255] } else { [0, 0, 0, 0] })
    });
    let mut png = std::io::Cursor::new(Vec::new());
    disc.write_to(&mut png, image::ImageFormat::Png).unwrap();
    png.into_inner()
}

/// How far from orange the worst pixel that can be seen is.
fn worst_from_orange(rgba: &image::RgbaImage) -> u8 {
    assert!(rgba.pixels().any(|p| p.0[3] == 255) && rgba.pixels().any(|p| p.0[3] == 0), "a disc, and nothing around");
    let far = |p: &image::Rgba<u8>| p.0.iter().zip([250u8, 120, 40]).map(|(a, b)| a.abs_diff(b)).max();
    rgba.pixels().filter(|p| p.0[3] >= 16).filter_map(far).max().unwrap_or(0)
}

fn shown(image: &RenderImage) -> image::RgbaImage {
    let size = image.size(0);
    let mut rgba = image::RgbaImage::from_raw(size.width.0 as u32, size.height.0 as u32, image.as_bytes(0).unwrap().to_vec()).unwrap();
    rgba_to_bgra_in_place(&mut rgba);
    rgba
}

#[test]
fn a_cut_out_picture_has_no_dark_edge_wherever_it_is_made_smaller_or_larger() {
    let saved = |png: &[u8]| image::load_from_memory(png).unwrap().to_rgba8();
    let avatar = |side| saved(&crop_and_encode_avatar(&cut_out(side, side), 240., 1., 0., 0.).unwrap().0);
    let banner = |w, h| saved(&encode_server_banner(&cut_out(w, h), (240., 80., 0., 0.), 240.).unwrap());
    let upload = normalize_image_for_upload(cut_out(3000, 1500), "logo.png".into(), "image/png").unwrap();
    let worst = [
        ("face", worst_from_orange(&shown(&decode_avatar_to_render_image(&cut_out(1023, 700)).unwrap()))),
        ("preview", worst_from_orange(&shown(&decode_thumbnail_to_render_image(&cut_out(1023, 700)).unwrap().0))),
        ("crop", worst_from_orange(&shown(&decode_avatar_crop_preview(cut_out(1500, 1500)).unwrap().preview))),
        ("avatar sent", worst_from_orange(&avatar(1023))),
        ("small avatar sent", worst_from_orange(&avatar(200))),
        ("banner sent", worst_from_orange(&banner(3000, 1000))),
        ("small banner sent", worst_from_orange(&banner(600, 200))),
        ("picture sent", worst_from_orange(&saved(&upload.0))),
    ];
    println!("{worst:?}");
    assert!(worst.iter().all(|(_, far)| *far <= 4), "{worst:?}");
}

/// What has no hole goes through the library alone, and comes out as it did.
#[test]
fn a_picture_without_holes_is_resized_as_before() {
    use image::imageops::FilterType::{Lanczos3, Triangle};
    let photo = image::RgbaImage::from_fn(301, 203, |x, y| image::Rgba([(x * 7) as u8, (y * 5) as u8, (x ^ y) as u8, 255]));
    let photo = image::DynamicImage::from(photo);
    for picture in [image::DynamicImage::from(photo.to_rgb8()), image::DynamicImage::from(photo.to_luma8()), photo] {
        for (size, filter) in [((96, 64), Triangle), ((512, 400), Lanczos3)] {
            let before = picture.resize_exact(size.0, size.1, filter);
            assert!(resized_picture(picture.clone(), size, filter) == before);
        }
    }
}

/// Nothing to see at all, hardly anything, a single pixel, grey with holes, sixteen bits.
#[test]
fn rare_pictures_with_holes_are_resized_too() {
    use image::{DynamicImage, ImageBuffer, LumaA, Rgba, imageops::FilterType::Lanczos3};
    let all = |picture: DynamicImage, size, wanted: [u8; 4]| {
        let made = resized_picture(picture, size, Lanczos3).to_rgba8();
        assert_eq!(made.dimensions(), size);
        assert!(made.pixels().all(|p| p.0.iter().zip(wanted).all(|(a, b)| a.abs_diff(b) <= 1)), "{:?}, not {wanted:?}", made.get_pixel(0, 0));
    };
    let plain = |w, h, px| DynamicImage::from(image::RgbaImage::from_pixel(w, h, Rgba(px)));
    all(plain(300, 300, [240, 230, 220, 0]), (64, 64), [240, 230, 220, 0]);
    all(plain(300, 300, [255, 0, 255, 1]), (64, 64), [255, 0, 255, 1]);
    all(plain(1, 1, [200, 100, 50, 128]), (512, 512), [200, 100, 50, 128]);
    all(plain(1, 4000, [200, 100, 50, 128]), (160, 1), [200, 100, 50, 128]);
    all(ImageBuffer::from_pixel(300, 200, LumaA([180u8, 90])).into(), (64, 64), [180, 180, 180, 90]);
    all(ImageBuffer::from_pixel(300, 200, Rgba([51400u16, 25700, 12850, 32896])).into(), (64, 64), [200, 100, 50, 128]);
}

/// A photo as a phone writes it: the pixels as the sensor lies, 40 by 20 with a red top left corner, and the way up beside them.
fn photo_held(orientation: Option<u16>) -> Vec<u8> {
    let lying = image::RgbImage::from_fn(40, 20, |x, y| if x < 16 && y < 8 { image::Rgb([250, 20, 10]) } else { image::Rgb([10, 20, 250]) });
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 100).encode_image(&lying).unwrap();
    if let Some(way) = orientation {
        jpeg.splice(2..2, build_orientation_app1(way));
    }
    jpeg
}

/// What is shown before a photo leaves is what everyone gets: the same way up, and the size that goes with it.
#[test]
fn a_photo_held_any_way_is_previewed_as_it_will_be_seen() {
    // Where the red corner of the sensor ends up: left or right, top or bottom.
    let corners = [(1, (40, 20), (0, 0)), (2, (40, 20), (1, 0)), (3, (40, 20), (1, 1)), (4, (40, 20), (0, 1)), (5, (20, 40), (0, 0)), (6, (20, 40), (1, 0)), (7, (20, 40), (1, 1)), (8, (20, 40), (0, 1))];
    for (way, (w, h), (right, bottom)) in corners {
        let (sent, _, mime) = normalize_image_for_upload(photo_held(Some(way)), "photo.jpg".into(), "image/jpeg").unwrap();
        assert_eq!(mime, "image/jpeg");
        let (preview, told_w, told_h) = decode_thumbnail_to_render_image(&sent).unwrap();
        assert_eq!((told_w, told_h), (w, h), "the size told to the others, way {way}");
        let preview = shown(&preview);
        assert_eq!(preview.dimensions(), (w, h), "way {way}");
        let red = preview.get_pixel(right * (w - 1), bottom * (h - 1)).0;
        assert!(red[0] > 200 && red[2] < 60, "way {way}: {red:?}");
        assert!(preview == shown(&decode_bytes_to_render_image(&sent).unwrap()), "as it is seen once received, way {way}");
        let (small, whole_w, whole_h) = decode_preview_to_render_image(&sent, 10).unwrap();
        assert_eq!((shown(&small).dimensions(), (whole_w, whole_h)), ((w / 4, h / 4), (w, h)), "made smaller, way {way}");
    }
}

/// No way up, one that means nothing, a note cut short: the photo is shown as it lies, never lost.
#[test]
fn a_photo_with_no_readable_way_up_is_still_previewed() {
    let mut cut_short = photo_held(None);
    cut_short.splice(2..2, *b"\xff\xe1\x00\x0aExif\0\0MM");
    for (what, photo) in [("none", photo_held(None)), ("zero", photo_held(Some(0))), ("nine", photo_held(Some(9))), ("cut short", cut_short)] {
        let (preview, w, h) = decode_thumbnail_to_render_image(&photo).expect(what);
        assert_eq!((w, h, shown(&preview).dimensions()), (40, 20, (40, 20)), "{what}");
    }
    assert!(decode_thumbnail_to_render_image(b"not a picture").is_none());
    assert!(decode_thumbnail_to_render_image(&[]).is_none());
}
