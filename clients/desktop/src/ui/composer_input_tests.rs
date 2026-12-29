use super::{ChatInputView, EditableTextState, StringStorage, clamp_composer_scroll_y, load_rooftop_fonts};
use gpui::{AppContext, Context, Entity, EntityInputHandler, Focusable, IntoElement, ParentElement, Render, Styled, TestApp, Window, div, px};
use std::sync::Arc;

#[test]
fn composer_scroll_solver_is_idempotent_and_never_oscillates() {
    // Content fits within viewport -> always 0
    assert_eq!(clamp_composer_scroll_y(42.0, 20.0, 40.0, 260.0, 0.0), 0.0);

    // Caret at bottom of 20-line document (content_h = 416, viewport = 260, max_scroll = 156)
    let y1 = clamp_composer_scroll_y(0.0, 388.0, 408.0, 260.0, 156.0);
    assert!((y1 - 148.0).abs() < 1e-4, "expected 148.0, got {y1}");
    // Repeated passes with the same inputs must be strictly idempotent (zero oscillation)
    let mut y = y1;
    for _ in 0..20 {
        let next = clamp_composer_scroll_y(y, 388.0, 408.0, 260.0, 156.0);
        assert_eq!(next, y, "scroll solver oscillated: {y} -> {next}");
        y = next;
    }

    // Caret moves above visible region -> scrolls up cleanly and stays idempotent
    let y_up = clamp_composer_scroll_y(y, 8.0, 28.0, 260.0, 156.0);
    assert!((y_up - 8.0).abs() < 1e-4, "expected 8.0, got {y_up}");
    assert_eq!(clamp_composer_scroll_y(y_up, 8.0, 28.0, 260.0, 156.0), y_up);

    // Caret past max_scroll clamps cleanly to max_scroll
    let y_max = clamp_composer_scroll_y(0.0, 400.0, 420.0, 260.0, 156.0);
    assert!((y_max - 156.0).abs() < 1e-4, "expected 156.0, got {y_max}");
    assert_eq!(clamp_composer_scroll_y(y_max, 400.0, 420.0, 260.0, 156.0), y_max);
}

