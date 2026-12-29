//! The server's log: who did what.

use gpui::{Context, Div, FontWeight, SharedString, Stateful, div, prelude::*, px, rgb};

use crate::{
    assets::icon,
    i18n::Words,
    protocol::ClientMessage,
    theme::ThemeTokens,
    ui::RooftopApp,
};

use super::{heading, line};

pub(super) fn audit_log(
    mut card: Stateful<Div>,
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let active_filter = app.server_audit_filter;
    let loaded_opt = app.mod_logs.get(&app.server_audit_log_key()).cloned();
    let is_loading = loaded_opt.is_none();
    let all_entries = loaded_opt.unwrap_or_default();
    let filtered: Vec<_> = all_entries
        .into_iter()
        .filter(|e| match active_filter {
            "mod" => matches!(
                e.action.as_str(),
                "kick"
                    | "remove"
                    | "ban"
                    | "unban"
                    | "ban-note"
                    | "mute"
                    | "unmute"
                    | "deafen"
                    | "undeafen"
                    | "pause"
                    | "unpause"
                    | "delete"
                    | "purge"
                    | "report-dismiss"
            ),
            "move" => e.action == "move",
            "config" => matches!(
                e.action.as_str(),
                "mod"
                    | "unmod"
                    | "transfer"
                    | "slow"
                    | "close"
                    | "open"
                    | "rotate-key"
                    | "let"
                    | "revoke"
                    | "kick-mods"
                    | "kick-open"
                    | "mic-lock"
                    | "mic-unlock"
                    | "user-limit"
                    | "bitrate"
                    | "no-guests"
                    | "guests"
                    | "role-create"
                    | "role-update"
                    | "role-delete"
                    | "role-reorder"
                    | "role-assign"
                    | "role-preset"
                    | "role-override"
                    | "role-override-clear"
                    | "webhook-create"
                    | "webhook-pause"
                    | "webhook-resume"
                    | "webhook-rotate"
                    | "webhook-delete"
            ),
            _ => true,
        })
        .collect();

    card = card
        .child(div().h(px(1.)).bg(t.hairline()))
        .child(
            div()
                .pt_1()
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .child(icon("file-text", 13., t.c(t.t2)))
                        .child(heading(w.t("Journal du serveur", "Server audit log"), t))
                        .child(
                            div()
                                .px(px(6.))
                                .py(px(1.))
                                .rounded_full()
                                .bg(t.c(t.s2))
                                .text_size(crate::theme::fsz(10.5))
                                .text_color(t.c(t.t3))
                                .child(if is_loading {
                                    "…".to_string()
                                } else {
                                    format!("{}", filtered.len())
                                }),
                        ),
                )
                .child(
                    div()
                        .id("so-audit-refresh")
                        .px(px(8.))
                        .py(px(3.))
                        .rounded(px(6.))
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.hairline())
                        .hover(|s| s.bg(t.c(t.s3)))
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .gap(px(4.))
                        .text_size(crate::theme::fsz(11.))
                        .text_color(t.c(t.t2))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.send_server_raw(ClientMessage::Modlog {
                                channel: String::new(),
                            });
                            cx.notify();
                        }))
                        .child(icon("refresh-cw", 11., t.c(t.t2)))
                        .child(w.t("Actualiser", "Refresh")),
                ),
        );

    let mut filter_bar = div().flex().flex_wrap().gap(px(5.));
    for (fkey, flabel) in [
        ("all", w.t("Tout", "All")),
        ("mod", w.t("Exclusions & Bans", "Kicks & Bans")),
        ("move", w.t("Déplacements", "Moves")),
        ("config", w.t("Rôles & Salons", "Roles & Rooms")),
    ] {
        let on = active_filter == fkey;
        filter_bar = filter_bar.child(
            div()
                .id(SharedString::from(format!("so-audit-f-{fkey}")))
                .px(px(8.))
                .py(px(3.))
                .rounded(px(6.))
                .bg(if on { t.c(t.accent) } else { t.c(t.s2) })
                .border_1()
                .border_color(if on { t.c(t.accent) } else { t.hairline() })
                .hover(move |s| if on { s } else { s.bg(t.c(t.s3)) })
                .cursor_pointer()
                .text_size(crate::theme::fsz(11.))
                .font_weight(if on { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                .text_color(if on { rgb(0xFFFFFF) } else { t.c(t.t2) })
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.server_audit_filter = fkey;
                    cx.notify();
                }))
                .child(flabel),
        );
    }
    card = card.child(filter_bar);

    if is_loading {
        card = card.child(line(w.t("Chargement…", "Loading…").into(), t));
    } else if filtered.is_empty() {
        card = card.child(line(
            w.t("Aucune action enregistrée.", "No audit entries yet.").into(),
            t,
        ));
    } else {
        let log_list = crate::ui::room_settings::log_list("so-audit-list", &filtered, w, t, true);
        card = card.child(log_list);
    }
    card
}
