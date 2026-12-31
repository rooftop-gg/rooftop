//! A room's head, at the top of its stage: its picture, name, count and topic, and its buttons.
use super::*;
use crate::ui::pieces::button::icon_button;

/// A room's head over its stage: picture, name, who is in voice, topic, and the buttons at the right.
pub(super) fn render_room_head(app: &mut RooftopApp, rc: &RoomCtx, cx: &mut Context<RooftopApp>) -> AnyElement {
    let RoomCtx {
        t, w, is_dm, target_id, title, topic_opt, in_this_call, show_left, show_stage,
        stacked_room, members_panel_fits, stage_w, current_channel, ..
    } = *rc;
    let narrow = stage_w < 560.0;
    let room_img = current_channel.as_ref().and_then(|c| app.resolve_room_image_with_tone(c));
    // The room's banner over its head: a voice room shows no text beside its stage, so the strip at the top of the
    // text (`chat_column`) never showed there. Away while streams are watched on the stage, as on the web (`.watching`).
    let streams_on_stage = show_stage
        && in_this_call
        && (!app.watched_videos.is_empty() || !app.watching_streams.is_empty());
    let banner = (!streams_on_stage)
        .then(|| current_channel.as_ref().and_then(|c| app.resolve_room_banner(c)))
        .flatten();
    let name_col = if in_this_call { t.c(t.green) } else { t.c(t.t1) };
    let here = app
        .members
        .values()
        .filter(|m| m.voice.as_ref().map(|v| v.channel.as_str()) == Some(target_id.as_str()))
        .count();
    let trouble = if !matches!(app.conn_status, crate::net::ConnStatus::Online) {
        Some(w.t("reconnexion", "reconnecting"))
    } else if in_this_call && app.latency_ms.is_some_and(|ms| ms > 300) {
        Some(w.t("liaison faible", "weak link"))
    } else {
        None
    };
    let room_timer = current_channel
        .as_ref()
        .and_then(|c| app.room_voice_timer_label(c, here));
    let count_text = match (room_timer, trouble) {
        (Some(timer), Some(why)) => format!("{} · {timer} · {why}", w.in_voice_count(here)),
        (Some(timer), None) => format!("{} · {timer}", w.in_voice_count(here)),
        (None, Some(why)) => format!("{} · {why}", w.in_voice_count(here)),
        (None, None) => w.in_voice_count(here),
    };
    let count = div()
        .id("room-head-count")
        .flex_shrink_0()
        .whitespace_nowrap()
        .text_color(if trouble.is_some() { t.c(t.amber) } else { t.c(t.t3) })
        .child(count_text);
    let may_topic = !app.is_self_guest()
        && (current_channel.as_ref().is_some_and(|c| app.may_edit_room(c)) || in_this_call);
    let topic_now = topic_opt.clone().filter(|s| !s.is_empty());
    let topic_el: Option<AnyElement> = room_head_topic(
        app,
        t,
        w,
        target_id,
        narrow,
        may_topic,
        &topic_now,
        cx,
    );
    let can_watch = current_channel
        .as_ref()
        .is_some_and(|c| !app.is_afk_channel(c));
    let watch_btn = can_watch.then(|| room_watch_button(
        app,
        t,
        w,
        target_id,
        current_channel,
        narrow,
        cx,
    ));
    let can_invite = !(!is_dm && show_left && here <= 1 && in_this_call)
        && current_channel.as_ref().is_none_or(|c| {
            !app.is_afk_channel(c) && (c.no_invite != Some(true) || app.can_manage_room(c))
        });
    let invite = can_invite.then(|| room_invite_button(t, w, target_id, title, narrow, cx));
    let translate_btn = (!is_dm
        && app.translate_available()
        && current_channel.as_ref().is_none_or(|c| !app.is_afk_channel(c)))
    .then(|| app.text_channel_for_room(target_id))
    .flatten()
    .map(|tr_ch| room_translate_button(app, t, w, tr_ch, cx));
    let rid_fav = target_id.clone();
    let is_fav = app.is_room_pinned(&target_id);
    let fav_btn = (!is_dm && current_channel.as_ref().is_some_and(|c| !app.is_afk_channel(c))).then(|| room_favorite_button(
        t,
        w,
        is_fav,
        rid_fav,
        cx,
    ));
    let notify_btn = (!is_dm && current_channel.as_ref().is_some_and(|c| !app.is_afk_channel(c))).then(|| {
        room_notify_button(app, t, w, target_id.clone(), cx)
    });
    let rid_cfg = target_id.clone();
    let can_manage_cfg = current_channel.as_ref().is_some_and(|c| {
        let caps = app.channel_caps(c);
        caps.edit || caps.moderate || caps.manage_access || caps.manage_webhooks
    });
    let cfg_pill = can_manage_cfg && !narrow;
    let cfg_btn = room_settings_button(t, w, cfg_pill, rid_cfg, cx);
    // The search magnifier and pinned messages of a room, in anchored popovers under their header buttons.
    let search_btn = (!is_dm).then(|| {
        room_search_button(t, w, app.msg_search_open, app.search_btn_rect.clone(), cx)
    });
    let pins_btn = (!is_dm && current_channel.as_ref().is_some_and(|c| c.kind == "text")).then(|| {
        let open = app.pins_menu_target() == Some((false, target_id.as_str()));
        room_pins_button(t, w, open, target_id.clone(), app.pins_btn_rect.clone(), cx)
    });

    let members_btn = members_panel_fits.then(|| room_members_button(app, t, w, cx));
    let back_home_btn = (stacked_room || (!is_dm && stage_w < 720.0)).then(|| room_back_home_button(t, w, cx));

    let can_edit_room_img = current_channel
        .as_ref()
        .is_some_and(|c| app.may_edit_room_image(c));
    let rid_head_img = target_id.clone();
    let can_switch_room = app.sorted_voice_channels().len() > 1;
    let switch_open = matches!(&app.open_menu, Some(m) if m.kind == MenuKind::RoomSwitch);
    let title_rect = new_anchor_slot();
    let title_rect_c = title_rect.clone();

    let head = div()
        .id("room-head")
        .flex_shrink_0()
        .w_full()
        .pt(px(14.))
        .pl(px(20.))
        .pr(px(14.))
        .flex()
        .items_center()
        .gap(px(10.))
        .children(back_home_btn)
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(px(3.))
                .child(
                    div()
                        .min_w_0()
                        .max_w_full()
                        .flex()
                        .items_center()
                        .child(
                            div()
                                .id("room-title")
                                .relative()
                                .min_w_0()
                                .max_w_full()
                                .flex()
                                .items_center()
                                .gap(px(8.))
                                .when(can_switch_room, |el| {
                                    el.px(px(6.))
                                        .py(px(2.))
                                        .ml(px(-6.))
                                        .rounded(px(8.))
                                        .when(switch_open, |el| el.bg(t.c(t.s2)))
                                        .hover(|s| s.bg(t.c(t.s2)))
                                        .transitions(motion::tr_btn)
                                        .cursor_pointer()
                                        .tooltip(tooltip_pill(
                                            w.t("Changer de salon", "Switch room").to_string(),
                                            t,
                                        ))
                                        .on_mouse_down(
                                            MouseButton::Left,
                                            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                                cx.stop_propagation();
                                                this.open_menu_from(
                                                    "room-switch",
                                                    MenuKind::RoomSwitch,
                                                    title_rect_c.get(),
                                                    ev.position,
                                                    false,
                                                );
                                                cx.notify();
                                            }),
                                        )
                                        .child(track_anchor_bounds(title_rect))
                                })
                                .child(if can_edit_room_img && room_img.is_none() {
                                    let rid = rid_head_img.clone();
                                    icon_button(
                                        "room-head-type-icon",
                                        22.,
                                        icon(
                                            if in_this_call { "audio-lines" } else { "volume-2" },
                                            16.,
                                            if in_this_call { t.c(t.green) } else { t.c(t.t3) },
                                        ),
                                        t.c(t.s2),
                                    )
                                    .tooltip(tooltip_pill(
                                        w.t("Ajouter une image au salon", "Add room picture").to_string(),
                                        t,
                                    ))
                                    .on_mouse_down(
                                        MouseButton::Left,
                                        cx.listener(move |this, _, _, cx| {
                                            cx.stop_propagation();
                                            this.upload_room_picture(rid.clone());
                                            cx.notify();
                                        }),
                                    )
                                    .into_any_element()
                                } else {
                                    icon(
                                        if in_this_call { "audio-lines" } else { "volume-2" },
                                        16.,
                                        if in_this_call { t.c(t.green) } else { t.c(t.t3) },
                                    )
                                    .into_any_element()
                                })
                                .when_some(room_img, |el, (im, tone)| {
                                    let plate = crate::ui::icon_contrast_plate(tone, t);
                                    el.child(
                                        div()
                                            .id("room-head-image")
                                            .flex_shrink_0()
                                            .w(px(crate::theme::glyph::CHANNEL_HEADER_ICON))
                                            .h(px(crate::theme::glyph::CHANNEL_HEADER_ICON))
                                            .rounded(px(4.))
                                            .overflow_hidden()
                                            .flex()
                                            .items_center()
                                            .justify_center()
                                            .when(can_edit_room_img, |d| {
                                                d.cursor_pointer()
                                                    .hover(|s| s.opacity(0.85))
                                                    .tooltip(tooltip_pill(
                                                        w.t("Changer l'image du salon", "Change room picture").to_string(),
                                                        t,
                                                    ))
                                                    .on_mouse_down(
                                                        MouseButton::Left,
                                                        cx.listener(move |this, _, _, cx| {
                                                            cx.stop_propagation();
                                                            this.upload_room_picture(rid_head_img.clone());
                                                            cx.notify();
                                                        }),
                                                    )
                                            })
                                            .when_some(plate, |d, bg_hex| d.bg(rgb(bg_hex)).p(px(1.5)))
                                            .child(
                                                img(im)
                                                    .size_full()
                                                    .object_fit(if plate.is_some() {
                                                        ObjectFit::Contain
                                                    } else {
                                                        ObjectFit::Cover
                                                    }),
                                            ),
                                    )
                                })
                                .child(
                                    div()
                                        .min_w_0()
                                        .truncate()
                                        .text_size(crate::theme::fsz(18.))
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(name_col)
                                        .child(title.clone()),
                                )
                                .when(current_channel.as_ref().is_some_and(|c| c.closed == Some(true)), |el| {
                                    el.child(
                                        div()
                                            .flex_shrink_0()
                                            .flex()
                                            .items_center()
                                            .gap(px(4.))
                                            .px(px(7.))
                                            .py(px(2.))
                                            .rounded_full()
                                            .bg(t.ca(t.accent, 0x1E))
                                            .border_1()
                                            .border_color(t.ca(t.accent, 0x45))
                                            .child(icon("lock", 11., t.c(t.accent_soft)))
                                            .child(
                                                div()
                                                    .text_size(crate::theme::fsz(11.))
                                                    .font_weight(FontWeight::SEMIBOLD)
                                                    .text_color(t.c(t.accent_soft))
                                                    .child(w.t("Privé", "Private")),
                                            ),
                                    )
                                })
                                .when(can_switch_room, |el| {
                                    el.child(
                                        div().flex_shrink_0().child(icon(
                                            if switch_open { "chevron-up" } else { "chevron-down" },
                                            13.,
                                            t.c(t.t3),
                                        )),
                                    )
                                }),
                        ),
                )
                .child(
                    div()
                        .min_w_0()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .text_size(crate::theme::fsz(12.5))
                        .child(count)
                        .when(topic_el.is_some(), |el| el.child(div().flex_shrink_0().text_color(t.c(t.t3)).child("·")))
                        .children(topic_el),
                ),
        )
        .children(watch_btn)
        .children(invite)
        .children(translate_btn)
        .children(fav_btn)
        .children(notify_btn)
        .children(search_btn)
        .children(pins_btn)
        .child(cfg_btn)
        .children(members_btn);
    match banner {
        Some(im) => div()
            .flex_shrink_0()
            .w_full()
            .flex()
            .flex_col()
            .child(room_banner_strip("room-head-banner", Some(im), t))
            .child(head)
            .into_any_element(),
        None => head.into_any_element(),
    }
}

