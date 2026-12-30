//! Whom the keyboard and the board serve: nothing leaves for anyone but the conversation one wrote or clicked in, and
//! nothing leaves without Enter in its bar.
use super::{bar::in_dm, dm_dock::{bubble_scrolled_up, dock, words_at}, *};

fn frames(b: &mut Bench) {
    for _ in 0..4 {
        b.frame(|_| {});
    }
}

/// Two people to write to, the keys of the app, f0's bubble open once `ready` is done.
fn bench_with_bubble(ready: impl FnOnce(&mut RooftopApp)) -> Bench {
    let mut b = dm_dock_bench();
    b._app.update(|cx| {
        cx.bind_keys([gpui::KeyBinding::new("enter", SubmitInput, Some(DEFAULT_INPUT_CONTEXT)), gpui::KeyBinding::new("escape", ClosePop, None)])
    });
    b.frame(ready);
    b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
    frames(&mut b);
    b
}

fn sent_to(b: &Bench, is_dm: bool, to: &str) -> usize {
    b.window.read(|this, _| this.pending_of(is_dm, to).len())
}

fn click(b: &mut Bench, at: Point<Pixels>) {
    b.window.simulate_click(at, MouseButton::Left);
    frames(b);
}

fn focused(b: &mut Bench) -> Option<At> {
    b.window.update(|this, window, cx| this.focused_at(window, cx))
}

fn board_open(b: &Bench) -> bool {
    b.window.read(|this, _| matches!(this.active_modal, Some(ModalKind::PickerBoard(_))))
}

/// Enter in a field that does nothing with it leaves the draft of the bubble touched last where it is.
#[test]
fn enter_in_another_field_sends_nothing() {
    on_big_stack(|| {
        for settings in [true, false] {
            let mut b = bench_with_bubble(|this| if settings { this.active_view = ActiveView::Settings } else { in_dm(this, "f1") });
            let rt = b._rt.handle().clone();
            let _rt_guard = rt.enter();
            let bar = labelled_bounds(&mut b, "Écrire à Ami 0")[0].1;
            click(&mut b, bar.center());
            b.window.simulate_keystrokes("s e c r e t");
            if settings {
                click(&mut b, point(px(420.), px(64.)));
            } else {
                b.window.update(|this, window, cx| window.focus(&this.hall_friend_search_input.focus_handle(cx), cx));
                frames(&mut b);
            }
            b.window.update(|this, window, cx| {
                this.home_live = false; // Nothing leaves the bench.
                assert!(this.focused_at(window, cx).is_none());
                assert_eq!(this.touched, dock("f0"));
            });
            b.window.simulate_keystrokes("m i c r o enter");
            frames(&mut b);
            let search = b.window.read(|this, cx| {
                let field = if settings { &this.settings_search_input } else { &this.hall_friend_search_input };
                field.read(cx).as_str().to_string()
            });
            assert_eq!(search, "micro");
            assert_eq!((sent_to(&b, true, "f0"), words_at(&b, dock("f0")).as_deref()), (0, Some("secret")), "settings: {settings}");
            // From its own bar, it leaves.
            b.window.update(|this, window, cx| this.focus_chat_input(&dock("f0"), window, cx));
            frames(&mut b);
            b.window.simulate_keystrokes("enter");
            assert_eq!((sent_to(&b, true, "f0"), words_at(&b, dock("f0")).as_deref()), (1, Some("")), "settings: {settings}");
        }
    });
}

/// The preview of a message clicked, one answers its author, not the room one was writing in.
#[test]
fn the_preview_of_a_message_opens_the_bubble_ready_to_answer() {
    on_big_stack(|| {
        for writing_in_the_room in [false, true] {
            let mut b = bench_with_bubble(|_| {});
            let rt = b._rt.handle().clone();
            let _rt_guard = rt.enter();
            b.window.update(|this, _, cx| this.dm_dock_close("f0", cx));
            if writing_in_the_room {
                b.window.update(|this, window, cx| this.focus_chat_input(&At::Main, window, cx));
            }
            b.window.update(|this, _, _| this.dm_dock_arrive("f0", "on joue ?".into(), false));
            frames(&mut b);
            let tip = labelled_bounds(&mut b, "Aperçu du message")[0].1;
            // The very next key, before anything else is drawn.
            b.window.simulate_click(point(tip.left() + px(15.), tip.center().y), MouseButton::Left);
            b.window.simulate_keystrokes("o u i");
            assert_eq!([words_at(&b, At::Main).as_deref(), words_at(&b, dock("f0")).as_deref()], [Some(""), Some("oui")]);
            b.window.simulate_keystrokes("enter");
            assert_eq!((sent_to(&b, false, ROOM), sent_to(&b, true, "f0")), (0, 1), "writing in the room: {writing_in_the_room}");
        }
    });
}

