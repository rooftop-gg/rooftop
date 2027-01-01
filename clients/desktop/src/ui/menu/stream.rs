//! A shared screen's menu: its sound, its size, its window.

use gpui::{Context, prelude::*};
use std::sync::atomic::Ordering;

use crate::{
    audio::ScreenAudioTarget,
    i18n::Words,
    store::ShareSound,
    theme::ThemeTokens,
    ui::{RooftopApp, stream_view::StreamMode},
};
use super::{MenuSub, pieces::{Card, RowSpec, menu_row, menu_sec, menu_sep, menu_sub_row}, sliders::menu_slider};

pub(super) fn stream(
    app: &RooftopApp,
    mut card: Card,
    peer_id: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let is_self = peer_id == "self" || app.me.as_deref() == Some(peer_id);
    card = card.child(menu_sec(w.t("Partage d'écran", "Screen share"), t));
    card = if is_self {
        sent(app, card, w, t, cx)
    } else {
        received(app, card, peer_id, w, t, cx)
    };
    card = window_rows(app, card.child(menu_sep(t)), if is_self { "self" } else { peer_id }, w, t, cx);

    let pid_fs = peer_id.to_string();
    let is_fs = app.focused_stream(StreamMode::Fullscreen) == Some(peer_id);
    card = card.child(menu_row(
        RowSpec::new(
            "mst-fs",
            if is_fs {
                w.t("Quitter le plein écran", "Exit fullscreen")
            } else {
                w.t("Plein écran", "Fullscreen")
            },
        )
        .ico(if is_fs { "minimize-2" } else { "maximize-2" }),
        t,
        move |this, _, _| {
            this.toggle_stream_mode(&pid_fs, StreamMode::Fullscreen);
            this.close_menu();
        },
        cx,
    ));
    if is_self {
        return card
            .child(menu_row(
                RowSpec::new("mst-clip-self", w.t("Faire un clip", "Make a clip")).ico("scissors"),
                t,
                |this, _, cx| {
                    this.close_menu();
                    this.clip_stream("self", cx);
                },
                cx,
            ))
            .child(menu_row(
                RowSpec::new("mst-sw", w.t("Changer de fenêtre…", "Switch source…")).ico("monitor"),
                t,
                |this, _, _| {
                    this.close_menu();
                    this.open_screen_picker();
                },
                cx,
            ))
            .child(menu_row(
                RowSpec::new("mst-stop", w.t("Arrêter le partage", "Stop sharing")).ico("x").danger(),
                t,
                |this, _, _| {
                    this.stop_screen_share();
                    this.close_menu();
                },
                cx,
            ));
    }
    let pid_hide = peer_id.to_string();
    let pid_clip = peer_id.to_string();
    card.child(menu_row(
        RowSpec::new("mst-clip", w.t("Faire un clip", "Make a clip")).ico("scissors"),
        t,
        move |this, _, cx| {
            this.close_menu();
            this.clip_stream(&pid_clip, cx);
        },
        cx,
    ))
    .child(menu_row(
        RowSpec::new("mst-hide", w.t("Ne plus regarder", "Stop watching")).ico("eye-off"),
        t,
        move |this, _, _| {
            this.unwatch_stream(&pid_hide);
            this.close_menu();
        },
        cx,
    ))
}

