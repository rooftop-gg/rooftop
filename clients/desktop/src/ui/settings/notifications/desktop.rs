//! The computer's notifications: when, with which text, for what, and on the phone.

use gpui::{Context, Div, FontWeight, Stateful, div, prelude::*, px};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{
        RooftopApp,
        pieces::settings::{card, card_title_icon, hint, row, row_below, segment, setting_text, switch_row, toggle_pill},
    },
};

use super::heading;
use crate::ui::pieces::button::{Kind, sign_button};

pub(super) fn desktop(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let desktop_on = app.store.notify_desktop;
    card(t)
        .child(card_title_icon("bell", w.t("Notifications système", "System notifications"), t))
        .child(
            row(8.)
                .gap_3()
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(1.))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(13.5))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t1))
                                .child(w.t("Activer les notifications bureau", "Enable desktop notifications")),
                        )
                        .child(hint(
                            w.t(
                                "Bannières natives du système pour tes messages, mentions et appels.",
                                "Native OS banners for your messages, mentions, and calls.",
                            ),
                            t,
                        )),
                )
                .child(toggle_pill("notif-desktop", desktop_on, t).on_click(cx.listener(|this, _, _, cx| {
                    this.store.notify_desktop = !this.store.notify_desktop;
                    this.store.save();
                    cx.notify();
                }))),
        )
        .when(desktop_on, |card| delivery(app, card, w, t, cx))
        .child(switch_row(
            "notif-inapp",
            w.t("Toasts dans l'app", "In-app toast cards"),
            w.t(
                "Petite carte flottante quand un message arrive dans un autre salon ou DM.",
                "Floating card when a message arrives in another room or DM.",
            ),
            app.store.notify.in_app_toasts,
            |this| this.store.notify.in_app_toasts = !this.store.notify.in_app_toasts,
            t,
            cx,
        ))
        .child(switch_row(
            "notif-badges",
            w.t("Pastilles de non-lus", "Unread badges"),
            w.t(
                "Point rouge et compteur sur l'icône système et la barre latérale.",
                "Red dot and counter on the dock/taskbar icon and sidebar.",
            ),
            app.store.notify_badges,
            |this| this.store.notify_badges = !this.store.notify_badges,
            t,
            cx,
        ))
        .when(desktop_on || app.store.notify.in_app_toasts, |card| alert_types(app, card, w, t, cx))
        .child(try_one(app, w, t, cx))
        .child(phone(app, w, t, cx))
}

/// When to alert, and whether the text of the message shows.
fn delivery(app: &RooftopApp, card: Div, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    card.child(
        row_below(8., t)
            .gap_3()
            .child(setting_text(
                w.t("Quand prévenir", "When to alert"),
                w.t(
                    "« Toujours » affiche aussi les bannières quand la fenêtre est active (double écran).",
                    "\"Always\" also shows banners while Rooftop is focused (dual monitor).",
                ),
                13.,
                t,
            ))
            .child(
                div()
                    .flex_shrink_0()
                    .w(px(230.))
                    .p(px(3.))
                    .rounded(px(8.))
                    .bg(t.c(t.s2))
                    .border_1()
                    .border_color(t.c(t.border))
                    .flex()
                    .gap(px(2.))
                    .child(seg_delivery(
                        "notif-when-bg",
                        false,
                        w.t("En arrière-plan", "Background"),
                        app,
                        t,
                        cx,
                    ))
                    .child(seg_delivery(
                        "notif-when-always",
                        true,
                        w.t("Toujours", "Always"),
                        app,
                        t,
                        cx,
                    )),
            ),
    )
    .child(switch_row(
        "notif-text",
        w.t("Montrer le texte du message", "Show message preview"),
        w.t("Sinon, affiche uniquement le nom de l'expéditeur.", "Otherwise, shows only who wrote."),
        app.store.notify_text,
        |this| this.store.notify_text = !this.store.notify_text,
        t,
        cx,
    ))
}

fn alert_types(app: &RooftopApp, card: Div, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    card.child(heading(w.t("Types d'alertes", "Alert types"), t).border_t_1().border_color(t.c(t.border)))
    .child(switch_row(
        "ne-dm",
        w.t("Messages privés (DM)", "Direct messages"),
        w.t("Nouveaux messages dans tes conversations privées.", "New messages in your private conversations."),
        app.store.notify.dm,
        |this| this.store.notify.dm = !this.store.notify.dm,
        t,
        cx,
    ))
    .child(switch_row(
        "ne-room",
        w.t("Messages de salon", "Room messages"),
        w.t(
            "Chaque message des salons réglés sur « Tous les messages ».",
            "Every message in rooms set to \"All messages\".",
        ),
        app.store.notify.room_messages,
        |this| this.store.notify.room_messages = !this.store.notify.room_messages,
        t,
        cx,
    ))
    .child(switch_row(
        "ne-mentions",
        w.t("@Mentions et réponses", "@Mentions and replies"),
        w.t(
            "Quand quelqu'un te cite ou répond à un de tes messages.",
            "When someone tags you or replies to one of your messages.",
        ),
        app.store.notify.mentions,
        |this| this.store.notify.mentions = !this.store.notify.mentions,
        t,
        cx,
    ))
    .child(switch_row(
        "ne-calls",
        w.t("Appels entrants et Wizz", "Incoming calls and Nudges"),
        w.t("Sonneries d'appel privé et secousses Wizz.", "Private call rings and Wizz nudges."),
        app.store.notify.calls,
        |this| this.store.notify.calls = !this.store.notify.calls,
        t,
        cx,
    ))
    .child(switch_row(
        "ne-friend-requests",
        w.t("Demandes d'amis", "Friend requests"),
        w.t("Nouvelles demandes d'amis et acceptations.", "Incoming and accepted friend requests."),
        app.store.notify.friend_requests,
        |this| this.store.notify.friend_requests = !this.store.notify.friend_requests,
        t,
        cx,
    ))
    .child(switch_row(
        "ne-friend-voice",
        w.t("Un ami rejoint un vocal", "Friend joins voice"),
        w.t(
            "Une alerte par soirée max pour rejoindre un ami en vocal en un clic.",
            "At most one alert per evening to join a friend in voice in one click.",
        ),
        app.store.notify.friend_voice,
        |this| this.store.notify.friend_voice = !this.store.notify.friend_voice,
        t,
        cx,
    ))
    .child(switch_row(
        "ne-friends",
        w.t("Amis en ligne", "Friends online"),
        w.t("Connexion d'un ami (désactivé par défaut).", "Friend sign-in alerts (off by default)."),
        app.store.notify.friends,
        |this| this.store.notify.friends = !this.store.notify.friends,
        t,
        cx,
    ))
}

