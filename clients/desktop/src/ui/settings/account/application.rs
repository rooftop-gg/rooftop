//! The app itself: its version, its update, the rules.

use gpui::{Context, Div, FontWeight, div, prelude::*, px, rgb};

use crate::{
    i18n::{Lang, Words},
    theme::ThemeTokens,
    ui::{
        RooftopApp,
        pieces::button::{Kind, text_button},
        pieces::settings::{card, card_title_icon, label, row, row_below, setting_label, soft_button},
    },
    updater::UpdateStatus,
};

pub(super) fn application(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    card(t)
        .child(card_title_icon("package", "Application", t))
        .child(
            row(8.)
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(4.))
                        .child(label(format!("Rooftop {}", crate::version::app_version()), t))
                        .when_some(
                            app.update_status.short_label(app.store.lang == Lang::En),
                            |col, st| {
                                col.child(
                                    div()
                                        .text_xs()
                                        .text_color(match app.update_status {
                                            UpdateStatus::Ready { .. }
                                            | UpdateStatus::Installing { .. }
                                            | UpdateStatus::Downloading { .. } => t.c(t.green),
                                            UpdateStatus::Failed(_) => t.c(t.red_hi),
                                            _ => t.c(t.t3),
                                        })
                                        .child(st),
                                )
                            },
                        )
                        .when_some(
                            match app.update_status {
                                UpdateStatus::Downloading { percent, .. } => Some(percent),
                                _ => None,
                            },
                            |col, pct| {
                                col.child(
                                    div()
                                        .w(px(160.))
                                        .h(px(5.))
                                        .rounded_full()
                                        .bg(t.c(t.s2))
                                        .overflow_hidden()
                                        .child(
                                            div()
                                                .h_full()
                                                .w(gpui::relative((pct as f32 / 100.0).clamp(0.04, 1.0)))
                                                .rounded_full()
                                                .bg(t.c(t.green)),
                                        ),
                                )
                            },
                        ),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child({
                            let sure = app.is_update_sure_active();
                            match &app.update_status {
                                UpdateStatus::Ready { .. } => div()
                                    .id("acc-upd-install")
                                    .h(px(30.))
                                    .px_3()
                                    .rounded(px(8.))
                                    .bg(if sure { t.c(t.red) } else { t.c(t.green) })
                                    .hover(|s| s.opacity(0.9))
                                    .flex()
                                    .items_center()
                                    .text_xs()
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(if sure {
                                        rgb(0xFFFFFF)
                                    } else {
                                        rgb(0x0D2616)
                                    })
                                    .cursor_pointer()
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.press_install_update(cx);
                                    }))
                                    .child(if sure {
                                        w.t("Couper l'appel ?", "End the call?")
                                    } else {
                                        w.t("Redémarrer", "Restart")
                                    })
                                    .into_any_element(),
                                UpdateStatus::Installing { .. } => div()
                                    .h(px(30.))
                                    .px_3()
                                    .rounded(px(8.))
                                    .bg(t.c(t.s2))
                                    .border_1()
                                    .border_color(t.c(t.border))
                                    .flex()
                                    .items_center()
                                    .text_xs()
                                    .text_color(t.c(t.green))
                                    .child(w.t("Redémarrage…", "Restarting…"))
                                    .into_any_element(),
                                UpdateStatus::Deferred { .. } => div()
                                    .id("acc-upd-dlnow")
                                    .role(gpui::Role::Button)
                                    .aria_label(w.t("Télécharger", "Download"))
                                    .h(px(30.))
                                    .px_3()
                                    .rounded(px(8.))
                                    .bg(t.c(t.accent))
                                    .hover(|s| s.opacity(0.9))
                                    .flex()
                                    .items_center()
                                    .text_xs()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(rgb(0xFFFFFF))
                                    .cursor_pointer()
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.check_for_updates(true);
                                        cx.notify();
                                    }))
                                    .child(w.t("Télécharger", "Download"))
                                    .into_any_element(),
                                UpdateStatus::Downloading { percent, .. } => div()
                                    .h(px(30.))
                                    .px_3()
                                    .rounded(px(8.))
                                    .bg(t.c(t.s2))
                                    .border_1()
                                    .border_color(t.c(t.border))
                                    .flex()
                                    .items_center()
                                    .text_xs()
                                    .text_color(t.c(t.green))
                                    .child(format!("{percent} %"))
                                    .into_any_element(),
                                UpdateStatus::Failed(_) => div()
                                    .flex()
                                    .items_center()
                                    .gap(px(6.))
                                    .child(
                                        soft_button("acc-upd-retry", t)
                                            .text_xs()
                                            .text_color(t.c(t.t1))
                                            .cursor_pointer()
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.check_for_updates(true);
                                                cx.notify();
                                            }))
                                            .child(w.t("Réessayer", "Retry")),
                                    )
                                    .child(
                                        text_button(
                                            "acc-upd-download-manual",
                                            Kind::Accent,
                                            w.t("Télécharger", "Download"),
                                            t,
                                        )
                                        .aria_label(w.t("Télécharger", "Download"))
                                        .h(px(30.))
                                        .px_3()
                                        .text_xs()
                                        .on_click(|_, _, _| {
                                            crate::os_shell::open_external("https://rooftop.gg/download");
                                        }),
                                    )
                                    .into_any_element(),
                                _ => soft_button("acc-upd-check", t)
                                    .text_xs()
                                    .text_color(t.c(t.t1))
                                    .cursor_pointer()
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.check_for_updates(true);
                                        cx.notify();
                                    }))
                                    .child(w.t("Rechercher", "Check"))
                                    .into_any_element(),
                            }
                        }),
                ),
        )
        .child(
            row_below(8., t)
                .child(setting_label(
                    w.t("Règles de la communauté", "Community rules"),
                    w.t(
                        "Ce qui est interdit sur Rooftop, et comment signaler.",
                        "What is not allowed on Rooftop, and how to report it.",
                    ),
                    t,
                ))
                .child(
                    soft_button("acc-rules", t)
                        .text_xs()
                        .text_color(t.c(t.t1))
                        .cursor_pointer()
                        .on_click(|_, _, _| {
                            crate::os_shell::open_external("https://rooftop.gg/rules");
                        })
                        .child(w.read()),
                ),
        )
}