/// A room's banner, a strip across the top of its stage or of its text.
/// Reserves the exact 88 px strip height even while the banner image is downloading so the
/// chat viewport below never shifts when the image arrives.
pub(super) fn room_banner_strip(id: &'static str, im: Option<Arc<RenderImage>>, t: ThemeTokens) -> AnyElement {
    div()
        .id(id)
        .flex_shrink_0()
        .w_full()
        .h(px(88.))
        .overflow_hidden()
        .border_b_1()
        .border_color(t.hairline())
        .bg(t.c(t.s2))
        .when_some(im, |d, img_data| d.child(img(img_data).size_full().object_fit(ObjectFit::Cover)))
        .into_any_element()
}

/// The room's topic under its name: its box while edited, else its words or « + Ajouter un sujet » for who may set it.
pub(super) fn room_head_topic(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    target_id: &String,
    narrow: bool,
    may_topic: bool,
    topic_now: &Option<String>,
    cx: &mut Context<RooftopApp>,
) -> Option<AnyElement> {
    if app.editing_topic && may_topic {
        let ch_t = target_id.clone();
        Some(
            div()
                .flex()
                .items_center()
                .gap_1()
                .child(
                    styled_text_input(
                        "room-topic-edit",
                        app.topic_edit_input.downgrade(),
                        w.t("Sujet du salon…", "Room topic…"),
                        t.c(t.input_well),
                        t.c(t.accent),
                        t.c(t.t1),
                        t.c(t.t3),
                    )
                    .w(px(200.))
                    .h(px(24.))
                    .py(px(3.))
                    .px_2()
                    .rounded(px(6.)),
                )
                .child(
                    div()
                        .id("room-topic-save")
                        .px_2()
                        .py(px(3.))
                        .rounded(px(6.))
                        .bg(t.c(t.accent))
                        .text_size(crate::theme::fsz(11.))
                        .text_color(rgb(0xFFFFFF))
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.save_room_topic(&ch_t, cx);
                            cx.notify();
                        }))
                        .child("OK"),
                )
                .into_any_element(),
        )
    } else if may_topic || topic_now.is_some() {
        let said = topic_now.clone().unwrap_or_else(|| {
            if narrow { w.add_topic_short() } else { w.add_topic() }.to_string()
        });
        Some(
            div()
                .id("room-topic-btn")
                .min_w_0()
                .truncate()
                .text_color(if topic_now.is_some() { t.c(t.t2) } else { t.c(t.t3) })
                .when(may_topic, |el| {
                    el.cursor_pointer()
                        .hover(|s| s.text_color(t.c(t.t1)))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.editing_topic = true;
                            this.pending_focus = Some(this.topic_edit_input.focus_handle(cx));
                            cx.notify();
                        }))
                })
                .when_some(topic_now.clone(), |el, full| el.tooltip(tooltip_pill(full, t)))
                .child(said)
                .into_any_element(),
        )
    } else {
        None
    }
}

