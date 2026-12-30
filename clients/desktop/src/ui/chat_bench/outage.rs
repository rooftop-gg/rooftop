//! The connection cut under one's hands: what is written waits for its return, once, for the same person, under the same
//! account.
use super::{accounts::welcome, bar::in_dm, dm_dock::{dock, picked, record_at, words_at}, *};

fn cut(b: &mut Bench) {
    b.home_evt_tx.send(HomeEvent::Disconnected).unwrap();
    pump(b);
    assert!(!b.window.read(|this, _| this.home_live));
}

fn pump(b: &mut Bench) {
    let rt = b._rt.handle().clone();
    let _rt_guard = rt.enter();
    b.window.update(|this, window, cx| this.drain_home_events(window, cx));
    b.frame(|_| {});
}

/// f0 to write to, in Messages or in a bubble.
fn writing_to_f0(at: &At, keys: &tempfile::TempDir) -> Bench {
    let mut b = dm_dock_bench();
    welcome(&mut b, "me", keys);
    b.frame(|this| if *at == At::Main { in_dm(this, "f0") } else { in_dm(this, "f1") });
    if *at != At::Main {
        b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
    }
    b.frame(|_| {});
    b.frame(|_| {});
    b
}

/// To whom, with which files, under which name.
fn said(b: &mut Bench) -> Vec<(String, usize, String)> {
    let mut out = Vec::new();
    while let Ok(cmd) = b.home_rx.try_recv() {
        if let HomeCommand::Say { to, files, nonce, .. } = cmd {
            out.push((to, files.map_or(0, |f| f.len()), nonce.expect("a name, so the server writes it once")));
        }
    }
    out
}

/// A file or a voice message sent while offline is on screen at once, and leaves one time once back, whatever screen is
/// shown then; cut again before the answer, it is said again under the same name; never under another account.
#[test]
fn a_file_or_a_voice_message_sent_offline_leaves_once_for_the_same_person() {
    on_big_stack(|| {
        for at in [At::Main, dock("f0")] {
            for voice in [false, true] {
                for back_as in ["me", "other"] {
                    let keys = tempfile::tempdir().expect("temporary folder");
                    let mut b = writing_to_f0(&at, &keys);
                    cut(&mut b);
                    if voice {
                        record_at(&mut b, at.clone());
                        b.window.update(|this, _, cx| this.send_voice_note(cx));
                    } else {
                        b.window.update(|this, _, cx| {
                            this.stage_file(&at, picked(1));
                            this.send_chat(&at, cx);
                        });
                    }
                    b.frame(|_| {});
                    let what = format!("{at:?}, voice: {voice}, back as {back_as}");
                    let waiting = b.window.read(|this, _| this.pending_of(true, "f0"));
                    assert_eq!((waiting.len(), waiting[0].files.len()), (1, 1), "{what}");
                    let shown = waiting[0].files[0].name.clone();
                    assert!(!labelled_bounds(&mut b, &shown).is_empty(), "{what}: on screen");
                    assert!(said(&mut b).is_empty(), "{what}");

                    // Elsewhere when it comes back.
                    b.window.update(|this, _, _| this.open_dm("f2"));
                    let other_keys = tempfile::tempdir().expect("temporary folder");
                    welcome(&mut b, back_as, if back_as == "me" { &keys } else { &other_keys });
                    let up = OutboxNews::Up { nonce: waiting[0].nonce.clone(), key: waiting[0].files[0].key.clone(), up: crate::outbox::Up { id: "up1".into(), encrypted: None } };
                    b.window.update(|this, _, _| this.on_outbox_news(up));
                    let expected = if back_as == "me" { vec![("f0".to_string(), 1, waiting[0].nonce.clone())] } else { vec![] };
                    assert_eq!(said(&mut b), expected, "{what}");
                    b.window.update(|this, _, _| this.pump_outbox());
                    assert!(said(&mut b).is_empty(), "{what}: once");
                    if back_as == "other" {
                        assert!(b.window.read(|this, _| this.outbox.is_empty()), "{what}: gone with its account");
                        continue;
                    }
                    cut(&mut b);
                    welcome(&mut b, "me", &keys);
                    assert_eq!(said(&mut b), expected, "{what}: again under the same name");
                    let note: DirectNote = serde_json::from_value(serde_json::json!({ "id": 900, "from": "me", "text": "", "at": 1_765_000_000_900u64, "nonce": waiting[0].nonce })).unwrap();
                    b.home_evt_tx.send(HomeEvent::Note { with: "f0".into(), note }).unwrap();
                    pump(&mut b);
                    cut(&mut b);
                    welcome(&mut b, "me", &keys);
                    assert!(said(&mut b).is_empty() && b.window.read(|this, _| this.outbox.is_empty()), "{what}: written, it leaves no more");
                }
            }
        }
    });
}

/// Words sent from a bubble while offline stay in it, said to be waiting, and leave once back.
#[test]
fn words_sent_offline_from_a_bubble_stay_on_screen() {
    on_big_stack(|| {
        let keys = tempfile::tempdir().expect("temporary folder");
        let mut b = writing_to_f0(&dock("f0"), &keys);
        cut(&mut b);
        b.window.simulate_keystrokes("o u i");
        assert_eq!(words_at(&b, dock("f0")).as_deref(), Some("oui"));
        b.window.update(|this, _, cx| this.send_chat(&dock("f0"), cx));
        for _ in 0..4 {
            b.frame(|_| {});
        }
        let win = labelled_bounds(&mut b, "Conversation avec Ami 0")[0].1;
        let line = labelled_bounds(&mut b, "oui, ");
        assert!(line.len() == 1 && inside(line[0].1, win), "{line:?} in {win:?}");
        assert!(said(&mut b).is_empty());
        welcome(&mut b, "me", &keys);
        assert_eq!(said(&mut b).iter().map(|(to, ..)| to.as_str()).collect::<Vec<_>>(), ["f0"]);
    });
}

/// Offline while changing a message, then Escape: one's messages are still one's own, and can be changed again.
#[test]
fn offline_while_changing_a_message_ones_messages_stay_ones_own() {
    on_big_stack(|| {
        for at in [At::Main, dock("f0")] {
            let keys = tempfile::tempdir().expect("temporary folder");
            let mut b = writing_to_f0(&at, &keys);
            b._app.update(|cx| cx.bind_keys([
                gpui::KeyBinding::new("escape", ClosePop, None),
                gpui::KeyBinding::new("up", ChatMentionPrev, Some("ChatComposer && EditableText")),
            ]));
            dm_dock_note(&mut b, "f0", "f0", 1);
            dm_dock_note(&mut b, "f0", "me", 2);
            for _ in 0..3 {
                b.frame(|_| {});
            }
            let editing = |b: &Bench| b.window.read(|this, _| this.writing_at(&at).unwrap().editing.as_ref().map(|e| e.id));
            b.window.simulate_keystrokes("up");
            b.frame(|_| {});
            assert_eq!(editing(&b), Some(2), "{at:?}");
            cut(&mut b);
            b.window.simulate_keystrokes("escape");
            for _ in 0..3 {
                b.frame(|_| {});
            }
            assert_eq!(editing(&b), None, "{at:?}");
            b.window.read(|this, _| {
                assert_eq!(this.home_me.as_deref(), Some("me"));
                assert_eq!(this.dm_notes["f0"].iter().map(|n| n.from.as_str()).collect::<Vec<_>>(), ["f0", "me"]);
            });
            b.window.simulate_keystrokes("up");
            b.frame(|_| {});
            assert_eq!(editing(&b), Some(2), "{at:?}: still mine");
        }
    });
}
