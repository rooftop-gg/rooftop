//! Messages: long ones, PDFs, sending to, files dropped, hover actions, wide pictures, pickers, replies.
use super::*;

#[test]
fn dm_bubbles_long_message_fold_and_info_panel_render_and_remeasure() {
    on_big_stack(|| {
        let long_text = (1..=22)
            .map(|i| format!("Point {i} : vérification complète des bulles et du repliage avec https://docs.example.com/th/"))
            .collect::<Vec<_>>()
            .join("\n");
        let make_note = |id: u64, from: &str, name: &str, text: &str, at: u64| crate::home::DirectNote {
            id,
            from: from.into(),
            name: name.into(),
            text: text.into(),
            at,
            files: None,
            reactions: None,
            reply: None,
            wizz: None,
            call: None,
            call_duration_sec: None,
            call_missed: None,
            system: None,
            pin: None,
            sound: None,
            heard: None,
            edited: None,
            nonce: None,
            persona: None,
            pinned: None,
            e2ee: None,
        };
        let friend: crate::home::FriendPerson = serde_json::from_value(serde_json::json!({
            "id": "u-ludus",
            "name": "Ludus",
            "online": true,
            "mood": "En partie",
        }))
        .expect("friend fixture");

        for (win_w, win_h) in [(1680f32, 960f32), (1280., 820.), (420., 780.)] {
            let mut b = open_room_sized(1, win_w, win_h);
            let long_text_c = long_text.clone();
            let friend_c = friend.clone();
            b.frame(move |this| {
                this.home_me = Some("u-ayk".into());
                this.friends = vec![friend_c];
                this.dm_notes.insert(
                    "u-ludus".into(),
                    vec![
                        make_note(101, "u-ludus", "Ludus", "Yo tu as check https://docs.example.com ?", 1_765_000_000_000),
                        make_note(102, "u-ludus", "Ludus", "Et la doc ?", 1_765_000_020_000),
                        make_note(103, "u-ayk", "Ayk", &long_text_c, 1_765_000_060_000),
                        make_note(104, "u-ayk", "Ayk", "Dis moi ce que tu en penses !", 1_765_000_080_000),
                    ],
                );
                this.dm_history_synced.insert("u-ludus".into());
                this.active_view = ActiveView::Dm { with: "u-ludus".into() };
            });
            b.frame(|_| {});

            let collapsed_h = b
                .window
                .read(|this, _| {
                    let ix = *this.chat_msg_indices.get(&103).expect("long msg row index");
                    this.chat_row_px(ix).expect("long msg measured height").1
                });

            // Expanding long message 103 must immediately trigger gpui::list remeasurement and grow row height.
            b.frame(|this| {
                this.expanded_long_msgs.insert((true, 103));
            });
            b.frame(|_| {});
            let expanded_h = b
                .window
                .read(|this, _| {
                    let ix = *this.chat_msg_indices.get(&103).expect("long msg row index");
                    this.chat_row_px(ix).expect("expanded long msg measured height").1
                });
            assert!(
                expanded_h > collapsed_h + 60.0,
                "{win_w}x{win_h}: expected expanded height ({expanded_h}) > collapsed ({collapsed_h}) + 60"
            );

            // Toggling info panel explicitly closed and open works across wide, laptop, and compact overlay widths.
            b.frame(|this| {
                this.expanded_long_msgs.remove(&(true, 103));
                this.store.dm_info_panel = Some(false);
            });
            b.frame(|_| {});
            b.frame(|this| {
                this.store.dm_info_panel = Some(true);
            });
            b.frame(|_| {});
            let restored_h = b
                .window
                .read(|this, _| {
                    let ix = *this.chat_msg_indices.get(&103).expect("long msg row index");
                    this.chat_row_px(ix).expect("restored collapsed height").1
                });
            assert!(
                restored_h < expanded_h - 60.0,
                "{win_w}x{win_h}: expected collapsed height ({restored_h}) < expanded ({expanded_h}) - 60"
            );
        }
    });
}

/// PDF zoom persists across page turns (both buttons and keyboard shortcuts) and only resets to 100 %
/// when the document is closed and reopened.
#[test]
fn a_pdf_keeps_its_zoom_from_page_to_page_until_it_is_closed() {
    on_big_stack(|| {
        let mut b = open_room(5);
        let _rt_guard = b._rt.enter();
        let pdf = || ViewFile::at(ViewKind::Pdf, "http://127.0.0.1:9/roles.pdf".into(), Some("roles.pdf".into()));
        let doc = crate::pdf_viewer::open_pdf(blank_pdf(3)).expect("a three-page pdf");
        b.window.update(|this, _, cx| {
            this.viewing.files = [pdf()].into();
            this.pdf_viewer.begin_load("http://127.0.0.1:9/roles.pdf".into(), "roles.pdf".into());
            this.pdf_viewer.status = crate::pdf_viewer::PdfViewerStatus::Ready(doc);
            this.active_modal = Some(ModalKind::Viewer);
            cx.notify();
        });
        b.window.draw();
        click_button(&mut b, "Zoomer");
        click_button(&mut b, "Zoomer");
        let zoom = b.window.read(|this, _| this.viewer_zoom);
        assert!(zoom > 1.5, "zoomed in: {zoom}");

        click_button(&mut b, "Page suivante");
        b.window.read(|this, _| {
            assert_eq!(this.pdf_viewer.page, 1);
            assert_eq!(this.viewer_zoom, zoom, "same zoom on the next page");
        });
        // The keys themselves, as one presses them (zoomed, the arrows move the page: Page Down turns it).
        b.window.simulate_keystroke("pagedown");
        b.window.draw();
        b.window.read(|this, _| {
            assert_eq!(this.pdf_viewer.page, 2);
            assert_eq!(this.viewer_zoom, zoom, "same zoom with the keys");
        });
        b.window.simulate_keystroke("pageup");
        b.window.draw();
        b.window.read(|this, _| {
            assert_eq!(this.pdf_viewer.page, 1);
            assert_eq!(this.viewer_zoom, zoom, "same zoom going back with the keys");
        });
        click_button(&mut b, "Page précédente");
        b.window.read(|this, _| {
            assert_eq!(this.pdf_viewer.page, 0);
            assert_eq!(this.viewer_zoom, zoom, "same zoom going back");
        });

        b.window.update(|this, _, cx| this.close_active_modal(cx));
        b.window.draw();
        b.window.update(|this, _, cx| this.open_viewer([pdf()].into(), 0, cx));
        b.window.draw();
        b.window.read(|this, _| assert_eq!(this.viewer_zoom, 1.0, "back to 100 % once closed and reopened"));
    });
}

