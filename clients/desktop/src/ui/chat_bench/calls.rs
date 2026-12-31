//! Calls: what a moderator of a server cuts stays with the room it is for.
use super::*;
use crate::rate::{RateCtx, RateIn, RateLink};

#[test]
fn joining_voice_and_returning_to_the_call_dismiss_search() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, cx| {
            this.channels[0].kind = "voice".into();
            this.toggle_switcher(cx);
            assert!(this.switcher_open);
            this.request_join_voice(ROOM);
            assert!(!this.switcher_open);
            assert!(this.pending_focus.is_none());
            this.msg_search_open = true;
            this.msg_search_due = Some(Instant::now());
            this.open_active_voice_room();
            assert!(!this.msg_search_open);
            assert!(this.msg_search_due.is_none());
            this.toggle_switcher(cx);
            assert!(this.switcher_open, "search can be opened again");
        });
    });
}

/// Straight from a room where a moderator deafened us to a private call: the call is heard. The mic stays as it was.
#[test]
fn a_private_call_is_heard_after_a_room_where_a_moderator_deafened_us() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, window, cx| {
            this.channels[0].kind = "voice".into();
            this.join_voice(ROOM);
            this.on_net_event(NetEvent::RoomDeafened(ROOM.into()), window, cx);
            assert!(this.audio_shared.is_deafened(), "deafened in that room");
            this.start_dm_call("lya");
            assert!(!this.audio_shared.is_deafened(), "the private call is heard");
            assert!(this.audio_shared.muted.load(Ordering::Relaxed), "a mic that is off is never turned on by itself");
            // Back in the room, the moderator's deafen still holds.
            this.join_voice(ROOM);
            assert!(this.audio_shared.is_deafened(), "still deafened in the room");
        });
    });
}

/// A mute, a deafen or a kick for another room or another server than the call's leaves the call alone.
#[test]
fn a_sanction_from_elsewhere_leaves_the_call_alone() {
    let sanctions = |room: &str| {
        [
            NetEvent::RoomMuted(room.into()),
            NetEvent::RoomDeafened(room.into()),
            NetEvent::RoomKicked { channel: room.into(), banned: false },
        ]
    };
    on_big_stack(move || {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, window, cx| {
            let untouched = |this: &RooftopApp, call: &str, case: &str| {
                assert_eq!(this.active_voice_channel.as_deref(), Some(call), "{case}: still in the call");
                assert!(!this.audio_shared.muted.load(Ordering::Relaxed), "{case}: the mic stays on");
                assert!(!this.audio_shared.is_deafened(), "{case}: still heard");
            };
            this.audio_shared.muted.store(false, Ordering::Relaxed);
            // In a private call.
            this.active_voice_channel = Some("lya".into());
            this.active_voice_is_home = true;
            for evt in sanctions(ROOM).into_iter().chain(sanctions("lya")) {
                this.on_net_event(evt, window, cx);
            }
            untouched(this, "lya", "private call");
            // In a room of another server than the one shown, which holds a room of the same id.
            this.active_voice_is_home = false;
            this.active_voice_channel = Some("vc-kept".into());
            this.voice_space = Some(VoiceSpace { url: "http://elsewhere.example".into(), ..VoiceSpace::default() });
            for evt in sanctions(ROOM).into_iter().chain(sanctions("vc-kept")) {
                this.on_net_event(evt, window, cx);
            }
            untouched(this, "vc-kept", "server shown");
            // From the call's own server, for another of its rooms.
            for evt in sanctions("vc-other") {
                this.on_parked_event(evt, window, cx);
            }
            untouched(this, "vc-kept", "another room of the call's server");
            // And for the call's room: it holds.
            this.on_parked_event(NetEvent::RoomDeafened("vc-kept".into()), window, cx);
            assert!(this.audio_shared.is_deafened(), "the call's own room");
        });
    });
}

/// A recording started and stopped while another server is on screen is the call's: its server, its room.
#[test]
fn a_recording_belongs_to_the_server_of_the_call() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, _| {
            let kept = "http://elsewhere.example";
            let room: Channel = serde_json::from_value(serde_json::json!({ "id": "vc-kept", "name": "Raid", "kind": "voice" })).unwrap();
            this.voice_space = Some(VoiceSpace { url: kept.into(), channels: vec![room], ..VoiceSpace::default() });
            this.active_voice_channel = Some("vc-kept".into());
            this.active_voice_is_home = false;

            this.start_recording();
            assert!(this.recording_title().ends_with("#Raid"), "{}", this.recording_title());
            let session = this.recorder.take_session_for_save();
            assert_eq!(session.server_url.as_deref(), Some(kept));
            assert_eq!(session.channel_name.as_deref(), Some("Raid"));

            // A private call has no server.
            this.voice_space = None;
            this.active_voice_is_home = true;
            this.active_voice_channel = Some("lya".into());
            this.start_recording();
            let session = this.recorder.take_session_for_save();
            assert!(session.is_dm && session.server_url.is_none());
        });
    });
}

