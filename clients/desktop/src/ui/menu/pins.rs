//! The pinned messages of a room or a conversation, in a panel under the pin of its head: the latest
//! pinned first, each with its author, its face, its time, its words and its files, « Aller » to its line in the text
//! (older pages asked if it is not held) and, for who may, « Désépingler ».

use gpui::{Context, FontWeight, ParentElement, SharedString, div, prelude::*, px};

use crate::{
    i18n::Words,
    theme::ThemeTokens,
    ui::{RooftopApp, a11y::TipButton, icon, motion},
};

use super::pieces::Card;
use crate::ui::pieces::button::{Kind, button, icon_button};

/// One pinned message as the panel shows it.
struct PinRow {
    id: u64,
    name: String,
    avatar: crate::assets::ResolvedAvatar,
    at: u64,
    text: String,
    files: Vec<String>,
}

fn file_names(files: &Option<Vec<crate::protocol::FileRef>>) -> Vec<String> {
    files
        .as_ref()
        .map(|v| v.iter().map(|f| f.name.clone().unwrap_or_else(|| f.mime.clone())).collect())
        .unwrap_or_default()
}

/// What the panel lists: its rows, whether they are still asked for, whether one may take them off.
fn rows_of(app: &RooftopApp, is_dm: bool, target: &str) -> (Vec<PinRow>, bool, bool) {
    if is_dm {
        let group = app.dm_groups.iter().find(|g| g.id == target);
        let notes = app.dm_pins.get(target);
        let rows = notes
            .map(|v| {
                v.iter()
                    .map(|pm| {
                        let is_mine = app.home_me.as_deref() == Some(pm.from.as_str());
                        let friend = app.friends.iter().find(|f| f.id == pm.from);
                        let member = group.and_then(|g| g.people.iter().find(|p| p.id == pm.from));
                        let name = if let Some(p) = pm.persona.as_ref().filter(|p| !p.name.trim().is_empty()) {
                            p.name.clone()
                        } else if is_mine {
                            app.display_name()
                        } else if let Some(f) = friend {
                            crate::ui::friend_shown_name(f).to_string()
                        } else if let Some(m) = member {
                            m.name.clone()
                        } else {
                            pm.name.clone()
                        };
                        let avatar = if is_mine {
                            app.account_avatar_state()
                        } else {
                            let file = friend
                                .and_then(|f| f.avatar.as_deref())
                                .or_else(|| member.and_then(|m| m.avatar.as_deref()));
                            app.resolve_avatar_state(file, None, true, &name)
                        };
                        PinRow { id: pm.id, files: file_names(&pm.files), name, avatar, at: pm.at, text: pm.text.clone() }
                    })
                    .collect()
            })
            .unwrap_or_default();
        (rows, notes.is_none(), true)
    } else {
        let list = app.pins_open.as_ref().filter(|(r, _)| r == target).map(|(_, l)| l.clone()).unwrap_or_default();
        let may = app.channels.iter().find(|c| c.id == target).is_some_and(|c| app.may_pin_in_room(c));
        let rows = list
            .iter()
            .map(|pm| {
                let (name, avatar) = app.room_line_face(pm);
                PinRow { id: pm.id, files: file_names(&pm.files), name, avatar, at: pm.at, text: pm.text.clone() }
            })
            .collect();
        (rows, !app.pins_loaded, may)
    }
}

