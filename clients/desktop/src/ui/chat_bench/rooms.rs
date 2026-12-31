//! Servers and rooms: voice rooms, their chat, the server card, the rail, moving people, the hub, search.
use super::*;

#[test]
fn inline_audio_attachment_renders_and_toggles_playback_in_room() {
    on_big_stack(|| {
        let mut b = open_room(6);
        let id = b.last_id() + 1;
        let leave_mp3 = rooftop_core::assets_gen::SOUND_ASSETS
            .iter()
            .find(|(k, _)| *k == "leave")
            .map(|(_, bytes)| *bytes)
            .expect("bundled leave.mp3");
        let clip = crate::sounds::decode_clip_audio(leave_mp3, "mp3").expect("decode leave.mp3");

        // Append two audio attachments (idle + active) and draw in both Obsidian (dark) and Paper (light).
        b.frame(|this| {
            let mut m = line(id, 1, 1_765_000_000_000 + id * 60_000);
            m.text.clear();
            m.files = Some(vec![
                crate::protocol::FileRef {
                    id: "ab7da470ab7da470ab7da470ab7da470".into(),
                    mime: "audio/mpeg".into(),
                    width: 0,
                    height: 0,
                    name: Some("leave-ab7da470.mp3".into()),
                    size: Some(leave_mp3.len() as u64),
                    spoiler: None,
                    alt: None,
                    poster: None,
                    encrypted: None,
                },
                crate::protocol::FileRef {
                    id: "11223344112233441122334411223344".into(),
                    mime: "audio/ogg".into(),
                    width: 0,
                    height: 0,
                    name: Some("voice-note.opus".into()),
                    size: Some(14_200),
                    spoiler: None,
                    alt: None,
                    poster: None,
                    encrypted: None,
                },
            ]);
            this.messages.get_mut(ROOM).unwrap().push(m);
        });

        let url = b.window.read(|this, _| {
            this.attachment_file_url(false, "ab7da470ab7da470ab7da470ab7da470")
        });
        b.frame(|this| {
            let load_gen = this.sounds.clip_toggle_or_begin_load(&url).unwrap();
            assert!(this.sounds.clip_finish_load(&url, load_gen, Ok(clip), true));
            assert!(this.sounds.clip_seek_fraction(&url, 0.45));
        });
        assert!(b.window.read(|this, _| this.sounds.is_clip_playing()));
        assert!(b.window.read(|this, _| this.sounds.clip_meta(&url).is_some()));

        // Switch to light Paper theme and redraw active waveform + volume button without panic.
        b.frame(|this| {
            this.store.theme = crate::theme::ThemeChoice::Paper;
        });
        b.frame(|this| {
            assert!(this.sounds.clip_toggle_or_begin_load(&url).is_none());
        });
        assert!(!b.window.read(|this, _| this.sounds.is_clip_playing()));
    });
}

/// A voice channel never renders a paired chat column and allows sending Wizz directly from the voice dock
/// (including while browsing a standalone text channel) without requiring SEND_MESSAGES.
#[test]
fn voice_channel_separates_chat_and_enables_direct_wizz_and_owner_delete_guard() {
    on_big_stack(|| {
        let mut b = open_room_sized(2, 1440., 900.);
        b.frame(|this| {
            this.channels = vec![
                serde_json::from_value(serde_json::json!({ "id": "t-gen", "name": "général", "kind": "text", "readonly": true })).unwrap(),
                serde_json::from_value(serde_json::json!({ "id": "v-gen", "name": "Vocal", "kind": "voice", "textId": "t-gen" })).unwrap(),
            ];
            this.members.insert("me".into(), serde_json::from_value(serde_json::json!({ "id": "me", "name": "Moi", "player": true, "admin": true })).unwrap());
            this.me = Some("me".into());
            this.conn_status = crate::net::ConnStatus::Online;
            this.active_voice_channel = Some("v-gen".into());
            this.active_view = ActiveView::Room { channel_id: "t-gen".into(), read_only: false };
            this.server_info = Some(serde_json::from_value(serde_json::json!({ "app": "rooftop", "protocol": 2, "name": "TestSrv", "removable": true })).unwrap());
        });
        b.window.update(|this, _, _| {
            assert_eq!(this.text_channel_for_room("v-gen"), None);
            assert_eq!(this.text_channel_for_room("t-gen").as_deref(), Some("t-gen"));
            assert!(this.is_room_chat_folded("v-gen"));
            assert!(!this.is_room_chat_folded("t-gen"));
            assert!(this.can_dock_wizz(), "direct voice wizz must work even while viewing a readonly text channel");
            assert!(this.can_delete_server(), "owner of a removable server can delete it");
            this.members.get_mut("me").unwrap().admin = false;
            assert!(!this.can_delete_server(), "non-admin cannot delete a removable server");
            this.members.get_mut("me").unwrap().admin = true;
            this.server_info.as_mut().unwrap().removable = None;
            assert!(!this.can_delete_server(), "non-removable server (e.g. open hub) cannot be deleted");
        });
    });
}

/// Regression test: a line in the chat of a voice channel you are not looking at lights its row in the
/// column, from the counters the app keeps (`room_unread` on the channel's own text); muted, it stays quiet.
#[test]
fn a_voice_channel_row_says_its_chat_has_new_lines() {
    on_big_stack(|| {
        let mut b = open_room(5);
        b.frame(|this| {
            this.home_me = Some("me".into());
            for (id, name, kind) in [("hangout", "Hangout", "voice"), ("hangout-text", "Hangout", "text")] {
                this.channels.push(
                    serde_json::from_value(serde_json::json!({ "id": id, "name": name, "kind": kind }))
                        .expect("a bench channel"),
                );
            }
            this.room_unread.insert("hangout-text".into(), 2);
        });
        let rows = list_items(&mut b);
        assert!(
            rows.iter().any(|l| l == "Hangout, nouveaux messages"),
            "the voice row is lit: {rows:?}"
        );
        // Muted (here with a count left from before): nothing.
        b.frame(|this| {
            this.store.room_notify.insert("hangout".into(), "muted".into());
        });
        let rows = list_items(&mut b);
        assert!(rows.iter().any(|l| l == "Hangout"), "muted, the row says nothing: {rows:?}");
    });
}

/// Rooftop chantiers, 10 Dec. 2026 (« fiche de serveur »): the server's card at the top of its column (its
/// sentence, its numbers, its site and its rules), and its rules once on arrival until « J'ai lu, j'entre ».
#[test]
fn a_server_shows_its_card_and_its_rules_once_on_arrival() {
    on_big_stack(|| {
        // A short window (520 px): the rules' button still shows under the rules.
        let mut b = open_room_sized(5, 1200., 520.);
        let _rt_guard = b._rt.enter();
        b.frame(|this| {
            this.home_me = Some("me".into());
            this.active_server_url = "http://127.0.0.1:9".into();
            for (id, online) in [("me", true), ("ana", true), ("bob", false)] {
                this.members.insert(
                    id.into(),
                    serde_json::from_value(serde_json::json!({ "id": id, "name": id, "online": online, "player": true })).expect("a member"),
                );
            }
            this.server_info = Some(
                serde_json::from_value(serde_json::json!({
                    "app": "rooftop", "protocol": 1, "name": "WoW Forever", "password": false,
                    "about": "La guilde du jeudi", "site": "https://wowforever.example/guilde",
                    "rules": ["Respecte les gens", "Pas de pub"],
                    "online": 7, "members": 42, "voice": 3,
                }))
                .expect("a server"),
            );
        });
        let links = labelled_bounds(&mut b, "");
        // The numbers are the server's (three people here in the app, the door counts 7 · 42 · 3).
        b.window.update(|this, _, _| {
            assert_eq!(crate::ui::server_card::card_numbers(this.server_info.as_ref()), (7, 42, 3));
        });
        for want in ["wowforever.example/guilde", "Règles"] {
            assert!(links.iter().any(|(l, _)| l == want), "{want} on the card: {links:?}");
        }
        b.window.update(|this, _, cx| {
            this.show_server_rules_if_due();
            assert!(matches!(this.active_modal, Some(ModalKind::ServerRules { .. })), "the rules on arrival");
            cx.notify();
        });
        assert!(buttons(&mut b).iter().any(|l| l == "J'ai lu, j'entre"));
        b.window.update(|this, _, cx| {
            this.accept_server_rules(cx);
            assert_eq!(this.active_modal, None);
            this.show_server_rules_if_due();
            assert_eq!(this.active_modal, None, "read once, not again");
            // Someone else signed in on this computer reads them too.
            this.me = Some("ana".into());
            this.show_server_rules_if_due();
            assert!(matches!(this.active_modal, Some(ModalKind::ServerRules { .. })), "read by whoever is signed in");
            this.accept_server_rules(cx);
            this.me = Some("me".into());
            // New rules: shown again.
            if let Some(info) = this.server_info.as_mut() {
                info.rules = Some(vec!["Respecte les gens".into(), "Pas de pub".into(), "Le vocal".into()]);
            }
            this.show_server_rules_if_due();
            assert!(matches!(this.active_modal, Some(ModalKind::ServerRules { .. })), "changed rules are read again");
            if let Some(info) = this.server_info.as_mut() {
                info.rules = Some((1..=10).map(|n| format!("Règle {n} : {}", "on se respecte et on joue ensemble ".repeat(5))).collect());
            }
            cx.notify();
        });
        let enter = labelled_bounds(&mut b, "J'ai lu, j'entre");
        let (_, at) = enter.first().expect("the button");
        assert!(at.origin.y >= px(0.) && at.origin.y + at.size.height <= px(520.), "the button shows in a 520 px window: {at:?}");
        // An event of the server kept for a call elsewhere neither closes nor opens these rules.
        b.window.update(|this, _, _| {
            let here = this.active_server_url.clone();
            this.in_parked_voice_event = true;
            this.active_server_url = "http://elsewhere.example".into();
            this.show_server_rules_if_due();
            this.in_parked_voice_event = false;
            this.active_server_url = here;
            assert!(matches!(this.active_modal, Some(ModalKind::ServerRules { .. })), "the rules stay open");
        });
    });
}

#[test]
fn roles_header_keeps_its_inset_when_scrolled_and_scaled() {
    on_big_stack(|| {
        let mut b = open_room_sized(3, 1440., 900.);
        b.frame(|this| {
            this.server_caps = Some(crate::protocol::PlaceCapabilities {
                manage_roles: true,
                ..Default::default()
            });
            this.roles = (0..8).map(|id| serde_json::from_value(serde_json::json!({
                "id": format!("role-{id}"), "name": format!("Role {id}"), "position": id,
                "color": "#FFFFFF", "perms": 0, "isSystem": false, "isDefault": false,
                "badge": if id == 1 { Some("MOD") } else { None },
            })).unwrap()).collect();
            this.active_modal = Some(ModalKind::ServerOptions);
            this.server_opt_tab = "roles";
            this.roles_tab = "perms";
        });
        for size in [14, 20] {
            b.frame(|this| this.store.font_size = size);
            for offset in [0., -96.] {
                b.frame(|this| this.roles_matrix_scroll_x.set_offset(point(px(offset), px(0.))));
                b.frame(|_| {});
                b.window.read(|this, _| {
                    let head = &this.roles_matrix_head_scroll_x;
                    let content = head.bounds_for_item(0).expect("role headings");
                    let bounds = head.bounds();
                    assert_eq!(head.offset().x, px(offset));
                    assert!(content.top() - bounds.top() >= px(7.5), "{bounds:?} {content:?}");
                    assert!(bounds.bottom() - content.bottom() >= px(7.5), "{bounds:?} {content:?}");
                });
            }
        }
    });
}

