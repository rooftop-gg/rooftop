//! The radio: its presets, its address bar, what plays.
use super::*;

pub(super) fn render_radio_presets_grid(
    cid: &str,
    room_name: &str,
    active_url: Option<&str>,
    is_en: bool,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let mut grid = div().w_full().flex().flex_wrap().gap(px(6.));
    for (idx, preset) in RADIO_PRESETS.iter().enumerate() {
        let ch_id = cid.to_string();
        let rname = room_name.to_string();
        let url = preset.url.to_string();
        let pid = preset.id.to_string();
        let title = preset.title.to_string();
        let genre = if is_en { preset.genre_en } else { preset.genre_fr }.to_string();
        let lbl = if is_en { preset.label_en } else { preset.label_fr };
        let is_active = active_url == Some(preset.url);
        let card = div()
            .id(SharedString::from(format!("radio-preset-{idx}")))
            .min_w(px(154.))
            .px(px(10.))
            .py(px(7.))
            .rounded(px(10.))
            .bg(if is_active {
                gpui::Background::from(t.ca(t.green, 0x26))
            } else {
                gpui::Background::from(t.c(t.s0))
            })
            .border_1()
            .border_color(if is_active {
                t.ca(t.green, 0x7A)
            } else {
                t.hairline()
            })
            .hover(|s| s.bg(t.ca(t.green, 0x1A)).border_color(t.ca(t.green, 0x55)))
            .transitions(motion::tr_btn)
            .cursor_pointer()
            .flex()
            .flex_col()
            .gap(px(2.))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.start_room_radio(
                    ch_id.clone(),
                    rname.clone(),
                    url.clone(),
                    Some(pid.clone()),
                    Some(title.clone()),
                    Some(genre.clone()),
                    cx,
                );
            }))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .child(if preset.id == "rooftop" {
                        div()
                            .size(px(16.))
                            .rounded(px(4.))
                            .bg(t.c(t.accent))
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(crate::assets::brand_svg("rooftop-r-glyph", 13., 13.))
                            .into_any_element()
                    } else {
                        icon("music", 12., t.c(t.green)).into_any_element()
                    })
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t1))
                            .child(lbl),
                    ),
            )
            .child(
                div()
                    .text_size(crate::theme::fsz(11.))
                    .text_color(t.c(t.t3))
                    .child(if is_en { preset.genre_en } else { preset.genre_fr }),
            );
        grid = if preset.id == "rooftop" {
            grid.child(
                div()
                    .max_w_full()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap(px(6.))
                    .child(card)
                    .child(
                        div()
                            .id("rooftop-youtube")
                            .flex()
                            .items_center()
                            .gap(px(5.))
                            .px(px(8.))
                            .py(px(7.))
                            .rounded(px(8.))
                            .cursor_pointer()
                            .text_size(crate::theme::fsz(12.))
                            .text_color(t.c(t.t2))
                            .hover(|s| s.bg(t.btn_soft_hover_bg()))
                            .on_click(|_, _, cx| cx.open_url("https://rooftop.gg/app/live"))
                            .child(w.t("Voir sur YouTube", "Watch on YouTube"))
                            .child(icon("external-link", 12., t.c(t.t3))),
                    ),
            )
        } else {
            grid.child(card)
        };
    }
    grid
}

