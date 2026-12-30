use super::*;

fn cue(member: &str, expires: std::time::Instant) -> crate::ui::ActiveSoundCue {
    crate::ui::ActiveSoundCue {
        member_id: member.to_string(),
        sender_name: member.to_string(),
        emoji: "📯".to_string(),
        label: "Klaxon".to_string(),
        expires,
    }
}

#[test]
fn a_room_read_from_outside_its_voice_has_one_left_card() {
    // Read without voice (Watch Together or Radio playing or not): the reading card only, never the stage too.
    assert_eq!(room_left_panes(false, true, false), LeftPanes { stage: false, peek: true });
    // In the room's voice: the stage only.
    assert_eq!(room_left_panes(false, false, true), LeftPanes { stage: true, peek: false });
    assert_eq!(room_left_panes(false, false, false), LeftPanes { stage: true, peek: false });
    // A conversation: its call's stage while one is in it, never the reading card.
    assert_eq!(room_left_panes(true, false, true), LeftPanes { stage: true, peek: false });
    assert_eq!(room_left_panes(true, false, false), LeftPanes { stage: false, peek: false });
    assert_eq!(room_left_panes(true, true, false), LeftPanes { stage: false, peek: false });
    for is_dm in [false, true] {
        for read_only in [false, true] {
            for in_call in [false, true] {
                let p = room_left_panes(is_dm, read_only, in_call);
                assert!(!(p.stage && p.peek), "two panes left of the text: {is_dm} {read_only} {in_call}");
            }
        }
    }
}

#[test]
fn sounds_float_only_for_players_without_a_seat() {
    let now = std::time::Instant::now();
    let later = now + std::time::Duration::from_millis(3800);
    let seated = cue("ana", later);
    let unseated = cue("bob", later);
    let older_from_ana = cue("ana", now);
    let playing = vec![&seated, &unseated, &older_from_ana];
    let floating = unseated_sound_cues(playing, &[&seated]);
    let who: Vec<_> = floating.iter().map(|c| (c.member_id.as_str(), c.expires)).collect();
    assert_eq!(who, vec![("bob", later), ("ana", now)]);
    assert!(unseated_sound_cues(vec![&seated], &[&seated]).is_empty());
}

#[test]
fn a_new_sound_from_the_same_person_restarts_its_bubble() {
    let now = std::time::Instant::now();
    let first = cue("ana", now);
    let again = cue("ana", now + std::time::Duration::from_millis(500));
    assert_ne!(sound_cue_key(&first), sound_cue_key(&again));
    assert_eq!(sound_cue_key(&first), sound_cue_key(&first.clone()));
}

#[test]
fn detects_embed_providers_and_url_suppression() {
    assert_eq!(
        detect_embed_provider("https://youtu.be/dQw4w9WgXcQ"),
        EmbedProvider::YouTube
    );
    assert_eq!(
        detect_embed_provider("https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT"),
        EmbedProvider::Spotify
    );
    assert_eq!(
        detect_embed_provider("https://www.twitch.tv/rooftop"),
        EmbedProvider::Twitch
    );
    assert_eq!(
        detect_embed_provider("https://x.com/rooftopgg/status/123"),
        EmbedProvider::X
    );
    assert_eq!(
        detect_embed_provider("https://www.tiktok.com/@zachking/video/6768504823336815877"),
        EmbedProvider::TikTok
    );
    assert_eq!(
        detect_embed_provider("https://vm.tiktok.com/ZM8123456/"),
        EmbedProvider::TikTok
    );
    assert_eq!(
        detect_embed_provider("https://github.com/Solar-Beam-Studio/rooftop"),
        EmbedProvider::GitHub
    );
    assert_eq!(
        extract_preview_url("Regarde <https://youtu.be/abc> sans apercu"),
        None
    );
    assert_eq!(
        extract_preview_url("Check https://youtu.be/abc."),
        Some("https://youtu.be/abc".to_string())
    );
    assert_eq!(
        extract_preview_url("Mira (https://www.youtube.com/watch?v=dQw4w9WgXcQ)!"),
        Some("https://www.youtube.com/watch?v=dQw4w9WgXcQ".to_string())
    );
    assert_eq!(
        extract_preview_url("Mira www.x.com/rooftop_gg/status/42"),
        Some("https://www.x.com/rooftop_gg/status/42".to_string())
    );
    assert_eq!(
        youtube_thumb_url("https://youtu.be/dQw4w9WgXcQ?si=abc"),
        Some("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg".to_string())
    );
    assert_eq!(
        youtube_thumb_url("https://www.youtube.com/shorts/abcdefghijk"),
        Some("https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg".to_string())
    );
    assert_eq!(
        extract_x_handle("https://mobile.x.com/rooftop_gg/status/12345"),
        Some("@rooftop_gg".to_string())
    );
}

