//! Selecting words and copying them.
use super::*;

/// Drag-selecting words across a multi-block received DM (paragraphs and bullet points) copies the exact
/// selected substring cleanly across block boundaries.
#[test]
fn dragging_over_words_of_a_received_message_copies_those_words() {
    on_big_stack(|| {
        let text = "Voici le résumé de la soirée, lis-le en entier :\n- premier point à garder pour demain matin\n- deuxième point avec le mot précis à copier\nEt une dernière phrase pour finir le message.";
        let (mut b, x) = open_received_dm(text);
        let pieces = piece_tops(&mut b, x);
        assert_eq!(pieces.len(), 4, "the paragraph, the two points and the last sentence: {pieces:?}");

        let lines = ["Voici le résumé", "premier point", "deuxième point", "Et une dernière"];
        for (top, words) in pieces.iter().zip(lines) {
            let mid = *top + px(6.);
            let copied = drag_and_copy(&mut b, point(x, mid), point(x + px(110.), mid));
            let copied = copied.unwrap_or_default();
            let line = text.lines().find(|l| l.contains(words)).expect("a line of the text");
            assert!(
                !copied.is_empty() && line.contains(&copied) && copied.len() + 6 < line.len(),
                "a drag over a few words of « {words}… » copies those words, got {copied:?}"
            );
        }

        // From the middle of the first point to the middle of the second: the end of one, the start of the other.
        let (from_y, to_y) = (pieces[1] + px(6.), pieces[2] + px(6.));
        let copied = drag_and_copy(&mut b, point(x + px(60.), from_y), point(x + px(60.), to_y)).unwrap_or_default();
        assert!(
            copied.contains("demain matin\n") && copied.contains("deuxième") && !copied.contains("Voici") && !copied.contains("dernière"),
            "a drag from one point to the next copies across both, got {copied:?}"
        );
    });
}

/// Astra's review: a quote of several lines is one piece whose lines the copied text marks with « ▎ ». A drag
/// from the line above into its second line copies across both; Shift+click does the same; and of two quotes
/// with the same words, the one under the pointer is the one selected.
#[test]
fn a_selection_runs_into_a_quote_of_several_lines_and_tells_twin_quotes_apart() {
    on_big_stack(|| {
        let text = "Intro du message reçu\n> abc première ligne citée\n> def deuxième ligne citée\nmilieu\n> abc première ligne citée\n> def deuxième ligne citée\nFin";
        let (mut b, x) = open_received_dm(text);
        let pieces = piece_tops(&mut b, x);
        assert_eq!(pieces.len(), 5, "intro, quote, middle, quote, end: {pieces:?}");
        let second_line = pieces[1] + px(27.);

        let copied = drag_and_copy(&mut b, point(x, pieces[0] + px(6.)), point(x + px(40.), second_line)).unwrap_or_default();
        assert!(
            copied.contains("reçu\n▎ abc première ligne citée\n▎ def"),
            "a drag from the intro into the quote's second line copies across them, got {copied:?}"
        );

        b.window.update(|this, _, _| this.msg_selection = None);
        b.window.simulate_click(point(x, pieces[0] + px(6.)), MouseButton::Left);
        b.window.draw();
        b.window.simulate_event(gpui::MouseDownEvent {
            position: point(x + px(40.), second_line),
            button: MouseButton::Left,
            modifiers: gpui::Modifiers { shift: true, ..Default::default() },
            click_count: 1,
            first_mouse: false,
        });
        b.window.simulate_mouse_up(point(x + px(40.), second_line), MouseButton::Left);
        b.window.draw();
        b.window.simulate_keystroke("ctrl-c");
        let copied = b._app.read_from_clipboard().and_then(|c| c.text()).unwrap_or_default();
        assert!(copied.contains("reçu\n▎ abc") && copied.contains("▎ def"), "Shift+click into the quote, got {copied:?}");

        // In the second quote: the selection is there, after « milieu », not in the first one.
        drag_and_copy(&mut b, point(x, pieces[3] + px(6.)), point(x + px(80.), pieces[3] + px(6.)));
        let shown = crate::format::shown(&crate::format::format(text)).0;
        let middle = shown.find("milieu").expect("milieu");
        let (anchor, focus) =
            b.window.read(|this, _| this.msg_selection.as_ref().map(|s| (s.anchor_offset, s.focus_offset))).expect("a selection");
        assert!(anchor > middle && focus > anchor, "the second quote is selected: {anchor}..{focus}, « milieu » at {middle}");
    });
}