#[test]
fn a_refused_save_of_the_server_settings_is_sent_again_and_only_a_said_back_one_is_kept() {
    on_big_stack(|| {
        let mut b = open_room(5);
        let _rt_guard = b._rt.enter();
        let info = |name: &str| -> rooftop_core::protocol::ServerInfo {
            serde_json::from_value(serde_json::json!({ "app": "rooftop", "protocol": 1, "name": name, "password": false })).expect("a server")
        };
        b.window.update(|this, _, cx| {
            this.me = Some("me".into());
            this.members.insert("me".into(), serde_json::from_value(serde_json::json!({ "id": "me", "name": "me", "admin": true, "player": true })).expect("me"));
            this.server_info = Some(info("Squad"));
            this.open_server_options(cx);
            this.server_name_input.update(cx, |s, cx| s.emplace("Squad FR", cx));
            this.save_server_settings(cx);
            // Refused (too fast): nothing said back, so it is not saved and a new click sends it again.
            assert_eq!(this.server_opt_opened.name, "Squad", "not saved before the server says so");
            this.save_server_settings(cx);
            assert_eq!(this.server_opt_opened.name, "Squad");
        });
        b.window.update(|this, window, cx| {
            this.on_net_event(NetEvent::Info(info("Squad FR")), window, cx);
            assert_eq!(this.server_opt_opened.name, "Squad FR", "saved once the server says it back");
            assert!(this.server_opt_saving.is_none());
        });
    });
}

/// Testeurs, Dec. 2026: the icon of a server we just left kept its « en vocal » badge (the catch-up seen while we
/// were there, us included). Leaving the call there forgets who was live there until the catch-up is fetched again.
#[test]
fn a_server_left_in_voice_loses_its_voice_badge_on_the_rail() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, _| {
            this.http.front_url = "https://new.rooftop.test".into();
            this.voice_space = Some(VoiceSpace {
                url: "https://squad.rooftop.test".into(),
                status: Some(ConnStatus::Online),
                ..VoiceSpace::default()
            });
            this.catchup_servers = vec![serde_json::from_value(serde_json::json!({
                "slug": "squad", "name": "Squad", "unread": 0, "mentions": 0, "liveCount": 1
            }))
            .expect("a catch-up server")];
            this.catchup_items = vec![serde_json::from_value(serde_json::json!({
                "serverSlug": "squad", "serverName": "Squad", "channelId": "vc", "textChannelId": "vc",
                "channelName": "Vocal", "channelKind": "voice", "unread": 0, "mentions": 0, "lastAt": 0,
                "liveCount": 1, "liveMembers": [{ "name": "Moi" }]
            }))
            .expect("a catch-up item")];
            this.drop_voice_space();
            assert_eq!(this.space_live_voice_info("squad"), (0, Vec::new()), "no badge on the server left");
        });
    });
}

/// Regression test: a click on a voice room in the list connects and opens the voice room's screen
/// rather than leaving the previous text room displayed.
#[test]
fn a_click_on_a_voice_room_in_the_list_opens_its_screen() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, cx| {
            this.home_me = Some("me".into());
            this.channels.push(
                serde_json::from_value(serde_json::json!({ "id": "vc-1", "name": "Salon vocal", "kind": "voice" }))
                    .expect("a voice room"),
            );
            cx.notify();
        });
        let rows = labelled_bounds(&mut b, "Salon vocal");
        let (_, at) = rows.first().unwrap_or_else(|| panic!("the voice room in the list: {rows:?}"));
        b.window.simulate_click(at.center(), MouseButton::Left);
        b.window.draw();
        b.window.read(|this, _| {
            assert_eq!(this.active_voice_channel.as_deref(), Some("vc-1"), "in voice there");
            assert!(
                matches!(&this.active_view, ActiveView::Room { channel_id, .. } if channel_id == "vc-1"),
                "its screen is open: {:?}",
                this.active_view
            );
        });
    });
}

/// Regression test: the left Messages / Friends sidebar must scroll when conversations
/// exceed the viewport height.
#[test]
fn ui_guardrail_messages_sidebar_scrolls_when_friends_overflow() {
    on_big_stack(|| {
        let mut b = open_room_sized(1, 1280., 640.);
        b.frame(|this| {
            this.home_me = Some("me".into());
            this.home_synced = true;
            this.left_tab = LeftTab::Friends;
            this.active_view = ActiveView::Dm { with: "f0".into() };
            this.friends = (0..25)
                .map(|i| {
                    serde_json::from_value::<FriendPerson>(serde_json::json!({
                        "id": format!("f{i}"),
                        "name": format!("Ami {i}"),
                        "online": i < 12,
                    }))
                    .expect("friend")
                })
                .collect();
        });
        b.frame(|_| {});
        let lists = labelled_bounds(&mut b, "Conversations privées");
        assert_eq!(lists.len(), 1, "expected DM sidebar list: {lists:?}");
        let list_bounds = lists[0].1;
        let max_y = b.window.read(|this, _| this.friends_scroll.max_offset().y);
        assert!(
            max_y > px(100.),
            "25 friends in 640px height must overflow and be scrollable, got max_offset.y={max_y:?}"
        );
        let before = b.window.read(|this, _| this.friends_scroll.offset().y);
        b.window.simulate_mouse_move(list_bounds.center());
        b.window.simulate_scroll(list_bounds.center(), point(px(0.), px(-240.)));
        b.frame(|_| {});
        let after = b.window.read(|this, _| this.friends_scroll.offset().y);
        assert!(
            after < before - px(20.),
            "wheel scroll must move left messages sidebar: before={before:?} after={after:?}"
        );
    });
}

/// Regression test: a server owner (who also has `can_reorder_channels() == true`)
/// dragging a member from one voice room onto another must actually drop and emit `ClientMessage::Move`.
#[test]
fn ui_guardrail_owner_can_drag_move_member_between_voice_rooms() {
    on_big_stack(|| {
        let mut b = open_room_sized(1, 1400., 800.);
        b.frame(|this| {
            this.left_tab = LeftTab::Rooms;
            this.server_info = Some(
                serde_json::from_value(serde_json::json!({
                    "app": "rooftop",
                    "protocol": 2,
                    "name": "Squad",
                    "open": false
                }))
                .expect("info"),
            );
            this.channels = vec![
                serde_json::from_value(serde_json::json!({ "id": "vc-1", "name": "Lounge", "kind": "voice" }))
                    .expect("vc1"),
                serde_json::from_value(serde_json::json!({ "id": "vc-2", "name": "Werewolf", "kind": "voice" }))
                    .expect("vc2"),
            ];
            let owner: Member = serde_json::from_value(serde_json::json!({
                "id": "me",
                "name": "Ayk",
                "admin": true,
                "player": true,
                "online": true,
                "voice": { "channel": "vc-2", "muted": false, "deafened": false }
            }))
            .expect("owner");
            let member: Member = serde_json::from_value(serde_json::json!({
                "id": "ludus",
                "name": "Ludus",
                "player": true,
                "online": true,
                "voice": { "channel": "vc-1", "muted": false, "deafened": false }
            }))
            .expect("member");
            this.members.insert("me".into(), owner);
            this.members.insert("ludus".into(), member);
            this.active_view = ActiveView::Room { channel_id: "vc-2".into(), read_only: false };
            assert!(
                this.can_reorder_channels(),
                "owner must have can_reorder_channels() == true to exercise the dual can_drop path"
            );
        });
        b.frame(|_| {});
        let from_row = labelled_bounds(&mut b, "Ludus")
            .into_iter()
            .find(|(_, r)| f32::from(r.origin.x) < 340.0)
            .expect("Ludus occupant row in sidebar")
            .1;
        let to_row = labelled_bounds(&mut b, "Werewolf")
            .into_iter()
            .find(|(_, r)| f32::from(r.origin.x) < 340.0)
            .expect("Werewolf voice channel row")
            .1;

        let start = from_row.center();
        let end = to_row.center();
        b.window.simulate_mouse_move(start);
        b.window.simulate_mouse_down(start, MouseButton::Left);
        for step in 1..=8 {
            let t = step as f32 / 8.0;
            let pos = point(
                start.x + (end.x - start.x) * t,
                start.y + (end.y - start.y) * t,
            );
            b.window.simulate_event(gpui::MouseMoveEvent {
                position: pos,
                pressed_button: Some(MouseButton::Left),
                modifiers: gpui::Modifiers::default(),
            });
            b.frame(|_| {});
        }
        b.window.simulate_mouse_up(end, MouseButton::Left);
        b.frame(|_| {});

        let mut moved = false;
        while let Ok(cmd) = b.net_rx.try_recv() {
            if let NetCommand::SendRaw(ClientMessage::Move { member, channel }) = cmd {
                if member == "ludus" && channel == "vc-2" {
                    moved = true;
                }
            }
        }
        assert!(
            moved,
            "dragging Ludus onto Werewolf as owner must emit ClientMessage::Move"
        );
    });
}