/// On the computer, a picture pasted with Ctrl+V (nothing focused) and a file dropped on the window go into the message
/// being written in the room on screen. The drop comes after a key: it was lost then (gpui took the pointer for gone).
#[test]
fn paste_and_drop_stage_files_in_the_room() {
    on_big_stack(|| {
        let mut b = open_room(3);
        b.window.update(|this, _, _| this.server_upload_token = Some("token".into()));
        b.frame(|_| {});
        // Nothing focused: the window's own Ctrl+V (in the composer, the key map's `ChatPaste` runs the same paste).
        b.window.update(|this, window, cx| {
            this.auto_focus_chat = None;
            window.blur(cx);
            cx.notify();
        });
        b.frame(|_| {});
        let mut png = Vec::new();
        image::RgbaImage::from_pixel(4, 4, image::Rgba([200, 30, 30, 255]))
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .expect("a png");
        b._app.write_to_clipboard(gpui::ClipboardItem {
            entries: vec![gpui::ClipboardEntry::Image(gpui::Image::from_bytes(gpui::ImageFormat::Png, png.clone()))],
        });
        {
            let _rt_guard = b._rt.enter();
            b.window.simulate_keystroke("ctrl-v");
        }
        assert!(b.settle(|this| this.writing.staged_files.len() == 1), "Ctrl+V staged the picture");

        let dir = std::env::temp_dir().join(format!("rooftop-drop-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("a temp dir");
        let file = dir.join("capture.png");
        std::fs::write(&file, &png).expect("a temp file");
        let at = point(px(600.), px(400.));
        {
            let _rt_guard = b._rt.enter();
            b.window.simulate_event(gpui::FileDropEvent::Entered {
                position: at,
                paths: gpui::ExternalPaths(vec![file.clone()].into()),
            });
        }
        // As a system drag does: the window draws the drag over it, the pointer moves, then lets go.
        b.frame(|_| {});
        {
            let _rt_guard = b._rt.enter();
            b.window.simulate_event(gpui::FileDropEvent::Pending { position: at });
        }
        b.frame(|_| {});
        {
            let _rt_guard = b._rt.enter();
            b.window.simulate_event(gpui::FileDropEvent::Submit { position: at });
        }
        let staged = b.settle(|this| this.writing.staged_files.len() == 2);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(staged, "the dropped file joined the picture");
    });
}

/// Regression test: in 1-on-1 DMs, message hover/edit action toolbars must pop right
/// beside each bubble (never 800px away on the opposite side of the window).
#[test]
fn ui_guardrail_dm_hover_actions_anchor_beside_each_bubble() {
    on_big_stack(|| {
        let mut b = open_room_sized(1, 1600., 900.);
        let window = Bounds::new(point(px(0.), px(0.)), size(px(1600.), px(900.)));
        b.frame(|this| {
            this.home_me = Some("me".into());
            this.home_synced = true;
            this.left_tab = LeftTab::Friends;
            this.active_view = ActiveView::Dm { with: "ludus".into() };
            this.friends = vec![
                serde_json::from_value::<FriendPerson>(serde_json::json!({
                    "id": "ludus",
                    "name": "Ludus",
                    "online": true,
                }))
                .expect("friend"),
            ];
            let notes: Vec<DirectNote> = vec![
                serde_json::from_value(serde_json::json!({
                    "id": 101,
                    "from": "ludus",
                    "name": "Ludus",
                    "text": "Salut !",
                    "at": 1_765_000_000_000u64,
                }))
                .expect("note 1"),
                serde_json::from_value(serde_json::json!({
                    "id": 102,
                    "from": "me",
                    "name": "Ayk",
                    "text": "essaye pi.dev",
                    "at": 1_765_000_060_000u64,
                }))
                .expect("note 2"),
            ];
            this.dm_notes.insert("ludus".into(), notes);
            this.dm_history_synced.insert("ludus".into());
        });
        b.frame(|_| {});
        // Unhovered DM rows mount zero invisible toolbars.
        assert!(
            labelled_bounds(&mut b, "Message actions 101").is_empty()
                && labelled_bounds(&mut b, "Message actions 102").is_empty(),
            "unhovered wide DM rows must not mount invisible Message actions toolbars"
        );

        // Hovering row 101 mounts ONLY 101's toolbar beside its bubble with zero overlap.
        b.frame(|this| {
            this.hovered_msg = Some(("ludus".to_string(), 101));
        });
        let b_other = labelled_bounds(&mut b, "DM bubble 101")[0].1;
        let a_other = labelled_bounds(&mut b, "Message actions 101")[0].1;
        assert!(
            labelled_bounds(&mut b, "Message actions 102").is_empty(),
            "hovering row 101 must not mount row 102 toolbar"
        );
        assert!(inside(a_other, window), "other hover actions inside window: {a_other:?}");
        let gap_other = f32::from(a_other.origin.x) - f32::from(b_other.right());
        assert!(
            (0.0..=24.0).contains(&gap_other),
            "friend DM hover toolbar must sit cleanly to the right of their bubble without overlapping, gap={gap_other}px (bubble={b_other:?}, actions={a_other:?})"
        );

        // Moving hover to row 102 immediately unmounts 101 and mounts 102 cleanly to the left of own bubble.
        b.frame(|this| {
            this.hovered_msg = Some(("ludus".to_string(), 102));
        });
        assert!(
            labelled_bounds(&mut b, "Message actions 101").is_empty(),
            "moving hover to row 102 must unmount row 101 toolbar (single-owner mutual exclusion)"
        );
        let b_mine = labelled_bounds(&mut b, "DM bubble 102")[0].1;
        let a_mine = labelled_bounds(&mut b, "Message actions 102")[0].1;
        assert!(inside(a_mine, window), "mine hover actions inside window: {a_mine:?}");
        let gap_mine = f32::from(b_mine.origin.x) - f32::from(a_mine.right());
        assert!(
            (0.0..=24.0).contains(&gap_mine),
            "own DM hover toolbar must sit cleanly to the left of own bubble without overlapping, gap={gap_mine}px (bubble={b_mine:?}, actions={a_mine:?})"
        );
    });
}

/// UI containment guardrail: long chat messages and ultra-wide screenshot strips
/// (e.g. 1757x68 header bar) must stay strictly inside the chat viewport while preserving enough
/// horizontal width to read the strip without cropping.
#[test]
fn ui_guardrail_chat_long_text_and_wide_image_stay_contained() {
    on_big_stack(|| {
        for (win_w, win_h) in [(1280f32, 800f32), (1024., 720.)] {
            let mut b = open_room_sized(1, win_w, win_h);
            let window = Bounds::new(point(px(0.), px(0.)), size(px(win_w), px(win_h)));
            let strip = crate::video::bgra_to_render_image(1757, 68, vec![0; 1757 * 68 * 4])
                .expect("strip image");
            let id = b.last_id() + 1;
            b.frame(|this| {
                let url = this.attachment_file_url(false, "wide-header");
                this.images.cache_remote(url, strip.clone());
                let mut m = line(id, 2, 1_765_000_000_000 + id * 60_000);
                m.text = format!(
                    "why did you see how discord did name themeing and decide to do it to EVERY MESSAGE YOU SEND {}",
                    "superlongunbrokentoken".repeat(5)
                );
                m.files = Some(vec![serde_json::from_value(serde_json::json!({
                    "id": "wide-header",
                    "name": "header.png",
                    "type": "image/png",
                    "width": 1757,
                    "height": 68,
                    "size": 12345
                }))
                .expect("file meta")]);
                this.messages.get_mut(ROOM).unwrap().push(m);
            });
            b.frame(|_| {});
            let view = b.window.read(|this, _| this.chat_list.viewport_bounds());
            let imgs = labelled_bounds(&mut b, "Chat image wide-header");
            assert_eq!(imgs.len(), 1, "{win_w}x{win_h}: wide chat image missing");
            let img_box = imgs[0].1;
            assert!(
                inside(img_box, window),
                "{win_w}x{win_h}: wide chat image {img_box:?} escaped window {window:?}"
            );
            assert!(
                f32::from(img_box.right()) <= f32::from(view.right()) + 2.0,
                "{win_w}x{win_h}: wide chat image {img_box:?} escaped chat viewport {view:?}"
            );
            assert!(
                f32::from(img_box.size.width) >= 340.0,
                "{win_w}x{win_h}: wide chat image {img_box:?} shrunk below readable strip width"
            );
            let rows = b.window.update(|_, window, _| {
                let tree = window.a11y_tree().expect("a11y tree");
                tree.nodes
                    .iter()
                    .filter(|(_, n)| {
                        n.role() == gpui::Role::ListItem
                            && n.label()
                                .is_some_and(|l| l.contains("EVERY MESSAGE YOU SEND"))
                    })
                    .filter_map(|(id, _)| window.a11y_node_bounds(*id))
                    .collect::<Vec<_>>()
            });
            assert_eq!(rows.len(), 1, "{win_w}x{win_h}: expected our long chat message row");
            for r in rows {
                assert!(
                    f32::from(r.origin.x) >= f32::from(view.origin.x) - 2.0
                        && f32::from(r.right()) <= f32::from(view.right()) + 2.0,
                    "{win_w}x{win_h}: chat row {r:?} overflowed viewport {view:?}"
                );
            }
        }
    });
}

#[test]
fn gif_picker_clears_previous_search_when_reopened() {
    let mut b = open_room(5);
    let _rt_guard = b._rt.enter();
    b.window.update(|this, _window, cx| {
        this.gif_input.update(cx, |s, cx| s.emplace("cats", cx));
        this.gif_results.push(crate::protocol::Gif {
            title: "cat".into(),
            url: "https://static.klipy.com/cat.webp".into(),
            preview: "https://static.klipy.com/cat_p.webp".into(),
            width: 320,
            height: 180,
        });
        this.active_modal = None;
        this.open_picker_board(BoardTab::Gifs, cx);
        assert_eq!(
            this.gif_input.read(cx).as_str(),
            "",
            "reopening GIF picker must clear stale search text"
        );
        assert!(
            this.gif_results.is_empty(),
            "reopening GIF picker without trending cache must clear stale search results"
        );
    });
}

/// A server without a GIF service shows no GIF button, in a conversation as in a room; the one asked is the one searched.
/// While that one has not answered, a server of its own speaks for it, and nobody means no button.
#[test]
fn the_gif_button_follows_the_server_that_is_searched() {
    on_big_stack(|| {
        const HUB: &str = "https://hub.guild.example";
        const OWN: &str = "https://chat.elsewhere.example";
        let mut b = dm_dock_bench();
        // (what the front said, the server one is on, what it said, in a conversation) -> the button is there
        let cases = [
            (Some(true), HUB, None, true, true),
            (Some(false), HUB, None, true, false),
            (Some(true), HUB, None, false, true),
            (Some(false), HUB, Some(true), false, false),
            (Some(true), OWN, Some(false), false, false),
            (Some(false), OWN, Some(true), false, true),
            (Some(true), OWN, Some(false), true, true),
            (None, HUB, Some(true), false, true),
            (None, HUB, Some(false), false, false),
            (None, HUB, Some(true), true, true),
            (None, HUB, Some(false), true, false),
            (None, HUB, None, false, false),
            (None, HUB, None, true, false),
            (None, OWN, Some(true), true, false),
            (None, OWN, None, false, false),
        ];
        for (front, at, said, dm, there) in cases {
            b.frame(|this| {
                this.store.lang = crate::i18n::Lang::Fr;
                this.home_live = true;
                this.store.account_cookie = Some("rooftop.session_token=x".into());
                this.front_gifs_available = front;
                this.active_server_url = at.into();
                *this.place_url.lock() = HUB.into();
                this.server_info = said.map(|gifs| {
                    serde_json::from_value(serde_json::json!({ "app": "rooftop", "protocol": 2, "name": "Guilde", "password": false, "gifs": gifs }))
                        .expect("a server's info")
                });
                this.active_view = if dm { ActiveView::Dm { with: "f0".into() } } else { ActiveView::Room { channel_id: ROOM.into(), read_only: false } };
            });
            let case = format!("front {front:?}, on {at} which said {said:?}, dm {dm}");
            assert!(!labelled_bounds(&mut b, "Émoji").is_empty(), "{case}: the box is drawn");
            assert_eq!(!labelled_bounds(&mut b, "GIFs").is_empty(), there, "{case}");
        }
    });
}

#[test]
fn reply_target_stays_scoped_per_channel_and_restores_on_return() {
    let mut b = open_room(5);
    b.frame(|this| {
        this.channels.push(
            serde_json::from_value(serde_json::json!({ "id": "text-other", "name": "other", "kind": "text" }))
                .expect("second text channel"),
        );
        this.writing.reply_to = Some((42, "Castella".into(), "salut".into()));
        this.writing.reply_quiet = Some(true);
    });
    // Switch to another room: Room A's reply must NOT leak into Room B.
    b.frame(|this| {
        this.peek_room_view("text-other", false);
    });
    b.frame(|this| {
        assert_eq!(this.writing.reply_to, None, "reply target must not leak across channels");
        assert_eq!(this.writing.reply_quiet, None);
    });
    // Switch back to Room A: its saved reply target & quiet flag restore cleanly.
    b.frame(|this| {
        this.peek_room_view(ROOM, false);
    });
    b.frame(|this| {
        assert_eq!(
            this.writing.reply_to,
            Some((42, "Castella".into(), "salut".into())),
            "reply target must restore when returning to original channel"
        );
        assert_eq!(this.writing.reply_quiet, Some(true));
    });
}

#[test]
fn emoji_picker_anchors_at_click_and_enter_picks_top_search_hit() {
    let mut b = open_room(5);
    let _rt_guard = b._rt.enter();
    let click = gpui::point(gpui::px(180.), gpui::px(90.));
    b.window.update(|this, window, cx| {
        this.react_target = None;
        this.open_picker_board_at(&At::Main, BoardTab::Emoji, Some(click), cx);
        assert_eq!(this.picker_anchor, Some(click));
        assert_eq!(this.emoji_active_cat, None);
        assert_eq!(this.active_modal, Some(ModalKind::PickerBoard(BoardTab::Emoji)));

        // Empty search + Enter must do nothing (never silently post an unrequested reaction/emoji).
        assert!(!this.pick_first_matching_emoji(window, cx));
        assert_eq!(this.active_modal, Some(ModalKind::PickerBoard(BoardTab::Emoji)));

        // Type "feu" and press Enter -> picks 🔥, increments frecency, inserts into composer, closes picker.
        this.emoji_search_input.update(cx, |s, cx| s.emplace("feu", cx));
        assert!(this.pick_first_matching_emoji(window, cx));
        assert!(
            this.writing.input.read(cx).as_str().contains("🔥"),
            "Enter must insert top matching emoji 🔥 into chat composer"
        );
        assert_eq!(this.store.emoji_counts.get("🔥").copied(), Some(1));
        assert_eq!(this.active_modal, None);
        assert_eq!(this.picker_anchor, None);
    });
}

/// A message of a private group is reported about who wrote it: the server knows nobody by the group's id. Refused, it says so.
#[test]
fn a_group_message_is_reported_about_its_author() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, cx| {
            this.home_live = true;
            this.active_view = ActiveView::Dm { with: "g:amis".into() };
            this.submit_report("ana", Some((true, 42)), "spam", None, cx);
        });
        let mut nonce = None;
        while let Ok(cmd) = b.home_rx.try_recv() {
            if let HomeCommand::Report { with, note, nonce: n, .. } = cmd {
                assert_eq!((with.as_str(), note), ("ana", Some(42)));
                nonce = n;
            }
        }
        let nonce = nonce.expect("the report left");
        let _ = b.home_evt_tx.send(HomeEvent::ReportRefused { nonce, code: "bad".into(), wait: None });
        b.window.update(|this, window, cx| {
            this.drain_home_events(window, cx);
            assert!(!this.report_submitting, "it can be tried again");
            assert!(this.toasts.iter().any(|toast| toast.title.contains("Signalement refusé")), "the refusal is shown");
        });
    });
}

