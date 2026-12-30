//! The voice dock under the stage: the mic and the headphones with their menus, the camera, the share, the tools.
use super::*;

/// One round button of the voice dock.
pub(super) fn dock_btn(id: &'static str, ico: &'static str, bg_c: gpui::Rgba, fg_c: gpui::Rgba) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .flex_shrink_0()
        .w(px(34.))
        .h(px(34.))
        .rounded(px(9.))
        .bg(bg_c)
        .hover(|s| s.opacity(0.9))
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .child(icon(ico, 15., fg_c))
}

/// Where a dock button's menu opens: under the button, at the height of the whole dock.
pub(super) fn dock_rect_for(
    btn_rect: Option<gpui::Bounds<gpui::Pixels>>,
    cap_rect: Option<gpui::Bounds<gpui::Pixels>>,
) -> Option<gpui::Bounds<gpui::Pixels>> {
    match (btn_rect, cap_rect) {
        (Some(b), Some(c)) => Some(gpui::Bounds {
            origin: point(b.origin.x, c.origin.y),
            size: gpui::size(b.size.width, c.size.height),
        }),
        (b, _) => b,
    }
}

/// The dock's microphone: the mute button and the arrow of its menu.
pub(super) fn dock_mic_control(
    app: &RooftopApp,
    muted: bool,
    t: ThemeTokens,
    dock_cap_mic: crate::ui::menu::AnchorBoundsSlot,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let mic_pill_rect = new_anchor_slot();
    let mic_pill_rect_c = mic_pill_rect.clone();
    div()
        .relative()
        .flex_shrink_0()
        .flex()
        .items_center()
        .rounded(px(9.))
        .bg(if muted {
            t.btn_danger_bg()
        } else {
            t.btn_soft_bg()
        })
        .border_1()
        .border_color(if muted {
            t.ca(t.red, 0xAA)
        } else {
            t.hairline_strong()
        })
        .shadow(if muted { t.btn_pri_shadow() } else { t.btn_soft_shadow() })
        .overflow_hidden()
        .child(track_anchor_bounds(mic_pill_rect))
        .child(
            div()
                .id("dock-mic")
                .w(px(32.))
                .h(px(34.))
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .hover(|s| s.opacity(0.85))
                .tip_button(app.mic_tooltip_label(muted), t)
                .on_click(cx.listener(|this, _, _, cx| {
                    this.toggle_mute();
                    cx.notify();
                }))
                .child(icon(
                    if muted { "mic-off" } else { "mic" },
                    15.,
                    if muted {
                        rgb(0xFFFFFF)
                    } else {
                        t.c(t.t1)
                    },
                )),
        )
        .child(
            div()
                .w(px(1.))
                .h(px(18.))
                .bg(if muted { rgba(0xFFFFFF38) } else { t.hairline_strong() }),
        )
        .child(
            div()
                .id("dock-mic-menu")
                .w(px(18.))
                .h(px(34.))
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .hover(|s| s.opacity(0.85))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.refresh_audio_devices();
                        this.open_menu_from(
                            "dock-mic",
                            MenuKind::DockMic,
                            dock_rect_for(mic_pill_rect_c.get(), dock_cap_mic.get()),
                            ev.position,
                            true,
                        );
                        cx.notify();
                    }),
                )
                .child(icon(
                    "chevron-up",
                    11.,
                    if muted { rgb(0xFFFFFF) } else { t.c(t.t2) },
                )),
        )
}

/// The dock's headphones: the deafen button and the arrow of its menu.
pub(super) fn dock_headphones_control(
    app: &RooftopApp,
    deafened: bool,
    t: ThemeTokens,
    dock_cap_head: crate::ui::menu::AnchorBoundsSlot,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let head_pill_rect = new_anchor_slot();
    let head_pill_rect_c = head_pill_rect.clone();
    div()
        .relative()
        .flex_shrink_0()
        .flex()
        .items_center()
        .rounded(px(9.))
        .bg(if deafened { t.btn_danger_bg() } else { t.btn_soft_bg() })
        .border_1()
        .border_color(if deafened { t.ca(t.red, 0xAA) } else { t.hairline_strong() })
        .shadow(if deafened { t.btn_pri_shadow() } else { t.btn_soft_shadow() })
        .overflow_hidden()
        .child(track_anchor_bounds(head_pill_rect))
        .child(
            div()
                .id("dock-deaf")
                .w(px(32.))
                .h(px(34.))
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .hover(|s| s.opacity(0.85))
                .tip_button(app.deafen_tooltip_label(deafened), t)
                .on_click(cx.listener(|this, _, _, cx| {
                    this.toggle_deafen();
                    cx.notify();
                }))
                .child(icon(
                    if deafened { "headphone-off" } else { "headphones" },
                    15.,
                    if deafened { rgb(0xFFFFFF) } else { t.c(t.t1) },
                )),
        )
        .child(
            div()
                .w(px(1.))
                .h(px(18.))
                .bg(if deafened { rgba(0xFFFFFF38) } else { t.hairline_strong() }),
        )
        .child(
            div()
                .id("dock-deaf-menu")
                .w(px(18.))
                .h(px(34.))
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .hover(|s| s.opacity(0.85))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.refresh_audio_devices();
                        this.open_menu_from(
                            "dock-head",
                            MenuKind::DockHead,
                            dock_rect_for(head_pill_rect_c.get(), dock_cap_head.get()),
                            ev.position,
                            true,
                        );
                        cx.notify();
                    }),
                )
                .child(icon(
                    "chevron-up",
                    11.,
                    if deafened { rgb(0xFFFFFF) } else { t.c(t.t2) },
                )),
        )
}

