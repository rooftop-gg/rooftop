//! Who watches a shared screen.

use gpui::{
    Context, Div, FontWeight, MouseButton, MouseDownEvent, SharedString, Stateful, Window, div,
    prelude::*, px,
};

use crate::{
    assets::icon,
    i18n::Words,
    protocol::Member,
    theme::ThemeTokens,
    ui::{RooftopApp, chrome::{AvatarStatus, render_avatar}},
};
use super::{MenuKind, pieces::Card};

pub(super) fn viewers(
    app: &RooftopApp,
    mut card: Card,
    streamer_id: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let viewers = app.viewers_for_stream(streamer_id);
    let count = viewers.len();
    card = card.child(
        div()
            .px(px(10.))
            .py(px(7.))
            .mb(px(4.))
            .border_b_1()
            .border_color(t.c(t.border_subtle))
            .flex()
            .items_center()
            .justify_between()
            .gap(px(8.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(7.))
                    .child(icon("eye", 13., t.c(t.t2)))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t1))
                            .child(w.t("Spectateurs", "Viewers")),
                    ),
            )
            .child(
                div()
                    .px(px(7.))
                    .py(px(1.5))
                    .rounded_full()
                    .bg(t.ca(t.accent, 0x26))
                    .border_1()
                    .border_color(t.ca(t.accent_soft, 0x55))
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(FontWeight::BOLD)
                    .text_color(t.c(t.accent_soft))
                    .child(count.to_string()),
            ),
    );
    if viewers.is_empty() {
        return card.child(
            div()
                .px(px(10.))
                .py(px(14.))
                .flex()
                .flex_col()
                .items_center()
                .justify_center()
                .gap(px(6.))
                .child(icon("eye-off", 16., t.c(t.t3)))
                .child(
                    div()
                        .text_size(crate::theme::fsz(11.5))
                        .text_color(t.c(t.t3))
                        .child(w.t("Personne ne regarde pour l'instant", "No one watching yet")),
                ),
        );
    }
    let mut list = div()
        .id("msv-list")
        .flex()
        .flex_col()
        .gap(px(2.))
        .when(count > 6, |el| el.max_h(px(248.)).overflow_y_scroll());
    for (vidx, (vid, vname, vavatar)) in viewers.into_iter().enumerate() {
        list = list.child(viewer(app, vidx, vid, vname, vavatar.as_deref(), w, t, cx));
    }
    card.child(list)
}

/// Someone watching: their face, their name, how they are. A click opens their menu, or writes to a friend.
#[allow(clippy::too_many_arguments)]
fn viewer(
    app: &RooftopApp,
    vidx: usize,
    vid: String,
    vname: String,
    avatar: Option<&str>,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let is_me = vid == "self"
        || app.me.as_deref() == Some(vid.as_str())
        || app.home_me.as_deref() == Some(vid.as_str());
    let member = app.members.get(&vid);
    let av_img = if is_me {
        app.my_avatar_image()
    } else {
        app.resolve_avatar(avatar, app.active_voice_is_home || member.is_none(), &vname)
    };
    let is_speaking = app.is_speaking(&vid, is_me);
    let room = app.active_voice_channel.clone().filter(|_| !app.active_voice_is_home && !is_me && member.is_some());
    let is_friend = !is_me && app.friends.iter().any(|f| f.id == vid);
    let viewer_status = if is_me {
        app.presence_for_self().status
    } else if let Some(m) = member {
        app.presence_for_member(m).status
    } else if let Some(f) = app.friends.iter().find(|f| f.id == vid) {
        app.presence_for_friend(f).status
    } else {
        AvatarStatus::Online
    };
    let row = div()
        .id(SharedString::from(format!("msv-row-{vidx}-{vid}")))
        .px_2()
        .py(px(6.))
        .rounded(px(8.))
        .hover(|s| s.bg(t.c(t.s3)))
        .flex()
        .items_center()
        .justify_between()
        .gap(px(8.))
        .when(room.is_some() || is_friend, |el| el.cursor_pointer())
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap(px(8.))
                .child(render_avatar(av_img, 24., viewer_status, is_speaking, false, t.c(t.s2), t))
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .text_size(crate::theme::fsz(12.5))
                        .font_weight(if is_me || is_speaking {
                            FontWeight::SEMIBOLD
                        } else {
                            FontWeight::MEDIUM
                        })
                        .text_color(t.c(t.t1))
                        .child(vname),
                ),
        )
        .when_some(state(member, is_me, is_speaking, w, t), |el, badge| el.child(badge));

    if let Some(channel_id) = room {
        let open = move |this: &mut RooftopApp, ev: &MouseDownEvent, _: &mut Window, cx: &mut Context<RooftopApp>| {
            cx.stop_propagation();
            let kind = MenuKind::Member { member_id: vid.clone(), channel_id: channel_id.clone() };
            this.open_menu_at(format!("member-{vid}"), kind, ev.position, false);
            cx.notify();
        };
        return row
            .on_mouse_down(MouseButton::Left, cx.listener(open.clone()))
            .on_mouse_down(MouseButton::Right, cx.listener(open));
    }
    if is_friend {
        return row.on_mouse_down(
            MouseButton::Left,
            cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.close_menu();
                this.open_dm(&vid);
                cx.notify();
            }),
        );
    }
    row
}

/// « Vous », « Parle », or the microphone and the headphones they cut.
fn state(
    member: Option<&Member>,
    is_me: bool,
    is_speaking: bool,
    w: Words,
    t: ThemeTokens,
) -> Option<Div> {
    let pill = |colour: u32| {
        div()
            .flex_shrink_0()
            .px(px(6.))
            .py(px(1.5))
            .rounded_full()
            .bg(t.ca(colour, 0x22))
            .text_size(crate::theme::fsz(10.))
            .font_weight(FontWeight::SEMIBOLD)
    };
    if is_me {
        return Some(pill(t.accent).text_color(t.c(t.accent_soft)).child(w.t("Vous", "You")));
    }
    if is_speaking {
        return Some(
            pill(t.green)
                .border_1()
                .border_color(t.ca(t.green, 0x48))
                .flex()
                .items_center()
                .gap(px(4.))
                .text_color(t.c(t.green))
                .child(div().w(px(5.)).h(px(5.)).rounded_full().bg(t.c(t.green)))
                .child(w.t("Parle", "Speaking")),
        );
    }
    let voice = member.and_then(|m| m.voice.as_ref())?;
    let cut = |ico: &str| icon(ico, 11., t.c(t.red_hi));
    (voice.deafened || voice.muted).then(|| {
        div()
            .flex_shrink_0()
            .flex()
            .items_center()
            .gap(px(3.))
            .child(cut("mic-off"))
            .when(voice.deafened, |el| el.child(cut("headphone-off")))
    })
}