/// The board goes with the conversation it was opened for, and even clicked before it is gone gives nothing to the next one.
#[test]
fn the_board_serves_only_the_conversation_it_was_opened_for() {
    on_big_stack(|| {
        for tab in [BoardTab::Gifs, BoardTab::Emoji, BoardTab::Soundbox] {
            for drawn in [false, true] {
                let mut b = dm_dock_bench();
                let rt = b._rt.handle().clone();
                let _rt_guard = rt.enter();
                b.frame(|this| in_dm(this, "f0"));
                b.window.update(|this, _, cx| {
                    this.home_live = false; // Nothing leaves the bench.
                    this.open_picker_board_at(&At::Main, tab, None, cx);
                });
                frames(&mut b);
                assert!(board_open(&b));
                b.window.update(|this, _, _| this.open_dm("f1"));
                if drawn {
                    frames(&mut b);
                    assert!(!board_open(&b), "{tab:?}");
                    assert_eq!(focused(&mut b), Some(At::Main));
                    continue;
                }
                while b.home_rx.try_recv().is_ok() {}
                b.window.update(|this, window, cx| match tab {
                    BoardTab::Gifs => this.pick_gif("https://a/1.gif", cx),
                    BoardTab::Emoji => this.apply_picked_emoji("X", false, window, cx),
                    BoardTab::Soundbox => this.trigger_soundbox(serde_json::from_value(serde_json::json!({ "id": "airhorn" })).expect("a sound")),
                });
                frames(&mut b);
                assert!(!board_open(&b), "{tab:?}");
                assert_eq!((sent_to(&b, true, "f0"), sent_to(&b, true, "f1"), words_at(&b, At::Main).as_deref()), (0, 0, Some("")), "{tab:?}");
                while let Ok(cmd) = b.home_rx.try_recv() {
                    assert!(!matches!(cmd, HomeCommand::Say { .. }), "{tab:?}: {cmd:?}");
                }
            }
        }
        // A bubble's board stays when the screen behind changes: its conversation did not.
        let mut b = bench_with_bubble(|this| in_dm(this, "f1"));
        let rt = b._rt.handle().clone();
        let _rt_guard = rt.enter();
        b.window.update(|this, _, cx| {
            this.home_live = false;
            this.open_picker_board_at(&dock("f0"), BoardTab::Gifs, None, cx);
            this.open_dm("f2");
        });
        frames(&mut b);
        assert!(board_open(&b));
        b.window.update(|this, _, cx| this.pick_gif("https://a/1.gif", cx));
        assert_eq!([sent_to(&b, true, "f0"), sent_to(&b, true, "f1"), sent_to(&b, true, "f2")], [1, 0, 0]);
    });
}

/// Moved to another room by a moderator, one ends one's sentence in the bubble it was begun in; the same move with
/// nobody typing in a bubble brings the keyboard to the room.
#[test]
fn a_screen_that_changes_by_itself_leaves_the_keyboard_in_the_bubble() {
    on_big_stack(|| {
        for typing in [true, false] {
            let mut b = bench_with_bubble(|this| {
                let mut text = this.channels[0].clone();
                text.id = "autre-texte".into();
                let mut voice = this.channels[0].clone();
                (voice.id, voice.kind, voice.text_id) = ("autre".into(), "voice".into(), Some("autre-texte".into()));
                this.channels.extend([text, voice]);
            });
            let rt = b._rt.handle().clone();
            let _rt_guard = rt.enter();
            b.window.update(|this, window, cx| {
                if typing {
                    this.focus_chat_input(&dock("f0"), window, cx);
                } else {
                    window.focus(&this.root_focus, cx);
                }
            });
            frames(&mut b);
            if typing {
                b.window.simulate_keystrokes("s e c");
            }
            b.net_evt_tx.send(NetEvent::Moved { channel: "autre".into(), afk: false }).unwrap();
            b.window.update(|this, window, cx| this.pump_events(window, cx));
            frames(&mut b);
            b.window.read(|this, _| assert_eq!(this.active_view, ActiveView::Room { channel_id: "autre".into(), read_only: false }));
            assert_eq!(focused(&mut b), Some(if typing { dock("f0") } else { At::Main }));
            b.window.simulate_keystrokes("r e t");
            let words = [words_at(&b, At::Main), words_at(&b, dock("f0"))].map(Option::unwrap);
            assert_eq!(words, ["", if typing { "secret" } else { "" }]);
        }
    });
}

