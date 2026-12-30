//! The head of a conversation: the friend or the group, and the buttons on its right.
use super::*;
use crate::ui::pieces::button::{Kind, button, icon_button, sign_button};

/// The left of a conversation's head: the face, the name and what they are doing, or the group and its people.
pub(super) fn dm_header_identity(
    app: &mut RooftopApp,
    t: ThemeTokens,
    w: Words,
    dm_friend: &Option<crate::home::FriendPerson>,
    dm_group: &Option<crate::home::DmGroup>,
    dm_typing_names: Vec<String>,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let mut left = div().flex_1().min_w_0().flex().items_center().gap_2();
    if let Some(ref f) = *dm_friend {
        let shown_name = crate::ui::friend_shown_name(f);
        let av = app.resolve_avatar(f.avatar.as_deref(), true, shown_name);
        let presence = app.presence_for_friend(f);
        let sub = if !dm_typing_names.is_empty() {
            w.t("est en train d'écrire…", "is typing…").to_string()
        } else if f.official {
            presence.label(app.store.status, w).to_string()
        } else if presence.online
            && let Some(ref r) = f.room
        {
            format!("{} · {r}", w.t("En vocal", "In voice"))
        } else if matches!(presence.status, AvatarStatus::Away | AvatarStatus::Busy) {
            presence.label(app.store.status, w).to_string()
        } else if presence.online
            && let Some(ref m) = f.mood.as_deref().filter(|s| !s.is_empty())
        {
            m.to_string()
        } else {
            presence.label(app.store.status, w).to_string()
        };
        let fid_head = f.id.clone();
        let dm_hdr_rect = new_anchor_slot();
        let dm_hdr_rect_c = dm_hdr_rect.clone();
        left = left.child(
            div()
                .id("dm-header-trigger")
                .role(gpui::Role::Button)
                .aria_label(shown_name.to_string())
                .relative()
                .flex()
                .items_center()
                .gap(px(9.))
                .px(px(6.))
                .py(px(4.))
                .rounded(px(8.))
                .hover(|s| s.bg(t.c(t.s2)))
                .cursor_pointer()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_menu_from(
                            format!("friend-{fid_head}"),
                            MenuKind::Friend(fid_head.clone()),
                            dm_hdr_rect_c.get(),
                            ev.position,
                            false,
                        );
                        cx.notify();
                    }),
                )
                .child(track_anchor_bounds(dm_hdr_rect))
                .child(if f.official {
                    render_official_avatar(34., t)
                } else {
                    render_avatar(
                        av,
                        34.,
                        presence.status,
                        false,
                        false,
                        t.c(t.s0),
                        t,
                    )
                })
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .min_w_0()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap(px(6.))
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(15.))
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(t.c(t.t1))
                                        .child(shown_name.to_string()),
                                )
                                .when(f.official, |el| {
                                    el.child(
                                        render_official_badge(w, t)
                                            .id("dm-head-official-badge")
                                            .role(gpui::Role::Label)
                                            .aria_label(w.t(
                                                "Compte officiel Rooftop vérifié",
                                                "Verified official Rooftop account",
                                            )),
                                    )
                                })
                                .when(!f.official && f.rooftop_team, |el| {
                                    el.child(
                                        render_team_badge(w, t)
                                            .id("dm-head-team-badge")
                                            .role(gpui::Role::Label)
                                            .aria_label(w.t(
                                                "Membre vérifié de l'équipe Rooftop",
                                                "Verified Rooftop team member",
                                            )),
                                    )
                                })
                                .when(app.is_dm_e2ee_enabled(&f.id), |el| {
                                    el.child(
                                        div()
                                            .id("dm-head-e2ee-badge")
                                            .px(px(6.))
                                            .py(px(1.))
                                            .rounded(px(999.))
                                            .bg(t.ca(t.green, 0x1A))
                                            .border_1()
                                            .border_color(t.ca(t.green, 0x55))
                                            .flex()
                                            .items_center()
                                            .gap(px(3.))
                                            .text_size(crate::theme::fsz(10.))
                                            .font_weight(FontWeight::BOLD)
                                            .text_color(t.c(t.green))
                                            .child(icon("shield", 10., t.c(t.green)))
                                            .child("E2EE"),
                                    )
                                }),
                        )
                        .child(
                            div()
                                .text_size(crate::theme::fsz(11.))
                                .text_color(if !dm_typing_names.is_empty() {
                                    t.c(t.accent_soft)
                                } else if !f.official && f.room.is_some() {
                                    t.c(t.green)
                                } else {
                                    t.c(t.t3)
                                })
                                .child(sub),
                        ),
                ),
        );
    } else if let Some(ref g) = *dm_group {
        let me_id = app.home_me.as_deref().unwrap_or("");
        let shown_name = g.display_name(me_id);
        let sub = if !dm_typing_names.is_empty() {
            format!(
                "{} {}",
                dm_typing_names.join(", "),
                w.t("écrit…", "typing…")
            )
        } else {
            format!("{} {}", g.people.len(), w.t("membres", "members"))
        };
        let av = crate::ui::sidebar::render_group_avatar(app, g, 34., t.c(t.s0), t);
        left = left.child(
            div()
                .flex()
                .items_center()
                .gap(px(9.))
                .px(px(6.))
                .py(px(4.))
                .min_w_0()
                .child(av)
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .min_w_0()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap(px(5.))
                                .min_w_0()
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(15.))
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(t.c(t.t1))
                                        .truncate()
                                        .child(shown_name),
                                )
                                .when(app.is_dm_e2ee_enabled(&g.id), |el| {
                                    el.child(
                                        div()
                                            .id("dm-group-head-e2ee-badge")
                                            .px(px(6.))
                                            .py(px(1.))
                                            .rounded(px(999.))
                                            .bg(t.ca(t.green, 0x1A))
                                            .border_1()
                                            .border_color(t.ca(t.green, 0x55))
                                            .flex()
                                            .items_center()
                                            .gap(px(3.))
                                            .text_size(crate::theme::fsz(10.))
                                            .font_weight(FontWeight::BOLD)
                                            .text_color(t.c(t.green))
                                            .child(icon("shield", 10., t.c(t.green)))
                                            .child("E2EE"),
                                    )
                                }),
                        )
                        .child(
                            div()
                                .text_size(crate::theme::fsz(11.))
                                .text_color(if !dm_typing_names.is_empty() {
                                    t.c(t.accent_soft)
                                } else {
                                    t.c(t.t3)
                                })
                                .child(sub),
                        ),
                ),
        );
    }
    // A room has no bar over it any more: its name, count and topic head its stage (`room_head` below).
    left
}

