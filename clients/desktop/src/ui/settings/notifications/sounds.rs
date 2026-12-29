//! The sounds: their volume, when they stay quiet, and one switch per event.

use gpui::{Context, Div, FontWeight, MouseButton, SharedString, div, prelude::*, px};

use crate::{
    assets::icon,
    i18n::Words,
    store::SoundPack,
    theme::ThemeTokens,
    ui::{
        RooftopApp, menu::draggable_range_hits,
        pieces::settings::{card, card_title_icon, hint, row, row_below, segment, segments, setting_text, slider, slider_knob, switch_row, toggle_pill},
    },
};

use super::heading;

pub(super) fn sounds(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let sounds_on = app.store.sounds.enabled;

    card(t)
        .child(card_title_icon("volume-2", w.t("Sons et volume", "Sounds and volume"), t))
        .child(
            row(8.)
                .gap_3()
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(1.))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(13.5))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t1))
                                .child(w.t("Sons de Rooftop", "Rooftop sounds")),
                        )
                        .child(hint(
                            w.t(
                                "Messages, mentions, entrées vocales, wizz et interface.",
                                "Messages, mentions, voice joins, nudges, and UI cues.",
                            ),
                            t,
                        )),
                )
                .child(toggle_pill("snd-enabled", sounds_on, t).on_click(cx.listener(|this, _, _, cx| {
                    this.store.sounds.enabled = !this.store.sounds.enabled;
                    this.sync_ptt_cues();
                    this.store.save();
                    cx.notify();
                }))),
        )
        .when(sounds_on, |card| sound_rows(app, card, w, t, cx))
}

