use super::*;
use crate::protocol::FileRef;

#[test]
fn dm_info_panel_auto_opens_only_on_wide_viewports_and_respects_user_choice() {
    assert!(!dm_info_panel_effective_open(None, 1280.0));
    assert!(!dm_info_panel_effective_open(None, 1599.0));
    assert!(dm_info_panel_effective_open(None, 1600.0));
    assert!(dm_info_panel_effective_open(None, 2560.0));
    assert!(dm_info_panel_effective_open(Some(true), 420.0));
    assert!(!dm_info_panel_effective_open(Some(false), 2560.0));
}

#[test]
fn collapse_long_message_only_folds_genuinely_long_text_safely() {
    assert!(collapse_long_message("").is_none());
    assert!(collapse_long_message("Salut, tu es chaud ce soir ?").is_none());
    let short_multi = (1..=12).map(|i| format!("Ligne {i}")).collect::<Vec<_>>().join("\n");
    assert!(collapse_long_message(&short_multi).is_none());

    let long_multi = (1..=22)
        .map(|i| format!("Point {i} : vérification complète avec accents éàù et détails"))
        .collect::<Vec<_>>()
        .join("\n");
    let (preview, total_lines) = collapse_long_message(&long_multi).expect("should collapse");
    assert!(total_lines >= 22);
    assert!(preview.len() < long_multi.len());
    assert!(preview.contains("Point 1"));
    assert!(!preview.contains("Point 22"));

    let long_para = "🔥 Résumé détaillé de la session avec des caractères accentués ".repeat(20);
    let (p2, lines2) = collapse_long_message(&long_para).expect("single long paragraph folds");
    assert!(lines2 > LONG_MSG_FOLD_LINES);
    assert!(p2.len() < long_para.len());
}

#[test]
fn expanded_long_msgs_scopes_dm_vs_room_and_bounds_size() {
    let mut set = std::collections::HashSet::new();
    toggle_expanded_long_msg(&mut set, true, 42, false);
    assert!(set.contains(&(true, 42)));
    assert!(!set.contains(&(false, 42)));
    for i in 0..300u64 {
        toggle_expanded_long_msg(&mut set, false, i, false);
    }
    assert!(set.len() <= EXPANDED_LONG_MSGS_CAP);
}

#[test]
fn collect_dm_shared_items_omits_empty_dedupes_links_and_orders_newest_first() {
    let empty = collect_dm_shared_items(&[], "https://rooftop.gg", |id| format!("https://home/{id}"));
    assert!(empty.images.is_empty());
    assert!(empty.files.is_empty());
    assert!(empty.links.is_empty());

    let mk_note = |id: u64, text: &str, files: Option<Vec<FileRef>>| crate::home::DirectNote {
        id,
        from: "u1".into(),
        name: "Ludus".into(),
        text: text.into(),
        at: id * 1000,
        files,
        reactions: None,
        reply: None,
        wizz: None,
        call: None,
        call_duration_sec: None,
        call_missed: None,
        system: None,
        pin: None,
        sound: None,
        heard: None,
        edited: None,
        nonce: None,
        persona: None,
        pinned: None,
        e2ee: None,
    };
    let notes = vec![
        mk_note(1, "Check https://docs.example.com/th/ et https://guild.example.org", None),
        mk_note(
            2,
            "Voici la capture",
            Some(vec![
                FileRef {
                    id: "img1".into(),
                    mime: "image/png".into(),
                    width: 800,
                    height: 600,
                    name: Some("screen.png".into()),
                    size: Some(120_000),
                    spoiler: None,
                    alt: None,
                    poster: None,
                    encrypted: None,
                },
                FileRef {
                    id: "doc1".into(),
                    mime: "application/pdf".into(),
                    width: 0,
                    height: 0,
                    name: Some("plan.pdf".into()),
                    size: Some(45_000),
                    spoiler: None,
                    alt: None,
                    poster: None,
                    encrypted: None,
                },
            ]),
        ),
        mk_note(3, "Encore https://docs.example.com/th/ et https://github.com/example", None),
    ];
    let shared = collect_dm_shared_items(&notes, "https://rooftop.gg", |id| format!("https://home/{id}"));
    assert_eq!(shared.images.len(), 1);
    assert_eq!(shared.images[0].id, "img1");
    assert_eq!(shared.files.len(), 1);
    assert_eq!(shared.files[0].name, "plan.pdf");
    assert_eq!(shared.links.len(), 3);
    assert_eq!(shared.links[0].host, "docs.example.com");
    assert_eq!(shared.links[1].host, "github.com");
    assert_eq!(shared.links[2].host, "guild.example.org");
    assert!(shared.links.iter().all(|l| !l.encrypted));

    // Read encrypted: links named by their site only, and no picture taken from a link.
    let mut secret = mk_note(4, "https://exemple.fr/secret.gif", None);
    secret.e2ee = serde_json::from_value(serde_json::json!({
        "v": 1, "suite": "x", "epoch": 1, "sender_device": "d", "iv_b64": "", "ct_b64": "", "sig_b64": ""
    }))
    .expect("an envelope");
    let shared = collect_dm_shared_items(&[secret], "https://rooftop.gg", |id| format!("https://home/{id}"));
    assert!(shared.images.is_empty());
    assert_eq!((shared.links[0].host.as_str(), shared.links[0].encrypted), ("exemple.fr", true));
}

#[test]
fn dm_bubble_max_width_scales_cleanly_for_compact_and_wide() {
    assert!((compute_dm_bubble_max_width(340.0) - 213.72).abs() < 1.0);
    assert_eq!(compute_dm_bubble_max_width(240.0), 180.0);
    assert_eq!(compute_dm_bubble_max_width(1400.0), 560.0);
}
