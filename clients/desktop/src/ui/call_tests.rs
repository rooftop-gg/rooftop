use super::*;

#[test]
fn who_stays_in_the_call_we_leave_reads_like_a_sentence() {
    let w = Words::new(Lang::Fr);
    let n = |xs: &[&str]| xs.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    assert_eq!(names_list(&n(&[]), w), "");
    assert_eq!(names_list(&n(&["Nora"]), w), "Nora");
    assert_eq!(names_list(&n(&["Nora", "Liam"]), w), "Nora et Liam");
    assert_eq!(names_list(&n(&["Nora", "Liam", "Nox"]), w), "Nora, Liam et Nox");
    assert_eq!(names_list(&n(&["Nora", "Liam", "Nox", "Ayk", "Mila"]), w), "Nora, Liam, Nox et 2 autres");
    assert_eq!(names_list(&n(&["Nora", "Liam", "Nox", "Ayk"]), w), "Nora, Liam, Nox et 1 autre", "one more is singular, as on the web");
}

#[test]
fn you_glow_from_your_mic_and_others_from_livekit() {
    let peer = |id: &str, speaking: bool| LivePeer {
        id: id.into(),
        name: id.into(),
        speaking,
        sharing_screen: false,
        has_screen_audio: false,
        cam_on: false,
    };
    let peers = vec![peer("bob", true), peer("ana", false)];
    // You: your mic decides, LiveKit's list (which never holds you) does not.
    assert!(person_speaking("me", true, true, false, &peers));
    assert!(!person_speaking("me", true, false, false, &peers));
    assert!(!person_speaking("me", true, true, true, &peers), "muted never glows");
    assert!(!person_speaking("bob", true, false, false, &peers), "is_me wins over the list");
    // Others: the received state decides, your mic does not.
    assert!(person_speaking("bob", false, false, false, &peers));
    assert!(!person_speaking("ana", false, true, false, &peers));
    assert!(!person_speaking("zoe", false, true, false, &peers));
}

#[test]
fn a_declined_call_stays_joinable_while_someone_is_in_it() {
    let mut calls = HashMap::new();
    apply_call_state(&mut calls, "lea-id".into(), vec!["lea-id".into()]);
    assert_eq!(joinable_call(&calls, "lea-id", false), 1);
    assert_eq!(joinable_call(&calls, "lea-id", true), 0, "nothing to join once in it");
    assert_eq!(joinable_call(&calls, "zoe-id", false), 0);
    apply_call_state(&mut calls, "lea-id".into(), Vec::new());
    assert_eq!(joinable_call(&calls, "lea-id", false), 0, "the call is over");
}

#[test]
fn call_started_at_syncs_and_clears_with_active_calls_and_channel_deserializes() {
    let mut started = HashMap::new();
    apply_call_started_at(&mut started, "lea-id", false, Some(1_750_000_010_000));
    assert_eq!(started.get("lea-id").copied(), Some(1_750_000_010_000));
    apply_call_started_at(&mut started, "lea-id", false, Some(1_750_000_025_000));
    assert_eq!(started.get("lea-id").copied(), Some(1_750_000_025_000));
    apply_call_started_at(&mut started, "lea-id", true, None);
    assert_eq!(started.get("lea-id"), None);

    let ch_with: crate::protocol::Channel = serde_json::from_str(
        r#"{"id":"v1","name":"Lounge","kind":"voice","position":1,"voiceStartedAt":1750000010000}"#,
    )
    .expect("channel with voiceStartedAt");
    assert_eq!(ch_with.voice_started_at, Some(1_750_000_010_000));

    let ch_without: crate::protocol::Channel = serde_json::from_str(
        r#"{"id":"v2","name":"AFK","kind":"voice","position":2}"#,
    )
    .expect("channel without voiceStartedAt");
    assert_eq!(ch_without.voice_started_at, None);
}

