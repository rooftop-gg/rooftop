//! A video in the viewer. The controls stand under it and never over it: on Windows and Mac the video is a page put
//! over the window, which hides what is drawn there.

use gpui::{AnyElement, Context, Div, FontWeight, MouseButton, ObjectFit, Stateful, div, img, prelude::*, px, rgb};

use crate::{
    assets::icon,
    i18n::Words,
    inline_video::{InlineVideoSnapshot, PageSays, format_video_clock},
    theme::{ThemeTokens, fsz},
    ui::{RooftopApp, menu::{new_anchor_slot, track_anchor_bounds}},
};

use super::{BOTTOM, TOP, bar_bg, bar_line, capsule, gestures, ink, side_room, sign, soft_ink};

/// Whether a page plays it (Windows, Mac), and where it is.
fn state(app: &RooftopApp) -> (bool, InlineVideoSnapshot) {
    let url = app.viewed_video();
    let saved_vol = app.store.sounds.video_volume.clamp(0.0, 1.0);
    if url.is_some() && app.inline_video_embed_url.as_deref() == url {
        let mut snap = InlineVideoSnapshot { playing: true, loading: true, volume: saved_vol, ..Default::default() };
        if let Some(PageSays::State { playing, loading, muted, volume, position_ms, duration_ms, width, height }) = app.viewing.page {
            snap = InlineVideoSnapshot { playing, loading, muted, volume, position_ms, duration_ms, width, height, ..Default::default() };
            snap.progress = if duration_ms > 0 { (position_ms as f32 / duration_ms as f32).clamp(0., 1.) } else { 0. };
        }
        return (true, snap);
    }
    let snap = app.inline_video.snapshot();
    if url.is_some() && snap.active_url.as_deref() == url {
        (false, snap)
    } else {
        (false, InlineVideoSnapshot { muted: snap.muted, volume: snap.volume, loading: true, ..Default::default() })
    }
}

/// The size of a video of `width` by `height` in the window, as large as it goes.
fn fitted((width, height): (u32, u32), (vp_w, vp_h): (f32, f32), whole_screen: bool) -> (f32, f32) {
    let (max_w, max_h) = if whole_screen { (vp_w, vp_h) } else { ((vp_w - side_room(vp_w)).max(280.), (vp_h - TOP - BOTTOM).max(160.)) };
    let ratio = (width.max(1) as f32 / height.max(1) as f32).clamp(0.35, 3.5);
    if ratio >= max_w / max_h { (max_w, max_w / ratio) } else { (max_h * ratio, max_h) }
}

/// Whether the controls leave the video alone on the whole screen.
pub(super) fn alone(app: &RooftopApp) -> bool {
    let (page, snap) = state(app);
    page || (snap.playing && app.viewing.stirred.is_none_or(|at| at.elapsed() >= super::REST))
}

pub(super) fn stage(app: &RooftopApp, w: Words, cx: &mut Context<RooftopApp>) -> AnyElement {
    let (page, snap) = state(app);
    let Some(file) = app.viewing.file() else { return div().into_any_element() };
    let picture = snap.frame.clone().or_else(|| app.video_poster_image_for_url(&file.url));
    let known = [(snap.width, snap.height), (file.width, file.height)].into_iter().find(|&(w, h)| w > 0 && h > 0);
    let size = known
        .or_else(|| picture.as_ref().map(|im| (u32::from(im.size(0).width), u32::from(im.size(0).height))))
        .unwrap_or((16, 9));
    let (vp_w, vp_h) = app.viewing.window;
    let (stage_w, stage_h) = fitted(size, (vp_w, vp_h), app.video_viewer_os_fullscreen);
    let whole = app.video_viewer_os_fullscreen;
    let top = if whole { (vp_h - stage_h) * 0.5 } else { TOP + (vp_h - TOP - BOTTOM - stage_h) * 0.5 };
    let round = px(if whole { 0. } else { 10. });
    let nothing_yet = picture.is_none() || page;
    gestures::keep_open(div().id("viewer-video"), cx)
        .absolute()
        .left(px(((vp_w - stage_w) * 0.5).round()))
        .top(px(top.round()))
        .w(px(stage_w.round()))
        .h(px(stage_h.round()))
        .rounded(round)
        .overflow_hidden()
        .bg(rgb(0x09090F)) // design-ok: the black of a video that has not started
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, window, cx| {
            cx.stop_propagation();
            if ev.click_count() == 2 {
                this.toggle_video_viewer_os_fullscreen(window, cx);
            }
            this.viewer_play_pause(cx);
        }))
        .when(nothing_yet, |el| el.child(div().text_size(fsz(13.)).text_color(soft_ink()).child(w.t("Chargement…", "Loading…"))))
        .when(page, |el| el.child(track_anchor_bounds(app.inline_video_embed_rect.clone())))
        .when(!page, |el| {
            el.when_some(picture, |el, im| el.child(img(im).absolute().inset_0().size_full().rounded(round).object_fit(ObjectFit::Contain)))
                .when(!snap.playing && !snap.loading, |el| {
                    el.child(
                        div().size(px(64.)).rounded_full().bg(bar_bg()).border_1().border_color(bar_line())
                            .flex().items_center().justify_center()
                            .child(icon("play", 24., ink())),
                    )
                })
        })
        .into_any_element()
}

