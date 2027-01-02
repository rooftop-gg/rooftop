//! Server Settings: spacious two-column workspace modal with permission-gated sidebar
//! navigation, server identity header, card-grouped content panes, and responsive narrow-viewport fallback.

mod audit;
mod emojis;
mod hosting;
mod identity;
mod members;
mod roles;
pub(in crate::ui) use roles::SWATCHES;
mod voice;

use gpui::{Context, Div, Focusable, FontWeight, ObjectFit, SharedString, Stateful, Window, div, img, prelude::*, px, rgb};

use crate::{
    assets::icon,
    i18n::Words,
    protocol::ClientMessage,
    theme::ThemeTokens,
    ui::{
        RooftopApp,
        sidebar::{space_initial_of, space_tint_of},
        styled_text_input,
    },
};
use crate::ui::pieces::button::icon_button;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ServerOptCapabilities {
    pub runs: bool,
    pub can_manage_roles: bool,
    pub can_voice_emojis: bool,
    pub can_audit: bool,
    pub can_hosting: bool,
    pub can_delete: bool,
}

/// Ordered list of Server Settings tabs permitted for the current member.
pub(crate) fn available_server_opt_tabs(caps: ServerOptCapabilities) -> Vec<&'static str> {
    let mut tabs = Vec::with_capacity(9);
    if caps.runs {
        tabs.push("overview");
    }
    if caps.can_manage_roles {
        tabs.push("roles");
    }
    if caps.can_voice_emojis {
        tabs.push("voice_emojis");
    }
    // Whoever may open this window has someone to look after.
    tabs.push("members");
    if caps.can_audit {
        tabs.push("audit");
    }
    if caps.can_hosting {
        tabs.push("hosting_auth");
        tabs.push("hosting_accounts");
        tabs.push("hosting_health");
    }
    if caps.can_delete {
        tabs.push("danger");
    }
    tabs
}

/// Resolves the active Server Settings tab, auto-selecting `"danger"` when a delete confirmation
/// was armed externally, or falling back cleanly to the first permitted tab.
pub(crate) fn resolve_server_opt_tab(
    requested: &'static str,
    caps: ServerOptCapabilities,
    delete_armed: bool,
) -> &'static str {
    let tabs = available_server_opt_tabs(caps);
    if !requested.is_empty() && tabs.contains(&requested) {
        return requested;
    }
    if delete_armed && tabs.contains(&"danger") {
        return "danger";
    }
    tabs.first().copied().unwrap_or("members")
}