#[test]
fn voice_media_ready_heals_livekit_desync_after_aborted_room_switch() {
    // Live in Lobby (`4c5b08b4`), tried switching to `a47c98be` (no MediaPass received),
    // then returned to Lobby where server saw `entering = false` and sent no new pass.
    let mut lk_connected = false;
    assert_eq!(
        resolve_voice_media_ready(Some("4c5b08b4"), &mut lk_connected, Some("4c5b08b4")),
        VoiceMediaReady::Ready
    );
    assert!(lk_connected, "returning to still-connected LiveKit room must heal livekit_connected");

    // Genuinely switching to a different room whose LiveKit handshake has not finished yet.
    let mut lk_connected = false;
    assert_eq!(
        resolve_voice_media_ready(Some("a47c98be"), &mut lk_connected, Some("4c5b08b4")),
        VoiceMediaReady::Connecting
    );
    assert!(!lk_connected);

    // Not in any voice room: never report Ready/Connecting and clear stale flag.
    let mut lk_connected = true;
    assert_eq!(
        resolve_voice_media_ready(None, &mut lk_connected, Some("4c5b08b4")),
        VoiceMediaReady::NotInVoice
    );
    assert!(!lk_connected);
}

#[test]
fn net_event_routing_isolates_active_and_parked_connections() {
    // Connected on hub (conn 1), no parked space.
    assert_eq!(route_net_event(1, 1, None), NetEventRoute::Active);
    assert_eq!(route_net_event(0, 0, None), NetEventRoute::Drop);
    assert_eq!(route_net_event(0, 1, Some(0)), NetEventRoute::Drop);

    // Parked hub (1) and switched to second space (2): hub event queued before async Park still routes to Parked.
    assert_eq!(route_net_event(1, 2, Some(1)), NetEventRoute::Parked);
    assert_eq!(route_net_event(2, 2, Some(1)), NetEventRoute::Active);
    assert_eq!(route_net_event(99, 2, Some(1)), NetEventRoute::Drop);

    // Returned to hub (1): late Member(voice: None) from second space (2) is dropped instead of overwriting hub state,
    // while an in-flight hub (1) event queued before async Unpark routes straight to Active.
    assert_eq!(route_net_event(2, 1, None), NetEventRoute::Drop);
    assert_eq!(route_net_event(1, 1, None), NetEventRoute::Active);

    // Rapid A(1) -> B(2) -> A(3) without voice drops stale A(1) and B(2).
    assert_eq!(route_net_event(1, 3, None), NetEventRoute::Drop);
    assert_eq!(route_net_event(2, 3, None), NetEventRoute::Drop);
    assert_eq!(route_net_event(3, 3, None), NetEventRoute::Active);

    // Signed out / disconnected drops all prior connection IDs.
    assert_eq!(route_net_event(3, 0, None), NetEventRoute::Drop);

    // Monotonic counter never yields the `0` disconnected sentinel on wrap.
    let mut g = u64::MAX;
    assert_eq!(next_server_conn_id(&mut g), 1);
    assert_eq!(next_server_conn_id(&mut g), 2);

    // Warm foreground pool routing isolates warm server events from active and parked voice sockets.
    assert_eq!(route_net_event_with_warm(10, 10, Some(20), &[30, 40]), NetEventRoute::Active);
    assert_eq!(route_net_event_with_warm(20, 10, Some(20), &[30, 40]), NetEventRoute::Parked);
    assert_eq!(route_net_event_with_warm(30, 10, Some(20), &[30, 40]), NetEventRoute::Warm(0));
    assert_eq!(route_net_event_with_warm(40, 10, Some(20), &[30, 40]), NetEventRoute::Warm(1));
    assert_eq!(route_net_event_with_warm(99, 10, Some(20), &[30, 40]), NetEventRoute::Drop);
}

#[test]
fn voice_is_elsewhere_matches_active_call_state() {
    assert!(!voice_is_elsewhere(None, None, "vc-1"));
    assert!(!voice_is_elsewhere(Some("vc-1"), Some("vc-1"), "vc-1"));
    assert!(voice_is_elsewhere(Some("vc-1"), Some("vc-1"), "vc-2"));
    // Active voice on another server (even with colliding channel ID).
    assert!(voice_is_elsewhere(Some("vc-1"), None, "vc-1"));
    assert!(voice_is_elsewhere(Some("vc-1"), None, "vc-2"));
    // Active DM call (active_voice_channel is Some, server_voice_here is None).
    assert!(voice_is_elsewhere(Some("dm-alice"), None, "vc-1"));
}

