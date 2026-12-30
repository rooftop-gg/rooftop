//! What the window does with keys, mouse buttons, menu actions and dropped files, wherever the focus is.
use crate::ui::*;

/// Hooks every window-wide listener onto the shell root, in the order they always had.
pub(super) fn with_shell_listeners(root: gpui::Div, cx: &mut Context<RooftopApp>) -> gpui::Div {
    let root = with_file_drop_listeners(root, cx);
    let root = with_window_actions(root, cx);
    let root = with_escape_action(root, cx);
    let root = root.capture_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
        this.in_window_pending_mod = None;
        if let Some(target) = this.hotkey_capture {
            this.hotkey_capture_pending_mod = None;
            capture_hotkey_key_down(this, target, ev, cx);
            cx.stop_propagation();
        }
    }));
    let root = root.capture_any_mouse_down(cx.listener(|this, ev: &gpui::MouseDownEvent, _, cx| {
        this.in_window_pending_mod = None;
        let Some(target) = this.hotkey_capture else {
            return;
        };
        let key = match ev.button {
            MouseButton::Navigate(gpui::NavigationDirection::Back) => "mouse4",
            MouseButton::Navigate(gpui::NavigationDirection::Forward) => "mouse5",
            MouseButton::Middle => "mouse3",
            _ => return,
        };
        this.hotkey_capture_pending_mod = None;
        let held = ev.modifiers;
        let chord = crate::ptt::chord_from_parts(key, held.control, held.shift, held.alt, held.platform);
        bind_captured_hotkey(this, target, key, &chord, cx);
        cx.stop_propagation();
    }));
    let root = root.on_modifiers_changed(cx.listener(|this, ev: &gpui::ModifiersChangedEvent, window, cx| {
        shell_modifiers_changed(this, ev, window, cx);
    }));
    let root = root.on_key_down(cx.listener(|this, ev: &KeyDownEvent, window, cx| {
        shell_key_down(this, ev, window, cx);
    }));
    let root = with_selection_click_listeners(root, cx);
    let root = with_voice_button_listeners(root, MouseButton::Navigate(gpui::NavigationDirection::Back), "mouse4", Some(-1), cx);
    let root = with_voice_button_listeners(root, MouseButton::Navigate(gpui::NavigationDirection::Forward), "mouse5", Some(1), cx);
    let root = with_voice_button_listeners(root, MouseButton::Middle, "mouse3", None, cx);
    let root = root
        .on_mouse_move(cx.listener(|this, ev: &gpui::MouseMoveEvent, _, cx| {
            if let Some(drag) = this.stage_split_drag.clone() {
                if ev.pressed_button != Some(MouseButton::Left) {
                    this.stage_split_drag = None;
                    cx.notify();
                    return;
                }
                match drag {
                    stream_view::StageSplitDrag::Col {
                        left_key,
                        right_key,
                        start_x,
                        left_start,
                        right_start,
                        row_total_weight,
                        row_width_px,
                    } => {
                        let dx = f32::from(ev.position.x) - start_x;
                        let signed_dx = if crate::i18n::is_rtl(this.store.lang) { -dx } else { dx };
                        let (next_l, next_r) = stream_view::resize_pair_weights(
                            left_start,
                            right_start,
                            signed_dx,
                            row_total_weight,
                            row_width_px,
                        );
                        if this.stage_tile_weights.get(&left_key).copied() != Some(next_l)
                            || this.stage_tile_weights.get(&right_key).copied() != Some(next_r)
                        {
                            this.stage_tile_weights.insert(left_key, next_l);
                            this.stage_tile_weights.insert(right_key, next_r);
                            cx.notify();
                        }
                    }
                    stream_view::StageSplitDrag::Row {
                        top_row,
                        bottom_row,
                        start_y,
                        top_start,
                        bottom_start,
                        total_weight,
                        grid_height_px,
                    } => {
                        let dy = f32::from(ev.position.y) - start_y;
                        let (next_t, next_b) = stream_view::resize_pair_weights(
                            top_start,
                            bottom_start,
                            dy,
                            total_weight,
                            grid_height_px,
                        );
                        if this.stage_row_weights.len() <= bottom_row {
                            this.stage_row_weights.resize(bottom_row + 1, 1.0);
                        }
                        if this.stage_row_weights[top_row] != next_t
                            || this.stage_row_weights[bottom_row] != next_b
                        {
                            this.stage_row_weights[top_row] = next_t;
                            this.stage_row_weights[bottom_row] = next_b;
                            cx.notify();
                        }
                    }
                }
                return;
            }
            if ev.pressed_button != Some(MouseButton::Left) {
                this.in_app_pip.end_drag();
            } else if this.in_app_pip.move_drag(ev.position.x.into(), ev.position.y.into()) {
                cx.notify();
            }
        }))
        .on_mouse_up(
            MouseButton::Left,
            cx.listener(|this, _, _, cx| {
                this.in_app_pip.end_drag();
                if this.stage_split_drag.take().is_some() {
                    cx.notify();
                }
            }),
        );
    let root = with_clip_scrub_listeners(root, cx);
    with_key_up_listener(root, cx)
}

/// Files dragged over the window: shows the drop hint, and hands dropped files to feedback or the chat.
fn with_file_drop_listeners(root: gpui::Div, cx: &mut Context<RooftopApp>) -> gpui::Div {
    root
        .on_drag_move::<gpui::ExternalPaths>(cx.listener(
            |this, ev: &gpui::DragMoveEvent<gpui::ExternalPaths>, _, cx| {
                let cnt = ev.drag(cx).paths().len();
                let at = this.at_under(ev.event.position);
                if !this.file_drag_over || this.file_drag_count != cnt || this.file_drag_at != at {
                    this.file_drag_over = true;
                    this.file_drag_at = at;
                    this.file_drag_count = cnt;
                    cx.notify();
                }
            },
        ))
        .on_file_drop_exit(cx.listener(|this, _: &gpui::FileDropEvent, _, cx| {
            if this.file_drag_over || this.file_drag_count != 0 {
                this.file_drag_over = false;
                this.file_drag_count = 0;
                cx.notify();
            }
        }))
        // Taken wherever it is let go in the window. gpui's own check, « the pointer is over it », says no once a key was
        // pressed: a drag from the file manager sends no mouse move to tell it the mouse is back, so after typing a word,
        // a dropped file showed the drop hint and then was lost.
        .on_drop_alt({
            let dropped = cx.listener(|this, paths: &gpui::ExternalPaths, window, cx| {
                if this.active_modal == Some(ModalKind::Feedback) {
                    this.file_drag_over = false;
                    this.file_drag_count = 0;
                    this.add_feedback_image_paths(paths.paths().to_vec(), cx);
                } else {
                    let at = this.at_under(window.mouse_position());
                    let spoiler = window.modifiers().shift;
                    this.handle_chat_file_drop(&at, paths.paths(), spoiler, cx);
                }
            });
            gpui::DropListener::<gpui::ExternalPaths>::default()
                .can_drop_anywhere(|_, _, _, _| true)
                .on_drop(move |paths, _, window, cx| dropped(paths, window, cx))
        })
}