#[test]
fn a_link_pasted_as_markdown_previews_like_the_bare_link() {
    let yt = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    let wiki = "https://en.wikipedia.org/wiki/Warcraft_(film)";
    for text in [
        format!("[Ma vidéo]({yt})"),
        format!("[{yt}]({yt})"),
        format!("[vidéo]({yt})!"),
        format!("**[Ma vidéo]({yt})**"),
        format!("[a]({yt}),[b](https://b.com)"),
    ] {
        assert_eq!(extract_preview_url(&text).as_deref(), Some(yt), "{text}");
    }
    for text in [wiki.to_string(), format!("({wiki})."), format!("[film]({wiki})"), format!("[{wiki}]({wiki})")] {
        assert_eq!(extract_preview_url(&text).as_deref(), Some(wiki), "{text}");
    }
    for text in [format!("<{yt}>"), format!("[t](<{yt}>)"), format!("[{yt}](<{yt}>)")] {
        assert_eq!(extract_preview_url(&text), None, "{text}");
    }

    // Each of the two links opens on its own.
    let t = ThemeTokens::for_palette(crate::theme::PaletteId::Obsidian);
    let text = format!("[{yt}]({wiki}) @Ayk");
    let (_, links) = parse_rich_highlights(&text, "Ayk", &["Ayk".to_string()], t);
    assert_eq!(links.iter().map(|(_, href)| href.as_str()).collect::<Vec<_>>(), [yt, wiki, "rooftop-mention:Ayk"]);
}

#[test]
fn signs_and_mentions_layer_over_each_other() {
    let bold = HighlightStyle { font_weight: Some(FontWeight::BOLD), ..Default::default() };
    let red = HighlightStyle { color: Some(gpui::rgb_to_hsla(rgb(0xFF0000))), ..Default::default() };
    // « **salut @Ana** » shown as « salut @Ana »: the tag is bold and red, « salut » only bold.
    let out = layer_highlights(vec![(6..10, red)], vec![(0..10, bold)]);
    assert_eq!(out.len(), 2);
    assert_eq!(out[0].0, 0..6);
    assert_eq!(out[0].1.font_weight, Some(FontWeight::BOLD));
    assert_eq!(out[1].0, 6..10);
    assert_eq!(out[1].1.font_weight, Some(FontWeight::BOLD));
    assert_eq!(out[1].1.color, red.color);
}