/// AK90 regression guardrail: a signed-in non-admin user can leave the official Rooftop hub
/// cleanly (removed from rail, no kick toast, no auto-reconnect across devices) and rejoin
/// anytime via the 1-click button in Discover.
#[test]
fn ui_guardrail_leave_and_rejoin_official_hub() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        let hub_url = "https://hub.rooftop.gg".to_string();
        b.window.update(|this, _, _| {
            this.http = RooftopHttp::new(
                "https://new.rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                Some("sid=test".into()),
            );
            *this.place_url.lock() = hub_url.clone();
            this.active_server_url.clear();
            // Simulate cold-launch startup cache hydration of Hub rooms before Home welcome arrives.
            this.hydrated_from_cache = true;
            this.active_view = ActiveView::Place;
            this.spaces.clear();
            this.store.hub_left = false;
            this.members.insert(
                "me".into(),
                serde_json::from_value(serde_json::json!({
                    "id": "me",
                    "name": "AK90",
                    "admin": false,
                    "player": true,
                    "online": true
                }))
                .expect("member"),
            );
        });
        while b.net_rx.try_recv().is_ok() {}

        // 1. Cross-device Home Welcome with `hub_left: true` must NEVER auto-connect to Hub,
        //    must omit Hub from the server rail, and must expose the 1-click rejoin button in Discover.
        let _ = b.home_evt_tx.send(HomeEvent::Welcome {
            me: "acc-ak90".into(),
            friends: vec![],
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
            onboarded_at: Some(1),
            push_phones: (0, 0),
            staff: false,
            spaces: vec![],
            space_order: vec![],
            space_layout: None,
            hub_left: true,
            profiles: vec![],
            dm_privacy: "friends".into(),
            friend_privacy: "everyone".into(),
            dm_requests: vec![],
            inventory: Default::default(),
        });
        b.window.update(|this, window, cx| {
            this.drain_home_events(window, cx);
        });
        b.frame(|_| {});
        let mut hub_connects = 0usize;
        while let Ok(cmd) = b.net_rx.try_recv() {
            if let NetCommand::Connect { server_url, .. } = cmd
                && server_url.contains("hub.rooftop.gg")
            {
                hub_connects += 1;
            }
        }
        assert_eq!(hub_connects, 0, "Welcome with hub_left=true must never auto-connect Hub");
        b.window.read(|this, _| {
            assert!(this.store.hub_left);
            assert!(this.channels.is_empty(), "hydrated cold-launch Hub channels must be cleared on hub_left=true");
            assert!(this.messages.is_empty(), "hydrated cold-launch Hub messages must be cleared on hub_left=true");
            assert_eq!(this.active_view, ActiveView::Home, "hydrated Hub Place view must switch to Home on hub_left=true");
        });
        assert!(
            labelled_bounds(&mut b, "Rooftop").is_empty(),
            "Hub tile must stay hidden from the server rail when hub_left=true"
        );

        // Supply a local directory snapshot and exercise the real Discover button.
        b.frame(|this| {
            this.active_view = ActiveView::Discover;
            this.directory.places = Some(vec![rooftop_net::account::PublicPlace {
                slug: "hub".into(),
                name: "Rooftop".into(),
                address: hub_url.clone(),
                ..Default::default()
            }]);
        });
        assert_eq!(labelled_bounds(&mut b, "Rejoindre : Rooftop").len(), 1);
        click_button(&mut b, "Rejoindre : Rooftop");
        assert!(b.window.read(|this, _| this.pending_hub_rejoin));

        // 2. Explicit Hub rejoin sets pending_hub_rejoin so a stale pre-rejoin Home Spaces push
        //    (`hub_left: true`) cannot abort the join, and Hub tile reappears in the rail.
        b.window.update(|this, _, _| {
            this.members.insert(
                "me".into(),
                serde_json::from_value(serde_json::json!({
                    "id": "me",
                    "name": "AK90",
                    "admin": false,
                    "player": true,
                    "online": true
                }))
                .expect("member"),
            );
            this.active_view = ActiveView::Room {
                channel_id: ROOM.into(),
                read_only: true,
            };
        });
        let _ = b.home_evt_tx.send(HomeEvent::Spaces {
            list: vec![],
            space_order: vec![],
            hub_left: true,
        });
        b.window.update(|this, window, cx| {
            this.drain_home_events(window, cx);
        });
        b.frame(|_| {});
        b.window.read(|this, _| {
            assert!(!this.store.hub_left, "stale hub_left=true must not abort in-flight explicit rejoin");
            assert_eq!(this.current_space_slug().as_deref(), Some("hub"));
        });
        // Once Home confirms hub_left=false, pending_hub_rejoin clears cleanly.
        let _ = b.home_evt_tx.send(HomeEvent::Spaces {
            list: vec![],
            space_order: vec![],
            hub_left: false,
        });
        b.window.update(|this, window, cx| {
            this.drain_home_events(window, cx);
        });
        assert!(!b.window.read(|this, _| this.pending_hub_rejoin));
        assert!(
            !labelled_bounds(&mut b, "Rooftop").is_empty(),
            "Hub tile must reappear in the rail after rejoining"
        );

        // 3. Space context menu on Hub shows Leave server to everyone signed in, admins included, but not to its owner.
        b.window.update(|this, _, _| {
            this.open_menu_at(
                "space:hub",
                menu::MenuKind::SpaceMenu("hub".into()),
                gpui::point(px(64.), px(120.)),
                false,
            );
        });
        b.frame(|_| {});
        assert!(
            !labelled_bounds(&mut b, "Quitter le serveur").is_empty(),
            "Hub space menu must offer Leave server to non-admin signed-in users"
        );
        b.window.update(|this, _, _| {
            // The server let us in: it says who we are there.
            this.me = Some("me".into());
            this.members.get_mut("me").unwrap().role_ids = Some(vec!["admin".into()]);
        });
        b.frame(|_| {});
        assert!(
            !labelled_bounds(&mut b, "Quitter le serveur").is_empty(),
            "Hub space menu must offer Leave server to Hub admins"
        );
        b.window.update(|this, _, _| {
            let me = this.members.get_mut("me").unwrap();
            me.role_ids = None;
            me.admin = true;
        });
        b.frame(|_| {});
        assert!(
            labelled_bounds(&mut b, "Quitter le serveur").is_empty(),
            "Hub space menu must hide Leave server from its owner"
        );

        // 3b. Clicking the server header opens SpaceMenu, and clicking it a second time closes it
        //     instead of leaking through `#menu-backdrop` and immediately re-opening it.
        b.window.update(|this, _, _| {
            this.close_menu();
        });
        b.frame(|_| {});
        let srv_head_boxes = labelled_bounds(&mut b, "Rooftop");
        let srv_head_rect = srv_head_boxes
            .iter()
            .map(|(_, r)| *r)
            .find(|r| f32::from(r.origin.x) > 56.0 && f32::from(r.origin.y) < 180.0)
            .expect("expected sidebar #space-srv-head button");
        let srv_head_pt = srv_head_rect.center();
        b.window.simulate_mouse_down(srv_head_pt, MouseButton::Left);
        b.window.simulate_mouse_up(srv_head_pt, MouseButton::Left);
        b.frame(|_| {});
        assert!(
            b.window.read(|this, _| this.open_menu.as_ref().is_some_and(|m| m.tag == "space-srv-head")),
            "first click on server header must open SpaceMenu"
        );
        b.window.simulate_mouse_down(srv_head_pt, MouseButton::Left);
        b.window.simulate_mouse_up(srv_head_pt, MouseButton::Left);
        b.frame(|_| {});
        assert!(
            b.window.read(|this, _| this.open_menu.is_none()),
            "second click on server header must close SpaceMenu cleanly (menu-backdrop must occlude)"
        );

        // 4. Stale auth_epoch leave result is ignored; current session's leave disconnects Hub cleanly,
        //    navigates to Home, hides Hub from rail, and suppresses kick toast.
        while b.net_rx.try_recv().is_ok() {}
        b.window.update(|this, _, _| {
            this.close_menu();
            this.members.get_mut("me").unwrap().admin = false;
            let cur_epoch = this.http.current_auth_epoch();
            this.on_space_left("hub".into(), cur_epoch.wrapping_add(1), Ok(()));
            assert!(!this.store.hub_left, "stale auth_epoch leave result must be ignored");
            this.leaving_space_slug = Some("hub".into());
            this.toasts.clear();
            this.on_space_left("hub".into(), cur_epoch, Ok(()));
        });
        b.frame(|_| {});
        let mut disconnected_view = false;
        while let Ok(cmd) = b.net_rx.try_recv() {
            if matches!(cmd, NetCommand::DisconnectView) {
                disconnected_view = true;
            }
        }
        assert!(disconnected_view, "leaving Hub must send NetCommand::DisconnectView");
        // A regional server does not hold the list: Home is told, for any server but the Hub.
        let dropped = |b: &mut Bench| {
            std::iter::from_fn(|| b.home_rx.try_recv().ok())
                .filter_map(|cmd| if let HomeCommand::SpaceDrop(slug) = cmd { Some(slug) } else { None })
                .collect::<Vec<_>>()
        };
        assert!(dropped(&mut b).is_empty(), "leaving Hub is not a dropped server");
        b.window.update(|this, _, _| {
            let cur_epoch = this.http.current_auth_epoch();
            this.on_space_left("squad".into(), cur_epoch, Err("owner".into()));
            this.on_space_left("squad".into(), cur_epoch, Ok(()));
        });
        assert_eq!(dropped(&mut b), ["squad"]);
        b.window.read(|this, _| {
            assert!(this.store.hub_left);
            assert!(this.active_server_url.is_empty());
            assert_eq!(this.active_view, ActiveView::Home);
            assert!(
                !this.toasts.iter().any(|t| t.title.contains("exclu") || t.title.contains("kicked")),
                "leaving Hub must never show a kick toast"
            );
        });
        assert!(
            labelled_bounds(&mut b, "Rooftop").is_empty(),
            "Hub tile must disappear from rail immediately after leaving"
        );

        // 5. On a second device (no local leaving_space_slug, hub_left=false), server `refused: left`
        //    sets hub_left=true, disconnects Hub, returns to Home, and emits ZERO kick toasts.
        b.window.update(|this, _, _| {
            this.store.hub_left = false;
            this.leaving_space_slug = None;
            this.active_server_url = hub_url.clone();
            this.active_view = ActiveView::Room {
                channel_id: ROOM.into(),
                read_only: true,
            };
            this.toasts.clear();
            this.on_status(Some(hub_url.clone()), ConnStatus::Refused, "left".into());
        });
        b.window.read(|this, _| {
            assert!(this.store.hub_left, "refused:left on Hub must persist hub_left=true");
            assert!(this.active_server_url.is_empty());
            assert_eq!(this.active_view, ActiveView::Home);
            assert!(
                !this.toasts.iter().any(|t| t.title.contains("exclu") || t.title.contains("kicked")),
                "cross-device refused:left must never show a kick toast"
            );
        });
    });
}

#[test]
fn search_result_jumps_to_standalone_text_channel_without_conflicting_history() {
    let mut b = open_room(60);
    // Add a second standalone text channel (like #rooftop) that is not currently open.
    b.frame(|this| {
        this.room_history_synced.insert(ROOM.to_string());
        this.channels.push(
            serde_json::from_value(serde_json::json!({ "id": "text-rooftop", "name": "rooftop", "kind": "text" }))
                .expect("standalone text channel"),
        );
        this.msg_search_open = true;
    });
    while b.net_rx.try_recv().is_ok() {}

    // 1. Clicking a search result for a message already loaded in the current standalone text channel
    //    must close search, jump directly, flash the message, and emit NO network fetch.
    b.frame(|this| {
        this.open_msg_search_result(ROOM, 5);
    });
    b.frame(|this| {
        assert!(!this.msg_search_open, "search modal must close on result click");
        assert!(
            matches!(&this.active_view, ActiveView::Room { channel_id, .. } if channel_id == ROOM),
            "must stay in the standalone text channel"
        );
        assert_eq!(
            this.jump_flash_msg.map(|(id, _)| id),
            Some(5),
            "already-loaded target message must flash immediately"
        );
        assert!(this.jump_to.is_none(), "already-loaded target must not stay queued");
    });
    let mut cmds = Vec::new();
    while let Ok(cmd) = b.net_rx.try_recv() {
        cmds.push(cmd);
    }
    assert!(cmds.is_empty(), "already-loaded search jump must not issue History fetches, got {cmds:?}");

    // 2. Clicking a search result in another standalone text channel whose target is not loaded
    //    must switch to that channel and send ONLY an `around: Some(id)` fetch (never a racing `before: None`).
    b.frame(|this| {
        this.msg_search_open = true;
        this.open_msg_search_result("text-rooftop", 999);
    });
    b.frame(|this| {
        assert!(!this.msg_search_open, "search modal must close");
        assert!(
            matches!(&this.active_view, ActiveView::Room { channel_id, .. } if channel_id == "text-rooftop"),
            "must switch to standalone text channel text-rooftop, got {:?}",
            this.active_view
        );
        assert_eq!(this.jump_to, Some(("text-rooftop".to_string(), 999)));
    });
    let mut history_cmds = Vec::new();
    while let Ok(cmd) = b.net_rx.try_recv() {
        if let NetCommand::History { channel, before, after, around } = cmd {
            history_cmds.push((channel, before, after, around));
        }
    }
    assert_eq!(
        history_cmds,
        vec![("text-rooftop".to_string(), None, None, Some(999))],
        "must send exactly one around=999 History request with no racing latest-page fetch"
    );
}

/// A room whose last message is a video being played by the embedded WebView (Windows, Mac).
fn room_playing_a_video() -> Bench {
    let mut b = open_room(6);
    let id = b.last_id() + 1;
    b.frame(|this| {
        let mut m = line(id, 1, 1_765_000_000_000 + id * 60_000);
        m.text.clear();
        m.files = Some(vec![crate::protocol::FileRef {
            id: "ab7da470ab7da470ab7da470ab7da470".into(),
            mime: "video/mp4".into(),
            width: 1280,
            height: 720,
            name: Some("clip.mp4".into()),
            size: Some(1_000_000),
            spoiler: None,
            alt: None,
            poster: None,
            encrypted: None,
        }]);
        this.messages.get_mut(ROOM).unwrap().push(m);
        this.inline_video_embed_url = Some(this.attachment_file_url(false, "ab7da470ab7da470ab7da470ab7da470"));
        this.inline_video_embed_view = Some(this.active_view.clone());
    });
    b.frame(|_| {});
    assert!(b.window.read(|this, _| this.inline_video_embed_rect.get().is_some()), "the video has its place on screen");
    b
}

/// Regression test: the video WebView must follow chat scrolling at 60 fps (16 ms pump) both when
/// focused and when unfocused after clicking inside the video.
#[test]
fn a_playing_chat_video_follows_the_scroll_at_every_frame() {
    on_big_stack(|| {
        let mut b = room_playing_a_video();
        for focused in [true, false] {
            b.window.update(|this, _, _| this.last_window_focused = focused);
            assert_eq!(b.window.read(|this, _| this.pump_interval_ms()), 16, "focused: {focused}");
        }
        b.frame(|this| this.inline_video_embed_url = None);
        assert_ne!(b.window.read(|this, _| this.pump_interval_ms()), 16, "back to rest once closed");
    });
}

/// Regression test: opening a menu far from the inline chat video must not hide or reload the video.
#[test]
fn a_menu_hides_the_chat_video_only_when_it_lies_over_it() {
    on_big_stack(|| {
        let mut b = room_playing_a_video();
        let covered = |b: &mut Bench| {
            b.frame(|_| {});
            b.window.read(|this, _| this.popover_lies_over(this.inline_video_embed_rect.get().expect("video place")))
        };
        assert!(!covered(&mut b), "nothing open");

        // Where the click on the server's name opens it.
        b.window.update(|this, _, _| {
            this.open_menu_at("space-srv-head", menu::MenuKind::SpaceMenu("hub".into()), point(px(72.), px(96.)), false);
        });
        assert!(!covered(&mut b), "the server menu is beside the video");
        assert!(b.window.read(|this, _| !this.overlay_cutouts.borrow().is_empty()), "the menu is drawn");

        b.window.update(|this, _, _| {
            let at = this.inline_video_embed_rect.get().unwrap().center();
            this.close_menu();
            this.open_menu_at("chat-input", menu::MenuKind::ChatInput(At::Main), at, false);
        });
        assert!(covered(&mut b), "a menu opened on the video hides it");

        b.window.update(|this, _, _| this.close_menu());
        assert!(!covered(&mut b), "back once closed");
    });
}

