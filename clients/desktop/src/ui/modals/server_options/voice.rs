//! The server's voice rooms when nobody talks.

use gpui::{Context, Div, FontWeight, SharedString, Stateful, div, prelude::*, px, rgb};

use crate::{
    assets::icon,
    i18n::Words,
    protocol::{ClientMessage, ServerInfo},
    theme::ThemeTokens,
    ui::RooftopApp,
};

use super::heading;

/// The room the silent ones are moved to, and after how long.
pub(super) fn afk(
    mut card: Stateful<Div>,
    app: &RooftopApp,
    info: Option<&ServerInfo>,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let cur_afk_id = info.as_ref().and_then(|i| i.afk_channel_id.clone());
    let cur_afk_timeout = info.as_ref().and_then(|i| i.afk_timeout_secs).unwrap_or(0);
    let voice_channels: Vec<(String, String)> = app
        .channels
        .iter()
        .filter(|c| c.kind == "voice")
        .map(|c| (c.id.clone(), c.name.clone()))
        .collect();
    let cur_afk_label = cur_afk_id
        .as_deref()
        .and_then(|id| voice_channels.iter().find(|(cid, _)| cid == id).map(|(_, n)| n.clone()))
        .unwrap_or_else(|| w.t("Aucun", "None").to_string());

    card = card
        .child(div().pt_2().child(heading(w.t("Salon AFK & inactivité", "AFK channel & inactivity"), t)))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .child(div().text_xs().text_color(t.c(t.t2)).child(w.t("Salon AFK", "AFK channel")))
                .child(
                    div()
                        .id("so-afk-channel-btn")
                        .px_3()
                        .py(px(5.))
                        .rounded(px(8.))
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.c(t.border))
                        .hover(|s| s.border_color(t.c(t.s4)))
                        .flex()
                        .items_center()
                        .gap_2()
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.afk_channel_menu_open = !this.afk_channel_menu_open;
                            cx.notify();
                        }))
                        .child(div().text_xs().text_color(t.c(t.t1)).child(cur_afk_label))
                        .child(icon("chevron-down", 12., t.c(t.t3))),
                ),
        );

    if app.afk_channel_menu_open {
        let mut menu = div()
            .rounded(px(8.))
            .bg(t.c(t.s0))
            .border_1()
            .border_color(t.c(t.border))
            .p_1()
            .flex()
            .flex_col()
            .gap(px(2.))
            .child(
                div()
                    .id("so-afk-opt-none")
                    .px_2()
                    .py(px(5.))
                    .rounded(px(6.))
                    .bg(if cur_afk_id.is_none() { t.ca(t.accent, 0x22) } else { t.c(t.s0) })
                    .hover(|s| s.bg(t.c(t.s2)))
                    .text_xs()
                    .text_color(if cur_afk_id.is_none() { t.c(t.t1) } else { t.c(t.t2) })
                    .cursor_pointer()
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.afk_channel_menu_open = false;
                        this.send_server_raw(ClientMessage::Settings {
                            afk_channel_id: Some(None),
                            afk_timeout_secs: None,
                        });
                        cx.notify();
                    }))
                    .child(w.t("Aucun", "None")),
            );
        for (cid, cname) in voice_channels {
            let selected = cur_afk_id.as_deref() == Some(cid.as_str());
            let cid_click = cid.clone();
            menu = menu.child(
                div()
                    .id(SharedString::from(format!("so-afk-opt-{cid}")))
                    .px_2()
                    .py(px(5.))
                    .rounded(px(6.))
                    .bg(if selected { t.ca(t.accent, 0x22) } else { t.c(t.s0) })
                    .hover(|s| s.bg(t.c(t.s2)))
                    .text_xs()
                    .text_color(if selected { t.c(t.t1) } else { t.c(t.t2) })
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.afk_channel_menu_open = false;
                        this.send_server_raw(ClientMessage::Settings {
                            afk_channel_id: Some(Some(cid_click.clone())),
                            afk_timeout_secs: None,
                        });
                        cx.notify();
                    }))
                    .child(cname),
            );
        }
        card = card.child(menu);
    }

    let timeout_pills = [
        (0u32, w.t("Désactivé", "Off")),
        (60, w.t("1 min", "1 min")),
        (300, w.t("5 min", "5 min")),
        (900, w.t("15 min", "15 min")),
        (1800, w.t("30 min", "30 min")),
        (3600, w.t("1 h", "1 hr")),
    ];
    let mut pills_row = div().flex().flex_wrap().gap(px(5.));
    for (secs, label) in timeout_pills {
        let active = cur_afk_timeout == secs;
        pills_row = pills_row.child(
            div()
                .id(SharedString::from(format!("so-afk-to-{secs}")))
                .px(px(9.))
                .py(px(4.))
                .rounded(px(7.))
                .bg(if active { t.c(t.accent) } else { t.c(t.s2) })
                .border_1()
                .border_color(if active { t.c(t.accent) } else { t.c(t.border) })
                .hover(move |s| if active { s } else { s.border_color(t.c(t.s4)) })
                .text_xs()
                .font_weight(if active { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                .text_color(if active { rgb(0xFFFFFF) } else { t.c(t.t2) })
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.send_server_raw(ClientMessage::Settings {
                        afk_channel_id: None,
                        afk_timeout_secs: Some(secs),
                    });
                    cx.notify();
                }))
                .child(label),
        );
    }
    card = card
        .child(div().text_xs().text_color(t.c(t.t2)).child(w.t("Délai d'inactivité", "Inactivity timeout")))
        .child(pills_row);
    card
}