/// Whoever refused to be in clips stays out of them while another server is on screen.
#[test]
fn who_refused_clips_stays_out_while_another_server_is_on_screen() {
    on_big_stack(|| {
        let mut b = open_room(1);
        b.window.update(|this, window, cx| {
            let member = |id: &str, voice: serde_json::Value| -> Member {
                serde_json::from_value(serde_json::json!({ "id": id, "name": id, "online": true, "voice": voice })).unwrap()
            };
            let refused = member("ana", serde_json::json!({ "channel": "vc-kept", "muted": false, "deafened": false, "noClips": true }));
            this.voice_space = Some(VoiceSpace {
                url: "http://elsewhere.example".into(),
                members: HashMap::from([(refused.id.clone(), refused)]),
                ..VoiceSpace::default()
            });
            this.active_voice_channel = Some("vc-kept".into());
            this.active_voice_is_home = false;
            this.sync_no_clips_peers();
            assert!(this.recorder.is_peer_excluded_from_clips("ana"));
            this.on_net_event(NetEvent::Member(member("bob", serde_json::Value::Null)), window, cx);
            assert!(this.recorder.is_peer_excluded_from_clips("ana"), "someone of the server on screen moved");
        });
    });
}

/// Whatever the next call is, the recording ends with the one it was of: kept under its name, and the people left
/// behind are told before we go. Nothing of it reaches the next call.
#[test]
fn a_recording_ends_with_its_call() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        let room = |id: &str| -> Channel {
            serde_json::from_value(serde_json::json!({ "id": id, "name": id, "kind": "voice" })).unwrap()
        };
        b.window.update(|this, _, _| this.channels.extend([room("vc-a"), room("vc-b")]));
        type Go = fn(&mut RooftopApp);
        let next: [(&str, &str, bool, Go); 6] = [
            ("room to private", "vc-a", false, |this| this.start_dm_call("lya")),
            ("a call accepted", "vc-a", false, |this| this.accept_dm_call("lya")),
            ("private to private", "bob", true, |this| this.start_dm_call("lya")),
            ("private to room", "bob", true, |this| this.join_voice("vc-b")),
            ("room to room", "vc-a", false, |this| this.join_voice("vc-b")),
            ("room to another server's", "vc-kept", false, |this| this.join_voice("vc-b")),
        ];
        for (what, from, private, go) in next {
            b.window.update(|this, _, _| {
                this.active_voice_channel = Some(from.into());
                this.active_voice_is_home = private;
                this.voice_space = (from == "vc-kept").then(|| VoiceSpace {
                    url: "http://elsewhere.example".into(),
                    channels: vec![room("vc-kept")],
                    ..VoiceSpace::default()
                });
                this.recording_peers.on_signal("ana", "Ana", true, Instant::now());
                this.start_recording();
                this.recorder.push_mixed_blocks(&[0.5; 4800], &[]);
            });
            while b.media_rx.try_recv().is_ok() {}
            b.window.update(|this, _, _| {
                go(this);
                assert!(!this.recorder.is_recording(), "{what}: still recording");
                assert!(this.recording_peers.names().is_empty(), "{what}: who recorded the last call");
                this.recorder.push_mixed_blocks(&[0.5; 4800], &[]);
                assert!(this.recorder.take_session_for_save().chunks_48k.is_empty(), "{what}: the next call is kept");
            });
            let mut said = Vec::new();
            while let Ok(cmd) = b.media_rx.try_recv() {
                match cmd {
                    MediaCommand::SendSignal { topic, payload } if topic == crate::recorder::REC_TOPIC => {
                        said.push(if crate::recorder::parse_rec_signal(&payload).unwrap().0 { "on" } else { "off" })
                    }
                    MediaCommand::Leave => said.push("leave"),
                    _ => {}
                }
            }
            assert_eq!(said.first(), Some(&"off"), "{what}: {said:?}");
            assert!(!said.contains(&"on"), "{what}: {said:?}");
            // The save ends on its own thread: the last call's name, not the next one's.
            b.window.update(|this, _, _| {
                let until = Instant::now() + Duration::from_secs(20);
                let clip = loop {
                    match this.async_rx.try_recv() {
                        Ok(AsyncResult::ClipSaved { clip, .. }) => break clip.expect("saved"),
                        _ if Instant::now() > until => panic!("{what}: nothing kept"),
                        _ => std::thread::sleep(Duration::from_millis(5)),
                    }
                };
                let _ = std::fs::remove_file(&clip.path);
                assert_eq!(clip.title.ends_with(&format!("#{from}")), !private, "{what}: {}", clip.title);
            });
        }
    });
}