#[test]
fn composer_long_unbroken_and_multiline_scroll_converges_without_oscillation() {
    let mut app = TestApp::with_text_system_and_assets(
        Arc::new(gpui_ce_parley::ParleyTextSystem::without_system_fonts()),
        Arc::new(crate::assets::RooftopAssets),
    );
    app.update(load_rooftop_fonts);

    struct Host {
        view: Entity<ChatInputView>,
    }
    impl Render for Host {
        fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
            div()
                .font_family("Barlow")
                .w(px(500.))
                .h(px(400.))
                .flex()
                .flex_col()
                .justify_end()
                .child(
                    div()
                        .w_full()
                        .min_h(px(44.))
                        .flex()
                        .items_end()
                        .gap(px(4.))
                        .child(div().flex_1().min_w_0().child(self.view.clone()))
                        .child(div().flex_shrink_0().w(px(140.)).h(px(34.))),
                )
        }
    }

    let mut input_entity = None;
    let mut view_entity = None;
    let mut window = app.open_window(|_window, cx| {
        let input = cx.new(|cx| EditableTextState::new(StringStorage::default(), cx));
        input_entity = Some(input.clone());
        let view = cx.new(|cx| ChatInputView::new(input.clone(), cx));
        view_entity = Some(view.clone());
        Host { view }
    });
    let input = input_entity.unwrap();
    let view = view_entity.unwrap();
    window.draw();
    window.update(|_host, window, cx| {
        window.focus(&input.focus_handle(cx), cx);
    });
    window.draw();

    // 1. Very long unbroken string (264 chars, no spaces)
    let unbroken = format!("aze^fkazefkeza{}", "e".repeat(250));
    window.update(|_host, window, cx| {
        input.update(cx, |state, cx| {
            state.replace_text_in_range(None, &unbroken, window, cx);
        });
    });
    window.draw();
    window.draw();
    let (base_bounds, base_offset) = window.read(|_host, cx| {
        let sh = &view.read(cx).scroll_handle;
        (sh.bounds().size, sh.offset())
    });
    assert!(f32::from(base_bounds.width) <= 360.0, "width blew out: {:?}", base_bounds);
    assert!(
        f32::from(base_bounds.height) >= 36.0 && f32::from(base_bounds.height) <= 260.0,
        "height out of [36, 260]: {:?}",
        base_bounds
    );
    for _ in 0..8 {
        window.update(|_host, _window, cx| {
            view.update(cx, |_, cx| cx.notify());
        });
        window.draw();
        let (sz, off) = window.read(|_host, cx| {
            let sh = &view.read(cx).scroll_handle;
            (sh.bounds().size, sh.offset())
        });
        assert_eq!(sz, base_bounds, "unbroken line bounds oscillated");
        assert_eq!(off, base_offset, "unbroken line scroll offset oscillated");
    }

    // 2. Long multi-line text exceeding max_h(260) -> must scroll down to caret and stabilize
    window.update(|_host, _window, cx| {
        input.update(cx, |s, cx| s.emplace("", cx));
    });
    window.draw();
    let mut multiline = String::new();
    for i in 0..22 {
        multiline.push_str(&format!("Line {i} with enough words to fill the composer\n"));
    }
    window.update(|_host, window, cx| {
        input.update(cx, |state, cx| {
            state.replace_text_in_range(None, &multiline, window, cx);
        });
    });
    // Frame 1 lays out the new text; Frame 2 runs on_next_frame caret scroll; Frame 3 renders scrolled.
    window.draw();
    window.draw();
    window.draw();
    let (ml_bounds, ml_offset, ml_max) = window.read(|_host, cx| {
        let sh = &view.read(cx).scroll_handle;
        (sh.bounds().size, sh.offset(), sh.max_offset())
    });
    assert!(
        (f32::from(ml_bounds.height) - 260.0).abs() < 1.0,
        "expected clamped max_h=260, got {:?}",
        ml_bounds
    );
    assert!(f32::from(ml_max.y) > 100.0, "expected vertical overflow, got {:?}", ml_max);
    assert!(
        f32::from(ml_offset.y) < -50.0,
        "expected scroll_y to follow caret downward, got {:?}",
        ml_offset
    );
    // Repeated layout/draw passes must stay strictly stable (zero vertical jumping/oscillation)
    for _ in 0..8 {
        window.update(|_host, _window, cx| {
            view.update(cx, |_, cx| cx.notify());
        });
        window.draw();
        let (sz, off) = window.read(|_host, cx| {
            let sh = &view.read(cx).scroll_handle;
            (sh.bounds().size, sh.offset())
        });
        assert_eq!(sz, ml_bounds, "multiline bounds oscillated");
        assert_eq!(off, ml_offset, "multiline scroll_y oscillated");
    }
}

