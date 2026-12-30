//! The list of lines: the empty state, rows, the bar of what is new, the scroll.
use super::*;

/// The text with no line yet: the wait for its history, or how to start, and our words not sent yet.
pub(in super::super) fn empty_chat_list(
    app: &mut RooftopApp,
    rc: &RoomCtx,
    title_for_empty: String,
    can_write: bool,
    waiting_history: bool,
    is_offline: bool,
    pending: &Vec<crate::outbox::Pending>,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let RoomCtx { w, t, is_dm, dm_bubble_max_w, .. } = *rc;
    app.chat_msg_indices.clear();
    app.chat_column_cache.clear();
    app.forget_chat_list();
    let mut col = div()
        .id("room-chat-scroll")
        .role(gpui::Role::List)
        .aria_label(w.t("Messages", "Messages"))
        .w_full()
        .flex_1()
        .min_h_0()
        .overflow_y_scroll()
        .flex()
        .flex_col()
        .px_3()
        .pt_2()
        .pb_4()
        .when(can_write, |el| {
            el.on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _, window, cx| {
                    if this.editing_msg.is_none() {
                        this.focus_chat_input(window, cx);
                    }
                }),
            )
        });
    if waiting_history {
        col = col.child(render_chat_loading_skeleton(t, window.is_window_active()));
    } else {
        let empty_title = if is_dm {
            title_for_empty
        } else {
            format!("# {title_for_empty}")
        };
        col = col.child(
            div()
                .flex_1()
                .w_full()
                .min_w_0()
                .flex()
                .flex_col()
                .justify_end()
                .px(px(14.))
                .pt(px(24.))
                .pb(px(12.))
                .gap(px(8.))
                .child(
                    div()
                        .w(px(34.))
                        .h(px(34.))
                        .rounded(px(10.))
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.hairline())
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(icon("message-square", 15., t.c(t.t3))),
                )
                .child(
                    div()
                        .w_full()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(3.))
                        .child(
                            div()
                                .id("chat-empty-title")
                                .role(gpui::Role::Heading)
                                .aria_label(empty_title.clone())
                                .w_full()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(13.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t2))
                                .child(empty_title),
                        )
                        .child(
                            div()
                                .w_full()
                                .min_w_0()
                                .max_w(px(280.))
                                .text_size(crate::theme::fsz(12.))
                                .line_height(crate::theme::fsz(17.))
                                .text_color(t.c(t.t3))
                                .child(if is_offline {
                                    w.t(
                                        "Hors ligne · aucun message en cache ici.",
                                        "Offline · no cached messages here.",
                                    )
                                } else if is_dm {
                                    w.t(
                                        "Écris le premier message ici.",
                                        "Write the first message here.",
                                    )
                                } else {
                                    w.chat_empty()
                                }),
                        ),
                ),
        );
    }
    let my_dm_av = if is_dm {
        let prof = app.active_profile_for(true);
        app.profile_avatar_state(&prof)
    } else {
        crate::assets::ResolvedAvatar::Empty
    };
    let media_max_w = chat_media_max_w(app, rc, is_dm, dm_bubble_max_w);
    for (pi, one) in pending.iter().enumerate() {
        let head = if is_dm { None } else { pending_head(app, pending, pi, &[], t) };
        col = col.child(render_pending_line(
            one,
            head,
            is_dm,
            dm_bubble_max_w,
            media_max_w,
            my_dm_av.clone(),
            t,
            w,
            cx,
        ));
    }
    col.into_any_element()
}

/// The widest a picture of a line can be, beside the members when they are shown,
/// bounded by the bubble's inner width in DMs so narrow viewports never distort aspect ratio.
fn chat_media_max_w(app: &RooftopApp, rc: &RoomCtx, is_dm: bool, dm_bubble_max_w: f32) -> f32 {
    let members = if rc.members_panel_fits && app.store.members_panel && !rc.is_fullscreen_active { 248.0 } else { 0.0 };
    let base = (rc.dm_chat_avail_w - members - 92.0).max(120.0);
    if is_dm {
        base.min((dm_bubble_max_w - 28.0).max(120.0))
    } else {
        base.max(206.0)
    }
}

