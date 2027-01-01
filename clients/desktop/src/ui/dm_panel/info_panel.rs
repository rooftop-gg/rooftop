//! The panel beside a conversation: the friend or the group and its people, what was shared, its encryption.
use super::*;

use gpui::RenderImage;
use std::sync::Arc;

use crate::home::{DmGroup, FriendPerson};
use crate::ui::{
    group_ask::{GroupAct, GroupAsk},
    pieces::{
        button::{Kind, icon_button, sign_button},
        modal::foot_button,
    },
};

/// Who the conversation is with.
pub(crate) enum With<'a> {
    Friend(&'a FriendPerson),
    Group(&'a DmGroup),
}

/// The one panel for both.
pub(crate) fn render_info_panel(app: &mut RooftopApp, with: With, is_overlay: bool, t: ThemeTokens, w: Words, cx: &mut Context<RooftopApp>) -> AnyElement {
    let content = div()
        .id("dm-info-scroll")
        .flex_1()
        .min_h_0()
        .w_full()
        .overflow_y_scroll()
        .track_scroll(&app.dm_info_scroll)
        .px(px(14.))
        .pb(px(14.))
        .flex()
        .flex_col()
        .gap(px(14.));
    let (title, content, footer) = match with {
        With::Friend(f) => (w.t("Infos de la conversation", "Conversation info"), friend_content(app, f, content, t, w, cx), None),
        With::Group(g) => (w.t("Infos du groupe", "Group info"), group_content(app, g, content, t, w, cx), Some(group_leave(app, g, t, w, cx))),
    };
    info_panel_shell(title, content, footer, is_overlay, t, w, cx)
}

fn friend_content(
    app: &mut RooftopApp,
    f: &FriendPerson,
    mut content: gpui::Stateful<gpui::Div>,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let shown_name = super::super::friend_shown_name(f).to_string();
    let av = app.resolve_avatar(f.avatar.as_deref(), true, &shown_name);
    let presence = app.presence_for_friend(f);
    let status_label = if presence.online
        && let Some(ref r) = f.room
    {
        format!("{} · {r}", w.t("En vocal", "In voice"))
    } else {
        presence.label(app.store.status, w).to_string()
    };
    let mood_text = f
        .mood
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let join_voice_target = if presence.online {
        f.room
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|r| {
                let base = f
                    .base
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| app.place_url.lock().clone());
                (base, r.to_string())
            })
    } else {
        None
    };

    app.ensure_dm_mutuals(&f.id);
    let mutuals = app.dm_mutuals.get(&f.id).cloned();
    let shared = shared_in(app, &f.id);

    let mut profile_card = div()
        .w_full()
        .pt(px(4.))
        .flex()
        .flex_col()
        .items_center()
        .gap(px(8.))
        .child(render_avatar(
            av,
            56.,
            presence.status,
            false,
            false,
            t.c(t.s1),
            t,
        ))
        .child(
            div()
                .w_full()
                .flex()
                .flex_col()
                .items_center()
                .gap(px(2.))
                .child(
                    div()
                        .text_size(crate::theme::fsz(15.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(shown_name),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(12.))
                        .text_color(if f.room.is_some() {
                            t.c(t.green)
                        } else {
                            t.c(t.t3)
                        })
                        .child(status_label),
                )
                .when_some(mood_text, |col, mood| {
                    col.child(
                        div()
                            .mt(px(4.))
                            .text_size(crate::theme::fsz(12.))
                            .text_color(t.c(t.t2))
                            .child(mood),
                    )
                }),
        );

    let mut badges_row = div().flex().flex_wrap().justify_center().gap(px(5.));
    let mut any_dm_badge = false;
    if f.official {
        any_dm_badge = true;
        badges_row = badges_row.child(crate::ui::chrome::render_official_badge(w, t));
    } else if f.rooftop_team {
        any_dm_badge = true;
        badges_row = badges_row.child(crate::ui::chrome::render_team_pill(w, t));
    }
    let collected = [
        (
            f.early26,
            "early26",
            crate::assets::early26_spin_image as fn() -> Option<Arc<RenderImage>>,
            crate::assets::early26_front_image as fn() -> Option<Arc<RenderImage>>,
            (t.ca(t.accent, 0x22), t.ca(t.accent, 0x55)),
            "Early '26",
            w.t(
                "Badge Early Adopter '26 : offert après 10 min en vocal à deux avant 2027 (Inventaire & Loots)",
                "Early Adopter '26 badge: earned after 10+ min in voice together before 2027 (Loot & Inventory)",
            ),
        ),
        (
            f.o4b,
            "o4b",
            crate::assets::o4b_badge_spin_image,
            crate::assets::o4b_badge_front_image,
            (t.ca(t.red, 0x24), t.ca(t.red, 0x58)),
            "Out 4 Blood",
            w.t(
                "Badge collector Out 4 Blood (O4B)",
                "Out 4 Blood (O4B) collector badge",
            ),
        ),
        (
            f.werewolf,
            "werewolf",
            crate::assets::werewolf_badge_spin_image,
            crate::assets::werewolf_badge_front_image,
            (t.ca(0x6B74F5, 0x2A), t.ca(0x8A96FF, 0x62)),
            "Werewolf",
            w.t(
                "Badge collector Werewolf",
                "Werewolf collector badge",
            ),
        ),
    ];
    for (has, id, spin, front, (bg, rim), name, how) in collected {
        let Some(im) = has.then(|| spin().or_else(front)).flatten() else {
            continue;
        };
        any_dm_badge = true;
        badges_row = badges_row.child(
            div()
                .id(SharedString::from(format!("dm-info-badge-{id}")))
                .flex()
                .items_center()
                .gap(px(4.))
                .px(px(6.))
                .py(px(2.))
                .rounded(px(6.))
                .bg(bg)
                .border_1()
                .border_color(rim)
                .tooltip(crate::ui::tooltip_pill(how, t))
                .child(img(im).w(px(14.)).h(px(14.)))
                .child(
                    div()
                        .text_size(crate::theme::fsz(10.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(name),
                ),
        );
    }
    if any_dm_badge {
        profile_card = profile_card.child(badges_row);
    }

    if let Some((join_base, join_room)) = join_voice_target {
        let room_label = join_room.clone();
        profile_card = profile_card.child(
            div()
                .id("dm-info-join-voice")
                .w_full()
                .h(px(32.))
                .mt(px(2.))
                .px_3()
                .rounded(px(8.))
                .bg(t.c(t.green))
                .hover(|s| s.opacity(0.9))
                .transitions(motion::tr_btn)
                .flex()
                .items_center()
                .justify_center()
                .gap(px(6.))
                .text_size(crate::theme::fsz(12.5))
                .font_weight(FontWeight::BOLD)
                .text_color(rgb(0x06160C))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.join_voice_in(
                        &join_base,
                        crate::ui::PendingVoice::Name(join_room.clone()),
                    );
                    cx.notify();
                }))
                .child(icon("audio-lines", 13., rgb(0x06160C)))
                .child(format!("{} · {room_label}", w.t("Rejoindre", "Join"))),
        );
    }
    content = content.child(profile_card);

    content = shared_sections(content, app, &shared, t, w, cx);
    if let Some(e2ee_card) = render_dm_e2ee_card(app, &f.id, t, w, cx) {
        content = content.child(e2ee_card);
    }

    if let Some((mut_friends, mut_servers)) = mutuals {
        if !mut_friends.is_empty() {
            let mut mf_sec = div().w_full().flex().flex_col().gap(px(6.)).child(
                section_head(w.t("Amis en commun", "Mutual friends"), mut_friends.len(), t),
            );
            for (idx, mf) in mut_friends.iter().enumerate() {
                let open_id = mf.id.clone();
                let mf_av = app.resolve_avatar(mf.avatar.as_deref(), true, &mf.name);
                let mf_status = app
                    .friends
                    .iter()
                    .find(|x| x.id == mf.id)
                    .map(|x| app.presence_for_friend(x).status)
                    .unwrap_or(AvatarStatus::Offline);
                mf_sec = mf_sec.child(
                    div()
                        .id(SharedString::from(format!("dm-info-mf-{idx}-{}", mf.id)))
                        .w_full()
                        .px(px(9.))
                        .py(px(6.))
                        .rounded(px(8.))
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.hairline())
                        .hover(|s| s.bg(t.c(t.s3)))
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.open_dm(&open_id);
                            cx.notify();
                        }))
                        .child(render_avatar(
                            mf_av,
                            22.,
                            mf_status,
                            false,
                            false,
                            t.c(t.s2),
                            t,
                        ))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(12.))
                                .text_color(t.c(t.t1))
                                .child(mf.name.clone()),
                        ),
                );
            }
            content = content.child(mf_sec);
        }

        if !mut_servers.is_empty() {
            let mut ms_sec = div().w_full().flex().flex_col().gap(px(6.)).child(
                section_head(w.t("Serveurs en commun", "Mutual servers"), mut_servers.len(), t),
            );
            for (idx, ms) in mut_servers.iter().enumerate() {
                let open_addr = ms.address.clone();
                ms_sec = ms_sec.child(
                    div()
                        .id(SharedString::from(format!("dm-info-ms-{idx}")))
                        .w_full()
                        .px(px(9.))
                        .py(px(6.))
                        .rounded(px(8.))
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.hairline())
                        .hover(|s| s.bg(t.c(t.s3)))
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.open_space(open_addr.clone());
                            cx.notify();
                        }))
                        .child(icon("globe", 13., t.c(t.accent_soft)))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(12.))
                                .text_color(t.c(t.t1))
                                .child(ms.name.clone()),
                        ),
                );
            }
            content = content.child(ms_sec);
        }
    }

    content
}