/// The « Radio / Watch » button of the room head, lit while a radio or a video plays.
pub(super) fn room_watch_button(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    target_id: &String,
    current_channel: &Option<crate::protocol::Channel>,
    narrow: bool,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let rid = target_id.clone();
    let has_watch = current_channel.as_ref().and_then(|c| c.watch.as_ref()).is_some();
    let has_radio = !has_watch
        && current_channel.as_ref().and_then(|c| c.radio.as_ref()).is_some();
    let r_snap = app.sounds.radio.snapshot();
    let has_bg_radio = !has_watch && !has_radio && r_snap.room_id.is_some() && r_snap.radio.is_some();
    let picker_open = app.watch_picker_room.as_deref() == Some(target_id.as_str());
    let active_w = has_watch || has_radio || has_bg_radio || picker_open;
    let accent_col = if has_radio || has_bg_radio { t.green } else { t.accent };
    let accent_hi = if has_radio || has_bg_radio { t.green } else { t.accent_soft };
    div()
        .id("room-watch-btn")
        .flex_shrink_0()
        .h(px(30.))
        .when(!narrow, |el| el.px(px(11.)))
        .when(narrow, |el| el.w(px(30.)).justify_center())
        .rounded(px(8.))
        .bg(if active_w {
            gpui::Background::from(t.ca(accent_col, 0x2B))
        } else {
            t.btn_soft_bg()
        })
        .border_1()
        .border_color(if active_w {
            t.ca(accent_hi, 0x66)
        } else {
            t.hairline_strong()
        })
        .shadow(t.btn_soft_shadow())
        .hover(|s| s.bg(t.btn_soft_hover_bg()))
        .transitions(motion::tr_btn)
        .flex()
        .items_center()
        .gap(px(6.))
        .text_size(crate::theme::fsz(12.5))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(t.c(t.t1))
        .cursor_pointer()
        .tooltip(tooltip_pill(
            if has_radio {
                w.t("Radio en fond · Couper ou changer de station", "Background radio · Stop or switch station")
            } else if has_bg_radio {
                w.t("Musique en cours · Cliquer pour couper ou lancer ici", "Music playing · Click to stop or switch")
            } else if has_watch {
                w.t("Watch Together · Couper ou gérer la lecture", "Watch Together · Stop or manage playback")
            } else {
                w.t("Radio en fond & Watch Together (YouTube)", "Background Radio & Watch Together (YouTube)")
            }
            .to_string(),
            t,
        ))
        .on_click(cx.listener(move |this, _, _, cx| {
            this.toggle_watch_picker(&rid, cx);
        }))
        .child(icon(
            if has_watch { "film" } else { "music" },
            14.,
            if active_w { t.c(accent_hi) } else { t.c(t.t2) },
        ))
        .when(!narrow, |el| {
            el.child(if has_radio {
                "Radio"
            } else if has_bg_radio {
                w.t("Radio active", "Radio on")
            } else if has_watch {
                w.t("Watch actif", "Watching")
            } else {
                w.t("Radio / Watch", "Radio / Watch")
            })
        })
}