/// Escape lets go of one thing at a time, the bubble last, and only with the keyboard in it or nowhere.
#[test]
fn escape_folds_the_bubble_last() {
    on_big_stack(|| {
        let open = |b: &Bench| b.window.read(|this, _| this.dm_dock.is_open("f0"));
        let escape = |b: &mut Bench| {
            b.window.simulate_keystrokes("escape");
            frames(b);
        };

        // Words selected in it.
        let mut b = bench_with_bubble(|_| {});
        dm_dock_note(&mut b, "f0", "f0", 1);
        b.frame(|this| {
            this.msg_selection = Some(MsgSelection {
                scope: MsgSelectionScope::DmDock(dm_dock_scope_id("f0")),
                anchor_msg_id: 1,
                anchor_offset: 0,
                anchor_text: "on joue ?".into(),
                focus_msg_id: 1,
                focus_offset: 4,
                focus_text: "on joue ?".into(),
                dragging: false,
                down_pos: point(px(0.), px(0.)),
                down_link: None,
            })
        });
        escape(&mut b);
        assert!(open(&b) && b.window.read(|this, _| this.msg_selection.is_none()), "the selection first");
        escape(&mut b);
        assert!(!open(&b));

        // A search in Settings, after a click in the bubble.
        let mut b = bench_with_bubble(|this| this.active_view = ActiveView::Settings);
        let bar = labelled_bounds(&mut b, "Écrire à Ami 0")[0].1;
        click(&mut b, bar.center());
        click(&mut b, point(px(420.), px(64.)));
        b.window.simulate_keystrokes("m i c r o");
        let search = |b: &Bench| b.window.read(|this, cx| this.settings_search_input.read(cx).as_str().to_string());
        assert_eq!(search(&b), "micro");
        escape(&mut b);
        assert_eq!((open(&b), search(&b).as_str()), (true, ""), "the search first");
        escape(&mut b);
        assert!(open(&b) && b.window.read(|this, _| this.active_view != ActiveView::Settings), "then Settings");

        // A field with nothing of its own to close: the keyboard leaves it, the replies stay.
        let mut b = bench_with_bubble(|this| in_dm(this, "f1"));
        b.window.update(|this, window, cx| {
            this.start_reply(&At::Main, (9, "x".into(), "y".into()), None);
            this.start_reply(&dock("f0"), (9, "x".into(), "y".into()), None);
            this.auto_focus_chat = None;
            window.focus(&this.hall_friend_search_input.focus_handle(cx), cx);
        });
        frames(&mut b);
        escape(&mut b);
        assert!(open(&b));
        b.window.update(|this, window, cx| {
            assert!(!this.is_any_text_input_focused(window, cx));
            assert!(this.writing.reply_to.is_some() && this.dock_writing["f0"].reply_to.is_some());
        });
    });
}

/// Over a stream in fullscreen, Escape leaves it before the reply and the bubble.
#[test]
fn escape_leaves_fullscreen_before_the_bubble() {
    on_big_stack(|| {
        let mut b = fullscreen_stream_in_voice("Général", true, false);
        b._app.update(|cx| cx.bind_keys([gpui::KeyBinding::new("escape", ClosePop, None)]));
        b.frame(|this| {
            this.home_me = Some("me".into());
            this.friends = vec![serde_json::from_value(serde_json::json!({ "id": "f0", "name": "Ami 0" })).expect("a friend")];
        });
        b.window.update(|this, _, cx| {
            this.dm_dock_open("f0", cx);
            this.start_reply(&dock("f0"), (9, "x".into(), "y".into()), None);
        });
        frames(&mut b);
        let state = |b: &Bench| b.window.read(|this, _| (this.active_stream_mode().is_some(), this.dock_writing["f0"].reply_to.is_some(), this.dm_dock.is_open("f0")));
        assert_eq!(state(&b), (true, true, true));
        for after in [(false, true, true), (false, false, true), (false, false, false)] {
            b.window.simulate_keystrokes("escape");
            frames(&mut b);
            assert_eq!(state(&b), after);
        }
    });
}

