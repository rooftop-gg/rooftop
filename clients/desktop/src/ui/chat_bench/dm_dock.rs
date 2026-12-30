//! The floating private conversations.
use super::*;

pub(super) fn dock(id: &str) -> At {
    At::Dock(id.into())
}

/// Floating private messages appear as bottom-right bubbles that open compact windows (at most two open,
/// overflowing bubbles scroll inside the window, and closing a window removes its bubble).
#[test]
fn dm_dock_private_messages_come_as_bubbles_that_scroll_and_close_with_their_window() {
    on_big_stack(|| {
        let (win_w, win_h) = (1280f32, 420f32);
        let mut b = open_room_sized(5, win_w, win_h);
        let window = Bounds::new(point(px(0.), px(0.)), size(px(win_w), px(win_h)));
        b.frame(|this| {
            this.home_me = Some("me".into());
            this.store.notify_desktop = false;
            this.friends = (0..12)
                .map(|i| {
                    serde_json::from_value::<FriendPerson>(serde_json::json!({ "id": format!("f{i}"), "name": format!("Ami {i}"), "online": true }))
                        .expect("a friend")
                })
                .collect();
        });
        b.window.update(|this, _, cx| {
            for i in 0..12u64 {
                let note: DirectNote = serde_json::from_value(serde_json::json!({
                    "id": i + 1, "from": format!("f{i}"), "text": "on joue ?", "at": 1_765_000_000_000u64 + i,
                }))
                .expect("a note");
                this.on_home_note(format!("f{i}"), note, cx);
            }
        });
        b.frame(|_| {});
        b.frame(|_| {});
        let (bubbles, cards) = b.window.read(|this, _| (this.dm_dock.bubbles.len(), this.msg_toasts.len()));
        assert_eq!(bubbles, 12, "a bubble for each friend who wrote");
        assert_eq!(cards, 0, "no message card besides the bubble");

        let pile = labelled_bounds(&mut b, "Bulles des messages privés");
        assert_eq!(pile.len(), 1, "one pile: {pile:?}");
        let pile = pile[0].1;
        assert!(inside(pile, window), "the pile stays inside the window: {pile:?}");
        let (offset, max) = b.window.read(|this, _| (this.dm_dock_pile.offset().y, this.dm_dock_pile.max_offset().y));
        assert!(max > px(100.), "twelve bubbles in 420 px scroll: {max:?}");
        assert!((f32::from(offset) + f32::from(max)).abs() < 2., "the pile shows its newest bubble: {offset:?} of {max:?}");
        b.window.simulate_mouse_move(pile.center());
        b.window.simulate_scroll(pile.center(), point(px(0.), px(2_000.)));
        b.frame(|_| {});
        let after = b.window.read(|this, _| this.dm_dock_pile.offset().y);
        assert!(after > offset + px(100.), "the wheel scrolls the pile up: {offset:?} -> {after:?}");

        // Two windows at most: the third folds the oldest back into its bubble.
        b.window.update(|this, _, cx| {
            for id in ["f0", "f1", "f2"] {
                this.dm_dock_open(id, cx);
            }
        });
        let windows = labelled_bounds(&mut b, "Conversation avec");
        assert_eq!(windows.iter().map(|w| w.0.as_str()).collect::<Vec<_>>(), ["Conversation avec Ami 1", "Conversation avec Ami 2"]);
        for (name, bounds) in &windows {
            assert!(inside(*bounds, window), "{name} inside the window: {bounds:?}");
        }

        // Its « Fermer » closes the window and takes its bubble away.
        let close = labelled_bounds(&mut b, "Fermer")
            .into_iter()
            .find(|(_, at)| inside(*at, windows[0].1))
            .expect("the first window's close button");
        b.window.simulate_click(close.1.center(), MouseButton::Left);
        b.frame(|_| {});
        let (bubbles, open) = b.window.read(|this, _| (this.dm_dock.bubbles.clone(), this.dm_dock.open.clone()));
        assert!(!bubbles.contains(&"f1".to_string()), "closed, its bubble is gone: {bubbles:?}");
        assert_eq!(open, ["f2"]);
        assert_eq!(labelled_bounds(&mut b, "Conversation avec").len(), 1);
    });
}

/// Astra review 1: typed in a small window, the letters stay there, the room's line to write never takes them.
#[test]
fn dm_dock_typing_in_a_window_stays_in_the_window() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
        b.frame(|_| {});
        b.window.update(|this, window, cx| {
            let input = this.dock_writing["f0"].input.clone();
            window.focus(&input.focus_handle(cx), cx);
        });
        b.frame(|_| {});
        b.window.simulate_keystrokes("h i");
        b.frame(|_| {});
        let (chat, dock) = b.window.read(|this, cx| {
            (this.writing.input.read(cx).as_str().to_string(), this.dock_writing["f0"].input.read(cx).as_str().to_string())
        });
        assert_eq!(chat, "", "the room's line took none of it");
        assert_eq!(dock, "hi", "the window's line has it all");
    });
}

/// A long message typed into a floating DM dock bubble must wrap onto
/// multiple lines (growing up to max_h = 96px) and scroll vertically to follow the caret instead
/// of being truncated on a single clipped line.
#[test]
fn dm_dock_long_message_wraps_and_scrolls_without_truncation() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
        b.frame(|_| {});
        let long_msg = "Bonjour tout le monde, voici un message assez long dans la bulle de conversation flottante pour vérifier qu'il passe bien sur plusieurs lignes sans jamais être tronqué ni coupé sur le côté droit de la fenêtre, même lorsqu'on écrit beaucoup de texte d'affilée sur Windows.";
        b.window.update(|this, window, cx| {
            let input = this.dock_writing["f0"].input.clone();
            window.focus(&input.focus_handle(cx), cx);
            input.update(cx, |state, cx| {
                gpui::EntityInputHandler::replace_text_in_range(state, None, long_msg, window, cx);
            });
        });
        b.frame(|_| {});
        b.frame(|_| {});
        b.frame(|_| {});
        let (vp_h, max_y, off_y, text_kept) = b.window.read(|this, cx| {
            let view = this.dock_writing["f0"].view.read(cx);
            let sh = &view.scroll_handle;
            (
                f32::from(sh.bounds().size.height),
                f32::from(sh.max_offset().y),
                f32::from(sh.offset().y),
                this.dock_writing["f0"].input.read(cx).as_str().to_string(),
            )
        });
        assert_eq!(text_kept, long_msg, "full message text must be preserved");
        assert!(vp_h >= 60.0 && vp_h <= 97.0, "DM dock composer should wrap and grow up to 96px, got {vp_h}");
        assert!(max_y > 10.0, "very long DM dock text should overflow vertically into scroll (max_y={max_y})");
        assert!(off_y < -5.0, "scroll offset should follow caret downward (off_y={off_y})");
    });
}

/// Regression test: 25+ messages in a minichat window must overflow and scroll vertically instead of
/// having Taffy flex-shrink every bubble to unreadable 8px slivers.
#[test]
fn dm_dock_many_messages_keep_full_height_and_scroll() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
        for i in 1..=25u64 {
            let from = if i % 2 == 0 { "me" } else { "f0" };
            dm_dock_note(&mut b, "f0", from, i);
        }
        b.frame(|_| {});
        b.frame(|_| {});
        let (vp_h, max_scroll_y) = b.window.read(|this, _| {
            let sh = &this.dm_dock_scrolls["f0"];
            (f32::from(sh.bounds().size.height), f32::from(sh.max_offset().y))
        });
        assert!(vp_h >= 240.0, "minichat lines viewport too small: {vp_h}");
        assert!(
            max_scroll_y >= 250.0,
            "25 minichat bubbles must overflow vertically instead of crushing (vp_h={vp_h}, max_scroll_y={max_scroll_y})"
        );
    });
}

/// Regression test: emoji picker opened from a minichat window inserts into that window's
/// input (not the main room composer), and wizz triggers cooldown cleanly for that DM.
#[test]
fn dm_dock_emoji_picker_targets_minichat_input_and_wizz_sets_cooldown() {
    on_big_stack(|| {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("tokio runtime");
        let _rt_guard = rt.enter();
        let mut b = dm_dock_bench();
        b.window.update(|this, _, cx| {
            if let Some(f) = this.friends.iter_mut().find(|f| f.id == "f0") {
                f.online = true;
            }
            this.dm_dock_open("f0", cx);
        });
        b.frame(|_| {});
        b.window.update(|this, window, cx| {
            this.open_picker_board_at(&dock("f0"), BoardTab::Emoji, None, cx);
            assert_eq!(this.picker_for, dock("f0"));
            // Switching tabs inside the open picker (Emoji -> Gifs -> Emoji) must preserve the minichat target.
            this.switch_picker_board_tab(BoardTab::Gifs, cx);
            assert_eq!(this.picker_for, dock("f0"));
            this.switch_picker_board_tab(BoardTab::Emoji, cx);
            assert_eq!(this.picker_for, dock("f0"));
            this.apply_picked_emoji("🔥", false, window, cx);
        });
        b.frame(|_| {});
        let (chat_txt, dock_txt, target_after) = b.window.read(|this, cx| {
            (
                this.writing.input.read(cx).as_str().to_string(),
                this.dock_writing["f0"].input.read(cx).as_str().to_string(),
                this.picker_for.clone(),
            )
        });
        assert_eq!(chat_txt, "", "main composer must stay untouched");
        assert_eq!(dock_txt, "🔥", "picked emoji must land inside minichat input");
        assert_eq!(target_after, At::Main, "the board forgets the bubble as it closes");

        // Sending a GIF from a picker opened via minichat must route to the minichat DM, never the room behind it;
        // opening the picker from the main composer while open must clear the minichat target cleanly.
        b.window.update(|this, _, cx| {
            let before_dm = this.pending_of(true, "f0").len();
            let before_room = this.pending_of(false, ROOM).len();
            this.open_picker_board_at(&dock("f0"), BoardTab::Emoji, None, cx);
            this.switch_picker_board_tab(BoardTab::Gifs, cx);
            this.send_picked_gif("https://static.klipy.com/ii/demo/test.webp");
            assert_eq!(this.pending_of(true, "f0").len(), before_dm + 1, "GIF from minichat picker must go to DM");
            assert_eq!(this.pending_of(false, ROOM).len(), before_room, "room outbox must stay untouched");
            // Re-opening via the room composer's picker button must leave the bubble even while already open.
            this.open_picker_board_at(&At::Main, BoardTab::Emoji, None, cx);
            assert_eq!(this.picker_for, At::Main, "main composer picker must reset minichat target");
        });

        b.window.update(|this, _, _| {
            this.send_wizz("f0", true);
            assert!(this.wizz_cooldown_secs("dm:f0").is_some(), "minichat wizz must set DM cooldown");
        });
    });
}