/// The « Inviter » button of the room head, which opens the invite menu.
pub(super) fn room_invite_button(
    t: ThemeTokens,
    w: Words,
    target_id: &String,
    title: &String,
    narrow: bool,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let rid = target_id.clone();
    let inv_rect = new_anchor_slot();
    let inv_rect_c = inv_rect.clone();
    div()
        .id("room-invite-btn")
        .role(gpui::Role::Button)
        .aria_label(w.invite_to(&title))
        .relative()
        .flex_shrink_0()
        .h(px(30.))
        .when(!narrow, |el| el.px(px(12.)))
        .when(narrow, |el| el.w(px(30.)).justify_center())
        .rounded(px(8.))
        .bg(t.btn_soft_bg())
        .border_1()
        .border_color(t.hairline_strong())
        .shadow(t.btn_soft_shadow())
        .hover(|s| s.bg(t.btn_soft_hover_bg()))
        .transitions(motion::tr_btn)
        .flex()
        .items_center()
        .gap(px(6.))
        .text_size(crate::theme::fsz(12.5))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(t.c(t.t1))
        .cursor_pointer()
        .tooltip(tooltip_pill(w.invite_to(&title), t))
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                this.open_menu_from(
                    format!("invite-{rid}"),
                    MenuKind::Invite(rid.clone()),
                    inv_rect_c.get(),
                    ev.position,
                    false,
                );
                cx.notify();
            }),
        )
        .child(track_anchor_bounds(inv_rect))
        .child(icon("user-plus", 14., t.c(t.t2)))
        .when(!narrow, |el| el.child(w.invite()))
}

