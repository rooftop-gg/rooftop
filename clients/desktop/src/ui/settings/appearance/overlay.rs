//! The overlay in a game: where it stands, what it shows, how to call it.

use gpui::{Context, Div, FontWeight, SharedString, Stateful, div, prelude::*, px, rgb, rgba};

use crate::{
    assets::icon,
    i18n::Words,
    ptt::VoiceToggleAction,
    store::{OverlayCorner, OverlayMode, OverlaySize},
    theme::ThemeTokens,
    ui::{
        HotkeyCapture, RooftopApp, motion, settings::keys::{KeyState, key_button},
        pieces::settings::{hint, slider, small, toggle_pill},
    },
};
use crate::ui::pieces::button::icon_button;

pub(super) fn overlay(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let ov_on = app.store.overlay.enabled;
    div()
        .pt_2()
        .flex()
        .flex_col()
        .gap_4()
        .child(
            div()
                .px_5()
                .py_4()
                .rounded(px(16.))
                .bg(t.shell_header_bg(t.s1))
                .border_1()
                .border_color(t.c(t.border))
                .flex()
                .items_center()
                .justify_between()
                .gap_4()
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .items_center()
                        .gap(px(12.))
                        .child(
                            div()
                                .w(px(32.))
                                .h(px(32.))
                                .rounded(px(9.))
                                .bg(t.c(t.s2))
                                .border_1()
                                .border_color(t.hairline())
                                .flex_shrink_0()
                                .flex()
                                .items_center()
                                .justify_center()
                                .child(icon("gamepad-2", 15., t.c(t.t2))),
                        )
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .flex_col()
                                .gap(px(3.))
                                .child(div().text_size(crate::theme::fsz(14.)).font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t1)).child(w.t("Overlay en jeu", "In-game overlay")))
                                .child(hint(
                                    w.t(
                                        "Vois qui parle par-dessus tes jeux, sans jamais gêner.",
                                        "See who is talking over your games, without getting in the way.",
                                    ),
                                    t,
                                )),
                        ),
                )
                .child(toggle_pill("ov-enable", ov_on, t).on_click(cx.listener(|this, _, _, cx| {
                    this.store.overlay.enabled = !this.store.overlay.enabled;
                    changed(this, cx);
                }))),
        )
        .child(options(app, w, t, cx))
}

fn options(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let ov_on = app.store.overlay.enabled;
    let (size, mode) = (app.store.overlay.size, app.store.overlay.mode);
    div()
        .p_5()
        .rounded(px(16.))
        .bg(t.shell_header_bg(t.s1))
        .border_1()
        .border_color(t.c(t.border))
        .opacity(if ov_on { 1.0 } else { 0.45 })
        .flex()
        .flex_col()
        .gap_4()
        .child(corner(app, w, t, cx))
        .child(offsets(app, w, t, cx))
        .child(
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    div()
                        .flex()
                        .gap_1()
                        .child(chip("ovs-c", size == OverlaySize::Compact, "Compact", |this| this.store.overlay.size = OverlaySize::Compact, t, cx))
                        .child(chip("ovs-n", size == OverlaySize::Normal, "Normal", |this| this.store.overlay.size = OverlaySize::Normal, t, cx))
                        .child(chip("ovs-l", size == OverlaySize::Large, w.t("Grand", "Large"), |this| this.store.overlay.size = OverlaySize::Large, t, cx)),
                )
                .child(
                    div()
                        .flex()
                        .gap_1()
                        .child(chip("ovm-all", mode == OverlayMode::All, w.t("Tous", "All"), |this| this.store.overlay.mode = OverlayMode::All, t, cx))
                        .child(chip("ovm-spk", mode == OverlayMode::Speaking, w.t("Qui parle", "Speaking"), |this| this.store.overlay.mode = OverlayMode::Speaking, t, cx)),
                ),
        )
        .when(cx.displays().len() > 1, |col| displays(app, col, w, t, cx))
        .child(opacity(app, w, t, cx))
        .child(shortcut(app, w, t, cx))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_3()
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(1.))
                        .child(small(w.t("Notifications de chat en jeu", "In-game chat notifications"), t))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(11.))
                                .text_color(t.c(t.t3))
                                .child(w.t(
                                    "Affiche brièvement les mentions et MP (masqué en mode Streamer).",
                                    "Briefly show mentions & DMs (hidden in Streamer Mode).",
                                )),
                        ),
                )
                .child(
                    toggle_pill(
                        "ov-notifs-tog",
                        app.store.overlay_show_notifs,
                        t,
                    )
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.store.overlay_show_notifs =
                            !this.store.overlay_show_notifs;
                        changed(this, cx);
                    })),
                ),
        )
        .child(
            div()
                .id("ov-live-preview")
                .role(gpui::Role::Button)
                .aria_label(if app.overlay_preview {
                w.t("Masquer l'aperçu", "Hide preview")
            } else {
                w.t("Tester l'overlay", "Test overlay")
            })
                .self_start()
                .px_3()
                .py_1()
                .rounded(px(8.))
                .bg(if app.overlay_preview { t.c(t.red) } else { t.c(t.s2) })
                .border_1()
                .border_color(t.c(t.border))
                .text_xs()
                .font_weight(FontWeight::MEDIUM)
                .text_color(if app.overlay_preview { rgb(0xFFFFFF) } else { t.c(t.t1) })
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.overlay_preview = !this.overlay_preview;
                    this.sync_overlay(cx);
                    cx.notify();
                }))
                .child(if app.overlay_preview {
                    w.t("Masquer l'aperçu", "Hide preview")
                } else {
                    w.t("Tester l'overlay", "Test overlay")
                }),
        )
}

