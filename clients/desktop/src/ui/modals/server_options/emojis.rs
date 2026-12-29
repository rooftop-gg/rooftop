//! The server's own emoji: adding one, removing one.

use gpui::{AnyElement, Context, Div, ObjectFit, Stateful, div, img, prelude::*, px};

use crate::{
    i18n::Words,
    theme::ThemeTokens,
    ui::{RooftopApp, styled_text_input},
};

use super::{heading, line, soft};

pub(super) fn emojis(
    mut card: Stateful<Div>,
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let custom_list = app.custom_emojis.clone();
    card = card.child(
        div()
            .pt_2()
            .flex()
            .items_center()
            .justify_between()
            .child(heading(w.t("Emojis du serveur", "Server emojis"), t))
            .child(
                div()
                    .text_size(crate::theme::fsz(11.))
                    .text_color(t.c(t.t3))
                    .child(format!("{} / {}", custom_list.len(), crate::protocol::CUSTOM_EMOJIS_MAX)),
            ),
    );
    let name_box = div()
        .flex_1()
        .min_w_0()
        .px(px(10.))
        .py(px(6.))
        .rounded(px(8.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.c(t.border))
        .child(styled_text_input(
            "emoji-name-in",
            app.emoji_name_input.downgrade(),
            w.t("nom_emoji (ex: gg_wp)", "emoji_name (e.g. gg_wp)"),
            t.c(t.s2),
            t.c(t.accent),
            t.c(t.t1),
            t.c(t.t3),
        ));
    card = card.child(
        div()
            .flex()
            .items_center()
            .gap_2()
            .child(name_box)
            .child(
                soft(
                    "so-emoji-add".into(),
                    w.t("Ajouter", "Add").into(),
                    false,
                    t,
                )
                .on_click(cx.listener(|this, _, _, cx| this.upload_custom_emoji(cx))),
            ),
    );
    if custom_list.is_empty() {
        card = card.child(line(
            w.t("Aucun emoji personnalisé.", "No custom emojis yet.").into(),
            t,
        ));
    } else {
        for ce in custom_list {
            let del_id = ce.id.clone();
            let preview: AnyElement = if let Some(im) = app.custom_emoji_image(&ce.file_id) {
                img(im)
                    .w(px(22.))
                    .h(px(22.))
                    .object_fit(ObjectFit::Contain)
                    .into_any_element()
            } else {
                div()
                    .w(px(22.))
                    .h(px(22.))
                    .rounded(px(4.))
                    .bg(t.c(t.s3))
                    .into_any_element()
            };
            card = card.child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_2()
                            .min_w_0()
                            .child(preview)
                            .child(
                                div()
                                    .min_w_0()
                                    .text_xs()
                                    .text_color(t.c(t.t1))
                                    .child(format!(":{}:", ce.name)),
                            ),
                    )
                    .child(
                        soft(
                            format!("so-emoji-del-{}", ce.id),
                            w.t("Supprimer", "Delete").into(),
                            true,
                            t,
                        )
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.delete_custom_emoji(del_id.clone(), cx);
                        })),
                    ),
            );
        }
    }
    card
}