/// Astra's review: « il y a 9 secondes » becomes « il y a 10 secondes » while the pointer moves. The drag
/// follows the pointer all the same, to the words it ends on.
#[test]
fn a_drag_keeps_going_while_a_relative_time_in_the_message_ticks() {
    on_big_stack(|| {
        let now = chrono::Utc::now().timestamp();
        let text = format!("Rendez-vous <t:{}:R> pour la partie", now - 9);
        let (mut b, x) = open_received_dm(&text);
        let rt = b._rt.handle().clone();
        let _rt_guard = rt.enter();
        let pieces = piece_tops(&mut b, x);
        let y = pieces[0] + px(6.);
        let from = point(x, y);
        b.window.update(|this, _, _| this.msg_selection = None);
        b.window.simulate_mouse_move(from);
        b.window.draw();
        b.window.simulate_mouse_down(from, MouseButton::Left);
        b.window.draw();
        for k in 1..=10 {
            if k == 3 {
                // The clock moves on: the time in the message is said again, a second later.
                std::thread::sleep(std::time::Duration::from_millis(1_100));
            }
            b.window.simulate_event(gpui::MouseMoveEvent {
                position: point(x + px(40.) * k as f32, y),
                modifiers: Default::default(),
                pressed_button: Some(MouseButton::Left),
            });
            b.window.draw();
        }
        b.window.simulate_mouse_up(point(x + px(400.), y), MouseButton::Left);
        b.window.draw();
        b.window.simulate_keystroke("ctrl-c");
        let copied = b._app.read_from_clipboard().and_then(|c| c.text()).unwrap_or_default();
        assert!(copied.contains("pour la partie"), "the drag went to the end of the line, got {copied:?}");
    });
}

/// Astra's review: a selection running over a code block copies its code, so the code is painted as selected.
#[test]
fn a_code_block_inside_a_selection_is_painted_as_selected() {
    on_big_stack(|| {
        let text = "Voici le code du jour :\n```\nlet x = 1;\n```\nFin du message reçu.";
        let (mut b, x) = open_received_dm(text);
        let pieces = piece_tops(&mut b, x);
        assert_eq!(pieces.len(), 2, "the words before and after the code: {pieces:?}");
        crate::ui::room::CODE_SELECTED.with(|c| c.borrow_mut().clear());
        let copied =
            drag_and_copy(&mut b, point(x, pieces[0] + px(6.)), point(x + px(40.), pieces[1] + px(6.))).unwrap_or_default();
        assert!(copied.contains("let x = 1;"), "the code is copied, got {copied:?}");
        let painted = crate::ui::room::CODE_SELECTED.with(|c| c.borrow().clone());
        assert!(
            painted.iter().any(|(id, r)| *id == 201 && *r == (0.."let x = 1;".len())),
            "the code is painted as selected: {painted:?}"
        );
    });
}

