//! The drawer to pick what to watch, and the banner of what is watched.
use super::*;

#[allow(clippy::too_many_arguments)]
pub(super) fn render_watch_drawer(
    app: &RooftopApp,
    ch: &Channel,
    ws: &WatchState,
    dismissed: bool,
    can_lead: bool,
    can_control: bool,
    is_en: bool,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let can_mutate = can_control && (!dismissed || can_lead);
    let mut drawer = div()
        .id("wt-drawer-scroll")
        .flex_shrink_0()
        .max_h(px(400.))
        .overflow_y_scroll()
        .px(px(12.))
        .py(px(10.))
        .bg(rgb(0x0D0D13))
        .border_t_1()
        .border_color(rgba(0xFFFFFF16))
        .flex()
        .flex_col()
        .gap(px(8.));
    let mut quick = div().flex().items_center().flex_wrap().gap(px(8.));
    if dismissed {
        let cid_sh2 = ch.id.clone();
        quick = quick.child(
            watch_button("wt-drawer-local-show", WatchButton::Main, 12., t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.watch_joined.insert(cid_sh2.clone());
                    this.watch_drawer_open = false;
                    cx.notify();
                }))
                .child(icon("play", 12., rgb(0xFFFFFF)))
                .child(w.t("Regarder", "Watch")),
        );
    } else {
        let cid_h2 = ch.id.clone();
        quick = quick.child(
            watch_button("wt-drawer-local-off", WatchButton::Soft, 12., t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.watch_joined.remove(&cid_h2);
                    this.watch_drawer_open = false;
                    crate::ui::stream_view::forget_peer(&mut this.stream_focus, WATCH_STREAM_KEY);
                    cx.notify();
                }))
                .child(icon("volume-x", 12., t.c(t.t2)))
                .child(w.t("Couper le son (pour moi)", "Mute & hide (for me)")),
        );
    }
    if can_mutate {
        let cid_s2 = ch.id.clone();
        quick = quick.child(
            watch_button("wt-drawer-stop", WatchButton::Stop, 12., t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.watch_drawer_open = false;
                    this.watch_joined.remove(&cid_s2);
                    crate::ui::stream_view::forget_peer(&mut this.stream_focus, WATCH_STREAM_KEY);
                    send_watch_op(this, cid_s2.clone(), "stop");
                    cx.notify();
                }))
                .child(icon("square", 11., t.c(t.red_hi)))
                .child(w.t("Arrêter pour tout le salon", "Stop for everyone")),
        );
    }
    drawer = drawer.child(quick);
    if can_mutate {
        let radio_tab = app.watch_launcher_radio;
        drawer = drawer.child(render_media_mode_tabs(
            "wt-drawer-tab-radio",
            "wt-drawer-tab-youtube",
            radio_tab,
            t,
            w,
            cx,
        ));
        if radio_tab {
            drawer = drawer
                .child(
                    div()
                        .text_size(crate::theme::fsz(10.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t3))
                        .child(w.t(
                            "PASSER EN RADIO 24/7 SANS PUB (1 CLIC)",
                            "SWITCH TO 24/7 AD-FREE RADIO (1 CLICK)",
                        )),
                )
                .child(render_radio_presets_grid(&ch.id, &ch.name, None, is_en, t, w, cx))
                .child(render_custom_radios_section(app, &ch.id, &ch.name, None, t, w, cx))
                .child(render_radio_url_bar(app, &ch.id, &ch.name, t, w, cx));
        } else {
            drawer = drawer.child(render_url_bar(app, &ch.id, true, t, w, cx));
        }
    }
    if !ws.queue.is_empty() {
        drawer = drawer.child(
            div()
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t3))
                .child(format!(
                    "{} ({})",
                    w.t("FILE D'ATTENTE", "UP NEXT"),
                    ws.queue.len()
                )),
        );
        let mut q_scroll = div()
            .id("wt-queue-scroll")
            .max_h(px(176.))
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .gap(px(5.));
        for (q_idx, item) in ws.queue.iter().enumerate() {
            let cid_rm = ch.id.clone();
            let iid = item.id.clone();
            q_scroll = q_scroll.child(
                div()
                    .px(px(10.))
                    .py(px(6.))
                    .rounded(px(8.))
                    .bg(t.c(t.s0))
                    .border_1()
                    .border_color(t.hairline())
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap(px(8.))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .text_size(crate::theme::fsz(12.))
                            .text_color(t.c(t.t1))
                            .truncate()
                            .child(format!("{}. {} · {}", q_idx + 1, item.title, item.added_by)),
                    )
                    .when(can_mutate, |row| {
                        row.child(
                            div()
                                .id(SharedString::from(format!("wt-rm-{iid}")))
                                .w(px(22.))
                                .h(px(22.))
                                .rounded(px(6.))
                                .hover(|s| s.bg(t.ca(t.red, 0x26)))
                                .cursor_pointer()
                                .flex()
                                .items_center()
                                .justify_center()
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.send_server_raw(ClientMessage::Watch {
                                        channel: cid_rm.clone(),
                                        op: "queue_remove".to_string(),
                                        video_id: None,
                                        provider: None,
                                        kind: None,
                                        title: None,
                                        live: None,
                                        at_ms: None,
                                        item_id: Some(iid.clone()),
                                        host_only: None,
                                    });
                                    cx.notify();
                                }))
                                .child(icon("trash-2", 12., t.c(t.t3))),
                        )
                    }),
            );
        }
        drawer = drawer.child(q_scroll);
    }
    drawer
}

