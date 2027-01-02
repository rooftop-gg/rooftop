use super::*;
use crate::protocol::VoiceState;

#[test]
fn discover_rooms_puts_live_rooms_first_and_excludes_afk() {
    let mk_ch = |id: &str, name: &str| Channel {
        id: id.into(),
        name: name.into(),
        kind: "voice".into(),
        position: 0,
        category_id: None,
        text_id: None,
        ephemeral: None,
        owner: None,
        mods: None,
        visitors: None,
        bans: None,
        hushed: None,
        server_deafened: None,
        banned_by: None,
        readonly: None,
        no_invite: None,
        closed: None,
        keys: None,
        has_room_key: false,
        invite_code: None,
        mute_on_join: None,
        mic_locked: None,
        mod_kick_only: None,
        watch: None,
        radio: None,
        access: None,
        pauses: None,
        reports: None,
        tag: None,
        tags: None,
        pinned_msg: None,
        pins: None,
        topic: None,
        voice_started_at: None,
        bitrate: None,
        image: None,
        bg: None,
        banner: None,
        style_policy: None,
        overrides: None,
        encrypted: None,
        caps: None,
    };
    let channels = vec![
        mk_ch("c1", "Quiet Room"),
        mk_ch("c2", "AFK"),
        mk_ch("c3", "Ranked HoN"),
    ];
    let mut members = HashMap::new();
    members.insert(
        "m1".into(),
        Member {
            profile_banner: None,
            id: "m1".into(),
            name: "Alex".into(),
            admin: false,
            mod_role: None,
            is_mod: None,
            platform_owner: None,
            rooftop_team: None,
            early26: None,
            o4b: None,
            werewolf: None,
            bot: None,
            banned: None,
            ban_note: None,
            left: None,
            role_ids: None,
            online: true,
            status: None,
            avatar: None,
            mood: None,
            color: None,
            handle: None,
            account_handle: None,
            player: Some(true),
            client_version: None,
            voice: Some(VoiceState {
                channel: "c3".into(),
                muted: false,
                deafened: false,
                server_deafened: None,
                listen: None,
                screen: Some(true),
                cam: None,
                layers: None,
                reconnecting: None,
                no_clips: None,
                recording: None,
            }),
        },
    );
    let list = discover_rooms(&channels, &members, None, &HashSet::new(), &[]);
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].id, "c3");
    assert!(list[0].has_stream);
    assert_eq!(list[1].id, "c1");
}

#[test]
fn hero_and_discover_never_duplicate_the_same_room() {
    let rooms = vec![
        DiscoverRoom {
            id: "r1".into(),
            name: "Lobby".into(),
            topic: None,
            image: None,
            active_members: vec![("Nora".into(), None), ("Liam".into(), None)],
            has_stream: false,
            in_this_room: false,
            persistent: true,
            closed: None,
            pinned: false,
        },
        DiscoverRoom {
            id: "r2".into(),
            name: "Donjon".into(),
            topic: None,
            image: None,
            active_members: vec![("Nox".into(), None)],
            has_stream: true,
            in_this_room: false,
            persistent: true,
            closed: None,
            pinned: false,
        },
        DiscoverRoom {
            id: "r3".into(),
            name: "Chill".into(),
            topic: None,
            image: None,
            active_members: vec![],
            has_stream: false,
            in_this_room: false,
            persistent: true,
            closed: None,
            pinned: false,
        },
    ];
    // Friend in room ALWAYS beats a stranger streaming (never highlight strangers over friends!)
    let friends: HashSet<String> = ["nora".into()].into_iter().collect();
    let (hero, rest) = split_hero_and_discover(&rooms, &friends);
    let hero = hero.expect("hero room with friend should be selected");
    assert_eq!(hero.id, "r1");
    assert_eq!(rest.len(), 2);
    assert!(!rest.iter().any(|r| r.id == hero.id));

    // With zero friends in voice and not in a room ourselves, Hero must NEVER spotlight strangers!
    let no_friends: HashSet<String> = HashSet::new();
    let (stranger_hero, all_discover) = split_hero_and_discover(&rooms, &no_friends);
    assert!(stranger_hero.is_none());
    assert_eq!(all_discover.len(), 3);
}