fn sound_rows(app: &RooftopApp, card: Div, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let sounds_frac = app.store.sounds.volume.clamp(0.0, 1.0);
    let sbx_frac = app.store.sounds.soundbox_volume.clamp(0.0, 1.0);
    let sound_slider_hits = draggable_range_hits(
        "ns-vol",
        40,
        0.0,
        1.0,
        |this, v| this.set_sound_volume(v),
        cx,
    )
    .on_mouse_up(
        MouseButton::Left,
        cx.listener(|this, _, _, cx| {
            let v = this.store.sounds.volume;
            if v > 0.01 {
                this.sounds.play_cue("message", v);
            }
            cx.notify();
        }),
    );
    let sbx_slider_hits = draggable_range_hits(
        "ns-sbx",
        40,
        0.0,
        1.0,
        |this, v| this.set_soundbox_volume(v),
        cx,
    );

    let pack = app.store.sounds.pack;
    let pack_row = row_below(10., t)
        .gap_3()
        .child(setting_text(
            w.t("Pack de sons", "Sound pack"),
            w.t(
                "Neutre par défaut. Import local par catégorie (5 s, 512 Ko max).",
                "Neutral by default. Local imports per category (5 s, 512 KB max).",
            ),
            13.,
            t,
        ))
        .child(
            segments(336., 9., t)
                .flex_shrink_0()
                .child(
                    segment("snd-pack-neutral", pack == SoundPack::Neutral, t)
                        .cursor_pointer()
                        .child(w.t("Neutre", "Neutral"))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.store.sounds.pack = SoundPack::Neutral;
                            this.store.sounds.rooftop_pack_migrated = true;
                            this.sounds.set_pack(SoundPack::Neutral);
                            this.store.save();
                            if this.store.sounds.volume > 0.01 {
                                this.sounds.play_cue("join", this.store.sounds.volume);
                            }
                            cx.notify();
                        })),
                )
                .child(
                    segment("snd-pack-rooftop", pack == SoundPack::Rooftop, t)
                        .cursor_pointer()
                        .child("Rooftop")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.store.sounds.pack = SoundPack::Rooftop;
                            this.store.sounds.rooftop_pack_migrated = true;
                            this.sounds.set_pack(SoundPack::Rooftop);
                            this.store.save();
                            if this.store.sounds.volume > 0.01 {
                                this.sounds.play_cue("join", this.store.sounds.volume);
                            }
                            cx.notify();
                        })),
                )
                .child(
                    segment("snd-pack-classic", pack == SoundPack::Classic, t)
                        .cursor_pointer()
                        .child(w.t("Classique", "Classic"))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.store.sounds.pack = SoundPack::Classic;
                            this.store.sounds.rooftop_pack_migrated = true;
                            this.sounds.set_pack(SoundPack::Classic);
                            this.store.save();
                            if this.store.sounds.volume > 0.01 {
                                this.sounds.play_cue("join", this.store.sounds.volume);
                            }
                            cx.notify();
                        })),
                )
                .child(
                    segment("snd-pack-msn", pack == SoundPack::Msn, t)
                        .cursor_pointer()
                        .child("MSN")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.store.sounds.pack = SoundPack::Msn;
                            this.store.sounds.rooftop_pack_migrated = true;
                            this.sounds.set_pack(SoundPack::Msn);
                            this.store.save();
                            if this.store.sounds.volume > 0.01 {
                                this.sounds.play_cue("wizz", this.store.sounds.volume);
                            }
                            cx.notify();
                        })),
                ),
        );

    card.child(pack_row)
    .child(volume_row(
        w.t("Volume des notifications et effets", "Notification and cue volume"),
        w.t(
            "Clique sur la barre pour régler et écouter le niveau.",
            "Click the bar to adjust and preview loudness.",
        ),
        sounds_frac,
        sound_slider_hits,
        t,
    ))
    .child(volume_row(
        w.t("Volume de la Soundbox", "Soundbox volume"),
        w.t("Clips partagés par tes amis en vocal ou en DM.", "Clips played by friends in voice rooms or DMs."),
        sbx_frac,
        sbx_slider_hits,
        t,
    ))
    .child(switch_row(
        "snd-active-chat",
        w.t("Son dans la conversation ouverte", "Sound in active conversation"),
        w.t(
            "Joue un son discret même quand le salon ou le DM est affiché devant toi.",
            "Plays a soft cue even while the room or DM is open in front of you.",
        ),
        app.store.sounds.active_chat,
        |this| this.store.sounds.active_chat = !this.store.sounds.active_chat,
        t,
        cx,
    ))
    .child(switch_row(
        "snd-suppress-os",
        w.t("Éviter le double son système", "Avoid double OS chime"),
        w.t(
            "Coupe le son système de la bannière quand Rooftop joue déjà son propre son.",
            "Silences the OS banner sound when Rooftop already plays its own cue.",
        ),
        app.store.notify.suppress_os_sound,
        |this| this.store.notify.suppress_os_sound = !this.store.notify.suppress_os_sound,
        t,
        cx,
    ))
    .child(heading(w.t("Sons par événement", "Sounds by event"), t).border_t_1().border_color(t.c(t.border)))
    .child(sound_event_row(
        app,
        "se-dm",
        "message",
        w.t("Messages privés (DM)", "Direct messages"),
        w.t("Message reçu dans une conversation privée.", "Incoming message in a direct conversation."),
        app.store.sounds.dm,
        |this| this.store.sounds.dm = !this.store.sounds.dm,
        w,
        t,
        cx,
    ))
    .child(sound_event_row(
        app,
        "se-room",
        "chat",
        w.t("Messages de salon", "Room messages"),
        w.t("Nouveau message dans un salon en mode « Tous ».", "New message in a room set to \"All\"."),
        app.store.sounds.room_messages,
        |this| this.store.sounds.room_messages = !this.store.sounds.room_messages,
        w,
        t,
        cx,
    ))
    .child(sound_event_row(
        app,
        "se-mention",
        "mention",
        w.t("@Mentions et réponses", "@Mentions and replies"),
        w.t("Quand quelqu'un te tague ou te répond.", "When someone tags or replies to you."),
        app.store.sounds.mentions,
        |this| this.store.sounds.mentions = !this.store.sounds.mentions,
        w,
        t,
        cx,
    ))
    .child(sound_event_row(
        app,
        "se-presence",
        "join",
        w.t("Présence vocale", "Voice presence"),
        w.t("Arrivée, départ et partage d'écran dans le salon.", "Join, leave, and screen share cues."),
        app.store.sounds.presence,
        |this| this.store.sounds.presence = !this.store.sounds.presence,
        w,
        t,
        cx,
    ))
    .child(sound_event_row(
        app,
        "se-wizz",
        "wizz",
        w.t("Wizz et secousses", "Wizz and nudges"),
        w.t("Son signature quand un ami t'envoie un wizz.", "Signature chime when a friend nudges you."),
        app.store.sounds.wizz,
        |this| this.store.sounds.wizz = !this.store.sounds.wizz,
        w,
        t,
        cx,
    ))
    .child(sound_event_row(
        app,
        "se-online",
        "online",
        w.t("Amis en ligne", "Friends online"),
        w.t("Signal MSN quand un ami ouvre Rooftop.", "MSN-style cue when a friend comes online."),
        app.store.sounds.online,
        |this| this.store.sounds.online = !this.store.sounds.online,
        w,
        t,
        cx,
    ))
    .child(sound_event_row(
        app,
        "se-ui",
        "mute",
        w.t("Interface et micro", "UI and mic"),
        w.t("Micro coupé, sourdine, push-to-talk et clics.", "Mute, deafen, push-to-talk, and clicks."),
        app.store.sounds.ui,
        |this| this.store.sounds.ui = !this.store.sounds.ui,
        w,
        t,
        cx,
    ))
}

