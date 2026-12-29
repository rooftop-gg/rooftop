//! A stream's controls: in its tile, while sharing, in full screen.
use super::*;
use crate::ui::pieces::button::icon_button;

/// The bar at the bottom of a fullscreen stream: whose it is, its sound and « Quitter ».
pub(in super::super) fn fullscreen_stream_bar(
    rc: &RoomCtx,
    peer_mute: String,
    smuted: bool,
    has_remote_sound: bool,
    qual_label: String,
    header_label: String,
    vol_bar: AnyElement,
    face: Option<Arc<RenderImage>>,
    peer_quit: String,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let RoomCtx { t, w, .. } = *rc;
    div()
        .id("stream-fullscreen-bar")
        .absolute()
        .left_0()
        .right_0()
        .bottom_0()
        .h(px(78.))
        .px(px(22.))
        .bg(gpui::linear_gradient(
            180.,
            gpui::linear_color_stop(rgba(0x00000000), 0.0),
            gpui::linear_color_stop(rgba(0x000000D9), 1.0),
        ))
        .opacity(0.)
        .hover(|s| s.opacity(1.))
        .flex()
        .items_center()
        .gap(px(12.))
        .child(
            div()
                .flex_shrink_0()
                .w(px(32.))
                .h(px(32.))
                .rounded_full()
                .overflow_hidden()
                .bg(t.c(t.s3))
                .when_some(face, |d, im| d.child(img(im).size_full().rounded_full())),
        )
        .child(
            div()
                .text_size(crate::theme::fsz(15.))
                .font_weight(FontWeight::BOLD)
                .text_color(rgb(0xFFFFFF))
                .child(header_label),
        )
        .child(
            div()
                .px(px(5.))
                .py(px(3.))
                .rounded(px(5.))
                .bg(t.c(t.red))
                .text_size(crate::theme::fsz(10.))
                .font_weight(FontWeight::EXTRA_BOLD)
                .text_color(rgb(0xFFFFFF))
                .child("LIVE"),
        )
        .child(
            div()
                .px(px(7.))
                .py(px(5.))
                .rounded(px(6.))
                .bg(rgba(0xFFFFFF1A))
                .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                .text_size(crate::theme::fsz(12.))
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(t.t2))
                .child(qual_label),
        )
        .child(div().flex_1())
        .when(has_remote_sound, |bar| {
            bar.child(
                icon_button("stream-fullscreen-mute", 32., icon(if smuted { "volume-x" } else { "volume-2" }, 16., if smuted { t.c(t.red_hi) } else { rgb(0xFFFFFF) }), rgba(0xFFFFFF1F))
                    .rounded(px(8.))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.toggle_peer_screen_mute(&peer_mute);
                        cx.notify();
                    })),
            )
            .child(vol_bar)
        })
        .child(
            div()
                .id("stream-fullscreen-quit")
                .h(px(34.))
                .px(px(12.))
                .rounded(px(9.))
                .bg(t.btn_soft_bg())
                .border_1()
                .border_color(t.hairline_strong())
                .hover(|s| s.bg(t.btn_soft_hover_bg()))
                .flex()
                .items_center()
                .gap(px(6.))
                .text_size(crate::theme::fsz(13.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(rgb(0xFFFFFF))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.toggle_stream_mode(&peer_quit, StreamMode::Fullscreen);
                    cx.notify();
                }))
                .child(icon("minimize-2", 14., rgb(0xFFFFFF)))
                .child(w.t("Quitter le plein écran", "Exit fullscreen")),
        )
}

