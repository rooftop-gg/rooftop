//! The bar one writes in: the same everywhere, its board, its « + », its pills.
use super::{dm_dock::picked, *};

const FULL: [&str; 6] = ["Plus d'actions", "GIFs", "Émoji", "Soundbox", "Envoyer un wizz", "Message vocal"];
const NO_WIZZ_NOR_SOUND: [&str; 4] = ["Plus d'actions", "GIFs", "Émoji", "Message vocal"];

/// « + » of the bar in this part of the window: the headphones of the call, in the column on its left, have the same name.
pub(super) fn plus_in(b: &mut Bench, part: Bounds<Pixels>) -> Bounds<Pixels> {
    let there = labelled_bounds(b, "Plus d'actions").into_iter().map(|(_, r)| r).filter(|r| inside(*r, part));
    there.max_by_key(|r| f32::from(r.left()) as i32).expect("« + »")
}

/// The buttons of the bar in this part of the window, from left to right, and its field (the box around has its name too).
fn bar_in(b: &mut Bench, part: Bounds<Pixels>) -> (Vec<(String, Bounds<Pixels>)>, Bounds<Pixels>) {
    let more = plus_in(b, part);
    let mut there: Vec<(String, Bounds<Pixels>)> = Vec::new();
    for label in ["Plus d'actions", "GIF", "Émoji", "Soundbox", "Envoyer un wizz", "Message vocal", "Joindre", "Style", "Traduire", "Envoyer"] {
        for (name, r) in labelled_bounds(b, label) {
            if inside(r, part) && r.left() >= more.left() && (f32::from(r.center().y) - f32::from(more.center().y)).abs() < 5. && !there.iter().any(|(n, _)| *n == name) {
                there.push((name, r));
            }
        }
    }
    there.sort_by(|a, b| a.1.left().partial_cmp(&b.1.left()).unwrap());
    let field = labelled_bounds(b, "Écrire").into_iter().map(|(_, r)| r).filter(|r| inside(*r, part)).min_by_key(|r| f32::from(r.size.height) as i32).expect("the field");
    (there, field)
}

fn names(bar: &[(String, Bounds<Pixels>)]) -> Vec<&str> {
    bar.iter().map(|(name, _)| name.as_str()).collect()
}

pub(super) fn whole(b: &mut Bench) -> Bounds<Pixels> {
    b.window.update(|_, window, _| Bounds::new(point(px(0.), px(0.)), window.viewport_size()))
}

pub(super) fn in_dm(this: &mut RooftopApp, with: &str) {
    this.home_live = true;
    this.home_synced = true;
    this.left_tab = LeftTab::Friends;
    this.active_view = ActiveView::Dm { with: with.into() };
}

fn board_open(b: &Bench) -> Option<BoardTab> {
    b.window.read(|this, _| match this.active_modal {
        Some(ModalKind::PickerBoard(tab)) => Some(tab),
        _ => None,
    })
}

/// In a private conversation, a group, a bubble, a room and a private call: the same buttons in the same order, and what
/// does not work somewhere leaves no hole.
#[test]
fn the_same_bar_is_on_every_screen() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        let all = whole(&mut b);
        let no_hole = |bar: &[(String, Bounds<Pixels>)], size: f32| {
            for pair in bar[1..].windows(2) {
                let gap = f32::from(pair[1].1.left() - pair[0].1.right());
                assert!((gap - 4.).abs() < 0.6, "{} then {}: {gap}", pair[0].0, pair[1].0);
            }
            assert!((f32::from(bar[0].1.size.width) - size).abs() < 0.6, "{:?}", bar[0]);
        };

        b.frame(|_| {});
        let (bar, _) = bar_in(&mut b, all);
        assert_eq!(names(&bar), NO_WIZZ_NOR_SOUND, "a room of a server");
        no_hole(&bar, 34.);

        b.frame(|this| {
            this.active_voice_channel = Some("voice".into());
            this.active_voice_is_home = false;
        });
        b.frame(|_| {});
        assert_eq!(names(&bar_in(&mut b, all).0), ["Plus d'actions", "GIFs", "Émoji", "Soundbox", "Message vocal"], "a room, while talking in the server");
        b.frame(|this| this.active_voice_channel = None);

        b.frame(|this| in_dm(this, "f0"));
        b.frame(|_| {});
        let (bar, _) = bar_in(&mut b, all);
        assert_eq!(names(&bar), FULL, "a private conversation");
        no_hole(&bar, 34.);

        b.frame(|this| {
            this.active_voice_channel = Some("f0".into());
            this.active_voice_is_home = true;
        });
        b.frame(|_| {});
        assert_eq!(names(&bar_in(&mut b, all).0), FULL, "a private call");
        b.frame(|this| this.active_voice_channel = None);

        b.frame(|this| this.friends[0].official = true);
        b.frame(|_| {});
        let (bar, _) = bar_in(&mut b, all);
        assert_eq!(names(&bar), NO_WIZZ_NOR_SOUND, "the account of Rooftop");
        no_hole(&bar, 34.);
        b.frame(|this| this.friends[0].official = false);

        b.frame(|this| in_dm(this, "g:amis"));
        b.frame(|_| {});
        assert_eq!(names(&bar_in(&mut b, all).0), FULL, "a group");

        b.frame(|this| this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: false });
        b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
        b.frame(|_| {});
        b.frame(|_| {});
        let win = labelled_bounds(&mut b, "Conversation avec Ami 0")[0].1;
        let (bar, _) = bar_in(&mut b, win);
        assert_eq!(names(&bar), FULL, "a bubble");
        no_hole(&bar, 30.);
    });
}