/// Regression test: clicking the bell button a second time closes the notifications panel instead of
/// falling through the backdrop and immediately reopening it.
#[test]
fn a_second_click_on_the_bell_closes_the_notifications() {
    on_big_stack(|| {
        let mut b = room_playing_a_video();
        let bell = labelled_bounds(&mut b, "Boîte de réception")[0].1.center();
        for open in [true, false] {
            b.window.simulate_mouse_down(bell, MouseButton::Left);
            b.frame(|_| {});
            b.window.simulate_mouse_up(bell, MouseButton::Left);
            b.frame(|_| {});
            assert_eq!(b.window.read(|this, _| this.inbox_open), open);
        }
    });
}

#[test]
fn home_friends_can_page_to_the_last_offline_friend_and_back() {
    on_big_stack(|| {
        let mut b = open_room_sized(1, 1100., 700.);
        b.frame(|this| {
            this.home_me = Some("me".into());
            this.home_synced = true;
            this.active_view = ActiveView::Home;
            this.friends = (0..35).map(|i| serde_json::from_value(serde_json::json!({
                "id": format!("f{i}"), "name": format!("Ami {i}"), "online": i < 10,
            })).unwrap()).collect();
        });
        for (label, forward) in [("Amis suivants", true), ("Amis précédents", false)] {
            for _ in 0..10 {
                b.frame(|_| {});
                b.frame(|_| {});
                let Some((_, at)) = labelled_bounds(&mut b, label).into_iter().next() else { break };
                b.window.simulate_click(at.center(), MouseButton::Left);
            }
            b.window.read(|this, _| {
                let rail = &this.presence_scroll;
                assert!(rail.max_offset().x > px(100.));
                let expected = if forward { -rail.max_offset().x } else { px(0.) };
                assert_eq!(rail.offset().x, expected, "{label}");
            });
        }
    });
}

#[test]
fn dm_room_invites_open_text_and_voice_on_a_parked_server_without_moving_the_call() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, window, cx| {
            this.http.front_url = "https://new.rooftop.gg".into();
            *this.place_url.lock() = "https://hub.rooftop.gg".into();
            this.active_server_url = "https://hub.rooftop.gg".into();
            this.active_voice_channel = Some("call".into());
            this.active_view = ActiveView::Dm { with: "friend".into() };
            this.voice_space = Some(VoiceSpace {
                url: "https://studio.rooftop.gg".into(),
                status: Some(ConnStatus::Online),
                channels: serde_json::from_value(serde_json::json!([
                    {"id":"general","kind":"text","name":"General"},
                    {"id":"lounge","kind":"voice","name":"Lounge"},
                    {"id":"call","kind":"voice","name":"Call"}
                ])).unwrap(),
                ..VoiceSpace::default()
            });
            for room in ["general", "lounge"] {
                this.handle_deep_link(&format!("https://rooftop.gg/i/studio#i=abc&r={room}"), cx);
                assert_eq!(this.active_view, ActiveView::Room { channel_id: room.into(), read_only: true });
                assert_eq!(this.server_voice_here(), Some("call"));
                assert!(this.pending_join_room.is_none());
            }
            this.handle_deep_link("https://rooftop.gg/i/studio#r=private&rk=key", cx);
            assert_eq!(this.pending_join_room.as_deref(), Some("private"));
            this.channels.push(serde_json::from_value(serde_json::json!({
                "id":"private", "kind":"text", "name":"Private"
            })).unwrap());
            this.on_net_event(NetEvent::RoomUnlocked("private".into()), window, cx);
            assert_eq!(this.active_view, ActiveView::Room { channel_id: "private".into(), read_only: true });
            assert_eq!(this.server_voice_here(), Some("call"));
        });
    });
}

#[test]
fn a_private_voice_room_has_no_duplicate_in_the_sidebar() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, cx| {
            this.home_me = Some("me".into());
            this.channels.push(serde_json::from_value(serde_json::json!({
                "id":"cave", "kind":"voice", "name":"Cave", "access":"key", "hasRoomKey":true, "inviteCode":"abc"
            })).unwrap());
            assert!(this.room_invite_url("cave").ends_with("r=cave&rk=abc"));
            cx.notify();
        });
        let rows = labelled_bounds(&mut b, "");
        assert!(!rows.iter().any(|(label, _)| label.ends_with(" · Cave")));
        b.window.read(|this, _| assert_ne!(this.server_voice_here(), Some("cave")));
    });
}

#[test]
fn personal_profile_link_defers_until_home_live_and_never_auto_mutates_from_external_links() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        while b.home_rx.try_recv().is_ok() {}
        b.window.update(|this, _, cx| {
            this.http.front_url = "https://new.rooftop.gg".into();
            this.store.account_cookie = Some("sid=live".into());
            this.store.saved_name = "Ayk".into();
            this.home_synced = false;
            this.home_live = false;
            this.toasts.clear();

            // 1. Opening someone's profile link while signed in & before Home WS is live must defer
            // cleanly without emitting an "Offline: action not sent" error or sending HomeCommand!
            this.handle_deep_link("https://rooftop.gg/i/%40H%C3%A9ri", cx);
            assert_eq!(
                this.pending_deep_link.as_deref(),
                Some("https://rooftop.gg/i/%40H%C3%A9ri"),
                "signed-in link before home_live must be queued for HomeEvent::Welcome"
            );
            assert!(
                this.toasts.iter().all(|t| !t.title.to_lowercase().contains("hors-ligne") && !t.title.to_lowercase().contains("offline")),
                "must never flash an offline error toast while connecting: {:?}",
                this.toasts.iter().map(|t| &t.title).collect::<Vec<_>>()
            );

            // Opening a DM while offline must NOT send passive read/sync commands onto a dead WS.
            this.open_dm("u_heri");
        });
        assert!(b.home_rx.try_recv().is_err(), "must not dispatch any HomeCommand before Home WS is live");

        b.window.update(|this, _, cx| {
            // 2. Once Home WS is live & synced, replaying the link routes existing friend straight to DM (Unicode case-insensitive).
            this.home_live = true;
            this.home_synced = true;
            this.friends = vec![serde_json::from_value(serde_json::json!({
                "id": "u_heri",
                "name": "HÉRI",
                "online": true,
                "status": "online"
            })).unwrap()];
            let raw = this.pending_deep_link.take().unwrap();
            this.handle_deep_link(&raw, cx);
            assert_eq!(this.active_view, ActiveView::Dm { with: "u_heri".into() });

            // 3. Opening own profile link (/u/ or /i/@) opens own Profile settings tab cleanly.
            this.handle_deep_link("https://rooftop.gg/u/Ayk", cx);
            assert_eq!(this.active_view, ActiveView::Settings);
            assert_eq!(this.settings_tab, SettingsTab::Profile);

            // 4. External deep link for an incoming ask MUST NOT auto-accept (CSRF protection).
            this.friend_asks = vec![serde_json::from_value(serde_json::json!({
                "id": "u_cap",
                "name": "Capponuts"
            })).unwrap()];
            this.handle_deep_link("rooftop://u/Capponuts", cx);
            assert_eq!(this.friend_asks.len(), 1, "external OS link must not silently accept incoming friend request");
            assert_eq!(this.left_tab, LeftTab::Friends);

            // 5. External deep link for a stranger MUST pre-fill the add-friend input without auto-sending.
            this.handle_deep_link("https://rooftop.gg/i/@a.b-c_d", cx);
            assert!(this.add_friend_open, "stranger link must open confirmation input");
            assert_eq!(this.friend_add_input.read(cx).as_str(), "a.b-c_d");

            // 6. Explicit in-app card click on an incoming ask DOES accept directly.
            this.open_friend_link("Capponuts", true, cx);
            assert!(this.friend_asks.is_empty(), "explicit in-app Accept card click must accept");
        });
    });
}

#[test]
fn pending_chat_image_renders_quiet_skeleton_without_raw_filename_and_locked_e2ee_shows_unavailable() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, cx| {
            this.active_server_url = "https://hub.rooftop.gg".into();
            let plain_msg: Message = serde_json::from_value(serde_json::json!({
                "id": 901,
                "channel": ROOM,
                "author": "u2",
                "name": "Mia",
                "text": "",
                "at": 1_700_000_000_000u64,
                "files": [{
                    "id": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    "name": "IMG_4891_RAW_SECRET_FILENAME.png",
                    "type": "image/png",
                    "size": 4_200_000,
                    "width": 1920,
                    "height": 1080
                }]
            })).unwrap();
            let enc_msg: Message = serde_json::from_value(serde_json::json!({
                "id": 902,
                "channel": ROOM,
                "author": "u2",
                "name": "Mia",
                "text": "",
                "at": 1_700_000_001_000u64,
                "files": [{
                    "id": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                    "name": "secret.png",
                    "type": "image/png",
                    "width": 800,
                    "height": 600,
                    "encrypted": true
                }]
            })).unwrap();
            this.messages.insert(ROOM.into(), vec![plain_msg, enc_msg]);
            cx.notify();
        });
        let labels = labelled_bounds(&mut b, "");
        assert!(
            labels.iter().any(|(l, _)| l == "Chargement de l'image" || l == "Loading image"),
            "loading image must expose clean loading skeleton aria label, got {:?}",
            labels.iter().map(|(l, _)| l).collect::<Vec<_>>()
        );
        assert!(
            labels.iter().all(|(l, _)| !l.contains("IMG_4891_RAW_SECRET_FILENAME")),
            "loading skeleton must never expose raw filename"
        );
        assert!(
            labels.iter().any(|(l, _)| l == "Image chiffrée indisponible" || l == "Encrypted image unavailable"),
            "encrypted image without key must render locked state instead of infinite skeleton, got {:?}",
            labels.iter().map(|(l, _)| l).collect::<Vec<_>>()
        );
    });
}