/// A volume: what it is for, its slider, and how loud in a hundred.
fn volume_row(name: &'static str, about: &'static str, volume: f32, hits: Div, t: ThemeTokens) -> Div {
    row_below(10., t).gap_3().child(setting_text(name, about, 13., t)).child(
        div()
            .flex_shrink_0()
            .flex()
            .items_center()
            .gap_3()
            .child(slider(180., volume, t).child(slider_knob((volume - 0.035).clamp(0.0, 0.93))).child(hits))
            .child(
                div()
                    .w(px(40.))
                    .text_right()
                    .text_xs()
                    .text_color(t.c(t.t2))
                    .child(format!("{} %", (volume * 100.0).round() as i32)),
            ),
    )
}

/// A sound and its switch, with a button to hear it.
#[allow(clippy::too_many_arguments)]
fn sound_event_row(
    app: &RooftopApp,
    id: &'static str,
    cue: &'static str,
    title: &'static str,
    subtitle: &'static str,
    on: bool,
    toggle_fn: fn(&mut RooftopApp),
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let preview_id = SharedString::from(format!("{id}-play"));
    row_below(8., t)
        .gap_3()
        .child(setting_text(title, subtitle, 13., t))
        .child(
            div()
                .flex_shrink_0()
                .flex()
                .items_center()
                .gap_2()
                .child(
                    div()
                        .id(preview_id)
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Écouter", "Preview"))
                        .h(px(26.))
                        .px_2()
                        .rounded(px(7.))
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.c(t.border))
                        .hover(|s| s.border_color(t.c(t.accent)).bg(t.c(t.s3)))
                        .flex()
                        .items_center()
                        .gap_1()
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(t.c(t.t2))
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, _| {
                            let vol = this.store.sounds.volume.max(0.25);
                            this.sounds.play_cue(cue, vol);
                        }))
                        .child(icon("volume-2", 12., t.c(t.t2)))
                        .child(w.t("Écouter", "Preview")),
                )
                .child({
                    let reset = app.sounds.has_custom_sound(cue);
                    let label = if reset { w.t("Réinitialiser", "Reset") } else { w.t("Importer", "Import") };
                    div()
                        .id(SharedString::from(format!("{id}-custom")))
                        .px_2().py_1().cursor_pointer()
                        .text_size(crate::theme::fsz(11.)).text_color(t.c(t.t2))
                        .hover(|s| s.text_color(t.c(t.accent)))
                        .child(label)
                        .on_click(cx.listener(move |this, _, _, _| {
                            let player = this.sounds.clone();
                            let tx = this.async_tx.clone();
                            let lang = this.store.lang;
                            std::thread::spawn(move || {
                                let path = if reset {
                                    None
                                } else {
                                    let Some(path) = crate::os_shell::pick_sound_file() else { return };
                                    Some(path)
                                };
                                let words = Words::new(lang);
                                let msg = match player.set_custom_sound(cue, path.as_deref()) {
                                    Ok(()) if reset => words.t("Son réinitialisé", "Sound reset"),
                                    Ok(()) => words.t("Son enregistré sur cet appareil", "Sound saved on this device"),
                                    Err(_) => words.t("Import ou suppression impossible (5 s, 512 Ko max).", "Cannot import or remove sound (5 s, 512 KB max)."),
                                };
                                let _ = tx.send(crate::ui::AsyncResult::Toast(msg.to_string()));
                            });
                        }))
                })
                .child(
                    toggle_pill(id, on, t).on_click(cx.listener(move |this, _, _, cx| {
                        toggle_fn(this);
                        this.sync_ptt_cues();
                        this.store.save();
                        cx.notify();
                    })),
                ),
        )
}