/// Menu and editing actions: quit, close, minimize, send, paste, mentions, line selection, clip, switcher.
fn with_window_actions(root: gpui::Div, cx: &mut Context<RooftopApp>) -> gpui::Div {
    root
        .on_action(cx.listener(|this, _: &QuitApp, window, cx| {
            this.request_quit(window, cx);
        }))
        .on_action(cx.listener(|this, _: &CloseWindow, window, cx| {
            this.handle_window_close(window, cx);
        }))
        .on_action(cx.listener(|this, _: &MinimizeWindow, window, cx| {
            this.handle_window_minimize(window, cx);
        }))
        .on_action(cx.listener(|_this, _: &ZoomWindow, window, _cx| {
            window.zoom_window();
        }))
        .on_action(cx.listener(|_this, _: &ToggleFullscreen, window, _cx| {
            window.toggle_fullscreen();
        }))
        .on_action(cx.listener(|_this, _: &HideApp, _window, cx| {
            cx.hide();
        }))
        .on_action(cx.listener(|_this, _: &HideOtherApps, _window, cx| {
            cx.hide_other_apps();
        }))
        .on_action(cx.listener(|_this, _: &ShowAllApps, _window, cx| {
            cx.unhide_other_apps();
        }))
        .on_action(cx.listener(|this, _: &SubmitInput, window, cx| {
            this.handle_submit_input(window, cx);
        }))
        .on_action(cx.listener(|this, _: &PasteContent, window, cx| {
            this.handle_paste_content(window, cx);
        }))
        .on_action(cx.listener(|this, _: &ChatPaste, window, cx| {
            let at = this.focused_at(window, cx).unwrap_or_default();
            this.handle_chat_paste(&at, window, cx);
        }))
        .on_action(cx.listener(|this, _: &FeedbackPaste, window, cx| {
            this.handle_feedback_paste(window, cx);
        }))
        .on_action(cx.listener(|this, _: &ChatCompleteMention, window, cx| {
            let at = this.focused_at(window, cx).unwrap_or_default();
            this.complete_chat_mention(&at, window, cx);
        }))
        .on_action(cx.listener(|this, _: &ChatEnterOrMention, window, cx| {
            let at = this.focused_at(window, cx).unwrap_or_default();
            if !this.complete_chat_mention(&at, window, cx) {
                if let Some(wr) = this.writing_at_mut(&at) {
                    wr.mention_was_open = false;
                }
                this.handle_submit_input(window, cx);
            }
        }))
        .on_action(cx.listener(|this, _: &ChatMentionPrev, window, cx| {
            mention_up_or_edit_last(this, window, cx);
        }))
        .on_action(cx.listener(|this, _: &ChatEditLast, window, cx| {
            mention_up_or_edit_last(this, window, cx);
        }))
        .on_action(cx.listener(|this, _: &ChatMentionNext, window, cx| {
            let at = this.focused_at(window, cx).unwrap_or_default();
            if !this.step_chat_mention(&at, 1, window, cx) {
                window.dispatch_action(Box::new(edit_actions::NavDown), cx);
            }
        }))
        .on_action(cx.listener(|this, _: &ChatDismissMention, window, cx| {
            let at = this.focused_at(window, cx).unwrap_or_default();
            let _ = this.dismiss_chat_mention(&at, window, cx);
        }))
        .on_action(cx.listener(|this, _: &SelectLineStart, window, cx| {
            this.handle_select_line_edge(NavigationDirection::Back, window, cx);
        }))
        .on_action(cx.listener(|this, _: &SelectLineEnd, window, cx| {
            this.handle_select_line_edge(NavigationDirection::Forward, window, cx);
        }))
        .on_action(cx.listener(|this, _: &InstantClip, _, cx| {
            this.clip_now(cx);
            cx.notify();
        }))
        .on_action(cx.listener(|this, _: &OpenSwitcher, _, cx| {
            this.toggle_switcher(cx);
            cx.notify();
        }))
}

/// Up in a field: the suggestion above, else one's last message to change when the field is empty, else the line above.
fn mention_up_or_edit_last(this: &mut RooftopApp, window: &mut Window, cx: &mut Context<RooftopApp>) {
    let at = this.focused_at(window, cx).unwrap_or_default();
    let in_field = this
        .writing_at(&at)
        .is_some_and(|wr| wr.editing.is_none() && wr.input.focus_handle(cx).is_focused(window));
    if !this.step_chat_mention(&at, -1, window, cx) && !(in_field && this.edit_last_own_line(&at, cx)) {
        window.dispatch_action(Box::new(edit_actions::NavUp), cx);
    }
}

