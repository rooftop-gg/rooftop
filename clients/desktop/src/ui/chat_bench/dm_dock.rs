//! The floating private conversations.
use super::*;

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
            let input = this.dm_dock_inputs["f0"].clone();
            window.focus(&input.focus_handle(cx), cx);
        });
        b.frame(|_| {});
        b.window.simulate_keystrokes("h i");
        b.frame(|_| {});
        let (chat, dock) = b.window.read(|this, cx| {
            (this.chat_input.read(cx).as_str().to_string(), this.dm_dock_inputs["f0"].read(cx).as_str().to_string())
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
            let input = this.dm_dock_inputs["f0"].clone();
            window.focus(&input.focus_handle(cx), cx);
            input.update(cx, |state, cx| {
                gpui::EntityInputHandler::replace_text_in_range(state, None, long_msg, window, cx);
            });
        });
        b.frame(|_| {});
        b.frame(|_| {});
        b.frame(|_| {});
        let (vp_h, max_y, off_y, text_kept) = b.window.read(|this, cx| {
            let view = this.dm_dock_input_views["f0"].read(cx);
            let sh = &view.scroll_handle;
            (
                f32::from(sh.bounds().size.height),
                f32::from(sh.max_offset().y),
                f32::from(sh.offset().y),
                this.dm_dock_inputs["f0"].read(cx).as_str().to_string(),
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
            this.open_dm_dock_emoji_picker("f0", None, cx);
            assert_eq!(this.dm_dock_emoji_target.as_deref(), Some("f0"));
            // Switching tabs inside the open picker (Emoji -> Gifs -> Emoji) must preserve the minichat target.
            this.switch_picker_board_tab(BoardTab::Gifs, cx);
            assert_eq!(this.dm_dock_emoji_target.as_deref(), Some("f0"));
            this.switch_picker_board_tab(BoardTab::Emoji, cx);
            assert_eq!(this.dm_dock_emoji_target.as_deref(), Some("f0"));
            this.apply_picked_emoji("🔥", false, window, cx);
        });
        b.frame(|_| {});
        let (chat_txt, dock_txt, target_after) = b.window.read(|this, cx| {
            (
                this.chat_input.read(cx).as_str().to_string(),
                this.dm_dock_inputs["f0"].read(cx).as_str().to_string(),
                this.dm_dock_emoji_target.clone(),
            )
        });
        assert_eq!(chat_txt, "", "main composer must stay untouched");
        assert_eq!(dock_txt, "🔥", "picked emoji must land inside minichat input");
        assert!(target_after.is_none(), "emoji target clears on close");

        // Sending a GIF from a picker opened via minichat must route to the minichat DM, never the room behind it;
        // opening the picker from the main composer while open must clear the minichat target cleanly.
        b.window.update(|this, _, cx| {
            let before_dm = this.pending_of(true, "f0").len();
            let before_room = this.pending_of(false, ROOM).len();
            this.open_dm_dock_emoji_picker("f0", None, cx);
            this.switch_picker_board_tab(BoardTab::Gifs, cx);
            this.send_gif_to_active_chat("https://static.klipy.com/ii/demo/test.webp");
            assert_eq!(this.pending_of(true, "f0").len(), before_dm + 1, "GIF from minichat picker must go to DM");
            assert_eq!(this.pending_of(false, ROOM).len(), before_room, "room outbox must stay untouched");
            // Re-opening via the room composer's picker button must clear dm_dock_emoji_target even while already open.
            this.open_picker_board_at(BoardTab::Emoji, None, cx);
            assert!(this.dm_dock_emoji_target.is_none(), "main composer picker must reset minichat target");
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
    });
}

/// Astra review 4: signed out, what comes late for the account gone makes no bubble; another account finds none.
#[test]
fn dm_dock_another_account_finds_no_bubble() {
    on_big_stack(|| {
        let mut b = dm_dock_bench();
        dm_dock_note(&mut b, "f0", "f0", 1);
        b.window.update(|this, _, _| this.dm_dock_welcome("me"));
        assert_eq!(b.window.read(|this, _| this.dm_dock.bubbles.clone()), ["f0"], "the same account keeps its bubbles");
        b.frame(|this| this.home_me = None);
        dm_dock_note(&mut b, "f1", "f1", 2);
        assert_eq!(b.window.read(|this, _| this.dm_dock.bubbles.clone()), ["f0"], "signed out, a late message makes no bubble");
        b.window.update(|this, _, _| {
            this.dm_dock_welcome("other");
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
        b.window.update(|this, _, _| {
            this.dm_dock_welcome("me");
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
        while y < win_bounds.origin.y + px(220.) && hit_link.is_none() {
            let mut x = win_bounds.origin.x + px(24.);
            while x < win_bounds.origin.x + px(240.) {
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
        b.frame(|this| {
            this.store.theme = crate::theme::ThemeChoice::Obsidian;
            this.dm_dock_close("u-ayk");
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
/// DM view (custom persona fonts/styles/frames, Markdown, replies, reactions, and hover bar without
/// main-composer Reply/Edit), staying cleanly inside its 340 px window and copying formatted text.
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
        // Main-composer-only Reply / Edit buttons must NOT appear in the compact dock hover toolbar.
        let reply_btns: Vec<_> = labelled_bounds(&mut b, "Répondre")
            .into_iter()
            .filter(|(_, r)| inside(*r, win_bounds))
            .collect();
        assert!(reply_btns.is_empty(), "compact dock must omit main-composer Reply button: {reply_btns:?}");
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
                this.chat_input.focus_handle(cx).is_focused(window),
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
                this.chat_input.focus_handle(cx).is_focused(window),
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
            this.dm_dock_replies
                .insert("f0".to_string(), (10, "Ami 0".to_string(), "salut".to_string()));
            let input = this.dm_dock_inputs["f0"].clone();
            window.focus(&input.focus_handle(cx), cx);
            input.update(cx, |s, cx| {
                gpui::EntityInputHandler::replace_text_in_range(s, None, "bien recu", window, cx);
            });
            assert!(this.dm_dock_send_focused(window, cx));
        });
        b.frame(|_| {});
        let (reply_cleared, still_in_room, pending_reply) = b.window.read(|this, _| {
            (
                !this.dm_dock_replies.contains_key("f0"),
                matches!(this.active_view, ActiveView::Room { .. }),
                this.pending_of(true, "f0").last().and_then(|p| p.reply),
            )
        });
        assert!(reply_cleared, "reply draft clears after sending from dock");
        assert!(still_in_room, "replying in dock must not leave active room view");
        assert_eq!(pending_reply, Some(10), "dock reply must carry reply target id");

        // Starting an inline edit on our own DM note stays inside the open dock window.
        b.window.update(|this, _, cx| {
            this.start_msg_edit(true, "f0".to_string(), 11, "salut", cx);
        });
        b.frame(|_| {});
        let (editing_id, still_in_room_edit) = b.window.read(|this, _| {
            (
                this.editing_msg.as_ref().map(|e| (e.is_dm, e.target.clone(), e.id)),
                matches!(this.active_view, ActiveView::Room { .. }),
            )
        });
        assert_eq!(editing_id, Some((true, "f0".to_string(), 11)));
        assert!(still_in_room_edit, "inline editing in dock must not leave active room view");
    });
}