#[test]
fn inline_msg_edit_view_stays_stable_on_long_multiline_message_and_mid_text_mentions() {
    let mut app = TestApp::with_text_system_and_assets(
        Arc::new(gpui_ce_parley::ParleyTextSystem::without_system_fonts()),
        Arc::new(crate::assets::RooftopAssets),
    );
    app.update(load_rooftop_fonts);

    struct EditHost {
        view: Entity<ChatInputView>,
    }
    impl Render for EditHost {
        fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
            div()
                .font_family("Barlow")
                .w(px(560.))
                .h(px(480.))
                .flex()
                .flex_col()
                .p(px(12.))
                .child(div().w_full().min_w_0().child(self.view.clone()))
        }
    }

    let mut input_entity = None;
    let mut view_entity = None;
    let mut window = app.open_window(|_window, cx| {
        let input = cx.new(|cx| EditableTextState::new(StringStorage::default(), cx));
        input_entity = Some(input.clone());
        let view = cx.new(|cx| ChatInputView::new_for_edit(input.clone(), cx));
        view_entity = Some(view.clone());
        EditHost { view }
    });
    let input = input_entity.unwrap();
    let view = view_entity.unwrap();
    window.draw();

    // 1. Short 1-line edit starts compact (<= 48px) and grows when newlines are inserted.
    window.update(|_host, window, cx| {
        window.focus(&input.focus_handle(cx), cx);
        input.update(cx, |s, cx| {
            s.emplace("hello", cx);
            s.move_to(5, cx);
        });
        view.update(cx, |v, cx| v.reset_scroll(cx));
    });
    window.draw();
    window.draw();
    let short_sz = window.read(|_host, cx| view.read(cx).scroll_handle.bounds().size);
    assert!(
        f32::from(short_sz.height) >= 36.0 && f32::from(short_sz.height) <= 52.0,
        "1-line inline edit should stay compact, got {:?}",
        short_sz
    );

    // 2. Long 14-line message with accents & bullets clamps cleanly at max_h=220 and never oscillates.
    let long_msg = "Salut l'équipe,\n\nOn a préparé la nouvelle mise à jour des salons vocaux pour que chacun garde ses réglages audio.\n\nLes modules déjà basculés sur la nouvelle architecture :\n- Alice : AudioEngine, EchoGuard, SpatialMix (v1.5.0), NoiseGate (v1.5.0), Gain, Presets\n- Bob : ScreenCapture, FramePacer\n- Claire : ChatSearch, Presence\n\nEst-ce que vous pouvez vérifier vos branches locales depuis le dépôt principal et relancer la suite de tests ?\n\nPetit rappel : si votre client de test était connecté au serveur de préproduction, pensez à déconnecter puis reconnecter.";
    window.update(|_host, _window, cx| {
        let end = long_msg.len();
        input.update(cx, |s, cx| {
            s.emplace(long_msg, cx);
            s.move_to(end, cx);
        });
        view.update(cx, |v, cx| v.reset_scroll(cx));
    });
    window.draw();
    window.draw();
    window.draw();

    let (base_sz, _base_off, max_off) = window.read(|_host, cx| {
        let sh = &view.read(cx).scroll_handle;
        (sh.bounds().size, sh.offset(), sh.max_offset())
    });
    assert!(
        (f32::from(base_sz.height) - 220.0).abs() < 1.0,
        "inline edit viewport must clamp at max_h=220, got {:?}",
        base_sz
    );
    assert!(f32::from(max_off.y) > 20.0, "expected vertical overflow for long edit");

    // 3. Mid-text @mention edit + toggling mention_open must not oscillate bounds or scroll_y.
    let edited = long_msg.replacen("- Alice :", "- @Alice :", 1);
    let caret = edited.find("@Alice ").unwrap() + "@Alice ".len();
    window.update(|_host, _window, cx| {
        input.update(cx, |s, cx| {
            s.emplace(&edited, cx);
            s.move_to(caret, cx);
        });
        view.update(cx, |v, cx| {
            v.sync(
                "Modifier le message",
                1.0,
                true,
                true,
                true,
                gpui::rgb(0xF7F7FA),
                gpui::rgb(0xA2A2B2),
                gpui::rgba(0x6554FA55),
                cx,
            );
        });
    });
    window.draw();
    window.draw();
    let (mid_sz, mid_off) = window.read(|_host, cx| {
        let sh = &view.read(cx).scroll_handle;
        (sh.bounds().size, sh.offset())
    });
    assert_eq!(mid_sz, base_sz);
    for _ in 0..8 {
        window.update(|_host, _window, cx| {
            view.update(cx, |_, cx| cx.notify());
        });
        window.draw();
        let (sz, off) = window.read(|_host, cx| {
            let sh = &view.read(cx).scroll_handle;
            (sh.bounds().size, sh.offset())
        });
        assert_eq!(sz, mid_sz, "inline edit bounds oscillated across redraws");
        assert_eq!(off, mid_off, "inline edit scroll_y oscillated across redraws");
    }

    // 4. Switching back to a short message + reset_scroll clears scroll offset cleanly.
    window.update(|_host, _window, cx| {
        input.update(cx, |s, cx| {
            s.emplace("court", cx);
            s.move_to(5, cx);
        });
        view.update(cx, |v, cx| v.reset_scroll(cx));
    });
    window.draw();
    window.draw();
    let (reset_sz, reset_off) = window.read(|_host, cx| {
        let sh = &view.read(cx).scroll_handle;
        (sh.bounds().size, sh.offset())
    });
    assert!(f32::from(reset_sz.height) <= 52.0, "reset edit should shrink back, got {:?}", reset_sz);
    assert!((f32::from(reset_off.y)).abs() < 0.5, "reset edit scroll_y must be 0, got {:?}", reset_off);
}