/// Without GIFs on the service, neither their button nor their tab, and what would have opened them opens the emoji.
#[test]
fn no_gifs_where_the_service_has_none() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        let all = whole(&mut b);
        b.frame(|this| {
            this.front_gifs_available = Some(false);
            this.server_info = None;
            this.active_server_url = this.http.front_url.clone();
            in_dm(this, "f0");
        });
        b.frame(|_| {});
        assert_eq!(names(&bar_in(&mut b, all).0), ["Plus d'actions", "Émoji", "Soundbox", "Envoyer un wizz", "Message vocal"]);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, cx| this.open_picker_board(BoardTab::Gifs, cx));
        assert_eq!(board_open(&b), Some(BoardTab::Emoji));
        drop(_rt_guard);
        b.frame(|_| {});
        assert!(labelled_bounds(&mut b, "GIF").is_empty(), "no tab either");
    });
}

/// The service loses its GIFs while the board is open on them: it shows the emoji, whose button then closes it.
#[test]
fn the_board_open_on_gifs_goes_to_the_emoji_when_there_are_none_left() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.frame(|this| in_dm(this, "f0"));
        let _rt = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("runtime");
        let _rt_guard = _rt.enter();
        let toggle = |b: &mut Bench, tab| b.window.update(|this, _, cx| this.toggle_board(&At::Main, tab, point(px(600.), px(600.)), cx));
        toggle(&mut b, BoardTab::Gifs);
        b.frame(|_| {});
        // The board itself, not its tab: it is taller than a button.
        let gifs_shown = |b: &mut Bench| labelled_bounds(b, "GIF").iter().any(|(name, at)| name == "GIF" && at.size.height > px(100.));
        assert!(gifs_shown(&mut b), "open on the GIFs");
        b.frame(|this| this.front_gifs_available = Some(false));
        assert!(!gifs_shown(&mut b), "no longer on them");
        assert!(b.window.read(|this, _| matches!(this.active_modal, Some(ModalKind::PickerBoard(tab)) if this.board_tab(tab) == BoardTab::Emoji)));
        toggle(&mut b, BoardTab::Emoji);
        assert_eq!(board_open(&b), None, "one press puts it away");
    });
}