/// The rows of any chat thread (main Messages/Room list or floating DM bubble):
/// days, optional « NOUVEAU », 7-minute author/persona grouping, and pending lines.
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn build_chat_rows(
    app: &mut RooftopApp,
    is_dm: bool,
    zone: i32,
    pings_me: Option<&dyn Fn(&UnifiedMsg, &[String]) -> bool>,
    fresh_id: Option<u64>,
    fresh_painted: &mut bool,
    fresh_first: &mut Option<(u64, String)>,
    fresh_tag: &mut Option<u64>,
    unified: &Rc<Vec<UnifiedMsg>>,
    known_mention_names: &[String],
    has_older: bool,
    pending: &[crate::outbox::Pending],
    record_main_indices: bool,
) -> Vec<ChatRow> {
    let mut rows: Vec<ChatRow> = Vec::with_capacity(unified.len() + pending.len() + 8);
    if record_main_indices {
        app.chat_msg_indices.clear();
    }
    if has_older {
        rows.push(ChatRow::Older);
    }
    let mut prev_day: Option<chrono::NaiveDate> = None;
    let mut prev_author: Option<String> = None;
    let mut prev_at: u64 = 0;
    // Each minute's local date and clock, kept while the computer's time zone stays the same.
    if app.chat_clock.0 != zone || app.chat_clock.1.len() > 50_000 {
        app.chat_clock = (zone, std::collections::HashMap::new());
    }
    for (ix, m) in unified.iter().enumerate() {
        let clock = (m.at > 0)
            .then(|| app.chat_clock.1.entry(m.at / 60_000).or_insert_with(|| local_date_and_hhmm(m.at)).clone())
            .flatten();
        let (day_opt, hhmm) = match clock {
            Some((d, s)) => (Some(d), s),
            None => (None, String::new()),
        };
        if let Some(day) = day_opt
            && prev_day != Some(day)
        {
            prev_day = Some(day);
            prev_author = None;
            rows.push(ChatRow::Day(day));
        }
        // Red "New" unread divider (`.fresh`)
        if let Some(pings) = pings_me {
            if *fresh_painted && fresh_tag.is_none() && pings(m, known_mention_names) {
                *fresh_tag = Some(m.id);
            }
            if !*fresh_painted && (!m.is_mine || is_dm) && fresh_id.is_some_and(|first| m.id >= first) {
                *fresh_painted = true;
                *fresh_first = Some((m.id, hhmm.clone()));
                if pings(m, known_mention_names) {
                    *fresh_tag = Some(m.id);
                }
                prev_author = None;
                rows.push(ChatRow::Fresh);
            }
        }
        // 7-minute same-author + same-persona grouping (`p.opens` vs `p.follows`); a wizz, sound, call, or system event line breaks it.
        let follows = if m.wizz || m.sound.is_some() || m.call_event || m.system_event.is_some() {
            prev_author = None;
            false
        } else {
            let group_key = format!(
                "{}|{}|{}|{}",
                m.author_id,
                m.persona.as_ref().and_then(|p| p.id.as_deref()).unwrap_or(""),
                m.author_name,
                m.persona.as_ref().and_then(|p| p.avatar.as_deref()).unwrap_or(""),
            );
            let follows = m.reply.is_none()
                && prev_author.as_deref() == Some(group_key.as_str())
                && m.at >= prev_at
                && (m.at - prev_at) <= GROUP_GAP_MS;
            prev_author = Some(group_key);
            prev_at = m.at;
            follows
        };
        if record_main_indices {
            app.chat_msg_indices.insert(m.id, rows.len());
        }
        rows.push(ChatRow::Line { ix, follows, hhmm });
    }
    rows.extend((0..pending.len()).map(ChatRow::Pending));
    rows
}

/// The rows of the main list: days, « NOUVEAU », each line grouped with the one before, ours not sent.
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn chat_rows(
    app: &mut RooftopApp,
    is_dm: bool,
    zone: i32,
    pings_me: &dyn Fn(&UnifiedMsg, &[String]) -> bool,
    fresh_id: Option<u64>,
    fresh_painted: &mut bool,
    fresh_first: &mut Option<(u64, String)>,
    fresh_tag: &mut Option<u64>,
    unified: &Rc<Vec<UnifiedMsg>>,
    known_mention_names: &[String],
    has_older: bool,
    pending: &[crate::outbox::Pending],
) -> Vec<ChatRow> {
    build_chat_rows(
        app,
        is_dm,
        zone,
        Some(pings_me),
        fresh_id,
        fresh_painted,
        fresh_first,
        fresh_tag,
        unified,
        known_mention_names,
        has_older,
        pending,
        true,
    )
}

