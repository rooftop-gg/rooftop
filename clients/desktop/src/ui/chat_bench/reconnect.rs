//! A reconnection: what was deleted meanwhile is gone.
use super::*;
use crate::outbox::{OutFile, Up};

/// Regression guardrail:
/// 1. Reconnecting to the same server (`on_welcome`) resets `room_history_synced` and clears
///    pre-reconnect `recent_msg_ids` so the authoritative `History` page replaces messages deleted
///    on the server while disconnected/restarting instead of merging them back on screen.
/// 2. Clicking Delete on a message that already no longer exists (`bad`) evicts that stale row locally.
#[test]
fn ui_guardrail_reconnect_replaces_deleted_messages_and_delete_bad_evicts() {
    on_big_stack(|| {
        let mut b = open_room(3);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, window, cx| {
            this.recent_msg_ids.insert(2);
            this.recent_msg_ids.insert(3);
            let url = this.active_server_url.clone();
            let channels = this.channels.clone();
            let info: crate::protocol::ServerInfo = serde_json::from_value(
                serde_json::json!({ "app": "rooftop", "protocol": 2, "name": "Rooftop", "password": false }),
            )
            .expect("server info");
            // Even a short disconnect can miss an edit to a row below the last seen id.
            this.room_synced_id.insert(ROOM.into(), 3);
            this.room_synced_at_ms.insert(ROOM.into(), unix_now_ms());
            // Simulate server restart / reconnect to the same active server.
            this.on_net_event(
                NetEvent::Welcome {
                    server_url: url,
                    me: "me".into(),
                    info,
                    channels,
                    categories: vec![],
                    roles: vec![],
                    members: vec![],
                    emojis: vec![],
                    events: vec![],
                    upload_token: None,
                    invite: None,
                    staff: false,
                    caps: None,
                },
                window,
                cx,
            );
            assert_eq!(this.room_history_queue[ROOM].front(), Some(&RoomHistoryReq::Fresh));
            // Authoritative server history only keeps message #1 (#2 and #3 were purged on server).
            let mut keep = this.messages.get(ROOM).unwrap()[0].clone();
            keep.text = "edited while offline".into();
            keep.edited = Some(keep.at + 1);
            this.on_net_event(
                NetEvent::History {
                    channel: ROOM.into(),
                    messages: vec![keep],
                    more: false,
                    newer: false,
                    around: None,
                    after: None,
                    before: None,
                },
                window,
                cx,
            );
        });
        b.window.read(|this, _| {
            let ids: Vec<u64> = this.messages.get(ROOM).unwrap().iter().map(|m| m.id).collect();
            assert_eq!(this.messages[ROOM][0].text, "edited while offline");
            assert_eq!(ids, vec![1], "reconnect History must replace deleted messages instead of merging stale ones");
            assert!(!this.recent_msg_ids.contains(&2) && !this.recent_msg_ids.contains(&3));
        });

        // 2. Clicking Delete on a ghost row whose server delete returns `bad` must remove it locally.
        b.window.update(|this, _, _| {
            let ghost = line(99, 1, 1_765_000_999_000);
            this.messages.get_mut(ROOM).unwrap().push(ghost);
            this.delete_message(false, ROOM, 99);
            let toast = this.take_msg_action_refusal(false, "bad");
            assert!(toast.is_some(), "Delete/bad must produce the human refusal text");
        });
        b.window.read(|this, _| {
            let ids: Vec<u64> = this.messages.get(ROOM).unwrap().iter().map(|m| m.id).collect();
            assert_eq!(ids, vec![1], "Delete/bad must evict the stale ghost row locally");
        });
    });
}