/// Each button opens the board on its tab, goes to it when the board is open, and closes it from its own tab.
#[test]
fn each_button_of_the_bar_opens_the_board_on_its_tab() {
    on_big_stack(|| {
        for bubble in [false, true] {
            let mut b = dm_dock_bench();
            let _rt = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("runtime");
            let _rt_guard = _rt.enter();
            let all = whole(&mut b);
            if bubble {
                b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
            } else {
                b.frame(|this| in_dm(this, "f0"));
            }
            b.frame(|_| {});
            b.frame(|_| {});
            let part = if bubble { labelled_bounds(&mut b, "Conversation avec Ami 0")[0].1 } else { all };
            let (bar, _) = bar_in(&mut b, part);
            let click = |b: &mut Bench, label: &str| {
                let at = bar.iter().find(|(name, _)| name == label).unwrap().1.center();
                b.window.simulate_click(at, MouseButton::Left);
                b.frame(|_| {});
                b.frame(|_| {});
            };
            // Where the board itself stands, which bears its tab's name as the tab does.
            let board_at = |b: &mut Bench| {
                ['G', 'E', 'S'].into_iter().flat_map(|first| labelled_bounds(b, &first.to_string())).find(|(_, at)| at.size.width == px(424.)).expect("the board").1
            };
            let mut places = Vec::new();
            for (label, tab) in [("GIFs", BoardTab::Gifs), ("Émoji", BoardTab::Emoji), ("Soundbox", BoardTab::Soundbox), ("GIFs", BoardTab::Gifs)] {
                click(&mut b, label);
                assert_eq!(board_open(&b), Some(tab), "bubble: {bubble}, {label}");
                let at = if bubble { At::Dock("f0".into()) } else { At::Main };
                assert_eq!(b.window.read(|this, _| this.picker_for.clone()), at);
                places.push(board_at(&mut b));
            }
            click(&mut b, "GIFs");
            assert_eq!(board_open(&b), None, "bubble: {bubble}: the same button closes it");
            click(&mut b, "Soundbox");
            assert_eq!(board_open(&b), Some(BoardTab::Soundbox));
            places.push(board_at(&mut b));
            assert!(places.iter().all(|at| *at == places[0]), "one place: {places:?}");
            b.window.simulate_click(point(px(20.), px(790.)), MouseButton::Left);
            assert_eq!(board_open(&b), None, "bubble: {bubble}: a click elsewhere closes it");
        }
    });
}

/// The bar alone says how it stands: under 560 px its field has the whole first line, its buttons are below. The people
/// of a server and the stage of a call take their share of the width.
#[test]
fn under_560_px_the_field_has_its_own_line() {
    on_big_stack(|| {
        for screen in ["dm", "room", "room and its people", "call"] {
            let mut b = dm_dock_bench();
            let mut seen = [0, 0];
            b.frame(|this| {
                this.store.members_panel = screen == "room and its people";
                match screen {
                    "dm" => in_dm(this, "f0"),
                    "call" => {
                        in_dm(this, "f0");
                        this.active_voice_channel = Some("f0".into());
                        this.active_voice_is_home = true;
                    }
                    _ => this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: false },
                }
            });
            for win_w in [640, 912, 913, 920, 940, 941, 1148, 1149, 1500] {
                b.window.simulate_resize(size(px(win_w as f32), px(800.)));
                b.frame(|_| {});
                b.frame(|_| {});
                let all = whole(&mut b);
                let (bar, field) = bar_in(&mut b, all);
                let (more, mic) = (bar.first().unwrap().1, bar.last().unwrap().1);
                let stacked = field.bottom() <= more.top();
                // The box has the name of its field.
                let named = labelled_bounds(&mut b, "Écrire").into_iter().map(|(_, r)| r);
                let bar_w = f32::from(named.max_by_key(|r| f32::from(r.size.height) as i32).unwrap().size.width);
                let ends = if stacked { 18. } else { 10. };
                assert!((f32::from(mic.right() - more.left()) - bar_w + ends).abs() < 0.6, "{screen}: {more:?} to {mic:?} in {bar_w}");
                assert_eq!(stacked, bar_w < 560., "{screen}, window {win_w}, bar {bar_w}");
                if stacked {
                    assert!(field.size.width > px(bar_w - 20.), "{screen}: {field:?} of {bar_w}");
                    assert_eq!((more.size.width, mic.size.width), (px(30.), px(30.)));
                } else {
                    for (name, button) in &bar {
                        let off = f32::from(button.center().y - field.center().y);
                        assert!(off.abs() < 0.1, "{screen}: {name} is {off} px off the middle of the line");
                    }
                    assert!(field.left() >= more.right() && field.right() <= bar[1].1.left(), "{screen}, one line: {field:?}");
                }
                seen[usize::from(stacked)] += 1;
            }
            assert!(seen[0] > 0 && seen[1] > 0, "{screen}: both were seen: {seen:?}");
        }
    });
}

