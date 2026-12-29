use super::*;
use crate::protocol::Role;

#[test]
fn a_cut_ends_after_its_length_or_the_next_morning_at_8() {
    use chrono::TimeZone;
    let tz = chrono::FixedOffset::east_opt(3600).unwrap();
    let evening = tz.with_ymd_and_hms(2026, 12, 10, 21, 30, 0).unwrap();
    let ms = |d: chrono::DateTime<chrono::FixedOffset>| d.timestamp_millis() as u64;
    assert_eq!(snooze_end("15m", evening) - ms(evening), 15 * 60_000);
    assert_eq!(snooze_end("8h", evening) - ms(evening), 8 * 3_600_000);
    assert_eq!(snooze_end("tomorrow", evening), ms(tz.with_ymd_and_hms(2026, 12, 11, 8, 0, 0).unwrap()));
    let night = tz.with_ymd_and_hms(2026, 12, 31, 0, 30, 0).unwrap();
    assert_eq!(snooze_end("tomorrow", night), ms(tz.with_ymd_and_hms(2026, 12, 31, 8, 0, 0).unwrap()));
}

#[test]
fn a_cut_room_is_back_to_what_it_was_when_the_time_is_up() {
    let mut store = crate::store::AppStateStore::default();
    store.take_room_pref("r".into(), None, Some("muted".into()), Some(2000), Some("mentions".into()));
    assert_eq!(store.room_notify_now("r", 1999).as_deref(), Some("muted"));
    assert_eq!(store.room_cut_until("r", 1999), Some(2000));
    assert_eq!(store.room_notify_now("r", 2000).as_deref(), Some("mentions"));
    assert_eq!(store.room_cut_until("r", 2000), None);
    store.take_room_pref("r".into(), None, Some("muted".into()), None, None);
    assert_eq!(store.room_notify_now("r", 5000).as_deref(), Some("muted"));
}

fn ch(owner: Option<&str>, mods: &[&str], bans: &[&str]) -> Channel {
    serde_json::from_value(serde_json::json!({
        "id": "r1", "name": "Raid", "kind": "voice",
        "owner": owner,
        "mods": mods, "bans": bans,
    }))
    .unwrap()
}

fn member(id: &str, name: &str, extra: serde_json::Value) -> Member {
    let mut v = serde_json::json!({ "id": id, "name": name });
    v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    serde_json::from_value(v).unwrap()
}

fn place(list: Vec<Member>) -> HashMap<String, Member> {
    list.into_iter().map(|m| (m.id.clone(), m)).collect()
}

fn in_voice() -> serde_json::Value {
    serde_json::json!({ "voice": { "channel": "r1", "muted": false, "deafened": false } })
}

#[test]
fn rows_list_owner_mods_and_voice_best_first() {
    let c = ch(Some("heri"), &["liam"], &[]);
    let ms = place(vec![
        member("heri", "Heri", serde_json::json!({})),
        member("liam", "Liam", serde_json::json!({})),
        member("nora", "Nora", in_voice()),
        member("nox", "Nox", serde_json::json!({})),
        member("gone", "Gone", serde_json::json!({ "left": true, "voice": { "channel": "r1", "muted": false, "deafened": false } })),
    ]);
    let rows = member_rows(&c, &ms, Some("heri"), &[]);
    let names: Vec<_> = rows.iter().map(|r| r.name.as_str()).collect();
    assert_eq!(names, ["Heri", "Liam", "Nora"]);
    assert!(rows[0].is_me && rows[0].role == RoomRole::Owner);
    assert!(rows[2].here && !rows[1].here);
}

#[test]
fn owner_names_mods_and_bans_anyone_below_but_never_the_place_staff() {
    let c = ch(Some("heri"), &["liam"], &[]);
    let ms = place(vec![
        member("heri", "Heri", serde_json::json!({})),
        member("liam", "Liam", serde_json::json!({})),
        member("ayk", "Ayk", in_voice()),
        member("boss", "Boss", serde_json::json!({ "admin": true, "voice": { "channel": "r1", "muted": false, "deafened": false } })),
    ]);
    let rows = member_rows(&c, &ms, Some("heri"), &[]);
    let get = |n: &str| rows.iter().find(|r| r.name == n).unwrap();
    assert!(!get("Heri").can_toggle_mod && !get("Heri").can_ban);
    assert!(get("Liam").can_toggle_mod && get("Liam").can_ban);
    assert!(get("Ayk").can_toggle_mod && get("Ayk").can_ban);
    // The place's owner stands above a room's maker (20 Dec. 2026): never named mod nor banned by them.
    assert!(!get("Boss").can_toggle_mod && !get("Boss").can_ban);
    assert_eq!(get("Boss").role, RoomRole::Owner);
}