/// The globe of the room head that toggles live translation for this room's text channel.
pub(super) fn room_translate_button(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    tr_channel: String,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let tr_on = app.is_scope_translate_on(false, &tr_channel);
    let label = if tr_on {
        w.t("Arrêter la traduction", "Stop translating")
    } else {
        w.t("Traduire ce salon", "Translate this room")
    };
    crate::ui::pieces::button::icon_button(
        "room-head-translate",
        30.,
        icon("globe", 15., if tr_on { t.c(t.accent_soft) } else { t.c(t.t2) }),
        if tr_on { t.ca(t.accent, 0x38) } else { t.c(t.s3) },
    )
    .flex_shrink_0()
    .rounded(px(8.))
    .bg(if tr_on {
        gpui::Background::from(t.ca(t.accent, 0x26))
    } else {
        t.btn_soft_bg()
    })
    .border_1()
    .border_color(if tr_on {
        t.ca(t.accent, 0x88)
    } else {
        t.hairline_strong()
    })
    .transitions(motion::tr_btn)
    .tip_button(label, t)
    .on_click(cx.listener(move |this, _, _, cx| {
        this.toggle_scope_translate(false, &tr_channel);
        cx.notify();
    }))
}

/// The star of the room head that adds the room to the favorites or takes it out.
pub(super) fn room_favorite_button(
    t: ThemeTokens,
    w: Words,
    is_fav: bool,
    rid_fav: String,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    div()
        .id("room-head-fav")
        .role(gpui::Role::Button)
        .aria_label(if is_fav { w.t("Retirer des favoris", "Remove from favorites") } else { w.t("Ajouter aux favoris", "Add to favorites") })
        .flex_shrink_0()
        .w(px(30.))
        .h(px(30.))
        .rounded(px(8.))
        .bg(if is_fav { gpui::Background::from(t.ca(t.amber, 0x24)) } else { t.btn_soft_bg() })
        .border_1()
        .border_color(if is_fav { t.ca(t.amber, 0x66) } else { t.hairline_strong() })
        .hover(|s| {
            s.bg(if is_fav {
                gpui::Background::from(t.ca(t.amber, 0x36))
            } else {
                t.btn_soft_hover_bg()
            })
        })
        .transitions(motion::tr_btn)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .tooltip(tooltip_pill(
            if is_fav {
                w.t("Retirer des favoris", "Remove from favorites")
            } else {
                w.t("Ajouter aux favoris", "Add to favorites")
            }
            .to_string(),
            t,
        ))
        .on_click(cx.listener(move |this, _, _, cx| {
            this.toggle_room_pin(&rid_fav);
            cx.notify();
        }))
        .child(icon("star", 14., if is_fav { t.c(t.amber) } else { t.c(t.t3) }))
}