#[test]
fn parse_rich_highlights_handles_spaced_mentions_accents_and_urls() {
    let t = ThemeTokens::for_palette(crate::theme::PaletteId::Obsidian);
    let known = vec![
        "AykAuPaicCitron".to_string(),
        "Elodie Martin".to_string(),
        "Jean Pierre".to_string(),
        "Jean".to_string(),
        "Ayk".to_string(),
    ];

    // Multi-word mention highlights the entire nickname with interactive pill backgrounds.
    let txt = "Salut @Jean Pierre, on se retrouve ? (@AykAuPaicCitron)";
    let (hl, links) = parse_rich_highlights(txt, "Jean Pierre", &known, t);
    assert_eq!(links.len(), 2);
    assert_eq!(links[0].1, "rooftop-mention:Jean Pierre");
    assert_eq!(links[1].1, "rooftop-mention:AykAuPaicCitron");
    assert_eq!(hl.len(), 2);
    assert_eq!(&txt[hl[0].0.clone()], "@Jean Pierre");
    assert_eq!(hl[0].1.color, Some(gpui::rgb_to_hsla(rgb(0xFDE68A))));
    assert_eq!(hl[0].1.background_color, Some(gpui::rgb_to_hsla(rgba(0xF59E0B3D))));
    assert_eq!(&txt[hl[1].0.clone()], "@AykAuPaicCitron");
    assert_eq!(hl[1].1.color, Some(gpui::rgb_to_hsla(rgb(0xC7BFFF))));
    assert_eq!(hl[1].1.background_color, Some(gpui::rgb_to_hsla(rgba(0x6554FA38))));

    // Accent-folded multi-word mention preserves exact UTF-8 byte boundaries.
    let accented = "yo @Élodie Martin !";
    let (hl2, _) = parse_rich_highlights(accented, "Elodie Martin", &known, t);
    assert_eq!(hl2.len(), 1);
    assert_eq!(&accented[hl2[0].0.clone()], "@Élodie Martin");
    assert_eq!(hl2[0].1.color, Some(gpui::rgb_to_hsla(rgb(0xFDE68A))));
    assert_eq!(hl2[0].1.background_color, Some(gpui::rgb_to_hsla(rgba(0xF59E0B3D))));

    // Broad tags (@here / @everyone) get warm gold pill without member-click link.
    let broad = "go @here et @tous !";
    let (hl_b, links_b) = parse_rich_highlights(broad, "Jean Pierre", &known, t);
    assert!(links_b.is_empty());
    assert_eq!(hl_b.len(), 2);
    assert_eq!(&broad[hl_b[0].0.clone()], "@here");
    assert_eq!(hl_b[0].1.background_color, Some(gpui::rgb_to_hsla(rgba(0xF59E0B3D))));
    assert_eq!(&broad[hl_b[1].0.clone()], "@tous");
    assert_eq!(hl_b[1].1.background_color, Some(gpui::rgb_to_hsla(rgba(0xF59E0B3D))));

    // Emails and @ inside URLs must not be highlighted as mentions.
    let mixed = "mail@Jean Pierre https://example.com/@Jean/post @inconnu!";
    let (hl3, links3) = parse_rich_highlights(mixed, "Jean Pierre", &known, t);
    assert_eq!(links3.len(), 2);
    assert_eq!(links3[0].1, "https://example.com/@Jean/post");
    assert_eq!(links3[1].1, "rooftop-mention:inconnu");
    assert_eq!(hl3.len(), 2);
    assert_eq!(&mixed[hl3[0].0.clone()], "https://example.com/@Jean/post");
    assert_eq!(&mixed[hl3[1].0.clone()], "@inconnu");

    // Case-insensitive HTTP(S) and bare www.<host>.<tld> URLs are linkified and normalized cleanly.
    let urls = "check www.rooftop.gg/app, HTTPS://Example.org/a) and www.invalid";
    let (_, url_links) = parse_rich_highlights(urls, "Ayk", &known, t);
    assert_eq!(url_links.len(), 2);
    assert_eq!(&urls[url_links[0].0.clone()], "www.rooftop.gg/app");
    assert_eq!(url_links[0].1, "https://www.rooftop.gg/app");
    assert_eq!(&urls[url_links[1].0.clone()], "HTTPS://Example.org/a");
    assert_eq!(url_links[1].1, "https://Example.org/a");

    // Truncated / punctuation-only URL prefixes must never panic or produce invalid links.
    let malformed = "go to www. or www.. or www.) or www.,' or www.😊 or https://. or http:// or www..a";
    let (_, bad_links) = parse_rich_highlights(malformed, "Ayk", &known, t);
    assert!(bad_links.is_empty(), "malformed URL tokens must not linkify: {bad_links:?}");
}

