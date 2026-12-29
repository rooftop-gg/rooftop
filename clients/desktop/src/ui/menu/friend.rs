//! A friend's menu, and the one of a request, received or sent.

use gpui::{AnyElement, Context, prelude::*};

use crate::{
    home::FriendPerson,
    i18n::Words,
    protocol::Member,
    theme::ThemeTokens,
    ui::{ActiveView, RooftopApp},
};
use super::{
    OpenMenu, invite::into_room,
    person::{edit_profile, inspect, mute_for_me, report, volume_for_me},
    pieces::{Card, RowSpec, menu_head, menu_row, menu_sec, menu_sep},
};

pub(super) fn friend(
    app: &RooftopApp,
    mut card: Card,
    fid: &str,
    menu: &OpenMenu,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let Some(f) = app.friends.iter().find(|x| x.id == fid) else {
        return card;
    };
    let av = app.resolve_avatar(f.avatar.as_deref(), true, &f.name);
    let presence = app.presence_for_friend(f);
    let sub = if f.official {
        presence.label(app.store.status, w).to_string()
    } else if presence.online
        && let Some(r) = f.room.as_deref()
    {
        format!("{} · {r}", w.t("En vocal", "In voice"))
    } else if matches!(
        presence.status,
        crate::ui::chrome::AvatarStatus::Away | crate::ui::chrome::AvatarStatus::Busy
    ) {
        presence.label(app.store.status, w).to_string()
    } else if presence.online
        && let Some(mood) = f.mood.clone().filter(|s| !s.is_empty())
    {
        mood
    } else {
        presence.label(app.store.status, w).to_string()
    };
    card = card.child(menu_head(av, "user", f.name.clone(), Some(sub), None, t));
    if f.official || f.rooftop_team {
        let pill_fill = if f.official {
            t.c(t.accent)
        } else {
            t.ca(t.accent, if t.is_light { 0x1A } else { 0x24 })
        };
        let pill_edge = if f.official {
            t.ca(0xFFFFFF, 0x33)
        } else {
            t.ca(t.accent, if t.is_light { 0x4D } else { 0x62 })
        };
        let pill_ink = if f.official {
            gpui::rgb(0xFFFFFF)
        } else if t.is_light {
            t.c(t.accent)
        } else {
            t.c(t.accent_soft)
        };
        let pill_label = if f.official {
            w.t("Compte officiel Rooftop vérifié", "Verified official Rooftop account")
        } else {
            w.t("Membre vérifié · Team Rooftop", "Verified · Rooftop Team")
        };
        card = card.child(gpui::div().flex().px(gpui::px(10.)).pt(gpui::px(2.)).pb(gpui::px(6.)).child(
            gpui::div()
                .flex()
                .items_center()
                .gap(gpui::px(6.))
                .px(gpui::px(7.))
                .py(gpui::px(3.))
                .rounded(gpui::px(7.))
                .bg(pill_fill)
                .border_1()
                .border_color(pill_edge)
                .child(crate::assets::icon("shield", 13., pill_ink))
                .child(
                    gpui::div()
                        .text_size(crate::theme::fsz(10.5))
                        .font_weight(gpui::FontWeight::SEMIBOLD)
                        .text_color(if f.official { gpui::rgb(0xFFFFFF) } else { t.c(t.t1) })
                        .child(pill_label),
                ),
        ));
    }

    let f_prof = f.id.clone();
    card = card.child(menu_row(
        RowSpec::new("mf-view-profile", w.t("Voir le profil", "View profile")).ico("user"),
        t,
        move |this, _, cx| {
            this.open_user_profile(None, Some(f_prof.clone()), cx);
        },
        cx,
    ));

    let in_call_with =
        app.active_voice_is_home && app.active_voice_channel.as_deref() == Some(f.id.as_str());
    if in_call_with {
        card = card
            .child(mute_for_me(app, "mf-mute", &f.id, w, t, cx))
            .child(volume_for_me(app, "mf-vol", w.t("Volume", "Volume"), &f.id, t, cx))
            .child(menu_sep(t));
    }

    let f_dm = f.id.clone();
    card = card.child(menu_row(
        RowSpec::new("mf-write", w.t("Écrire un message", "Send message")).ico("message-square"),
        t,
        move |this, _, _| {
            this.open_dm(&f_dm);
            this.close_menu();
        },
        cx,
    ));
    if f.official {
        return card;
    }

    let is_pinned = app.is_dm_pinned(&f.id);
    let f_pin = f.id.clone();
    card = card.child(menu_row(
        RowSpec::new(
            "mf-pin",
            if is_pinned { w.t("Désépingler", "Unpin") } else { w.t("Épingler", "Pin") },
        )
        .ico("pin"),
        t,
        move |this, _, _| {
            this.set_dm_pref(&f_pin, Some(!is_pinned), None, None, None);
            this.close_menu();
        },
        cx,
    ));
    card = notifications(app, card, f, w, t, cx);

    let f_close = f.id.clone();
    card = card.child(menu_row(
        RowSpec::new("mf-close-dm", w.t("Fermer la conversation", "Close conversation")).ico("x"),
        t,
        move |this, _, _| {
            this.set_dm_pref(&f_close, None, Some(true), None, None);
            if matches!(&this.active_view, ActiveView::Dm { with } if with == &f_close) {
                this.last_dm = None;
                this.active_view = ActiveView::Place;
            }
            this.close_menu();
        },
        cx,
    ));
    if in_call_with {
        card = card.child(menu_row(
            RowSpec::new("mf-hangup", w.t("Raccrocher", "Hang up")).ico("hang-up").danger(),
            t,
            |this, _, _| {
                this.leave_voice();
                this.close_menu();
            },
            cx,
        ));
    } else {
        let f_call = f.id.clone();
        card = card.child(menu_row(
            RowSpec::new("mf-call", w.t("Appeler", "Call")).ico("phone"),
            t,
            move |this, _, _| {
                this.start_dm_call(&f_call);
                this.close_menu();
            },
            cx,
        ));
    }
    card = rooms(app, card, f, w, t, cx);
    card = team(app, card, f, w, t, cx);

    let was_blk = app.is_user_blocked(&f.id);
    let armed = menu.armed("rm-friend");
    let f_rm = f.id.clone();
    card.child(menu_sep(t))
        .child(report(RowSpec::new("mf-report", w.t("Signaler", "Report")), &f.id, &f.name, None, t, cx))
        .child(block("mf-block", &f.id, !was_blk, w, t, cx))
        .child(menu_row(
            RowSpec::new(
                "mf-remove",
                if armed {
                    w.t("Confirmer la suppression ?", "Sure? Remove friend")
                } else {
                    w.t("Retirer des amis", "Remove friend")
                },
            )
            .ico("user-minus")
            .danger()
            .sure(armed),
            t,
            move |this, _, _| {
                if this.arm_or_confirm_menu("rm-friend") {
                    this.remove_friend(&f_rm);
                    this.close_menu();
                }
            },
            cx,
        ))
}

