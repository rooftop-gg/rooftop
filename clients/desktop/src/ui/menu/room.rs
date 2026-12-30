//! A room's menu: going in, what is read, its settings.

use gpui::{Context, prelude::*};

use crate::{
    i18n::Words,
    protocol::Channel,
    theme::ThemeTokens,
    ui::{RooftopApp, room::local_date_and_hhmm},
};
use super::{MenuSub, OpenMenu, pieces::{Card, RowSpec, menu_head_icon, menu_row, menu_sec, menu_sep, menu_sub_row}};

pub(super) fn room(
    app: &RooftopApp,
    mut card: Card,
    cid: &str,
    menu: &OpenMenu,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let Some(ch) = app.channels.iter().find(|c| c.id == cid) else {
        return card;
    };
    let ico = if ch.kind == "text" { "hash" } else { "volume-2" };
    card = card.child(menu_head_icon(ico, ch.name.clone(), ch.topic.clone(), t));
    card = way_in(app, card, ch, w, t, cx);
    card = link(app, card, ch, w, t, cx);
    card = read(app, card.child(menu_sep(t)), ch, w, t, cx);
    card = muted(app, card.child(menu_sep(t)), ch, w, t, cx);

    let id_set = ch.id.clone();
    card = card.child(menu_row(
        RowSpec::new("mr-settings", w.t("Réglages du salon", "Room settings")).ico("settings"),
        t,
        move |this, _, cx| {
            this.close_menu();
            this.open_room_settings(&id_set, cx);
        },
        cx,
    ));
    if app.can_reorder_channels() {
        let id_clone = ch.id.clone();
        card = card.child(menu_row(
            RowSpec::new("mr-clone", w.t("Dupliquer le salon", "Duplicate channel")).ico("copy"),
            t,
            move |this, _, _| {
                this.clone_channel(&id_clone);
                this.close_menu();
            },
            cx,
        ));
    }
    let can_edit_room_image = app.may_edit_room_image(ch);
    let can_mod_room = app.can_manage_room(ch);
    if can_edit_room_image || can_mod_room {
        card = lead(card, ch, can_edit_room_image, can_mod_room, w, t, cx);
    }
    if app.may_delete_room(ch) {
        card = delete(card.child(menu_sep(t)), ch, menu.armed("del-room"), w, t, cx);
    }
    card
}

/// Joining, leaving, or only reading.
fn way_in(
    app: &RooftopApp,
    card: Card,
    ch: &Channel,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let peek = |id: &str, label: &str, ico: &str, cx: &mut Context<RooftopApp>| {
        let cid = ch.id.clone();
        menu_row(
            RowSpec::new(id, label).ico(ico),
            t,
            move |this, _, _| {
                this.peek_room(&cid);
                this.close_menu();
            },
            cx,
        )
    };
    if ch.kind == "text" {
        return card.child(peek("mr-open", w.t("Ouvrir", "Open"), "hash", cx));
    }
    let in_this = app.active_voice_channel.as_deref() == Some(ch.id.as_str()) && !app.active_voice_is_home;
    if in_this {
        card.child(menu_row(
            RowSpec::new("mr-leave", w.t("Quitter le vocal", "Leave voice")).ico("hang-up").danger(),
            t,
            |this, _, _| {
                this.leave_voice();
                this.close_menu();
            },
            cx,
        ))
    } else {
        let id_j = ch.id.clone();
        card.child(menu_row(
            RowSpec::new("mr-join", w.t("Rejoindre", "Join")).ico("audio-lines"),
            t,
            move |this, _, _| {
                this.request_join_voice(&id_j);
                this.close_menu();
            },
            cx,
        ))
    }
}

