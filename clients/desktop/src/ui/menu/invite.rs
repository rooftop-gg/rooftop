//! Inviting: friends into a room, a link to copy, or a room to bring someone into.

use gpui::{Context, Div, FontWeight, SharedString, Stateful, div, prelude::*, px};

use crate::{
    home::FriendPerson,
    i18n::Words,
    protocol::{Channel, Member},
    theme::ThemeTokens,
    ui::{RooftopApp, chrome::render_avatar},
};
use super::pieces::{Card, RowSpec, menu_row, menu_sec, menu_sep};

/// « Inviter dans Le Salon ».
pub(super) fn into_room(name: &str, w: Words) -> String {
    format!("{} {name}", w.t("Inviter dans", "Invite to"))
}

/// Whether I may bring someone into this room.
fn may_invite(app: &RooftopApp, c: &Channel) -> bool {
    !crate::protocol::is_afk_room(&c.name) && (c.no_invite != Some(true) || app.can_manage_room(c))
}

/// The friends to invite into this room, and its link; the server's own when the room takes nobody in.
pub(super) fn invite(
    app: &RooftopApp,
    mut card: Card,
    room_id: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let ch = app.channels.iter().find(|c| c.id == room_id);
    let room = ch.is_none_or(|c| may_invite(app, c)).then_some(room_id);

    let mut friends: Vec<_> = app.friends.iter().filter(|f| !f.official).collect();
    if !friends.is_empty() {
        let title = match room {
            Some(_) => into_room(ch.map(|c| c.name.as_str()).unwrap_or("Vocal"), w),
            None => w.t("Inviter des amis", "Invite friends").to_string(),
        };
        friends.sort_by(|a, b| {
            (!a.online)
                .cmp(&(!b.online))
                .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
        });
        let mut list = div()
            .id("minv-scroll")
            .max_h(px(300.))
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .gap(px(2.));
        for f in friends.into_iter().take(30) {
            list = list.child(friend_row(app, f, room, w, t, cx));
        }
        card = card.child(menu_sec(&title, t)).child(list).child(menu_sep(t));
    }

    let link = room.map(|c| app.room_invite_url(c)).unwrap_or_else(|| app.server_invite_url());
    let streamer = app.is_streamer_mode_active();
    card.child(menu_row(
        RowSpec::new(
            "minv-room",
            if streamer {
                w.t("Lien masqué (Mode Streamer)", "Link hidden (Streamer Mode)")
            } else if room.is_some() {
                w.t("Copier le lien du salon", "Copy room link")
            } else {
                w.t("Copier le lien", "Copy link")
            },
        )
        .ico(if streamer { "eye-off" } else { "link" })
        .disabled(streamer),
        t,
        move |this, _, cx| {
            if this.is_streamer_mode_active() {
                return;
            }
            cx.write_to_clipboard(gpui::ClipboardItem::new_string(link.clone()));
            this.play_ui_cue("tick");
            this.push_toast(Words::new(this.store.lang).copied());
            this.close_menu();
        },
        cx,
    ))
    .child(menu_row(
        RowSpec::new("minv-friend", w.t("Copier mon lien d'ami", "Copy my friend link")).ico("user-plus"),
        t,
        |this, _, cx| {
            this.copy_my_friend_link(cx);
            this.close_menu();
        },
        cx,
    ))
}

/// A friend and the button that invites them, or says they just were.
fn friend_row(
    app: &RooftopApp,
    f: &FriendPerson,
    room: Option<&str>,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let fid = f.id.clone();
    let owned_room = room.map(str::to_string);
    let invited_now = app.is_friend_recently_invited(&fid);
    let av = app.resolve_avatar(f.avatar.as_deref(), true, &f.name);
    div()
        .id(SharedString::from(format!("minv-f-{fid}")))
        .h(px(36.))
        .px(px(8.))
        .rounded(px(7.))
        .hover(|s| s.bg(t.c(t.s2)))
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
                .gap(px(8.))
                .child(render_avatar(
                    av,
                    24.,
                    app.presence_for_friend(f).status,
                    false,
                    false,
                    t.c(t.s1),
                    t,
                ))
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .text_xs()
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(t.c(t.t1))
                        .child(f.name.clone()),
                ),
        )
        .child(
            div()
                .id(SharedString::from(format!("minv-b-{fid}")))
                .role(gpui::Role::Button)
                .aria_label(if invited_now {
                    w.t("Invité", "Invited")
                } else {
                    w.t("Inviter", "Invite")
                })
                .flex_shrink_0()
                .h(px(24.))
                .px(px(9.))
                .rounded(px(6.))
                .bg(if invited_now {
                    gpui::Background::from(t.ca(t.green, 0x24))
                } else {
                    t.btn_soft_bg()
                })
                .border_1()
                .border_color(if invited_now { t.ca(t.green, 0x66) } else { t.hairline_strong() })
                .flex()
                .items_center()
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(if invited_now { t.c(t.green) } else { t.c(t.t1) })
                .when(!invited_now, |el| el.cursor_pointer().hover(|s| s.bg(t.btn_soft_hover_bg())))
                .on_click(cx.listener(move |this, _, _, cx| {
                    if !this.is_friend_recently_invited(&fid) {
                        this.send_room_invite_dm(&fid, owned_room.as_deref());
                        cx.notify();
                    }
                }))
                .child(if invited_now {
                    w.t("Invité", "Invited")
                } else {
                    w.t("Inviter", "Invite")
                }),
        )
}

/// The room to bring a friend into, when one is in none.
pub(super) fn choose_room(
    app: &RooftopApp,
    mut card: Card,
    fid: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    card = card.child(menu_sec(w.t("Inviter dans un salon", "Invite to a room"), t));
    let rooms: Vec<_> = app.channels.iter().filter(|c| may_invite(app, c)).collect();
    if rooms.is_empty() {
        return card.child(
            div()
                .px(px(12.))
                .py(px(8.))
                .text_size(crate::theme::fsz(12.))
                .text_color(t.c(t.t3))
                .child(w.t("Aucun salon disponible pour le moment.", "No room available right now.")),
        );
    }
    for ch in rooms {
        let cid = ch.id.clone();
        let to_id = fid.to_string();
        let in_voice = |m: &&Member| m.voice.as_ref().is_some_and(|v| v.channel == ch.id);
        let count = app.members.values().filter(in_voice).count();
        let mut spec = RowSpec::new(format!("dm-inv-room-{}", ch.id), ch.name.clone()).ico("audio-lines");
        if count > 0 {
            spec = spec.hint(format!("{count} {}", w.t("en vocal", "in voice")));
        }
        card = card.child(menu_row(
            spec,
            t,
            move |this, _, _| {
                if matches!(this.conn_status, crate::net::ConnStatus::Online) {
                    this.send_room_invite_dm(&to_id, Some(&cid));
                }
                this.close_menu();
            },
            cx,
        ));
    }
    card
}
