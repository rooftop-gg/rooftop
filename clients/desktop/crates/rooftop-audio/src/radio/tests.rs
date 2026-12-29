use super::*;
use std::collections::HashSet;

#[test]
fn all_radio_presets_are_valid_and_unique() {
    let mut ids = HashSet::new();
    for p in RADIO_PRESETS {
        assert!(ids.insert(p.id), "duplicate radio preset id {}", p.id);
        assert_eq!(parse_radio_stream_url(p.url).as_deref(), Some(p.url));
        assert_eq!(find_radio_preset(p.id).map(|x| x.url), Some(p.url));
    }
}

#[test]
fn parse_radio_stream_url_matches_shared_ts_rules() {
    assert_eq!(
        parse_radio_stream_url("https://stream.nightride.fm/chillsynth.mp3").as_deref(),
        Some("https://stream.nightride.fm/chillsynth.mp3")
    );
    assert_eq!(
        parse_radio_stream_url("  https://icecast.radiofrance.fr/fip-midfi.mp3  ").as_deref(),
        Some("https://icecast.radiofrance.fr/fip-midfi.mp3")
    );
    assert_eq!(parse_radio_stream_url("http://stream.nightride.fm/chillsynth.mp3"), None);
    assert_eq!(parse_radio_stream_url("https://user:pass@stream.nightride.fm/chillsynth.mp3"), None);
    assert_eq!(parse_radio_stream_url("https://localhost/stream.mp3"), None);
    assert_eq!(parse_radio_stream_url("https://127.0.0.1/stream.mp3"), None);
    assert_eq!(parse_radio_stream_url("https://10.0.0.5/stream.mp3"), None);
    assert_eq!(parse_radio_stream_url("https://192.168.1.2/stream.mp3"), None);
    assert_eq!(parse_radio_stream_url("https://169.254.169.254/latest"), None);
    assert_eq!(parse_radio_stream_url("https://[::1]/stream.mp3"), None);
    assert_eq!(parse_radio_stream_url("https://www.youtube.com/watch?v=rFZHOHl-L8A"), None);
    assert_eq!(parse_radio_stream_url("https://youtu.be/rFZHOHl-L8A"), None);
}

#[test]
fn icy_demuxer_strips_metadata_and_extracts_stream_title_across_split_chunks() {
    let mut demux = IcyDemuxer::new(8);
    let mut wire = Vec::new();
    wire.extend_from_slice(b"ABCDEFGH"); // 8 bytes audio
    let meta = b"StreamTitle='Lofi Girl - Midnight Rain';\0\0\0\0\0\0\0\0"; // 48 bytes = 3 * 16
    assert_eq!(meta.len(), 48);
    wire.push(3u8);
    wire.extend_from_slice(meta);
    wire.extend_from_slice(b"12345678"); // 8 bytes audio
    wire.push(0u8); // empty metadata block
    wire.extend_from_slice(b"XYZ");

    let mut out = Vec::new();
    let mut found_title = None;
    for chunk in wire.chunks(5) {
        if let Some(t) = demux.push(chunk, &mut out) {
            found_title = Some(t);
        }
    }
    assert_eq!(out, b"ABCDEFGH12345678XYZ");
    assert_eq!(found_title.as_deref(), Some("Lofi Girl - Midnight Rain"));
}

#[test]
fn streaming_pipe_decodes_real_mp3_bytes_into_48khz_stereo_ring() {
    let mp3_bytes: &[u8] = include_bytes!("../../../../../../clients/web/runtime/sounds/join.mp3");
    let player = RadioPlayer::new(0.8);
    let session_gen = {
        let mut st = player.state.lock();
        st.generation = 1;
        player.generation.store(1, Ordering::Release);
        st.status = RadioStatus::Connecting;
        st.primed = true;
        st.generation
    };
    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(64);
    let feeder = std::thread::spawn(move || {
        for chunk in mp3_bytes.chunks(512) {
            if tx.send(chunk.to_vec()).is_err() {
                break;
            }
        }
    });
    let ok = decode_stream_into_ring(player.clone(), session_gen, rx, "mp3");
    feeder.join().unwrap();
    assert!(ok, "live PipeReader must decode real MP3 bytes");
    assert!(!player.ring.lock().is_empty());

    let mut out_l = vec![0.0f32; 2048];
    let mut out_r = vec![0.0f32; 2048];
    player.pull_stereo(&mut out_l, &mut out_r, false);
    let peak = out_l.iter().chain(out_r.iter()).fold(0.0f32, |m, &x| m.max(x.abs()));
    assert!(peak > 0.005, "expected non-silent decoded stereo radio output, peak={peak}");

    // Deafened drains the ring silently
    let mut deaf_l = vec![0.0f32; 256];
    let mut deaf_r = vec![0.0f32; 256];
    player.pull_stereo(&mut deaf_l, &mut deaf_r, true);
    assert!(deaf_l.iter().all(|&x| x == 0.0) && deaf_r.iter().all(|&x| x == 0.0));
}

