//! A server's rooms, by category, in the column.
use super::*;
use crate::ui::pieces::button::icon_button;

pub(super) fn render_rooms_list(
    app: &mut RooftopApp,
    t: ThemeTokens,
    w: Words,
    win_active: bool,
    cx: &mut Context<RooftopApp>,
) -> gpui::AnyElement {
    let active_channel_drag_id = cx
        .active_drag()
        .and_then(|d| d.value.downcast_ref::<ChannelDrag>())
        .map(|d| d.id.clone());
    let active_member_drag = cx
        .active_drag()
        .and_then(|d| d.value.downcast_ref::<MemberDrag>())
        .is_some();
    let active_cat_drag_id = cx
        .active_drag()
        .and_then(|d| d.value.downcast_ref::<CategoryDrag>())
        .map(|d| d.id.clone());
    if active_channel_drag_id.is_none() {
        if app.channel_drag_target.is_some() {
            app.channel_drag_target = None;
        }
        if app.category_drag_target.is_some() {
            app.category_drag_target = None;
        }
    }
    if !active_member_drag && app.member_drag_target.is_some() {
        app.member_drag_target = None;
    }
    if active_cat_drag_id.is_none() && app.category_reorder_target.is_some() {
        app.category_reorder_target = None;
    }
    let can_reorder = app.can_reorder_channels();
    let drag_target = app.channel_drag_target.clone();
    let cat_drag_target = app.category_drag_target.clone();
    let cat_reorder_target = app.category_reorder_target.clone();
    let viewing = match &app.active_view {
        ActiveView::Room { channel_id, .. } => Some(channel_id.clone()),
        _ => None,
    };
    let mut list = div()
        .id("rooms-scroll")
        .role(gpui::Role::List)
        .aria_label(w.t("Salons", "Rooms"))
        .flex_1()
        .min_h_0()
        .overflow_y_scroll()
        .track_scroll(&app.rooms_scroll)
        .p_2()
        .flex()
        .flex_col()
        .gap(px(2.));
    let upcoming_events = app.server_events.iter().filter(|e| e.is_upcoming_or_live()).count();
    let has_live_event = app.server_events.iter().any(|e| e.status == "live");
    let mut events_row = div()
        .id("sidebar-events-btn")
        .role(gpui::Role::Button)
        .aria_label(w.t("Événements", "Events"))
        .mb_1()
        .px_2()
        .py(px(6.))
        .rounded(px(8.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(if has_live_event { t.c(t.green) } else { t.hairline() })
        .hover(move |s| s.bg(t.c(t.s3)))
        .flex()
        .items_center()
        .gap_2()
        .cursor_pointer()
        .on_click(cx.listener(|this, _, _, cx| {
            this.open_events_modal(cx);
        }))
        .child(icon("clock", 14., if has_live_event { t.c(t.green) } else { t.c(t.accent_soft) }))
        .child(
            div()
                .flex_1()
                .text_size(crate::theme::fsz(13.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .child(w.t("Événements", "Events")),
        );
    if has_live_event {
        events_row = events_row.child(
            div()
                .px_2()
                .py(px(1.))
                .rounded_full()
                .bg(t.c(t.s3))
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.green))
                .child(w.t("En cours", "Live")),
        );
    } else if upcoming_events > 0 {
        events_row = events_row.child(
            div()
                .px_2()
                .py(px(1.))
                .rounded_full()
                .bg(t.c(t.s3))
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t2))
                .child(upcoming_events.to_string()),
        );
    }
    list = list.child(events_row);
    let text_channels = app.standalone_text_channels();
    let voice_channels = app.sorted_voice_channels();
    let held: Vec<_> = text_channels.iter().chain(&voice_channels).filter(|ch| ch.has_room_key).collect();
    if !held.is_empty() {
        let title = format!("{} · {}", w.t("Mon trousseau", "My room keys"), held.len());
        list = list.child(
            div().id("room-keys").role(gpui::Role::Button).aria_label(title.clone())
                .flex().items_center().gap_1().p_2().cursor_pointer()
                .text_xs().text_color(t.c(t.t2)).hover(|s| s.bg(t.c(t.s3)))
                .child(icon(if app.room_keys_open { "chevron-down" } else { "chevron-right" }, 12., t.c(t.t2)))
                .child(title)
                .on_click(cx.listener(|this, _, _, cx| {
                    this.room_keys_open = !this.room_keys_open;
                    cx.notify();
                })),
        );
        if app.room_keys_open {
            for ch in held {
                let cid = ch.id.clone();
                let voice = ch.kind == "voice";
                let title = if !voice {
                    format!("# {}", ch.name)
                } else if app.server_voice_here() == Some(cid.as_str()) {
                    format!("♪ {}", ch.name)
                } else {
                    format!("{} · {}", w.t("Rejoindre", "Join"), ch.name)
                };
                list = list.child(
                    div().id(SharedString::from(format!("room-key-{cid}")))
                        .role(gpui::Role::Button).aria_label(title.clone())
                        .px_2().py_1().cursor_pointer().text_sm().text_color(t.c(t.t1))
                        .hover(|s| s.bg(t.c(t.s3))).truncate()
                        .child(title)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if !voice {
                                this.peek_room(&cid);
                            } else if this.server_voice_here() == Some(cid.as_str()) {
                                this.open_active_voice_room();
                            } else {
                                this.request_join_voice(&cid);
                            }
                            cx.notify();
                        })),
                );
            }
        }
    }
    let categories = app.sorted_categories();
    let valid_cat_ids: std::collections::HashSet<String> =
        categories.iter().map(|c| c.id.clone()).collect();
    let uncat_text: Vec<_> = text_channels
        .iter()
        .filter(|c| c.category_id.as_deref().is_none_or(|id| !valid_cat_ids.contains(id)))
        .cloned()
        .collect();
    let uncat_voice: Vec<_> = voice_channels
        .iter()
        .filter(|c| c.category_id.as_deref().is_none_or(|id| !valid_cat_ids.contains(id)))
        .cloned()
        .collect();
    let list_el = if text_channels.is_empty()
        && voice_channels.is_empty()
        && !app.rooms_synced
        && !matches!(
            app.conn_status,
            crate::net::ConnStatus::Offline | crate::net::ConnStatus::Refused
        )
    {
        let widths: [f32; 5] = [118.0, 90.0, 136.0, 82.0, 106.0];
        for (idx, rw) in widths.iter().enumerate() {
            let row = div()
                .h(px(32.))
                .pl(px(8.))
                .pr(px(8.))
                .rounded(px(8.))
                .flex()
                .items_center()
                .gap(px(8.))
                .child(div().w(px(14.)).h(px(14.)).rounded(px(4.)).bg(t.c(t.s3)))
                .child(div().w(px(*rw)).h(px(11.)).rounded(px(5.)).bg(t.c(t.s4)));
            if win_active {
                list = list.child(row.with_animation(
                    SharedString::from(format!("skel-room-{idx}")),
                    motion::anim_live_pulse(),
                    |el, p| el.opacity(motion::pulse_wave(p, 0.42, 0.92)),
                ));
            } else {
                list = list.child(row.opacity(0.65));
            }
        }
        list
    } else {
        let friend_names: std::collections::HashSet<String> = app
            .friends
            .iter()
            .filter(|f| !f.official)
            .map(|f| f.name.to_lowercase())
            .collect();
        let show_section_headers = categories.is_empty();

        // When custom categories hide the synthetic TEXT/VOICE headers, still expose a top drop target
        // during channel drag so an admin can drag any channel back out to top-level (uncategorized).
        if !show_section_headers && can_reorder && active_channel_drag_id.is_some() {
            let drop_into = cat_drag_target.as_deref() == Some("__uncat_drop__");
            list = list.child(
                div()
                    .id("cat-uncat-drop")
                    .mt(px(2.))
                    .mb(px(4.))
                    .px(px(6.))
                    .h(px(22.))
                    .rounded(px(5.))
                    .border_1()
                    .border_color(if drop_into { t.c(t.accent) } else { t.hairline_strong() })
                    .bg(if drop_into { t.ca(t.accent, 0x24) } else { t.c(t.s1) })
                    .flex()
                    .items_center()
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(if drop_into { t.c(t.t1) } else { t.c(t.t3) })
                    .on_drag_move::<ChannelDrag>(cx.listener(
                        |this, ev: &gpui::DragMoveEvent<ChannelDrag>, _, cx| {
                            if ev.bounds.contains(&ev.event.position) {
                                let next = Some("__uncat_drop__".to_string());
                                if this.category_drag_target != next || this.channel_drag_target.is_some() {
                                    this.category_drag_target = next;
                                    this.channel_drag_target = None;
                                    cx.notify();
                                }
                            } else if this.category_drag_target.as_deref() == Some("__uncat_drop__") {
                                this.category_drag_target = None;
                                cx.notify();
                            }
                        },
                    ))
                    .can_drop(|drag_any, _, _| drag_any.downcast_ref::<ChannelDrag>().is_some())
                    .on_drop::<ChannelDrag>(cx.listener(|this, drag: &ChannelDrag, _, cx| {
                        this.category_drag_target = None;
                        this.channel_drag_target = None;
                        this.set_channel_category(&drag.id, None);
                        cx.notify();
                    }))
                    .child(w.t("Déposer hors catégorie", "Drop outside category")),
            );
        }

        let all_channels = app.sorted_all_channels();
        let uncat_all: Vec<_> = all_channels
            .iter()
            .filter(|c| c.category_id.as_deref().is_none_or(|id| !valid_cat_ids.contains(id)))
            .cloned()
            .collect();
        let voice_first = uncat_voice.first().zip(uncat_text.first()).is_some_and(|(v, tx)| v.position < tx.position);

        let push_text_section = |mut list: gpui::Stateful<gpui::Div>,
                                 top_margin: f32,
                                 app: &mut RooftopApp,
                                 cx: &mut Context<RooftopApp>|
         -> gpui::Stateful<gpui::Div> {
            if !uncat_text.is_empty() || app.can_create_text_channel() {
                let collapsed = app.space_text_collapsed;
                let can_add = !app.is_self_guest() && app.can_create_text_channel();
                let drop_into = cat_drag_target.as_deref() == Some("__uncat_text__");
                let first_text_id = uncat_text.first().map(|c| c.id.clone());
                list = list.child(
                    div()
                        .id("cat-text-head")
                        .role(gpui::Role::Group)
                        .aria_label(w.t("SALONS TEXTE", "TEXT CHANNELS"))
                        .mt(px(top_margin))
                        .mb(px(2.))
                        .px(px(4.))
                        .h(px(22.))
                        .rounded(px(5.))
                        .when(drop_into, |el| {
                            el.bg(t.ca(t.accent, 0x24))
                                .border_1()
                                .border_color(t.c(t.accent))
                        })
                        .flex()
                        .items_center()
                        .justify_between()
                        .when(can_reorder, |el| {
                            el.on_drag_move::<ChannelDrag>(cx.listener(
                                |this, ev: &gpui::DragMoveEvent<ChannelDrag>, _, cx| {
                                    if ev.bounds.contains(&ev.event.position) {
                                        let next = Some("__uncat_text__".to_string());
                                        if this.category_drag_target != next || this.channel_drag_target.is_some() {
                                            this.category_drag_target = next;
                                            this.channel_drag_target = None;
                                            cx.notify();
                                        }
                                    } else if this.category_drag_target.as_deref() == Some("__uncat_text__") {
                                        this.category_drag_target = None;
                                        cx.notify();
                                    }
                                },
                            ))
                            .can_drop(|drag_any, _, _| drag_any.downcast_ref::<ChannelDrag>().is_some())
                            .on_drop::<ChannelDrag>(cx.listener({
                                let first_tid = first_text_id.clone();
                                move |this, drag: &ChannelDrag, _, cx| {
                                    this.category_drag_target = None;
                                    this.channel_drag_target = None;
                                    this.set_channel_category(&drag.id, None);
                                    if let Some(ref tid) = first_tid {
                                        if drag.id != *tid {
                                            this.reorder_channel_drop("all", &drag.id, tid, true);
                                        }
                                    }
                                    cx.notify();
                                }
                            }))
                        })
                        .child(
                            div()
                                .id("cat-text-toggle")
                                .role(gpui::Role::Button)
                                .aria_label(w.t("SALONS TEXTE", "TEXT CHANNELS"))
                                .flex()
                                .items_center()
                                .gap(px(4.))
                                .cursor_pointer()
                                .text_size(crate::theme::fsz(10.5))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t3))
                                .hover(|s| s.text_color(t.c(t.t1)))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.space_text_collapsed = !this.space_text_collapsed;
                                    cx.notify();
                                }))
                                .child(icon(if collapsed { "chevron-right" } else { "chevron-down" }, 11., t.c(t.t3)))
                                .child(w.t("SALONS TEXTE", "TEXT CHANNELS")),
                        )
                        .when(can_add, |row| {
                            row.child(
                                icon_button("cat-text-add", 18., icon("plus", 12., t.c(t.t3)), t.c(t.s2))
                                    .rounded(px(4.))
                                    .tooltip(tooltip_pill(w.t("Créer un salon texte", "Create text channel").to_string(), t))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.open_create_room_kind(true, cx);
                                    })),
                            )
                        }),
                );
                for ch in &uncat_text {
                    if app.space_text_collapsed && !is_text_visible_when_collapsed(app, viewing.as_deref(), ch) {
                        continue;
                    }
                    list = list.child(render_text_channel_row(
                        app,
                        ch,
                        viewing.as_deref(),
                        can_reorder,
                        active_channel_drag_id.as_deref(),
                        drag_target.as_ref(),
                        t,
                        w,
                        cx,
                    ));
                }
            }
            list
        };

        let push_voice_section = |mut list: gpui::Stateful<gpui::Div>,
                                  top_margin: f32,
                                  app: &mut RooftopApp,
                                  cx: &mut Context<RooftopApp>|
         -> gpui::Stateful<gpui::Div> {
            let collapsed = app.space_voice_collapsed;
            let can_add = app.can_create_room();
            let drop_into = cat_drag_target.as_deref() == Some("__uncat_voice__");
            let first_voice_id = uncat_voice.first().map(|c| c.id.clone());
            list = list.child(
                div()
                    .id("cat-voice-head")
                    .role(gpui::Role::Group)
                    .aria_label(w.t("SALONS VOCAUX", "VOICE CHANNELS"))
                    .mt(px(top_margin))
                    .mb(px(2.))
                    .px(px(4.))
                    .h(px(22.))
                    .rounded(px(5.))
                    .when(drop_into, |el| {
                        el.bg(t.ca(t.accent, 0x24))
                            .border_1()
                            .border_color(t.c(t.accent))
                    })
                    .flex()
                    .items_center()
                    .justify_between()
                    .when(can_reorder, |el| {
                        el.on_drag_move::<ChannelDrag>(cx.listener(
                            |this, ev: &gpui::DragMoveEvent<ChannelDrag>, _, cx| {
                                if ev.bounds.contains(&ev.event.position) {
                                    let next = Some("__uncat_voice__".to_string());
                                    if this.category_drag_target != next || this.channel_drag_target.is_some() {
                                        this.category_drag_target = next;
                                        this.channel_drag_target = None;
                                        cx.notify();
                                    }
                                } else if this.category_drag_target.as_deref() == Some("__uncat_voice__") {
                                    this.category_drag_target = None;
                                    cx.notify();
                                }
                            },
                        ))
                        .can_drop(|drag_any, _, _| drag_any.downcast_ref::<ChannelDrag>().is_some())
                        .on_drop::<ChannelDrag>(cx.listener({
                            let first_vid = first_voice_id.clone();
                            move |this, drag: &ChannelDrag, _, cx| {
                                this.category_drag_target = None;
                                this.channel_drag_target = None;
                                this.set_channel_category(&drag.id, None);
                                if let Some(ref vid) = first_vid {
                                    if drag.id != *vid {
                                        this.reorder_channel_drop("all", &drag.id, vid, true);
                                    }
                                }
                                cx.notify();
                            }
                        }))
                    })
                    .child(
                        div()
                            .id("cat-voice-toggle")
                            .role(gpui::Role::Button)
                            .aria_label(w.t("SALONS VOCAUX", "VOICE CHANNELS"))
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .cursor_pointer()
                            .text_size(crate::theme::fsz(10.5))
                            .font_weight(FontWeight::BOLD)
                            .text_color(t.c(t.t3))
                            .hover(|s| s.text_color(t.c(t.t1)))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.space_voice_collapsed = !this.space_voice_collapsed;
                                cx.notify();
                            }))
                            .child(icon(if collapsed { "chevron-right" } else { "chevron-down" }, 11., t.c(t.t3)))
                            .child(w.t("SALONS VOCAUX", "VOICE CHANNELS")),
                    )
                    .when(can_add, |row| {
                        row.child(
                            icon_button("cat-voice-add", 18., icon("plus", 12., t.c(t.t3)), t.c(t.s2))
                                .rounded(px(4.))
                                .tooltip(tooltip_pill(w.t("Créer un salon vocal", "Create voice channel").to_string(), t))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.open_create_room_kind(false, cx);
                                })),
                        )
                    }),
            );
            for ch in &uncat_voice {
                if app.space_voice_collapsed && !is_voice_visible_when_collapsed(app, viewing.as_deref(), ch) {
                    continue;
                }
                list = push_voice_channel_rows(
                    list,
                    app,
                    ch,
                    viewing.as_deref(),
                    &friend_names,
                    can_reorder,
                    active_channel_drag_id.as_deref(),
                    drag_target.as_ref(),
                    t,
                    w,
                    cx,
                );
            }
            list
        };

        if show_section_headers {
            if voice_first {
                list = push_voice_section(list, 2.0, app, cx);
                list = push_text_section(list, 10.0, app, cx);
            } else {
                list = push_text_section(list, 2.0, app, cx);
                list = push_voice_section(list, 10.0, app, cx);
            }
        } else {
            for ch in &uncat_all {
                if ch.kind == "text" {
                    list = list.child(render_text_channel_row(
                        app,
                        ch,
                        viewing.as_deref(),
                        can_reorder,
                        active_channel_drag_id.as_deref(),
                        drag_target.as_ref(),
                        t,
                        w,
                        cx,
                    ));
                } else {
                    list = push_voice_channel_rows(
                        list,
                        app,
                        ch,
                        viewing.as_deref(),
                        &friend_names,
                        can_reorder,
                        active_channel_drag_id.as_deref(),
                        drag_target.as_ref(),
                        t,
                        w,
                        cx,
                    );
                }
            }
        }

        // Custom collapsible categories (draggable to reorder + always-visible `+` create channel)
        let is_open_hub = app.server_info.as_ref().and_then(|i| i.open) == Some(true);
        let can_manage_cat_ch = !app.is_self_guest() && (app.can_reorder_channels() || app.can_create_text_channel());
        for cat in &categories {
            let collapsed = app.collapsed_categories.contains(&cat.id);
            let drop_into = cat_drag_target.as_deref() == Some(cat.id.as_str());
            let cat_drop_before = cat_reorder_target
                .as_ref()
                .is_some_and(|(id, before)| id == &cat.id && *before);
            let cat_drop_after = cat_reorder_target
                .as_ref()
                .is_some_and(|(id, before)| id == &cat.id && !*before);
            let cat_being_dragged = active_cat_drag_id.as_deref() == Some(cat.id.as_str());
            let cat_group = SharedString::from(format!("cat-head-{}", cat.id));
            let cat_id_tog = cat.id.clone();
            let cat_id_move = cat.id.clone();
            let cat_id_drop = cat.id.clone();
            let cat_id_rclick = cat.id.clone();
            let cat_id_more = cat.id.clone();
            let cat_id_add = cat.id.clone();
            let cat_id_rmv = cat.id.clone();
            let cat_id_rcan = cat.id.clone();
            let cat_id_rdrop = cat.id.clone();
            let cat_drag_payload = CategoryDrag {
                id: cat.id.clone(),
                name: cat.name.clone(),
            };
            let cat_has_text = text_channels.iter().any(|c| c.category_id.as_deref() == Some(cat.id.as_str()));
            let cat_has_voice = voice_channels.iter().any(|c| c.category_id.as_deref() == Some(cat.id.as_str()));
            let lower_cat = cat.name.to_lowercase();
            let is_voice_cat = (cat_has_voice && !cat_has_text)
                || lower_cat.contains("voice")
                || lower_cat.contains("vocal")
                || lower_cat.contains("vocaux");
            let can_add_in_cat = can_manage_cat_ch || (!app.is_self_guest() && is_open_hub && is_voice_cat);
            let cat_default_text = app.can_create_text_channel() && !is_voice_cat && (cat_has_text || !cat_has_voice);
            let more_rect = new_anchor_slot();
            let more_rect_c = more_rect.clone();
            list = list.child(
                div()
                    .id(SharedString::from(format!("cat-head-{}", cat.id)))
                    .relative()
                    .group(cat_group.clone())
                    .mt(px(10.))
                    .mb(px(2.))
                    .px(px(4.))
                    .h(px(22.))
                    .rounded(px(5.))
                    .when(cat_being_dragged, |el| el.opacity(0.45))
                    .when(drop_into, |el| {
                        el.bg(t.ca(t.accent, 0x24))
                            .border_1()
                            .border_color(t.c(t.accent))
                    })
                    .flex()
                    .items_center()
                    .justify_between()
                    .when(can_reorder, |el| {
                        el.on_drag(cat_drag_payload, move |drag, _offset, _window, cx| {
                            cx.new(|_| CategoryDragPreview {
                                name: drag.name.clone(),
                                t,
                            })
                        })
                        .on_drag_move::<CategoryDrag>(cx.listener(
                            move |this, ev: &gpui::DragMoveEvent<CategoryDrag>, _, cx| {
                                if ev.bounds.contains(&ev.event.position) {
                                    if ev.drag(cx).id != cat_id_rmv {
                                        let before = ev.event.position.y < ev.bounds.center().y;
                                        let next = Some((cat_id_rmv.clone(), before));
                                        if this.category_reorder_target != next {
                                            this.category_reorder_target = next;
                                            cx.notify();
                                        }
                                    }
                                } else if this
                                    .category_reorder_target
                                    .as_ref()
                                    .is_some_and(|(id, _)| id == &cat_id_rmv)
                                {
                                    this.category_reorder_target = None;
                                    cx.notify();
                                }
                            },
                        ))
                        .can_drop(move |drag_any, _, _| {
                            drag_any.downcast_ref::<ChannelDrag>().is_some()
                                || drag_any
                                    .downcast_ref::<CategoryDrag>()
                                    .is_some_and(|d| d.id != cat_id_rcan)
                        })
                        .on_drop::<CategoryDrag>(cx.listener(move |this, drag: &CategoryDrag, _, cx| {
                            let before = this
                                .category_reorder_target
                                .as_ref()
                                .filter(|(id, _)| id == &cat_id_rdrop)
                                .map(|(_, b)| *b)
                                .unwrap_or(true);
                            this.category_reorder_target = None;
                            this.reorder_category_drop(&drag.id, &cat_id_rdrop, before);
                            cx.notify();
                        }))
                        .on_drag_move::<ChannelDrag>(cx.listener(
                            move |this, ev: &gpui::DragMoveEvent<ChannelDrag>, _, cx| {
                                if ev.bounds.contains(&ev.event.position) {
                                    let next = Some(cat_id_move.clone());
                                    if this.category_drag_target != next || this.channel_drag_target.is_some() {
                                        this.category_drag_target = next;
                                        this.channel_drag_target = None;
                                        cx.notify();
                                    }
                                } else if this.category_drag_target.as_deref() == Some(cat_id_move.as_str()) {
                                    this.category_drag_target = None;
                                    cx.notify();
                                }
                            },
                        ))
                        .on_drop::<ChannelDrag>(cx.listener(move |this, drag: &ChannelDrag, _, cx| {
                            this.category_drag_target = None;
                            this.channel_drag_target = None;
                            this.set_channel_category(&drag.id, Some(cat_id_drop.clone()));
                            cx.notify();
                        }))
                    })
                    .when(cat_drop_before, |el| {
                        el.child(
                            div()
                                .absolute()
                                .top(px(-1.))
                                .left(px(4.))
                                .right(px(4.))
                                .h(px(2.))
                                .rounded_full()
                                .bg(t.c(t.accent)),
                        )
                    })
                    .when(cat_drop_after, |el| {
                        el.child(
                            div()
                                .absolute()
                                .bottom(px(-1.))
                                .left(px(4.))
                                .right(px(4.))
                                .h(px(2.))
                                .rounded_full()
                                .bg(t.c(t.accent)),
                        )
                    })
                    .on_mouse_down(
                        MouseButton::Right,
                        cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                            cx.stop_propagation();
                            this.open_menu_at(
                                format!("cat-{cat_id_rclick}"),
                                MenuKind::Category(cat_id_rclick.clone()),
                                ev.position,
                                false,
                            );
                            cx.notify();
                        }),
                    )
                    .child(
                        div()
                            .id(SharedString::from(format!("cat-toggle-{}", cat.id)))
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .cursor_pointer()
                            .text_size(crate::theme::fsz(10.5))
                            .font_weight(FontWeight::BOLD)
                            .text_color(t.c(t.t3))
                            .hover(|s| s.text_color(t.c(t.t1)))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if !this.collapsed_categories.remove(&cat_id_tog) {
                                    this.collapsed_categories.insert(cat_id_tog.clone());
                                }
                                cx.notify();
                            }))
                            .child(icon(if collapsed { "chevron-right" } else { "chevron-down" }, 11., t.c(t.t3)))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .truncate()
                                    .child(cat.name.to_uppercase()),
                            ),
                    )
                    .when(can_add_in_cat, |row| {
                        row.child(
                            icon_button(SharedString::from(format!("cat-add-{}", cat.id)), 18., icon("plus", 12., t.c(t.t3)), t.c(t.s2))
                                .rounded(px(4.))
                                .tooltip(tooltip_pill(w.t("Créer un salon dans la catégorie", "Create channel in category"), t))
                                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    cx.stop_propagation();
                                    this.open_create_room_in_category(Some(cat_id_add.clone()), cat_default_text, cx);
                                })),
                        )
                    })
                    .when(can_reorder, |row| {
                        row.child(
                            div()
                                .id(SharedString::from(format!("cat-more-{}", cat.id)))
                                .relative()
                                .w(px(18.))
                                .h(px(18.))
                                .rounded(px(4.))
                                .flex()
                                .items_center()
                                .justify_center()
                                .invisible()
                                .group_hover(cat_group.clone(), |s| s.visible())
                                .hover(|s| s.bg(t.c(t.s2)))
                                .cursor_pointer()
                                .tooltip(tooltip_pill(w.t("Gérer la catégorie", "Manage category"), t))
                                .on_mouse_down(
                                    MouseButton::Left,
                                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                        cx.stop_propagation();
                                        this.open_menu_from(
                                            format!("cat-{cat_id_more}"),
                                            MenuKind::Category(cat_id_more.clone()),
                                            more_rect_c.get(),
                                            ev.position,
                                            false,
                                        );
                                        cx.notify();
                                    }),
                                )
                                .on_click(|_, _, cx| cx.stop_propagation())
                                .child(track_anchor_bounds(more_rect))
                                .child(icon("more", 12., t.c(t.t3))),
                        )
                    }),
            );

            for ch in all_channels.iter().filter(|c| c.category_id.as_deref() == Some(cat.id.as_str())) {
                if ch.kind == "text" {
                    if collapsed && !is_text_visible_when_collapsed(app, viewing.as_deref(), ch) {
                        continue;
                    }
                    list = list.child(render_text_channel_row(
                        app,
                        ch,
                        viewing.as_deref(),
                        can_reorder,
                        active_channel_drag_id.as_deref(),
                        drag_target.as_ref(),
                        t,
                        w,
                        cx,
                    ));
                } else {
                    if collapsed && !is_voice_visible_when_collapsed(app, viewing.as_deref(), ch) {
                        continue;
                    }
                    list = push_voice_channel_rows(
                        list,
                        app,
                        ch,
                        viewing.as_deref(),
                        &friend_names,
                        can_reorder,
                        active_channel_drag_id.as_deref(),
                        drag_target.as_ref(),
                        t,
                        w,
                        cx,
                    );
                }
            }
        }

        list
    }
    .when(
        !app.is_self_guest()
            && app.server_info.as_ref().and_then(|i| i.open) == Some(true)
            && !app.can_reorder_channels()
            && !categories.is_empty(),
        |el| {
            el.child(
                div()
                    .id("rooms-new-bottom")
                    .role(gpui::Role::Button)
                    .aria_label(w.t("Nouveau salon", "New room"))
                    .mt_1()
                    .h(px(30.))
                    .pl(px(8.))
                    .rounded(px(8.))
                    .hover(|s| s.bg(t.c(t.s2)))
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .cursor_pointer()
                    .text_size(crate::theme::fsz(13.))
                    .text_color(t.c(t.t3))
                    .on_click(cx.listener(|this, _, _, cx| this.open_create_room(cx)))
                    .child(icon("plus", 14., t.c(t.t3)))
                    .child(w.t("Nouveau salon", "New room")),
            )
        },
    );
    let space_name = app
        .server_info
        .as_ref()
        .map(|i| i.name.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Rooftop".to_string());
    let is_private = app.in_private_space();
    let cur_slug = app.current_space_slug();
    let can_invite = cur_slug.is_some() && app.place_caps().create_invite;
    let head_slug = cur_slug.clone();
    let head_slot = new_anchor_slot();
    let head_slot_click = head_slot.clone();
    let head_menu_open = matches!(&app.open_menu, Some(m) if matches!(m.kind, MenuKind::SpaceMenu(_)) && m.tag == "space-srv-head");
    let srv_head = div()
        .id("space-srv-head")
        .relative()
        .flex_shrink_0()
        .h(px(48.))
        .pl(px(14.))
        .pr(px(10.))
        .border_b_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .justify_between()
        .gap(px(6.))
        .when(head_slug.is_some(), |el| {
            let slug_l = head_slug.clone().unwrap_or_default();
            let slug_r = slug_l.clone();
            el.role(gpui::Role::Button)
                .aria_label(space_name.clone())
                .cursor_pointer()
                .when(head_menu_open, |d| d.bg(t.c(t.s2)))
                .hover(|s| s.bg(t.c(t.s2)))
                .child(track_anchor_bounds(head_slot))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_menu_from(
                            "space-srv-head",
                            MenuKind::SpaceMenu(slug_l.clone()),
                            head_slot_click.get(),
                            ev.position,
                            false,
                        );
                        cx.notify();
                    }),
                )
                .on_mouse_down(
                    MouseButton::Right,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_menu_at(
                            "space-srv-head",
                            MenuKind::SpaceMenu(slug_r.clone()),
                            ev.position,
                            false,
                        );
                        cx.notify();
                    }),
                )
        })
        .child(
            div()
                .min_w_0()
                .flex()
                .items_center()
                .gap(px(6.))
                .child(super::super::server_card::logo(app, 24., 7.))
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .text_size(crate::theme::fsz(15.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(space_name),
                )
                .when(is_private, |row| row.child(icon("lock", 12., t.c(t.t3))))
                .when(head_slug.is_some(), |row| {
                    row.child(icon(
                        if head_menu_open { "chevron-up" } else { "chevron-down" },
                        13.,
                        t.c(t.t3),
                    ))
                }),
        )
        .when(can_invite, |row| {
            let slug_copy = cur_slug.clone().unwrap_or_default();
            row.child(
                icon_button("space-srv-invite", 28., icon("user-plus", 14., t.c(t.t3)), t.c(t.s3))
                    .role(gpui::Role::Button)
                    .aria_label(w.t("Copier le lien d'invitation", "Copy invite link"))
                    .tooltip(tooltip_pill(w.t("Copier le lien d'invitation", "Copy invite link").to_string(), t))
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.copy_space_link(&slug_copy, cx);
                        cx.notify();
                    })),
            )
        });
    let card_banner = super::super::server_card::banner(app, 96., t, win_active);
    let card_body = super::super::server_card::body(app, t, w, cx);
    let rooms_scroll_wrap = div()
        .id("rooms-scroll-wrap")
        .relative()
        .flex_1()
        .min_h_0()
        .w_full()
        .flex()
        .flex_col()
        .on_hover(cx.listener(|this, hovered, _, cx| {
            this.set_scrollbar_container_hover("rooms", *hovered, cx);
        }))
        .child(list_el)
        .child(crate::ui::scrollbar::overlay_scrollbar(
            "rooms",
            app.rooms_scroll.clone(),
            t,
            app,
            cx.entity().downgrade(),
        ));
    div()
        .size_full()
        .flex()
        .flex_col()
        .min_h_0()
        .children(card_banner)
        .child(srv_head)
        .child(card_body)
        .child(rooms_scroll_wrap)
        .into_any_element()
}
