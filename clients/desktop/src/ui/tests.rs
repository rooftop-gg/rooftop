use super::*;
use std::path::PathBuf;

#[test]
fn voice_rooms_never_own_a_paired_text_channel() {
    let channels: Vec<Channel> = serde_json::from_str(
        r#"[{"id":"t0","name":"Lobby","kind":"text","position":1},{"id":"v1","name":"Room with Heri","kind":"voice","position":2,"textId":"t1"},{"id":"t1","name":" room with heri ","kind":"text","position":3},{"id":"v2","name":"Donjon","kind":"voice","position":4}]"#,
    )
    .unwrap();
    assert_eq!(own_text_in(&channels, "v1"), None);
    assert_eq!(own_text_in(&channels, "v2"), None);
    assert_eq!(own_text_in(&channels, "t0"), None);
}

#[test]
fn room_text_in_returns_only_standalone_text_channels() {
    let channels: Vec<Channel> = serde_json::from_str(
        r#"[{"id":"general","name":"general","kind":"text","position":1},{"id":"lounge","name":"Lounge","kind":"voice","position":2,"closed":true},{"id":"raid","name":"Raid","kind":"voice","position":3,"textId":"raid-t"},{"id":"raid-t","name":"raid","kind":"text","position":4}]"#,
    )
    .unwrap();
    assert_eq!(room_text_in(&channels, "lounge"), None);
    assert_eq!(room_text_in(&channels, "raid"), None);
    assert_eq!(room_text_in(&channels, "general").as_deref(), Some("general"));
    assert_eq!(room_text_in(&channels, "raid-t").as_deref(), Some("raid-t"));
}

#[test]
fn same_name_voice_and_text_channels_stay_strictly_independent() {
    let channels: Vec<Channel> = serde_json::from_str(
        r#"[{"id":"pub-t","name":"Raid","kind":"text","position":1},{"id":"priv-t","name":"Raid","kind":"text","position":2,"owner":"m1"},{"id":"pub","name":"Raid","kind":"voice","position":3,"textId":"pub-t"},{"id":"priv","name":"Raid","kind":"voice","position":4,"owner":"m1","closed":true,"textId":"priv-t"},{"id":"bare","name":"Raid","kind":"voice","position":5}]"#,
    )
    .unwrap();
    assert_eq!(room_text_in(&channels, "pub"), None);
    assert_eq!(room_text_in(&channels, "priv"), None);
    assert_eq!(room_text_in(&channels, "bare"), None);
    assert_eq!(room_text_in(&channels, "pub-t").as_deref(), Some("pub-t"));
    assert_eq!(room_text_in(&channels, "priv-t").as_deref(), Some("priv-t"));
}

#[test]
fn a_refused_edit_or_deletion_is_said_in_words() {
    let w = Words::new(crate::i18n::Lang::Fr);
    for code in ["forbidden", "bad", "closed", "banned_room", "readonly", "friends"] {
        let text = msg_action_refusal_text(MsgAction::Edit, code, w).expect(code);
        assert!(!text.contains(code), "{code} said raw");
    }
    assert!(msg_action_refusal_text(MsgAction::Delete, "forbidden", w).is_some());
    assert!(msg_action_refusal_text(MsgAction::Delete, "readonly", w).is_none());
    assert!(msg_action_refusal_text(MsgAction::Edit, "name_taken", w).is_none());
}

