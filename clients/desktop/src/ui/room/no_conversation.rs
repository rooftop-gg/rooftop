//! Messages with no conversation open (`src/app/friends/no-conversation.ts`): the friends and what waits, or without
//! anyone yet the way to a first conversation; under both, the same two buttons.
use super::*;
use crate::home::FriendPerson;
use crate::ui::friend_shown_name;
use crate::ui::pieces::button::{Kind, button, icon_button, on_fill, sign_button, text_button};
use crate::ui::pieces::modal::choice_chip;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum FriendsFilter {
    #[default]
    Online,
    All,
    Pending,
    Blocked,
}

/// The friends in the list's order: the ones online first, then by name.
pub(crate) fn friends_for(filter: FriendsFilter, friends: &[FriendPerson]) -> Vec<FriendPerson> {
    let mut out: Vec<FriendPerson> = friends.iter().filter(|f| !f.official && (f.online || filter == FriendsFilter::All)).cloned().collect();
    out.sort_by_cached_key(|f| (!f.online, friend_shown_name(f).to_lowercase()));
    out
}

pub fn render_no_conversation(app: &mut RooftopApp, t: ThemeTokens, window: &mut Window, cx: &mut Context<RooftopApp>) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let waiting = app.friend_asks.len() + app.friend_asked.len();
    let pane = div().id("messages-empty-pane").flex_1().min_w_0().h_full().bg(t.shell_chat_bg()).flex().flex_col().items_center();
    if !app.home_synced && !app.hydrated_from_cache && app.friends.is_empty() {
        return pane.justify_center().child(loading(t, w, window.is_window_active())).into_any_element();
    }
    if !app.friends.iter().any(|f| !f.official) && waiting == 0 && app.blocked_users.is_empty() {
        return pane.justify_center().p_6().child(nobody_yet(t, w, cx)).into_any_element();
    }

    let filter = app.friends_filter;
    let count = |of| friends_for(of, &app.friends).len();
    let tabs = [
        (FriendsFilter::Online, "messages-filter-online", w.t("En ligne", "Online"), count(FriendsFilter::Online)),
        (FriendsFilter::All, "messages-filter-all", w.t("Tous", "All"), count(FriendsFilter::All)),
        (FriendsFilter::Pending, "messages-filter-pending", w.t("En attente", "Friend requests"), waiting),
        (FriendsFilter::Blocked, "messages-filter-blocked", w.t("Bloqués", "Blocked"), app.blocked_users.len()),
    ];
    let mut chips = div().flex().flex_wrap().gap(px(6.));
    for (of, id, label, count) in tabs {
        chips = chips.child(choice_chip(id, format!("{label} ({count})"), filter == of, t).on_click(cx.listener(move |this, _, _, cx| {
            this.friends_filter = of;
            cx.notify();
        })));
    }

    let mut rows: Vec<AnyElement> = Vec::new();
    match filter {
        FriendsFilter::Online | FriendsFilter::All => {
            for f in friends_for(filter, &app.friends) {
                rows.push(friend_line(app, &f, t, w, cx));
            }
        }
        FriendsFilter::Pending => {
            for p in app.friend_asks.clone() {
                rows.push(ask_line(app, &p, t, w, cx));
            }
            for p in app.friend_asked.clone() {
                let id = p.id.clone();
                let cancel = icon_button(SharedString::from(format!("messages-asked-x-{id}")), 32., icon("x", 15., t.c(t.t2)), t.c(t.s3))
                    .tip_button(w.t("Annuler la demande", "Cancel request"), t)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.remove_friend(&id);
                        cx.notify();
                    }));
                rows.push(line(app, &p, None, w.t("Demande envoyée", "Request sent"), t).child(cancel).into_any_element());
            }
        }
        FriendsFilter::Blocked => {
            for p in app.blocked_users.clone() {
                let id = p.id.clone();
                let back = button(SharedString::from(format!("messages-unblock-{id}")), Kind::Soft, format!("{} {}", w.t("Débloquer", "Unblock"), p.name), t)
                    .flex_shrink_0()
                    .child(w.t("Débloquer", "Unblock"))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.send_block(&id, false);
                        cx.notify();
                    }));
                rows.push(line(app, &p, None, w.t("Bloqué", "Blocked"), t).child(back).into_any_element());
            }
        }
    }
    if rows.is_empty() {
        let none = match filter {
            FriendsFilter::Online => w.t("Aucun ami en ligne.", "Nobody yet."),
            FriendsFilter::All => w.t("Aucun ami pour le moment", "No friends yet"),
            FriendsFilter::Pending => w.t("Aucune demande en attente.", "All caught up."),
            FriendsFilter::Blocked => w.t("Aucune personne bloquée.", "Nobody."),
        };
        rows.push(div().py(px(12.)).text_size(crate::theme::fsz(13.)).text_color(t.c(t.t2)).child(none).into_any_element());
    }

    pane.px(px(24.))
        .pt(px(30.))
        .pb(px(24.))
        .child(
            div()
                .w_full()
                .max_w(px(590.))
                .max_h_full()
                .min_h_0()
                .flex()
                .flex_col()
                .gap(px(10.))
                .child(chips)
                .child(div().id("messages-friends").min_h_0().overflow_y_scroll().flex().flex_col().children(rows))
                .child(actions(t, w, false, cx).pt(px(6.))),
        )
        .into_any_element()
}