/// Pressing a DM dock bubble opens its window, never the card of the member listed behind it.
#[test]
fn dm_dock_bubble_press_does_not_reach_the_members_panel_behind() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.frame(|this| {
            this.store.members_panel = true;
            for i in 0..60 {
                let id = format!("m{i:02}");
                this.members.insert(
                    id.clone(),
                    serde_json::from_value(serde_json::json!({ "id": id, "name": id, "online": true, "player": true })).expect("a member"),
                );
            }
        });
        dm_dock_note(&mut b, "f0", "f0", 1);
        b.frame(|_| {});
        b.frame(|_| {});
        let bubble = labelled_bounds(&mut b, "Bulle de Ami 0");
        assert_eq!(bubble.len(), 1, "one bubble: {bubble:?}");
        // Sixty members fill the room's members panel down to the bottom right corner, under the bubble.
        b.window.simulate_click(bubble[0].1.center(), MouseButton::Left);
        b.frame(|_| {});
        let (open, menu) = b.window.read(|this, _| (this.dm_dock.open.clone(), this.open_menu.is_some()));
        assert_eq!(open, ["f0"], "the bubble opens its window");
        assert!(!menu, "no member card opened behind the bubble");
    });
}

/// Astra review 2: in streamer mode a message makes its bubble, never its first line on screen.
#[test]
fn dm_dock_streamer_mode_shows_no_first_line() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.frame(|this| this.store.streamer_mode = true);
        dm_dock_note(&mut b, "f0", "f0", 1);
        let (bubbles, tip) = b.window.read(|this, _| (this.dm_dock.bubbles.clone(), this.dm_dock_tip.clone()));
        assert_eq!(bubbles, ["f0"]);
        assert!(tip.is_none(), "no first line in streamer mode: {tip:?}");
    });
}

/// Astra review 3: someone blocked writing in a group we share makes no bubble and no first line.
#[test]
fn dm_dock_a_blocked_author_makes_no_bubble_in_a_group() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.frame(|this| {
            this.blocked_users = vec![serde_json::from_value(serde_json::json!({ "id": "x9", "name": "Bloqué", "online": true })).expect("a person")];
        });
        dm_dock_note(&mut b, "g:1", "x9", 1);
        let (bubbles, tip) = b.window.read(|this, _| (this.dm_dock.bubbles.clone(), this.dm_dock_tip.clone()));
        assert!(bubbles.is_empty() && tip.is_none(), "nothing from someone blocked: {bubbles:?} {tip:?}");
        dm_dock_note(&mut b, "g:1", "f1", 2);
        let bubbles = b.window.read(|this, _| this.dm_dock.bubbles.clone());
        assert_eq!(bubbles, ["g:1"], "a friend in the same group still makes it");
        // Without a photo of its own, two of its people: one alone would be that friend's bubble.
        b.frame(|this| {
            let people = serde_json::json!([{ "id": "f0", "name": "Ami 0" }, { "id": "f1", "name": "Ami 1" }]);
            this.dm_groups = vec![serde_json::from_value(serde_json::json!({ "id": "g:1", "name": "Les copains", "owner": "f1", "people": people })).expect("a group")];
        });
        let faces = |b: &Bench, id: &'static str| b.window.read(|this, _| crate::ui::dm_dock::shows_two_faces(this, id));
        assert!(faces(&b, "g:1") && !faces(&b, "f1"));
        b.frame(|this| this.dm_groups[0].icon = Some("🎲".into()));
        assert!(!faces(&b, "g:1"), "its own sign says it");
    });
}

/// Astra review 4: signed out, what comes late for the account gone makes no bubble; another account finds none.
#[test]
fn dm_dock_another_account_finds_no_bubble() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        dm_dock_note(&mut b, "f0", "f0", 1);
        b.window.update(|this, _, cx| this.dm_dock_welcome("me", cx));
        assert_eq!(b.window.read(|this, _| this.dm_dock.bubbles.clone()), ["f0"], "the same account keeps its bubbles");
        b.frame(|this| this.home_me = None);
        dm_dock_note(&mut b, "f1", "f1", 2);
        assert_eq!(b.window.read(|this, _| this.dm_dock.bubbles.clone()), ["f0"], "signed out, a late message makes no bubble");
        b.window.update(|this, _, cx| {
            this.dm_dock_welcome("other", cx);
            this.home_me = Some("other".into());
        });
        assert!(b.window.read(|this, _| this.dm_dock.bubbles.is_empty()), "another account finds none");
    });
}

/// Astra review 6: back online, an open window's lines are reloaded before anything in them is marked read.
#[test]
fn dm_dock_after_a_reconnection_reloads_before_reading() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        let (tx, mut rx) = mpsc::unbounded_channel();
        b.window.update(move |this, _, cx| {
            this.home_cmd_tx = tx;
            this.last_window_focused = false;
            this.dm_dock_open("f0", cx);
            this.on_home_notes("f0".into(), Vec::new(), false, false, None, None);
        });
        while rx.try_recv().is_ok() {}
        b.window.update(|this, _, cx| {
            this.dm_dock_welcome("me", cx);
            this.dm_dock_back_in_front();
        });
        let mut sent = Vec::new();
        while let Ok(cmd) = rx.try_recv() {
            sent.push(cmd);
        }
        assert!(sent.iter().any(|c| matches!(c, HomeCommand::OpenThread(id) if id == "f0")), "reloaded: {sent:?}");
        assert!(!sent.iter().any(|c| matches!(c, HomeCommand::MarkRead(_))), "nothing marked read unseen: {sent:?}");
    });
}

#[test]
fn dm_dock_links_and_text_selection_work_in_floating_window() {
    on_big_stack(|| {
        let mut b = open_room_sized(5, 1280., 680.);
        b.frame(|this| {
            this.home_me = Some("u-me".into());
            this.store.notify_desktop = false;
            this.friends = vec![
                serde_json::from_value::<FriendPerson>(serde_json::json!({
                    "id": "u-goulta", "name": "Goulta", "online": true
                }))
                .expect("friend"),
            ];
        });
        b.window.update(|this, _, cx| {
            let note: DirectNote = serde_json::from_value(serde_json::json!({
                "id": 901,
                "from": "u-goulta",
                "text": "check https://rooftop.gg/docs and www.example.org/test",
                "at": 1_765_000_000_000u64,
            }))
            .expect("note");
            this.on_home_note("u-goulta".into(), note, cx);
            this.dm_dock_open("u-goulta", cx);
        });
        b.frame(|_| {});
        b.frame(|_| {});

        let win_bounds = labelled_bounds(&mut b, "Conversation avec Goulta")
            .into_iter()
            .next()
            .expect("floating DM dock window")
            .1;
        // Scan inside the DM dock message area to locate the SelectableMessageText hitbox and its link.
        let mut hit_link: Option<String> = None;
        let mut text_y: Option<Pixels> = None;
        let mut hit_xs: Vec<Pixels> = Vec::new();
        let mut y = win_bounds.origin.y + px(54.);
        while y < win_bounds.bottom() - px(100.) && hit_link.is_none() {
            let mut x = win_bounds.origin.x + px(48.);
            // Between the face, whose click opens a card, and the actions shown over the line.
            while x < win_bounds.origin.x + px(210.) {
                let at = point(x, y);
                b.window.simulate_mouse_down(at, MouseButton::Left);
                let sel_snap = b.window.read(|this, _| {
                    this.msg_selection.as_ref().map(|s| (s.scope, s.anchor_msg_id, s.down_link.clone()))
                });
                // Clear before mouse_up so we never invoke OS open_external during the test.
                b.window.update(|this, _, _| this.msg_selection = None);
                b.window.simulate_mouse_up(at, MouseButton::Left);
                if let Some((scope, msg_id, link)) = sel_snap
                    && scope == MsgSelectionScope::DmDock(dm_dock_scope_id("u-goulta"))
                    && msg_id == 901
                {
                    if text_y.is_none() {
                        text_y = Some(y);
                    }
                    if text_y == Some(y) {
                        hit_xs.push(x);
                    }
                    if link.is_some() {
                        hit_link = link;
                        break;
                    }
                }
                x += px(14.);
            }
            y += px(8.);
        }
        assert_eq!(
            hit_link.as_deref(),
            Some("https://rooftop.gg/docs"),
            "clicking a URL inside a floating DM dock window must resolve the clickable link"
        );
        let ty = text_y.expect("located selectable text row in DM dock");
        let start_x = *hit_xs.first().expect("start x");
        let end_x = *hit_xs.last().expect("end x");
        let copied = drag_and_copy(&mut b, point(start_x, ty), point(end_x + px(40.), ty))
            .unwrap_or_default();
        assert!(
            !copied.is_empty() && "check https://rooftop.gg/docs and www.example.org/test".contains(&copied),
            "dragging & Ctrl+C inside floating DM dock must copy selected text, got {copied:?}"
        );
    });
}

#[test]
fn verified_official_and_team_badges_render_across_dm_dock_and_server_views() {
    on_big_stack(|| {
        let mut b = open_room_sized(5, 1280., 780.);
        let support: FriendPerson = serde_json::from_value(serde_json::json!({
            "id": "sys-rooftop-support",
            "name": "Support Rooftop",
            "online": true,
            "official": true
        }))
        .expect("support friend");
        let team_friend: FriendPerson = serde_json::from_value(serde_json::json!({
            "id": "u-ayk",
            "name": "Ayk",
            "online": true,
            "rooftopTeam": true
        }))
        .expect("team friend");
        let team_member: Member = serde_json::from_value(serde_json::json!({
            "id": "m-ayk",
            "name": "Ayk",
            "admin": false,
            "online": true,
            "rooftopTeam": true
        }))
        .expect("team member");
        assert!(support.official);
        assert!(!support.rooftop_team);
        assert!(team_friend.rooftop_team);
        assert_eq!(team_member.rooftop_team, Some(true));

        // 1. Official Support Rooftop DM view + floating DM dock window (dark + light themes).
        b.frame(|this| {
            this.home_me = Some("u-me".into());
            this.friends = vec![support.clone(), team_friend.clone()];
            this.dm_notes.insert(
                "sys-rooftop-support".into(),
                vec![serde_json::from_value(serde_json::json!({
                    "id": 1,
                    "from": "sys-rooftop-support",
                    "text": "c est fixe dans le build 2482",
                    "at": 1_765_000_000_000u64,
                }))
                .expect("support note")],
            );
            this.dm_notes.insert(
                "u-ayk".into(),
                vec![serde_json::from_value(serde_json::json!({
                    "id": 2,
                    "from": "u-ayk",
                    "text": "salut",
                    "at": 1_765_000_000_000u64,
                }))
                .expect("team note")],
            );
            this.active_view = ActiveView::Dm { with: "sys-rooftop-support".into() };
        });
        b.window.update(|this, _, cx| {
            this.dm_dock_open("u-ayk", cx);
        });
        b.frame(|_| {});
        assert!(
            !labelled_bounds(
                &mut b,
                "Compte officiel Rooftop vérifié · L'équipe ne te demandera jamais ton code de connexion ni ton mot de passe.",
            )
            .is_empty(),
            "Support Rooftop DM must render the verified anti-scam trust banner"
        );
        assert!(
            !labelled_bounds(&mut b, "Compte officiel Rooftop vérifié").is_empty(),
            "Support Rooftop DM must render the verified Official badge"
        );
        assert!(
            !labelled_bounds(&mut b, "Membre vérifié de l'équipe Rooftop").is_empty(),
            "Rooftop Team friend must render the verified Team Rooftop badge in sidebar/dock"
        );
        b.frame(|this| {
            this.store.theme = crate::theme::ThemeChoice::Paper;
        });
        b.window.update(|this, _, cx| this.dm_dock_close("u-ayk", cx));
        b.frame(|this| {
            this.store.theme = crate::theme::ThemeChoice::Obsidian;
            *this.place_url.lock() = "https://hub.rooftop.gg".into();
            this.me = Some("m-me".into());
            this.members.insert("m-ayk".into(), team_member.clone());
            this.channels = vec![serde_json::from_value(serde_json::json!({
                "id": "c-gen",
                "name": "général",
                "kind": "text",
                "position": 0
            }))
            .expect("channel")];
            this.messages.insert(
                "c-gen".into(),
                vec![serde_json::from_value(serde_json::json!({
                    "id": 10,
                    "channel": "c-gen",
                    "author": "m-ayk",
                    "name": "Ayk",
                    "text": "officiel verifie",
                    "at": 1_765_000_000_000u64,
                }))
                .expect("room msg")],
            );
            this.store.members_panel = true;
            this.active_view = ActiveView::Room {
                channel_id: "c-gen".into(),
                read_only: true,
            };
        });
        b.frame(|_| {});
        assert!(
            !labelled_bounds(&mut b, "Membre vérifié de l'équipe Rooftop").is_empty(),
            "Trusted Rooftop server must render verified Team Rooftop badges in chat and members panel"
        );
        // An untrusted third-party self-hosted server MUST NOT be allowed to forge Team Rooftop badges.
        b.frame(|this| {
            *this.place_url.lock() = "https://evil-selfhost.example".into();
            this.friends.clear();
        });
        b.frame(|_| {});
        assert!(
            labelled_bounds(&mut b, "Membre vérifié de l'équipe Rooftop").is_empty(),
            "Untrusted third-party servers must never render forged Team Rooftop badges"
        );
    });
}