/// The « Accès » tab: a room's owner on their own room; on the server's rooms, its admins always, and whoever
/// manages its channels, which a Moderator now does by default (`shared/roles.ts` `DEFAULT_MOD_ROLE_PERMS`).
#[test]
fn access_tab_for_owner_and_whoever_manages_channels() {
    let roles: Vec<Role> = serde_json::from_value(serde_json::json!([
        { "id": "admin", "name": "Admin", "color": "#B557FF", "position": 80, "perms": 4094, "isSystem": true },
        { "id": "mod", "name": "Modérateur", "color": "#2E90FF", "position": 60, "perms": 4093, "isSystem": true },
        { "id": "member", "name": "Membre", "color": "#FFFFFF", "position": 0, "perms": 820, "isDefault": true, "isSystem": true },
    ]))
    .unwrap();
    let can_set_access = |c: &Channel, who: Option<&Member>, r: &[Role]| roles::may_edit_access(who, c, r);
    let owned = ch(Some("heri"), &[], &[]);
    let server_room = ch(None, &[], &[]);
    let heri = member("heri", "Heri", serde_json::json!({}));
    let kael = member("kael", "Kael", serde_json::json!({ "roleIds": ["mod"] }));
    let ayk = member("ayk", "Ayk", serde_json::json!({}));
    assert!(can_set_access(&owned, Some(&heri), &roles));
    assert!(!can_set_access(&owned, Some(&kael), &roles));
    assert!(can_set_access(&server_room, Some(&kael), &roles));
    assert!(!can_set_access(&server_room, Some(&ayk), &roles));
    // An admin whose role lost « Gérer les salons » still opens it.
    let lea = member("lea", "Lea", serde_json::json!({ "roleIds": ["admin"] }));
    assert!(can_set_access(&server_room, Some(&lea), &roles));
}

#[test]
fn whoever_made_a_room_on_a_server_reads_creator_and_the_server_owner_stays_owner() {
    let c = ch(Some("castella"), &[], &[]);
    let ms = place(vec![
        member("castella", "Castella", serde_json::json!({ "player": true, "voice": { "channel": "r1", "muted": false, "deafened": false } })),
        member("ayk", "Ayk", serde_json::json!({ "platformOwner": true, "player": true, "voice": { "channel": "r1", "muted": false, "deafened": false } })),
    ]);
    let rows = member_rows(&c, &ms, Some("castella"), &[]);
    let w = Words::new(crate::i18n::Lang::Fr);
    let word = |n: &str| room_role_word(&c, rows.iter().find(|r| r.name == n).unwrap(), w);
    assert_eq!(word("Castella"), "Créateur");
    assert_eq!(word("Ayk"), "Propriétaire");
    // A server of one's own: no room has an owner, its owner reads « Propriétaire » as before.
    let mine = ch(None, &[], &[]);
    let boss = place(vec![member("boss", "Boss", serde_json::json!({ "admin": true, "player": true, "voice": { "channel": "r1", "muted": false, "deafened": false } }))]);
    let rows = member_rows(&mine, &boss, Some("boss"), &[]);
    assert_eq!(room_role_word(&mine, &rows[0], w), "Propriétaire");
    // The server's owner who makes a room there is still « Propriétaire » first.
    let ayks = ch(Some("ayk"), &[], &[]);
    let rows = member_rows(&ayks, &ms, Some("ayk"), &[]);
    assert_eq!(room_role_word(&ayks, rows.iter().find(|r| r.name == "Ayk").unwrap(), w), "Propriétaire");
    let boss_room = ch(Some("boss"), &[], &[]);
    let rows = member_rows(&boss_room, &boss, Some("boss"), &[]);
    assert_eq!(room_role_word(&boss_room, &rows[0], w), "Propriétaire");
}

#[test]
fn a_room_with_no_owner_is_led_by_the_place_and_names_no_mod() {
    let c = ch(None, &[], &[]);
    let ms = place(vec![
        member("boss", "Boss", serde_json::json!({ "admin": true, "player": true, "voice": { "channel": "r1", "muted": false, "deafened": false } })),
        member("pm", "Pm", serde_json::json!({ "mod": true, "player": true, "voice": { "channel": "r1", "muted": false, "deafened": false } })),
        member("lea", "Lea", in_voice()),
    ]);
    let rows = member_rows(&c, &ms, Some("pm"), &[]);
    let get = |n: &str| rows.iter().find(|r| r.name == n).unwrap();
    assert_eq!(get("Boss").role, RoomRole::Owner);
    assert_eq!(get("Pm").role, RoomRole::Mod);
    assert!(get("Lea").guest && get("Lea").can_ban);
    assert!(!get("Boss").can_ban && rows.iter().all(|r| !r.can_toggle_mod));
}

