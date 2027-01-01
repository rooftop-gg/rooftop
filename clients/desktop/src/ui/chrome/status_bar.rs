//! The bar at the bottom.
use super::*;

/// Bottom 32px status bar: connection/voice telemetry + updates + Feedback + What's New + version.
pub fn render_status_bar(
    app: &mut RooftopApp,
    t: ThemeTokens,
    window: &Window,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let is_ready = matches!(app.update_status, UpdateStatus::Ready { .. });
    let is_installing = matches!(app.update_status, UpdateStatus::Installing { .. });
    let is_coming = matches!(app.update_status, UpdateStatus::Downloading { .. });
    let is_failed = matches!(app.update_status, UpdateStatus::Failed(_));
    let is_deferred = matches!(app.update_status, UpdateStatus::Deferred { .. });
    let show_update = is_ready || is_installing || is_coming || is_failed || is_deferred;
    let w = Words::new(app.store.lang);
    let vp_w: f32 = window.viewport_size().width.into();
    let hide_news = vp_w < 540.0;
    let is_en = app.store.lang == crate::i18n::Lang::En;
    let in_voice = app.active_voice_channel.is_some();
    let is_looking = matches!(app.update_status, UpdateStatus::Checking);
    let update_sure = app.is_update_sure_active();
    let news_open = matches!(app.active_modal, Some(ModalKind::WhatsNew));
    let news_unread = app.has_unread_whats_new();
    let show_ver_dot = is_ready;

    let weak_link = in_voice && app.latency_ms.is_some_and(|ms| ms > 300);
    let mid_telemetry: Option<String> = if !is_ready && !is_failed {
        if in_voice {
            if app.active_voice_is_home {
                let count = app.live_peers.len() + 1;
                let base = if is_en {
                    format!("In a call, {count}")
                } else {
                    format!("En appel · {count}")
                };
                let voice_ms = app
                    .voice_conn_stats
                    .as_ref()
                    .and_then(|s| s.rtt_ms)
                    .or(app.latency_ms);
                if weak_link {
                    Some(format!("{base} · {}", w.t("liaison faible", "weak link")))
                } else if let Some(ms) = voice_ms {
                    Some(format!("{base} · {ms} ms"))
                } else {
                    Some(base)
                }
            } else {
                let rname = app
                    .active_voice_channel
                    .as_ref()
                    .and_then(|id| app.voice_channels().iter().find(|c| &c.id == id))
                    .map(|c| c.name.clone())
                    // A call in another space than the one on screen says which: "Guild · Général".
                    .map(|room| {
                        if app.voice_space.is_some() {
                            format!("{} · {room}", app.voice_space_name())
                        } else {
                            room
                        }
                    })
                    .unwrap_or_else(|| w.t("En vocal", "In voice").to_string());
                let voice_ms = app
                    .voice_conn_stats
                    .as_ref()
                    .and_then(|s| s.rtt_ms)
                    .or(app.latency_ms);
                if weak_link {
                    Some(format!("{rname} · {}", w.t("liaison faible", "weak link")))
                } else if let Some(ms) = voice_ms {
                    Some(format!("{rname} · {ms} ms"))
                } else {
                    Some(rname)
                }
            }
        } else {
            None
        }
    } else {
        None
    };

    let sb_dot = |color: u32, halo_alpha: u8, _pulse: bool, _anim_id: &'static str| -> AnyElement {
        // Static status indicator dot (0 Hz idle GPU cost; never force continuous VSync presents).
        div()
            .flex_shrink_0()
            .w(px(12.))
            .h(px(12.))
            .rounded_full()
            .bg(t.ca(color, halo_alpha))
            .flex()
            .items_center()
            .justify_center()
            .child(div().w(px(6.)).h(px(6.)).rounded_full().bg(t.c(color)))
            .into_any_element()
    };

    // Left primary slot: EITHER `#appupdate` (Downloading / Ready / Failed) OR `#sbcheck` (clickable status/update pill)
    let left_primary: AnyElement = if show_update {
        match &app.update_status {
            UpdateStatus::Downloading { version, percent } => {
                let pct = (*percent).min(100);
                let ver = short_ver(version).to_string();
                let title = if is_en {
                    format!("Updating {ver}…")
                } else {
                    format!("Mise à jour {ver}…")
                };
                div()
                    .id("sb-appupdate")
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(whats_new_pill(sb_dot(t.green, 0x38, false, "sb-upd-dl-dot"), title, t, cx))
                    .child(
                        div()
                            .w(px(92.))
                            .h(px(5.))
                            .rounded_full()
                            .bg(t.c(t.s0))
                            .border_1()
                            .border_color(t.hairline())
                            .overflow_hidden()
                            .child(
                                div()
                                    .h_full()
                                    .w(gpui::relative((pct as f32 / 100.0).clamp(0.04, 1.0)))
                                    .rounded_full()
                                    .bg(t.c(t.green)),
                            ),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(t.c(t.t3))
                            .child(format!("{pct} %")),
                    )
                    .into_any_element()
            }
            UpdateStatus::Ready { version, .. } => {
                let ver = short_ver(version).to_string();
                let title = if is_en {
                    format!("Version {ver} ready")
                } else {
                    format!("Version {ver} prête")
                };
                let go_lbl = if update_sure {
                    w.t("Redémarrer ?", "Restart?")
                } else {
                    w.t("Redémarrer", "Restart")
                };
                div()
                    .id("sb-appupdate")
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(whats_new_pill(sb_dot(t.green, 0x38, false, "sb-upd-ready-dot"), title, t, cx))
                    .child(
                        div()
                            .id("sb-update-go")
                            .h(px(22.))
                            .px(px(9.))
                            .rounded(px(5.))
                            .bg(if update_sure { t.c(t.red) } else { t.c(t.green) })
                            .hover(|s| s.opacity(0.9))
                            .flex()
                            .items_center()
                            .justify_center()
                            .text_size(crate::theme::fsz(12.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(if update_sure {
                                rgb(0xFFFFFF)
                            } else {
                                rgb(0x0D2616)
                            })
                            .cursor_pointer()
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.press_install_update(cx);
                            }))
                            .child(go_lbl),
                    )
                    .into_any_element()
            }
            UpdateStatus::Installing { version } => {
                let ver = short_ver(version).to_string();
                let title = if is_en {
                    format!("Restarting for {ver}…")
                } else {
                    format!("Redémarrage vers {ver}…")
                };
                div()
                    .id("sb-appupdate")
                    .flex()
                    .items_center()
                    .gap(px(7.))
                    .px(px(6.))
                    .child(sb_dot(t.green, 0x38, true, "sb-upd-inst-dot"))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t1))
                            .child(title),
                    )
                    .into_any_element()
            }
            UpdateStatus::Deferred { manifest } => {
                let lbl = if is_en {
                    format!("Version {} ready after call", manifest.major)
                } else {
                    format!("Version {} prête après l'appel", manifest.major)
                };
                div()
                    .id("sb-appupdate")
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(whats_new_pill(sb_dot(t.amber, 0x3D, false, "sb-upd-def-dot"), lbl, t, cx))
                    .child(update_now_button("sb-update-dlnow", w.t("Télécharger", "Download"), t, cx))
                    .into_any_element()
            }
            UpdateStatus::Failed(reason) => {
                let fail_label = if let Some(ref ver) = app.store.update_failed_version {
                    let short = crate::updater::short_ver(ver);
                    if app.store.lang == crate::i18n::Lang::En {
                        format!("Update {short} failed")
                    } else {
                        format!("Échec mise à jour {short}")
                    }
                } else {
                    w.t("Échec, nouvel essai plus tard", "Failed, trying again later")
                        .to_string()
                };
                div()
                    .id("sb-appupdate")
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .child(
                        update_pill(sb_dot(t.red_hi, 0x3D, false, "sb-upd-fail-dot"), fail_label, t).when(!reason.is_empty(), |el| {
                            el.tooltip(super::super::tooltip_pill(reason.clone(), t))
                        }),
                    )
                    .child(update_now_button("sb-update-retry", w.t("Réessayer", "Retry"), t, cx))
                    .child(
                        crate::ui::pieces::button::text_button(
                            "sb-update-dl-manual",
                            crate::ui::pieces::button::Kind::Soft,
                            w.t("Télécharger", "Download"),
                            t,
                        )
                        .h(px(22.))
                        .px(px(8.))
                        .text_size(crate::theme::fsz(11.5))
                        .on_click(|_, _, _| {
                            crate::os_shell::open_external("https://rooftop.gg/download");
                        }),
                    )
                    .into_any_element()
            }
            _ => div().into_any_element(),
        }
    } else {
        let has_cached_view = !app.channels.is_empty();
        let connecting_grace = has_cached_view
            && (app.short_cut()
                || app.conn_connecting_since.is_some_and(|at| {
                    at.elapsed() < std::time::Duration::from_millis(super::super::CONNECTING_UI_GRACE_MS)
                }));
        let offline = !matches!(app.conn_status, ConnStatus::Online) && !connecting_grace;
        let initial_sync = !app.rooms_synced
            && matches!(app.conn_status, ConnStatus::Idle | ConnStatus::Connecting)
            && !connecting_grace;
        let (dot_col, dot_pulse, label_txt) = if is_looking {
            (t.amber, true, w.t("Recherche…", "Checking…"))
        } else if initial_sync {
            (t.accent_soft, true, w.t("Connexion…", "Connecting…"))
        } else if offline {
            (t.amber, true, w.t("reconnexion", "reconnecting"))
        } else if matches!(app.update_status, UpdateStatus::Current(_)) {
            (t.green, false, w.t("À jour", "Up to date"))
        } else {
            (t.green, false, w.t("Connecté", "Connected"))
        };
        let mut pill = div()
            .id("sb-check")
            .h(px(20.))
            .px(px(6.))
            .rounded(px(5.))
            .flex()
            .items_center()
            .gap(px(6.))
            .text_size(crate::theme::fsz(11.5))
            .font_weight(FontWeight::NORMAL)
            .text_color(if offline || is_looking { t.c(t.t2) } else { t.c(t.t3) })
            .transitions(motion::tr_btn)
            .child(sb_dot(dot_col, 0x30, dot_pulse, "sb-check-dot"))
            .child(label_txt);
        if !is_looking {
            pill = pill
                .cursor_pointer()
                .hover(|s| s.bg(t.c(t.s2)).text_color(t.c(t.t1)))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.check_for_updates(true);
                    cx.notify();
                }));
        }
        pill.into_any_element()
    };

    let ready_bar_bg = rgb(blend_hex(t.s1, t.green, 0.07));

    div()
        .h(px(28.))
        .w_full()
        .px_3()
        .bg(if is_ready { ready_bar_bg } else { t.shell_header_bg(t.s0) })
        .border_t_1()
        .border_color(if is_ready {
            t.ca(t.green, 0x5C)
        } else {
            t.hairline()
        })
        .flex()
        .items_center()
        .justify_between()
        .gap(px(10.))
        // Left: `#sbcheck` / `#appupdate` + `·` + `#sbmid` clickable telemetry
        .child(
            div()
                .flex_1()
                .min_w_0()
                .overflow_hidden()
                .flex()
                .items_center()
                .gap(px(6.))
                .child(left_primary)
                .when_some(mid_telemetry, |row, mid| {
                    let mut mid_btn = div()
                        .id("sb-mid")
                        .min_w_0()
                        .h(px(22.))
                        .px(px(6.))
                        .rounded(px(5.))
                        .flex()
                        .items_center()
                        .truncate()
                        .text_size(crate::theme::fsz(12.))
                        .font_weight(FontWeight::NORMAL)
                        .text_color(if weak_link { t.c(t.amber) } else { t.c(t.t3) })
                        .transitions(motion::tr_btn)
                        .child(mid);
                    if in_voice {
                        mid_btn = mid_btn
                            .cursor_pointer()
                            .hover(|s| s.bg(t.c(t.s2)).text_color(t.c(t.t1)))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.open_settings(crate::ui::SettingsTab::AudioVideo);
                                cx.notify();
                            }));
                    }
                    row.child(div().text_size(crate::theme::fsz(12.)).text_color(t.c(t.t3)).child("·"))
                        .child(mid_btn)
                }),
        )
        // Right: Feedback | Quoi de neuf | Rooftop version plaque (`src/app/shell/window.css`)
        .child(
            div()
                .flex_shrink_0()
                .flex()
                .items_center()
                .gap(px(6.))
                .child(
                    div()
                        .id("sb-feedback")
                        .relative()
                        .h(px(22.))
                        .px(px(7.))
                        .rounded(px(5.))
                        .flex()
                        .items_center()
                        .gap(px(5.))
                        .text_size(crate::theme::fsz(12.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(t.c(t.t3))
                        .cursor_pointer()
                        .hover(|s| s.bg(t.c(t.s2)).text_color(t.c(t.t1)))
                        .transitions(motion::tr_btn)
                        .on_click(cx.listener(|this, _, window, cx| {
                            this.open_feedback_modal(window, cx);
                        }))
                        .child(icon("message-square", 12., t.c(t.t2)))
                        .child(w.feedback()),
                )
                .when(!hide_news, |el| {
                    let unread_hi = news_unread && !news_open;
                    el.child(div().w(px(1.)).h(px(14.)).bg(t.hairline()))
                        .child(
                            div()
                                .id("sb-whatsnew")
                                .role(gpui::Role::Button)
                                .aria_label(w.whats_new())
                                .h(px(22.))
                                .px(px(7.))
                                .rounded(px(5.))
                                .when(news_open, |b| b.bg(t.c(t.s2)))
                                .flex()
                                .items_center()
                                .gap(px(5.))
                                .text_size(crate::theme::fsz(12.))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(if unread_hi || news_open {
                                    t.c(t.t1)
                                } else {
                                    t.c(t.t3)
                                })
                                .cursor_pointer()
                                .hover(|s| s.bg(t.c(t.s2)).text_color(t.c(t.t1)))
                                .transitions(motion::tr_btn)
                                .on_click(cx.listener(|this, _, _, cx| {
                                    if matches!(this.active_modal, Some(ModalKind::WhatsNew)) {
                                        this.active_modal = None;
                                    } else {
                                        this.open_whats_new();
                                    }
                                    cx.notify();
                                }))
                                .child(icon(
                                    "sparkles",
                                    12.,
                                    if unread_hi || news_open {
                                        t.c(t.t1)
                                    } else {
                                        t.c(t.t2)
                                    },
                                ))
                                .child(w.whats_new())
                                .when(news_unread, |btn| {
                                    btn.child(div().w(px(6.)).h(px(6.)).rounded_full().bg(t.c(t.green)))
                                }),
                        )
                })
                .child(div().w(px(1.)).h(px(14.)).bg(t.hairline()))
                .child(
                    div()
                        .id("sb-version")
                        .h(px(20.))
                        .px(px(8.))
                        .rounded(px(5.))
                        .bg(if news_open { t.c(t.s2) } else { t.c(t.s1) })
                        .border_1()
                        .border_color(if is_ready {
                            t.ca(t.green, 0x73)
                        } else {
                            t.hairline()
                        })
                        .flex()
                        .items_center()
                        .justify_center()
                        .gap(px(6.))
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(if is_ready || news_open {
                            t.c(t.t1)
                        } else {
                            t.c(t.t3)
                        })
                        .cursor_pointer()
                        .hover(|s| s.bg(t.c(t.s3)).text_color(t.c(t.t1)))
                        .transitions(motion::tr_btn)
                        .on_click(cx.listener(|this, _, _, cx| {
                            if matches!(this.active_modal, Some(ModalKind::WhatsNew)) {
                                this.active_modal = None;
                            } else {
                                this.open_whats_new();
                            }
                            cx.notify();
                        }))
                        .when(show_ver_dot, |btn| {
                            btn.child(div().w(px(6.)).h(px(6.)).rounded_full().bg(t.c(t.green)))
                        })
                        .child(format!("Rooftop {}", crate::version::app_version())),
                ),
        )
}

/// What the update is doing: its dot and a few words.
fn update_pill(dot: AnyElement, label: String, t: ThemeTokens) -> gpui::Stateful<gpui::Div> {
    div()
        .id("sb-appupdate-what")
        .h(px(22.))
        .px(px(6.))
        .rounded(px(5.))
        .flex()
        .items_center()
        .gap(px(7.))
        .child(dot)
        .child(
            div()
                .text_size(crate::theme::fsz(12.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .child(label),
        )
}

/// An `update_pill` that opens what is new.
fn whats_new_pill(
    dot: AnyElement,
    label: String,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    update_pill(dot, label, t)
        .hover(move |s| s.bg(t.c(t.s2)))
        .cursor_pointer()
        .on_click(cx.listener(|this, _, _, cx| {
            this.open_whats_new();
            cx.notify();
        }))
}

/// The button that asks for the update at once.
fn update_now_button(
    id: &'static str,
    label: &'static str,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .h(px(22.))
        .px(px(9.))
        .rounded(px(5.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline_strong())
        .hover(move |s| s.bg(t.c(t.s3)))
        .flex()
        .items_center()
        .justify_center()
        .text_size(crate::theme::fsz(12.))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(t.c(t.t1))
        .cursor_pointer()
        .on_click(cx.listener(|this, _, _, cx| {
            this.check_for_updates(true);
            cx.notify();
        }))
        .child(label)
}