/// The controls of one's own screen share on its tile: its sound, its quality, « Changer ».
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn stream_share_controls(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    idx: usize,
    local_sa_muted: bool,
    compact: bool,
    bar: gpui::Stateful<gpui::Div>,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let local_has_sound = app.share_has_sound();
    let audio_badge = app.share_audio_badge_label();
    let asks_sound = app.share_sound_ask;
    let btn_h = if compact { px(26.) } else { px(28.) };
    let sound_rect = new_anchor_slot();
    let sound_rect_c = sound_rect.clone();
    bar.when(cfg!(target_os = "linux"), |b| {
        b.child(
            div()
                .id(SharedString::from(format!("tile-self-audio-{idx}")))
                .relative()
                .flex_shrink(1.0)
                .min_w_0()
                .h(btn_h)
                .max_w(px(if compact { 82. } else { 170. }))
                .px(px(if compact { 7. } else { 9. }))
                .rounded_full()
                .bg(if asks_sound { t.ca(t.accent, 0xCC) } else { rgba(0xFFFFFF18) })
                .border_1()
                .border_color(if asks_sound { t.c(t.accent_soft) } else { rgba(0xFFFFFF30) })
                .hover(|s| {
                    s.bg(rgba(0xFFFFFF28))
                        .border_color(t.c(t.accent_soft))
                })
                .flex()
                .items_center()
                .gap(px(4.))
                .cursor_pointer()
                .tip_button(w.t("Son du partage", "Stream audio"), t)
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_share_sound_menu(sound_rect_c.get(), ev.position);
                        cx.notify();
                    }),
                )
                .child(track_anchor_bounds(sound_rect))
                .child(icon(
                    if !local_has_sound || local_sa_muted {
                        "volume-x"
                    } else {
                        "volume-2"
                    },
                    13.,
                    if !local_has_sound {
                        rgba(0xFFFFFF99)
                    } else if local_sa_muted {
                        t.c(t.red_hi)
                    } else {
                        rgb(0xFFFFFF)
                    },
                ))
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xFFFFFF))
                        .child(audio_badge),
                )
                .child(icon("chevron-down", 11., rgba(0xFFFFFFCC))),
        )
    })
    .when(local_has_sound && (!compact || !cfg!(target_os = "linux")), |b| {
        b.child(
            icon_button(SharedString::from(format!("tile-self-sa-{idx}")), 28., icon(if local_sa_muted { "volume-x" } else { "volume-2" }, 14., if local_sa_muted { t.c(t.red_hi) } else { rgb(0xFFFFFF) }), t.c(t.s3))
                .flex_shrink_0()
                .tip_button(
                    if local_sa_muted {
                        w.t("Rétablir le son du partage", "Unmute stream audio")
                    } else {
                        w.t("Couper le son du partage", "Mute stream audio")
                    },
                    t,
                )
                .on_click(cx.listener(|this, _, _, cx| {
                    this.toggle_share_audio_mute();
                    cx.notify();
                })),
        )
    })
    .child(
        div()
            .id(SharedString::from(format!("tile-switch-{idx}")))
            .flex_shrink_0()
            .h(btn_h)
            .when(compact, |d| d.w(px(26.)).justify_center())
            .when(!compact, |d| d.px_2().gap_1())
            .rounded(px(7.))
            .hover(|s| s.bg(t.c(t.s3)))
            .flex()
            .items_center()
            .text_size(crate::theme::fsz(11.))
            .text_color(rgb(0xFFFFFF))
            .cursor_pointer()
            .tip_button(w.t("Changer d'écran", "Switch screen"), t)
            .on_click(cx.listener(|this, _, _, cx| {
                this.open_screen_picker();
                cx.notify();
            }))
            .child(icon("monitor", 13., rgb(0xFFFFFF)))
            .when(!compact, |d| d.child(w.t("Changer", "Switch"))),
    )
}

