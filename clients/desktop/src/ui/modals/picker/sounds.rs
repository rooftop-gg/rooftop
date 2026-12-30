//! The picker's sounds: what plays and where, favourites, the starter sounds, one's own.

use gpui::{
    AnyElement, Context, Div, FontWeight, MouseButton, SharedString, Stateful, div, prelude::*, px,
    rgb, rgba,
};

use crate::{
    assets::icon,
    i18n::Words,
    protocol::PlayedSound,
    sounds::SOUNDBOX_STARTERS,
    theme::ThemeTokens,
    ui::{RooftopApp, menu::MenuKind, styled_text_input},
};
use crate::ui::pieces::button::icon_button;
use crate::ui::pieces::badge::caps_title;

pub(super) fn sounds_tab(
    app: &RooftopApp,
    searching: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let is_playing = app.is_soundbox_playing();
    let playing = app.active_soundbox_key.as_ref().map(|(k, _)| k.as_str()).filter(|_| is_playing);

    let status_bar = status_bar(app, is_playing, w, t, cx);

    let sbx_q = app.soundbox_search_input.read(cx).as_str().trim().to_lowercase();
    let search_bar = search_bar(app, &sbx_q, searching, w, t, cx);

    let body = div().flex().flex_col().gap_3();

    let body = favourite_sounds(body, app, playing, &sbx_q, w, t, cx);

    let (body, starter_count) = starter_sounds(body, app, playing, &sbx_q, t, cx);

    let body = own_sounds(body, app, starter_count, playing, &sbx_q, w, t, cx);

    let entrance_bar = entrance_bar(app, w, t, cx);

    let footer = footer(app, w, t, cx);

    div()
        .flex_1()
        .min_h_0()
        .flex()
        .flex_col()
        .gap(px(8.))
        .child(status_bar)
        .child(search_bar)
        .child(div().id("sbx-scroll").flex_1().min_h_0().overflow_y_scroll().child(body))
        .child(entrance_bar)
        .child(footer)
        .into_any_element()
}

/// Where a sound goes when it is played: the voice room, the conversation, or only here.
fn status_bar(
    app: &RooftopApp,
    is_playing: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let will_cast = app.soundbox_will_cast_to_voice();
    let can_talk = app.may_talk_in_current_voice();
    let voice_label = app.active_voice_label();
    let (status_color, status_text) = if will_cast && can_talk {
        let room_lbl = voice_label.unwrap_or_else(|| w.t("vocal", "voice").to_string());
        (
            t.c(t.green),
            format!("{} · {room_lbl}", w.t("En diffusion", "Live in")),
        )
    } else if will_cast {
        (
            t.c(t.amber),
            w.t("Écoute seule dans ce salon", "Listen-only in this room").to_string(),
        )
    } else if app.picks_for_dm() {
        (
            t.c(t.accent_soft),
            w.t("Envoi dans la discussion", "Send in chat").to_string(),
        )
    } else {
        (
            t.c(t.t3),
            w.t(
                "Aperçu local · rejoins un vocal pour diffuser",
                "Local preview · join voice to broadcast",
            )
            .to_string(),
        )
    };

    div()
        .px(px(10.))
        .py(px(7.))
        .rounded(px(8.))
        .bg(t.c(t.s0))
        .flex()
        .items_center()
        .justify_between()
        .gap_2()
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap(px(6.))
                .child(
                    div()
                        .flex_shrink_0()
                        .w(px(7.))
                        .h(px(7.))
                        .rounded_full()
                        .bg(status_color),
                )
                .child(
                    div()
                        .truncate()
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(if will_cast && can_talk {
                            t.c(t.t1)
                        } else {
                            t.c(t.t2)
                        })
                        .child(status_text),
                ),
        )
        .when(is_playing, |row| {
            row.child(
                div()
                    .id("sbx-stop-btn")
                    .flex_shrink_0()
                    .h(px(24.))
                    .px(px(8.))
                    .rounded(px(7.))
                    .bg(t.btn_danger_bg())
                    .hover(|s| s.opacity(0.9))
                    .flex()
                    .items_center()
                    .gap(px(4.))
                    .text_size(crate::theme::fsz(11.))
                    .font_weight(FontWeight::BOLD)
                    .text_color(rgb(0xFFFFFF))
                    .cursor_pointer()
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.stop_soundbox();
                        cx.notify();
                    }))
                    .child(icon("square", 10., rgb(0xFFFFFF)))
                    .child("Stop"),
            )
        })
}