#[test]
fn server_banner_reserves_exact_height_and_dock_controls_share_uniform_geometry() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let banner_id = "cccccccccccccccccccccccccccccccc";
        let server_url = "https://atelier.rooftop.gg";
        let banner_url = format!("{server_url}/files/{banner_id}");

        let make_info = |banner: Option<&str>| -> crate::protocol::ServerInfo {
            serde_json::from_value(serde_json::json!({
                "app": "rooftop",
                "protocol": 2,
                "name": "Atelier",
                "banner": banner,
                "online": 4,
                "members": 12,
                "voice": 1
            }))
            .unwrap()
        };

        let find_card_body = |labels: &[(String, Bounds<Pixels>)]| -> Bounds<Pixels> {
            labels
                .iter()
                .filter(|(l, bounds)| l == "Atelier" && f32::from(bounds.origin.x) >= 56.0)
                .max_by(|(_, a), (_, b)| f32::from(a.origin.y).total_cmp(&f32::from(b.origin.y)))
                .expect("server card body inside sidebar column")
                .1
        };

        // 1. Baseline without banner: measure exact server card y coordinate.
        b.window.update(|this, _, cx| {
            this.http = RooftopHttp::new(
                "https://new.rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                None,
            );
            this.active_server_url = server_url.into();
            this.left_tab = LeftTab::Rooms;
            this.server_info = Some(make_info(None));
            cx.notify();
        });
        let base_labels = labelled_bounds(&mut b, "");
        let body_no_banner = find_card_body(&base_labels);
        let y_no_banner = f32::from(body_no_banner.origin.y);

        // 2. Private-network self-hosted server banner URL must NOT pulse an endless skeleton (P1 #6).
        b.window.update(|this, _, cx| {
            this.active_server_url = "https://192.168.1.10".into();
            this.server_info = Some(make_info(Some(banner_id)));
            cx.notify();
        });
        let lan_labels = labelled_bounds(&mut b, "");
        let body_lan = find_card_body(&lan_labels);
        assert!(
            (f32::from(body_lan.origin.y) - y_no_banner).abs() <= 0.5,
            "unsafe private-network banner URL must collapse immediately, got y={} vs base={y_no_banner}",
            f32::from(body_lan.origin.y)
        );

        // 3. Previously failed banner must stay collapsed (no 96 px jump on retry; P1 #2).
        b.window.update(|this, _, cx| {
            this.active_server_url = server_url.into();
            this.images.record_remote_failure(banner_url.clone(), false);
            this.server_info = Some(make_info(Some(banner_id)));
            cx.notify();
        });
        let fail_labels = labelled_bounds(&mut b, "");
        let body_failed = find_card_body(&fail_labels);
        assert!(
            (f32::from(body_failed.origin.y) - y_no_banner).abs() <= 0.5,
            "failed banner must stay collapsed, got y={} vs base={y_no_banner}",
            f32::from(body_failed.origin.y)
        );

        // 4. Cold switch before Welcome (`server_info = None`) resolves banner from `SpaceEntry`
        // so Welcome arrives with 0.0 px shift (P1 #4).
        let mut png = Vec::new();
        let img = image::RgbImage::from_fn(300, 100, |_, _| image::Rgb([80, 90, 200]));
        image::DynamicImage::ImageRgb8(img)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        let decoded = crate::assets::decode_bytes_to_render_image(&png).expect("decode banner");
        b.window.update(|this, _, cx| {
            this.http = RooftopHttp::new(
                "https://new.rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                None,
            );
            this.active_server_url = server_url.into();
            this.spaces = vec![crate::home::SpaceEntry {
                slug: "atelier".into(),
                name: "Atelier".into(),
                kind: "mine".into(),
                talked: 0,
                added: 0,
                access: "public".into(),
                owner: None,
                icon: None,
                banner: Some(banner_id.into()),
                unread: 0,
                mentions: 0,
            }];
            this.images.cache_remote(banner_url.clone(), decoded);
            this.server_info = None;
            assert_eq!(
                this.server_banner_url().map(|(_, u)| u),
                Some(banner_url.clone()),
                "cold server switch must resolve banner URL from SpaceEntry before Welcome"
            );
            this.server_info = Some(make_info(Some(banner_id)));
            cx.notify();
        });
        let loaded_labels = labelled_bounds(&mut b, "");
        let body_with_banner = find_card_body(&loaded_labels);
        assert!(
            (f32::from(body_with_banner.origin.y) - (y_no_banner + 96.0)).abs() <= 0.5,
            "loaded banner must reserve exact 96 px above server card: got y={} expected {}",
            f32::from(body_with_banner.origin.y),
            y_no_banner + 96.0
        );

        // 5. Dock control geometry: Mic (26+12), Headset (26+12), and Settings (30x30)
        // share uniform 30 px outer height, vertical alignment, non-overlap, and username breathing room.
        let (_, mic_box) = loaded_labels
            .iter()
            .find(|(l, _)| l.contains("micro") || l.contains("Mute") || l.contains("Unmute"))
            .expect("dock mic button");
        let (_, mic_chev) = loaded_labels
            .iter()
            .find(|(l, _)| l == "Options du micro" || l == "Microphone options")
            .expect("dock mic chevron");
        let (_, head_box) = loaded_labels
            .iter()
            .find(|(l, _)| l.contains("Couper le son") || l.contains("Réactiver le son") || l.contains("Deafen") || l.contains("Undeafen"))
            .expect("dock headset button");
        let (_, head_chev) = loaded_labels
            .iter()
            .find(|(l, _)| l == "Options audio" || l == "Audio options")
            .expect("dock headset chevron");
        let (_, gear_box) = loaded_labels
            .iter()
            .find(|(l, _)| l == "Paramètres" || l == "Settings")
            .expect("dock settings button");

        assert!(
            (f32::from(mic_box.size.width) - 26.0).abs() <= 0.5
                && (f32::from(head_box.size.width) - 26.0).abs() <= 0.5,
            "mic ({}) and headset ({}) primary segments must both be 26 px wide",
            f32::from(mic_box.size.width),
            f32::from(head_box.size.width)
        );
        assert!(
            (f32::from(mic_chev.size.width) - 12.0).abs() <= 0.5
                && (f32::from(head_chev.size.width) - 12.0).abs() <= 0.5,
            "mic ({}) and headset ({}) chevrons must both be 12 px wide",
            f32::from(mic_chev.size.width),
            f32::from(head_chev.size.width)
        );
        assert!(
            (f32::from(gear_box.size.width) - 30.0).abs() <= 0.5
                && (f32::from(gear_box.size.height) - 30.0).abs() <= 0.5,
            "settings button must be a 30x30 square, got {}x{}",
            f32::from(gear_box.size.width),
            f32::from(gear_box.size.height)
        );
        assert!(
            (f32::from(mic_box.center().y) - f32::from(gear_box.center().y)).abs() <= 0.5
                && (f32::from(head_box.center().y) - f32::from(gear_box.center().y)).abs() <= 0.5,
            "mic, headset, and settings buttons must share the exact same vertical center"
        );
        assert!(
            f32::from(mic_chev.origin.x + mic_chev.size.width) < f32::from(head_box.origin.x)
                && f32::from(head_chev.origin.x + head_chev.size.width) < f32::from(gear_box.origin.x),
            "dock controls must never overlap"
        );
    });
}

#[test]
fn net_loopback_server_banner_holds_height_across_real_http_load_and_404_retry() {
    use std::io::{Read, Write};
    use std::sync::mpsc;

    on_big_stack(|| {
        let mt_rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("multi-thread runtime");
        let _rt_guard = mt_rt.enter();
        let mut b = open_room(1);

        let mut png = Vec::new();
        let img = image::RgbImage::from_fn(300, 100, |_, _| image::Rgb([64, 110, 210]));
        image::DynamicImage::ImageRgb8(img)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();

        const GOOD_ID: &str = "goodbanner1111111111111111111111";
        const BAD_ID: &str = "badbanner22222222222222222222222";
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let addr = listener.local_addr().unwrap();
        let (release_tx, release_rx) = mpsc::channel::<()>();
        let (seen_tx, seen_rx) = mpsc::channel::<String>();
        let png_bytes = png.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut stream = stream;
                let mut buf = [0u8; 1024];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let first_line = req.lines().next().unwrap_or("").to_string();
                let _ = seen_tx.send(first_line.clone());
                if first_line.contains(&format!("/files/{GOOD_ID}")) {
                    let _ = release_rx.recv_timeout(Duration::from_secs(5));
                    let head = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        png_bytes.len()
                    );
                    let _ = stream.write_all(head.as_bytes());
                    let _ = stream.write_all(&png_bytes);
                } else {
                    let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                }
            }
        });

        let base = format!("http://{addr}");
        let good_id = GOOD_ID;
        let bad_id = BAD_ID;
        let good_url = format!("{base}/files/{good_id}");
        let bad_url = format!("{base}/files/{bad_id}");
        let make_info = |banner: Option<&str>| -> crate::protocol::ServerInfo {
            serde_json::from_value(serde_json::json!({
                "app": "rooftop",
                "protocol": 2,
                "name": "Atelier",
                "banner": banner,
                "online": 4,
                "members": 12,
                "voice": 1
            }))
            .unwrap()
        };

        // 1. Baseline without banner.
        b.window.update(|this, _, cx| {
            this.active_server_url = base.clone();
            this.left_tab = LeftTab::Rooms;
            this.server_info = Some(make_info(None));
            cx.notify();
        });
        let y_base = f32::from(
            labelled_bounds(&mut b, "")
                .into_iter()
                .find(|(l, _)| l == "Atelier")
                .expect("base body")
                .1
                .origin
                .y,
        );

        // 2. Loading banner held on loopback server reserves exact 96 px immediately.
        b.window.update(|this, _, cx| {
            this.server_info = Some(make_info(Some(good_id)));
            cx.notify();
        });
        let y_loading = f32::from(
            labelled_bounds(&mut b, "")
                .into_iter()
                .find(|(l, _)| l == "Atelier")
                .expect("loading body")
                .1
                .origin
                .y,
        );
        assert!(
            (y_loading - (y_base + 96.0)).abs() <= 0.5,
            "loading banner must reserve 96 px, got y_loading={y_loading} vs y_base={y_base}"
        );
        assert!(
            seen_rx.recv_timeout(Duration::from_secs(3)).is_ok(),
            "loopback server should receive banner HTTP request"
        );
        let _ = release_tx.send(());

        // 3. Wait until real HTTP fetch decodes into cache, then assert 0.0 px shift.
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if b.window.read(|this, _| this.images.get_remote(&good_url).is_some()) {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(
            b.window.read(|this, _| this.images.get_remote(&good_url).is_some()),
            "loopback banner fetch should decode into cache"
        );
        let y_loaded = f32::from(
            labelled_bounds(&mut b, "")
                .into_iter()
                .find(|(l, _)| l == "Atelier")
                .expect("loaded body")
                .1
                .origin
                .y,
        );
        assert!(
            (y_loaded - y_loading).abs() <= 0.5,
            "sidebar shifted when banner decoded: loading={y_loading}, loaded={y_loaded}"
        );

        // 4. 404 banner collapses cleanly and stays collapsed on repaints.
        b.window.update(|this, _, cx| {
            this.server_info = Some(make_info(Some(bad_id)));
            cx.notify();
        });
        let _ = labelled_bounds(&mut b, "");
        let fail_deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < fail_deadline {
            if b.window.read(|this, _| this.images.has_failed_before(&bad_url)) {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(
            b.window.read(|this, _| this.images.has_failed_before(&bad_url)),
            "404 banner must record failure"
        );
        let y_404 = f32::from(
            labelled_bounds(&mut b, "")
                .into_iter()
                .find(|(l, _)| l == "Atelier")
                .expect("404 body")
                .1
                .origin
                .y,
        );
        assert!(
            (y_404 - y_base).abs() <= 0.5,
            "404 banner must collapse back to baseline y={y_base}, got {y_404}"
        );
    });
}

