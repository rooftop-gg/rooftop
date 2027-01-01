//! The live dock: the call or radio one is in, its bars, its recording pill.
use super::*;

/// Whether an active voice call or room is running while the user is browsing another view (e.g. a text
/// channel, another server, DM, Home, Settings, or a Game). AFK rooms are excluded to match web/mobile.
pub fn is_voice_away(app: &RooftopApp) -> bool {
    let Some(ch_id) = app.active_voice_channel.as_deref() else {
        return false;
    };
    if matches!(app.active_view, ActiveView::Door) || app.is_viewing_active_voice_stage() {
        return false;
    }
    if !app.active_voice_is_home {
        let info = match app.voice_space.as_ref() {
            Some(v) => v.info.as_ref(),
            None => app.server_info.as_ref(),
        };
        if app
            .voice_channels()
            .iter()
            .find(|c| c.id == ch_id)
            .is_some_and(|c| crate::protocol::is_afk_channel(c, info))
        {
            return false;
        }
    }
    true
}

/// Linear RGB blend of a tint over a base hex color (used for emerald/violet glass surfaces).
pub(crate) fn blend_hex(base: u32, tint: u32, alpha: f32) -> u32 {
    let a = alpha.clamp(0.0, 1.0);
    let mix = |shift: u32| -> u32 {
        let b = ((base >> shift) & 0xFF) as f32;
        let t = ((tint >> shift) & 0xFF) as f32;
        (b + (t - b) * a).round().clamp(0.0, 255.0) as u32
    };
    (mix(16) << 16) | (mix(8) << 8) | mix(0)
}

/// Whether Background Radio is active on a room other than the currently shown room (or hidden by fullscreen).
pub fn is_radio_away(app: &RooftopApp) -> bool {
    let snap = app.sounds.radio.snapshot();
    let Some(rid) = snap.room_id.as_deref() else {
        return false;
    };
    if snap.radio.is_none() {
        return false;
    }
    let is_fullscreen = app.active_stream_mode() == Some(super::super::stream_view::StreamMode::Fullscreen);
    is_fullscreen || !matches!(&app.active_view, ActiveView::Room { channel_id, .. } if channel_id == rid)
}

/// Compact 3-bar audio equalizer (0 Hz idle GPU cost; static bars avoid continuous 60-240 FPS
/// full-window VSync repaints while browsing in voice or radio).
pub(super) fn render_eq_bars(
    _id_prefix: &'static str,
    color: Rgba,
    active: bool,
    _window_active: bool,
) -> AnyElement {
    let static_h = if active { [5.5_f32, 11.5, 7.5] } else { [3.0_f32, 3.0, 3.0] };
    let mut row = div()
        .flex_shrink_0()
        .h(px(14.))
        .flex()
        .items_end()
        .gap(px(2.));
    for height in static_h {
        row = row.child(
            div()
                .w(px(2.5))
                .h(px(height))
                .rounded_full()
                .bg(color)
                .opacity(if active { 1.0 } else { 0.42 }),
        );
    }
    row.into_any_element()
}