/// Escape lets go of one thing at a time: the words selected, what is open over the window, a stream in fullscreen, the
/// message being changed or answered, then the bubble; down to a room's new-messages banner.
fn with_escape_action(root: gpui::Div, cx: &mut Context<RooftopApp>) -> gpui::Div {
    root
        .on_action(cx.listener(|this, _: &ClosePop, window, cx| {
            // In the conversation one writes in, or touched last with the keyboard nowhere. In any other field, none.
            let written = this.focused_at(window, cx);
            let elsewhere = written.is_none() && this.is_any_text_input_focused(window, cx);
            let at = written.or_else(|| (!elsewhere).then(|| this.touched.clone()));
            let in_bar = at.clone().unwrap_or_default();
            if this.msg_selection.is_some() {
                this.msg_selection = None;
            } else if let Some(m) = this.open_menu.as_ref() {
                if m.sub.is_some() {
                    this.close_menu_sub();
                } else {
                    this.close_menu();
                }
            } else if this.rate_card.is_some() {
                this.close_rate_card(cx);
            } else if this.hotkey_capture.is_some() {
                this.set_hotkey_capture(None);
            } else if let Some(ref modal) = this.active_modal {
                if matches!(modal, ModalKind::Viewer) {
                    // This comes before the keys: the viewer says what Escape leaves first.
                    this.viewer_key("escape", window, cx);
                } else if matches!(modal, ModalKind::FirstLaunchChoice) {
                    this.complete_first_launch_choice("skipped", cx);
                } else {
                    this.close_active_modal(cx);
                }
            } else if this.inbox_open {
                this.inbox_open = false;
            } else if this.voice_note_rec.is_some() {
                this.cancel_voice_note(cx);
            } else if this.switcher_open {
                this.switcher_open = false;
            } else if this.msg_search_open {
                this.close_msg_search();
            } else if this.group_ask.is_some() {
                this.group_ask = None;
            } else if this.group_renaming.is_some() {
                this.cancel_group_rename(cx);
            } else if this.describing_a_file(&in_bar, window, cx) {
                // Back to the message: the files stay.
                this.focus_chat_input(&in_bar, window, cx);
            } else if at.is_some()
                && this.writing_at(&in_bar).is_some_and(|wr| wr.editing.is_some() || wr.input.focus_handle(cx).is_focused(window))
                && this.dismiss_chat_mention(&in_bar, window, cx)
            {
                return;
            } else if this.focused_stream(stream_view::StreamMode::Fullscreen).is_some() {
                this.stream_focus = stream_view::leave(&this.stream_focus);
            } else if at.is_some() && this.writing_at(&in_bar).is_some_and(|wr| wr.editing.is_some()) {
                this.cancel_msg_edit(&in_bar);
            } else if matches!(at, Some(At::Dock(_))) && this.let_go_at(&in_bar) {
                // The bubble's own reply or files, before anything of the text behind it.
            } else if let Some(At::Dock(id)) = &at
                && this.writing_at(&in_bar).is_some_and(|wr| wr.input.read(cx).as_str().is_empty())
            {
                this.dm_dock_reduce(id, cx);
            } else if this.active_stream_mode().is_some() {
                this.stream_focus = stream_view::leave(&this.stream_focus);
            } else if at == Some(At::Main) && this.let_go_at(&At::Main) {
            } else if this.editing_topic {
                this.editing_topic = false;
            } else if this.editing_display_name {
                this.editing_display_name = false;
            } else if this.active_view == ActiveView::Settings && this.profile_crop() {
                this.close_avatar_crop(cx);
            } else if this.active_view == ActiveView::Settings && this.profile_panel {
                this.profile_panel = false;
            } else if this.editing_account_handle {
                this.editing_account_handle = false;
            } else if this.active_view == ActiveView::Home
                && !this.home_search_input.read(cx).as_str().is_empty()
            {
                this.home_search_input.update(cx, |s, cx| s.emplace("", cx));
            } else if this.add_friend_open {
                this.add_friend_open = false;
            } else if this.active_view == ActiveView::Settings {
                if !this.settings_search_input.read(cx).as_str().is_empty() {
                    this.settings_search_input.update(cx, |s, cx| s.emplace("", cx));
                } else {
                    this.leave_settings_if_needed();
                }
            } else if this.active_view == ActiveView::Discover {
                if !this.directory_input.read(cx).as_str().is_empty()
                    || this.directory.sort != DiscoverSort::Active
                    || this.directory.tag.is_some()
                {
                    this.directory.sort = DiscoverSort::Active;
                    this.directory.tag = None;
                    this.directory_input.update(cx, |s, cx| s.emplace("", cx));
                    this.load_directory(cx);
                } else {
                    this.go_home();
                }
            } else if this.active_view == ActiveView::Loot {
                this.go_home();
            } else if elsewhere {
                // A search or a name with nothing of its own to close: the keyboard leaves it.
                window.focus(&this.root_focus, cx);
            } else if at == Some(At::Main)
                && let ActiveView::Room { channel_id, .. } = this.active_view.clone()
                && !this.is_room_chat_folded(&channel_id)
                && this.focused_stream(stream_view::StreamMode::Fullscreen).is_none()
                && (this.new_banner.is_some()
                    || this.room_has_new(&channel_id)
                    || this.room_mention_count(&channel_id) > 0
                    || this.is_manual_unread(&channel_id))
            {
                this.dismiss_new_banner();
                if this.room_has_new(&channel_id)
                    || this.room_mention_count(&channel_id) > 0
                    || this.is_manual_unread(&channel_id)
                {
                    this.mark_room_read(&channel_id);
                }
            }
            cx.notify();
        }))
}

/// A left click clears a finished message selection, and releasing the button ends a selection drag.
fn with_selection_click_listeners(root: gpui::Div, cx: &mut Context<RooftopApp>) -> gpui::Div {
    root
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(|this, _, _, cx| {
                this.mark_user_activity();
                if this
                    .msg_selection
                    .as_ref()
                    .is_some_and(|sel| !sel.dragging)
                {
                    this.msg_selection = None;
                    cx.notify();
                }
            }),
        )
        .on_mouse_up(
            MouseButton::Left,
            cx.listener(|this, _, _, cx| {
                if let Some(sel) = this.msg_selection.as_mut() {
                    if sel.dragging {
                        sel.dragging = false;
                        cx.notify();
                    }
                }
            }),
        )
}