/// Filters the sounds by name.
fn search_bar(app: &RooftopApp, sbx_q: &str, searching: bool, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .flex_none()
        .child(
            super::field_edge(div(), searching, t)
                .id("sbx-search")
                .role(gpui::Role::Group)
                .flex()
                .items_center()
                .gap_2()
                .px(px(2.))
                .h(px(36.))
                .rounded(px(8.))
                .bg(t.c(t.input_well))
                .child(
                    styled_text_input(
                        "sbx-search-input",
                        app.soundbox_search_input.downgrade(),
                        w.t("Filtrer les sons…", "Filter sounds…"),
                        rgba(0),
                        rgba(0),
                        t.c(t.t1),
                        t.c(t.t3),
                    )
                    .flex_1()
                    .h(px(28.))
                    .py(px(5.))
                    .text_size(crate::theme::fsz(13.)),
                )
                .when(!sbx_q.is_empty(), |row| {
                    row.child(
                        icon_button("sbx-search-clear", 20., icon("x", 11., t.c(t.t3)), t.c(t.s2))
                            .role(gpui::Role::Button)
                            .aria_label(w.t("Effacer la recherche", "Clear search"))
                            .rounded(px(5.))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.soundbox_search_input
                                    .update(cx, |s, cx| s.emplace("", cx));
                                cx.notify();
                            })),
                    )
                }),
        )
}

/// One sound: a click plays or stops it, its star keeps it among the favourites, and a right click on one's own opens
/// its menu.
#[allow(clippy::too_many_arguments)]
fn sound_tile(
    snd: PlayedSound,
    id: &'static str,
    key: &str,
    fav_key: String,
    is_fav: bool,
    playing: Option<&str>,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let own_file = snd.file.clone();
    let play_key = match (&snd.id, &snd.file) {
        (Some(id), _) => Some(format!("id:{id}")),
        (None, Some(file)) => Some(format!("file:{file}")),
        (None, None) => None,
    };
    let is_active = play_key.is_some() && playing == play_key.as_deref();
    let name = snd.name.clone();
    let emoji = snd.emoji.clone().unwrap_or_else(|| "🔊".into());
    div()
        .id(SharedString::from(format!("{id}-{key}")))
        .role(gpui::Role::Button)
        .aria_label(name.clone())
        .relative()
        .w(px(124.))
        .p_3()
        .rounded(px(10.))
        .bg(if is_active { t.ca(t.accent, 0x28) } else { t.c(t.s2) })
        .border_1()
        .border_color(if is_active {
            t.c(t.accent)
        } else if own_file.is_some() {
            t.ca(t.accent, 0x70)
        } else {
            t.c(t.border)
        })
        .hover(|s| s.border_color(t.c(t.accent)))
        .flex()
        .flex_col()
        .items_center()
        .gap_1()
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            if is_active {
                this.stop_soundbox();
            } else {
                this.trigger_soundbox(snd.clone());
            }
            cx.notify();
        }))
        .when_some(own_file, |el, file| {
            el.on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    this.open_menu_at(format!("snd-{file}"), MenuKind::Sound(file.clone()), ev.position, false);
                    cx.notify();
                }),
            )
        })
        .child(
            div()
                .id(SharedString::from(format!("{id}-star-{key}")))
                .absolute()
                .top(px(4.))
                .right(px(4.))
                .w(px(20.))
                .h(px(20.))
                .rounded(px(5.))
                .opacity(if is_fav { 1.0 } else { 0.45 })
                .hover(|s| s.opacity(1.0).bg(t.c(t.s3)))
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.toggle_soundbox_favorite(&fav_key);
                    cx.notify();
                }))
                .child(icon("star", 11., if is_fav { t.c(t.amber) } else { t.c(t.t3) })),
        )
        .child(div().text_lg().child(emoji))
        .child(
            div()
                .w_full()
                .truncate()
                .text_center()
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .child(name),
        )
}

/// The starred sounds, first, when there is at least one.
fn favourite_sounds(
    mut body: Div,
    app: &RooftopApp,
    playing: Option<&str>,
    sbx_q: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let mut fav_grid = div().flex().flex_wrap().gap_2();
    let mut fav_count = 0usize;
    for fav_key in app.store.soundbox_favorites.clone() {
        let Some(snd) = app.resolve_sound_key(&fav_key) else {
            continue;
        };
        if !sbx_q.is_empty() && !snd.name.to_lowercase().contains(&sbx_q) {
            continue;
        }
        fav_count += 1;
        fav_grid = fav_grid.child(sound_tile(snd, "fav-sbx", &fav_key, fav_key.clone(), true, playing, t, cx));
    }
    if fav_count > 0 {
        body = body
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(FontWeight::BOLD)
                    .text_color(t.c(t.amber))
                    .child(icon("star", 10., t.c(t.amber)))
                    .child(w.t("FAVORIS", "FAVORITES")),
            )
            .child(fav_grid);
    }
    body
}