#[test]
fn composer_multiline_paste_wraps_without_clip_or_flicker_across_redraws() {
    use gpui::InteractiveElement;

    let mut app = TestApp::with_text_system_and_assets(
        Arc::new(gpui_ce_parley::ParleyTextSystem::without_system_fonts()),
        Arc::new(crate::assets::RooftopAssets),
    );
    app.update(load_rooftop_fonts);

    // Intentionally omit `w_full()` on outer wrappers to exercise Taffy's dual
    // `Definite(w)` + `MaxContent` layout probes that previously flip-flopped wrapping.
    struct Host {
        view: Entity<ChatInputView>,
    }
    impl Render for Host {
        fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
            div()
                .font_family("Barlow")
                .w(px(1050.))
                .h(px(600.))
                .flex()
                .flex_col()
                .justify_end()
                .child(
                    div()
                        .relative()
                        .px(px(14.))
                        .pb(px(12.))
                        .pt(px(4.))
                        .flex()
                        .flex_col()
                        .gap(px(5.))
                        .child(
                            div()
                                .id("say-composer-box")
                                .min_h(px(44.))
                                .pt(px(4.))
                                .pr(px(4.))
                                .pb(px(4.))
                                .flex()
                                .items_end()
                                .gap(px(4.))
                                .child(div().flex_1().min_w_0().child(self.view.clone()))
                                .child(div().flex_shrink_0().w(px(230.)).h(px(34.))),
                        ),
                )
        }
    }

    let mut input_entity = None;
    let mut view_entity = None;
    let mut window = app.open_window(|_window, cx| {
        let input = cx.new(|cx| EditableTextState::new(StringStorage::default(), cx));
        input_entity = Some(input.clone());
        let view = cx.new(|cx| ChatInputView::new(input.clone(), cx));
        view_entity = Some(view.clone());
        Host { view }
    });
    let input = input_entity.unwrap();
    let view = view_entity.unwrap();
    window.draw();
    window.update(|_host, window, cx| {
        window.focus(&input.focus_handle(cx), cx);
    });
    window.draw();

    let pasted = "¡Hola, equipo de desarrollo! 👋\nMe gustaría hacer una sugerencia: ¿sería posible añadir soporte para el idioma español en la interfaz del programa?\nCreo que esto supondría una gran mejora para los usuarios hispanohablantes, permitiendo que muchas más personas disfruten del programa y se sientan más cómodas sin tener que depender del inglés.\nEspero que tengan en cuenta esta sugerencia para una futura actualización.\n¡Muchas gracias por su arduo trabajo y por seguir mejorando el programa continuamente! 😊";
    window.update(|_host, window, cx| {
        input.update(cx, |state, cx| {
            state.replace_text_in_range(None, pasted, window, cx);
        });
    });

    let line2_end = pasted.find("programa?").unwrap() + "programa?".len();
    let line2_end_u16 = pasted[..line2_end].encode_utf16().count();
    let line3_end = pasted.find("inglés.").unwrap() + "inglés.".len();
    let line3_end_u16 = pasted[..line3_end].encode_utf16().count();

    let mut positions = Vec::new();
    for _ in 0..8 {
        window.draw();
        let (b2, b3, box_w) = window.update(|_host, window, cx| {
            let b2 = input.update(cx, |state, cx| {
                gpui::EntityInputHandler::bounds_for_range(
                    state,
                    line2_end_u16..line2_end_u16,
                    gpui::Bounds::default(),
                    window,
                    cx,
                )
            });
            let b3 = input.update(cx, |state, cx| {
                gpui::EntityInputHandler::bounds_for_range(
                    state,
                    line3_end_u16..line3_end_u16,
                    gpui::Bounds::default(),
                    window,
                    cx,
                )
            });
            let w = f32::from(view.read(cx).scroll_handle.bounds().size.width);
            (b2.expect("line 2 bounds"), b3.expect("line 3 bounds"), w)
        });
        let pos = (
            f32::from(b2.origin.x),
            f32::from(b2.origin.y),
            f32::from(b3.origin.x),
            f32::from(b3.origin.y),
        );
        assert!(
            pos.0 < box_w && pos.2 < box_w,
            "wrapped text clipped past box width {box_w:.1}: {pos:?}"
        );
        positions.push(pos);
        window.update(|_host, _window, cx| {
            view.update(cx, |_, cx| cx.notify());
        });
    }
    for (frame, &pos) in positions.iter().enumerate().skip(1) {
        assert_eq!(pos, positions[0], "frame {frame}: wrapped text flickered: {positions:?}");
    }
}

