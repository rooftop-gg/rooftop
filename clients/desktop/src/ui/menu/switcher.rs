//! Going to another room, from the name of the one on screen.

use gpui::{AnyElement, Context, Div, FontWeight, SharedString, div, img, prelude::*, px};

use crate::{
    assets::icon,
    i18n::Words,
    protocol::{Channel, Member},
    theme::ThemeTokens,
    ui::{ActiveView, RooftopApp, motion},
};
use super::pieces::{Card, menu_sec, menu_sep};

pub(super) fn switcher(
    app: &RooftopApp,
    mut card: Card,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    card = card.child(
        div()
            .px(px(10.))
            .pt(px(6.))
            .pb(px(7.))
            .mb(px(2.))
            .border_b_1()
            .border_color(t.c(t.border_subtle))
            .flex()
            .items_center()
            .child(
                div()
                    .text_size(crate::theme::fsz(11.))
                    .font_weight(FontWeight::BOLD)
                    .text_color(t.c(t.t2))
                    .child(w.t("CHANGER DE SALON", "SWITCH ROOM")),
            ),
    );

    let (favs, others): (Vec<_>, Vec<_>) =
        app.sorted_voice_channels().into_iter().partition(|ch| app.is_room_pinned(&ch.id));

    if !favs.is_empty() {
        card = card.child(menu_sec(w.t("Favoris", "Favorites"), t));
        for ch in &favs {
            card = card.child(row(app, ch, true, w, t, cx));
        }
        if !others.is_empty() {
            card = card.child(menu_sep(t)).child(menu_sec(w.t("Autres salons", "Other rooms"), t));
        }
    }
    for ch in &others {
        card = card.child(row(app, ch, false, w, t, cx));
    }

    card
}

/// One room: its name, whether one is there, who is in voice.
fn row(
    app: &RooftopApp,
    ch: &Channel,
    is_fav: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let viewing_here =
        matches!(&app.active_view, ActiveView::Room { channel_id, .. } if channel_id == &ch.id);
    let in_voice_here = !app.active_voice_is_home
        && app.active_voice_channel.as_deref() == Some(ch.id.as_str());
    let mut occupants: Vec<_> = app
        .members
        .values()
        .filter(|m| m.voice.as_ref().map(|v| v.channel.as_str()) == Some(ch.id.as_str()))
        .cloned()
        .collect();
    occupants.sort_by(|a, b| {
        let a_me = app.me.as_deref() == Some(a.id.as_str());
        let b_me = app.me.as_deref() == Some(b.id.as_str());
        b_me.cmp(&a_me)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.id.cmp(&b.id))
    });
    let voice_count = occupants.len();
    let name_color = if in_voice_here {
        t.c(t.green)
    } else if viewing_here {
        t.c(t.t1)
    } else {
        t.c(t.t2)
    };
    let cid_open = ch.id.clone();

    let mut row = div()
        .id(SharedString::from(format!("room-switch-row-{}", ch.id)))
        .w_full()
        .px(px(8.))
        .py(px(7.))
        .rounded(px(9.))
        .when(in_voice_here, |el| {
            el.bg(t.ca(t.green, 0x14))
                .border_1()
                .border_color(t.ca(t.green, 0x48))
        })
        .when(viewing_here && !in_voice_here, |el| el.bg(t.c(t.chosen)))
        .hover(|s| s.bg(t.c(t.s3)))
        .transitions(motion::tr_menu_row)
        .cursor_pointer()
        .flex()
        .items_center()
        .gap(px(8.))
        .on_click(cx.listener(move |this, _, _, cx| {
            cx.stop_propagation();
            this.close_menu();
            this.peek_room(&cid_open);
            cx.notify();
        }))
        .child(
            div().flex_shrink_0().child(if is_fav {
                icon("star", 13., t.c(t.amber))
            } else if in_voice_here {
                icon("audio-lines", 13., t.c(t.green))
            } else {
                icon(
                    "volume-2",
                    13.,
                    if voice_count > 0 { t.c(t.green) } else { t.c(t.t3) },
                )
            }),
        )
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap(px(6.))
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .text_size(crate::theme::fsz(13.))
                        .font_weight(if viewing_here || in_voice_here {
                            FontWeight::SEMIBOLD
                        } else {
                            FontWeight::MEDIUM
                        })
                        .text_color(name_color)
                        .child(ch.name.clone()),
                )
                .when(in_voice_here, |el| {
                    el.child(
                        div()
                            .flex_shrink_0()
                            .px(px(5.))
                            .py(px(1.))
                            .rounded_full()
                            .bg(t.ca(t.green, 0x22))
                            .border_1()
                            .border_color(t.ca(t.green, 0x52))
                            .text_size(crate::theme::fsz(10.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.green))
                            .child(w.t("En vocal", "In voice")),
                    )
                }),
        );

    if voice_count > 0 {
        row = row.child(people(app, &occupants, t));
    }

    row.when(viewing_here, |el| {
        el.child(div().flex_shrink_0().child(icon("check", 13., t.c(t.accent_soft))))
    })
    .into_any_element()
}

/// The first three faces in voice, and how many they are.
fn people(app: &RooftopApp, occupants: &[Member], t: ThemeTokens) -> Div {
    let mut stack = div().flex_shrink_0().flex().items_center();
    for (idx, m) in occupants.iter().take(3).enumerate() {
        let av = app.resolve_avatar(m.avatar.as_deref(), false, &m.name);
        let initial = m
            .name
            .trim()
            .chars()
            .next()
            .map(|c| c.to_uppercase().to_string())
            .unwrap_or_else(|| "?".to_string());
        let mut dot = div()
            .w(px(18.))
            .h(px(18.))
            .flex_shrink_0()
            .rounded_full()
            .overflow_hidden()
            .bg(t.c(t.s3))
            .border_1()
            .border_color(t.c(t.s2))
            .flex()
            .items_center()
            .justify_center()
            .when(idx > 0, |el| el.ml(px(-5.)));
        dot = match av {
            Some(im) => dot.child(img(im).size_full().rounded_full()),
            None => dot
                .text_size(crate::theme::fsz(9.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t2))
                .child(initial),
        };
        stack = stack.child(dot);
    }

    div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(5.))
        .child(stack)
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(3.))
                .child(div().w(px(6.)).h(px(6.)).rounded_full().bg(t.c(t.green)))
                .child(
                    div()
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.green))
                        .child(occupants.len().to_string()),
                ),
        )
}
