use super::*;

#[test]
fn an_incoming_call_is_named_from_ones_friends_never_ami() {
    let lea: FriendPerson = serde_json::from_value(serde_json::json!({ "id": "lea-id", "name": "Lea" })).unwrap();
    // What the front desk sends: ids only (server/home/home.ts `{ t: 'ring', with, from }`).
    let ring = serde_json::json!({ "t": "ring", "with": "lea-id", "from": "lea-id" });
    let named = IncomingRing::from_wire(&ring, std::slice::from_ref(&lea), "Ami");
    assert_eq!((named.with.as_str(), named.from.as_str(), named.from_name.as_str()), ("lea-id", "lea-id", "Lea"));
    let stranger = serde_json::json!({ "t": "ring", "with": "x", "from": "x" });
    assert_eq!(IncomingRing::from_wire(&stranger, &[lea], "Ami").from_name, "Ami");
}

#[test]
fn spaces_read_as_the_hub_sends_them() {
    let v = serde_json::json!([
        { "slug": "squad", "name": "Squad", "kind": "mine", "talked": 20, "added": 1, "access": "private", "owner": true },
        { "slug": "cles", "name": "Clés mythiques FR", "kind": "recent", "talked": 10, "added": 2, "access": "public" },
        { "nope": 1 }
    ]);
    let list: Vec<SpaceEntry> = parse_vec_lossy(&v, "space");
    assert_eq!(list.len(), 2);
    assert!(!list[0].is_recent() && !list[0].is_public() && list[0].owner == Some(true));
    assert!(list[1].is_recent() && list[1].is_public() && list[1].owner.is_none());
    assert_eq!(
        home_command_to_json(HomeCommand::SpaceOrder(vec!["squad".into(), "hub".into()])),
        Some(serde_json::json!({ "t": "space_order", "order": ["squad", "hub"] }))
    );
    assert_eq!(
        home_command_to_json(HomeCommand::SpaceDrop("cles".into())),
        Some(serde_json::json!({ "t": "space_drop", "slug": "cles" }))
    );
    let friend: FriendPerson = serde_json::from_value(serde_json::json!({
        "id": "u1", "name": "Alice", "unread": 0, "lastAt": 1734789000000u64
    })).unwrap();
    assert_eq!(friend.last_at, 1734789000000);
    let grp: DmGroup = serde_json::from_value(serde_json::json!({
        "id": "g:1", "name": "Squad", "unread": 0, "lastAt": 1734789005000u64
    })).unwrap();
    assert_eq!(grp.last_at, 1734789005000);
    assert_eq!(
        home_command_to_json(HomeCommand::Onboarded),
        Some(serde_json::json!({ "t": "onboarded" }))
    );
}

#[test]
fn parses_push_phones_and_serializes_push_test() {
    assert_eq!(parse_push_phones(&serde_json::json!(null)), (0, 0));
    assert_eq!(
        parse_push_phones(&serde_json::json!({ "ios": 2, "android": 1 })),
        (2, 1)
    );
    assert_eq!(
        home_command_to_json(HomeCommand::PushTest),
        Some(serde_json::json!({ "t": "push_test" }))
    );
}

#[test]
fn edit_and_unsay_of_a_note_go_out_as_the_server_reads_them() {
    assert_eq!(
        home_command_to_json(HomeCommand::Edit { with: "a1".into(), note: 3, text: "hi".into() }),
        Some(serde_json::json!({ "t": "edit", "with": "a1", "note": 3, "text": "hi" }))
    );
    assert_eq!(
        home_command_to_json(HomeCommand::Unsay { with: "a1".into(), note: 3 }),
        Some(serde_json::json!({ "t": "unsay", "with": "a1", "note": 3 }))
    );
}

#[test]
fn an_edited_note_replaces_its_line_and_an_unnoted_one_leaves() {
    let mut notes: Vec<DirectNote> = parse_vec_lossy(
        &serde_json::json!([
            { "id": 1, "from": "u1", "text": "old", "at": 1 },
            { "id": 2, "from": "u2", "text": "re", "at": 2, "reply": { "id": 1, "text": "old" } }
        ]),
        "note",
    );
    let edited: DirectNote =
        serde_json::from_value(serde_json::json!({ "id": 1, "from": "u1", "text": "new", "at": 1, "edited": 9 })).unwrap();
    assert!(rooftop_core::protocol::apply_edited(&mut notes, edited));
    assert_eq!(notes[0].text, "new");
    assert_eq!(notes[0].edited, Some(9));
    assert_eq!(notes[1].reply.as_ref().unwrap().text, "new");
    assert!(rooftop_core::protocol::apply_unsaid(&mut notes, 1));
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].reply.as_ref().unwrap().gone, Some(true));
}

#[test]
fn parses_dm_history_with_box_sounds_wizz_call_and_malformed_entry() {
    let payload = serde_json::json!([
        { "id": 10, "from": "u1", "text": "yo", "at": 1700000010 },
        { "id": 11, "from": "u2", "text": "", "at": 1700000011, "sound": { "box": "boo" } },
        { "id": 12, "from": "u1", "text": "", "at": 1700000012, "heard": { "box": "rimshot" } },
        { "id": 13, "from": "u2", "text": "Wizz !", "at": 1700000013, "wizz": true },
        { "id": 14, "from": "u1", "text": "", "at": 1700000014, "call": true },
        { "broken_no_id": true }
    ]);
    let notes: Vec<DirectNote> = parse_vec_lossy(&payload, "note");
    assert_eq!(notes.len(), 5);
    assert_eq!(notes[1].sound.as_ref().and_then(|s| s.id.as_deref()), Some("boo"));
    assert_eq!(notes[2].heard.as_ref().and_then(|s| s.id.as_deref()), Some("rimshot"));
    assert_eq!(notes[3].wizz, Some(true));
    assert_eq!(notes[4].call, Some(true));
}

