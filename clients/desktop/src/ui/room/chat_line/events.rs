//! Lines that are events: the system, a wizz, a sound, a call.
use super::*;

/// A discreet line of the room's life: who came, left, was put out or banned.
pub(in super::super) fn system_event_line(
    app: &RooftopApp,
    m: &UnifiedMsg,
    hhmm: String,
    t: ThemeTokens,
    w: Words,
    a11y_on: bool,
    is_dm: bool,
    ev: &crate::protocol::SystemEvent,
) -> AnyElement {
    use crate::protocol::SystemEventKind;
    let (ico_name, ico_color) = match ev.kind {
        SystemEventKind::Join => ("arrow-right", t.c(t.green)),
        SystemEventKind::Leave => ("arrow-left", t.c(t.t3)),
        SystemEventKind::Kick => ("user-x", t.c(t.amber)),
        SystemEventKind::Ban => ("ban", t.c(t.red)),
        SystemEventKind::Move => ("arrow-right", t.c(t.accent_soft)),
        SystemEventKind::Pin => ("pin", t.c(t.accent_soft)),
        SystemEventKind::Unknown => ("info", t.c(t.t3)),
    };
    let label = if ev.kind == SystemEventKind::Unknown {
        m.text.clone()
    } else {
        ev.format(app.store.lang == crate::i18n::Lang::En)
    };
    return (
        div()
            .id(SharedString::from(format!("sysline-{}", m.id)))
            .role(gpui::Role::ListItem)
            .when(a11y_on, |el| el.aria_label(spoken_line(m, is_dm, w)))
            .flex_shrink_0()
            .w_full()
            .my(px(4.))
            .px(px(8.))
            .py(px(2.))
            .flex()
            .items_center()
            .justify_between()
            .gap(px(8.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .min_w_0()
                    .gap(px(7.))
                    .text_size(crate::theme::fsz(12.))
                    .text_color(t.c(t.t3))
                    .child(
                        div()
                            .flex_shrink_0()
                            .flex()
                            .items_center()
                            .child(icon(ico_name, 12., ico_color)),
                    )
                    .child(div().min_w_0().truncate().child(label)),
            )
            .when(!hhmm.is_empty(), |el| {
                el.child(
                    div()
                        .flex_shrink_0()
                        .text_size(crate::theme::fsz(10.5))
                        .text_color(t.ca(t.t3, 0x99))
                        .child(hhmm),
                )
            })
    )
    .into_any_element();
}

/// « X pinned a message to this channel. See all pinned messages. »: the first words lead to the
/// line pinned, the last ones open the panel of the pins.
pub(in super::super) fn pin_event_line(
    m: &UnifiedMsg,
    hhmm: String,
    t: ThemeTokens,
    w: Words,
    a11y_on: bool,
    is_dm: bool,
    ev: &crate::protocol::SystemEvent,
    target_id: &str,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let who = if m.author_name.trim().is_empty() { ev.target.clone() } else { m.author_name.clone() };
    let said = if is_dm {
        format!("{who} {}", w.t("a épinglé un message dans cette conversation.", "pinned a message to this conversation."))
    } else {
        format!("{who} {}", w.t("a épinglé un message dans ce salon.", "pinned a message to this channel."))
    };
    let pinned = m.reply.as_ref().map(|r| r.id);
    let (jump_target, all_target) = (target_id.to_string(), target_id.to_string());
    div()
        .id(SharedString::from(format!("pinline-{}", m.id)))
        .role(gpui::Role::ListItem)
        .when(a11y_on, |el| el.aria_label(spoken_line(m, is_dm, w)))
        .flex_shrink_0()
        .w_full()
        .my(px(4.))
        .px(px(8.))
        .py(px(2.))
        .flex()
        .items_center()
        .justify_between()
        .gap(px(8.))
        .child(
            div()
                .flex()
                .items_center()
                .flex_wrap()
                .min_w_0()
                .gap(px(5.))
                .text_size(crate::theme::fsz(12.))
                .text_color(t.c(t.t2))
                .child(div().flex_shrink_0().flex().items_center().mr(px(2.)).child(icon("pin", 12., t.c(t.accent_soft))))
                .child(
                    div()
                        .id(SharedString::from(format!("pinline-go-{}", m.id)))
                        .when(pinned.is_some(), |el| el.cursor_pointer().hover(|s| s.text_color(t.c(t.t1)).underline()))
                        .when_some(pinned, |el, id| {
                            el.tip_button(w.t("Aller au message", "Jump to message"), t).on_click(cx.listener(move |this, _, _, cx| {
                                if is_dm {
                                    this.jump_to_dm_line(&jump_target, id);
                                } else {
                                    this.open_message(&jump_target, id);
                                }
                                cx.notify();
                            }))
                        })
                        .child(said),
                )
                .child(
                    div()
                        .id(SharedString::from(format!("pinline-all-{}", m.id)))
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Voir tous les messages épinglés.", "See all pinned messages."))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .cursor_pointer()
                        .hover(|s| s.underline())
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if is_dm {
                                this.open_dm_pins_list(&all_target);
                            } else {
                                this.open_pins_list(&all_target);
                            }
                            cx.notify();
                        }))
                        .child(w.t("Voir tous les messages épinglés.", "See all pinned messages.")),
                ),
        )
        .when(!hhmm.is_empty(), |el| {
            el.child(div().flex_shrink_0().text_size(crate::theme::fsz(10.5)).text_color(t.ca(t.t3, 0x99)).child(hhmm))
        })
        .into_any_element()
}