#[test]
fn reconnect_replaces_deleted_room_and_dm_cache_while_older_pagination_still_merges() {
    on_big_stack(|| {
        let mut b = open_room(3);
        let _rt_guard = b._rt.enter();
        let ch: Channel = serde_json::from_value(serde_json::json!({
            "id": ROOM, "name": "general", "kind": "text", "position": 0
        }))
        .expect("channel");
        let srv_info: ServerInfo = serde_json::from_value(serde_json::json!({
            "app": "rooftop", "protocol": 2, "name": "Rooftop", "open": true
        }))
        .expect("server info");

        // 1. Seed room with cached messages [1, 2, 3] and mark 3 as recently received pre-disconnect.
        b.window.update(|this, _, cx| {
            this.active_server_url = "http://127.0.0.1:9".into();
            this.channels = vec![ch.clone()];
            this.room_history_synced.insert(ROOM.into());
            this.record_recent_msg(3);
            this.active_view = ActiveView::Room {
                channel_id: ROOM.into(),
                read_only: true,
            };
            // Reconnect Welcome clears room_history_synced + recent_msg_ids and requests fresh History.
            this.on_welcome(
                "http://127.0.0.1:9".into(),
                "m0".into(),
                srv_info.clone(),
                vec![ch.clone()],
                vec![],
                vec![],
                vec![],
                vec![],
                vec![],
                None,
                None,
                false,
                None,
                cx,
            );
            // Server returns authoritative page [1] (messages 2 and 3 were purged server-side).
            this.on_history(
                ROOM.into(),
                vec![line(1, 0, 1_000)],
                true,
                false,
                None,
                None,
                None,
                cx,
            );
        });
        b.window.read(|this, _| {
            let ids: Vec<u64> = this
                .messages
                .get(ROOM)
                .map(|v| v.iter().map(|m| m.id).collect())
                .unwrap_or_default();
            assert_eq!(ids, vec![1], "deleted messages 2 and 3 must not linger after reconnect");
        });

        // 2. Race (gap prevention): fresh History is in flight + user scrolls up (older before: 10) + around arrives.
        // Fresh History replaces with newer page [51, 52] (`more: true`); stale older(before: 10) reply with `more: false`
        // MUST be dropped so it never leaves a permanent hole [10..50] or clears `room_has_more`.
        b.window.update(|this, _, cx| {
            this.messages.insert(ROOM.into(), vec![line(10, 0, 10_000), line(11, 0, 11_000)]);
            this.send_room_history(ROOM.into(), None);
            this.load_older_messages(ROOM, false); // queues Some(10)
            // Interleaved around reply must not consume queued fresh/older markers.
            this.on_history(
                ROOM.into(),
                vec![line(5, 0, 5_000)],
                true,
                true,
                Some(5),
                None,
                None,
                cx,
            );
            // Fresh History reply arrives first with newer page [51, 52]: replaces cleanly.
            this.on_history(
                ROOM.into(),
                vec![line(51, 0, 51_000), line(52, 0, 52_000)],
                true,
                false,
                None,
                None,
                None,
                cx,
            );
            // Stale older reply (`before: Some(10)`) no longer matches current oldest 51 -> discarded!
            this.on_history(
                ROOM.into(),
                vec![line(1, 0, 1_000), line(2, 0, 2_000)],
                false,
                false,
                None,
                None,
                Some(10),
                cx,
            );
        });
        b.window.read(|this, _| {
            let ids: Vec<u64> = this
                .messages
                .get(ROOM)
                .map(|v| v.iter().map(|m| m.id).collect())
                .unwrap_or_default();
            assert_eq!(ids, vec![51, 52], "stale older reply must be dropped after fresh History shifts window");
            assert_eq!(this.room_has_more.get(ROOM).copied(), Some(true), "dropped stale older must not overwrite room_has_more");
        });

        // 2b. Contiguous older pagination (with echoed `before: Some(51)` and legacy FIFO without `before`) merges cleanly.
        b.window.update(|this, _, cx| {
            this.load_older_messages(ROOM, false); // queues Some(51)
            this.on_history(
                ROOM.into(),
                vec![line(49, 0, 49_000), line(50, 0, 50_000)],
                true,
                false,
                None,
                None,
                Some(51),
                cx,
            );
            this.load_older_messages(ROOM, false); // queues Some(49)
            this.on_history(
                ROOM.into(),
                vec![line(47, 0, 47_000), line(48, 0, 48_000)],
                false,
                false,
                None,
                None,
                None,
                cx,
            );
        });
        b.window.read(|this, _| {
            let ids: Vec<u64> = this
                .messages
                .get(ROOM)
                .map(|v| v.iter().map(|m| m.id).collect())
                .unwrap_or_default();
            assert_eq!(ids, vec![47, 48, 49, 50, 51, 52], "contiguous echoed and legacy older replies must merge cleanly");
        });

        // 3. DM thread: seed stale shadowbanned notes [10, 11], then Home Welcome + empty Notes wipes them.
        let mk_note = |id: u64, text: &str| -> DirectNote {
            serde_json::from_value(serde_json::json!({
                "id": id, "from": "acc-troll", "text": text, "at": id * 1000
            }))
            .expect("note")
        };
        let troll_friend: FriendPerson = serde_json::from_value(serde_json::json!({
            "id": "acc-troll", "name": "906642", "online": false, "unread": 0
        }))
        .expect("friend");
        b.window.update(|this, _, _| {
            this.home_synced = true;
            this.friends = vec![troll_friend.clone()];
            this.dm_history_synced.insert("acc-troll".into());
            this.dm_notes.insert("acc-troll".into(), vec![mk_note(10, "spam 1"), mk_note(11, "spam 2")]);
            this.record_recent_msg(11);
            this.active_view = ActiveView::Dm { with: "acc-troll".into() };
        });
        let _ = b.home_evt_tx.send(HomeEvent::Welcome {
            me: "acc-ayk".into(),
            friends: vec![troll_friend.clone()],
            asks: vec![],
            asked: vec![],
            blocked: vec![],
            groups: vec![],
            upload_token: None,
            sounds: vec![],
            status: None,
            mood: None,
            mood_emoji: None,
            mood_until: None,
            avatar: None,
            room_prefs: vec![],
            dm_prefs: vec![],
            dm_e2ee: vec![],
            onboarded_at: None,
            push_phones: (0, 0),
            staff: false,
            spaces: vec![],
            space_order: vec![],
            space_layout: None,
            hub_left: false,
            profiles: vec![],
            dm_privacy: "friends".into(),
            friend_privacy: "everyone".into(),
            dm_requests: vec![],
            inventory: Default::default(),
        });
        b.window.update(|this, window, cx| {
            this.drain_home_events(window, cx);
            this.on_home_notes("acc-troll".into(), vec![], false, false, None, None);
        });
        b.window.read(|this, _| {
            assert!(
                this.dm_notes.get("acc-troll").is_none_or(|v| v.is_empty()),
                "shadowbanned DM notes must vanish after reconnect sync"
            );
        });

        // 4. DM race (gap prevention): OpenThread is in flight while load_older_messages(before: 20) runs.
        // OpenThread replaces with newer page [51, 52]; stale OlderThread(before: 20) must be dropped (no hole,
        // `dm_has_more` stays true), and subsequent contiguous OlderThread(before: 51) merges cleanly.
        b.window.update(|this, _, _| {
            this.dm_history_synced.remove("acc-troll");
            this.dm_notes.insert("acc-troll".into(), vec![mk_note(20, "stale"), mk_note(21, "old")]);
            this.send_dm_history("acc-troll".into(), None);
            this.load_older_messages("acc-troll", true); // queues Some(20)
            this.on_home_notes("acc-troll".into(), vec![mk_note(51, "newer1"), mk_note(52, "newer2")], true, false, None, None);
            this.on_home_notes("acc-troll".into(), vec![mk_note(1, "stale1"), mk_note(2, "stale2")], false, false, Some(20), None);
        });
        b.window.read(|this, _| {
            let ids: Vec<u64> = this
                .dm_notes
                .get("acc-troll")
                .map(|v| v.iter().map(|n| n.id).collect())
                .unwrap_or_default();
            assert_eq!(ids, vec![51, 52], "stale OlderThread after OpenThread window shift must be dropped");
            assert_eq!(this.dm_has_more.get("acc-troll").copied(), Some(true), "dropped stale OlderThread must not clear dm_has_more");
        });
        b.window.update(|this, _, _| {
            this.load_older_messages("acc-troll", true); // queues Some(51)
            this.on_home_notes("acc-troll".into(), vec![mk_note(49, "prev1"), mk_note(50, "prev2")], false, false, Some(51), None);
        });
        b.window.read(|this, _| {
            let ids: Vec<u64> = this
                .dm_notes
                .get("acc-troll")
                .map(|v| v.iter().map(|n| n.id).collect())
                .unwrap_or_default();
            assert_eq!(ids, vec![49, 50, 51, 52], "contiguous OlderThread must prepend cleanly");
        });

        // 5. Delta catch-up (`after: Some(max_id)`): appends deduped messages, preserves existing `room_has_more`
        //    (ignoring server's hardcoded `more: true`), and falls back to a single Fresh request when `newer == true`.
        while b.net_rx.try_recv().is_ok() {}
        b.window.update(|this, _, cx| {
            this.room_has_more.insert(ROOM.into(), false);
            this.room_history_synced.remove(ROOM);
            this.room_history_pending.insert(ROOM.into(), Instant::now());
            // Simulate a live message #13 arriving while `after: Some(11)` is in flight:
            // delta reply [11, 12, 13] must still backfill missed message #12 cleanly without duplicates.
            this.messages.insert(ROOM.into(), vec![line(10, 0, 10_000), line(11, 0, 11_000), line(13, 0, 13_000)]);
            this.send_room_history_after(ROOM.into(), 11);
            this.on_history(
                ROOM.into(),
                vec![line(11, 0, 11_000), line(12, 0, 12_000), line(13, 0, 13_000)],
                true,  // server hardcodes more: true on `after`
                false, // newer == false
                None,
                Some(11),
                None,
                cx,
            );
        });
        b.window.read(|this, _| {
            let ids: Vec<u64> = this.messages.get(ROOM).unwrap().iter().map(|m| m.id).collect();
            assert_eq!(ids, vec![10, 11, 12, 13], "delta must append only id > max_existing");
            assert_eq!(this.room_has_more.get(ROOM), Some(&false), "delta must preserve room_has_more");
            assert!(this.room_history_synced.contains(ROOM), "delta must mark room_history_synced");
            assert!(!this.room_history_pending.contains_key(ROOM), "delta must clear room_history_pending");
        });
        // When `newer == true` (>50 missed): keep existing rows painted and issue a single Fresh request.
        while b.net_rx.try_recv().is_ok() {}
        b.window.update(|this, _, cx| {
            this.send_room_history_after(ROOM.into(), 13);
            this.on_history(
                ROOM.into(),
                vec![line(14, 0, 14_000)],
                true,
                true, // newer == true -> fallback to Fresh
                None,
                Some(13),
                None,
                cx,
            );
        });
        let mut fallback_cmds = Vec::new();
        while let Ok(cmd) = b.net_rx.try_recv() {
            if let NetCommand::History { channel, before, after, around } = cmd {
                fallback_cmds.push((channel, before, after, around));
            }
        }
        assert_eq!(
            fallback_cmds,
            vec![
                (ROOM.to_string(), None, Some(13), None),
                (ROOM.to_string(), None, None, None),
            ],
            "newer == true on delta must trigger a single Fresh history fallback"
        );

        // 6. DM delta catch-up (`after: Some(52)`) preserves `dm_has_more` and handles `newer == true` fallback.
        while b.home_rx.try_recv().is_ok() {}
        b.window.update(|this, _, _| {
            this.dm_has_more.insert("acc-troll".into(), false);
            this.dm_history_synced.remove("acc-troll");
            this.send_dm_history_after("acc-troll".into(), 52);
            this.on_home_notes(
                "acc-troll".into(),
                vec![mk_note(52, "dup"), mk_note(53, "delta1")],
                true,
                false,
                None,
                Some(52),
            );
        });
        b.window.read(|this, _| {
            let ids: Vec<u64> = this.dm_notes.get("acc-troll").unwrap().iter().map(|n| n.id).collect();
            assert_eq!(ids, vec![49, 50, 51, 52, 53]);
            assert_eq!(this.dm_has_more.get("acc-troll"), Some(&false), "DM delta must preserve dm_has_more");
            assert!(this.dm_history_synced.contains("acc-troll"));
        });
        while b.home_rx.try_recv().is_ok() {}
        b.window.update(|this, _, _| {
            this.send_dm_history_after("acc-troll".into(), 53);
            this.on_home_notes(
                "acc-troll".into(),
                vec![mk_note(54, "gap")],
                true,
                true,
                None,
                Some(53),
            );
        });
        let mut dm_cmds = Vec::new();
        while let Ok(cmd) = b.home_rx.try_recv() {
            match cmd {
                HomeCommand::OpenThread(w) => dm_cmds.push((w, None)),
                HomeCommand::OpenThreadAfter { with, after } => dm_cmds.push((with, Some(after))),
                _ => {}
            }
        }
        assert_eq!(
            dm_cmds,
            vec![
                ("acc-troll".to_string(), Some(53)),
                ("acc-troll".to_string(), None),
            ],
            "DM delta with newer == true must trigger a single OpenThread fresh fallback"
        );
    });
}

