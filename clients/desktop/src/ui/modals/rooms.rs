//! Creating a room or a category, renaming a category, a folder's settings.

use gpui::{Context, FontWeight, SharedString, Window, div, prelude::*, px};

use crate::{
    assets::icon,
    i18n::Words,
    store::space_folder_title,
    theme::ThemeTokens,
    ui::{RooftopApp, RoomKind, styled_text_input},
};
use super::server_options::SWATCHES;
use crate::ui::pieces::{
    button::{Kind, on_fill, text_button},
    modal::{choice_chip, foot_button, labelled_field, modal_box, modal_title},
    settings::{segment, segments, setting_text, toggle_pill},
};

/// A folder's name and colour: nothing changes before « Enregistrer ».
pub(super) fn render_space_folder_modal(
    app: &mut RooftopApp,
    id: String,
    color: String,
    max_w: f32,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    // What it is called without a name.
    let servers = app.store.space_folders.iter().find(|f| f.id == id).map(|f| space_folder_title("", &app.space_names(&f.slugs)));
    let colors = std::iter::once((w.t("Sans couleur", "No color"), "", t.s3)).chain(SWATCHES[3..].iter().copied()).map(|(label, hex, rgb)| {
        let id = id.clone();
        let chosen = color.eq_ignore_ascii_case(hex);
        div()
            .id(gpui::SharedString::from(format!("folder-color-{hex}")))
            .role(gpui::Role::Button)
            .aria_label(label)
            .aria_selected(chosen)
            .w(px(26.))
            .h(px(26.))
            .rounded_full()
            .border_2()
            .border_color(if chosen { t.c(t.t1) } else { gpui::rgba(0) })
            .p(px(2.))
            .cursor_pointer()
            .tooltip(crate::ui::tooltip_pill(label, t))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.active_modal = Some(crate::ui::ModalKind::SpaceFolder { id: id.clone(), color: hex.to_string() });
                // The click took the keyboard from the name: Enter still saves.
                this.pending_focus = Some(gpui::Focusable::focus_handle(&this.room_name_input, cx));
                cx.notify();
            }))
            .child(
                div().size_full().rounded_full().bg(t.c(rgb)).flex().items_center().justify_center()
                    .when(hex.is_empty(), |el| el.child(icon("x", 10., t.c(t.t2)))),
            )
    }).collect::<Vec<_>>();
    let colors = div()
        .flex()
        .flex_col()
        .gap(px(6.))
        .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t3)).child(w.t("Couleur", "Color")))
        .child(div().flex().flex_wrap().gap(px(6.)).children(colors));
    name_card(
        app,
        w.t("Réglages du dossier", "Folder settings"),
        w.t("Nom du dossier", "Folder name"),
        servers,
        w.t("Enregistrer", "Save"),
        Some(colors.into_any_element()),
        RooftopApp::submit_space_folder_settings,
        max_w,
        t,
        cx,
    )
}

