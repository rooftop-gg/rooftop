use super::*;

#[test]
fn friend_online_suppressed_during_reconnect_quiet_and_cooldown() {
    let base = Instant::now();
    let cooldown = Duration::from_secs(60);
    let quiet_until = Some(base + Duration::from_secs(HOME_RECONNECT_QUIET_SECS));

    // Fresh cold start with no prior notice announces immediately.
    assert!(should_announce_friend_online(base, None, None, cooldown));
    // Inside the post-reconnect quiet window, even unseen friends stay silent.
    assert!(!should_announce_friend_online(
        base + Duration::from_secs(10),
        None,
        quiet_until,
        cooldown,
    ));
    // Once quiet expires, an unseen friend announces again.
    assert!(should_announce_friend_online(
        base + Duration::from_secs(HOME_RECONNECT_QUIET_SECS),
        None,
        quiet_until,
        cooldown,
    ));
    // A friend stamped on disconnect stays quiet until the 60s per-friend cooldown passes.
    assert!(!should_announce_friend_online(
        base + Duration::from_secs(HOME_RECONNECT_QUIET_SECS + 5),
        Some(base),
        quiet_until,
        cooldown,
    ));
    assert!(should_announce_friend_online(
        base + Duration::from_secs(60),
        Some(base),
        quiet_until,
        cooldown,
    ));
}

#[test]
fn a_room_line_alerts_by_the_rooms_notification_setting() {
    let none = RoomLineAlert::default();
    // « Tous »: dot, chat cue, in-app toast (when away) and desktop notification for every line.
    assert_eq!(
        room_line_alert("all", false),
        RoomLineAlert { dot: true, mention: false, chat_cue: true, toast: true, desktop: true }
    );
    assert_eq!(
        room_line_alert("all", true),
        RoomLineAlert { dot: true, mention: true, chat_cue: false, toast: true, desktop: true }
    );
    // « @mentions »: keeps the unread indicator on every line; silent unless tagged or inside the active room.
    assert_eq!(
        room_line_alert("mentions", false),
        RoomLineAlert { dot: true, mention: false, chat_cue: false, toast: false, desktop: false }
    );
    assert_eq!(
        room_line_alert_in_room("mentions", false, true),
        RoomLineAlert { dot: true, mention: false, chat_cue: true, toast: true, desktop: false }
    );
    assert_eq!(
        room_line_alert("mentions", true),
        RoomLineAlert { dot: true, mention: true, chat_cue: false, toast: true, desktop: true }
    );
    // « Muet »: nothing, not even a tag or while inside the room.
    assert_eq!(room_line_alert("muted", false), none);
    assert_eq!(room_line_alert_in_room("muted", false, true), none);
    assert_eq!(room_line_alert("muted", true), none);
}