/// Regression guardrail for the moderation SSOT toast & live capability contract:
/// 1. `save_room_settings` never flashes "Salon enregistré." before server confirmation.
/// 2. Server refusal (`forbidden`) clears `room_cfg_saving` so no contradictory success toast appears.
/// 3. Matching `NetEvent::Channels` settles `room_cfg_saving` and shows the confirmation toast once.
/// 4. Live `NetEvent::Caps` updates `place_caps()` immediately and closes unauthorized modals.
#[test]
fn ui_guardrail_room_save_waits_for_server_confirmation_and_live_caps_sync() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        let ch: Channel = serde_json::from_value(serde_json::json!({
            "id": ROOM,
            "name": "Lobby",
            "kind": "text",
            "position": 0,
            "caps": {
                "edit": true,
                "rename": true,
                "delete": true,
                "manageAccess": true,
                "changeAccessMode": true,
                "lockWithKey": true,
                "moderate": true,
                "manageWebhooks": true,
                "deleteOthersMsg": true,
                "purgeMessages": true,
                "pinMessages": true,
                "write": true,
                "attachFiles": true,
                "manageRoomMods": false,
                "permanentLobby": false
            }
        }))
        .expect("channel");

        b.window.update(|this, window, cx| {
            this.toasts.clear();
            this.channels = vec![ch.clone()];
            this.open_room_settings(ROOM, cx);
            this.room_cfg_name_input.update(cx, |s, cx| s.emplace("Accueil", cx));
            this.save_room_settings(ROOM, cx);
            // 1. No optimistic success toast before server echoes the rename.
            assert!(this.toasts.is_empty(), "save_room_settings must not toast before server confirmation");
            assert!(this.room_cfg_saving.is_some());

            // 2. Server refusal cancels pending save and shows only the refusal toast.
            this.on_net_event(
                NetEvent::ServerError { code: "forbidden".into(), wait: None, channel: None },
                window,
                cx,
            );
            assert!(this.room_cfg_saving.is_none());
            assert!(
                !this.toasts.iter().any(|t| t.title.contains("enregistré") || t.title.contains("saved")),
                "refused save must never show a room-saved toast"
            );

            // 3. Successful rename confirmed by server `Channels` emits the confirmation toast once.
            this.toasts.clear();
            this.save_room_settings(ROOM, cx);
            assert!(this.toasts.is_empty());
            let mut renamed = ch.clone();
            renamed.name = "Accueil".into();
            this.on_net_event(NetEvent::Channels(vec![renamed]), window, cx);
            assert!(this.room_cfg_saving.is_none());
            assert!(
                this.toasts.iter().any(|t| t.title.contains("enregistré") || t.title.contains("saved")),
                "confirmed save must emit room-saved toast"
            );

            // 4. Live `NetEvent::Caps` revoking admin rights closes ServerOptions immediately.
            this.active_modal = Some(ModalKind::ServerOptions);
            this.on_net_event(
                NetEvent::Caps(crate::protocol::PlaceCapabilities::default()),
                window,
                cx,
            );
            assert!(!this.place_caps().manage_server);
            assert!(this.active_modal.is_none(), "revoking server rights via live Caps must close ServerOptions");
        });
    });
}

