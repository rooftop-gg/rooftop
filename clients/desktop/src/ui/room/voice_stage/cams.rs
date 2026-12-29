//! Cameras on the stage: the one pinned, each seat's, a face without one.
use super::*;

/// One enlarged/pinned camera rendered as a full-stage cinema tile (1-4 concurrent cameras or
/// mixed alongside watched screen shares, plus single-camera fullscreen).
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn place_pinned_cam_tile(
    app: &RooftopApp,
    rc: &RoomCtx,
    seats_data: &[SeatInfo],
    cells: &mut Vec<(String, AnyElement)>,
    fullscreen_cell: &mut Option<AnyElement>,
    thumbs: &mut Vec<AnyElement>,
    cam_key: String,
    cam_fr: &crate::video::DecodedVideoFrame,
    tile_count: usize,
    cx: &mut Context<RooftopApp>,
) {
    let RoomCtx {
        t, w, big_peer, fullscreen_peer, stacked_room, ..
    } = *rc;
    let cam_fs_id = format!("cam:{cam_key}");
    let cam_is_fs = fullscreen_peer.as_deref() == Some(cam_fs_id.as_str());
    let cam_is_self = cam_key == "self";
    if !cam_is_fs && big_peer.is_some() {
        let cam_unpin = cam_key.clone();
        thumbs.push(
            stream_thumb(
                format!("big-cam-thumb-{cam_key}"),
                Some(cam_fr.image.clone()),
                None,
                cam_fr.peer_name.clone(),
                t,
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                this.stream_focus = None;
                if !this.pinned_cam_peers.iter().any(|k| k == &cam_unpin) {
                    this.toggle_pin_cam(&cam_unpin);
                }
                cx.notify();
            }))
            .into_any_element(),
        );
        return;
    }
    let cam_fs_for_dbl = cam_fs_id.clone();
    let cam_fs_for_btn = cam_fs_id.clone();
    let cam_unpin_key = cam_key.clone();
    let compact = tile_count > 1 && !cam_is_fs;
    let speaking = seats_data.iter().any(|s| {
        ((cam_is_self && s.is_self) || (!cam_is_self && s.id == cam_key)) && s.speaking
    });

    let tile = div()
        .id(SharedString::from(format!("stage-cam-tile-{cam_key}")))
        .role(gpui::Role::Group)
        .aria_label(format!(
            "{} {}",
            w.t("Caméra agrandie", "Enlarged camera"),
            cam_fr.peer_name
        ))
        .size_full()
        .min_h(px(if stacked_room && !cam_is_fs { 180. } else { 0. }))
        .when(!cam_is_fs, |el| {
            el.rounded(px(14.))
                .border_2()
                .border_color(if speaking { t.c(t.green) } else { t.hairline_strong() })
        })
        .overflow_hidden()
        .bg(rgb(0x060609))
        .relative()
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                if ev.click_count >= 2 {
                    this.toggle_stream_mode(&cam_fs_for_dbl, StreamMode::Fullscreen);
                    cx.notify();
                }
            }),
        )
        .child(
            crate::video::whole_picture(cam_fr.image.clone())
                .when(!cam_is_fs, |el| el.rounded(px(12.))),
        )
        .child(
            div()
                .absolute()
                .top_2()
                .left_3()
                .max_w(px(260.))
                .px(px(10.))
                .py(px(4.))
                .rounded_full()
                .bg(rgba(0x0A0A0ED0))
                .border_1()
                .border_color(rgba(0xFFFFFF24))
                .flex()
                .items_center()
                .gap(px(6.))
                .child(icon("video", 12., t.c(t.green)))
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xFFFFFF))
                        .child(cam_fr.peer_name.clone()),
                ),
        )
        .child(
            div()
                .absolute()
                .top_2()
                .right_3()
                .flex()
                .items_center()
                .gap(px(5.))
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .when(cam_is_self && app.available_cameras.len() > 1, |row| {
                    row.child(
                        div()
                            .id(SharedString::from(format!("cam-tile-cycle-{cam_key}")))
                            .w(px(28.))
                            .h(px(28.))
                            .rounded(px(8.))
                            .bg(rgba(0x0A0A0ED8))
                            .border_1()
                            .border_color(rgba(0xFFFFFF28))
                            .hover(|s| s.bg(t.c(t.s3)))
                            .flex()
                            .items_center()
                            .justify_center()
                            .cursor_pointer()
                            .tip_button(w.t("Changer de caméra", "Switch camera"), t)
                            .on_click(cx.listener(|this, _, _, cx| {
                                cx.stop_propagation();
                                this.cycle_camera();
                                cx.notify();
                            }))
                            .child(icon("refresh-cw", 12., rgb(0xFFFFFF))),
                    )
                })
                .when(cam_is_self, |row| {
                    let q_now = app.store.cam_quality;
                    let q_label = match q_now {
                        crate::store::CamQuality::Q360 => "360p",
                        crate::store::CamQuality::Q720 => "720p",
                        crate::store::CamQuality::Q1080 => "1080p",
                    };
                    row.child(
                        div()
                            .id(SharedString::from(format!("cam-quality-cycle-btn-{cam_key}")))
                            .h(px(28.))
                            .px(px(9.))
                            .rounded(px(8.))
                            .bg(rgba(0x0A0A0ED8))
                            .border_1()
                            .border_color(rgba(0xFFFFFF28))
                            .hover(|s| s.bg(t.c(t.s3)))
                            .flex()
                            .items_center()
                            .text_xs()
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(rgb(0xFFFFFF))
                            .cursor_pointer()
                            .tooltip(tooltip_pill(
                                w.t("Changer la qualité caméra (360p / 720p / 1080p)", "Cycle camera quality (360p / 720p / 1080p)").to_string(),
                                t,
                            ))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.store.cam_quality = match this.store.cam_quality {
                                    crate::store::CamQuality::Q360 => crate::store::CamQuality::Q720,
                                    crate::store::CamQuality::Q720 => crate::store::CamQuality::Q1080,
                                    crate::store::CamQuality::Q1080 => crate::store::CamQuality::Q360,
                                };
                                this.store.save();
                                this.restart_camera_if_active();
                                cx.notify();
                            }))
                            .child(q_label),
                    )
                })
                .child(
                    div()
                        .id(SharedString::from(format!("cam-fullscreen-btn-{cam_key}")))
                        .h(px(28.))
                        .when(compact, |d| d.w(px(28.)).justify_center())
                        .when(!compact, |d| d.px_3().gap(px(5.)))
                        .rounded(px(8.))
                        .bg(rgba(0x0A0A0ED8))
                        .border_1()
                        .border_color(rgba(0xFFFFFF28))
                        .hover(|s| s.bg(t.c(t.s3)))
                        .flex()
                        .items_center()
                        .text_xs()
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(rgb(0xFFFFFF))
                        .cursor_pointer()
                        .tip_button(
                            if cam_is_fs {
                                format!("{} {}", w.t("Quitter le plein écran de", "Exit fullscreen of"), cam_fr.peer_name)
                            } else {
                                format!("{} {}", w.t("Plein écran pour", "Fullscreen for"), cam_fr.peer_name)
                            },
                            t,
                        )
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.toggle_stream_mode(&cam_fs_for_btn, StreamMode::Fullscreen);
                            cx.notify();
                        }))
                        .child(icon(if cam_is_fs { "minimize-2" } else { "maximize-2" }, 12., rgb(0xFFFFFF)))
                        .when(!compact, |d| {
                            d.child(if cam_is_fs {
                                w.t("Quitter le plein écran", "Exit fullscreen")
                            } else {
                                w.t("Plein écran", "Fullscreen")
                            })
                        }),
                )
                .when(!cam_is_fs, |row| {
                    row.child(
                        div()
                            .id(SharedString::from(format!("cam-unpin-btn-{cam_key}")))
                            .h(px(28.))
                            .when(compact, |d| d.w(px(28.)).justify_center())
                            .when(!compact, |d| d.px_3().gap(px(5.)))
                            .rounded(px(8.))
                            .bg(rgba(0x0A0A0ED8))
                            .border_1()
                            .border_color(rgba(0xFFFFFF28))
                            .hover(|s| s.bg(t.c(t.s3)))
                            .flex()
                            .items_center()
                            .text_xs()
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(rgb(0xFFFFFF))
                            .cursor_pointer()
                            .tip_button(
                                format!("{} {}", w.t("Réduire la caméra de", "Minimize camera of"), cam_fr.peer_name),
                                t,
                            )
                            .on_click(cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.unpin_cam(&cam_unpin_key);
                                cx.notify();
                            }))
                            .child(icon("x", 12., rgb(0xFFFFFF)))
                            .when(!compact, |d| d.child(w.t("Réduire", "Grid"))),
                    )
                }),
        )
        .into_any_element();

    if cam_is_fs {
        *fullscreen_cell = Some(tile);
    } else {
        cells.push((cam_fs_id, tile));
    }
}