#[test]
fn prepare_staged_attachments_enforces_cap_skips_dirs_and_empty_files() {
    let dir = std::env::temp_dir().join(format!(
        "rooftop_stage_test_{}_{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let sub = dir.join("subdir");
    std::fs::create_dir_all(&sub).unwrap();

    let empty_file = dir.join("empty.txt");
    std::fs::write(&empty_file, b"").unwrap();

    let doc_a = dir.join("notes.pdf");
    std::fs::write(&doc_a, b"%PDF-1.4 sample").unwrap();

    let vid_b = dir.join("clip.mp4");
    std::fs::write(&vid_b, b"ftypmp42sample").unwrap();

    let extra_c = dir.join("overflow.txt");
    std::fs::write(&extra_c, b"extra").unwrap();

    let paths: Vec<PathBuf> = vec![
        sub.clone(),
        empty_file.clone(),
        doc_a.clone(),
        vid_b.clone(),
        extra_c.clone(),
    ];

    let batch = prepare_staged_attachments_from_paths_with_limit(&paths, 10, 2, MAX_UPLOAD_BYTES);
    let _ = std::fs::remove_dir_all(&dir);

    assert_eq!(batch.skipped_dirs, 1);
    assert_eq!(batch.skipped_empty, 1);
    assert_eq!(batch.skipped_too_big, 0);
    assert_eq!(batch.truncated, 1);
    assert_eq!(batch.items.len(), 2);

    assert_eq!(batch.items[0].id, 10);
    assert_eq!(batch.items[0].name, "notes.pdf");
    assert_eq!(batch.items[0].mime, "application/pdf");
    assert!(!batch.items[0].is_image);
    assert!(!batch.items[0].is_video);

    assert_eq!(batch.items[1].id, 11);
    assert_eq!(batch.items[1].name, "clip.mp4");
    assert_eq!(batch.items[1].mime, "video/mp4");
    assert!(!batch.items[1].is_image);
    assert!(batch.items[1].is_video);
}

#[test]
fn attachment_limits_are_the_servers() {
    let protocol = include_str!("../../../../shared/protocol/files.ts");
    assert!(protocol.contains(&format!("export const FILES_MAX = {MAX_STAGED_FILES}\n")));
    assert!(protocol.contains(&format!(
        "export const UPLOAD_MAX = {} * 1024 * 1024\n",
        MAX_UPLOAD_BYTES / 1024 / 1024
    )));
    let en = Words::new(Lang::En);
    assert_eq!(
        friendly_upload_error("upload failed (413 Payload Too Large)", en),
        "File too large for the allowed limit."
    );
}

#[test]
fn friendly_upload_error_hides_raw_http_and_json() {
    let fr = Words::new(Lang::Fr);
    let en = Words::new(Lang::En);
    assert_eq!(
        friendly_upload_error(
            r#"upload failed (415 Unsupported Media Type): {"error":"unsupported file type"}"#,
            en,
        ),
        "This file type is not accepted. Allowed: images, videos, audio, PDF, Office documents, text, ZIP and 3D models."
    );
    assert_eq!(
        friendly_upload_error("upload failed (415 Unsupported Media Type)", fr),
        "Ce type de fichier n'est pas accepté. Autorisés : images, vidéos, sons, PDF, documents Office, textes, ZIP et modèles 3D."
    );
    assert_eq!(
        friendly_upload_error("upload failed (413 Payload Too Large)", en),
        "File too large for the allowed limit."
    );
    let chained = anyhow::anyhow!("operation timed out").context("upload file");
    assert_eq!(
        friendly_upload_error(&format!("{chained:#}"), fr),
        "Envoi trop lent, réessaie."
    );
    assert_eq!(
        friendly_upload_error(&format!("{chained:#}"), en),
        "Upload timed out, try again."
    );
    assert_eq!(
        friendly_upload_error(
            r#"upload failed (422 Unprocessable Entity): {"error":"file blocked by security scan","code":"active_content"}"#,
            fr,
        ),
        "Ce PDF contient des scripts ou des fichiers cachés : il n'a pas été envoyé. Exporte-le en PDF simple, puis réessaie."
    );
    assert_eq!(
        friendly_upload_error(
            r#"upload failed (422 Unprocessable Entity): {"error":"file blocked by security scan","code":"active_content"}"#,
            en,
        ),
        "This PDF contains scripts or hidden files: it was not sent. Export it as a plain PDF, then try again."
    );
    assert_eq!(
        friendly_upload_error(
            r#"upload failed (503 Service Unavailable): {"error":"antivirus unavailable"}"#,
            fr,
        ),
        "Nous n'avons pas pu vérifier ton fichier. Le problème vient de nous et nous sommes prévenus : réessaie dans un instant."
    );
    assert_eq!(
        friendly_upload_error(
            r#"upload failed (503 Service Unavailable): {"error":"antivirus unavailable"}"#,
            en,
        ),
        "We could not check your file. The problem is on our side and we have been alerted: try again in a moment."
    );
    assert_eq!(
        friendly_upload_error("upload failed (503 Service Unavailable)", en),
        "Upload failed, try again."
    );
    assert_eq!(
        friendly_upload_error("upload failed (500 Internal Server Error): bitrate error 4012", en),
        "Upload failed, try again."
    );
    // The code decides, whatever the words beside it.
    let said = |code: &str| friendly_upload_error(&format!(r#"upload failed (422 Unprocessable Entity): {{"error":"file blocked by security scan","code":"{code}"}}"#), en);
    assert_eq!(said("malware"), "This file contains a virus: it was not sent.");
    assert!(said("archive_threat").starts_with("This file is locked, damaged or contains programs"));
    assert_eq!(said("something_new"), "File blocked by security scan.");
    // Never the green tick of a file that left.
    for lang in [en, fr] {
        for code in ["malware", "active_content", "archive_threat", "scan_unavailable"] {
            let words = friendly_upload_error(&format!(r#"{{"code":"{code}"}}"#), lang);
            assert_eq!(toast::infer_toast_meta(words).0, toast::ToastTone::Error, "{words}");
        }
    }
    assert_eq!(
        friendly_upload_error(r#"upload failed (503 Service Unavailable): {"error":"later words","code":"scan_unavailable"}"#, en),
        "We could not check your file. The problem is on our side and we have been alerted: try again in a moment."
    );
}

fn test_channel(id: &str, name: &str, kind: &str) -> Channel {
    serde_json::from_value(serde_json::json!({
        "id": id,
        "name": name,
        "kind": kind,
    }))
    .expect("minimal channel json")
}

fn parse_ts_string_union<'a>(src: &'a str, decl: &str) -> Vec<&'a str> {
    let line = src
        .lines()
        .find(|l| l.starts_with(decl))
        .unwrap_or_else(|| panic!("missing declaration {decl}"));
    let rhs = line.split_once('=').map(|(_, r)| r).unwrap_or("");
    let mut out = Vec::new();
    let mut rest = rhs;
    while let Some(start) = rest.find('\'') {
        let after = &rest[start + 1..];
        let Some(end) = after.find('\'') else { break };
        out.push(&after[..end]);
        rest = &after[end + 1..];
    }
    assert!(!out.is_empty(), "empty union for {decl}");
    out
}

#[test]
fn deleted_voice_room_leaves_call_and_blocks_stale_reconnect_loop() {
    let rooms = vec![
        test_channel("3c7101a8", "WoW Forever", "voice"),
        test_channel("965ac392", "WoW Forever", "text"),
    ];
    // Active voice room `6b00abb4` vanished from channels list -> must leave voice.
    assert!(should_leave_voice_on_channels(Some("6b00abb4"), &rooms));
    // A text channel with the same id does not satisfy a voice seat.
    assert!(should_leave_voice_on_channels(Some("965ac392"), &rooms));
    // Existing voice room stays active; idle client stays idle.
    assert!(!should_leave_voice_on_channels(Some("3c7101a8"), &rooms));
    assert!(!should_leave_voice_on_channels(None, &rooms));

    // LiveKit RoomDeleted must leave immediately without holding/retrying `voice` or `media`.
    assert_eq!(
        classify_media_disconnect(Some("6b00abb4"), "6b00abb4", true),
        MediaDisconnectAction::LeaveDeletedRoom
    );
    // Transient network disconnect on the active room holds & reconnects.
    assert_eq!(
        classify_media_disconnect(Some("3c7101a8"), "3c7101a8", false),
        MediaDisconnectAction::HoldAndReconnect
    );
    // Late disconnect from a previous room after switching rooms is ignored.
    assert_eq!(
        classify_media_disconnect(Some("3c7101a8"), "6b00abb4", true),
        MediaDisconnectAction::IgnoreStale
    );
    assert_eq!(
        classify_media_disconnect(Some("3c7101a8"), "6b00abb4", false),
        MediaDisconnectAction::IgnoreStale
    );
    // Teardown is skipped ONLY when LiveKit is already connected to a different room.
    assert!(should_skip_media_teardown(true, Some("3c7101a8"), "6b00abb4"));
    // During a room switch before B connects, A's Disconnected must still tear down A's peers/shares.
    assert!(!should_skip_media_teardown(false, None, "6b00abb4"));
    assert!(!should_skip_media_teardown(false, Some("3c7101a8"), "6b00abb4"));
    assert!(!should_skip_media_teardown(true, Some("6b00abb4"), "6b00abb4"));
}

#[test]
fn voice_bad_error_leaves_deleted_room_or_reclaims_expired_seat_once() {
    let rooms = vec![test_channel("3c7101a8", "WoW Forever", "voice")];
    // Deleted room -> leave cleanly, never loop or show raw `Serveur : bad`.
    assert_eq!(
        classify_voice_bad_error(Some("6b00abb4"), &rooms, true, false, false),
        VoiceBadErrorAction::LeaveDeletedRoom
    );
    assert_eq!(
        classify_voice_bad_error(Some("6b00abb4"), &rooms, false, true, false),
        VoiceBadErrorAction::LeaveDeletedRoom
    );
    // Existing room with pending RequestMedia after grace expiry -> reclaim seat once silently.
    assert_eq!(
        classify_voice_bad_error(Some("3c7101a8"), &rooms, true, false, false),
        VoiceBadErrorAction::ReclaimSeat
    );
    // Second `bad` on a still-disconnected reconnect retry -> stop the 120 s retry loop cleanly.
    assert_eq!(
        classify_voice_bad_error(Some("3c7101a8"), &rooms, true, true, false),
        VoiceBadErrorAction::LeaveLostReconnect
    );
    // Connected call with unrelated `bad` -> keep call, show friendly error.
    assert_eq!(
        classify_voice_bad_error(Some("3c7101a8"), &rooms, true, true, true),
        VoiceBadErrorAction::ShowError
    );
    // Unrelated `bad` when no media request is pending -> show friendly error.
    assert_eq!(
        classify_voice_bad_error(Some("3c7101a8"), &rooms, false, false, false),
        VoiceBadErrorAction::ShowError
    );
    assert_eq!(
        classify_voice_bad_error(None, &rooms, true, false, false),
        VoiceBadErrorAction::ShowError
    );
}

#[test]
fn should_fetch_room_history_only_when_online_and_unsynced() {
    let mut synced = HashSet::new();
    let t0 = Instant::now();
    assert!(!should_fetch_room_history(false, "txt-1", &synced, None, t0));
    assert!(should_fetch_room_history(true, "txt-1", &synced, None, t0));
    // Fresh in-flight request deduplicates repeated drawer toggles / clicks.
    assert!(!should_fetch_room_history(
        true,
        "txt-1",
        &synced,
        Some(t0),
        t0 + Duration::from_secs(2),
    ));
    // Expired in-flight request allows retry (e.g. dropped response or server refusal).
    assert!(should_fetch_room_history(
        true,
        "txt-1",
        &synced,
        Some(t0),
        t0 + ROOM_HISTORY_PENDING_TTL,
    ));
    // Once synced, no redundant fetch.
    synced.insert("txt-1".to_string());
    assert!(!should_fetch_room_history(true, "txt-1", &synced, None, t0));
    assert!(should_fetch_room_history(true, "txt-2", &synced, None, t0));
    // After unparking clears `room_history_synced`, it re-fetches.
    synced.clear();
    assert!(should_fetch_room_history(true, "txt-1", &synced, None, t0));
}

#[test]
fn leaving_voice_never_leaves_a_deleted_room_view_open() {
    let mut ephemeral = test_channel("ephem1", "Temp", "voice");
    ephemeral.ephemeral = Some(true);
    let rooms = vec![test_channel("3c7101a8", "WoW Forever", "voice"), ephemeral];

    // Deleted room in viewed space -> stays on the server (Place, never Home) and clears `last_room`.
    let (view, clear_last) = resolve_view_after_leave_voice(
        ActiveView::Room {
            channel_id: "6b00abb4".into(),
            read_only: false,
        },
        &rooms,
        true,
    );
    assert!(matches!(view, ActiveView::Place));
    assert!(clear_last);

    // Persistent room still present -> stays in out-of-voice read-only view.
    let (view, clear_last) = resolve_view_after_leave_voice(
        ActiveView::Room {
            channel_id: "3c7101a8".into(),
            read_only: false,
        },
        &rooms,
        true,
    );
    assert!(matches!(
        view,
        ActiveView::Room {
            ref channel_id,
            read_only: true
        } if channel_id == "3c7101a8"
    ));
    assert!(!clear_last);

    // Ephemeral room still present -> returns to Place and clears `last_room`.
    let (view, clear_last) = resolve_view_after_leave_voice(
        ActiveView::Room {
            channel_id: "ephem1".into(),
            read_only: false,
        },
        &rooms,
        true,
    );
    assert!(matches!(view, ActiveView::Place));
    assert!(clear_last);

    // Call ended in a parked space while viewing another space -> current space's view stays untouched.
    let (view, clear_last) = resolve_view_after_leave_voice(
        ActiveView::Room {
            channel_id: "other-space-room".into(),
            read_only: true,
        },
        &rooms,
        false,
    );
    assert!(matches!(
        view,
        ActiveView::Room {
            ref channel_id,
            read_only: true
        } if channel_id == "other-space-room"
    ));
    assert!(!clear_last);
}

#[test]
fn deleting_viewed_channel_stays_inside_server_on_adjacent_channel() {
    let mut general = test_channel("gen", "general", "text");
    general.category_id = Some("main".into());
    let mut dead1 = test_channel("d1", "postigo", "text");
    dead1.category_id = Some("dead".into());
    let mut dead2 = test_channel("d2", "atelierfoot", "text");
    dead2.category_id = Some("dead".into());
    let mut dead3 = test_channel("d3", "minaly", "text");
    dead3.category_id = Some("dead".into());
    let prev = vec![general.clone(), dead1.clone(), dead2.clone(), dead3.clone()];

    // Deleting the middle channel in DEAD moves to the next surviving channel in DEAD (never Home or general).
    let after_mid = vec![general.clone(), dead1.clone(), dead3.clone()];
    let (view, room_id) = resolve_view_after_channel_deleted(&prev, &after_mid, "d2");
    assert_eq!(room_id.as_deref(), Some("d3"));
    assert!(matches!(view, ActiveView::Room { ref channel_id, read_only: true } if channel_id == "d3"));

    // Deleting the last channel in DEAD steps up to its previous neighbor in DEAD.
    let after_last = vec![general.clone(), dead1.clone(), dead2.clone()];
    let (view, room_id) = resolve_view_after_channel_deleted(&prev, &after_last, "d3");
    assert_eq!(room_id.as_deref(), Some("d2"));
    assert!(matches!(view, ActiveView::Room { ref channel_id, read_only: true } if channel_id == "d2"));

    // Deleting the only channel in DEAD falls back to another text channel in the same server (general), never Home.
    let prev_one_dead = vec![general.clone(), dead1.clone()];
    let after_one_dead = vec![general.clone()];
    let (view, room_id) = resolve_view_after_channel_deleted(&prev_one_dead, &after_one_dead, "d1");
    assert_eq!(room_id.as_deref(), Some("gen"));
    assert!(matches!(view, ActiveView::Room { ref channel_id, read_only: true } if channel_id == "gen"));

    // Deleting the very last channel of a server stays on the server's Place view, never Home.
    let (view, room_id) = resolve_view_after_channel_deleted(&after_one_dead, &[], "gen");
    assert_eq!(room_id, None);
    assert!(matches!(view, ActiveView::Place));

    // Ephemeral rooms are skipped in favor of permanent channels when picking a surviving neighbor.
    let mut temp_voice = test_channel("tmp", "Temp", "voice");
    temp_voice.ephemeral = Some(true);
    let perm_voice = test_channel("vperm", "Lobby", "voice");
    let vdel = test_channel("vdel", "Squad", "voice");
    let prev_v = vec![vdel.clone(), temp_voice.clone(), perm_voice.clone()];
    let after_v = vec![temp_voice, perm_voice];
    let (_, chosen_v) = resolve_view_after_channel_deleted(&prev_v, &after_v, "vdel");
    assert_eq!(chosen_v.as_deref(), Some("vperm"));
}

#[test]
fn every_protocol_and_home_error_code_has_localized_copy() {
    let protocol = include_str!("../../../../shared/protocol.ts");
    let home = include_str!("../../../../shared/home.ts");
    let fr = Words::new(Lang::Fr);
    let en = Words::new(Lang::En);

    for code in parse_ts_string_union(protocol, "export type ErrorCode =") {
        if matches!(code, "call_moved" | "slow") {
            continue;
        }
        let fr_txt = server_error_text(code, fr)
            .unwrap_or_else(|| panic!("missing FR server_error_text for ErrorCode `{code}`"));
        let en_txt = server_error_text(code, en)
            .unwrap_or_else(|| panic!("missing EN server_error_text for ErrorCode `{code}`"));
        assert!(!fr_txt.is_empty() && !en_txt.is_empty());
        assert!(!fr_txt.contains('—') && !en_txt.contains('—'));
        assert!(!fr_txt.contains("Serveur :"), "raw prefix leaked for {code}");
    }

    for code in parse_ts_string_union(home, "export type HomeError =") {
        let fr_txt = home_error_text(code, fr)
            .unwrap_or_else(|| panic!("missing FR home_error_text for HomeError `{code}`"));
        let en_txt = home_error_text(code, en)
            .unwrap_or_else(|| panic!("missing EN home_error_text for HomeError `{code}`"));
        assert!(!fr_txt.is_empty() && !en_txt.is_empty());
        assert!(!fr_txt.contains('—') && !en_txt.contains('—'));
        assert!(!fr_txt.contains("Amis :"), "raw prefix leaked for {code}");
    }

    assert_eq!(
        home_error_text("Home WS : connection reset", en),
        Some("Friends connection interrupted, reconnecting…")
    );
    assert_eq!(
        server_error_fallback(en),
        "Request refused by the server."
    );
}

#[test]
fn sounds_max_matches_shared_soundbox() {
    let shared = include_str!("../../../../shared/soundbox.ts");
    let needle = format!("export const SOUNDS_MAX = {SOUNDS_MAX}");
    assert!(
        shared.contains(&needle),
        "native SOUNDS_MAX ({SOUNDS_MAX}) drifted from shared/soundbox.ts"
    );
}

#[test]
fn a_topic_typed_with_a_new_room_goes_to_that_room_once_listed() {
    let t0 = Instant::now();
    let soon = t0 + Duration::from_secs(1);
    let before = vec![test_channel("old1", "Jeux", "voice"), test_channel("old2", "Jeux", "text")];
    let pending = PendingRoomTopic {
        conn_id: 7,
        name: crate::protocol::clean_name("  Jeux "),
        kind: "voice",
        topic: "Ce soir".into(),
        known_ids: before.iter().map(|c| c.id.clone()).collect(),
        at: t0,
    };
    // Only the rooms that were already there, one of them with the same name: not yet.
    assert_eq!(room_topic_step(&pending, 7, &before, soon), RoomTopicStep::Wait);
    // The new room shows up with its own text room of the same name: the topic goes to the new voice room.
    let mut after = before.clone();
    after.push(test_channel("new2", "jeux", "text"));
    after.push(test_channel("new1", "jeux", "voice"));
    assert_eq!(room_topic_step(&pending, 7, &after, soon), RoomTopicStep::Send("new1".into()));
    // Another connection's list never counts.
    assert_eq!(room_topic_step(&pending, 8, &after, soon), RoomTopicStep::Wait);
    // A room that already has this topic is left alone.
    let mut has_it = after.clone();
    has_it.last_mut().unwrap().topic = Some("Ce soir".into());
    assert_eq!(room_topic_step(&pending, 7, &has_it, soon), RoomTopicStep::Forget);
    // After 30 s it is let go, room or not.
    assert!(!room_topic_expired(&pending, t0 + Duration::from_secs(29)));
    assert!(room_topic_expired(&pending, t0 + ROOM_TOPIC_WAIT));
    assert_eq!(room_topic_step(&pending, 7, &after, t0 + ROOM_TOPIC_WAIT), RoomTopicStep::Forget);
}

/// Regression guard: text sizes and line heights must scale via `crate::theme::fsz` rather than literal
/// pixels; only initials drawn inside fixed circles keep literal pixels (annotated on their line), and
/// the in-game overlay uses its own size setting.
#[test]
fn no_text_size_or_line_height_in_plain_pixels() {
    fn literal_px_after(line: &str, call: &str) -> bool {
        line.match_indices(call).any(|(at, _)| {
            let rest = line[at + call.len()..].trim_start();
            let Some(arg) = rest.strip_prefix("px(") else { return false };
            let arg = arg.split(')').next().unwrap_or("").trim();
            !arg.is_empty() && arg.chars().all(|c| c.is_ascii_digit() || c == '.')
        })
    }
    fn walk(dir: &std::path::Path, out: &mut Vec<PathBuf>) {
        for entry in std::fs::read_dir(dir).expect("a source folder") {
            let path = entry.expect("a source entry").path();
            if path.is_dir() {
                walk(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push(path);
            }
        }
    }
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    walk(&root.join("src"), &mut files);
    walk(&root.join("crates/rooftop-platform/src"), &mut files);
    let mut found = Vec::new();
    for file in files {
        let name = file.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if matches!(name, "overlay.rs" | "assets.rs" | "tests.rs") {
            continue;
        }
        let text = std::fs::read_to_string(&file).expect("a source file");
        for (n, line) in text.lines().enumerate() {
            let fixed = literal_px_after(line, ".text_size(") || literal_px_after(line, ".line_height(");
            if fixed && !line.contains("// an initial") {
                found.push(format!("{}:{}: {}", file.strip_prefix(&root).unwrap_or(&file).display(), n + 1, line.trim()));
            }
        }
    }
    assert!(found.is_empty(), "text in plain pixels, use crate::theme::fsz:\n{}", found.join("\n"));
}

#[test]
fn pinned_dm_e2ee_never_downgrades_to_plaintext_on_server_official_flag() {
    assert!(!crate::ui::app::e2ee::chat::dm_send_allows_plaintext(false, true));
    assert!(!crate::ui::app::e2ee::chat::dm_send_allows_plaintext(true, false));
    assert!(crate::ui::app::e2ee::chat::dm_send_allows_plaintext(false, false));
    // Structural guard: `send_dm_e2ee_say` must never check `is_official_dm_target` before `is_dm_e2ee_enabled`.
    let src = include_str!("app/e2ee/chat.rs");
    let fn_start = src.find("fn send_dm_e2ee_say").expect("send_dm_e2ee_say exists");
    let fn_body = &src[fn_start..];
    assert!(
        !fn_body.contains("is_official_dm_target"),
        "send_dm_e2ee_say must not bypass pinned E2EE via server-controlled is_official_dm_target"
    );
}
