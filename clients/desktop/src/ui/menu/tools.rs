//! The tools of a call: the sounds, the recording, the clips, what shows over a game.

use gpui::{Context, prelude::*};

use crate::{
    i18n::Words,
    store::{OverlayCorner, OverlayMode},
    theme::ThemeTokens,
    ui::{RooftopApp, SettingsTab},
};
use super::{
    MenuSub,
    pieces::{Card, RowSpec, clips_row, menu_row, menu_sec, menu_sep, menu_sub_row, settings_row},
};

pub(super) fn tools(
    app: &RooftopApp,
    mut card: Card,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    card = card.child(menu_row(
        RowSpec::new("dt-sound", w.t("Soundbox", "Soundbox"))
            .ico("music")
            .checked(app.is_soundbox_playing()),
        t,
        |this, _, cx| {
            this.close_menu();
            this.open_soundbox_from_voice(cx);
        },
        cx,
    ));

    if !app.is_self_guest() {
        let wizz_rem = app.dock_wizz_cooldown_secs();
        let wizz_lbl = if let Some(s) = wizz_rem {
            format!("Wizz ({s}s)")
        } else {
            w.t("Envoyer un Wizz", "Send a nudge").to_string()
        };
        card = card.child(menu_row(
            RowSpec::new("dt-wizz", wizz_lbl)
                .ico("zap")
                .disabled(!app.can_dock_wizz() || wizz_rem.is_some()),
            t,
            |this, _, _| {
                this.trigger_dock_wizz();
                this.close_menu();
            },
            cx,
        ));
    }

    card = card.child(menu_sep(t));
    card = card.child(menu_sec(w.t("Enregistrement & Clips", "Recording & Clips"), t));

    card = recording(app, card, w, t, cx);

    card = card
        .child(menu_row(
            RowSpec::new("dt-clip-now", w.t("Cliper maintenant", "Clip now"))
                .ico("scissors")
                .shortcut("Ctrl+Shift+C"),
            t,
            |this, _, cx| {
                this.close_menu();
                this.clip_now(cx);
            },
            cx,
        ))
        .child(clips_row(app, "dt-clips-lib", w.t("Bibliothèque de clips", "Clips library"), t, cx))
        .child(menu_sub_row(
            app,
            RowSpec::new("dt-clip-opts", w.t("Options d'enregistrement & clips", "Recording & clip options"))
                .ico("sliders")
                .badge(format!("{}s", app.store.clip_duration_secs)),
            MenuSub::ClipOptions,
            t,
            cx,
        ));

    card = card.child(menu_sep(t));
    card = card.child(menu_sec(w.t("Overlay en jeu", "In-game overlay"), t));
    card = card
        .child(menu_row(
            RowSpec::new("dt-ov-on", w.t("Afficher l'overlay", "Show overlay"))
                .ico("picture-in-picture-2")
                .checked(app.store.overlay.enabled),
            t,
            |this, _, cx| {
                this.store.overlay.enabled = !this.store.overlay.enabled;
                this.store.save();
                this.sync_overlay(cx);
            },
            cx,
        ))
        .child(menu_sub_row(
            app,
            RowSpec::new("dt-ov-opts", w.t("Options de l'overlay", "Overlay options"))
                .ico("sliders"),
            MenuSub::OverlayOptions,
            t,
            cx,
        ));
    card
}

/// Starting a recording, or pausing, marking and ending the one that runs.
fn recording(
    app: &RooftopApp,
    card: Card,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    if !app.recorder.is_recording() {
        return card.child(menu_row(
            RowSpec::new("dt-rec-start", w.t("Enregistrer l'appel", "Record call"))
                .ico("circle-dot"),
            t,
            |this, _, _| {
                this.start_recording();
                this.close_menu();
            },
            cx,
        ));
    }
    let paused = app.recorder.is_paused();
    card
        .child(menu_row(
            RowSpec::new(
                "dt-rec-pause",
                if paused {
                    w.t("Reprendre l'enregistrement", "Resume recording")
                } else {
                    w.t("Mettre en pause", "Pause recording")
                },
            )
            .ico("pause"),
            t,
            |this, _, _| {
                this.recorder.toggle_pause();
                this.close_menu();
            },
            cx,
        ))
        .child(menu_row(
            RowSpec::new("dt-rec-stop", w.t("Arrêter l'enregistrement", "Stop recording"))
                .ico("square")
                .danger(),
            t,
            |this, _, _| {
                this.stop_recording();
                this.close_menu();
            },
            cx,
        ))
}