/// The screen in small: the corner where the overlay stands.
fn corner(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let c = app.store.overlay.corner;
    let ox = app.store.overlay.offset_x.clamp(0, 400);
    let oy = app.store.overlay.offset_y.clamp(0, 400);
    let pad_x = 10.0 + (ox as f32 / 400.0) * 68.0;
    let pad_y = 8.0 + (oy as f32 / 400.0) * 44.0;
    let is_right = matches!(c, OverlayCorner::TopRight | OverlayCorner::BottomRight);
    let is_bottom = matches!(c, OverlayCorner::BottomLeft | OverlayCorner::BottomRight);

    let zone = |id: &'static str, corner: OverlayCorner, lbl: &'static str| {
        let active = c == corner;
        let is_top_zone = matches!(corner, OverlayCorner::TopLeft | OverlayCorner::TopRight);
        div()
            .id(id)
            .role(gpui::Role::Button)
            .aria_label(lbl)
            .flex_1()
            .h_full()
            .rounded(px(6.))
            .bg(if active { t.ca(t.accent, 0x1E) } else { rgba(0) })
            .hover(|s| s.bg(t.ca(t.accent, 0x14)))
            .flex()
            .when(is_top_zone, |d| d.items_end().pb(px(10.)))
            .when(!is_top_zone, |d| d.items_start().pt(px(10.)))
            .justify_center()
            .text_size(crate::theme::fsz(10.))
            .font_weight(if active { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
            .text_color(if active { t.c(t.t2) } else { t.c(t.t3) })
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                this.store.overlay.corner = corner;
                changed(this, cx);
            }))
            .child(lbl)
    };

    let mut preview_pill = div()
        .id("ov-preview-pill")
        .role(gpui::Role::Status)
        .aria_label("Overlay preview")
        .absolute()
        .w(px(74.))
        .p(px(4.))
        .rounded(px(6.))
        .bg(t.ca(t.green, 0x38))
        .border_1()
        .border_color(t.c(t.green))
        .flex()
        .flex_col()
        .gap(px(3.))
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(4.))
                .child(div().w(px(6.)).h(px(6.)).rounded_full().bg(t.c(t.green)))
                .child(div().flex_1().h(px(4.)).rounded_full().bg(rgb(0xFFFFFF))),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(4.))
                .child(div().w(px(6.)).h(px(6.)).rounded_full().bg(t.c(t.t3)))
                .child(div().w(px(36.)).h(px(3.5)).rounded_full().bg(t.ca(t.t1, 0x88))),
        );
    preview_pill = if is_right {
        preview_pill.right(px(pad_x))
    } else {
        preview_pill.left(px(pad_x))
    };
    preview_pill = if is_bottom {
        preview_pill.bottom(px(pad_y))
    } else {
        preview_pill.top(px(pad_y))
    };

    div()
        .flex()
        .flex_col()
        .items_center()
        .gap(px(6.))
        .child(
            div()
                .relative()
                .w(px(292.))
                .h(px(176.))
                .p(px(6.))
                .rounded(px(11.))
                .bg(t.track_well())
                .border_2()
                .border_color(t.hairline_strong())
                .flex()
                .flex_col()
                .gap(px(4.))
                .child(
                    div()
                        .flex_1()
                        .flex()
                        .gap(px(4.))
                        .child(zone("ov-tl", OverlayCorner::TopLeft, w.t("Haut gauche", "Top left")))
                        .child(zone("ov-tr", OverlayCorner::TopRight, w.t("Haut droite", "Top right"))),
                )
                .child(
                    div()
                        .flex_1()
                        .flex()
                        .gap(px(4.))
                        .child(zone("ov-bl", OverlayCorner::BottomLeft, w.t("Bas gauche", "Bottom left")))
                        .child(zone("ov-br", OverlayCorner::BottomRight, w.t("Bas droite", "Bottom right"))),
                )
                .child(preview_pill),
        )
        .child(div().w(px(64.)).h(px(4.)).rounded_full().bg(t.hairline_strong()))
}