pub(super) fn pins(
    app: &RooftopApp,
    card: Card,
    is_dm: bool,
    target: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let (rows, loading, may_unpin) = rows_of(app, is_dm, target);
    let head = div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .justify_between()
        .gap(px(8.))
        .pl(px(8.))
        .pb(px(6.))
        .mb(px(2.))
        .border_b_1()
        .border_color(t.hairline())
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(8.))
                .text_size(crate::theme::fsz(14.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .child(icon("pin", 14., t.c(t.accent_soft)))
                .child(w.t("Messages épinglés", "Pinned messages")),
        )
        .child(
            icon_button("pins-panel-close", 26., icon("x", 13., t.c(t.t2)), t.c(t.s3))
                .tip_button(w.t("Fermer", "Close"), t)
                .on_click(cx.listener(|this, _, _, cx| {
                    this.close_menu();
                    cx.notify();
                })),
        );
    let mut card = card.child(head);
    if loading {
        return card.child(
            div()
                .px(px(8.))
                .py(px(18.))
                .text_center()
                .text_size(crate::theme::fsz(12.5))
                .text_color(t.c(t.t3))
                .child(w.t("Chargement…", "Loading…")),
        );
    }
    if rows.is_empty() {
        return card.child(
            div()
                .px(px(14.))
                .py(px(22.))
                .flex()
                .flex_col()
                .items_center()
                .gap(px(6.))
                .text_center()
                .child(icon("pin", 24., t.c(t.accent_soft)))
                .child(
                    div()
                        .text_size(crate::theme::fsz(13.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(if is_dm {
                            w.t(
                                "Aucun message épinglé dans cette conversation pour l’instant.",
                                "This conversation has no pinned messages yet.",
                            )
                        } else {
                            w.t("Aucun message épinglé dans ce salon pour l’instant.", "This channel has no pinned messages yet.")
                        }),
                )
                .child(div().text_size(crate::theme::fsz(12.)).text_color(t.c(t.t3)).child(w.t(
                    "Épingle un message depuis ses actions : il sera gardé ici.",
                    "Pin a message from its actions and it will be kept here.",
                ))),
        );
    }
    for row in rows {
        let PinRow { id: mid, name, avatar, at, text, files } = row;
        let when = RooftopApp::pinned_when(at, w);
        let (jump_target, unpin_target) = (target.to_string(), target.to_string());
        let snippet: String = text.chars().take(400).collect();
        card = card.child(
            div()
                .id(SharedString::from(format!("pins-panel-row-{mid}")))
                .relative()
                .flex_shrink_0()
                .flex()
                .gap(px(10.))
                .p(px(10.))
                .mt(px(4.))
                .rounded(px(9.))
                .bg(t.c(t.s1))
                .border_1()
                .border_color(t.hairline())
                .child(crate::ui::chrome::Avatar::user(avatar, 32.).render(t))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(3.))
                        .child(
                            div()
                                .flex()
                                .items_baseline()
                                .gap(px(8.))
                                .pr(px(84.))
                                .child(
                                    div()
                                        .min_w_0()
                                        .truncate()
                                        .text_size(crate::theme::fsz(13.5))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.t1))
                                        .child(name),
                                )
                                .child(div().flex_shrink_0().text_size(crate::theme::fsz(11.5)).text_color(t.c(t.t3)).child(when)),
                        )
                        .when(!snippet.trim().is_empty(), |el| {
                            el.child(
                                div()
                                    .text_size(crate::theme::fsz(13.))
                                    .text_color(t.c(t.t2))
                                    .max_h(px(120.))
                                    .overflow_hidden()
                                    .child(snippet.clone()),
                            )
                        })
                        .when(!files.is_empty(), |el| {
                            el.child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(5.))
                                    .min_w_0()
                                    .text_size(crate::theme::fsz(12.))
                                    .text_color(t.c(t.t3))
                                    .child(icon("paperclip", 11., t.c(t.t3)))
                                    .child(div().min_w_0().truncate().child(files.join(", "))),
                            )
                        })
                        .when(snippet.trim().is_empty() && files.is_empty(), |el| {
                            el.child(
                                div()
                                    .text_size(crate::theme::fsz(12.5))
                                    .text_color(t.c(t.t3))
                                    .child(w.t("Message épinglé", "Pinned message")),
                            )
                        }),
                )
                .child(
                    div()
                        .absolute()
                        .top(px(6.))
                        .right(px(6.))
                        .flex()
                        .gap(px(4.))
                        .child(
                            button(SharedString::from(format!("pins-panel-go-{mid}")), Kind::Soft, w.t("Aller au message", "Jump to message"), t)
                                .h(px(24.))
                                .px(px(10.))
                                .rounded(px(7.))
                                .transitions(motion::tr_btn)
                                .tip_button(w.t("Aller au message", "Jump to message"), t)
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.close_menu();
                                    if is_dm {
                                        this.jump_to_dm_message(&jump_target, mid);
                                    } else {
                                        this.open_message(&jump_target, mid);
                                    }
                                    cx.notify();
                                }))
                                .child(w.t("Aller", "Jump")),
                        )
                        .when(may_unpin, |el| {
                            el.child(
                                icon_button(SharedString::from(format!("pins-panel-unpin-{mid}")), 24., icon("x", 12., t.c(t.t3)), t.c(t.s3))
                                    .tip_button(w.t("Désépingler", "Unpin"), t)
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        if is_dm {
                                            this.pin_dm_message(&unpin_target, mid, false);
                                        } else {
                                            this.unpin_room_message(&unpin_target, mid);
                                        }
                                        cx.notify();
                                    })),
                            )
                        }),
                ),
        );
    }
    card
}
