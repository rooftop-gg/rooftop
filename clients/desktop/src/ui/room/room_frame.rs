//! The frame of a room or a conversation: which one is open, and its pieces put together under its head.
use super::*;

/// Which room or conversation is open: whether it is one, its id, read-only or not, its name and its topic.
pub(super) fn room_identity(app: &RooftopApp, _w: Words) -> (bool, String, bool, String, Option<String>) {
    match &app.active_view {
        ActiveView::Room {
            channel_id,
            read_only,
        } => {
            let ch = app.channels.iter().find(|c| &c.id == channel_id);
            let title = ch
                .map(|c| c.name.clone())
                .unwrap_or_else(|| channel_id.clone());
            let topic = ch.and_then(|c| c.topic.clone());
            (false, channel_id.clone(), *read_only, title, topic)
        }
        ActiveView::Dm { with } => {
            (true, with.clone(), false, app.dm_name(with), None)
        }
        _ => (false, String::new(), true, "Salon".to_string(), None),
    }
}

/// The friend this conversation is with, or who asked to open it.
pub(super) fn dm_friend_of(app: &RooftopApp, is_dm: bool, target_id: &String) -> Option<crate::home::FriendPerson> {
    if is_dm && !crate::home::is_group_id(&target_id) {
        app.friends.iter().find(|f| f.id == *target_id).cloned().or_else(|| {
            app.dm_requests.iter().find(|r| r.from == *target_id).map(|r| crate::home::FriendPerson {
                profile_banner: None,
                id: r.from.clone(),
                name: r.name.clone(),
                display_name: None,
                online: false,
                status: None,
                mood: None,
                mood_emoji: None,
                mood_until: None,
                color: None,
                avatar: r.avatar.clone(),
                room: None,
                base: None,
                unread: r.unread,
                last_at: r.at,
                blocked: false,
                official: false,
                rooftop_team: false,
                early26: false,
                o4b: false,
                werewolf: false,
            })
        })
    } else {
        None
    }
}