/// The board closed by a GIF or an emoji picked, a click beside or Escape, one goes on writing where it was opened from.
#[test]
fn the_keyboard_comes_back_from_the_board() {
    on_big_stack(|| {
        for how in ["gif", "emoji", "beside", "escape"] {
            for at in [At::Main, dock("f0")] {
                let mut b = bench_with_bubble(|_| {});
                let rt = b._rt.handle().clone();
                let _rt_guard = rt.enter();
                b.window.update(|this, window, cx| this.focus_chat_input(&at, window, cx));
                frames(&mut b);
                let tab = if how == "emoji" { BoardTab::Emoji } else { BoardTab::Gifs };
                b.window.update(|this, _, cx| this.open_picker_board_at(&at, tab, None, cx));
                frames(&mut b);
                assert_eq!(focused(&mut b), None, "in the search of the board");
                match how {
                    "gif" => b.window.update(|this, _, cx| this.pick_gif("https://a/1.gif", cx)),
                    "emoji" => b.window.update(|this, window, cx| this.apply_picked_emoji("X", false, window, cx)),
                    "escape" => b.window.simulate_keystrokes("escape"),
                    _ => b.window.simulate_click(point(px(20.), px(790.)), MouseButton::Left),
                }
                frames(&mut b);
                assert!(!board_open(&b));
                b.window.simulate_keystrokes("z");
                assert_eq!(words_at(&b, at.clone()).as_deref(), Some(if how == "emoji" { "Xz" } else { "z" }), "{how}, {at:?}");
            }
        }
    });
}

/// f0's lines followed again with nothing unread, or what is missing.
fn seen(b: &Bench) -> (bool, u32) {
    b.window.read(|this, _| (this.dm_dock_pinned.contains("f0"), this.friends[0].unread))
}

/// With the last line in sight, what comes is read, whatever brought one there: lines that all fit, the scroll bar, the wheel.
#[test]
fn a_bubble_whose_end_is_in_sight_is_read() {
    on_big_stack(|| {
        let wheel = |b: &mut Bench, dy: f32| {
            let over = labelled_bounds(b, "Conversation avec Ami 0")[0].1.center();
            b.window.simulate_mouse_move(over);
            b.window.simulate_event(gpui::ScrollWheelEvent { position: over, delta: gpui::ScrollDelta::Pixels(point(px(0.), px(dy))), ..Default::default() });
            frames(b);
        };
        let in_front = |this: &mut RooftopApp| {
            this.last_window_focused = true;
            this.dm_dock_loaded.insert("f0".into());
            this.friends[0].unread = 0;
        };

        let mut b = bench_with_bubble(|_| {});
        dm_dock_note(&mut b, "f0", "f0", 1);
        b.frame(in_front);
        wheel(&mut b, 30.);
        dm_dock_note(&mut b, "f0", "f0", 2);
        frames(&mut b);
        assert_eq!(seen(&b), (true, 0), "one notch up in lines that all fit");

        for how in ["scroll bar", "wheel"] {
            let mut b = bubble_scrolled_up(1..60, 500.);
            b.frame(in_front);
            dm_dock_note(&mut b, "f0", "f0", 100);
            frames(&mut b);
            assert_eq!(seen(&b), (false, 1), "not seen yet");
            while b.home_rx.try_recv().is_ok() {}
            if how == "wheel" {
                wheel(&mut b, -9000.);
            } else {
                let win = labelled_bounds(&mut b, "Conversation avec Ami 0")[0].1;
                let lines = b.window.read(|this, _| this.dm_dock_scrolls["f0"].bounds());
                let foot = point(win.right() - px(5.), lines.bottom() - px(3.));
                b.window.simulate_mouse_move(foot);
                b.window.simulate_click(foot, MouseButton::Left);
                frames(&mut b);
            }
            assert_eq!(seen(&b), (true, 0), "{how}");
            let read = std::iter::from_fn(|| b.home_rx.try_recv().ok()).filter(|cmd| matches!(cmd, HomeCommand::MarkRead(_))).count();
            assert_eq!(read, 1, "{how}: the server is told once");
            // A little up, not at the end: it stays there.
            wheel(&mut b, 15.);
            assert_eq!(seen(&b), (false, 0), "{how}");
        }
    });
}