/// Direct non-blocking actions: a voice room whose link one sends, adding a friend by handle,
/// and (on the zero-friend arrival screen) joining or creating a server.
fn actions(t: ThemeTokens, w: Words, include_server: bool, cx: &mut Context<RooftopApp>) -> gpui::Div {
    div()
        .flex()
        .flex_wrap()
        .flex_shrink_0()
        .gap(px(8.))
        .child(
            sign_button("messages-empty-quick-voice", Kind::Primary, icon("audio-lines", 15., on_fill()), w.t("Lancer un salon vocal", "Start a voice room"), t)
                .h(px(36.))
                .px_4()
                .rounded(px(10.))
                .gap(px(8.))
                .text_size(crate::theme::fsz(13.))
                .on_click(cx.listener(|this, _, _, cx| this.launch_quick_voice_room(false, false, cx))),
        )
        .child(
            sign_button("messages-empty-add-friend", Kind::Soft, icon("user-plus", 15., t.c(t.t1)), w.t("Ajouter un ami", "Add a friend"), t)
                .h(px(36.))
                .px_4()
                .rounded(px(10.))
                .gap(px(8.))
                .text_size(crate::theme::fsz(13.))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.add_friend_open = true;
                    this.pending_focus = Some(this.friend_add_input.focus_handle(cx));
                    cx.notify();
                })),
        )
        .when(include_server, |row| {
            row.child(
                sign_button("messages-empty-add-server", Kind::Soft, icon("globe", 15., t.c(t.t1)), w.t("Rejoindre ou créer un serveur", "Join or create a server"), t)
                    .h(px(36.))
                    .px_4()
                    .rounded(px(10.))
                    .gap(px(8.))
                    .text_size(crate::theme::fsz(13.))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.send_telemetry("ux_feed_action", "zero_friend_server".to_string());
                        this.open_add_space_modal(cx);
                    })),
            )
        })
}

/// Someone: their face, their name, what is said under it. What one can do goes after.
fn line(app: &RooftopApp, p: &FriendPerson, state: Option<AvatarStatus>, under: impl Into<SharedString>, t: ThemeTokens) -> gpui::Stateful<gpui::Div> {
    let name = friend_shown_name(p).to_string();
    let mut face = crate::ui::chrome::Avatar::user(app.resolve_avatar_state(p.avatar.as_deref(), None, true, &p.name), 40.);
    if let Some(state) = state {
        face = face.status(state, t.c(t.s0));
    }
    div()
        .id(SharedString::from(format!("messages-person-{}", p.id)))
        .w_full()
        .flex_shrink_0()
        .px(px(6.))
        .py(px(7.))
        .rounded(px(10.))
        .hover(|s| s.bg(t.c(t.s2)))
        .flex()
        .items_center()
        .gap(px(10.))
        .child(face.render(t))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .child(div().truncate().text_size(crate::theme::fsz(13.5)).font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t1)).child(name))
                .child(div().truncate().text_size(crate::theme::fsz(12.)).text_color(t.c(t.t2)).child(under.into())),
        )
}

