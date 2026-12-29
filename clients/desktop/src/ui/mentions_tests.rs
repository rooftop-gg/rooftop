use super::*;

#[test]
fn channel_visitors_round_trips_for_scoped_mentions() {
    let ch: Channel = serde_json::from_str(
        r#"{"id":"v1","name":"Raid","kind":"voice","position":1,"visitors":["m1","m2"]}"#,
    )
    .unwrap();
    assert_eq!(ch.visitors.as_deref(), Some(&["m1".to_string(), "m2".to_string()][..]));
    let legacy: Channel = serde_json::from_str(
        r#"{"id":"v2","name":"Lobby","kind":"voice","position":2}"#,
    )
    .unwrap();
    assert_eq!(legacy.visitors, None);
}

#[test]
fn msg_display_name_prefers_active_persona_over_stale_member_name() {
    let mut msg = Message {
        id: 1,
        channel: "ch1".into(),
        author: "u1".into(),
        name: "OldNick".into(),
        text: "hi".into(),
        at: 0,
        files: None,
        reactions: None,
        reply: None,
        quiet: None,
        wizz: None,
        sound: None,
        heard: None,
        event: None,
        embeds: None,
        webhook: None,
        edited: None,
        nonce: None,
        persona: Some(crate::profiles::MessagePersona {
            id: Some("p1".into()),
            name: "Castella".into(),
            handle: None,
            avatar: None,
            color: None,
            style: None,
        }),
        e2ee: None,
    };
    assert_eq!(msg_display_name(&msg), "Castella");
    msg.persona = Some(crate::profiles::MessagePersona {
        id: Some("p1".into()),
        name: "   ".into(),
        handle: None,
        avatar: None,
        color: None,
        style: None,
    });
    assert_eq!(msg_display_name(&msg), "OldNick");
    msg.persona = None;
    assert_eq!(msg_display_name(&msg), "OldNick");
}

#[test]
fn mention_candidates_put_the_room_first_then_friends() {
    let p = |n: &str, on: bool| (n.to_string(), on);
    let excluded: HashSet<String> = ["moi".to_string(), "banni".to_string()].into();
    let voice = vec![p("Zoé", true), p("Moi", true)];
    let writers = vec![p("Alex", false), p("Zoé", true), p("Banni", true), p("Bob", true)];
    let friends = vec![p("Albert", true), p("Alex", true), p("Camille", false)];
    let all = rank_mention_candidates([voice.clone(), writers.clone(), friends.clone()], &excluded, "", 8);
    assert_eq!(
        all,
        vec![p("Zoé", true), p("Alex", false), p("Bob", true), p("Albert", true), p("Camille", false)]
    );
    // The typed name filters inside the groups, which keep their order.
    let al = rank_mention_candidates([voice.clone(), writers.clone(), friends.clone()], &excluded, "al", 8);
    assert_eq!(al, vec![p("Alex", false), p("Albert", true)]);
    let zo = rank_mention_candidates([voice, writers, friends], &excluded, "zo", 8);
    assert_eq!(zo, vec![p("Zoé", true)]);
    assert!(rank_mention_candidates([vec![], vec![], vec![]], &excluded, "", 8).is_empty());
    // Someone who reads the room but never wrote there is offered, after those who did.
    let readers = vec![("Nouveau1".to_string(), false)];
    let nou = rank_mention_candidates([vec![], vec![("Nounours".to_string(), true)], readers, vec![]], &excluded, "nou", 8);
    assert_eq!(nou.iter().map(|(n, _)| n.as_str()).collect::<Vec<_>>(), ["Nounours", "Nouveau1"]);
}