/// « + » has a file, the style and the translation, and nothing else; the last two open where it stands.
#[test]
fn plus_has_three_things_and_they_open_from_it() {
    on_big_stack(|| {
        for bubble in [false, true] {
            let mut b = dm_dock_bench();
            let all = whole(&mut b);
            let at = if bubble { At::Dock("f0".into()) } else { At::Main };
            b.frame(|this| this.front_translate_available = true);
            if bubble {
                b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
            }
            b.frame(|this| this.home_live = true);
            b.frame(|_| {});
            let part = if bubble { labelled_bounds(&mut b, "Conversation avec Ami 0")[0].1 } else { all };
            let more = plus_in(&mut b, part);
            let kinds = [
                ("Style d'écriture", menu::MenuKind::ChatStyle(at.clone())),
                ("Traduire ma réponse…", menu::MenuKind::DraftTranslateLang(at.clone())),
            ];
            for (label, kind) in kinds {
                b.window.simulate_click(more.center(), MouseButton::Left);
                b.frame(|_| {});
                b.frame(|_| {});
                for row in ["Joindre un fichier", "Style d'écriture", "Traduire ma réponse…"] {
                    assert_eq!(labelled_bounds(&mut b, row).len(), 1, "{row}, bubble: {bubble}");
                }
                assert!(labelled_bounds(&mut b, "Envoyer un wizz").len() <= 1, "in the bar only");
                click_button(&mut b, label);
                b.frame(|_| {});
                let (open, anchor) = b.window.read(|this, _| this.open_menu.as_ref().map(|m| (m.kind.clone(), m.anchor)).expect("a menu"));
                assert_eq!(open, kind);
                assert_eq!(anchor, menu::MenuAnchor::Rect(more), "{label} opens from « + »");
                b.window.update(|this, _, _| this.close_menu());
                b.frame(|_| {});
            }
        }
    });
}

/// The translate language pill shows in the bar while active; writing style stays out of the bar so it never clutters
/// or resets by accident, and clearing the language pill returns keyboard focus to the field.
#[test]
fn the_pills_say_what_is_on_and_take_it_off() {
    on_big_stack(|| {
        for bubble in [false, true] {
            let mut b = dm_dock_bench();
            let at = if bubble { At::Dock("f0".into()) } else { At::Main };
            if bubble {
                b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
            } else {
                b.frame(|this| in_dm(this, "f0"));
            }
            b.frame(|_| {});
            assert!(labelled_bounds(&mut b, "Effacer").is_empty(), "nothing on");
            let scope = b.window.read(|this, _| this.thread_key_at(&at).expect("one may write here"));
            b.frame(|this| {
                this.home_live = true;
                this.front_translate_available = true;
                this.set_draft_translate_lang(&scope, Some("en"));
                this.update_composer_style(|s| s.bold = Some(true));
            });
            b.frame(|_| {});
            let part = if bubble { labelled_bounds(&mut b, "Conversation avec Ami 0")[0].1 } else { whole(&mut b) };
            let there = |b: &mut Bench, label: &str| labelled_bounds(b, label).into_iter().map(|(_, r)| r).filter(|r| inside(*r, part)).collect::<Vec<_>>();
            let lang = there(&mut b, "Traduire en English");
            assert_eq!(lang.len(), 1, "bubble: {bubble}");
            assert!(there(&mut b, "Style d'écriture").is_empty(), "writing style stays out of the composer bar, bubble: {bubble}");
            let row = lang[0];
            let field = bar_in(&mut b, part).1;
            assert_eq!(row.bottom() <= field.top(), bubble, "above the words in a small bar, beside them in a wide one");

            let at_cross = there(&mut b, "Effacer")[0].center();
            b.window.simulate_click(at_cross, MouseButton::Left);
            b.frame(|_| {});
            b.window.update(|this, window, cx| {
                assert_eq!(this.draft_translate_lang_for(&scope), None);
                assert!(this.effective_composer_style().is_some_and(|s| s.is_expressive()), "style stays active");
                assert_eq!(this.focused_at(window, cx), Some(at.clone()));
            });
            b.frame(|_| {});
            assert!(labelled_bounds(&mut b, "Traduire en English").is_empty(), "gone");
        }
    });
}