#[test]
fn dm_dock_shows_image_only_and_captioned_photos_but_hides_spoilers() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        let pic = crate::video::bgra_to_render_image(640, 360, vec![0x66; 640 * 360 * 4]).expect("picture");
        b.window.update(|this, _, cx| {
            for (id, name, text, spoiler) in [(71, "photo", "", false), (72, "captioned", "Salut", false), (73, "hidden", "", true)] {
                let url = this.attachment_file_url(true, name);
                this.images.cache_remote(url, pic.clone());
                let note: DirectNote = serde_json::from_value(serde_json::json!({
                    "id": id, "from": "f0", "text": text, "at": 1_765_000_000_000u64 + id,
                    "files": [{"id": name, "type": "image/png", "width": 640, "height": 360, "spoiler": spoiler}]
                })).expect("image message");
                this.on_home_note("f0".into(), note, cx);
            }
            this.dm_dock_open("f0", cx);
        });
        b.frame(|_| {});
        for name in ["photo", "captioned"] {
            let photos = labelled_bounds(&mut b, &format!("Chat image {name}"));
            assert_eq!(photos.len(), 1, "{name} should appear once in the dock");
            assert!(photos[0].1.size.width > px(0.) && photos[0].1.size.width <= px(272.));
        }
        assert!(labelled_bounds(&mut b, "Chat image hidden").is_empty());
    });
}

#[test]
fn dm_dock_stays_pinned_to_bottom_after_sending_reply() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.window.update(|this, _, cx| {
            this.home_me = Some("me".into());
            this.dm_dock_open("f0", cx);
            for i in 1..=25u64 {
                let note: DirectNote = serde_json::from_value(serde_json::json!({
                    "id": i,
                    "from": "f0",
                    "text": format!("Message historique {i} avec du texte pour dépasser la hauteur de la fenêtre"),
                    "at": 1_765_000_000_000u64 + i * 60_000,
                }))
                .expect("note");
                this.on_home_note("f0".into(), note, cx);
            }
        });
        b.frame(|_| {});
        b.frame(|_| {});
        b.frame(|_| {});
        // Reply in the floating DM dock: new outgoing note arrives and grows max_offset.
        b.window.update(|this, _, cx| {
            let reply: DirectNote = serde_json::from_value(serde_json::json!({
                "id": 26,
                "from": "me",
                "text": "Ma nouvelle réponse tout en bas de la fenêtre flottante !",
                "at": 1_765_000_000_000u64 + 26 * 60_000,
            }))
            .expect("reply note");
            this.on_home_note("f0".into(), reply, cx);
        });
        b.frame(|_| {});
        b.frame(|_| {});
        b.frame(|_| {});
        let (max_y, scroll_top, pinned) = b.window.read(|this, _| {
            let sh = &this.dm_dock_scrolls["f0"];
            (
                f32::from(sh.max_offset().y),
                -f32::from(sh.offset().y),
                this.dm_dock_pinned.contains("f0"),
            )
        });
        assert!(pinned, "floating DM dock must remain pinned to bottom after replying");
        assert!(max_y > 100.0, "expected overflowing DM dock content, got max_y={max_y}");
        assert!(
            (max_y - scroll_top).abs() <= 2.0,
            "floating DM dock should be scrolled all the way to the bottom (max_y={max_y}, scroll_top={scroll_top})"
        );
    });
}

/// Floating mini-chat uses the exact same rich-text / chat-line renderer as the main
/// DM view (custom persona fonts/styles/frames, Markdown, replies, reactions), staying cleanly inside its 340 px window and copying formatted text.
#[test]
fn dm_dock_unifies_rich_text_persona_styles_reactions_and_replies_with_main_chat() {
    on_big_stack(|| {
        let mut b = open_room_sized(0, 1280., 720.);
        b.frame(|this| {
            this.home_me = Some("u-me".into());
            this.store.notify_desktop = false;
            this.store.chat_style_view = crate::profiles::ChatStyleView::Full;
            this.friends = vec![
                serde_json::from_value::<FriendPerson>(serde_json::json!({
                    "id": "u-alice", "name": "Alice", "online": true
                }))
                .expect("friend"),
            ];
        });
        b.window.update(|this, _, cx| {
            let note1: DirectNote = serde_json::from_value(serde_json::json!({
                "id": 2001,
                "from": "u-alice",
                "text": "**Salut** _monde_ avec style perso",
                "at": 1_765_000_000_000u64,
                "persona": {
                    "name": "Alice",
                    "color": "#FF6B6B",
                    "style": { "font": "chronicle", "frame": "stars" }
                },
                "reactions": [{ "emoji": "🔥", "by": ["u-me"] }]
            }))
            .expect("styled markdown note");
            let note2: DirectNote = serde_json::from_value(serde_json::json!({
                "id": 2002,
                "from": "u-me",
                "text": "Réponse en mini-chat",
                "at": 1_765_000_060_000u64,
                "reply": { "id": 2001, "author": "u-alice", "name": "Alice", "text": "**Salut** _monde_" }
            }))
            .expect("reply note");
            this.on_home_note("u-alice".into(), note1, cx);
            this.on_home_note("u-alice".into(), note2, cx);
            this.dm_dock_open("u-alice", cx);
        });
        b.frame(|_| {});
        b.frame(|_| {});

        let win_bounds = labelled_bounds(&mut b, "Conversation avec Alice")
            .into_iter()
            .next()
            .expect("floating DM dock window")
            .1;
        // Both bubbles must render inside the floating window via the unified DM bubble renderer.
        for mid in [2001u64, 2002u64] {
            let bubbles = labelled_bounds(&mut b, &format!("DM bubble {mid}"));
            assert_eq!(bubbles.len(), 1, "expected unified DM bubble for {mid}: {bubbles:?}");
            assert!(
                inside(bubbles[0].1, win_bounds),
                "bubble {mid} must stay inside 340 px mini-chat window: {:?} vs {:?}",
                bubbles[0].1,
                win_bounds
            );
        }
        // Multi-message / selectable display text in DmDock strips Markdown formatting just like MainChat.
        let ordered = b.window.read(|this, _| {
            this.ordered_selectable_msgs(MsgSelectionScope::DmDock(dm_dock_scope_id("u-alice")))
        });
        assert_eq!(ordered.len(), 2);
        assert_eq!(ordered[0].1, "Salut monde avec style perso");
        assert_eq!(ordered[1].1, "Réponse en mini-chat");
    });
}

/// Regression: clicking the update notification's "Redémarrer" or dismiss buttons
/// (or right-clicking a toast) must occlude underlying UI and never leak clicks through to
/// the parent toast card (`WhatsNew`) or to the composer / messages behind the toast.
#[test]
fn toast_clicks_never_pass_through_to_underlying_ui_or_parent_card() {
    on_big_stack(|| {
        let mut b = open_room_sized(25, 1100., 760.);
        b.window.update(|this, window, cx| {
            // Writable room + active voice so clicking "Redémarrer" arms the confirmation step
            // instead of spawning an OS update installer, and the composer sits directly behind
            // the bottom-right toast stack.
            this.active_view = ActiveView::Room {
                channel_id: ROOM.into(),
                read_only: false,
            };
            this.active_voice_channel = Some(ROOM.into());
            this.update_toast = Some((
                "0.1.3699".into(),
                Instant::now() + Duration::from_secs(60),
            ));
            window.blur(cx);
            cx.notify();
        });
        b.frame(|_| {});
        b.frame(|_| {});

        let restart_btns = labelled_bounds(&mut b, "Redémarrer");
        assert_eq!(
            restart_btns.len(),
            1,
            "expected update toast Restart button: {restart_btns:?}"
        );
        let restart_pt = restart_btns[0].1.center();

        // 1. Clicking "Redémarrer" must trigger press_install_update without opening What's New
        //    or focusing/clicking the underlying composer or messages.
        b.window.simulate_click(restart_pt, MouseButton::Left);
        b.frame(|_| {});
        let (sure_active, modal, menu_open, sel, chat_focused) = b.window.update(|this, window, cx| {
            (
                this.is_update_sure_active(),
                this.active_modal.clone(),
                this.open_menu.is_some(),
                this.msg_selection.is_some(),
                this.writing.input.focus_handle(cx).is_focused(window),
            )
        });
        assert!(sure_active, "clicking Redémarrer must arm update confirmation");
        assert!(
            modal.is_none(),
            "clicking Redémarrer must never bubble to parent toast card (got modal {modal:?})"
        );
        assert!(!menu_open, "toast click must not open underlying context menu");
        assert!(!sel, "toast click must not start underlying message selection");
        assert!(!chat_focused, "toast click must not focus underlying chat composer");

        // 2. Right-clicking on the toast must never open a message context menu behind it.
        b.window.simulate_click(restart_pt, MouseButton::Right);
        b.frame(|_| {});
        assert!(
            b.window.read(|this, _| this.open_menu.is_none()),
            "right-click on toast must never pass through to underlying rows"
        );

        // 3. Clicking the dismiss button closes the toast cleanly without opening What's New.
        let dismiss_btns = labelled_bounds(&mut b, "Fermer la notification");
        assert_eq!(
            dismiss_btns.len(),
            1,
            "expected toast close button: {dismiss_btns:?}"
        );
        b.window
            .simulate_click(dismiss_btns[0].1.center(), MouseButton::Left);
        b.frame(|_| {});
        let (toast_left, modal_after, chat_focused_after) = b.window.update(|this, window, cx| {
            (
                this.update_toast.is_some(),
                this.active_modal.clone(),
                this.writing.input.focus_handle(cx).is_focused(window),
            )
        });
        assert!(!toast_left, "clicking close must dismiss update toast");
        assert!(
            modal_after.is_none(),
            "clicking close must never trigger parent card What's New: {modal_after:?}"
        );
        assert!(
            !chat_focused_after,
            "clicking close must not leak through to underlying composer"
        );
    });
}