/// Keeps what has just been changed, and shows it at once.
fn changed(this: &mut RooftopApp, cx: &mut Context<RooftopApp>) {
    this.store.save();
    this.sync_overlay(cx);
    cx.notify();
}

/// What catches the mouse over a slider: a click sets the step it falls on.
fn steps(
    id: &'static str,
    last: i32,
    set: fn(&mut RooftopApp, i32),
    cx: &mut Context<RooftopApp>,
) -> Div {
    div().absolute().inset_0().flex().children((0..=last).map(|step| {
        div()
            .id(SharedString::from(format!("{id}-{step}")))
            .flex_1()
            .h_full()
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                set(this, step);
                changed(this, cx);
            }))
    }))
}

/// How far from the corner.
fn offsets(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let ox = app.store.overlay.offset_x.clamp(0, 400);
    let ox_frac = ox as f32 / 400.0;
    let ox_hits = steps("ovox", 20, |this, step| this.store.overlay.offset_x = step * 20, cx);
    let oy = app.store.overlay.offset_y.clamp(0, 400);
    let oy_frac = oy as f32 / 400.0;
    let oy_hits = steps("ovoy", 20, |this, step| this.store.overlay.offset_y = step * 20, cx);
    div()
        .flex()
        .flex_col()
        .gap(px(6.))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(small(w.t("Décalage horizontal (X)", "Horizontal offset (X)"), t))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(
                            slider(180., ox_frac, t)
                                .child(ox_hits),
                        )
                        .child(div().min_w(px(54.)).whitespace_nowrap().text_right().font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL)).text_size(crate::theme::fsz(11.)).text_color(t.c(t.t2)).child(format!("{ox} px"))),
                ),
        )
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(small(w.t("Décalage vertical (Y)", "Vertical offset (Y)"), t))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(
                            slider(180., oy_frac, t)
                                .child(oy_hits),
                        )
                        .child(div().min_w(px(54.)).whitespace_nowrap().text_right().font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL)).text_size(crate::theme::fsz(11.)).text_color(t.c(t.t2)).child(format!("{oy} px"))),
                ),
        )
}

fn opacity(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let op_pct = (app.store.overlay.opacity.clamp(0.15, 1.0) * 100.0).round() as i32;
    let op_frac = ((app.store.overlay.opacity - 0.15) / 0.85).clamp(0.0, 1.0);
    let op_hits = steps("ovop", 17, |this, step| this.store.overlay.opacity = 0.15 + (step as f32 / 17.0) * 0.85, cx);
    div()
        .flex()
        .items_center()
        .justify_between()
        .child(small(w.t("Opacité", "Opacity"), t))
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(
                    slider(180., op_frac, t)
                        .child(op_hits),
                )
                .child(div().min_w(px(48.)).whitespace_nowrap().text_right().text_xs().text_color(t.c(t.t2)).child(format!("{op_pct}%"))),
        )
}