/// A side or middle button of the mouse (`key`: mouse3, mouse4 or mouse5): binds a captured hotkey, runs its hotkey, or
/// holds push-to-talk. Bound to nothing, back and forward (`history`) walk through what was open.
fn with_voice_button_listeners(
    root: gpui::Div,
    button: MouseButton,
    key: &'static str,
    history: Option<isize>,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    root
        .on_mouse_down(
            button,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                this.mark_user_activity();
                let held = ev.modifiers;
                let chord = crate::ptt::chord_from_parts(key, held.control, held.shift, held.alt, held.platform);
                if let Some(target) = this.hotkey_capture {
                    let action = match target {
                        HotkeyCapture::Ptt => {
                            this.bind_ptt_key(key.into());
                            None
                        }
                        HotkeyCapture::Ptm => {
                            this.bind_ptm_key(Some(key.into()));
                            None
                        }
                        HotkeyCapture::Mute => Some(crate::ptt::VoiceToggleAction::Mute),
                        HotkeyCapture::Deafen => Some(crate::ptt::VoiceToggleAction::Deafen),
                        HotkeyCapture::Overlay => Some(crate::ptt::VoiceToggleAction::ToggleOverlay),
                        HotkeyCapture::SaveClip => Some(crate::ptt::VoiceToggleAction::SaveClip),
                    };
                    if let Some(action) = action {
                        this.bind_voice_hotkey(action, Some(&chord));
                    }
                    this.set_hotkey_capture(None);
                    cx.notify();
                } else if this.handle_in_window_hotkey(&chord, false, cx) {
                    cx.notify();
                } else if this.store.input_mode == InputMode::Ptt
                    && this.ptt_key_name() == key
                    && !this.audio_shared.ptt_held.swap(true, Ordering::Relaxed)
                    && this.active_voice_channel.is_some()
                    && !this.audio_shared.muted.load(Ordering::Relaxed)
                    && !this.audio_shared.deafened.load(Ordering::Relaxed)
                {
                    this.play_ui_cue_cat("pttOn", SoundCategory::Ui);
                } else if this.store.input_mode == InputMode::Voice
                    && this.ptm_key_name().as_deref() == Some(key)
                    && !this.audio_shared.ptm_held.swap(true, Ordering::Relaxed)
                    && this.active_voice_channel.is_some()
                    && !this.audio_shared.muted.load(Ordering::Relaxed)
                    && !this.audio_shared.deafened.load(Ordering::Relaxed)
                {
                    this.play_ui_cue_cat("pttOff", SoundCategory::Ui);
                } else if let Some(step) = history
                    && !held.control
                    && !held.shift
                    && !held.alt
                    && !held.platform
                    && !this.is_mouse_nav_button_bound(key)
                    && this.navigate_history(step)
                {
                    cx.notify();
                }
            }),
        )
        .on_mouse_up(
            button,
            cx.listener(move |this, _, _, _| {
                if this.store.input_mode == InputMode::Ptt
                    && this.ptt_key_name() == key
                    && this.audio_shared.ptt_held.swap(false, Ordering::Relaxed)
                    && this.active_voice_channel.is_some()
                    && !this.audio_shared.muted.load(Ordering::Relaxed)
                    && !this.audio_shared.deafened.load(Ordering::Relaxed)
                {
                    this.play_ui_cue_cat("pttOff", SoundCategory::Ui);
                } else if this.store.input_mode == InputMode::Voice
                    && this.ptm_key_name().as_deref() == Some(key)
                    && this.audio_shared.ptm_held.swap(false, Ordering::Relaxed)
                    && this.active_voice_channel.is_some()
                    && !this.audio_shared.muted.load(Ordering::Relaxed)
                    && !this.audio_shared.deafened.load(Ordering::Relaxed)
                {
                    this.play_ui_cue_cat("pttOn", SoundCategory::Ui);
                }
            }),
        )
}

/// Dragging across a voice clip's bar seeks it, and releasing the button ends the scrub.
fn with_clip_scrub_listeners(root: gpui::Div, cx: &mut Context<RooftopApp>) -> gpui::Div {
    root
        .on_mouse_move(cx.listener(|this, ev: &gpui::MouseMoveEvent, _, cx| {
            if let Some((url, ext, bounds)) = this.clip_scrub_drag.clone() {
                if ev.pressed_button == Some(MouseButton::Left) {
                    let w_px: f32 = bounds.size.width.into();
                    if w_px > 1.0 {
                        let x_px: f32 = (ev.position.x - bounds.origin.x).into();
                        let frac = (x_px / w_px).clamp(0.0, 1.0);
                        this.seek_audio_clip(url, ext, frac, cx);
                    }
                } else {
                    this.clip_scrub_drag = None;
                    cx.notify();
                }
            }
        }))
        .on_mouse_up(
            MouseButton::Left,
            cx.listener(|this, _, _, cx| {
                if this.clip_scrub_drag.take().is_some() {
                    cx.notify();
                }
            }),
        )
}

/// Releasing the push-to-talk or push-to-mute key ends it.
fn with_key_up_listener(root: gpui::Div, cx: &mut Context<RooftopApp>) -> gpui::Div {
    root
        .on_key_up(cx.listener(|this, ev: &KeyUpEvent, _, _cx| {
            let pressed = crate::ptt::canonical_ptt_name(&ev.keystroke.key);
            if this.store.input_mode == InputMode::Ptt
                && !pressed.is_empty()
                && pressed == this.ptt_key_name()
            {
                if this.audio_shared.ptt_held.swap(false, Ordering::Relaxed)
                    && this.active_voice_channel.is_some()
                    && !this.audio_shared.muted.load(Ordering::Relaxed)
                    && !this.audio_shared.deafened.load(Ordering::Relaxed)
                {
                    this.play_ui_cue_cat("pttOff", SoundCategory::Ui);
                }
            } else if this.store.input_mode == InputMode::Voice
                && let Some(ptm) = this.ptm_key_name()
                && !pressed.is_empty()
                && pressed == ptm
            {
                if this.audio_shared.ptm_held.swap(false, Ordering::Relaxed)
                    && this.active_voice_channel.is_some()
                    && !this.audio_shared.muted.load(Ordering::Relaxed)
                    && !this.audio_shared.deafened.load(Ordering::Relaxed)
                {
                    this.play_ui_cue_cat("pttOn", SoundCategory::Ui);
                }
            }
        }))
}

/// A key pressed anywhere in the window: the viewer, hotkey capture, shortcuts, push-to-talk, then the chat.
fn shell_key_down(this: &mut RooftopApp, ev: &KeyDownEvent, window: &mut Window, cx: &mut Context<RooftopApp>) {
    this.mark_user_activity();
    if viewer_key_down(this, ev, window, cx) {
        return;
    }
    if this.hotkey_capture.is_none() && this.page_chat(ev, cx) {
        return;
    }
    if let Some(target) = this.hotkey_capture {
        capture_hotkey_key_down(this, target, ev, cx);
        return;
    }
    if shortcut_key_down(this, ev, window, cx) {
        cx.stop_propagation();
        return;
    }
    if msg_search_key_down(this, ev, window, cx) {
        cx.stop_propagation();
        return;
    }
    push_to_talk_key_down(this, ev, window, cx);
    if composer_key_down(this, ev, window, cx) {
        return;
    }
    chat_typing_key_down(this, ev, window, cx);
}