/// Server Settings modal: left navigation rail (with server identity mini-header and live
/// counters) + focused, breathable card-grouped right content pane.
pub(super) fn render_server_options(
    app: &mut RooftopApp,
    max_w: f32,
    vp_h: f32,
    t: ThemeTokens,
    window: &Window,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let p_caps = app.place_caps();
    let runs = p_caps.manage_server;
    let info = app.server_info.clone();
    let can_manage_roles = p_caps.manage_roles && !app.roles.is_empty();
    let can_voice_emojis = p_caps.manage_afk || p_caps.manage_emojis;
    let can_audit = p_caps.view_audit_log;
    let can_hosting = app.can_manage_hosting();
    let can_delete = app.can_delete_server();
    let caps = ServerOptCapabilities {
        runs,
        can_manage_roles,
        can_voice_emojis,
        can_audit,
        can_hosting,
        can_delete,
    };
    let delete_armed = can_delete && app.server_opt_state == Some("delete-armed");
    let tabs = available_server_opt_tabs(caps);
    let active_tab = resolve_server_opt_tab(app.server_opt_tab, caps, delete_armed);
    let hosting_acct_count = app.hosting_panel.snapshot.as_ref().map(|s| s.accounts.len());

    let mut members: Vec<_> = app.members.values().cloned().collect();
    members.sort_by_key(|m| m.name.to_lowercase());
    let loaded_active = members
        .iter()
        .filter(|m| m.left != Some(true) && m.banned != Some(true))
        .count();
    let active_member_count = if app.conn_status != crate::net::ConnStatus::Online {
        info.as_ref()
            .and_then(|i| i.members)
            .map(|n| n as usize)
            .filter(|&n| n > loaded_active)
            .unwrap_or(loaded_active)
    } else {
        loaded_active
    };
    let bans: Vec<(String, String, Option<String>)> = members
        .iter()
        .filter(|m| m.banned == Some(true))
        .map(|m| (m.id.clone(), m.name.clone(), m.ban_note.clone()))
        .collect();
    let can_edit_ban_notes = p_caps.ban_members || p_caps.remove_members;

    let server_name = info
        .as_ref()
        .map(|i| i.name.clone())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Rooftop".to_string());
    let is_private = info.as_ref().is_some_and(|i| {
        i.access
            .as_deref()
            .map_or(i.invitation == Some(true), |a| a == "private")
    });
    let icon_img = info
        .as_ref()
        .and_then(|i| i.icon.as_deref())
        .filter(|s| !s.trim().is_empty())
        .and_then(|iid| {
            let u = format!("{}/files/{iid}", app.active_server_url.trim_end_matches('/'));
            app.fetch_remote_image(u.clone());
            app.images.get_remote(&u)
        });
    let (tint_from, tint_to) = space_tint_of(&server_name);
    let initial = space_initial_of(&server_name);

    let narrow = max_w < 640.0;
    // The rights' table wants room: the window grows on « Rôles », as on the site.
    let (wide, tall) = if active_tab == "roles" { (1240.0_f32, 780.0_f32) } else { (860.0, 660.0) };
    let modal_w = wide.min(max_w);
    let modal_h = (vp_h - 48.0).min(tall).min((vp_h - 16.0).max(0.0)).max(120.0_f32.min((vp_h - 16.0).max(0.0)));

    let tab_meta = |tab_id: &'static str| -> (&'static str, &'static str, &'static str, Option<usize>, bool) {
        match tab_id {
            "overview" => (
                "settings",
                w.t("Général", "Overview"),
                w.t("Identité, bannière, accès et lien d'invitation du serveur.", "Server identity, banner, access policy, and invite link."),
                None,
                false,
            ),
            "roles" => (
                "shield",
                w.t("Rôles", "Roles"),
                w.t("Hiérarchie, couleurs et matrice complète des permissions.", "Hierarchy, colors, and full permission matrix."),
                Some(app.roles.len()),
                false,
            ),
            "voice_emojis" => (
                "smile",
                w.t("Vocal & Émojis", "Voice & Emojis"),
                w.t("Salon d'inactivité AFK et bibliothèque d'émojis du serveur.", "AFK inactivity channel and custom server emoji library."),
                (!app.custom_emojis.is_empty()).then_some(app.custom_emojis.len()),
                false,
            ),
            "members" => (
                "users",
                w.t("Membres", "Members"),
                w.t("Pseudos, rôles, propriété du serveur et bannissements.", "Names, roles, server ownership, and bans."),
                (active_member_count > 0).then_some(active_member_count),
                false,
            ),
            "audit" => (
                "file-text",
                w.t("Journal", "Audit log"),
                w.t("Historique complet des actions de modération et configuration.", "Full history of moderation and configuration actions."),
                None,
                false,
            ),
            "hosting_auth" => (
                "lock",
                w.t("Connexion & SMTP", "Login & SMTP"),
                w.t("Méthodes d'authentification locale et serveur SMTP de ce VPS.", "Local authentication methods and outgoing SMTP on this VPS."),
                None,
                false,
            ),
            "hosting_accounts" => (
                "users",
                w.t("Comptes locaux", "Local accounts"),
                w.t("Comptes enregistrés dans la base locale de ce serveur auto-hébergé.", "Accounts stored in this self-hosted VPS's local database."),
                hosting_acct_count,
                false,
            ),
            "hosting_health" => (
                "server",
                w.t("Santé & mise à jour", "Health & update"),
                w.t("État du conteneur, adresse du serveur et commande de mise à jour Docker.", "Container status, server URL, and Docker update command."),
                None,
                false,
            ),
            "danger" => (
                "ban",
                w.t("Zone de danger", "Danger zone"),
                w.t("Actions irréversibles affectant l'ensemble du serveur.", "Irreversible actions affecting the entire server."),
                None,
                true,
            ),
            _ => ("settings", w.t("Paramètres", "Settings"), "", None, false),
        }
    };

    let (_, sec_title, sec_desc, _, _) = tab_meta(active_tab);

    // Build section body pane (keyed per tab so switching tabs always resets scroll offset cleanly)
    let mut pane = div()
        .id(SharedString::from(format!("so-pane-scroll-{active_tab}")))
        .flex_1()
        .min_h_0()
        .overflow_x_hidden()
        .overflow_y_scroll()
        .px(if narrow { px(16.) } else { px(24.) })
        .py(px(18.))
        .flex()
        .flex_col()
        .gap(px(14.));

    if delete_armed && active_tab != "danger" {
        pane = pane.child(render_delete_armed_banner(w, t, cx));
    }

    let mut foot: Option<Div> = None;
    match active_tab {
        "overview" => {
            foot = Some(identity::save_bar(app, w, t, cx));
            pane = identity::identity(pane, app, info.as_ref(), w, t, cx);
        }
        "voice_emojis" => {
            let afk_card = voice::afk(section_card("so-card-afk", t), app, info.as_ref(), w, t, cx);
            let emoji_card = emojis::emojis(section_card("so-card-emojis", t), app, w, t, cx);
            pane = pane.child(afk_card).child(emoji_card);
        }
        "members" => {
            pane = pane.child(members::members(section_card("so-card-members", t), app, &members, w, t, cx));
            let mut bans_card = section_card("so-card-bans", t).child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(heading(w.t("Membres bannis", "Banned members"), t))
                    .child(count_pill(bans.len(), t)),
            );
            if bans.is_empty() {
                bans_card = bans_card.child(line(
                    w.t("Aucun bannissement actif sur ce serveur.", "No active bans on this server.").into(),
                    t,
                ));
            } else {
                for (id, who, ban_note) in bans {
                    bans_card = bans_card.child(banned_person(
                        app,
                        id,
                        who,
                        ban_note,
                        can_edit_ban_notes,
                        w,
                        t,
                        cx,
                    ));
                }
            }
            pane = pane.child(bans_card);
        }
        "audit" => {
            let audit_card = audit::audit_log(section_card("so-card-audit", t), app, w, t, cx);
            pane = pane.child(audit_card);
        }
        "hosting_auth" => {
            pane = hosting::auth_pane(pane, app, w, t, window, cx);
        }
        "hosting_accounts" => {
            pane = hosting::accounts_pane(pane, app, w, t, cx);
        }
        "hosting_health" => {
            pane = hosting::health_pane(pane, app, w, t, cx);
        }
        "danger" => {
            if delete_armed {
                pane = pane.child(render_delete_armed_banner(w, t, cx));
            } else {
                let danger_card = div()
                    .id("so-card-danger")
                    .p_4()
                    .rounded(px(14.))
                    .bg(t.ca(t.red, 0x10))
                    .border_1()
                    .border_color(t.ca(t.red, 0x44))
                    .flex()
                    .flex_col()
                    .gap(px(10.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .child(icon("ban", 15., t.c(t.red)))
                            .child(
                                div()
                                    .text_sm()
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(t.c(t.red_hi))
                                    .child(w.t("Supprimer ce serveur", "Delete this server")),
                            ),
                    )
                    .child(line(
                        w.t(
                            "Supprime définitivement ce serveur, ses salons et ses messages pour tout le monde. Cette action est irréversible.",
                            "Permanently deletes this server, its channels, and its messages for everyone. This action cannot be undone.",
                        )
                        .into(),
                        t,
                    ))
                    .child(
                        div()
                            .pt_1()
                            .flex()
                            .items_center()
                            .gap_2()
                            .child(
                                soft(
                                    "so-delete-server".into(),
                                    w.t("Supprimer le serveur", "Delete server").into(),
                                    true,
                                    t,
                                )
                                .on_click(
                                    cx.listener(|this, _, _, cx| this.delete_server_from_options(cx)),
                                ),
                            ),
                    );
                pane = pane.child(danger_card);
            }
        }
        _ => {}
    }

    // Build navigation tabs (sidebar on desktop, horizontal strip on narrow screens)
    let nav_items: Vec<Stateful<Div>> = tabs
        .iter()
        .map(|&tid| {
            let (ico, label, _, badge_n, is_danger) = tab_meta(tid);
            let selected = tid == active_tab;
            let text_col = if is_danger {
                if selected { t.c(t.red_hi) } else { t.c(t.red) }
            } else if selected {
                t.c(t.t1)
            } else {
                t.c(t.t2)
            };
            let bg_col = if selected {
                if is_danger { t.ca(t.red, 0x22) } else { t.ca(t.accent, 0x22) }
            } else {
                gpui::rgba(0x00000000)
            };
            let edge_col = if selected {
                if is_danger { t.ca(t.red, 0x55) } else { t.ca(t.accent, 0x4D) }
            } else {
                gpui::rgba(0x00000000)
            };
            let ico_col = if is_danger {
                t.c(t.red)
            } else if selected {
                t.c(t.accent_soft)
            } else {
                t.c(t.t3)
            };
            let mut btn = div()
                .id(SharedString::from(format!("so-tab-{tid}")))
                .role(gpui::Role::Button)
                .aria_label(label)
                .px(px(10.))
                .py(px(8.))
                .rounded(px(8.))
                .bg(bg_col)
                .border_1()
                .border_color(edge_col)
                .hover(move |s| {
                    if selected {
                        s
                    } else if is_danger {
                        s.bg(t.ca(t.red, 0x14))
                    } else {
                        s.bg(t.c(t.s2))
                    }
                })
                .cursor_pointer()
                .flex()
                .items_center()
                .justify_between()
                .gap(px(8.))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.leave_server_crop();
                    this.server_opt_transfer_armed = false;
                    if tid == "roles" && this.server_opt_tab != "roles" {
                        this.show_roles_tab(cx);
                    } else {
                        this.server_opt_tab = tid;
                        if matches!(tid, "hosting_auth" | "hosting_accounts" | "hosting_health") {
                            this.load_hosting_snapshot(false, cx);
                        }
                    }
                    cx.notify();
                }))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .min_w_0()
                        .child(icon(ico, 14., ico_col))
                        .child(
                            div()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(12.5))
                                .font_weight(if selected { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                                .text_color(text_col)
                                .child(label),
                        ),
                );
            if let Some(n) = badge_n {
                btn = btn.child(count_pill(n, t));
            }
            btn
        })
        .collect();

    let server_badge = div()
        .w(px(36.))
        .h(px(36.))
        .rounded(px(12.))
        .overflow_hidden()
        .flex_shrink_0()
        .bg(if icon_img.is_some() {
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
        .when_some(icon_img.clone(), |el, im| el.child(img(im).size_full().object_fit(ObjectFit::Cover)))
        .when(icon_img.is_none(), |el| {
            el.child(
                div()
                    .text_size(crate::theme::fsz(15.))
                    .font_weight(FontWeight::BOLD)
                    .text_color(rgb(0xFFFFFF))
                    .child(initial),
            )
        });

    let right_header = div()
        .flex_none()
        .px(if narrow { px(16.) } else { px(24.) })
        .py(px(16.))
        .border_b_1()
        .border_color(t.hairline())
        .flex()
        .items_start()
        .justify_between()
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
                        .text_size(crate::theme::fsz(16.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(sec_title),
                )
                .when(!sec_desc.is_empty(), |col| {
                    col.child(
                        div()
                            .text_size(crate::theme::fsz(12.))
                            .text_color(t.c(t.t3))
                            .child(sec_desc),
                    )
                }),
        )
        .child(
            icon_button("so-close", 30., icon("x", 15., t.c(t.t2)), t.c(t.s3))
                .role(gpui::Role::Button)
                .aria_label(w.t("Fermer", "Close"))
                .rounded(px(8.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.hairline())
                .on_click(cx.listener(|this, _, _, cx| this.close_active_modal(cx))),
        );

    // Framing the logo or the banner takes the place of the tab, « Rôles » has its own two columns.
    let content = if runs && app.avatar_crop.as_ref().is_some_and(|c| !matches!(c.target, crate::ui::AvatarCropTarget::Profile | crate::ui::AvatarCropTarget::ProfileBanner)) {
        div().flex_1().min_h_0().flex().flex_col().child(super::avatar_crop::render_server_crop(app, narrow, t, cx))
    } else {
        let col = div().flex_1().min_h_0().flex().flex_col().child(right_header);
        if active_tab == "roles" { col.child(roles::roles_pane(app, t, cx)) } else { col.child(pane).children(foot) }
    };

    let mut shell = div()
        .id("so-card")
        .w(px(modal_w))
        .h(px(modal_h))
        .rounded(px(16.))
        .overflow_hidden()
        .bg(t.c(t.s1))
        .border_1()
        .border_color(t.hairline_strong())
        .shadow(t.floating_shadow())
        .flex();

    if narrow {
        let mut bar = div()
            .flex_none()
            .px(px(12.))
            .py(px(10.))
            .bg(t.c(t.s0))
            .border_b_1()
            .border_color(t.hairline())
            .flex()
            .flex_wrap()
            .gap(px(6.));
        for item in nav_items {
            bar = bar.child(item);
        }
        shell = shell.flex_col().child(bar).child(content);
    } else {
        let mut sidebar = div()
            .w(px(220.))
            .flex_shrink_0()
            .h_full()
            .bg(t.c(t.s0))
            .border_r_1()
            .border_color(t.hairline())
            .p(px(14.))
            .flex()
            .flex_col()
            .gap(px(12.))
            .child(
                div()
                    .pb(px(12.))
                    .border_b_1()
                    .border_color(t.hairline())
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .child(server_badge)
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .gap(px(2.))
                            .child(
                                div()
                                    .truncate()
                                    .text_size(crate::theme::fsz(13.5))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(t.c(t.t1))
                                    .child(server_name),
                            )
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(11.))
                                    .text_color(t.c(t.t3))
                                    .child(if info.is_some() {
                                        format!(
                                            "{active_member_count} {} · {}",
                                            if active_member_count == 1 {
                                                w.t("membre", "member")
                                            } else {
                                                w.t("membres", "members")
                                            },
                                            if is_private {
                                                w.t("Privé", "Private")
                                            } else {
                                                w.t("Public", "Public")
                                            }
                                        )
                                    } else {
                                        format!(
                                            "{active_member_count} {}",
                                            if active_member_count == 1 {
                                                w.t("membre", "member")
                                            } else {
                                                w.t("membres", "members")
                                            }
                                        )
                                    }),
                            ),
                    ),
            );

        let mut main_nav = div().flex_1().min_h_0().flex().flex_col().gap(px(3.));
        let mut danger_nav: Option<Stateful<Div>> = None;
        for (idx, item) in nav_items.into_iter().enumerate() {
            if tabs.get(idx) == Some(&"hosting_auth") {
                main_nav = main_nav.child(
                    div()
                        .mt(px(8.))
                        .pt(px(8.))
                        .pb(px(3.))
                        .px(px(10.))
                        .border_t_1()
                        .border_color(t.hairline())
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(
                            div()
                                .text_size(crate::theme::fsz(10.5))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t3))
                                .child(w.t("VPS AUTO-HÉBERGÉ", "SELF-HOSTED VPS")),
                        )
                        .child(
                            div()
                                .px(px(6.))
                                .py(px(1.))
                                .rounded_full()
                                .bg(t.ca(t.green, 0x22))
                                .text_size(crate::theme::fsz(9.5))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.green))
                                .child("VPS"),
                        ),
                );
            }
            if tabs.get(idx) == Some(&"danger") {
                danger_nav = Some(item);
            } else {
                main_nav = main_nav.child(item);
            }
        }
        sidebar = sidebar.child(main_nav);
        if let Some(d_item) = danger_nav {
            sidebar = sidebar.child(
                div()
                    .pt(px(10.))
                    .border_t_1()
                    .border_color(t.hairline())
                    .child(d_item),
            );
        }

        let right_col = div()
            .flex_1()
            .min_w_0()
            .h_full()
            .flex()
            .flex_col()
            .child(content);
        shell = shell.flex_row().child(sidebar).child(right_col);
    }

    shell
}

