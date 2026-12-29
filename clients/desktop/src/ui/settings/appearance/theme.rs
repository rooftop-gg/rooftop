//! How the app looks: its theme, its ambiance, the size of the text.

use gpui::{Context, Div, FontWeight, SharedString, div, prelude::*, px, rgb, rgba};

use crate::{
    assets::icon,
    i18n::Words,
    store::{FONT_SIZE_DEFAULT, FONT_SIZE_OPTIONS},
    theme::{ThemeChoice, ThemeTokens},
    ui::{
        RooftopApp, menu::track_anchor_bounds, motion,
        pieces::settings::{card, card_title_icon, label},
    },
};

fn themes(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let mut swatches = div().flex().flex_wrap().gap(px(8.));
    for choice in ThemeChoice::ALL {
        let active = app.store.theme == choice;
        let (bg_h, acc_h) = choice.swatch();
        let split = if choice == ThemeChoice::System { 0.50 } else { 0.56 };
        swatches = swatches.child(
            div()
                .id(SharedString::from(format!("theme-{choice:?}")))
                .min_h(px(34.))
                .py(px(5.))
                .pl(px(8.))
                .pr(px(12.))
                .rounded_full()
                .bg(if active {
                    if t.is_light { t.c(t.s1) } else { t.c(t.s4) }
                } else if t.is_light {
                    t.c(t.s1)
                } else {
                    t.c(t.s3)
                })
                .border_1()
                .border_color(if active { t.c(t.accent) } else { t.c(t.border) })
                .when(!active, |el| {
                    el.hover(|s| s.bg(if t.is_light { t.c(t.s2) } else { t.c(t.s4) }).border_color(t.c(t.s4)))
                })
                .transitions(motion::tr_btn)
                .flex()
                .items_center()
                .gap(px(8.))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    let wire = RooftopApp::theme_choice_wire(choice);
                    this.store.theme = choice;
                    this.store.save();
                    this.sync_account_prefs(crate::account::AccountPrefs {
                        theme: Some(wire.to_string()),
                        ..Default::default()
                    });
                    this.send_telemetry("feat_theme", wire.to_string());
                    cx.notify();
                }))
                .child(
                    div()
                        .flex_shrink_0()
                        .w(px(18.))
                        .h(px(18.))
                        .rounded_full()
                        .bg(gpui::linear_gradient(
                            135.,
                            gpui::linear_color_stop(rgb(bg_h), split - 0.01),
                            gpui::linear_color_stop(rgb(acc_h), split + 0.01),
                        ))
                        .border_1()
                        .border_color(t.ca(t.t1, 0x42)),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(13.))
                        .font_weight(if active { FontWeight::SEMIBOLD } else { FontWeight::NORMAL })
                        .text_color(t.c(t.t1))
                        .child(w.theme_name(choice)),
                ),
        );
    }
    swatches
}

pub(super) fn theme(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let swatches = themes(app, w, t, cx);
    card(t)
        .child(card_title_icon("palette", w.t("Apparence", "Appearance"), t))
        .child(
            div()
                .px_5()
                .pt_4()
                .pb_4()
                .flex()
                .flex_col()
                .gap_3()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(icon("palette", 14., t.c(t.t2)))
                        .child(label(w.t("Thème", "Theme"), t)),
                )
                .child(swatches),
        )
        .child(
            div()
                .px_4()
                .py_3()
                .border_t_1()
                .border_color(t.c(t.border_subtle))
                .flex()
                .flex_col()
                .gap_2()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(icon("palette", 14., t.c(t.accent_soft)))
                        .child(label(w.t("Ambiances", "Ambiances"), t)),
                )
                .child(crate::ui::ambiance::render_ambiance_controls(app, w, t, cx)),
        )
        .child(font_size(app, w, t, cx))
}

