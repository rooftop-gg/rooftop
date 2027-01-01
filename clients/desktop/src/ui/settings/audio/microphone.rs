//! The microphone: which one, a test, how it opens, the noise, and the settings few need.

use gpui::{Context, Div, FontWeight, Stateful, div, prelude::*, px, rgb};
use std::sync::atomic::Ordering;

use crate::{
    assets::icon,
    i18n::{Lang, Words},
    store::{InputMode, NoiseMode, PTT_RELEASE_MS_MAX},
    theme::ThemeTokens,
    ui::{
        HotkeyCapture, RooftopApp, menu::draggable_range_hits, motion,
        pieces::settings::{card, card_title_icon, hint, label, row_below, segment, segments, setting_text, slider, slider_knob, small, toggle_pill},
    },
};

use super::{device_list, device_picker};

pub(super) fn microphone(
    app: &RooftopApp,
    adv_open: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let is_voice_mode = app.store.input_mode == InputMode::Voice;

    card(t)
        .child(card_title_icon("mic", w.t("Micro", "Microphone"), t))
        .child(device(app, w, t, cx))
        .child(mic_test(app, w, t, cx))
        .child(input_mode(app, w, t, cx))
        .when(is_voice_mode, |card| card.child(sensitivity(app, w, t, cx)))
        .child(noise_reduction(app, w, t, cx))
        .child(advanced(app, adv_open, w, t, cx))
}

/// Which microphone.
fn device(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let system_default = w.t("Celui du système", "System default");
    let cur_in_label = if app.store.input_device.is_empty() {
        system_default.to_string()
    } else {
        app.store.input_device.clone()
    };
    let in_dev_list = if app.in_dev_menu_open {
        Some(device_list("indev", &app.store.input_device, &app.input_devices, true, system_default, t, cx))
    } else {
        None
    };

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
                .child(label(w.t("Appareil", "Device"), t))
                .child(
                    device_picker("in-dev-dropdown", cur_in_label, t).on_click(cx.listener(|this, _, _, cx| {
                            this.in_dev_menu_open = !this.in_dev_menu_open;
                            if this.in_dev_menu_open {
                                this.refresh_audio_devices();
                            }
                            this.out_dev_menu_open = false;
                            cx.notify();
                        })),
                ),
        )
        .when_some(in_dev_list, |col, list| col.child(list))
}