/// Silencing the conversation, for a while or until told otherwise, or hearing it again.
fn notifications(
    app: &RooftopApp,
    mut card: Card,
    f: &FriendPerson,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let fid = f.id.clone();
    if app.is_dm_muted(&f.id) {
        return card.child(menu_row(
            RowSpec::new("mf-unmute", w.t("Réactiver les notifications", "Unmute notifications"))
                .ico("bell"),
            t,
            move |this, _, _| {
                this.set_dm_pref(&fid, None, None, Some(false), Some(None));
                this.close_menu();
            },
            cx,
        ));
    }
    card = card.child(menu_sec(w.t("Couper les notifications", "Mute notifications"), t));
    for (id, label, minutes) in
        [("mf-mute-15m", "15 min", 15), ("mf-mute-1h", "1 h", 60), ("mf-mute-8h", "8 h", 8 * 60)]
    {
        let fid = f.id.clone();
        card = card.child(menu_row(
            RowSpec::new(id, label).ico("bell-off"),
            t,
            move |this, _, _| {
                let until = crate::ui::now_ms() + minutes * 60_000;
                this.set_dm_pref(&fid, None, None, None, Some(Some(until)));
                this.close_menu();
            },
            cx,
        ));
    }
    card.child(menu_row(
        RowSpec::new("mf-mute-forever", w.t("Jusqu'à réactivation", "Until unmuted")).ico("bell-off"),
        t,
        move |this, _, _| {
            this.set_dm_pref(&fid, None, None, Some(true), Some(None));
            this.close_menu();
        },
        cx,
    ))
}

/// Going to the room they are in, or having them come to ours.
fn rooms(
    app: &RooftopApp,
    mut card: Card,
    f: &FriendPerson,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let theirs = f.room.as_ref().and_then(|room| {
        app.channels.iter().find(|c| c.name.eq_ignore_ascii_case(room) || &c.id == room)
    });
    if let Some(ch) = theirs {
        let cid = ch.id.clone();
        card = card.child(menu_row(
            RowSpec::new("mf-join-room", format!("{} {}", w.t("Rejoindre", "Join"), ch.name))
                .ico("audio-lines"),
            t,
            move |this, _, _| {
                this.request_join_voice(&cid);
                this.close_menu();
            },
            cx,
        ));
    }
    let Some(my_room) = app.active_voice_channel.clone().filter(|_| !app.active_voice_is_home) else {
        return card;
    };
    let rname = app
        .channels
        .iter()
        .find(|c| c.id == my_room)
        .map(|c| c.name.as_str())
        .unwrap_or_else(|| w.t("mon salon", "my room"));
    let (f_inv, fname) = (f.id.clone(), f.name.clone());
    card.child(menu_row(
        RowSpec::new("mf-inv", into_room(rname, w)).ico("user-plus"),
        t,
        move |this, _, _| {
            this.send_room_invite_dm(&f_inv, Some(&my_room));
            this.push_toast(format!(
                "{} {fname}",
                Words::new(this.store.lang).t("Invitation envoyée à", "Invite sent to")
            ));
            this.close_menu();
        },
        cx,
    ))
}