/// From a private call to another: the first is left at once, nobody of it is heard while the next one opens. The next
/// one already open is not cut.
#[test]
fn a_private_call_is_left_before_the_next_one_opens() {
    on_big_stack(|| {
        for already_open in [false, true] {
            let mut b = dm_dock_bench();
            b.window.update(|this, _, _| {
                this.active_voice_is_home = true;
                this.active_voice_channel = Some("f0".into());
                this.livekit_channel = Some(if already_open { "f1" } else { "f0" }.into());
                this.livekit_connected = true;
            });
            while b.media_rx.try_recv().is_ok() {}
            let _rt_guard = b._rt.enter();
            b.window.update(|this, _, _| {
                this.start_dm_call("f1");
                assert_eq!(this.active_voice_channel.as_deref(), Some("f1"));
                assert_eq!(this.livekit_connected, already_open);
                assert_eq!(this.livekit_channel.as_deref(), already_open.then_some("f1"));
            });
            let mut left = 0;
            while let Ok(cmd) = b.media_rx.try_recv() {
                left += matches!(cmd, MediaCommand::Leave) as usize;
            }
            assert_eq!(left, !already_open as usize, "already open: {already_open}");
        }
    });
}

/// Sharing the screen and the camera, then going to another call: the next one is never told that we show anything.
#[test]
fn the_next_call_is_not_told_of_the_last_ones_share() {
    on_big_stack(|| {
        let room = |id: &str| -> Channel {
            serde_json::from_value(serde_json::json!({ "id": id, "name": id, "kind": "voice" })).unwrap()
        };
        for (what, from, private, next) in [
            ("private to private", "f0", true, "f1"),
            ("room to private", "vc-a", false, "f1"),
            ("private to room", "f0", true, "vc-b"),
            ("room to room", "vc-a", false, "vc-b"),
        ] {
            let mut b = dm_dock_bench();
            let _rt_guard = b._rt.enter();
            b.window.update(|this, _, _| {
                this.channels.extend([room("vc-a"), room("vc-b")]);
                this.active_voice_is_home = private;
                this.active_voice_channel = Some(from.into());
                this.livekit_channel = Some(from.into());
                this.livekit_connected = true;
                this.sharing_screen = true;
                this.cam_on = true;
            });
            while b.home_rx.try_recv().is_ok() || b.net_rx.try_recv().is_ok() {}
            b.window.update(|this, _, _| {
                if next == "f1" { this.start_dm_call(next) } else { this.join_voice(next) }
                assert!(!this.sharing_screen && !this.cam_on, "{what}: still shown here");
            });
            let mut told = Vec::new();
            while let Ok(cmd) = b.home_rx.try_recv() {
                if let HomeCommand::Voice { with: Some(with), cam, screen, .. } = cmd {
                    told.push((with, cam, screen));
                }
            }
            while let Ok(cmd) = b.net_rx.try_recv() {
                if let NetCommand::Voice(Some(state)) | NetCommand::VoiceAgain(state) = cmd {
                    told.push((state.channel, state.cam == Some(true), state.screen == Some(true)));
                }
            }
            assert_eq!(told, [(next.to_string(), false, false)], "{what}");
        }
    });
}

/// A private call that waits to be joined turns its button green: the page is drawn, and the button says so.
#[test]
fn a_private_call_that_waits_draws_its_green_button() {
    on_big_stack(|| {
        let mut b = open_room(1);
        b.frame(|this| {
            this.home_me = Some("me".into());
            this.friends = vec![serde_json::from_value(serde_json::json!({ "id": "lya", "name": "Lya", "online": true })).expect("a friend")];
            super::bar::in_dm(this, "lya");
            this.home_calls.insert("lya".into(), vec!["lya".into()]);
        });
        let call = labelled_bounds(&mut b, "Rejoindre l'appel");
        assert_eq!(call.len(), 1, "one button joins the call: {call:?}");
    });
}