/// The sounds everyone has, by group, and how many the search kept.
fn starter_sounds(
    mut body: Div,
    app: &RooftopApp,
    playing: Option<&str>,
    sbx_q: &str,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> (Div, usize) {
    let mut starter_count = 0usize;
    for (group_key, group_heading) in [("rooftop", "ROOFTOP")] {
        let mut group_grid = div().flex().flex_wrap().gap_2();
        let mut group_count = 0usize;
        for st in SOUNDBOX_STARTERS.iter().filter(|s| s.group == group_key) {
            if !sbx_q.is_empty()
                && !st.label_fr.to_lowercase().contains(&sbx_q)
                && !st.label_en.to_lowercase().contains(&sbx_q)
                && !group_key.contains(&sbx_q)
            {
                continue;
            }
            group_count += 1;
            starter_count += 1;
            let label = match app.store.lang {
                crate::i18n::Lang::Fr => st.label_fr,
                crate::i18n::Lang::En => st.label_en,
            };
            let snd = PlayedSound {
                id: Some(st.id.to_string()),
                file: None,
                name: label.to_string(),
                emoji: Some(st.emoji.to_string()),
            };
            let fav_key = format!("box:{}", st.id);
            let is_fav = app.store.is_soundbox_favorite(&fav_key);
            group_grid = group_grid.child(sound_tile(snd, "sbx", st.id, fav_key, is_fav, playing, t, cx));
        }
        if group_count > 0 || sbx_q.is_empty() {
            body = body
                .child(
                    caps_title(group_heading, t)
                        .font_weight(FontWeight::BOLD),
                )
                .child(group_grid);
        }
    }
    (body, starter_count)
}

/// One's own sounds, and the tile that adds one.
#[allow(clippy::too_many_arguments)]
fn own_sounds(
    mut body: Div,
    app: &RooftopApp,
    starter_count: usize,
    playing: Option<&str>,
    sbx_q: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let mut my_grid = div().flex().flex_wrap().gap_2();
    let mut custom_count = 0usize;
    for cs in app.custom_sounds.clone() {
        if !sbx_q.is_empty() && !cs.name.to_lowercase().contains(&sbx_q) {
            continue;
        }
        custom_count += 1;
        let fav_key = format!("file:{}", cs.file.to_ascii_lowercase());
        let is_fav = app.store.is_soundbox_favorite(&fav_key);
        let snd = PlayedSound {
            id: None,
            file: Some(cs.file.clone()),
            name: cs.name,
            emoji: cs.emoji,
        };
        my_grid = my_grid.child(sound_tile(snd, "csbx", &cs.file, fav_key, is_fav, playing, t, cx).p_2());
    }
    if sbx_q.is_empty() && app.custom_sounds.len() < crate::ui::SOUNDS_MAX {
        my_grid = my_grid.child(
            div()
                .id("sbx-add-custom")
                .role(gpui::Role::Button)
                .aria_label(w.t("Ajouter un son", "Add sound"))
                .w(px(124.))
                .p_3()
                .rounded(px(10.))
                .bg(t.c(t.s0))
                .border_1()
                .border_color(t.c(t.border))
                .hover(|s| s.border_color(t.c(t.accent)))
                .flex()
                .flex_col()
                .items_center()
                .justify_center()
                .gap_1()
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.upload_custom_sound();
                    cx.notify();
                }))
                .child(icon("plus", 16., t.c(t.accent_soft)))
                .child(div().text_xs().text_color(t.c(t.t2)).child(w.t("Ajouter un son", "Add sound"))),
        );
    }
    if custom_count > 0 || sbx_q.is_empty() {
        body = body
            .child(caps_title(format!("{} ({}/{})", w.t("MES SONS", "MY SOUNDS"), app.custom_sounds.len(), crate::ui::SOUNDS_MAX), t).font_weight(FontWeight::BOLD))
            .child(my_grid);
    } else if starter_count == 0 {
        body = body.child(
            div()
                .py_6()
                .text_center()
                .text_xs()
                .text_color(t.c(t.t3))
                .child(w.t("Aucun son correspondant", "No matching sounds")),
        );
    }
    body
}

