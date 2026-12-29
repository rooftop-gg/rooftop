//! The launcher: where watching together starts.
use super::*;

#[allow(clippy::too_many_arguments)]
pub(super) fn render_watch_launcher(
    app: &RooftopApp,
    ch: &Channel,
    can_lead: bool,
    can_control: bool,
    is_en: bool,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let radio_tab = app.watch_launcher_radio;
    let r_snap = app.sounds.radio.snapshot();
    let active_bg_bar = r_snap
        .room_id
        .as_ref()
        .and_then(|_| r_snap.radio.as_ref())
        .map(|active_r| {
            let label = if r_snap.room_name.is_empty() {
                format!("{} · {}", w.t("Musique en cours", "Playing now"), active_r.title)
            } else {
                format!(
                    "{} · {} ({})",
                    w.t("Musique en cours", "Playing now"),
                    active_r.title,
                    r_snap.room_name
                )
            };
            div()
                .px(px(10.))
                .py(px(8.))
                .rounded(px(10.))
                .bg(t.ca(t.green, 0x16))
                .border_1()
                .border_color(t.ca(t.green, 0x4C))
                .flex()
                .items_center()
                .justify_between()
                .flex_wrap()
                .gap(px(8.))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .items_center()
                        .gap(px(7.))
                        .child(icon("music", 13., t.c(t.green)))
                        .child(
                            div()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(12.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(label),
                        ),
                )
                .child(
                    watch_button("wt-launcher-stop-bg", WatchButton::Stop, 12., t)
                        .flex_shrink_0()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.sounds.radio.disconnect_local();
                            this.watch_picker_room = None;
                            cx.notify();
                        }))
                        .child(icon("volume-x", 12., t.c(t.red_hi)))
                        .child(w.t("Couper la musique", "Turn off music")),
                )
        });
    let mut card = div()
        .id("wt-launcher")
        .flex_shrink_0()
        .mx(px(18.))
        .mt(px(8.))
        .p(px(14.))
        .rounded(px(14.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline_strong())
        .flex()
        .flex_col()
        .gap(px(10.))
        .child(
            div()
                .flex()
                .items_start()
                .justify_between()
                .gap(px(10.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(10.))
                        .child(
                            div()
                                .w(px(34.))
                                .h(px(34.))
                                .rounded(px(9.))
                                .bg(if radio_tab { t.ca(t.green, 0x24) } else { t.ca(t.accent, 0x26) })
                                .border_1()
                                .border_color(if radio_tab { t.ca(t.green, 0x4E) } else { t.ca(t.accent_soft, 0x44) })
                                .flex()
                                .items_center()
                                .justify_center()
                                .child(icon(
                                    if radio_tab { "music" } else { "film" },
                                    16.,
                                    if radio_tab { t.c(t.green) } else { t.c(t.accent_soft) },
                                )),
                        )
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .gap(px(2.))
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(13.5))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.t1))
                                        .child(if radio_tab {
                                            w.t("Radio · Musique en fond", "Radio · Background music")
                                        } else {
                                            w.t("Watch Together · YouTube & Twitch", "Watch Together · YouTube & Twitch")
                                        }),
                                )
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(11.5))
                                        .text_color(t.c(t.t3))
                                        .child(if !can_control {
                                            w.t(
                                                "Seuls le créateur du salon et ses modérateurs peuvent lancer un flux sur le Hub.",
                                                "Only the room owner and moderators can start media on the public Hub.",
                                            )
                                        } else if radio_tab {
                                            w.t(
                                                "Radios 24/7 sans pub et flux Icecast/MP3 qui continuent en fond sur Accueil, Messages et en jeu.",
                                                "24/7 ad-free stations & Icecast/MP3 streams that keep playing in the background across Home, Messages, and games.",
                                            )
                                        } else {
                                            w.t(
                                                "Regarde un live Twitch ou une vidéo YouTube ensemble avec le lecteur officiel, synchronisé pour tout le salon.",
                                                "Watch a Twitch live stream or YouTube video together with the official player, synced for the whole room.",
                                            )
                                        }),
                                ),
                        ),
                )
                .child(
                    div()
                        .id("wt-launcher-close")
                        .w(px(26.))
                        .h(px(26.))
                        .rounded(px(7.))
                        .hover(|s| s.bg(t.c(t.s3)))
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .justify_center()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.watch_picker_room = None;
                            cx.notify();
                        }))
                        .child(icon("x", 13., t.c(t.t2))),
                ),
        )
        .children(active_bg_bar);

    if !can_control {
        let owner_name = ch
            .owner
            .as_deref()
            .and_then(|oid| app.members.get(oid).map(|m| m.name.clone()));
        let heading = match owner_name.as_deref() {
            Some(name) => format!(
                "{} {name} {}",
                w.t("Réservé à", "Reserved to"),
                w.t("(hôte de ce salon)", "(room host)")
            ),
            None => w
                .t(
                    "Salon public · réservé aux modérateurs",
                    "Public room · moderators only",
                )
                .to_string(),
        };
        let detail = match owner_name.as_deref() {
            Some(name) => format!(
                "{} {name} {}",
                w.t(
                    "Sur le Hub, seul l'hôte peut lancer la Radio, YouTube ou Twitch par défaut. Demande à",
                    "On the Hub, only the room host can start Radio, YouTube, or Twitch by default. Ask",
                ),
                w.t(
                    "de cliquer sur le cadenas « Hôte seul » pour ouvrir à tous, ou crée ton propre salon en 1 clic.",
                    "to click the \"Host only\" lock to allow everyone, or create your own room in 1 click.",
                )
            ),
            None => w
                .t(
                    "Dans ce salon public, seuls les modérateurs peuvent lancer la Radio, YouTube ou Twitch. Crée ton propre salon en 1 clic pour en profiter librement avec tes amis.",
                    "In this public room, only moderators can start Radio, YouTube, or Twitch. Create your own room in 1 click to enjoy them freely with friends.",
                )
                .to_string(),
        };
        card = card.child(
            div()
                .id("wt-hostonly-callout")
                .p(px(14.))
                .rounded(px(12.))
                .bg(t.ca(t.amber, 0x1A))
                .border_1()
                .border_color(t.ca(t.amber, 0x5C))
                .flex()
                .items_start()
                .justify_between()
                .flex_wrap()
                .gap(px(12.))
                .child(
                    div()
                        .flex_1()
                        .min_w(px(220.))
                        .flex()
                        .items_start()
                        .gap(px(10.))
                        .child(
                            div()
                                .flex_shrink_0()
                                .w(px(32.))
                                .h(px(32.))
                                .rounded(px(9.))
                                .bg(t.ca(t.amber, 0x2E))
                                .border_1()
                                .border_color(t.ca(t.amber, 0x66))
                                .flex()
                                .items_center()
                                .justify_center()
                                .child(icon("lock", 15., t.c(t.amber))),
                        )
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .flex_col()
                                .gap(px(3.))
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(13.))
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(t.c(t.t1))
                                        .child(heading),
                                )
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(12.))
                                        .text_color(t.c(t.t2))
                                        .child(detail),
                                ),
                        ),
                )
                .when(app.can_create_room(), |el| el.child(
                    div()
                        .id("wt-create-own-room")
                        .flex_shrink_0()
                        .h(px(32.))
                        .px(px(12.))
                        .rounded(px(9.))
                        .bg(t.btn_pri_bg())
                        .hover(|s| s.opacity(0.92))
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .text_size(crate::theme::fsz(12.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xFFFFFF))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.watch_picker_room = None;
                            this.open_create_room(cx);
                            cx.notify();
                        }))
                        .child(icon("plus", 13., rgb(0xFFFFFF)))
                        .child(w.t("Créer mon salon", "Create my room")),
                )),
        );
    } else {
        card = card.child(
            render_media_mode_tabs("wt-tab-radio", "wt-tab-youtube", radio_tab, t, w, cx),
        );

        if radio_tab {
            card = card
                .child(
                    div()
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t3))
                        .child(w.t(
                            "STATIONS 24/7 SANS PUB (1 CLIC · CONTINUE EN FOND)",
                            "24/7 AD-FREE STATIONS (1 CLICK · PLAYS IN BACKGROUND)",
                        )),
                )
                .child(render_radio_presets_grid(&ch.id, &ch.name, None, is_en, t, w, cx))
                .child(render_custom_radios_section(app, &ch.id, &ch.name, None, t, w, cx))
                .child(render_radio_url_bar(app, &ch.id, &ch.name, t, w, cx));
        } else {
            card = card.child(render_url_bar(app, &ch.id, false, t, w, cx));
        }
        if can_lead && app.server_info.as_ref().and_then(|i| i.open) == Some(true) {
            card = card.child(
                div()
                    .px(px(10.))
                    .py(px(6.))
                    .rounded(px(8.))
                    .bg(t.ca(t.amber, 0x12))
                    .border_1()
                    .border_color(t.ca(t.amber, 0x3A))
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_size(crate::theme::fsz(11.5))
                    .text_color(t.c(t.t2))
                    .child(icon("lock", 12., t.c(t.amber)))
                    .child(w.t(
                        "Par défaut sur le Hub, seul toi contrôles le flux. Une fois lancé, clique sur le cadenas pour ouvrir à tout le salon.",
                        "On the Hub, only you control playback by default. Once started, click the lock icon to allow everyone in the room.",
                    )),
            );
        }
    }

    if can_lead {
        let mute_on = ch.mute_on_join == Some(true);
        let lock_on = ch.mic_locked == Some(true);
        let cid_m = ch.id.clone();
        let cid_l = ch.id.clone();
        card = card
            .child(room_toggle_card(
                "wt-mute-on-join-btn",
                w.t("Entrée muette (salon musique / écoute)", "Mute on join (music / listening room)"),
                w.t(
                    "Tout le monde rejoint micro coupé par défaut pour écouter au calme.",
                    "Everyone joins muted by default for calm listening.",
                ),
                mute_on,
                if mute_on { w.t("Activée", "Enabled") } else { w.t("Activer", "Enable") },
                t,
                cx.listener(move |this, _, _, cx| {
                    this.send_server_raw(ClientMessage::Roomcfg {
                        channel: cid_m.clone(),
                        closed: None,
                        grant: None,
                        revoke: None,
                        rotate_key: None,
                        readonly: None,
                        no_invite: None,
                        mute_on_join: Some(!mute_on),
                        mic_locked: None,
                        mod_kick_only: None,
                        bitrate: None,
                        pin: None,
                        unpin: None,
                        image: None,
                        bg: None,
                        banner: None,
                    });
                    cx.notify();
                }),
            ))
            .child(room_toggle_card(
                "wt-mic-locked-btn",
                w.t("Micro bloqué (salon Chill)", "Lock microphones (Chill room)"),
                w.t(
                    "Personne ne peut activer son micro dans ce salon (musique / Watch Together uniquement).",
                    "Nobody can unmute their microphone in this room (music / Watch Together only).",
                ),
                lock_on,
                if lock_on { w.t("Bloqué", "Locked") } else { w.t("Bloquer", "Lock") },
                t,
                cx.listener(move |this, _, _, cx| {
                    this.send_server_raw(ClientMessage::Roomcfg {
                        channel: cid_l.clone(),
                        closed: None,
                        grant: None,
                        revoke: None,
                        rotate_key: None,
                        readonly: None,
                        no_invite: None,
                        mute_on_join: if !lock_on { Some(true) } else { None },
                        mic_locked: Some(!lock_on),
                        mod_kick_only: None,
                        bitrate: None,
                        pin: None,
                        unpin: None,
                        image: None,
                        bg: None,
                        banner: None,
                    });
                    cx.notify();
                }),
            ));
    }

    card.into_any_element()
}

