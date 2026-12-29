//! The menus of the call bar: the microphone and the headphones.

use gpui::{AnyElement, Context, prelude::*};

use crate::{
    i18n::Words,
    store::{InputMode, NoiseMode},
    theme::ThemeTokens,
    ui::{RooftopApp, SettingsTab},
};
use super::{
    pieces::{Card, RowSpec, menu_row, menu_sec, menu_sep, settings_row}, sliders::menu_slider,
};

/// Which microphone, how it opens, the noise it leaves out.
pub(super) fn microphone(
    app: &RooftopApp,
    mut card: Card,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    card = card.child(menu_sec(w.t("Entrée micro", "Input device"), t));
    let (names, current) = (&app.input_devices, &app.store.input_device);
    card = devices(card, "dmic", "mic", names, current, None, RooftopApp::select_input_device, w, t, cx);
    card = card.child(menu_sep(t)).child(menu_sec(w.t("Mode micro", "Input mode"), t));
    let voice = RowSpec::new("dmic-vad", w.t("Détection vocale", "Voice activity")).ico("audio-lines");
    let held = RowSpec::new("dmic-ptt", w.t("Appuyer pour parler (PTT)", "Push-to-Talk"))
        .ico("keyboard")
        .shortcut("PTT");
    for (spec, mode) in [(voice, InputMode::Voice), (held, InputMode::Ptt)] {
        card = card.child(menu_row(
            spec.checked(app.store.input_mode == mode),
            t,
            move |this, _, _| {
                this.set_input_mode(mode);
                this.close_menu();
            },
            cx,
        ));
    }
    card = card.child(menu_sep(t)).child(menu_sec(w.t("Réduction du bruit", "Noise reduction"), t));
    for (mode, id, label, ico, hint) in [
        (
            NoiseMode::Ai,
            "dmic-rnnoise",
            w.t("IA", "AI"),
            "audio-lines",
            w.t("Supprime clavier, ventilateur et bruits de fond", "Removes keyboard, fan, and background noise"),
        ),
        (
            NoiseMode::Browser,
            "dmic-std",
            "Standard",
            "sliders",
            w.t("Filtrage léger, faible consommation", "Light filtering, low CPU usage"),
        ),
        (
            NoiseMode::Off,
            "dmic-soundboard",
            w.t("Aucune (Soundboard)", "None (Soundboard)"),
            "music",
            w.t("Son brut pour Soundpad, Voicemod et la musique", "Raw audio for Soundpad, Voicemod, and music"),
        ),
    ] {
        card = card.child(menu_row(
            RowSpec::new(id, label).ico(ico).hint(hint).checked(app.store.noise_mode == mode),
            t,
            move |this, _, _| {
                this.set_noise_mode(mode);
            },
            cx,
        ));
    }
    card.child(menu_sep(t)).child(audio_settings("dmic-set", w, t, cx))
}

/// How loud the voices are, and where one hears them.
pub(super) fn headphones(
    app: &RooftopApp,
    card: Card,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let card = card
        .child(menu_slider(
            "dhead-vol",
            w.t("Volume des voix", "Voices volume").to_string(),
            "headphones",
            app.store.voices_volume,
            0.0,
            1.5,
            t,
            |this, v| this.set_voices_volume(v),
            cx,
        ))
        .child(menu_sep(t))
        .child(menu_sec(w.t("Sortie audio", "Output device"), t));
    let (names, current) = (&app.output_devices, &app.store.output_device);
    let playing = app.audio_shared.active_output_name.lock().clone();
    devices(card, "dhead", "headphones", names, current, playing, RooftopApp::select_output_device, w, t, cx)
        .child(menu_sep(t))
        .child(audio_settings("dhead-set", w, t, cx))
}

/// The system's own device, with the one it is `now` when known, then each of them.
#[allow(clippy::too_many_arguments)]
fn devices(
    mut card: Card,
    id: &str,
    ico: &str,
    names: &[String],
    current: &str,
    now: Option<String>,
    pick: fn(&mut RooftopApp, String),
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let mut system = RowSpec::new(format!("{id}-def"), w.t("Par défaut du système", "System default"))
        .ico(ico)
        .checked(current.is_empty());
    if let Some(now) = now.filter(|_| current.is_empty()) {
        system = system.hint(now);
    }
    card = card.child(menu_row(
        system,
        t,
        move |this, _, _| {
            pick(this, String::new());
            this.close_menu();
        },
        cx,
    ));
    for (idx, dev) in names.iter().enumerate() {
        let dev_c = dev.clone();
        card = card.child(menu_row(
            RowSpec::new(format!("{id}-d-{idx}"), dev.as_str()).ico(ico).checked(current == dev),
            t,
            move |this, _, _| {
                pick(this, dev_c.clone());
                this.close_menu();
            },
            cx,
        ));
    }
    card
}

fn audio_settings(id: &str, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    settings_row(id, w.t("Réglages audio…", "Audio settings…"), SettingsTab::AudioVideo, t, cx)
}