/// The level as one speaks, what happens to it, and hearing oneself (strictly opt-in outside a live call).
fn mic_test(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let mic_db = app.audio_shared.mic_db();
    let raw_db = app.audio_shared.raw_mic_db();
    let meter = ((mic_db + 70.0) / 70.0).clamp(0.0, 1.0);
    let raw_meter = ((raw_db + 70.0) / 70.0).clamp(0.0, 1.0);
    let hear_self = app.audio_shared.hear_self.load(Ordering::Relaxed);
    let transmitting = app.audio_shared.transmitting.load(Ordering::Relaxed);
    let noise_blocked = app.audio_shared.noise_blocked.load(Ordering::Relaxed);
    let in_live_call = app.active_voice_channel.is_some();
    let live_muted = in_live_call
        && (app.audio_shared.muted.load(Ordering::Relaxed)
            || app.audio_shared.deafened.load(Ordering::Relaxed));
    let testing = app.mic_test_active;
    let meter_live = (in_live_call && !live_muted) || testing;
    let is_unheard = meter_live && app.audio_shared.is_no_mic_heard();
    let is_voice_mode = app.store.input_mode == InputMode::Voice;

    div()
        .px_4()
        .py(px(10.))
        .border_t_1()
        .border_color(t.c(t.border_subtle))
        .flex()
        .flex_col()
        .gap_2()
        .child(
            div()
                .relative()
                .w_full()
                .h(px(8.))
                .rounded_full()
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.c(t.border_subtle))
                .overflow_hidden()
                .child(
                    div()
                        .absolute()
                        .left_0()
                        .top_0()
                        .bottom_0()
                        .w(gpui::relative(if meter_live { raw_meter } else { 0.0 }))
                        .rounded_full()
                        .bg(t.ca(t.accent, 0x33)),
                )
                .child(
                    div()
                        .id("settings-mic-meter-fill")
                        .relative()
                        .h_full()
                        .w(gpui::relative(if meter_live { meter } else { 0.0 }))
                        .rounded_full()
                        .bg(if transmitting && meter_live { t.c(t.green) } else { t.c(t.t3) })
                        .transitions(motion::tr_meter),
                ),
        )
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
                        .child(
                            div()
                                .text_xs()
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(if live_muted || is_unheard {
                                    t.c(t.amber)
                                } else if !meter_live {
                                    t.c(t.t3)
                                } else if transmitting {
                                    t.c(t.green)
                                } else if noise_blocked {
                                    t.c(t.accent)
                                } else {
                                    t.c(t.t3)
                                })
                                .child(if live_muted {
                                    w.t("Micro coupé dans le salon", "Mic muted in call")
                                } else if !meter_live {
                                    w.t("Micro inactif : clique sur Tester le micro.", "Mic off: click Start test to check your input.")
                                } else if is_unheard {
                                    w.mic_unheard()
                                } else if transmitting {
                                    w.t("On t'entend", "You can be heard")
                                } else if noise_blocked {
                                    w.t("Bruit filtré", "Noise filtered")
                                } else if !is_voice_mode {
                                    w.t("Maintiens ta touche pour parler", "Hold your key to speak")
                                } else {
                                    w.t("Parle pour tester ton micro", "Speak to test your mic")
                                }),
                        )
                        .when(live_muted, |row| {
                            row.child(
                                div()
                                    .id("btn-settings-unmute")
                                    .px_2()
                                    .py(px(2.))
                                    .rounded(px(6.))
                                    .bg(t.ca(t.amber, 0x22))
                                    .border_1()
                                    .border_color(t.ca(t.amber, 0x66))
                                    .hover(|s| s.bg(t.ca(t.amber, 0x33)))
                                    .text_size(crate::theme::fsz(11.))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(t.c(t.amber))
                                    .cursor_pointer()
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.toggle_mute();
                                        cx.notify();
                                    }))
                                    .child(w.t("Réactiver", "Unmute")),
                            )
                        }),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .when(!in_live_call, |acts| {
                            acts.child(
                                div()
                                    .id("btn-mic-test")
                                    .role(gpui::Role::Button)
                                    .aria_label(if testing {
                                    w.t("Arrêter le test", "Stop test")
                                } else {
                                    w.t("Tester le micro", "Start test")
                                })
                                    .h(px(30.))
                                    .px_3()
                                    .rounded(px(8.))
                                    .bg(if testing { t.c(t.accent) } else { t.c(t.s2) })
                                    .border_1()
                                    .border_color(if testing { t.c(t.accent) } else { t.c(t.border) })
                                    .hover(|s| s.border_color(t.c(t.s4)))
                                    .flex()
                                    .items_center()
                                    .text_xs()
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(if testing { rgb(0xFFFFFF) } else { t.c(t.t1) })
                                    .cursor_pointer()
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        if this.mic_test_active {
                                            this.stop_mic_test();
                                        } else {
                                            this.start_mic_test();
                                        }
                                        cx.notify();
                                    }))
                                    .child(if testing {
                                        w.t("Arrêter le test", "Stop test")
                                    } else {
                                        w.t("Tester le micro", "Start test")
                                    }),
                            )
                        })
                        .child(
                            div()
                                .id("btn-hear-self")
                                .role(gpui::Role::Button)
                                .aria_label(if hear_self {
                                w.t("Arrêter", "Stop")
                            } else {
                                w.t("M'écouter", "Hear myself")
                            })
                                .h(px(30.))
                                .px_3()
                                .rounded(px(8.))
                                .bg(if hear_self { t.c(t.accent) } else { t.c(t.s2) })
                                .border_1()
                                .border_color(if hear_self { t.c(t.accent) } else { t.c(t.border) })
                                .hover(|s| s.border_color(t.c(t.s4)))
                                .flex()
                                .items_center()
                                .text_xs()
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(if hear_self { rgb(0xFFFFFF) } else { t.c(t.t1) })
                                .cursor_pointer()
                                .on_click(cx.listener(|this, _, _, cx| {
                                    let next = !this.audio_shared.hear_self.load(Ordering::Relaxed);
                                    if next && this.active_voice_channel.is_none() {
                                        this.start_mic_test();
                                    }
                                    this.audio_shared.hear_self.store(next, Ordering::Relaxed);
                                    if next {
                                        this.audio_shared.wake_output();
                                    }
                                    cx.notify();
                                }))
                                .child(if hear_self {
                                    w.t("Arrêter", "Stop")
                                } else {
                                    w.t("M'écouter", "Hear myself")
                                }),
                        ),
                ),
        )
}