/// A setting of the room, said in two lines, and the button that turns it on or off.
fn room_toggle_card(
    id: &'static str,
    title: &'static str,
    hint: &'static str,
    on: bool,
    button: &'static str,
    t: ThemeTokens,
    toggle: impl Fn(&gpui::ClickEvent, &mut gpui::Window, &mut gpui::App) + 'static,
) -> gpui::Div {
    div()
        .px(px(12.))
        .py(px(9.))
        .rounded(px(10.))
        .bg(t.c(t.s0))
        .border_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .justify_between()
        .gap(px(10.))
        .child(
            div()
                .flex()
                .flex_col()
                .gap(px(2.))
                .child(
                    div()
                        .text_size(crate::theme::fsz(12.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(title),
                )
                .child(div().text_size(crate::theme::fsz(11.)).text_color(t.c(t.t3)).child(hint)),
        )
        .child(
            div()
                .id(id)
                .flex_shrink_0()
                .h(px(28.))
                .px(px(10.))
                .rounded(px(8.))
                .bg(if on { t.btn_pri_bg() } else { t.btn_soft_bg() })
                .border_1()
                .border_color(t.hairline_strong())
                .hover(|s| s.opacity(0.9))
                .cursor_pointer()
                .flex()
                .items_center()
                .text_size(crate::theme::fsz(11.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(if on { rgb(0xFFFFFF) } else { t.c(t.t1) })
                .on_click(toggle)
                .child(button),
        )
}
