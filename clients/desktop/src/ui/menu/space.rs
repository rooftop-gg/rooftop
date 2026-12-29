//! A server's menu, and a category's.

use gpui::{Context, prelude::*};

use crate::{
    i18n::Words,
    theme::ThemeTokens,
    ui::{RooftopApp, room::local_date_and_hhmm},
};
use super::{MenuSub, pieces::{Card, RowSpec, menu_head_icon, menu_row, menu_sep, menu_sub_row}};

pub(super) fn space(
    app: &RooftopApp,
    mut card: Card,
    slug: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let space = app.spaces.iter().find(|s| s.slug == slug);
    let custom = app.custom_server_by_slug(slug);
    let is_custom = custom.is_some();
    let is_active = app.current_space_slug().as_deref() == Some(slug);
    let is_hub = slug == "hub";
    let name = if is_active {
        app.server_info
            .as_ref()
            .map(|i| i.name.clone())
            .filter(|s| !s.is_empty())
            .or_else(|| custom.map(|s| s.name.clone()))
            .or_else(|| space.map(|s| s.name.clone()))
            .unwrap_or_else(|| "Rooftop".to_string())
    } else if let Some(cs) = custom {
        cs.name.clone()
    } else {
        space.map_or(slug, |s| s.name.as_str()).to_string()
    };
    let is_owner = !is_custom && space.and_then(|s| s.owner) == Some(true);
    let p_caps = is_active.then(|| app.place_caps());
    let can_admin = match &p_caps {
        Some(c) => c.manage_server,
        None => is_owner,
    };
    let head_icon = if is_hub {
        "globe"
    } else if is_custom {
        "server"
    } else {
        "users"
    };
    let head_sub = custom.map(|cs| cs.host());
    card = card.child(menu_head_icon(head_icon, name, head_sub, t));
    let space_has_unread = app.space_has_unread(slug);
    let slug_read = slug.to_string();
    card = card.child(menu_row(
        RowSpec::new("ms-read", w.t("Marquer comme lu", "Mark as read"))
            .ico("check")
            .disabled(!space_has_unread),
        t,
        move |this, _, cx| {
            this.close_menu();
            this.mark_space_read(&slug_read, cx);
        },
        cx,
    ));
    let space_muted = app.is_space_muted(slug);
    let space_until = app.space_cut_until(slug);
    if space_muted || space_until.is_some() {
        let mut spec = RowSpec::new(
            "ms-unmute",
            w.t("Réactiver les notifications", "Unmute notifications"),
        )
        .ico("bell");
        if let Some((date, hhmm)) = space_until.and_then(local_date_and_hhmm) {
            let when = if date == chrono::Local::now().date_naive() {
                hhmm
            } else {
                format!("{} {hhmm}", w.t("demain", "tomorrow"))
            };
            spec = spec.hint(format!("{} {when}", w.t("Muet jusqu'à", "Muted until")));
        }
        let slug_unmute = slug.to_string();
        card = card.child(menu_row(
            spec,
            t,
            move |this, _, _| {
                this.unmute_space(&slug_unmute);
                this.close_menu();
            },
            cx,
        ));
    } else {
        card = card.child(menu_sub_row(
            app,
            RowSpec::new("ms-mute", w.t("Couper le serveur", "Mute server")).ico("bell-off"),
            MenuSub::MuteSpace(slug.to_string()),
            t,
            cx,
        ));
    }
    let can_invite_space = match &p_caps {
        Some(c) => c.create_invite,
        None => !app.is_self_guest(),
    };
    if can_invite_space {
        let slug_inv = slug.to_string();
        card = card.child(menu_row(
            RowSpec::new("ms-invite", w.t("Inviter des amis", "Invite people"))
                .ico("user-plus"),
            t,
            move |this, _, cx| {
                this.copy_space_link(&slug_inv, cx);
                this.close_menu();
                cx.notify();
            },
            cx,
        ));
    }
    card = card.child(menu_sub_row(
        app,
        RowSpec::new("ms-folder", w.t("Mettre en dossier", "Move to folder")).ico("folder-open"),
        MenuSub::SpaceToFolder(slug.to_string()),
        t,
        cx,
    ));
    if is_active && app.can_reorder_channels() {
        card = card
            .child(menu_sep(t))
            .child(menu_row(
                RowSpec::new("ms-new-chan", w.t("Créer un salon", "Create channel"))
                    .ico("plus"),
                t,
                move |this, _, cx| {
                    this.close_menu();
                    this.open_create_room_in_category(None, false, cx);
                },
                cx,
            ))
            .child(menu_row(
                RowSpec::new("ms-new-cat", w.t("Créer une catégorie", "Create category"))
                    .ico("folder-open"),
                t,
                move |this, _, cx| {
                    this.close_menu();
                    this.open_category_modal(None, cx);
                },
                cx,
            ));
    }
    let can_roles = p_caps.as_ref().is_some_and(|c| c.manage_roles);
    let can_open_settings = if is_active { app.can_open_server_options() } else { is_owner };
    if can_open_settings {
        let slug_set = slug.to_string();
        card = card.child(menu_row(
            RowSpec::new(
                "ms-settings",
                if can_admin {
                    w.t("Paramètres du serveur", "Server settings")
                } else {
                    w.t("Modération du serveur", "Server moderation")
                },
            )
            .ico("settings"),
            t,
            move |this, _, cx| {
                this.close_menu();
                this.open_space_settings(&slug_set, false, cx);
            },
            cx,
        ));
    }
    if is_active && can_roles && !app.roles.is_empty() {
        card = card.child(menu_row(
            RowSpec::new("ms-roles", w.t("Gérer les rôles", "Manage roles")).ico("shield"),
            t,
            move |this, _, cx| {
                this.close_menu();
                this.open_roles(cx);
            },
            cx,
        ));
    }
    if can_admin {
        let slug_ico = slug.to_string();
        card = card.child(menu_row(
            RowSpec::new("ms-icon", w.t("Changer le logo", "Change server icon"))
                .ico("image-plus"),
            t,
            move |this, _, cx| {
                this.close_menu();
                this.open_space_settings(&slug_ico, true, cx);
            },
            cx,
        ));
    }
    let can_delete_here = !is_hub
        && !is_custom
        && if is_active {
            app.can_delete_server() && (space.is_none() || is_owner)
        } else {
            is_owner
        };
    if can_delete_here {
        let slug_del = slug.to_string();
        card = card.child(menu_sep(t)).child(menu_row(
            RowSpec::new("ms-delete", w.t("Supprimer le serveur", "Delete server"))
                .ico("trash-2")
                .danger(),
            t,
            move |this, _, cx| {
                this.close_menu();
                this.open_space_delete(&slug_del, cx);
            },
            cx,
        ));
    }
    let can_leave_here = if is_custom {
        true
    } else {
        !app.is_self_guest()
            && if is_hub {
                !can_admin
            } else {
                !is_owner && space.is_some()
            }
    };
    if can_leave_here {
        let slug_lv = slug.to_string();
        card = card.child(menu_sep(t)).child(menu_row(
            RowSpec::new(
                "ms-leave",
                // A bookmarked self-hosted server is removed locally; a non-hub public server one only talked in is taken off the list; the official hub is left cleanly via /api/leave.
                if is_custom {
                    w.t("Retirer le serveur", "Remove server")
                } else if !is_hub && space.is_some_and(|s| s.is_recent()) {
                    w.t("Retirer de la liste", "Remove from list")
                } else {
                    w.t("Quitter le serveur", "Leave server")
                },
            )
                .ico("log-out")
                .danger(),
            t,
            move |this, _, cx| {
                this.close_menu();
                this.leave_space(&slug_lv);
                cx.notify();
            },
            cx,
        ));
    }
    card
}

