//! Deleting the account.

use gpui::{Context, Div, FontWeight, div, prelude::*, px, rgba};

use crate::{
    i18n::Words,
    theme::ThemeTokens,
    ui::{RooftopApp, pieces::settings::{card, card_title_icon, row}},
};

pub(super) fn danger(w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    card(t)
        .child(card_title_icon("trash-2", w.t("Zone sensible", "Danger zone"), t))
        .child(
            row(8.)
                .gap_3()
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .text_size(crate::theme::fsz(13.5))
                        .text_color(t.c(t.t1))
                        .child(w.t("Supprimer", "Delete")),
                )
                .child(
                    div()
                        .id("acc-delete-btn")
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Supprimer mon compte", "Delete my account"))
                        .flex_shrink_0()
                        .h(px(30.))
                        .px_3()
                        .rounded(px(8.))
                        .bg(rgba(0))
                        .border_1()
                        .border_color(t.ca(t.red, 0x66))
                        .hover(|s| s.bg(t.ca(t.red, 0x1A)))
                        .flex()
                        .items_center()
                        .text_xs()
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(t.c(t.red_hi))
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| this.open_delete_account(cx)))
                        .child(w.t("Supprimer mon compte", "Delete my account")),
                ),
        )
}