/// Integrated 36px top strip seated inside the L-frame (right of the server rail, strictly below
/// the OS/app top bar so macOS traffic lights, Windows caption buttons, and Linux controls are never touched).
/// Shows the emerald active-voice return bar whenever browsing outside the voice stage, unified with
/// background Radio when both are active. Audio controls (mic/headphones/leave) appear here only when the
/// permanent bottom-left user dock is hidden (Settings, Admin, inline Games) to avoid duplicate controls.
pub fn render_live_dock(
    app: &RooftopApp,
    t: ThemeTokens,
    show_rail: bool,
    show_voice_controls: bool,
    window: &Window,
    cx: &mut Context<RooftopApp>,
) -> Option<AnyElement> {
    let has_voice = is_voice_away(app);
    let radio_snap = is_radio_away(app).then(|| app.sounds.radio.snapshot());
    let has_radio = radio_snap
        .as_ref()
        .is_some_and(|s| s.room_id.is_some() && s.radio.is_some());
    if !has_voice && !has_radio {
        return None;
    }

    let vp_w: f32 = window.viewport_size().width.into();
    let w = Words::new(app.store.lang);
    let muted = app
        .audio_shared
        .muted
        .load(std::sync::atomic::Ordering::Relaxed);
    let deafened = app
        .audio_shared
        .deafened
        .load(std::sync::atomic::Ordering::Relaxed);
    let window_active = app.last_window_focused;
    let combined = has_voice && has_radio;

    let accent_hex = if has_voice { t.green } else { t.accent };
    let border_col = t.ca(accent_hex, if t.is_light { 0x52 } else { 0x46 });
    let grad_left = rgb(blend_hex(t.s1, accent_hex, if t.is_light { 0.15 } else { 0.19 }));
    let grad_right = rgb(blend_hex(t.s1, accent_hex, if t.is_light { 0.10 } else { 0.13 }));
    let hover_left = rgb(blend_hex(t.s2, accent_hex, if t.is_light { 0.20 } else { 0.25 }));
    let hover_right = rgb(blend_hex(t.s2, accent_hex, if t.is_light { 0.14 } else { 0.18 }));

    let mut strip = div()
        .id("live-session-dock")
        .flex_shrink_0()
        .h(px(36.))
        .w_full()
        .px(px(12.))
        .bg(gpui::linear_gradient(
            90.,
            gpui::linear_color_stop(grad_left, 0.0),
            gpui::linear_color_stop(grad_right, 1.0),
        ))
        .when(!show_rail, |el| el.border_t_1())
        .border_b_1()
        .border_color(border_col)
        .flex()
        .items_center()
        .justify_between()
        .gap(px(10.))
        .hover(move |s| {
            s.bg(gpui::linear_gradient(
                90.,
                gpui::linear_color_stop(hover_left, 0.0),
                gpui::linear_color_stop(hover_right, 1.0),
            ))
        })
        .transitions(motion::tr_btn);

    let mut left_group = div()
        .flex_1()
        .min_w_0()
        .overflow_hidden()
        .flex()
        .items_center()
        .gap(px(10.));

    // ---- Active Voice cluster (clickable anywhere -> return to active voice channel/call) ----
    if has_voice {
        if let Some(ch_id) = app.active_voice_channel.as_deref() {
            let target_name = app.active_voice_label().unwrap_or_else(|| {
                if app.active_voice_is_home {
                    w.t("Appel privé", "Direct call").to_string()
                } else {
                    w.t("Salon vocal", "Voice room").to_string()
                }
            });
            let outside_server = !app.active_voice_is_home
                && (app.voice_space.is_some()
                    || !matches!(app.active_view, ActiveView::Room { .. } | ActiveView::Place));
            let server_name = outside_server
                .then(|| app.voice_space_name())
                .filter(|s| !s.trim().is_empty());
            let kind_lbl = if app.active_voice_is_home {
                w.t("En appel", "In call")
            } else {
                w.t("En vocal", "In voice")
            };
            let people_count = if app.active_voice_is_home {
                app.live_peers.len() + 1
            } else {
                app.voice_members()
                    .values()
                    .filter(|m| m.voice.as_ref().map(|v| v.channel.as_str()) == Some(ch_id))
                    .count()
                    .max(1)
            };
            let count_txt = if app.store.lang == crate::i18n::Lang::En {
                format!("{people_count} live")
            } else {
                format!("{people_count} en vocal")
            };
            let voice_timer = app.active_voice_timer_label();
            let aria_jump = format!("{kind_lbl} · {target_name}");

            let mut voice_cluster = div()
                .id("voice-return-banner")
                .h(px(28.))
                .px(px(4.))
                .rounded(px(7.))
                .cursor_pointer()
                .role(gpui::Role::Button)
                .aria_label(aria_jump)
                .flex()
                .items_center()
                .gap(px(7.))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.open_active_voice_room();
                    cx.notify();
                }))
                .child(
                    div()
                        .flex_shrink_0()
                        .w(px(3.))
                        .h(px(16.))
                        .rounded_full()
                        .bg(t.c(t.green)),
                )
                .child(render_eq_bars(
                    "vb-eq",
                    if muted || deafened { t.c(t.t3) } else { t.c(t.green) },
                    !muted && !deafened,
                    window_active,
                ))
                .child(
                    div()
                        .flex_shrink_0()
                        .text_size(crate::theme::fsz(12.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.green))
                        .child(kind_lbl),
                )
                .child(
                    div()
                        .flex_shrink_0()
                        .text_size(crate::theme::fsz(12.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.ca(t.green, 0x99))
                        .child("·"),
                )
                .child(
                    div()
                        .min_w_0()
                        .when(combined, |el| el.max_w(px(180.)))
                        .truncate()
                        .text_size(crate::theme::fsz(12.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(target_name),
                );

            if let Some(srv) = server_name {
                voice_cluster = voice_cluster.child(
                    div()
                        .flex_shrink_0()
                        .max_w(px(180.))
                        .truncate()
                        .text_size(crate::theme::fsz(12.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(t.c(t.t2))
                        .child(format!("· {srv}")),
                );
            }

            if let Some(timer) = voice_timer {
                voice_cluster = voice_cluster.child(
                    div()
                        .id("vb-timer")
                        .flex_shrink_0()
                        .ml(px(2.))
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.green))
                        .child(timer),
                );
            }

            if !combined || vp_w >= 1140.0 {
                voice_cluster = voice_cluster.child(
                    div()
                        .flex_shrink_0()
                        .px(px(7.))
                        .py(px(1.5))
                        .rounded_full()
                        .bg(t.ca(t.green, 0x24))
                        .border_1()
                        .border_color(t.ca(t.green, 0x4A))
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.green))
                        .child(count_txt),
                );
            }

            voice_cluster = if !has_radio {
                voice_cluster.flex_1().min_w_0()
            } else {
                voice_cluster.min_w_0().overflow_hidden()
            };
            left_group = left_group.child(voice_cluster);
        }
    }

    // ---- Optional Background Radio cluster (unified inside the same 36px strip) ----
    let mut radio_controls_opt: Option<gpui::Stateful<gpui::Div>> = None;
    if let Some(snap) = radio_snap.as_ref() {
        if let (Some(rid), Some(radio)) = (snap.room_id.as_ref(), snap.radio.as_ref()) {
            if combined {
                left_group = left_group.child(
                    div()
                        .flex_shrink_0()
                        .w(px(1.))
                        .h(px(16.))
                        .bg(t.hairline_strong()),
                );
            }
            let jump_rid = rid.clone();
            let radio_playing = !deafened
                && !snap.muted
                && snap.status == crate::radio::RadioStatus::Playing;
            let radio_warn = matches!(
                snap.status,
                crate::radio::RadioStatus::Connecting | crate::radio::RadioStatus::Error
            );
            let eq_color = if deafened
                || snap.muted
                || snap.status == crate::radio::RadioStatus::Paused
            {
                t.c(t.t3)
            } else if radio_warn {
                t.c(t.amber)
            } else {
                t.c(t.accent)
            };

            let sub_status = if deafened {
                Some(w.t("Casque coupé", "Deafened"))
            } else {
                match snap.status {
                    crate::radio::RadioStatus::Connecting => Some(w.t("Connexion…", "Connecting…")),
                    crate::radio::RadioStatus::Error => Some(w.t("Flux interrompu", "Stream error")),
                    crate::radio::RadioStatus::Paused => Some(w.t("En pause", "Paused")),
                    _ => None,
                }
            };
            let track_line = snap
                .now_playing
                .as_ref()
                .filter(|_| !snap.muted && !deafened)
                .cloned();

            let mut radio_jump = div()
                .id("radio-bg-banner")
                .flex_1()
                .min_w_0()
                .h(px(28.))
                .px(px(6.))
                .rounded(px(7.))
                .hover(|s| s.bg(t.ca(t.t1, 0x0B)))
                .transitions(motion::tr_btn)
                .cursor_pointer()
                .flex()
                .items_center()
                .gap(px(7.))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.jump_to_radio_room(&jump_rid, cx);
                }))
                .when(!combined, |el| {
                    el.child(
                        div()
                            .flex_shrink_0()
                            .w(px(3.))
                            .h(px(16.))
                            .rounded_full()
                            .bg(t.c(t.accent)),
                    )
                })
                .child(render_eq_bars("rb-eq", eq_color, radio_playing, window_active))
                .child(
                    div()
                        .flex_shrink_0()
                        .max_w(px(if combined { 180. } else { 280. }))
                        .truncate()
                        .text_size(crate::theme::fsz(12.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(radio.title.clone()),
                );

            if let Some(np) = track_line {
                radio_jump = radio_jump
                    .child(
                        div()
                            .flex_shrink_0()
                            .text_size(crate::theme::fsz(11.5))
                            .text_color(t.c(t.t3))
                            .child("·"),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .text_size(crate::theme::fsz(11.5))
                            .text_color(t.c(t.t2))
                            .child(np),
                    );
            }
            let same_room_as_voice = has_voice
                && !app.active_voice_is_home
                && app.active_voice_channel.as_deref() == Some(rid.as_str());
            if !same_room_as_voice && !snap.room_name.is_empty() && (!combined || vp_w >= 1220.0) {
                radio_jump = radio_jump.child(
                    div()
                        .flex_shrink_0()
                        .px(px(7.))
                        .py(px(1.5))
                        .rounded_full()
                        .bg(t.ca(t.accent, 0x20))
                        .border_1()
                        .border_color(t.ca(t.accent, 0x3C))
                        .text_size(crate::theme::fsz(10.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.accent))
                        .child(snap.room_name.clone()),
                );
            }
            if let Some(st) = sub_status {
                radio_jump = radio_jump.child(
                    div()
                        .flex_shrink_0()
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(if radio_warn { t.c(t.amber) } else { t.c(t.t3) })
                        .child(st),
                );
            }

            left_group = left_group.child(radio_jump);

            let mut radio_controls = div()
                .id("rb-controls")
                .flex_shrink_0()
                .flex()
                .items_center()
                .gap(px(5.))
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());

            if snap.status == crate::radio::RadioStatus::Error {
                radio_controls = radio_controls.child(
                    div()
                        .id("rb-retry")
                        .h(px(24.))
                        .px(px(8.))
                        .rounded(px(7.))
                        .bg(t.btn_pri_bg())
                        .hover(|s| s.opacity(0.92))
                        .transitions(motion::tr_btn)
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xFFFFFF))
                        .on_click(cx.listener(|this, _, _, cx| {
                            cx.stop_propagation();
                            this.sounds.radio.retry(&this.rt_handle);
                            cx.notify();
                        }))
                        .child(w.t("Réessayer", "Retry")),
                );
            } else {
                radio_controls = radio_controls.child(
                    div()
                        .id("rb-pause")
                        .w(px(24.))
                        .h(px(24.))
                        .rounded(px(7.))
                        .bg(t.ca(t.s2, 0xCC))
                        .border_1()
                        .border_color(t.hairline())
                        .hover(|s| s.bg(t.c(t.s3)).border_color(t.hairline_strong()))
                        .transitions(motion::tr_btn)
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .justify_center()
                        .tooltip(super::super::tooltip_pill(
                            if snap.muted {
                                w.t("Reprendre", "Resume")
                            } else {
                                w.t("Pause", "Pause")
                            }
                            .to_string(),
                            t,
                        ))
                        .on_click(cx.listener(|this, _, _, cx| {
                            cx.stop_propagation();
                            this.sounds.radio.toggle_mute(&this.rt_handle);
                            cx.notify();
                        }))
                        .child(icon(if snap.muted { "play" } else { "pause" }, 12., t.c(t.t1))),
                );
                if !combined {
                    radio_controls = radio_controls.child(
                        div()
                            .h(px(24.))
                            .px(px(6.))
                            .rounded(px(7.))
                            .bg(t.ca(t.s2, 0xCC))
                            .border_1()
                            .border_color(t.hairline())
                            .flex()
                            .items_center()
                            .child(super::super::menu::inline_volume_slider(
                                "rb-vol".to_string(),
                                snap.volume,
                                0.0,
                                1.0,
                                72.0,
                                t.c(t.accent),
                                snap.muted,
                                true,
                                false,
                                t,
                                |this, v| this.set_radio_volume(v),
                                cx,
                            )),
                    );
                }
            }

            radio_controls = radio_controls.child(
                div()
                    .id("rb-stop-local")
                    .w(px(24.))
                    .h(px(24.))
                    .rounded(px(7.))
                    .bg(t.ca(t.s2, 0xCC))
                    .border_1()
                    .border_color(t.hairline())
                    .hover(|s| s.bg(t.ca(t.red, 0x2E)).border_color(t.ca(t.red, 0x5A)))
                    .transitions(motion::tr_btn)
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .justify_center()
                    .tooltip(super::super::tooltip_pill(
                        w.t("Couper la musique pour moi", "Stop music for me").to_string(),
                        t,
                    ))
                    .on_click(cx.listener(|this, _, _, cx| {
                        cx.stop_propagation();
                        this.sounds.radio.disconnect_local();
                        cx.notify();
                    }))
                    .child(icon("volume-x", 12., t.c(t.t2))),
            );
            radio_controls_opt = Some(radio_controls);
        }
    }

    // ---- Right cluster: Radio controls (if any) + Voice ping, conditional quick audio, Return CTA ----
    let mut right_group = div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(5.))
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());

    if let Some(rc) = radio_controls_opt {
        right_group = right_group.child(rc);
    }

    if has_voice {
        let voice_reconnecting = app.media_reconnecting_since.is_some()
            || app.livekit_channel.is_none()
            || (!app.active_voice_is_home
                && !matches!(app.voice_conn_status(), crate::net::ConnStatus::Online));
        let rtt_ms = app
            .voice_conn_stats
            .as_ref()
            .and_then(|s| s.rtt_ms)
            .or_else(|| app.voice_space.is_none().then_some(app.latency_ms).flatten());
        let loss_pct = app
            .voice_conn_stats
            .as_ref()
            .and_then(|s| s.packet_loss_pct);
        let fmt_ping_loss = |ms: Option<u32>, loss: Option<f32>| -> String {
            let show_loss = loss.filter(|&l| l >= 1.5);
            match (ms, show_loss) {
                (Some(ms), Some(l)) => format!("{ms} ms · {l:.0}%"),
                (Some(ms), None) => format!("{ms} ms"),
                (None, Some(l)) => format!("{l:.0}%"),
                (None, None) => "OK".to_string(),
            }
        };
        let (ping_hex, ping_txt) = if voice_reconnecting {
            (t.amber, w.t("Reconnexion…", "Reconnecting…").to_string())
        } else if loss_pct.is_some_and(|l| l >= 5.0) || rtt_ms.is_some_and(|r| r >= 220) {
            (t.red_hi, fmt_ping_loss(rtt_ms, loss_pct))
        } else if loss_pct.is_some_and(|l| l >= 1.5) || rtt_ms.is_some_and(|r| r >= 110) {
            (t.amber, fmt_ping_loss(rtt_ms, loss_pct))
        } else {
            (
                t.green,
                rtt_ms.map(|ms| format!("{ms} ms")).unwrap_or_else(|| "OK".to_string()),
            )
        };
        let conn_rect = super::super::menu::new_anchor_slot();
        let conn_rect_c = conn_rect.clone();
        let conn_tip = w.t("Infos de connexion", "Connection info");

        right_group = right_group.child(
            div()
                .id("vb-ping")
                .relative()
                .flex_shrink_0()
                .h(px(24.))
                .px(px(8.))
                .rounded_full()
                .bg(t.ca(ping_hex, 0x22))
                .border_1()
                .border_color(t.ca(ping_hex, 0x4E))
                .hover(|s| s.opacity(0.9))
                .transitions(motion::tr_btn)
                .cursor_pointer()
                .role(gpui::Role::Button)
                .aria_label(conn_tip)
                .tooltip(super::super::tooltip_pill(conn_tip.to_string(), t))
                .flex()
                .items_center()
                .gap(px(4.))
                .child(super::super::menu::track_anchor_bounds(conn_rect))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_menu_from(
                            "vb-ping",
                            super::super::menu::MenuKind::ConnectionInfo,
                            conn_rect_c.get(),
                            ev.position,
                            false,
                        );
                        cx.notify();
                    }),
                )
                .child(icon("audio-lines", 12., t.c(ping_hex)))
                .child(
                    div()
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(ping_hex))
                        .child(ping_txt),
                ),
        );

        if show_voice_controls {
            let mic_off = muted || deafened;
            let mic_tip = if mic_off {
                w.t("Réactiver le micro", "Unmute mic")
            } else {
                w.t("Couper le micro", "Mute mic")
            };
            let head_tip = if deafened {
                w.t("Réactiver le son", "Undeafen")
            } else {
                w.t("Couper le son", "Deafen")
            };
            let leave_tip = w.t("Quitter le vocal", "Leave voice");

            right_group = right_group
                .child(
                    div()
                        .id("vb-mic")
                        .w(px(26.))
                        .h(px(26.))
                        .rounded(px(7.))
                        .bg(if mic_off {
                            t.ca(t.red, 0x2E)
                        } else {
                            t.ca(t.s2, 0xCC)
                        })
                        .border_1()
                        .border_color(if mic_off {
                            t.ca(t.red, 0x6B)
                        } else {
                            t.hairline()
                        })
                        .hover(|s| s.opacity(0.88))
                        .transitions(motion::tr_btn)
                        .cursor_pointer()
                        .role(gpui::Role::Button)
                        .aria_label(mic_tip)
                        .tooltip(super::super::tooltip_pill(mic_tip.to_string(), t))
                        .flex()
                        .items_center()
                        .justify_center()
                        .on_click(cx.listener(|this, _, _, cx| {
                            cx.stop_propagation();
                            this.toggle_mute();
                            cx.notify();
                        }))
                        .child(icon(
                            if mic_off { "mic-off" } else { "mic" },
                            13.,
                            if mic_off {
                                t.c(t.red_hi)
                            } else {
                                t.c(t.t1)
                            },
                        )),
                )
                .child(
                    div()
                        .id("vb-head")
                        .w(px(26.))
                        .h(px(26.))
                        .rounded(px(7.))
                        .bg(if deafened { t.ca(t.red, 0x2E) } else { t.ca(t.s2, 0xCC) })
                        .border_1()
                        .border_color(if deafened { t.ca(t.red, 0x6B) } else { t.hairline() })
                        .hover(|s| s.opacity(0.88))
                        .transitions(motion::tr_btn)
                        .cursor_pointer()
                        .role(gpui::Role::Button)
                        .aria_label(head_tip)
                        .tooltip(super::super::tooltip_pill(head_tip.to_string(), t))
                        .flex()
                        .items_center()
                        .justify_center()
                        .on_click(cx.listener(|this, _, _, cx| {
                            cx.stop_propagation();
                            this.toggle_deafen();
                            cx.notify();
                        }))
                        .child(icon(
                            if deafened { "headphone-off" } else { "headphones" },
                            13.,
                            if deafened { t.c(t.red_hi) } else { t.c(t.t1) },
                        )),
                )
                .child(
                    div()
                        .id("vb-leave")
                        .w(px(26.))
                        .h(px(26.))
                        .rounded(px(7.))
                        .bg(t.ca(t.red, 0x2E))
                        .border_1()
                        .border_color(t.ca(t.red, 0x6B))
                        .hover(|s| s.bg(t.ca(t.red, 0x45)))
                        .transitions(motion::tr_btn)
                        .cursor_pointer()
                        .role(gpui::Role::Button)
                        .aria_label(leave_tip)
                        .tooltip(super::super::tooltip_pill(leave_tip.to_string(), t))
                        .flex()
                        .items_center()
                        .justify_center()
                        .on_click(cx.listener(|this, _, _, cx| {
                            cx.stop_propagation();
                            this.leave_voice();
                            cx.notify();
                        }))
                        .child(icon("hang-up", 13., t.c(t.red_hi))),
                );
        }

        let ret_lbl = w.t("Revenir", "Return");
        right_group = right_group.child(
            div()
                .id("vb-return")
                .flex_shrink_0()
                .h(px(24.))
                .px(px(10.))
                .rounded(px(7.))
                .bg(t.c(t.green))
                .hover(|s| s.opacity(0.92))
                .transitions(motion::tr_btn)
                .cursor_pointer()
                .role(gpui::Role::Button)
                .aria_label(ret_lbl)
                .flex()
                .items_center()
                .gap(px(5.))
                .on_click(cx.listener(|this, _, _, cx| {
                    cx.stop_propagation();
                    this.open_active_voice_room();
                    cx.notify();
                }))
                .child(
                    div()
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::BOLD)
                        .text_color(rgb(0x06160C))
                        .child(ret_lbl),
                )
                .child(icon("arrow-right", 12.5, rgb(0x06160C))),
        );
    }

    strip = strip.child(left_group).child(right_group);

    Some(
        strip
            .with_animation("live-dock-in", motion::anim_dock_in(), |el, p| {
                el.opacity(p)
            })
            .into_any_element(),
    )
}