#[test]
fn foreground_multi_server_pool_switches_instantly_bounds_lru_and_isolates_background_events() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();

        let make_info = |name: &str| -> crate::protocol::ServerInfo {
            serde_json::from_value(serde_json::json!({
                "app": "rooftop",
                "protocol": 2,
                "name": name,
                "online": 3,
                "members": 10,
                "voice": 0
            }))
            .unwrap()
        };
        let make_chan = |id: &str, name: &str| -> crate::protocol::Channel {
            serde_json::from_value(serde_json::json!({
                "id": id,
                "name": name,
                "kind": "text",
                "position": 0
            }))
            .unwrap()
        };
        let drain_cmds = |b: &mut Bench| -> Vec<NetCommand> {
            let mut out = Vec::new();
            while let Ok(cmd) = b.net_rx.try_recv() {
                out.push(cmd);
            }
            out
        };

        // Helper to seed the active space as online & synced after a cold connect.
        let seed_online = |b: &mut Bench, url: &str, name: &str, ch_id: &str| {
            b.window.update(|this, _, _| {
                this.active_server_url = url.into();
                this.conn_status = ConnStatus::Online;
                this.rooms_synced = true;
                *this.dispatched_conn_id.lock() = this.active_conn_id;
                this.me = Some("m-self".into());
                this.server_info = Some(make_info(name));
                this.channels = vec![make_chan(ch_id, "general")];
                this.last_room = Some(ch_id.into());
                this.messages.insert(
                    ch_id.into(),
                    vec![serde_json::from_value(serde_json::json!({
                        "id": 1,
                        "channel": ch_id,
                        "author": "m-peer",
                        "name": "Peer",
                        "text": format!("hello from {name}"),
                        "at": 1700000001000u64
                    }))
                    .unwrap()],
                );
            });
        };

        // Visit MAX_NET_POOL_CONNS + 1 distinct servers (pool cap = MAX_NET_POOL_CONNS: 1 active + MAX_NET_POOL_CONNS - 1 warm).
        let cap = crate::net::MAX_NET_POOL_CONNS;
        let urls: Vec<(String, String, String)> = (1..=(cap + 1))
            .map(|i| (format!("https://s{i}.rooftop.gg"), format!("Server {i}"), format!("ch-{i}")))
            .collect();

        b.window.update(|this, _, _| {
            this.http = RooftopHttp::new(
                "https://new.rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                None,
            );
            this.active_conn_id = 100;
        });
        seed_online(&mut b, &urls[0].0, &urls[0].1, &urls[0].2);
        let _ = drain_cmds(&mut b);

        for (url, name, ch_id) in &urls[1..] {
            b.window.update(|this, _, _| {
                this.connect_server(url.clone(), "Moi".into(), None);
            });
            seed_online(&mut b, url, name, ch_id);
        }

        let cmds = drain_cmds(&mut b);
        assert!(
            cmds.iter().any(|c| matches!(c, NetCommand::ParkWarm { .. })),
            "switching servers must park previous live connections via ParkWarm"
        );
        assert!(
            cmds.iter().any(|c| matches!(c, NetCommand::DropWarm { .. })),
            "visiting more servers than MAX_NET_POOL_CONNS must evict oldest warm connection via DropWarm"
        );
        b.window.read(|this, _| {
            assert_eq!(this.warm_spaces.len(), cap - 1, "pool keeps MAX_NET_POOL_CONNS - 1 warm + 1 active");
            let warm_urls: Vec<&str> = this.warm_spaces.iter().map(|w| w.url.as_str()).collect();
            let expected: Vec<String> = (2..=cap).map(|i| format!("https://s{i}.rooftop.gg")).collect();
            assert_eq!(
                warm_urls,
                expected.iter().map(String::as_str).collect::<Vec<&str>>(),
                "oldest Server 1 must be evicted first, keeping 2..=cap warm"
            );
        });

        // Switch back from last -> Server 2: MUST be an instant warm hit with ZERO NetCommand::Connect!
        b.window.update(|this, _, _| {
            this.connect_server("https://s2.rooftop.gg".into(), "Moi".into(), None);
        });
        let warm_cmds = drain_cmds(&mut b);
        assert!(
            warm_cmds.iter().any(|c| matches!(c, NetCommand::ParkWarm { .. })),
            "outgoing active server must be parked into warm pool"
        );
        assert!(
            warm_cmds.iter().any(|c| matches!(c, NetCommand::ActivateWarm { .. })),
            "warm Server 2 must be promoted via ActivateWarm"
        );
        assert!(
            !warm_cmds.iter().any(|c| matches!(c, NetCommand::Connect { .. })),
            "returning to a warm server must NOT open a new WebSocket connection"
        );
        b.window.read(|this, _| {
            assert_eq!(this.active_server_url, "https://s2.rooftop.gg");
            assert_eq!(this.conn_status, ConnStatus::Online);
            assert!(this.rooms_synced);
            assert_eq!(this.server_info.as_ref().map(|i| i.name.as_str()), Some("Server 2"));
        });

        // Background message arriving for warm Server 3 must update its unread & cache WITHOUT mutating active Server 2.
        b.window.update(|this, _, cx| {
            let idx_c = this
                .warm_spaces
                .iter()
                .position(|w| w.url == "https://s3.rooftop.gg")
                .expect("Server 3 in warm pool");
            let bg_msg: crate::protocol::Message = serde_json::from_value(serde_json::json!({
                "id": 99,
                "channel": "ch-3",
                "author": "m-other",
                "name": "Other",
                "text": "new background msg",
                "at": 1700000099000u64
            }))
            .unwrap();
            this.on_warm_event(idx_c, NetEvent::Message(bg_msg), cx);
            assert_eq!(this.warm_spaces[idx_c].room_unread.get("ch-3").copied(), Some(1));
            assert!(!this.messages.contains_key("ch-3"), "background warm message must never pollute active server messages");
            assert_eq!(this.active_server_url, "https://s2.rooftop.gg");
        });

        // Refused status on warm Server 4 must evict it and send DropWarm without touching active Server 2.
        b.window.update(|this, _, cx| {
            let idx_d = this
                .warm_spaces
                .iter()
                .position(|w| w.url == "https://s4.rooftop.gg")
                .expect("Server 4 in warm pool");
            this.on_warm_event(
                idx_d,
                NetEvent::Status {
                    server_url: Some("https://s4.rooftop.gg".into()),
                    state: ConnStatus::Refused,
                    detail: "banned".into(),
                },
                cx,
            );
            assert!(
                !this.warm_spaces.iter().any(|w| w.url == "https://s4.rooftop.gg"),
                "refused warm server must be evicted immediately"
            );
            assert_eq!(this.active_server_url, "https://s2.rooftop.gg");
            assert_eq!(this.conn_status, ConnStatus::Online);
        });
        let refused_cmds = drain_cmds(&mut b);
        assert!(
            refused_cmds.iter().any(|c| matches!(c, NetCommand::DropWarm { .. })),
            "refused warm server must send DropWarm"
        );

        // Prewarm a new regional hosted space (simulating hover/startup) and promote it cleanly without cold Connect.
        b.window.update(|this, _, _| {
            this.store.ephemeral = false;
            this.audit_scene = None;
            *this.place_url.lock() = "https://hub.rooftop.gg".into();
            this.http = RooftopHttp::new(
                "https://new.rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                Some("rooftop.session_token=test-prewarm".into()),
            );
            this.prewarm_space("https://prewarmed.ap.rooftop.gg".into(), true);
        });
        let pre_cmds = drain_cmds(&mut b);
        assert!(
            pre_cmds.iter().any(|c| matches!(c, NetCommand::Prewarm { server_url, .. } if server_url == "https://prewarmed.ap.rooftop.gg")),
            "prewarm_space must dispatch NetCommand::Prewarm directly into warm_pool"
        );
        b.window.update(|this, _, _| {
            this.connect_server("https://prewarmed.ap.rooftop.gg".into(), "Moi".into(), None);
        });
        let promo_cmds = drain_cmds(&mut b);
        assert!(
            promo_cmds.iter().any(|c| matches!(c, NetCommand::ActivateWarm { .. })),
            "clicking a prewarmed server must promote it via ActivateWarm"
        );
        assert!(
            !promo_cmds.iter().any(|c| matches!(c, NetCommand::Connect { .. })),
            "clicking a prewarmed server must NOT spawn a duplicate cold Connect"
        );
    });
}

#[test]
fn foreground_pool_audit_invariants_in_flight_connect_mentions_stale_cache_and_pending_actions() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();

        let drain_cmds = |b: &mut Bench| -> Vec<NetCommand> {
            let mut out = Vec::new();
            while let Ok(cmd) = b.net_rx.try_recv() {
                out.push(cmd);
            }
            out
        };

        // 1. P0 #1: Switching A -> B while A is still waiting on `get_pass` (`dispatched_conn_id == 0`)
        //    MUST NOT park a ghost entry in `warm_spaces`; switching back to A must cold-connect cleanly.
        b.window.update(|this, _, _| {
            this.http = RooftopHttp::new(
                "https://new.rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                "https://new.rooftop.gg".into(),
                None,
            );
            this.active_server_url = "https://s1.rooftop.gg".into();
            this.active_conn_id = 500;
            this.conn_status = ConnStatus::Connecting;
            this.rooms_synced = false;
            *this.dispatched_conn_id.lock() = 0; // get_pass still in flight
            this.connect_server("https://s2.rooftop.gg".into(), "Moi".into(), None);
        });
        let cmds_ab = drain_cmds(&mut b);
        assert!(
            !cmds_ab.iter().any(|c| matches!(c, NetCommand::ParkWarm { .. })),
            "un-dispatched connecting socket must never emit ParkWarm"
        );
        assert!(
            cmds_ab.iter().any(|c| matches!(c, NetCommand::DisconnectView)),
            "un-dispatched connecting socket must emit DisconnectView instead"
        );
        b.window.read(|this, _| {
            assert!(this.warm_spaces.is_empty(), "un-dispatched server must not enter warm_spaces");
        });

        // 2. P1 #5 & P1 #6 & P1 #7: Seed s1 online & dispatched, park into warm pool by moving to s2,
        //    then verify warm mentions, warm offline cache invalidation, and URL-scoped pending_room_key!
        b.window.update(|this, _, _| {
            this.spaces = vec![
                serde_json::from_value(serde_json::json!({
                    "slug": "s1", "kind": "place", "name": "Server One", "unread": 0, "mentions": 0
                })).unwrap(),
                serde_json::from_value(serde_json::json!({
                    "slug": "s2", "kind": "place", "name": "Server Two", "unread": 0, "mentions": 0
                })).unwrap(),
            ];
            this.active_server_url = "https://s1.rooftop.gg".into();
            this.active_conn_id = 600;
            *this.dispatched_conn_id.lock() = 600;
            this.conn_status = ConnStatus::Online;
            this.rooms_synced = true;
            this.me = Some("m-me".into());
            this.store.saved_name = "Moi".into();
            this.server_info = Some(serde_json::from_value(serde_json::json!({
                "app": "rooftop", "protocol": 2, "name": "Server One", "online": 2, "members": 5, "voice": 0
            })).unwrap());
            this.channels = vec![serde_json::from_value(serde_json::json!({
                "id": "ch-1", "name": "general", "kind": "text", "position": 0
            })).unwrap()];
            this.members.insert(
                "m-me".into(),
                serde_json::from_value(serde_json::json!({"id": "m-me", "name": "Moi"})).unwrap(),
            );
            this.messages.insert(
                "ch-1".into(),
                vec![serde_json::from_value(serde_json::json!({
                    "id": 10, "channel": "ch-1", "author": "m-other", "name": "Bob", "text": "initial", "at": 1700000010000u64
                })).unwrap()],
            );
            this.connect_server("https://s2.rooftop.gg".into(), "Moi".into(), None);
            this.conn_status = ConnStatus::Online;
            this.rooms_synced = true;
            *this.dispatched_conn_id.lock() = this.active_conn_id;
        });
        let _ = drain_cmds(&mut b);

        // P1 #6: Warm @Moi mention must increment both room_unread and room_mentions AND update rail mentions!
        b.window.update(|this, _, cx| {
            let idx = this.warm_spaces.iter().position(|w| w.url == "https://s1.rooftop.gg").unwrap();
            let mention_msg: crate::protocol::Message = serde_json::from_value(serde_json::json!({
                "id": 11, "channel": "ch-1", "author": "m-other", "name": "Bob", "text": "salut @Moi !", "at": 1700000011000u64
            })).unwrap();
            this.on_warm_event(idx, NetEvent::Message(mention_msg), cx);
            assert_eq!(this.warm_spaces[idx].room_unread.get("ch-1").copied(), Some(1));
            assert_eq!(this.warm_spaces[idx].room_mentions.get("ch-1").copied(), Some(1));
            let rail = this.spaces.iter().find(|s| s.slug == "s1").unwrap();
            assert_eq!(rail.mentions, 1, "warm mention must update rail mentions badge");
        });

        // P1 #5: Warm Offline marks s1 stale and clears cached pages so a later message does NOT append across a gap.
        b.window.update(|this, _, cx| {
            let idx = this.warm_spaces.iter().position(|w| w.url == "https://s1.rooftop.gg").unwrap();
            this.on_warm_event(
                idx,
                NetEvent::Status {
                    server_url: Some("https://s1.rooftop.gg".into()),
                    state: ConnStatus::Offline,
                    detail: "offline".into(),
                },
                cx,
            );
            let key = SpaceViewCache::key("https://s1.rooftop.gg").unwrap();
            assert!(this.warm_stale_urls.contains(&key), "offline warm server must be flagged stale");
            let post_gap_msg: crate::protocol::Message = serde_json::from_value(serde_json::json!({
                "id": 50, "channel": "ch-1", "author": "m-other", "name": "Bob", "text": "after gap", "at": 1700000050000u64
            })).unwrap();
            this.on_warm_event(idx, NetEvent::Message(post_gap_msg), cx);
            let cached = this.space_cache.entries.get(&key).map(|(_, s)| s.messages.len()).unwrap_or(0);
            assert_eq!(cached, 0, "stale warm server must not append messages across an offline gap");
        });

        // P1 #7: URL-scoped pending_room_key fires RoomUnlock on warm activation, while another server's pending_first_voice_copy does NOT fire!
        b.window.update(|this, _, _| {
            let idx = this.warm_spaces.iter().position(|w| w.url == "https://s1.rooftop.gg").unwrap();
            this.warm_spaces[idx].status = Some(ConnStatus::Online);
            this.pending_room_key = Some(("https://s1.rooftop.gg".into(), "secret-room".into(), "rk-123".into()));
            this.pending_first_voice_copy = Some("https://other.rooftop.gg".into());
            this.activate_warm_space(idx);
        });
        let act_cmds = drain_cmds(&mut b);
        assert!(
            act_cmds.iter().any(|c| matches!(
                c,
                NetCommand::SendRaw(ClientMessage::RoomUnlock { channel, key })
                    if channel == "secret-room" && key == "rk-123"
            )),
            "matching pending_room_key must emit RoomUnlock on warm activation, got {act_cmds:?}"
        );
        b.window.read(|this, _| {
            assert!(this.pending_room_key.is_none());
            assert!(
                !this.pending_warm_post_actions,
                "pending_first_voice_copy belonging to another server must not trigger on s1"
            );
        });

        // P0 #1: Receiving WarmMiss for active_conn_id must cleanly trigger cold fallback.
        b.window.update(|this, window, cx| {
            let cid = this.active_conn_id;
            this.on_net_event(NetEvent::WarmMiss { conn_id: cid }, window, cx);
        });
        let miss_cmds = drain_cmds(&mut b);
        assert!(
            miss_cmds.iter().any(|c| matches!(
                c,
                NetCommand::Connect { server_url, .. } if server_url == "https://s1.rooftop.gg"
            )),
            "WarmMiss must cleanly fall back to a cold Connect for s1, got {miss_cmds:?}"
        );
    });
}