/// The bell of the room head: shows current notification mode and opens quick mode & snooze choices.
pub(super) fn room_notify_button(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    rid_notify: String,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
    let is_muted = app.store.room_cut_until(&rid_notify, now_ms).is_some()
        || app.room_notify_now(&rid_notify).as_deref() == Some("muted");
    let mode = app
        .room_notify_now(&rid_notify)
        .unwrap_or_else(|| app.default_room_notify_mode().to_string());
    let is_open_hub = app.default_room_notify_mode() == "mentions";
    let highlight_all = !is_muted && mode == "all" && is_open_hub;
    let open = matches!(&app.open_menu, Some(m) if matches!(&m.kind, MenuKind::RoomNotify(id) if id == &rid_notify));
    let mode_label = if is_muted {
        w.t("Muet", "Muted")
    } else if mode == "mentions" {
        w.t("@mentions uniquement", "@mentions only")
    } else {
        w.t("Tous les messages", "All messages")
    };
    let tip = format!("{} : {mode_label}", w.t("Notifications", "Notifications"));
    let rect = new_anchor_slot();
    let rect_c = rect.clone();
    let rid_click = rid_notify.clone();
    div()
        .id("room-head-notify")
        .relative()
        .role(gpui::Role::Button)
        .aria_label(tip.clone())
        .flex_shrink_0()
        .w(px(30.))
        .h(px(30.))
        .rounded(px(8.))
        .bg(if open {
            gpui::Background::from(t.c(t.s3))
        } else if highlight_all {
            gpui::Background::from(t.ca(t.accent, 0x24))
        } else {
            t.btn_soft_bg()
        })
        .border_1()
        .border_color(if highlight_all {
            t.ca(t.accent, 0x66)
        } else {
            t.hairline_strong()
        })
        .hover(|s| {
            s.bg(if highlight_all {
                gpui::Background::from(t.ca(t.accent, 0x36))
            } else {
                t.btn_soft_hover_bg()
            })
        })
        .transitions(motion::tr_btn)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .tooltip(tooltip_pill(tip, t))
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                this.open_menu_from(
                    format!("room-notify-{rid_click}"),
                    MenuKind::RoomNotify(rid_click.clone()),
                    rect_c.get(),
                    ev.position,
                    false,
                );
                cx.notify();
            }),
        )
        .child(icon(
            if is_muted { "bell-off" } else { "bell" },
            14.,
            if is_muted {
                t.c(t.amber)
            } else if highlight_all {
                t.c(t.accent_soft)
            } else if open {
                t.c(t.t1)
            } else {
                t.c(t.t3)
            },
        ))
        .child(track_anchor_bounds(rect))
}