/// The sound played when one enters a voice room.
fn entrance_bar(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let entrance_label = app.entrance_sound_label();
    let has_entrance = app
        .store
        .entrance_sound
        .as_deref()
        .and_then(|k| app.resolve_sound_key(k))
        .is_some();

    div()
        .px_3()
        .py(px(6.))
        .border_t_1()
        .border_color(t.c(t.border_subtle))
        .bg(t.c(t.s0))
        .flex()
        .items_center()
        .justify_between()
        .gap_2()
        .child(
            div()
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t2))
                .child(w.t("Son d'entrée vocal", "Voice entrance sound")),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(6.))
                .child(
                    div()
                        .id("sbx-entrance-pick")
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Son d'entrée vocal", "Voice entrance sound"))
                        .h(px(24.))
                        .max_w(px(172.))
                        .px(px(8.))
                        .rounded(px(6.))
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.c(t.border))
                        .hover(|s| s.border_color(t.c(t.accent)))
                        .flex()
                        .items_center()
                        .gap(px(5.))
                        .cursor_pointer()
                        .on_mouse_down(
                            MouseButton::Left,
                            cx.listener(|this, ev: &gpui::MouseDownEvent, _, cx| {
                                cx.stop_propagation();
                                this.open_menu_at(
                                    "sbx-entrance".to_string(),
                                    MenuKind::EntranceSound,
                                    ev.position,
                                    true,
                                );
                                cx.notify();
                            }),
                        )
                        .child(
                            div()
                                .truncate()
                                .text_size(crate::theme::fsz(11.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(if has_entrance { t.c(t.t1) } else { t.c(t.t3) })
                                .child(entrance_label),
                        )
                        .child(icon("chevron-down", 11., t.c(t.t3))),
                )
                .when(has_entrance, |row| {
                    row.child(
                        div()
                            .id("sbx-entrance-preview")
                            .w(px(24.))
                            .h(px(24.))
                            .rounded(px(6.))
                            .bg(t.c(t.s2))
                            .border_1()
                            .border_color(t.c(t.border))
                            .hover(|s| s.border_color(t.c(t.accent)))
                            .flex()
                            .items_center()
                            .justify_center()
                            .cursor_pointer()
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.preview_entrance_sound();
                                cx.notify();
                            }))
                            .child(icon("play", 11., t.c(t.accent_soft))),
                    )
                }),
        )
}

/// The volume of the sounds.
fn footer(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let sbx_vol = app.store.sounds.soundbox_volume.clamp(0.0, 1.0);
    let sbx_pct = (sbx_vol * 100.0).round() as i32;
    let mut vol_steps = div().flex().items_center().gap(px(3.));
    for step in 0..=10 {
        let target_v = (step as f32) / 10.0;
        let filled = sbx_vol + 0.001 >= target_v && step > 0;
        vol_steps = vol_steps.child(
            div()
                .id(SharedString::from(format!("sbx-vol-{step}")))
                .w(px(if step == 0 { 10. } else { 11. }))
                .h(px(14.))
                .rounded(px(3.))
                .bg(if step == 0 {
                    if sbx_vol <= 0.01 { t.c(t.red) } else { t.c(t.s3) }
                } else if filled {
                    t.c(t.accent)
                } else {
                    t.c(t.s3)
                })
                .hover(|s| s.opacity(0.85))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.set_soundbox_volume(target_v);
                    cx.notify();
                }))
                .on_mouse_move(cx.listener(move |this, ev: &gpui::MouseMoveEvent, _, cx| {
                    if ev.pressed_button == Some(MouseButton::Left)
                        && (this.store.sounds.soundbox_volume - target_v).abs() > 0.001
                    {
                        this.set_soundbox_volume(target_v);
                        cx.notify();
                    }
                })),
        );
    }

    div()
        .px_3()
        .py(px(8.))
        .border_t_1()
        .border_color(t.c(t.border_subtle))
        .bg(t.c(t.s0))
        .flex()
        .items_center()
        .justify_between()
        .gap_2()
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(6.))
                .child(
                    icon_button("sbx-vol-mute", 24., icon(if sbx_vol <= 0.001 { "volume-x" } else { "volume-2" }, 14., if sbx_vol <= 0.001 { t.c(t.red) } else { t.c(t.t2) }), t.c(t.s2))
                        .rounded(px(6.))
                        .on_click(cx.listener(|this, _, _, cx| {
                            let cur = this.store.sounds.soundbox_volume;
                            if cur > 0.001 {
                                this.soundbox_prev_volume = cur;
                                this.set_soundbox_volume(0.0);
                            } else {
                                let restored = this.soundbox_prev_volume.max(0.5);
                                this.set_soundbox_volume(restored);
                            }
                            cx.notify();
                        })),
                )
                .child(vol_steps)
                .child(
                    div()
                        .min_w(px(32.))
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t2))
                        .child(format!("{sbx_pct}%")),
                ),
        )
        .child(
            div()
                .text_size(crate::theme::fsz(10.5))
                .text_color(t.c(t.t3))
                .child(w.t("Clic droit : options", "Right-click: options")),
        )
}