/// Sends oneself a notification, to see whether the system lets it through.
fn try_one(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .px_4()
        .py(px(10.))
        .border_t_1()
        .border_color(t.c(t.border))
        .flex()
        .items_center()
        .justify_between()
        .gap_3()
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(px(2.))
                .child(
                    div()
                        .text_size(crate::theme::fsz(13.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(t.c(t.t1))
                        .child(w.t("Vérifier les notifications système", "Test system notifications")),
                )
                .child(hint(
                    w.t(
                        "Envoie une vraie alerte à ton OS et vérifie sa réception.",
                        "Sends a real alert to your OS and confirms delivery.",
                    ),
                    t,
                ))
                .when_some(app.desktop_notif_test_verdict.clone(), |col, (ok, msg)| {
                    col.child(
                        div()
                            .text_xs()
                            .text_color(if ok { t.c(t.green) } else { t.c(t.amber) })
                            .child(msg),
                    )
                }),
        )
        .child(
            sign_button("set-notif-test", Kind::Soft, icon("bell", 12., t.c(t.t1)), if app.desktop_notif_test_busy { w.t("Envoi…", "Sending…") } else { w.t("Tester une notification", "Test notification") }, t)
                .flex_shrink_0()
                .shadow(t.btn_soft_shadow())
                .gap(px(6.))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.send_desktop_notif_test();
                    cx.notify();
                })),
        )
}

/// What the phone receives.
fn phone(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let (ios_n, and_n) = app.push_phones;
    let total_phones = ios_n + and_n;
    let phone_summary = if total_phones == 0 {
        w.t(
            "Aucun téléphone enregistré. Ouvre Rooftop sur ton iPhone ou Android.",
            "No phone registered. Open Rooftop on your iPhone or Android.",
        )
        .to_string()
    } else {
        let mut parts: Vec<String> = Vec::new();
        if ios_n > 0 {
            parts.push(if ios_n == 1 {
                "1 iPhone".to_string()
            } else {
                format!("{ios_n} iPhones")
            });
        }
        if and_n > 0 {
            parts.push(format!("{and_n} Android"));
        }
        format!(
            "{} · {}",
            parts.join(", "),
            w.t(
                "prêt à recevoir les notifications",
                "ready to receive push notifications"
            )
        )
    };
    let can_test = total_phones > 0 && !app.push_test_busy;
    row_below(10., t)
        .gap_3()
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(px(2.))
                .child(
                    div()
                        .text_size(crate::theme::fsz(13.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(t.c(t.t1))
                        .child(w.t("Notifications téléphone", "Phone notifications")),
                )
                .child(
                    div()
                        .text_xs()
                        .text_color(if total_phones > 0 { t.c(t.t2) } else { t.c(t.t3) })
                        .child(phone_summary),
                )
                .when_some(app.push_test_verdict.clone(), |col, (ok, msg)| {
                    col.child(
                        div()
                            .text_xs()
                            .text_color(if ok { t.c(t.green) } else { t.c(t.amber) })
                            .child(msg),
                    )
                }),
        )
        .child(
            div()
                .id("notif-test-phone")
                .flex_shrink_0()
                .h(px(30.))
                .px_3()
                .rounded(px(8.))
                .when(can_test, |el| el.bg(t.btn_soft_bg()).hover(|s| s.bg(t.btn_soft_hover_bg())))
                .when(!can_test, |el| el.bg(t.c(t.s0)))
                .border_1()
                .border_color(if can_test { t.hairline_strong() } else { t.c(t.border) })
                .flex()
                .items_center()
                .text_xs()
                .font_weight(if can_test { FontWeight::SEMIBOLD } else { FontWeight::NORMAL })
                .text_color(if can_test { t.c(t.t1) } else { t.c(t.t3) })
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.send_phone_push_test();
                    cx.notify();
                }))
                .child(if app.push_test_busy {
                    w.t("Envoi…", "Sending…")
                } else {
                    w.t("Tester sur mon téléphone", "Test on my phone")
                }),
        )
}

fn seg_delivery(
    id: &'static str,
    when_focused: bool,
    label: &'static str,
    app: &RooftopApp,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let on = app.store.notify.when_focused == when_focused;
    segment(id, on, t).px_2()
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            this.store.notify.when_focused = when_focused;
            this.store.save();
            cx.notify();
        }))
        .child(label)
}