fn shared_in(app: &RooftopApp, with: &str) -> DmSharedItems {
    let notes = app.dm_notes.get(with).cloned().unwrap_or_default();
    collect_dm_shared_items(&notes, &app.http.front_url, |fid| app.attachment_file_url(true, fid))
}

fn group_content(
    app: &mut RooftopApp,
    g: &DmGroup,
    mut content: gpui::Stateful<gpui::Div>,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    // A question asked about another group, or about someone gone since, is not asked any more.
    if app.group_ask.as_ref().is_some_and(|ask| !ask.still_makes_sense(g, app.home_me.as_deref())) {
        app.group_ask = None;
    }
    let ask = app.group_ask.clone();
    let me = app.home_me.clone().unwrap_or_default();
    let i_own_it = g.owner.as_deref() == Some(me.as_str());

    content = content.child(group_head(app, g, &me, t, w, cx));

    let mut members = div().w_full().flex().flex_col().gap(px(2.)).child(section_head(w.t("Membres", "Members"), g.people.len(), t));
    for m in &g.people {
        members = members.child(member_row(app, g, m, m.id == me, i_own_it, t, w, cx));
        if let Some(ask) = ask.as_ref().filter(|a| a.who() == Some(m.id.as_str())) {
            members = members.child(question(ask, &m.name, t, w, cx));
        }
    }
    content = content.child(members);

    let shared = shared_in(app, &g.id);
    content = shared_sections(content, app, &shared, t, w, cx);
    if let Some(card) = render_dm_e2ee_card(app, &g.id, t, w, cx) {
        content = content.child(card);
    }

    content
}