/// Recording & clip buffers, window length, and voice opt-out.
pub(super) fn clip_options(
    app: &RooftopApp,
    mut card: Card,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    card = card
        .child(menu_row(
            RowSpec::new("dt-vclip-on", w.t("Clips vidéo (tampon local)", "Video clips (local buffer)"))
                .ico("film")
                .checked(app.store.video_clips_enabled),
            t,
            |this, _, _| {
                this.set_video_clips_enabled(!this.store.video_clips_enabled);
            },
            cx,
        ))
        .child(menu_row(
            RowSpec::new("dt-clip-buf", w.t("Tampon clip continu", "Rolling clip buffer"))
                .ico("circle-dot")
                .checked(app.store.clip_buffer_enabled),
            t,
            |this, _, _| {
                this.set_clip_config(!this.store.clip_buffer_enabled, this.store.clip_duration_secs);
            },
            cx,
        ))
        .child(menu_sep(t))
        .child(menu_sec(w.t("Durée du clip", "Clip window"), t));
    let cur = app.store.clip_duration_secs;
    for secs in [15u64, 30, 60] {
        card = card.child(menu_row(
            RowSpec::new(format!("msub-clip-{secs}"), format!("{secs} s"))
                .ico("scissors")
                .checked(cur == secs),
            t,
            move |this, _, _| {
                this.set_clip_config(this.store.clip_buffer_enabled, secs);
                this.close_menu();
            },
            cx,
        ));
    }
    card.child(menu_sep(t)).child(menu_row(
        RowSpec::new(
            "dt-clip-consent",
            w.t(
                "Autoriser ma voix dans les enregistrements et clips",
                "Allow my voice in recordings and clips",
            ),
        )
        .ico("mic")
        .checked(app.store.allow_voice_in_clips),
        t,
        |this, _, _| {
            this.set_allow_voice_in_clips(!this.store.allow_voice_in_clips);
        },
        cx,
    ))
}

/// What shows over a game, and in which corner.
pub(super) fn overlay(
    app: &RooftopApp,
    mut card: Card,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let ov = app.store.overlay.clone();
    let prev = app.overlay_preview;
    card = card.child(menu_row(
        RowSpec::new("msub-ov-prev", w.t("Prévisualiser en jeu", "Preview overlay"))
            .ico("eye")
            .checked(prev),
        t,
        |this, _, cx| {
            this.overlay_preview = !this.overlay_preview;
            this.sync_overlay(cx);
        },
        cx,
    ));
    card = card.child(menu_sep(t));
    card = card.child(menu_sec(w.t("Mode", "Mode"), t));
    for (mode, fr, en) in [
        (OverlayMode::All, "Tout le salon", "Whole room"),
        (OverlayMode::Speaking, "Qui parle uniquement", "Speaking only"),
    ] {
        card = card.child(menu_row(
            RowSpec::new(format!("msub-ovm-{mode:?}"), w.t(fr, en))
                .ico("users")
                .checked(ov.mode == mode),
            t,
            move |this, _, cx| {
                this.store.overlay.mode = mode;
                this.store.save();
                this.sync_overlay(cx);
            },
            cx,
        ));
    }
    card = card.child(menu_sep(t));
    card = card.child(menu_sec(w.t("Coin", "Corner"), t));
    for (corner, fr, en) in [
        (OverlayCorner::TopLeft, "Haut gauche", "Top left"),
        (OverlayCorner::TopRight, "Haut droite", "Top right"),
        (OverlayCorner::BottomLeft, "Bas gauche", "Bottom left"),
        (OverlayCorner::BottomRight, "Bas droite", "Bottom right"),
    ] {
        card = card.child(menu_row(
            RowSpec::new(format!("msub-ovc-{corner:?}"), w.t(fr, en))
                .checked(ov.corner == corner),
            t,
            move |this, _, cx| {
                this.store.overlay.corner = corner;
                this.store.save();
                this.sync_overlay(cx);
            },
            cx,
        ));
    }
    let label = w.t("Réglages overlay…", "Overlay settings…");
    card.child(menu_sep(t)).child(settings_row("msub-ov-set", label, SettingsTab::Appearance, t, cx))
}
