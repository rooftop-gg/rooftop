//! How one speaks in this voice room: the microphone on arrival, who may kick, and the audio bitrate.
use super::*;

/// What one choice changes, the rest of the room's settings left as they are.
#[derive(Clone, Default)]
struct VoiceChange {
    mute_on_join: Option<bool>,
    mic_locked: Option<bool>,
    mod_kick_only: Option<bool>,
    bitrate: Option<u32>,
}

struct Choice {
    id: String,
    label: String,
    on: bool,
    change: VoiceChange,
    tip: Option<&'static str>,
}

pub(super) fn render_voice(
    app: &mut RooftopApp,
    ch: &Channel,
    caps: &ChannelCapabilities,
    narrow: bool,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Option<gpui::AnyElement> {
    if ch.kind != "voice" {
        return None;
    }
    let w = Words::new(app.store.lang);
    let sec = part(w.t("Voix", "Voice"), Vec::new(), t);
    if app.is_afk_channel(ch) {
        let note = w.t(
            "Salon AFK : le micro est toujours coupé automatiquement ici.",
            "AFK room: mics are always muted automatically here.",
        );
        return Some(sec.child(div().text_xs().text_color(t.c(t.t3)).child(note)).into_any_element());
    }
    if !caps.edit {
        return None;
    }
    let locked = ch.mic_locked == Some(true);
    let muted = ch.mute_on_join == Some(true) && !locked;
    let mic = |id: &str, label: &str, on: bool, mute: bool, lock: bool, tip: Option<&'static str>| Choice {
        id: id.into(),
        label: label.into(),
        on,
        change: VoiceChange { mute_on_join: Some(mute), mic_locked: Some(lock), ..Default::default() },
        tip,
    };
    let chill = w.t(
        "Salon Chill : personne ne peut activer son micro. Watch Together et la Radio restent actifs.",
        "Chill room: nobody can unmute their mic. Watch Together and Radio stay available.",
    );
    let mods = ch.mod_kick_only == Some(true);
    let kick = |id: &str, label: &str, only: bool| Choice {
        id: id.into(),
        label: label.into(),
        on: mods == only,
        change: VoiceChange { mod_kick_only: Some(only), ..Default::default() },
        tip: None,
    };
    let rate = ch.bitrate.unwrap_or(crate::protocol::VOICE_BITRATE_DEFAULT);
    let rows = vec![
        (
            w.t("Micro", "Microphone").to_string(),
            vec![
                mic("rs-mutejoin-off", w.t("Micro normal", "Normal mic"), !muted && !locked, false, false, None),
                mic("rs-mutejoin-on", w.t("Entrée muette", "Mute on join"), muted, true, false, None),
                mic("rs-miclock-on", w.t("Micro bloqué (Chill)", "Mic locked (Chill)"), locked, true, true, Some(chill)),
            ],
        ),
        (
            w.t("Exclure du vocal", "Voice kick").to_string(),
            vec![
                kick("rs-kick-open", w.t("Tout le monde", "Everyone"), false),
                kick("rs-kick-mods", w.t("Modos uniquement", "Mods only"), true),
            ],
        ),
        (
            format!("{} (kbps)", w.t("Débit audio", "Audio bitrate")),
            crate::protocol::VOICE_BITRATE_PRESETS
                .iter()
                .map(|&one| Choice {
                    id: format!("rs-br-{}", one / 1000),
                    label: (one / 1000).to_string(),
                    on: rate == one,
                    change: VoiceChange { bitrate: Some(one), ..Default::default() },
                    tip: None,
                })
                .collect(),
        ),
    ];
    let rows = rows
        .into_iter()
        .map(|(label, choices)| {
            let wrap = choices.len() > 4;
            let mut seg = seg_row(t)
                .bg(t.c(t.s1))
                .when(wrap, |el| el.flex_wrap())
                .when(!narrow, |el| el.flex_none().w(px(420.)));
            for one in choices {
                let cid = ch.id.clone();
                let on = one.on;
                let change = one.change;
                seg = seg.child(
                    seg_btn(one.id, on, t)
                        .role(gpui::Role::Button)
                        .aria_label(one.label.clone())
                        .aria_selected(on)
                        .when_some(one.tip, |el, tip| el.tooltip(crate::ui::tooltip_pill(tip, t)))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if !on {
                                this.send_server_raw(voice_cfg(&cid, change.clone()));
                            }
                            cx.notify();
                        }))
                        .child(one.label),
                );
            }
            line()
                .when(narrow, |el| el.flex_col().items_stretch())
                .child(div().text_size(crate::theme::fsz(13.)).font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t1)).child(label))
                .child(seg)
                .into_any_element()
        })
        .collect();
    Some(sec.child(lines(rows, t)).into_any_element())
}

fn voice_cfg(channel: &str, change: VoiceChange) -> ClientMessage {
    ClientMessage::Roomcfg {
        channel: channel.to_string(),
        closed: None,
        grant: None,
        revoke: None,
        rotate_key: None,
        readonly: None,
        no_invite: None,
        mute_on_join: change.mute_on_join,
        mic_locked: change.mic_locked,
        mod_kick_only: change.mod_kick_only,
        bitrate: change.bitrate,
        pin: None,
        unpin: None,
        image: None,
        bg: None,
        banner: None,
    }
}