// Keep the confirmation in the same fixed footer as its trigger.
fn group_leave(app: &RooftopApp, g: &DmGroup, t: ThemeTokens, w: Words, cx: &mut Context<RooftopApp>) -> gpui::Div {
    let content = div().w_full().flex_shrink_0().px(px(14.)).pb(px(14.));
    let leave = GroupAsk { group: g.id.clone(), what: GroupAct::Leave };
    if app.group_ask.as_ref() == Some(&leave) {
        return content.child(question(&leave, &g.display_name(app.home_me.as_deref().unwrap_or_default()), t, w, cx));
    }
    content.child(
        sign_button("group-info-leave-btn", Kind::Quiet, icon("log-out", 14., t.c(t.red_hi)), w.t("Quitter le groupe", "Leave group"), t)
            .w_full()
            .flex_shrink_0()
            .h(px(36.))
            .rounded(px(10.))
            .gap(px(8.))
            .text_size(crate::theme::fsz(13.))
            .text_color(t.c(t.red_hi))
            .on_click(cx.listener(move |this, _, _, cx| this.ask_group(leave.clone(), cx))),
    )
}

/// The group's faces, its name with the pencil that changes it, how many are in, and the button that adds a friend.
fn group_head(app: &mut RooftopApp, g: &DmGroup, me: &str, t: ThemeTokens, w: Words, cx: &mut Context<RooftopApp>) -> gpui::Div {
    let faces = crate::ui::sidebar::render_group_avatar(app, g, 56., t.c(t.s1), t);
    let (gid_add, gid_ren, name) = (g.id.clone(), g.id.clone(), g.name.clone());
    let title = if app.group_renaming.as_deref() == Some(g.id.as_str()) {
        div()
            .w_full()
            .flex()
            .items_center()
            .gap(px(6.))
            .child(
                crate::ui::styled_text_input(
                    "group-info-name",
                    app.group_rename_input.downgrade(),
                    w.t("Nom du groupe", "Group name"),
                    t.c(t.s0),
                    t.c(t.accent),
                    t.c(t.t1),
                    t.c(t.t3),
                )
                .aria_label(w.t("Nom du groupe", "Group name"))
                .flex_1()
                .min_w_0()
                .h(px(32.))
                .px_2()
                .py(px(5.))
                .rounded(px(8.))
                .text_size(crate::theme::fsz(13.5)),
            )
            .child(
                icon_button("group-info-name-save", 28., icon("check", 14., t.c(t.accent_soft)), t.c(t.s3))
                    .tip_button(w.t("Enregistrer", "Save"), t)
                    .on_click(cx.listener(|this, _, _, cx| this.commit_group_rename(cx))),
            )
            .child(
                icon_button("group-info-name-cancel", 28., icon("x", 14., t.c(t.t2)), t.c(t.s3))
                    .tip_button(w.t("Annuler", "Cancel"), t)
                    .on_click(cx.listener(|this, _, _, cx| this.cancel_group_rename(cx))),
            )
    } else {
        div()
            .max_w_full()
            .flex()
            .items_center()
            .justify_center()
            .gap(px(4.))
            .child(div().min_w_0().truncate().text_size(crate::theme::fsz(15.)).font_weight(FontWeight::BOLD).text_color(t.c(t.t1)).child(g.display_name(me)))
            .child(
                icon_button("group-info-rename", 26., icon("pencil", 13., t.c(t.t2)), t.c(t.s3))
                    .flex_shrink_0()
                    .tip_button(w.t("Renommer le groupe", "Rename group"), t)
                    .on_click(cx.listener(move |this, _, window, cx| this.start_group_rename(gid_ren.clone(), name.clone(), window, cx))),
            )
    };
    div()
        .w_full()
        .pt(px(4.))
        .flex()
        .flex_col()
        .items_center()
        .gap(px(6.))
        .child(faces)
        .child(title)
        .child(
            div().text_size(crate::theme::fsz(12.)).text_color(t.c(t.t2)).child(
                w.t("{0} membres sur {1}", "{0} of {1} members")
                    .replace("{0}", &g.people.len().to_string())
                    .replace("{1}", &crate::home::GROUP_MAX.to_string()),
            ),
        )
        .when(g.people.len() < crate::home::GROUP_MAX, |el| {
            el.child(
                sign_button("group-info-add-btn", Kind::Soft, icon("user-plus", 14., t.c(t.t1)), w.t("Ajouter un ami", "Add friend"), t)
                    .w_full()
                    .h(px(36.))
                    .mt(px(4.))
                    .rounded(px(10.))
                    .gap(px(8.))
                    .text_size(crate::theme::fsz(13.))
                    .on_click(cx.listener(move |this, _, _, cx| this.open_add_group_members_modal(gid_add.clone(), cx))),
            )
        })
}

