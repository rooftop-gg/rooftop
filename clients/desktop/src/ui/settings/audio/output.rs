//! What one hears: which speakers, a test, the volume of the voices.

use gpui::{Context, Div, FontWeight, div, prelude::*, px};
use std::sync::atomic::Ordering;

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{
        RooftopApp, menu::draggable_range_hits,
        pieces::settings::{card, card_title_icon, label, row_below, slider, slider_knob, soft_button},
    },
};

use super::{device_list, device_picker};

pub(super) fn output(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let system_default = w.t("Celui du système", "System default");
    let cur_out_label = if app.store.output_device.is_empty() {
        system_default.to_string()
    } else {
        app.store.output_device.clone()
    };
    let voices_pct = (app.store.voices_volume * 100.0).round() as i32;
    let voices_frac = app.store.voices_volume.clamp(0.0, 1.0);
    let voice_slider_hits = draggable_range_hits(
        "vs",
        40,
        0.0,
        1.0,
        |this, v| this.set_voices_volume(v),
        cx,
    );
    let out_dev_list = if app.out_dev_menu_open {
        Some(device_list("outdev", &app.store.output_device, &app.output_devices, false, system_default, t, cx))
    } else {
        None
    };

    card(t)
        .child(card_title_icon("headphones", w.t("Ce que tu entends", "What you hear"), t))
        .child(
            div()
                .px_4()
                .py(px(8.))
                .flex()
                .flex_col()
                .gap_2()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(label(w.t("Sortie", "Output"), t))
                        .child(
                            device_picker("out-dev-dropdown", cur_out_label, t).on_click(cx.listener(|this, _, _, cx| {
                                    this.out_dev_menu_open = !this.out_dev_menu_open;
                                    if this.out_dev_menu_open {
                                        this.refresh_audio_devices();
                                    }
                                    this.in_dev_menu_open = false;
                                    cx.notify();
                                })),
                        ),
                )
                .when_some(out_dev_list, |col, list| col.child(list))
                .child({
                    let active_out = app.audio_shared.active_output_name.lock().clone();
                    let out_err = app.audio_shared.output_error.lock().clone();
                    let out_fallback = app
                        .audio_shared
                        .output_fallback_active
                        .load(Ordering::Acquire);
                    let (status_text, status_color) = if out_err.is_some() && active_out.is_none() {
                        (
                            w.t(
                                "Sortie audio indisponible : choisis un autre appareil.",
                                "Audio output unavailable: pick another device.",
                            )
                            .to_string(),
                            t.c(t.red),
                        )
                    } else if out_fallback {
                        let fallback_name = active_out
                            .as_deref()
                            .unwrap_or(system_default);
                        (
                            format!(
                                "{} · {}",
                                w.t("Appareil choisi introuvable", "Selected device unavailable"),
                                format!("{} {fallback_name}", w.t("repli sur", "using"))
                            ),
                            t.c(t.amber),
                        )
                    } else if let Some(ref active) = active_out {
                        (
                            format!("{} : {active}", w.t("Actif", "Active")),
                            t.c(t.t3),
                        )
                    } else {
                        (
                            w.t(
                                "Vérifie que tu entends le bip dans ton casque.",
                                "Check that you hear the test sound in your headset.",
                            )
                            .to_string(),
                            t.c(t.t3),
                        )
                    };
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap_3()
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .overflow_hidden()
                                .text_xs()
                                .text_color(status_color)
                                .child(status_text),
                        )
                        .child(
                            soft_button("btn-test-output", t)
                                .gap(px(6.))
                                .text_xs()
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t1))
                                .cursor_pointer()
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.test_output_sound();
                                    cx.notify();
                                }))
                                .child(icon("volume-2", 13., t.c(t.t2)))
                                .child(w.t("Tester le son", "Test sound")),
                        )
                }),
        )
        .child(
            row_below(8., t)
                .child(label(w.t("Volume des voix", "Voice volume"), t))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_3()
                        .child(
                            slider(206., voices_frac, t)
                                .child(slider_knob((voices_frac - 0.03).clamp(0.0, 0.94)))
                                .child(voice_slider_hits),
                        )
                        .child(
                            div()
                                .w(px(42.))
                                .text_right()
                                .text_xs()
                                .text_color(t.c(t.t2))
                                .child(format!("{voices_pct} %")),
                        ),
                ),
        )
}