#[test]
fn room_pref_wire_sends_partial_pin_patch_and_reads_full_pref_with_snooze() {
    // Starring a room sends ONLY { t, room, pinned } so server/home/home.ts preserves existing notify + snooze `until`.
    assert_eq!(
        home_command_to_json(HomeCommand::RoomPref {
            room: "room-1".into(),
            pinned: Some(true),
            notify: None,
            until: None,
        }),
        Some(serde_json::json!({ "t": "roompref", "room": "room-1", "pinned": true }))
    );
    // Server echo keeps pinned + notify + until + back intact.
    let rp: RoomPref = serde_json::from_value(serde_json::json!({
        "room": "room-1",
        "pinned": true,
        "notify": "muted",
        "until": 1900000000000u64,
        "back": "mentions"
    }))
    .unwrap();
    assert_eq!(rp.room, "room-1");
    assert_eq!(rp.pinned, Some(true));
    assert_eq!(rp.notify.as_deref(), Some("muted"));
    assert_eq!(rp.until, Some(1900000000000u64));
    assert_eq!(rp.back.as_deref(), Some("mentions"));
}

#[test]
fn loot_commands_and_inventory_snapshot_roundtrip() {
    assert_eq!(
        home_command_to_json(HomeCommand::InventoryRefresh),
        Some(serde_json::json!({ "t": "inventory_refresh" }))
    );
    assert_eq!(
        home_command_to_json(HomeCommand::LootOpen("crate-1".into())),
        Some(serde_json::json!({ "t": "loot_open", "id": "crate-1" }))
    );
    assert_eq!(
        home_command_to_json(HomeCommand::BadgeEquip {
            badge: "early26".into(),
            equipped: false,
        }),
        Some(serde_json::json!({ "t": "badge_equip", "badge": "early26", "equipped": false }))
    );
    let inv: InventorySnapshot = serde_json::from_value(serde_json::json!({
        "crates": [{
            "id": "crate-1",
            "kind": "early26_crate",
            "rewardType": "badge",
            "rewardId": "early26",
            "grantedAt": 1766000000000u64,
            "openedAt": null
        }],
        "badges": [{
            "id": "early26",
            "earnedAt": 1766000005000u64,
            "equipped": true
        }],
        "early26VoiceMs": 420000
    }))
    .unwrap();
    assert_eq!(inv.unopened_count(), 1);
    assert_eq!(inv.badges.len(), 1);
    assert!(inv.badges[0].equipped);
    assert_eq!(inv.early26_voice_ms, 420_000);
}

#[test]
fn a_friend_in_voice_is_read_with_their_room() {
    let wire = serde_json::json!({
        "id": "a1", "name": "Nina", "online": true, "unread": 0,
        "where": { "base": "http://hub.test", "server": "Rooftop", "room": "Lobby", "roomId": "r1" }
    });
    let person = person_from_wire(&wire).unwrap();
    assert_eq!((person.room.as_deref(), person.base.as_deref()), (Some("Lobby"), Some("http://hub.test")));
    let gone = serde_json::json!({ "id": "a1", "name": "Nina", "online": true, "where": { "base": "http://hub.test" } });
    assert_eq!(people_from_wire(&serde_json::json!([gone, 3]), "friend").iter().map(|p| p.room.clone()).collect::<Vec<_>>(), [None]);
}

#[test]
fn dm_open_after_delta_command_and_notes_frame_serde() {
    assert_eq!(
        home_command_to_json(HomeCommand::OpenThread("f1".into())),
        Some(serde_json::json!({ "t": "open", "with": "f1" }))
    );
    assert_eq!(
        home_command_to_json(HomeCommand::OpenThreadAfter { with: "f1".into(), after: 42 }),
        Some(serde_json::json!({ "t": "open", "with": "f1", "after": 42 }))
    );

    // Delta reply with `after` and `newer`
    let delta_evt = parse_home_notes_frame(&serde_json::json!({
        "t": "notes",
        "with": "f1",
        "notes": [{ "id": 43, "from": "f1", "text": "delta", "at": 1700000043 }],
        "more": true,
        "newer": true,
        "after": 42
    }));
    match delta_evt {
        HomeEvent::Notes { with, notes, more, newer, before, after } => {
            assert_eq!(with, "f1");
            assert_eq!(notes.len(), 1);
            assert_eq!(notes[0].id, 43);
            assert!(more);
            assert!(newer);
            assert_eq!(before, None);
            assert_eq!(after, Some(42));
        }
        other => panic!("expected HomeEvent::Notes, got {other:?}"),
    }

    // Legacy server reply omitting `newer` and `after`
    let legacy_evt = parse_home_notes_frame(&serde_json::json!({
        "t": "notes",
        "with": "f1",
        "notes": [{ "id": 10, "from": "f1", "text": "legacy", "at": 1700000010 }],
        "more": false,
        "before": 20
    }));
    match legacy_evt {
        HomeEvent::Notes { with, notes, more, newer, before, after } => {
            assert_eq!(with, "f1");
            assert_eq!(notes.len(), 1);
            assert!(!more);
            assert!(!newer);
            assert_eq!(before, Some(20));
            assert_eq!(after, None);
        }
        other => panic!("expected HomeEvent::Notes, got {other:?}"),
    }
}

#[test]
fn space_join_command_serializes() {
    assert_eq!(
        home_command_to_json(HomeCommand::SpaceJoin("guild.ap".into())),
        Some(serde_json::json!({ "t": "space_join", "slug": "guild.ap" }))
    );
}