/// The dock's camera button and its menu.
pub(super) fn dock_camera_button(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    dock_cap_cam: crate::ui::menu::AnchorBoundsSlot,
    row: gpui::Div,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let cam_rect = new_anchor_slot();
    let cam_rect_c = cam_rect.clone();
    row.child(
        dock_btn(
            "dock-cam",
            if app.cam_on { "video" } else { "video-off" },
            if app.cam_on { t.c(t.green) } else { t.c(t.s3) },
            if app.cam_on { rgb(0x0A0A0C) } else { t.c(t.t1) },
        )
        .relative()
        .border_1()
        .border_color(if app.cam_on { t.c(t.green) } else { t.hairline_strong() })
        .tip_button(
            if app.cam_on {
                w.t("Couper la caméra", "Turn off camera")
            } else {
                w.t("Activer la caméra", "Turn on camera")
            },
            t,
        )
        .child(track_anchor_bounds(cam_rect))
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
                    "dock-cam",
                    MenuKind::DockCam,
                    dock_rect_for(cam_rect_c.get(), dock_cap_cam.get()),
                    ev.position,
                    true,
                );
                cx.notify();
            }),
        ),
    )
}

/// The dock's soundbox button, lit while it is open or a sound plays.
pub(super) fn dock_soundbox_button(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    row: gpui::Div,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let sbx_open = matches!(
        app.active_modal,
        Some(ModalKind::PickerBoard(BoardTab::Soundbox))
    );
    let sbx_playing = app.is_soundbox_playing();
    let sbx_lit = sbx_open || sbx_playing;
    row.child(
        dock_btn(
            "dock-soundbox",
            "music",
            if sbx_lit { t.c(t.accent) } else { t.c(t.s3) },
            if sbx_lit { rgb(0xFFFFFF) } else { t.c(t.t1) },
        )
        .border_1()
        .border_color(if sbx_lit {
            t.c(t.accent)
        } else {
            t.hairline_strong()
        })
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
                Some(ModalKind::PickerBoard(BoardTab::Soundbox))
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
}

/// The dock's direct Wizz button, right beside Soundbox.
pub(super) fn dock_wizz_button(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    row: gpui::Div,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let cd = app.dock_wizz_cooldown_secs();
    let disabled = !app.can_dock_wizz() || cd.is_some();
    let tip = match cd {
        Some(secs) => format!("{} ({secs} s)", w.t("Envoyer un wizz", "Send a nudge")),
        None => w.t("Envoyer un wizz", "Send a nudge").to_string(),
    };
    row.child(
        dock_btn(
            "dock-wizz",
            "zap",
            t.c(t.s3),
            if disabled { t.c(t.t3) } else { t.c(t.amber) },
        )
        .border_1()
        .border_color(t.hairline_strong())
        .when(disabled, |el| el.opacity(0.45).cursor_default())
        .tip_button(tip, t)
        .when(!disabled, |el| {
            el.on_click(cx.listener(|this, _, _, cx| {
                this.trigger_dock_wizz();
                cx.notify();
            }))
        }),
    )
}

/// The voice dock under the stage: mic, headphones, camera, share, soundbox, tools, leave.
pub(super) fn render_voice_dock(
    app: &RooftopApp,
    rc: &RoomCtx,
    can_talk_here: bool,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let RoomCtx {
        t, muted, deafened, w, is_dm, is_recording, stacked_room, stage_w, current_channel, ..
    } = *rc;
    let dock_capsule_rect = new_anchor_slot();
    let dock_cap_mic = dock_capsule_rect.clone();
    let dock_cap_head = dock_capsule_rect.clone();
    let dock_cap_cam = dock_capsule_rect.clone();
    let dock_cap_tools = dock_capsule_rect.clone();
    // « Repartager <nom> »: one click for the last share, a small link under the dock.
    let reshare_name = (!app.sharing_screen && can_talk_here)
        .then(|| app.reshare_name())
        .flatten();
    let dock_wrap = div()
        .when(stacked_room, |d| d.pt_1().pb_0())
        .when(!stacked_room, |d| d.pb_4())
        .flex()
        .flex_col()
        .items_center()
        .child(
            div()
                .relative()
                .max_w(px(stage_w - 16.))
                .px(px(6.))
                .py(px(5.))
                .rounded(px(12.))
                .bg(t.ca(t.s2, 0xF2))
                .border_1()
                .border_color(t.hairline_strong())
                .shadow(t.floating_shadow())
                .flex()
                // Beside the column in a small window, the stage is narrower than the row.
                .flex_wrap()
                .justify_center()
                .items_center()
                .gap(px(5.))
                .child(track_anchor_bounds(dock_capsule_rect))
                .child(dock_mic_control(app, muted, t, dock_cap_mic, cx))
                .child(dock_headphones_control(app, deafened, t, dock_cap_head, cx))
                .when(can_talk_here, |row| dock_camera_button(app, t, w, dock_cap_cam, row, cx))
                .when(
                    can_talk_here
                        && (is_dm
                            || !current_channel
                                .as_ref()
                                .is_some_and(|c| app.is_afk_channel(c))),
                    |row| {
                        row.child(
                            dock_btn(
                                "dock-share",
                                if app.sharing_screen {
                                    "screen-share-off"
                                } else {
                                    "screen-share"
                                },
                                if app.sharing_screen {
                                    t.c(t.green)
                                } else {
                                    t.c(t.s3)
                                },
                                if app.sharing_screen {
                                    rgb(0x0A0A0C)
                                } else {
                                    t.c(t.t1)
                                },
                            )
                            .border_1()
                            .border_color(if app.sharing_screen {
                                t.c(t.green)
                            } else {
                                t.hairline_strong()
                            })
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
                    },
                )
                .when(app.sharing_screen, |row| {
                    let vclips_on = app.video_clips_active();
                    row.child(
                        dock_btn("dock-share-switch", "monitor", t.c(t.s3), t.c(t.t1))
                            .border_1()
                            .border_color(t.hairline_strong())
                            .tip_button(
                                w.t("Changer de source", "Switch screen"),
                                t,
                            )
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.open_screen_picker();
                                cx.notify();
                            })),
                    )
                    .when(crate::video::HAS_PICTURE, |row| {
                        row.child(
                            dock_btn("dock-share-clip", "scissors", t.c(t.s3), t.c(t.t1))
                                .relative()
                                .border_1()
                                .border_color(if vclips_on { t.c(t.accent) } else { t.hairline_strong() })
                                .tip_button(
                                    if vclips_on {
                                        w.t("Faire un clip (tampon vidéo actif)", "Make a clip (video buffer active)")
                                    } else {
                                        w.t("Faire un clip", "Make a clip")
                                    },
                                    t,
                                )
                                .when(vclips_on, |b| {
                                    b.child(
                                        div()
                                            .absolute()
                                            .top(px(4.))
                                            .right(px(4.))
                                            .size(px(6.))
                                            .rounded_full()
                                            .bg(t.c(t.accent)),
                                    )
                                })
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.clip_stream("self", cx);
                                    cx.notify();
                                })),
                        )
                    })
                })
                .when(can_talk_here, |row| dock_soundbox_button(app, t, w, row, cx))
                .when(!is_dm && app.can_dock_wizz(), |row| dock_wizz_button(app, t, w, row, cx))
                .child({
                    let tools_rect = new_anchor_slot();
                    let tools_rect_c = tools_rect.clone();
                    dock_btn(
                        "dock-tools",
                        "sliders",
                        if is_recording { t.c(t.red) } else { t.c(t.s3) },
                        if is_recording { rgb(0xFFFFFF) } else { t.c(t.t1) },
                    )
                    .relative()
                    .border_1()
                    .border_color(if is_recording { t.c(t.red) } else { t.hairline_strong() })
                    .tip_button(w.t("Outils audio & enregistrement", "Audio tools & recording"), t)
                    .child(track_anchor_bounds(tools_rect))
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                            cx.stop_propagation();
                            this.open_menu_from(
                                "dock-tools",
                                MenuKind::DockTools,
                                dock_rect_for(tools_rect_c.get(), dock_cap_tools.get()),
                                ev.position,
                                true,
                            );
                            cx.notify();
                        }),
                    )
                })
                .child(
                    div()
                        .id("dock-leave")
                        .flex_shrink_0()
                        .w(px(36.))
                        .h(px(34.))
                        .rounded(px(9.))
                        .bg(t.btn_danger_bg())
                        .shadow(t.btn_pri_shadow())
                        .hover(|s| s.opacity(0.9))
                        .flex()
                        .items_center()
                        .justify_center()
                        .cursor_pointer()
                        .tip_button(w.t("Quitter le vocal", "Leave voice"), t)
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.leave_voice();
                            cx.notify();
                        }))
                        .child(icon("hang-up", 15., rgb(0xFFFFFF))),
                ),
        )
        .when_some(reshare_name, |d, name| {
            d.child(
                div()
                    .id("dock-reshare")
                    .mt(px(4.))
                    .px(px(8.))
                    .py(px(2.))
                    .rounded(px(6.))
                    .max_w(px(260.))
                    .truncate()
                    .text_size(crate::theme::fsz(11.5))
                    .text_color(t.c(t.t2))
                    .cursor_pointer()
                    .hover(|s| s.text_color(t.c(t.t1)).bg(t.c(t.s3)))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.reshare_last();
                        cx.notify();
                    }))
                    .child(if app.store.lang == crate::i18n::Lang::En {
                        format!("Reshare {name}")
                    } else {
                        format!("Repartager {name}")
                    }),
            )
        });
    dock_wrap
}