#[test]
fn timestamps_resolve_local_date_and_clock_across_world_timezones() {
    use chrono::{FixedOffset, NaiveDate};

    // 2026-12-10 00:25:00 UTC -> 1796862300000 ms
    let utc_ms: u64 = 1_796_862_300_000;

    // UTC+0 (London winter / Reykjavik)
    let utc = FixedOffset::east_opt(0).unwrap();
    assert_eq!(
        date_and_hhmm_in_tz(utc_ms, &utc),
        Some((NaiveDate::from_ymd_opt(2026, 12, 10).unwrap(), "00:25".to_string()))
    );

    // UTC+1 (Paris winter) & UTC+2 (Paris summer / Cairo)
    let cet = FixedOffset::east_opt(3600).unwrap();
    let cest = FixedOffset::east_opt(2 * 3600).unwrap();
    assert_eq!(
        date_and_hhmm_in_tz(utc_ms, &cet),
        Some((NaiveDate::from_ymd_opt(2026, 12, 10).unwrap(), "01:25".to_string()))
    );
    assert_eq!(
        date_and_hhmm_in_tz(utc_ms, &cest),
        Some((NaiveDate::from_ymd_opt(2026, 12, 10).unwrap(), "02:25".to_string()))
    );

    // UTC-5 (New York / Montreal): still previous calendar day (Dec 9, 19:25)!
    let est = FixedOffset::west_opt(5 * 3600).unwrap();
    assert_eq!(
        date_and_hhmm_in_tz(utc_ms, &est),
        Some((NaiveDate::from_ymd_opt(2026, 12, 9).unwrap(), "19:25".to_string()))
    );

    // UTC+9 (Tokyo / Seoul)
    let jst = FixedOffset::east_opt(9 * 3600).unwrap();
    assert_eq!(
        date_and_hhmm_in_tz(utc_ms, &jst),
        Some((NaiveDate::from_ymd_opt(2026, 12, 10).unwrap(), "09:25".to_string()))
    );

    // Non-whole-hour timezones: India (UTC+05:30) and Nepal (UTC+05:45)
    let ist = FixedOffset::east_opt(5 * 3600 + 30 * 60).unwrap();
    let npt = FixedOffset::east_opt(5 * 3600 + 45 * 60).unwrap();
    assert_eq!(
        date_and_hhmm_in_tz(utc_ms, &ist),
        Some((NaiveDate::from_ymd_opt(2026, 12, 10).unwrap(), "05:55".to_string()))
    );
    assert_eq!(
        date_and_hhmm_in_tz(utc_ms, &npt),
        Some((NaiveDate::from_ymd_opt(2026, 12, 10).unwrap(), "06:10".to_string()))
    );

    // Live OS timezone helper succeeds for valid timestamps and rejects out-of-range u64::MAX.
    assert!(local_date_and_hhmm(utc_ms).is_some());
    assert!(local_date_and_hhmm(u64::MAX).is_none());

    // When invoked with explicit TZ (e.g. TZ=Europe/Paris or TZ=America/New_York), verify
    // real chrono::Local per-timestamp DST resolution across both winter and summer epochs.
    // 2026-07-10 00:25:00 UTC -> 1783643100000 ms
    let summer_utc_ms: u64 = 1_783_643_100_000;
    if let Ok(tz) = std::env::var("TZ") {
        let expected = match tz.as_str() {
            "Europe/Paris" => Some(((2026, 12, 10, "01:25"), (2026, 7, 10, "02:25"))),
            "America/New_York" => Some(((2026, 12, 9, "19:25"), (2026, 7, 9, "20:25"))),
            "Asia/Kolkata" => Some(((2026, 12, 10, "05:55"), (2026, 7, 10, "05:55"))),
            "Asia/Tokyo" => Some(((2026, 12, 10, "09:25"), (2026, 7, 10, "09:25"))),
            "Pacific/Auckland" => Some(((2026, 12, 10, "13:25"), (2026, 7, 10, "12:25"))),
            _ => None,
        };
        if let Some(((wy, wm, wd, wh), (sy, sm, sd, sh))) = expected {
            assert_eq!(
                local_date_and_hhmm(utc_ms),
                Some((NaiveDate::from_ymd_opt(wy, wm, wd).unwrap(), wh.to_string())),
                "winter mismatch for TZ={tz}"
            );
            assert_eq!(
                local_date_and_hhmm(summer_utc_ms),
                Some((NaiveDate::from_ymd_opt(sy, sm, sd).unwrap(), sh.to_string())),
                "summer mismatch for TZ={tz}"
            );
        }
    }

    // Day dividers handle Today / Yesterday across a year boundary (Jan 1 -> Dec 31).
    let w_fr = Words::new(crate::i18n::Lang::Fr);
    let w_en = Words::new(crate::i18n::Lang::En);
    let jan1 = NaiveDate::from_ymd_opt(2027, 1, 1).unwrap();
    let dec31 = NaiveDate::from_ymd_opt(2026, 12, 31).unwrap();
    let dec10 = NaiveDate::from_ymd_opt(2026, 12, 10).unwrap();
    assert_eq!(format_day_divider_for(jan1, jan1, w_fr), "Aujourd'hui");
    assert_eq!(format_day_divider_for(dec31, jan1, w_fr), "Hier");
    assert_eq!(format_day_divider_for(dec31, jan1, w_en), "Yesterday");
    assert_eq!(format_day_divider_for(dec10, jan1, w_fr), "10 déc. 2026");
    assert_eq!(format_day_divider_for(dec10, jan1, w_en), "10 Dec 2026");
}