#[test]
fn composer_expressive_style_renders_inline_without_preview_bar_or_layout_shift() {
    on_big_stack(|| {
        let mut b = open_room_sized(10, 1200., 780.);
        b.frame(|_| {});
        let list_before = b.window.read(|this, _| this.chat_list.viewport_bounds());

        b.frame(|this| {
            this.composer_style_override = Some(Some(crate::profiles::ChatStyle {
                mode: Some(crate::profiles::ChatColorMode::Gradient),
                color2: Some("#EC4899".into()),
                bold: Some(true),
                frame: Some(crate::profiles::ChatFrame::Guillemets),
                ..Default::default()
            }));
        });
        b.window.update(|this, _, cx| {
            this.writing.input
                .update(cx, |state, cx| state.emplace("Hello gradient world", cx));
        });
        b.frame(|_| {});
        b.frame(|_| {});

        let list_after = b.window.read(|this, _| this.chat_list.viewport_bounds());
        assert!(
            (f32::from(list_after.size.height) - f32::from(list_before.size.height)).abs() < 0.5,
            "typing with an active Aa style must not push chat messages up (before={:?}, after={:?})",
            list_before.size.height,
            list_after.size.height
        );

        let has_preview_label = b.window.update(|_, window, _| {
            window.set_a11y_forced(true);
            false
        });
        assert!(!has_preview_label);
        b.window.draw();
        let preview_nodes = b.window.update(|_, window, _| {
            let tree = window.a11y_tree().expect("a11y tree");
            tree.nodes
                .iter()
                .filter(|(_, n)| {
                    matches!(n.value(), Some("Preview") | Some("Aperçu"))
                        || matches!(n.label(), Some("Preview") | Some("Aperçu"))
                })
                .count()
        });
        assert_eq!(preview_nodes, 0, "separate Preview bar must not exist above the composer");

        let has_inline_style = b.window.read(|this, cx| {
            this.writing.view.read(cx).composer_style.is_some()
        });
        assert!(has_inline_style, "active Aa style must sync into ChatInputView for inline rendering");
    });
}