/// A conversation's head: who it is with on the left, its buttons on the right.
pub(super) fn render_dm_header(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    ws_w: f32,
    target_id: &String,
    is_dm: bool,
    in_this_call: bool,
    id_for_dmcall: String,
    call_open: usize,
    dm_group: &Option<crate::home::DmGroup>,
    is_official_dm: bool,
    header_left: gpui::Div,
    dm_info_available: bool,
    dm_info_open: bool,
    active_room_for_dminvite: Option<String>,
    has_invitable_rooms: bool,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    div()
        .h(px(52.))
        .w_full()
        .px_3()
        .flex()
        .items_center()
        .justify_between()
        .gap_2()
        .child(header_left)
        .child(
            div()
                .flex_shrink_0()
                .flex()
                .items_center()
                .gap_2()
                // DM: Invite friend to my current voice room (`#dminvite`, with room name + 2.2s "Invité" state)
                .when_some(active_room_for_dminvite, |row, my_room| dm_invite_to_my_room_button(
                    app,
                    t,
                    w,
                    target_id,
                    my_room,
                    row,
                    cx,
                ))
                // DM: When not currently in voice but connected to a server with rooms, allow 1-click room invite from header.
                .when(has_invitable_rooms, |row| dm_invite_to_a_room_button(
                    app,
                    t,
                    w,
                    ws_w,
                    target_id,
                    row,
                    cx,
                ))
                // DM: if this friend is currently in voice in a room, show an immediate green "Rejoindre" button!
                .when_some(
                    if is_dm && !is_official_dm && !in_this_call {
                        app.friends
                            .iter()
                            .find(|f| f.id == *target_id && f.online)
                            .and_then(|f| {
                                let r = f.room.as_deref().map(str::trim).filter(|s| !s.is_empty())?;
                                let base = f
                                    .base
                                    .clone()
                                    .filter(|s| !s.trim().is_empty())
                                    .unwrap_or_else(|| app.place_url.lock().clone());
                                Some((base, r.to_string()))
                            })
                    } else {
                        None
                    },
                    |row, (join_base, join_room)| dm_join_friend_button(
                        t,
                        w,
                        join_room,
                        row,
                        join_base,
                        cx,
                    ),
                )
                // Group DM: "+ Ajouter" button to add more friends up to GROUP_MAX (10)
                .when_some(
                    dm_group
                        .as_ref()
                        .filter(|g| g.people.len() < crate::home::GROUP_MAX)
                        .map(|g| g.id.clone()),
                    |row, gid| group_add_people_button(t, w, row, gid, cx),
                )
                // DM: Call OR active red Hang up (machined T2 tiers)
                .when(is_dm && !is_official_dm && !in_this_call, |row| dm_call_button(
                    app,
                    t,
                    w,
                    id_for_dmcall,
                    call_open,
                    row,
                    cx,
                ))
                .when(is_dm && in_this_call, |row| dm_hang_up_button(t, w, row, cx))
                .when(is_dm && app.translate_available(), |row| dm_translate_button(
                    app,
                    t,
                    w,
                    target_id,
                    row,
                    cx,
                ))
                .when(is_dm, |row| dm_search_and_pins_buttons(app, t, w, target_id, row, cx))
                .when(dm_info_available, |row| dm_info_toggle_button(t, w, dm_info_open, row, cx))
        )
}

