//! Who the server is: its picture, its name, its sentence, who may enter, its link.

use gpui::{Context, Div, FontWeight, ObjectFit, Stateful, div, img, prelude::*, px, rgb, rgba};

use crate::{
    assets::icon,
    i18n::Words,
    protocol::ServerInfo,
    theme::ThemeTokens,
    ui::{RooftopApp, server_card, sidebar::{space_initial_of, space_tint_of}, styled_text_area, styled_text_input},
};

use super::{heading, line, soft};

pub(super) fn identity(
    mut card: Stateful<Div>,
    app: &RooftopApp,
    info: Option<&ServerInfo>,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let invitation = info.as_ref().and_then(|i| i.invitation).unwrap_or(false);
    let state = app.server_opt_state;
    let cur_slug = app.current_space_slug();
    let cur_name = info
        .as_ref()
        .map(|i| i.name.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Rooftop".to_string());
    let icon_id = info
        .as_ref()
        .and_then(|i| i.icon.clone())
        .filter(|s| !s.trim().is_empty());
    let has_icon = icon_id.is_some();
    let server_icon_img = icon_id.as_deref().and_then(|iid| {
        let u = format!("{}/files/{iid}", app.active_server_url.trim_end_matches('/'));
        app.fetch_remote_image(u.clone());
        app.images.get_remote(&u)
    });
    let draft_private = app.server_opt_private;
    let has_banner = info.as_ref().and_then(|i| i.banner.as_deref()).is_some_and(|b| !b.trim().is_empty());
    let banner_img = app.resolve_server_banner();
    let (tint_from, tint_to) = space_tint_of(&cur_name);
    let initial = space_initial_of(&cur_name);

    let icon_tile = div()
        .id("so-icon-tile")
        .group("so-icon-grp")
        .relative()
        .flex_shrink_0()
        .w(px(72.))
        .h(px(72.))
        .rounded(px(20.))
        .overflow_hidden()
        .cursor_pointer()
        .bg(if server_icon_img.is_some() {
            gpui::Background::from(t.c(t.s2))
        } else {
            gpui::linear_gradient(
                145.,
                gpui::linear_color_stop(rgb(tint_from), 0.0),
                gpui::linear_color_stop(rgb(tint_to), 1.0),
            )
        })
        .border_1()
        .border_color(t.hairline_strong())
        .flex()
        .items_center()
        .justify_center()
        .on_click(cx.listener(|this, _, _, cx| this.upload_server_icon(cx)))
        .when_some(server_icon_img, |el, im| {
            el.child(img(im).size_full().object_fit(ObjectFit::Cover))
        })
        .when(!has_icon, |el| {
            el.child(
                div()
                    .text_size(crate::theme::fsz(26.))
                    .font_weight(FontWeight::BOLD)
                    .text_color(rgb(0xFFFFFF))
                    .child(initial),
            )
        })
        .child(
            div()
                .absolute()
                .inset_0()
                .bg(rgba(0x00000088))
                .opacity(0.0)
                .group_hover("so-icon-grp", |s| s.opacity(1.0))
                .flex()
                .items_center()
                .justify_center()
                .child(icon("image-plus", 22., rgb(0xFFFFFF))),
        );

    let access_btn = |id: &'static str, active: bool, title: &'static str, sub: &'static str, set_priv: bool| {
        div()
            .id(id)
            .flex_1()
            .min_w_0()
            .px_3()
            .py(px(8.))
            .rounded(px(10.))
            .bg(if active { t.ca(t.accent, 0x1E) } else { t.c(t.s2) })
            .border_1()
            .border_color(if active { t.c(t.accent) } else { t.c(t.border) })
            .hover(move |s| {
                if active {
                    s
                } else {
                    s.bg(t.c(t.s3))
                }
            })
            .cursor_pointer()
            .flex()
            .flex_col()
            .gap(px(2.))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.server_opt_private = set_priv;
                cx.notify();
            }))
            .child(
                div()
                    .text_xs()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t1))
                    .child(title),
            )
            .child(
                div()
                    .text_size(crate::theme::fsz(10.5))
                    .text_color(t.c(t.t3))
                    .child(sub),
            )
    };

    card = card
        .child(
            div()
                .p_3()
                .rounded(px(12.))
                .bg(t.c(t.s0))
                .border_1()
                .border_color(t.hairline())
                .flex()
                .items_center()
                .gap_3()
                .child(icon_tile)
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(6.))
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap_2()
                                .child(
                                    div()
                                        .id("so-icon-pick")
                                        .role(gpui::Role::Button)
                                        .aria_label(w.t("Choisir un logo", "Upload icon"))
                                        .px_3()
                                        .py(px(6.))
                                        .rounded(px(8.))
                                        .bg(t.c(t.s2))
                                        .border_1()
                                        .border_color(t.hairline_strong())
                                        .hover(|s| s.bg(t.c(t.s3)))
                                        .flex()
                                        .items_center()
                                        .gap(px(6.))
                                        .text_xs()
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.t1))
                                        .cursor_pointer()
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.upload_server_icon(cx);
                                        }))
                                        .child(icon("image-plus", 13., t.c(t.t1)))
                                        .child(w.t("Choisir un logo", "Upload icon")),
                                )
                                .when(has_icon, |row| {
                                    row.child(
                                        soft("so-icon-remove".into(), w.t("Retirer", "Remove").into(), true, t)
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.remove_server_icon(cx);
                                            })),
                                    )
                                }),
                        )
                        .child(
                            div()
                                .text_size(crate::theme::fsz(11.))
                                .text_color(t.c(t.t3))
                                .child(w.t(
                                    "PNG, JPG ou WebP · Recadrage avec aperçu en direct.",
                                    "PNG, JPG, or WebP · Built-in crop with live preview.",
                                )),
                        ),
                ),
        )
        .child(heading(w.t("Nom du serveur", "Server name"), t))
        .child(
            div()
                .px(px(10.))
                .py(px(7.))
                .rounded(px(8.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.c(t.border))
                .child(styled_text_input(
                    "so-name-in",
                    app.server_name_input.downgrade(),
                    w.t("Ex. Mon équipe, Guilde…", "e.g. My squad, Guild…"),
                    t.c(t.s2),
                    t.ca(t.accent, 0),
                    t.c(t.t1),
                    t.c(t.t3),
                )),
        )
        .child(heading(w.t("Description", "Description"), t))
        .child(
            div()
                .px(px(10.))
                .py(px(7.))
                .rounded(px(8.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.c(t.border))
                .child(styled_text_input(
                    "so-about-in",
                    app.server_about_input.downgrade(),
                    w.t("Une phrase, en haut de la colonne et sur les invitations", "One line, atop the rooms and on invites"),
                    t.c(t.s2),
                    t.ca(t.accent, 0),
                    t.c(t.t1),
                    t.c(t.t3),
                )),
        )
        .child(div().text_size(crate::theme::fsz(12.)).text_color(t.c(t.t2)).child("[accent:★] [green:GG] [gold:⚡]"))
        .child(heading(w.t("Bannière", "Banner"), t))
        .child(
            div()
                .flex()
                .items_center()
                .gap_3()
                .child(
                    div()
                        .id("so-banner-tile")
                        .flex_shrink_0()
                        .w(px(144.))
                        .h(px(48.))
                        .rounded(px(10.))
                        .overflow_hidden()
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.hairline_strong())
                        .flex()
                        .items_center()
                        .justify_center()
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, _| this.upload_server_banner()))
                        .when_some(banner_img, |el, im| el.child(img(im).size_full().object_fit(ObjectFit::Cover)))
                        .when(!has_banner, |el| el.child(icon("image-plus", 18., t.c(t.t3)))),
                )
                .child(
                    soft("so-banner-pick".into(), w.t("Choisir une bannière", "Choose banner").into(), false, t)
                        .on_click(cx.listener(|this, _, _, _| this.upload_server_banner())),
                )
                .when(has_banner, |row| {
                    row.child(
                        soft("so-banner-move".into(), w.t("Repositionner", "Reposition").into(), false, t)
                            .on_click(cx.listener(|this, _, _, cx| this.reposition_server_banner(cx))),
                    )
                    .child(
                        soft("so-banner-remove".into(), w.t("Retirer", "Remove").into(), true, t)
                            .on_click(cx.listener(|this, _, _, cx| this.remove_server_banner(cx))),
                    )
                }),
        )
        .child(line(w.t("En haut de la colonne des salons. Image ou GIF.", "At the top of the rooms column. An image or a GIF.").into(), t))
        .child(heading(w.t("Site", "Website"), t))
        .child(
            div()
                .px(px(10.))
                .py(px(7.))
                .rounded(px(8.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.c(t.border))
                .child(styled_text_input(
                    "so-site-in",
                    app.server_site_input.downgrade(),
                    "rooftop.gg",
                    t.c(t.s2),
                    t.ca(t.accent, 0),
                    t.c(t.t1),
                    t.c(t.t3),
                )),
        )
        .child(heading(w.t("Règles", "Rules"), t))
        .child(
            styled_text_area(
                "so-rules-in",
                app.server_rules_input.downgrade(),
                w.t("Une règle par ligne", "One rule per line"),
                t.c(t.s2),
                t.c(t.border),
                t.c(t.t1),
                t.c(t.t3),
            )
            .key_context("RulesInput EditableText")
            .min_h(px(92.))
            .max_h(px(180.))
            .px(px(10.))
            .py(px(7.))
            .rounded(px(8.))
            .text_xs(),
        )
        .child(line(
            w.t(
                "Lues une fois en arrivant, avec « J'ai lu, j'entre ». Sans règles, pas de fenêtre.",
                "Read once on arrival, with « I've read them, let me in ». No rules, no window.",
            )
            .into(),
            t,
        ))
        .child(heading(w.t("Accès", "Access"), t))
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(access_btn(
                    "so-acc-priv",
                    draft_private,
                    w.t("Privé", "Private"),
                    w.t("Sur invitation uniquement", "Invite only"),
                    true,
                ))
                .child(access_btn(
                    "so-acc-pub",
                    !draft_private,
                    w.t("Public", "Public"),
                    w.t("Visible sur Rooftop", "Visible on Rooftop"),
                    false,
                )),
        )
        .child(div().h(px(1.)).bg(t.hairline()));

    if invitation {
        let label = match state {
            Some("link-armed") => w.t("Sûr ?", "Sure?"),
            Some("link") => w.t("Lien réinitialisé", "Link reset"),
            _ => w.t("Réinitialiser le lien", "Reset link"),
        };
        let slug_copy = cur_slug.clone();
        card = card
            .child(heading(w.t("Lien d'invitation", "Invitation link"), t))
            .child(line(w.t("L'ancien lien ne marchera plus. Ceux qui ont déjà accès ne perdent rien.", "The old link stops working. Those already in lose nothing.").into(), t))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .when_some(slug_copy, |row, sl| {
                        row.child(
                            soft("so-link-copy".into(), w.t("Copier le lien", "Copy link").into(), false, t)
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.copy_space_link(&sl, cx);
                                })),
                        )
                    })
                    .child(soft("so-link".into(), label.into(), true, t).on_click(cx.listener(|this, _, _, cx| this.reset_server_link(cx)))),
            );
    }
    card
}

