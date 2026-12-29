use super::{
    fit_gif_box_size, parse_gif_url_dims, resolve_reply_image_id, resolve_reply_text,
    room_row_mark, split_reply_mentions, ReplySnipPart,
};
use crate::protocol::{FileRef, ReplyRef};
use crate::ui::room::{line_cards, line_gif, UnifiedMsg};

fn sample_unified_msg(id: u64, files: Vec<FileRef>) -> UnifiedMsg {
    UnifiedMsg {
        id,
        author_id: "u1".into(),
        author_name: "Ayk".into(),
        author_color: gpui::rgb(0xFFFFFF),
        avatar: crate::assets::ResolvedAvatar::Empty,
        is_official: false,
        is_rooftop_team: false,
        is_bot: false,
        text: String::new(),
        at: 0,
        is_mine: false,
        wizz: false,
        call_event: false,
        call_duration_sec: None,
        call_missed: false,
        sound: None,
        system_event: None,
        reply: None,
        quiet: false,
        files,
        reactions: vec![],
        embeds: vec![],
        webhook: None,
        edited: false,
        edited_at: 0,
        persona: None,
        encrypted: false,
        e2ee_unreadable: None,
    }
}

fn sample_file(id: &str, mime: &str, spoiler: Option<bool>) -> FileRef {
    FileRef {
        id: id.into(),
        name: Some("pic.png".into()),
        mime: mime.into(),
        size: Some(1024),
        width: 800,
        height: 600,
        poster: None,
        spoiler,
        alt: None,
        encrypted: None,
    }
}

#[test]
fn resolve_reply_text_uses_decrypted_original_when_server_sent_lock_placeholder() {
    let mut orig = sample_unified_msg(42, vec![]);
    orig.text = "c ce qui m'inquiète aussi".into();
    let thread = vec![orig];

    let r_lock = ReplyRef {
        id: 42,
        author: "u1".into(),
        name: "Capponuts".into(),
        text: "🔒".into(),
        image: None,
        gone: None,
    };
    assert_eq!(resolve_reply_text(&r_lock, &thread), "c ce qui m'inquiète aussi");

    let r_plain = ReplyRef {
        id: 42,
        author: "u1".into(),
        name: "Capponuts".into(),
        text: "texte serveur".into(),
        image: None,
        gone: None,
    };
    assert_eq!(resolve_reply_text(&r_plain, &thread), "texte serveur");
}

#[test]
fn resolve_reply_image_id_prefers_server_field_and_skips_spoilers() {
    let r_direct = ReplyRef {
        id: 10,
        author: "u1".into(),
        name: "Ayk".into(),
        text: "Image".into(),
        image: Some("img-srv".into()),
        gone: None,
    };
    assert_eq!(resolve_reply_image_id(&r_direct, &[]), Some("img-srv"));

    let r_fallback = ReplyRef {
        id: 20,
        author: "u1".into(),
        name: "Ayk".into(),
        text: "Image".into(),
        image: None,
        gone: None,
    };
    let thread = vec![sample_unified_msg(
        20,
        vec![
            sample_file("f-pdf", "application/pdf", None),
            sample_file("f-sp", "image/png", Some(true)),
            sample_file("f-ok", "image/webp", None),
        ],
    )];
    assert_eq!(resolve_reply_image_id(&r_fallback, &thread), Some("f-ok"));

    let only_spoiler = vec![sample_unified_msg(
        20,
        vec![sample_file("f-sp", "image/png", Some(true))],
    )];
    assert_eq!(resolve_reply_image_id(&r_fallback, &only_spoiler), None);
}