/// Compact top-of-stage banner shown ONLY when Watch Together is dismissed for the local user
/// or popped out onto another monitor.
#[allow(clippy::too_many_arguments)]
pub(super) fn render_active_watch_banner(
    app: &RooftopApp,
    ch: &Channel,
    ws: &WatchState,
    can_lead: bool,
    can_control: bool,
    is_en: bool,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let popped = app.is_watch_popped_out();
    let by_word = w.t("par", "by");
    let status_lbl = if popped {
        w.t("Détaché sur un autre écran", "Popped out on another monitor")
    } else {
        w.t("Watch Together en cours", "Watch Together live")
    };
    let sub = format!("{status_lbl} · {by_word} {}", ws.by);

    let mut acts = div().flex_shrink_0().flex().items_center().flex_wrap().gap(px(6.));
    if popped {
        acts = acts.child(
            watch_button("wt-banner-redock", WatchButton::Main, 11.5, t)
                .on_click(cx.listener(|this, _, _, cx| {
                    this.redock_stream(WATCH_STREAM_KEY, cx);
                    cx.notify();
                }))
                .child(icon("minimize-2", 12., rgb(0xFFFFFF)))
                .child(w.t("Réintégrer", "Re-dock")),
        );
    } else {
        let cid_show = ch.id.clone();
        acts = acts.child(
            watch_button("wt-local-show", WatchButton::Main, 11.5, t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.watch_joined.insert(cid_show.clone());
                    cx.notify();
                }))
                .child(icon("play", 12., rgb(0xFFFFFF)))
                .child(w.t("Regarder", "Watch")),
        );
    }

    if can_lead {
        let cid_pol = ch.id.clone();
        let locked = ws.host_only == Some(true);
        acts = acts.child(
            div()
                .id("wt-policy")
                .h(px(28.))
                .px(px(8.))
                .rounded(px(8.))
                .hover(|s| s.bg(t.c(t.s3)))
                .cursor_pointer()
                .flex()
                .items_center()
                .gap(px(4.))
                .text_size(crate::theme::fsz(11.5))
                .font_weight(FontWeight::MEDIUM)
                .text_color(if locked { t.c(t.amber) } else { t.c(t.t2) })
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.send_server_raw(ClientMessage::Watch {
                        channel: cid_pol.clone(),
                        op: "policy".to_string(),
                        video_id: None,
                        provider: None,
                        kind: None,
                        title: None,
                        live: None,
                        at_ms: None,
                        item_id: None,
                        host_only: Some(!locked),
                    });
                    cx.notify();
                }))
                .child(icon(if locked { "lock" } else { "unlock" }, 12., if locked { t.c(t.amber) } else { t.c(t.t2) })),
        );
    }

    if can_control && popped {
        let cid_stop = ch.id.clone();
        acts = acts.child(
            watch_button("wt-stop", WatchButton::Stop, 11.5, t)
                .px(px(9.))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.watch_drawer_open = false;
                    this.watch_joined.remove(&cid_stop);
                    this.redock_stream(WATCH_STREAM_KEY, cx);
                    send_watch_op(this, cid_stop.clone(), "stop");
                    cx.notify();
                }))
                .child(icon("square", 11., t.c(t.red_hi)))
                .child(w.t("Arrêter", "Stop")),
        );
    }

    let head = div()
        .w_full()
        .flex()
        .items_center()
        .justify_between()
        .flex_wrap()
        .gap(px(10.))
        .child(
            div()
                .flex_1()
                .min_w(px(180.))
                .flex()
                .items_center()
                .gap(px(8.))
                .child(provider_badge(ws, "WATCH", false, t))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .child(
                            div()
                                .text_size(crate::theme::fsz(13.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .truncate()
                                .child(ws.title.clone()),
                        )
                        .child(
                            div()
                                .text_size(crate::theme::fsz(11.5))
                                .text_color(t.c(t.t3))
                                .child(sub),
                        ),
                ),
        )
        .child(acts);

    let mut card = div()
        .id("wt-panel")
        .flex_shrink_0()
        .mx(px(18.))
        .mt(px(8.))
        .p(px(11.))
        .rounded(px(14.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline_strong())
        .flex()
        .flex_col()
        .gap(px(8.))
        .child(head);

    if app.watch_drawer_open {
        card = card.child(render_watch_drawer(
            app,
            ch,
            ws,
            !popped,
            can_lead,
            can_control,
            is_en,
            t,
            w,
            cx,
        ));
    }
    card.into_any_element()
}

/// How a button of watching together or the radio stands out.
#[derive(Clone, Copy)]
pub(super) enum WatchButton {
    Main,
    Soft,
    /// Stops it, for everyone or for oneself.
    Stop,
    /// Tunes in to the radio.
    Listen,
}

/// The shape and colours of such a button, its words `text` high; its icon, words and action come from the caller.
pub(super) fn watch_button(id: &'static str, look: WatchButton, text: f32, t: ThemeTokens) -> gpui::Stateful<gpui::Div> {
    let base = div()
        .id(id)
        .h(px(28.))
        .px(px(10.))
        .rounded(px(8.))
        .cursor_pointer()
        .flex()
        .items_center()
        .gap(px(5.))
        .text_size(crate::theme::fsz(text))
        .font_weight(FontWeight::SEMIBOLD);
    match look {
        WatchButton::Main => base.bg(t.btn_pri_bg()).hover(|s| s.opacity(0.92)).text_color(rgb(0xFFFFFF)),
        WatchButton::Soft => base
            .bg(t.btn_soft_bg())
            .border_1()
            .border_color(t.hairline_strong())
            .hover(move |s| s.bg(t.btn_soft_hover_bg()))
            .text_color(t.c(t.t1)),
        WatchButton::Stop => {
            // A little paler on the bar of what plays than on its own line.
            let (bg, rim, bg_hover) = if text < 12. { (0x20, 0x4E, 0x34) } else { (0x22, 0x52, 0x36) };
            base.bg(t.ca(t.red, bg))
                .border_1()
                .border_color(t.ca(t.red, rim))
                .hover(move |s| s.bg(t.ca(t.red, bg_hover)))
                .text_color(t.c(t.red_hi))
        }
        WatchButton::Listen => base
            .bg(t.c(t.green))
            .hover(|s| s.opacity(0.92))
            .font_weight(FontWeight::BOLD)
            .text_color(rgb(0x06160C)), // design-ok: the dark green ink on the green button
    }
}