/// The list of lines itself: kept in step with the rows, scrolled where it must be, drawn on screen.
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn chat_row_list(
    app: &mut RooftopApp,
    rc: &RoomCtx,
    text_channel_id: &String,
    my_id_for_rx: Option<String>,
    my_aliases: Rc<Vec<String>>,
    allow_broad: bool,
    fresh_first: &Option<(u64, String)>,
    flash_id: Option<u64>,
    style_view: crate::profiles::ChatStyleView,
    unified: &Rc<Vec<UnifiedMsg>>,
    known_mention_names: Rc<Vec<String>>,
    may_delete_others: bool,
    may_edit_mine: bool,
    editing_id: Option<u64>,
    can_write: bool,
    has_older: bool,
    first_id: Option<u64>,
    pending_key: String,
    pending: Vec<crate::outbox::Pending>,
    rows: Rc<Vec<ChatRow>>,
    keys: Rc<Vec<(ChatRowKey, u64)>>,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let RoomCtx {
        is_dm,
        target_id,
        t,
        w,
        a11y_on,
        dm_bubble_max_w,
        ..
    } = *rc;
    let conv = app.chat_conv_key(is_dm, &pending_key);
    let reshaped = app.sync_chat_list(conv, keys, app.store.font_scale(), app.store.lang == crate::i18n::Lang::En);

    // Older lines just came above: the line that was first stays at the top, the new ones just over it.
    if let Some(anchor) = app.older_anchor
        && first_id != Some(anchor)
        && let Some(&idx) = app.chat_msg_indices.get(&anchor)
    {
        app.older_anchor = None;
        if !app.chat_pinned_bottom {
            app.chat_glide.cancel();
            app.chat_list.scroll_to(gpui::ListOffset { item_ix: idx, offset_in_item: px(0.) });
        }
    }
    // A line asked for (a link to it, reply, notification, pin, or search result): on screen once its page is here.
    if let Some((jump_ch, jump_id)) = app.jump_to.clone()
        && jump_ch == pending_key
        && app.chat_msg_indices.contains_key(&jump_id)
    {
        app.jump_to = None;
        app.jump_to_chat_message(jump_id);
        if reshaped {
            window.request_animation_frame();
        }
    }
    // Post-layout centering & viewport settle guardrail: after GPUI measures spliced/wrapped rows or decoded media,
    // verify the target row actually sits visibly centered inside the viewport (never too high/low/clipped).
    if let Some(mut settle) = app.chat_jump_settle.clone() {
        let expired = std::time::Instant::now() > settle.until || settle.conv != app.chat_list_conv;
        if expired {
            app.chat_jump_settle = None;
        } else if let Some(&idx) = app.chat_msg_indices.get(&settle.msg_id) {
            app.chat_pinned_bottom = false;
            app.chat_glide.cancel();
            if reshaped {
                app.chat_list.scroll_to_reveal_item(idx);
                app.chat_jump_settle = Some(settle);
                window.request_animation_frame();
            } else if let Some((item_top, item_h)) = app.chat_row_px(idx) {
                let vp_h: f32 = app.chat_list.viewport_bounds().size.height.into();
                let max_y: f32 = app.chat_list.max_offset_for_scrollbar().y.into();
                let cur_y = app.chat_px_above();
                let settled = crate::ui::app::chat::scroll::is_row_settled_in_viewport(
                    item_top, item_h, cur_y, vp_h, max_y,
                );
                if !settled {
                    let target_y = crate::ui::app::chat::scroll::compute_centered_scroll_y(
                        item_top, item_h, vp_h, max_y,
                    );
                    app.chat_list
                        .set_offset_from_scrollbar(point(px(0.), px(-target_y)));
                    if settle.frames_left > 0 {
                        settle.frames_left -= 1;
                        window.request_animation_frame();
                    }
                }
                app.chat_jump_settle = Some(settle);
            } else {
                app.chat_list.scroll_to_reveal_item(idx);
                if settle.frames_left > 0 {
                    settle.frames_left -= 1;
                    window.request_animation_frame();
                }
                app.chat_jump_settle = Some(settle);
            }
        }
    }
    // A conversation's note asked for (a pin, a search result) that is not held: the page before it, one after the other;
    // none left, it no longer exists.
    if is_dm
        && let Some((jump_ch, jump_id)) = app.jump_to.clone()
        && jump_ch == pending_key
        && !app.chat_msg_indices.contains_key(&jump_id)
        && app.dm_history_synced.contains(target_id.as_str())
    {
        if has_older && first_id.is_some_and(|first| first > jump_id) {
            if app.older_asked != first_id {
                app.older_asked = first_id;
                app.load_older_messages(&target_id, true);
            }
        } else {
            app.jump_to = None;
        }
    }
    // Restore a previously scrolled-up reading position when returning to a server, channel, or DM.
    if let Some(mut restore) = app.chat_scroll_restore.clone() {
        if restore.conv != app.chat_list_conv
            || app.jump_to.is_some()
            || app.chat_jump_settle.is_some()
            || app.chat_pinned_bottom
        {
            app.chat_scroll_restore = None;
        } else {
            app.chat_pinned_bottom = false;
            app.new_jump_pending = false;
            app.chat_glide.cancel();
            let anchor_idx = restore
                .anchor_key
                .as_ref()
                .and_then(|k| app.chat_list_rows.iter().position(|(rk, _)| rk == k))
                .or_else(|| {
                    restore
                        .fallback_msg_id
                        .and_then(|id| app.chat_msg_indices.get(&id).copied())
                });
            if let Some(idx) = anchor_idx {
                let offset_in_item = if restore
                    .anchor_key
                    .as_ref()
                    .is_some_and(|k| app.chat_list_rows.get(idx).is_some_and(|(rk, _)| rk == k))
                {
                    restore.offset_in_item
                } else {
                    0.0
                };
                app.chat_list.scroll_to(gpui::ListOffset {
                    item_ix: idx,
                    offset_in_item: px(offset_in_item),
                });
            } else if !reshaped {
                let max_y: f32 = app.chat_list.max_offset_for_scrollbar().y.into();
                let clamped = restore.px_above.clamp(0.0, max_y.max(0.0));
                app.chat_list
                    .set_offset_from_scrollbar(point(px(0.), px(-clamped)));
            }
            if reshaped {
                app.chat_scroll_restore = Some(restore);
                window.request_animation_frame();
            } else if restore.frames_left > 1 {
                let top = app.chat_list.logical_scroll_top();
                let at_anchor = anchor_idx.is_some_and(|idx| {
                    top.item_ix == idx && (f32::from(top.offset_in_item) - restore.offset_in_item).abs() <= 2.0
                });
                if at_anchor {
                    app.chat_scroll_restore = None;
                } else {
                    restore.frames_left -= 1;
                    app.chat_scroll_restore = Some(restore);
                    window.request_animation_frame();
                }
            } else {
                app.chat_scroll_restore = None;
            }
        }
    }
    // Opened where it was left: the first new line, once, then the reader scrolls.
    if app.new_jump_pending
        && app.jump_to.is_none()
        && app.chat_jump_settle.is_none()
        && app.chat_scroll_restore.is_none()
        && let Some((first, _)) = fresh_first.as_ref()
        && let Some(&idx) = app.chat_msg_indices.get(first)
    {
        app.chat_pinned_bottom = false;
        app.chat_glide.cancel();
        if reshaped {
            app.chat_list.scroll_to_reveal_item(idx);
            window.request_animation_frame();
        } else {
            app.new_jump_pending = false;
            if let Some((item_top, _)) = app.chat_row_px(idx) {
                let max_y: f32 = app.chat_list.max_offset_for_scrollbar().y.into();
                let target_y = (item_top - 16.0).clamp(0.0, max_y);
                app.chat_list
                    .set_offset_from_scrollbar(point(px(0.), px(-target_y)));
            } else {
                app.chat_list.scroll_to_reveal_item(idx);
            }
        }
    }
    // The list's edges are known once it has laid these rows out: look again on the next frame.
    let jump_settling = app.jump_to.is_some()
        || app.chat_scroll_restore.is_some()
        || app.chat_jump_settle.as_ref().is_some_and(|s| std::time::Instant::now() <= s.until);
    if reshaped {
        window.request_animation_frame();
    } else if !jump_settling {
        // Older lines come by themselves near the top, as everywhere else: no button.
        if has_older
            && app.chat_px_above() < 160.0
            && first_id.is_some()
            && app.older_asked != first_id
        {
            app.older_asked = first_id;
            app.older_anchor = first_id;
            app.load_older_messages(&target_id, is_dm);
        }
        // Away from the present, the bottom brings the next lines toward it.
        if !is_dm
            && app.room_newer.contains(text_channel_id)
            && app.jump_to.is_none()
            && app.chat_px_below() < 200.0
        {
            app.load_newer_messages(&text_channel_id);
        }
    }

    let ctx = Rc::new(ChatCtx {
        t,
        w,
        a11y_on,
        is_dm,
        dm_bubble_max_w,
        chat_media_max_w: chat_media_max_w(app, rc, is_dm, dm_bubble_max_w),
        target_id: target_id.clone(),
        text_channel_id: text_channel_id.clone(),
        my_id_for_rx: my_id_for_rx.clone(),
        my_aliases,
        allow_broad,
        known_mention_names,
        may_delete_others,
        may_edit_mine,
        editing_id,
        flash_id,
        unified: unified.clone(),
        rows,
        pending,
        style_view,
        text_surfaces: Rc::new(room_text_surfaces(t, is_dm, rc.current_channel)),
        quick_reacts: app.frequent_emojis_for_context(3, is_dm),
        selection_scope: crate::ui::MsgSelectionScope::MainChat,
        group_prefix: "",
    });
    let lines = gpui::list(
        app.chat_list.clone(),
        cx.processor(move |this, ix: usize, _window, cx| render_chat_row(this, &ctx, ix, cx)),
    )
    .size_full();
    div()
        .id("room-chat-scroll")
        .role(gpui::Role::List)
        .aria_label(w.t("Messages", "Messages"))
        .relative()
        .w_full()
        .flex_1()
        .min_h_0()
        .when(can_write, |el| {
            el.on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _, window, cx| {
                    if this.editing_msg.is_none() {
                        this.focus_chat_input(window, cx);
                    }
                }),
            )
        })
        .child(lines)
        .child(track_anchor_bounds(app.chat_list_rect.clone()))
        .child(chat_wheel_catcher(cx.entity().downgrade()))
        .child(chat_scrollbar(app, t, cx.entity().downgrade()))
        .into_any_element()
}