fn font_size(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let cur_fs = if app.store.font_size == 0 {
        crate::store::FONT_SIZE_DEFAULT
    } else {
        app.store.font_size
    }
    .clamp(12, 20);
    let fs_label = match cur_fs {
        12 => w.t("Compact", "Compact"),
        14 => w.t("Standard", "Standard"),
        16 => w.t("Confort", "Comfort"),
        18 => w.t("Grand", "Large"),
        _ => w.t("Très grand", "Extra large"),
    };
    let mut steps_bar = div()
        .relative()
        .flex_1()
        .flex()
        .gap_1()
        .p(px(3.))
        .rounded(px(10.))
        .bg(t.c(t.s0))
        .border_1()
        .border_color(t.c(t.border))
        .child(track_anchor_bounds(app.settings_font_bar_rect.clone()));
    for &sz in FONT_SIZE_OPTIONS {
        let active = sz == cur_fs;
        steps_bar = steps_bar.child(
            div()
                .id(SharedString::from(format!("set-fs-{sz}")))
                .flex_1()
                .min_h(px(28.))
                .py(px(4.))
                .rounded(px(7.))
                .bg(if active { t.c(t.accent) } else { rgba(0) })
                .when(!active, |el| el.hover(|s| s.bg(t.c(t.s2))))
                .flex()
                .items_center()
                .justify_center()
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(if active { rgb(0xFFFFFF) } else { t.c(t.t2) })
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.set_font_size_anchored(sz, window, cx);
                }))
                .child(format!("{sz}")),
        );
    }
    div()
        .px_4()
        .py_3()
        .border_t_1()
        .border_color(t.c(t.border_subtle))
        .flex()
        .flex_col()
        .gap_2()
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(icon("sliders", 14., t.c(t.t2)))
                        .child(label(w.t("Taille de la police", "Font size"), t)),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(
                            div()
                                .px(px(9.))
                                .py(px(2.))
                                .rounded_full()
                                .bg(t.ca(t.accent, 0x26))
                                .border_1()
                                .border_color(t.ca(t.accent, 0x66))
                                .text_size(crate::theme::fsz(11.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(format!("{cur_fs} px · {fs_label}")),
                        )
                        .when(cur_fs != FONT_SIZE_DEFAULT, |row| {
                            row.child(
                                div()
                                    .id("set-fs-reset")
                                    .role(gpui::Role::Button)
                                    .aria_label(w.t("Réinitialiser", "Reset"))
                                    .px(px(8.))
                                    .py(px(3.))
                                    .rounded(px(7.))
                                    .bg(t.c(t.s2))
                                    .border_1()
                                    .border_color(t.c(t.border))
                                    .hover(|s| s.bg(t.c(t.s3)))
                                    .text_size(crate::theme::fsz(11.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t2))
                                    .cursor_pointer()
                                    .on_click(cx.listener(|this, _, window, cx| {
                                        this.set_font_size_anchored(FONT_SIZE_DEFAULT, window, cx);
                                    }))
                                    .child(w.t("Réinitialiser", "Reset")),
                            )
                        }),
                ),
        )
        .child(
            div()
                .px_3()
                .py(px(10.))
                .rounded(px(10.))
                .bg(t.c(t.s0))
                .border_1()
                .border_color(t.c(t.border))
                .flex()
                .items_start()
                .gap(px(10.))
                .child(
                    div()
                        .flex_shrink_0()
                        .w(px(30.))
                        .h(px(30.))
                        .rounded_full()
                        .bg(t.ca(t.accent, 0x38))
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_size(crate::theme::fsz(12.5))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child("A"),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(2.))
                        .child(
                            div()
                                .flex()
                                .items_baseline()
                                .gap(px(6.))
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(12.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.t1))
                                        .child("Alex"),
                                )
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(11.))
                                        .text_color(t.c(t.t3))
                                        .child("18:42"),
                                ),
                        )
                        .child(
                            div()
                                .flex()
                                .flex_wrap()
                                .items_center()
                                .gap_x(px(4.))
                                .child(
                                    div()
                                        .text_size(px(cur_fs as f32))
                                        .line_height(px(cur_fs as f32 * 1.43))
                                        .text_color(t.c(t.t1))
                                        .child(w.t(
                                            "On lance un raid dans 5 min",
                                            "Starting a raid in 5 min",
                                        )),
                                )
                                .child(
                                    div()
                                        .px(px(5.))
                                        .rounded(px(5.))
                                        .bg(t.ca(t.accent, 0x2E))
                                        .text_size(px(cur_fs as f32))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.accent_soft))
                                        .child("@Sam"),
                                ),
                        ),
                ),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(10.))
                .child(
                    div()
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t3))
                        .child("Aa"),
                )
                .child(steps_bar)
                .child(
                    div()
                        .text_size(crate::theme::fsz(18.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t3))
                        .child("Aa"),
                ),
        )
}