/// One name to type, what else goes with it, and the two buttons. `unnamed`: what the field shows while empty, `label` then goes above it.
#[allow(clippy::too_many_arguments)]
fn name_card(
    app: &mut RooftopApp,
    title: &'static str,
    label: &'static str,
    unnamed: Option<String>,
    submit_lbl: &'static str,
    extra: Option<gpui::AnyElement>,
    submit: fn(&mut RooftopApp, &mut Context<RooftopApp>),
    max_w: f32,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement + use<> {
    let w = Words::new(app.store.lang);
    modal_box(400., max_w, t)
        .on_key_down(cx.listener(move |this, ev: &gpui::KeyDownEvent, _, cx| {
            if ev.keystroke.key == "enter" {
                submit(this, cx);
            } else if ev.keystroke.key == "escape" {
                this.active_modal = None;
                cx.notify();
            }
        }))
        .child(
            div()
                .text_sm()
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(t.t1))
                .child(title),
        )
        .when(unnamed.is_some(), |el| {
            el.child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t3)).child(label))
        })
        .child(
            styled_text_input(
                "cat-name-input",
                app.room_name_input.downgrade(),
                unnamed.map_or(gpui::SharedString::from(label), Into::into),
                t.c(t.input_well),
                t.c(t.border),
                t.c(t.t1),
                t.c(t.t3),
            )
            .aria_label(label)
            .w_full()
            .h(px(36.))
            .py(px(9.))
            .px_3()
            .rounded(px(8.)),
        )
        .children(extra)
        .child(
            div()
                .flex()
                .items_center()
                .justify_end()
                .gap_2()
                .child(
                    text_button("cat-modal-cancel", Kind::Quiet, w.t("Annuler", "Cancel"), t)
                        .h(px(32.))
                        .text_size(crate::theme::fsz(13.))
                        .font_weight(FontWeight::MEDIUM)
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.active_modal = None;
                            cx.notify();
                        })),
                )
                .child(
                    div()
                        .id("cat-modal-submit")
                        .role(gpui::Role::Button)
                        .aria_label(submit_lbl)
                        .px_3()
                        .h(px(32.))
                        .rounded(px(8.))
                        .bg(t.c(t.accent))
                        .hover(|s| s.opacity(0.9))
                        .flex()
                        .items_center()
                        .cursor_pointer()
                        .text_size(crate::theme::fsz(13.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(on_fill())
                        .on_click(cx.listener(move |this, _, _, cx| {
                            submit(this, cx);
                        }))
                        .child(submit_lbl),
                ),
        )
}