/// « Enregistrer », under the tab: lit once something was typed that the server does not have.
pub(super) fn save_bar(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let info = app.server_info.as_ref();
    let cur_name = info.map(|i| i.name.clone()).filter(|s| !s.is_empty()).unwrap_or_else(|| "Rooftop".to_string());
    let cur_about = info.and_then(|i| i.about.clone()).unwrap_or_default();
    let cur_private = info.is_some_and(|i| i.access.as_deref().map_or(i.invitation == Some(true), |a| a == "private"));
    let draft_name = app.server_name_input.read(cx).as_str().trim().to_string();
    let draft_about = app.server_about_input.read(cx).as_str().trim().to_string();
    let draft_private = app.server_opt_private;
    let cur_site = info.and_then(|i| i.site.clone()).unwrap_or_default();
    let cur_rules = info.and_then(|i| i.rules.clone()).unwrap_or_default();
    let draft_site = app.server_site_input.read(cx).as_str().to_string();
    let draft_rules = server_card::clean_rules(app.server_rules_input.read(cx).as_str());
    let site_dirty = draft_site.trim() != cur_site && server_card::clean_site(&draft_site).is_none_or(|s| s != cur_site);
    let is_dirty = draft_name != cur_name.trim()
        || draft_about != cur_about.trim()
        || site_dirty
        || draft_rules != cur_rules
        || draft_private != cur_private;
    div()
        .flex_none()
        .px(px(24.))
        .py(px(12.))
        .bg(t.c(t.s0))
        .border_t_1()
        .border_color(t.hairline())
        .flex()
        .justify_end()
        .child(
            div()
                .id("so-save")
                .aria_disabled(!is_dirty)
                .role(gpui::Role::Button)
                .aria_label(w.t("Enregistrer", "Save changes"))
                .h(px(34.))
                .px_4()
                .rounded(px(8.))
                .bg(if is_dirty {
                    t.btn_pri_bg()
                } else {
                    gpui::Background::from(t.c(t.s2))
                })
                .when(!is_dirty, |el| el.opacity(0.6))
                .flex()
                .items_center()
                .justify_center()
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(if is_dirty { rgb(0xFFFFFF) } else { t.c(t.t3) })
                .when(is_dirty, |el| {
                    el.cursor_pointer().on_click(cx.listener(|this, _, _, cx| {
                        this.save_server_settings(cx);
                    }))
                })
                .child(w.t("Enregistrer", "Save changes")),
        )
}