/// Always open, or while a key is held: which key, and how long it stays open after.
fn input_mode(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let ptt_release_ms = app
        .store
        .ptt_release_ms
        .min(PTT_RELEASE_MS_MAX);
    let ptt_release_frac =
        (ptt_release_ms as f32 / PTT_RELEASE_MS_MAX as f32).clamp(0.0, 1.0);
    let ptt_release_hits = draggable_range_hits(
        "pr",
        40,
        0.0,
        PTT_RELEASE_MS_MAX as f32,
        |this, v| {
            let stepped = ((v / 50.0).round() * 50.0) as u32;
            this.set_ptt_release_ms(stepped);
        },
        cx,
    );
    let seg_ptt = seg_mode("mode-ptt", InputMode::Ptt, w.t("Une touche", "Push to talk"), app, t, cx);
    let seg_voice = seg_mode("mode-voice", InputMode::Voice, w.t("Voix libre", "Open mic"), app, t, cx);

    div()
        .px_4()
        .py(px(10.))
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
                .child(label(w.t("Mode d'entrée", "Input mode"), t))
                .child(
                    segments(260., 9., t)
                        .child(seg_voice)
                        .child(seg_ptt),
                ),
        )
        .when(app.store.input_mode == InputMode::Ptt, |col| {
            col.child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(hint(w.t("Touche choisie", "Key binding"), t))
                    .child(
                        div()
                            .id("ptt-bind-key")
                            .px_3()
                            .py_1()
                            .rounded(px(7.))
                            .bg(if app.hotkey_capture == Some(HotkeyCapture::Ptt) { t.c(t.amber) } else { t.c(t.s2) })
                            .border_1()
                            .border_color(t.c(t.border))
                            .text_xs()
                            .text_color(if app.hotkey_capture == Some(HotkeyCapture::Ptt) { rgb(0x0A0A0C) } else { t.c(t.t1) })
                            .cursor_pointer()
                            .on_click(cx.listener(|this, _, window, cx| {
                                let next = if this.hotkey_capture == Some(HotkeyCapture::Ptt) {
                                    None
                                } else {
                                    Some(HotkeyCapture::Ptt)
                                };
                                this.set_hotkey_capture(next);
                                if next.is_some() {
                                    window.focus(&this.root_focus, cx);
                                }
                                cx.notify();
                            }))
                            .child(if app.hotkey_capture == Some(HotkeyCapture::Ptt) {
                                w.t("Appuie sur une touche…", "Press a key…").to_string()
                            } else {
                                let k = app.ptt_key_name();
                                let label = crate::ptt::format_hotkey_label(&k, app.store.lang == Lang::En);
                                format!("{label} · {}", w.t("Changer", "Change"))
                            }),
                    ),
            )
            .child(
                div()
                    .pt_1()
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .child(small(w.t("Délai de relâchement PTT (ms)", "PTT release delay (ms)"), t))
                            .child(value(format!("{ptt_release_ms} ms"), t)),
                    )
                    .child(
                        div()
                            .relative()
                            .w_full()
                            .h(px(16.))
                            .flex()
                            .items_center()
                            .child(
                                div()
                                    .relative()
                                    .w_full()
                                    .h(px(6.))
                                    .rounded_full()
                                    .bg(t.c(t.s2))
                                    .border_1()
                                    .border_color(t.c(t.border_subtle))
                                    .overflow_hidden()
                                    .child(
                                        div()
                                            .h_full()
                                            .w(gpui::relative(ptt_release_frac))
                                            .rounded_full()
                                            .bg(t.c(t.accent)),
                                    ),
                            )
                            .child(
                                div()
                                    .absolute()
                                    .left(gpui::relative(ptt_release_frac))
                                    .w(px(3.))
                                    .h(px(16.))
                                    .rounded_full()
                                    .bg(t.c(t.t1)),
                            )
                            .child(ptt_release_hits),
                    ),
            )
        })
}