/// The panel of pins, open, follows its messages: edited or deleted, in a conversation as in a room.
#[test]
fn an_open_panel_of_pins_follows_edits_and_deletions() {
    on_big_stack(|| {
        let mut b = open_room_sized(5, 1280., 680.);
        let note = |id: u64, text: &str| -> DirectNote {
            serde_json::from_value(serde_json::json!({ "id": id, "from": "acc-ben", "text": text, "at": id })).expect("note")
        };
        let line = |id: u64, text: &str| -> Message {
            serde_json::from_value(serde_json::json!({ "id": id, "channel": "c1", "author": "m1", "name": "Ben", "text": text, "at": id })).expect("line")
        };
        b.window.update(|this, _, _| {
            this.dm_pins.insert("acc-ben".into(), vec![note(5, "rdv 21h"), note(4, "porte B")]);
            this.on_home_edited("acc-ben".into(), note(5, "rdv 22h"));
            this.on_home_unnoted("acc-ben".into(), 4);
            let texts: Vec<_> = this.dm_pins["acc-ben"].iter().map(|n| n.text.clone()).collect();
            assert_eq!(texts, ["rdv 22h"]);

            this.pins_open = Some(("c1".into(), vec![line(7, "vote"), line(6, "ancien")]));
            this.on_edited("c1".into(), line(7, "vote clos"));
            this.on_edited("ailleurs".into(), line(6, "autre salon"));
            this.on_unsaid("ailleurs".into(), 6);
            let texts = |app: &RooftopApp| app.pins_open.as_ref().map(|(_, l)| l.iter().map(|m| m.text.clone()).collect::<Vec<_>>());
            assert_eq!(texts(this), Some(vec!["vote clos".to_string(), "ancien".into()]));
            this.on_unsaid("c1".into(), 6);
            assert_eq!(texts(this), Some(vec!["vote clos".to_string()]));
        });
    });
}