/// Back online, the lines of a bubble scrolled up are reloaded without the server marking read what is not seen.
#[test]
fn a_bubble_scrolled_up_is_reloaded_unread() {
    on_big_stack(|| {
        for scrolled_up in [true, false] {
            let mut b = bubble_scrolled_up(1..60, 500.);
            b.window.update(|this, _, cx| {
                this.last_window_focused = true;
                if !scrolled_up {
                    this.dm_dock_pin("f0");
                }
                this.friends[0].unread = 2;
                this.dm_notes_queue.clear();
                this.dm_dock_welcome("me", cx);
            });
            let asked: Vec<HomeCommand> = std::iter::from_fn(|| b.home_rx.try_recv().ok()).collect();
            assert!(!asked.iter().any(|cmd| matches!(cmd, HomeCommand::MarkRead(_))), "{asked:?}");
            let read_by_the_server = asked.iter().any(|cmd| matches!(cmd, HomeCommand::OpenThread(_)));
            assert_eq!(read_by_the_server, !scrolled_up, "{asked:?}");
            if !scrolled_up {
                continue;
            }
            assert!(asked.iter().any(|cmd| matches!(cmd, HomeCommand::OlderThread { with, before: OLDER_THAN_ALL } if with == "f0")), "{asked:?}");
            // The page comes as the latest one, not as lines above those held.
            let page = (30..70)
                .map(|id| serde_json::from_value(serde_json::json!({ "id": id, "from": "f0", "text": "on joue ?", "at": 1_765_000_000_000u64 + id })).expect("a note"))
                .collect();
            b.window.update(|this, _, _| this.on_home_notes("f0".into(), page, true, false, Some(OLDER_THAN_ALL), None));
            frames(&mut b);
            b.window.read(|this, _| {
                assert_eq!(this.dm_notes["f0"].last().map(|n| n.id), Some(69));
                assert!(this.dm_dock_loaded.contains("f0") && this.dm_notes_queue.get("f0").is_none());
            });
            assert_eq!(seen(&b), (false, 2), "still to be seen");
        }
    });
}

/// The head of a bubble clicked while one was writing somewhere else: what is typed next is for that bubble, and the room
/// clicked takes it back.
#[test]
fn a_click_says_who_the_next_words_are_for() {
    on_big_stack(|| {
        let mut b = bench_with_bubble(|_| {});
        b.window.update(|this, window, cx| this.focus_chat_input(&At::Main, window, cx));
        frames(&mut b);
        b.window.simulate_keystrokes("a");
        let win = labelled_bounds(&mut b, "Conversation avec Ami 0")[0].1;
        click(&mut b, point(win.left() + px(120.), win.top() + px(20.)));
        b.window.simulate_keystrokes("b");
        assert_eq!([words_at(&b, At::Main).as_deref(), words_at(&b, dock("f0")).as_deref()], [Some("a"), Some("b")]);
        let lines = b.window.read(|this, _| this.chat_list.viewport_bounds());
        click(&mut b, point(lines.left() + px(30.), lines.top() + px(20.)));
        b.window.simulate_keystrokes("c");
        assert_eq!([words_at(&b, At::Main).as_deref(), words_at(&b, dock("f0")).as_deref()], [Some("ac"), Some("b")]);
    });
}

/// Picked with no bar on screen to take it (a voice room, a room one may only read, a stream in fullscreen), a GIF or an
/// emoji goes nowhere.
#[test]
fn nothing_is_picked_for_a_bar_that_is_not_on_screen() {
    on_big_stack(|| {
        type Hide = fn(&mut RooftopApp);
        let ways: [(&str, Hide); 2] = [
            ("a voice room", |this| this.channels.iter_mut().find(|c| c.id == ROOM).unwrap().kind = "voice".into()),
            ("only read", |this| {
                let me = this.me.take();
                assert!(me.is_some());
                this.channels.iter_mut().find(|c| c.id == ROOM).unwrap().readonly = Some(true);
            }),
        ];
        for (way, hide) in ways {
            for tab in [BoardTab::Gifs, BoardTab::Emoji] {
                let mut b = dm_dock_bench();
                let rt = b._rt.handle().clone();
                let _rt_guard = rt.enter();
                b.window.update(|this, window, cx| {
                    this.open_picker_board_at(&At::Main, tab, None, cx);
                    assert!(!this.board_left_behind(), "its bar is there");
                    hide(this);
                    match tab {
                        BoardTab::Gifs => this.pick_gif("https://a/1.gif", cx),
                        _ => this.apply_picked_emoji("X", false, window, cx),
                    }
                });
                frames(&mut b);
                assert!(!board_open(&b), "{way}");
                assert_eq!((sent_to(&b, false, ROOM), words_at(&b, At::Main).as_deref()), (0, Some("")), "{way}");
            }
        }
    });
}
