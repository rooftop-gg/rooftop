use super::*;
use rooftop_core::store::enforce_clips_storage_cap;

#[test]
fn nothing_is_captured_after_stop_and_a_second_stop_is_empty() {
    let rec = CallRecorder::new(false, 15);
    rec.start_recording();
    rec.push_mixed_block(&[0.1; 480]);
    let session = rec.take_session_for_save();
    assert_eq!(session.chunks_48k.iter().map(Vec::len).sum::<usize>(), 480);
    assert!(!rec.is_recording());

    rec.push_mixed_block(&[0.1; 480]);
    assert_eq!(rec.duration_secs(), 0);
    let again = rec.take_session_for_save();
    assert!(again.chunks_48k.is_empty(), "a second stop must not save anything");
}

#[test]
fn peer_recorders_follow_arrival_renewal_departure_and_expiry() {
    let t0 = Instant::now();
    let mut peers = PeerRecorders::default();
    assert!(peers.on_signal("id-a", "Alice", true, t0), "first on = started");
    assert!(
        !peers.on_signal("id-a", "Alice", true, t0 + REC_ANNOUNCE_EVERY),
        "renewal is silent"
    );
    assert_eq!(peers.names(), vec!["Alice".to_string()]);

    assert!(!peers.expire(t0 + REC_PEER_TTL + Duration::from_secs(1)));
    assert!(peers.expire(t0 + REC_ANNOUNCE_EVERY + REC_PEER_TTL + Duration::from_secs(1)));
    assert!(peers.names().is_empty());

    peers.on_signal("id-a", "Alice", true, t0);
    peers.on_signal("id-b", "Bob", true, t0);
    peers.retain_present(|id| id == "id-b");
    assert_eq!(peers.names(), vec!["Bob".to_string()]);
    peers.on_signal("id-b", "Bob", false, t0);
    assert!(peers.names().is_empty());
}

#[test]
fn ttl_leaves_room_for_a_late_announce() {
    assert!(REC_PEER_TTL >= REC_ANNOUNCE_EVERY * 2);
}

#[test]
fn rec_signal_round_trips_and_ignores_other_payloads() {
    let p = rec_signal_payload(true, "Nico");
    assert_eq!(parse_rec_signal(&p), Some((true, Some("Nico".to_string()))));
    let p = rec_signal_payload(true, "false");
    assert_eq!(parse_rec_signal(&p).map(|(on, _)| on), Some(true));
    assert_eq!(parse_rec_signal(&serde_json::json!({ "on": false })), Some((false, None)));
    assert_eq!(parse_rec_signal(&serde_json::json!({ "x": 1 })), None);
}