#[test]
fn mention_up_and_down_arrows_work_immediately_without_key_context_sync_race() {
    use super::{ChatMentionNext, ChatMentionPrev};
    use gpui::{InteractiveElement, KeyBinding};
    use gpui_ce_elements::editable_text::actions::{self as edit_actions, DEFAULT_INPUT_CONTEXT};

    let mut app = TestApp::with_text_system_and_assets(
        Arc::new(gpui_ce_parley::ParleyTextSystem::without_system_fonts()),
        Arc::new(crate::assets::RooftopAssets),
    );
    app.update(|cx| {
        load_rooftop_fonts(cx);
        cx.bind_keys([
            KeyBinding::new("up", edit_actions::NavUp, Some(DEFAULT_INPUT_CONTEXT)),
            KeyBinding::new("down", edit_actions::NavDown, Some(DEFAULT_INPUT_CONTEXT)),
            KeyBinding::new("up", ChatMentionPrev, Some("ChatComposer && EditableText")),
            KeyBinding::new("down", ChatMentionNext, Some("ChatComposer && EditableText")),
            KeyBinding::new("up", ChatMentionPrev, Some("ChatMentionOpen && ChatComposer && EditableText")),
            KeyBinding::new("down", ChatMentionNext, Some("ChatMentionOpen && ChatComposer && EditableText")),
        ]);
    });

    struct Host {
        view: Entity<ChatInputView>,
        events: std::rc::Rc<std::cell::RefCell<Vec<&'static str>>>,
    }
    impl Render for Host {
        fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            let ev_prev = self.events.clone();
            let ev_next = self.events.clone();
            div()
                .w(px(500.))
                .h(px(200.))
                .on_action(cx.listener(move |_this, _: &ChatMentionPrev, _w, _cx| {
                    ev_prev.borrow_mut().push("prev");
                }))
                .on_action(cx.listener(move |_this, _: &ChatMentionNext, _w, _cx| {
                    ev_next.borrow_mut().push("next");
                }))
                .child(self.view.clone())
        }
    }

    let events = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let mut input_entity = None;
    let ev_init = events.clone();
    let mut window = app.open_window(|_window, cx| {
        let input = cx.new(|cx| EditableTextState::new(StringStorage::default(), cx));
        input_entity = Some(input.clone());
        let view = cx.new(|cx| ChatInputView::new(input.clone(), cx));
        Host { view, events: ev_init }
    });
    let input = input_entity.unwrap();
    window.draw();
    // Focus & type `@` WITHOUT syncing `mention_open = true` into `ChatInputView` yet:
    // both Up and Down must still route through ChatMentionPrev/ChatMentionNext immediately.
    window.update(|_host, window, cx| {
        window.focus(&input.focus_handle(cx), cx);
        input.update(cx, |s, cx| s.emplace("@", cx));
    });
    window.draw();

    window.simulate_keystroke("down");
    window.simulate_keystroke("up");
    window.simulate_keystroke("up");
    assert_eq!(*events.borrow(), vec!["next", "prev", "prev"]);
}