#[test]
fn foreground_overlays_suppress_message_hover_toolbar_and_keep_search_anchored_in_viewport() {
    on_big_stack(|| {
        let mut b = open_room_sized(6, 1200., 760.);
        b.frame(|_| {});

        // Hovering message 5 mounts its floating action toolbar when no foreground overlay is open.
        b.window.update(|this, _, cx| {
            this.set_msg_row_hovered(ROOM.to_string(), 5, true, cx);
        });
        b.frame(|_| {});
        assert!(
            !labelled_bounds(&mut b, "Message actions 5").is_empty(),
            "hovering a message row must mount its Message actions toolbar"
        );

        // Opening message search immediately clears hover and unmounts the reaction toolbar so it
        // can never appear above the search dialog.
        b.window.update(|this, window, cx| {
            this.open_msg_search(None, Some(window), cx);
        });
        b.frame(|_| {});
        assert!(
            labelled_bounds(&mut b, "Message actions 5").is_empty(),
            "open message search must unmount background message hover actions"
        );
        b.window.read(|this, _| {
            assert!(this.hovered_msg.is_none(), "hovered_msg must be cleared while search is open");
        });

        // Re-attempting row hover while search is open must be ignored completely.
        b.window.update(|this, _, cx| {
            this.set_msg_row_hovered(ROOM.to_string(), 5, true, cx);
        });
        b.frame(|_| {});
        assert!(
            labelled_bounds(&mut b, "Message actions 5").is_empty(),
            "background hover must stay suppressed while message search is open"
        );

        // Search dialog must sit cleanly anchored below the header search button inside the viewport.
        let search_btn = b.window.read(|this, _| this.search_btn_rect.get()).expect("room header search button bounds");
        let dialogs = labelled_bounds(&mut b, "Rechercher (Ctrl+F)");
        let dialog_bounds = dialogs
            .iter()
            .find(|(_, rect)| f32::from(rect.size.width) >= 240.0)
            .map(|(_, rect)| *rect)
            .expect("rendered message search dialog bounds");
        assert!(
            f32::from(dialog_bounds.origin.y) >= f32::from(search_btn.bottom()) - 1.0,
            "search popover must anchor below header search button (btn={search_btn:?}, dialog={dialog_bounds:?})"
        );
        assert!(
            f32::from(dialog_bounds.origin.x) >= 0.0
                && f32::from(dialog_bounds.right()) <= 1200.0
                && f32::from(dialog_bounds.bottom()) <= 760.0,
            "search popover must stay strictly within window bounds: {dialog_bounds:?}"
        );

        // Clicking outside on the backdrop closes message search cleanly.
        b.window.simulate_mouse_down(point(px(24.), px(320.)), MouseButton::Left);
        b.window.simulate_mouse_up(point(px(24.), px(320.)), MouseButton::Left);
        b.frame(|_| {});
        b.window.read(|this, _| {
            assert!(!this.msg_search_open, "clicking outside search backdrop must close search");
        });

        // Inbox popover and quick switcher must also suppress message hover actions.
        for overlay in ["inbox", "switcher"] {
            b.window.update(|this, _, cx| {
                this.set_msg_row_hovered(ROOM.to_string(), 5, true, cx);
            });
            b.frame(|_| {});
            assert!(!labelled_bounds(&mut b, "Message actions 5").is_empty());

            b.frame(|this| {
                if overlay == "inbox" {
                    this.inbox_open = true;
                } else {
                    this.switcher_open = true;
                }
            });
            assert!(
                labelled_bounds(&mut b, "Message actions 5").is_empty(),
                "{overlay} must clear and unmount background message hover actions"
            );
            b.frame(|this| {
                this.inbox_open = false;
                this.switcher_open = false;
            });
        }

        // Narrow window: message search stays strictly contained without left/right/bottom clipping.
        let mut narrow = open_room_sized(4, 520., 500.);
        narrow.frame(|_| {});
        narrow.window.update(|this, window, cx| {
            this.open_msg_search(None, Some(window), cx);
        });
        narrow.frame(|_| {});
        let narrow_dialog = labelled_bounds(&mut narrow, "Rechercher (Ctrl+F)")
            .into_iter()
            .find(|(_, rect)| f32::from(rect.size.width) >= 240.0)
            .map(|(_, rect)| rect)
            .expect("narrow search dialog bounds");
        assert!(
            f32::from(narrow_dialog.origin.x) >= 0.0
                && f32::from(narrow_dialog.right()) <= 520.0
                && f32::from(narrow_dialog.origin.y) >= 0.0
                && f32::from(narrow_dialog.bottom()) <= 500.0,
            "narrow search dialog must stay fully inside 520x500 window: {narrow_dialog:?}"
        );
    });
}

#[test]
fn msg_search_renders_in_voice_room_with_folded_chat_and_sorts_dm_results() {
    on_big_stack(|| {
        let mut b = open_room_sized(4, 1200., 760.);
        // Switch to a voice room where chat is folded: window-level search must still render.
        b.frame(|this| {
            this.channels.push(
                serde_json::from_value(serde_json::json!({ "id": "voice-lobby", "name": "Lobby", "kind": "voice" }))
                    .expect("voice channel"),
            );
            this.active_view = ActiveView::Room {
                channel_id: "voice-lobby".into(),
                read_only: true,
            };
        });
        b.window.update(|this, window, cx| {
            this.open_msg_search(Some("migration".into()), Some(window), cx);
        });
        b.frame(|_| {});
        let dialogs = labelled_bounds(&mut b, "Rechercher (Ctrl+F)");
        assert!(
            dialogs.iter().any(|(_, rect)| f32::from(rect.size.width) >= 240.0),
            "message search must render at window level even on a voice room without a chat column"
        );

        // In DM search, toggling Newest <-> Oldest re-sorts immediately without clearing DM hits.
        b.frame(|this| {
            this.home_me = Some("me".into());
            this.home_live = true;
            this.friends = vec![
                serde_json::from_value(serde_json::json!({ "id": "f-cast", "name": "Castella", "online": true }))
                    .expect("friend"),
            ];
            this.open_dm("f-cast");
        });
        b.window.update(|this, window, cx| {
            this.open_msg_search(Some("migration".into()), Some(window), cx);
            this.msg_search_asked = "migration".into();
            this.msg_search_found = Some(MsgSearchFound {
                messages: vec![
                    serde_json::from_value(serde_json::json!({
                        "id": 20, "channel": "dm:f-cast", "author": "f-cast", "name": "Castella", "text": "migration newer", "at": 2000u64
                    })).unwrap(),
                    serde_json::from_value(serde_json::json!({
                        "id": 10, "channel": "dm:f-cast", "author": "f-cast", "name": "Castella", "text": "migration older", "at": 1000u64
                    })).unwrap(),
                ],
                more: false,
                words: vec!["migration".into()],
            });
            this.set_msg_search_sort(crate::protocol::SearchSort::Oldest, cx);
        });
        b.window.read(|this, _| {
            let ids: Vec<u64> = this
                .msg_search_found
                .as_ref()
                .expect("DM results must stay populated after sort toggle")
                .messages
                .iter()
                .map(|m| m.id)
                .collect();
            assert_eq!(ids, vec![10, 20], "DM search sort Oldest must order oldest first");
        });
    });
}

#[test]
fn popover_mutual_exclusion_and_escape_order_match_overlay_hierarchy() {
    on_big_stack(|| {
        let mut b = open_room_sized(4, 1200., 760.);
        b._app.update(|cx| {
            cx.bind_keys([gpui::KeyBinding::new("escape", ClosePop, None)]);
        });
        b.frame(|_| {});

        // Mutual exclusion across popovers and menus.
        b.frame(|this| this.inbox_open = true);
        b.window.update(|this, window, cx| this.open_msg_search(None, Some(window), cx));
        b.window.read(|this, _| {
            assert!(this.msg_search_open && !this.inbox_open);
        });
        b.window.update(|this, _, cx| this.toggle_switcher(cx));
        b.window.read(|this, _| {
            assert!(this.switcher_open && !this.msg_search_open);
        });

        // Escape closes open_menu (MENU tier) before active_modal (MODAL tier).
        b.frame(|this| {
            this.switcher_open = false;
            this.active_modal = Some(ModalKind::WhatsNew);
            this.open_menu_at(
                "test-menu",
                menu::MenuKind::AppLang,
                point(px(200.), px(200.)),
                false,
            );
        });
        b.window.simulate_keystroke("escape");
        b.frame(|_| {});
        b.window.read(|this, _| {
            assert!(this.open_menu.is_none(), "first Escape must close topmost menu");
            assert!(this.active_modal.is_some(), "modal under menu must remain open after first Escape");
        });
        b.window.simulate_keystroke("escape");
        b.frame(|_| {});
        b.window.read(|this, _| {
            assert!(this.active_modal.is_none(), "second Escape must close modal");
        });
    });
}

#[test]
fn opening_unread_channel_before_history_arrives_still_sends_read_to_server() {
    on_big_stack(|| {
        let mut b = open_room(0);
        b.frame(|this| {
            this.channels.push(
                serde_json::from_value(serde_json::json!({ "id": "ch-unloaded", "name": "News", "kind": "text" }))
                    .expect("channel"),
            );
            this.room_reads.insert("ch-unloaded".into(), 10);
            this.room_unread.insert("ch-unloaded".into(), 3);
            this.messages.remove("ch-unloaded");
        });
        while b.net_rx.try_recv().is_ok() {}

        b.window.update(|this, _, _| {
            this.clear_room_unread("ch-unloaded");
        });
        let mut saw_read = false;
        while let Ok(cmd) = b.net_rx.try_recv() {
            if let NetCommand::Read { channel, up_to, rewind } = cmd
                && channel == "ch-unloaded"
                && !rewind
                && up_to == JS_SAFE_MAX
            {
                saw_read = true;
            }
        }
        assert!(
            saw_read,
            "opening an unread channel before History arrives must still emit NetCommand::Read so phones clear notifications"
        );
    });
}

