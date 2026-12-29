//! An update: its button in the top bar and its overlay.
use super::*;

/// Compact 32x32 top-bar update button next to Inbox; hidden when up to date.
pub(super) fn render_top_update_button(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Option<AnyElement> {
    let is_en = app.store.lang == crate::i18n::Lang::En;
    let sure = app.is_update_sure_active();
    let (icon_name, bg, border, fg, tip, pulse, clickable) = match &app.update_status {
        UpdateStatus::Ready { version, .. } => {
            let ver = app.update_newer_live_major.map(|m| m.to_string()).unwrap_or_else(|| short_ver(version).to_string());
            let tip = if sure {
                w.t("Cliquer à nouveau pour couper l'appel et redémarrer", "Click again to end the call and restart").to_string()
            } else if is_en { format!("Update {ver} ready · Click to restart") } else { format!("Mise à jour {ver} prête · Cliquer pour redémarrer") };
            ("download", if sure { t.c(t.red) } else { t.c(t.green) }, if sure { t.c(t.red) } else { t.c(t.green) }, if sure { rgb(0xFFFFFF) } else { rgb(0x0D2616) }, tip, !sure, true)
        }
        UpdateStatus::Downloading { version, percent } => {
            let ver = short_ver(version);
            let tip = if is_en { format!("Downloading update {ver} ({percent} %)") } else { format!("Téléchargement mise à jour {ver} ({percent} %)") };
            ("download", t.ca(t.green, 0x26), t.ca(t.green, 0x66), t.c(t.green), tip, true, false)
        }
        UpdateStatus::Deferred { manifest } => {
            let tip = if is_en { format!("Update {} ready after call · Click to download now", manifest.major) } else { format!("Mise à jour {} prête après l'appel · Cliquer pour télécharger", manifest.major) };
            ("download", t.ca(t.amber, 0x24), t.ca(t.amber, 0x66), t.c(t.amber), tip, false, true)
        }
        UpdateStatus::Installing { version } => {
            let ver = short_ver(version);
            let tip = if is_en { format!("Installing update {ver}…") } else { format!("Installation mise à jour {ver}…") };
            ("refresh-cw", t.ca(t.green, 0x2E), t.ca(t.green, 0x80), t.c(t.green), tip, true, false)
        }
        UpdateStatus::Failed(reason) => {
            let tip = if reason.trim().is_empty() {
                w.t("Échec de la mise à jour · Cliquer pour réessayer", "Update failed · Click to retry").to_string()
            } else {
                format!("{} · {}", w.t("Échec mise à jour · Réessayer", "Update failed · Retry"), reason.trim())
            };
            ("download", t.ca(t.red, 0x24), t.ca(t.red_hi, 0x66), t.c(t.red_hi), tip, false, true)
        }
        UpdateStatus::Idle | UpdateStatus::Checking | UpdateStatus::Current(_) => return None,
    };

    let aria = tip.clone();
    let is_ready = matches!(app.update_status, UpdateStatus::Ready { .. });
    let mut btn = div()
        .id("top-update").relative().flex_shrink_0().w(px(28.)).h(px(28.)).rounded(px(8.))
        .bg(bg).border_1().border_color(border).transitions(motion::tr_btn)
        .flex().items_center().justify_center()
        .tooltip(super::super::tooltip_pill(tip, t)).role(gpui::Role::Button).aria_label(aria)
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .child(icon(icon_name, 14.5, fg));

    if clickable {
        btn = btn.cursor_pointer().hover(|s| s.opacity(0.9)).on_click(cx.listener(move |this, _, _, cx| {
            if is_ready { this.press_install_update(cx); } else { this.check_for_updates(true); cx.notify(); }
        }));
    }
    // Keep persistent update badges static (0 Hz idle GPU cost; continuous VSync pulses
    // force full-window DirectX/DWM repaints for hours while an update awaits restart).
    let _ = pulse;
    Some(btn.into_any_element())
}

/// Full-window startup / pre-install update gate overlay.
pub fn render_update_overlay(
    app: &RooftopApp,
    t: ThemeTokens,
    window: &Window,
    cx: &mut Context<RooftopApp>,
) -> Option<AnyElement> {
    let gate = app.startup_update_gate;
    if gate == StartupUpdateGate::Done { return None; }
    let w = Words::new(app.store.lang);
    let is_en = app.store.lang == crate::i18n::Lang::En;
    let window_active = app.last_window_focused;
    let left_buttons = render_window_buttons(BarSide::Left, false, w, t, window, cx);
    let right_buttons = render_window_buttons(BarSide::Right, false, w, t, window, cx);

    let (title, subtitle, progress_pct, caption) = match gate {
        StartupUpdateGate::Checking => (
            w.t("Recherche de mises à jour…", "Checking for updates…").to_string(),
            format!("Rooftop {}", crate::version::app_version()), None, None,
        ),
        StartupUpdateGate::Verifying => (
            w.t("Vérification de la dernière version…", "Checking for the latest version…").to_string(),
            w.t("Une seule installation vers la version la plus récente", "Single install straight to the newest release").to_string(),
            None, None,
        ),
        StartupUpdateGate::Downloading => {
            let (target_str, pct) = match &app.update_status {
                UpdateStatus::Downloading { version, percent } => (short_ver(version).to_string(), (*percent).min(100)),
                UpdateStatus::Ready { version, .. } => (short_ver(version).to_string(), 100),
                _ => (crate::version::app_version().to_string(), 0),
            };
            let packed = count_releases_between(&app.remote_release_notes, crate::version::app_version(), target_str.parse::<u32>().unwrap_or(0));
            let sub = if packed >= 2 {
                if is_en { format!("{} → {target_str} · {packed} updates packed", crate::version::app_version()) }
                else { format!("{} → {target_str} · {packed} mises à jour regroupées", crate::version::app_version()) }
            } else if is_en { format!("{} → {target_str} · Single update", crate::version::app_version()) }
            else { format!("{} → {target_str} · Mise à jour directe", crate::version::app_version()) };
            (w.t("Mise à jour de Rooftop…", "Updating Rooftop…").to_string(), sub, Some(pct), Some(format!("{pct} %")))
        }
        StartupUpdateGate::Installing => {
            let target_str = match &app.update_status {
                UpdateStatus::Installing { version } | UpdateStatus::Ready { version, .. } => short_ver(version).to_string(),
                _ => crate::version::app_version().to_string(),
            };
            (w.t("Installation et redémarrage…", "Installing and restarting…").to_string(), format!("Version {target_str}"), Some(100), None)
        }
        StartupUpdateGate::Done => return None,
    };

    let elapsed_secs = app.startup_update_started_at.map(|s| s.elapsed().as_secs_f32()).unwrap_or(0.0);
    let show_skip = match gate {
        StartupUpdateGate::Downloading | StartupUpdateGate::Verifying => true,
        StartupUpdateGate::Checking => elapsed_secs >= 1.2 || app.audit_scene.is_some(),
        StartupUpdateGate::Installing | StartupUpdateGate::Done => false,
    };

    let badge = div()
        .w(px(76.)).h(px(76.)).rounded(px(20.))
        .bg(gpui::linear_gradient(135., gpui::linear_color_stop(rgb(0x7665FF), 0.0), gpui::linear_color_stop(rgb(0x4435CC), 1.0)))
        .border_1().border_color(rgba(0xFFFFFF22))
        .shadow(vec![BoxShadow { color: gpui::rgb_to_hsla(rgba(0x6C5BFF66)).into(), offset: point(px(0.), px(16.)), blur_radius: px(42.), spread_radius: px(-4.), inset: false }])
        .flex().items_center().justify_center().child(brand_svg("rooftop-r-glyph", 50., 50.));
    let badge_el: AnyElement = if window_active && matches!(gate, StartupUpdateGate::Checking | StartupUpdateGate::Verifying | StartupUpdateGate::Installing) {
        badge.with_animation("upd-overlay-badge", motion::anim_live_pulse(), |el, p| el.opacity(motion::pulse_wave(p, 0.78, 1.0))).into_any_element()
    } else { badge.into_any_element() };

    let bar_fill: AnyElement = if let Some(pct) = progress_pct {
        div().h_full().w(gpui::relative((pct as f32 / 100.0).clamp(0.04, 1.0))).rounded_full()
            .bg(if pct >= 100 { t.c(t.green) } else { t.c(t.accent) }).into_any_element()
    } else if window_active {
        div().id("upd-overlay-indet").h_full().w(gpui::relative(0.42)).rounded_full().bg(t.c(t.accent_soft))
            .with_animation("upd-overlay-indet-anim", Animation::new(millis(1400)).repeat_synced(), |el, p| el.ml(gpui::relative(motion::pulse_wave(p, 0.0, 0.58))))
            .into_any_element()
    } else {
        div().h_full().w(gpui::relative(0.42)).ml(gpui::relative(0.29)).rounded_full().bg(t.c(t.accent_soft)).into_any_element()
    };

    Some(
        div().id("startup-update-overlay").absolute().inset_0().occlude().bg(t.c(t.s0)).flex().flex_col()
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation())
            .child(
                div().id("upd-overlay-drag").flex_shrink_0().h(px(44.)).w_full().px_3()
                    .when(MAC, |el| el.pl(px(76.))).when(WINDOWS, |el| el.pr(px(0.)))
                    .flex().items_center().justify_between().window_control_area(WindowControlArea::Drag)
                    .on_mouse_down(MouseButton::Left, |ev, window, _| {
                        if ev.click_count >= 2 { window.zoom_window(); } else { window.start_window_move(); }
                    })
                    .child(div().flex().items_center().children(left_buttons))
                    .child(div().flex().items_center().children(right_buttons)),
            )
            .child(
                div().flex_1().min_h_0().w_full().px_6().flex().items_center().justify_center().child(
                    div().w_full().max_w(px(340.)).flex().flex_col().items_center().gap(px(14.))
                        .child(badge_el)
                        .child(
                            div().mt(px(4.)).flex().flex_col().items_center().gap(px(5.))
                                .child(div().text_size(crate::theme::fsz(17.)).font_weight(FontWeight::BOLD).text_color(t.c(t.t1)).text_center().child(title))
                                .child(div().text_size(crate::theme::fsz(12.5)).font_weight(FontWeight::MEDIUM).text_color(t.c(t.t2)).text_center().child(subtitle)),
                        )
                        .child(
                            div().w(px(248.)).max_w_full().flex().flex_col().items_center().gap(px(6.))
                                .child(div().w_full().h(px(6.)).rounded_full().bg(t.c(t.s2)).border_1().border_color(t.hairline()).overflow_hidden().child(bar_fill))
                                .when_some(caption, |col, cap| col.child(div().font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL)).text_size(crate::theme::fsz(11.)).text_color(t.c(t.t3)).child(cap))),
                        )
                        .when(show_skip, |col| {
                            col.child(
                                div().id("upd-overlay-skip").mt(px(4.)).h(px(28.)).px_3().rounded(px(7.))
                                    .hover(|s| s.bg(t.c(t.s2)).text_color(t.c(t.t1))).transitions(motion::tr_btn)
                                    .cursor_pointer().flex().items_center().justify_center()
                                    .text_size(crate::theme::fsz(12.)).font_weight(FontWeight::MEDIUM).text_color(t.c(t.t3)).role(gpui::Role::Button)
                                    .on_click(cx.listener(|this, _, _, cx| { this.dismiss_startup_update_gate(); cx.notify(); }))
                                    .child(w.t("Plus tard", "Skip for now")),
                            )
                        }),
                ),
            )
            .child(
                div().flex_shrink_0().h(px(32.)).w_full().px_3().flex().items_center().justify_end()
                    .child(div().font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL)).text_size(crate::theme::fsz(11.)).text_color(t.c(t.t3)).child(format!("Rooftop {}", crate::version::app_version()))),
            )
            .into_any_element(),
    )
}