pub(super) fn mute_space_sub(
    mut card: Card,
    slug: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let choices: &[(&str, &str, &str)] = &[
        ("15m", "Pendant 15 min", "For 15 min"),
        ("1h", "Pendant 1 h", "For 1 hour"),
        ("8h", "Pendant 8 h", "For 8 hours"),
        ("tomorrow", "Jusqu'à demain 8 h", "Until tomorrow 8 AM"),
    ];
    for &(key, fr, en) in choices {
        let slug_snooze = slug.to_string();
        card = card.child(menu_row(
            RowSpec::new(&format!("ms-mute-{key}"), w.t(fr, en)).ico("clock"),
            t,
            move |this, _, _| {
                let until = RooftopApp::snooze_end_ms(key);
                this.mute_space(&slug_snooze, Some(until));
                this.close_menu();
            },
            cx,
        ));
    }
    let slug_forever = slug.to_string();
    card.child(menu_sep(t)).child(menu_row(
        RowSpec::new(
            "ms-mute-forever",
            w.t("Jusqu'à réactivation", "Until I turn it back on"),
        )
        .ico("bell-off"),
        t,
        move |this, _, _| {
            this.mute_space(&slug_forever, None);
            this.close_menu();
        },
        cx,
    ))
}

pub(super) fn category(
    app: &RooftopApp,
    mut card: Card,
    cat_id: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let Some(cat) = app.categories.iter().find(|c| c.id == cat_id) else {
        return card;
    };
    card = card.child(menu_head_icon("folder", cat.name.clone(), None, t));
    let id_read = cat.id.clone();
    let cat_unread = app.category_has_unread(&cat.id);
    card = card.child(menu_row(
        RowSpec::new("mc-read", w.t("Marquer comme lu", "Mark as read"))
            .ico("check")
            .disabled(!cat_unread),
        t,
        move |this, _, cx| {
            this.mark_category_read(&id_read);
            this.close_menu();
            cx.notify();
        },
        cx,
    ));
    if app.can_reorder_channels() {
        card = card.child(menu_sep(t));
        let id_ren = cat.id.clone();
        let cur_name = cat.name.clone();
        card = card.child(menu_row(
            RowSpec::new("mc-rename", w.t("Renommer", "Rename")).ico("pencil"),
            t,
            move |this, _, cx| {
                this.close_menu();
                this.open_category_modal(Some((id_ren.clone(), cur_name.clone())), cx);
            },
            cx,
        ));
        card = card.child(menu_sep(t));
        let id_del = cat.id.clone();
        card = card.child(menu_row(
            RowSpec::new("mc-delete", w.t("Supprimer la catégorie", "Delete category"))
                .ico("trash")
                .danger(),
            t,
            move |this, _, cx| {
                this.delete_category(id_del.clone());
                this.close_menu();
                cx.notify();
            },
            cx,
        ));
    }
    card
}