/// « 40 nouveaux depuis 18:02 » · « @ 1 » · ✓, over the lines until Escape.
pub(in super::super) fn chat_new_bar(
    app: &RooftopApp,
    is_dm: bool,
    t: ThemeTokens,
    text_channel_id: &String,
    fresh_first: Option<(u64, String)>,
    fresh_tag: Option<u64>,
    cx: &mut Context<RooftopApp>,
) -> Option<gpui::Div> {
    app
        .new_banner
        .as_ref()
        .filter(|b| !is_dm && b.channel == *text_channel_id)
        .cloned()
        .zip(fresh_first.clone())
        .map(|(banner, (first_id, at))| {
            let label = if app.store.lang == crate::i18n::Lang::Fr {
                format!("{} {} depuis {at}", banner.count, if banner.count == 1 { "nouveau" } else { "nouveaux" })
            } else {
                format!("{} new since {at}", banner.count)
            };
            let pill = |id: &'static str| {
                div()
                    .id(id)
                    .h(px(26.))
                    .px(px(11.))
                    .rounded_full()
                    .flex()
                    .items_center()
                    .cursor_pointer()
                    .hover(|s| s.bg(gpui::rgba(0xffffff29)))
            };
            div()
                .absolute()
                .top(px(8.))
                .left_0()
                .right_0()
                .flex()
                .justify_center()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(2.))
                        .p(px(3.))
                        .rounded_full()
                        .bg(t.c(t.accent))
                        .shadow_lg()
                        .text_size(crate::theme::fsz(12.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.accent_ink))
                        .child(pill("new-bar-go").child(label).on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.jump_to_chat_message(first_id);
                            cx.notify();
                        })))
                        .when_some(fresh_tag.filter(|_| banner.tagged > 0), |el, tag_id| {
                            el.child(
                                pill("new-bar-at")
                                    .bg(gpui::rgba(0x0000002e))
                                    .child(format!("@ {}", banner.tagged))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        cx.stop_propagation();
                                        this.jump_to_chat_message(tag_id);
                                        cx.notify();
                                    })),
                            )
                        })
                        .child(pill("new-bar-read").child("✓").on_click(cx.listener(|this, _, _, cx| {
                            cx.stop_propagation();
                            this.dismiss_new_banner();
                            cx.notify();
                        }))),
                )
        })
}