#[test]
fn narrow_dm_hover_bar_only_mounts_on_hover_and_never_overlaps_previous_bubble() {
    on_big_stack(|| {
        let mut b = open_room_sized(0, 720., 640.);
        b.frame(|this| {
            this.home_me = Some("me".into());
            this.home_synced = true;
            this.left_tab = LeftTab::Friends;
            this.active_view = ActiveView::Dm { with: "ludus".into() };
            this.friends = vec![
                serde_json::from_value::<FriendPerson>(serde_json::json!({
                    "id": "ludus",
                    "name": "Ludus",
                    "online": true,
                }))
                .expect("friend"),
            ];
            let notes: Vec<DirectNote> = vec![
                serde_json::from_value(serde_json::json!({
                    "id": 101,
                    "from": "ludus",
                    "name": "Ludus",
                    "text": "First short line",
                    "at": 1_765_000_000_000u64,
                }))
                .expect("note 1"),
                serde_json::from_value(serde_json::json!({
                    "id": 102,
                    "from": "me",
                    "name": "Ayk",
                    "text": "Second short line",
                    "at": 1_765_000_060_000u64,
                }))
                .expect("note 2"),
            ];
            this.dm_notes.insert("ludus".into(), notes);
            this.dm_history_synced.insert("ludus".into());
        });
        b.frame(|_| {});

        // Unhovered narrow DM rows must NOT mount invisible hover toolbars that can intercept clicks.
        assert!(
            labelled_bounds(&mut b, "Message actions 101").is_empty()
                && labelled_bounds(&mut b, "Message actions 102").is_empty(),
            "narrow DM unhovered rows must not mount Message actions toolbars"
        );

        // When row 102 is hovered, its toolbar mounts cleanly inside row 102 without overlapping bubble 101 above.
        b.frame(|this| {
            this.hovered_msg = Some(("ludus".to_string(), 102));
        });
        let b_prev = labelled_bounds(&mut b, "DM bubble 101")[0].1;
        let a_curr = labelled_bounds(&mut b, "Message actions 102")[0].1;
        assert!(
            f32::from(a_curr.origin.y) >= f32::from(b_prev.bottom()) - 1.0,
            "hovered narrow DM toolbar must never overlap previous bubble above (prev={b_prev:?}, actions={a_curr:?})"
        );

        // Opening any modal immediately clears message hover and unmounts the toolbar so nothing bleeds through.
        b.frame(|this| {
            this.active_modal = Some(ModalKind::WhatsNew);
        });
        assert!(
            labelled_bounds(&mut b, "Message actions 102").is_empty(),
            "open modal must clear and unmount background message hover actions"
        );
        b.window.read(|this, _| {
            assert!(this.hovered_msg.is_none(), "hovered_msg must be cleared while modal is open");
        });
    });
}

#[test]
fn room_hover_actions_are_single_owner_and_reconciled_presence_matches_across_views() {
    on_big_stack(|| {
        let mut b = open_room_sized(2, 1180., 760.);
        b.frame(|this| {
            this.home_me = Some("me".into());
            this.home_synced = true;
            this.home_live = true;
            this.active_server_url = this.http.front_url.clone();
            this.friends = vec![
                serde_json::from_value::<FriendPerson>(serde_json::json!({
                    "id": "f-castella",
                    "name": "Castella",
                    "online": true,
                    "status": "away",
                }))
                .expect("friend"),
            ];
            let m: crate::protocol::Member = serde_json::from_value(serde_json::json!({
                "id": "m-castella",
                "name": "Castella",
                "accountHandle": "Castella",
                "player": true,
                "online": true,
            }))
            .expect("member");
            this.members.insert(m.id.clone(), m);
        });

        // Unhovered room lines mount zero toolbars.
        b.frame(|_| {});
        assert!(
            labelled_bounds(&mut b, "Message actions 1").is_empty()
                && labelled_bounds(&mut b, "Message actions 2").is_empty(),
            "unhovered room rows must not mount invisible toolbars"
        );

        // Hovering room line 1 mounts ONLY line 1's toolbar; switching to line 2 unmounts line 1.
        b.frame(|this| {
            this.hovered_msg = Some((ROOM.to_string(), 1));
        });
        assert_eq!(labelled_bounds(&mut b, "Message actions 1").len(), 1);
        assert!(labelled_bounds(&mut b, "Message actions 2").is_empty());

        b.frame(|this| {
            this.hovered_msg = Some((ROOM.to_string(), 2));
        });
        assert!(labelled_bounds(&mut b, "Message actions 1").is_empty());
        assert_eq!(labelled_bounds(&mut b, "Message actions 2").len(), 1);

        // Single source of truth for presence: member list, friend list, and profile resolver all agree on Away.
        b.window.read(|this, _| {
            let member = this.members.get("m-castella").expect("member");
            let friend = this.friends.first().expect("friend");
            assert_eq!(this.presence_for_member(member).status, crate::ui::chrome::AvatarStatus::Away);
            assert_eq!(this.presence_for_friend(friend).status, crate::ui::chrome::AvatarStatus::Away);
            assert_eq!(
                this.presence_for_person(Some(member), Some(friend)).status,
                crate::ui::chrome::AvatarStatus::Away
            );
        });
    });
}