/// Keys of the open viewer (`view_key`), and copying the words selected in a text. Returns true when the key was used.
fn viewer_key_down(this: &mut RooftopApp, ev: &KeyDownEvent, window: &mut Window, cx: &mut Context<RooftopApp>) -> bool {
    if !this.viewer_open() {
        return false;
    }
    let m = &ev.keystroke.modifiers;
    let key = ev.keystroke.key.to_ascii_lowercase();
    if m.secondary() && !m.alt {
        return match key.as_str() {
            "c" => this.copy_viewed_text(false, cx),
            "a" => this.viewing.text.as_mut().is_some_and(|read| {
                read.picked = Some((0, read.text.len()));
                cx.notify();
                true
            }),
            _ => false,
        };
    }
    !m.control && !m.alt && !m.platform && this.viewer_key(&key, window, cx)
}

/// GPUI synthesizes a bare-modifier `Keystroke` with empty modifiers inside `dispatch_key_event`
/// when releasing a standalone modifier key (`ModifiersChangedEvent`). `intercept_keystrokes` must
/// ignore those synthetic events so `shell_modifiers_changed` (which also respects focus resync)
/// remains the single authority for standalone modifier shortcuts.
pub(crate) fn is_synthesized_bare_modifier_keystroke(ks: &gpui::Keystroke) -> bool {
    ks.modifiers == gpui::Modifiers::default()
        && matches!(
            ks.key.as_str(),
            "control" | "alt" | "shift" | "platform" | "function"
        )
}

/// While a hotkey is being captured, Escape cancels it and any supported keystroke (including
/// combinations bound to GPUI actions like Ctrl+K or Ctrl+C) becomes the new hotkey.
pub(crate) fn capture_hotkey_keystroke(
    this: &mut RooftopApp,
    target: HotkeyCapture,
    ks: &gpui::Keystroke,
    cx: &mut Context<RooftopApp>,
) {
    let k = ks.key.to_lowercase();
    if k == "escape" {
        this.set_hotkey_capture(None);
        cx.notify();
        return;
    }
    let chord = crate::ptt::chord_from_parts(
        &k,
        ks.modifiers.control,
        ks.modifiers.shift,
        ks.modifiers.alt,
        ks.modifiers.platform,
    );
    bind_captured_hotkey(this, target, &k, &chord, cx);
}

/// While a hotkey is being captured, Escape cancels it and any supported key becomes the new hotkey.
fn capture_hotkey_key_down(
    this: &mut RooftopApp,
    target: HotkeyCapture,
    ev: &KeyDownEvent,
    cx: &mut Context<RooftopApp>,
) {
    capture_hotkey_keystroke(this, target, &ev.keystroke, cx);
}

fn bind_captured_hotkey(
    this: &mut RooftopApp,
    target: HotkeyCapture,
    raw_key: &str,
    chord: &str,
    cx: &mut Context<RooftopApp>,
) {
    let ok = match target {
        HotkeyCapture::Ptt => this.bind_ptt_key(raw_key.to_string()),
        HotkeyCapture::Ptm => this.bind_ptm_key(Some(raw_key.to_string())),
        HotkeyCapture::Mute
        | HotkeyCapture::Deafen
        | HotkeyCapture::Overlay
        | HotkeyCapture::SaveClip => {
            if chord.is_empty() {
                false
            } else {
                let action = match target {
                    HotkeyCapture::Mute => crate::ptt::VoiceToggleAction::Mute,
                    HotkeyCapture::Deafen => crate::ptt::VoiceToggleAction::Deafen,
                    HotkeyCapture::Overlay => crate::ptt::VoiceToggleAction::ToggleOverlay,
                    HotkeyCapture::SaveClip => crate::ptt::VoiceToggleAction::SaveClip,
                    HotkeyCapture::Ptt | HotkeyCapture::Ptm => unreachable!(),
                };
                this.bind_voice_hotkey(action, Some(chord))
            }
        }
    };
    if ok {
        this.set_hotkey_capture(None);
    } else {
        let w = Words::new(this.store.lang);
        this.push_toast(w.t(
            "Cette touche ne peut pas être attribuée.",
            "This key cannot be bound.",
        ));
    }
    cx.notify();
}

