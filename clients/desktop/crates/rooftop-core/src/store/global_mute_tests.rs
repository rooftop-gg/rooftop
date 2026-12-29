use super::AppStateStore;

#[test]
fn global_notify_mute_tracks_expiry_and_formats_remaining() {
    let mut s = AppStateStore::default();
    assert!(!s.is_notify_globally_muted(10_000));
    assert_eq!(s.notify_mute_remaining_label(10_000, false), None);

    s.notify_muted_until = Some(10_000 + 2 * 3_600_000);
    assert!(s.is_notify_globally_muted(10_000));
    assert_eq!(s.notify_mute_remaining_label(10_000, false).as_deref(), Some("2 h"));
    assert_eq!(s.notify_mute_remaining_label(10_000 + 60_000, false).as_deref(), Some("1 h 59"));
    assert!(!s.is_notify_globally_muted(10_000 + 2 * 3_600_000));

    s.notify_muted_until = Some(u64::MAX);
    assert!(s.is_notify_globally_muted(10_000));
    assert_eq!(s.notify_mute_remaining_label(10_000, true).as_deref(), Some("until unmuted"));
}

#[test]
fn space_mute_tracks_permanent_and_timed_expiry() {
    let mut s = AppStateStore::default();
    assert_eq!(AppStateStore::space_notify_key(" Squad "), "space:squad");
    assert_eq!(AppStateStore::space_notify_key("   "), "");
    assert!(!s.is_space_muted("squad", 10_000));
    assert_eq!(s.space_cut_until("squad", 10_000), None);

    // Timed snooze expires cleanly and reverts to `back` ("all").
    let key = AppStateStore::space_notify_key("squad");
    s.room_notify.insert(key.clone(), "muted".to_string());
    s.room_cut.insert(key.clone(), (20_000, "all".to_string()));
    assert!(s.is_space_muted("squad", 15_000));
    assert_eq!(s.space_cut_until("squad", 15_000), Some(20_000));
    assert!(!s.is_space_muted("squad", 20_000));
    assert_eq!(s.space_cut_until("squad", 20_000), None);

    // Permanent mute holds indefinitely until cleared.
    s.room_cut.remove(&key);
    assert!(s.is_space_muted("squad", 99_999));
    assert_eq!(s.space_cut_until("squad", 99_999), None);
}