#[test]
fn emoji_inserts_on_same_line_after_sanitized_paste_and_at_caret() {
    let mut app = TestApp::with_text_system_and_assets(
        Arc::new(gpui_ce_parley::ParleyTextSystem::without_system_fonts()),
        Arc::new(crate::assets::RooftopAssets),
    );
    app.update(load_rooftop_fonts);

    struct Host {
        view: Entity<ChatInputView>,
    }
    impl Render for Host {
        fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
            div().w(px(500.)).h(px(200.)).child(self.view.clone())
        }
    }

    let mut input_entity = None;
    let mut window = app.open_window(|_window, cx| {
        let input = cx.new(|cx| EditableTextState::new(StringStorage::default(), cx));
        input_entity = Some(input.clone());
        let view = cx.new(|cx| ChatInputView::new(input.clone(), cx));
        Host { view }
    });
    let input = input_entity.unwrap();
    window.draw();
    window.update(|_host, window, cx| {
        window.focus(&input.focus_handle(cx), cx);
        let pasted = crate::ui::app::chat::attachments::sanitize_pasted_chat_text(
            "Una vez más, tengo una sonrisa. \r\n",
        );
        input.update(cx, |s, cx| {
            gpui::EntityInputHandler::replace_text_in_range(s, None, &pasted, window, cx);
            gpui::EntityInputHandler::replace_text_in_range(s, None, "😊", window, cx);
        });
    });
    let text = window.read(|_host, cx| input.read(cx).as_str().to_string());
    assert_eq!(text, "Una vez más, tengo una sonrisa. 😊");
    assert!(!text.contains('\n'), "emoji must stay on the same line");

    // Moving caret to start and inserting another emoji inserts at caret rather than end.
    window.update(|_host, window, cx| {
        input.update(cx, |s, cx| {
            s.move_to(0, cx);
            gpui::EntityInputHandler::replace_text_in_range(s, None, "👋 ", window, cx);
        });
    });
    let text2 = window.read(|_host, cx| input.read(cx).as_str().to_string());
    assert_eq!(text2, "👋 Una vez más, tengo una sonrisa. 😊");
}

#[test]
fn inline_edit_up_arrow_moves_caret_and_never_triggers_edit_last_when_main_composer_is_empty() {
    use super::ChatMentionPrev;
    use gpui::{InteractiveElement, KeyBinding};
    use gpui_ce_elements::editable_text::actions::{self as edit_actions, DEFAULT_INPUT_CONTEXT};

    let mut app = TestApp::with_text_system_and_assets(
        Arc::new(gpui_ce_parley::ParleyTextSystem::without_system_fonts()),
        Arc::new(crate::assets::RooftopAssets),
    );
    app.update(|cx| {
        load_rooftop_fonts(cx);
        cx.bind_keys([
            KeyBinding::new("up", edit_actions::NavUp, Some(DEFAULT_INPUT_CONTEXT)),
            KeyBinding::new("up", ChatMentionPrev, Some("ChatEditComposer && EditableText")),
        ]);
    });

    struct Host {
        main_input: Entity<EditableTextState>,
        edit_view: Entity<ChatInputView>,
        edit_last_called: std::rc::Rc<std::cell::Cell<bool>>,
    }
    impl Render for Host {
        fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            let edit_last_called = self.edit_last_called.clone();
            div()
                .w(px(500.))
                .h(px(240.))
                .on_action(cx.listener(move |this, _: &ChatMentionPrev, window, cx| {
                    let main_chat_focused = this.main_input.focus_handle(cx).is_focused(window);
                    if main_chat_focused {
                        edit_last_called.set(true);
                    } else {
                        window.dispatch_action(Box::new(edit_actions::NavUp), cx);
                    }
                }))
                .child(self.edit_view.clone())
        }
    }

    let edit_last_called = std::rc::Rc::new(std::cell::Cell::new(false));
    let mut edit_input_entity = None;
    let flag = edit_last_called.clone();
    let mut window = app.open_window(|_window, cx| {
        let main_input = cx.new(|cx| EditableTextState::new(StringStorage::default(), cx));
        let edit_input = cx.new(|cx| EditableTextState::new(StringStorage::default(), cx));
        edit_input_entity = Some(edit_input.clone());
        let edit_view = cx.new(|cx| ChatInputView::new_for_edit(edit_input, cx));
        Host {
            main_input,
            edit_view,
            edit_last_called: flag,
        }
    });
    let edit_input = edit_input_entity.unwrap();
    window.draw();
    window.update(|_host, window, cx| {
        window.focus(&edit_input.focus_handle(cx), cx);
        edit_input.update(cx, |s, cx| {
            s.emplace("line one\nline two", cx);
            s.move_to("line one\nline two".len(), cx);
        });
    });
    window.draw();

    window.simulate_keystroke("up");
    assert!(
        !edit_last_called.get(),
        "Up inside inline edit must never hijack into main composer edit_last_own_line"
    );
    let caret = window.update(|_host, window, cx| {
        edit_input.update(cx, |s, cx| {
            gpui::EntityInputHandler::selected_text_range(s, true, window, cx)
                .map(|sel| sel.range.end)
        })
    });
    assert!(
        caret.is_some_and(|pos| pos <= "line one".len()),
        "Up inside multi-line inline edit must move caret onto line one, got {caret:?}"
    );
}