pub(super) fn picked(id: u64) -> StagedAttachment {
    StagedAttachment {
        id,
        name: format!("photo {id}.png"),
        mime: "image/png",
        bytes: Arc::new(vec![1, 2, 3]),
        disk_path: None,
        size: 3,
        is_image: true,
        is_video: false,
        thumb: None,
        width: 40,
        height: 30,
        duration_sec: None,
        spoiler: false,
        alt: None,
        hd: false,
        orig_bytes: None,
        orig_name: None,
        orig_mime: None,
        orig_size: 3,
    }
}

/// The files waiting on screen and in the bubbles of f0 and f1.
fn waiting(b: &Bench) -> [usize; 3] {
    b.window.read(|this, _| [At::Main, dock("f0"), dock("f1")].map(|at| this.writing_at(&at).map_or(0, |wr| wr.staged_files.len())))
}

fn type_at(b: &mut Bench, at: At, text: &str) {
    b.window.update(|this, _, cx| this.writing_at(&at).expect("written there").set_field(text, cx));
}

pub(super) fn words_at(b: &Bench, at: At) -> Option<String> {
    b.window.read(|this, cx| this.writing_at(&at).map(|wr| wr.input.read(cx).as_str().to_string()))
}

/// Two bubbles over a room: words, reply and files of each stay its own, and leave for its own friend.
#[test]
fn two_bubbles_and_the_room_never_mix_what_is_written() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        let _rt = b._rt.handle().clone();
        let _rt_guard = _rt.enter();
        b.window.update(|this, _, cx| {
            this.dm_dock_open("f0", cx);
            this.dm_dock_open("f1", cx);
            this.stage_file(&dock("f0"), picked(1));
            this.start_reply(&dock("f1"), (9, "Ami 1".into(), "on joue ?".into()), None);
        });
        type_at(&mut b, At::Main, "pour le salon");
        type_at(&mut b, dock("f0"), "pour f0");
        type_at(&mut b, dock("f1"), "pour f1");
        b.frame(|_| {});
        assert_eq!(waiting(&b), [0, 1, 0]);
        b.window.read(|this, _| {
            assert!(this.writing.reply_to.is_none() && this.dock_writing["f0"].reply_to.is_none());
            assert_eq!(this.dock_writing["f1"].reply_to.as_ref().map(|r| r.0), Some(9));
        });
        b.window.update(|this, _, cx| this.send_chat(&dock("f1"), cx));
        let to = |b: &Bench, id: &str| b.window.read(|this, _| this.pending_of(true, id));
        let sent = to(&b, "f1");
        assert_eq!(sent.len(), 1);
        assert!(sent[0].files.is_empty(), "f0's file stays with f0");
        assert!(to(&b, "f0").is_empty());
        assert_eq!(waiting(&b), [0, 1, 0]);
        b.window.update(|this, _, cx| this.send_chat(&dock("f0"), cx));
        let sent = to(&b, "f0");
        assert_eq!((sent.len(), sent[0].files.len()), (1, 1), "words and file leave together for f0");
        assert_eq!(to(&b, "f1").len(), 1);
        assert_eq!(b.window.read(|this, _| this.pending_of(false, ROOM).len()), 0, "nothing in the room");
        assert_eq!(waiting(&b), [0, 0, 0]);
        assert_eq!(words_at(&b, At::Main).as_deref(), Some("pour le salon"));
        assert_eq!(words_at(&b, dock("f0")).as_deref(), Some(""));
    });
}

/// Risk no 1: a file read from the disk, or picked in the system's window, ends where it was asked, whatever is on
/// screen by then; with that conversation gone, nowhere.
#[test]
fn a_file_that_comes_late_goes_to_the_bubble_it_was_picked_in_or_nowhere() {
    on_big_stack(|| {
        let picture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/icon.png");
        let mut b = dm_dock_bench();
        let _rt = b._rt.handle().clone();
        let _rt_guard = _rt.enter();
        b.window.update(|this, _, cx| {
            this.dm_dock_open("f0", cx);
            this.dm_dock_open("f1", cx);
            this.stage_paths_for_chat(&dock("f0"), vec![picture.clone()], cx);
            // Meanwhile one folds it, and reads somebody else in Messages.
            this.dm_dock_reduce("f0", cx);
            this.open_dm("f2");
        });
        b.frame(|_| {});
        assert!(b.settle(|this| this.dock_writing["f0"].staged_files.len() == 1), "in f0, folded: {:?}", waiting(&b));
        assert_eq!(waiting(&b), [0, 1, 0]);

        // Its conversation grew into Messages before the file came: it is there.
        b.window.update(|this, _, cx| {
            this.stage_paths_for_chat(&dock("f1"), vec![picture.clone()], cx);
            this.dm_dock_grow("f1", cx);
        });
        assert!(b.settle(|this| this.writing.staged_files.len() == 1), "{:?}", waiting(&b));
        assert_eq!(b.window.read(|this, _| this.thread_key_at(&At::Main)).as_deref(), Some("dm:f1"));

        // Its bubble closed: nobody gets it.
        b.window.update(|this, _, cx| {
            this.stage_paths_for_chat(&dock("f0"), vec![picture], cx);
            this.dm_dock_close("f0", cx);
        });
        assert!(b.settle(|this| this.files_adding.is_empty()));
        b.frame(|_| {});
        assert_eq!(waiting(&b), [1, 0, 0], "only the one of f1");
    });
}

/// Files dropped on a bubble's window are for it, even over a room one may write in; beside it, for the room.
#[test]
fn files_dropped_on_a_bubble_are_for_it() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.window.update(|this, _, cx| {
            this.dm_dock_open("f0", cx);
            this.dm_dock_open("f1", cx);
        });
        b.frame(|_| {});
        b.frame(|_| {});
        for (id, name) in [("f0", "Conversation avec Ami 0"), ("f1", "Conversation avec Ami 1")] {
            let win = labelled_bounds(&mut b, name)[0].1;
            assert_eq!(b.window.read(|this, _| this.at_under(win.center())), dock(id));
        }
        assert_eq!(b.window.read(|this, _| this.at_under(point(px(300.), px(300.)))), At::Main);
        b.window.update(|this, _, cx| this.dm_dock_reduce("f0", cx));
        b.frame(|_| {});
        let win = labelled_bounds(&mut b, "Conversation avec Ami 1")[0].1;
        let left_of_it = point(win.origin.x - px(40.), win.center().y);
        assert_eq!(b.window.read(|this, _| this.at_under(left_of_it)), At::Main, "folded, it takes nothing any more");
    });
}

/// Reply and edit are in the bubble, on the lines themselves; Escape lets them go one at a time.
#[test]
fn a_line_is_answered_and_changed_in_the_bubble() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b._app.update(|cx| cx.bind_keys([
            gpui::KeyBinding::new("enter", SubmitInput, Some(DEFAULT_INPUT_CONTEXT)),
            gpui::KeyBinding::new("escape", ClosePop, None),
        ]));
        let (tx, mut rx) = mpsc::unbounded_channel();
        b.window.update(|this, _, cx| {
            this.home_cmd_tx = tx;
            this.dm_dock_open("f0", cx);
        });
        dm_dock_note(&mut b, "f0", "f0", 1);
        dm_dock_note(&mut b, "f0", "me", 2);
        b.frame(|_| {});
        b.frame(|_| {});
        let press = |b: &mut Bench, line: u64, label: &str| {
            let win = labelled_bounds(b, "Conversation avec Ami 0")[0].1;
            let bubble = labelled_bounds(b, &format!("DM bubble {line}"))[0].1;
            b.window.simulate_mouse_move(bubble.center());
            b.frame(|_| {});
            b.frame(|_| {});
            let at = labelled_bounds(b, label).into_iter().find(|(_, r)| inside(*r, win)).unwrap_or_else(|| panic!("no {label} on line {line}"));
            b.window.simulate_click(at.1.center(), MouseButton::Left);
            b.frame(|_| {});
        };
        press(&mut b, 1, "Répondre");
        b.window.update(|this, window, cx| {
            assert_eq!(this.dock_writing["f0"].reply_to.as_ref().map(|r| r.0), Some(1));
            assert!(this.writing.reply_to.is_none());
            assert_eq!(this.focused_at(window, cx), Some(dock("f0")), "ready to type");
        });
        b.window.simulate_keystrokes("o u i");
        b.window.simulate_keystrokes("enter");
        assert_eq!(words_at(&b, dock("f0")).as_deref(), Some(""));
        let sent = b.window.read(|this, _| this.pending_of(true, "f0"));
        assert_eq!(sent.len(), 1, "Enter sends");
        assert_eq!(sent[0].text, "oui");
        assert_eq!(sent[0].reply, Some(1));
        b.window.read(|this, _| assert!(this.dock_writing["f0"].reply_to.is_none()));

        press(&mut b, 2, "Modifier");
        b.window.update(|this, _, cx| {
            this.home_live = true;
            let wr = &this.dock_writing["f0"];
            assert_eq!(wr.editing.as_ref().map(|e| e.id), Some(2));
            assert!(this.writing.editing.is_none());
            wr.edit_input.update(cx, |s, cx| s.emplace("on y va", cx));
        });
        b.frame(|_| {});
        while rx.try_recv().is_ok() {}
        b.window.simulate_keystrokes("enter");
        let mut said = Vec::new();
        while let Ok(cmd) = rx.try_recv() {
            said.push(format!("{cmd:?}"));
        }
        assert!(said.iter().any(|c| c.contains("on y va") && c.contains("f0")), "saved: {said:?}");
        b.window.read(|this, _| assert!(this.dock_writing["f0"].editing.is_none()));

        b.window.update(|this, _, _| {
            this.start_reply(&dock("f0"), (1, "Ami 0".into(), "on joue ?".into()), None);
            this.stage_file(&dock("f0"), picked(3));
        });
        b.frame(|_| {});
        for left in [(false, 1), (false, 0)] {
            b.window.simulate_keystrokes("escape");
            b.frame(|_| {});
            let now = b.window.read(|this, _| (this.dock_writing["f0"].reply_to.is_some(), this.dock_writing["f0"].staged_files.len()));
            assert_eq!(now, left);
        }
        assert_eq!(b.window.read(|this, _| this.dm_dock.open.clone()), ["f0"], "still open");
    });
}