/// The lines with what floats over them: the new bar, the jump to the present.
pub(in super::super) fn render_chat_scroll_view(
    t: ThemeTokens,
    w: Words,
    text_channel_id: &String,
    msg_scroll: AnyElement,
    new_bar: Option<gpui::Div>,
    dist_from_bottom: f32,
    has_unread: bool,
    away: bool,
    jump_label: String,
    announced: [Option<(u64, String)>; 2],
    suggestion_overlay: Option<AnyElement>,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    div()
        .flex_1()
        .min_h_0()
        .w_full()
        .relative()
        .flex()
        .flex_col()
        .child(
            div()
                .flex_1()
                .min_h_0()
                .w_full()
                .relative()
                .flex()
                .flex_col()
                .child(msg_scroll)
                .when_some(suggestion_overlay, |el, pop| {
                    el.child(crate::ui::overlay_layer::defer(
                        pop,
                        crate::ui::overlay_layer::z::COMPOSER_POPOVER,
                    ))
                }),
        )
        .when_some(new_bar, |el, bar| el.child(bar))
        .children(announced.into_iter().flatten().map(|(id, line)| a11y::announcer(id, line)))
        .when(away || dist_from_bottom > 110.0, |el| {
            let present_ch = text_channel_id.clone();
            // A full-width row with no hitbox, so the pill sits centred over the lines.
            el.child(
                div()
                    .absolute()
                    .left_0()
                    .right_0()
                    .bottom(px(12.))
                    .flex()
                    .justify_center()
                    .child(
                        div()
                            .id("chat-jump-bottom")
                            .role(gpui::Role::Button)
                            .aria_label(if has_unread {
                                format!("{}, {jump_label}", w.t("En bas", "Jump to bottom"))
                            } else {
                                jump_label.clone()
                            })
                            .h(px(30.))
                            .px(px(11.))
                            .rounded_full()
                            .bg(if has_unread {
                                t.c(t.accent)
                            } else {
                                t.c(t.s2)
                            })
                            .border_1()
                            .border_color(if has_unread {
                                t.c(t.accent)
                            } else {
                                t.ca(t.accent, 0x88)
                            })
                            .shadow_lg()
                            .hover(move |s| {
                                if has_unread {
                                    s.bg(t.c(t.accent_soft)).border_color(t.c(t.accent_soft))
                                } else {
                                    s.bg(t.c(t.s3)).border_color(t.c(t.accent))
                                }
                            })
                            .transitions(motion::tr_btn)
                            .flex()
                            .items_center()
                            .gap(px(5.))
                            .text_size(crate::theme::fsz(11.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(if has_unread {
                                t.c(t.accent_ink)
                            } else {
                                t.c(t.t1)
                            })
                            .cursor_pointer()
                            .on_click(cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                if this.room_newer.contains(&present_ch) {
                                    this.go_to_present(&present_ch);
                                } else {
                                    this.pin_chat_to_bottom();
                                }
                                this.clear_active_unread();
                                cx.notify();
                            }))
                            .child(icon(
                                "chevron-down",
                                13.,
                                if has_unread {
                                    t.c(t.accent_ink)
                                } else {
                                    t.c(t.accent_soft)
                                },
                            ))
                            .child(jump_label),
                    )
                    .with_animation("jump-bottom-in", motion::anim_toast_in(), |d, p| {
                        d.opacity(p).bottom(px(4. + 8. * p))
                    }),
            )
        })
}