/// Someone of the group: their state, the crown of who runs it, and for that person the crown to give and the way out.
fn member_row(
    app: &RooftopApp,
    g: &DmGroup,
    m: &crate::home::DmGroupMember,
    is_me: bool,
    i_own_it: bool,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let runs_it = g.owner.as_deref() == Some(m.id.as_str());
    let friend = app.friends.iter().find(|f| f.id == m.id);
    let presence = if is_me {
        Some(app.presence_for_self())
    } else {
        friend.map(|f| app.presence_for_friend(f))
    };
    let av_status = presence.map(|p| p.status).unwrap_or(AvatarStatus::Offline);
    let name = friend.map(|f| crate::ui::friend_shown_name(f).to_string()).unwrap_or_else(|| m.name.clone());
    let under = if runs_it {
        Some(w.t("Chef du groupe", "Group owner"))
    } else {
        presence.map(|p| p.label(app.store.status, w))
    };
    let act = |what: GroupAct, sign: &'static str, ink: u32, tip: &'static str, id: String| {
        let ask = GroupAsk { group: g.id.clone(), what };
        icon_button(SharedString::from(id), 28., icon(sign, 15., t.c(ink)), t.c(t.s3))
            .flex_shrink_0()
            .tip_button(tip, t)
            .on_click(cx.listener(move |this, _, _, cx| this.ask_group(ask.clone(), cx)))
    };
    div()
        .w_full()
        .py(px(6.))
        .flex()
        .items_center()
        .gap(px(10.))
        .child(render_avatar(app.resolve_avatar(m.avatar.as_deref(), true, &m.name), 32., av_status, false, false, t.c(t.s1), t))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .child(
                    div()
                        .truncate()
                        .text_size(crate::theme::fsz(13.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(if is_me { format!("{} ({})", m.name, w.t("toi", "you")) } else { name }),
                )
                .children(under.map(|u| div().truncate().text_size(crate::theme::fsz(12.)).text_color(t.c(t.t2)).child(u))),
        )
        .when(runs_it, |row| row.child(div().size(px(28.)).flex_shrink_0().flex().items_center().justify_center().child(icon("crown", 15., t.c(t.amber)))))
        .when(i_own_it && !is_me, |row| {
            row.child(act(GroupAct::Give(m.id.clone()), "crown", t.t2, w.t("Transférer la gestion", "Transfer ownership"), format!("ginfo-tr-{}", m.id)))
                .child(act(GroupAct::Remove(m.id.clone()), "user-x", t.red_hi, w.t("Retirer du groupe", "Remove from group"), format!("ginfo-kick-{}", m.id)))
        })
}

/// The question asked before leaving, taking someone out or giving the group away, where the button was pressed.
fn question(ask: &GroupAsk, name: &str, t: ThemeTokens, w: Words, cx: &mut Context<RooftopApp>) -> gpui::Stateful<gpui::Div> {
    let (title, yes, kind) = match ask.what {
        GroupAct::Leave => (w.t("Quitter {0} ?", "Leave {0}?"), w.t("Quitter", "Leave"), Kind::Danger),
        GroupAct::Remove(_) => (w.t("Retirer {0} du groupe ?", "Remove {0} from the group?"), w.t("Retirer", "Remove"), Kind::Danger),
        GroupAct::Give(_) => (w.t("Donner la gestion à {0} ?", "Make {0} the group owner?"), w.t("Transférer", "Transfer"), Kind::Flat),
    };
    let edge = if kind == Kind::Danger { t.red } else { t.accent };
    div()
        .id("group-ask")
        .w_full()
        .flex_shrink_0()
        .p(px(12.))
        .rounded(px(12.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.c(edge))
        .flex()
        .flex_col()
        .gap(px(10.))
        .child(div().text_size(crate::theme::fsz(13.)).font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t1)).child(title.replace("{0}", name)))
        .child(
            div()
                .flex()
                .gap(px(8.))
                .child(foot_button("group-ask-no", Kind::Soft, w.t("Annuler", "Cancel"), t).on_click(cx.listener(|this, _, _, cx| {
                    this.group_ask = None;
                    cx.notify();
                })))
                .child(foot_button("group-ask-yes", kind, yes, t).on_click(cx.listener(|this, _, _, cx| this.answer_group_ask(cx)))),
        )
}