/// Whoever started a call reads « Tu as lancé un appel », and the other person their name.
#[test]
fn a_call_says_tu_to_whoever_started_it() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let call = |id: u64, from: &str, name: &str| -> crate::home::DirectNote {
            serde_json::from_value(serde_json::json!({ "id": id, "from": from, "name": name, "text": "", "at": 1_765_000_000_000u64 + id, "call": true })).expect("a call")
        };
        b.frame(move |this| {
            this.home_me = Some("me".into());
            this.friends = vec![serde_json::from_value(serde_json::json!({ "id": "lya", "name": "Lya", "online": true })).expect("a friend")];
            this.dm_notes.insert("lya".into(), vec![call(1, "me", "Lou"), call(2, "lya", "Lya")]);
            this.dm_history_synced.insert("lya".into());
            super::bar::in_dm(this, "lya");
        });
        b.frame(|_| {});
        for said in ["Tu as lancé un appel", "Lya a lancé un appel"] {
            assert!(!labelled_bounds(&mut b, said).is_empty(), "{said}");
        }
        assert!(labelled_bounds(&mut b, "Lou a lancé").is_empty(), "never one's own name");
    });
}

/// Going straight from a call to another: the card asked for the first shows that one, not the one before it.
#[test]
fn the_card_is_about_the_call_just_left() {
    use crate::rate::CallKind;
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        let _rt_guard = b._rt.enter();
        let room = |id: &str| -> Channel {
            serde_json::from_value(serde_json::json!({ "id": id, "name": id, "kind": "voice" })).unwrap()
        };
        b.window.update(|this, window, cx| {
            this.channels.extend([room("vc-a"), room("vc-b")]);
            let mut shown = |this: &mut RooftopApp, what: &str| {
                let ask = RateIn::Ask { ask: what.into(), ctx: RateCtx::Voice };
                this.on_rate(RateLink::Room, ask, window, cx);
                let call = this.rate_card.take().unwrap().call.expect(what);
                (call.room, call.kind)
            };
            this.join_voice("vc-a");
            this.join_voice("vc-b");
            assert_eq!(shown(this, "room to room"), (Some("vc-a".into()), CallKind::Room));
            this.start_dm_call("f0");
            assert_eq!(shown(this, "room to private"), (Some("vc-b".into()), CallKind::Room));
            let friend = this.active_voice_label();
            this.start_dm_call("g:1");
            assert_eq!(shown(this, "private to group"), (friend, CallKind::Private));
            this.join_voice("vc-a");
            assert_eq!(shown(this, "group to room").1, CallKind::Group);
            // Its room was deleted meanwhile: no name, rather than the one of another call.
            this.channels.clear();
            this.leave_voice();
            assert_eq!(shown(this, "a room that is gone"), (None, CallKind::Room));
        });
    });
}

/// What a bad score tells is the call as it was, whatever happens before the click.
#[test]
fn a_call_is_counted_while_it_lasts_and_kept_as_it_ended() {
    use crate::livekit_client::{LivePeer, MediaEvent};
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        let _rt_guard = b._rt.enter();
        b.window.update(|this, window, cx| {
            let (said, media_evt_rx) = mpsc::unbounded_channel();
            this.media_evt_rx = media_evt_rx;
            let peers = |count: usize| {
                let peer = |i: usize| LivePeer {
                    id: format!("p{i}"),
                    name: format!("P{i}"),
                    speaking: false,
                    sharing_screen: false,
                    has_screen_audio: false,
                    cam_on: false,
                };
                MediaEvent::PeersChanged((0..count).map(peer).collect())
            };
            let connected = || MediaEvent::Connected { channel: "f0".into() };
            this.audio_shared.muted.store(true, Ordering::Relaxed);
            this.start_dm_call("f0");
            // A slow start is no reconnection.
            this.media_reconnecting_since = Some(Instant::now());
            for evt in [connected(), peers(3), peers(1), MediaEvent::Reconnecting, connected()] {
                let _ = said.send(evt);
            }
            this.drain_media_events(cx);
            this.leave_voice();
            let _ = said.send(peers(9));
            this.drain_media_events(cx);
            this.audio_shared.muted.store(false, Ordering::Relaxed);

            this.on_rate(RateLink::Home, RateIn::Ask { ask: "a".into(), ctx: RateCtx::Voice }, window, cx);
            let call = this.rate_card.take().unwrap().call.unwrap();
            assert_eq!((call.counts.people_max, call.counts.reconnections), (4, 1));
            assert!(call.counts.is_connected && call.is_muted);
        });
    });
}