#[test]
fn real_pointer_hover_bar_stays_stable_scrolls_beats_compact_neighbor_clears_on_edit_and_supports_a11y() {
    on_big_stack(|| {
        // 1. Wide DM: real mouse move onto bubble -> onto toolbar -> toolbar stays active (no flicker),
        //    wheel scrolls the list while pointer sits on toolbar, and Edit clears hover cleanly.
        let mut b = open_room_sized(0, 1280., 760.);
        b.frame(|this| {
            this.home_me = Some("me".into());
            this.home_synced = true;
            this.home_live = true;
            this.active_view = ActiveView::Dm { with: "ludus".into() };
            this.friends = vec![
                serde_json::from_value::<FriendPerson>(serde_json::json!({
                    "id": "ludus",
                    "name": "Ludus",
                    "online": true,
                }))
                .expect("friend"),
            ];
            let notes: Vec<DirectNote> = (1..=35u64)
                .map(|id| {
                    serde_json::from_value(serde_json::json!({
                        "id": id,
                        "from": if id % 2 == 0 { "me" } else { "ludus" },
                        "name": if id % 2 == 0 { "Ayk" } else { "Ludus" },
                        "text": format!("Line number {id} with enough words for scrolling"),
                        "at": 1_765_000_000_000u64 + id * 60_000,
                    }))
                    .expect("note")
                })
                .collect();
            this.dm_notes.insert("ludus".into(), notes);
            this.dm_history_synced.insert("ludus".into());
        });
        b.frame(|_| {});

        let target_mid = 34u64;
        let bubble_rect = labelled_bounds(&mut b, &format!("DM bubble {target_mid}"))[0].1;
        b.window.simulate_mouse_move(bubble_rect.center());
        b.frame(|_| {});
        let bar_rect = labelled_bounds(&mut b, &format!("Message actions {target_mid}"))
            .first()
            .expect("hovering bubble mounts toolbar")
            .1;

        // Move pointer directly onto the floating toolbar pill: bar stays owned & hovered (no 140ms flicker).
        b.window.simulate_mouse_move(bar_rect.center());
        b.frame(|_| {});
        b.window.read(|this, _| {
            assert_eq!(this.hovered_msg.as_ref(), Some(&("ludus".to_string(), target_mid)));
            assert!(
                this.hovered_msg_bar_active,
                "pointer on wide-DM toolbar must keep hovered_msg_bar_active true"
            );
        });

        // Wheel scroll while pointer sits over the toolbar must scroll the chat list (not dead under occlude).
        let scroll_before = b.window.read(|this, _| this.chat_px_below());
        b.window.simulate_scroll(bar_rect.center(), point(px(0.), px(240.)));
        b.frame(|_| {});
        let scroll_after = b.window.read(|this, _| this.chat_px_below());
        assert!(
            (scroll_after - scroll_before).abs() > 1.0,
            "wheel scroll over hover toolbar must scroll chat (before={scroll_before}, after={scroll_after})"
        );

        // Starting edit clears hover state so canceling edit later does not resurrect a stuck toolbar.
        b.window.update(|this, _, cx| {
            this.start_msg_edit(&At::Main, true, "ludus".into(), target_mid, "Line number 34", cx);
        });
        b.window.simulate_mouse_move(point(px(10.), px(10.)));
        b.frame(|_| {});
        b.window.update(|this, _, _| {
            this.cancel_msg_edit(&At::Main);
        });
        b.frame(|_| {});
        assert!(
            labelled_bounds(&mut b, &format!("Message actions {target_mid}")).is_empty(),
            "toolbar must not stay stuck after canceling message edit"
        );
        b.window.read(|this, _| {
            assert!(this.hovered_msg.is_none());
            assert!(!this.hovered_msg_bar_active);
        });

        // 2. Compact follow-up room lines: hovering the bottom of line 1's 36px toolbar (which overlaps
        //    line 2's vertical band) must keep ownership on line 1, never handing hover to line 2.
        let mut r = open_room_sized(0, 1200., 760.);
        r.frame(|this| {
            let base = 1_765_000_000_000u64;
            let msgs: Vec<Message> = (1..=5u64)
                .map(|id| {
                    serde_json::from_value(serde_json::json!({
                        "id": id,
                        "channel": ROOM,
                        "author": "m2",
                        "name": "Castella",
                        "text": format!("short {id}"),
                        "at": base + id * 1_000,
                    }))
                    .expect("compact msg")
                })
                .collect();
            this.messages.insert(ROOM.into(), msgs);
            this.room_history_synced.insert(ROOM.into());
        });
        r.frame(|_| {});

        // Find compact follow-up row 2 and row 3 via a11y list items.
        r.window.update(|_, window, _| window.set_a11y_forced(true));
        r.frame(|_| {});
        let row2_bounds = r
            .window
            .update(|_, window, _| {
                let tree = window.a11y_tree().expect("a11y tree");
                tree.nodes
                    .iter()
                    .find(|(_, n)| {
                        n.role() == gpui::Role::ListItem
                            && n.label().is_some_and(|l| l.contains("short 2"))
                    })
                    .and_then(|(id, _)| window.a11y_node_bounds(*id))
            })
            .expect("row 2 bounds");

        r.window.simulate_mouse_move(row2_bounds.center());
        r.frame(|_| {});
        let bar2_rect = labelled_bounds(&mut r, "Message actions 2")
            .first()
            .expect("hovering compact row 2 mounts bar 2")
            .1;
        // Move to the bottom edge of bar 2 (which extends below compact row 2 into row 3's y-range).
        let bar2_bottom_hit = point(bar2_rect.center().x, bar2_rect.bottom() - px(3.));
        r.window.simulate_mouse_move(bar2_bottom_hit);
        r.frame(|_| {});
        r.window.read(|this, _| {
            assert_eq!(
                this.hovered_msg.as_ref(),
                Some(&(ROOM.to_string(), 2)),
                "bottom of deferred toolbar on compact row 2 must keep ownership on row 2, not flip to row 3"
            );
        });

        // 3. Screen-reader accessibility: move pointer away from chat, clear hover, then trigger Action::Click on row 4.
        r.window.simulate_mouse_move(point(px(2.), px(2.)));
        r.frame(|this| this.clear_hovered_msg());
        assert!(labelled_bounds(&mut r, "Message actions 4").is_empty());
        let (row4_id, row4_click, row4_ctx) = r
            .window
            .update(|_, window, _| {
                let tree = window.a11y_tree().expect("a11y tree");
                tree.nodes
                    .iter()
                    .find(|(_, n)| {
                        n.role() == gpui::Role::ListItem
                            && n.label().is_some_and(|l| l.contains("short 4"))
                    })
                    .map(|(id, n)| {
                        (
                            *id,
                            n.supports_action(gpui::accesskit::Action::Click),
                            n.supports_action(gpui::accesskit::Action::ShowContextMenu),
                        )
                    })
            })
            .expect("row 4 a11y id");
        assert!(row4_click && row4_ctx, "row 4 must expose Click ({row4_click}) and ShowContextMenu ({row4_ctx})");
        let hovered_before_a11y = r.window.read(|this, _| this.hovered_msg.clone());
        let handle: gpui::AnyWindowHandle = r.window.handle().into();
        r._app.update(|cx| {
            handle
                .update(cx, |_, window, cx| {
                    window.perform_a11y_action(row4_id, gpui::accesskit::Action::Click, None, cx);
                })
                .unwrap();
        });
        let hovered_after_a11y = r.window.read(|this, _| this.hovered_msg.clone());
        assert_eq!(
            hovered_after_a11y,
            Some((ROOM.to_string(), 4)),
            "perform_a11y_action(Click) on row 4 must set hovered_msg to row 4 (before={hovered_before_a11y:?}, row4_id={row4_id:?})"
        );
        r.frame(|_| {});
        assert_eq!(
            labelled_bounds(&mut r, "Message actions 4").len(),
            1,
            "a11y Action::Click on a message row must expose its action toolbar without mouse hover"
        );
    });
}

#[test]
fn presence_server_events_never_mutate_friends_and_untrusted_mentions_cannot_spoof() {
    on_big_stack(|| {
        let mut b = open_room_sized(1, 1200., 760.);
        b.frame(|this| {
            this.home_me = Some("me".into());
            this.home_synced = true;
            this.home_live = true;
            this.active_server_url = this.http.front_url.clone();
            this.friends = vec![
                serde_json::from_value::<FriendPerson>(serde_json::json!({
                    "id": "f-castella",
                    "name": "Castella",
                    "online": false,
                }))
                .expect("offline friend"),
            ];
            let m: crate::protocol::Member = serde_json::from_value(serde_json::json!({
                "id": "m-castella",
                "name": "Castella",
                "accountHandle": "Castella",
                "player": true,
                "online": false,
            }))
            .expect("offline member");
            this.members.insert(m.id.clone(), m);
        });

        // Server says member is online (e.g. invisible user in private voice, or server WS beat Home WS).
        // Friends list must remain strictly Home-authoritative so friend-online alerts and invisible privacy hold.
        let online_m: crate::protocol::Member = serde_json::from_value(serde_json::json!({
            "id": "m-castella",
            "name": "Castella",
            "accountHandle": "Castella",
            "player": true,
            "online": true,
        }))
        .expect("online member");
        b.window.update(|this, _, cx| {
            this.on_member(online_m, cx);
        });
        b.window.read(|this, _| {
            let f = this.friends.first().expect("friend");
            assert!(!f.online, "server on_member must never mutate self.friends.online");
            assert_eq!(
                this.presence_for_friend(f).status,
                crate::ui::chrome::AvatarStatus::Offline,
                "invisible/offline friend on live Home WS must not leak online from server-only event"
            );
        });

        // Untrusted server mention autocomplete must NEVER merge friend's Busy status onto an offline impostor.
        b.frame(|this| {
            this.active_server_url = "https://untrusted.example.invalid".into();
            this.friends[0].online = true;
            this.friends[0].status = Some("busy".into());
            let impostor: crate::protocol::Member = serde_json::from_value(serde_json::json!({
                "id": "m-impostor",
                "name": "Castella",
                "accountHandle": "Castella",
                "player": true,
                "online": false,
            }))
            .expect("impostor");
            this.members.clear();
            this.members.insert(impostor.id.clone(), impostor);
            this.channels = vec![
                serde_json::from_value(serde_json::json!({ "id": ROOM, "name": "general", "kind": "text" }))
                    .expect("room"),
            ];
            this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: false };
        });
        b.window.update(|this, window, cx| {
            this.writing.input.update(cx, |s, cx| {
                s.emplace("@Cas", cx);
                s.move_to(4, cx);
            });
            let (_, cands) = this.active_mention_candidates(&At::Main, window, cx);
            let castella = cands
                .iter()
                .find(|c| c.name == "Castella")
                .expect("Castella mention candidate");
            assert_eq!(
                castella.status,
                crate::ui::chrome::AvatarStatus::Offline,
                "untrusted server member named Castella must not inherit real friend's Busy presence"
            );
        });
    });
}