fn section_card(id: &'static str, t: ThemeTokens) -> Stateful<Div> {
    div()
        .id(id)
        .w_full()
        .p_4()
        .rounded(px(14.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline())
        .flex()
        .flex_col()
        .gap(px(10.))
}

fn count_pill(n: usize, t: ThemeTokens) -> Div {
    div()
        .px(px(7.))
        .py(px(1.5))
        .rounded_full()
        .bg(t.c(t.s3))
        .text_size(crate::theme::fsz(10.5))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(t.c(t.t2))
        .child(n.to_string())
}

fn render_delete_armed_banner(w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .p_4()
        .rounded(px(12.))
        .bg(t.ca(t.red, 0x16))
        .border_1()
        .border_color(t.ca(t.red, 0x55))
        .flex()
        .flex_col()
        .gap_2()
        .child(
            div()
                .text_sm()
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(t.red))
                .child(w.t("Supprimer ce serveur ?", "Delete this server?")),
        )
        .child(line(
            w.t(
                "Supprime définitivement ce serveur, ses salons et ses messages pour tout le monde.",
                "Permanently deletes this server, its channels, and its messages for everyone.",
            )
            .into(),
            t,
        ))
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(
                    soft(
                        "so-delete-server-top".into(),
                        w.t("Confirmer la suppression", "Confirm deletion").into(),
                        true,
                        t,
                    )
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.delete_server_from_options(cx)
                    })),
                )
                .child(
                    soft(
                        "so-delete-cancel-top".into(),
                        w.t("Annuler", "Cancel").into(),
                        false,
                        t,
                    )
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.server_opt_state = None;
                        cx.notify();
                    })),
                ),
        )
}