/// The panel of a room's pins, open, asks for them again when they change (never counted as opened), and closes with its room.
#[test]
fn an_open_panel_of_pins_is_asked_again_and_closes_with_its_room() {
    on_big_stack(|| {
        let mut b = open_room_sized(5, 1280., 680.);
        let room = |pins: &[u64]| -> crate::protocol::Channel {
            serde_json::from_value(serde_json::json!({ "id": ROOM, "name": "Général", "kind": "text", "pins": pins })).expect("room")
        };
        let (same, moved) = (room(&[]), room(&[3]));
        b.window.update(|this, _, _| this.open_pins_list(ROOM));
        while b.net_rx.try_recv().is_ok() {}
        let asked = |b: &mut Bench| {
            let mut n = 0;
            while let Ok(cmd) = b.net_rx.try_recv() {
                if let NetCommand::SendRaw(ClientMessage::Pins { shown, .. }) = cmd {
                    assert_eq!(shown, None);
                    n += 1;
                }
            }
            n
        };
        b.window.update(|this, _, cx| this.on_channels(vec![same], cx));
        assert_eq!(asked(&mut b), 0, "nothing moved");
        b.window.update(|this, _, cx| this.on_channels(vec![moved], cx));
        assert_eq!(asked(&mut b), 1);
        b.window.update(|this, _, cx| this.on_channels(vec![], cx));
        assert_eq!(asked(&mut b), 0, "a room gone is not asked for");
        b.window.read(|this, _| assert!(!this.pins_panel_open() && this.pins_open.is_none()));
    });
}

/// A server that refused us is not tried again by itself: clicking it again is a new try. One that answers is not left.
#[test]
fn clicking_the_server_that_refused_us_tries_again() {
    on_big_stack(|| {
        let mut b = open_room(3);
        let _rt_guard = b._rt.enter();
        let url = "http://127.0.0.1:9".to_string();
        let click = |b: &mut Bench, state: ConnStatus| {
            b.window.update(|this, _, _| {
                this.active_server_url = url.clone();
                this.on_status(Some(url.clone()), state, String::new());
            });
            while b.net_rx.try_recv().is_ok() {}
            b.window.update(|this, _, _| this.open_space(url.clone()));
            let mut connects = 0;
            while let Ok(cmd) = b.net_rx.try_recv() {
                connects += usize::from(matches!(cmd, NetCommand::Connect { .. }));
            }
            connects
        };
        assert_eq!(click(&mut b, ConnStatus::Online), 0, "already there");
        assert_eq!(click(&mut b, ConnStatus::Offline), 0, "the connection is already being retried");
        assert_eq!(click(&mut b, ConnStatus::Refused), 1, "refused: a new try");
    });
}

/// An update of the server is over in seconds: the status bar says nothing of it, unless it lasts.
#[test]
fn a_short_cut_is_not_shown_and_a_long_one_is() {
    on_big_stack(|| {
        let mut b = open_room(3);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, _| {
            this.on_status(None, ConnStatus::Offline, String::new());
            assert!(!this.short_cut(), "never connected: said at once");
            this.on_status(None, ConnStatus::Online, String::new());
            this.on_status(None, ConnStatus::Offline, String::new());
            this.on_status(None, ConnStatus::Connecting, String::new());
            assert!(this.short_cut());
            this.conn_lost_at = Instant::now().checked_sub(Duration::from_secs(crate::ui::SHORT_CUT_SECS));
            assert!(!this.short_cut(), "it lasts: said");
            this.on_status(None, ConnStatus::Online, String::new());
            assert!(this.conn_lost_at.is_none());
        });
    });
}

