//! Deleting the account.

use gpui::{Context, Div, FontWeight, div, prelude::*, px, rgb, rgba};

use crate::{
    i18n::Words,
    theme::ThemeTokens,
    ui::{RooftopApp, pieces::settings::{card, card_title_icon, row, soft_button}},
};

pub(super) fn danger(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    card(t)
        .child(card_title_icon("trash-2", w.t("Zone sensible", "Danger zone"), t))
        .child(
            row(8.)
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
                                .text_size(crate::theme::fsz(13.5))
                                .text_color(if app.confirm_delete_account {
                                    t.c(t.red_hi)
                                } else {
                                    t.c(t.t1)
                                })
                                .child(w.t("Supprimer", "Delete")),
                        )
                        .when(app.confirm_delete_account, |col| {
                            col.child(
                                div()
                                    .text_xs()
                                    .text_color(t.c(t.red_hi))
                                    .child(w.t(
                                        "Action irréversible : ton compte et toutes tes données seront définitivement supprimés.",
                                        "Irreversible action: your account and all your data will be permanently deleted.",
                                    )),
                            )
                        }),
                )
                .child(
                    div()
                        .flex_shrink_0()
                        .flex()
                        .items_center()
                        .gap_2()
                        .when(app.confirm_delete_account, |row| {
                            row.child(
                                soft_button("acc-delete-cancel", t)
                                    .text_xs()
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(t.c(t.t1))
                                    .cursor_pointer()
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.confirm_delete_account = false;
                                        cx.notify();
                                    }))
                                    .child(w.t("Annuler", "Cancel")),
                            )
                        })
                        .child(
                            div()
                                .id("acc-delete-btn")
                                .role(gpui::Role::Button)
                                .aria_label(if app.confirm_delete_account {
                                w.t("Confirmer la suppression", "Confirm deletion")
                            } else {
                                w.t("Supprimer mon compte", "Delete my account")
                            })
                                .h(px(30.))
                                .px_3()
                                .rounded(px(8.))
                                .bg(if app.confirm_delete_account { t.c(t.red) } else { rgba(0) })
                                .border_1()
                                .border_color(t.ca(t.red, 0x66))
                                .hover(|s| {
                                    if app.confirm_delete_account {
                                        s.bg(t.c(t.red_hi))
                                    } else {
                                        s.bg(t.ca(t.red, 0x1A))
                                    }
                                })
                                .flex()
                                .items_center()
                                .text_xs()
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(if app.confirm_delete_account { rgb(0xFFFFFF) } else { t.c(t.red_hi) })
                                .cursor_pointer()
                                .on_click(cx.listener(|this, _, _, cx| {
                                    if this.confirm_delete_account {
                                        this.delete_my_account();
                                    } else {
                                        this.confirm_delete_account = true;
                                        let w = Words::new(this.store.lang);
                                        this.push_toast(w.t(
                                            "Action irréversible : clique à nouveau pour confirmer ou sur Annuler",
                                            "Irreversible action: click again to confirm or press Cancel",
                                        ));
                                    }
                                    cx.notify();
                                }))
                                .child(if app.confirm_delete_account {
                                    w.t("Confirmer la suppression", "Confirm deletion")
                                } else {
                                    w.t("Supprimer mon compte", "Delete my account")
                                }),
                        ),
                ),
        )
}