/// Play, where it is, the sound, the whole screen.
pub(super) fn player(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Stateful<Div> {
    let (_, snap) = state(app);
    let clock = if snap.duration_ms > 0 {
        format!("{} / {}", format_video_clock(snap.position_ms), format_video_clock(snap.duration_ms))
    } else {
        format_video_clock(snap.position_ms)
    };
    let track = new_anchor_slot();
    let pressed = track.clone();
    let vol_track = new_anchor_slot();
    let vol_down = vol_track.clone();
    let vol_drag = vol_track.clone();
    let silent = snap.muted || snap.volume <= 0.001;
    let shown_vol = if silent { 0.0 } else { snap.volume.clamp(0.0, 1.0) };
    let whole = app.video_viewer_os_fullscreen;
    capsule("viewer-tool", cx)
        .w(px((app.viewing.window.0 - 48.).clamp(300., 740.)))
        .gap(px(10.))
        .child(
            sign("viewer-play", if snap.playing { "pause" } else { "play" }, if snap.playing { w.t("Pause", "Pause") } else { w.t("Lire la vidéo", "Play video") }, true, t)
                .on_click(cx.listener(|this, _, _, cx| {
                    cx.stop_propagation();
                    this.viewer_play_pause(cx);
                })),
        )
        .child(
            div()
                .id("viewer-track")
                .relative()
                .flex_1()
                .min_w_0()
                .h(px(24.))
                .flex()
                .items_center()
                .cursor_pointer()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        if let Some(b) = pressed.get().filter(|b| b.size.width > px(1.)) {
                            this.viewer_seek(((ev.position.x - b.origin.x) / b.size.width).clamp(0., 1.), cx);
                        }
                    }),
                )
                .child(div().w_full().h(px(4.)).rounded_full().bg(bar_line()).child(
                    div().relative().h_full().w(gpui::relative(snap.progress)).rounded_full().bg(t.c(t.accent_soft)).child(
                        div().absolute().right(px(-6.)).top(px(-4.)).size(px(12.)).rounded_full().bg(ink()),
                    ),
                ))
                .child(track_anchor_bounds(track)),
        )
        .child(div().flex_shrink_0().text_size(fsz(13.)).font_weight(FontWeight::SEMIBOLD).text_color(ink()).child(clock))
        .child(
            div()
                .flex_shrink_0()
                .flex()
                .items_center()
                .gap(px(6.))
                .child(
                    sign("viewer-mute", if silent { "volume-x" } else { "volume-2" }, if silent { w.t("Remettre le son", "Unmute sound") } else { w.t("Couper le son", "Mute sound") }, true, t)
                        .on_click(cx.listener(|this, _, _, cx| {
                            cx.stop_propagation();
                            this.viewer_mute(cx);
                        })),
                )
                .child(
                    div()
                        .id("viewer-volume")
                        .relative()
                        .w(px(72.))
                        .h(px(24.))
                        .px(px(5.))
                        .flex()
                        .items_center()
                        .cursor_pointer()
                        .role(gpui::Role::Slider)
                        .aria_label(w.t("Volume", "Volume"))
                        .tooltip(crate::ui::tooltip_pill(format!("{} · {} %", w.t("Volume", "Volume"), (shown_vol * 100.0).round() as u32), t))
                        .on_mouse_down(
                            MouseButton::Left,
                            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                cx.stop_propagation();
                                if let Some(b) = vol_down.get().filter(|b| b.size.width > px(1.)) {
                                    this.viewer_set_volume(((ev.position.x - b.origin.x) / b.size.width).clamp(0., 1.), cx);
                                }
                            }),
                        )
                        .on_mouse_move(cx.listener(move |this, ev: &gpui::MouseMoveEvent, _, cx| {
                            if ev.pressed_button == Some(MouseButton::Left)
                                && let Some(b) = vol_drag.get().filter(|b| b.size.width > px(1.))
                            {
                                cx.stop_propagation();
                                this.viewer_set_volume(((ev.position.x - b.origin.x) / b.size.width).clamp(0., 1.), cx);
                            }
                        }))
                        .child(div().w_full().h(px(4.)).rounded_full().bg(bar_line()).child(
                            div().relative().h_full().w(gpui::relative(shown_vol)).rounded_full().bg(t.c(t.accent_soft)).child(
                                div().absolute().right(px(-5.)).top(px(-3.)).size(px(10.)).rounded_full().bg(ink()),
                            ),
                        ))
                        .child(track_anchor_bounds(vol_track)),
                ),
        )
        .child(
            sign("viewer-whole", if whole { "minimize-2" } else { "maximize-2" }, if whole { w.t("Quitter le plein écran", "Exit fullscreen") } else { w.t("Plein écran", "Fullscreen") }, true, t)
                .on_click(cx.listener(|this, _, window, cx| {
                    cx.stop_propagation();
                    this.toggle_video_viewer_os_fullscreen(window, cx);
                })),
        )
}

#[cfg(test)]
mod tests {
    use super::fitted;

    #[test]
    fn a_video_stands_clear_of_the_bars_and_of_the_arrows() {
        for (vp, size) in [((1200., 750.), (1920, 1080)), ((1200., 750.), (720, 1280)), ((2560., 1440.), (320, 240)), ((1000., 520.), (3000, 500))] {
            let (w, h) = fitted(size, vp, false);
            assert!(w <= vp.0 - 176. + 0.01 && h <= vp.1 - 144. + 0.01, "{vp:?} {size:?}: {w} x {h}");
            assert!((w / h - (size.0 as f32 / size.1 as f32).clamp(0.35, 3.5)).abs() < 0.01);
        }
        assert_eq!(fitted((1280, 720), (1920., 1080.), true), (1920., 1080.), "the whole screen");
    }
}