/// Deleting asks nothing: the line stays, faded, while « Annuler » can bring it back; then the order goes out.
#[test]
fn a_deleted_message_can_be_brought_back_until_its_time_is_up() {
    on_big_stack(|| {
        let mut b = open_room(3);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, _| {
            this.delete_with_undo(false, ROOM.into(), 2);
            assert!(this.active_modal.is_none() && this.msg_action_pending.is_none(), "nothing asked, nothing sent yet");
            assert!(this.toasts.iter().any(|card| card.act == Some(toast::ToastAct::UndoDelete(2))));
            this.undo_delete();
            assert!(this.unsaying.is_none() && this.msg_action_pending.is_none());
            assert!(this.toasts.iter().all(|card| card.act.is_none()));

            // A second deletion sends the first; leaving sends the last.
            this.delete_with_undo(false, ROOM.into(), 2);
            this.delete_with_undo(false, ROOM.into(), 3);
            assert_eq!(this.msg_action_pending.as_ref().map(|p| p.3), Some(2));
            assert!(this.settle_delete());
            assert_eq!(this.msg_action_pending.as_ref().map(|p| p.3), Some(3));
            assert!(!this.settle_delete());
        });
    });
}

/// Another server opened: its address never goes with the token of the one we left, before its welcome.
#[test]
fn the_upload_token_stays_with_its_server() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, _| {
            this.server_upload_token = Some("token-a".into());
            this.connect_server_with_options("http://127.0.0.1:9/s/b".into(), "Moi".into(), None, None, None, None, false);
            assert_eq!(this.active_server_url, "http://127.0.0.1:9/s/b");
            assert_eq!(this.server_upload_token, None);
        });
    });
}

/// Files sent up to one server while another gets opened: nothing about them is said to the other one.
#[test]
fn an_upload_that_ends_on_another_server_sends_nothing_there() {
    let results = |base: &str| {
        [
            AsyncResult::ServerFileReady {
                server_base: base.into(),
                msg: Box::new(ClientMessage::Emoji { op: "add".into(), name: Some("chat".into()), file_id: Some("f2".into()), id: None }),
                done: ":chat:".into(),
            },
            AsyncResult::AvatarUploaded {
                pick: 0,
                fid: "f3".into(),
                profile_id: crate::profiles::DEFAULT_PROFILE_ID.into(),
                server_base: Some(base.into()),
            },
        ]
    };
    on_big_stack(move || {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        let here = b.window.read(|this, _| this.active_server_url.clone());
        for (base, sent) in [("http://left.example", [false; 2]), (here.as_str(), [true; 2])] {
            while b.net_rx.try_recv().is_ok() {}
            b.window.update(|this, window, cx| {
                this.conn_status = ConnStatus::Online;
                for res in results(base) {
                    let _ = this.async_tx.send(res);
                }
                this.drain_async_results(window, cx);
            });
            let (mut emoji, mut avatar) = (false, false);
            while let Ok(cmd) = b.net_rx.try_recv() {
                match cmd {
                    NetCommand::SendRaw(ClientMessage::Emoji { .. }) => emoji = true,
                    NetCommand::SendRaw(ClientMessage::Avatar { .. }) => avatar = true,
                    _ => {}
                }
            }
            assert_eq!([emoji, avatar], sent, "sent up to {base}");
        }
    });
}

