//! One's own dock at the foot of the column: the face, the status, the voice buttons.
use super::*;

/// Permanent bottom-left User Control Bar + stacked Voice Status Card.
/// Anchored at the bottom of `render_sidebar()` (Servers & Messages) and docked bottom-left on Home.
pub fn render_user_dock(
    app: &RooftopApp,
    t: ThemeTokens,
    floating: bool,
    _window: &Window,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let muted = app
        .audio_shared
        .muted
        .load(std::sync::atomic::Ordering::Relaxed);
    let deafened = app
        .audio_shared
        .deafened
        .load(std::sync::atomic::Ordering::Relaxed);
    let mic_off = muted || deafened;

    // ---- Top stacked voice card (shown whenever active_voice_channel.is_some()) ----
    let voice_card = app.active_voice_channel.as_ref().map(|vc_id| {
        let vc_name = if app.active_voice_is_home {
            app.friends
                .iter()
                .find(|f| &f.id == vc_id)
                .map(|f| super::super::friend_shown_name(f).to_string())
                .unwrap_or_else(|| w.t("Appel", "Call").to_string())
        } else {
            app.channels
                .iter()
                .find(|c| &c.id == vc_id)
                .map(|c| c.name.clone())
                .or_else(|| app.voice_spot().map(|s| s.label).filter(|s| !s.is_empty()))
                .unwrap_or_else(|| w.t("Salon vocal", "Voice").to_string())
        };
        let srv_name = if app.active_voice_is_home {
            w.t("Appel privé", "Direct call").to_string()
        } else if let Some(vs) = app.voice_space.as_ref() {
            vs.info
                .as_ref()
                .map(|s| s.name.clone())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Rooftop".to_string())
        } else {
            app.server_info
                .as_ref()
                .map(|s| s.name.clone())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Rooftop".to_string())
        };
        let voice_reconnecting = app.media_reconnecting_since.is_some()
            || app.livekit_channel.is_none()
            || (!app.active_voice_is_home
                && app.voice_space.is_none()
                && !matches!(app.conn_status, crate::net::ConnStatus::Online));
        let rtt_ms = app.voice_conn_stats.as_ref().and_then(|s| s.rtt_ms);
        let loss_pct = app.voice_conn_stats.as_ref().and_then(|s| s.packet_loss_pct);
        let status_col = if voice_reconnecting {
            t.c(t.amber)
        } else if loss_pct.is_some_and(|l| l >= 5.0) || rtt_ms.is_some_and(|r| r >= 220) {
            t.c(t.red_hi)
        } else if loss_pct.is_some_and(|l| l >= 1.5) || rtt_ms.is_some_and(|r| r >= 110) {
            t.c(t.amber)
        } else {
            t.c(t.green)
        };
        let status_lbl = if voice_reconnecting {
            w.t("Reconnexion…", "Reconnecting…").to_string()
        } else if let Some(ms) = rtt_ms {
            format!("{} ({ms} ms)", w.t("Voix connectée", "Voice connected"))
        } else {
            w.t("Voix connectée", "Voice connected").to_string()
        };

        let voice_timer = app.active_voice_timer_label();
        let conn_rect = new_anchor_slot();
        let conn_rect_c = conn_rect.clone();
        let cam_rect = new_anchor_slot();
        let cam_rect_c = cam_rect.clone();
        let tools_rect = new_anchor_slot();
        let tools_rect_c = tools_rect.clone();

        let sbx_open = matches!(
            app.active_modal,
            Some(crate::ui::ModalKind::PickerBoard(crate::ui::BoardTab::Soundbox))
        );
        let sbx_playing = app.is_soundbox_playing();
        let sbx_lit = sbx_open || sbx_playing;
        let is_recording = app.recorder.is_recording();

        let quick_btn = |id: &'static str, ico: &'static str, bg: gpui::Rgba, fg: gpui::Rgba, active_bdr: Option<gpui::Rgba>| {
            div()
                .id(id)
                .flex_1()
                .h(px(26.))
                .rounded(px(7.))
                .bg(bg)
                .border_1()
                .border_color(active_bdr.unwrap_or_else(|| t.hairline()))
                .hover(|s| s.opacity(0.88))
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .child(icon(ico, 13.5, fg))
        };

        div()
            .id("udock-voice")
            .w_full()
            .px(px(8.))
            .pt(px(7.))
            .pb(px(7.))
            .bg(t.ca(t.s0, 0xCC))
            .when(floating, |el| el.rounded_t(px(12.)))
            .when(!floating, |el| el.border_t_1().border_color(t.hairline()))
            .flex()
            .flex_col()
            .gap(px(6.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap(px(6.))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .gap(px(1.))
                            .child(
                                div()
                                    .id("udock-conn-info")
                                    .role(gpui::Role::Button)
                                    .aria_label(w.t("Infos de connexion", "Connection info"))
                                    .relative()
                                    .flex()
                                    .items_center()
                                    .gap(px(5.))
                                    .rounded(px(5.))
                                    .px(px(2.))
                                    .py(px(1.))
                                    .hover(|s| s.bg(t.c(t.s2)))
                                    .cursor_pointer()
                                    .child(track_anchor_bounds(conn_rect))
                                    .tooltip(tooltip_pill(
                                        w.t("Infos de connexion", "Connection info").to_string(),
                                        t,
                                    ))
                                    .on_mouse_down(
                                        MouseButton::Left,
                                        cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                            cx.stop_propagation();
                                            this.open_menu_from(
                                                "udock-conn-info",
                                                MenuKind::ConnectionInfo,
                                                conn_rect_c.get(),
                                                ev.position,
                                                true,
                                            );
                                            cx.notify();
                                        }),
                                    )
                                    .child(icon("audio-lines", 12., status_col))
                                    .when(
                                        app.voice_e2ee.status == rooftop_core::mls::VoiceE2eeStatus::Active
                                            || (app.voice_e2ee.status == rooftop_core::mls::VoiceE2eeStatus::Warning
                                                && app.voice_e2ee.warning_reason
                                                    != Some(rooftop_core::mls::VoiceE2eeWarning::E2eeUnavailable)),
                                        |el| {
                                            let shield_col = if app.voice_e2ee.status
                                                == rooftop_core::mls::VoiceE2eeStatus::Active
                                            {
                                                t.c(t.green)
                                            } else if app.voice_e2ee.warning_reason
                                                == Some(rooftop_core::mls::VoiceE2eeWarning::GhostPeer)
                                            {
                                                t.c(t.red_hi)
                                            } else {
                                                t.c(t.amber)
                                            };
                                            el.child(icon("shield", 11.5, shield_col))
                                        },
                                    )
                                    .child(
                                        div()
                                            .flex_1()
                                            .min_w_0()
                                            .truncate()
                                            .text_size(crate::theme::fsz(11.5))
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(status_col)
                                            .child(status_lbl),
                                    ),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .justify_between()
                                    .gap(px(6.))
                                    .min_w_0()
                                    .child(
                                        div()
                                            .id("udock-return")
                                            .flex_1()
                                            .min_w_0()
                                            .px(px(2.))
                                            .truncate()
                                            .text_size(crate::theme::fsz(10.5))
                                            .text_color(t.c(t.t3))
                                            .hover(|s| s.text_color(t.c(t.t1)))
                                            .cursor_pointer()
                                            .tooltip(tooltip_pill(
                                                w.t("Revenir au salon vocal", "Return to voice channel").to_string(),
                                                t,
                                            ))
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.open_active_voice_room();
                                                cx.notify();
                                            }))
                                            .child(format!("{vc_name} · {srv_name}")),
                                    )
                                    .when_some(voice_timer, |row, timer| {
                                        row.child(
                                            div()
                                                .id("udock-timer")
                                                .flex_shrink_0()
                                                .pr(px(2.))
                                                .text_size(crate::theme::fsz(10.5))
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(status_col)
                                                .child(timer),
                                        )
                                    }),
                            ),
                    )
                    .child(
                        div()
                            .id("udock-leave")
                            .flex_shrink_0()
                            .w(px(30.))
                            .h(px(30.))
                            .rounded(px(8.))
                            .bg(t.ca(t.red, 0x29))
                            .border_1()
                            .border_color(t.ca(t.red, 0x55))
                            .hover(|s| s.bg(t.btn_danger_bg()))
                            .flex()
                            .items_center()
                            .justify_center()
                            .cursor_pointer()
                            .tip_button(w.t("Quitter le vocal", "Disconnect"), t)
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.leave_voice();
                                cx.notify();
                            }))
                            .child(icon("hang-up", 14.5, t.c(t.red_hi))),
                    ),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(4.))
                    .child(
                        quick_btn(
                            "udock-cam",
                            if app.cam_on { "video" } else { "video-off" },
                            if app.cam_on { t.c(t.green) } else { t.c(t.s2) },
                            if app.cam_on { rgb(0x0A0A0C) } else { t.c(t.t2) },
                            app.cam_on.then(|| t.c(t.green)),
                        )
                        .relative()
                        .child(track_anchor_bounds(cam_rect))
                        .tip_button(
                            if app.cam_on {
                                w.t("Couper la caméra", "Turn off camera")
                            } else {
                                w.t("Activer la caméra", "Turn on camera")
                            },
                            t,
                        )
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.toggle_camera();
                            cx.notify();
                        }))
                        .on_mouse_down(
                            MouseButton::Right,
                            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                cx.stop_propagation();
                                this.refresh_cameras();
                                this.open_menu_from(
                                    "udock-cam",
                                    MenuKind::DockCam,
                                    cam_rect_c.get(),
                                    ev.position,
                                    true,
                                );
                                cx.notify();
                            }),
                        ),
                    )
                    .child(
                        quick_btn(
                            "udock-share",
                            if app.sharing_screen {
                                "screen-share-off"
                            } else {
                                "screen-share"
                            },
                            if app.sharing_screen { t.c(t.green) } else { t.c(t.s2) },
                            if app.sharing_screen { rgb(0x0A0A0C) } else { t.c(t.t2) },
                            app.sharing_screen.then(|| t.c(t.green)),
                        )
                        .tip_button(
                            if app.sharing_screen {
                                w.t("Arrêter le partage", "Stop sharing")
                            } else {
                                w.t("Partager l'écran", "Share screen")
                            },
                            t,
                        )
                        .on_click(cx.listener(|this, _, _, cx| {
                            if this.sharing_screen {
                                this.stop_screen_share();
                            } else {
                                this.open_screen_picker();
                            }
                            cx.notify();
                        })),
                    )
                    .child(
                        quick_btn(
                            "udock-sfx",
                            "music",
                            if sbx_lit { t.c(t.accent) } else { t.c(t.s2) },
                            if sbx_lit { rgb(0xFFFFFF) } else { t.c(t.t2) },
                            sbx_lit.then(|| t.c(t.accent)),
                        )
                        .tip_button(
                            if sbx_playing {
                                w.t("Soundbox (clic droit : stop)", "Soundbox (right-click: stop)")
                            } else {
                                w.t("Soundbox", "Soundbox")
                            },
                            t,
                        )
                        .on_click(cx.listener(|this, _, _, cx| {
                            if matches!(
                                this.active_modal,
                                Some(crate::ui::ModalKind::PickerBoard(crate::ui::BoardTab::Soundbox))
                            ) {
                                this.close_picker_board();
                                cx.notify();
                            } else {
                                this.open_soundbox_from_voice(cx);
                            }
                        }))
                        .on_mouse_down(
                            MouseButton::Right,
                            cx.listener(|this, _, _, cx| {
                                if this.is_soundbox_playing() {
                                    cx.stop_propagation();
                                    this.stop_soundbox();
                                    cx.notify();
                                }
                            }),
                        ),
                    )
                    .when(app.can_dock_wizz(), |row| {
                        let wizz_cd = app.dock_wizz_cooldown_secs();
                        let wizz_disabled = wizz_cd.is_some();
                        let wizz_tip = match wizz_cd {
                            Some(secs) => format!("{} ({secs} s)", w.t("Envoyer un wizz", "Send a nudge")),
                            None => w.t("Envoyer un wizz", "Send a nudge").to_string(),
                        };
                        row.child(
                            quick_btn(
                                "udock-wizz",
                                "zap",
                                t.c(t.s2),
                                if wizz_disabled { t.c(t.t3) } else { t.c(t.amber) },
                                None,
                            )
                            .when(wizz_disabled, |el| el.opacity(0.45).cursor_default())
                            .tip_button(wizz_tip, t)
                            .when(!wizz_disabled, |el| {
                                el.on_click(cx.listener(|this, _, _, cx| {
                                    this.trigger_dock_wizz();
                                    cx.notify();
                                }))
                            }),
                        )
                    })
                    .child(
                        quick_btn(
                            "udock-tools",
                            "sliders",
                            if is_recording { t.c(t.red) } else { t.c(t.s2) },
                            if is_recording { rgb(0xFFFFFF) } else { t.c(t.t2) },
                            is_recording.then(|| t.c(t.red)),
                        )
                        .relative()
                        .child(track_anchor_bounds(tools_rect))
                        .tip_button(
                            w.t("Outils audio & enregistrement", "Audio tools & recording"),
                            t,
                        )
                        .on_mouse_down(
                            MouseButton::Left,
                            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                cx.stop_propagation();
                                this.open_menu_from(
                                    "udock-tools",
                                    MenuKind::DockTools,
                                    tools_rect_c.get(),
                                    ev.position,
                                    true,
                                );
                                cx.notify();
                            }),
                        ),
                    ),
            )
    });

    // ---- Permanent bottom user bar (both idle & in voice) ----
    let active_prof = app.active_profile_for_context();
    let me_name = active_prof.name.clone();
    let me_av = app.resolve_avatar(active_prof.avatar.as_deref(), true, &me_name);
    let self_presence = app.presence_for_self();
    let status = self_presence.status;
    let me_mood = active_prof
        .mood
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&app.store.mood);
    let me_emoji = app.store.mood_emoji.trim();
    let combined_mood = match (me_emoji.is_empty(), me_mood.trim().is_empty()) {
        (false, false) => format!("{me_emoji} {}", me_mood.trim()),
        (false, true) => me_emoji.to_string(),
        (true, false) => me_mood.trim().to_string(),
        (true, true) => String::new(),
    };
    let sub_line = if !combined_mood.is_empty() {
        combined_mood
    } else {
        self_presence.label(app.store.status, w).to_string()
    };

    let prof_rect = new_anchor_slot();
    let prof_rect_c = prof_rect.clone();
    let prof_rect_r = prof_rect.clone();
    let mic_rect = new_anchor_slot();
    let mic_rect_c1 = mic_rect.clone();
    let mic_rect_c2 = mic_rect.clone();
    let head_rect = new_anchor_slot();
    let head_rect_c1 = head_rect.clone();
    let head_rect_c2 = head_rect.clone();

    let status_menu_open = app.open_menu.as_ref().is_some_and(|m| m.tag == "status-dock");

    let user_row = div()
        .id("udock-bar")
        .w_full()
        .min_h(px(52.))
        .py(px(6.))
        .px(px(4.))
        .when(!floating, |el| el.bg(t.shell_header_bg(t.s1)))
        .when(!floating || voice_card.is_some(), |el| {
            el.border_t_1().border_color(t.hairline())
        })
        .flex()
        .items_center()
        .gap(px(3.))
        .child(
            div()
                .id("udock-profile")
                .role(gpui::Role::Button)
                .aria_label(me_name.clone())
                .tooltip(tooltip_pill(me_name.clone(), t))
                .relative()
                .flex_1()
                .min_w_0()
                .min_h(px(38.))
                .py(px(2.))
                .px(px(3.))
                .rounded(px(8.))
                .bg(if status_menu_open { t.c(t.s3) } else { t.ca(t.s1, 0x00) })
                .hover(|s| s.bg(t.c(t.s2)))
                .transitions(motion::tr_btn)
                .cursor_pointer()
                .flex()
                .items_center()
                .gap(px(6.))
                .child(track_anchor_bounds(prof_rect))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_menu_from(
                            "status-dock",
                            MenuKind::Status,
                            prof_rect_c.get(),
                            ev.position,
                            true,
                        );
                        cx.notify();
                    }),
                )
                // A right click opens the same menu, as one expects of one's own name.
                .on_mouse_down(
                    MouseButton::Right,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_menu_from(
                            "status-dock",
                            MenuKind::Status,
                            prof_rect_r.get(),
                            ev.position,
                            true,
                        );
                        cx.notify();
                    }),
                )
                .child(render_avatar(me_av, 32., status, false, false, t.c(t.s1), t))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .child(
                            div()
                                .truncate()
                                .text_size(crate::theme::fsz(12.5))
                                .line_height(crate::theme::fsz(15.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(me_name),
                        )
                        .child({
                            let mute_rem = app
                                .store
                                .notify_mute_remaining_label(crate::ui::now_ms(), app.store.lang == crate::i18n::Lang::En);
                            div()
                                .flex()
                                .items_center()
                                .gap(px(4.))
                                .min_w_0()
                                .when(mute_rem.is_some(), |row| {
                                    row.child(icon("bell-off", 10.5, t.c(t.amber)))
                                })
                                .child(
                                    div()
                                        .flex_1()
                                        .min_w_0()
                                        .truncate()
                                        .text_size(crate::theme::fsz(10.5))
                                        .line_height(crate::theme::fsz(13.))
                                        .text_color(if mute_rem.is_some() { t.c(t.amber) } else { t.c(t.t3) })
                                        .child(match mute_rem {
                                            Some(rem) => format!("{} · {rem}", w.t("Muet", "Muted")),
                                            None => sub_line,
                                        }),
                                )
                        }),
                ),
        )
        .child(
            div()
                .flex_shrink_0()
                .flex()
                .items_center()
                .gap(px(3.))
                // Unified SOTA dock geometry: all 3 controls share exact 30 px outer height, 8 px radius,
                // 26 px primary icon cell (14.5 px icon), and 12 px chevron cell (41x30, 41x30, 30x30).
                // Split Mic button [🎤 | ▾]
                .child({
                    div()
                        .id("udock-mic-split")
                        .role(gpui::Role::Group)
                        .aria_label(w.t("Micro", "Microphone"))
                        .relative()
                        .flex_shrink_0()
                        .h(px(30.))
                        .flex()
                        .items_center()
                        .rounded(px(8.))
                        .bg(if mic_off {
                            t.ca(t.red, 0x26)
                        } else {
                            t.c(t.s2)
                        })
                        .border_1()
                        .border_color(if mic_off {
                            t.ca(t.red, 0x66)
                        } else {
                            t.hairline()
                        })
                        .overflow_hidden()
                        .child(track_anchor_bounds(mic_rect))
                        .child(
                            div()
                                .id("udock-mic")
                                .w(px(26.))
                                .h_full()
                                .flex()
                                .items_center()
                                .justify_center()
                                .cursor_pointer()
                                .hover(|s| s.bg(t.ca(t.t1, 0x0E)))
                                .tip_button(app.mic_tooltip_label(mic_off), t)
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.toggle_mute();
                                    cx.notify();
                                }))
                                .on_mouse_down(
                                    MouseButton::Right,
                                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                        cx.stop_propagation();
                                        this.refresh_audio_devices();
                                        this.open_menu_from(
                                            "udock-mic",
                                            MenuKind::DockMic,
                                            mic_rect_c1.get(),
                                            ev.position,
                                            true,
                                        );
                                        cx.notify();
                                    }),
                                )
                                .child(icon(
                                    if mic_off { "mic-off" } else { "mic" },
                                    14.5,
                                    if mic_off {
                                        t.c(t.red_hi)
                                    } else {
                                        t.c(t.t2)
                                    },
                                )),
                        )
                        .child(
                            div()
                                .w(px(1.))
                                .h(px(14.))
                                .bg(if mic_off {
                                    t.ca(t.red, 0x55)
                                } else {
                                    t.hairline()
                                }),
                        )
                        .child(
                            div()
                                .id("udock-mic-chev")
                                .role(gpui::Role::Button)
                                .aria_label(w.t("Options du micro", "Microphone options"))
                                .w(px(12.))
                                .h_full()
                                .flex()
                                .items_center()
                                .justify_center()
                                .cursor_pointer()
                                .hover(|s| s.bg(t.ca(t.t1, 0x0E)))
                                .on_mouse_down(
                                    MouseButton::Left,
                                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                        cx.stop_propagation();
                                        this.refresh_audio_devices();
                                        this.open_menu_from(
                                            "udock-mic",
                                            MenuKind::DockMic,
                                            mic_rect_c2.get(),
                                            ev.position,
                                            true,
                                        );
                                        cx.notify();
                                    }),
                                )
                                .child(icon(
                                    "chevron-up",
                                    10.,
                                    if mic_off {
                                        t.c(t.red_hi)
                                    } else {
                                        t.c(t.t3)
                                    },
                                )),
                        )
                })
                // Split Headset button [🎧 | ▾]
                .child(
                    div()
                        .id("udock-head-split")
                        .role(gpui::Role::Group)
                        .aria_label(w.t("Casque", "Headset"))
                        .relative()
                        .flex_shrink_0()
                        .h(px(30.))
                        .flex()
                        .items_center()
                        .rounded(px(8.))
                        .bg(if deafened { t.ca(t.red, 0x26) } else { t.c(t.s2) })
                        .border_1()
                        .border_color(if deafened { t.ca(t.red, 0x66) } else { t.hairline() })
                        .overflow_hidden()
                        .child(track_anchor_bounds(head_rect))
                        .child(
                            div()
                                .id("udock-head")
                                .w(px(26.))
                                .h_full()
                                .flex()
                                .items_center()
                                .justify_center()
                                .cursor_pointer()
                                .hover(|s| s.bg(t.ca(t.t1, 0x0E)))
                                .tip_button(app.deafen_tooltip_label(deafened), t)
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.toggle_deafen();
                                    cx.notify();
                                }))
                                .on_mouse_down(
                                    MouseButton::Right,
                                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                        cx.stop_propagation();
                                        this.refresh_audio_devices();
                                        this.open_menu_from(
                                            "udock-head",
                                            MenuKind::DockHead,
                                            head_rect_c1.get(),
                                            ev.position,
                                            true,
                                        );
                                        cx.notify();
                                    }),
                                )
                                .child(icon(
                                    if deafened { "headphone-off" } else { "headphones" },
                                    14.5,
                                    if deafened { t.c(t.red_hi) } else { t.c(t.t2) },
                                )),
                        )
                        .child(
                            div()
                                .w(px(1.))
                                .h(px(14.))
                                .bg(if deafened { t.ca(t.red, 0x55) } else { t.hairline() }),
                        )
                        .child(
                            div()
                                .id("udock-head-chev")
                                .role(gpui::Role::Button)
                                .aria_label(w.t("Options audio", "Audio options"))
                                .w(px(12.))
                                .h_full()
                                .flex()
                                .items_center()
                                .justify_center()
                                .cursor_pointer()
                                .hover(|s| s.bg(t.ca(t.t1, 0x0E)))
                                .on_mouse_down(
                                    MouseButton::Left,
                                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                        cx.stop_propagation();
                                        this.refresh_audio_devices();
                                        this.open_menu_from(
                                            "udock-head",
                                            MenuKind::DockHead,
                                            head_rect_c2.get(),
                                            ev.position,
                                            true,
                                        );
                                        cx.notify();
                                    }),
                                )
                                .child(icon(
                                    "chevron-up",
                                    10.,
                                    if deafened { t.c(t.red_hi) } else { t.c(t.t3) },
                                )),
                        ),
                )
                // Settings gear [⚙️]: exact 30x30 square matching the 30 px split pills & icon rhythm.
                .child(
                    div()
                        .id("udock-settings")
                        .flex_shrink_0()
                        .w(px(30.))
                        .h(px(30.))
                        .rounded(px(8.))
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.hairline())
                        .hover(|s| s.bg(t.c(t.s3)).border_color(t.hairline_strong()))
                        .flex()
                        .items_center()
                        .justify_center()
                        .cursor_pointer()
                        .tip_button(w.t("Paramètres", "Settings"), t)
                        .on_click(cx.listener(|this, _, _, cx| {
                            let tab = this.settings_tab;
                            this.open_settings(tab);
                            cx.notify();
                        }))
                        .child(icon("settings", 14.5, t.c(t.t2))),
                ),
        );

    div()
        .id("user-dock")
        .flex_shrink_0()
        .w_full()
        .flex()
        .flex_col()
        .children(voice_card)
        .child(user_row)
}
