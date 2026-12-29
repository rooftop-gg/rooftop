//! The keys that mute, deafen or keep a clip, in a game too.

use gpui::{Context, Div, div, prelude::*, px};
use std::sync::atomic::Ordering;

use crate::{
    i18n::Words,
    ptt::VoiceToggleAction,
    theme::ThemeTokens,
    ui::{
        HotkeyCapture, RooftopApp, settings::keys::{KeyState, key_button},
        pieces::settings::{card, card_title_icon, setting_text},
    },
};

pub(super) fn hotkeys(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let global_ok = app.audio_shared.global_ptt_available.load(Ordering::Relaxed);
    let combo = w.t(
        "Seule, ou avec Ctrl, Maj ou Alt (ou bouton souris). Échap : annuler.",
        "Alone, or with Ctrl, Shift or Alt (or mouse button). Escape: cancel.",
    );

    card(t)
        .child(card_title_icon(
            "keyboard",
            if global_ok {
                w.t(
                    "Raccourcis clavier · actifs aussi en jeu",
                    "Keyboard shortcuts · work in games too",
                )
            } else {
                w.t(
                    "Raccourcis clavier · fenêtre active uniquement",
                    "Keyboard shortcuts · only while Rooftop is in front",
                )
            },
            t,
        ))
        .child(key_row(
            Key {
                target: HotkeyCapture::Mute,
                action: Some(VoiceToggleAction::Mute),
                ids: ("hk-mute-bind", "hk-mute-clear"),
                name: w.t("Couper ou rétablir le micro", "Mute or unmute the mic"),
                about: w.t("Une pression coupe, la suivante rétablit.", "One press mutes, the next one unmutes."),
                stored: &app.store.mute_hotkey,
                hint: combo,
                clear: |this| { let _ = this.bind_voice_hotkey(VoiceToggleAction::Mute, None); },
            },
            app,
            w,
            t,
            cx,
        ))
        .child(
            key_row(
                Key {
                    target: HotkeyCapture::Deafen,
                    action: Some(VoiceToggleAction::Deafen),
                    ids: ("hk-deafen-bind", "hk-deafen-clear"),
                    name: w.t("Activer ou couper la sourdine", "Deafen or undeafen"),
                    about: w.t(
                        "Vous n'entendez plus personne ; rappuyez pour réentendre.",
                        "You hear nobody; press again to hear them.",
                    ),
                    stored: &app.store.deafen_hotkey,
                    hint: combo,
                    clear: |this| { let _ = this.bind_voice_hotkey(VoiceToggleAction::Deafen, None); },
                },
                app,
                w,
                t,
                cx,
            )
            .border_t_1()
            .border_color(t.c(t.border_subtle)),
        )
        .child(
            key_row(
                Key {
                    target: HotkeyCapture::SaveClip,
                    action: Some(VoiceToggleAction::SaveClip),
                    ids: ("hk-clip-bind", "hk-clip-clear"),
                    name: w.t("Faire un clip instantané", "Make an instant clip"),
                    about: w.t(
                        "Capture les dernières secondes de ton partage d'écran (si les clips vidéo sont activés) ou de l'audio de l'appel.",
                        "Captures the last seconds of your screen share (when video clips are enabled) or of call audio.",
                    ),
                    stored: app.store.clip_hotkey.as_deref().unwrap_or(""),
                    hint: combo,
                    clear: |this| { let _ = this.bind_voice_hotkey(VoiceToggleAction::SaveClip, None); },
                },
                app,
                w,
                t,
                cx,
            )
            .border_t_1()
            .border_color(t.c(t.border_subtle)),
        )
        .child(
            key_row(
                Key {
                    target: HotkeyCapture::Ptm,
                    action: None,
                    ids: ("hk-ptm-bind", "hk-ptm-clear"),
                    name: w.t("Appuyer pour couper (Push-to-Mute)", "Push-to-Mute"),
                    about: w.t(
                        "Coupe temporairement ton micro tant que la touche est maintenue (en mode Voix libre).",
                        "Temporarily mutes your mic while held (in Open Mic mode).",
                    ),
                    stored: app.store.ptm_key.as_deref().unwrap_or(""),
                    hint: w.t(
                        "Touche clavier ou bouton souris (Souris 3/4/5). Échap : annuler.",
                        "Keyboard key or mouse button (Mouse 3/4/5). Escape: cancel.",
                    ),
                    clear: |this| { let _ = this.bind_ptm_key(None); },
                },
                app,
                w,
                t,
                cx,
            )
            .border_t_1()
            .border_color(t.c(t.border_subtle)),
        )
}

struct Key<'a> {
    target: HotkeyCapture,
    /// What it does, for those that flash when pressed. The one held to mute does not.
    action: Option<VoiceToggleAction>,
    /// The button that chooses the key, and the one that takes it away.
    ids: (&'static str, &'static str),
    name: &'static str,
    about: &'static str,
    stored: &'a str,
    /// What can be pressed, said while it is awaited.
    hint: &'static str,
    clear: fn(&mut RooftopApp),
}

/// One key: press the button, then the key.
fn key_row(key: Key, app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let state = KeyState::of(app, key.target, key.action, key.stored);
    let clear = key.clear;
    div()
        .px_4()
        .py(px(11.))
        .flex()
        .flex_col()
        .gap(px(6.))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_3()
                .child(setting_text(key.name, key.about, 13.5, t))
                .child(
                    div()
                        .flex_shrink_0()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .child(key_button(
                            key.ids.0,
                            key.target,
                            &state,
                            w.t("Choisir une touche", "Pick a key"),
                            w,
                            t,
                            cx,
                        ))
                        .when(state.can_clear(), |row| {
                            row.child(
                                div()
                                    .id(key.ids.1)
                                    .px_2()
                                    .py(px(5.))
                                    .rounded(px(7.))
                                    .bg(t.c(t.s0))
                                    .border_1()
                                    .border_color(t.c(t.border))
                                    .hover(|s| s.border_color(t.c(t.s4)))
                                    .text_xs()
                                    .text_color(t.c(t.t3))
                                    .cursor_pointer()
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        clear(this);
                                        cx.notify();
                                    }))
                                    .child(w.t("Effacer", "Clear")),
                            )
                        }),
                ),
        )
        .when(state.capturing, |col| col.child(div().text_xs().text_color(t.c(t.amber)).child(key.hint)))
        .when_some(state.notice, |col, msg| col.child(div().text_xs().text_color(t.c(t.amber)).child(msg)))
}