/// « Inviter dans <salon> »: brings the friend into the voice room one is in, « Invité » for a moment after.
pub(super) fn dm_invite_to_my_room_button(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    target_id: &String,
    my_room: String,
    row: gpui::Div,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let to_id = target_id.clone();
    let invited_now = app.is_friend_recently_invited(&target_id);
    let rname = app
        .channels
        .iter()
        .find(|c| c.id == my_room)
        .map(|c| c.name.clone())
        .unwrap_or_else(|| "vocal".into());
    let label = if invited_now {
        w.t("Invité", "Invited").to_string()
    } else {
        match app.store.lang {
            crate::i18n::Lang::Fr => format!("Inviter dans {rname}"),
            crate::i18n::Lang::En => format!("Invite to {rname}"),
        }
    };
    row.child(
        div()
            .id("dm-invite-room-btn")
            .role(gpui::Role::Button)
            .aria_label(label.clone())
            .h(px(30.))
            .px(px(10.))
            .rounded(px(8.))
            .bg(if invited_now { t.ca(t.green, 0x22) } else { t.c(t.s2) })
            .border_1()
            .border_color(if invited_now { t.ca(t.green, 0x66) } else { t.c(t.border) })
            .when(!invited_now, |el| el.hover(|s| s.border_color(t.c(t.accent))))
            .flex()
            .items_center()
            .gap(px(5.))
            .text_xs()
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(if invited_now { t.c(t.green) } else { t.c(t.t1) })
            .when(!invited_now, |el| el.cursor_pointer())
            .on_click(cx.listener(move |this, _, _, cx| {
                if !this.is_friend_recently_invited(&to_id) {
                    this.send_room_invite_dm(&to_id, Some(&my_room));
                    cx.notify();
                }
            }))
            .child(icon(
                if invited_now { "check" } else { "user-plus" },
                13.,
                if invited_now { t.c(t.green) } else { t.c(t.accent_soft) },
            ))
            .child(label),
    )
}

/// « Inviter »: the menu of the rooms one may bring the friend into, when one is in none.
pub(super) fn dm_invite_to_a_room_button(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    ws_w: f32,
    target_id: &String,
    row: gpui::Div,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let to_id = target_id.clone();
    let invited_now = app.is_friend_recently_invited(&target_id);
    let inv_rect = new_anchor_slot();
    let inv_rect_c = inv_rect.clone();
    let compact_hdr = ws_w < 540.0;
    let label = if invited_now {
        w.t("Invité", "Invited")
    } else {
        w.t("Inviter dans un salon", "Invite to room")
    };
    row.child(
        div()
            .id("dm-invite-room-btn")
            .role(gpui::Role::Button)
            .aria_label(label)
            .relative()
            .h(px(30.))
            .px(if compact_hdr { px(8.) } else { px(10.) })
            .rounded(px(8.))
            .bg(if invited_now { t.ca(t.green, 0x22) } else { t.c(t.s2) })
            .border_1()
            .border_color(if invited_now { t.ca(t.green, 0x66) } else { t.c(t.border) })
            .when(!invited_now, |el| el.hover(|s| s.border_color(t.c(t.accent))))
            .flex()
            .items_center()
            .gap(px(5.))
            .text_xs()
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(if invited_now { t.c(t.green) } else { t.c(t.t1) })
            .when(!invited_now, |el| el.cursor_pointer())
            .when(compact_hdr, |el| el.tip_button(label, t))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    if !this.is_friend_recently_invited(&to_id) {
                        this.open_menu_from(
                            format!("dm-inv-{to_id}"),
                            MenuKind::DmInviteRoom(to_id.clone()),
                            inv_rect_c.get(),
                            ev.position,
                            false,
                        );
                        cx.notify();
                    }
                }),
            )
            .child(track_anchor_bounds(inv_rect))
            .child(icon(
                if invited_now { "check" } else { "user-plus" },
                13.,
                if invited_now { t.c(t.green) } else { t.c(t.accent_soft) },
            ))
            .when(!compact_hdr, |el| el.child(label)),
    )
}