/// One's own share: its sound, then the size and the images a second it goes out with.
fn sent(
    app: &RooftopApp,
    mut card: Card,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    // « Sans son »: nothing to mute.
    if app.share_has_sound() {
        let muted = app.audio_shared.share_audio_muted.load(Ordering::Relaxed);
        card = card.child(menu_row(
            RowSpec::new(
                "mst-self-sa",
                if muted {
                    w.t("Réactiver le son du partage", "Unmute shared audio")
                } else {
                    w.t("Couper le son du partage", "Mute shared audio")
                },
            )
            .ico(if muted { "volume-x" } else { "volume-2" })
            .checked(muted),
            t,
            |this, _, _| {
                this.toggle_share_audio_mute();
            },
            cx,
        ));
    }
    if cfg!(target_os = "linux") {
        let label = format!("{} · {}", w.t("Son du partage", "Stream audio"), app.share_audio_badge_label());
        card = card.child(menu_sub_row(
            app,
            RowSpec::new("mst-self-sa-pick", label).ico("music"),
            MenuSub::ShareSound,
            t,
            cx,
        ));
    }
    card = card.child(menu_sep(t)).child(menu_sec(w.t("Taille envoyée", "Size sent"), t));
    let now = app.screen_choice();
    let live_top = app.sharing_screen.then(|| app.live_screen_top_layer()).flatten();
    let shown_size = live_top.map_or(now.size, |(h, _)| h);
    let shown_fps = live_top.map_or(now.fps, |(_, f)| f);
    // « Recommandé »: what the upload and the encoder hold, picked while nothing is chosen.
    let fit = app.recommended_screen();
    let rec = |label: String, on: bool| {
        if on { format!("{label} · {}", w.t("Recommandé", "Recommended")) } else { label }
    };
    let mut choice = |id: String, label: String, hint: Option<String>, ico: &str, on: bool, size: Option<u32>, fps: Option<u32>| {
        let mut spec = RowSpec::new(id, label).ico(ico).checked(on);
        if let Some(h) = hint {
            spec = spec.hint(h);
        }
        menu_row(
            spec,
            t,
            move |this, _, _| {
                this.set_publisher_screen_choice(size, fps);
                this.close_menu();
            },
            cx,
        )
    };
    for size in crate::screen_quality::offered_sizes(app.effective_screen_source_height()) {
        let label = rec(crate::screen_quality::size_label(size), size == fit.size);
        card = card.child(choice(format!("mst-size-{size}"), label, None, "monitor", shown_size == size, Some(size), None));
    }
    card = card.child(menu_sec(w.t("Images par seconde", "Frames per second"), t));
    for &fps in crate::screen_quality::fps_choices() {
        let (fr, en) = crate::screen_quality::fps_words(fps);
        let label = rec(w.t(&fr, &en).to_string(), fps == fit.fps);
        let hint = (!app.hw_encoder && fps > 30).then(|| {
            w.t("Encodage matériel requis", "Hardware encoder required").to_string()
        });
        card = card.child(choice(format!("mst-fps-{fps}"), label, hint, "film", shown_fps == fps, None, Some(fps)));
    }
    card
}

/// Someone else's share: how loud, and which of the pictures they send.
fn received(
    app: &RooftopApp,
    mut card: Card,
    peer_id: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let peer = app.live_peers.iter().find(|p| p.id == peer_id);
    if peer.is_some_and(|p| p.has_screen_audio) {
        let lp = app.audio_shared.get_peer_listen(peer_id);
        let (pid_m, pid_v) = (peer_id.to_string(), peer_id.to_string());
        card = card
            .child(menu_row(
                RowSpec::new(
                    "mst-smute",
                    if lp.screen_muted {
                        w.t("Activer le son du stream", "Unmute stream")
                    } else {
                        w.t("Couper le son du stream", "Mute stream audio")
                    },
                )
                .ico(if lp.screen_muted { "volume-x" } else { "volume-2" })
                .checked(lp.screen_muted),
                t,
                move |this, _, _| {
                    this.toggle_peer_screen_mute(&pid_m);
                },
                cx,
            ))
            .child(menu_slider(
                "mst-svol",
                w.t("Volume du stream", "Stream volume").to_string(),
                "volume-2",
                lp.screen_volume,
                0.0,
                2.0,
                t,
                move |this, v| this.set_peer_screen_volume(&pid_v, v),
                cx,
            ))
            .child(menu_sep(t));
    }
    // Only what is sent: « Auto » and each announced layer, under who sends at most what.
    let layers = app.peer_screen_layers(peer_id);
    let name = peer
        .map(|p| p.name.as_str())
        .or_else(|| app.members.get(peer_id).map(|m| m.name.as_str()))
        .unwrap_or_default();
    let head = match layers.last() {
        Some((h, f)) if !name.is_empty() => {
            format!("{name} {} {h}p{f}", w.t("envoie au plus", "sends at most"))
        }
        Some((h, f)) => format!("{} {h}p{f}", w.t("Envoyé au plus en", "Sent at most at")),
        None => w.t("Qualité reçue", "Stream quality").to_string(),
    };
    card = card.child(menu_sec(&head, t));
    let mut picks: Vec<(String, String)> = vec![("auto".into(), "Auto".into())];
    if layers.is_empty() {
        picks.push(("source".into(), w.t("Image entière", "Full picture").to_string()));
    } else {
        picks.extend(layers.iter().rev().map(|&(h, f)| (format!("{h}p{f}"), format!("{h}p{f}"))));
    }
    let chosen = app.viewer_stream_quality.get(peer_id).map_or("auto", String::as_str);
    let held = if picks.iter().any(|(k, _)| k == chosen) { chosen } else { "auto" };
    for (q_key, label) in picks {
        let pid_q = peer_id.to_string();
        let checked = held == q_key;
        card = card.child(menu_row(
            RowSpec::new(format!("mst-vq-{q_key}"), label).ico("monitor").checked(checked),
            t,
            move |this, _, _| {
                this.set_viewer_stream_quality(&pid_q, &q_key);
                this.close_menu();
            },
            cx,
        ));
    }
    card
}