/// The language is kept for each conversation, a bubble's or Messages', and one click translates into it from then on.
#[test]
fn a_reply_is_translated_in_one_click_once_its_language_is_kept() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
        b.frame(|this| {
            this.home_live = true;
            this.front_translate_available = true;
            this.active_server_url = "http://127.0.0.1:9".into();
        });
        let at = At::Dock("f0".into());
        let ask = |b: &mut Bench| {
            let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("runtime");
            let _rt_guard = rt.enter();
            let win = labelled_bounds(b, "Conversation avec Ami 0")[0].1;
            let more = plus_in(b, win);
            b.window.simulate_click(more.center(), MouseButton::Left);
            b.frame(|_| {});
            b.frame(|_| {});
            click_button(b, "Traduire ma réponse…");
        };
        b.window.update(|this, _, cx| this.writing_at(&At::Dock("f0".into())).unwrap().input.update(cx, |s, cx| s.emplace("on joue", cx)));
        ask(&mut b);
        assert_eq!(b.window.read(|this, _| this.open_menu.as_ref().map(|m| m.kind.clone())), Some(menu::MenuKind::DraftTranslateLang(at.clone())), "which language first");
        b.window.update(|this, _, _| {
            this.close_menu();
            let scope = this.thread_key_at(&At::Dock("f0".into())).unwrap();
            this.set_draft_translate_lang(&scope, Some("en"));
        });
        b.frame(|_| {});
        ask(&mut b);
        b.window.read(|this, _| {
            assert!(this.open_menu.is_none(), "it does not ask again");
            assert!(this.dock_writing["f0"].translating.is_some(), "it translates");
            assert_eq!(this.draft_translate_lang_for(&RooftopApp::translate_scope_key(true, "f1")), None, "for this conversation only");
        });
        b.frame(|this| in_dm(this, "f0"));
        b.window.read(|this, _| {
            let scope = this.thread_key_at(&At::Main).expect("one may write here");
            assert_eq!(this.draft_translate_lang_for(&scope), Some("en"), "the same in Messages");
        });
    });
}

/// Without a Send button: Enter sends a file with no words, from Messages and from a bubble.
#[test]
fn enter_sends_a_file_alone() {
    on_big_stack(|| {
        for bubble in [false, true] {
            let mut b = dm_dock_bench();
            if bubble {
                b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
            } else {
                b.frame(|this| in_dm(this, "f0"));
            }
            let at = if bubble { At::Dock("f0".into()) } else { At::Main };
            b._app.update(|cx| cx.bind_keys([gpui::KeyBinding::new("enter", SubmitInput, Some(DEFAULT_INPUT_CONTEXT))]));
            b.window.update(|this, window, cx| {
                this.home_live = false; // It waits for the connection, and nothing leaves the bench.
                this.stage_file(&at, picked(7));
                this.focus_chat_input(&at, window, cx);
            });
            b.frame(|_| {});
            b.frame(|_| {});
            assert!(labelled_bounds(&mut b, "Envoyer").iter().all(|(name, _)| name == "Envoyer un wizz"), "no Send button");
            let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("runtime");
            let _rt_guard = rt.enter();
            b.window.simulate_keystrokes("enter");
            b.frame(|_| {});
            b.window.read(|this, _| {
                assert_eq!(this.writing_at(&at).unwrap().staged_files.len(), 0, "bubble: {bubble}: it left");
                assert_eq!(this.pending_of(true, "f0").len(), 1, "to the friend");
            });
        }
    });
}

/// While one's answer is being translated, its language in the bar does nothing: neither a menu nor a second translation.
#[test]
fn the_language_on_show_waits_for_the_translation_under_way() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.frame(|this| {
            in_dm(this, "f0");
            this.front_translate_available = true;
        });
        b.window.update(|this, _, cx| {
            let scope = this.thread_key_at(&At::Main).expect("one may write here");
            this.set_draft_translate_lang(&scope, Some("en"));
            this.writing.set_field("on joue", cx);
            this.writing.translating = Some(7);
        });
        b.frame(|_| {});
        click_button(&mut b, "Traduire en English (clic droit : changer)");
        b.window.read(|this, _| assert!(this.open_menu.is_none() && this.writing.translating == Some(7)));
    });
}