#[test]
fn split_reply_mentions_preserves_clickable_user_mentions_and_broad_mentions() {
    let known = vec!["Heri".to_string(), "Jean Pierre".to_string()];
    let mine = vec!["Ayk".to_string()];
    assert_eq!(
        split_reply_mentions("@Heri", &mine, &known),
        vec![ReplySnipPart::Mention {
            raw: "@Heri".into(),
            target: "Heri".into(),
            is_me: false,
            is_broad: false,
        }]
    );
    assert_eq!(
        split_reply_mentions("cc @Jean Pierre et @Ayk !", &mine, &known),
        vec![
            ReplySnipPart::Plain("cc ".into()),
            ReplySnipPart::Mention {
                raw: "@Jean Pierre".into(),
                target: "Jean Pierre".into(),
                is_me: false,
                is_broad: false,
            },
            ReplySnipPart::Plain(" et ".into()),
            ReplySnipPart::Mention {
                raw: "@Ayk".into(),
                target: "Ayk".into(),
                is_me: true,
                is_broad: false,
            },
            ReplySnipPart::Plain(" !".into()),
        ]
    );
    assert_eq!(
        split_reply_mentions("ping @everyone", &mine, &known),
        vec![
            ReplySnipPart::Plain("ping ".into()),
            ReplySnipPart::Mention {
                raw: "@everyone".into(),
                target: "everyone".into(),
                is_me: true,
                is_broad: true,
            },
        ]
    );
    // Unknown @tokens stay plain text (matching Web `tagsIn` parity).
    assert_eq!(
        split_reply_mentions("salut @inconnu !", &mine, &known),
        vec![ReplySnipPart::Plain("salut @inconnu !".into())]
    );
}

// A writing style or a grouped line must never draw a coloured frame with a thick bar.
// Only a line that pings me is marked, with a faint tint and a 2 px bar; any other line is plain.
#[test]
fn only_a_line_that_pings_me_gets_a_faint_tint_and_a_thin_bar() {
    assert_eq!(room_row_mark(false, false), None);
    assert_eq!(room_row_mark(false, true), None);
    for light in [false, true] {
        let mk = room_row_mark(true, light).expect("a line that pings me is marked");
        assert_eq!(mk.bar_w, 2., "thin bar, not a thick one");
        assert!(mk.bg & 0xFF <= 0x12, "faint tint: alpha {:#x}", mk.bg & 0xFF);
        assert!(mk.hover_bg & 0xFF <= 0x20, "faint hover: alpha {:#x}", mk.hover_bg & 0xFF);
    }
}

#[test]
fn gif_box_size_preserves_aspect_ratio_without_vertical_gaps() {
    // Landscape 16:9 GIF must clamp height proportionally instead of filling a 300x240 box.
    assert_eq!(fit_gif_box_size(498.0, 278.0, 300.0, 240.0), (300.0, 167.0));
    // Portrait 9:16 GIF clamps to max height and shrinks width proportionally.
    assert_eq!(fit_gif_box_size(281.0, 498.0, 300.0, 240.0), (135.0, 240.0));
    // Small GIFs stay at native size without upscaling.
    assert_eq!(fit_gif_box_size(180.0, 120.0, 300.0, 240.0), (180.0, 120.0));
    // URL fragment dimensions parse cleanly.
    assert_eq!(
        parse_gif_url_dims("https://static.klipy.com/ii/abc/clip.webp#281x498"),
        Some((281.0, 498.0))
    );
    assert_eq!(parse_gif_url_dims("https://static.klipy.com/ii/abc/clip.webp"), None);
}

/// An encrypted line gets no card, whatever it holds: only its words, its links in them. A GIF of the picker still shows.
#[test]
fn an_encrypted_line_gets_no_card_and_keeps_its_links_in_its_words() {
    let front = "https://rooftop.gg";
    let text = "viens https://rooftop.gg/i/chez-nous#cle et https://youtu.be/dQw4w9WgXcQ";
    let clear = line_cards(text, false, front);
    assert_eq!((clear.invites.len(), clear.preview.as_deref()), (1, Some("https://youtu.be/dQw4w9WgXcQ")));
    let secret = line_cards(text, true, front);
    assert_eq!((secret.text.as_str(), secret.invites.len(), secret.preview), (text, 0, None));

    for picked in ["https://static.klipy.com/ii/abc/clip.webp", "https://static2.klipy.com/a.gif#1x2"] {
        assert!(line_gif(picked, true).is_some());
    }
    for link in ["https://exemple.fr/chat.gif", "https://klipy.com.exemple.fr/a.gif", "https://static.klipy.com.exemple.fr/a.gif"] {
        assert!(line_gif(link, false).is_some());
        assert_eq!(line_gif(link, true), None);
    }
}