/// The room or conversation put together: its head, the stage or the peek card, the text, the side panels.
pub(super) fn assemble_room_or_dm(
    app: &mut RooftopApp,
    rc: &RoomCtx,
    dm_friend: Option<crate::home::FriendPerson>,
    header: gpui::Div,
    mut room_head: Option<AnyElement>,
    stage_el: Option<gpui::Div>,
    compact_dock_el: Option<gpui::Div>,
    chat_el: Option<gpui::Div>,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let RoomCtx {
        t, w, ws_w, target_id, is_dm, muted, deafened, dm_group, show_peek, peek_watch_video,
        is_fullscreen_active, show_left, show_chat, stage_min_w, stacked_room, flush_space,
        members_panel_fits, live_chat_w, current_channel, show_dm_info, dm_info_docked,
        dm_info_overlay, ..
    } = *rc;
    let dm_info_panel_el: Option<AnyElement> = if show_dm_info {
        if let Some(ref f) = dm_friend {
            Some(render_info_panel(app, With::Friend(f), dm_info_overlay, t, w, cx))
        } else if let Some(ref g) = *dm_group {
            Some(render_info_panel(app, With::Group(g), dm_info_overlay, t, w, cx))
        } else {
            None
        }
    } else {
        None
    };

    let peek_el = show_peek.then(|| {
        // What plays in the room, inside the same card: its video once one watches it, else the Watch / Radio card
        // (or the launcher left open).
        let playing = current_channel.as_ref().and_then(|c| match c.watch.as_ref() {
            Some(ws) if peek_watch_video => Some(crate::ui::watch::render_watch_stage_tile(
                app,
                c,
                ws,
                is_fullscreen_active,
                false,
                false,
                1,
                t,
                w,
                cx,
            )),
            _ => crate::ui::watch::render_watch_panel(app, c, t, w, cx),
        });
        if is_fullscreen_active {
            return div().relative().flex_1().min_w_0().h_full().children(playing);
        }
        render_peek_stage(
            app,
            &target_id,
            stacked_room,
            stage_min_w,
            muted,
            deafened,
            room_head.take(),
            playing,
            peek_watch_video,
            t,
            w,
            cx,
        )
    });


    let show_workspace_drop_overlay =
        chat_el.is_none() && app.is_file_drag_active(&At::Main, cx);
    let workspace_drag_count = app.file_drag_count;

    let rtl = crate::i18n::is_rtl(app.store.lang);
    // Over the stage's inner edge: the room fills its place edge to edge, so the handle takes no room of its own.
    let split_handle = (show_left && show_chat && flush_space).then(|| {
        let dragging = app.room_split_drag.is_some();
        let start_w = live_chat_w;
        let grip = div()
            .id("room-split-handle")
            .absolute()
            .top_0()
            .when(!rtl, |el| el.left(px(-12.)))
            .when(rtl, |el| el.right(px(-12.)))
            .w(px(12.))
            .h_full()
            .flex()
            .items_center()
            .justify_center()
            .cursor_col_resize()
            .tooltip(crate::ui::tooltip_pill(
                w.t(
                    "Ajuster la largeur (double-clic : réinitialiser)",
                    "Adjust width (double-click to reset)",
                )
                .to_string(),
                t,
            ))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    if ev.click_count >= 2 {
                        this.room_split_drag = None;
                        this.store.room_chat_width = None;
                        this.store.save();
                    } else {
                        this.room_split_drag = Some((f32::from(ev.position.x), start_w));
                    }
                    cx.notify();
                }),
            )
            .child(
                div()
                    .w(px(4.))
                    .h(px(if dragging { 72. } else { 44. }))
                    .rounded_full()
                    .bg(if dragging { t.c(t.accent) } else { t.c(t.s3) })
                    .hover(|s| s.h(px(72.)).bg(t.c(t.accent))),
            );
        div().relative().w(px(0.)).h_full().flex_shrink_0().child(grip)
    });

    let (dm_info_docked_el, dm_info_overlay_el) = if dm_info_docked {
        (dm_info_panel_el, None)
    } else if dm_info_overlay {
        (None, dm_info_panel_el)
    } else {
        (None, None)
    };

    let show_members_panel = members_panel_fits
        && app.store.members_panel
        && !is_fullscreen_active;
    let members_panel_el: Option<AnyElement> = show_members_panel.then(|| {
        crate::ui::sidebar::render_members_panel(app, &target_id, t, w, cx).into_any_element()
    });

    let body = if stacked_room {
        div()
            .relative()
            .flex_1()
            .min_h_0()
            .w_full()
            .px_2()
            .pb_2()
            .flex()
            .flex_col()
            .gap_2()
            .when_some(stage_el, |col, s| col.child(s))
            .when_some(peek_el, |col, s| col.child(s))
            .when_some(chat_el, |col, c| col.child(c))
            .when_some(compact_dock_el, |col, d| col.child(d))
            .when_some(dm_info_overlay_el, |col, drawer| {
                col.child(render_dm_info_overlay_wrap(drawer, t, cx))
            })
    } else {
        div()
            .relative()
            .flex_1()
            .min_h_0()
            .w_full()
            .flex()
            .when(rtl, |row| row.flex_row_reverse())
            .when_some(stage_el, |row, s| row.child(s))
            .when_some(peek_el, |row, s| row.child(s))
            .when_some(split_handle, |row, h| row.child(h))
            .when_some(chat_el, |row, c| row.child(c))
            .when_some(members_panel_el, |row, panel| row.child(panel))
            .when_some(dm_info_docked_el, |row, panel| row.child(panel))
            .when_some(dm_info_overlay_el, |row, drawer| {
                row.child(render_dm_info_overlay_wrap(drawer, t, cx))
            })
    };

    div()
        .id("room-or-dm-drop-root")
        .capture_any_mouse_down(cx.listener(|this, _, window, cx| this.touch(&At::Main, window, cx)))
        .relative()
        .flex_1()
        .min_w_0()
        .h_full()
        .flex()
        .flex_col()
        .bg(t.shell_chat_bg())
        .on_mouse_move(cx.listener(move |this, ev: &gpui::MouseMoveEvent, _, cx| {
            let Some((start_x, start_w)) = this.room_split_drag else {
                return;
            };
            if ev.pressed_button != Some(MouseButton::Left) {
                this.room_split_drag = None;
                this.store.save();
                cx.notify();
                return;
            }
            let dx = f32::from(ev.position.x) - start_x;
            let signed_dx = if crate::i18n::is_rtl(this.store.lang) { -dx } else { dx };
            let next = clamp_room_chat_width(ws_w, stage_min_w, Some(start_w - signed_dx));
            if this.store.room_chat_width != Some(next) {
                this.store.room_chat_width = Some(next);
                cx.notify();
            }
        }))
        .on_mouse_up(
            MouseButton::Left,
            cx.listener(|this, _, _, cx| {
                if this.room_split_drag.take().is_some() {
                    this.store.save();
                    cx.notify();
                }
            }),
        )
        .when(!is_fullscreen_active && is_dm, |d| d.child(header))
        .when(!is_fullscreen_active && is_dm && rc.is_official_dm, |d| {
            d.child(render_official_trust_banner(w, t))
        })
        .child(body)
        .when(show_workspace_drop_overlay, |el| {
            el.child(render_chat_drop_overlay(workspace_drag_count, w, t))
        })
}