/// A seat whose camera is on: the picture in the seat, the name and the halo of who speaks.
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn seat_cam_tile(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    cam_size: (f32, f32),
    s: &SeatInfo,
    pid_rclick: String,
    ch_rclick: String,
    seat_opacity: f32,
    cam_im: Arc<RenderImage>,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let pin_key = if s.is_self {
        "self".to_string()
    } else {
        s.id.clone()
    };
    let pin_key_dbl = pin_key.clone();
    let (cam_w, cam_h) = (px(cam_size.0), px(cam_size.1));
    let cam_sbx = s.sound_cue.is_some();
    let mut cam_tile = div()
        .id(SharedString::from(format!("seat-cam-{}", s.id)))
        .role(gpui::Role::Group)
        .aria_label(format!("{} {}", w.t("Caméra de", "Camera of"), s.name))
        .relative()
        .w(cam_w)
        .h(cam_h)
        .rounded(px(16.))
        .overflow_hidden()
        .bg(rgb(0x09090D))
        .border_2()
        .border_color(if cam_sbx {
            rgb(0xA855F7)
        } else if s.speaking {
            t.c(t.green)
        } else {
            t.hairline_strong()
        })
        .opacity(seat_opacity)
        .cursor_pointer()
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                if ev.click_count >= 2 {
                    cx.stop_propagation();
                    this.toggle_pin_cam(&pin_key_dbl);
                    cx.notify();
                }
            }),
        )
        .on_mouse_down(
            MouseButton::Right,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                this.open_menu_at(
                    format!("member-{pid_rclick}"),
                    MenuKind::Member {
                        member_id: pid_rclick.clone(),
                        channel_id: ch_rclick.clone(),
                    },
                    ev.position,
                    false,
                );
                cx.notify();
            }),
        )
        .child(
            img(cam_im)
                .size_full()
                .rounded(px(14.))
                .object_fit(ObjectFit::Cover),
        )
        .when(s.is_self && app.available_cameras.len() > 1, |el| {
            el.child(
                div()
                    .id("cam-cycle-btn")
                    .absolute()
                    .top(px(8.))
                    .right(px(38.))
                    .w(px(26.))
                    .h(px(26.))
                    .rounded(px(7.))
                    .bg(rgba(0x0A0A0EC8))
                    .border_1()
                    .border_color(rgba(0xFFFFFF26))
                    .hover(|st| st.bg(rgba(0x161620EE)))
                    .flex()
                    .items_center()
                    .justify_center()
                    .cursor_pointer()
                    .tip_button(w.t("Changer de caméra", "Switch camera"), t)
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(cx.listener(|this, _, _, cx| {
                        cx.stop_propagation();
                        this.cycle_camera();
                        cx.notify();
                    }))
                    .child(icon("refresh-cw", 12., rgb(0xFFFFFF))),
            )
        })
        .child(
            div()
                .id(SharedString::from(format!("cam-pin-{}", s.id)))
                .absolute()
                .top(px(8.))
                .right(px(8.))
                .w(px(26.))
                .h(px(26.))
                .rounded(px(7.))
                .bg(rgba(0x0A0A0EC8))
                .border_1()
                .border_color(rgba(0xFFFFFF26))
                .hover(|st| st.bg(rgba(0x161620EE)))
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .tip_button(
                    format!("{} {}", w.t("Agrandir la caméra de", "Enlarge camera of"), s.name),
                    t,
                )
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.toggle_pin_cam(&pin_key);
                    cx.notify();
                }))
                .child(icon("maximize-2", 12., rgb(0xFFFFFF))),
        )
        .child(
            div()
                .absolute()
                .bottom(px(8.))
                .left(px(8.))
                .px(px(8.))
                .py(px(3.))
                .rounded_full()
                .bg(rgba(0x0A0A0ED0))
                .border_1()
                .border_color(rgba(0xFFFFFF20))
                .flex()
                .items_center()
                .gap(px(5.))
                .child(
                    div()
                        .text_xs()
                        .font_weight(FontWeight::BOLD)
                        .text_color(rgb(0xFFFFFF))
                        .child(s.name.clone()),
                )
                .when(s.deafened || s.muted, |pill| {
                    if s.deafened {
                        pill.child(
                            div()
                                .flex()
                                .items_center()
                                .gap(px(2.))
                                .child(icon("mic-off", 11., t.c(t.red_hi)))
                                .child(icon("headphone-off", 11., t.c(t.red_hi))),
                        )
                    } else {
                        pill.child(icon("mic-off", 11., t.c(t.red_hi)))
                    }
                }),
        );
    if s.sound_cue.is_some() {
        cam_tile = cam_tile
            .shadow(vec![BoxShadow {
                color: gpui::rgb_to_hsla(rgba(0xA855F766)).into(),
                offset: point(px(0.), px(0.)),
                blur_radius: px(22.),
                spread_radius: px(0.),
                inset: false,
            }]);
    } else if s.speaking {
        cam_tile = cam_tile.shadow(vec![BoxShadow {
            color: gpui::rgb_to_hsla(t.ca(t.green, 0x48)).into(),
            offset: point(px(0.), px(0.)),
            blur_radius: px(20.),
            spread_radius: px(0.),
            inset: false,
        }]);
    }
    cam_tile
}