/// From which level the voice goes through, found alone or set by hand.
fn sensitivity(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let mic_db = app.audio_shared.mic_db();
    let gate_meter = ((mic_db + 70.0) / 50.0).clamp(0.0, 1.0);
    let gate_frac = ((app.store.mic_gate_db + 70.0) / 50.0).clamp(0.04, 0.96);
    let transmitting = app.audio_shared.transmitting.load(Ordering::Relaxed);
    let live_muted = app.active_voice_channel.is_some()
        && (app.audio_shared.muted.load(Ordering::Relaxed)
            || app.audio_shared.deafened.load(Ordering::Relaxed));
    let auto_sens = app.store.auto_sensitivity;
    let gate_db_int = app.store.mic_gate_db.round() as i32;
    let gate_hits = draggable_range_hits(
        "gt",
        40,
        -70.0,
        -20.0,
        |this, db| this.set_mic_gate(db),
        cx,
    );

    div()
        .px_4()
        .py(px(10.))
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
                .gap_3()
                .child(setting_text(
                    w.t("Sensibilité automatique", "Automatic sensitivity"),
                    w.t(
                        "Détecte ta voix automatiquement, sans seuil à régler.",
                        "Detects your voice automatically without threshold tuning.",
                    ),
                    13.5,
                    t,
                ))
                .child(toggle_pill("aud-auto-sens", auto_sens, t).on_click(cx.listener(|this, _, _, cx| {
                    this.set_auto_sensitivity(!this.store.auto_sensitivity);
                    cx.notify();
                }))),
        )
        .when(!auto_sens, |col| {
            col.child(
                div()
                    .pt_1()
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .child(small(w.t("Seuil manuel", "Manual threshold"), t))
                            .child(value(format!("{gate_db_int} dB"), t)),
                    )
                    .child(
                        div()
                            .relative()
                            .w_full()
                            .h(px(16.))
                            .flex()
                            .items_center()
                            .child(
                                div()
                                    .relative()
                                    .w_full()
                                    .h(px(6.))
                                    .rounded_full()
                                    .bg(t.c(t.s2))
                                    .border_1()
                                    .border_color(t.c(t.border_subtle))
                                    .overflow_hidden()
                                    .child(
                                        div()
                                            .h_full()
                                            .w(gpui::relative(if live_muted { 0.0 } else { gate_meter }))
                                            .rounded_full()
                                            .bg(if transmitting && !live_muted { t.c(t.green) } else { t.c(t.t3) }),
                                    ),
                            )
                            .child(
                                div()
                                    .absolute()
                                    .left(gpui::relative(gate_frac))
                                    .w(px(3.))
                                    .h(px(16.))
                                    .rounded_full()
                                    .bg(t.c(t.t1)),
                            )
                            .child(gate_hits),
                    ),
            )
        })
}

fn noise_reduction(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    row_below(10., t)
        .gap_3()
        .child(setting_text(
            w.t("Réduction du bruit", "Noise reduction"),
            match app.store.noise_mode {
                NoiseMode::Ai => w.t("Supprime clavier, ventilateur et bruits de fond.", "Removes keyboards, fans, and background noise."),
                NoiseMode::Browser => w.t("Filtrage léger, faible consommation.", "Light filtering, low CPU usage."),
                NoiseMode::Off => w.t("Son brut pour Soundpad, musique ou micro studio.", "Raw audio for Soundpad, music, or studio mics."),
            },
            13.5,
            t,
        ))
        .child(
            segments(260., 9., t).flex_shrink_0()
                .child(noise_chip("ns-ai", NoiseMode::Ai, w.t("IA", "AI"), app, t, cx))
                .child(noise_chip("ns-std", NoiseMode::Browser, "Standard", app, t, cx))
                .child(noise_chip("ns-off", NoiseMode::Off, w.t("Aucune", "None"), app, t, cx)),
        )
}