#[test]
fn channel_caret_parser_and_replacement() {
    assert_eq!(parse_channel_at_caret("#gen", 4), Some((0, "gen".into())));
    assert_eq!(parse_channel_at_caret("#", 1), Some((0, "".into())));
    assert_eq!(
        parse_channel_at_caret("see #gén", "see #gén".len()),
        Some((4, "gén".into()))
    );
    assert_eq!(parse_channel_at_caret("- #ann", 6), Some((2, "ann".into())));
    assert_eq!(parse_channel_at_caret("##", 2), None);
    assert_eq!(parse_channel_at_caret("##gen", 5), None);
    assert_eq!(parse_channel_at_caret("foo#bar", 7), None);
    assert_eq!(parse_channel_at_caret("# ", 2), None);
    assert_eq!(parse_channel_at_caret("go #gen now", 11), None);
    assert_eq!(parse_channel_at_caret("go #ge now", 6), Some((3, "ge".into())));
    assert_eq!(
        apply_channel_replacement("go #ge now", 3, 2, "general"),
        ("go #general now".into(), 12)
    );
    assert_eq!(
        apply_channel_replacement("#ro", 0, 2, &channel_mention_slug("Room   with  Friends")),
        ("#Room-with-Friends ".into(), 19)
    );

    let mk = |id: &str, name: &str, kind: &str| -> Channel {
        serde_json::from_str(&format!(r#"{{"id":"{id}","name":"{name}","kind":"{kind}"}}"#)).unwrap()
    };
    let long_name = "this-is-a-very-long-channel-name-beyond-forty-chars";
    let channels = vec![
        mk("c-short", "C", "text"),
        mk("alex-short", "Alex", "text"),
        mk("maki", "Maki & Nada", "voice"),
        mk("gaming", "🎮 gaming", "text"),
        mk("devops", "dev.ops", "text"),
        mk("csharp", "C#", "text"),
        mk("lounge-txt", "lounge", "text"),
        mk("lounge-vc", "Lounge", "voice"),
        mk("cafe-acc", "café", "text"),
        mk("cafe-vc", "cafe", "voice"),
        mk("gen-acc", "général", "text"),
        mk("long", long_name, "text"),
        mk("cat", "START HERE", "category"),
    ];
    // Symbols, emojis, punctuation, and >40 char names round-trip without truncating into shorter names.
    for (input, expected) in [
        ("go (#Maki-&-Nada).", vec![("(#Maki-&-Nada).", "maki", "#Maki-&-Nada")]),
        ("see #🎮-gaming!", vec![("see #🎮-gaming!", "gaming", "#🎮-gaming")]),
        ("check (#dev.ops), ok", vec![("check (#dev.ops), ok", "devops", "#dev.ops")]),
        ("ask in #C# please", vec![("ask in #C# please", "csharp", "#C#")]),
        ("try #C++-help", vec![]),
        ("try #Alex's-room", vec![]),
        ("##général heading", vec![]),
        ("foo#café inline", vec![]),
        ("#START-HERE", vec![]),
        ("join #lounge now", vec![("join #lounge now", "lounge-vc", "#lounge")]),
        ("#café and #cafe", vec![("#café and #cafe", "cafe-acc", "#café"), ("#café and #cafe", "cafe-vc", "#cafe")]),
        ("go #general", vec![("go #general", "gen-acc", "#general")]),
    ] {
        let got: Vec<(String, &str)> = find_channel_mention_spans(input, &channels)
            .into_iter()
            .map(|(r, id)| (id, &input[r]))
            .collect();
        let want: Vec<(String, &str)> = expected.into_iter().map(|(_, id, tok)| (id.to_string(), tok)).collect();
        assert_eq!(got, want, "input={input}");
    }
    let long_msg = format!("see #{long_name}!");
    assert_eq!(
        find_channel_mention_spans(&long_msg, &channels),
        vec![(4..4 + 1 + long_name.len(), "long".to_string())]
    );
}

#[test]
fn mention_caret_parser_matches_electron_shared_mentions() {
    assert_eq!(parse_mention_at_caret("@al", 3), Some((0, "al".into())));
    assert_eq!(
        parse_mention_at_caret("salut @élo", "salut @élo".len()),
        Some((6, "élo".into()))
    );
    assert_eq!(parse_mention_at_caret("salut @", 7), Some((6, "".into())));
    assert_eq!(parse_mention_at_caret("alex@gmail.com", 10), None);
    assert_eq!(parse_mention_at_caret("hello @alex world", 17), None);
    assert_eq!(
        parse_mention_at_caret("hello @al world", 9),
        Some((6, "al".into()))
    );
    // Spaced mention autocomplete keeps multi-word nicknames open across single spaces.
    assert_eq!(
        parse_spaced_mention_at_caret("yo @Jean ", 9),
        Some((3, "Jean ".into()))
    );
    assert_eq!(
        parse_spaced_mention_at_caret("yo @Jean P", 10),
        Some((3, "Jean P".into()))
    );
    assert_eq!(parse_spaced_mention_at_caret("yo @Jean  P", 11), None);
    assert_eq!(parse_spaced_mention_at_caret("yo @ foo", 8), None);
    assert_eq!(parse_spaced_mention_at_caret("mail@Jean P", 11), None);
    assert_eq!(parse_spaced_mention_at_caret("@Jean\nP", 7), None);

    let spaced_cands = rank_mention_candidates(
        [vec![("Jean Pierre".into(), true), ("Ayk".into(), true)], vec![], vec![]],
        &HashSet::new(),
        "Jean P",
        8,
    );
    assert_eq!(spaced_cands, vec![("Jean Pierre".into(), true)]);
    assert!(rank_mention_candidates(
        [vec![("Jean Pierre".into(), true), ("Ayk".into(), true)], vec![], vec![]],
        &HashSet::new(),
        "Ayk salut",
        8,
    )
    .is_empty());

    let (replaced, caret) = apply_mention_replacement("hello @al world", 6, 2, "Alex");
    assert_eq!(replaced, "hello @Alex world");
    assert_eq!(caret, 12);

    let (replaced_sp, caret_sp) = apply_mention_replacement("yo @Jean P", 3, 6, "Jean Pierre");
    assert_eq!(replaced_sp, "yo @Jean Pierre ");
    assert_eq!(caret_sp, 16);

    let (replaced2, caret2) = apply_mention_replacement("@al", 0, 2, "Alex");
    assert_eq!(replaced2, "@Alex ");
    assert_eq!(caret2, 6);

    // Inline multiline edit: tagging inside an existing bullet list line preserves lines & caret.
    let edited_multiline = "Your notes:\n- @Lu : Alpha\n- Heri : Beta";
    let caret_at_lu = "Vos addons :\n- @Lu".len();
    let at_lu = parse_mention_at_caret(edited_multiline, caret_at_lu).expect("mention after bullet");
    assert_eq!(at_lu, ("Vos addons :\n- ".len(), "Lu".into()));
    let (after_tag, next_caret) =
        apply_mention_replacement(edited_multiline, at_lu.0, at_lu.1.len(), "Ludus");
    assert_eq!(after_tag, "Your notes:\n- @Ludus : Alpha\n- Heri : Beta");
    assert_eq!(next_caret, "Vos addons :\n- @Ludus ".len());

    // Inline edit row height bucket grows cleanly for short edits and clamps for tall multiline edits
    // so editing inside a >220px message never triggers per-keystroke list remeasures.
    assert_eq!(msg_edit_height_bucket("salut"), 1);
    assert_eq!(msg_edit_height_bucket("ligne 1\nligne 2\nligne 3"), 3);
    let tall = (0..16).map(|i| format!("ligne {i}")).collect::<Vec<_>>().join("\n");
    assert_eq!(msg_edit_height_bucket(&tall), 11);
    assert_eq!(msg_edit_height_bucket(&format!("{tall}\nextra")), 11);

    // UTF-8 safety on `/topic` slash command (must never panic on multibyte chars at byte 6)
    // `/delete N`: the count, 0 when wrong, None for other words (as `shared/protocol/messages.ts` parseDeleteCommand).
    assert_eq!(parse_delete_command("/delete 5"), Some(5));
    assert_eq!(parse_delete_command("  /DELETE   12 "), Some(12));
    assert_eq!(parse_delete_command("/delete 100"), Some(100));
    assert_eq!(parse_delete_command("/delete"), Some(0));
    assert_eq!(parse_delete_command("/delete 0"), Some(0));
    assert_eq!(parse_delete_command("/delete 101"), Some(0));
    assert_eq!(parse_delete_command("/delete -3"), Some(0));
    assert_eq!(parse_delete_command("/delete 😀"), Some(0));
    assert_eq!(parse_delete_command("/deleted 5"), None);
    assert_eq!(parse_delete_command("/delete 5 now"), None);
    assert_eq!(parse_delete_command("please /delete 5"), None);
    assert_eq!(parse_topic_command("😀😀"), None);
    assert_eq!(parse_topic_command("Salut😀"), None);
    assert_eq!(parse_topic_command("Yes!🎉"), None);
    assert_eq!(parse_topic_command("/topics nope"), None);
    assert_eq!(parse_topic_command("/topic"), Some(String::new()));
    assert_eq!(parse_topic_command("/TOPIC  Raid ce soir  "), Some("Raid ce soir".into()));
    assert_eq!(parse_topic_command("/topic -"), Some(String::new()));
}

#[test]
fn accent_folded_word_boundary_mentions_match_electron() {
    assert!(text_mentions_name("Salut @Alex !", "Alex", &[]));
    assert!(text_mentions_name("yo @élodie, viens", "Elodie", &[]));
    assert!(text_mentions_name("@Elodie", "Élodie", &[]));
    assert!(text_mentions_name("yo @Jean Pierre, viens", "Jean Pierre", &[]));
    assert!(text_mentions_name("yo @Élodie Martin !", "Elodie Martin", &[]));
    assert!(!text_mentions_name("yo @Jean Pierrex", "Jean Pierre", &[]));
    assert!(!text_mentions_name("salut @Alexandre", "Alex", &[]));
    assert!(!text_mentions_name("mail@alex.gg", "alex", &[]));
    // « @Jean Pierre » is Jean Pierre's, not Jean's, when both are in the place.
    let place = vec!["Jean".to_string(), "Jean Pierre".to_string()];
    assert!(!text_mentions_name("yo @Jean Pierre, viens", "Jean", &place));
    assert!(text_mentions_name("yo @Jean Pierre, viens", "Jean Pierre", &place));
    assert!(text_mentions_name("yo @Jean, viens", "Jean", &place));
    assert!(mentions_word_eq("Élodie", "elodie"));
    assert!(!mentions_word_eq("Alexandre", "Alex"));
    // Broad mentions (@here / @ici / @everyone / @tous) and RP/alt aliases.
    assert_eq!(broad_mention_kind("here"), Some("here"));
    assert_eq!(broad_mention_kind("ICI"), Some("here"));
    assert_eq!(broad_mention_kind("everyone"), Some("everyone"));
    assert_eq!(broad_mention_kind("tous"), Some("everyone"));
    assert_eq!(broad_mention_kind("alex"), None);
    let aliases = vec!["ladyboy".to_string(), "Castella".to_string()];
    let known_with_hereford = vec!["hereford".to_string(), "ladyboy".to_string()];
    assert!(text_mentions_any("salut @Castella !", &aliases, &known_with_hereford, false));
    assert!(text_mentions_any("go @here !", &aliases, &known_with_hereford, true));
    assert!(text_mentions_any("go @tous !", &aliases, &known_with_hereford, true));
    assert!(!text_mentions_any("go @here !", &aliases, &known_with_hereford, false));
    assert!(!text_mentions_any("salut @hereford !", &aliases, &known_with_hereford, true));
}

#[test]
fn inline_edit_edge_cases_mentions_channels_emojis_and_utf8() {
    // 1. Multiline bullet list with French accents & emojis: mid-text `@` replacement preserves surrounding lines & UTF-8 bytes.
    let draft = "Salut les gars 🔥,\n\nVos modules déjà basculés :\n- @Lu : Alpha\n- @He : Beacon\n- MaT : Meter";
    let caret_lu = draft.find("@Lu").unwrap() + "@Lu".len();
    let at = parse_mention_at_caret(draft, caret_lu).expect("should parse @Lu in multiline bullet");
    assert_eq!(at.1, "Lu");
    let (after_lu, caret_after) = apply_mention_replacement(draft, at.0, at.1.len(), "Ludus");
    assert!(after_lu.contains("- @Ludus : Alpha"));
    assert!(after_lu.contains("- @He : Beacon"));
    assert_eq!(&after_lu[..caret_after], "Salut les gars 🔥,\n\nVos modules déjà basculés :\n- @Ludus ");

    // 2. Email addresses in an edited message must NEVER trigger `@mention` autocomplete.
    let email_msg = "Contactez alex@example.org pour l'accès";
    let caret_email = email_msg.find("exa").unwrap() + 3;
    assert_eq!(parse_mention_at_caret(email_msg, caret_email), None);

    // 3. `#channel` autocomplete works in the middle of a multiline edited message without eating trailing text.
    let ch_msg = "Ligne 1\nVoir #upd dans la liste\nLigne 3";
    let caret_ch = ch_msg.find("#upd").unwrap() + "#upd".len();
    let ch_at = parse_channel_at_caret(ch_msg, caret_ch).expect("should parse #upd mid-edit");
    assert_eq!(ch_at.1, "upd");
    let (after_ch, ch_caret) = apply_channel_replacement(ch_msg, ch_at.0, ch_at.1.len(), "updates");
    assert_eq!(after_ch, "Ligne 1\nVoir #updates dans la liste\nLigne 3");
    assert_eq!(&after_ch[..ch_caret], "Ligne 1\nVoir #updates ");

    // 4. `:emoji:` shortcode replacement works cleanly inside a multiline edited message with accents.
    let em_msg = "Déploiement terminé :fir sur prod\nBravo !";
    let caret_em = em_msg.find(":fir").unwrap() + ":fir".len();
    let sc = crate::emoji_shortcodes::match_shortcode_query(em_msg, caret_em)
        .expect("should match :fir mid-edit");
    let suggs = crate::emoji_shortcodes::suggest_emojis(&sc.query, &[], 5);
    let fire = suggs
        .iter()
        .find(|s| s.code() == "fire")
        .expect("fire shortcode must be suggested");
    let (after_em, em_caret) = crate::emoji_shortcodes::apply_emoji_suggestion(em_msg, &sc, fire);
    assert!(after_em.contains("Déploiement terminé 🔥 "));
    assert!(after_em.ends_with("sur prod\nBravo !"));
    assert!(after_em.is_char_boundary(em_caret));

    // 5. Height bucket for `msg_edit_input`: monotone and strictly clamped at 11 so tall edits never remeasure `gpui::list()`.
    assert_eq!(msg_edit_height_bucket(""), 1);
    assert_eq!(msg_edit_height_bucket("court"), 1);
    assert_eq!(msg_edit_height_bucket("a\nb\nc"), 3);
    assert_eq!(msg_edit_height_bucket(&"x".repeat(200)), 4);
    let tall = "ligne\n".repeat(30);
    assert_eq!(msg_edit_height_bucket(&tall), 11);
    let taller = format!("{tall}extra ligne\n");
    assert_eq!(msg_edit_height_bucket(&taller), 11);

    // 6. Dismissal lifecycle after Escape vs post-apply trailing space.
    // Escape on `@Ni` keeps dismissal while `@Ni` is untouched, then clears immediately on backspace (`@N`) or extra char (`@Nin`).
    assert!(should_keep_dismissed("hello @Ni", '@', 6, "Ni"));
    assert!(!should_keep_dismissed("hello @N", '@', 6, "Ni"));
    assert!(!should_keep_dismissed("hello @Nin", '@', 6, "Ni"));
    // Post-apply `@Ayk ` stays dismissed even if more text follows, until `@Ayk ` itself is edited.
    assert!(should_keep_dismissed("hello @Ayk ", '@', 6, "Ayk "));
    assert!(should_keep_dismissed("hello @Ayk world", '@', 6, "Ayk "));
    assert!(!should_keep_dismissed("hello @Ayk", '@', 6, "Ayk "));
    // Channel and emoji dismissal behave identically.
    assert!(should_keep_dismissed("see #lo", '#', 4, "lo"));
    assert!(!should_keep_dismissed("see #lob", '#', 4, "lo"));
    assert!(should_keep_dismissed("hot :fir", ':', 4, "fir"));
    assert!(!should_keep_dismissed("hot :fi", ':', 4, "fir"));
}
