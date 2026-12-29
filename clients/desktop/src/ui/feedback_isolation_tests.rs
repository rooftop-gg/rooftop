use super::*;

#[test]
fn text_first_outside_voice_does_not_isolate() {
    let mut saved = None;
    assert_eq!(feedback_voice_isolation_enter(false, &mut saved, false, false), None);
    assert_eq!(saved, None);
    assert_eq!(feedback_voice_isolation_restore(&mut saved, true), None);
}

#[test]
fn opt_in_dictation_isolates_and_stopping_restores_immediately() {
    let mut saved = None;
    assert_eq!(
        feedback_voice_isolation_enter(true, &mut saved, false, false),
        Some((true, true))
    );
    assert_eq!(saved, Some((false, false)));
    // Re-entering while already isolated keeps the original unmuted state intact.
    assert_eq!(
        feedback_voice_isolation_enter(true, &mut saved, true, true),
        Some((true, true))
    );
    assert_eq!(saved, Some((false, false)));
    // Stopping dictation immediately restores unmuted + undeafened.
    assert_eq!(
        feedback_voice_isolation_restore(&mut saved, true),
        Some((false, false))
    );
    assert_eq!(saved, None);
    // Second restore (e.g. closing modal afterward) is an idempotent no-op.
    assert_eq!(feedback_voice_isolation_restore(&mut saved, true), None);
}

#[test]
fn restore_preserves_prior_mute_and_room_talk_permissions() {
    let mut saved = None;
    assert_eq!(
        feedback_voice_isolation_enter(true, &mut saved, true, false),
        Some((true, true))
    );
    assert_eq!(
        feedback_voice_isolation_restore(&mut saved, true),
        Some((true, false))
    );

    // If user lost permission to talk in room while dictating, mic stays muted on restore.
    let mut saved_perm = None;
    assert_eq!(
        feedback_voice_isolation_enter(true, &mut saved_perm, false, false),
        Some((true, true))
    );
    assert_eq!(
        feedback_voice_isolation_restore(&mut saved_perm, false),
        Some((true, false))
    );
}

#[test]
fn compute_reordered_ids_moves_before_and_after() {
    let cur: Vec<String> = vec!["news".into(), "accueil".into(), "general".into()];
    // Move Accueil above News
    assert_eq!(
        compute_reordered_ids(&cur, "accueil", "news", true),
        Some(vec!["accueil".into(), "news".into(), "general".into()])
    );
    // Move News after General
    assert_eq!(
        compute_reordered_ids(&cur, "news", "general", false),
        Some(vec!["accueil".into(), "general".into(), "news".into()])
    );
    // Dropping on self or into same position is a no-op
    assert_eq!(compute_reordered_ids(&cur, "news", "news", true), None);
    assert_eq!(compute_reordered_ids(&cur, "news", "accueil", true), None);
    assert_eq!(compute_reordered_ids(&cur, "accueil", "news", false), None);
    // Unknown id returns None
    assert_eq!(compute_reordered_ids(&cur, "missing", "news", true), None);
}