#[test]
fn active_chat_viewing_and_sound_desktop_notify_gates() {
    // Folded room chat, fullscreen stream, scrolled up, or unfocused are NOT actively reading.
    assert!(is_actively_viewing_room_chat(true, false, false, true, true));
    assert!(!is_actively_viewing_room_chat(true, true, false, true, true), "folded chat must alert, read or in voice");
    assert!(!is_actively_viewing_room_chat(true, false, true, true, true), "fullscreen stream must alert");
    assert!(!is_actively_viewing_room_chat(true, false, false, false, true), "unfocused window must alert");
    assert!(!is_actively_viewing_room_chat(true, false, false, true, false), "scrolled up must alert");
    assert!(is_actively_viewing_dm(true, true, true));
    assert!(!is_actively_viewing_dm(true, false, true));
    assert!(!is_actively_viewing_dm(true, true, false));

    // Message sound gate respects master, Busy, granular category, and active_chat setting.
    let mut s = crate::store::SoundSettings::default();
    assert!(should_play_message_sound(&s, PresenceStatus::Online, SoundCategory::RoomChat, true));
    assert!(should_play_message_sound(&s, PresenceStatus::Online, SoundCategory::Dm, false));
    assert!(!should_play_message_sound(&s, PresenceStatus::Busy, SoundCategory::Dm, false));
    s.active_chat = false;
    assert!(!should_play_message_sound(&s, PresenceStatus::Online, SoundCategory::Dm, true));
    assert!(should_play_message_sound(&s, PresenceStatus::Online, SoundCategory::Dm, false));
    s.room_messages = false;
    assert!(!should_play_message_sound(&s, PresenceStatus::Online, SoundCategory::RoomChat, false));
    assert!(should_play_message_sound(&s, PresenceStatus::Online, SoundCategory::Mention, false));

    // Desktop notification gate respects master, Busy, focus, when_focused, and category toggle.
    let mut n = crate::store::NotifySettings::default();
    assert!(should_fire_desktop_notify(true, &n, PresenceStatus::Online, false, true));
    assert!(!should_fire_desktop_notify(true, &n, PresenceStatus::Online, true, true));
    assert!(!should_fire_desktop_notify(true, &n, PresenceStatus::Busy, false, true));
    assert!(!should_fire_desktop_notify(false, &n, PresenceStatus::Online, false, true));
    assert!(!should_fire_desktop_notify(true, &n, PresenceStatus::Online, false, false));
    n.when_focused = true;
    assert!(should_fire_desktop_notify(true, &n, PresenceStatus::Online, true, true));
}

#[test]
fn format_msg_notify_body_covers_text_privacy_gif_sound_and_files() {
    let w_fr = Words::new(Lang::Fr);
    assert_eq!(
        format_msg_notify_body(true, "Salut tout le monde", None, None, false, w_fr),
        "Salut tout le monde"
    );
    assert_eq!(
        format_msg_notify_body(false, "Secret", None, None, false, w_fr),
        "Nouveau message"
    );
    assert_eq!(
        format_msg_notify_body(false, "Secret", None, None, true, w_fr),
        "t'a mentionné"
    );
    assert_eq!(
        format_msg_notify_body(true, "https://media.tenor.com/abc.gif", None, None, false, w_fr),
        "GIF"
    );
    let snd = PlayedSound {
        id: Some("horn".into()),
        name: "Airhorn".into(),
        emoji: None,
        file: None,
    };
    assert_eq!(
        format_msg_notify_body(true, "", None, Some(&snd), false, w_fr),
        "🔊 Airhorn"
    );
    let img = FileRef {
        id: "1".into(),
        mime: "image/png".into(),
        name: Some("shot.png".into()),
        size: Some(1024),
        width: 100,
        height: 100,
        spoiler: None,
        alt: None,
        poster: None,
        encrypted: None,
    };
    assert_eq!(
        format_msg_notify_body(true, "", Some(&[img]), None, false, w_fr),
        "Photo envoyée"
    );
    let pdf = FileRef {
        id: "2".into(),
        mime: "application/pdf".into(),
        name: Some("doc.pdf".into()),
        size: Some(2048),
        width: 0,
        height: 0,
        spoiler: None,
        alt: None,
        poster: None,
        encrypted: None,
    };
    assert_eq!(
        format_msg_notify_body(true, "", Some(&[pdf]), None, false, w_fr),
        "Fichier envoyé"
    );
    // Reply-only privacy fallback uses localized reply copy even when `is_mention` flag is set.
    assert_eq!(
        format_msg_notify_body_ex(false, "Secret", None, None, true, true, w_fr),
        "t'a répondu"
    );
    let w_en = Words::new(Lang::En);
    assert_eq!(
        format_msg_notify_body_ex(false, "Secret", None, None, true, true, w_en),
        "replied to you"
    );
    assert_eq!(
        format_msg_notify_body_ex(false, "Secret", None, None, true, false, w_en),
        "mentioned you"
    );
}

