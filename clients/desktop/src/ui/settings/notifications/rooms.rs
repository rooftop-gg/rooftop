//! The rooms that do not follow the rest.

use gpui::{Context, Div, FontWeight, SharedString, div, prelude::*, px};

use crate::{
    i18n::Words,
    theme::ThemeTokens,
    ui::{RooftopApp, pieces::settings::{card, card_title_icon}},
};

/// The rooms set apart: which, their name, and what they do.
fn custom_rooms(app: &RooftopApp, w: Words) -> Vec<(String, String, String)> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let mut custom_rooms: Vec<(String, String, String)> = Vec::new();
    let mut seen_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
    for (rid, _) in &app.store.room_notify {
        seen_ids.insert(rid.clone());
    }
    for (rid, _) in &app.store.room_cut {
        seen_ids.insert(rid.clone());
    }
    for rid in seen_ids {
        let mode = app
            .store
            .room_notify_now(&rid, now_ms)
            .unwrap_or_else(|| "all".to_string());
        let cut_until = app.store.room_cut_until(&rid, now_ms);
        if mode == "all" && cut_until.is_none() {
            continue;
        }
        let name = app
            .channels
            .iter()
            .find(|c| c.id == rid)
            .map(|c| format!("# {}", c.name))
            .unwrap_or_else(|| format!("# {rid}"));
        let badge = if let Some(until_ms) = cut_until {
            use chrono::{Local, TimeZone};
            let hhmm = Local
                .timestamp_millis_opt(until_ms as i64)
                .single()
                .map(|dt| dt.format("%H:%M").to_string())
                .unwrap_or_default();
            if hhmm.is_empty() {
                w.t("Muet temporairement", "Snoozed").to_string()
            } else {
                format!("{} {hhmm}", w.t("Muet jusqu'à", "Muted until"))
            }
        } else if mode == "muted" {
            w.t("Muet", "Muted").to_string()
        } else {
            w.t("@mentions uniquement", "@mentions only").to_string()
        };
        custom_rooms.push((rid, name, badge));
    }
    custom_rooms.sort_by(|a, b| a.1.cmp(&b.1));
    custom_rooms
}

pub(super) fn rooms(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let custom_rooms = custom_rooms(app, w);
    let mut card = card(t)
        .child(card_title_icon("hash", w.t("Salons personnalisés", "Custom room overrides"), t));
    if custom_rooms.is_empty() {
        card = card.child(
            div()
                .px_4()
                .py(px(10.))
                .text_xs()
                .text_color(t.c(t.t3))
                .child(w.t(
                    "Tous tes salons suivent les réglages ci-dessus. Clique droit sur un salon pour le passer en @mentions ou Muet.",
                    "All your rooms follow the settings above. Right-click any room to set @mentions only or Muted.",
                )),
        );
    } else {
        for (idx, (rid, name, badge)) in custom_rooms.into_iter().enumerate() {
            let rid_reset = rid.clone();
            card = card.child(
                div()
                    .px_4()
                    .py(px(8.))
                    .when(idx > 0, |d| d.border_t_1().border_color(t.c(t.border_subtle)))
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_3()
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .items_center()
                            .gap_2()
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(13.))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(t.c(t.t1))
                                    .child(name),
                            )
                            .child(
                                div()
                                    .px_2()
                                    .py(px(2.))
                                    .rounded_full()
                                    .bg(t.c(t.s2))
                                    .border_1()
                                    .border_color(t.c(t.border))
                                    .text_size(crate::theme::fsz(11.))
                                    .text_color(t.c(t.t2))
                                    .child(badge),
                            ),
                    )
                    .child(
                        div()
                            .id(SharedString::from(format!("notif-room-reset-{rid}")))
                            .role(gpui::Role::Button)
                            .aria_label(w.t("Rétablir (Tous)", "Reset (All)"))
                            .flex_shrink_0()
                            .h(px(26.))
                            .px_2()
                            .rounded(px(7.))
                            .bg(t.c(t.s2))
                            .border_1()
                            .border_color(t.c(t.border))
                            .hover(|s| s.bg(t.c(t.s3)).border_color(t.c(t.accent)))
                            .flex()
                            .items_center()
                            .text_size(crate::theme::fsz(11.5))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(t.c(t.t1))
                            .cursor_pointer()
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.set_room_notify(&rid_reset, "all");
                                cx.notify();
                            }))
                            .child(w.t("Rétablir (Tous)", "Reset (All)")),
                    ),
            );
        }
    }
    card
}
