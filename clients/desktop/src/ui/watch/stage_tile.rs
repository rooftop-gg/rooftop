//! What is watched together, as a tile of the stage.
use super::*;

/// Renders Watch Together as a first-class full-stage cinema tile matching Rooftop screen shares:
/// fills the stage cleanly, co-exists in the stream grid, supports Make Big, Fullscreen, Pop-out,
/// local Volume/Mute, Re-sync, Twitch Chat toggle, and direct interactive mouse/keyboard on Linux.
#[allow(clippy::too_many_arguments)]
pub fn render_watch_stage_tile(
    app: &RooftopApp,
    ch: &Channel,
    ws: &WatchState,
    is_fs: bool,
    is_big: bool,
    can_big: bool,
    stream_count: usize,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let can_lead = app.can_manage_room(ch);
    let host_only = ws
        .host_only
        .unwrap_or_else(|| app.server_info.as_ref().and_then(|i| i.open) == Some(true));
    let can_control = !host_only || can_lead;
    let is_en = app.store.lang == Lang::En;
    let is_live = ws.live == Some(true);
    let is_twitch = ws.provider.as_deref() == Some("twitch");
    let is_clip = is_twitch && ws.kind.as_deref() == Some("clip");
    let now_ms = crate::ui::now_ms();
    let time_lbl = if is_live {
        w.t("En direct", "Live").to_string()
    } else if is_clip {
        "Clip".to_string()
    } else {
        fmt_watch_time(watch_position_ms(ws, now_ms))
    };
    let by_word = w.t("par", "by");
    let sub = format!("{time_lbl} · {by_word} {}", ws.by);

    let live_frame = app.watch_host.current_frame();
    let surface_status = app.watch_host.surface_status();
    let qual_pill = live_frame.as_ref().and_then(|f| {
        if f.height > 0 && f.fps > 0 {
            Some(format!("{}p{}", f.height, f.fps))
        } else if f.height > 0 {
            Some(format!("{}p", f.height))
        } else {
            None
        }
    });

    // Smooth draggable local volume slider (0..100% + live %, 1:1 parity with Rooftop stream sliders)
    let muted = app.watch_muted || app.watch_volume_pct == 0;
    let vol_bar = super::super::menu::inline_volume_slider(
        "wt-vol".to_string(),
        app.watch_volume_pct as f32 / 100.0,
        0.0,
        1.0,
        if is_fs { 96.0 } else { 72.0 },
        if is_twitch { rgb(0xA970FF) } else { t.c(t.accent_soft) },
        muted,
        true,
        true,
        t,
        |this, v| this.set_watch_volume((v * 100.0).round().clamp(0.0, 100.0) as u8),
        cx,
    );

    let mut acts = div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(5.))
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());

    if can_control && !(is_twitch && (is_live || is_clip)) {
        let cid_pp = ch.id.clone();
        let playing = ws.playing;
        acts = acts.child(
            stage_icon_button("wt-stage-pp", true)
                .tooltip(tooltip_pill(
                    if playing { w.t("Pause", "Pause") } else { w.t("Lecture", "Play") }.to_string(),
                    t,
                ))
                .on_click(cx.listener(move |this, _, _, cx| {
                    send_watch_op(this, cid_pp.clone(), if playing { "pause" } else { "play" });
                    cx.notify();
                }))
                .child(icon(if playing { "pause" } else { "play" }, 13., rgb(0xFFFFFF))),
        );
    }

    // Skip: a labelled, accented button beside Play/Pause so it is not misread as a queue counter.
    if can_control && !ws.queue.is_empty() {
        let cid_next = ch.id.clone();
        let qlen = ws.queue.len();
        acts = acts.child(
            div()
                .id("wt-stage-next")
                .h(px(28.))
                .px(px(10.))
                .rounded(px(7.))
                .bg(t.ca(t.accent, 0x44))
                .border_1()
                .border_color(t.ca(t.accent_soft, 0x66))
                .hover(|s| s.bg(t.ca(t.accent, 0x66)))
                .cursor_pointer()
                .flex()
                .items_center()
                .gap(px(5.))
                .text_size(crate::theme::fsz(11.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(rgb(0xFFFFFF))
                .tooltip(tooltip_pill(
                    w.t("Passer à la vidéo suivante de la file", "Skip to the next video in the queue").to_string(),
                    t,
                ))
                .on_click(cx.listener(move |this, _, _, cx| {
                    send_watch_op(this, cid_next.clone(), "next");
                    cx.notify();
                }))
                .child(icon("arrow-right", 12., t.c(t.accent_soft)))
                .child(format!("{} ({qlen})", w.t("Passer", "Skip"))),
        );
    }

    acts = acts
        .child(
            stage_icon_button("wt-stage-mute", false)
                .tooltip(tooltip_pill(
                    if muted {
                        w.t("Réactiver le son", "Unmute")
                    } else {
                        w.t("Couper le son", "Mute")
                    }
                    .to_string(),
                    t,
                ))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.toggle_watch_mute();
                    cx.notify();
                }))
                .child(icon(
                    if muted { "volume-x" } else { "volume-2" },
                    14.,
                    if muted { t.c(t.red_hi) } else { rgb(0xFFFFFF) },
                )),
        )
        .child(vol_bar);

    if is_twitch && !is_clip {
        acts = acts.child(
            stage_text_button("wt-stage-resync", rgba(0xFFFFFF12), rgba(0xFFFFFF24))
                .tooltip(tooltip_pill(
                    w.t("Resynchroniser le flux Twitch", "Re-sync Twitch stream").to_string(),
                    t,
                ))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.trigger_watch_resync();
                    cx.notify();
                }))
                .child(icon("refresh-cw", 12., rgb(0xFFFFFF)))
                .child("Re-sync"),
        );
    }

    if is_twitch && is_live {
        let chat_on = app.watch_twitch_chat_open;
        acts = acts.child(
            stage_text_button(
                "wt-stage-twchat",
                if chat_on { rgba(0x9146FF55) } else { rgba(0xFFFFFF12) },
                rgba(0x9146FF40),
            )
                .border_1()
                .border_color(if chat_on { rgba(0xA970FFCC) } else { rgba(0x00000000) })
                .gap(px(5.))
                .text_color(if chat_on { rgb(0xEFE4FF) } else { rgb(0xFFFFFF) })
                .on_click(cx.listener(|this, _, _, cx| {
                    this.toggle_watch_twitch_chat();
                    cx.notify();
                }))
                .child(icon("message-square", 12., if chat_on { rgb(0xEFE4FF) } else { rgb(0xFFFFFF) }))
                .child("Chat"),
        );
    }

    if can_control && !is_fs {
        let open_now = app.watch_drawer_open;
        let qlen = ws.queue.len();
        acts = acts.child(
            stage_text_button(
                "wt-stage-drawer",
                if open_now { t.ca(t.accent, 0x44) } else { rgba(0xFFFFFF12) },
                rgba(0xFFFFFF24),
            )
                .tooltip(tooltip_pill(
                    w.t("Changer de vidéo ou gérer la file", "Change video or manage queue").to_string(),
                    t,
                ))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.watch_drawer_open = !this.watch_drawer_open;
                    if this.watch_drawer_open {
                        this.watch_launcher_radio = false;
                        this.pending_focus = Some(this.watch_url_input.focus_handle(cx));
                    }
                    cx.notify();
                }))
                .child(icon("plus", 12., rgb(0xFFFFFF)))
                .child(if qlen > 0 {
                    format!("{} ({qlen})", w.t("File", "Queue"))
                } else {
                    w.t("Changer", "Switch").to_string()
                }),
        );
    }

    if !is_fs {
        let cid_pop = ch.id.clone();
        acts = acts.child(
            stage_icon_button("wt-stage-popout", false)
                .tooltip(tooltip_pill(
                    w.t("Détacher sur un autre écran", "Pop out to another monitor").to_string(),
                    t,
                ))
                .on_click(cx.listener(move |this, _, _, cx| {
                    if this.watch_host.uses_inline_frame_surface() && this.watch_host.has_live_surface() {
                        this.popout_stream(WATCH_STREAM_KEY, None, false, cx);
                    } else {
                        this.open_watch_synced_window(&cid_pop);
                    }
                    cx.notify();
                }))
                .child(icon("external-link", 13., rgb(0xFFFFFF))),
        );
    }

    if can_big && !is_fs {
        acts = acts.child(
            div()
                .id("wt-stage-big")
                .h(px(28.))
                .px(px(9.))
                .rounded(px(7.))
                .when(is_big, |b| b.bg(t.c(t.accent)))
                .when(!is_big, |b| b.bg(rgba(0xFFFFFF12)))
                .hover(|s| s.bg(rgba(0xFFFFFF28)))
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::BOLD)
                .text_color(rgb(0xFFFFFF))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.click_stream(WATCH_STREAM_KEY, stream_count);
                    cx.notify();
                }))
                .child(if is_big {
                    w.t("Grille", "Grid")
                } else {
                    w.t("Mettre en grand", "Make big")
                }),
        );
    }

    acts = acts.child(
        div()
            .id("wt-stage-fs")
            .h(px(28.))
            .px(px(if is_fs { 10. } else { 0. }))
            .when(!is_fs, |d| d.w(px(28.)))
            .rounded(px(7.))
            .bg(if is_fs { rgba(0xFFFFFF22) } else { rgba(0x00000000) })
            .hover(|s| s.bg(rgba(0xFFFFFF2A)))
            .cursor_pointer()
            .flex()
            .items_center()
            .justify_center()
            .gap(px(5.))
            .text_size(crate::theme::fsz(11.5))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(rgb(0xFFFFFF))
            .tooltip(tooltip_pill(
                if is_fs {
                    w.t("Quitter le plein écran (Échap)", "Exit fullscreen (Esc)")
                } else {
                    w.t("Plein écran", "Fullscreen")
                }
                .to_string(),
                t,
            ))
            .on_click(cx.listener(|this, _, _, cx| {
                this.toggle_stream_mode(WATCH_STREAM_KEY, StreamMode::Fullscreen);
                cx.notify();
            }))
            .child(icon(if is_fs { "minimize-2" } else { "maximize-2" }, 13., rgb(0xFFFFFF)))
            .when(is_fs, |d| d.child(w.t("Quitter", "Exit"))),
    );

    if can_lead && !is_fs {
        let cid_lock = ch.id.clone();
        acts = acts.child(
            stage_icon_button("wt-stage-lock", false)
                .tooltip(tooltip_pill(
                    if host_only {
                        w.t("Hôte seul (cliquer pour ouvrir à tous)", "Host only (click to allow everyone)")
                    } else {
                        w.t("Ouvert à tous (cliquer pour réserver à l'hôte)", "Open to all (click to lock to host)")
                    }
                    .to_string(),
                    t,
                ))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.send_server_raw(ClientMessage::Watch {
                        channel: cid_lock.clone(),
                        op: "policy".to_string(),
                        video_id: None,
                        provider: None,
                        kind: None,
                        title: None,
                        live: None,
                        at_ms: None,
                        item_id: None,
                        host_only: Some(!host_only),
                    });
                    cx.notify();
                }))
                .child(icon(
                    if host_only { "lock" } else { "unlock" },
                    13.,
                    if host_only { t.c(t.amber) } else { rgba(0xFFFFFFAA) },
                )),
        );
    } else if host_only && !can_control && !is_fs {
        let owner_hint = ch
            .owner
            .as_deref()
            .and_then(|oid| app.members.get(oid).map(|m| m.name.as_str()));
        let tip = match owner_hint {
            Some(owner) => format!(
                "{} ({owner}) {}",
                w.t("Réservé à l'hôte", "Host-only"),
                w.t("peut changer ou mettre en pause. Demande-lui d'ouvrir le cadenas.", "can change or pause. Ask them to unlock it.")
            ),
            None => w
                .t(
                    "Salon verrouillé par l'hôte/modo : seul l'hôte peut changer la vidéo.",
                    "Host-only room: only the host or a mod can control playback.",
                )
                .to_string(),
        };
        acts = acts.child(
            div()
                .id("wt-stage-hostonly-pill")
                .h(px(26.))
                .px(px(8.))
                .rounded_full()
                .bg(t.ca(t.amber, 0x24))
                .border_1()
                .border_color(t.ca(t.amber, 0x66))
                .flex()
                .items_center()
                .gap(px(4.))
                .text_size(crate::theme::fsz(10.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.amber))
                .tooltip(tooltip_pill(tip, t))
                .child(icon("lock", 11., t.c(t.amber)))
                .child(w.t("Hôte seul", "Host only")),
        );
    }

    if !is_fs {
        let cid_hide = ch.id.clone();
        acts = acts.child(
            stage_icon_button("wt-stage-hide", false)
                .tooltip(tooltip_pill(
                    w.t("Masquer le lecteur pour moi", "Hide player for me").to_string(),
                    t,
                ))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.watch_joined.remove(&cid_hide);
                    this.watch_drawer_open = false;
                    crate::ui::stream_view::forget_peer(&mut this.stream_focus, WATCH_STREAM_KEY);
                    cx.notify();
                }))
                .child(icon("eye-off", 13., rgba(0xFFFFFFAA))),
        );

        if can_control {
            let cid_stop = ch.id.clone();
            acts = acts.child(
                div()
                    .id("wt-stage-stop")
                    .w(px(28.))
                    .h(px(28.))
                    .rounded(px(7.))
                    .bg(t.ca(t.red, 0x24))
                    .hover(|s| s.bg(t.ca(t.red, 0x44)))
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .justify_center()
                    .tooltip(tooltip_pill(
                        w.t("Arrêter Watch Together pour tout le salon", "Stop Watch Together for everyone")
                            .to_string(),
                        t,
                    ))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.watch_drawer_open = false;
                        this.watch_joined.remove(&cid_stop);
                        crate::ui::stream_view::forget_peer(&mut this.stream_focus, WATCH_STREAM_KEY);
                        send_watch_op(this, cid_stop.clone(), "stop");
                        cx.notify();
                    }))
                    .child(icon("square", 11., t.c(t.red_hi))),
            );
        }
    }

    let header = div()
        .flex_shrink_0()
        .h(px(if is_fs { 44. } else { 40. }))
        .px(px(12.))
        .bg(rgb(0x0B0B10))
        .border_t_1()
        .border_color(rgba(0xFFFFFF14))
        .flex()
        .items_center()
        .justify_between()
        .gap(px(10.))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap(px(8.))
                .child(provider_badge(ws, "YOUTUBE", true, t))
                .child(
                    div()
                        .min_w_0()
                        .flex_1()
                        .flex()
                        .items_baseline()
                        .gap(px(8.))
                        .child(
                            div()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(12.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(rgb(0xFFFFFF))
                                .child(ws.title.clone()),
                        )
                        .child(
                            div()
                                .flex_shrink_0()
                                .text_size(crate::theme::fsz(11.))
                                .text_color(rgba(0xFFFFFF80))
                                .child(sub),
                        ),
                )
                .when_some(qual_pill, |row, q| {
                    row.child(
                        div()
                            .flex_shrink_0()
                            .px(px(7.))
                            .py(px(2.))
                            .rounded_full()
                            .bg(rgba(0xFFFFFF12))
                            .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                            .text_size(crate::theme::fsz(10.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(rgba(0xFFFFFFCC))
                            .child(q),
                    )
                }),
        )
        .child(acts);

    let cid_fallback = ch.id.clone();
    let mut canvas = div()
        .id("wt-embed-slot")
        .relative()
        .flex_1()
        .min_h(px(if is_twitch { 300. } else { 180. }))
        .w_full()
        .bg(rgb(0x000000))
        .overflow_hidden()
        .flex()
        .items_center()
        .justify_center()
        .child(track_anchor_bounds(app.watch_stage_rect.clone()));

    if app.watch_host.uses_inline_frame_surface() {
        if let Some(frame) = live_frame {
            canvas = canvas
                .track_focus(&app.watch_focus_handle)
                .on_mouse_move(cx.listener(|this, ev: &MouseMoveEvent, _, _| {
                    this.forward_watch_mouse_move(ev.position);
                }))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(|this, ev: &MouseDownEvent, window, cx| {
                        window.focus(&this.watch_focus_handle, cx);
                        this.forward_watch_mouse_down(ev.position, MouseButton::Left, ev.click_count);
                    }),
                )
                .on_mouse_up(
                    MouseButton::Left,
                    cx.listener(|this, ev: &MouseUpEvent, _, _| {
                        this.forward_watch_mouse_up(ev.position, MouseButton::Left, ev.click_count, false);
                    }),
                )
                .on_mouse_up_out(
                    MouseButton::Left,
                    cx.listener(|this, ev: &MouseUpEvent, _, _| {
                        this.forward_watch_mouse_up(ev.position, MouseButton::Left, ev.click_count, true);
                    }),
                )
                .on_mouse_down(
                    MouseButton::Right,
                    cx.listener(|this, ev: &MouseDownEvent, window, cx| {
                        cx.stop_propagation();
                        window.focus(&this.watch_focus_handle, cx);
                        this.forward_watch_mouse_down(ev.position, MouseButton::Right, ev.click_count);
                    }),
                )
                .on_mouse_up(
                    MouseButton::Right,
                    cx.listener(|this, ev: &MouseUpEvent, _, _| {
                        this.forward_watch_mouse_up(ev.position, MouseButton::Right, ev.click_count, false);
                    }),
                )
                .on_scroll_wheel(cx.listener(|this, ev: &ScrollWheelEvent, _, cx| {
                    cx.stop_propagation();
                    let (dx, dy) = match ev.delta {
                        ScrollDelta::Pixels(p) => (-f32::from(p.x), -f32::from(p.y)),
                        ScrollDelta::Lines(p) => (-p.x * 48.0, -p.y * 48.0),
                    };
                    this.forward_watch_scroll(ev.position, dx, dy);
                }))
                .on_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
                    if ev.keystroke.key.eq_ignore_ascii_case("escape")
                        && this.active_stream_mode().is_some()
                    {
                        return;
                    }
                    cx.stop_propagation();
                    this.forward_watch_key_down(ev);
                }))
                .on_key_up(cx.listener(|this, ev: &KeyUpEvent, _, cx| {
                    cx.stop_propagation();
                    this.forward_watch_key_up(ev);
                }))
                .child(crate::video::whole_picture(frame.image));
        } else if surface_status == WatchSurfaceStatus::Failed {
            canvas = canvas.child(
                div()
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap(px(10.))
                    .px(px(20.))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(13.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(rgb(0xFFFFFF))
                            .child(w.t(
                                "Aucun navigateur compatible (Edge, Chrome, Brave) disponible pour l'intégration directe",
                                "No compatible browser (Edge, Chrome, Brave) available for direct in-app playback",
                            )),
                    )
                    .child(open_player_button("wt-fallback-open", w.t("Ouvrir dans le navigateur", "Open in browser"), cid_fallback, t, cx)),
            );
        } else {
            canvas = canvas.child(
                div()
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap(px(8.))
                    .child(
                        div()
                            .w(px(38.))
                            .h(px(38.))
                            .rounded_full()
                            .bg(if is_twitch {
                                rgba(0x9146FF2A)
                            } else {
                                t.ca(t.accent, 0x2A)
                            })
                            .border_1()
                            .border_color(if is_twitch {
                                rgba(0x9146FF88)
                            } else {
                                t.ca(t.accent_soft, 0x66)
                            })
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(icon(
                                "film",
                                17.,
                                if is_twitch { rgb(0xDEC8FF) } else { t.c(t.accent_soft) },
                            )),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.5))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(rgba(0xFFFFFFBB))
                            .child(if is_twitch {
                                w.t("Connexion au lecteur Twitch intégré…", "Connecting embedded Twitch player…")
                            } else {
                                w.t("Connexion au lecteur YouTube intégré…", "Connecting embedded YouTube player…")
                            }),
                    ),
            );
        }
    } else if !app.watch_host.is_embedded_platform() || app.watch_host.is_slot_too_small() {
        let too_small = app.watch_host.is_slot_too_small();
        let connected = app.watch_host.connected_players() > 0;
        let btn_lbl = if connected {
            w.t("Rouvrir la fenêtre lecteur", "Reopen player window")
        } else {
            w.t("Ouvrir le lecteur synchronisé", "Open synced player")
        };
        canvas = canvas.child(
            div()
                .flex()
                .flex_col()
                .items_center()
                .gap(px(10.))
                .px(px(20.))
                .when(too_small, |col| {
                    col.child(
                        div()
                            .text_size(crate::theme::fsz(12.5))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(rgba(0xFFFFFFCC))
                            .child(w.t(
                                "Agrandis la fenêtre (min 400×300) pour afficher le lecteur Twitch intégré",
                                "Widen the window (min 400×300) to show the embedded Twitch player",
                            )),
                    )
                })
                .when(!too_small && connected, |col| {
                    col.child(
                        div()
                            .text_size(crate::theme::fsz(12.5))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(rgba(0xFFFFFFCC))
                            .child(w.t(
                                "Lecteur synchronisé ouvert dans sa fenêtre dédiée · lecture et volume pilotés ici",
                                "Synced player open in its dedicated window · playback and volume controlled here",
                            )),
                    )
                })
                .child(open_player_button("wt-fallback-open-os", btn_lbl, cid_fallback, t, cx)),
        );
    } else {
        canvas = canvas.child(
            div()
                .text_size(crate::theme::fsz(12.))
                .text_color(rgba(0xFFFFFF77))
                .child(if is_twitch {
                    w.t("Lecteur Twitch synchronisé…", "Synced Twitch player…")
                } else {
                    w.t("Lecteur YouTube synchronisé…", "Synced YouTube player…")
                }),
        );
    }

    if is_fs {
        return div()
            .id("stage-watch-fullscreen")
            .relative()
            .size_full()
            .bg(rgb(0x000000))
            .flex()
            .flex_col()
            .child(
                div()
                    .flex_1()
                    .min_h_0()
                    .w_full()
                    .flex()
                    .child(canvas),
            )
            .child(header)
            .into_any_element();
    }

    let mut tile = div()
        .id("stage-watch-tile")
        .size_full()
        .rounded(px(14.))
        .overflow_hidden()
        .bg(rgb(0x050507))
        .border_1()
        .border_color(if is_twitch {
            rgba(0x9146FF5A)
        } else {
            t.hairline_strong()
        })
        .flex()
        .flex_col()
        .child(canvas)
        .child(header);

    if app.watch_drawer_open {
        tile = tile.child(render_watch_drawer(
            app,
            ch,
            ws,
            false,
            can_lead,
            can_control,
            is_en,
            t,
            w,
            cx,
        ));
    } else if !ws.queue.is_empty() {
        let mut strip = div()
            .id("wt-stage-queue-strip")
            .flex_shrink_0()
            .px(px(12.))
            .py(px(7.))
            .bg(rgb(0x0D0D13))
            .border_t_1()
            .border_color(rgba(0xFFFFFF16))
            .flex()
            .items_center()
            .justify_between()
            .gap(px(10.))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .overflow_hidden()
                    .child(
                        div()
                            .flex_shrink_0()
                            .px(px(6.))
                            .py(px(2.))
                            .rounded(px(5.))
                            .bg(t.ca(t.accent, 0x26))
                            .text_size(crate::theme::fsz(10.))
                            .font_weight(FontWeight::BOLD)
                            .text_color(t.c(t.accent_soft))
                            .child(format!("{} ({})", w.t("À SUIVRE", "UP NEXT"), ws.queue.len())),
                    )
                    .children(ws.queue.iter().take(3).enumerate().map(|(i, item)| {
                        div()
                            .min_w_0()
                            .max_w(px(220.))
                            .truncate()
                            .text_size(crate::theme::fsz(11.5))
                            .text_color(if i == 0 { t.c(t.t1) } else { t.c(t.t3) })
                            .child(if i == 0 {
                                item.title.clone()
                            } else {
                                format!("· {}", item.title)
                            })
                    })),
            );
        if can_control {
            strip = strip.child(
                div()
                    .id("wt-strip-open-drawer")
                    .flex_shrink_0()
                    .px(px(8.))
                    .py(px(3.))
                    .rounded(px(6.))
                    .bg(rgba(0xFFFFFF12))
                    .hover(|s| s.bg(rgba(0xFFFFFF22)))
                    .cursor_pointer()
                    .text_size(crate::theme::fsz(11.))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(rgb(0xFFFFFF))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.watch_drawer_open = true;
                        this.watch_launcher_radio = false;
                        cx.notify();
                    }))
                    .child(w.t("Voir la file", "View queue")),
            );
        }
        tile = tile.child(strip);
    }
    tile.into_any_element()
}