/// User-created custom radios (from YouTube/Twitch links or HTTPS streams), optionally shared across all servers.
pub(super) fn render_custom_radios_section(
    app: &RooftopApp,
    cid: &str,
    _room_name: &str,
    active_url: Option<&str>,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let visible: Vec<crate::store::SavedCustomRadio> = app
        .store
        .custom_radios
        .iter()
        .filter(|r| {
            r.all_servers
                || r.server_url
                    .as_deref()
                    .is_some_and(|s| crate::store::same_server_url(s, &app.active_server_url))
        })
        .cloned()
        .collect();
    let form_open = app.custom_radio_form_open;
    let all_srv = app.custom_radio_all_servers;

    let mut sec = div()
        .w_full()
        .flex()
        .flex_col()
        .gap(px(6.))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap(px(8.))
                .child(
                    div()
                        .text_size(crate::theme::fsz(10.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t3))
                        .child(w.t("MES RADIOS PERSONNALISÉES", "MY CUSTOM RADIOS")),
                )
                .child(
                    div()
                        .id("custom-radio-toggle-form")
                        .h(px(24.))
                        .px(px(8.))
                        .rounded(px(7.))
                        .when(form_open, |d| d.bg(t.ca(t.accent, 0x28)))
                        .when(!form_open, |d| d.bg(t.btn_soft_bg()))
                        .border_1()
                        .border_color(if form_open { t.ca(t.accent, 0x66) } else { t.hairline_strong() })
                        .hover(|s| s.bg(t.btn_soft_hover_bg()))
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .gap(px(4.))
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.custom_radio_form_open = !this.custom_radio_form_open;
                            if this.custom_radio_form_open {
                                this.pending_focus = Some(this.custom_radio_name_input.focus_handle(cx));
                            }
                            cx.notify();
                        }))
                        .child(icon(if form_open { "x" } else { "plus" }, 11., t.c(t.accent_soft)))
                        .child(if form_open {
                            w.t("Fermer", "Close")
                        } else {
                            w.t("Créer une radio", "Create radio")
                        }),
                ),
        );

    if form_open {
        let cid_create = cid.to_string();
        sec = sec.child(
            div()
                .p(px(10.))
                .rounded(px(10.))
                .bg(t.c(t.s0))
                .border_1()
                .border_color(t.hairline_strong())
                .flex()
                .flex_col()
                .gap(px(7.))
                .child(
                    div()
                        .w_full()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .child(
                            styled_text_input(
                                "custom-radio-name",
                                app.custom_radio_name_input.downgrade(),
                                w.t("Nom de la radio (ex. Ma Radio Chill)", "Radio name (e.g. My Chill Radio)"),
                                t.c(t.input_well),
                                t.c(t.green),
                                t.c(t.t1),
                                t.c(t.t3),
                            )
                            .w(px(180.))
                            .h(px(30.))
                            .px(px(8.))
                            .py(px(4.))
                            .rounded(px(7.))
                            .text_xs(),
                        )
                        .child(
                            styled_text_input(
                                "custom-radio-url",
                                app.custom_radio_url_input.downgrade(),
                                w.t("Vidéo YouTube, Twitch ou flux HTTPS…", "YouTube video, Twitch, or HTTPS stream URL…"),
                                t.c(t.input_well),
                                t.c(t.green),
                                t.c(t.t1),
                                t.c(t.t3),
                            )
                            .flex_1()
                            .h(px(30.))
                            .px(px(8.))
                            .py(px(4.))
                            .rounded(px(7.))
                            .text_xs(),
                        ),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .flex_wrap()
                        .gap(px(8.))
                        .child(
                            div()
                                .id("custom-radio-all-servers")
                                .px(px(8.))
                                .py(px(4.))
                                .rounded(px(7.))
                                .bg(if all_srv { t.ca(t.green, 0x22) } else { t.c(t.s2) })
                                .border_1()
                                .border_color(if all_srv { t.ca(t.green, 0x66) } else { t.hairline() })
                                .cursor_pointer()
                                .flex()
                                .items_center()
                                .gap(px(6.))
                                .text_size(crate::theme::fsz(11.5))
                                .text_color(if all_srv { t.c(t.green) } else { t.c(t.t2) })
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.custom_radio_all_servers = !this.custom_radio_all_servers;
                                    cx.notify();
                                }))
                                .child(icon(
                                    if all_srv { "globe" } else { "lock" },
                                    12.,
                                    if all_srv { t.c(t.green) } else { t.c(t.t3) },
                                ))
                                .child(if all_srv {
                                    w.t("Disponible sur tous mes serveurs", "Available on all my servers")
                                } else {
                                    w.t("Ce serveur uniquement", "This server only")
                                }),
                        )
                        .child(
                            div()
                                .id("custom-radio-save")
                                .h(px(28.))
                                .px(px(12.))
                                .rounded(px(7.))
                                .bg(t.btn_pri_bg())
                                .hover(|s| s.opacity(0.92))
                                .cursor_pointer()
                                .flex()
                                .items_center()
                                .gap(px(5.))
                                .text_size(crate::theme::fsz(11.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(rgb(0xFFFFFF))
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    let w = Words::new(this.store.lang);
                                    let name = this
                                        .custom_radio_name_input
                                        .read(cx)
                                        .as_str()
                                        .trim()
                                        .chars()
                                        .take(48)
                                        .collect::<String>();
                                    let raw_url = this.custom_radio_url_input.read(cx).as_str().trim().to_string();
                                    let valid = parse_radio_stream_url(&raw_url).is_some()
                                        || parse_watch_target(&raw_url).is_some();
                                    if name.is_empty() || !valid {
                                        this.push_toast(w.t(
                                            "Indique un nom et un lien valide (vidéo YouTube, Twitch ou flux radio HTTPS).",
                                            "Enter a name and a valid link (YouTube video, Twitch, or HTTPS radio stream).",
                                        ));
                                        cx.notify();
                                        return;
                                    }
                                    let id = format!("cr-{}", crate::ui::now_ms());
                                    let all_servers = this.custom_radio_all_servers;
                                    let server_url = (!all_servers).then(|| this.active_server_url.clone());
                                    this.store.custom_radios.retain(|r| r.url != raw_url);
                                    this.store.custom_radios.insert(
                                        0,
                                        crate::store::SavedCustomRadio {
                                            id,
                                            name,
                                            url: raw_url.clone(),
                                            all_servers,
                                            server_url,
                                        },
                                    );
                                    this.store.custom_radios.truncate(crate::store::CUSTOM_RADIOS_MAX);
                                    this.store.save();
                                    this.custom_radio_name_input.update(cx, |s, cx| s.emplace("", cx));
                                    this.custom_radio_url_input.update(cx, |s, cx| s.emplace("", cx));
                                    this.custom_radio_form_open = false;
                                    this.submit_watch_input(cid_create.clone(), raw_url, true, true, cx);
                                    cx.notify();
                                }))
                                .child(icon("check", 12., rgb(0xFFFFFF)))
                                .child(w.t("Enregistrer et lancer", "Save & play")),
                        ),
                ),
        );
    }

    if !visible.is_empty() {
        let mut grid = div().w_full().flex().flex_wrap().gap(px(6.));
        for radio in visible {
            let rid = radio.id.clone();
            let rid_del = radio.id.clone();
            let rurl = radio.url.clone();
            let cid_go = cid.to_string();
            let is_active = active_url == Some(radio.url.as_str());
            let scope_lbl = if radio.all_servers {
                w.t("Tous mes serveurs", "All my servers")
            } else {
                w.t("Ce serveur", "This server")
            };
            grid = grid.child(
                div()
                    .id(SharedString::from(format!("custom-radio-{rid}")))
                    .min_w(px(164.))
                    .px(px(10.))
                    .py(px(7.))
                    .rounded(px(10.))
                    .bg(if is_active {
                        gpui::Background::from(t.ca(t.accent, 0x28))
                    } else {
                        gpui::Background::from(t.c(t.s0))
                    })
                    .border_1()
                    .border_color(if is_active {
                        t.ca(t.accent, 0x7A)
                    } else {
                        t.hairline()
                    })
                    .hover(|s| s.bg(t.ca(t.accent, 0x1A)).border_color(t.ca(t.accent, 0x55)))
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap(px(8.))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.submit_watch_input(cid_go.clone(), rurl.clone(), true, true, cx);
                        cx.notify();
                    }))
                    .child(
                        div()
                            .min_w_0()
                            .flex_1()
                            .flex()
                            .flex_col()
                            .gap(px(2.))
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(5.))
                                    .child(icon("music", 12., t.c(t.accent_soft)))
                                    .child(
                                        div()
                                            .min_w_0()
                                            .truncate()
                                            .text_size(crate::theme::fsz(12.5))
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(t.c(t.t1))
                                            .child(radio.name.clone()),
                                    ),
                            )
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(10.5))
                                    .text_color(t.c(t.t3))
                                    .child(scope_lbl),
                            ),
                    )
                    .child(
                        div()
                            .id(SharedString::from(format!("custom-radio-del-{rid_del}")))
                            .w(px(20.))
                            .h(px(20.))
                            .rounded(px(5.))
                            .hover(|s| s.bg(t.ca(t.red, 0x26)))
                            .flex()
                            .items_center()
                            .justify_center()
                            .cursor_pointer()
                            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                            .on_click(cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.store.custom_radios.retain(|r| r.id != rid_del);
                                this.store.save();
                                cx.notify();
                            }))
                            .child(icon("x", 11., t.c(t.t3))),
                    ),
            );
        }
        sec = sec.child(grid);
    }

    sec
}