/// A wizz, as a line across the thread.
pub(in super::super) fn wizz_line(
    m: &UnifiedMsg,
    hhmm: String,
    t: ThemeTokens,
    w: Words,
    a11y_on: bool,
    is_dm: bool,
) -> AnyElement {
    let label = if m.is_mine {
        w.t("Tu as envoyé un wizz", "You sent a nudge").to_string()
    } else if is_dm {
        format!(
            "{} {}",
            m.author_name,
            w.t("t'a envoyé un wizz", "sent you a nudge")
        )
    } else {
        format!(
            "{} {}",
            m.author_name,
            w.t("a envoyé un wizz", "sent a nudge")
        )
    };
    return (
        div()
            .id(SharedString::from(format!("wizzline-{}", m.id)))
            .role(gpui::Role::ListItem)
            .when(a11y_on, |el| el.aria_label(spoken_line(m, is_dm, w)))
            .flex_shrink_0()
            .w_full()
            .my(px(10.))
            .flex()
            .items_center()
            .gap(px(10.))
            .child(div().flex_1().h(px(1.)).bg(t.c(t.s3)))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_size(crate::theme::fsz(12.5))
                    .text_color(t.c(t.t3))
                    .child(icon("zap", 13., t.c(t.accent_soft)))
                    .child(label)
                    .child(
                        div()
                            .text_size(crate::theme::fsz(11.))
                            .text_color(t.c(t.t3))
                            .child(hhmm),
                    ),
            )
            .child(div().flex_1().h(px(1.)).bg(t.c(t.s3)))
    )
    .into_any_element();
}

/// A sound played to the room, as a line across the thread.
pub(in super::super) fn sound_line(
    app: &RooftopApp,
    m: &UnifiedMsg,
    t: ThemeTokens,
    w: Words,
    a11y_on: bool,
    is_dm: bool,
    snd: &PlayedSound,
) -> AnyElement {
    let mid = m.id;
    let (em, snd_label) = snd.display_parts(app.store.lang == crate::i18n::Lang::En);
    let label = format!(
        "{} {} {em} {snd_label}",
        if m.is_mine {
            w.t("Tu as joué", "You played")
        } else {
            m.author_name.as_str()
        },
        if m.is_mine { "" } else { w.t("a joué", "played") },
    );
    return (
        div()
            .id(SharedString::from(format!("sndline-{mid}")))
            .role(gpui::Role::ListItem)
            .when(a11y_on, |el| el.aria_label(spoken_line(m, is_dm, w)))
            .flex_shrink_0()
            .w_full()
            .my(px(8.))
            .flex()
            .items_center()
            .gap(px(10.))
            .child(div().flex_1().h(px(1.)).bg(t.c(t.s3)))
            .child(
                div()
                    .px_2()
                    .py(px(2.))
                    .rounded_full()
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .text_size(crate::theme::fsz(12.5))
                    .text_color(t.c(t.t3))
                    .child(label),
            )
            .child(div().flex_1().h(px(1.)).bg(t.c(t.s3)))
    )
    .into_any_element();
}