/// The buttons at the bottom right of a stream's tile: its sound, popout, put big, chat, fullscreen and stop.
pub(in super::super) fn stream_tile_controls(
    app: &RooftopApp,
    rc: &RoomCtx,
    stream_count: usize,
    idx: usize,
    is_big: bool,
    can_big: bool,
    peer_big: String,
    peer_pop: String,
    peer_more: String,
    peer_qual: String,
    peer_mute: String,
    peer_fs: String,
    peer_hide: String,
    is_local_stream: bool,
    is_fs: bool,
    smuted: bool,
    local_sa_muted: bool,
    has_remote_sound: bool,
    qual_label: String,
    vol_bar: AnyElement,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let RoomCtx {
        t, w, ..
    } = *rc;
    let peer_clip = peer_fs.clone();
    let vclips_on = app.video_clips_active();
    let compact = stream_count > 1 && !is_big && !is_fs;
    let btn_sz = if compact { px(26.) } else { px(28.) };
    let pill = div()
        .id(SharedString::from(format!("stage-video-bar-{idx}")))
        .role(gpui::Role::Toolbar)
        .aria_label(format!("Stream controls {idx}"))
        .max_w_full()
        .min_w_0()
        .overflow_hidden()
        .px(px(if compact { 6. } else { 8. }))
        .py(px(if compact { 4. } else { 5. }))
        .rounded(px(10.))
        .bg(rgba(0x0A0A0ED8))
        .border_1()
        .border_color(rgba(0xFFFFFF22))
        .shadow(t.floating_shadow())
        .flex()
        .items_center()
        .gap(px(if compact { 3. } else { 5. }))
        // The bar's buttons are not a click on the picture: no « mettre en grand », no fullscreen.
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .child({
            let qual_rect = new_anchor_slot();
            let qual_rect_c = qual_rect.clone();
            div()
                .id(SharedString::from(format!("tile-quality-pill-{idx}")))
                .relative()
                .flex_shrink(1.0)
                .min_w_0()
                .h(btn_sz)
                .px(px(if compact { 7. } else { 9. }))
                .rounded_full()
                .bg(rgba(0xFFFFFF18))
                .border_1()
                .border_color(rgba(0xFFFFFF30))
                .hover(|s| {
                    s.bg(rgba(0xFFFFFF28)).border_color(t.c(t.accent_soft))
                })
                .flex()
                .items_center()
                .gap(px(4.))
                .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(rgb(0xFFFFFF))
                .cursor_pointer()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_menu_from(
                            format!("stream-{peer_qual}"),
                            MenuKind::StreamTile(peer_qual.clone()),
                            qual_rect_c.get(),
                            ev.position,
                            true,
                        );
                        cx.notify();
                    }),
                )
                .child(track_anchor_bounds(qual_rect))
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .child(qual_label),
                )
                .child(icon("chevron-down", 12., rgb(0xFFFFFF)))
        })
        .when(has_remote_sound, |bar| {
            bar.child(
                div()
                    .id(SharedString::from(format!("tile-mute-{idx}")))
                    .flex_shrink_0()
                    .w(btn_sz)
                    .h(btn_sz)
                    .rounded(px(7.))
                    .hover(|s| s.bg(t.c(t.s3)))
                    .flex()
                    .items_center()
                    .justify_center()
                    .cursor_pointer()
                    .tip_button(
                        if smuted {
                            w.t("Rétablir le son", "Unmute stream")
                        } else {
                            w.t("Couper le son", "Mute stream")
                        },
                        t,
                    )
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.toggle_peer_screen_mute(&peer_mute);
                        cx.notify();
                    }))
                    .child(icon(
                        if smuted { "volume-x" } else { "volume-2" },
                        14.,
                        if smuted { t.c(t.red_hi) } else { rgb(0xFFFFFF) },
                    )),
            )
            .child(vol_bar)
        })
        .when(is_local_stream, |bar| stream_share_controls(app, t, w, idx, local_sa_muted, compact, bar, cx))
        .child(
            div()
                .id(SharedString::from(format!("tile-popout-{idx}")))
                .flex_shrink_0()
                .w(btn_sz)
                .h(btn_sz)
                .rounded(px(7.))
                .hover(|s| s.bg(t.c(t.s3)))
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .tip_button(w.t("Détacher le stream", "Pop out stream"), t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.popout_stream(&peer_pop, None, false, cx);
                    cx.notify();
                }))
                .child(icon("external-link", 13., rgb(0xFFFFFF))),
        )
        .when(can_big, |b| {
            let big_label = if is_big {
                w.t("Revenir à la grille", "Back to the grid")
            } else {
                w.t("Mettre en grand", "Make it big")
            };
            b.child(
                div()
                    .id(SharedString::from(format!("tile-big-{idx}")))
                    .flex_shrink_0()
                    .h(btn_sz)
                    .when(compact, |d| d.w(btn_sz))
                    .when(!compact, |d| d.px(px(9.)))
                    .rounded(px(7.))
                    .when(is_big, |b| b.bg(t.c(t.accent)))
                    .hover(|s| s.bg(t.c(t.s3)))
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(FontWeight::BOLD)
                    .text_color(rgb(0xFFFFFF))
                    .cursor_pointer()
                    .tip_button(big_label, t)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.click_stream(&peer_big, stream_count);
                        cx.notify();
                    }))
                    .map(|d| {
                        if compact {
                            d.child(icon("app-window", 13., rgb(0xFFFFFF)))
                        } else {
                            d.child(big_label)
                        }
                    }),
            )
        })
        .child(
            div()
                .id(SharedString::from(format!("tile-fs-{idx}")))
                .flex_shrink_0()
                .w(btn_sz)
                .h(btn_sz)
                .rounded(px(7.))
                .hover(|s| s.bg(t.c(t.s3)))
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .tip_button(
                    if is_fs {
                        w.t("Quitter le plein écran", "Exit fullscreen")
                    } else {
                        w.t("Plein écran", "Fullscreen")
                    },
                    t,
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.toggle_stream_mode(&peer_fs, StreamMode::Fullscreen);
                    cx.notify();
                }))
                .child(icon(
                    if is_fs { "minimize-2" } else { "maximize-2" },
                    13.,
                    rgb(0xFFFFFF),
                )),
        )
        .child(
            div()
                .id(SharedString::from(format!("tile-clip-{idx}")))
                .relative()
                .flex_shrink_0()
                .w(btn_sz)
                .h(btn_sz)
                .rounded(px(7.))
                .hover(|s| s.bg(t.c(t.s3)))
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .tip_button(
                    if vclips_on {
                        w.t("Faire un clip (tampon vidéo actif)", "Make a clip (video buffer active)")
                    } else {
                        w.t("Faire un clip", "Make a clip")
                    },
                    t,
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.clip_stream(&peer_clip, cx);
                    cx.notify();
                }))
                .child(icon("scissors", 14., rgb(0xFFFFFF)))
                .when(vclips_on, |b| {
                    b.child(
                        div()
                            .absolute()
                            .top(px(3.))
                            .right(px(3.))
                            .size(px(6.))
                            .rounded_full()
                            .bg(t.c(t.accent)),
                    )
                }),
        )
        .child({
            let more_rect = new_anchor_slot();
            let more_rect_c = more_rect.clone();
            div()
                .id(SharedString::from(format!("tile-more-{idx}")))
                .relative()
                .flex_shrink_0()
                .w(btn_sz)
                .h(btn_sz)
                .rounded(px(7.))
                .hover(|s| s.bg(t.c(t.s3)))
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .tip_button(w.t("Options du stream", "Stream options"), t)
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_menu_from(
                            format!("stream-{peer_more}"),
                            MenuKind::StreamTile(peer_more.clone()),
                            more_rect_c.get(),
                            ev.position,
                            true,
                        );
                        cx.notify();
                    }),
                )
                .child(track_anchor_bounds(more_rect))
                .child(icon("more", 14., rgb(0xFFFFFF)))
        })
        .child(
            div()
                .id(SharedString::from(format!("tile-stop-{idx}")))
                .flex_shrink_0()
                .h(btn_sz)
                .when(compact || !is_local_stream, |d| d.w(btn_sz).justify_center())
                .when(!compact && is_local_stream, |d| d.px_2().gap_1())
                .rounded(px(7.))
                .bg(t.btn_danger_bg())
                .hover(|s| s.opacity(0.9))
                .flex()
                .items_center()
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::BOLD)
                .text_color(rgb(0xFFFFFF))
                .cursor_pointer()
                .tip_button(
                    if is_local_stream {
                        w.t("Arrêter le partage", "Stop sharing")
                    } else {
                        w.t("Ne plus regarder", "Stop watching")
                    },
                    t,
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    if is_local_stream {
                        this.stop_screen_share();
                    } else {
                        this.unwatch_stream(&peer_hide);
                    }
                    cx.notify();
                }))
                .map(|b| {
                    if is_local_stream {
                        if compact {
                            b.child(icon("square", 12., rgb(0xFFFFFF)))
                        } else {
                            b.child(w.t("Arrêter", "Stop"))
                        }
                    } else {
                        // ✕ stops watching: the stream goes back to its LIVE card.
                        b.child(icon("x", 14., rgb(0xFFFFFF)))
                    }
                }),
        );
    div()
        .absolute()
        .bottom(px(if compact { 8. } else { 12. }))
        .left(px(if compact { 8. } else { 12. }))
        .right(px(if compact { 8. } else { 12. }))
        .min_w_0()
        .flex()
        .justify_end()
        .child(pill)
}