#[test]
fn clamp_room_chat_width_respects_min_chat_and_stage_bounds() {
    // Default 34% on a 1200px viewport stays within [340, 460].
    assert_eq!(clamp_room_chat_width(1200.0, 376.0, None), 408.0);
    // Saved width below minimum clamps up to 280px.
    assert_eq!(clamp_room_chat_width(1200.0, 376.0, Some(120.0)), 280.0);
    // Saved width never starves the vocal stage below stage_min_w + 36px padding.
    assert_eq!(clamp_room_chat_width(800.0, 376.0, Some(700.0)), 388.0);
    // Wide viewport caps chat at 760px.
    assert_eq!(clamp_room_chat_width(1800.0, 376.0, Some(900.0)), 760.0);
}

#[test]
fn inline_audio_attachment_helpers_cover_all_sound_formats() {
    for (mime, name, expected_badge) in [
        ("audio/mpeg", Some("leave-ab7da470.mp3"), "MP3"),
        ("audio/wav", Some("kick.wav"), "WAV"),
        ("audio/ogg", Some("voice.ogg"), "OGG"),
        ("audio/ogg", Some("voice.opus"), "OPUS"),
        ("audio/webm", Some("note.weba"), "WEBA"),
        ("audio/mp4", Some("song.m4a"), "M4A"),
        ("audio/aac", Some("clip.aac"), "AAC"),
        ("audio/flac", Some("master.flac"), "FLAC"),
        ("audio/aiff", Some("synth.aiff"), "AIFF"),
        ("application/octet-stream", Some("legacy.mp3"), "MP3"),
        ("application/ogg", None, "OGG"),
    ] {
        assert!(
            is_playable_audio_attachment(mime, name),
            "expected playable audio for mime={mime} name={name:?}"
        );
        assert_eq!(audio_format_badge(mime, name), expected_badge);
    }
    assert!(!is_playable_audio_attachment("video/mp4", Some("clip.mp4")));
    assert!(!is_playable_audio_attachment("image/png", Some("shot.png")));
    assert!(!is_playable_audio_attachment("application/pdf", Some("doc.pdf")));
    assert_eq!(format_clip_clock(0), "0:00");
    assert_eq!(format_clip_clock(4_200), "0:04");
    assert_eq!(format_clip_clock(125_000), "2:05");
    assert_eq!(format_clip_clock(3_661_000), "1:01:01");
}