/// Folded and opened again, or grown into Messages, nothing of what was being written is lost.
#[test]
fn folding_and_growing_keep_what_is_written() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        dm_dock_note(&mut b, "f0", "me", 2);
        b.window.update(|this, _, cx| {
            this.dm_dock_open("f0", cx);
            this.start_reply(&dock("f0"), (2, "me".into(), "on joue ?".into()), None);
            this.stage_file(&dock("f0"), picked(1));
        });
        type_at(&mut b, At::Main, "au salon");
        type_at(&mut b, dock("f0"), "à moitié");
        b.window.update(|this, _, cx| this.dm_dock_reduce("f0", cx));
        b.frame(|_| {});
        assert_eq!(b.window.read(|this, cx| this.drafts_now(cx).get("dm:f0").cloned()).as_deref(), Some("à moitié"), "kept if the app closes");
        b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
        b.frame(|_| {});
        assert_eq!(words_at(&b, dock("f0")).as_deref(), Some("à moitié"));
        assert_eq!(waiting(&b), [0, 1, 0]);

        b.window.update(|this, _, cx| {
            this.start_msg_edit(&dock("f0"), true, "f0".into(), 2, "on joue ?", cx);
            this.dock_writing["f0"].edit_input.update(cx, |s, cx| s.emplace("on joue !", cx));
            this.dm_dock_grow("f0", cx);
        });
        b.frame(|_| {});
        b.window.read(|this, cx| {
            assert_eq!(this.active_view, ActiveView::Dm { with: "f0".into() });
            assert!(this.dock_writing.is_empty() && this.dm_dock.bubbles.is_empty());
            assert_eq!(this.writing.input.read(cx).as_str(), "à moitié");
            assert_eq!(this.writing.reply_to.as_ref().map(|r| r.0), Some(2));
            assert_eq!(this.writing.editing.as_ref().map(|e| e.id), Some(2));
            assert_eq!(this.writing.edit_input.read(cx).as_str(), "on joue !");
        });
        assert_eq!(waiting(&b), [1, 0, 0]);
        // Back in the room, its own words; the conversation keeps its own.
        b.frame(|this| this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: false });
        b.frame(|_| {});
        assert_eq!(words_at(&b, At::Main).as_deref(), Some("au salon"));
        assert_eq!(waiting(&b), [0, 0, 0], "a file never follows into the room");
    });
}

/// Signed out, or another account in: no word, reply nor file of the last one, on screen, in a bubble or as a draft.
#[test]
fn nothing_written_in_a_bubble_stays_for_another_account() {
    on_big_stack(|| {
        for by_welcome in [false, true] {
            let mut b = dm_dock_bench();
            b.window.update(|this, _, cx| {
                this.dm_dock_open("f0", cx);
                this.dm_dock_open("f1", cx);
                this.stage_file(&dock("f0"), picked(1));
                this.start_reply(&dock("f1"), (9, "Ami 1".into(), "on joue ?".into()), None);
            });
            type_at(&mut b, dock("f0"), "secret");
            type_at(&mut b, dock("f1"), "secret aussi");
            b.window.update(|this, _, cx| {
                this.dm_dock_reduce("f0", cx);
                this.dm_dock_close("f1", cx);
                if by_welcome {
                    this.dm_dock_welcome("other", cx);
                } else {
                    this.forget_unsent(cx);
                }
                assert!(this.dock_writing.is_empty() && this.dm_dock.bubbles.is_empty());
                assert_eq!(this.picker_for, At::Main);
                if !by_welcome {
                    assert!(!this.drafts_now(cx).keys().any(|key| key.starts_with("dm:")), "{:?}", this.drafts_now(cx));
                    assert!(!this.reply_drafts.keys().any(|key| key.starts_with("dm:")));
                }
            });
            assert_eq!(waiting(&b), [0, 0, 0]);
        }
    });
}

/// A translation asked in a bubble comes back in it, not in the room nor in the other bubble.
#[test]
fn a_translation_comes_back_to_the_bubble_it_was_asked_in() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.window.update(|this, _, cx| {
            this.dm_dock_open("f0", cx);
            this.dm_dock_open("f1", cx);
        });
        for at in [At::Main, dock("f0"), dock("f1")] {
            type_at(&mut b, at, "bonjour");
        }
        let reply = |text: &str| Ok(crate::account::TranslateReply { text: text.into(), same_language: false });
        b.window.update(|this, window, cx| {
            this.dock_writing.get_mut("f0").unwrap().translating = Some(41);
            this.dock_writing.get_mut("f1").unwrap().translating = Some(42);
            let _ = this.async_tx.send(AsyncResult::DraftTranslated { seq: 41, scope: "dm:f0".into(), source_text: "bonjour".into(), res: reply("hello") });
            this.drain_async_results(window, cx);
        });
        assert_eq!(words_at(&b, dock("f0")).as_deref(), Some("hello"));
        assert_eq!(words_at(&b, dock("f1")).as_deref(), Some("bonjour"));
        assert_eq!(words_at(&b, At::Main).as_deref(), Some("bonjour"));
        b.window.update(|this, window, cx| {
            this.dm_dock_close("f1", cx);
            let _ = this.async_tx.send(AsyncResult::DraftTranslated { seq: 42, scope: "dm:f1".into(), source_text: "bonjour".into(), res: reply("hello") });
            this.drain_async_results(window, cx);
        });
        assert_eq!(words_at(&b, At::Main).as_deref(), Some("bonjour"), "its bubble closed, it goes nowhere");
    });
}

/// A click on a picture in a bubble opens it large, a flat strip like a tall one, and the viewer has the keyboard: left
/// in the bubble's field, its keys (arrows, zoom) were written there instead.
#[test]
fn a_picture_in_a_bubble_opens_large_on_a_click() {
    on_big_stack(|| {
        for (width, height) in [(640, 360), (900, 90), (200, 900)] {
            for from in ["f0", "me"] {
                let mut b = dm_dock_bench();
                let pic = crate::video::bgra_to_render_image(width, height, vec![0x66; (width * height * 4) as usize]).expect("picture");
                b.window.update(|this, _, cx| {
                    this.images.cache_remote(this.attachment_file_url(true, "photo"), pic);
                    this.last_window_focused = true;
                    let note: DirectNote = serde_json::from_value(serde_json::json!({
                        "id": 71, "from": from, "text": "", "at": 1_765_000_000_000u64,
                        "files": [{"id": "photo", "type": "image/png", "width": width, "height": height}]
                    })).expect("image message");
                    this.on_home_note("f0".into(), note, cx);
                    this.dm_dock_open("f0", cx);
                });
                b.frame(|_| {});
                b.frame(|_| {});
                b.window.update(|this, window, cx| this.focus_chat_input(&dock("f0"), window, cx));
                let photo = labelled_bounds(&mut b, "Chat image photo")[0].1;
                b.window.simulate_mouse_move(photo.center());
                b.frame(|_| {});
                b.frame(|_| {});
                b.window.simulate_click(photo.center(), MouseButton::Left);
                b.frame(|_| {});
                assert!(b.window.read(|this, _| this.viewer_open()), "{width}x{height} from {from}: {photo:?}");
                assert_eq!(b.window.update(|this, window, cx| this.focused_at(window, cx)), None, "the field let the keyboard go");
                b.window.simulate_keystrokes("a");
                assert_eq!(words_at(&b, dock("f0")).as_deref(), Some(""));
            }
        }
    });
}

/// Scrolled up to its first line, a window draws older ones without what is read moving.
#[test]
fn a_bubble_scrolled_up_shows_older_lines_in_place() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
        for i in 1..=150u64 {
            dm_dock_note(&mut b, "f0", "f0", i);
        }
        b.frame(|_| {});
        b.frame(|_| {});
        let below = |b: &Bench| b.window.read(|this, _| {
            let s = &this.dm_dock_scrolls["f0"];
            f32::from(s.max_offset().y + s.offset().y)
        });
        assert_eq!(b.window.read(|this, _| this.dm_dock_drawn("f0").len()), 60);
        b.window.update(|this, _, _| {
            this.dm_dock_pinned.remove("f0");
            let s = &this.dm_dock_scrolls["f0"];
            s.set_offset(point(px(0.), px(-10.)));
        });
        let before = below(&b);
        for _ in 0..4 {
            b.frame(|_| {});
        }
        assert_eq!(b.window.read(|this, _| this.dm_dock_drawn("f0").len()), 120, "one step at a time");
        assert!((below(&b) - before).abs() < 2., "{before} from the bottom, then {}", below(&b));
    });
}

fn bind_paste_and_escape(b: &mut Bench) {
    b._app.update(|cx| cx.bind_keys([
        gpui::KeyBinding::new("ctrl-v", PasteContent, None),
        gpui::KeyBinding::new("escape", ClosePop, None),
    ]));
}

/// Folded with its button while one was typing in it, a bubble lets the keyboard go: what is typed and pasted next is
/// in the room on screen, not lost.
#[test]
fn folding_a_bubble_gives_the_keyboard_back() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        bind_paste_and_escape(&mut b);
        b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
        b.frame(|_| {});
        b.frame(|_| {});
        b.window.update(|this, window, cx| this.focus_chat_input(&dock("f0"), window, cx));
        b.frame(|_| {});
        b.window.simulate_keystrokes("h i");
        let win = labelled_bounds(&mut b, "Conversation avec Ami 0")[0].1;
        let fold = labelled_bounds(&mut b, "Réduire").into_iter().find(|(_, r)| inside(*r, win)).expect("fold").1;
        b.window.simulate_click(fold.center(), MouseButton::Left);
        b.window.update(|this, window, cx| {
            assert!(this.dm_dock.open.is_empty(), "folded");
            assert_eq!(this.focused_at(window, cx), None);
            assert!(!this.is_any_text_input_focused(window, cx));
        });
        b.frame(|_| {});
        b.window.simulate_keystrokes("a b c");
        b.frame(|_| {});
        b.window.update(|_, _, cx| cx.write_to_clipboard(gpui::ClipboardItem::new_string("COLLE".into())));
        b.window.simulate_keystrokes("ctrl-v");
        b.frame(|_| {});
        assert_eq!(words_at(&b, At::Main).as_deref(), Some("abcCOLLE"));
        assert_eq!(words_at(&b, dock("f0")).as_deref(), Some("hi"));
    });
}

/// A bubble gone before it took the keyboard does not take it later.
#[test]
fn a_bubble_closed_before_it_had_the_keyboard_does_not_take_it_later() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.window.update(|this, _, cx| {
            this.dm_dock_open("f0", cx);
            this.start_reply(&dock("f0"), (9, "x".into(), "y".into()), None);
            this.dm_dock_close("f0", cx);
        });
        b.frame(|_| {});
        b.window.update(|this, window, cx| this.focus_chat_input(&At::Main, window, cx));
        b.window.simulate_keystrokes("b o n");
        assert_eq!(words_at(&b, At::Main).as_deref(), Some("bon"));
        assert_eq!(b.window.read(|this, _| this.auto_focus_chat.clone()), None, "nothing waits to take it");
    });
}

fn icon_png() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/icon.png")
}