#[test]
fn system_admin_can_ban_mod_in_unowned_room_never_owner_or_peer_admin() {
    let c = ch(None, &[], &[]);
    let roles: Vec<crate::protocol::Role> = serde_json::from_value(serde_json::json!([
        { "id": "owner", "name": "Propriétaire", "color": "#FF8000", "icon": "crown", "position": 100, "hoist": true, "perms": 4095, "isSystem": true },
        { "id": "admin", "name": "Admin", "color": "#B557FF", "icon": "shield", "position": 80, "hoist": true, "perms": 4095, "isSystem": true },
        { "id": "mod", "name": "Modérateur", "color": "#2E90FF", "badge": "MOD", "position": 60, "hoist": true, "perms": 4092, "isSystem": true },
        { "id": "member", "name": "Membre", "color": "#FFFFFF", "position": 0, "hoist": false, "perms": 16, "isDefault": true, "isSystem": true },
    ])).unwrap();
    let ms = place(vec![
        member("boss", "Boss", serde_json::json!({ "admin": true, "player": true, "voice": { "channel": "r1", "muted": false, "deafened": false } })),
        member("a1", "AdminOne", serde_json::json!({ "roleIds": ["admin"], "player": true, "voice": { "channel": "r1", "muted": false, "deafened": false } })),
        member("a2", "AdminTwo", serde_json::json!({ "roleIds": ["admin"], "player": true, "voice": { "channel": "r1", "muted": false, "deafened": false } })),
        member("pm", "Pm", serde_json::json!({ "roleIds": ["mod"], "player": true, "voice": { "channel": "r1", "muted": false, "deafened": false } })),
    ]);
    let rows = member_rows(&c, &ms, Some("a1"), &roles);
    let get = |n: &str| rows.iter().find(|r| r.name == n).unwrap();
    assert!(get("Pm").can_ban);
    assert!(!get("Boss").can_ban);
    assert!(!get("AdminTwo").can_ban);
    assert!(!get("AdminOne").can_ban);
}

#[test]
fn room_mod_bans_members_but_names_nobody() {
    let c = ch(Some("heri"), &["liam", "kael"], &[]);
    let ms = place(vec![
        member("heri", "Heri", serde_json::json!({})),
        member("liam", "Liam", serde_json::json!({})),
        member("kael", "Kael", serde_json::json!({})),
        member("ayk", "Ayk", in_voice()),
    ]);
    let rows = member_rows(&c, &ms, Some("liam"), &[]);
    let get = |n: &str| rows.iter().find(|r| r.name == n).unwrap();
    assert!(rows.iter().all(|r| !r.can_toggle_mod));
    assert!(get("Ayk").can_ban);
    assert!(!get("Kael").can_ban && !get("Heri").can_ban);
}

#[test]
fn plain_member_sees_the_list_and_acts_on_nobody() {
    let c = ch(Some("heri"), &["liam"], &[]);
    let ms = place(vec![
        member("heri", "Heri", serde_json::json!({})),
        member("liam", "Liam", serde_json::json!({})),
        member("nora", "Nora", in_voice()),
        member("ayk", "Ayk", in_voice()),
    ]);
    let rows = member_rows(&c, &ms, Some("nora"), &[]);
    assert_eq!(rows.len(), 4);
    assert!(rows.iter().all(|r| !r.can_toggle_mod && !r.can_ban));
}

#[test]
fn legacy_modes_list_only_what_is_on() {
    let mut c = ch(Some("heri"), &[], &[]);
    assert!(legacy_modes(&c).is_empty());
    c.readonly = Some(true);
    c.no_invite = Some(false);
    let fr: Vec<_> = legacy_modes(&c).into_iter().map(|(fr, _)| fr).collect();
    assert_eq!(fr, ["mode annonces"]);
}

#[test]
fn a_log_line_reads_as_a_sentence() {
    let fr = Words::new(crate::i18n::Lang::Fr);
    let one: crate::protocol::ModLogEntry = serde_json::from_value(serde_json::json!({
        "id": 1, "at": 5, "actor": "m1", "actorName": "Nora", "target": "m2", "targetName": "Tom",
        "action": "pause", "detail": "10", "reason": "cris"
    }))
    .unwrap();
    assert_eq!(log_line_body(&one, fr), "Nora a mis en pause Tom · 10 min");
    let slow: crate::protocol::ModLogEntry = serde_json::from_value(serde_json::json!({
        "id": 2, "at": 6, "actor": "m1", "actorName": "Heri", "action": "slow", "detail": "30"
    }))
    .unwrap();
    assert_eq!(log_line_body(&slow, fr), "Heri a réglé le mode lent · 30 s");
    let purge: crate::protocol::ModLogEntry = serde_json::from_value(serde_json::json!({
        "id": 3, "at": 7, "actor": "m1", "actorName": "Castella", "action": "purge", "detail": "5"
    }))
    .unwrap();
    assert_eq!(log_line_body(&purge, fr), "Castella a effacé 5 messages");
}

#[test]
fn banned_rows_skip_unknown_ids_and_sort_by_name() {
    let c = ch(Some("heri"), &[], &["zz", "kraag", "abel"]);
    let ms = place(vec![member("kraag", "Kraag", serde_json::json!({})), member("abel", "abel", serde_json::json!({}))]);
    let names: Vec<_> = banned_rows(&c, &ms).into_iter().map(|(_, n, _)| n).collect();
    assert_eq!(names, ["abel", "Kraag"]);
}