/// The room's link to copy, hidden while one is streaming.
fn link(
    app: &RooftopApp,
    card: Card,
    ch: &Channel,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let link_url = app.room_invite_url(&ch.id);
    if link_url.is_empty() {
        return card;
    }
    let streamer = app.is_streamer_mode_active();
    let label = if streamer {
        w.t("Lien masqué (Mode Streamer)", "Link hidden (Streamer Mode)")
    } else {
        w.t("Copier le lien", "Copy link")
    };
    card.child(menu_row(
        RowSpec::new("mr-copy-link", label)
            .ico(if streamer { "eye-off" } else { "link" })
            .disabled(streamer),
        t,
        move |this, _, cx| {
            if this.is_streamer_mode_active() {
                return;
            }
            cx.write_to_clipboard(gpui::ClipboardItem::new_string(link_url.clone()));
            this.push_toast(Words::new(this.store.lang).copied());
            this.close_menu();
        },
        cx,
    ))
}

/// Read without opening it, or the whole place.
fn read(
    app: &RooftopApp,
    card: Card,
    ch: &Channel,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let id_r = ch.id.clone();
    let room_new = app.room_has_new(&ch.id) || app.room_mention_count(&ch.id) > 0;
    card.child(menu_row(
        RowSpec::new("mr-read", w.t("Marquer comme lu", "Mark as read")).ico("check").disabled(!room_new),
        t,
        move |this, _, _| {
            this.mark_room_read(&id_r);
            this.close_menu();
        },
        cx,
    ))
    .child(menu_row(
        RowSpec::new("mr-read-all", w.t("Tout marquer comme lu", "Mark all as read"))
            .ico("check")
            .disabled(!app.any_room_unread()),
        t,
        |this, _, _| {
            this.mark_all_rooms_read();
            this.close_menu();
        },
        cx,
    ))
}

/// A muted room says until when and turns back on here; an unmuted room offers timed/permanent mute.
fn muted(
    app: &RooftopApp,
    card: Card,
    ch: &Channel,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
    let cut_until = app.store.room_cut_until(&ch.id, now_ms);
    if cut_until.is_none() && app.room_notify_now(&ch.id).as_deref() != Some("muted") {
        return card.child(menu_sub_row(
            app,
            RowSpec::new("mr-mute", w.t("Couper le salon", "Mute channel")).ico("bell-off"),
            MenuSub::MuteRoom(ch.id.clone()),
            t,
            cx,
        ));
    }
    let mut spec =
        RowSpec::new("mr-unmute", w.t("Réactiver les notifications", "Unmute notifications")).ico("bell");
    if let Some((date, hhmm)) = cut_until.and_then(local_date_and_hhmm) {
        let when = if date == chrono::Local::now().date_naive() {
            hhmm
        } else {
            format!("{} {hhmm}", w.t("demain", "tomorrow"))
        };
        spec = spec.hint(format!("{} {when}", w.t("Muet jusqu'à", "Muted until")));
    }
    let id_unmute = ch.id.clone();
    card.child(menu_row(
        spec,
        t,
        move |this, _, _| {
            this.unmute_room(&id_unmute);
            this.close_menu();
        },
        cx,
    ))
}

pub(super) fn room_notify(
    app: &RooftopApp,
    mut card: Card,
    cid: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
    let cut_until = app.store.room_cut_until(cid, now_ms);
    let mode = app
        .room_notify_now(cid)
        .unwrap_or_else(|| app.default_room_notify_mode().to_string());
    let is_muted = cut_until.is_some() || mode == "muted";
    let cid_all = cid.to_string();
    let cid_mentions = cid.to_string();
    card = card
        .child(menu_sec(w.t("Notifications", "Notifications"), t))
        .child(menu_row(
            RowSpec::new("rn-all", w.t("Tous les messages", "All messages"))
                .ico("bell")
                .checked(!is_muted && mode == "all"),
            t,
            move |this, _, _| {
                this.set_room_notify(&cid_all, "all");
                this.close_menu();
            },
            cx,
        ))
        .child(menu_row(
            RowSpec::new("rn-mentions", w.t("@mentions uniquement", "@mentions only"))
                .ico("bell")
                .checked(!is_muted && mode == "mentions"),
            t,
            move |this, _, _| {
                this.set_room_notify(&cid_mentions, "mentions");
                this.close_menu();
            },
            cx,
        ))
        .child(menu_sep(t));
    if is_muted {
        let mut spec =
            RowSpec::new("rn-unmute", w.t("Réactiver les notifications", "Unmute notifications"))
                .ico("bell");
        if let Some((date, hhmm)) = cut_until.and_then(local_date_and_hhmm) {
            let when = if date == chrono::Local::now().date_naive() {
                hhmm
            } else {
                format!("{} {hhmm}", w.t("demain", "tomorrow"))
            };
            spec = spec.hint(format!("{} {when}", w.t("Muet jusqu'à", "Muted until")));
        }
        let cid_unmute = cid.to_string();
        card.child(menu_row(
            spec,
            t,
            move |this, _, _| {
                this.unmute_room(&cid_unmute);
                this.close_menu();
            },
            cx,
        ))
    } else {
        mute_room_sub(card, cid, w, t, cx)
    }
}

