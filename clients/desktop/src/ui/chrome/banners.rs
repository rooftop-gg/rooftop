//! Banners over the window: streamer mode, a restart to come, a call ringing.
use super::*;

/// Unified floating Live Session Dock pinned right beneath the topbar whenever browsing away from an
/// active voice call and/or listening to a room's Background Radio: replaces stacked green banners
/// with ONE calm obsidian glass capsule, distinct emerald (voice) vs violet (radio) accents, and
/// living audio-equalizer motion (`0 Hz` idle when unfocused).
/// Purple top banner shown whenever Streamer Mode is active, with a 1-click disable button.
pub fn render_streamer_mode_banner(
    app: &RooftopApp,
    _t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Option<AnyElement> {
    if !app.is_streamer_mode_active() {
        return None;
    }
    let w = Words::new(app.store.lang);
    let label = w.t(
        "Mode Streamer actif · Infos sensibles masquées",
        "Streamer Mode active · Sensitive info hidden",
    );
    let disable_label = w.t("Désactiver", "Disable");
    Some(
        div()
            .id("streamer-mode-banner")
            .flex_shrink_0()
            .w_full()
            .px(px(14.))
            .py(px(7.))
            .bg(rgb(0x5B21B6))
            .border_b_1()
            .border_color(rgba(0xA78BFA55))
            .flex()
            .items_center()
            .justify_between()
            .gap_3()
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(icon("eye-off", 14., rgb(0xF5F3FF)))
                    .child(
                        div()
                            .text_xs()
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(rgb(0xF5F3FF))
                            .child(label),
                    ),
            )
            .child(
                div()
                    .id("streamer-mode-disable")
                    .px(px(10.))
                    .py(px(3.))
                    .rounded(px(6.))
                    .bg(rgba(0xFFFFFF22))
                    .border_1()
                    .border_color(rgba(0xFFFFFF44))
                    .hover(|s| s.bg(rgba(0xFFFFFF38)))
                    .cursor_pointer()
                    .text_xs()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(rgb(0xFFFFFF))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.disable_streamer_mode();
                        cx.notify();
                    }))
                    .child(disable_label),
            )
            .into_any_element(),
    )
}

pub fn render_reboot_banner(
    app: &RooftopApp,
    t: ThemeTokens,
    _cx: &mut Context<RooftopApp>,
) -> Option<AnyElement> {
    let r = app.reboot_notice.as_ref()?;
    let w = Words::new(app.store.lang);
    let now = std::time::Instant::now();
    let rem = r.deadline.saturating_duration_since(now);
    let rem_sec = ((rem.as_millis() + 999) / 1000) as u32;
    let reconnecting = r.reconnecting || rem.is_zero();
    let frac = if reconnecting {
        0.0_f32
    } else {
        (rem.as_secs_f32() / (r.total_secs.max(1) as f32)).clamp(0.0, 1.0)
    };
    let title = if reconnecting {
        w.t(
            "Serveur Rooftop en cours de redémarrage…",
            "Rooftop server is restarting…",
        )
        .to_string()
    } else if app.store.lang == crate::i18n::Lang::En {
        format!("Rooftop server update in {rem_sec} s")
    } else {
        format!("Mise à jour du serveur Rooftop dans {rem_sec} s")
    };
    let sub = if reconnecting {
        w.t(
            "Mise à jour en cours · reconnexion automatique",
            "Update in progress · automatic reconnect",
        )
    } else {
        w.t(
            "Courte coupure prévue · reconnexion automatique",
            "Brief planned restart · automatic reconnect",
        )
    };
    let pill = if reconnecting {
        w.t("Reconnexion…", "Reconnecting…").to_string()
    } else {
        format!("{rem_sec} s")
    };

    Some(
        div()
            .id("reboot-banner-wrap")
            .flex_shrink_0()
            .w_full()
            .px(px(14.))
            .pt(px(8.))
            .pb(px(4.))
            .flex()
            .justify_center()
            .child(
                div()
                    .id("reboot-banner")
                    .relative()
                    .w_full()
                    .max_w(px(680.))
                    .rounded(px(13.))
                    .overflow_hidden()
                    .bg(rgb(0x181109))
                    .border_1()
                    .border_color(gpui::rgba(0xF59E0B72))
                    .px(px(13.))
                    .pt(px(9.))
                    .pb(px(11.))
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap(px(12.))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .items_center()
                            .gap(px(10.))
                            .child(
                                div()
                                    .flex_shrink_0()
                                    .w(px(28.))
                                    .h(px(28.))
                                    .rounded(px(9.))
                                    .bg(gpui::rgba(0xF59E0B2E))
                                    .border_1()
                                    .border_color(gpui::rgba(0xF59E0B5C))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .child(icon("refresh-cw", 14., rgb(0xFBBF24))),
                            )
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .flex()
                                    .flex_col()
                                    .gap(px(1.))
                                    .child(
                                        div()
                                            .text_size(crate::theme::fsz(13.))
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(rgb(0xFFFBEB))
                                            .truncate()
                                            .child(title),
                                    )
                                    .child(
                                        div()
                                            .text_size(crate::theme::fsz(11.5))
                                            .text_color(gpui::rgba(0xFEF3C7C6))
                                            .truncate()
                                            .child(sub),
                                    ),
                            ),
                    )
                    .child(
                        div()
                            .flex_shrink_0()
                            .px(px(10.))
                            .py(px(4.))
                            .rounded_full()
                            .bg(gpui::rgba(0xF59E0B38))
                            .border_1()
                            .border_color(gpui::rgba(0xF59E0B80))
                            .text_size(crate::theme::fsz(12.))
                            .font_weight(FontWeight::BOLD)
                            .text_color(rgb(0xFDE68A))
                            .child(pill),
                    )
                    .child(
                        div()
                            .absolute()
                            .left_0()
                            .right_0()
                            .bottom_0()
                            .h(px(3.))
                            .bg(gpui::rgba(0xF59E0B28))
                            .child(
                                div()
                                    .h_full()
                                    .w(gpui::relative(frac))
                                    .bg(t.c(t.amber)),
                            ),
                    ),
            )
            .into_any_element(),
    )
}