/// The search magnifier of a room head: opens or closes the anchored message search popover under it.
pub(super) fn room_search_button(
    t: ThemeTokens,
    w: Words,
    open: bool,
    rect: crate::ui::menu::AnchorBoundsSlot,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    div()
        .id("room-head-search")
        .relative()
        .role(gpui::Role::Button)
        .aria_label(w.t("Rechercher (Ctrl+F)", "Search (Ctrl+F)"))
        .flex_shrink_0()
        .w(px(30.))
        .h(px(30.))
        .rounded(px(8.))
        .bg(if open { gpui::Background::from(t.c(t.s3)) } else { t.btn_soft_bg() })
        .border_1()
        .border_color(t.hairline_strong())
        .hover(|s| s.bg(t.btn_soft_hover_bg()))
        .transitions(motion::tr_btn)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .tooltip(tooltip_pill(w.t("Rechercher (Ctrl+F)", "Search (Ctrl+F)").to_string(), t))
        .on_click(cx.listener(|this, _, window, cx| {
            this.toggle_msg_search(Some(window), cx);
            cx.notify();
        }))
        .child(icon("search", 15., if open { t.c(t.t1) } else { t.c(t.t2) }))
        .child(track_anchor_bounds(rect))
}

/// The pin of the room head: the panel of its pinned messages opens under it, or closes.
pub(super) fn room_pins_button(
    t: ThemeTokens,
    w: Words,
    open: bool,
    rid_pins: String,
    rect: crate::ui::menu::AnchorBoundsSlot,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    div()
        .id("room-head-pins")
        .relative()
        .role(gpui::Role::Button)
        .aria_label(w.t("Messages épinglés", "Pinned messages"))
        .flex_shrink_0()
        .w(px(30.))
        .h(px(30.))
        .rounded(px(8.))
        .bg(if open { gpui::Background::from(t.c(t.s3)) } else { t.btn_soft_bg() })
        .border_1()
        .border_color(t.hairline_strong())
        .hover(|s| s.bg(t.btn_soft_hover_bg()))
        .transitions(motion::tr_btn)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .tooltip(tooltip_pill(w.t("Messages épinglés", "Pinned messages").to_string(), t))
        .on_click(cx.listener(move |this, _, _, cx| {
            this.toggle_pins_list(&rid_pins);
            cx.notify();
        }))
        .child(icon("pin", 15., if open { t.c(t.t1) } else { t.c(t.t2) }))
        .child(track_anchor_bounds(rect))
}