#[test]
fn scroll_position_survives_server_switch_dm_switch_and_history_resync() {
    on_big_stack(|| {
        let mut b = open_room_sized(80, 1100., 680.);
        b.frame(|this| {
            this.active_server_url = "https://alpha.rooftop.gg".into();
            this.rooms_synced = true;
            this.room_history_synced.insert(ROOM.into());
        });
        b.frame(|_| {});

        // Scroll up to message 20 in Server Alpha's channel.
        let (saved_anchor_msg, saved_px_above) = b.window.update(|this, _, cx| {
            this.chat_pinned_bottom = false;
            this.chat_glide.cancel();
            let idx = *this.chat_msg_indices.get(&20).expect("msg 20 index");
            this.chat_list.scroll_to(gpui::ListOffset {
                item_ix: idx,
                offset_in_item: px(12.),
            });
            cx.notify();
            (20u64, idx)
        });
        b.frame(|_| {});
        let (before_top_ix, before_offset, before_below) = b.window.read(|this, _| {
            let top = this.chat_list.logical_scroll_top();
            (top.item_ix, f32::from(top.offset_in_item), this.chat_px_below())
        });
        assert!(
            before_below > 200.0,
            "must actually be scrolled well above bottom before switching servers (below={before_below})"
        );
        assert_eq!(before_top_ix, saved_px_above);

        // Switch to Server Beta (which also has the exact same channel ID `ROOM`)!
        b.window.update(|this, _, cx| {
            this.detach_chat_scroll_for_navigation();
            this.active_server_url = "https://beta.rooftop.gg".into();
            let beta_msgs: Vec<crate::protocol::Message> = (1..=40)
                .map(|i| {
                    serde_json::from_value(serde_json::json!({
                        "id": i,
                        "channel": ROOM,
                        "author": "m2",
                        "name": "Bob",
                        "text": format!("Beta message {i}"),
                        "at": 1_700_000_000_000u64 + i * 1000
                    }))
                    .unwrap()
                })
                .collect();
            this.messages.insert(ROOM.into(), beta_msgs);
            this.peek_room_view(ROOM, false);
            cx.notify();
        });
        b.frame(|_| {});
        b.window.read(|this, _| {
            assert!(
                this.chat_pinned_bottom,
                "freshly opened Server Beta channel must start pinned at bottom"
            );
        });

        // Switch to a DM, scroll up inside the DM too.
        b.window.update(|this, _, cx| {
            this.home_me = Some("me".into());
            this.home_live = false;
            this.friends = vec![
                serde_json::from_value(serde_json::json!({ "id": "f-ada", "name": "Ada", "online": true })).unwrap(),
            ];
            let notes: Vec<crate::home::DirectNote> = (1..=60)
                .map(|i| {
                    serde_json::from_value(serde_json::json!({
                        "id": i,
                        "author": "f-ada",
                        "text": format!("DM line {i}"),
                        "at": 1_700_000_000_000u64 + i * 1000
                    }))
                    .unwrap()
                })
                .collect();
            this.dm_notes.insert("f-ada".into(), notes);
            this.open_dm("f-ada");
            cx.notify();
        });
        b.frame(|_| {});
        let dm_target_ix = b.window.update(|this, _, cx| {
            this.chat_pinned_bottom = false;
            let idx = *this.chat_msg_indices.get(&15).expect("dm note 15 index");
            this.chat_list.scroll_to(gpui::ListOffset {
                item_ix: idx,
                offset_in_item: px(8.),
            });
            cx.notify();
            idx
        });
        b.frame(|_| {});

        // Switch BACK to Server Alpha with a new message 81 arriving via History resync.
        b.window.update(|this, window, cx| {
            this.detach_chat_scroll_for_navigation();
            this.active_server_url = "https://alpha.rooftop.gg".into();
            let mut alpha_msgs: Vec<crate::protocol::Message> = (1..=80)
                .map(|i| {
                    serde_json::from_value(serde_json::json!({
                        "id": i,
                        "channel": ROOM,
                        "author": "m1",
                        "name": "Ada",
                        "text": format!("line {i}"),
                        "at": 1_700_000_000_000u64 + i * 60_000
                    }))
                    .unwrap()
                })
                .collect();
            alpha_msgs.push(
                serde_json::from_value(serde_json::json!({
                    "id": 81,
                    "channel": ROOM,
                    "author": "m1",
                    "name": "Ada",
                    "text": "new message while away",
                    "at": 1_700_000_000_000u64 + 81 * 60_000
                }))
                .unwrap(),
            );
            this.messages.insert(ROOM.into(), alpha_msgs.clone());
            this.peek_room_view(ROOM, false);
            // Simulate a Fresh History reply arriving after returning to Server Alpha.
            this.on_net_event(
                NetEvent::History {
                    channel: ROOM.into(),
                    messages: alpha_msgs,
                    more: false,
                    newer: false,
                    before: None,
                    after: None,
                    around: None,
                },
                window,
                cx,
            );
            cx.notify();
        });
        for _ in 0..4 {
            b.frame(|_| {});
        }
        b.window.read(|this, _| {
            assert!(
                !this.chat_pinned_bottom,
                "returning to Server Alpha must NOT snap back to bottom even after History resync"
            );
            let top = this.chat_list.logical_scroll_top();
            let expected_ix = *this.chat_msg_indices.get(&saved_anchor_msg).expect("msg 20 still indexed");
            assert_eq!(
                top.item_ix, expected_ix,
                "returning to Server Alpha must restore exact anchor message {saved_anchor_msg}"
            );
            assert!(
                (f32::from(top.offset_in_item) - before_offset).abs() <= 2.0,
                "pixel offset inside anchor row must be preserved (got {}, expected {})",
                f32::from(top.offset_in_item),
                before_offset
            );
        });

        // Switch back to the DM and confirm its scroll position was preserved independently too.
        b.window.update(|this, _, cx| {
            this.open_dm("f-ada");
            cx.notify();
        });
        for _ in 0..4 {
            b.frame(|_| {});
        }
        b.window.read(|this, _| {
            assert!(!this.chat_pinned_bottom, "DM scroll-up position must survive round trip");
            let top = this.chat_list.logical_scroll_top();
            assert_eq!(top.item_ix, dm_target_ix, "DM must restore exact note 15 anchor");
        });
    });
}

#[test]
fn chat_scroll_memory_is_bounded_lru() {
    let mut map: HashMap<String, u64> = HashMap::new();
    for i in 1..=300u64 {
        crate::ui::app::chat::scroll::insert_bounded_lru(
            &mut map,
            format!("conv-{i}"),
            i,
            crate::ui::app::chat::scroll::CHAT_SCROLL_MEMORY_CAP,
            |v| *v,
        );
    }
    assert_eq!(map.len(), crate::ui::app::chat::scroll::CHAT_SCROLL_MEMORY_CAP);
    assert!(!map.contains_key("conv-1"), "oldest scroll entries must be evicted");
    assert!(map.contains_key("conv-300"), "newest scroll entries must be retained");
}

#[test]
fn global_search_everywhere_merges_attachments_and_jumps_across_servers() {
    on_big_stack(|| {
        let mut b = open_room_sized(4, 1180., 760.);
        b.window.update(|this, window, cx| {
            this.active_server_url = "https://alpha.rooftop.gg".into();
            this.open_msg_search(Some("contrat".into()), Some(window), cx);
            this.set_msg_search_mode(MsgSearchScopeMode::Everywhere, cx);
            this.msg_search_asked = "contrat".into();
            this.on_home_search_all_results(
                "contrat".into(),
                crate::home::GlobalSearchScope::All,
                "newest".into(),
                vec!["contrat".into()],
                vec![
                    crate::home::GlobalSearchHit {
                        kind: "channel".into(),
                        with: "ch-beta-docs".into(),
                        chat_name: "docs".into(),
                        server_slug: Some("beta".into()),
                        server_name: Some("Beta".into()),
                        server_url: Some("https://beta.rooftop.gg".into()),
                        parent_channel_id: None,
                        id: 77,
                        from: "u-ada".into(),
                        name: "Ada".into(),
                        text: "".into(),
                        at: 2000,
                        files: Some(vec![crate::protocol::FileRef {
                            id: "f-1".into(),
                            mime: "application/pdf".into(),
                            width: 0,
                            height: 0,
                            name: Some("contrat_v2.pdf".into()),
                            size: Some(1024),
                            spoiler: None,
                            alt: None,
                            poster: None,
                            encrypted: None,
                        }]),
                        embeds: None,
                        pinned: None,
                    },
                    crate::home::GlobalSearchHit {
                        kind: "dm".into(),
                        with: "f-mat".into(),
                        chat_name: "Mat".into(),
                        server_slug: None,
                        server_name: None,
                        server_url: None,
                        parent_channel_id: None,
                        id: 77,
                        from: "f-mat".into(),
                        name: "Mat".into(),
                        text: "voilà le contrat".into(),
                        at: 1500,
                        files: None,
                        embeds: None,
                        pinned: None,
                    },
                ],
            );
            cx.notify();
        });
        for _ in 0..3 {
            b.frame(|_| {});
        }
        // Both hits with identical msg_id=77 survive deduplication (distinct channel keys) and clicking the cross-server hit queues jump + switches space.
        b.window.update(|this, _, _| {
            let found = this.msg_search_found.as_ref().expect("everywhere results");
            assert_eq!(found.messages.len(), 2, "cross-server and DM hits with same id must both remain");
            let cross_ch = found.messages[0].channel.clone();
            assert_eq!(cross_ch, "space:beta:ch-beta-docs");
            assert_eq!(
                found.messages[0].files.as_ref().and_then(|fs| fs.first()).and_then(|f| f.name.as_deref()),
                Some("contrat_v2.pdf")
            );
            this.open_msg_search_result(&cross_ch, 77);
            assert!(!this.msg_search_open);
            assert_eq!(this.pending_jump_msg, Some(("ch-beta-docs".into(), 77)));
            assert!(this.active_server_url.contains("beta.rooftop.gg"));
        });
    });
}

/// Regression test (`t_1c831382`): desktop server rooms expose the top-right translate globe button
/// (parity with web and DMs), toggling room auto-translation on click, hidden when translate is off
/// or on voice-only / AFK rooms without a text channel.
#[test]
fn room_header_translate_globe_toggles_room_translation_and_matches_locales() {
    on_big_stack(|| {
        let mut b = open_room_sized(4, 1280., 800.);
        b.frame(|this| {
            this.channels = vec![
                serde_json::from_value(serde_json::json!({ "id": "t-gen", "name": "général", "kind": "text" })).unwrap(),
                serde_json::from_value(serde_json::json!({ "id": "v-only", "name": "Vocal", "kind": "voice" })).unwrap(),
                serde_json::from_value(serde_json::json!({ "id": "v-afk", "name": "AFK", "kind": "voice", "afk": true })).unwrap(),
            ];
            this.active_view = ActiveView::Room { channel_id: "t-gen".into(), read_only: false };
            this.front_translate_available = false;
            this.store.translate_enabled = true;
            this.store.lang = crate::i18n::Lang::Fr;
        });
        assert!(
            labelled_bounds(&mut b, "Traduire ce salon").is_empty(),
            "hidden when server does not offer translation"
        );

        b.frame(|this| {
            this.front_translate_available = true;
        });
        let hits = labelled_bounds(&mut b, "Traduire ce salon");
        assert_eq!(hits.len(), 1, "translate globe must appear in server text room header");
        let (_, rect) = hits[0];
        assert!(rect.origin.x > px(640.) && rect.origin.y < px(120.), "globe sits in top-right room header: {rect:?}");

        click_button(&mut b, "Traduire ce salon");
        b.frame(|_| {});
        assert!(b.window.read(|this, _| this.is_scope_translate_on(false, "t-gen")));
        assert_eq!(labelled_bounds(&mut b, "Arrêter la traduction").len(), 1);

        // English locale switches label cleanly.
        b.frame(|this| {
            this.store.lang = crate::i18n::Lang::En;
        });
        assert_eq!(labelled_bounds(&mut b, "Stop translating").len(), 1);
        click_button(&mut b, "Stop translating");
        b.frame(|_| {});
        assert!(!b.window.read(|this, _| this.is_scope_translate_on(false, "t-gen")));
        assert_eq!(labelled_bounds(&mut b, "Translate this room").len(), 1);

        // Disabled by user in settings -> hidden.
        b.frame(|this| {
            this.store.translate_enabled = false;
        });
        assert!(labelled_bounds(&mut b, "Translate this room").is_empty());

        // Voice-only / AFK rooms without a text channel -> hidden even when translate is on.
        b.frame(|this| {
            this.store.translate_enabled = true;
            this.active_view = ActiveView::Room { channel_id: "v-only".into(), read_only: false };
        });
        assert!(labelled_bounds(&mut b, "Translate this room").is_empty());
        b.frame(|this| {
            this.active_view = ActiveView::Room { channel_id: "v-afk".into(), read_only: false };
        });
        assert!(labelled_bounds(&mut b, "Translate this room").is_empty());
    });
}