fn heading(text: &'static str, t: ThemeTokens) -> Div {
    div()
        .text_size(crate::theme::fsz(11.5))
        .font_weight(FontWeight::BOLD)
        .text_color(t.c(t.t2))
        .child(text)
}

fn line(text: String, t: ThemeTokens) -> Div {
    div().text_xs().text_color(t.c(t.t2)).child(text)
}

/// A quiet button, red when it cannot be undone.
fn soft(id: String, label: String, danger: bool, t: ThemeTokens) -> Stateful<Div> {
    div()
        .id(SharedString::from(id))
        .role(gpui::Role::Button)
        .aria_label(label.clone())
        .flex_none()
        .px_3()
        .py(px(6.))
        .rounded(px(8.))
        .bg(if danger { t.ca(t.red, 0x22) } else { t.c(t.s3) })
        .hover(move |s| s.bg(if danger { t.ca(t.red, 0x33) } else { t.c(t.s4) }))
        .text_xs()
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(if danger { t.c(t.red_hi) } else { t.c(t.t1) })
        .cursor_pointer()
        .child(label)
}

/// Banned member row with an inline moderator-editable comment directly underneath the username.
#[allow(clippy::too_many_arguments)]
fn banned_person(
    app: &RooftopApp,
    id: String,
    who: String,
    ban_note: Option<String>,
    can_edit: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let is_editing = can_edit && app.editing_ban_note_member.as_deref() == Some(id.as_str());
    let id_unban = id.clone();
    let id_edit = id.clone();
    let id_edit_note = id.clone();
    let id_save = id.clone();
    let note_prefill = ban_note.clone().unwrap_or_default();
    let note_prefill_2 = note_prefill.clone();
    let has_note = ban_note.as_deref().is_some_and(|s| !s.trim().is_empty());

    let mut top = div()
        .w_full()
        .flex()
        .items_center()
        .justify_between()
        .gap_2()
        .child(
            div()
                .min_w_0()
                .flex_1()
                .truncate()
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .child(who),
        );

    let mut actions = div().flex_none().flex().items_center().gap(px(6.));
    if can_edit && !is_editing {
        actions = actions.child(
            div()
                .id(SharedString::from(format!("so-bannote-edit-{id}")))
                .role(gpui::Role::Button)
                .aria_label(if has_note {
                w.t("Modifier", "Edit")
            } else {
                w.t("Commentaire", "Note")
            })
                .flex_none()
                .px(px(8.))
                .py(px(6.))
                .rounded(px(8.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.hairline())
                .hover(|s| s.bg(t.c(t.s3)))
                .cursor_pointer()
                .flex()
                .items_center()
                .gap(px(4.))
                .text_xs()
                .font_weight(FontWeight::MEDIUM)
                .text_color(t.c(t.t2))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.editing_ban_note_member = Some(id_edit.clone());
                    this.ban_note_input.update(cx, |s, cx| s.emplace(&note_prefill, cx));
                    this.pending_focus = Some(this.ban_note_input.focus_handle(cx));
                    cx.notify();
                }))
                .child(icon("pencil", 12., t.c(t.t2)))
                .child(if has_note {
                    w.t("Modifier", "Edit")
                } else {
                    w.t("Commentaire", "Note")
                }),
        );
    }
    actions = actions.child(
        soft(format!("so-unban-{id}"), w.t("Lever", "Lift").to_string(), false, t).on_click(
            cx.listener(move |this, _, _, cx| {
                if this.editing_ban_note_member.as_deref() == Some(id_unban.as_str()) {
                    this.editing_ban_note_member = None;
                }
                this.send_server_raw(ClientMessage::Moderate {
                    op: "unban".into(),
                    member: id_unban.clone(),
                    note: None,
                });
                cx.notify();
            }),
        ),
    );
    top = top.child(actions);

    let mut card = div()
        .px(px(10.))
        .py(px(8.))
        .rounded(px(8.))
        .bg(t.c(t.s1))
        .border_1()
        .border_color(t.hairline())
        .flex()
        .flex_col()
        .gap(px(6.))
        .child(top);

    if is_editing {
        card = card.child(
            div()
                .w_full()
                .flex()
                .items_center()
                .gap(px(6.))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(
                            styled_text_input(
                                "so-ban-note-input",
                                app.ban_note_input.downgrade(),
                                w.t("Motif ou commentaire (visible par les admins et modos)…", "Reason or note (visible to admins and mods)…"),
                                t.c(t.s0),
                                t.c(t.accent),
                                t.c(t.t1),
                                t.c(t.t3),
                            )
                            .w_full()
                            .h(px(30.))
                            .px(px(8.))
                            .py(px(5.))
                            .rounded(px(7.))
                            .text_xs(),
                        ),
                )
                .child(
                    div()
                        .id(SharedString::from(format!("so-bannote-save-{id}")))
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Enregistrer", "Save"))
                        .flex_none()
                        .px(px(10.))
                        .py(px(6.))
                        .rounded(px(7.))
                        .bg(t.btn_pri_bg())
                        .hover(|s| s.bg(t.btn_pri_hover_bg()))
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xFFFFFF))
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let note = this.ban_note_input.read(cx).as_str().trim().to_string();
                            this.send_server_raw(ClientMessage::Moderate {
                                op: "ban-note".into(),
                                member: id_save.clone(),
                                note: Some(note),
                            });
                            this.editing_ban_note_member = None;
                            cx.notify();
                        }))
                        .child(w.t("Enregistrer", "Save")),
                )
                .child(
                    soft(
                        format!("so-bannote-cancel-{id}"),
                        w.t("Annuler", "Cancel").to_string(),
                        false,
                        t,
                    )
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.editing_ban_note_member = None;
                        cx.notify();
                    })),
                ),
        );
    } else if let Some(note_txt) = ban_note.filter(|s| !s.trim().is_empty()) {
        let mut note_box = div()
            .id(SharedString::from(format!("so-bannote-txt-{id}")))
            .w_full()
            .px(px(8.))
            .py(px(5.))
            .rounded(px(7.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(t.hairline())
            .text_xs()
            .text_color(t.c(t.t2))
            .child(note_txt);
        if can_edit {
            note_box = note_box
                .cursor_pointer()
                .hover(|s| s.bg(t.c(t.s3)))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.editing_ban_note_member = Some(id_edit_note.clone());
                    this.ban_note_input.update(cx, |s, cx| s.emplace(&note_prefill_2, cx));
                    this.pending_focus = Some(this.ban_note_input.focus_handle(cx));
                    cx.notify();
                }));
        }
        card = card.child(note_box);
    } else if can_edit {
        card = card.child(
            div()
                .id(SharedString::from(format!("so-bannote-add-{id}")))
                .text_xs()
                .text_color(t.c(t.t3))
                .hover(|s| s.text_color(t.c(t.t2)))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.editing_ban_note_member = Some(id_edit_note.clone());
                    this.ban_note_input.update(cx, |s, cx| s.emplace("", cx));
                    this.pending_focus = Some(this.ban_note_input.focus_handle(cx));
                    cx.notify();
                }))
                .child(w.t("Ajouter un commentaire…", "Add a note…")),
        );
    }

    card
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_settings_tabs_gate_strictly_by_permissions_and_auto_jump_to_danger() {
        let owner = ServerOptCapabilities {
            runs: true,
            can_manage_roles: true,
            can_voice_emojis: true,
            can_audit: true,
            can_hosting: false,
            can_delete: true,
        };
        assert_eq!(
            available_server_opt_tabs(owner),
            vec!["overview", "roles", "voice_emojis", "members", "audit", "danger"]
        );
        assert_eq!(resolve_server_opt_tab("", owner, false), "overview");
        assert_eq!(resolve_server_opt_tab("", owner, true), "danger");
        assert_eq!(resolve_server_opt_tab("audit", owner, true), "audit");
        assert_eq!(resolve_server_opt_tab("hosting_auth", owner, false), "overview");

        let selfhost_owner = ServerOptCapabilities {
            runs: true,
            can_manage_roles: true,
            can_voice_emojis: true,
            can_audit: true,
            can_hosting: true,
            can_delete: false,
        };
        assert_eq!(
            available_server_opt_tabs(selfhost_owner),
            vec![
                "overview",
                "roles",
                "voice_emojis",
                "members",
                "audit",
                "hosting_auth",
                "hosting_accounts",
                "hosting_health",
            ]
        );
        assert_eq!(resolve_server_opt_tab("hosting_auth", selfhost_owner, false), "hosting_auth");

        let mod_only = ServerOptCapabilities {
            runs: false,
            can_manage_roles: false,
            can_voice_emojis: false,
            can_audit: true,
            can_hosting: false,
            can_delete: false,
        };
        assert_eq!(available_server_opt_tabs(mod_only), vec!["members", "audit"]);
        assert_eq!(resolve_server_opt_tab("overview", mod_only, false), "members");
        assert_eq!(resolve_server_opt_tab("danger", mod_only, true), "members");
    }
}