#[test]
fn public_ip_guard_blocks_private_loopback_and_link_local() {
    assert!(is_public_ip("1.1.1.1".parse().unwrap()));
    assert!(is_public_ip("2606:4700:4700::1111".parse().unwrap()));
    assert!(!is_public_ip("127.0.0.1".parse().unwrap()));
    assert!(!is_public_ip("10.0.0.1".parse().unwrap()));
    assert!(!is_public_ip("172.16.5.1".parse().unwrap()));
    assert!(!is_public_ip("192.168.1.5".parse().unwrap()));
    assert!(!is_public_ip("169.254.169.254".parse().unwrap()));
    assert!(!is_public_ip("100.64.0.1".parse().unwrap()));
    assert!(!is_public_ip("::1".parse().unwrap()));
    assert!(!is_public_ip("fe80::1".parse().unwrap()));
    assert!(!is_public_ip("fc00::1".parse().unwrap()));
    assert!(!is_public_ip("::ffff:127.0.0.1".parse().unwrap()));
    assert!(!is_public_ip("64:ff9b::192.168.1.1".parse().unwrap()));
    assert!(!is_public_ip("64:ff9b::127.0.0.1".parse().unwrap()));
    assert!(!is_public_ip("64:ff9b:1::51.158.69.136".parse().unwrap()));
    assert!(is_public_ip("64:ff9b::51.158.69.136".parse().unwrap()));
    assert!(is_public_ip("64:ff9b::9835:6f1f".parse().unwrap()));
    assert!(!is_public_ip("2002:c0a8:0101::1".parse().unwrap()));
}

#[test]
fn listening_to_room_b_keeps_playing_while_in_voice_in_room_a() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let radio_b = RadioState {
        url: "https://icecast.radiofrance.fr/fipjazz-midfi.mp3".into(),
        preset_id: Some("fip-jazz".into()),
        title: "FIP Jazz · Café".into(),
        genre: Some("Jazz Café".into()),
        by: "Alex".into(),
        host_only: Some(false),
        started_at: 1,
    };
    let mk = |id: &str, name: &str, radio: Option<RadioState>| Channel {
        id: id.into(),
        text_id: None,
        name: name.into(),
        kind: "voice".into(),
        position: 0,
        category_id: None,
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
        radio,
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
    let channels = vec![mk("A", "Gaming", None), mk("B", "Music", Some(radio_b.clone()))];
    let player = RadioPlayer::new(0.4);
    // User is already in voice in room A
    player.sync_rooms(rt.handle(), &channels, Some("A"));
    // User clicks "Listen in background" on room B (without launching real network by inspecting state right after tune + steady-state sync)
    {
        let mut st = player.state.lock();
        st.room_id = Some("B".into());
        st.room_name = "Music".into();
        st.radio = Some(radio_b.clone());
        st.status = RadioStatus::Playing;
    }
    // Repeated steady-state syncs while in voice in A must NOT stop or overwrite room B's radio!
    player.sync_rooms(rt.handle(), &channels, Some("A"));
    player.sync_rooms(rt.handle(), &channels, Some("A"));
    let snap = player.snapshot();
    assert_eq!(snap.room_id.as_deref(), Some("B"));
    assert_eq!(snap.radio.as_ref().map(|r| r.url.as_str()), Some(radio_b.url.as_str()));

    // Optimistic switch in room B to a new station must NOT bounce back to the old station before server echo arrives
    let radio_b2 = RadioState {
        url: "https://icecast.radiofrance.fr/fip-midfi.mp3".into(),
        preset_id: Some("fip".into()),
        title: "FIP · Radio France".into(),
        genre: Some("Éclectique".into()),
        by: "Alex".into(),
        host_only: Some(false),
        started_at: 2,
    };
    {
        let mut st = player.state.lock();
        st.radio = Some(radio_b2.clone());
        st.optimistic_target = Some((radio_b2.url.clone(), Instant::now() + Duration::from_secs(3)));
    }
    // Server still shows old radio_b -> must hold radio_b2 cleanly without reverting
    player.sync_rooms(rt.handle(), &channels, Some("A"));
    assert_eq!(player.snapshot().radio.as_ref().map(|r| r.url.as_str()), Some(radio_b2.url.as_str()));

    // Once server echoes radio_b2, optimistic_target clears; if someone later switches to a custom 3rd-party URL,
    // auto-follow stops cleanly (requiring explicit user click on "Listen") instead of silently contacting it.
    let ch_echoed = vec![mk("A", "Gaming", None), mk("B", "Music", Some(radio_b2.clone()))];
    player.sync_rooms(rt.handle(), &ch_echoed, Some("A"));
    assert!(player.state.lock().optimistic_target.is_none());

    let custom_radio = RadioState {
        url: "https://custom.example.org/stream.mp3".into(),
        preset_id: None,
        title: "Custom Stream".into(),
        genre: None,
        by: "Other".into(),
        host_only: Some(false),
        started_at: 3,
    };
    let ch_custom = vec![mk("A", "Gaming", None), mk("B", "Music", Some(custom_radio))];
    player.sync_rooms(rt.handle(), &ch_custom, Some("A"));
    assert_eq!(player.snapshot().room_id, None, "remote switch to custom 3rd-party URL must not auto-connect silently");
    player.stop_all();
}