pub(super) fn render_radio_url_bar(
    app: &RooftopApp,
    cid: &str,
    _room_name: &str,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let cid_play = cid.to_string();
    div()
        .w_full()
        .flex()
        .items_center()
        .gap(px(8.))
        .child(
            styled_text_input(
                "radio-url-input",
                app.watch_url_input.downgrade(),
                w.t(
                    "Lien YouTube, Twitch ou flux radio HTTPS…",
                    "YouTube, Twitch, or HTTPS radio stream URL…",
                ),
                t.c(t.input_well),
                t.c(t.green),
                t.c(t.t1),
                t.c(t.t3),
            )
            .flex_1()
            .h(px(32.))
            .px(px(10.))
            .py(px(5.))
            .rounded(px(9.)),
        )
        .child(
            div()
                .id("radio-url-submit")
                .flex_shrink_0()
                .h(px(32.))
                .px(px(12.))
                .rounded(px(8.))
                .bg(t.btn_pri_bg())
                .hover(|s| s.opacity(0.92))
                .transitions(motion::tr_btn)
                .cursor_pointer()
                .flex()
                .items_center()
                .text_size(crate::theme::fsz(12.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(rgb(0xFFFFFF))
                .on_click(cx.listener(move |this, _, _, cx| {
                    let raw = this.watch_url_input.read(cx).as_str().trim().to_string();
                    this.submit_watch_input(cid_play.clone(), raw, true, true, cx);
                    cx.notify();
                }))
                .child(w.t("Diffuser", "Play radio")),
        )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn render_active_radio(
    app: &RooftopApp,
    ch: &Channel,
    rs: &RadioState,
    can_lead: bool,
    can_control: bool,
    is_en: bool,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let snap = app.sounds.radio.snapshot();
    let tuned_here = snap.room_id.as_deref() == Some(ch.id.as_str())
        && snap.radio.as_ref().map(|r| r.url.as_str()) == Some(rs.url.as_str());
    let deafened = app.audio_shared.deafened.load(std::sync::atomic::Ordering::Relaxed);
    let status_txt = if !tuned_here {
        w.t("Clique sur « Écouter en fond » pour l'entendre", "Click \"Listen in background\" to tune in")
    } else if deafened {
        w.t("Casque coupé", "Deafened")
    } else {
        match snap.status {
            RadioStatus::Connecting => w.t("Connexion au flux…", "Connecting to stream…"),
            RadioStatus::Error => w.t("Flux interrompu · réessayer", "Stream interrupted · retry"),
            RadioStatus::Paused => w.t("En pause (pour toi)", "Paused (for you)"),
            RadioStatus::Playing => w.t(
                "En écoute · continue sur Accueil & Messages",
                "Playing · keeps going on Home & Messages",
            ),
            RadioStatus::Idle => w.t("Prêt", "Ready"),
        }
    };
    let mut sub_parts: Vec<String> = Vec::new();
    if let Some(np) = snap.now_playing.as_ref().filter(|_| tuned_here && !snap.muted) {
        sub_parts.push(format!("♫ {np}"));
    }
    if let Some(g) = rs.genre.as_deref().filter(|s| !s.is_empty()) {
        sub_parts.push(g.to_string());
    }
    if !rs.by.is_empty() {
        sub_parts.push(format!("{} {}", w.t("par", "by"), rs.by));
    }
    sub_parts.push(status_txt.to_string());
    let subtitle = sub_parts.join(" · ");

    let mut acts = div().flex().items_center().flex_wrap().gap(px(6.));
    if !tuned_here {
        let ch_clone = ch.clone();
        acts = acts.child(
            watch_button("radio-listen-btn", WatchButton::Listen, 12., t)
                .px(px(11.))
                .gap(px(6.))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.tune_room_radio(&ch_clone);
                    cx.notify();
                }))
                .child(icon("headphones", 13., rgb(0x06160C)))
                .child(w.t("Écouter en fond", "Listen in background")),
        );
    } else {
        if snap.status == RadioStatus::Error {
            acts = acts.child(
                watch_button("radio-retry-btn", WatchButton::Main, 12., t)
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.sounds.radio.retry(&this.rt_handle);
                        cx.notify();
                    }))
                    .child(icon("refresh-cw", 12., rgb(0xFFFFFF)))
                    .child(w.t("Réessayer", "Retry")),
            );
        } else {
            let cur_vol = snap.volume;
            acts = acts
                .child(
                    div()
                        .id("radio-pause-btn")
                        .w(px(28.))
                        .h(px(28.))
                        .rounded(px(8.))
                        .bg(t.btn_soft_bg())
                        .border_1()
                        .border_color(t.hairline_strong())
                        .hover(|s| s.bg(t.btn_soft_hover_bg()))
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .justify_center()
                        .tooltip(tooltip_pill(
                            if snap.muted { w.t("Reprendre la radio", "Resume radio") } else { w.t("Pause (pour moi)", "Pause (for me)") }.to_string(),
                            t,
                        ))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.sounds.radio.toggle_mute(&this.rt_handle);
                            cx.notify();
                        }))
                        .child(icon(if snap.muted { "play" } else { "pause" }, 13., t.c(t.t1))),
                )
                .child(
                    div()
                        .h(px(28.))
                        .px(px(6.))
                        .rounded(px(8.))
                        .bg(t.c(t.s0))
                        .border_1()
                        .border_color(t.hairline())
                        .flex()
                        .items_center()
                        .child(super::super::menu::inline_volume_slider(
                            "radio-vol".to_string(),
                            cur_vol,
                            0.0,
                            1.0,
                            86.0,
                            t.c(t.green),
                            snap.muted,
                            true,
                            false,
                            t,
                            |this, v| this.set_radio_volume(v),
                            cx,
                        )),
                );
        }
        acts = acts.child(
            watch_button("radio-local-off", WatchButton::Soft, 11.5, t)
                .px(px(9.))
                .tooltip(tooltip_pill(w.t("Couper la musique pour moi", "Turn off music for me").to_string(), t))
                .on_click(cx.listener(move |this, _, _, cx| {
                    if !can_lead {
                        this.watch_drawer_open = false;
                    }
                    this.sounds.radio.disconnect_local();
                    cx.notify();
                }))
                .child(icon("volume-x", 12., t.c(t.t2)))
                .child(w.t("Couper", "Mute")),
        );
    }

    if can_control && (tuned_here || can_lead) {
        let open = app.watch_drawer_open;
        acts = acts.child(
            div()
                .id("radio-stations-btn")
                .h(px(28.))
                .px(px(10.))
                .rounded(px(8.))
                .bg(if open {
                    gpui::Background::from(t.ca(t.green, 0x2A))
                } else {
                    t.btn_soft_bg()
                })
                .border_1()
                .border_color(if open { t.ca(t.green, 0x66) } else { t.hairline_strong() })
                .hover(|s| s.bg(t.btn_soft_hover_bg()))
                .cursor_pointer()
                .flex()
                .items_center()
                .gap(px(5.))
                .text_size(crate::theme::fsz(11.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.watch_drawer_open = !this.watch_drawer_open;
                    if this.watch_drawer_open {
                        this.watch_launcher_radio = true;
                        this.pending_focus = Some(this.watch_url_input.focus_handle(cx));
                    }
                    cx.notify();
                }))
                .child(icon("sliders", 12., t.c(t.t2)))
                .child(w.t("Stations", "Stations")),
        );
    }

    if can_lead {
        let cid_l = ch.id.clone();
        let locked = rs.host_only == Some(true);
        acts = acts.child(
            div()
                .id("radio-policy-btn")
                .h(px(28.))
                .px(px(9.))
                .rounded(px(8.))
                .hover(|s| s.bg(t.c(t.s3)))
                .cursor_pointer()
                .flex()
                .items_center()
                .gap(px(5.))
                .text_size(crate::theme::fsz(11.5))
                .font_weight(FontWeight::MEDIUM)
                .text_color(if locked { t.c(t.amber) } else { t.c(t.t2) })
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.send_server_raw(ClientMessage::Radio {
                        channel: cid_l.clone(),
                        op: "policy".to_string(),
                        url: None,
                        preset_id: None,
                        title: None,
                        genre: None,
                        host_only: Some(!locked),
                    });
                    cx.notify();
                }))
                .child(icon(if locked { "lock" } else { "unlock" }, 12., if locked { t.c(t.amber) } else { t.c(t.t2) }))
                .child(if locked { w.t("Hôte seul", "Host only") } else { w.t("Tous", "Everyone") }),
        );
    } else if rs.host_only == Some(true) && !can_control {
        acts = acts.child(
            div()
                .id("radio-hostonly-pill")
                .h(px(26.))
                .px(px(8.))
                .rounded_full()
                .bg(t.ca(t.amber, 0x22))
                .border_1()
                .border_color(t.ca(t.amber, 0x5A))
                .flex()
                .items_center()
                .gap(px(4.))
                .text_size(crate::theme::fsz(10.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.amber))
                .tooltip(tooltip_pill(
                    w.t(
                        "Seul l'hôte du salon peut changer ou couper la radio (tu peux régler ton volume ou la couper pour toi).",
                        "Only the room host can switch or stop the radio (you can adjust your volume or mute it for yourself).",
                    )
                    .to_string(),
                    t,
                ))
                .child(icon("lock", 11., t.c(t.amber)))
                .child(w.t("Hôte seul", "Host only")),
        );
    }

    if can_control && tuned_here {
        let cid_stop = ch.id.clone();
        acts = acts.child(
            watch_button("radio-stop-btn", WatchButton::Stop, 11.5, t)
                .px(px(9.))
                .tooltip(tooltip_pill(
                    w.t("Arrêter la radio pour tout le salon", "Stop radio for everyone in the room").to_string(),
                    t,
                ))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.stop_room_radio(cid_stop.clone(), cx);
                }))
                .child(icon("square", 11., t.c(t.red_hi)))
                .child(w.t("Arrêter", "Stop")),
        );
    }

    let mut card = div()
        .id("wt-radio-card")
        .flex_shrink_0()
        .mx(px(18.))
        .mt(px(8.))
        .p(px(12.))
        .rounded(px(14.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(if tuned_here && snap.status == RadioStatus::Playing && !deafened {
            t.ca(t.green, 0x58)
        } else {
            t.hairline_strong()
        })
        .flex()
        .flex_col()
        .gap(px(10.))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .flex_wrap()
                .gap(px(10.))
                .child(
                    div()
                        .flex_1()
                        .min_w(px(200.))
                        .flex()
                        .items_center()
                        .gap(px(10.))
                        .child(
                            div()
                                .flex_shrink_0()
                                .h(px(22.))
                                .px(px(8.))
                                .rounded_full()
                                .bg(t.ca(t.green, 0x24))
                                .border_1()
                                .border_color(t.ca(t.green, 0x5A))
                                .flex()
                                .items_center()
                                .gap(px(5.))
                                .text_size(crate::theme::fsz(10.5))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.green))
                                .child(icon("music", 11., t.c(t.green)))
                                .child(w.t("RADIO · EN FOND", "RADIO · BG")),
                        )
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .flex_col()
                                .gap(px(1.))
                                .child(
                                    div()
                                        .truncate()
                                        .text_size(crate::theme::fsz(13.5))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.t1))
                                        .child(rs.title.clone()),
                                )
                                .child(
                                    div()
                                        .truncate()
                                        .text_size(crate::theme::fsz(11.5))
                                        .text_color(t.c(t.t3))
                                        .child(subtitle),
                                ),
                        ),
                )
                .child(acts),
        );

    if app.watch_drawer_open {
        let mut drawer = div()
            .pt(px(8.))
            .border_t_1()
            .border_color(t.hairline())
            .flex()
            .flex_col()
            .gap(px(8.));
        let mut quick = div().flex().items_center().flex_wrap().gap(px(8.));
        if tuned_here {
            quick = quick.child(
                watch_button("radio-drawer-local-off", WatchButton::Soft, 12., t)
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.watch_drawer_open = false;
                        this.sounds.radio.disconnect_local();
                        cx.notify();
                    }))
                    .child(icon("volume-x", 12., t.c(t.t2)))
                    .child(w.t("Couper la musique (pour moi)", "Turn off music (for me)")),
            );
        } else {
            let ch_listen = ch.clone();
            quick = quick.child(
                watch_button("radio-drawer-listen", WatchButton::Listen, 12., t)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.watch_drawer_open = false;
                        this.tune_room_radio(&ch_listen);
                        cx.notify();
                    }))
                    .child(icon("headphones", 12., rgb(0x06160C)))
                    .child(w.t("Écouter la radio", "Listen to radio")),
            );
        }
        let can_mutate_radio = can_control && (tuned_here || can_lead);
        if can_mutate_radio {
            let cid_s = ch.id.clone();
            quick = quick.child(
                watch_button("radio-drawer-stop", WatchButton::Stop, 12., t)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.stop_room_radio(cid_s.clone(), cx);
                    }))
                    .child(icon("square", 11., t.c(t.red_hi)))
                    .child(w.t("Arrêter pour tout le salon", "Stop for everyone")),
            );
        }
        drawer = drawer.child(quick);
        if can_mutate_radio {
            let radio_tab = app.watch_launcher_radio;
            drawer = drawer.child(render_media_mode_tabs(
                "radio-drawer-tab-radio",
                "radio-drawer-tab-youtube",
                radio_tab,
                t,
                w,
                cx,
            ));
            if radio_tab {
                drawer = drawer
                    .child(
                        div()
                            .text_size(crate::theme::fsz(10.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t3))
                            .child(w.t("CHANGER DE STATION (24/7 SANS PUB)", "SWITCH STATION (24/7 AD-FREE)")),
                    )
                    .child(render_radio_presets_grid(&ch.id, &ch.name, Some(rs.url.as_str()), is_en, t, w, cx))
                    .child(render_custom_radios_section(app, &ch.id, &ch.name, Some(rs.url.as_str()), t, w, cx))
                    .child(render_radio_url_bar(app, &ch.id, &ch.name, t, w, cx));
            } else {
                drawer = drawer
                    .child(
                        div()
                            .text_size(crate::theme::fsz(10.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t3))
                            .child(w.t(
                                "WATCH TOGETHER · YOUTUBE & TWITCH (COUPE LA RADIO)",
                                "WATCH TOGETHER · YOUTUBE & TWITCH (REPLACES RADIO)",
                            )),
                    )
                    .child(render_url_bar(app, &ch.id, false, t, w, cx));
            }
        }
        card = card.child(drawer);
    }

    card.into_any_element()
}