/// A file read while one types elsewhere never takes the keyboard in the middle of a word, for a bubble open or folded.
#[test]
fn a_file_read_late_leaves_the_keyboard_where_one_types() {
    on_big_stack(|| {
        for folded in [false, true] {
            let mut b = dm_dock_bench();
            let _rt = b._rt.handle().clone();
            let _rt_guard = _rt.enter();
            b.window.update(|this, _, cx| {
                this.dm_dock_open("f0", cx);
                this.stage_paths_for_chat(&dock("f0"), vec![icon_png()], cx);
                if folded {
                    this.dm_dock_reduce("f0", cx);
                }
            });
            b.frame(|_| {});
            b.window.update(|this, window, cx| this.focus_chat_input(&At::Main, window, cx));
            b.frame(|_| {});
            b.window.simulate_keystrokes("b o n");
            assert!(b.settle(|this| this.dock_writing["f0"].staged_files.len() == 1));
            b.frame(|_| {});
            b.window.simulate_keystrokes("j o u r");
            assert_eq!(words_at(&b, At::Main).as_deref(), Some("bonjour"), "folded: {folded}");
            assert_eq!(words_at(&b, dock("f0")).as_deref(), Some(""));
        }
    });
}

/// With nobody typing, the file read brings the keyboard to its field, never to that of a folded bubble.
#[test]
fn a_file_read_brings_the_keyboard_when_nobody_types() {
    on_big_stack(|| {
        for folded in [false, true] {
            let mut b = dm_dock_bench();
            let _rt = b._rt.handle().clone();
            let _rt_guard = _rt.enter();
            b.window.update(|this, _, cx| {
                this.dm_dock_open("f0", cx);
                this.stage_paths_for_chat(&dock("f0"), vec![icon_png()], cx);
                if folded {
                    this.dm_dock_reduce("f0", cx);
                }
            });
            b.frame(|_| {});
            b.window.update(|this, window, cx| {
                this.auto_focus_chat = None;
                window.focus(&this.root_focus, cx);
            });
            assert!(b.settle(|this| this.dock_writing["f0"].staged_files.len() == 1));
            b.frame(|_| {});
            let at = b.window.update(|this, window, cx| this.focused_at(window, cx));
            assert_eq!(at, (!folded).then(|| dock("f0")));
        }
    });
}

/// The board opened from the call has its sounds alone, and nothing of the bubble of the GIF before.
#[test]
fn the_board_opened_from_the_call_forgets_the_bubble_of_the_last_gif() {
    on_big_stack(|| {
        // The board of the bubble closed by a GIF sent, or left without a word by whatever took its place.
        for sent in [true, false] {
            let mut b = dm_dock_bench();
            let _rt = b._rt.handle().clone();
            let _rt_guard = _rt.enter();
            b.window.update(|this, _, cx| {
                this.dm_dock_open("f0", cx);
                this.open_picker_board_at(&dock("f0"), BoardTab::Gifs, None, cx);
                if sent {
                    this.pick_gif("https://a/1.gif", cx);
                    assert_eq!(this.picker_for, At::Main);
                    assert!(this.active_modal.is_none());
                } else {
                    this.active_modal = None;
                }
                this.open_soundbox_from_voice(cx);
                assert!(this.soundbox_opened_from_voice);
                this.switch_picker_board_tab(BoardTab::Gifs, cx);
                assert!(matches!(this.active_modal, Some(ModalKind::PickerBoard(BoardTab::Soundbox))));
            });
            b.frame(|_| {});
            assert!(labelled_bounds(&mut b, "GIF").iter().all(|(name, _)| name != "GIF"), "no other tab");
            let gifs = b.window.read(|this, _| (this.picker_for.clone(), this.pending_of(true, "f0").len(), this.pending_of(false, ROOM).len()));
            assert_eq!(gifs, (At::Main, usize::from(sent), 0));
        }
    });
}

/// Starts a voice message there as during a call, from the sound of the call: no microphone is opened.
pub(super) fn record_at(b: &mut Bench, at: At) {
    b.window.update(|this, _, cx| {
        this.active_voice_channel = Some("call".into());
        this.start_voice_note(&at, cx);
        this.active_voice_channel = None;
        assert!(this.voice_note_rec.is_some());
        let tap = this.audio_shared.feedback_mic_tx.lock().clone().expect("listening to the call");
        tap.send(vec![0.2; 48_000]).expect("one second");
    });
    std::thread::sleep(Duration::from_millis(200));
}

fn said_canceled(b: &Bench) -> bool {
    b.window.read(|this, _| this.toasts.iter().any(|card| card.title == "Message vocal annulé"))
}

fn sent_anywhere(b: &Bench) -> usize {
    b.window.read(|this, _| this.pending_of(false, ROOM).len() + ["f0", "f1", "f2"].map(|id| this.pending_of(true, id).len()).iter().sum::<usize>())
}

/// A voice message leaves for the conversation it was started in; another one shown since, it is canceled and says so.
#[test]
fn a_voice_message_leaves_only_for_the_conversation_it_was_started_in() {
    on_big_stack(|| {
        type Then = fn(&mut RooftopApp, &mut Context<RooftopApp>);
        let ways: [(&str, Then); 3] = [
            ("sent before a frame", |this, cx| this.send_voice_note(cx)),
            ("the clock, nothing drawn", |this, cx| {
                this.tick_clip_and_voice_note(cx);
            }),
            ("the next frame", |this, cx| this.commit_thread_view_switch(cx)),
        ];
        for (way, then) in ways {
            let mut b = dm_dock_bench();
            let _rt = b._rt.handle().clone();
            let _rt_guard = _rt.enter();
            b.frame(|this| this.open_dm("f1"));
            record_at(&mut b, At::Main);
            b.window.update(|this, _, cx| {
                this.tick_clip_and_voice_note(cx);
                assert!(this.voice_note_rec.is_some(), "still there, it goes on");
                this.open_dm("f2");
                then(this, cx);
                assert!(this.voice_note_rec.is_none(), "{way}");
            });
            assert_eq!(sent_anywhere(&b), 0, "{way}");
            assert!(said_canceled(&b), "{way}");
        }

        let mut b = dm_dock_bench();
        let _rt = b._rt.handle().clone();
        let _rt_guard = _rt.enter();
        b.frame(|this| this.open_dm("f1"));
        record_at(&mut b, At::Main);
        b.window.update(|this, _, cx| {
            this.dm_dock_open("f0", cx);
            this.send_voice_note(cx);
        });
        let sent = b.window.read(|this, _| this.pending_of(true, "f1"));
        assert_eq!((sent.len(), sent[0].files.len(), sent_anywhere(&b)), (1, 1, 1));
        assert!(!said_canceled(&b));
    });
}

/// Its bubble folded, grown, closed or pushed out by a third one, a voice message is canceled and says so.
#[test]
fn a_bubble_left_cancels_its_voice_message_and_says_so() {
    on_big_stack(|| {
        type Leave = fn(&mut RooftopApp, &mut Context<RooftopApp>);
        let ways: [(&str, Leave); 4] = [
            ("folded", |this, cx| this.dm_dock_reduce("f0", cx)),
            ("grown", |this, cx| this.dm_dock_grow("f0", cx)),
            ("closed", |this, cx| this.dm_dock_close("f0", cx)),
            ("pushed out", |this, cx| {
                this.dm_dock_open("f1", cx);
                assert!(this.voice_note_rec.is_some(), "two fit");
                this.dm_dock_open("f2", cx);
            }),
        ];
        for (way, leave) in ways {
            let mut b = dm_dock_bench();
            b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
            record_at(&mut b, dock("f0"));
            b.window.update(|this, _, cx| leave(this, cx));
            assert!(b.window.read(|this, _| this.voice_note_rec.is_none()), "{way}");
            assert!(said_canceled(&b), "{way}");
            assert_eq!(sent_anywhere(&b), 0, "{way}");
        }
    });
}

/// Signed out, the voice message under way goes without a word.
#[test]
fn signing_out_drops_the_voice_message_silently() {
    on_big_stack(|| {
        for at in [At::Main, dock("f0")] {
            let mut b = dm_dock_bench();
            b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
            record_at(&mut b, at);
            b.window.update(|this, _, cx| this.forget_unsent(cx));
            assert!(b.window.read(|this, _| this.voice_note_rec.is_none()));
            assert!(!said_canceled(&b));
        }
    });
}

/// A message deleted takes the reply to it, never the reply to the message of the same number somewhere else.
#[test]
fn a_reply_goes_only_with_the_message_it_answers() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.window.update(|this, _, cx| {
            this.dm_dock_open("f0", cx);
            this.dm_dock_open("f1", cx);
            for at in [At::Main, dock("f0"), dock("f1")] {
                this.start_reply(&at, (42, "Ami".into(), "x".into()), None);
            }
            let left = |this: &RooftopApp| [At::Main, dock("f0"), dock("f1")].map(|at| this.writing_at(&at).unwrap().reply_to.is_some());
            this.forget_msg_line(true, "f1", 42);
            assert_eq!(left(this), [true, true, false]);
            this.forget_msg_line(false, "another room", 42);
            assert_eq!(left(this), [true, true, false]);
            this.forget_msg_line(false, ROOM, 42);
            assert_eq!(left(this), [false, true, false]);
        });
    });
}

/// Escape in a bubble with nothing to let go leaves alone the room behind: what is written there, and its unread mark.
#[test]
fn escape_in_a_bubble_leaves_the_room_alone() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        bind_paste_and_escape(&mut b);
        b.window.update(|this, _, cx| {
            this.dm_dock_open("f0", cx);
            this.stage_file(&At::Main, picked(1));
            this.start_reply(&At::Main, (9, "x".into(), "y".into()), None);
            this.manual_unread_channel = Some(ROOM.into());
        });
        // Words there: it does not fold.
        type_at(&mut b, dock("f0"), "salut");
        b.frame(|_| {});
        let left = |b: &Bench| b.window.read(|this, _| (this.writing.reply_to.is_some(), this.writing.staged_files.len()));
        for (at, after) in [(dock("f0"), [(true, 1), (true, 1)]), (At::Main, [(false, 1), (false, 0)])] {
            b.window.update(|this, window, cx| this.focus_chat_input(&at, window, cx));
            b.frame(|_| {});
            for now in after {
                b.window.simulate_keystrokes("escape");
                b.frame(|_| {});
                assert_eq!(left(&b), now, "{at:?}");
            }
        }
        assert!(b.window.read(|this, _| this.is_manual_unread(ROOM)));
        b.window.simulate_keystrokes("escape");
        assert!(!b.window.read(|this, _| this.is_manual_unread(ROOM)), "from the room itself, it reads it");
    });
}

/// f0's bubble with these lines, scrolled up to `top` pixels from its first line.
pub(super) fn bubble_scrolled_up(ids: std::ops::Range<u64>, top: f32) -> Bench {
    let mut b = dm_dock_bench();
    b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
    for i in ids {
        dm_dock_note(&mut b, "f0", "f0", i);
    }
    b.frame(|_| {});
    b.frame(|_| {});
    while b.home_rx.try_recv().is_ok() {}
    b.window.update(|this, _, _| {
        this.dm_has_more.insert("f0".into(), true);
        this.dm_dock_pinned.remove("f0");
        this.dm_dock_scrolls["f0"].set_offset(point(px(0.), px(-top)));
    });
    for _ in 0..3 {
        b.frame(|_| {});
    }
    b
}