/// `h:mm:ss` past an hour, `mm:ss` before.
pub(super) fn rec_clock(secs: u64) -> String {
    let (h, m, s) = (secs / 3600, (secs / 60) % 60, secs % 60);
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

/// "● REC 12:34" while we record away from the call's room (zero duplicate REC badge when already
/// viewing the active voice room, where the single interactive REC pill lives). A click brings back
/// the call's room, where Pause, Notes, and Stop live; it never stops by itself.
pub(super) fn render_rec_pill(app: &RooftopApp, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Option<AnyElement> {
    if !app.recorder.is_recording() || app.is_viewing_active_voice_room() {
        return None;
    }
    let w = Words::new(app.store.lang);
    let paused = app.recorder.is_paused();
    let dot = div()
        .w(px(8.))
        .h(px(8.))
        .rounded_full()
        .bg(if paused { t.c(t.t3) } else { t.c(t.red) })
        .into_any_element();
    Some(
        div()
            .id("top-rec-pill")
            .flex_none()
            .h(px(28.))
            .px(px(11.))
            .rounded_full()
            .bg(t.c(t.s0))
            .border_1()
            .border_color(t.hairline())
            .flex()
            .items_center()
            .gap(px(7.))
            .cursor_pointer()
            // Above the drag area: a click here must not move the window.
            .occlude()
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .hover(|s| s.bg(t.c(t.s2)))
            .transitions(motion::tr_btn)
            .on_click(cx.listener(|this, _, _, cx| {
                this.open_active_voice_room();
                cx.notify();
            }))
            .child(dot)
            .child(
                div()
                    .text_size(crate::theme::fsz(12.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t2))
                    .child(if paused { w.t("En pause", "Paused") } else { "REC" }),
            )
            .child(
                div()
                    .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                    .text_size(crate::theme::fsz(13.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t1))
                    .child(rec_clock(app.recorder.duration_secs())),
            )
            .into_any_element(),
    )
}