/// A file whose upload ends while the connection is down: its message waits, leaves once with the next welcome, and a
/// cut before the answer says it again under the same name. What cannot wait does not claim to be done.
#[test]
fn an_upload_that_ends_while_the_connection_is_down_loses_nothing() {
    fn said(b: &mut Bench) -> Vec<(String, Option<Vec<String>>, Option<String>)> {
        let mut out = Vec::new();
        while let Ok(cmd) = b.net_rx.try_recv() {
            match cmd {
                NetCommand::Say { text, files, nonce, .. } => out.push((text, files, nonce)),
                NetCommand::SendRaw(ClientMessage::Emoji { .. } | ClientMessage::Avatar { .. }) => panic!("sent into the void"),
                _ => {}
            }
        }
        out
    }
    on_big_stack(move || {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        let here = b.window.read(|this, _| this.active_server_url.clone());
        let cut = |b: &mut Bench| {
            b.window.update(|this, _, _| this.on_status(None, ConnStatus::Offline, String::new()));
        };
        let back = |b: &mut Bench| {
            let url = here.clone();
            b.window.update(|this, window, cx| {
                let info = serde_json::from_value(serde_json::json!({ "app": "rooftop", "protocol": 2, "name": "Rooftop", "password": false })).unwrap();
                let welcome = NetEvent::Welcome {
                    server_url: url,
                    me: "me".into(),
                    info,
                    channels: this.channels.clone(),
                    categories: vec![],
                    roles: vec![],
                    members: vec![],
                    emojis: vec![],
                    events: vec![],
                    upload_token: None,
                    invite: None,
                    staff: false,
                    caps: None,
                };
                this.on_net_event(welcome, window, cx);
                this.on_status(None, ConnStatus::Online, String::new());
            });
        };
        cut(&mut b);
        b.window.update(|this, window, cx| {
            this.toasts.clear();
            let mut file = OutFile::new("plan.pdf".into(), "application/pdf".into(), Arc::new(vec![1]));
            file.up = Some(Up { id: "f1".into(), encrypted: None });
            this.queue_say_with_files(false, ROOM, "le plan", vec![file], None, false, None);
            let _ = this.async_tx.send(AsyncResult::ServerFileReady {
                server_base: here.clone(),
                msg: Box::new(ClientMessage::Emoji { op: "add".into(), name: Some("chat".into()), file_id: Some("f2".into()), id: None }),
                done: ":chat:".into(),
            });
            let _ = this.async_tx.send(AsyncResult::AvatarUploaded {
                pick: 0,
                fid: "f3".into(),
                profile_id: crate::profiles::DEFAULT_PROFILE_ID.into(),
                server_base: Some(here.clone()),
            });
            this.drain_async_results(window, cx);
            let told: Vec<_> = this.toasts.iter().map(|card| card.title.as_str()).collect();
            assert!(!told.contains(&":chat:") && !told.contains(&"Avatar mis à jour"), "{told:?}");
            assert!(told.iter().any(|title| title.starts_with("Connexion coupée")), "{told:?}");
        });
        assert_eq!(said(&mut b), [], "nothing leaves while the connection is down");
        assert!(b.row_on_screen("plan.pdf"), "the message and its file are on screen, waiting");

        back(&mut b);
        let first = said(&mut b);
        assert_eq!(first.len(), 1, "{first:?}");
        assert_eq!((first[0].0.as_str(), first[0].1.as_deref()), ("le plan", Some(&["f1".to_string()][..])));
        let nonce = first[0].2.clone().expect("a name, so the server writes it once");
        cut(&mut b);
        back(&mut b);
        assert_eq!(said(&mut b), first, "no answer came: the same send again");
        b.window.update(|this, window, cx| {
            let mut written = line(50, 0, 1_765_000_900_000);
            written.author = "me".into();
            written.nonce = Some(nonce);
            this.on_net_event(NetEvent::Message(written), window, cx);
        });
        cut(&mut b);
        back(&mut b);
        assert_eq!(said(&mut b), [], "written: it does not leave again");
    });
}


#[test]
fn live_push_on_unsynced_room_and_dm_never_skips_offline_messages() {
    on_big_stack(|| {
        let mut b = open_room(2);
        let _rt_guard = b._rt.enter();
        let now = unix_now_ms();
        let mk_note = |id: u64, from: &str, text: &str| -> DirectNote {
            serde_json::from_value(serde_json::json!({
                "id": id, "from": from, "text": text, "at": id * 1000
            }))
            .expect("note")
        };

        // 1. Freshly cached room (#6539, #6540), NOT yet live-synced on this connection, receives live push #6625
        //    while #6588..#6590 were sent from another device while offline.
        b.window.update(|this, window, cx| {
            this.messages.insert(
                ROOM.into(),
                vec![line(6539, 0, 1_765_000_000_000), line(6540, 1, 1_765_000_010_000)],
            );
            this.room_history_synced.remove(ROOM);
            this.room_synced_id.insert(ROOM.into(), 6540);
            this.room_synced_at_ms.insert(ROOM.into(), now);
            let push = line(6625, 2, 1_765_000_050_000);
            this.on_net_event(NetEvent::Message(push), window, cx);
            assert_eq!(
                this.room_synced_id.get(ROOM).copied(),
                Some(6540),
                "unsynced live push must not advance contiguous watermark"
            );
        });
        while b.net_rx.try_recv().is_ok() {}
        b.window.update(|this, _, _| {
            assert!(this.sync_room_history(ROOM));
        });
        let mut after_sent = None;
        while let Ok(cmd) = b.net_rx.try_recv() {
            if let NetCommand::History { channel, after, .. } = cmd && channel == ROOM {
                after_sent = Some(after);
            }
        }
        assert_eq!(
            after_sent,
            Some(Some(6540)),
            "delta sync must ask after contiguous watermark 6540, never pushed 6625"
        );

        b.window.update(|this, window, cx| {
            this.on_net_event(
                NetEvent::History {
                    channel: ROOM.into(),
                    messages: vec![
                        line(6588, 0, 1_765_000_020_000),
                        line(6589, 0, 1_765_000_030_000),
                        line(6590, 0, 1_765_000_040_000),
                        line(6625, 2, 1_765_000_050_000),
                    ],
                    more: true,
                    newer: false,
                    around: None,
                    after: Some(6540),
                    before: None,
                },
                window,
                cx,
            );
            let ids: Vec<u64> = this.messages.get(ROOM).unwrap().iter().map(|m| m.id).collect();
            assert_eq!(
                ids,
                vec![6539, 6540, 6588, 6589, 6590, 6625],
                "offline messages between cached tail and live push must backfill cleanly"
            );
            assert_eq!(this.room_synced_id.get(ROOM).copied(), Some(6625));
        });

        // 2. Legacy cache (no per-channel watermark) with live push #6625 must fall back to Fresh (after: None) to self-heal.
        while b.net_rx.try_recv().is_ok() {}
        b.window.update(|this, _, _| {
            this.room_history_synced.remove(ROOM);
            this.room_synced_id.remove(ROOM);
            this.room_synced_at_ms.remove(ROOM);
            assert!(this.sync_room_history(ROOM));
        });
        let mut legacy_after = None;
        while let Ok(cmd) = b.net_rx.try_recv() {
            if let NetCommand::History { channel, after, .. } = cmd && channel == ROOM {
                legacy_after = Some(after);
            }
        }
        assert_eq!(legacy_after, Some(None), "legacy cache without watermark must fetch a Fresh page");

        // 3. Same guarantee for DMs: unsynced live DM push #90 does not skip offline #81..#82.
        while b.home_rx.try_recv().is_ok() {}
        b.window.update(|this, _, cx| {
            this.dm_notes.insert("f-dm".into(), vec![mk_note(80, "f-dm", "hi")]);
            this.dm_history_synced.remove("f-dm");
            this.dm_synced_id.insert("f-dm".into(), 80);
            this.dm_synced_at_ms.insert("f-dm".into(), now);
            this.on_home_note("f-dm".into(), mk_note(90, "f-dm", "live"), cx);
            assert_eq!(this.dm_synced_id.get("f-dm").copied(), Some(80));
            assert!(this.sync_dm_history("f-dm"));
        });
        let mut dm_after = None;
        while let Ok(cmd) = b.home_rx.try_recv() {
            if let HomeCommand::OpenThreadAfter { with, after } = cmd && with == "f-dm" {
                dm_after = Some(after);
            }
        }
        assert_eq!(dm_after, Some(80), "DM delta sync must ask after contiguous watermark 80, never pushed 90");
        b.window.update(|this, _, _| {
            this.on_home_notes(
                "f-dm".into(),
                vec![mk_note(81, "f-dm", "offline-1"), mk_note(82, "f-dm", "offline-2"), mk_note(90, "f-dm", "live")],
                true,
                false,
                None,
                Some(80),
            );
            let ids: Vec<u64> = this.dm_notes.get("f-dm").unwrap().iter().map(|n| n.id).collect();
            assert_eq!(ids, vec![80, 81, 82, 90]);
            assert_eq!(this.dm_synced_id.get("f-dm").copied(), Some(90));
        });
    });
}