/// Pure modifier-transition helper so GPUI's `ModifiersChangedEvent` (which is the ONLY event GPUI
/// emits on Windows/macOS/Linux for `Ctrl`, `Alt`, `Shift`, `Win`/`Cmd`, and `CapsLock`) cleanly
/// captures standalone modifiers while still allowing chords like `Ctrl + M` or `Alt + Mouse4`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ModifierHotkeyDecision {
    None,
    BindNow(&'static str),
    WaitForChordOrRelease(&'static str),
    CancelPending,
}

fn classify_modifier_capture(
    prev: gpui::Modifiers,
    next: gpui::Modifiers,
    prev_capslock: bool,
    next_capslock: bool,
    single_key_only: bool,
    pending: Option<&'static str>,
) -> ModifierHotkeyDecision {
    if next_capslock != prev_capslock {
        return ModifierHotkeyDecision::BindNow("capslock");
    }
    let newly_pressed = [
        (!prev.control && next.control, "control"),
        (!prev.alt && next.alt, "alt"),
        (!prev.shift && next.shift, "shift"),
        (!prev.platform && next.platform, "meta"),
    ]
    .into_iter()
    .find_map(|(yes, name)| yes.then_some(name));

    let any_prev = prev.control || prev.alt || prev.shift || prev.platform;
    let any_next = next.control || next.alt || next.shift || next.platform;

    if let Some(mod_key) = newly_pressed {
        if single_key_only {
            return ModifierHotkeyDecision::BindNow(mod_key);
        }
        if !any_prev {
            return ModifierHotkeyDecision::WaitForChordOrRelease(mod_key);
        }
        // Multiple modifiers held together (e.g. Ctrl+Shift): user is composing a chord.
        return ModifierHotkeyDecision::CancelPending;
    }
    if !any_next
        && let Some(mod_key) = pending
    {
        return ModifierHotkeyDecision::BindNow(mod_key);
    }
    ModifierHotkeyDecision::None
}

fn modifier_is_held(mods: gpui::Modifiers, canonical: &str) -> bool {
    match canonical {
        "control" => mods.control,
        "alt" => mods.alt,
        "shift" => mods.shift,
        "meta" => mods.platform,
        _ => false,
    }
}

/// Modifier & CapsLock handler for both hotkey capture and in-window voice shortcuts / PTT / PTM.
fn shell_modifiers_changed(
    this: &mut RooftopApp,
    ev: &gpui::ModifiersChangedEvent,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) {
    let prev = this.last_modifiers;
    let prev_caps = this.last_capslock;
    let next = ev.modifiers;
    let next_caps = ev.capslock.on;
    this.last_modifiers = next;
    this.last_capslock = next_caps;

    if let Some(target) = this.hotkey_capture {
        let single_key_only = matches!(target, HotkeyCapture::Ptt | HotkeyCapture::Ptm);
        match classify_modifier_capture(
            prev,
            next,
            prev_caps,
            next_caps,
            single_key_only,
            this.hotkey_capture_pending_mod,
        ) {
            ModifierHotkeyDecision::BindNow(key) => {
                this.hotkey_capture_pending_mod = None;
                bind_captured_hotkey(this, target, key, key, cx);
            }
            ModifierHotkeyDecision::WaitForChordOrRelease(key) => {
                this.hotkey_capture_pending_mod = Some(key);
            }
            ModifierHotkeyDecision::CancelPending => {
                this.hotkey_capture_pending_mod = None;
            }
            ModifierHotkeyDecision::None => {}
        }
        return;
    }

    // In-window Push-to-Talk & Push-to-Mute when bound to a modifier key (Ctrl / Alt / Shift / Meta).
    if this.store.input_mode == InputMode::Ptt {
        let ptt = this.ptt_key_name();
        if matches!(ptt.as_str(), "control" | "alt" | "shift" | "meta") {
            let was = modifier_is_held(prev, &ptt);
            let now = modifier_is_held(next, &ptt);
            if now != was {
                let prev_held = this.audio_shared.ptt_held.swap(now, Ordering::Relaxed);
                if prev_held != now
                    && this.active_voice_channel.is_some()
                    && !this.audio_shared.muted.load(Ordering::Relaxed)
                    && !this.audio_shared.deafened.load(Ordering::Relaxed)
                {
                    this.play_ui_cue_cat(if now { "pttOn" } else { "pttOff" }, SoundCategory::Ui);
                }
            }
        }
    } else if this.store.input_mode == InputMode::Voice
        && let Some(ptm) = this.ptm_key_name()
        && matches!(ptm.as_str(), "control" | "alt" | "shift" | "meta")
    {
        let was = modifier_is_held(prev, &ptm);
        let now = modifier_is_held(next, &ptm);
        if now != was {
            let prev_held = this.audio_shared.ptm_held.swap(now, Ordering::Relaxed);
            if prev_held != now
                && this.active_voice_channel.is_some()
                && !this.audio_shared.muted.load(Ordering::Relaxed)
                && !this.audio_shared.deafened.load(Ordering::Relaxed)
            {
                this.play_ui_cue_cat(if now { "pttOff" } else { "pttOn" }, SoundCategory::Ui);
            }
        }
    }

    // In-window standalone modifier or CapsLock toggle shortcuts (Mute / Deafen / Overlay / SaveClip).
    match classify_modifier_capture(
        prev,
        next,
        prev_caps,
        next_caps,
        false,
        this.in_window_pending_mod,
    ) {
        ModifierHotkeyDecision::BindNow(key) => {
            this.in_window_pending_mod = None;
            let text_focused = this.is_any_text_input_focused(window, cx);
            if this.handle_in_window_hotkey(key, text_focused, cx) {
                cx.notify();
            }
        }
        ModifierHotkeyDecision::WaitForChordOrRelease(key) => {
            this.in_window_pending_mod = Some(key);
        }
        ModifierHotkeyDecision::CancelPending => {
            this.in_window_pending_mod = None;
        }
        ModifierHotkeyDecision::None => {}
    }
}

/// Window shortcuts: copy selected lines, voice hotkeys, search, settings, mark read, switch channel. Returns true when one ran.
fn shortcut_key_down(this: &mut RooftopApp, ev: &KeyDownEvent, window: &mut Window, cx: &mut Context<RooftopApp>) -> bool {
    if (ev.keystroke.modifiers.control || ev.keystroke.modifiers.platform)
        && !ev.keystroke.modifiers.shift
        && ev.keystroke.key.eq_ignore_ascii_case("c")
        && !this.is_any_text_input_focused(window, cx)
    {
        if let Some(selected) = this.selected_msg_text() {
            cx.write_to_clipboard(ClipboardItem::new_string(selected));
            let w = Words::new(this.store.lang);
            this.push_toast(w.t("Copié", "Copied"));
            cx.notify();
            return true;
        }
    }
    {
        let chord = crate::ptt::chord_from_parts(
            &ev.keystroke.key,
            ev.keystroke.modifiers.control,
            ev.keystroke.modifiers.shift,
            ev.keystroke.modifiers.alt,
            ev.keystroke.modifiers.platform,
        );
        if !chord.is_empty()
            && !ev.is_held
            && this.handle_in_window_hotkey(
                &chord,
                this.is_any_text_input_focused(window, cx),
                cx,
            )
        {
            cx.notify();
            return true;
        }
    }
    if (ev.keystroke.modifiers.control || ev.keystroke.modifiers.platform)
        && !ev.keystroke.modifiers.shift
        && !ev.keystroke.modifiers.alt
        && (ev.keystroke.key.eq_ignore_ascii_case("f")
            || (this.active_view == ActiveView::Settings
                && ev.keystroke.key.eq_ignore_ascii_case("k")))
        && this.active_modal.is_none()
    {
        if this.active_view == ActiveView::Settings {
            let fh = this.settings_search_input.focus_handle(cx);
            window.focus(&fh, cx);
            cx.notify();
            return true;
        }
        if this.touched != At::Main
            || matches!(this.active_view, ActiveView::Dm { .. } | ActiveView::Room { .. })
            || (this.active_view == ActiveView::Place && this.conn_status == ConnStatus::Online)
        {
            this.toggle_msg_search(Some(window), cx);
            cx.notify();
            return true;
        }
    }
    if (ev.keystroke.modifiers.control || ev.keystroke.modifiers.platform)
        && !ev.keystroke.modifiers.shift
        && !ev.keystroke.modifiers.alt
        && ev.keystroke.key == ","
    {
        if !matches!(
            this.active_modal,
            Some(ModalKind::FirstLaunchChoice)
        ) {
            this.open_settings(SettingsTab::Profile);
            cx.notify();
        }
        return true;
    }
    // Shift+Escape marks all channels in the current server as read
    if ev.keystroke.modifiers.shift
        && !ev.keystroke.modifiers.control
        && !ev.keystroke.modifiers.platform
        && !ev.keystroke.modifiers.alt
        && ev.keystroke.key.eq_ignore_ascii_case("escape")
        && this.active_modal.is_none()
    {
        this.mark_all_server_channels_read(cx);
        return true;
    }
    // Alt+Shift+ArrowUp / Alt+Shift+ArrowDown switches previous / next unread channel (skipped while editing text).
    if ev.keystroke.modifiers.alt
        && ev.keystroke.modifiers.shift
        && !ev.keystroke.modifiers.control
        && !ev.keystroke.modifiers.platform
        && this.active_modal.is_none()
        && !this.is_any_text_input_focused(window, cx)
        && (ev.keystroke.key.eq_ignore_ascii_case("up")
            || ev.keystroke.key.eq_ignore_ascii_case("down"))
    {
        let delta = if ev.keystroke.key.eq_ignore_ascii_case("up") { -1 } else { 1 };
        this.switch_adjacent_unread_channel(delta, cx);
        return true;
    }
    // Alt+ArrowLeft / Alt+ArrowRight (or Cmd+[ / Cmd+] on macOS) navigates back / forward through visited rooms and DMs.
    if this.active_modal.is_none() && !this.is_any_text_input_focused(window, cx) {
        let alt_nav = ev.keystroke.modifiers.alt
            && !ev.keystroke.modifiers.control
            && !ev.keystroke.modifiers.platform
            && !ev.keystroke.modifiers.shift;
        let cmd_nav = ev.keystroke.modifiers.platform
            && !ev.keystroke.modifiers.control
            && !ev.keystroke.modifiers.alt
            && !ev.keystroke.modifiers.shift;
        let nav_delta = if (alt_nav && ev.keystroke.key.eq_ignore_ascii_case("left"))
            || (cmd_nav && ev.keystroke.key == "[")
        {
            Some(-1)
        } else if (alt_nav && ev.keystroke.key.eq_ignore_ascii_case("right"))
            || (cmd_nav && ev.keystroke.key == "]")
        {
            Some(1)
        } else {
            None
        };
        if let Some(delta) = nav_delta {
            if this.navigate_history(delta) {
                cx.notify();
            }
            return true;
        }
    }
    // Alt+ArrowUp / Alt+ArrowDown switches previous / next channel in the current server
    if ev.keystroke.modifiers.alt
        && !ev.keystroke.modifiers.control
        && !ev.keystroke.modifiers.platform
        && !ev.keystroke.modifiers.shift
        && this.active_modal.is_none()
        && (ev.keystroke.key.eq_ignore_ascii_case("up")
            || ev.keystroke.key.eq_ignore_ascii_case("down"))
    {
        let delta = if ev.keystroke.key.eq_ignore_ascii_case("up") { -1 } else { 1 };
        this.switch_adjacent_channel(delta, cx);
        return true;
    }
    false
}

/// Arrow/Tab keyboard navigation inside the open message search popover.
fn msg_search_key_down(
    this: &mut RooftopApp,
    ev: &KeyDownEvent,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> bool {
    if !this.msg_search_open
        || !this.msg_search_input.focus_handle(cx).is_focused(window)
        || ev.keystroke.modifiers.control
        || ev.keystroke.modifiers.platform
        || ev.keystroke.modifiers.alt
    {
        return false;
    }
    let key = ev.keystroke.key.to_ascii_lowercase();
    match key.as_str() {
        "down" => {
            if this.step_msg_search_selection(1, cx) {
                cx.notify();
                return true;
            }
        }
        "up" => {
            if this.step_msg_search_selection(-1, cx) {
                cx.notify();
                return true;
            }
        }
        "tab" if !ev.keystroke.modifiers.shift => {
            if this.tab_complete_msg_search(cx) {
                cx.notify();
                return true;
            }
        }
        _ => {}
    }
    false
}

/// Pressing the push-to-talk or push-to-mute key starts it, with its sound.
fn push_to_talk_key_down(this: &mut RooftopApp, ev: &KeyDownEvent, window: &mut Window, cx: &mut Context<RooftopApp>) {
    let pressed = crate::ptt::canonical_ptt_name(&ev.keystroke.key);
    if pressed.is_empty() {
        return;
    }
    let ptt = this.ptt_key_name();
    let ptt_is_typing_key = crate::ptt::parse_hotkey_chord(&ptt)
        .is_some_and(crate::ptt::chord_writes_text);
    if this.store.input_mode == InputMode::Ptt
        && pressed == ptt
        && (!ptt_is_typing_key || !this.is_any_text_input_focused(window, cx))
    {
        if !this.audio_shared.ptt_held.swap(true, Ordering::Relaxed)
            && this.active_voice_channel.is_some()
            && !this.audio_shared.muted.load(Ordering::Relaxed)
            && !this.audio_shared.deafened.load(Ordering::Relaxed)
        {
            this.play_ui_cue_cat("pttOn", SoundCategory::Ui);
        }
    }
    if this.store.input_mode == InputMode::Voice
        && let Some(ptm) = this.ptm_key_name()
    {
        let ptm_is_typing_key = crate::ptt::parse_hotkey_chord(&ptm)
            .is_some_and(crate::ptt::chord_writes_text);
        if pressed == ptm
            && (!ptm_is_typing_key || !this.is_any_text_input_focused(window, cx))
        {
            if !this.audio_shared.ptm_held.swap(true, Ordering::Relaxed)
                && this.active_voice_channel.is_some()
                && !this.audio_shared.muted.load(Ordering::Relaxed)
                && !this.audio_shared.deafened.load(Ordering::Relaxed)
            {
                this.play_ui_cue_cat("pttOff", SoundCategory::Ui);
            }
        }
    }
}

/// Composer keys: paste or send into the chat from anywhere, and bold, italic, underline. Returns true when one ran.
fn composer_key_down(this: &mut RooftopApp, ev: &KeyDownEvent, window: &mut Window, cx: &mut Context<RooftopApp>) -> bool {
    if (ev.keystroke.modifiers.control || ev.keystroke.modifiers.platform)
        && !ev.keystroke.modifiers.shift
        && ev.keystroke.key.eq_ignore_ascii_case("v")
        && this.overlays().type_anywhere_to_chat()
        && this.can_accept_chat_drop(&this.touched)
        && !this.is_any_text_input_focused(window, cx)
    {
        this.handle_chat_paste(&this.touched.clone(), window, cx);
        return true;
    }
    if ev.keystroke.key == "enter"
        && !ev.keystroke.modifiers.shift
        && !ev.keystroke.modifiers.control
        && !ev.keystroke.modifiers.alt
        && !ev.keystroke.modifiers.platform
        && this.overlays().type_anywhere_to_chat()
        && this.has_staged_files(&this.touched)
        && !this.is_any_text_input_focused(window, cx)
        // A stream in fullscreen: the files wait in the composer, unseen, and its field over the picture has its own.
        && !this.is_composer_hidden(&this.touched)
    {
        this.send_from_bar(&this.touched.clone(), cx);
        return true;
    }
    // Ctrl/Cmd + B / I / U toggles expressive bold / italic / colored underline in composer.
    if (ev.keystroke.modifiers.control || ev.keystroke.modifiers.platform)
        && !ev.keystroke.modifiers.alt
        && !ev.keystroke.modifiers.shift
        && this
            .focused_at(window, cx)
            .and_then(|at| this.writing_at(&at))
            .is_some_and(|wr| wr.input.focus_handle(cx).is_focused(window))
    {
        match ev.keystroke.key.as_str() {
            "b" => {
                this.update_composer_style(|s| {
                    s.bold = if s.bold == Some(true) { None } else { Some(true) };
                });
                cx.notify();
                return true;
            }
            "i" => {
                this.update_composer_style(|s| {
                    s.italic = if s.italic == Some(true) { None } else { Some(true) };
                });
                cx.notify();
                return true;
            }
            "u" => {
                this.update_composer_style(|s| {
                    s.underline = if s.underline == Some(true) { None } else { Some(true) };
                });
                cx.notify();
                return true;
            }
            _ => {}
        }
    }
    false
}

/// Caret moves refresh the mention popup, and typing anywhere in a writable chat goes into its composer.
fn chat_typing_key_down(this: &mut RooftopApp, ev: &KeyDownEvent, window: &mut Window, cx: &mut Context<RooftopApp>) {
    // Moving the caret across an `@`, `#`, or `:` draft refreshes the autocomplete popup (main composer or inline edit).
    let field = this.focused_at(window, cx).and_then(|at| this.suggestion_field(&at, window, cx).map(|(field, for_edit)| (at, field, for_edit)));
    if let Some((at, field, for_edit)) = field.filter(|(_, field, _)| field.focus_handle(cx).is_focused(window)) {
        let open = this.writing_at(&at).is_some_and(|wr| wr.mention_was_open);
        let caret_key = matches!(ev.keystroke.key.as_str(), "left" | "right" | "home" | "end")
            || (!open && matches!(ev.keystroke.key.as_str(), "up" | "down"));
        let txt = field.read(cx).as_str();
        if caret_key && (open || txt.contains('@') || txt.contains('#') || txt.contains(':')) {
            // Evaluate after EditableTextElement applies the navigation key so moving the caret
            // back into an earlier `@mention` / `#channel` / `:emoji:` opens suggestions cleanly,
            // while arrowing across drafts with unrelated colons (`https://`, `sugerencia:`) stays silent.
            cx.defer_in(window, move |this, _, cx| {
                if this.suggestions_stir(&at, for_edit, cx) {
                    cx.notify();
                }
            });
        }
    }
    // Type-anywhere in a writable DM or Room -> auto-focus chat composer without losing 1st char!
    // Never while a window is over the app, while editing a message inline, nor while feedback takes its screenshot.
    let at = this.touched.clone();
    if this.overlays().type_anywhere_to_chat()
        && this.writing_at(&at).is_some_and(|wr| wr.editing.is_none())
        && this.thread_key_at(&at).is_some()
        && !this.is_any_text_input_focused(window, cx)
        && !ev.keystroke.modifiers.control
        && !ev.keystroke.modifiers.alt
        && !ev.keystroke.modifiers.platform
    {
        // A stream in fullscreen hides the composer: the key goes nowhere (never to words, files and a reply sent
        // unseen).
        if this.is_composer_hidden(&at) {
            return;
        }
        let Some(input) = this.writing_at(&at).map(|wr| wr.input.clone()) else { return };
        if let Some(ref kc) = ev.keystroke.key_char {
            if !kc.is_empty() && !kc.chars().all(|c| c.is_control()) {
                let cur = input.read(cx).as_str().to_string();
                let next = format!("{cur}{kc}");
                let end = next.len();
                input.update(cx, |s, cx| {
                    s.emplace(&next, cx);
                    s.move_to(end, cx);
                });
                window.focus(&input.focus_handle(cx), cx);
                cx.notify();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modifier_capture_binds_ptt_immediately_and_waits_for_chord_on_toggle_actions() {
        let none = gpui::Modifiers::default();
        let alt = gpui::Modifiers { alt: true, ..none };
        let ctrl = gpui::Modifiers { control: true, ..none };
        let ctrl_shift = gpui::Modifiers { control: true, shift: true, ..none };

        // Single-key PTT/PTM binds Alt immediately on press.
        assert_eq!(
            classify_modifier_capture(none, alt, false, false, true, None),
            ModifierHotkeyDecision::BindNow("alt")
        );
        // CapsLock binds immediately on toggle for both PTT and toggle shortcuts.
        assert_eq!(
            classify_modifier_capture(none, none, false, true, false, None),
            ModifierHotkeyDecision::BindNow("capslock")
        );
        // Chord actions wait on single modifier press so Ctrl+M can still be entered...
        assert_eq!(
            classify_modifier_capture(none, ctrl, false, false, false, None),
            ModifierHotkeyDecision::WaitForChordOrRelease("control")
        );
        // ...and bind standalone Control cleanly when released with no other key pressed.
        assert_eq!(
            classify_modifier_capture(ctrl, none, false, false, false, Some("control")),
            ModifierHotkeyDecision::BindNow("control")
        );
        // Adding Shift cancels the standalone pending Control (building Ctrl+Shift+M).
        assert_eq!(
            classify_modifier_capture(ctrl, ctrl_shift, false, false, false, Some("control")),
            ModifierHotkeyDecision::CancelPending
        );
    }

    #[test]
    fn synthesized_bare_modifier_keystroke_is_distinguished_from_chords() {
        let bare_ctrl = gpui::Keystroke {
            key: "control".into(),
            key_char: None,
            modifiers: gpui::Modifiers::default(),
        };
        let ctrl_c = gpui::Keystroke {
            key: "c".into(),
            key_char: None,
            modifiers: gpui::Modifiers { control: true, ..Default::default() },
        };
        assert!(is_synthesized_bare_modifier_keystroke(&bare_ctrl));
        assert!(!is_synthesized_bare_modifier_keystroke(&ctrl_c));
    }
}