/// For the Rooftop team: their name in this server when only one person can be them, and their account.
fn team(
    app: &RooftopApp,
    mut card: Card,
    f: &FriendPerson,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let same_name: Vec<&Member> = app
        .members
        .values()
        .filter(|m| m.name.eq_ignore_ascii_case(&f.name) && app.can_admin_edit_member(m))
        .collect();
    let with_account: Vec<&Member> =
        same_name.iter().copied().filter(|m| m.player == Some(true)).collect();
    let member = match (with_account.as_slice(), same_name.as_slice()) {
        ([one], _) | (_, [one]) => Some(one),
        _ => None,
    };
    if member.is_none() && !app.is_platform_staff {
        return card;
    }
    card = card.child(menu_sep(t)).child(menu_sec(crate::roles::team_word(w), t));
    if let Some(m) = member {
        if !app.can_rename_member(m) && !app.can_set_member_mood(m) && app.can_clear_member_mood(m) && app.member_mood(m).is_some() {
            let mid_clr = m.id.clone();
            card = card.child(menu_row(
                RowSpec::new("mf-clear-phrase", w.t("Effacer la phrase", "Clear phrase")).ico("trash-2"),
                t,
                move |this, _, _| {
                    if let Some(cur) = this.members.get(&mid_clr).cloned() {
                        this.member_edit_saving = Some((
                            cur.id.clone(),
                            cur.name.clone(),
                            String::new(),
                            std::time::Instant::now(),
                        ));
                    }
                    this.send_server_raw(crate::protocol::ClientMessage::SetMood {
                        member: mid_clr.clone(),
                        mood: String::new(),
                    });
                    this.close_menu();
                },
                cx,
            ));
        } else {
            card = card.child(edit_profile("mf-admin-edit", &m.id, app.can_set_member_mood(m), w, t, cx));
        }
    }
    if app.is_platform_staff {
        card = card.child(inspect("mf-admin-inspect", &f.id, w, t, cx));
    }
    card
}

/// Blocking someone, which their card asks first, or unblocking them.
fn block(
    id: &str,
    who: &str,
    on: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let who = who.to_string();
    menu_row(
        RowSpec::new(id, if on { w.t("Bloquer", "Block") } else { w.t("Débloquer", "Unblock") }).ico("ban").danger(),
        t,
        move |this, _, cx| {
            this.close_menu();
            if on {
                this.ask_to_block(None, Some(who.clone()), cx);
            } else {
                this.send_block(&who, false);
            }
        },
        cx,
    )
}

/// A request received: accept it or not.
pub(super) fn ask_received(
    app: &RooftopApp,
    card: Card,
    fid: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let Some(req) = app.friend_asks.iter().find(|x| x.id == fid) else {
        return card;
    };
    let av = app.resolve_avatar(req.avatar.as_deref(), true, &req.name);
    let sub = w.t("Demande d'ami reçue", "Incoming friend request").to_string();
    let id_a = req.id.clone();
    card.child(menu_head(av, "user-plus", req.name.clone(), Some(sub), None, t))
        .child(menu_row(
            RowSpec::new("mfa-acc", w.t("Accepter", "Accept")).ico("check"),
            t,
            move |this, _, _| {
                this.accept_friend(&id_a);
                this.close_menu();
            },
            cx,
        ))
        .child(forget_ask("mfa-dec", w.t("Refuser", "Decline"), &req.id, t, cx))
        .child(block("mfa-blk", &req.id, true, w, t, cx))
}

/// A request sent, still waiting for their answer.
pub(super) fn ask_sent(
    app: &RooftopApp,
    card: Card,
    fid: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let Some(req) = app.friend_asked.iter().find(|x| x.id == fid) else {
        return card;
    };
    let av = app.resolve_avatar(req.avatar.as_deref(), true, &req.name);
    let sub = w.t("Demande envoyée", "Pending request").to_string();
    card.child(menu_head(av, "user-plus", req.name.clone(), Some(sub), None, t))
        .child(forget_ask("mfk-cancel", w.t("Annuler la demande", "Cancel request"), &req.id, t, cx))
}

/// The request goes, whoever sent it.
fn forget_ask(
    id: &str,
    label: &str,
    who: &str,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let who = who.to_string();
    menu_row(
        RowSpec::new(id, label).ico("x").danger(),
        t,
        move |this, _, _| {
            this.remove_friend(&who);
            this.close_menu();
        },
        cx,
    )
}