/// A call of the conversation, taken or missed, as a pill across the thread.
pub(in super::super) fn call_event_line(
    app: &RooftopApp,
    m: &UnifiedMsg,
    t: ThemeTokens,
    w: Words,
    a11y_on: bool,
    is_dm: bool,
    text_channel_id: &String,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let is_missed = m.call_missed;
    let label = if is_missed {
        w.t("Appel manqué", "Missed call").to_string()
    } else if let Some(dur) = m.call_duration_sec {
        let h = dur / 3600;
        let mins = (dur % 3600) / 60;
        let secs = dur % 60;
        let fmt = if w.lang == crate::i18n::Lang::En {
            if h > 0 {
                format!("{h}h {mins}m")
            } else if mins > 0 {
                if secs > 0 { format!("{mins}m {secs}s") } else { format!("{mins}m") }
            } else {
                format!("{secs}s")
            }
        } else if h > 0 {
            format!("{h} h {mins} min")
        } else if mins > 0 {
            if secs > 0 { format!("{mins} min {secs} s") } else { format!("{mins} min") }
        } else {
            format!("{secs} s")
        };
        format!("{} · {fmt}", w.t("Appel terminé", "Call ended"))
    } else if m.text.trim().is_empty() || m.text.trim() == "📞" {
        call_started(m, w)
    } else {
        m.text.clone()
    };
    let in_this_dm_call_alone = is_dm
        && app.active_voice_is_home
        && app.active_voice_channel.as_deref() == Some(text_channel_id.as_str())
        && app.home_calls.get(text_channel_id.as_str()).map(|p| p.len()).unwrap_or(0) <= 1;
    let call_target = text_channel_id.clone();
    let ring_target = text_channel_id.clone();
    let ico_color = if is_missed { t.c(t.red) } else { t.c(t.green) };
    let txt_color = if is_missed { t.c(t.red) } else { t.c(t.t3) };
    let mut pill = div()
        .flex()
        .items_center()
        .gap(px(6.))
        .text_size(crate::theme::fsz(12.5))
        .text_color(txt_color)
        .child(icon("phone", 12., ico_color))
        .child(label);
    if is_missed && is_dm {
        pill = pill.child(
            div()
                .id(SharedString::from(format!("callback-{}", m.id)))
                .ml(px(4.))
                .px(px(8.))
                .py(px(2.))
                .rounded(px(6.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.hairline())
                .text_size(crate::theme::fsz(11.5))
                .text_color(t.c(t.t1))
                .cursor_pointer()
                .hover(|s| s.bg(t.c(t.s3)))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.start_dm_call(&call_target);
                    cx.notify();
                }))
                .child(w.t("Rappeler", "Call back")),
        );
    } else if !is_missed && m.call_duration_sec.is_none() && in_this_dm_call_alone {
        pill = pill.child(
            div()
                .id(SharedString::from(format!("rering-{}", m.id)))
                .ml(px(4.))
                .px(px(8.))
                .py(px(2.))
                .rounded(px(6.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.hairline())
                .text_size(crate::theme::fsz(11.5))
                .text_color(t.c(t.t1))
                .cursor_pointer()
                .hover(|s| s.bg(t.c(t.s3)))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.ring_dm_call(&ring_target);
                    cx.notify();
                }))
                .child(w.t("Sonner", "Ring again")),
        );
    }
    return (
        div()
            .id(SharedString::from(format!("callline-{}", m.id)))
            .role(gpui::Role::ListItem)
            .when(a11y_on, |el| el.aria_label(spoken_line(m, is_dm, w)))
            .flex_shrink_0()
            .w_full()
            .my(px(8.))
            .flex()
            .items_center()
            .gap(px(10.))
            .child(div().flex_1().h(px(1.)).bg(t.c(t.s3)))
            .child(pill)
            .child(div().flex_1().h(px(1.)).bg(t.c(t.s3)))
    )
    .into_any_element();
}