/// Regression test: typing or backspacing a long unbroken string (no spaces) past
/// the composer width must pan smoothly so the caret stays visible instead of clipping off the
/// right edge and looking frozen, then snap back cleanly to x=0 once the text fits again.
#[test]
fn composer_unbroken_typing_and_backspace_keeps_caret_visible_and_resets_pan() {
    let mut app = TestApp::with_text_system_and_assets(
        Arc::new(gpui_ce_parley::ParleyTextSystem::without_system_fonts()),
        Arc::new(crate::assets::RooftopAssets),
    );
    app.update(load_rooftop_fonts);

    struct Host {
        view: Entity<ChatInputView>,
    }
    impl Render for Host {
        fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
            div()
                .font_family("Barlow")
                .w(px(420.))
                .h(px(240.))
                .flex()
                .flex_col()
                .justify_end()
                .child(div().w_full().min_w_0().child(self.view.clone()))
        }
    }

    let mut input_entity = None;
    let mut view_entity = None;
    let mut window = app.open_window(|_window, cx| {
        let input = cx.new(|cx| EditableTextState::new(StringStorage::default(), cx));
        input_entity = Some(input.clone());
        let view = cx.new(|cx| ChatInputView::new(input.clone(), cx));
        view_entity = Some(view.clone());
        Host { view }
    });
    let input = input_entity.unwrap();
    let view = view_entity.unwrap();
    window.draw();

    // 1. Insert 140 unbroken chars (exceeds 420px width) with caret at the end.
    let long = "q".repeat(140);
    window.update(|_host, window, cx| {
        window.focus(&input.focus_handle(cx), cx);
        input.update(cx, |s, cx| {
            s.emplace(&long, cx);
            s.move_to(long.len(), cx);
        });
    });
    window.draw();
    window.draw();

    let (vp_bounds, caret_bounds) = window.update(|_host, window, cx| {
        let vp_bounds = view.read(cx).scroll_handle.bounds();
        let b = input.update(cx, |s, cx| {
            let end = s.as_str().encode_utf16().count();
            gpui::EntityInputHandler::bounds_for_range(s, end..end, gpui::Bounds::default(), window, cx)
        });
        (vp_bounds, b)
    });
    let cb = caret_bounds.expect("caret bounds must exist for long unbroken string");
    let vp_left = f32::from(vp_bounds.origin.x);
    let vp_right = vp_left + f32::from(vp_bounds.size.width);
    let caret_x = f32::from(cb.origin.x);
    assert!(
        caret_x >= vp_left && caret_x <= vp_right,
        "caret at end of 140-char unbroken string must remain inside viewport [{vp_left}, {vp_right}], got x={caret_x}"
    );

    // 2. Delete back down to 8 chars: pan resets cleanly and caret stays inside viewport.
    window.update(|_host, _window, cx| {
        input.update(cx, |s, cx| {
            s.emplace("qqqqqqqq", cx);
            s.move_to(8, cx);
        });
    });
    window.draw();
    window.draw();

    let short_cb = window
        .update(|_host, window, cx| {
            input.update(cx, |s, cx| {
                let end = s.as_str().encode_utf16().count();
                gpui::EntityInputHandler::bounds_for_range(s, end..end, gpui::Bounds::default(), window, cx)
            })
        })
        .expect("caret bounds after backspacing");
    let short_x = f32::from(short_cb.origin.x);
    assert!(
        short_x > 0.0 && short_x < 120.0,
        "after backspacing to 8 chars, horizontal pan must reset so caret sits near left edge, got x={short_x}"
    );
}

#[test]
fn composer_trigger_detection_stays_caret_local_for_urls_and_punctuation() {
    use super::has_active_composer_trigger;

    let spanish = "Me gustaría hacer una sugerencia: ¿sería posible añadir soporte?";
    assert_eq!(
        has_active_composer_trigger(spanish, spanish.len(), true, true),
        (false, false, false),
        "colon punctuation earlier in a long draft must never fire full-app autocomplete redraws"
    );
    let with_url_and_email = "Check https://rooftop.gg/i/hub and write to dev@rooftop.gg today";
    assert_eq!(
        has_active_composer_trigger(with_url_and_email, with_url_and_email.len(), true, true),
        (false, false, false)
    );
    assert_eq!(
        has_active_composer_trigger("hello @Ay", "hello @Ay".len(), true, true),
        (true, false, false)
    );
    assert_eq!(
        has_active_composer_trigger("see #gen", "see #gen".len(), true, true),
        (false, true, false)
    );
    assert_eq!(
        has_active_composer_trigger("fire :fi", "fire :fi".len(), true, true),
        (false, false, true)
    );
}