#[test]
fn around_jump_away_from_present_clears_watermark_before_snapshot_restore() {
    on_big_stack(|| {
        let mut b = open_room(2);
        let _rt_guard = b._rt.enter();
        let now = unix_now_ms();

        // Sync room to message #100.
        b.window.update(|this, window, cx| {
            this.on_net_event(
                NetEvent::History {
                    channel: ROOM.into(),
                    messages: vec![line(99, 0, 1_765_000_000_000), line(100, 1, 1_765_000_010_000)],
                    more: true,
                    newer: false,
                    around: None,
                    after: None,
                    before: None,
                },
                window,
                cx,
            );
            assert_eq!(this.room_synced_id.get(ROOM).copied(), Some(100));
            this.room_synced_at_ms.insert(ROOM.into(), now);
        });

        // Jump to an old message (#40) with newer=true (away from present): watermark MUST be cleared.
        b.window.update(|this, window, cx| {
            this.on_net_event(
                NetEvent::History {
                    channel: ROOM.into(),
                    messages: vec![
                        line(20, 0, 1_765_000_000_000),
                        line(40, 1, 1_765_000_005_000),
                        line(70, 2, 1_765_000_010_000),
                    ],
                    more: true,
                    newer: true,
                    around: Some(40),
                    after: None,
                    before: None,
                },
                window,
                cx,
            );
            assert!(!this.room_synced_id.contains_key(ROOM));
            assert!(!this.room_synced_at_ms.contains_key(ROOM));
        });

        // Snapshot -> simulate space switch/restart -> restore -> sync MUST ask fresh (`after: None`), never `after: Some(100)`.
        let url = b.window.update(|this, _, _| {
            if this.active_server_url.is_empty() {
                this.active_server_url = "https://squad.rooftop.gg".into();
            }
            this.save_current_space_snapshot();
            this.active_server_url.clone()
        });
        while b.net_rx.try_recv().is_ok() {}
        b.window.update(|this, _, _| {
            this.messages.clear();
            this.room_history_synced.clear();
            this.room_synced_id.clear();
            this.room_synced_at_ms.clear();
            this.room_newer.clear();
            assert!(this.restore_space_snapshot(&url));
            assert!(this.sync_room_history(ROOM));
        });
        let mut asked_after = None;
        while let Ok(cmd) = b.net_rx.try_recv() {
            if let NetCommand::History { channel, after, .. } = cmd && channel == ROOM {
                asked_after = Some(after);
            }
        }
        assert_eq!(
            asked_after,
            Some(None),
            "restoring an `around` jump window must fetch Fresh history, never delta after old watermark 100"
        );
    });
}