/// The frame of the panel: its title, the button that closes it, then `content`, which scrolls.
fn info_panel_shell(
    title: &'static str,
    content: gpui::Stateful<gpui::Div>,
    footer: Option<gpui::Div>,
    is_overlay: bool,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let panel_head = div()
        .flex_shrink_0()
        .h(px(48.))
        .px(px(14.))
        .flex()
        .items_center()
        .justify_between()
        .child(div().text_size(crate::theme::fsz(15.)).font_weight(FontWeight::BOLD).text_color(t.c(t.t1)).child(title))
        .child(
            icon_button("dm-info-close-btn", 28., icon("x", 14., t.c(t.t2)), t.c(t.s3)).tip_button(w.t("Fermer", "Close"), t).on_click(cx.listener(|this, _, _, cx| {
                cx.stop_propagation();
                this.close_info_panel(cx);
            })),
        );

    div()
        .id("dm-info-panel")
        .flex_shrink_0()
        .w(px(296.))
        .h_full()
        .rounded(px(14.))
        .bg(if is_overlay { t.c(t.s1) } else { t.shell_panel_bg(t.s1) })
        .border_1()
        .border_color(if is_overlay {
            t.hairline_strong()
        } else {
            t.hairline()
        })
        .when(is_overlay, |d| d.shadow(t.floating_shadow()))
        .overflow_hidden()
        .flex()
        .flex_col()
        .child(panel_head)
        .child(content)
        .children(footer)
        .into_any_element()
}