/// Closed at first: the volume of the microphone, its echo, its automatic level.
fn advanced(app: &RooftopApp, adv_open: bool, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let gain_pct = app.store.mic_gain_pct.clamp(50, 200);
    let gain_frac = ((gain_pct as f32 - 50.0) / 150.0).clamp(0.0, 1.0);
    let gain_slider_hits = draggable_range_hits(
        "mg",
        30,
        50.0,
        200.0,
        |this, pct| this.set_mic_gain_pct(pct.round() as u32),
        cx,
    );

    div()
        .border_t_1()
        .border_color(t.c(t.border_subtle))
        .flex()
        .flex_col()
        .child(
            div()
                .id("aud-adv-toggle")
                .px_4()
                .py(px(9.))
                .when(!adv_open, |d| d.rounded_b(px(13.)))
                .hover(|s| s.bg(t.c(t.s2)))
                .flex()
                .items_center()
                .justify_between()
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.audio_advanced_open = !this.audio_advanced_open;
                    cx.notify();
                }))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(div().text_xs().font_weight(FontWeight::MEDIUM).text_color(t.c(t.t2)).child(w.t("Réglages avancés", "Advanced settings")))
                        .child(hint(w.t("Volume micro, écho, niveau auto", "Mic volume, echo, auto level"), t)),
                )
                .child(icon(
                    if adv_open { "chevron-down" } else { "chevron-right" },
                    13.,
                    t.c(t.t3),
                )),
        )
        .when(adv_open, |col| {
            col.child(
                div()
                    .px_4()
                    .pb(px(12.))
                    .pt(px(4.))
                    .flex()
                    .flex_col()
                    .gap_3()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .child(div().text_size(crate::theme::fsz(13.)).text_color(t.c(t.t1)).child(w.t("Volume du micro", "Mic volume")))
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap_3()
                                    .child(
                                        slider(180., gain_frac, t)
                                            .child(
                                                slider_knob((gain_frac - 0.03).clamp(0.0, 0.94))
                                                    .border_1()
                                                    .border_color(t.c(t.accent)),
                                            )
                                            .child(gain_slider_hits),
                                    )
                                    .child(
                                        div()
                                            .w(px(46.))
                                            .text_right()
                                            .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                                            .text_xs()
                                            .text_color(t.c(t.t2))
                                            .child(format!("{gain_pct} %")),
                                    ),
                            ),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_3()
                            .child(setting_text(
                                w.t("Annulation d'écho", "Echo cancellation"),
                                w.t(
                                    "Empêche tes haut-parleurs de revenir dans le micro.",
                                    "Stops your speakers from feeding back into the mic.",
                                ),
                                13.,
                                t,
                            ))
                            .child(toggle_pill("aud-aec", app.store.echo_cancel, t).on_click(cx.listener(|this, _, _, cx| {
                                this.set_echo_cancel(!this.store.echo_cancel);
                                cx.notify();
                            }))),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_3()
                            .child(setting_text(
                                w.t("Volume automatique", "Automatic volume"),
                                w.t(
                                    "Équilibre automatiquement ta voix, micro faible ou fort.",
                                    "Automatically balances your voice for quiet or loud mics.",
                                ),
                                13.,
                                t,
                            ))
                            .child(toggle_pill("aud-agc", app.store.auto_gain, t).on_click(cx.listener(|this, _, _, cx| {
                                this.set_auto_gain(!this.store.auto_gain);
                                cx.notify();
                            }))),
                    ),
            )
        })
}

fn seg_mode(
    id: &'static str,
    mode: InputMode,
    label: &'static str,
    app: &RooftopApp,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let on = app.store.input_mode == mode;
    segment(id, on, t)
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            this.set_input_mode(mode);
            cx.notify();
        }))
        .child(label)
}

fn noise_chip(
    id: &'static str,
    mode: NoiseMode,
    label: &'static str,
    app: &RooftopApp,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    segment(id, app.store.noise_mode == mode, t)
        .px_2()
        .transitions(motion::tr_btn)
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            this.set_noise_mode(mode);
            cx.notify();
        }))
        .child(label)
}

/// What a slider says, written beside its name.
fn value(text: String, t: ThemeTokens) -> Div {
    div()
        .px(px(6.))
        .py(px(1.))
        .rounded(px(5.))
        .bg(t.c(t.s0))
        .border_1()
        .border_color(t.c(t.border))
        .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
        .text_size(crate::theme::fsz(10.5))
        .text_color(t.c(t.t3))
        .child(text)
}
