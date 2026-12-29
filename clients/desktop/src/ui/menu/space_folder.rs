//! A folder of servers: its menu, and choosing the folder a server goes in.

use gpui::Context;

use crate::{
    i18n::Words,
    store::{SpaceDrop, SpaceFolder, SpaceRailItem, SpaceRef, space_folder_title},
    theme::ThemeTokens,
    ui::RooftopApp,
};
use gpui::prelude::*;
use super::pieces::{Card, RowSpec, menu_row, menu_sep};

pub(super) fn folder(
    app: &RooftopApp,
    card: Card,
    id: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let items = app.rail_items();
    let Some(place) = items.iter().position(|one| matches!(one, SpaceRailItem::Folder(f) if f.id == id)) else {
        return card;
    };
    let SpaceRailItem::Folder(folder) = items[place].clone() else {
        return card;
    };
    let unread = folder.slugs.iter().any(|slug| app.space_has_unread(slug));
    let slugs = folder.slugs;
    let (id_first, id_last, id_set, id_un) = (id.to_string(), id.to_string(), id.to_string(), id.to_string());
    let mut card = card
        .child(menu_row(
            RowSpec::new("mf-read", w.t("Marquer comme lu", "Mark as read")).ico("check").disabled(!unread),
            t,
            move |this, _, cx| {
                this.close_menu();
                this.mark_space_folder_read(&slugs, cx);
            },
            cx,
        ))
        .child(menu_sep(t))
        .child(menu_row(
            RowSpec::new("mf-first", w.t("Placer en premier", "Move to the top")).ico("chevron-up").disabled(place == 0),
            t,
            move |this, _, cx| {
                this.close_menu();
                this.move_folder_first(&id_first, cx);
            },
            cx,
        ))
        .child(menu_row(
            RowSpec::new("mf-last", w.t("Placer en dernier", "Move to the bottom"))
                .ico("chevron-down")
                .disabled(place + 1 == items.len()),
            t,
            move |this, _, cx| {
                this.close_menu();
                this.move_in_rail(&SpaceRef::Folder(id_last.clone()), None, SpaceDrop::After, cx);
            },
            cx,
        ))
        .child(menu_sep(t))
        .child(menu_row(
            RowSpec::new("mf-settings", w.t("Réglages du dossier", "Folder settings")).ico("settings"),
            t,
            move |this, _, cx| {
                this.close_menu();
                this.open_space_folder_settings(&id_set, cx);
            },
            cx,
        ));
    if !app.store.space_folders_open.is_empty() {
        card = card.child(menu_row(
            RowSpec::new("mf-close", w.t("Fermer tous les dossiers", "Close all folders")).ico("minimize-2"),
            t,
            |this, _, _| {
                this.close_menu();
                this.close_space_folders();
            },
            cx,
        ));
    }
    card.child(menu_row(
        RowSpec::new("mf-ungroup", w.t("Dégrouper les serveurs", "Ungroup servers")).ico("x"),
        t,
        move |this, _, _| {
            this.close_menu();
            this.ungroup_space_folder(&id_un);
        },
        cx,
    ))
}

pub(super) fn to_folder_sub(
    app: &RooftopApp,
    mut card: Card,
    slug: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let folders: Vec<SpaceFolder> = app
        .rail_items()
        .into_iter()
        .filter_map(|one| match one {
            SpaceRailItem::Folder(f) => Some(f),
            SpaceRailItem::Server(_) => None,
        })
        .collect();
    let inside = app.space_folder_id_of(slug);
    if !folders.is_empty() {
        let slug_out = slug.to_string();
        card = card.child(menu_row(
            RowSpec::new("mf-none", w.t("Aucun dossier", "No folder")).checked(inside.is_none()),
            t,
            move |this, _, _| {
                this.close_menu();
                this.take_space_out_of_folder(&slug_out);
            },
            cx,
        ));
    }
    let mut alone = false;
    for folder in &folders {
        let here = inside.as_deref() == Some(folder.id.as_str());
        alone |= here && folder.slugs.len() == 1;
        let (slug_in, id) = (slug.to_string(), folder.id.clone());
        card = card.child(menu_row(
            RowSpec::new(
                format!("mf-to-{}", folder.id),
                space_folder_title(&folder.name, &app.space_names(&folder.slugs)),
            )
            .checked(here),
            t,
            move |this, _, cx| {
                this.close_menu();
                if !here {
                    this.move_in_rail(
                        &SpaceRef::Server(slug_in.clone()),
                        Some(&SpaceRef::Folder(id.clone())),
                        SpaceDrop::Into,
                        cx,
                    );
                }
            },
            cx,
        ));
    }
    let slug_new = slug.to_string();
    card.when(!folders.is_empty(), |card| card.child(menu_sep(t))).child(menu_row(
        RowSpec::new("mf-new", w.t("Nouveau dossier", "New folder")).ico("plus").disabled(alone),
        t,
        move |this, _, cx| {
            this.close_menu();
            this.put_space_in_new_folder(&slug_new, cx);
        },
        cx,
    ))
}