/// The room head's settings button, « Gérer » for who manages the room.
pub(super) fn room_settings_button(
    t: ThemeTokens,
    w: Words,
    cfg_pill: bool,
    rid_cfg: String,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    div()
        .id("room-head-settings")
        .role(gpui::Role::Button)
        .aria_label(w.t("Réglages du salon", "Room settings"))
        .flex_shrink_0()
        .h(px(30.))
        .when(cfg_pill, |el| el.px(px(12.)).gap(px(6.)))
        .when(!cfg_pill, |el| el.w(px(30.)))
        .rounded(px(8.))
        .bg(if cfg_pill {
            gpui::Background::from(t.ca(t.accent, 0x18))
        } else {
            t.btn_soft_bg()
        })
        .border_1()
        .border_color(if cfg_pill {
            t.ca(t.accent, 0x44)
        } else {
            t.hairline_strong()
        })
        .hover(move |s| {
            s.bg(if cfg_pill {
                gpui::Background::from(t.ca(t.accent, 0x28))
            } else {
                t.btn_soft_hover_bg()
            })
        })
        .transitions(motion::tr_btn)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .tooltip(tooltip_pill(w.t("Réglages du salon", "Room settings").to_string(), t))
        .on_click(cx.listener(move |this, _, _, cx| {
            this.open_room_settings(&rid_cfg, cx);
        }))
        .child(icon(
            "sliders",
            if cfg_pill { 14. } else { 15. },
            if cfg_pill { t.c(t.accent) } else { t.c(t.t2) },
        ))
        .when(cfg_pill, |el| {
            el.text_size(crate::theme::fsz(12.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.accent))
                .child(w.t("Gérer", "Manage"))
        })
}

/// The button of the room head that shows or hides the members column.
pub(super) fn room_members_button(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let open = app.store.members_panel;
    div()
        .id("room-head-members")
        .flex_shrink_0()
        .w(px(30.))
        .h(px(30.))
        .rounded(px(8.))
        .bg(if open { gpui::Background::from(t.c(t.s3)) } else { t.btn_soft_bg() })
        .border_1()
        .border_color(t.hairline_strong())
        .hover(|s| s.bg(t.btn_soft_hover_bg()))
        .transitions(motion::tr_btn)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .tooltip(tooltip_pill(
            if open {
                w.t("Masquer les membres", "Hide members")
            } else {
                w.t("Afficher les membres", "Show members")
            }
            .to_string(),
            t,
        ))
        .on_click(cx.listener(move |this, _, _, cx| {
            this.store.members_panel = !this.store.members_panel;
            this.store.save();
            cx.notify();
        }))
        .child(icon("users", 15., if open { t.c(t.t1) } else { t.c(t.t2) }))
}

/// The arrow of the room head that goes back home, in a narrow window.
pub(super) fn room_back_home_button(t: ThemeTokens, w: Words, cx: &mut Context<RooftopApp>) -> gpui::Stateful<gpui::Div> {
    div()
        .id("room-back-home")
        .flex_shrink_0()
        .w(px(30.))
        .h(px(30.))
        .rounded(px(8.))
        .bg(t.btn_soft_bg())
        .border_1()
        .border_color(t.hairline())
        .hover(|s| s.bg(t.btn_soft_hover_bg()).border_color(t.hairline_strong()))
        .transitions(motion::tr_btn)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .tooltip(tooltip_pill(w.t("Retourner à l'Accueil", "Back to Home").to_string(), t))
        .on_click(cx.listener(|this, _, _, cx| {
            this.go_home();
            cx.notify();
        }))
        .child(icon("arrow-left", 14., t.c(t.t2)))
}