#[test]
fn space_view_cache_bounds_spaces_channels_messages_and_clears() {
    let mk_msg = |id: u64| -> Message {
        serde_json::from_str(&format!(r#"{{"id":{id}}}"#)).expect("minimal message")
    };
    let mut cache = SpaceViewCache::default();
    let t0 = Instant::now();
    let now_ms = 1_800_000_000_000u64;
    for i in 0..(SPACE_CACHE_MAX_SPACES + 2) {
        let mut snap = CachedSpace {
            me: Some(format!("me-{i}")),
            saved_at_ms: now_ms,
            last_room: Some("keep-me".into()),
            ..CachedSpace::default()
        };
        snap.messages.insert(
            "keep-me".into(),
            (1..=(SPACE_CACHE_MAX_MESSAGES as u64 + 10)).map(mk_msg).collect(),
        );
        snap.room_has_more.insert("keep-me".into(), true);
        for c in 0..(SPACE_CACHE_MAX_CHANNELS + 5) {
            snap.messages.insert(format!("ch-{c}"), vec![mk_msg((c as u64) + 1000)]);
            snap.room_has_more.insert(format!("ch-{c}"), true);
        }
        cache.insert_at(&format!("https://s{i}.rooftop.gg/"), snap, Some("keep-me"), t0);
    }
    // Oldest 2 evicted (LRU cap = 12); normalized lookup ignores trailing slash and case.
    assert!(cache.get_at("https://s0.rooftop.gg", t0).is_none());
    assert!(cache.get_at("https://s1.rooftop.gg", t0).is_none());
    let hit = cache.get_at("HTTPS://S2.ROOFTOP.GG", t0).expect("s2 retained");
    assert_eq!(hit.me.as_deref(), Some("me-2"));
    assert_eq!(hit.messages.len(), SPACE_CACHE_MAX_CHANNELS);
    assert_eq!(hit.room_has_more.len(), SPACE_CACHE_MAX_CHANNELS);
    assert_eq!(hit.room_has_more.get("keep-me"), Some(&true));
    assert!(hit.is_fresh(now_ms + 60_000));
    assert!(!hit.is_fresh(now_ms + SPACE_CACHE_FRESH_TTL_MS));
    let kept = hit.messages.get("keep-me").expect("priority channel retained");
    assert_eq!(kept.len(), SPACE_CACHE_MAX_MESSAGES);
    assert_eq!(kept.first().unwrap().id, 11);
    assert_eq!(kept.last().unwrap().id, SPACE_CACHE_MAX_MESSAGES as u64 + 10);
    // Accessing s2 bumped it above s3, so inserting one more evicts s3 instead of s2.
    cache.insert_at("https://fresh.rooftop.gg", CachedSpace { saved_at_ms: now_ms, ..CachedSpace::default() }, None, t0);
    assert!(cache.get_at("https://s3.rooftop.gg", t0).is_none());
    assert!(cache.get_at("https://s2.rooftop.gg", t0).is_some());
    // No 10-min hard-miss wipe: entries stay readable in RAM for instant zero-spinner switches
    // (freshness determines delta vs full background sync, not eviction).
    let after_10_min = cache
        .get_at("https://fresh.rooftop.gg", t0 + Duration::from_secs(900))
        .expect("must not hard-evict after 10 min");
    assert!(!after_10_min.is_fresh(now_ms + SPACE_CACHE_FRESH_TTL_MS + 1));
    // Entries can still be explicitly evicted (e.g. on ConnStatus::Refused) or cleared on sign-out.
    cache.insert_at("https://revoked.rooftop.gg", CachedSpace::default(), None, t0);
    cache.remove("https://revoked.rooftop.gg/");
    assert!(cache.get_at("https://revoked.rooftop.gg", t0).is_none());
    cache.clear();
    assert!(cache.get_at("https://s2.rooftop.gg", t0).is_none());
}

#[test]
fn history_req_resolution_handles_delta_older_fresh_and_legacy_fallback() {
    let mut queues: HashMap<String, VecDeque<RoomHistoryReq>> = HashMap::new();
    queues.entry("ch1".into()).or_default().push_back(RoomHistoryReq::Delta(50));
    // Current server echoes `after: Some(50)` -> Delta(50)
    assert_eq!(
        RooftopApp::resolve_history_req(&mut queues, "ch1", None, Some(50), [51u64, 52].into_iter()),
        RoomHistoryReq::Delta(50)
    );
    assert!(queues.is_empty());

    // Older Home server ignores `after` and returns full latest page with `after: None` -> Fresh
    queues.entry("dm1".into()).or_default().push_back(RoomHistoryReq::Delta(50));
    assert_eq!(
        RooftopApp::resolve_history_req(&mut queues, "dm1", None, None, [10u64, 50, 51].into_iter()),
        RoomHistoryReq::Fresh
    );
    assert!(queues.is_empty());

    // Echoed `before` matches Older cursor even with an earlier Fresh queued
    let q = queues.entry("ch2".into()).or_default();
    q.push_back(RoomHistoryReq::Fresh);
    q.push_back(RoomHistoryReq::Older(100));
    assert_eq!(
        RooftopApp::resolve_history_req(&mut queues, "ch2", Some(100), None, [98u64, 99].into_iter()),
        RoomHistoryReq::Older(100)
    );
    assert!(queues.is_empty());
}