/// « Nouveau salon »: a text room, a voice room or a category. A category's new name is typed in the same window.
pub(super) fn render_create_room(app: &mut RooftopApp, max_w: f32, t: ThemeTokens, window: &Window, cx: &mut Context<RooftopApp>) -> impl IntoElement + use<> {
    let w = Words::new(app.store.lang);
    let draft = app.room_draft.clone();
    let manages = app.can_create_text_channel();
    let is_category = draft.kind == RoomKind::Category;
    let (title, go) = match (is_category, draft.renaming.is_some()) {
        (_, true) => (w.t("Renommer la catégorie", "Rename category"), w.t("Renommer", "Rename")),
        (true, _) => (w.t("Nouvelle catégorie", "New category"), w.t("Créer la catégorie", "Create category")),
        _ => (w.t("Nouveau salon", "New room"), w.t("Créer le salon", "Create the room")),
    };
    let kinds = (manages && draft.renaming.is_none()).then(|| {
        segments(0., 10., t).w_full().gap(px(4.)).children(
            [
                (RoomKind::Text, "create-room-kind-text", "hash", w.t("Texte", "Text")),
                (RoomKind::Voice, "create-room-kind-voice", "volume-2", w.t("Vocal", "Voice")),
                (RoomKind::Category, "create-room-kind-category", "folder-open", w.t("Catégorie", "Category")),
            ]
            .map(|(kind, id, ico, label)| {
                let on = draft.kind == kind;
                segment(id, on, t)
                    .role(gpui::Role::Button)
                    .aria_label(label)
                    .aria_selected(on)
                    .h(px(32.))
                    .rounded(px(8.))
                    .gap(px(6.))
                    .text_size(crate::theme::fsz(13.))
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.room_draft.set_kind(kind);
                        // The click took the keyboard from the name: one goes on typing.
                        this.pending_focus = Some(gpui::Focusable::focus_handle(&this.room_name_input, cx));
                        cx.notify();
                    }))
                    .child(icon(ico, 14., if on { t.c(t.t1) } else { t.c(t.t3) }))
                    .child(label)
            }),
        )
    });
    let hint = if is_category { String::new() } else { app.default_room_name() };
    let name = labelled_field("create-room-name", w.t("Nom", "Name"), hint, &app.room_name_input, t, window, cx);
    let topic = (!is_category)
        .then(|| labelled_field("create-room-topic", w.t("Sujet, facultatif", "Topic (optional)"), "", &app.room_topic_input, t, window, cx));
    let categories = (manages && !is_category && !app.categories.is_empty()).then(|| {
        let mut all = vec![(None, w.t("Aucune", "None").to_string())];
        all.extend(app.sorted_categories().into_iter().map(|c| (Some(c.id), c.name)));
        div()
            .flex()
            .flex_col()
            .gap_2()
            .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t3)).child(w.t("Catégorie", "Category")))
            .child(
                div().id("create-room-categories").max_h(px(116.)).overflow_y_scroll().flex().flex_wrap().gap(px(6.)).children(
                    all.into_iter().map(|(id, label)| {
                        choice_chip(SharedString::from(format!("create-room-cat-{}", id.as_deref().unwrap_or("none"))), label, draft.category == id, t)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.room_draft.category = id.clone();
                                cx.notify();
                            }))
                    }),
                ),
            )
    });
    let private = (!is_category).then(|| {
        switch_line(
            "create-room-private",
            if draft.private { "lock" } else { "unlock" },
            w.t("Salon privé", "Private room"),
            w.t("Seules les personnes invitées entrent", "Only invited people can enter"),
            draft.private,
            t,
        )
        .on_click(cx.listener(|this, _, _, cx| {
            let on = !this.room_draft.private;
            this.room_draft.set_private(on);
            cx.notify();
        }))
    });
    let encrypted = (manages && draft.kind == RoomKind::Text).then(|| {
        switch_line(
            "create-room-e2ee-toggle",
            "shield",
            w.t("Chiffrement de bout en bout (E2EE)", "End-to-end encrypted (E2EE)"),
            w.t(
                "Salon privé post-quantique : le serveur ne lit jamais le contenu des messages ni des fichiers.",
                "Post-quantum private channel: the server never sees message or file contents.",
            ),
            draft.encrypted,
            t,
        )
        .on_click(cx.listener(|this, _, _, cx| {
            let on = !this.room_draft.encrypted;
            this.room_draft.set_encrypted(on);
            cx.notify();
        }))
    });
    let about = (is_category && draft.renaming.is_none()).then(|| {
        div().text_size(crate::theme::fsz(13.)).text_color(t.c(t.t2)).child(w.t(
            "Elle range les salons sous un même titre. Pour la renommer, la même fenêtre s'ouvre avec son nom.",
            "It groups rooms under one title. To rename it, this same window opens with its name.",
        ))
    });
    modal_box(420., max_w, t)
        .child(modal_title("create-room-close", title, w, t, cx))
        .children(kinds)
        .child(name)
        .children(topic)
        .children(categories)
        .children(private)
        .children(encrypted)
        .children(about)
        .child(
            div()
                .flex()
                .gap_2()
                .child(
                    foot_button("create-room-cancel", Kind::Soft, w.t("Annuler", "Cancel"), t)
                        .on_click(cx.listener(|this, _, _, cx| this.close_active_modal(cx))),
                )
                .child(
                    foot_button("create-room-submit", Kind::Flat, go, t)
                        .on_click(cx.listener(|this, _, _, cx| this.submit_create_room(cx))),
                ),
        )
}

/// What is on or off, in a small window: a sign, what it is, the switch. The whole line takes the click.
fn switch_line(id: &'static str, sign: &'static str, name: &'static str, about: &'static str, on: bool, t: ThemeTokens) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .role(gpui::Role::Switch)
        .aria_label(name)
        .aria_toggled(if on { gpui::Toggled::True } else { gpui::Toggled::False })
        .w_full()
        .flex()
        .items_center()
        .gap(px(10.))
        .cursor_pointer()
        .child(div().w(px(28.)).flex_none().flex().justify_center().child(icon(sign, 15., t.c(t.t2))))
        .child(setting_text(name, about, 13., t))
        .child(toggle_pill(id, on, t))
}