/// Two bubbles open on a large screen, the panel of the person open or not: nothing of them is over the bar of Messages,
/// however much it holds.
#[test]
fn the_bubbles_leave_the_bar_of_messages_free() {
    on_big_stack(|| {
        for width in [1280., 1680., 1920., 2560.] {
            for panel in [false, true] {
                for full in [false, true] {
                    let mut b = dm_dock_bench_sized(width, 1000.);
                    b.frame(|this| {
                        in_dm(this, "f2");
                        this.store.dm_info_panel = Some(panel);
                    });
                    b.window.update(|this, _, cx| {
                        this.dm_dock_open("f0", cx);
                        this.dm_dock_open("f1", cx);
                        if full {
                            this.writing.set_field("une ligne\nune autre\nune autre\nune autre\nune autre\nune autre", cx);
                            this.start_reply(&At::Main, (9, "x".into(), "y".into()), None);
                            this.stage_file(&At::Main, picked(1));
                        }
                    });
                    for _ in 0..4 {
                        b.frame(|_| {});
                    }
                    let bubbles: Vec<_> = ["Conversation avec Ami 0", "Conversation avec Ami 1"].map(|name| labelled_bounds(&mut b, name)[0].1).into();
                    let mut bar = labelled_bounds(&mut b, "Écrire").into_iter().map(|(_, r)| r).filter(|r| !bubbles.iter().any(|b| inside(*r, *b))).reduce(|a, r| a.union(&r)).expect("the bar");
                    if full {
                        for (_, r) in labelled_bounds(&mut b, "photo 1.png") {
                            bar = bar.union(&r);
                        }
                    }
                    let over: Vec<_> = bubbles.iter().filter(|r| r.intersects(&bar)).collect();
                    assert!(full == (bar.size.height > px(100.)), "{bar:?}");
                    let foot = bubbles[0].bottom();
                    assert!(foot <= bar.top() && (full || foot == px(912.)), "just above it: {foot:?}, {bar:?}");
                    assert!(over.is_empty(), "{width} px, panel: {panel}, full: {full}: {over:?} over {bar:?}");
                }
            }
        }
    });
}

/// The direct translate button stays visible in the composer bar (main chat and bubbles) whenever translation
/// is available and no draft language is active, swaps cleanly with the active language pill, and returns when cleared.
#[test]
fn direct_translate_button_stays_visible_in_composer_and_swaps_with_active_pill() {
    on_big_stack(|| {
        for bubble in [false, true] {
            let mut b = dm_dock_bench();
            let at = if bubble { At::Dock("f0".into()) } else { At::Main };
            if bubble {
                b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
            } else {
                b.frame(|this| in_dm(this, "f0"));
            }
            b.frame(|this| {
                this.home_live = true;
                this.front_translate_available = true;
            });
            b.frame(|_| {});
            let part = if bubble { labelled_bounds(&mut b, "Conversation avec Ami 0")[0].1 } else { whole(&mut b) };
            let there = |b: &mut Bench, label: &str| {
                labelled_bounds(b, label)
                    .into_iter()
                    .map(|(_, r)| r)
                    .filter(|r| inside(*r, part))
                    .collect::<Vec<_>>()
            };
            let tr_btns = there(&mut b, "Traduire ma réponse");
            assert_eq!(tr_btns.len(), 1, "direct translate button visible, bubble: {bubble}");
            b.window.simulate_click(tr_btns[0].center(), MouseButton::Left);
            b.frame(|_| {});
            let open_kind = b.window.read(|this, _| this.open_menu.as_ref().map(|m| m.kind.clone()));
            assert_eq!(open_kind, Some(menu::MenuKind::DraftTranslateLang(at.clone())), "clicking opens picker, bubble: {bubble}");
            let scope = b.window.read(|this, _| this.thread_key_at(&at).expect("writable"));
            b.window.update(|this, _, _| {
                this.close_menu();
                this.set_draft_translate_lang(&scope, Some("en"));
            });
            b.frame(|_| {});
            assert!(there(&mut b, "Traduire ma réponse").is_empty(), "swaps cleanly to active pill, bubble: {bubble}");
            assert_eq!(there(&mut b, "Traduire en English").len(), 1, "active pill shown, bubble: {bubble}");
            let at_cross = there(&mut b, "Effacer")[0].center();
            b.window.simulate_click(at_cross, MouseButton::Left);
            b.frame(|_| {});
            assert_eq!(there(&mut b, "Traduire ma réponse").len(), 1, "direct translate button returns once cleared, bubble: {bubble}");
        }
    });
}