/// Where a line of f0's bubble is on screen.
fn line_top(b: &mut Bench, id: u64) -> f32 {
    f32::from(labelled_bounds(b, &format!("DM bubble {id}"))[0].1.top())
}

fn older_asked(b: &mut Bench) -> usize {
    let mut asked = 0;
    while let Ok(cmd) = b.home_rx.try_recv() {
        asked += usize::from(matches!(cmd, HomeCommand::OlderThread { .. }));
    }
    asked
}

fn older_come(b: &mut Bench, ids: std::ops::Range<u64>, before: u64) {
    let notes = ids
        .map(|id| serde_json::from_value(serde_json::json!({ "id": id, "from": "f0", "text": "avant", "at": 1_765_000_000_000u64 + id })).expect("a note"))
        .collect();
    b.window.update(|this, _, _| this.on_home_notes("f0".into(), notes, true, false, Some(before), None));
}

/// Scrolled up, a new line at the bottom moves nothing, and the older ones asked for still come in place above, even
/// with another new line in the same instant.
#[test]
fn a_new_line_moves_nothing_in_a_bubble_scrolled_up() {
    on_big_stack(|| {
        // In the middle of more lines than drawn.
        let mut b = bubble_scrolled_up(1..151, 900.);
        let read = line_top(&mut b, 120);
        dm_dock_note(&mut b, "f0", "f0", 300);
        for _ in 0..4 {
            b.frame(|_| {});
        }
        assert!((line_top(&mut b, 120) - read).abs() < 2., "{read} then {}", line_top(&mut b, 120));

        // At the first line, older ones asked for.
        let mut b = bubble_scrolled_up(100..160, 10.);
        assert_eq!(older_asked(&mut b), 1);
        let read = line_top(&mut b, 101);
        dm_dock_note(&mut b, "f0", "f0", 200);
        for _ in 0..4 {
            b.frame(|_| {});
        }
        assert!((line_top(&mut b, 101) - read).abs() < 2., "{read} then {}", line_top(&mut b, 101));
        assert_eq!(older_asked(&mut b), 0, "asked once, still waited for");
        older_come(&mut b, 50..100, 100);
        dm_dock_note(&mut b, "f0", "f0", 201);
        for _ in 0..4 {
            b.frame(|_| {});
        }
        assert_eq!(b.window.read(|this, _| this.dm_dock_drawn("f0").len()), 112, "all drawn");
        assert!((line_top(&mut b, 101) - read).abs() < 2., "{read} then {}", line_top(&mut b, 101));
    });
}

/// Older lines asked for that never came are asked again by scrolling up again, not by themselves.
#[test]
fn older_lines_that_did_not_come_are_asked_again() {
    on_big_stack(|| {
        let mut b = bubble_scrolled_up(100..160, 10.);
        assert_eq!(older_asked(&mut b), 1);
        for _ in 0..3 {
            b.frame(|_| {});
        }
        assert_eq!(older_asked(&mut b), 0);
        for top in [300., 10.] {
            b.window.update(|this, _, _| this.dm_dock_scrolls["f0"].set_offset(point(px(0.), px(-top))));
            b.frame(|_| {});
        }
        assert_eq!(older_asked(&mut b), 1, "back up, asked again");
    });
}

/// However many times one reaches its first line, a bubble draws no more than fits in a frame; the rest is in Messages.
#[test]
fn a_bubble_scrolled_up_stops_at_its_most_lines() {
    on_big_stack(|| {
        // Ninety to start with, so the last step is a short one.
        let mut b = bubble_scrolled_up(1..301, 900.);
        for i in 301..331 {
            dm_dock_note(&mut b, "f0", "f0", i);
        }
        let drawn = |b: &Bench| b.window.read(|this, _| this.dm_dock_drawn("f0").len());
        assert_eq!(drawn(&b), 90);
        for _ in 0..3 {
            b.window.update(|this, _, _| this.dm_dock_scrolls["f0"].set_offset(point(px(0.), px(-10.))));
            for _ in 0..4 {
                b.frame(|_| {});
            }
            assert_eq!(drawn(&b), 120);
        }
    });
}

/// The window clicked at this place.
fn touch(b: &mut Bench, at: Point<Pixels>) {
    b.window.simulate_click(at, MouseButton::Left);
    b.frame(|_| {});
}

/// Wherever the keyboard was, what is typed, pasted, sent or searched is for the conversation touched last: the bubble one
/// clicked in, the room once one clicks there, and the room again when that bubble is folded or closed.
#[test]
fn what_is_typed_with_no_field_focused_goes_to_the_conversation_touched_last() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        let _rt = b._rt.handle().clone();
        let _rt_guard = _rt.enter();
        bind_paste_and_escape(&mut b);
        b.window.update(|this, _, cx| {
            this.dm_dock_open("f0", cx);
            this.dm_dock_open("f1", cx);
        });
        for i in 1..60 {
            dm_dock_note(&mut b, "f0", "f0", i);
        }
        b.frame(|_| {});
        b.frame(|_| {});
        let head = |b: &mut Bench, name: &str| {
            let win = labelled_bounds(b, &format!("Conversation avec {name}"))[0].1;
            point(win.left() + px(120.), win.top() + px(20.))
        };
        let f0 = head(&mut b, "Ami 0");
        touch(&mut b, f0);
        b.window.simulate_keystrokes("a");
        touch(&mut b, f0);
        b._app.write_to_clipboard(gpui::ClipboardItem::new_string("COLLE".into()));
        b.window.simulate_keystrokes("ctrl-v");
        b.frame(|_| {});
        assert_eq!(words_at(&b, dock("f0")).as_deref(), Some("aCOLLE"));
        assert_eq!([words_at(&b, At::Main), words_at(&b, dock("f1"))], [Some(String::new()), Some(String::new())]);

        // Page Up in its lines, not in the room's.
        touch(&mut b, f0);
        let top = |b: &Bench| b.window.read(|this, _| f32::from(this.dm_dock_scrolls["f0"].offset().y));
        let was = top(&b);
        b.window.simulate_keystrokes("pageup");
        assert!(top(&b) > was + 100., "{was} then {}", top(&b));
        b.window.read(|this, _| assert!(this.chat_pinned_bottom && !this.dm_dock_pinned.contains("f0")));
        b.window.simulate_keystrokes("pagedown");
        assert!((top(&b) - was).abs() < 30., "{was} then {}", top(&b));

        // Ctrl+F looks through this conversation.
        b.window.simulate_keystrokes("ctrl-f");
        b.window.read(|this, _| assert!(this.msg_search_open && this.current_msg_search_scope() == "dm:f0"));
        b.window.update(|this, _, _| this.close_msg_search());

        // A file waiting and Enter, with the keyboard in no field: to f0, though another waits in the room.
        b.window.update(|this, _, cx| {
            this.stage_file(&dock("f0"), picked(1));
            this.stage_file(&At::Main, picked(2));
            this.dock_writing["f0"].set_field("", cx);
        });
        touch(&mut b, f0);
        b.window.update(|this, window, cx| window.focus(&this.root_focus, cx));
        b.window.simulate_keystrokes("enter");
        b.frame(|_| {});
        assert_eq!(waiting(&b), [1, 0, 0]);
        b.window.read(|this, _| assert_eq!((this.pending_of(true, "f0").len(), this.pending_of(false, ROOM).len()), (1, 0)));

        // One clicks in the room, then in f1, folded since: the room.
        let room = labelled_bounds(&mut b, "Messages").into_iter().map(|(_, r)| r).max_by_key(|r| f32::from(r.size.height) as i32).expect("the room's lines");
        touch(&mut b, point(room.left() + px(30.), room.top() + px(200.)));
        b.window.simulate_keystrokes("b");
        assert_eq!(words_at(&b, At::Main).as_deref(), Some("b"));
        let f1 = head(&mut b, "Ami 1");
        touch(&mut b, f1);
        b.window.update(|this, _, cx| this.dm_dock_reduce("f1", cx));
        b.frame(|_| {});
        b.window.simulate_keystrokes("c");
        assert_eq!(words_at(&b, At::Main).as_deref(), Some("bc"));
        assert_eq!(words_at(&b, dock("f1")).as_deref(), Some(""));
    });
}

/// A pinned note of f0, and the line of its thread that says so.
fn pinned_line(b: &mut Bench, pinned: u64) {
    let note = |v: serde_json::Value| serde_json::from_value::<DirectNote>(v).expect("a note");
    let line = note(serde_json::json!({ "id": 900, "from": "f0", "text": "", "at": 1_765_000_900_000u64, "system": true, "pin": true, "reply": { "id": pinned, "name": "Ami 0", "text": "rdv 21h" } }));
    let pin = note(serde_json::json!({ "id": pinned, "from": "f0", "text": "rdv 21h", "at": 1_765_000_000_000u64 + pinned }));
    b.window.update(move |this, _, _| {
        this.dm_notes.entry("f0".into()).or_default().push(line);
        this.dm_pins.insert("f0".into(), vec![pin]);
    });
}

/// « See all pinned messages » in a bubble opens the pins of its conversation over it, and they go with its window.
#[test]
fn all_the_pins_open_from_a_bubble() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
        for i in 1..5 {
            dm_dock_note(&mut b, "f0", "f0", i);
        }
        pinned_line(&mut b, 2);
        for _ in 0..3 {
            b.frame(|_| {});
        }
        click_button(&mut b, "Voir tous les messages épinglés.");
        for _ in 0..3 {
            b.frame(|_| {});
        }
        assert_eq!(b.window.read(|this, _| this.pins_menu_target().map(|(dm, id)| (dm, id.to_string()))), Some((true, "f0".to_string())));
        let win = labelled_bounds(&mut b, "Conversation avec Ami 0")[0].1;
        let go = labelled_bounds(&mut b, "Aller au message")[0].1;
        assert!(go.top() > win.top() && go.left() > win.left() - px(420.), "over its bubble: {go:?} in {win:?}");
        b.window.update(|this, _, cx| this.dm_dock_reduce("f0", cx));
        b.frame(|_| {});
        assert_eq!(b.window.read(|this, _| this.pins_menu_target().is_some()), false);
    });
}