#[test]
fn a_reply_pings_the_one_it_answers_unless_quiet() {
    let known = vec!["Ada".to_string(), "Ben".to_string()];
    let ada = vec!["Ada".to_string()];
    assert!(line_pings_me_ex("ok", Some("m-ada"), false, Some("m-ada"), &ada, &known, false));
    assert!(!line_pings_me_ex("ok", Some("m-ada"), true, Some("m-ada"), &ada, &known, false));
    assert!(line_pings_me_ex("ok @Ada", Some("m-ada"), true, Some("m-ada"), &ada, &known, false));
    assert!(!line_pings_me_ex("ok", Some("m-ben"), false, Some("m-ada"), &ada, &known, false));
    assert!(!line_pings_me_ex("ok", None, false, None, &ada, &known, false));
}

#[test]
fn messages_tab_never_auto_opens_a_room() {
    // Clicking Messages with no previous DM sets ActiveView::Place + LeftTab::Friends:
    // render() must never hijack it into a voice room when channels exist.
    assert!(!should_auto_open_lobby(&ActiveView::Place, LeftTab::Friends, true));
    assert!(!should_auto_open_lobby(&ActiveView::Place, LeftTab::Friends, false));
    // Startup in Rooms mode still opens the lobby as soon as channels arrive.
    assert!(should_auto_open_lobby(&ActiveView::Place, LeftTab::Rooms, true));
    assert!(!should_auto_open_lobby(&ActiveView::Place, LeftTab::Rooms, false));
    // Home, Settings, and active DM views never auto-open a room.
    assert!(!should_auto_open_lobby(&ActiveView::Home, LeftTab::Rooms, true));
    assert!(!should_auto_open_lobby(&ActiveView::Settings, LeftTab::Rooms, true));
    assert!(!should_auto_open_lobby(
        &ActiveView::Dm { with: "lya".into() },
        LeftTab::Friends,
        true
    ));
}

#[test]
fn unread_badge_syncs_zero_on_startup_and_clears_on_quit_when_nonzero() {
    // First tick after startup must sync even when unread count is 0 to wipe stale OS badges.
    assert!(should_sync_unread_badge(None, 0));
    assert!(should_sync_unread_badge(None, 5));
    assert!(!should_sync_unread_badge(Some(0), 0));
    assert!(should_sync_unread_badge(Some(0), 3));
    assert!(should_sync_unread_badge(Some(3), 0));

    // Clean quit clears the OS badge only when this non-ephemeral instance published > 0.
    assert!(!should_clear_unread_badge_on_quit(None, false, false));
    assert!(!should_clear_unread_badge_on_quit(Some(0), false, false));
    assert!(should_clear_unread_badge_on_quit(Some(9), false, false));
    assert!(!should_clear_unread_badge_on_quit(Some(9), true, false));
    assert!(!should_clear_unread_badge_on_quit(Some(9), false, true));
}

#[test]
fn top_nav_unread_breakdown_matches_total_badge() {
    assert_eq!(compute_unread_badge_parts(true, 5, 4, 2), (9, 2, 11));
    assert_eq!(compute_unread_badge_parts(true, 0, 3, 0), (3, 0, 3));
    assert_eq!(compute_unread_badge_parts(true, 0, 0, 4), (0, 4, 4));
    assert_eq!(compute_unread_badge_parts(false, 5, 4, 2), (0, 0, 0));
}

#[test]
fn preferred_inbox_tab_opens_the_tab_holding_unread_items() {
    assert_eq!(preferred_inbox_tab(InboxTab::Unread, 0, 1), InboxTab::Mentions);
    assert_eq!(preferred_inbox_tab(InboxTab::Mentions, 2, 0), InboxTab::Unread);
    assert_eq!(preferred_inbox_tab(InboxTab::Unread, 2, 1), InboxTab::Unread);
    assert_eq!(preferred_inbox_tab(InboxTab::Bookmarks, 0, 1), InboxTab::Mentions);
    assert_eq!(preferred_inbox_tab(InboxTab::Bookmarks, 3, 0), InboxTab::Unread);
    assert_eq!(preferred_inbox_tab(InboxTab::Bookmarks, 0, 0), InboxTab::Bookmarks);
    assert_eq!(preferred_inbox_tab(InboxTab::Unread, 0, 0), InboxTab::Unread);
}
