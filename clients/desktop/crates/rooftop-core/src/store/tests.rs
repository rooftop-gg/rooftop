use super::*;

#[test]
fn card_colour_old_names_come_back_as_their_code() {
    for (name, code) in [("violet", 0x5643F0), ("ruby", 0xC72844), ("gold", 0xC9A227), ("obsidian", 0x24242E), ("sunset", 0xE85D3F)] {
        let old: AppStateStore = serde_json::from_str(&format!(r#"{{"banner":"{name}","mic_muted":true}}"#)).unwrap();
        assert_eq!(old.banner, BannerAmbiance(code), "{name}");
        assert!(old.mic_muted);
    }
    for odd in [r#""nope""#, r##""#12345""##, "42", "null"] {
        let kept: AppStateStore = serde_json::from_str(&format!(r#"{{"banner":{odd},"mic_muted":true}}"#)).unwrap();
        assert_eq!(kept.banner, BannerAmbiance::default(), "{odd}");
        assert!(kept.mic_muted, "the rest of the settings survive {odd}");
    }
    let mut picked = AppStateStore::default();
    picked.banner = BannerAmbiance(0x1f6b4a);
    let json = serde_json::to_string(&picked).unwrap();
    assert!(json.contains(r##""banner":"#1F6B4A""##));
    let back: AppStateStore = serde_json::from_str(&json).unwrap();
    assert_eq!(back.banner, BannerAmbiance(0x1F6B4A));
    let lower: AppStateStore = serde_json::from_str(r##"{"banner":"#1f6b4a"}"##).unwrap();
    assert_eq!(lower.banner, BannerAmbiance(0x1F6B4A));
}

#[test]
fn the_hub_s_spaces_open_and_other_servers_stay_refused() {
    let hub = "https://hub.rooftop.gg";
    assert!(is_hub_space("https://hub.rooftop.gg/", hub));
    assert!(is_hub_space("https://squad.rooftop.gg", hub));
    assert!(is_hub_space("https://Raid-du-jeudi.rooftop.gg/", hub));
    assert!(is_hub_space("https://central-legend.ap.rooftop.gg", hub));
    assert!(!is_hub_space("https://new.rooftop.gg", hub));
    assert!(!is_hub_space("https://new.ap.rooftop.gg", hub));
    assert!(!is_hub_space("https://a.b.c.rooftop.gg", hub));
    assert!(!is_hub_space("https://rooftop.gg", hub));
    assert!(!is_hub_space("http://squad.rooftop.gg", hub));
    assert!(!is_hub_space("https://squad.rooftop.gg:8443", hub));
    assert!(!is_hub_space("https://squad.example.com", hub));
    assert!(!is_hub_space("https://evilrooftop.gg", hub));
    assert!(is_hub_space("http://raid.localhost:8080", "http://hub.localhost:8080"));
    // A hub right under a top-level domain has no spaces around it.
    assert!(!is_hub_space("https://other.gg", "https://rooftop.gg"));
}

#[test]
fn a_space_s_address_and_its_name_go_both_ways() {
    let front = "https://new.rooftop.gg";
    assert_eq!(space_base(front, "squad").as_deref(), Some("https://squad.rooftop.gg"));
    assert_eq!(space_base("http://new.localhost:8080", "raid").as_deref(), Some("http://raid.localhost:8080"));
    assert_eq!(space_base(front, "a/b"), None);
    assert_eq!(space_slug(front, "https://squad.rooftop.gg/").as_deref(), Some("squad"));
    assert_eq!(space_slug(front, "https://hub.rooftop.gg").as_deref(), Some("hub"));
    assert_eq!(space_slug(front, "https://new.rooftop.gg"), None);
    assert_eq!(space_slug(front, "https://squad.example.com"), None);
}

#[test]
fn a_space_is_called_by_its_address_until_its_card_says_more() {
    assert_eq!(space_label("https://squad.rooftop.gg"), "squad");
    assert_eq!(space_label("https://raid.rooftop.gg/"), "raid");
    assert_eq!(space_label("http://localhost:8080"), "localhost");
}

#[test]
fn resume_state_validates_ttl_and_account_match() {
    let now = 1_700_000_000_000u64;
    let state = ResumeState {
        at_ms: now - 15_000,
        account: Some("Ayk".into()),
        kind: "room_voice".into(),
        server_url: Some("https://hub.rooftop.gg".into()),
        room_id: Some("wow".into()),
        dm_with: None,
        voice_room_id: Some("wow".into()),
        voice_dm_with: None,
        muted: false,
        deafened: false,
        muted_before_deafen: false,
        cam_on: true,
        watching_streams: vec!["peer-1".into()],
        stream_focus_peer: Some("peer-1".into()),
        stream_focus_mode: Some("big".into()),
        settings_tab: None,
        draft: Some("salut".into()),
        draft_key: Some("room:wow".into()),
        drafts: HashMap::from([
            ("room:general".into(), "coucou".into()),
            ("dm:alice".into(), "tu viens ?".into()),
        ]),
    };
    assert!(state.is_valid_for(now, Some("ayk")));
    assert!(state.is_valid_for(now, None));
    assert!(!state.is_valid_for(now, Some("Heri")));
    assert!(!state.is_valid_for(now + RESUME_TTL_MS + 1, Some("ayk")));
    let mut stale_future = state.clone();
    stale_future.at_ms = now + 120_000;
    assert!(!stale_future.is_valid_for(now, Some("ayk")));

    let mut same_place = state.clone();
    same_place.forget_foreign_server("https://HUB.rooftop.gg/");
    assert_eq!(same_place, state);
    let mut hub_space = state.clone();
    hub_space.server_url = Some("https://squad.rooftop.gg".into());
    let kept = hub_space.clone();
    hub_space.forget_foreign_server("https://hub.rooftop.gg");
    assert_eq!(hub_space, kept);
    let mut foreign = state.clone();
    foreign.forget_foreign_server("https://other.example");
    assert_eq!(foreign.server_url, None);
    assert!(foreign.watching_streams.is_empty());

    // Legacy JSON without cam/watch fields must deserialize cleanly with safe defaults.
    let legacy_json = r#"{"at_ms":1700000000000,"kind":"room_voice","room_id":"wow","voice_room_id":"wow","muted":true,"deafened":false}"#;
    let legacy: ResumeState = serde_json::from_str(legacy_json).expect("parse legacy resume");
    assert!(legacy.muted);
    assert!(!legacy.cam_on);
    assert!(legacy.watching_streams.is_empty());
    assert_eq!(legacy.stream_focus_peer, None);
    assert_eq!(foreign.room_id, None);
    assert_eq!(foreign.voice_room_id, None);
    assert_eq!(foreign.kind, "hall");
    assert_eq!(foreign.draft, None);
    assert!(!foreign.drafts.contains_key("room:general"));
    assert_eq!(foreign.drafts.get("dm:alice").map(String::as_str), Some("tu viens ?"));

    // Legacy single draft/draft_key migrates seamlessly via merged_drafts().
    let merged = state.merged_drafts();
    assert_eq!(merged.get("room:wow").map(String::as_str), Some("salut"));
    assert_eq!(merged.get("room:general").map(String::as_str), Some("coucou"));
    assert_eq!(merged.get("dm:alice").map(String::as_str), Some("tu viens ?"));

    // Cap enforces MAX_PERSISTED_DRAFTS and drops empty drafts.
    let mut many = HashMap::new();
    many.insert("room:empty".into(), "   ".into());
    for i in 0..(MAX_PERSISTED_DRAFTS + 15) {
        many.insert(format!("room:c{i}"), format!("msg {i}"));
    }
    let capped = cap_drafts(&many);
    assert_eq!(capped.len(), MAX_PERSISTED_DRAFTS);
    assert!(!capped.contains_key("room:empty"));
}

#[test]
fn mic_muted_and_soundbox_volume_default_and_roundtrip() {
    // Legacy store JSON without `mic_muted`, `soundbox_volume` or `video_volume` must load cleanly with safe defaults.
    let legacy: AppStateStore = serde_json::from_str(r#"{"sounds":{"volume":0.5}}"#).unwrap();
    assert!(!legacy.mic_muted);
    assert!((legacy.sounds.soundbox_volume - 0.75).abs() < 1e-5);
    assert!((legacy.sounds.video_volume - 1.0).abs() < 1e-5);

    let mut custom = AppStateStore::default();
    custom.mic_muted = true;
    custom.sounds.soundbox_volume = 0.4;
    custom.sounds.video_volume = 0.35;
    let json = serde_json::to_string(&custom).unwrap();
    let loaded: AppStateStore = serde_json::from_str(&json).unwrap();
    assert!(loaded.mic_muted);
    assert!((loaded.sounds.soundbox_volume - 0.4).abs() < 1e-5);
    assert!((loaded.sounds.video_volume - 0.35).abs() < 1e-5);
}

#[test]
fn share_choices_default_and_roundtrip() {
    let legacy: AppStateStore = serde_json::from_str(r#"{"screen_quality":"sharp"}"#).unwrap();
    assert_eq!(legacy.share_sound, ShareSound::Window);
    assert_eq!(legacy.last_share, None);
    assert_eq!(legacy.portal_restore_token, None);

    let mut custom = AppStateStore::default();
    custom.share_sound = ShareSound::Off;
    custom.last_share = Some(LastShare {
        name: "Valorant".into(),
        is_window: true,
        id: Some(42),
        app_name: "VALORANT-Win64-Shipping".into(),
        portal: false,
        sound_app: Some("VALORANT".into()),
    });
    custom.portal_restore_token = Some("tok".into());
    let json = serde_json::to_string(&custom).unwrap();
    let loaded: AppStateStore = serde_json::from_str(&json).unwrap();
    assert_eq!(loaded.share_sound, ShareSound::Off);
    assert_eq!(loaded.last_share, custom.last_share);
    assert_eq!(loaded.portal_restore_token.as_deref(), Some("tok"));
    assert_eq!(loaded.portal_restore_misses, 0);
    assert_eq!((loaded.screen_size, loaded.screen_fps), (0, 0), "not picked: recommended");
    let old: AppStateStore =
        serde_json::from_str(r#"{"share_audio_app":"Spotify","last_share":{"name":"x","portal":true}}"#).unwrap();
    assert_eq!(old.last_share.and_then(|l| l.sound_app), None, "older stores load");
}

#[test]
fn startup_and_tray_defaults_and_roundtrip() {
    let legacy: AppStateStore = serde_json::from_str(r#"{"launch_at_startup":true}"#).unwrap();
    assert!(legacy.launch_at_startup);
    assert!(!legacy.start_minimized);
    assert_eq!(legacy.close_action, CloseAction::Quit);
    assert!(!legacy.minimize_to_tray);
    assert!(!legacy.tray_hide_notice_seen);

    let mut custom = AppStateStore::default();
    custom.launch_at_startup = true;
    custom.start_minimized = true;
    custom.close_action = CloseAction::Minimize;
    custom.minimize_to_tray = true;
    custom.tray_hide_notice_seen = true;
    let json = serde_json::to_string(&custom).unwrap();
    let loaded: AppStateStore = serde_json::from_str(&json).unwrap();
    assert!(loaded.launch_at_startup);
    assert!(loaded.start_minimized);
    assert_eq!(loaded.close_action, CloseAction::Minimize);
    assert!(loaded.minimize_to_tray);
    assert!(loaded.tray_hide_notice_seen);
}

#[test]
fn old_close_to_tray_stores_quit_at_the_cross() {
    for old in [r#"{"close_to_tray":true}"#, r#"{"close_to_tray":false,"minimize_to_tray":true}"#] {
        let loaded: AppStateStore = serde_json::from_str(old).unwrap();
        assert_eq!(loaded.close_action, CloseAction::Quit, "{old}");
    }
    let loaded: AppStateStore = serde_json::from_str(r#"{"close_to_tray":false,"minimize_to_tray":true}"#).unwrap();
    assert!(loaded.minimize_to_tray, "the minimize button keeps its own choice");
    for (json, want) in [
        (r#"{"close_action":"ask"}"#, CloseAction::Quit),
        (r#"{"close_action":"minimize"}"#, CloseAction::Minimize),
        (r#"{"close_action":"quit"}"#, CloseAction::Quit),
    ] {
        let loaded: AppStateStore = serde_json::from_str(json).unwrap();
        assert_eq!(loaded.close_action, want, "{json}");
    }
    let saved = serde_json::to_string(&AppStateStore::default()).unwrap();
    assert!(saved.contains(r#""close_action":"quit""#) && !saved.contains("close_to_tray"));
}

#[test]
fn store_with_retired_fields_still_loads() {
    let old: AppStateStore =
        serde_json::from_str(r#"{"welcome_dismissed":true,"pinned_rooms":["r1"],"mic_muted":true}"#).unwrap();
    assert!(old.mic_muted);
    assert!(old.auto_sensitivity, "upgrading from legacy state.json must enable auto_sensitivity by default");
}

#[test]
fn granular_sound_and_notify_defaults_and_legacy_migration() {
    // Legacy store with sounds.chat = true -> all granular message sounds enabled, notify defaults on.
    let mut legacy_on: AppStateStore = serde_json::from_str(
        r#"{"sounds":{"enabled":true,"volume":0.75,"presence":true,"chat":true,"online":true,"ui":true},"notify_desktop":true,"notify_text":true,"notify_badges":true}"#,
    )
    .unwrap();
    assert!(legacy_on.sounds.migrate_granular());
    assert!(!legacy_on.sounds.migrate_granular(), "migration runs only once");
    assert!(legacy_on.sounds.dm);
    assert!(legacy_on.sounds.room_messages);
    assert!(legacy_on.sounds.mentions);
    assert!(legacy_on.sounds.wizz);
    assert!(legacy_on.sounds.active_chat);
    assert!(legacy_on.notify.dm);
    assert!(legacy_on.notify.room_messages);
    assert!(legacy_on.notify.mentions);
    assert!(legacy_on.notify.calls);
    assert!(!legacy_on.notify.friends);
    assert!(legacy_on.notify.friend_requests);
    assert!(legacy_on.notify.in_app_toasts);
    let opted_out: AppStateStore = serde_json::from_str(r#"{"notify":{"friends":false}}"#).unwrap();
    assert!(!opted_out.notify.friends);
    assert!(!opted_out.notify.friend_requests);
    assert!(legacy_on.notify.suppress_os_sound);
    assert!(!legacy_on.notify.when_focused);

    // Legacy store with sounds.chat = false -> migrates all chat-derived granular sounds to false.
    let mut legacy_off: AppStateStore = serde_json::from_str(
        r#"{"sounds":{"enabled":true,"volume":0.75,"presence":true,"chat":false,"online":true,"ui":true}}"#,
    )
    .unwrap();
    assert!(legacy_off.sounds.migrate_granular());
    assert!(!legacy_off.sounds.dm);
    assert!(!legacy_off.sounds.room_messages);
    assert!(!legacy_off.sounds.mentions);
    assert!(!legacy_off.sounds.wizz);
    assert!(legacy_off.sounds.presence);
}

#[test]
fn rooftop_sound_pack_default_and_one_time_migration() {
    let fresh = AppStateStore::default();
    assert_eq!(fresh.sounds.pack, SoundPack::Neutral);
    assert!(fresh.sounds.rooftop_pack_migrated);
    assert!(!fresh.sounds.clone().migrate_default_rooftop_pack());

    // Existing user whose state.json auto-saved `"pack":"classic"` before the Rooftop pack became default:
    let mut legacy: AppStateStore = serde_json::from_str(
        r#"{"sounds":{"enabled":true,"pack":"classic","volume":0.75}}"#,
    )
    .unwrap();
    assert_eq!(legacy.sounds.pack, SoundPack::Classic);
    assert!(!legacy.sounds.rooftop_pack_migrated);
    assert!(legacy.sounds.migrate_default_rooftop_pack());
    assert_eq!(legacy.sounds.pack, SoundPack::Neutral);
    assert!(legacy.sounds.rooftop_pack_migrated);
    assert!(!legacy.sounds.migrate_default_rooftop_pack(), "migration runs only once");

    // User who explicitly switches back to Classic after migration stays on Classic across reloads.
    legacy.sounds.pack = SoundPack::Classic;
    let saved = serde_json::to_string(&legacy).unwrap();
    let mut reloaded: AppStateStore = serde_json::from_str(&saved).unwrap();
    assert_eq!(reloaded.sounds.pack, SoundPack::Classic);
    assert!(!reloaded.sounds.migrate_default_rooftop_pack());
    assert_eq!(reloaded.sounds.pack, SoundPack::Classic);

    // User who selects the nostalgic MSN pack keeps it across reloads.
    legacy.sounds.pack = SoundPack::Msn;
    let saved_msn = serde_json::to_string(&legacy).unwrap();
    let reloaded_msn: AppStateStore = serde_json::from_str(&saved_msn).unwrap();
    assert_eq!(reloaded_msn.sounds.pack, SoundPack::Msn);

    // Unknown pack string falls back safely to Neutral.
    let unknown: AppStateStore = serde_json::from_str(
        r#"{"sounds":{"pack":"future_pack"}}"#,
    )
    .unwrap();
    assert_eq!(unknown.sounds.pack, SoundPack::Neutral);
}

#[test]
fn pinned_rooms_are_kept_once() {
    let mut s = AppStateStore::default();
    assert!(!s.is_room_pinned("r1"));
    s.take_room_pref("r1".into(), Some(true), Some("mentions".into()), None, None);
    assert!(s.is_room_pinned("r1"));
    s.take_room_pref("r1".into(), Some(true), None, None, None);
    assert_eq!(s.pinned_rooms, vec!["r1".to_string()]);
    s.take_room_pref("r1".into(), Some(false), None, None, None);
    assert!(!s.is_room_pinned("r1"));
}

#[test]
fn dm_info_panel_pref_defaults_to_none_and_roundtrips() {
    let legacy: AppStateStore = serde_json::from_str("{}").unwrap();
    assert_eq!(legacy.dm_info_panel, None);

    let mut s = AppStateStore::default();
    s.dm_info_panel = Some(true);
    let json = serde_json::to_string(&s).unwrap();
    let back: AppStateStore = serde_json::from_str(&json).unwrap();
    assert_eq!(back.dm_info_panel, Some(true));

    s.dm_info_panel = Some(false);
    let json2 = serde_json::to_string(&s).unwrap();
    let back2: AppStateStore = serde_json::from_str(&json2).unwrap();
    assert_eq!(back2.dm_info_panel, Some(false));
}

#[test]
fn column_hidden_pref_defaults_to_shown_and_roundtrips() {
    let legacy: AppStateStore = serde_json::from_str("{}").unwrap();
    assert!(!legacy.column_hidden);

    let mut s = AppStateStore::default();
    s.column_hidden = true;
    let json = serde_json::to_string(&s).unwrap();
    let back: AppStateStore = serde_json::from_str(&json).unwrap();
    assert!(back.column_hidden);
}

#[test]
fn members_panel_pref_defaults_to_open_and_roundtrips() {
    let legacy: AppStateStore = serde_json::from_str("{}").unwrap();
    assert!(legacy.members_panel);

    let mut s = AppStateStore::default();
    s.members_panel = false;
    let json = serde_json::to_string(&s).unwrap();
    let back: AppStateStore = serde_json::from_str(&json).unwrap();
    assert!(!back.members_panel);
}

#[test]
fn translate_enabled_defaults_to_true_and_roundtrips() {
    let legacy: AppStateStore = serde_json::from_str("{}").unwrap();
    assert!(legacy.translate_enabled);
    assert!(legacy.draft_translate_langs.is_empty());

    let mut s = AppStateStore::default();
    assert!(s.translate_enabled);
    s.translate_enabled = false;
    s.draft_translate_langs.insert("dm:u1".into(), "es".into());
    let json = serde_json::to_string(&s).unwrap();
    let back: AppStateStore = serde_json::from_str(&json).unwrap();
    assert!(!back.translate_enabled);
    assert_eq!(back.draft_translate_langs.get("dm:u1").map(String::as_str), Some("es"));
}

#[test]
fn bookmarks_persist_deduplicate_and_bound_at_max() {
    let mut s = AppStateStore::default();
    let make_bm = |id: u64| BookmarkItem {
        space_base: "https://hub.rooftop.gg".into(),
        channel_id: "ch-1".into(),
        channel_name: "général".into(),
        msg_id: id,
        author: "Nico".into(),
        text: "  hello   world  ".into(),
        at: 1_700_000_000_000 + id,
        is_dm: false,
    };
    assert!(!s.is_bookmarked("https://hub.rooftop.gg", "ch-1", 1));
    assert!(s.toggle_bookmark(make_bm(1)));
    assert!(s.is_bookmarked("HTTPS://HUB.ROOFTOP.GG", "ch-1", 1));
    assert_eq!(s.bookmarks[0].text, "hello world");

    // Toggling again removes it
    assert!(!s.toggle_bookmark(make_bm(1)));
    assert!(!s.is_bookmarked("https://hub.rooftop.gg", "ch-1", 1));

    // Cap at BOOKMARKS_MAX newest first
    for i in 1..=(BOOKMARKS_MAX as u64 + 12) {
        assert!(s.toggle_bookmark(make_bm(i)));
    }
    assert_eq!(s.bookmarks.len(), BOOKMARKS_MAX);
    assert_eq!(s.bookmarks[0].msg_id, BOOKMARKS_MAX as u64 + 12);
    assert_eq!(s.bookmarks.last().unwrap().msg_id, 13);

    // JSON round-trip preserves bookmarks
    let json = serde_json::to_string(&s).unwrap();
    let back: AppStateStore = serde_json::from_str(&json).unwrap();
    assert_eq!(back.bookmarks.len(), BOOKMARKS_MAX);
    assert_eq!(back.bookmarks[0].msg_id, BOOKMARKS_MAX as u64 + 12);
}

#[test]
fn adjacent_channel_id_wraps_and_handles_edge_cases() {
    let ids: Vec<String> = vec!["a".into(), "b".into(), "c".into()];
    assert_eq!(adjacent_channel_id(&ids, Some("a"), 1).as_deref(), Some("b"));
    assert_eq!(adjacent_channel_id(&ids, Some("c"), 1).as_deref(), Some("a"));
    assert_eq!(adjacent_channel_id(&ids, Some("a"), -1).as_deref(), Some("c"));
    assert_eq!(adjacent_channel_id(&ids, None, 1).as_deref(), Some("a"));
    assert_eq!(adjacent_channel_id(&ids, None, -1).as_deref(), Some("c"));
    assert_eq!(adjacent_channel_id(&["only".into()], Some("only"), 1), None);
    assert_eq!(adjacent_channel_id(&[], Some("a"), 1), None);
}

#[test]
fn soundbox_favorites_toggle_dedup_cap_and_roundtrip() {
    let mut s = AppStateStore::default();
    assert!(s.soundbox_favorites.is_empty());

    // Add bare starter + custom file, toggle off, reject invalid
    assert!(s.toggle_soundbox_favorite("airhorn"));
    assert!(s.is_soundbox_favorite("box:airhorn"));
    assert!(s.is_soundbox_favorite("airhorn"));

    let hex_a = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    assert!(s.toggle_soundbox_favorite(&format!("file:{}", hex_a.to_uppercase())));
    assert!(s.is_soundbox_favorite(&format!("file:{hex_a}")));
    assert!(!s.toggle_soundbox_favorite("box:does_not_exist"));
    assert!(!s.toggle_soundbox_favorite("file:short"));
    assert_eq!(
        s.soundbox_favorites,
        vec!["box:airhorn".to_string(), format!("file:{hex_a}")]
    );

    // Toggle off removes it
    assert!(!s.toggle_soundbox_favorite("box:airhorn"));
    assert!(!s.is_soundbox_favorite("box:airhorn"));

    // Cap & dedup enforcement
    s.soundbox_favorites.push(format!("file:{hex_a}"));
    s.soundbox_favorites.push("invalid".into());
    s.normalize_soundbox_prefs();
    assert_eq!(s.soundbox_favorites, vec![format!("file:{hex_a}")]);

    for i in 0..(SOUNDBOX_FAVS_MAX + 5) {
        let key = format!("file:{:032x}", i + 1);
        assert!(s.toggle_soundbox_favorite(&key));
    }
    assert_eq!(s.soundbox_favorites.len(), SOUNDBOX_FAVS_MAX);

    // JSON roundtrip + legacy default
    let json = serde_json::to_string(&s).unwrap();
    let loaded: AppStateStore = serde_json::from_str(&json).unwrap();
    assert_eq!(loaded.soundbox_favorites, s.soundbox_favorites);

    let legacy: AppStateStore = serde_json::from_str(r#"{"sounds":{"volume":0.5}}"#).unwrap();
    assert!(legacy.soundbox_favorites.is_empty());
    assert_eq!(legacy.entrance_sound, None);
}

#[test]
fn entrance_sound_roundtrip_and_anti_spam_cooldown() {
    let mut s = AppStateStore::default();
    assert_eq!(s.entrance_sound, None);

    s.set_entrance_sound(Some("rimshot"));
    assert_eq!(s.entrance_sound.as_deref(), Some("box:rimshot"));

    let json = serde_json::to_string(&s).unwrap();
    let loaded: AppStateStore = serde_json::from_str(&json).unwrap();
    assert_eq!(loaded.entrance_sound.as_deref(), Some("box:rimshot"));

    let hex_b = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    s.set_entrance_sound(Some(&format!("file:{}", hex_b.to_uppercase())));
    assert_eq!(s.entrance_sound.as_deref(), Some(format!("file:{hex_b}").as_str()));

    s.set_entrance_sound(Some("not_valid"));
    assert_eq!(s.entrance_sound, None);

    // Anti-spam cooldown helper (10 s)
    let t0 = std::time::Instant::now();
    assert!(entrance_sound_cooldown_ready(None, t0, ENTRANCE_SOUND_COOLDOWN_MS));
    let t_too_soon = t0 + std::time::Duration::from_millis(ENTRANCE_SOUND_COOLDOWN_MS - 1);
    assert!(!entrance_sound_cooldown_ready(Some(t0), t_too_soon, ENTRANCE_SOUND_COOLDOWN_MS));
    let t_exact = t0 + std::time::Duration::from_millis(ENTRANCE_SOUND_COOLDOWN_MS);
    assert!(entrance_sound_cooldown_ready(Some(t0), t_exact, ENTRANCE_SOUND_COOLDOWN_MS));
}

#[test]
fn ptt_release_ms_and_ptm_key_persist_and_default_cleanly() {
    // Legacy JSON missing both fields loads with defaults (200 ms and None)
    let legacy: AppStateStore = serde_json::from_str("{}").unwrap();
    assert_eq!(legacy.ptt_release_ms, PTT_RELEASE_MS_DEFAULT);
    assert_eq!(legacy.ptt_release_ms, 200);
    assert_eq!(legacy.gate_hold_ms, 400);
    assert_eq!(legacy.ptm_key, None);

    // Round-trip preserves custom values independently of gate_hold_ms
    let mut s = AppStateStore::default();
    s.ptt_release_ms = 650;
    s.gate_hold_ms = 300;
    s.ptm_key = Some("mouse5".into());
    let json = serde_json::to_string(&s).unwrap();
    let back: AppStateStore = serde_json::from_str(&json).unwrap();
    assert_eq!(back.ptt_release_ms, 650);
    assert_eq!(back.gate_hold_ms, 300);
    assert_eq!(back.ptm_key.as_deref(), Some("mouse5"));

    // Clearing ptm_key persists as None
    s.ptm_key = None;
    let back2: AppStateStore = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
    assert_eq!(back2.ptm_key, None);
}

#[test]
fn space_order_helpers_and_persistence_roundtrip() {
    let s = |v: &[&str]| v.iter().map(|x| (*x).to_string()).collect::<Vec<_>>();

    // apply_custom_space_order respects saved order, appends new servers, prunes removed/dupes
    assert_eq!(apply_custom_space_order(&s(&["a", "b", "c"]), &[]), s(&["a", "b", "c"]));
    assert_eq!(
        apply_custom_space_order(&s(&["a", "b", "c", "d"]), &s(&["c", "gone", "a", "c"])),
        s(&["c", "a", "b", "d"])
    );
    assert_eq!(
        apply_custom_space_order(&s(&["a", "b", "a", ""]), &s(&["b"])),
        s(&["b", "a"])
    );

    // Legacy JSON missing space_order defaults to empty Vec, hub_left defaults to false
    let legacy: AppStateStore = serde_json::from_str("{}").unwrap();
    assert!(legacy.space_order.is_empty());
    assert!(!legacy.hub_left);

    // Roundtrip persistence of space_order and hub_left
    let mut store = AppStateStore::default();
    store.space_order = s(&["squad", "hub", "guild"]);
    store.hub_left = true;
    let json = serde_json::to_string(&store).unwrap();
    let back: AppStateStore = serde_json::from_str(&json).unwrap();
    assert_eq!(back.space_order, s(&["squad", "hub", "guild"]));
    assert!(back.hub_left);
}

#[test]
fn hw_video_encode_and_av1_encode_defaults_and_roundtrip() {
    // Safe defaults: hardware encoding on, experimental AV1 off (no H.264 backup codec in livekit Rust SDK).
    let def = AppStateStore::default();
    assert!(def.hw_video_encode);
    assert!(!def.av1_encode);

    // Legacy JSON missing both fields loads with safe defaults.
    let legacy: AppStateStore = serde_json::from_str("{}").unwrap();
    assert!(legacy.hw_video_encode);
    assert!(!legacy.av1_encode);

    // Round-trip preserves explicit user choices.
    let mut s = AppStateStore::default();
    s.hw_video_encode = false;
    s.av1_encode = true;
    let json = serde_json::to_string(&s).unwrap();
    let loaded: AppStateStore = serde_json::from_str(&json).unwrap();
    assert!(!loaded.hw_video_encode);
    assert!(loaded.av1_encode);
}

#[test]
fn streamer_mode_clips_consent_and_clip_hotkey_persist_and_default_cleanly() {
    // Legacy JSON missing all new fields loads with safe defaults
    let legacy: AppStateStore = serde_json::from_str("{}").unwrap();
    assert!(!legacy.streamer_mode);
    assert!(legacy.streamer_mode_auto);
    assert!(legacy.allow_voice_in_clips);
    assert_eq!(legacy.clip_hotkey, None);

    // Round-trip preserves custom values
    let mut s = AppStateStore::default();
    s.streamer_mode = true;
    s.streamer_mode_auto = false;
    s.allow_voice_in_clips = false;
    s.clip_hotkey = Some("ctrl+shift+k".into());
    let json = serde_json::to_string(&s).unwrap();
    let back: AppStateStore = serde_json::from_str(&json).unwrap();
    assert!(back.streamer_mode);
    assert!(!back.streamer_mode_auto);
    assert!(!back.allow_voice_in_clips);
    assert_eq!(back.clip_hotkey.as_deref(), Some("ctrl+shift+k"));

    // Email masking for Streamer Mode
    assert_eq!(mask_email("john.doe@gmail.com"), "j***@***.com");
    assert_eq!(mask_email("a@rooftop.gg"), "a***@***.gg");
    assert_eq!(mask_email("invalid"), "***");
}

#[test]
fn recent_emails_dedup_bound_and_forget() {
    let mut s = AppStateStore::default();
    // Unverified saved_email is NOT silently promoted into recent_emails without opt-in.
    s.saved_email = "First@Gmail.com".into();
    s.normalize_recent_emails();
    assert!(s.recent_emails.is_empty());

    s.remember_recent_email("invalid-email");
    s.remember_recent_email("first@gmail.com");
    s.remember_recent_email("second@outlook.com");
    s.remember_recent_email("third@icloud.com");
    s.remember_recent_email("fourth@proton.me");
    assert_eq!(
        s.recent_emails,
        vec!["fourth@proton.me", "third@icloud.com", "second@outlook.com"]
    );
    assert_eq!(s.recent_emails.len(), MAX_RECENT_EMAILS);

    s.remember_recent_email("SECOND@outlook.com");
    assert_eq!(
        s.recent_emails,
        vec!["second@outlook.com", "fourth@proton.me", "third@icloud.com"]
    );

    s.saved_email = "second@outlook.com".into();
    s.forget_recent_email("SECOND@OUTLOOK.COM");
    assert_eq!(s.recent_emails, vec!["fourth@proton.me", "third@icloud.com"]);
    assert!(s.saved_email.is_empty());

    // Email typo suggestions & webmail hints.
    assert_eq!(suggest_email_typo("Alex@gmial.com").as_deref(), Some("alex@gmail.com"));
    assert_eq!(suggest_email_typo("u@outlok.jp").as_deref(), Some("u@outlook.jp"));
    assert_eq!(suggest_email_typo("u@gmail.com"), None);
    assert_eq!(suggest_email_typo("u@rooftop.gg"), None);
    assert_eq!(webmail_hint_for("u@gmail.com").map(|(n, _)| n), Some("Gmail"));
    assert_eq!(webmail_hint_for("u@qq.com").map(|(n, _)| n), Some("QQ Mail"));
    assert_eq!(webmail_hint_for("u@custom.org"), None);
}

#[test]
fn emoji_frecency_ranks_most_used_first_and_persists() {
    let mut s = AppStateStore::default();
    s.record_emoji_use("🫡");
    s.record_emoji_use("🫡");
    s.record_emoji_use("🫡");
    s.record_emoji_use("🫡");
    s.record_emoji_use("🫡");
    s.record_emoji_use("🫡");
    s.record_emoji_use("🎯");
    let top = s.frequent_emojis(4, |_| true);
    // 🫡 used 6 times beats one-off 🎯 despite 🎯 being slightly more recent.
    assert_eq!(top[0], "🫡");
    assert!(top.contains(&"🎯".to_string()));
    assert_eq!(top.len(), 4);

    // Filtering out custom tokens keeps only allowed entries.
    s.record_emoji_use(":server_only:");
    let filtered = s.frequent_emojis(3, |em| !em.starts_with(':'));
    assert!(!filtered.iter().any(|e| e.starts_with(':')));

    // Roundtrip persistence keeps emoji_counts.
    let json = serde_json::to_string(&s).unwrap();
    let loaded: AppStateStore = serde_json::from_str(&json).unwrap();
    assert_eq!(loaded.emoji_counts.get("🫡").copied(), Some(6));
}

#[test]
fn window_place_roundtrips_and_old_files_have_none() {
    let old: AppStateStore = serde_json::from_str(r#"{"win_width":1000.0,"win_height":700.0,"extended_width":1440.0}"#).unwrap();
    assert_eq!((old.win_width, old.win_height, old.extended_width), (Some(1000.0), Some(700.0), Some(1440.0)));
    assert_eq!(old.win_place, None);
    assert!(!serde_json::to_string(&old).unwrap().contains("win_place"));

    let mut store = old;
    for at in [Some((-1820.5, 50.0)), None] {
        store.win_place = Some(WindowPlace { screen: "b".into(), at, maximized: true });
        let back: AppStateStore = serde_json::from_str(&serde_json::to_string(&store).unwrap()).unwrap();
        assert_eq!(back.win_place, store.win_place);
        assert_eq!((back.win_width, back.win_height), (Some(1000.0), Some(700.0)));
    }
    let partial: AppStateStore = serde_json::from_str(r#"{"win_place":{"maximized":true},"mic_muted":true}"#).unwrap();
    assert!(partial.mic_muted && partial.win_place.is_some_and(|p| p.maximized && p.at.is_none()));
}

#[test]
fn custom_servers_canonicalize_dedup_bound_and_resume() {
    assert_eq!(
        canonical_custom_server_url("HTTPS://Paul.FR:8443/"),
        Some("https://paul.fr:8443".into())
    );
    assert_eq!(
        canonical_custom_server_url("http://127.0.0.1:4301/"),
        Some("http://127.0.0.1:4301".into())
    );
    assert_eq!(canonical_custom_server_url("http://paul.fr"), None);
    assert_eq!(canonical_custom_server_url("https://user:pass@paul.fr"), None);

    let slug_a = custom_space_slug("https://paul.fr").unwrap();
    let slug_b = custom_space_slug("HTTPS://PAUL.FR/").unwrap();
    assert_eq!(slug_a, slug_b);
    assert!(is_custom_space_slug(&slug_a));
    assert!(!is_custom_space_slug("hub"));
    assert_eq!(space_base("https://new.rooftop.gg", &slug_a), None);
    assert_eq!(custom_server_host("https://paul.fr:8443"), "paul.fr:8443");

    let mut store = AppStateStore::default();
    let saved = store
        .upsert_custom_server(SavedCustomServer {
            url: "HTTPS://Paul.FR/".into(),
            name: "Clan Paul".into(),
            icon: Some("ico_1".into()),
            banner: Some("ban_1".into()),
            invite: Some("inv123".into()),
            password: Some("pw1".into()),
            account_cookie: Some("rooftop.session_token=local1".into()),
            account_name: Some("Paul".into()),
            carried_photo: None,
            added_at_ms: 1000,
        })
        .expect("saved");
    assert_eq!(saved.url, "https://paul.fr");
    assert_eq!(saved.slug(), slug_a);

    // Updating without invite/password/account preserves previously saved credentials.
    let updated = store
        .upsert_custom_server(SavedCustomServer {
            url: "https://paul.fr".into(),
            name: "Clan Paul v2".into(),
            icon: None,
            banner: None,
            invite: None,
            password: None,
            account_cookie: None,
            account_name: None,
            carried_photo: None,
            added_at_ms: 2000,
        })
        .expect("updated");
    assert_eq!(store.custom_servers.len(), 1);
    assert_eq!(updated.name, "Clan Paul v2");
    assert_eq!(updated.icon.as_deref(), Some("ico_1"));
    assert_eq!(updated.banner.as_deref(), Some("ban_1"));
    assert_eq!(updated.invite.as_deref(), Some("inv123"));
    assert_eq!(updated.password.as_deref(), Some("pw1"));
    assert_eq!(updated.account_cookie.as_deref(), Some("rooftop.session_token=local1"));
    assert_eq!(updated.account_name.as_deref(), Some("Paul"));

    // Clear password only clears password; clear account only clears account_cookie.
    assert!(store.clear_custom_server_password("https://paul.fr/"));
    assert_eq!(store.custom_server_by_slug(&slug_a).unwrap().password, None);
    assert_eq!(store.custom_server_by_slug(&slug_a).unwrap().invite.as_deref(), Some("inv123"));
    assert!(store.clear_custom_server_account("https://paul.fr/"));
    assert_eq!(store.custom_server_by_slug(&slug_a).unwrap().account_cookie, None);
    assert_eq!(store.custom_server_by_slug(&slug_a).unwrap().invite.as_deref(), Some("inv123"));

    // Bounded to CUSTOM_SERVERS_MAX = 32 (oldest evicted).
    for i in 1..=(CUSTOM_SERVERS_MAX + 5) {
        store.upsert_custom_server(SavedCustomServer {
            url: format!("https://s{i}.example.com"),
            name: format!("S{i}"),
            icon: None,
            banner: None,
            invite: None,
            password: None,
            account_cookie: None,
            account_name: None,
            carried_photo: None,
            added_at_ms: 10_000 + i as u64,
        });
    }
    assert_eq!(store.custom_servers.len(), CUSTOM_SERVERS_MAX);
    assert!(store.custom_server_by_url("https://paul.fr").is_none(), "oldest server must be evicted");
    assert!(store.custom_server_by_url(&format!("https://s{}.example.com", CUSTOM_SERVERS_MAX + 5)).is_some());

    // ResumeState preserves bookmarked custom server while still forgetting unknown foreign servers.
    let mut resume: ResumeState = serde_json::from_value(serde_json::json!({
        "at_ms": 1_800_000_000_000u64,
        "account": "Alex",
        "server_url": format!("https://s{}.example.com", CUSTOM_SERVERS_MAX + 5),
        "kind": "room_peek",
        "room_id": "general"
    }))
    .unwrap();
    let expected = resume.clone();
    resume.forget_foreign_server_with_custom("https://hub.rooftop.gg", &store.custom_servers);
    assert_eq!(resume, expected);

    let mut unknown: ResumeState = serde_json::from_value(serde_json::json!({
        "at_ms": 1_800_000_000_000u64,
        "server_url": "https://random-unbookmarked.example",
        "kind": "room_peek",
        "room_id": "general"
    }))
    .unwrap();
    unknown.forget_foreign_server_with_custom("https://hub.rooftop.gg", &store.custom_servers);
    assert_eq!(unknown.server_url, None);
    assert_eq!(unknown.room_id, None);
}

#[test]
fn instant_clips_are_opt_in_and_keep_the_saved_choice() {
    assert!(!AppStateStore::default().clip_buffer_enabled);
    let mut profile: AppStateStore = serde_json::from_str("{}").unwrap();
    assert!(!profile.clip_buffer_enabled);

    for enabled in [true, false] {
        profile.clip_buffer_enabled = enabled;
        let saved = serde_json::to_string(&profile).unwrap();
        profile = serde_json::from_str(&saved).unwrap();
        assert_eq!(profile.clip_buffer_enabled, enabled);
    }
}
