//! The menus of the sounds: one of one's own, the one played on coming in, a clip's volume.

use gpui::{Context, prelude::*};

use crate::{
    i18n::Words,
    protocol::PlayedSound,
    sounds::SOUNDBOX_STARTERS,
    theme::ThemeTokens,
    ui::RooftopApp,
};
use super::{
    OpenMenu, pieces::{Card, RowSpec, menu_head_icon, menu_row, menu_sec, menu_sep},
    sliders::menu_slider,
};

/// One of one's own sounds.
pub(super) fn sound(
    app: &RooftopApp,
    card: Card,
    file_id: &str,
    menu: &OpenMenu,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let Some(snd) = app.custom_sounds.iter().find(|s| s.file == file_id) else {
        return card;
    };
    let s_play = PlayedSound {
        id: None,
        file: Some(snd.file.clone()),
        name: snd.name.clone(),
        emoji: snd.emoji.clone(),
    };
    let f_rm = snd.file.clone();
    let fav_key = format!("file:{}", snd.file.to_ascii_lowercase());
    let is_fav = app.store.is_soundbox_favorite(&fav_key);
    let is_entrance = app.store.entrance_sound.as_deref() == Some(fav_key.as_str());
    let ent_key = fav_key.clone();
    let armed = menu.armed("rm-sound");
    card
        .child(menu_head_icon("volume-2", snd.name.clone(), None, t))
        .child(menu_row(
            RowSpec::new("msnd-play", w.t("Jouer dans le vocal", "Play in voice"))
                .ico("play"),
            t,
            move |this, _, _| {
                this.trigger_soundbox(s_play.clone());
                this.close_menu();
            },
            cx,
        ))
        .child(menu_row(
            RowSpec::new(
                "msnd-fav",
                if is_fav {
                    w.t("Retirer des favoris", "Remove from favorites")
                } else {
                    w.t("Ajouter aux favoris", "Add to favorites")
                },
            )
            .ico("star")
            .checked(is_fav),
            t,
            move |this, _, _| {
                this.toggle_soundbox_favorite(&fav_key);
                this.close_menu();
            },
            cx,
        ))
        .child(menu_row(
            RowSpec::new(
                "msnd-ent",
                if is_entrance {
                    w.t("Retirer du son d'entrée", "Clear entrance sound")
                } else {
                    w.t("Définir comme son d'entrée", "Set as entrance sound")
                },
            )
            .ico("volume-2")
            .checked(is_entrance),
            t,
            move |this, _, _| {
                this.set_entrance_sound((!is_entrance).then_some(ent_key.as_str()));
                this.close_menu();
            },
            cx,
        ))
        .child(menu_sep(t))
        .child(menu_row(
            RowSpec::new(
                "msnd-rm",
                if armed {
                    w.t("Confirmer ? Retirer", "Sure? Remove")
                } else {
                    w.t("Retirer de ma Soundbox", "Remove from Soundbox")
                },
            )
            .ico("trash-2")
            .danger()
            .sure(armed),
            t,
            move |this, _, _| {
                if this.arm_or_confirm_menu("rm-sound") {
                    this.remove_custom_sound(&f_rm);
                    this.close_menu();
                }
            },
            cx,
        ))
}

/// The sound the others hear when one comes into voice.
pub(super) fn entrance(
    app: &RooftopApp,
    mut card: Card,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let current = app.store.entrance_sound.as_deref();
    let title = w.t("Son d'entrée vocal", "Voice entrance sound").to_string();
    card = card.child(menu_head_icon("volume-2", title, None, t)).child(menu_row(
        RowSpec::new("ment-none", w.t("Aucun", "None")).ico("volume-x").checked(current.is_none()),
        t,
        |this, _, _| {
            this.set_entrance_sound(None);
            this.close_menu();
        },
        cx,
    ));
    let mut choice = |key: String, emoji: &str, name: &str| {
        menu_row(
            RowSpec::new(format!("ment-{key}"), format!("{emoji} {name}"))
                .checked(current == Some(key.as_str())),
            t,
            move |this, _, _| {
                this.set_entrance_sound(Some(&key));
                this.close_menu();
            },
            cx,
        )
    };
    for (group, title) in [("rooftop", "Rooftop")] {
        card = card.child(menu_sep(t)).child(menu_sec(title, t));
        for st in SOUNDBOX_STARTERS.iter().filter(|s| s.group == group) {
            let name = w.t(st.label_fr, st.label_en);
            card = card.child(choice(format!("box:{}", st.id), st.emoji, name));
        }
    }
    if !app.custom_sounds.is_empty() {
        card = card.child(menu_sep(t)).child(menu_sec(w.t("Mes sons", "My sounds"), t));
        for cs in &app.custom_sounds {
            let key = format!("file:{}", cs.file.to_ascii_lowercase());
            card = card.child(choice(key, cs.emoji.as_deref().unwrap_or("🔊"), &cs.name));
        }
    }
    card
}

/// A sound played in the chat: how loud, or muted.
pub(super) fn clip_volume(
    app: &RooftopApp,
    card: Card,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let snap = app.sounds.clip_snapshot();
    let eff_vol = if snap.muted { 0.0 } else { snap.volume };
    let ico = if snap.muted || snap.volume <= 0.001 {
        "volume-x"
    } else {
        "volume-2"
    };
    card
        .child(menu_slider(
            "clip-vol",
            w.t("Volume audio", "Audio volume").to_string(),
            ico,
            eff_vol,
            0.0,
            1.0,
            t,
            |this, v| {
                this.sounds.clip_set_volume(v);
            },
            cx,
        ))
        .child(menu_sep(t))
        .child(menu_row(
            RowSpec::new(
                "mcv-mute",
                if snap.muted {
                    w.t("Rétablir le son", "Unmute")
                } else {
                    w.t("Couper le son", "Mute")
                },
            )
            .ico(if snap.muted { "volume-2" } else { "volume-x" }),
            t,
            |this, _, cx| {
                this.sounds.clip_toggle_mute();
                cx.notify();
            },
            cx,
        ))
}