#[test]
fn leaving_voice_stops_room_radio_and_local_opt_out_survives_station_switches() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let lofi = RadioState {
        url: "https://play.streamafrica.net/lofiradio".into(),
        preset_id: Some("lofi".into()),
        title: "Lo-Fi Radio · Chill Beats".into(),
        genre: Some("Lo-Fi".into()),
        by: "Alex".into(),
        host_only: Some(true),
        started_at: 1,
    };
    let fip = RadioState {
        url: "https://icecast.radiofrance.fr/fip-midfi.mp3".into(),
        preset_id: Some("fip".into()),
        title: "FIP · Radio France".into(),
        genre: Some("Éclectique".into()),
        by: "Alex".into(),
        host_only: Some(true),
        started_at: 2,
    };
    let mk = |id: &str, name: &str, radio: Option<RadioState>| Channel {
        id: id.into(),
        text_id: None,
        name: name.into(),
        kind: "voice".into(),
        position: 0,
        category_id: None,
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
        radio,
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
    let player = RadioPlayer::new(0.4);
    let ch_lofi = vec![mk("A", "Chill", Some(lofi.clone()))];
    // Simulating tuned in voice room A
    {
        let mut st = player.state.lock();
        st.last_voice_channel = Some("A".into());
        st.room_id = Some("A".into());
        st.room_name = "Chill".into();
        st.radio = Some(lofi.clone());
        st.status = RadioStatus::Playing;
    }
    // Hanging up from voice room A MUST stop A's radio immediately
    player.sync_rooms(rt.handle(), &ch_lofi, None);
    assert_eq!(player.snapshot().room_id, None, "leaving voice must stop the room's radio");

    // Re-join voice room A, then locally mute/disconnect ("Couper pour moi")
    {
        let mut st = player.state.lock();
        st.last_voice_channel = Some("A".into());
        st.room_id = Some("A".into());
        st.room_name = "Chill".into();
        st.radio = Some(lofi.clone());
        st.status = RadioStatus::Playing;
    }
    player.disconnect_local();
    assert_eq!(player.snapshot().room_id, None);
    // Host switches station from Lo-Fi to FIP while user is still in voice room A: must STAY silent!
    let ch_fip = vec![mk("A", "Chill", Some(fip.clone()))];
    player.sync_rooms(rt.handle(), &ch_fip, Some("A"));
    assert_eq!(player.snapshot().room_id, None, "local opt-out must persist across station switches in the same room");

    // Optimistic start followed immediately by stop_room must silence playback immediately
    {
        let mut st = player.state.lock();
        st.room_id = Some("A".into());
        st.room_name = "Chill".into();
        st.radio = Some(fip.clone());
        st.optimistic_target = Some((fip.url.clone(), Instant::now() + Duration::from_secs(3)));
        st.status = RadioStatus::Connecting;
    }
    player.stop_room("A");
    assert_eq!(player.snapshot().room_id, None, "stop_room must stop immediately even during optimistic window");
    assert!(player.state.lock().optimistic_target.is_none());

    // Strict opt-in: joining a voice room with an active curated preset radio or peeking it
    // must NEVER auto-tune until the user explicitly clicks Listen.
    let fresh = RadioPlayer::new(0.4);
    let ch_active = vec![mk("A", "Chill", Some(lofi.clone())), mk("B", "Study", Some(fip.clone()))];
    fresh.sync_rooms(rt.handle(), &ch_active, None);
    assert_eq!(fresh.snapshot().room_id, None, "peeking a room with radio must never auto-play");
    fresh.sync_rooms(rt.handle(), &ch_active, Some("A"));
    assert_eq!(fresh.snapshot().room_id, None, "joining voice room A with radio must never auto-play");
    fresh.sync_rooms(rt.handle(), &ch_active, Some("B"));
    assert_eq!(fresh.snapshot().room_id, None, "switching to voice room B with radio must never auto-play");
}