pub(super) fn mute_room_sub(
    mut card: Card,
    cid: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let choices: &[(&str, &str, &str)] = &[
        ("15m", "Pendant 15 min", "For 15 min"),
        ("1h", "Pendant 1 h", "For 1 hour"),
        ("8h", "Pendant 8 h", "For 8 hours"),
        ("tomorrow", "Jusqu'à demain 8 h", "Until tomorrow 8 AM"),
    ];
    for &(key, fr, en) in choices {
        let ch_id = cid.to_string();
        card = card.child(menu_row(
            RowSpec::new(&format!("mr-mute-{key}"), w.t(fr, en)).ico("clock"),
            t,
            move |this, _, _| {
                let until = RooftopApp::snooze_end_ms(key);
                this.cut_room_until(&ch_id, until);
                this.close_menu();
            },
            cx,
        ));
    }
    let ch_forever = cid.to_string();
    card.child(menu_sep(t)).child(menu_row(
        RowSpec::new(
            "mr-mute-forever",
            w.t("Jusqu'à réactivation", "Until I turn it back on"),
        )
        .ico("bell-off"),
        t,
        move |this, _, _| {
            this.set_room_notify(&ch_forever, "muted");
            this.close_menu();
        },
        cx,
    ))
}

/// For who leads or edits it: its picture, its moderation.
fn lead(
    mut card: Card,
    ch: &Channel,
    can_edit_image: bool,
    can_mod: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    if can_edit_image {
        let id_img = ch.id.clone();
        let has_img = ch.image.as_deref().is_some_and(|s| !s.trim().is_empty());
        let label = if has_img {
            w.t("Changer l'image", "Change image")
        } else {
            w.t("Choisir une image", "Choose image")
        };
        card = card.child(menu_row(
            RowSpec::new("mr-image", label).ico("image-plus"),
            t,
            move |this, _, cx| {
                this.close_menu();
                this.upload_room_picture(id_img.clone());
                cx.notify();
            },
            cx,
        ));
    }
    if can_mod {
        let id_mod = ch.id.clone();
        let mut label = w.t("Modération", "Moderation").to_string();
        if let Some(waiting) = ch.reports.filter(|&n| n > 0) {
            label = format!("{label} ({waiting})");
        }
        card = card.child(menu_row(
            RowSpec::new("mr-moderation", label).ico("shield"),
            t,
            move |this, _, cx| {
                this.close_menu();
                this.open_room_settings(&id_mod, cx);
                this.room_cfg_goto_moderation = true;
            },
            cx,
        ));
    }
    card
}

fn delete(
    card: Card,
    ch: &Channel,
    armed: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let id_del = ch.id.clone();
    let label = if armed {
        w.t("Confirmer la suppression ?", "Sure? Delete channel")
    } else {
        w.t("Supprimer le salon", "Delete channel")
    };
    card.child(menu_row(
        RowSpec::new("mr-delete", label).ico("trash-2").danger().sure(armed),
        t,
        move |this, _, _| {
            if this.arm_or_confirm_menu("del-room") {
                this.delete_room_now(&id_del);
                this.close_menu();
            }
        },
        cx,
    ))
}