#[test]
fn minichat_quote_jump_and_menu_edit_reply_preserve_room_and_state() {
    on_big_stack(|| {
        let mut b = open_room_sized(5, 1100., 760.);
        b.frame(|this| {
            this.home_me = Some("me".into());
            this.home_synced = true;
            this.friends = vec![
                serde_json::from_value::<FriendPerson>(serde_json::json!({
                    "id": "ludus",
                    "name": "Ludus",
                    "online": true,
                }))
                .expect("friend"),
            ];
            let notes: Vec<DirectNote> = vec![
                serde_json::from_value(serde_json::json!({
                    "id": 501,
                    "from": "me",
                    "name": "Ayk",
                    "text": "Original DM note",
                    "at": 1_765_000_000_000u64,
                }))
                .expect("note 1"),
            ];
            this.dm_notes.insert("ludus".into(), notes);
            this.dm_history_synced.insert("ludus".into());
            this.dm_dock.open("ludus", 2);
        });
        let room_ch = b.window.read(|this, _| match &this.active_view {
            ActiveView::Room { channel_id, .. } => this.text_channel_for_room(channel_id).unwrap(),
            _ => panic!("expected room"),
        });
        let room_len_before = b.window.read(|this, _| this.messages.get(&room_ch).map_or(0, Vec::len));
        assert!(room_len_before >= 5);

        // 1. Jumping to a DM quote from a mini-chat while a server room is open switches to the DM
        //    WITHOUT clearing the server room's messages, and flashes the target DM note once rendered.
        b.window.update(|this, _, _| {
            this.jump_to_dm_message("ludus", 501);
            assert_eq!(this.active_view, ActiveView::Dm { with: "ludus".into() });
            assert_eq!(this.jump_to, Some(("ludus".into(), 501)));
        });
        b.frame(|_| {});
        b.window.read(|this, _| {
            assert_eq!(
                this.messages.get(&room_ch).map_or(0, Vec::len),
                room_len_before,
                "mini-chat quote jump must never clear the server room's loaded messages"
            );
            assert_eq!(this.jump_flash_msg.map(|f| f.0), Some(501));
        });

        // 2. Switching back to the room, then growing mini-chat + committing view switch before
        //    Edit / Reply must survive the next render pass's `sync_thread_draft_and_focus`.
        b.frame(|this| {
            let first_room = this.channels[0].id.clone();
            this.active_view = ActiveView::Room { channel_id: first_room, read_only: false };
            this.dm_dock.open("ludus", 2);
        });
        b.window.update(|this, _, cx| {
            this.dm_dock_grow("ludus", cx);
            this.start_msg_edit(&At::Main, true, "ludus".into(), 501, "Original DM note", cx);
            this.writing.reply_to = Some((501, "Ayk".into(), "Original DM note".into()));
        });
        b.frame(|_| {});
        b.window.read(|this, _| {
            assert!(
                this.writing.editing.is_some(),
                "Edit started from mini-chat menu must survive sync_thread_draft_and_focus"
            );
            assert_eq!(
                this.writing.reply_to.as_ref().map(|r| r.0),
                Some(501),
                "Reply started from mini-chat menu must stay on the DM instead of filing under the previous room"
            );
        });
    });
}


#[test]
fn mention_opens_only_the_unambiguous_member_profile() {
    on_big_stack(|| {
        let mut b = open_room(3);
        b.window.update(|this, _, cx| {
            let member: crate::protocol::Member = serde_json::from_value(serde_json::json!({
                "id": "m1", "name": "Alice", "online": true, "player": true,
            })).unwrap();
            this.members.insert(member.id.clone(), member.clone());
            this.open_mention_target("alice", cx);
            assert!(matches!(this.active_modal.take(), Some(ModalKind::UserProfile {
                member_id: Some(id), friend_id: None, ..
            }) if id == "m1"));
            this.members.insert("m2".into(), crate::protocol::Member { id: "m2".into(), ..member });
            this.open_mention_target("Alice", cx);
            assert!(this.active_modal.is_none());
        });
    });
}

#[test]
fn notification_for_a_received_but_unindexed_message_waits_for_the_next_frame() {
    on_big_stack(|| {
        let mut b = open_room(60);
        b.frame(|_| {});
        b.window.update(|this, _, _| {
            // The notification click is handled before the next draw after restoring the window.
            this.messages.get_mut(ROOM).unwrap().push(line(61, 1, 1_765_003_660_000));
            assert!(!this.chat_msg_indices.contains_key(&61));
            this.open_msg_toast_target(false, ROOM, None, Some(61));
            assert_eq!(this.jump_to, Some((ROOM.into(), 61)));
            assert!(!this.chat_pinned_bottom);
            assert!(this.around_in_flight.is_none());
        });
        for _ in 0..4 {
            b.frame(|_| {});
        }
        b.window.read(|this, _| {
            assert!(this.chat_msg_indices.contains_key(&61));
            assert!(this.jump_to.is_none());
            assert_eq!(this.jump_flash_msg.map(|f| f.0), Some(61));
        });
    });
}