/// « Rejoindre · <salon> »: the room the friend talks in, one click away.
pub(super) fn dm_join_friend_button(
    t: ThemeTokens,
    w: Words,
    join_room: String,
    row: gpui::Div,
    join_base: String,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let room_label = join_room.clone();
    row.child(
        div()
            .id("dm-join-voice-btn")
            .h(px(30.))
            .px_3()
            .rounded(px(8.))
            .bg(t.c(t.green))
            .hover(|s| s.opacity(0.9))
            .transitions(motion::tr_btn)
            .flex()
            .items_center()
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
            .child(icon("audio-lines", 14., rgb(0x06160C)))
            .child(format!("{} · {room_label}", w.t("Rejoindre", "Join"))),
    )
}

/// « + Ajouter » on a group, while it has room for more people.
pub(super) fn group_add_people_button(
    t: ThemeTokens,
    w: Words,
    row: gpui::Div,
    gid: String,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    row.child(
        sign_button("dm-group-add-member-btn", Kind::Quiet, icon("user-plus", 13., t.c(t.accent_soft)), w.t("Ajouter", "Add"), t)
            .px(px(10.))
            .border_1()
            .border_color(t.hairline_strong())
            .transitions(motion::tr_btn)
            .gap(px(5.))
            .text_color(t.c(t.t1))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.open_add_group_members_modal(gid.clone(), cx);
            })),
    )
}

/// The call button of a conversation, green when a call waits to be joined.
pub(super) fn dm_call_button(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    id_for_dmcall: String,
    call_open: usize,
    row: gpui::Div,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    // A button has one hover, its kind's: the green one fades, as the accent does.
    let kind = if call_open > 0 { Kind::Accent } else { Kind::Primary };
    row.child(
        button("dm-call-btn", kind, if call_open > 0 { w.t("Rejoindre l'appel", "Join the call") } else { w.t("Appeler", "Call") }, t)
            .transitions(motion::tr_btn)
            .gap(px(6.))
            .text_size(crate::theme::fsz(12.5))
            .when(call_open > 0, |el| el.bg(t.c(t.green)).shadow(t.btn_pri_shadow()))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.start_dm_call(&id_for_dmcall);
                cx.notify();
            }))
            .child(icon("phone", 14., rgb(0xFFFFFF)))
            .child(if call_open > 0 {
                format!("{} · {}", w.t("Rejoindre l'appel", "Join the call"), match app.store.lang {
                    crate::i18n::Lang::Fr => format!("En appel, {call_open}"),
                    crate::i18n::Lang::En => format!("In a call, {call_open}"),
                })
            } else {
                w.t("Appeler", "Call").to_string()
            }),
    )
}

/// The red hang up button while one is in the conversation's call.
pub(super) fn dm_hang_up_button(
    t: ThemeTokens,
    w: Words,
    row: gpui::Div,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    row.child(
        div()
            .id("dm-hangup-btn")
            .role(gpui::Role::Button)
            .aria_label(w.t("Raccrocher", "Hang up"))
            .h(px(30.))
            .px_3()
            .rounded(px(8.))
            .bg(t.btn_danger_bg())
            .shadow(t.btn_pri_shadow())
            .hover(|s| s.opacity(0.9))
            .transitions(motion::tr_btn)
            .flex()
            .items_center()
            .gap(px(6.))
            .text_size(crate::theme::fsz(12.5))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(rgb(0xFFFFFF))
            .cursor_pointer()
            .on_click(cx.listener(|this, _, _, cx| {
                this.leave_voice();
                cx.notify();
            }))
            .child(icon("hang-up", 14., rgb(0xFFFFFF)))
            .child(w.t("Raccrocher", "Hang up")),
    )
}