fn friend_line(app: &RooftopApp, f: &FriendPerson, t: ThemeTokens, w: Words, cx: &mut Context<RooftopApp>) -> AnyElement {
    let presence = app.presence_for_friend(f);
    let under = if !presence.online {
        presence.label(app.store.status, w).to_string()
    } else if let Some(room) = f.room.as_deref() {
        format!("{} · {room}", w.t("En vocal", "In voice"))
    } else {
        presence.label(app.store.status, w).to_string()
    };
    let (go, write, call, more, menu) = (f.id.clone(), f.id.clone(), f.id.clone(), f.id.clone(), f.id.clone());
    let sign = |id: String, sign: &'static str, tip: &'static str| icon_button(SharedString::from(id), 32., icon(sign, 16., t.c(t.t2)), t.c(t.s3)).flex_shrink_0().tip_button(tip, t);
    line(app, f, Some(presence.status), under, t)
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            this.open_dm(&go);
            cx.notify();
        }))
        .on_mouse_down(
            gpui::MouseButton::Right,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                this.open_menu_at(format!("friend-{menu}"), MenuKind::Friend(menu.clone()), ev.position, false);
                cx.notify();
            }),
        )
        .child(sign(format!("messages-write-{write}"), "message-square", w.t("Écrire", "Message")).on_click(cx.listener(move |this, _, _, cx| {
            cx.stop_propagation();
            this.open_dm(&write);
            cx.notify();
        })))
        .when(f.online, |row| {
            row.child(sign(format!("messages-call-{call}"), "phone", w.t("Appeler", "Call")).on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.start_dm_call(&call);
                cx.notify();
            })))
        })
        .child(sign(format!("messages-more-{more}"), "more", w.t("Plus", "More")).on_click(cx.listener(move |this, ev: &gpui::ClickEvent, _, cx| {
            cx.stop_propagation();
            this.open_menu_at(format!("friend-{more}"), MenuKind::Friend(more.clone()), ev.position(), false);
            cx.notify();
        })))
        .into_any_element()
}

fn ask_line(app: &RooftopApp, p: &FriendPerson, t: ThemeTokens, w: Words, cx: &mut Context<RooftopApp>) -> AnyElement {
    let (yes, no) = (p.id.clone(), p.id.clone());
    line(app, p, None, w.t("Veut t'ajouter", "Wants to be friends"), t)
        .child(text_button(SharedString::from(format!("messages-accept-{yes}")), Kind::Flat, w.t("Accepter", "Accept"), t).flex_shrink_0().on_click(cx.listener(move |this, _, _, cx| {
            this.accept_friend(&yes);
            cx.notify();
        })))
        .child(text_button(SharedString::from(format!("messages-refuse-{no}")), Kind::Soft, w.t("Refuser", "Decline"), t).flex_shrink_0().on_click(cx.listener(move |this, _, _, cx| {
            this.remove_friend(&no);
            cx.notify();
        })))
        .into_any_element()
}

fn nobody_yet(t: ThemeTokens, w: Words, cx: &mut Context<RooftopApp>) -> gpui::Div {
    div()
        .flex()
        .flex_col()
        .items_center()
        .gap_3()
        .child(
            div()
                .size(px(44.))
                .rounded(px(12.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.hairline())
                .flex()
                .items_center()
                .justify_center()
                .child(icon("message-square", 20., t.c(t.t2))),
        )
        .child(div().text_sm().font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t1)).child(w.t("Aucun ami pour l'instant", "No friends yet")))
        .child(div().max_w(px(320.)).text_xs().text_color(t.c(t.t2)).text_center().child(w.t(
            "Lance un salon vocal et envoie le lien, ou ajoute un ami par son pseudo.",
            "Start a voice room and send the link, or add a friend by handle.",
        )))
        .child(actions(t, w, true, cx).justify_center())
}

fn loading(t: ThemeTokens, w: Words, win_active: bool) -> impl IntoElement {
    let dot = div().size(px(7.)).rounded_full().bg(t.c(t.accent_soft));
    let dot = if win_active {
        dot.with_animation("messages-sync-dot", motion::anim_live_pulse(), |el, p| el.opacity(motion::pulse_wave(p, 0.35, 1.0))).into_any_element()
    } else {
        dot.into_any_element()
    };
    div()
        .flex()
        .items_center()
        .gap(px(8.))
        .child(dot)
        .child(div().text_size(crate::theme::fsz(12.5)).font_weight(FontWeight::MEDIUM).text_color(t.c(t.t2)).child(w.t("Chargement des messages…", "Loading messages…")))
}