#[test]
fn jump_to_message_viewport_guardrail_centers_and_survives_around_and_fresh_race() {
    on_big_stack(|| {
        let mut b = open_room_sized(60, 1100., 760.);
        // Make rows variable height (multiline) so naive single-shot scroll estimates miss center.
        b.frame(|this| {
            let room_ch = match &this.active_view {
                ActiveView::Room { channel_id, .. } => this.text_channel_for_room(channel_id).unwrap(),
                _ => panic!("expected room"),
            };
            if let Some(msgs) = this.messages.get_mut(&room_ch) {
                for (i, m) in msgs.iter_mut().enumerate() {
                    if i % 3 == 0 {
                        m.text = format!(
                            "line {id} paragraph A\nline {id} paragraph B\nline {id} paragraph C\nline {id} paragraph D",
                            id = m.id
                        );
                    }
                }
            }
            this.room_history_synced.insert(room_ch);
        });
        b.frame(|_| {});

        // 1. Jumping to loaded message #22 far above viewport must center it inside viewport bounds.
        b.frame(|this| this.jump_to_chat_message(22));
        for _ in 0..4 {
            b.frame(|_| {});
        }
        b.window.read(|this, _| {
            let idx = *this.chat_msg_indices.get(&22).expect("msg 22 indexed");
            let (item_top, item_h) = this.chat_row_px(idx).expect("msg 22 measured");
            let vp_h: f32 = this.chat_list.viewport_bounds().size.height.into();
            let max_y: f32 = this.chat_list.max_offset_for_scrollbar().y.into();
            let cur_y = this.chat_px_above();
            assert!(!this.chat_pinned_bottom, "jump must unpin bottom");
            assert!(
                crate::ui::app::chat::scroll::is_row_settled_in_viewport(
                    item_top, item_h, cur_y, vp_h, max_y
                ),
                "loaded jump target #22 must settle visibly centered (top={item_top}, h={item_h}, cur_y={cur_y}, vp_h={vp_h}, max_y={max_y})"
            );
        });

        // 2. Jumping to unloaded message #500 must survive a racing Fresh latest-page reply
        //    and settle centered once the `around: Some(500)` slice arrives.
        let (room_id, room_ch) = b.window.read(|this, _| match &this.active_view {
            ActiveView::Room { channel_id, .. } => (
                channel_id.clone(),
                this.text_channel_for_room(channel_id).unwrap(),
            ),
            _ => panic!("expected room"),
        });
        b.window.update(|this, _, cx| {
            this.open_message(&room_id, 500);
            assert_eq!(this.jump_to, Some((room_ch.clone(), 500)));
            // Racing Fresh latest-page reply without #500 must NOT clobber jump_to or pin bottom!
            let latest: Vec<crate::protocol::Message> = (900..=920)
                .map(|id| {
                    serde_json::from_value(serde_json::json!({
                        "id": id, "channel": room_ch, "author": "u1", "name": "Ada",
                        "text": format!("latest {id}"), "at": 1_765_000_000_000u64 + id * 1000
                    }))
                    .unwrap()
                })
                .collect();
            this.on_history(room_ch.clone(), latest, true, false, None, None, None, cx);
            assert_eq!(
                this.jump_to,
                Some((room_ch.clone(), 500)),
                "stale Fresh history reply must never clear or overwrite an active around jump"
            );
            assert!(!this.chat_pinned_bottom);

            // Now deliver the `around: Some(500)` slice (476..=525).
            let around_msgs: Vec<crate::protocol::Message> = (476..=525)
                .map(|id| {
                    serde_json::from_value(serde_json::json!({
                        "id": id, "channel": room_ch, "author": "u1", "name": "Ada",
                        "text": if id % 4 == 0 {
                            format!("around {id}\nextra line 1\nextra line 2")
                        } else {
                            format!("around {id}")
                        },
                        "at": 1_765_000_000_000u64 + id * 1000
                    }))
                    .unwrap()
                })
                .collect();
            this.on_history(
                room_ch.clone(),
                around_msgs,
                true,
                true,
                Some(500),
                None,
                None,
                cx,
            );
        });
        for _ in 0..5 {
            b.frame(|_| {});
        }
        b.window.read(|this, _| {
            let idx = *this.chat_msg_indices.get(&500).expect("msg 500 indexed");
            let (item_top, item_h) = this.chat_row_px(idx).expect("msg 500 measured");
            let vp_h: f32 = this.chat_list.viewport_bounds().size.height.into();
            let max_y: f32 = this.chat_list.max_offset_for_scrollbar().y.into();
            let cur_y = this.chat_px_above();
            assert!(!this.chat_pinned_bottom, "around jump must stay unpinned");
            assert!(
                crate::ui::app::chat::scroll::is_row_settled_in_viewport(
                    item_top, item_h, cur_y, vp_h, max_y
                ),
                "around jump target #500 must settle visibly centered (top={item_top}, h={item_h}, cur_y={cur_y}, vp_h={vp_h}, max_y={max_y})"
            );
            assert!(
                this.older_asked.is_none() && this.newer_asked.is_none(),
                "settle window must block premature auto-pagination that shifts scroll"
            );
        });

        // 3. Toast notification click with msg_id routes directly to open_message instead of bottom.
        b.window.update(|this, _, _| {
            this.open_msg_toast_target(false, &room_id, None, Some(512));
        });
        for _ in 0..4 {
            b.frame(|_| {});
        }
        b.window.read(|this, _| {
            assert_eq!(this.jump_flash_msg.map(|f| f.0), Some(512));
            let idx = *this.chat_msg_indices.get(&512).expect("msg 512 indexed");
            let (item_top, item_h) = this.chat_row_px(idx).expect("msg 512 measured");
            let vp_h: f32 = this.chat_list.viewport_bounds().size.height.into();
            let max_y: f32 = this.chat_list.max_offset_for_scrollbar().y.into();
            let cur_y = this.chat_px_above();
            assert!(
                crate::ui::app::chat::scroll::is_row_settled_in_viewport(
                    item_top, item_h, cur_y, vp_h, max_y
                ),
                "toast click target #512 must settle visibly centered"
            );
        });
    });
}

#[test]
fn reactions_remeasure_on_wrap_and_scale_and_dismiss_picker() {
    on_big_stack(|| {
        let mut b = open_room_sized(12, 1100., 760.);
        let room_ch = b.window.read(|this, _| match &this.active_view {
            ActiveView::Room { channel_id, .. } => this.text_channel_for_room(channel_id).unwrap(),
            _ => panic!("expected room"),
        });

        // Baseline: message #12 has 1 reaction.
        b.frame(|this| {
            let last = this.messages.get_mut(&room_ch).unwrap().last_mut().unwrap();
            last.reactions = Some(vec![crate::protocol::Reaction {
                emoji: "👍".into(),
                by: vec!["me".into()],
            }]);
        });
        b.frame(|_| {});
        let (h_single, key_single) = b.window.read(|this, _| {
            let idx = *this.chat_msg_indices.get(&12).unwrap();
            let (_, h) = this.chat_row_px(idx).expect("msg 12 measured");
            (h, this.chat_list_rows[idx].1)
        });

        // Mutating count on the SAME reaction count (len still 1) must update ChatRow::key.
        b.frame(|this| {
            let last = this.messages.get_mut(&room_ch).unwrap().last_mut().unwrap();
            last.reactions.as_mut().unwrap()[0].by = (0..120).map(|i| format!("u{i}")).collect();
        });
        let key_wider_count = b.window.read(|this, _| {
            let idx = *this.chat_msg_indices.get(&12).unwrap();
            this.chat_list_rows[idx].1
        });
        assert_ne!(
            key_single, key_wider_count,
            "ChatRow::key must change when reaction counts grow so GPUI remeasures wrapping"
        );

        // Adding 14 distinct reactions forces multi-line wrap; row height must expand cleanly (zero clipping).
        b.frame(|this| {
            let emojis = [
                "👍", "❤️", "😂", "🔥", "🎉", "👀", "🚀", "🙏", "😎", "🤯", "💯", "✨", "👏", "🫶",
            ];
            let last = this.messages.get_mut(&room_ch).unwrap().last_mut().unwrap();
            last.reactions = Some(
                emojis
                    .iter()
                    .map(|e| crate::protocol::Reaction {
                        emoji: (*e).into(),
                        by: vec!["me".into(), "u2".into(), "u3".into()],
                    })
                    .collect(),
            );
            this.store.members_panel = true;
        });
        b.frame(|_| {});
        let h_wrapped = b.window.read(|this, _| {
            let idx = *this.chat_msg_indices.get(&12).unwrap();
            let (_, h) = this.chat_row_px(idx).expect("msg 12 wrapped measured");
            h
        });
        assert!(
            h_wrapped > h_single + 20.0,
            "multi-row reactions must expand measured row height instead of clipping (single={h_single}, wrapped={h_wrapped})"
        );

        // Picking an emoji reaction via apply_picked_emoji must dismiss modal, menu, and hover bar.
        b.window.update(|this, window, cx| {
            this.hovered_msg = Some((room_ch.clone(), 12));
            this.hovered_msg_row_active = true;
            this.react_target = Some((false, room_ch.clone(), 12));
            this.active_modal = Some(ModalKind::PickerBoard(BoardTab::Emoji));
            this.apply_picked_emoji("🔥", false, window, cx);
            assert!(this.active_modal.is_none(), "emoji picker modal must close after reacting");
            assert!(this.react_target.is_none(), "react_target must clear after reacting");
            assert!(this.hovered_msg.is_none(), "hover action bar must dismiss after reacting");
            assert!(this.open_menu.is_none(), "context menu must be closed after reacting");
        });
    });
}