/// The button that translates the conversation's lines.
pub(super) fn dm_translate_button(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    target_id: &String,
    row: gpui::Div,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let tr_target = target_id.clone();
    let tr_on = app.is_scope_translate_on(true, &tr_target);
    row.child(
        icon_button("dm-head-translate", 30., icon("globe", 15., if tr_on { t.c(t.accent_soft) } else { t.c(t.t2) }), if tr_on { t.ca(t.accent, 0x38) } else { t.c(t.s3) })
            .rounded(px(8.))
            .bg(if tr_on { t.ca(t.accent, 0x26) } else { t.c(t.s2) })
            .border_1()
            .border_color(if tr_on {
                t.ca(t.accent, 0x88)
            } else {
                t.hairline()
            })
            .transitions(motion::tr_btn)
            .tip_button(
                if tr_on {
                    w.t("Arrêter la traduction", "Stop translating")
                } else {
                    w.t("Traduire cette conversation", "Translate this conversation")
                },
                t,
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                this.toggle_scope_translate(true, &tr_target);
                cx.notify();
            })),
    )
}

/// The search button and the pinned button of a conversation, with the count of its pins.
pub(super) fn dm_search_and_pins_buttons(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    target_id: &String,
    row: gpui::Div,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let search_open = app.msg_search_open;
    let search_rect = app.search_btn_rect.clone();
    let dm_pins_target = target_id.clone();
    let dm_pins_open = app.pins_menu_target() == Some((true, target_id.as_str()));
    let pins_rect = app.pins_btn_rect.clone();
    let dm_pin_count = app.dm_pins.get(target_id).map_or(0, Vec::len);
    row.child(
        icon_button("dm-search-btn", 30., icon("search", 15., if search_open { t.c(t.t1) } else { t.c(t.t2) }), t.c(t.s3))
            .relative()
            .rounded(px(8.))
            .bg(if search_open { t.c(t.s3) } else { t.c(t.s2) })
            .border_1()
            .border_color(if search_open {
                t.hairline_strong()
            } else {
                t.hairline()
            })
            .transitions(motion::tr_btn)
            .tip_button(
                w.t("Rechercher (Ctrl+F)", "Search (Ctrl+F)"),
                t,
            )
            .on_click(cx.listener(move |this, _, window, cx| {
                this.toggle_msg_search(Some(window), cx);
                cx.notify();
            }))
            .child(track_anchor_bounds(search_rect)),
    )
    .child(
        div()
            .id("dm-pins-btn")
            .relative()
            .h(px(30.))
            .px(px(if dm_pin_count > 0 { 8. } else { 7. }))
            .rounded(px(8.))
            .bg(if dm_pins_open { t.c(t.s3) } else { t.c(t.s2) })
            .border_1()
            .border_color(if dm_pins_open {
                t.hairline_strong()
            } else {
                t.hairline()
            })
            .hover(|s| s.bg(t.c(t.s3)))
            .transitions(motion::tr_btn)
            .flex()
            .items_center()
            .justify_center()
            .gap(px(4.))
            .cursor_pointer()
            .tip_button(
                w.t("Messages épinglés", "Pinned messages"),
                t,
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                this.toggle_dm_pins_list(&dm_pins_target);
                cx.notify();
            }))
            .child(track_anchor_bounds(pins_rect))
            .child(icon(
                "pin",
                14.,
                if dm_pins_open || dm_pin_count > 0 {
                    t.c(t.accent_soft)
                } else {
                    t.c(t.t2)
                },
            ))
            .when(dm_pin_count > 0, |b| {
                b.child(
                    div()
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(dm_pin_count.to_string()),
                )
            }),
    )
}

/// The button that opens or closes the panel about the friend or the group.
pub(super) fn dm_info_toggle_button(
    t: ThemeTokens,
    w: Words,
    dm_info_open: bool,
    row: gpui::Div,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let effective_open = dm_info_open;
    row.child(
        icon_button("dm-info-toggle-btn", 30., icon(if effective_open { "panel-right-close" } else { "panel-right-open" }, 15., if effective_open { t.c(t.t1) } else { t.c(t.t2) }), t.c(t.s3))
            .rounded(px(8.))
            .bg(if effective_open { t.c(t.s3) } else { t.c(t.s2) })
            .border_1()
            .border_color(if effective_open {
                t.hairline_strong()
            } else {
                t.hairline()
            })
            .transitions(motion::tr_btn)
            .tip_button(
                if effective_open {
                    w.t("Masquer les infos", "Hide info")
                } else {
                    w.t("Afficher les infos", "Show info")
                },
                t,
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                if effective_open {
                    this.close_info_panel(cx);
                    return;
                }
                this.store.dm_info_panel = Some(true);
                this.store.save();
                cx.notify();
            })),
    )
}