/// A stream in the system's fullscreen: the picture and the bar at the bottom (the faces of who is in the
/// voice go over it, from the stage).
pub(in super::super) fn fullscreen_stream(
    rc: &RoomCtx,
    seats_data: &[SeatInfo],
    fullscreen_cell: &mut Option<AnyElement>,
    frame: &crate::video::DecodedVideoFrame,
    peer_key: String,
    peer_mute: String,
    is_local_stream: bool,
    smuted: bool,
    has_remote_sound: bool,
    qual_label: String,
    header_label: String,
    vol_bar: AnyElement,
    tighter_note: Option<AnyElement>,
    viewers_pill: Option<AnyElement>,
    cx: &mut Context<RooftopApp>,
) {
    let RoomCtx { t, w, .. } = *rc;
    // The system's fullscreen: only the stream; the bar with the stream's sound and « Quitter » shows when the pointer reaches the bottom.
    let face = seats_data
        .iter()
        .find(|s| if is_local_stream { s.is_self } else { s.id == frame.peer_id })
        .and_then(|s| s.avatar.clone());
    let peer_quit = peer_key.clone();
    let peer_quit_dbl = peer_key.clone();
    let bar = fullscreen_stream_bar(
        rc,
        peer_mute,
        smuted,
        has_remote_sound,
        qual_label,
        header_label,
        vol_bar,
        face,
        peer_quit,
        cx,
    );
    let esc_hint = div()
        .absolute()
        .top(px(22.))
        .left_0()
        .right_0()
        .flex()
        .justify_center()
        .child(
            div()
                .px(px(14.))
                .py(px(9.))
                .rounded(px(10.))
                .bg(rgba(0x14141AD9))
                .border_1()
                .border_color(t.hairline_strong())
                .flex()
                .items_center()
                .gap(px(4.))
                .text_size(crate::theme::fsz(13.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t2))
                .child(w.t("Appuie sur", "Press"))
                .child(
                    div()
                        .px(px(6.))
                        .py(px(3.))
                        .rounded(px(5.))
                        .bg(t.c(t.s4))
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(w.t("Échap", "Esc")),
                )
                .child(w.t("pour quitter le plein écran", "to exit fullscreen")),
        )
        .with_animation(
            SharedString::from(format!("stream-fs-hint-{peer_key}")),
            gpui::Animation::new(std::time::Duration::from_secs(4)),
            // Shown 3 s, then fades out in the last second.
            |el, d| el.opacity(((1.0 - d) * 4.0).min(1.0)),
        );
    *fullscreen_cell = Some(
        crate::video::record_stream_picture(div(), &frame.peer_name)
            .id("stream-fullscreen")
            .role(gpui::Role::Group)
            .aria_label(format!("{} {}", w.t("Stream de", "Stream of"), frame.peer_name))
            .relative()
            .size_full()
            .bg(rgb(0x000000))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                    if ev.click_count >= 2 {
                        this.toggle_stream_mode(&peer_quit_dbl, StreamMode::Fullscreen);
                        cx.notify();
                    }
                }),
            )
            .child(crate::video::whole_picture(frame.image.clone()))
            .when_some(viewers_pill, |el, pill| el.child(pill))
            .when_some(tighter_note, |el, note| el.child(note))
            .child(esc_hint)
            .child(bar)
            .into_any_element(),
    );
}