#[test]
fn soft_wrap_long_tokens_wraps_long_urls_and_roundtrips_every_offset() {
    assert!(soft_wrap_long_tokens("Salut ça va ?").is_none());
    // Must NEVER split multi-codepoint emoji ZWJ sequences or non-ASCII scripts (Thai).
    assert!(soft_wrap_long_tokens("👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦").is_none());
    assert!(soft_wrap_long_tokens("สวัสดีครับผมกำลังทดสอบข้อความภาษาไทยที่ยาวมาก").is_none());

    // Pre-existing user ZWS before a long URL must NOT shift offsets after it!
    let long_url = "Regarde\u{200B} https://www.amazon.fr/s?k=b0h8t38386%7Cb0hgg7gkdj%7Cb0hgg4kwkd%7Cb0hgg5mts5%7Cb0hgg3xxsx%7Cb0h8tf4b9n ici";
    let (wrapped, map, breaks) =
        soft_wrap_long_tokens(long_url).expect("long URL must get soft-wrap opportunities");
    assert!(!breaks.is_empty());
    for (p_idx, _) in long_url.char_indices() {
        let d_idx = map[p_idx];
        assert!(wrapped.is_char_boundary(d_idx));
        assert_eq!(
            display_to_plain_offset(Some(&breaks), 0, d_idx, long_url.len()),
            p_idx
        );
    }
    assert_eq!(
        display_to_plain_offset(Some(&breaks), 0, wrapped.len(), long_url.len()),
        long_url.len()
    );
    // Framed mIRC prefix bytes shift cleanly too.
    let prefix = "✦ ";
    for (p_idx, _) in long_url.char_indices() {
        let d_idx = prefix.len() + map[p_idx];
        assert_eq!(
            display_to_plain_offset(Some(&breaks), prefix.len(), d_idx, long_url.len()),
            p_idx
        );
    }
}

#[test]
fn every_piece_of_a_message_drawn_in_pieces_maps_each_of_its_words_into_the_whole_text() {
    let text = "# Titre\nUn paragraphe **gras**.\n- point un\n  - sous-point\n1. premier\n> abc\n> def\nentre\n> abc\n> def\n```\nlet x = 1;\n```\n-# petit texte\nfin";
    let blocks = crate::format::format(text);
    let (whole, _, pieces) = crate::format::shown_pieces(&blocks);
    assert_eq!(whole, crate::format::shown(&blocks).0);
    assert_eq!(pieces.len(), blocks.len());
    let mut seen = Vec::new();
    for (block, places) in blocks.iter().zip(&pieces) {
        let words: Vec<String> = match block {
            crate::format::Block::List { items, .. } => {
                items.iter().map(|it| crate::format::shown_inline(&it.children).0).collect()
            }
            crate::format::Block::Para(n) | crate::format::Block::Subtext(n) | crate::format::Block::Quote(n) => {
                vec![crate::format::shown_inline(n).0]
            }
            crate::format::Block::Heading { children, .. } => vec![crate::format::shown_inline(children).0],
            crate::format::Block::CodeBlock { text, .. } => vec![text.clone()],
        };
        assert_eq!(words.len(), places.len(), "{block:?}");
        for (w, piece) in words.iter().zip(places) {
            // Every character of the piece is the same character of the whole text, and back again.
            for (i, ch) in w.char_indices() {
                let at = crate::format::piece_to_shown(piece, i);
                assert_eq!(whole[at..].chars().next(), Some(ch), "{w:?} at {i} in {whole:?}");
                assert_eq!(crate::format::shown_to_piece(piece, w.len(), at), i, "{w:?} at {i}");
            }
            seen.push(crate::format::piece_to_shown(piece, 0));
        }
    }
    // Two pieces with the same words (the two quotes) have their own places.
    let mut unique = seen.clone();
    unique.dedup();
    assert_eq!(unique, seen, "{seen:?}");
}