/// A square button of the player's bar, on a light background (`lit`) or bare.
fn stage_icon_button(id: &'static str, lit: bool) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .w(px(28.))
        .h(px(28.))
        .rounded(px(7.))
        .when(lit, |d| d.bg(rgba(0xFFFFFF12)))
        .hover(move |s| s.bg(if lit { rgba(0xFFFFFF24) } else { rgba(0xFFFFFF20) }))
        .cursor_pointer()
        .flex()
        .items_center()
        .justify_center()
}

/// A button of the player's bar with a word beside its icon.
fn stage_text_button(id: &'static str, bg: gpui::Rgba, bg_hover: gpui::Rgba) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .h(px(28.))
        .px(px(8.))
        .rounded(px(7.))
        .bg(bg)
        .hover(move |s| s.bg(bg_hover))
        .cursor_pointer()
        .flex()
        .items_center()
        .gap(px(4.))
        .text_size(crate::theme::fsz(11.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(rgb(0xFFFFFF))
}

/// The button that opens the player in its own window when it cannot show here.
fn open_player_button(
    id: &'static str,
    label: &'static str,
    cid: String,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .h(px(32.))
        .px(px(14.))
        .rounded(px(9.))
        .bg(t.btn_pri_bg())
        .hover(|s| s.opacity(0.92))
        .cursor_pointer()
        .flex()
        .items_center()
        .gap(px(6.))
        .text_size(crate::theme::fsz(12.))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(rgb(0xFFFFFF))
        .on_click(cx.listener(move |this, _, _, cx| {
            this.open_watch_synced_window(&cid);
            cx.notify();
        }))
        .child(icon("external-link", 13., rgb(0xFFFFFF)))
        .child(label)
}

/// What is watched, in a word: Twitch, a live video, or `other`. Over the video it is smaller and stronger.
pub(super) fn provider_badge(ws: &WatchState, other: &'static str, over_video: bool, t: ThemeTokens) -> gpui::Div {
    let (h, text, fill, live_rim, other_rim) = if over_video { (21., 10., 0x33, 0x77, 0x66) } else { (22., 10.5, 0x2E, 0x66, 0x55) };
    let is_live = ws.live == Some(true);
    let is_twitch = ws.provider.as_deref() == Some("twitch");
    div()
        .flex_shrink_0()
        .h(px(h))
        .px(px(8.))
        .rounded_full()
        .bg(if is_twitch {
            rgba(0x9146FF3D)
        } else if is_live {
            t.ca(t.red, fill)
        } else {
            t.ca(t.accent, fill)
        })
        .border_1()
        .border_color(if is_twitch {
            rgba(0x9146FF99)
        } else if is_live {
            t.ca(t.red, live_rim)
        } else {
            t.ca(t.accent_soft, other_rim)
        })
        .flex()
        .items_center()
        .gap(px(4.))
        .text_size(crate::theme::fsz(text))
        .font_weight(FontWeight::BOLD)
        .text_color(if is_twitch {
            rgb(0xDEC8FF)
        } else if is_live {
            t.c(t.red_hi)
        } else {
            t.c(t.accent_soft)
        })
        .child(if is_twitch {
            match ws.kind.as_deref() {
                Some("vod") => "TWITCH VOD",
                Some("clip") => "TWITCH CLIP",
                _ => "TWITCH LIVE",
            }
        } else if is_live {
            "LIVE"
        } else {
            other
        })
}