/// A quote clicked in a bubble scrolls that bubble to the message, however far, and lights it there; Messages does not
/// open. One not held is looked for in older pages, and said gone when there is none.
#[test]
fn a_quote_clicked_in_a_bubble_scrolls_the_bubble() {
    on_big_stack(|| {
        let mut b = bubble_scrolled_up(100..400, 5000.);
        let view = b.window.read(|this, _| this.active_view.clone());
        let line: DirectNote = serde_json::from_value(serde_json::json!({
            "id": 500, "from": "f0", "text": "oui", "at": 1_765_000_000_500u64,
            "reply": { "id": 130, "name": "Ami 0", "text": "on joue ?" }
        }))
        .expect("a note");
        b.window.update(move |this, _, cx| this.on_home_note("f0".into(), line, cx));
        b.window.update(|this, _, _| this.dm_dock_pin("f0"));
        for _ in 0..4 {
            b.frame(|_| {});
        }
        click_button(&mut b, "Aller au message");
        for _ in 0..6 {
            b.frame(|_| {});
        }
        let lines = b.window.read(|this, _| this.dm_dock_scrolls["f0"].bounds());
        let middle = |b: &mut Bench, id: u64| {
            let r = labelled_bounds(b, &format!("DM bubble {id}"))[0].1;
            (f32::from(r.center().y) - f32::from(lines.center().y)).abs()
        };
        assert!(middle(&mut b, 130) < 20., "{}", middle(&mut b, 130));
        b.window.read(|this, _| {
            assert_eq!(this.active_view, view, "Messages stays closed");
            assert!(this.dm_dock.is_open("f0") && this.dm_dock_is_away("f0"));
            assert!(this.dm_dock_drawn("f0").len() <= 120);
            assert_eq!((this.jump_flash_msg.map(|f| f.0), this.jump_flash_at.clone()), (Some(130), dock("f0")));
        });
        // Down from there, the next lines come until the present.
        for _ in 0..24 {
            b.window.update(|this, _, _| {
                let s = &this.dm_dock_scrolls["f0"];
                let y = f32::from(s.offset().y) - 900.;
                s.set_offset(point(px(0.), px(y.max(-f32::from(s.max_offset().y)))));
            });
            for _ in 0..3 {
                b.frame(|_| {});
            }
        }
        b.window.read(|this, _| assert!(!this.dm_dock_is_away("f0") && this.dm_dock_drawn("f0").end == this.dm_notes["f0"].len()));

        // In a page not here yet.
        while b.home_rx.try_recv().is_ok() {}
        b.window.update(|this, _, _| this.jump_to_dm_line("f0", 60));
        for _ in 0..3 {
            b.frame(|_| {});
        }
        assert_eq!(older_asked(&mut b), 1, "asked once");
        older_come(&mut b, 50..100, 100);
        for _ in 0..6 {
            b.frame(|_| {});
        }
        assert!(middle(&mut b, 60) < 20., "{}", middle(&mut b, 60));
        // Gone.
        b.window.update(|this, _, _| {
            this.dm_has_more.insert("f0".into(), false);
            this.jump_to_dm_line("f0", 3);
        });
        b.frame(|_| {});
        b.window.read(|this, _| assert!(this.toasts.iter().any(|card| card.title.contains("n’existe plus"))));
    });
}

/// Escape in a bubble: what is open first (menu, board), then the reply, the message being changed; then, its field
/// empty, the bubble folds. With words in the field it stays.
#[test]
fn escape_folds_a_bubble_with_nothing_left_to_close() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        bind_paste_and_escape(&mut b);
        let open = |b: &Bench| b.window.read(|this, _| this.dm_dock.is_open("f0"));
        b.window.update(|this, _, cx| {
            this.dm_dock_open("f0", cx);
            this.start_reply(&dock("f0"), (9, "x".into(), "y".into()), None);
        });
        type_at(&mut b, dock("f0"), "salut");
        b.frame(|_| {});
        b.window.update(|this, window, cx| {
            this.focus_chat_input(&dock("f0"), window, cx);
            this.open_picker_board_at(&dock("f0"), BoardTab::Emoji, None, cx);
        });
        b.frame(|_| {});
        b.window.simulate_keystrokes("escape");
        b.window.read(|this, _| assert!(this.active_modal.is_none() && this.dock_writing["f0"].reply_to.is_some()));
        b.window.update(|this, window, cx| this.focus_chat_input(&dock("f0"), window, cx));
        b.window.simulate_keystrokes("escape");
        b.window.read(|this, _| assert!(this.dock_writing["f0"].reply_to.is_none()));
        b.window.simulate_keystrokes("escape");
        assert!(open(&b), "words in the field");
        type_at(&mut b, dock("f0"), "");
        b.window.simulate_keystrokes("escape");
        assert!(!open(&b), "nothing left: folded");
        b.window.read(|this, _| assert_eq!(this.dm_dock.bubbles, ["f0"]));
    });
}

/// Scrolled up in a bubble, what comes stays unread until one is back at the last line, with the button of Messages.
#[test]
fn a_bubble_scrolled_up_reads_nothing_until_back_at_the_end() {
    on_big_stack(|| {
        let mut b = bubble_scrolled_up(1..60, 500.);
        let read = |b: &mut Bench| {
            let mut asked = 0;
            while let Ok(cmd) = b.home_rx.try_recv() {
                asked += usize::from(matches!(cmd, HomeCommand::MarkRead(_)));
            }
            asked
        };
        read(&mut b);
        b.window.update(|this, _, _| {
            this.last_window_focused = true;
            this.dm_dock_loaded.insert("f0".into());
            this.friends[0].unread = 0;
        });
        b.frame(|_| {});
        let win = labelled_bounds(&mut b, "Conversation avec Ami 0")[0].1;
        assert!(labelled_bounds(&mut b, "En bas").iter().any(|(_, r)| inside(*r, win)), "the way back is there");
        dm_dock_note(&mut b, "f0", "f0", 100);
        dm_dock_note(&mut b, "f0", "f0", 101);
        for _ in 0..3 {
            b.frame(|_| {});
        }
        let unread = |b: &Bench| b.window.read(|this, _| this.friends[0].unread);
        assert_eq!((read(&mut b), unread(&b)), (0, 2), "not seen yet");
        let (_, pill) = labelled_bounds(&mut b, "En bas, 2 nouveaux")[0].clone();
        b.window.simulate_click(pill.center(), MouseButton::Left);
        for _ in 0..3 {
            b.frame(|_| {});
        }
        assert_eq!((read(&mut b), unread(&b)), (1, 0), "seen at the end");
        assert!(labelled_bounds(&mut b, "En bas").iter().all(|(_, r)| !inside(*r, win)), "no more button");
        dm_dock_note(&mut b, "f0", "f0", 102);
        assert_eq!((read(&mut b), unread(&b)), (1, 0), "at the end, read as it comes");
    });
}

/// A GIF picked while answering leaves with the reply, from Messages as from a bubble; the words begun stay.
#[test]
fn a_gif_picked_while_answering_answers() {
    on_big_stack(|| {
        for at in [At::Main, dock("f0")] {
            let mut b = dm_dock_bench();
            let _rt = b._rt.handle().clone();
            let _rt_guard = _rt.enter();
            b.window.update(|this, _, cx| {
                this.dm_dock_open("f0", cx);
                this.start_reply(&at, (42, "Ami".into(), "on joue ?".into()), Some(true));
                this.writing_at(&at).unwrap().set_field("attends", cx);
                this.open_picker_board_at(&at, BoardTab::Gifs, None, cx);
                this.pick_gif("https://a/1.gif", cx);
            });
            b.window.read(|this, cx| {
                let sent = if at == At::Main { this.pending_of(false, ROOM) } else { this.pending_of(true, "f0") };
                assert_eq!((sent.len(), sent[0].reply, sent[0].quiet), (1, Some(42), at == At::Main), "{at:?}");
                let wr = this.writing_at(&at).unwrap();
                assert!(wr.reply_to.is_none() && wr.input.read(cx).as_str() == "attends");
            });
        }
    });
}

/// A screen reader hears whose bubble it is, and their state; in the window, whose face and what time.
#[test]
fn a_bubble_says_its_friends_state_to_a_screen_reader() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        dm_dock_note(&mut b, "f0", "f0", 1);
        b.frame(|this| this.friends[0].status = Some("busy".into()));
        let said = |b: &mut Bench| -> Vec<(gpui::Role, String, String)> {
            b.window.update(|_, window, _| window.set_a11y_forced(true));
            b.window.draw();
            b.window.update(|_, window, _| {
                let tree = window.a11y_tree().expect("tree built while forced");
                tree.nodes
                    .iter()
                    .map(|(_, n)| (n.role(), n.label().unwrap_or_default().to_string(), n.description().unwrap_or_default().to_string()))
                    .collect()
            })
        };
        let nodes = said(&mut b);
        assert!(
            nodes.iter().any(|(_, name, about)| name == "Bulle de Ami 0" && about == "Occupé"),
            "the bubble says its friend is busy: {nodes:?}"
        );
        b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
        let nodes = said(&mut b);
        assert!(nodes.iter().any(|(role, name, _)| *role == gpui::Role::Image && name == "Ami 0"), "the face beside a bubble has a name: {nodes:?}");
        assert!(nodes.iter().any(|(role, name, _)| *role == gpui::Role::Image && name == "Occupé"), "the dot has words: {nodes:?}");
        assert!(nodes.iter().any(|(role, name, _)| *role == gpui::Role::Label && name.contains(':')), "the time of a line has words: {nodes:?}");
    });
}

/// Floating DM dock windows reuse the canonical Messages thread pipeline: replying and editing
/// stay inline inside the floating bubble instead of forcing navigation to Messages.
#[test]
fn dm_dock_inline_reply_and_edit_stay_in_dock_window() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        b.window.update(|this, _, cx| {
            this.dm_dock_open("f0", cx);
        });
        dm_dock_note(&mut b, "f0", "f0", 10);
        dm_dock_note(&mut b, "f0", "me", 11);
        b.frame(|_| {});
        b.frame(|_| {});

        // Reply inside the dock attaches reply_id on send without changing active_view.
        b.window.update(|this, window, cx| {
            this.dock_writing.get_mut("f0").expect("its window is open").reply_to = Some((10, "Ami 0".to_string(), "salut".to_string()));
            let input = this.dock_writing["f0"].input.clone();
            window.focus(&input.focus_handle(cx), cx);
            input.update(cx, |s, cx| {
                gpui::EntityInputHandler::replace_text_in_range(s, None, "bien recu", window, cx);
            });
            this.send_chat(&dock("f0"), cx);
        });
        b.frame(|_| {});
        let (reply_cleared, still_in_room, pending_reply) = b.window.read(|this, _| {
            (
                this.dock_writing["f0"].reply_to.is_none(),
                matches!(this.active_view, ActiveView::Room { .. }),
                this.pending_of(true, "f0").last().and_then(|p| p.reply),
            )
        });
        assert!(reply_cleared, "reply draft clears after sending from dock");
        assert!(still_in_room, "replying in dock must not leave active room view");
        assert_eq!(pending_reply, Some(10), "dock reply must carry reply target id");

        // Starting an inline edit on our own DM note stays inside the open dock window.
        b.window.update(|this, _, cx| {
            this.start_msg_edit(&dock("f0"), true, "f0".to_string(), 11, "salut", cx);
        });
        b.frame(|_| {});
        let (editing_id, still_in_room_edit) = b.window.read(|this, _| {
            (
                this.dock_writing["f0"].editing.as_ref().map(|e| (e.is_dm, e.target.clone(), e.id)),
                matches!(this.active_view, ActiveView::Room { .. }),
            )
        });
        assert_eq!(editing_id, Some((true, "f0".to_string(), 11)));
        assert!(still_in_room_edit, "inline editing in dock must not leave active room view");
    });
}