#[test]
fn encodes_ogg_opus_with_30x_compression_and_decodes_cleanly() {
    let rec = CallRecorder::new(true, 15);
    rec.start_recording_in_room(
        Some("https://squad.rooftop.gg".into()),
        Some("squad".into()),
        Some("Squad".into()),
        false,
    );
    let block: Vec<f32> = (0..480)
        .map(|i| (2.0 * std::f32::consts::PI * 440.0 * (i as f32 / SAMPLE_RATE as f32)).sin() * 0.4)
        .collect();
    // Push 10 seconds (1000 x 10 ms blocks = 480,000 samples @ 48 kHz; raw 48k WAV would be 960 KB).
    for _ in 0..1000 {
        rec.push_mixed_block(&block);
    }
    assert_eq!(rec.duration_secs(), 10);

    let session = rec.take_session_for_save();
    let tmp = std::env::temp_dir().join(format!("rooftop-rec-opus-test-{}", std::process::id()));
    let clip = write_session_opus_in_dir("Test Opus", session, &tmp)
        .expect("ogg opus clip saved");
    assert!(clip.path.ends_with(".ogg"));
    assert_eq!(clip.duration_secs, 10);
    // Raw 48 kHz mono WAV for 10 s is 960,044 bytes; 48 kbps fullband Opus must be < 80 KB (>12x smaller).
    assert!(
        clip.size_bytes < 80_000,
        "10s 48kbps Ogg/Opus must be < 80 KB, got {} bytes",
        clip.size_bytes
    );
    // Extrapolated 90-minute size must be strictly under 45 MB!
    let projected_90min_bytes = clip.size_bytes * 540; // 10 s * 540 = 90 min
    assert!(
        projected_90min_bytes < 45 * 1024 * 1024,
        "90-minute 48kbps Opus projection must be < 45 MB, got {} MB",
        projected_90min_bytes as f64 / 1_048_576.0
    );

    let bytes = std::fs::read(&clip.path).expect("saved ogg readable");
    assert_eq!(&bytes[0..4], b"OggS");
    // RFC 7845 OpusHead header encodes the original 48 kHz input sample rate at offset +12 from "OpusHead".
    let opus_head = bytes.windows(8).position(|w| w == b"OpusHead").expect("OpusHead present");
    let head_rate = u32::from_le_bytes(bytes[opus_head + 12..opus_head + 16].try_into().unwrap());
    assert_eq!(head_rate, SAMPLE_RATE, "call recording must encode 48 kHz fullband Opus");
    let decoded = crate::sounds::decode_clip_audio(&bytes, "ogg").expect("saved ogg must decode via sounds.rs");
    assert!(decoded.meta.duration_ms >= 9_500 && decoded.meta.duration_ms <= 10_500);
    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn storage_cap_prunes_oldest_audio_and_sidecar_files() {
    let tmp = std::env::temp_dir().join(format!("rooftop-rec-cap-test-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&tmp);
    let p_legacy = tmp.join("legacy-meeting.wav");
    let p1 = tmp.join("old.ogg");
    let s1 = tmp.join("old.segments.json");
    let p2 = tmp.join("new.ogg");
    std::fs::write(&p_legacy, vec![0u8; 5000]).unwrap();
    std::fs::write(&p1, vec![0u8; 1000]).unwrap();
    std::fs::write(&s1, vec![0u8; 500]).unwrap();
    std::fs::write(&p2, vec![0u8; 800]).unwrap();

    let mut clips = vec![
        SavedClip {
            id: "legacy-wav".into(),
            path: p_legacy.to_string_lossy().into(),
            size_bytes: 5000,
            ..Default::default()
        },
        SavedClip {
            id: "old".into(),
            path: p1.to_string_lossy().into(),
            size_bytes: 1000,
            segments_path: Some(s1.to_string_lossy().into()),
            ..Default::default()
        },
        SavedClip {
            id: "new".into(),
            path: p2.to_string_lossy().into(),
            size_bytes: 800,
            ..Default::default()
        },
    ];
    let removed = enforce_clips_storage_cap(&mut clips, 1200);
    assert_eq!(removed, 1);
    assert_eq!(clips.len(), 2, "legacy WAV must never be auto-evicted");
    assert_eq!(clips[0].id, "legacy-wav");
    assert_eq!(clips[1].id, "new");
    assert!(p_legacy.exists(), "legacy WAV file must survive cap enforcement");
    assert!(!p1.exists());
    assert!(!s1.exists());
    assert!(p2.exists());
    let _ = std::fs::remove_dir_all(&tmp);
}

/// A recording as the Studio left it in the settings.
fn studio_clip(sound: &Path) -> SavedClip {
    serde_json::from_value(serde_json::json!({
        "id": "rec-90m", "title": "Réunion #Salon", "path": sound.to_string_lossy(), "duration_secs": 5400,
        "size_bytes": 16, "created_at": 1_797_300_000u64, "bookmarks": [120, 1800], "channel_name": "Salon",
        "participants": ["@Ana", "@Theo"], "quick_notes": "- Le plan est validé",
        "chat_links": [{ "at_ms": 90_000, "author": "@Theo", "text": "La vidéo", "url": "https://example.com/video" }],
        "turns": [{ "start_ms": 12_000, "end_ms": 13_000, "handle": "@Ana", "text": "On démarre" }],
        "transcript": "[00:12] @Ana : On démarre", "recap": "## Résumé\nRevue de 90 min — décision prise.",
        "recap_engine": "llm", "recap_template": "team", "stt_missed_chunks": 0, "published_to_channel": true
    }))
    .unwrap()
}

fn texts_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("rooftop-rec-text-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn what_the_studio_wrote_goes_to_a_file_beside_the_sound_once() {
    let dir = texts_dir("once");
    let voices = dir.join("rec-90m.segments.json");
    std::fs::write(&voices, "{}").unwrap();
    let mut clips = vec![studio_clip(&dir.join("rec-90m.ogg")), SavedClip { id: "new".into(), ..Default::default() }];
    clips[0].segments_path = Some(voices.to_string_lossy().into());

    assert!(keep_saved_texts(&mut clips, Lang::Fr));
    let text = dir.join("rec-90m.md");
    assert_eq!(clips[0].text_path.as_deref(), Some(&*text.to_string_lossy()));
    let said = std::fs::read_to_string(&text).unwrap();
    for part in ["Réunion #Salon", "1:30:00", "@Ana, @Theo", "décision prise", "Le plan est validé", "https://example.com/video", "- [30:00]", "On démarre"] {
        assert!(said.contains(part), "missing {part}: {said}");
    }
    assert!(!said.contains(['—', '–']) && !said.contains("Quick notes"), "{said}");
    assert!(!clips[0].has_old_text() && !voices.exists());
    assert!(clips[1].text_path.is_none(), "a clip without words gets no file");
    let kept = serde_json::to_string(&clips[0]).unwrap();
    assert!(!kept.contains("On démarre") && kept.contains("rec-90m.md"), "{kept}");

    // The next launch has nothing to do, and what the person changed in the file stays.
    std::fs::write(&text, "à moi").unwrap();
    assert!(!keep_saved_texts(&mut clips, Lang::Fr));
    assert_eq!(std::fs::read_to_string(&text).unwrap(), "à moi");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_text_never_replaces_another_file_and_is_tried_again_when_it_cannot_be_written() {
    let dir = texts_dir("again");
    std::fs::write(dir.join("rec-90m.md"), "une autre note").unwrap();
    let mut clips = vec![studio_clip(&dir.join("rec-90m.ogg"))];
    assert!(keep_saved_texts(&mut clips, Lang::Fr));
    assert_eq!(std::fs::read_to_string(dir.join("rec-90m.md")).unwrap(), "une autre note");
    assert!(clips[0].text_path.as_deref().unwrap().ends_with("rec-90m-1.md"));

    // A name the disk refuses: the words stay where they were.
    let mut clips = vec![studio_clip(&dir.join(format!("{}.ogg", "x".repeat(400))))];
    assert!(!keep_saved_texts(&mut clips, Lang::Fr));
    assert!(clips[0].has_old_text() && clips[0].text_path.is_none());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn origin_server_url_round_trips_through_saved_clip() {
    let tmp = std::env::temp_dir().join(format!("rooftop-rec-srv-test-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&tmp);
    let rec = CallRecorder::new(false, 30);
    rec.start_recording_in_room(
        Some("https://squad.rooftop.gg".into()),
        Some("room-1".into()),
        Some("Général".into()),
        false,
    );
    let block = vec![0.1f32; 4800];
    rec.push_mixed_block(&block);
    let session = rec.take_session_for_save();
    assert_eq!(session.server_url.as_deref(), Some("https://squad.rooftop.gg"));
    let clip = write_session_opus_in_dir("Test", session, &tmp).expect("clip");
    assert_eq!(clip.server_url.as_deref(), Some("https://squad.rooftop.gg"));
    let json = serde_json::to_string(&clip).unwrap();
    let parsed: SavedClip = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed.server_url.as_deref(), Some("https://squad.rooftop.gg"));
    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn no_clips_peers_are_tracked_and_clip_ring_uses_filtered_block() {
    let rec = CallRecorder::new(true, 15);
    assert!(!rec.is_peer_excluded_from_clips("peer-a"));
    rec.set_no_clips_peers(HashSet::from(["peer-a".to_string()]));
    assert!(rec.is_peer_excluded_from_clips("peer-a"));
    assert!(!rec.is_peer_excluded_from_clips("peer-b"));

    // Full recording receives rec_samples (0.5), instant clip ring receives filtered clip_samples (0.0).
    rec.start_recording();
    rec.push_mixed_blocks(&[0.5; 480], &[0.0; 480]);
    let clip_pcm = rec.snapshot_instant_clip();
    assert_eq!(clip_pcm.len(), 480);
    assert!(clip_pcm.iter().all(|&s| s == 0));
    let session = rec.take_session_for_save();
    assert!(!session.chunks_48k.is_empty());
    assert!(session.chunks_48k[0].iter().any(|&s| s > 10_000));
}

