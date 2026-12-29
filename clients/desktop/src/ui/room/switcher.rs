//! The quick switcher.
use super::*;

/// Ctrl+K: action-first command palette — Friends (with immediate green Join button), live people in voice, rooms, spaces, and message search.
pub fn render_switcher(app: &RooftopApp, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    use crate::ui::SwitchChoice;
    let w = Words::new(app.store.lang);
    let mut list = div()
        .id("switcher-list")
        .flex()
        .flex_col()
        .gap(px(3.))
        .max_h(px(440.))
        .overflow_y_scroll();
    let choices = app.switcher_choices(cx);
    if choices.is_empty() {
        list = list.child(
            div()
                .px(px(10.))
                .py(px(12.))
                .text_size(crate::theme::fsz(13.))
                .text_color(t.c(t.t3))
                .child(w.t("Aucun ami ni salon trouvé", "No friend or room found")),
        );
    }

    let mut last_sec: &'static str = "";
    for (i, choice) in choices.into_iter().enumerate() {
        let sec = match &choice {
            SwitchChoice::Friend { .. } => "friends",
            SwitchChoice::VoiceMember { .. } => "voice_people",
            SwitchChoice::Room { .. } => "rooms",
            SwitchChoice::Space(..) => "spaces",
            SwitchChoice::Search(_) => "search",
        };
        if sec != last_sec {
            last_sec = sec;
            let title = match sec {
                "friends" => w.t("Amis", "Friends"),
                "voice_people" => w.t("En vocal maintenant", "In voice right now"),
                "rooms" => w.t("Salons", "Rooms"),
                "spaces" => w.t("Serveurs", "Servers"),
                _ => w.t("Messages", "Messages"),
            };
            list = list.child(
                div()
                    .px(px(8.))
                    .pt(if i == 0 { px(2.) } else { px(8.) })
                    .pb(px(2.))
                    .text_size(crate::theme::fsz(11.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t3))
                    .child(title),
            );
        }

        let row_el: AnyElement = match choice.clone() {
            SwitchChoice::Friend {
                id,
                name,
                room,
                base,
                online,
                status,
                avatar,
            } => {
                let av = app.resolve_avatar(avatar.as_deref(), true, &name);
                let st = status;
                let sub = if let Some(ref r) = room {
                    format!("{} · {r}", w.t("En vocal", "In voice"))
                } else if !online {
                    w.t("Hors ligne", "Offline").to_string()
                } else {
                    match st {
                        AvatarStatus::Away => w.status_away().to_string(),
                        AvatarStatus::Busy => w.status_busy().to_string(),
                        _ => w.status_online().to_string(),
                    }
                };
                let in_voice = room.is_some();
                let dm_id = id.clone();
                let dm_id_btn = id.clone();
                let join_info = room.map(|r| {
                    (
                        base.unwrap_or_else(|| app.place_url.lock().clone()),
                        r,
                    )
                });
                let click_choice = choice.clone();
                div()
                    .id(("switch-row", i))
                    .px(px(8.))
                    .py(px(6.))
                    .rounded(px(9.))
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .when(i == 0, |d| d.bg(t.c(t.s3)))
                    .hover(|s| s.bg(t.c(t.s3)))
                    .cursor_pointer()
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.take_switch_choice(click_choice.clone(), cx);
                            cx.notify();
                        }),
                    )
                    .child(render_avatar(av, 30., st, true, true, t.c(t.s2), t))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .child(
                                div()
                                    .truncate()
                                    .text_size(crate::theme::fsz(13.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t1))
                                    .child(name),
                            )
                            .child(
                                div()
                                    .truncate()
                                    .text_size(crate::theme::fsz(11.5))
                                    .text_color(if in_voice { t.c(t.green) } else { t.c(t.t3) })
                                    .child(sub),
                            ),
                    )
                    .when_some(join_info, |row, (jbase, jroom)| {
                        row.child(
                            div()
                                .id(("switch-join", i))
                                .h(px(26.))
                                .px(px(10.))
                                .rounded(px(7.))
                                .bg(t.c(t.green))
                                .hover(|s| s.opacity(0.9))
                                .flex_shrink_0()
                                .flex()
                                .items_center()
                                .gap(px(5.))
                                .cursor_pointer()
                                .text_size(crate::theme::fsz(11.5))
                                .font_weight(FontWeight::BOLD)
                                .text_color(rgb(0x06160C))
                                .on_mouse_down(
                                    MouseButton::Left,
                                    cx.listener(move |this, _, _, cx| {
                                        cx.stop_propagation();
                                        this.switcher_open = false;
                                        this.join_voice_in(
                                            &jbase,
                                            crate::ui::PendingVoice::Name(jroom.clone()),
                                        );
                                        cx.notify();
                                    }),
                                )
                                .child(icon("audio-lines", 12., rgb(0x06160C)))
                                .child(w.t("Rejoindre", "Join")),
                        )
                        .child(
                            div()
                                .id(("switch-dm", i))
                                .w(px(26.))
                                .h(px(26.))
                                .rounded(px(7.))
                                .bg(t.c(t.s1))
                                .border_1()
                                .border_color(t.hairline())
                                .hover(|s| s.bg(t.c(t.s2)))
                                .flex_shrink_0()
                                .flex()
                                .items_center()
                                .justify_center()
                                .cursor_pointer()
                                .tooltip(crate::ui::tooltip_pill(w.t("Envoyer un message", "Send a message"), t))
                                .on_mouse_down(
                                    MouseButton::Left,
                                    cx.listener(move |this, _, _, cx| {
                                        cx.stop_propagation();
                                        this.switcher_open = false;
                                        this.open_dm(&dm_id_btn);
                                        cx.notify();
                                    }),
                                )
                                .child(icon("message-square", 12., t.c(t.t2))),
                        )
                    })
                    .when(!in_voice, |row| {
                        row.child(
                            div()
                                .id(("switch-msg-pill", i))
                                .h(px(24.))
                                .px(px(8.))
                                .rounded(px(7.))
                                .bg(t.c(t.s1))
                                .border_1()
                                .border_color(t.hairline())
                                .flex_shrink_0()
                                .flex()
                                .items_center()
                                .gap(px(4.))
                                .text_size(crate::theme::fsz(11.))
                                .text_color(t.c(t.t2))
                                .on_mouse_down(
                                    MouseButton::Left,
                                    cx.listener(move |this, _, _, cx| {
                                        cx.stop_propagation();
                                        this.switcher_open = false;
                                        this.open_dm(&dm_id);
                                        cx.notify();
                                    }),
                                )
                                .child(icon("message-square", 11., t.c(t.t2)))
                                .child(w.t("Message", "Message")),
                        )
                    })
                    .into_any_element()
            }
            SwitchChoice::VoiceMember {
                name,
                room_id,
                room_name,
                status,
                avatar,
            } => {
                let av = app.resolve_avatar(avatar.as_deref(), false, &name);
                let rid_join = room_id.clone();
                let rid_row = room_id.clone();
                div()
                    .id(("switch-row", i))
                    .px(px(8.))
                    .py(px(6.))
                    .rounded(px(9.))
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .when(i == 0, |d| d.bg(t.c(t.s3)))
                    .hover(|s| s.bg(t.c(t.s3)))
                    .cursor_pointer()
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.switcher_open = false;
                            this.request_join_voice(&rid_row);
                            cx.notify();
                        }),
                    )
                    .child(render_avatar(av, 30., status, false, false, t.c(t.s2), t))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .child(
                                div()
                                    .truncate()
                                    .text_size(crate::theme::fsz(13.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t1))
                                    .child(name),
                            )
                            .child(
                                div()
                                    .truncate()
                                    .text_size(crate::theme::fsz(11.5))
                                    .text_color(t.c(t.green))
                                    .child(format!("{} {room_name}", w.t("dans", "in"))),
                            ),
                    )
                    .child(
                        div()
                            .id(("switch-vjoin", i))
                            .h(px(26.))
                            .px(px(10.))
                            .rounded(px(7.))
                            .bg(t.c(t.green))
                            .hover(|s| s.opacity(0.9))
                            .flex_shrink_0()
                            .flex()
                            .items_center()
                            .gap(px(5.))
                            .cursor_pointer()
                            .text_size(crate::theme::fsz(11.5))
                            .font_weight(FontWeight::BOLD)
                            .text_color(rgb(0x06160C))
                            .on_mouse_down(
                                MouseButton::Left,
                                cx.listener(move |this, _, _, cx| {
                                    cx.stop_propagation();
                                    this.switcher_open = false;
                                    this.request_join_voice(&rid_join);
                                    cx.notify();
                                }),
                            )
                            .child(icon("audio-lines", 12., rgb(0x06160C)))
                            .child(w.t("Rejoindre", "Join")),
                    )
                    .into_any_element()
            }
            SwitchChoice::Room {
                id,
                name,
                voice_count,
                friends_in,
                topic,
            } => {
                let rid_peek = id.clone();
                let rid_join = id.clone();
                let meta = if friends_in > 0 {
                    format!(
                        "{friends_in} {} · {voice_count} {}",
                        if friends_in == 1 { w.t("ami", "friend") } else { w.t("amis", "friends") },
                        w.t("en vocal", "in voice")
                    )
                } else if voice_count > 0 {
                    format!("{voice_count} {}", w.t("en vocal", "in voice"))
                } else if let Some(tp) = topic {
                    tp
                } else {
                    w.t("Salon ouvert", "Open room").to_string()
                };
                div()
                    .id(("switch-row", i))
                    .px(px(8.))
                    .py(px(6.))
                    .rounded(px(9.))
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .when(i == 0, |d| d.bg(t.c(t.s3)))
                    .hover(|s| s.bg(t.c(t.s3)))
                    .cursor_pointer()
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.switcher_open = false;
                            this.peek_room(&rid_peek);
                            cx.notify();
                        }),
                    )
                    .child(
                        div()
                            .w(px(28.))
                            .h(px(28.))
                            .rounded(px(8.))
                            .bg(if friends_in > 0 { t.ca(t.green, 0x22) } else { t.c(t.s1) })
                            .flex_shrink_0()
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(icon(
                                "volume-2",
                                14.,
                                if friends_in > 0 { t.c(t.green) } else { t.c(t.t3) },
                            )),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .child(
                                div()
                                    .truncate()
                                    .text_size(crate::theme::fsz(13.5))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(t.c(t.t1))
                                    .child(name),
                            )
                            .child(
                                div()
                                    .truncate()
                                    .text_size(crate::theme::fsz(11.5))
                                    .text_color(if friends_in > 0 { t.c(t.green) } else { t.c(t.t3) })
                                    .child(meta),
                            ),
                    )
                    .child(
                        div()
                            .id(("switch-rjoin", i))
                            .h(px(24.))
                            .px(px(9.))
                            .rounded(px(7.))
                            .bg(if voice_count > 0 { t.ca(t.green, 0x22) } else { t.c(t.s1) })
                            .border_1()
                            .border_color(if voice_count > 0 { t.ca(t.green, 0x66) } else { t.hairline() })
                            .hover(|s| s.bg(if voice_count > 0 { t.ca(t.green, 0x38) } else { t.c(t.s2) }))
                            .flex_shrink_0()
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .cursor_pointer()
                            .text_size(crate::theme::fsz(11.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(if voice_count > 0 { t.c(t.green) } else { t.c(t.t2) })
                            .on_mouse_down(
                                MouseButton::Left,
                                cx.listener(move |this, _, _, cx| {
                                    cx.stop_propagation();
                                    this.switcher_open = false;
                                    this.request_join_voice(&rid_join);
                                    cx.notify();
                                }),
                            )
                            .child(icon("audio-lines", 11., if voice_count > 0 { t.c(t.green) } else { t.c(t.t2) }))
                            .child(w.t("Rejoindre", "Join")),
                    )
                    .into_any_element()
            }
            SwitchChoice::Space(slug, name, recent) => {
                let click_choice = SwitchChoice::Space(slug, name.clone(), recent);
                div()
                    .id(("switch-row", i))
                    .px(px(8.))
                    .py(px(7.))
                    .rounded(px(8.))
                    .flex()
                    .items_center()
                    .gap(px(9.))
                    .when(i == 0, |d| d.bg(t.c(t.s3)))
                    .hover(|s| s.bg(t.c(t.s3)))
                    .cursor_pointer()
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.take_switch_choice(click_choice.clone(), cx);
                            cx.notify();
                        }),
                    )
                    .child(icon(if recent { "clock" } else { "house" }, 15., t.c(t.t3)))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(13.5))
                            .text_color(t.c(t.t1))
                            .child(format!(
                                "{name} · {}",
                                if recent { w.t("Récents", "Recent") } else { w.t("Tes serveurs", "Your servers") }
                            )),
                    )
                    .into_any_element()
            }
            SwitchChoice::Search(q) => {
                let click_choice = SwitchChoice::Search(q.clone());
                div()
                    .id(("switch-row", i))
                    .px(px(8.))
                    .py(px(7.))
                    .rounded(px(8.))
                    .flex()
                    .items_center()
                    .gap(px(9.))
                    .when(i == 0, |d| d.bg(t.c(t.s3)))
                    .hover(|s| s.bg(t.c(t.s3)))
                    .cursor_pointer()
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.take_switch_choice(click_choice.clone(), cx);
                            cx.notify();
                        }),
                    )
                    .child(icon("search", 15., t.c(t.t3)))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(13.5))
                            .text_color(t.c(t.t1))
                            .child(
                                format!(
                                    "{} « {q} » {}",
                                    w.t("Chercher", "Search messages for"),
                                    w.t("dans les messages", "")
                                )
                                .trim()
                                .to_string(),
                            ),
                    )
                    .into_any_element()
            }
        };
        list = list.child(row_el);
    }
    div()
        .id("switcher-backdrop")
        .absolute()
        .inset_0()
        .occlude()
        .bg(rgba(0x00000055))
        .flex()
        .justify_center()
        .pt(px(64.))
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(|this, _, _, cx| {
                cx.stop_propagation();
                this.switcher_open = false;
                cx.notify();
            }),
        )
        .on_mouse_down(
            MouseButton::Right,
            cx.listener(|this, _, _, cx| {
                cx.stop_propagation();
                this.switcher_open = false;
                cx.notify();
            }),
        )
        .child(
            div()
                .id("switcher")
                .relative()
                .occlude()
                .w(px(520.))
                .max_w(gpui::relative(0.94))
                .max_h(px(540.))
                .p(px(12.))
                .flex()
                .flex_col()
                .gap(px(8.))
                .rounded(px(14.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.hairline_strong())
                .shadow_lg()
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation())
                .child(
                    styled_text_input(
                        "switcher-field",
                        app.switcher_input.downgrade(),
                        w.t(
                            "Rechercher un ami, quelqu'un en vocal ou un salon…",
                            "Search a friend, someone in voice, or a room…",
                        ),
                        t.c(t.input_well),
                        t.hairline(),
                        t.c(t.t1),
                        t.c(t.t3),
                    )
                    .w_full()
                    .h(px(36.))
                    .py(px(8.))
                    .px(px(12.))
                    .rounded(px(9.))
                    .text_size(crate::theme::fsz(14.)),
                )
                .child(list)
                .child(crate::ui::menu::track_overlay_cutout(
                    app.overlay_cutouts.clone(),
                    14.0,
                )),
        )
        .into_any_element()
}