#[test]
fn golden_home_sections_match_shared_fixtures() {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct FixtureRoom {
        id: String,
        name: String,
        members: Vec<String>,
        has_stream: bool,
        in_this_room: bool,
        pinned: bool,
    }
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct HeroCase {
        name: String,
        friends: Vec<String>,
        rooms: Vec<FixtureRoom>,
        expected_hero: Option<String>,
        expected_rest: Vec<String>,
    }
    #[derive(serde::Deserialize)]
    struct Fixtures {
        hero_cases: Vec<HeroCase>,
    }

    let fx: Fixtures =
        serde_json::from_str(include_str!("../../../../../shared/fixtures/home-sections.json"))
            .expect("shared/fixtures/home-sections.json must parse");

    let to_discover = |rooms: &[FixtureRoom]| -> Vec<DiscoverRoom> {
        rooms
            .iter()
            .map(|r| DiscoverRoom {
                id: r.id.clone(),
                name: r.name.clone(),
                topic: None,
                image: None,
                active_members: r.members.iter().map(|m| (m.clone(), None)).collect(),
                has_stream: r.has_stream,
                in_this_room: r.in_this_room,
                persistent: true,
                closed: None,
                pinned: r.pinned,
            })
            .collect()
    };

    for case in &fx.hero_cases {
        let friends: HashSet<String> = case.friends.iter().map(|s| s.to_lowercase()).collect();
        let rooms = to_discover(&case.rooms);
        let (hero, rest) = split_hero_and_discover(&rooms, &friends);
        let hero_id = hero.map(|h| h.id);
        let rest_ids: Vec<String> = rest.into_iter().map(|r| r.id).collect();
        assert_eq!(hero_id, case.expected_hero, "hero mismatch in {}", case.name);
        assert_eq!(rest_ids, case.expected_rest, "rest mismatch in {}", case.name);
    }
}

#[test]
fn zero_friend_voice_hero_shows_only_for_signed_in_synced_users_with_zero_friends() {
    assert!(should_show_zero_friend_voice_hero(false, true, false));
    assert!(!should_show_zero_friend_voice_hero(true, true, false));
    assert!(!should_show_zero_friend_voice_hero(false, false, false));
    assert!(!should_show_zero_friend_voice_hero(false, true, true));
}

#[test]
fn friend_voice_notification_caps_to_once_per_evening_and_respects_guards() {
    use crate::store::{NotifySettings, PresenceStatus};
    use crate::ui::notify::{FRIEND_VOICE_EVENING_COOLDOWN_SECS, should_announce_friend_voice};
    use std::time::{Duration, Instant};

    let t0 = Instant::now();
    let ok = should_announce_friend_voice(
        true,
        PresenceStatus::Online,
        false,
        false,
        false,
        false,
        None,
        Some("Chill"),
        Some("https://hub.rooftop.gg"),
        t0,
        None,
        None,
    );
    assert!(ok);

    // Second friend joining within 6 hours is suppressed by the evening cap.
    assert!(!should_announce_friend_voice(
        true,
        PresenceStatus::Online,
        false,
        false,
        false,
        false,
        None,
        Some("Gaming"),
        Some("https://hub.rooftop.gg"),
        t0 + Duration::from_secs(FRIEND_VOICE_EVENING_COOLDOWN_SECS - 1),
        Some(t0),
        None,
    ));
    assert!(should_announce_friend_voice(
        true,
        PresenceStatus::Online,
        false,
        false,
        false,
        false,
        None,
        Some("Gaming"),
        Some("https://hub.rooftop.gg"),
        t0 + Duration::from_secs(FRIEND_VOICE_EVENING_COOLDOWN_SECS),
        Some(t0),
        None,
    ));

    // AFK rooms, already in voice, busy, room hops, muted, official, reconnect quiet, or opted-out are all blocked.
    assert!(!should_announce_friend_voice(false, PresenceStatus::Online, false, false, false, false, None, Some("Chill"), Some("https://hub.rooftop.gg"), t0, None, None));
    assert!(!should_announce_friend_voice(true, PresenceStatus::Busy, false, false, false, false, None, Some("Chill"), Some("https://hub.rooftop.gg"), t0, None, None));
    assert!(!should_announce_friend_voice(true, PresenceStatus::Online, true, false, false, false, None, Some("Chill"), Some("https://hub.rooftop.gg"), t0, None, None));
    assert!(!should_announce_friend_voice(true, PresenceStatus::Online, false, true, false, false, None, Some("Chill"), Some("https://hub.rooftop.gg"), t0, None, None));
    assert!(!should_announce_friend_voice(true, PresenceStatus::Online, false, false, true, false, None, Some("Chill"), Some("https://hub.rooftop.gg"), t0, None, None));
    assert!(!should_announce_friend_voice(true, PresenceStatus::Online, false, false, false, true, None, Some("Chill"), Some("https://hub.rooftop.gg"), t0, None, None));
    assert!(!should_announce_friend_voice(true, PresenceStatus::Online, false, false, false, false, Some("Lobby"), Some("Chill"), Some("https://hub.rooftop.gg"), t0, None, None));
    assert!(!should_announce_friend_voice(true, PresenceStatus::Online, false, false, false, false, None, Some("AFK"), Some("https://hub.rooftop.gg"), t0, None, None));
    assert!(!should_announce_friend_voice(true, PresenceStatus::Online, false, false, false, false, None, Some("Chill"), Some("https://hub.rooftop.gg"), t0, None, Some(t0 + Duration::from_secs(30))));

    // Backward-compatible deserialization: legacy NotifySettings JSON without `friend_voice` defaults to enabled.
    let legacy: NotifySettings = serde_json::from_str(r#"{"friends":false}"#).expect("legacy notify settings parse");
    assert!(legacy.friend_voice);
    assert!(!legacy.friends);
    let opted_out: NotifySettings = serde_json::from_str(r#"{"friend_voice":false}"#).expect("opt-out notify settings parse");
    assert!(!opted_out.friend_voice);
}