/// Regression tests:
/// 1. 1-click hover Copy button on messages copies directly with green check feedback.
/// 2. Mouse4/Mouse5 Back/Forward navigates visited channels/DMs (without breaking PTT bindings
///    or pulling players out of a live game).
/// 3. Right-clicking a specific chat image targets that image with Copy image, and the fullscreen
///    image lightbox exposes both a 1-click Copy image button and right-click Copy image menu.
#[test]
fn ui_guardrail_hover_copy_mouse_nav_and_image_copy() {
    on_big_stack(|| {
        let mut b = open_room_sized(1, 1400., 860.);
        let window = Bounds::new(point(px(0.), px(0.)), size(px(1400.), px(860.)));
        // Minimal valid 1x1 PNG bytes for clipboard image verification.
        let tiny_png: Vec<u8> = vec![
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x44, 0x41, 0x54, 0x78,
            0x9C, 0x63, 0xF8, 0xCF, 0xC0, 0xF0, 0x1F, 0x00, 0x05, 0x00, 0x01, 0xFF, 0x89, 0x99,
            0x3D, 0x1D, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
        ];
        let pic = crate::video::bgra_to_render_image(320, 180, vec![0x66; 320 * 180 * 4])
            .expect("pic");

        let copy_mid = b.last_id() + 1;
        b.frame(|this| {
            this.left_tab = LeftTab::Rooms;
            this.channels = vec![
                serde_json::from_value(serde_json::json!({ "id": ROOM, "name": "general", "kind": "text" }))
                    .expect("general"),
                serde_json::from_value(serde_json::json!({ "id": "tx-fb", "name": "feedback", "kind": "text" }))
                    .expect("feedback"),
            ];
            this.friends = vec![
                serde_json::from_value(serde_json::json!({ "id": "ludus", "name": "Ludus", "online": true }))
                    .expect("friend"),
            ];
            let url_a = this.attachment_file_url(false, "img-a");
            let url_b = this.attachment_file_url(false, "img-b");
            this.images.cache_remote(url_a.clone(), pic.clone());
            this.images.cache_remote_bytes(url_a, tiny_png.clone());
            this.images.cache_remote(url_b.clone(), pic.clone());
            this.images.cache_remote_bytes(url_b, tiny_png.clone());
            let mut m = line(copy_mid, 2, 1_765_000_000_000 + copy_mid * 60_000);
            m.text = "hello sota hover copy".into();
            m.files = Some(vec![
                serde_json::from_value(serde_json::json!({
                    "id": "img-a", "name": "a.png", "type": "image/png", "size": 70, "width": 320, "height": 180
                })).expect("file a"),
                serde_json::from_value(serde_json::json!({
                    "id": "img-b", "name": "b.png", "type": "image/png", "size": 70, "width": 320, "height": 180
                })).expect("file b"),
            ]);
            this.messages.entry(ROOM.into()).or_default().push(m);
            this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: false };
        });
        b.frame(|_| {});

        // 1. 1-click hover Copy button on message mounts on hover, copies text immediately, and flips to "Copié".
        assert!(
            labelled_bounds(&mut b, "Copier le message").is_empty(),
            "unhovered message must not mount invisible hover Copy button"
        );
        b.frame(|this| {
            this.hovered_msg = Some((ROOM.to_string(), copy_mid));
        });
        let copy_btns = labelled_bounds(&mut b, "Copier le message");
        assert!(!copy_btns.is_empty(), "expected 1-click hover Copy button on message");
        let copy_rect = copy_btns.last().unwrap().1;
        assert!(inside(copy_rect, window), "hover copy button inside window: {copy_rect:?}");
        b.window.simulate_click(copy_rect.center(), MouseButton::Left);
        b.frame(|_| {});
        let clip_text = b._app.read_from_clipboard().and_then(|c| c.text());
        assert_eq!(clip_text.as_deref(), Some("hello sota hover copy"));
        let copied_state = b.window.read(|this, _| {
            this.copied_code_key.as_ref().map(|(k, _)| k.clone())
        });
        assert_eq!(copied_state.as_deref(), Some(format!("msg-{copy_mid}")).as_deref());

        // 2. Per-image right-click targets img-b specifically with "Copier l’image", and lightbox
        //    exposes both 1-click Copy image button and right-click MenuKind::Image.
        let img_b_rect = labelled_bounds(&mut b, "Chat image img-b")[0].1;
        b.window.simulate_mouse_down(img_b_rect.center(), MouseButton::Right);
        b.frame(|_| {});
        let open_img_menu = b.window.read(|this, _| {
            matches!(
                this.open_menu.as_ref().map(|m| &m.kind),
                Some(menu::MenuKind::Message { file_id: Some(fid), .. }) if fid == "img-b"
            )
        });
        assert!(open_img_menu, "right-clicking img-b must target file_id=img-b in message menu");
        b.frame(|this| { this.close_menu(); });

        // Open fullscreen lightbox on img-b and click 1-click Copy image button.
        b.window.simulate_click(img_b_rect.center(), MouseButton::Left);
        b.frame(|_| {});
        let viewer_copy = labelled_bounds(&mut b, "Copier l’image");
        assert_eq!(viewer_copy.len(), 1, "lightbox must expose 1-click Copy image button: {viewer_copy:?}");
        assert!(inside(viewer_copy[0].1, window), "viewer-copy inside window");
        b.window.simulate_click(viewer_copy[0].1.center(), MouseButton::Left);
        b.frame(|_| {});
        let has_clip_img = b._app.read_from_clipboard().is_some_and(|item| {
            item.entries().iter().any(|e| matches!(e, gpui::ClipboardEntry::Image(_)))
        });
        assert!(has_clip_img, "clicking lightbox Copy image must write a real ClipboardEntry::Image");

        // Right-clicking inside the lightbox opens MenuKind::Image.
        b.window.simulate_mouse_down(point(px(700.), px(430.)), MouseButton::Right);
        b.frame(|_| {});
        let has_lightbox_ctx = b.window.read(|this, _| {
            matches!(this.open_menu.as_ref().map(|m| &m.kind), Some(menu::MenuKind::Image { .. }))
        });
        assert!(has_lightbox_ctx, "right-clicking fullscreen image must open MenuKind::Image");
        b.frame(|this| {
            this.close_menu();
            this.active_modal = None;
        });
        b.frame(|_| {});

        // 3. Mouse4/Mouse5 Back/Forward navigates channels & DMs cleanly.
        b.frame(|this| { this.peek_room("tx-fb"); });
        b.frame(|_| {});
        b.frame(|this| { this.open_dm("ludus"); });
        b.frame(|_| {});

        let center = point(px(700.), px(430.));
        b.window.simulate_mouse_down(center, MouseButton::Navigate(gpui::NavigationDirection::Back));
        b.frame(|_| {});
        assert_eq!(
            b.window.read(|this, _| this.active_view.clone()),
            ActiveView::Room { channel_id: "tx-fb".into(), read_only: true },
            "Mouse Back from DM must return to #feedback"
        );

        b.window.simulate_mouse_down(center, MouseButton::Navigate(gpui::NavigationDirection::Back));
        b.frame(|_| {});
        assert_eq!(
            b.window.read(|this, _| this.active_view.clone()),
            ActiveView::Room { channel_id: ROOM.into(), read_only: true },
            "Second Mouse Back must return to #general"
        );

        b.window.simulate_mouse_down(center, MouseButton::Navigate(gpui::NavigationDirection::Forward));
        b.frame(|_| {});
        assert_eq!(
            b.window.read(|this, _| this.active_view.clone()),
            ActiveView::Room { channel_id: "tx-fb".into(), read_only: true },
            "Mouse Forward must advance to #feedback"
        );

        b.window.simulate_mouse_down(center, MouseButton::Navigate(gpui::NavigationDirection::Forward));
        b.frame(|_| {});
        assert_eq!(
            b.window.read(|this, _| this.active_view.clone()),
            ActiveView::Dm { with: "ludus".into() },
            "Second Mouse Forward must advance back to Ludus DM"
        );

        // When Mouse4 is bound to Push-to-Talk, pressing it outside voice must NEVER navigate Back.
        b.frame(|this| {
            this.store.input_mode = InputMode::Ptt;
            this.store.ptt_key = "mouse4".into();
        });
        b.window.simulate_mouse_down(center, MouseButton::Navigate(gpui::NavigationDirection::Back));
        b.frame(|_| {});
        assert_eq!(
            b.window.read(|this, _| this.active_view.clone()),
            ActiveView::Dm { with: "ludus".into() },
            "Mouse4 bound to PTT must not trigger history Back"
        );

        // Restore voice mode: Back closes Settings, and never pulls a player out of an active game.
        b.frame(|this| {
            this.store.input_mode = InputMode::Voice;
            this.store.ptt_key.clear();
            this.open_settings(SettingsTab::Profile);
        });
        b.frame(|_| {});
        b.window.simulate_mouse_down(center, MouseButton::Navigate(gpui::NavigationDirection::Back));
        b.frame(|_| {});
        assert_eq!(
            b.window.read(|this, _| this.active_view.clone()),
            ActiveView::Dm { with: "ludus".into() },
            "Mouse Back from Settings must return to previous view"
        );

        // Back from a transient view absent from history (ActiveView::Place) restores nav_cursor
        // instead of skipping it.
        b.frame(|this| {
            this.open_dm("ludus");
        });
        b.frame(|_| {});
        b.frame(|this| {
            this.active_view = ActiveView::Place;
        });
        b.frame(|_| {});
        b.window.simulate_mouse_down(center, MouseButton::Navigate(gpui::NavigationDirection::Back));
        b.frame(|_| {});
        assert_eq!(
            b.window.read(|this, _| this.active_view.clone()),
            ActiveView::Dm { with: "ludus".into() },
            "Mouse Back from Place must restore the most recently visited view at nav_cursor"
        );

        // Copying unsupported/corrupt image bytes must fail cleanly without mislabeling as PNG or
        // clobbering the clipboard.
        b._app.write_to_clipboard(ClipboardItem::new_string("keep-me".into()));
        b.window.update(|this, _, cx| {
            this.copied_code_key = None;
            this.images
                .cache_remote_bytes("https://example.invalid/bad.svg".into(), b"<svg></svg>".to_vec());
            this.copy_remote_image_to_clipboard("https://example.invalid/bad.svg", Some("image/svg+xml"), cx);
        });
        b.frame(|_| {});
        assert_eq!(
            b._app.read_from_clipboard().and_then(|c| c.text()).as_deref(),
            Some("keep-me"),
            "unsupported image bytes must not overwrite the clipboard"
        );
        assert!(
            b.window.read(|this, _| this.copied_code_key.is_none()),
            "failed image copy must not flash copied state"
        );

        // Cross-server Back/Forward restores the exact target channel without corrupting the
        // outgoing server's snapshot `last_room`.
        b.frame(|this| {
            this.spaces = vec![
                serde_json::from_value(serde_json::json!({ "slug": "hub", "name": "Hub" }))
                    .expect("hub"),
                serde_json::from_value(serde_json::json!({ "slug": "raid", "name": "Raid" }))
                    .expect("raid"),
            ];
            let hub_url = this.space_url("hub").expect("hub space_url");
            this.active_server_url = hub_url;
            this.rooms_synced = true;
            this.nav_history.clear();
            this.nav_cursor = 0;
            this.peek_room("tx-fb");
        });
        b.frame(|_| {});
        b.frame(|this| {
            this.save_current_space_snapshot();
            let raid_url = this.space_url("raid").expect("raid space_url");
            this.active_server_url = raid_url;
            this.channels = vec![
                serde_json::from_value(serde_json::json!({ "id": "raid-chat", "name": "raid", "kind": "text" }))
                    .expect("raid-chat"),
            ];
            this.rooms_synced = true;
            this.peek_room("raid-chat");
        });
        b.frame(|_| {});
        b.window.simulate_mouse_down(center, MouseButton::Navigate(gpui::NavigationDirection::Back));
        b.frame(|_| {});
        let (hub_url, srv_after_back, view_after_back, last_after_back) = b.window.read(|this, _| {
            (
                this.space_url("hub").expect("hub url"),
                this.active_server_url.clone(),
                this.active_view.clone(),
                this.last_room.clone(),
            )
        });
        assert_eq!(srv_after_back, hub_url);
        assert_eq!(
            view_after_back,
            ActiveView::Room { channel_id: "tx-fb".into(), read_only: true },
            "cross-server Back must land directly on #feedback from history"
        );
        assert_eq!(last_after_back.as_deref(), Some("tx-fb"));
        // Outgoing raid server snapshot must still have `raid-chat` (never overwritten by `tx-fb`).
        b.window.simulate_mouse_down(center, MouseButton::Navigate(gpui::NavigationDirection::Forward));
        b.frame(|_| {});
        let (raid_url, srv_after_fwd, view_after_fwd) = b.window.read(|this, _| {
            (
                this.space_url("raid").expect("raid url"),
                this.active_server_url.clone(),
                this.active_view.clone(),
            )
        });
        assert_eq!(srv_after_fwd, raid_url);
        assert_eq!(
            view_after_fwd,
            ActiveView::Room { channel_id: "raid-chat".into(), read_only: true },
            "cross-server Forward must land directly back on #raid"
        );
    });
}