#[test]
fn voice_refusal_codes_drop_rejected_joins_without_killing_unrelated_calls() {
    assert!(should_leave_voice_on_server_error("call_full", true, false));
    assert!(should_leave_voice_on_server_error("call_full", true, true));
    assert!(should_leave_voice_on_server_error("no_media", true, false));
    assert!(should_leave_voice_on_server_error("banned_room", true, false));
    assert!(should_leave_voice_on_server_error("no_guests", true, false));
    assert!(should_leave_voice_on_server_error("private_room", true, false));
    // Already live in Room A: a chat `banned_room` in Room B must not kick us from Room A.
    assert!(!should_leave_voice_on_server_error("banned_room", true, true));
    assert!(!should_leave_voice_on_server_error("no_guests", true, true));
    assert!(!should_leave_voice_on_server_error("private_room", true, true));
    assert!(!should_leave_voice_on_server_error("forbidden", true, false));
    assert!(!should_leave_voice_on_server_error("call_full", false, false));

    assert!(should_leave_voice_on_home_error("full", true, false));
    assert!(should_leave_voice_on_home_error("no_media", true, true));
    assert!(should_leave_voice_on_home_error("friends", true, false));
    assert!(!should_leave_voice_on_home_error("friends", true, true));
    assert!(!should_leave_voice_on_home_error("slow", true, false));
    assert!(!should_leave_voice_on_home_error("full", false, false));
}

#[test]
fn voice_reconnect_quiet_suppresses_known_peers_once_until_expiry() {
    let now = Instant::now();
    let mut quiet = VoiceReconnectQuiet {
        channel: "lounge".into(),
        peers: ["heri".to_string(), "mat".to_string()].into_iter().collect(),
        until: now + Duration::from_secs(5),
    };
    // First re-announcement of a known peer in the same channel is suppressed.
    assert!(quiet.consume("lounge", "heri", now + Duration::from_secs(1)));
    // Second arrival of the same peer is no longer suppressed (real leave + rejoin).
    assert!(!quiet.consume("lounge", "heri", now + Duration::from_secs(2)));
    // Brand-new peer in the same channel is never suppressed.
    assert!(!quiet.consume("lounge", "alice", now + Duration::from_secs(2)));
    // Different channel is never suppressed.
    assert!(!quiet.consume("other", "mat", now + Duration::from_secs(2)));
    // After expiry, remaining peers chime again.
    assert!(!quiet.consume("lounge", "mat", now + Duration::from_secs(6)));
    // Before expiry, remaining known peer is suppressed once.
    assert!(quiet.consume("lounge", "mat", now + Duration::from_secs(3)));
}

#[test]
fn live_media_call_kept_on_same_sfu_url_but_migrated_on_region_change() {
    // Signaling WS reconnect on the exact same channel and same regional SFU URL keeps the active call.
    assert!(should_keep_live_media_call(
        true,
        Some("v1"),
        Some("wss://new.rooftop.gg/media"),
        "v1",
        "wss://new.rooftop.gg/media",
    ));
    // Mid-call voice region change sends a fresh MediaPass for the same channel with a NEW SFU URL:
    // Desktop MUST NOT short-circuit and MUST migrate cleanly to the new node.
    assert!(!should_keep_live_media_call(
        true,
        Some("v1"),
        Some("wss://new.rooftop.gg/media"),
        "v1",
        "wss://media-tyo.rooftop.gg",
    ));
    // Different channel or disconnected call never short-circuits.
    assert!(!should_keep_live_media_call(
        true,
        Some("v1"),
        Some("wss://media-tyo.rooftop.gg"),
        "v2",
        "wss://media-tyo.rooftop.gg",
    ));
    assert!(!should_keep_live_media_call(
        false,
        Some("v1"),
        Some("wss://media-tyo.rooftop.gg"),
        "v1",
        "wss://media-tyo.rooftop.gg",
    ));
    assert!(!should_keep_live_media_call(
        true,
        Some("v1"),
        None,
        "v1",
        "wss://media-tyo.rooftop.gg",
    ));
}