/// Incoming DM/Group voice call ringing card (`#ringcard`) cleanly centered in the window.
pub fn render_incoming_ring(
    app: &mut RooftopApp,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Option<impl IntoElement> {
    let ring = app.incoming_ring.clone()?;
    let w = Words::new(app.store.lang);
    let with_acc = ring.with.clone();
    let with_dec = ring.with.clone();

    let caller_av = app
        .friends
        .iter()
        .find(|f| f.id == ring.with || f.name.eq_ignore_ascii_case(&ring.from_name))
        .and_then(|f| app.resolve_avatar(f.avatar.as_deref(), true, &f.name));
    let sub_line = w.t("t'appelle", "is calling you").to_string();

    Some(
        div()
            .absolute()
            .top(px(60.))
            .left_0()
            .right_0()
            .px_3()
            .flex()
            .justify_center()
            .child(
                div()
                    .id("incoming-ring-card")
                    .relative()
                    .occlude()
                    .w_full()
                    .max_w(px(356.))
                    .p_3()
                    .rounded(px(14.))
                    .bg(t.c(t.s1))
                    .border_1()
                    .border_color(t.hairline_strong())
                    .shadow(t.floating_shadow())
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .items_center()
                            .gap(px(10.))
                            .child(
                                div()
                                    .flex_shrink_0()
                                    .w(px(40.))
                                    .h(px(40.))
                                    .rounded_full()
                                    .bg(t.ca(t.green, 0x24))
                                    .border_2()
                                    .border_color(t.c(t.green))
                                    .overflow_hidden()
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .map(|el| match caller_av {
                                        Some(im) => el.child(img(im).size_full().rounded_full().object_fit(ObjectFit::Cover)),
                                        None => el.child(icon("phone", 16., t.c(t.green))),
                                    })
                                    .map(|el| {
                                        if app.last_window_focused {
                                            el.with_animation("ring-pulse", motion::anim_ring_pulse(), |d, p| {
                                                d.opacity(motion::pulse_wave(p, 0.65, 1.0))
                                            })
                                            .into_any_element()
                                        } else {
                                            el.into_any_element()
                                        }
                                    }),
                            )
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .flex()
                                    .flex_col()
                                    .child(
                                        div()
                                            .truncate()
                                            .text_size(crate::theme::fsz(15.))
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(t.c(t.t1))
                                            .child(ring.from_name),
                                    )
                                    .child(
                                        div()
                                            .truncate()
                                            .text_size(crate::theme::fsz(13.))
                                            .text_color(t.c(t.t3))
                                            .child(sub_line),
                                    ),
                            ),
                    )
                    .child(
                        div()
                            .flex_shrink_0()
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .child(
                                div()
                                    .id("ring-decline")
                                    .w(px(36.))
                                    .h(px(36.))
                                    .rounded_full()
                                    .bg(t.btn_danger_bg())
                                    .shadow(t.btn_soft_shadow())
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .cursor_pointer()
                                    .hover(|s| s.opacity(0.9))
                                    .transitions(motion::tr_btn)
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.decline_dm_call(&with_dec);
                                        cx.notify();
                                    }))
                                    .child(icon("hang-up", 16., rgb(0xFFFFFF))),
                            )
                            .child(
                                div()
                                    .id("ring-accept")
                                    .w(px(36.))
                                    .h(px(36.))
                                    .rounded_full()
                                    .bg(t.c(t.green))
                                    .shadow(t.btn_soft_shadow())
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .cursor_pointer()
                                    .hover(|s| s.opacity(0.9))
                                    .transitions(motion::tr_btn)
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.accept_dm_call(&with_acc);
                                        cx.notify();
                                    }))
                                    .child(icon("phone", 16., rgb(0x0A1A10))),
                            ),
                    )
                    .child(super::super::menu::track_overlay_cutout(
                        app.overlay_cutouts.clone(),
                        14.0,
                    )),
            ),
    )
}