/// A seat's face with the rings of who speaks or plays a sound, the crown, the cut mic.
pub(in super::super) fn seat_avatar(
    s: &SeatInfo,
    t: ThemeTokens,
    tile_sbx: bool,
    ava_sz: Pixels,
    seat_cutout: gpui::Rgba,
) -> gpui::Div {
    div()
        .relative()
        .flex_shrink_0()
        .w(ava_sz)
        .h(ava_sz)
        .child(
            div()
                .id(SharedString::from(format!("stage-ring-{}", s.id)))
                .size_full()
                .rounded_full()
                .overflow_hidden()
                .bg(t.c(t.s3))
                .when(tile_sbx, |el| el.border_2().border_color(rgb(0xA855F7)))
                .when(!tile_sbx && s.speaking, |el| el.border_2().border_color(t.c(t.green)))
                .when(!tile_sbx && !s.speaking, |el| el.border_1().border_color(t.ca(t.t1, 0x1E)))
                .transitions(motion::tr_card)
                .when_some(s.avatar.clone(), |el, im| {
                    el.child(img(im).size_full().rounded_full().object_fit(ObjectFit::Cover))
                }),
        )
        .when(s.is_host, |el| {
            el.child(
                div()
                    .absolute()
                    .bottom(px(-2.))
                    .left(px(-2.))
                    .w(px(22.))
                    .h(px(22.))
                    .rounded_full()
                    .bg(seat_cutout)
                    .p(px(2.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(
                        div()
                            .size_full()
                            .rounded_full()
                            .bg(t.c(t.s2))
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(icon("star", 10.5, t.c(t.accent_soft))),
                    ),
            )
        })
        .when(s.deafened || s.muted, |el| {
            el.child(
                div()
                    .absolute()
                    .top(px(-2.))
                    .right(px(-2.))
                    .h(px(22.))
                    .when(!s.deafened, |d| d.w(px(22.)))
                    .rounded_full()
                    .bg(seat_cutout)
                    .p(px(2.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(
                        div()
                            .h_full()
                            .rounded_full()
                            .bg(if s.server_deafened { t.c(t.red) } else { t.c(t.s2) })
                            .flex()
                            .items_center()
                            .justify_center()
                            .when(s.deafened, |d| {
                                let ico_col = if s.server_deafened { rgb(0xFFFFFF) } else { t.c(t.red_hi) };
                                d.px(px(4.))
                                    .gap(px(2.))
                                    .child(icon("mic-off", 11., ico_col))
                                    .child(icon("headphone-off", 11., ico_col))
                            })
                            .when(!s.deafened, |d| {
                                d.w_full().child(icon("mic-off", 11., t.c(t.red_hi)))
                            }),
                    ),
            )
        })
}