#[test]
fn macos_app_menus_registers_window_and_edit_menus() {
    let menus = super::launch::macos_app_menus();
    let names: Vec<&str> = menus.iter().map(|m| m.name.as_ref()).collect();
    // macOS Sequoia requires a registered "Window" menu (`NSApp.setWindowsMenu`) for Fn+Ctrl+C / Fn+Ctrl+F tiling.
    assert!(names.contains(&"Rooftop"), "missing Rooftop app menu: {names:?}");
    assert!(names.contains(&"Edit"), "missing Edit menu: {names:?}");
    assert!(names.contains(&"Window"), "missing Window menu: {names:?}");
}

#[test]
fn macos_dist_bundle_is_not_classified_as_a_game() {
    let dist_mac = include_str!("../../tools/dist-mac.sh");
    assert!(
        !dist_mac.contains("public.app-category.games"),
        "macOS Info.plist must never declare public.app-category.games (triggers Game Mode / Game Center)"
    );
    assert!(
        dist_mac.contains("public.app-category.social-networking"),
        "macOS Info.plist must declare public.app-category.social-networking"
    );
}

#[test]
fn macos_text_editing_shortcuts_delete_words_and_lines() {
    let launch_src = include_str!("launch.rs");
    for key in [
        "alt-backspace",
        "alt-delete",
        "cmd-backspace",
        "cmd-delete",
        "alt-left",
        "alt-right",
        "alt-shift-left",
        "alt-shift-right",
        "cmd-left",
        "cmd-right",
        "cmd-up",
        "cmd-down",
    ] {
        assert!(
            launch_src.contains(&format!("\"{key}\"")),
            "launch.rs missing standard macOS text-editing keybinding: {key}"
        );
    }

    // Verify focused EditableTextState executes DeleteWordLeft (Option+Backspace) and
    // DeleteToLineStart (Command+Backspace) cleanly on multi-line feedback/composer text.
    let mut app = TestApp::with_text_system_and_assets(
        Arc::new(gpui_ce_parley::ParleyTextSystem::without_system_fonts()),
        Arc::new(crate::assets::RooftopAssets),
    );
    app.update(load_rooftop_fonts);
    struct Wrap {
        view: Entity<ChatInputView>,
    }
    impl Render for Wrap {
        fn render(&mut self, _w: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
            div().font_family("Barlow").w(px(400.)).h(px(120.)).child(self.view.clone())
        }
    }
    let mut input_entity = None;
    let mut window = app.open_window(|_window, cx| {
        let input = cx.new(|cx| EditableTextState::new(StringStorage::default(), cx));
        input_entity = Some(input.clone());
        let view = cx.new(|cx| ChatInputView::new(input, cx));
        Wrap { view }
    });
    let input = input_entity.unwrap();
    window.draw();
    window.update(|_host, window, cx| {
        window.focus(&input.focus_handle(cx), cx);
        input.update(cx, |state, cx| {
            state.replace_text_in_range(None, "first line\nhello world test", window, cx);
        });
    });
    window.draw();

    // Option+Backspace -> DeleteWordLeft removes "test"
    window.update(|_host, window, cx| {
        window.dispatch_action(Box::new(gpui_ce_elements::editable_text::actions::DeleteWordLeft), cx);
    });
    let after_word = window.read(|_host, cx| input.read(cx).as_str().to_string());
    assert_eq!(after_word, "first line\nhello world ");

    // Command+Backspace -> DeleteToLineStart clears the current line, leaving "first line\n"
    window.update(|_host, window, cx| {
        window.dispatch_action(Box::new(gpui_ce_elements::editable_text::actions::DeleteToLineStart), cx);
    });
    let after_line = window.read(|_host, cx| input.read(cx).as_str().to_string());
    assert_eq!(after_line, "first line\n");
}