/// A window of its own, on another screen when there are several, or back in Rooftop.
fn window_rows(
    app: &RooftopApp,
    mut card: Card,
    key: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let pk = key.to_string();
    if app.stream_popouts.contains_key(key) {
        return card.child(menu_row(
            RowSpec::new("mst-redock", w.t("Rattacher à Rooftop", "Dock back in Rooftop")).ico("app-window"),
            t,
            move |this, _, cx| {
                this.redock_stream(&pk, cx);
                this.close_menu();
            },
            cx,
        ));
    }
    card = card.child(menu_row(
        RowSpec::new("mst-popout", w.t("Détacher dans une fenêtre", "Pop out to window")).ico("external-link"),
        t,
        move |this, _, cx| {
            this.popout_stream(&pk, None, false, cx);
            this.close_menu();
        },
        cx,
    ));
    let screens = cx.displays().len();
    if screens > 1 {
        for d_idx in 0..screens {
            let pk_d = key.to_string();
            let label = format!("{} {}", w.t("Plein écran sur Écran", "Fullscreen on Screen"), d_idx + 1);
            card = card.child(menu_row(
                RowSpec::new(format!("mst-popout-fs-{d_idx}"), label).ico("monitor"),
                t,
                move |this, _, cx| {
                    this.popout_stream(&pk_d, Some(d_idx), true, cx);
                    this.close_menu();
                },
                cx,
            ));
        }
    }
    card
}

/// Linux: the apps playing now, the whole computer, or nothing: the sound that goes with one's share.
pub(super) fn share_sound(
    app: &RooftopApp,
    mut card: Card,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let current = app.share_audio.as_ref();
    if app.pipewire_audio_apps.is_empty() {
        card = card.child(menu_row(
            RowSpec::new("msa-none", w.t("Aucune appli ne joue de son", "No app is playing sound"))
                .ico("volume-x")
                .disabled(true),
            t,
            |_, _, _| {},
            cx,
        ));
    }
    for (idx, pw_app) in app.pipewire_audio_apps.iter().enumerate() {
        let on = matches!(current, Some(ScreenAudioTarget::NamedApp { name, .. }) if name.eq_ignore_ascii_case(&pw_app.name));
        let target = ScreenAudioTarget::NamedApp { name: pw_app.name.clone(), pid: pw_app.pid };
        card = card.child(menu_row(
            RowSpec::new(format!("msa-app-{idx}"), pw_app.name.clone())
                .ico(if pw_app.is_game { "gamepad-2" } else { "volume-2" })
                .checked(on),
            t,
            move |this, _, _| {
                this.set_live_screen_audio(ShareSound::Window, Some(target.clone()));
                this.close_menu();
            },
            cx,
        ));
    }
    card = card.child(menu_sep(t)).child(menu_row(
        RowSpec::new("msa-system", w.t("Tout l'ordinateur (sauf Rooftop)", "Whole computer (except Rooftop)"))
            .ico("monitor")
            .checked(matches!(current, Some(ScreenAudioTarget::System))),
        t,
        |this, _, _| {
            this.set_live_screen_audio(ShareSound::System, Some(ScreenAudioTarget::System));
            this.close_menu();
        },
        cx,
    ));
    card.child(menu_row(
        RowSpec::new("msa-off", w.t("Sans son", "No sound"))
            .ico("volume-x")
            .checked(current.is_none() && !app.share_sound_ask),
        t,
        |this, _, _| {
            this.set_live_screen_audio(ShareSound::Off, None);
            this.close_menu();
        },
        cx,
    ))
}