#[test]
fn jump_to_message_survives_offline_queue_and_deleted_target_around() {
    on_big_stack(|| {
        let mut b = open_room_sized(12, 1100., 760.);
        let (room_id, room_ch) = b.window.read(|this, _| match &this.active_view {
            ActiveView::Room { channel_id, .. } => (
                channel_id.clone(),
                this.text_channel_for_room(channel_id).unwrap(),
            ),
            _ => panic!("expected room"),
        });

        // 1. Offline jump to an unloaded message defers into `pending_jump_msg` instead of wiping cached rows,
        // and executes automatically on `land_after_welcome` even without `pending_join_room`.
        b.window.update(|this, _, _| {
            this.rooms_synced = false;
            this.pending_join_room = None;
            this.open_message(&room_id, 999);
            assert_eq!(this.pending_jump_msg, Some((room_id.clone(), 999)));
            assert_eq!(this.messages.get(&room_ch).map(Vec::len), Some(12));
            assert!(this.around_in_flight.is_none());
            this.rooms_synced = true;
            this.land_after_welcome();
            assert!(this.pending_jump_msg.is_none(), "land_after_welcome must consume pending_jump_msg");
            assert_eq!(this.jump_to, Some((room_ch.clone(), 999)));
            assert_eq!(this.around_in_flight, Some((room_ch.clone(), 999)));
            assert_eq!(this.messages.get(&room_ch).map(Vec::len), Some(12), "rows stay visible until around arrives");
        });

        // 2. Empty `around` response (deleted target) never blanks already loaded messages.
        b.window.update(|this, _, cx| {
            this.around_in_flight = Some((room_ch.clone(), 99999));
            this.jump_to = Some((room_ch.clone(), 99999));
            this.on_history(room_ch.clone(), Vec::new(), false, false, Some(99999), None, None, cx);
            assert!(this.around_in_flight.is_none());
            assert!(this.jump_to.is_none());
            assert_eq!(
                this.messages.get(&room_ch).map(Vec::len),
                Some(12),
                "deleted-target empty around reply must not wipe loaded room history"
            );
        });
    });
}

#[test]
fn hover_frames_reuse_chat_member_and_mention_caches_and_invalidate_on_mutations() {
    on_big_stack(|| {
        let mut b = open_room_sized(40, 1280., 800.);
        let room_ch = b.window.read(|this, _| match &this.active_view {
            ActiveView::Room { channel_id, .. } => this.text_channel_for_room(channel_id).unwrap(),
            _ => panic!("expected room"),
        });

        // Turn on members panel and seed extra members so all 3 hot caches are exercised.
        b.frame(|this| {
            this.store.members_panel = true;
            for i in 0..64 {
                let id = format!("m{i}");
                let m: crate::protocol::Member = serde_json::from_value(serde_json::json!({
                    "id": id,
                    "name": format!("Member {i}"),
                    "online": i % 2 == 0,
                }))
                .expect("sample member");
                this.members.insert(id, m);
            }
        });
        b.frame(|_| {});

        let (rows_before, members_before, known_before) = b.window.read(|this, _| {
            let rows_rc = std::rc::Rc::clone(&this.chat_list_rows);
            let mem_rc = std::rc::Rc::clone(
                &this
                    .members_panel_cache
                    .as_ref()
                    .expect("members_panel_cache populated")
                    .rows,
            );
            let (_, known_rc) = this.known_mention_names_cached(std::iter::empty::<&str>());
            (rows_rc, mem_rc, known_rc)
        });

        // Simulating hover across rows must reuse cached Rc allocations (zero rebuilds).
        b.frame(|this| {
            this.hovered_msg = Some((room_ch.clone(), 40));
            this.hovered_msg_row_active = true;
        });
        b.frame(|this| {
            this.hovered_msg = Some((room_ch.clone(), 39));
            this.hovered_msg_row_active = true;
        });

        b.window.read(|this, _| {
            assert!(
                std::rc::Rc::ptr_eq(&rows_before, &this.chat_list_rows),
                "hover frames must reuse cached chat_list_rows via Rc::ptr_eq"
            );
            let mem_after = &this
                .members_panel_cache
                .as_ref()
                .expect("members_panel_cache still populated")
                .rows;
            assert!(
                std::rc::Rc::ptr_eq(&members_before, mem_after),
                "hover frames must reuse cached members_panel_cache rows"
            );
            let (_, known_after) = this.known_mention_names_cached(std::iter::empty::<&str>());
            assert!(
                std::rc::Rc::ptr_eq(&known_before, &known_after),
                "hover frames must reuse cached known_mention_names"
            );
        });

        // Mutating a message text must invalidate chat_list_rows cleanly.
        b.frame(|this| {
            let last = this.messages.get_mut(&room_ch).unwrap().last_mut().unwrap();
            last.text = "updated message text".into();
        });
        b.window.read(|this, _| {
            assert!(
                !std::rc::Rc::ptr_eq(&rows_before, &this.chat_list_rows),
                "message mutation must invalidate cached chat_list_rows"
            );
        });

        // Renaming a member must invalidate both members_panel_cache and known_mention_names.
        b.frame(|this| {
            this.members.get_mut("m0").unwrap().name = "Renamed Hero".into();
        });
        b.window.read(|this, _| {
            let mem_after = &this
                .members_panel_cache
                .as_ref()
                .expect("members_panel_cache rebuilt")
                .rows;
            assert!(
                !std::rc::Rc::ptr_eq(&members_before, mem_after),
                "member rename must invalidate members_panel_cache"
            );
            let (_, known_after) = this.known_mention_names_cached(std::iter::empty::<&str>());
            assert!(
                !std::rc::Rc::ptr_eq(&known_before, &known_after),
                "member rename must invalidate known_mention_names cache"
            );
            assert!(
                known_after.iter().any(|n| n == "Renamed Hero"),
                "rebuilt known_mention_names must include the renamed member"
            );
        });
    });
}

#[test]
fn recent_mentions_merge_read_and_remote_lines_without_duplicates() {
    on_big_stack(|| {
        let mut b = open_room(4);
        b.window.update(|this, window, cx| {
            this.members.insert("me".into(), serde_json::from_value(serde_json::json!({
                "id":"me", "name":"Ada Lee", "online":true, "player":true
            })).unwrap());
            this.inbox_tab = InboxTab::Mentions;
            this.inbox_open = true;
            this.refresh_inbox_mentions();
            let q = this.inbox_mentions.as_ref().unwrap().1.clone();
            assert_eq!(q, r#"mentions:"Ada Lee""#);
            let mut older = line(12, 1, 100);
            older.text = "Hi @Ada Lee".into();
            let mut newer = line(14, 2, 200);
            newer.text = "Thanks @Ada Lee".into();
            this.messages.get_mut(ROOM).unwrap().push(newer.clone());
            this.on_net_event(NetEvent::Found {
                q, messages: vec![older, newer], more: false, words: vec![], before: None, sort: None,
            }, window, cx);
            assert!(this.room_mentions.is_empty());
            assert_eq!(this.recent_mentions().iter().map(|(_, _, m)| m.id).collect::<Vec<_>>(), [14, 12]);
            this.active_server_url = "https://another.example".into();
            this.messages.clear();
            assert!(this.recent_mentions().is_empty());
        });
    });
}

#[test]
fn live_room_edit_refreshes_the_visible_row_and_recent_mentions() {
    on_big_stack(|| {
        let mut b = open_room(20);
        b.frame(|this| {
            let last = this.messages.get_mut(ROOM).unwrap().last_mut().unwrap();
            last.text = "ancienne signature".into();
            this.inbox_mentions = Some((this.active_server_url.clone(), "mentions".into(), vec![last.clone()]));
            this.msg_search_found = Some(MsgSearchFound { messages: vec![last.clone()], more: false, words: vec![] });
        });
        assert!(b.row_on_screen("ancienne signature"));
        b.window.update(|this, window, cx| {
            let mut message = this.messages[ROOM].last().unwrap().clone();
            message.text = "texte corrigé".into();
            message.edited = Some(message.at + 100);
            this.on_net_event(NetEvent::Edited { channel: ROOM.into(), message }, window, cx);
            cx.notify();
        });
        assert!(b.row_on_screen("texte corrigé"));
        assert!(!b.row_on_screen("ancienne signature"));
        b.window.read(|this, _| {
            assert_eq!(this.inbox_mentions.as_ref().unwrap().2[0].text, "texte corrigé");
            assert_eq!(this.msg_search_found.as_ref().unwrap().messages[0].text, "texte corrigé");
        });
    });
}