/// The key that shows or hides it.
fn shortcut(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let stored = app.store.overlay_hotkey.as_deref().unwrap_or("");
    let state = KeyState::of(app, HotkeyCapture::Overlay, Some(VoiceToggleAction::ToggleOverlay), stored);
    div()
        .flex()
        .flex_col()
        .gap(px(6.))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_3()
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(1.))
                        .child(small(w.t("Raccourci afficher / masquer", "Show / hide shortcut"), t))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(11.))
                                .text_color(t.c(t.t3))
                                .child(w.t(
                                    "Affiche ou masque l'overlay en jeu d'une touche.",
                                    "Toggle the in-game overlay with one keypress.",
                                )),
                        ),
                )
                .child(
                    div()
                        .flex_shrink_0()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .child(key_button(
                            "ov-hotkey-btn",
                            HotkeyCapture::Overlay,
                            &state,
                            w.t("Définir", "Set key"),
                            w,
                            t,
                            cx,
                        ))
                        .when(state.can_clear(), |row| {
                            row.child(
                                icon_button("ov-hotkey-clear", 24., icon("x", 12., t.c(t.t2)), t.c(t.s3))
                                    .role(gpui::Role::Button)
                                    .aria_label(w.t("Effacer", "Clear"))
                                    .rounded(px(6.))
                                    .bg(t.c(t.s2))
                                    .border_1()
                                    .border_color(t.c(t.border))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.bind_voice_hotkey(
                                            VoiceToggleAction::ToggleOverlay,
                                            None,
                                        );
                                        cx.notify();
                                    })),
                            )
                        }),
                ),
        )
        .when_some(state.notice, |col, msg| {
            col.child(
                div()
                    .text_size(crate::theme::fsz(11.))
                    .text_color(t.c(t.amber))
                    .child(msg),
            )
        })
}

/// On which screen, when there are several.
fn displays(app: &RooftopApp, col: Div, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let disp_count = cx.displays().len();
    let active_disp = app.store.overlay.display_idx.min(disp_count.saturating_sub(1));
    let mut chips = div()
        .flex()
        .p(px(3.))
        .rounded(px(9.))
        .bg(t.c(t.s0))
        .border_1()
        .border_color(t.c(t.border));
    for idx in 0..disp_count {
        let selected = idx == active_disp;
        chips = chips.child(
            div()
                .id(SharedString::from(format!("ov-disp-{idx}")))
                .px(px(10.))
                .py(px(3.))
                .rounded(px(6.))
                .bg(if selected { t.c(t.chosen) } else { rgba(0) })
                .text_xs()
                .font_weight(if selected {
                    FontWeight::SEMIBOLD
                } else {
                    FontWeight::MEDIUM
                })
                .text_color(if selected { t.c(t.t1) } else { t.c(t.t2) })
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.store.overlay.display_idx = idx;
                    changed(this, cx);
                }))
                .child(format!("{} {}", w.t("Écran", "Display"), idx + 1)),
        );
    }
    col.child(
        div()
            .flex()
            .items_center()
            .justify_between()
            .child(small(w.t("Écran", "Display"), t))
            .child(chips),
    )
}

/// A size, or who shows: one among a few.
fn chip(
    id: &'static str,
    chosen: bool,
    label: &'static str,
    choose: impl Fn(&mut RooftopApp) + 'static,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    div()
        .id(id)
        .min_h(px(28.))
        .py(px(4.))
        .px_2()
        .rounded(px(7.))
        .bg(if chosen { t.c(t.chosen) } else { t.c(t.s2) })
        .border_1()
        .border_color(if chosen { t.c(t.accent) } else { t.c(t.border) })
        .flex()
        .items_center()
        .justify_center()
        .text_xs()
        .text_color(if chosen { t.c(t.t1) } else { t.c(t.t2) })
        .transitions(motion::tr_btn)
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            choose(this);
            changed(this, cx);
        }))
        .child(label)
}
