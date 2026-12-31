//! The server's roles, as the site shows them: a summary in the server settings, and a window of their own with the
//! roles on the left and the picked one on the right (« Permissions » holds every role's rights in one table).

use std::collections::HashMap;

use gpui::{AnyElement, Context, Div, FontWeight, SharedString, Stateful, div, prelude::*, px};

use crate::{
    assets::icon,
    i18n::Words,
    protocol::{ClientMessage, Member, Role},
    theme::ThemeTokens,
    ui::{RooftopApp, chrome::render_avatar, styled_text_input},
};

use super::{line, soft};
use crate::ui::pieces::button::icon_button;
use crate::ui::pieces::badge::caps_title;

/// One right of a role: its bit, its name and what it allows, in French and English (`shared/roles.ts` `PERM_GROUPS`).
pub(crate) struct PermItem {
    pub bit: u32,
    pub fr: &'static str,
    pub en: &'static str,
    pub desc_fr: &'static str,
    pub desc_en: &'static str,
}

/// The rights grouped as the site shows them: Modération, Texte, Général.
pub(crate) const PERM_GROUPS: [(&str, &str, &[PermItem]); 3] = [
    ("Modération", "Moderation", &[
        PermItem { bit: 1 << 13, fr: "Mettre en pause", en: "Timeout members", desc_fr: "Suspendre temporairement un membre sans le bannir.", desc_en: "Temporarily pause a member without banning them." },
        PermItem { bit: 1 << 11, fr: "Bannir et expulser", en: "Ban & remove", desc_fr: "Bannir d’un salon ou du serveur, ou expulser du serveur.", desc_en: "Ban from a room or server, or remove from the server." },
        PermItem { bit: 1 << 10, fr: "Couper micro, déplacer et expulser", en: "Moderate voice", desc_fr: "Gérer les participants d’un rang inférieur en vocal.", desc_en: "Mute, move, or kick lower-ranked participants in voice." },
    ]),
    ("Texte", "Text", &[
        PermItem { bit: 1 << 7, fr: "Supprimer et mentionner le salon", en: "Manage messages", desc_fr: "Retirer le message d’un tiers et alerter les actifs.", desc_en: "Delete other people’s messages and ping active members." },
        PermItem { bit: 1 << 6, fr: "Épingler des messages", en: "Pin messages", desc_fr: "Mettre en avant un message important en haut du salon.", desc_en: "Highlight an important message at the top of a channel." },
        PermItem { bit: 1 << 0, fr: "Gérer les salons et catégories", en: "Manage channels & categories", desc_fr: "Créer, renommer, déplacer ou supprimer les salons du serveur.", desc_en: "Create, rename, move, or delete server channels." },
        PermItem { bit: 1 << 4, fr: "Écrire et répondre", en: "Send messages", desc_fr: "Poster dans les salons ouverts et les fils.", desc_en: "Post messages in open channels and threads." },
        PermItem { bit: 1 << 5, fr: "Envoyer des fichiers et médias", en: "Attach files & media", desc_fr: "Joindre images, vidéos, audio ou documents.", desc_en: "Upload images, videos, audio, or documents." },
    ]),
    ("Général", "General", &[
        PermItem { bit: 1 << 3, fr: "Voir le journal de modération", en: "View moderation log", desc_fr: "Consulter l’historique des sanctions et suppressions.", desc_en: "Review the history of bans, kicks, and deletions." },
        PermItem { bit: 1 << 1, fr: "Gérer les rôles inférieurs", en: "Manage lower roles", desc_fr: "Modifier ou attribuer les rôles placés sous ce rang.", desc_en: "Edit or assign roles positioned below this rank." },
        PermItem { bit: 1 << 8, fr: "Parler et rejoindre un vocal", en: "Connect & speak", desc_fr: "Entrer dans les salons vocaux autorisés.", desc_en: "Join and speak in allowed voice channels." },
        PermItem { bit: 1 << 9, fr: "Partager l’écran et la caméra", en: "Share screen & video", desc_fr: "Lancer un flux vidéo en appel.", desc_en: "Stream your screen or camera in a call." },
        PermItem { bit: 1 << 2, fr: "Inviter des amis", en: "Create invites", desc_fr: "Copier et partager le lien d’invitation du serveur.", desc_en: "Copy and share the server invite link." },
    ]),
];

/// `shared/roles.ts` `ROLE_NAME_MAX`.
const ROLE_NAME_MAX: usize = 32;

/// `shared/roles.ts` `canManageRole`: re-exported from `rooftop-core` so UI and menus share one rule.
pub(crate) use crate::roles::can_manage_role;

/// `src/roles-matrix.ts` `cellLock` 'unheld': a right the role lacks and whoever looks does not hold themselves, greyed
/// since the server gives nobody a right they lack (the place's owner aside).
pub(crate) fn unheld(me: Option<&Member>, role: &Role, bit: u32, roles: &[Role]) -> bool {
    role.perms & bit == 0
        && !crate::roles::is_place_admin(me)
        && !(crate::roles::is_server_perm_bit(bit) && crate::roles::can_in(me, None, bit, roles))
}

/// A role's rights as the table shows them: the draft not yet saved, else what the server says.
pub(crate) fn shown_perms(role: &Role, drafts: &HashMap<String, u32>) -> u32 {
    drafts.get(&role.id).copied().unwrap_or(role.perms)
}

/// A click on a box of the table: the right flips in the draft, and a draft back to the saved rights is dropped.
pub(crate) fn toggle_draft(drafts: &mut HashMap<String, u32>, role: &Role, bit: u32) {
    let next = shown_perms(role, drafts) ^ bit;
    if next == role.perms {
        drafts.remove(&role.id);
    } else {
        drafts.insert(role.id.clone(), next);
    }
}

/// How many boxes differ from the server's (« N modifications non enregistrées »).
pub(crate) fn unsaved_count(roles: &[Role], drafts: &HashMap<String, u32>) -> u32 {
    roles.iter().map(|r| (shown_perms(r, drafts) ^ r.perms).count_ones()).sum()
}

/// « Enregistrer »: one `role_update` with `perms` a changed role, highest rank first, as the site sends it.
pub(crate) fn save_messages(roles: &[Role], drafts: &HashMap<String, u32>) -> Vec<ClientMessage> {
    let mut changed: Vec<&Role> = roles.iter().filter(|r| shown_perms(r, drafts) != r.perms).collect();
    changed.sort_by_key(|r| std::cmp::Reverse(r.position));
    changed.into_iter().map(|r| ClientMessage::role_update_perms(r.id.clone(), shown_perms(r, drafts))).collect()
}

/// The table's columns: every role, highest rank first (the rank line reads them in the same order).
pub(crate) fn ranked(roles: &[Role]) -> Vec<Role> {
    let mut sorted = roles.to_vec();
    sorted.sort_by_key(|r| (std::cmp::Reverse(r.position), r.name.to_lowercase()));
    sorted
}

/// `src/roles-ui.ts` `memberCountFor`: the people a column stands for.
pub(crate) fn member_count(role: &Role, members: &[&Member]) -> usize {
    let active = members.iter().filter(|m| m.left != Some(true) && m.banned != Some(true) && m.bot != Some(true));
    if role.is_default == Some(true) {
        return active.filter(|m| m.player != Some(false)).count();
    }
    active.filter(|m| holds(role, m)).count()
}

/// Whether someone holds a role that is not the default one (`src/roles-ui.ts`, the « Membres » tab).
pub(crate) fn holds(role: &Role, m: &Member) -> bool {
    let has = |id: &str| m.role_ids.as_ref().is_some_and(|v| v.iter().any(|r| r == id));
    if role.id == "owner" {
        return m.admin || has("owner");
    }
    has(&role.id) || (role.id == "mod" && m.is_mod == Some(true) && m.role_ids.as_ref().is_none_or(|v| v.is_empty()))
}

/// A new name typed for the role, cleaned as the server cleans it (`cleanRoleName`); nothing when it is empty or the same.
pub(crate) fn rename_message(role: &Role, typed: &str) -> Option<ClientMessage> {
    let name: String = typed.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(ROLE_NAME_MAX).collect();
    let name = name.trim_end().to_string();
    (!name.is_empty() && name != role.name).then(|| ClientMessage::role_rename(role.id.clone(), name))
}

impl RooftopApp {
    /// Opens the server's settings on « Rôles › Permissions », nothing left unsaved from before.
    pub(crate) fn open_roles(&mut self, cx: &mut Context<Self>) {
        self.open_server_options(cx);
        self.show_roles_tab(cx);
    }

    /// « Rôles » in the settings, on the role last looked at, else the first one may change.
    pub(crate) fn show_roles_tab(&mut self, cx: &mut Context<Self>) {
        self.server_opt_tab = "roles";
        self.roles_tab = "perms";
        self.role_member_search_input.update(cx, |s, cx| s.emplace("", cx));
        let me = self.my_member().cloned();
        let sorted = ranked(&self.roles);
        let keep = self.selected_role_id.clone().filter(|id| sorted.iter().any(|r| &r.id == id));
        let pick = keep.or_else(|| {
            sorted.iter().find(|r| can_manage_role(me.as_ref(), r, &self.roles)).or(sorted.first()).map(|r| r.id.clone())
        });
        self.pick_role(pick, cx);
    }

    /// « Rôles › Membres » with someone looked for already: from their line in « Membres ».
    pub(crate) fn show_roles_of(&mut self, member_name: &str, cx: &mut Context<Self>) {
        self.show_roles_tab(cx);
        let me = self.my_member().cloned();
        let may = |r: &Role| r.is_default != Some(true) && can_manage_role(me.as_ref(), r, &self.roles);
        let sorted = ranked(&self.roles);
        let on_one = self.selected_role_id.as_deref().and_then(|id| sorted.iter().find(|r| r.id == id)).is_some_and(may);
        if !on_one {
            let first = sorted.iter().find(|r| may(r)).map(|r| r.id.clone());
            if first.is_some() {
                self.pick_role(first, cx);
            }
        }
        self.roles_tab = "members";
        self.role_member_search_input.update(cx, |s, cx| s.emplace(member_name, cx));
        cx.notify();
    }

    /// Opens a role in « Rôles » (or closes it), its name ready to be changed.
    pub(crate) fn pick_role(&mut self, id: Option<String>, cx: &mut Context<Self>) {
        let changed = self.selected_role_id != id;
        let name = id.as_deref().and_then(|rid| self.roles.iter().find(|r| r.id == rid)).map(|r| r.name.clone()).unwrap_or_default();
        self.role_name_input.update(cx, |s, cx| s.emplace(name.as_str(), cx));
        if changed {
            self.role_member_search_input.update(cx, |s, cx| s.emplace("", cx));
        }
        self.selected_role_id = id;
        cx.notify();
    }
}

/// The last eight are the site's `CUSTOM_ROLE_SWATCHES`.
pub(in crate::ui) const SWATCHES: &[(&str, &str, u32)] = &[
    ("Legendary", "#FF8000", 0xFF8000),
    ("Epic", "#B557FF", 0xB557FF),
    ("Rare", "#2E90FF", 0x2E90FF),
    ("Uncommon", "#1EFF00", 0x1EFF00),
    ("Artifact", "#E6CC80", 0xE6CC80),
    ("Heirloom", "#00CCFF", 0x00CCFF),
    ("Mythic", "#FF5468", 0xFF5468),
    ("Rose", "#F48CBA", 0xF48CBA),
    ("Ambre", "#FBBF24", 0xFBBF24),
    ("Jade", "#2EE69C", 0x2EE69C),
    ("Acier", "#94A3B8", 0x94A3B8),
];

fn role_rgb(r: &Role) -> u32 {
    crate::roles::parse_hex_rgb(&r.color).unwrap_or(crate::roles::WOW_UNCOMMON)
}

/// « Rôles », laid out as the site's (`src/roles-ui.ts`): the roles on the left with « + Nouveau rôle » and the quick
/// templates, the picked role on the right with « Permissions », « Apparence », « Membres », and the bar of unsaved
/// changes fixed at the bottom while the table scrolls.
pub(super) fn roles_pane(app: &mut RooftopApp, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    let w = Words::new(app.store.lang);
    let sorted = ranked(&app.roles);
    let me = app.my_member().cloned();
    let members: Vec<Member> = app.members.values().cloned().collect();
    let member_refs: Vec<&Member> = members.iter().collect();
    let selected = app.selected_role_id.as_deref().and_then(|id| sorted.iter().find(|r| r.id == id)).or(sorted.first()).cloned();

    // Left: the roles by rank, then the quick templates.
    let mut list = div().id("rl-list").flex_1().min_h_0().overflow_y_scroll().flex().flex_col().gap(px(2.));
    for r in &sorted {
        let rgb = role_rgb(r);
        let on = selected.as_ref().is_some_and(|s| s.id == r.id);
        let rid = r.id.clone();
        let name = crate::roles::role_display_name(r, w).to_string();
        list = list.child(
            div()
                .id(SharedString::from(format!("rl-row-{}", r.id)))
                .role(gpui::Role::ListItem)
                .aria_label(name.clone())
                .aria_selected(on)
                .flex()
                .items_center()
                .gap(px(8.))
                .px(px(10.))
                .h(px(36.))
                .rounded(px(8.))
                .when(on, |el| el.bg(t.c(t.s2)).border_1().border_color(t.hairline_strong()))
                .hover(|s| s.bg(t.c(t.s2)))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| this.pick_role(Some(rid.clone()), cx)))
                .child(div().flex_none().w(px(8.)).h(px(8.)).rounded_full().bg(t.c(rgb)))
                .child(div().flex_1().min_w_0().truncate().text_sm().font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t1)).child(name))
                .child(div().flex_none().text_xs().text_color(t.c(t.t3)).child(member_count(r, &member_refs).to_string())),
        );
    }
    let can_roles = app.place_caps().manage_roles;
    let mut tpl_row = div().flex().flex_wrap().gap(px(5.));
    for (tname, thex, tbadge, thoist, trgb, tperms) in [
        ("Trial Mod", "#00CCFF", "TRIAL", true, 0x00CCFF_u32, crate::roles::DEFAULT_TRIAL_MOD_PERMS),
        ("Helper", "#1EFF00", "HELPER", true, 0x1EFF00_u32, crate::roles::DEFAULT_MEMBER_PERMS),
        (w.t("Guilde", "Guild"), "#1EFF00", "GUILDE", true, 0x1EFF00_u32, crate::roles::DEFAULT_MEMBER_PERMS),
        ("VIP", "#E6CC80", "VIP", false, 0xE6CC80_u32, crate::roles::DEFAULT_MEMBER_PERMS),
        ("Streamer", "#00CCFF", "LIVE", false, 0x00CCFF_u32, crate::roles::DEFAULT_MEMBER_PERMS),
        ("Bot", "#94A3B8", "BOT", false, 0x94A3B8_u32, crate::roles::DEFAULT_MEMBER_PERMS),
    ] {
        let nm = tname.to_string();
        let (hx, bg) = (thex.to_string(), tbadge.to_string());
        tpl_row = tpl_row.child(
            div()
                .id(SharedString::from(format!("rl-tpl-{nm}")))
                .role(gpui::Role::Button)
                .aria_label(nm.clone())
                .px(px(10.))
                .py(px(4.))
                .rounded(px(999.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.ca(trgb, 0x55))
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(trgb))
                .when(can_roles, |el| {
                    el.hover(|s| s.bg(t.c(t.s3)))
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if let Some(existing) = this.roles.iter().find(|r| r.name.eq_ignore_ascii_case(&nm)) {
                                let rid = existing.id.clone();
                                this.pick_role(Some(rid), cx);
                            } else {
                                this.send_server_raw(ClientMessage::role_create_with_perms(nm.clone(), hx.clone(), Some(bg.clone()), thoist, tperms));
                            }
                            cx.notify();
                        }))
                })
                .when(!can_roles, |el| el.opacity(0.45))
                .child(tname),
        );
    }
    let new_label = w.t("Nouveau rôle", "New role");
    let mut aside = div()
        .w(px(230.))
        .flex_none()
        .flex()
        .flex_col()
        .gap(px(10.))
        .p(px(12.))
        .border_r_1()
        .border_color(t.hairline());
    if can_roles {
        aside = aside.child(
            div()
                .id("rl-new")
                .role(gpui::Role::Button)
                .aria_label(new_label)
                .h(px(32.))
                .rounded(px(8.))
                .bg(t.c(t.accent))
                .hover(|s| s.opacity(0.9))
                .flex()
                .items_center()
                .justify_center()
                .text_sm()
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(0xFFFFFF))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.send_server_raw(ClientMessage::role_create(new_label, "#1EFF00", None, false));
                    cx.notify();
                }))
                .child(format!("+ {new_label}")),
        );
    }
    aside = aside.child(list);
    if can_roles {
        aside = aside.child(
            div()
                .flex_none()
                .flex()
                .flex_col()
                .gap(px(6.))
                .pt(px(10.))
                .border_t_1()
                .border_color(t.hairline())
                .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t3)).child(w.t("Préréglages rapides", "Quick templates")))
                .child(tpl_row),
        );
    }

    // Right: the picked role, its tabs, and what the tab holds.
    let mut main = div().flex_1().min_w_0().relative().flex().flex_col();
    if let Some(sel) = selected.as_ref() {
        let rgb = role_rgb(sel);
        let editable = can_manage_role(me.as_ref(), sel, &app.roles);
        let tab = app.roles_tab;
        let n_members = member_count(sel, &member_refs);
        let tab_btn = |id: &'static str, key: &'static str, label: String, cx: &mut Context<RooftopApp>| {
            let on = tab == key;
            div()
                .id(id)
                .role(gpui::Role::Tab)
                .aria_label(label.clone())
                .aria_selected(on)
                .pb(px(8.))
                .border_b_2()
                .border_color(if on { t.c(t.accent) } else { gpui::rgba(0) })
                .text_sm()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(if on { t.c(t.t1) } else { t.c(t.t3) })
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.roles_tab = key;
                    cx.notify();
                }))
                .child(label)
        };
        let tabs = div()
            .flex()
            .gap(px(20.))
            .border_b_1()
            .border_color(t.hairline())
            .child(tab_btn("rl-tab-perms", "perms", w.t("Permissions", "Permissions").to_string(), cx))
            .child(tab_btn("rl-tab-look", "look", w.t("Apparence", "Appearance").to_string(), cx))
            .child(tab_btn("rl-tab-members", "members", format!("{} · {n_members}", w.t("Membres", "Members")), cx));
        let top = div()
            .flex_none()
            .flex()
            .flex_col()
            .gap(px(14.))
            .px(px(20.))
            .pt(px(16.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(div().w(px(10.)).h(px(10.)).rounded_full().bg(t.c(rgb)))
                    .child(div().text_lg().font_weight(FontWeight::BOLD).text_color(t.c(rgb)).child(crate::roles::role_display_name(sel, w).to_string())),
            )
            .child(tabs);
        let is_perms = tab == "perms" || (tab != "look" && tab != "members");
        let unsaved_now = unsaved_count(&app.roles, &app.role_drafts);
        let mut content = div()
            .id("rl-content")
            .flex_1()
            .min_h_0()
            .when(!is_perms, |el| el.overflow_y_scroll().pb(px(80.)))
            .when(is_perms, |el| el.overflow_hidden().pb(if unsaved_now > 0 { px(68.) } else { px(16.) }))
            .px(px(20.))
            .pt(px(14.))
            .flex()
            .flex_col()
            .gap(px(12.));
        if sel.id == "owner" {
            content = content.child(line(w.t("Le rôle Propriétaire détient toujours tous les droits et reste protégé.", "The Owner role always holds all permissions and stays protected.").into(), t));
        } else if !editable {
            content = content.child(line(w.t("Ce rôle est égal ou supérieur au tien : lecture seule.", "This role is equal to or above yours: read-only.").into(), t));
        }
        match tab {
            "look" => content = look_tab(content, app, sel, editable, w, t, cx),
            "members" => content = members_tab(content, app, sel, me.as_ref(), &member_refs, editable, w, t, cx),
            _ => content = content.child(rank_line(&sorted, w, t)).child(rights_table(app, &sorted, w, t, cx)),
        }
        main = main.child(top).child(content);
    }
    let unsaved = unsaved_count(&app.roles, &app.role_drafts);
    if unsaved > 0 {
        main = main.child(div().absolute().bottom(px(14.)).left_0().right_0().flex().justify_center().child(save_bar(unsaved, w, t, cx)));
    }

    div()
        .id("rl-panel")
        .flex_1()
        .min_h_0()
        .flex()
        .child(aside)
        .child(main)
        .into_any_element()
}

const MAX_UNFILTERED_OTHER_MEMBERS: usize = 80;
const MAX_FILTERED_MEMBERS: usize = 100;

/// One row of the « Membres » tab: the member, whether they currently hold `role`, and whether `actor` may toggle it.
pub(crate) struct RoleMemberRow<'a> {
    pub member: &'a Member,
    pub has: bool,
    pub can_toggle: bool,
}

/// Active non-bot members for « Rôles › Membres »: when `editable`, all matching members (current holders first, then
/// alphabetical, capped to stay responsive on large hubs) with per-row hierarchy checks (`can_assign_role_to`); when
/// read-only, current holders only with `can_toggle = false`.
pub(crate) fn role_member_rows<'a>(
    actor: Option<&Member>,
    role: &Role,
    members: &[&'a Member],
    roles: &[Role],
    editable: bool,
    query: &str,
) -> (Vec<RoleMemberRow<'a>>, usize) {
    let q = if editable { query.trim().to_lowercase() } else { String::new() };
    let mut rows: Vec<RoleMemberRow<'a>> = members
        .iter()
        .copied()
        .filter(|m| m.left != Some(true) && m.banned != Some(true) && m.bot != Some(true))
        .filter_map(|m| {
            let has = holds(role, m);
            if !editable && !has {
                return None;
            }
            if !q.is_empty() {
                let name_hit = m.name.to_lowercase().contains(&q);
                let handle_hit = m.handle.as_deref().is_some_and(|h| h.to_lowercase().contains(&q));
                let account_hit = m.account_handle.as_deref().is_some_and(|h| h.to_lowercase().contains(&q));
                if !name_hit && !handle_hit && !account_hit {
                    return None;
                }
            }
            let can_toggle = editable && crate::roles::can_assign_role_to(actor, m, role, roles);
            Some(RoleMemberRow { member: m, has, can_toggle })
        })
        .collect();
    rows.sort_by(|a, b| {
        b.has
            .cmp(&a.has)
            .then_with(|| (b.member.player != Some(false)).cmp(&(a.member.player != Some(false))))
            .then_with(|| a.member.name.to_lowercase().cmp(&b.member.name.to_lowercase()))
            .then_with(|| a.member.id.cmp(&b.member.id))
    });
    let total = rows.len();
    if editable {
        if q.is_empty() {
            let holders = rows.iter().filter(|r| r.has).count();
            rows.truncate(holders + MAX_UNFILTERED_OTHER_MEMBERS);
        } else {
            rows.truncate(MAX_FILTERED_MEMBERS);
        }
    }
    (rows, total)
}

/// « Membres »: who holds this role, and — strictly for those with rights — search & toggle to assign or remove it.
#[allow(clippy::too_many_arguments)]
fn members_tab(
    mut content: Stateful<Div>,
    app: &RooftopApp,
    sel: &Role,
    me: Option<&Member>,
    member_refs: &[&Member],
    editable: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    if sel.is_default == Some(true) {
        return content.child(line(
            w.t("Attribué automatiquement à tous les membres connectés.", "Automatically granted to every signed-in member.").into(),
            t,
        ));
    }

    let query = app.role_member_search_input.read(cx).as_str().to_string();
    if editable {
        let mut search_bar = div()
            .flex()
            .items_center()
            .gap_2()
            .px(px(10.))
            .py(px(4.))
            .rounded(px(8.))
            .bg(t.c(t.s0))
            .border_1()
            .border_color(t.c(t.border))
            .child(icon("search", 13., t.c(t.t3)))
            .child(div().flex_1().min_w_0().child(styled_text_input(
                "rl-member-search",
                app.role_member_search_input.downgrade(),
                w.t("Rechercher un membre…", "Search members…"),
                t.c(t.s0),
                gpui::rgba(0),
                t.c(t.t1),
                t.c(t.t3),
            )));
        if !query.trim().is_empty() {
            search_bar = search_bar.child(
                icon_button("rl-member-search-clear", 20., icon("x", 12., t.c(t.t3)), t.c(t.s2))
                    .role(gpui::Role::Button)
                    .aria_label(w.t("Effacer la recherche", "Clear search"))
                    .rounded(px(6.))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.role_member_search_input.update(cx, |s, cx| s.emplace("", cx));
                        cx.notify();
                    })),
            );
        }
        content = content.child(search_bar);
    }

    let (rows, total) = role_member_rows(me, sel, member_refs, &app.roles, editable, &query);
    if rows.is_empty() {
        let msg = if editable {
            w.t("Aucun membre trouvé.", "No matching members.")
        } else {
            w.t("Personne n'a ce rôle.", "Nobody has this role.")
        };
        return content.child(line(msg.into(), t));
    }

    let role_name = crate::roles::role_display_name(sel, w).to_string();
    let mut list = div().flex().flex_col().gap(px(4.));
    for row in &rows {
        let m = row.member;
        let is_guest = m.player == Some(false);
        let disp = crate::roles::member_display_role(Some(m), &app.roles);
        let av = app.resolve_avatar(m.avatar.as_deref(), false, &m.name);
        let st = app.presence_for_member(m).status;
        let mut left = div()
            .flex_1()
            .min_w_0()
            .flex()
            .items_center()
            .gap(px(8.))
            .child(render_avatar(av, 26., st, false, false, t.c(t.s0), t))
            .child(
                div()
                    .min_w_0()
                    .truncate()
                    .text_sm()
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(if is_guest { t.c(t.t2) } else { t.c(t.t1) })
                    .child(m.name.clone()),
            );
        if is_guest {
            left = left.child(
                div()
                    .flex_none()
                    .px(px(6.))
                    .py(px(1.))
                    .rounded_full()
                    .bg(t.c(t.s2))
                    .border_1()
                    .border_color(t.hairline_strong())
                    .text_xs()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t3))
                    .child(w.t("Invité", "Guest")),
            );
        } else if let Some(handle) = m
            .account_handle
            .as_deref()
            .or(m.handle.as_deref())
            .filter(|h| !h.is_empty())
        {
            left = left.child(div().flex_none().text_xs().text_color(t.c(t.t3)).child(format!("@{handle}")));
        }
        if disp.is_custom_or_staff {
            let badge_lbl = if !disp.badge.is_empty() { disp.badge.clone() } else { disp.name.clone() };
            left = left.child(
                div()
                    .flex_none()
                    .px(px(6.))
                    .py(px(1.))
                    .rounded(px(999.))
                    .bg(t.ca(disp.color_rgb, 0x24))
                    .border_1()
                    .border_color(t.ca(disp.color_rgb, 0x55))
                    .text_size(crate::theme::fsz(10.))
                    .font_weight(FontWeight::BOLD)
                    .text_color(t.c(disp.color_rgb))
                    .child(badge_lbl),
            );
        }

        let mut item = div()
            .px(px(10.))
            .py(px(7.))
            .rounded(px(8.))
            .bg(t.c(t.s0))
            .border_1()
            .border_color(if row.has { t.ca(role_rgb(sel), 0x44) } else { t.hairline() })
            .flex()
            .items_center()
            .justify_between()
            .gap_2()
            .child(left);

        if editable {
            let mut toggle = div()
                .id(SharedString::from(format!("rl-member-toggle-{}", m.id)))
                .role(gpui::Role::CheckBox)
                .aria_label(format!("{} · {role_name}", m.name))
                .aria_toggled(if row.has { gpui::Toggled::True } else { gpui::Toggled::False })
                .flex_none()
                .w(px(24.))
                .h(px(24.))
                .rounded(px(7.))
                .border_1()
                .border_color(if row.has { t.c(t.accent) } else { t.hairline_strong() })
                .bg(if row.has { t.c(t.accent) } else { t.c(t.s1) })
                .flex()
                .items_center()
                .justify_center()
                .when(row.has, |el| el.child(icon("check", 13., t.c(0xFFFFFF))))
                .when(!row.can_toggle, |el| {
                    let tip = if is_guest && !row.has {
                        w.t("Compte requis", "Account required")
                    } else {
                        w.t("Verrouillé pour toi", "Locked for you")
                    };
                    el.opacity(0.45)
                        .when(!row.has, |e| e.child(icon("lock", 12., t.c(t.t3))))
                        .tooltip(crate::ui::tooltip_pill(tip.to_string(), t))
                });
            if row.can_toggle {
                let mid = m.id.clone();
                let rid = sel.id.clone();
                toggle = toggle.cursor_pointer().on_click(cx.listener(move |this, _, _, cx| {
                    let Some(cur_member) = this.members.get(&mid) else { return };
                    let Some(cur_role) = this.roles.iter().find(|r| r.id == rid) else { return };
                    if !crate::roles::can_assign_role_to(this.my_member(), cur_member, cur_role, &this.roles) {
                        return;
                    }
                    let next_ids = crate::roles::toggled_role_ids(cur_member, &rid);
                    this.send_server_raw(ClientMessage::role_assign(mid.clone(), next_ids));
                    cx.notify();
                }));
            }
            item = item.when(!row.can_toggle, |el| el.opacity(0.75)).child(toggle);
        }
        list = list.child(item);
    }

    content = content.child(list);
    if editable && rows.len() < total {
        content = content.child(line(
            if app.store.lang == crate::i18n::Lang::Fr {
                format!("Affichage de {} sur {} membres · recherche un pseudo pour filtrer.", rows.len(), total)
            } else {
                format!("Showing {} of {} members · search a name to filter.", rows.len(), total)
            },
            t,
        ));
    }
    content
}

/// « Apparence »: the name, grouped display, the colour and, for a role of one's own making, its deletion.
fn look_tab(mut content: Stateful<Div>, app: &RooftopApp, r: &Role, editable: bool, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Stateful<Div> {
    if !editable {
        return content;
    }
    let rid_n = r.id.clone();
    content = content.child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t3)).child(w.t("Nom du rôle", "Role name"))).child(
        div()
            .flex()
            .items_center()
            .gap_2()
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .px(px(10.))
                    .py(px(4.))
                    .rounded(px(8.))
                    .bg(t.c(t.s0))
                    .border_1()
                    .border_color(t.c(t.border))
                    .child(styled_text_input("so-rname-in", app.role_name_input.downgrade(), w.t("Nom du rôle", "Role name"), t.c(t.s0), t.c(t.accent), t.c(t.t1), t.c(t.t3))),
            )
            .child(
                soft(format!("so-rname-{}", r.id), w.t("Renommer", "Rename").into(), false, t)
                    .role(gpui::Role::Button)
                    .aria_label(w.t("Renommer", "Rename"))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let typed = this.role_name_input.read(cx).as_str().to_string();
                        let msg = this.roles.iter().find(|x| x.id == rid_n).and_then(|role| rename_message(role, &typed));
                        if let Some(msg) = msg {
                            this.send_server_raw(msg);
                        }
                        cx.notify();
                    })),
            ),
    );
    if r.is_default != Some(true) {
        let rid_h = r.id.clone();
        let next_h = !r.hoist;
        content = content.child(
            div().flex().child(
                soft(format!("so-rhoist-{}", r.id), if r.hoist { w.t("Affiché séparément", "Displayed separately").into() } else { w.t("Non affiché séparément", "Not displayed separately").into() }, false, t)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.send_server_raw(ClientMessage::role_update_look(rid_h.clone(), None, Some(next_h)));
                        cx.notify();
                    })),
            ),
        );
    }
    let mut sw_row = div().flex().flex_wrap().gap(px(6.));
    for (slbl, shex, srgb) in SWATCHES {
        let rid_s = r.id.clone();
        let hx_s = (*shex).to_string();
        let active = r.color.eq_ignore_ascii_case(shex);
        sw_row = sw_row.child(
            div()
                .id(SharedString::from(format!("so-rsw-{}-{slbl}", r.id)))
                .px(px(8.))
                .py(px(4.))
                .rounded(px(7.))
                .bg(t.c(t.s0))
                .border_1()
                .border_color(if active { t.c(t.accent) } else { t.hairline() })
                .flex()
                .items_center()
                .gap(px(5.))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.send_server_raw(ClientMessage::role_update_look(rid_s.clone(), Some(hx_s.clone()), None));
                    cx.notify();
                }))
                .child(div().w(px(10.)).h(px(10.)).rounded(px(3.)).bg(t.c(*srgb)))
                .child(div().text_xs().text_color(t.c(t.t2)).child(*slbl)),
        );
    }
    content = content.child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t3)).child(w.t("Couleur", "Color"))).child(sw_row);
    if r.is_system != Some(true) {
        let rid_d = r.id.clone();
        content = content.child(div().flex().pt(px(8.)).child(soft(format!("so-rdel-{}", r.id), w.t("Supprimer ce rôle", "Delete role").into(), true, t).on_click(cx.listener(
            move |this, _, _, cx| {
                this.send_server_raw(ClientMessage::role_delete(rid_d.clone()));
                this.selected_role_id = None;
                cx.notify();
            },
        ))));
    }
    content
}

/// « Rang : Propriétaire › Admin › … »: a role acts only on those after it.
fn rank_line(sorted: &[Role], w: Words, t: ThemeTokens) -> Div {
    let mut row = div().flex().flex_wrap().items_center().gap(px(6.)).text_xs().text_color(t.c(t.t3)).child(w.t("Rang :", "Rank:"));
    for (i, r) in sorted.iter().enumerate() {
        if i > 0 {
            row = row.child(div().opacity(0.5).child("›"));
        }
        let rgb = crate::roles::parse_hex_rgb(&r.color).unwrap_or(crate::roles::WOW_UNCOMMON);
        row = row.child(div().font_weight(FontWeight::SEMIBOLD).text_color(t.c(rgb)).child(crate::roles::role_display_name(r, w).to_string()));
    }
    row.child(div().child(w.t("· un rôle n'agit que sur ceux placés après lui", "· a role acts only on those after it")))
}

const PERM_COL_W: f32 = 280.;
const ROLE_COL_W: f32 = 96.;
const MATRIX_LABEL_INSET: f32 = 16.;
const MATRIX_HEAD_PAD: f32 = 8.;
const MATRIX_HEAD_GAP: f32 = 2.;
const MATRIX_GROUP_H: f32 = 28.;
const MATRIX_ROW_H: f32 = 56.;

/// Clamps horizontal scroll stepping for the roles matrix when there are many roles.
pub(crate) fn clamp_matrix_scroll_x(cur_x: f32, delta_x: f32, max_x: f32) -> f32 {
    if max_x <= 0.5 {
        return 0.0;
    }
    (cur_x + delta_x).clamp(0.0, max_x)
}

/// The roles' rights in one table: a column a role, a row a right, a click on a box flips it in the draft.
/// Frozen top role header + frozen left permission column, single shared vertical scroller (zero row drift) and synced
/// horizontal scrolling so 8+ roles never scroll permission names off screen or misalign checkboxes.
fn rights_table(app: &RooftopApp, sorted: &[Role], w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let me = app.my_member();
    let members: Vec<&Member> = app.members.values().collect();
    let scale = app.store.font_scale().max(1.0);
    // Reserve all three lines even without a badge so names stay level and clear of the top edge.
    let name_h = (18. * scale).round();
    let badge_h = (16. * scale).round();
    let count_h = (16. * scale).round();
    let head_h = name_h + badge_h + count_h + 2. * (MATRIX_HEAD_GAP + MATRIX_HEAD_PAD);
    let group_h = (MATRIX_GROUP_H * scale).round();
    let row_h = (MATRIX_ROW_H * scale).round();
    let roles_total_w = ROLE_COL_W * sorted.len() as f32;
    let body_scroll_x = app.roles_matrix_scroll_x.clone();
    let head_scroll_x = app.roles_matrix_head_scroll_x.clone();
    let max_x = f32::from(body_scroll_x.max_offset().x);
    let cur_x = -f32::from(body_scroll_x.offset().x);
    let can_scroll_left = cur_x > 1.0;
    let can_scroll_right = max_x > 1.0 && cur_x + 1.0 < max_x;

    // 1. Frozen top header bar: top-left "Permissions" corner (+ horizontal step arrows on overflow) + synced role headers.
    let mut corner = div()
        .w(px(PERM_COL_W))
        .h(px(head_h))
        .flex_none()
        .pl(px(MATRIX_LABEL_INSET)).pr(px(12.))
        .bg(t.c(t.s2))
        .border_r_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .justify_between()
        .gap(px(6.))
        .child(
            div()
                .text_xs()
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(t.t3))
                .child(w.t("Permissions", "Permissions")),
        );
    if max_x > 1.0 {
        let bx_prev = body_scroll_x.clone();
        let hx_prev = head_scroll_x.clone();
        let bx_next = body_scroll_x.clone();
        let hx_next = head_scroll_x.clone();
        corner = corner.child(
            div()
                .flex()
                .items_center()
                .gap(px(4.))
                .child(
                    div()
                        .id("so-rights-x-prev")
                        .w(px(22.))
                        .h(px(22.))
                        .rounded(px(6.))
                        .bg(t.c(t.s1))
                        .border_1()
                        .border_color(t.hairline())
                        .flex()
                        .items_center()
                        .justify_center()
                        .when(can_scroll_left, |el| {
                            el.cursor_pointer().hover(|s| s.bg(t.c(t.s3))).on_click(cx.listener(move |_, _, _, cx| {
                                let cur = -f32::from(bx_prev.offset().x);
                                let mx = f32::from(bx_prev.max_offset().x);
                                let next = clamp_matrix_scroll_x(cur, -(ROLE_COL_W * 2.0), mx);
                                bx_prev.set_offset(gpui::point(px(-next), px(0.)));
                                hx_prev.set_offset(gpui::point(px(-next), px(0.)));
                                cx.notify();
                            }))
                        })
                        .when(!can_scroll_left, |el| el.opacity(0.35))
                        .child(icon("chevron-left", 12., t.c(t.t2))),
                )
                .child(
                    div()
                        .id("so-rights-x-next")
                        .w(px(22.))
                        .h(px(22.))
                        .rounded(px(6.))
                        .bg(t.c(t.s1))
                        .border_1()
                        .border_color(t.hairline())
                        .flex()
                        .items_center()
                        .justify_center()
                        .when(can_scroll_right, |el| {
                            el.cursor_pointer().hover(|s| s.bg(t.c(t.s3))).on_click(cx.listener(move |_, _, _, cx| {
                                let cur = -f32::from(bx_next.offset().x);
                                let mx = f32::from(bx_next.max_offset().x);
                                let next = clamp_matrix_scroll_x(cur, ROLE_COL_W * 2.0, mx);
                                bx_next.set_offset(gpui::point(px(-next), px(0.)));
                                hx_next.set_offset(gpui::point(px(-next), px(0.)));
                                cx.notify();
                            }))
                        })
                        .when(!can_scroll_right, |el| el.opacity(0.35))
                        .child(icon("chevron-right", 12., t.c(t.t2))),
                ),
        );
    }

    let mut head_cols = div()
        .flex()
        .items_center()
        .w(px(roles_total_w))
        .min_w(px(roles_total_w));
    for r in sorted {
        let rgb = crate::roles::parse_hex_rgb(&r.color).unwrap_or(crate::roles::WOW_UNCOMMON);
        let n = member_count(r, &members);
        head_cols = head_cols.child(
            div()
                .flex_none()
                .w(px(ROLE_COL_W))
                .flex()
                .flex_col()
                .items_center()
                .gap(px(MATRIX_HEAD_GAP))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .h(px(name_h))
                        .gap(px(5.))
                        .max_w(px(ROLE_COL_W - 8.))
                        .child(div().flex_none().w(px(8.)).h(px(8.)).rounded_full().bg(t.c(rgb)))
                        .child(div().min_w_0().truncate().text_xs().font_weight(FontWeight::BOLD).text_color(t.c(rgb)).child(crate::roles::role_display_name(r, w).to_string())),
                )
                .child(div().h(px(badge_h)).flex().items_center().when_some(r.badge.clone().filter(|b| !b.is_empty()), |el, b| {
                    el.child(div().px(px(4.)).rounded(px(4.)).bg(t.ca(rgb, 0x24)).text_size(crate::theme::fsz(9.0)).font_weight(FontWeight::BOLD).text_color(t.c(rgb)).child(b))
                }))
                .child(div().line_height(px(count_h)).text_size(crate::theme::fsz(10.5)).text_color(t.c(t.t3)).child(if n == 1 {
                    format!("1 {}", w.t("membre", "member"))
                } else {
                    format!("{n} {}", w.t("membres", "members"))
                })),
        );
    }

    let bx_from_head = body_scroll_x.clone();
    let hx_from_head = head_scroll_x.clone();
    let head_strip = div()
        .id("so-rights-head-x")
        .flex_1()
        .min_w_0()
        .h(px(head_h))
        .py(px(MATRIX_HEAD_PAD))
        .overflow_x_scroll()
        .track_scroll(&app.roles_matrix_head_scroll_x)
        .on_scroll_wheel(cx.listener(move |_, _, _, cx| {
            let x = hx_from_head.offset().x;
            if (f32::from(bx_from_head.offset().x) - f32::from(x)).abs() > 0.5 {
                bx_from_head.set_offset(gpui::point(x, px(0.)));
            }
            cx.notify();
        }))
        .child(head_cols);

    let header_bar = div()
        .flex_none()
        .w_full()
        .h(px(head_h))
        .bg(t.c(t.s2))
        .border_b_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .child(corner)
        .child(head_strip);

    // 2. Body inside ONE shared vertical scroller: frozen left permission column + horizontally-scrollable checkbox columns.
    let mut left_col = div()
        .w(px(PERM_COL_W))
        .flex_none()
        .bg(t.c(t.s1))
        .border_r_1()
        .border_color(t.hairline())
        .flex()
        .flex_col();
    let mut right_rows = div()
        .w(px(roles_total_w))
        .min_w(px(roles_total_w))
        .flex()
        .flex_col();

    for (gfr, gen_en, items) in &PERM_GROUPS {
        left_col = left_col.child(
            caps_title(w.t(gfr, gen_en).to_uppercase(), t)
                .h(px(group_h))
                .pl(px(MATRIX_LABEL_INSET)).pr(px(12.))
                .bg(t.c(t.s0))
                .border_b_1()
                .border_color(t.hairline())
                .flex()
                .items_center()
                .font_weight(FontWeight::BOLD),
        );
        right_rows = right_rows.child(
            div()
                .h(px(group_h))
                .w(px(roles_total_w))
                .bg(t.c(t.s0))
                .border_b_1()
                .border_color(t.hairline()),
        );

        for item in *items {
            let bit = item.bit;
            left_col = left_col.child(
                div()
                    .h(px(row_h))
                    .pl(px(MATRIX_LABEL_INSET)).pr(px(12.))
                    .border_b_1()
                    .border_color(t.hairline())
                    .overflow_hidden()
                    .flex()
                    .flex_col()
                    .justify_center()
                    .gap(px(2.))
                    .child(div().truncate().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t1)).child(w.t(item.fr, item.en)))
                    .child(div().text_size(crate::theme::fsz(10.5)).line_height(px((14.0 * scale).round())).text_color(t.c(t.t3)).child(w.t(item.desc_fr, item.desc_en))),
            );

            let mut row = div()
                .h(px(row_h))
                .w(px(roles_total_w))
                .border_b_1()
                .border_color(t.hairline())
                .hover(|s| s.bg(t.c(t.s2)))
                .flex()
                .items_center();
            for r in sorted {
                let editable = can_manage_role(me, r, &app.roles) && !unheld(me, r, bit, &app.roles);
                let shown = if r.id == "owner" { r.perms | bit } else { shown_perms(r, &app.role_drafts) };
                let on = (shown & bit) != 0;
                let changed = ((shown ^ r.perms) & bit) != 0 && r.id != "owner";
                let rid = r.id.clone();
                let mut box_ = div()
                    .id(SharedString::from(format!("so-rperm-{}-{bit}", r.id)))
                    .role(gpui::Role::CheckBox)
                    .aria_label(format!("{} · {}", crate::roles::role_display_name(r, w), w.t(item.fr, item.en)))
                    .aria_toggled(if on { gpui::Toggled::True } else { gpui::Toggled::False })
                    .w(px(24.))
                    .h(px(24.))
                    .rounded(px(7.))
                    .border_1()
                    .border_color(if on { t.c(t.accent) } else { t.hairline_strong() })
                    .bg(if on { t.c(t.accent) } else { t.c(t.s0) })
                    .flex()
                    .items_center()
                    .justify_center()
                    .when(changed, |el| el.border_2().border_color(t.c(t.amber)))
                    .when(on, |el| el.child(icon("check", 13., t.c(0xFFFFFF))))
                    .when(!editable, |el| el.opacity(0.55).when(!on, |el| el.child(icon("lock", 12., t.c(t.t3)))));
                if editable {
                    box_ = box_.cursor_pointer().on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(role) = this.roles.iter().find(|x| x.id == rid).cloned() {
                            toggle_draft(&mut this.role_drafts, &role, bit);
                        }
                        cx.notify();
                    }));
                } else {
                    box_ = box_.tooltip(crate::ui::tooltip_pill(w.t("Verrouillé pour toi", "Locked for you").to_string(), t));
                }
                row = row.child(div().flex_none().w(px(ROLE_COL_W)).flex().justify_center().child(box_));
            }
            right_rows = right_rows.child(row);
        }
    }

    let bx_sync = body_scroll_x.clone();
    let hx_sync = head_scroll_x.clone();
    let bx_wheel = body_scroll_x.clone();
    let hx_wheel = head_scroll_x.clone();
    let right_scroller = div()
        .id("so-rights-body-x")
        .flex_1()
        .min_w_0()
        .overflow_x_scroll()
        .track_scroll(&app.roles_matrix_scroll_x)
        .on_scroll_wheel(cx.listener(move |_, _, _, cx| {
            let x = bx_wheel.offset().x;
            if (f32::from(hx_wheel.offset().x) - f32::from(x)).abs() > 0.5 {
                hx_wheel.set_offset(gpui::point(x, px(0.)));
            }
            cx.notify();
        }))
        .on_prepaint(move |_, _, _| {
            let x = bx_sync.offset().x;
            if (f32::from(hx_sync.offset().x) - f32::from(x)).abs() > 0.5 {
                hx_sync.set_offset(gpui::point(x, px(0.)));
            }
        })
        .child(right_rows);

    let body_y = div()
        .id("so-rights-body-y")
        .flex_1()
        .min_h_0()
        .w_full()
        .overflow_y_scroll()
        .child(div().w_full().flex().items_start().child(left_col).child(right_scroller));

    div()
        .flex_1()
        .min_h_0()
        .w_full()
        .rounded(px(12.))
        .bg(t.c(t.s1))
        .border_1()
        .border_color(t.hairline())
        .overflow_hidden()
        .flex()
        .flex_col()
        .child(header_bar)
        .child(body_y)
}

/// « N modifications non enregistrées · Annuler · Enregistrer ».
fn save_bar(unsaved: u32, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let label = if unsaved == 1 {
        w.t("1 modification non enregistrée", "1 unsaved change").to_string()
    } else {
        format!("{unsaved} {}", w.t("modifications non enregistrées", "unsaved changes"))
    };
    div()
        .flex()
        .items_center()
        .justify_between()
        .gap_3()
        .px(px(14.))
        .py(px(8.))
        .rounded(px(12.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline_strong())
        .shadow(t.floating_shadow())
        .child(div().text_xs().text_color(t.c(t.t1)).child(label))
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(soft("so-rights-undo".into(), w.t("Annuler", "Undo").into(), false, t).role(gpui::Role::Button).aria_label(w.t("Annuler", "Undo")).on_click(cx.listener(|this, _, _, cx| {
                    this.role_drafts.clear();
                    cx.notify();
                })))
                .child(
                    div()
                        .id("so-rights-save")
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Enregistrer", "Save"))
                        .px_3()
                        .py(px(6.))
                        .rounded(px(8.))
                        .bg(t.c(t.accent))
                        .text_xs()
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(0xFFFFFF))
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| {
                            for msg in save_messages(&this.roles, &this.role_drafts) {
                                this.send_server_raw(msg);
                            }
                            this.role_drafts.clear();
                            cx.notify();
                        }))
                        .child(w.t("Enregistrer", "Save")),
                ),
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn role(id: &str, position: i64, perms: u32) -> Role {
        serde_json::from_value(json!({"id": id, "name": id, "color": "#FFFFFF", "position": position, "perms": perms, "isSystem": id == "owner" || id == "admin" || id == "mod" || id == "everyone", "isDefault": id == "everyone"})).unwrap()
    }

    fn member(role_ids: &[&str], admin: bool) -> Member {
        serde_json::from_value(json!({"id": "m1", "name": "Mia", "roleIds": role_ids, "admin": admin})).unwrap()
    }

    fn roles() -> Vec<Role> {
        vec![
            role("owner", 100, 0xFFF),
            role("admin", 80, 0xFFF),
            role("mod", 60, 0xFFF & !crate::roles::PERM_MANAGE_CHANNELS),
            role("helper", 40, crate::roles::PERM_MANAGE_ROLES),
            role("vip", 20, 0x310),
            role("everyone", 0, 0x334),
        ]
    }

    #[test]
    fn matrix_horizontal_scroll_clamps_cleanly() {
        assert_eq!(clamp_matrix_scroll_x(0.0, 192.0, 0.0), 0.0);
        assert_eq!(clamp_matrix_scroll_x(0.0, 192.0, 320.0), 192.0);
        assert_eq!(clamp_matrix_scroll_x(192.0, 192.0, 320.0), 320.0);
        assert_eq!(clamp_matrix_scroll_x(100.0, -192.0, 320.0), 0.0);
    }

    #[test]
    fn clicks_stay_a_draft_until_saved_then_one_update_a_role() {
        let rs = roles();
        let mut drafts = HashMap::new();
        toggle_draft(&mut drafts, &rs[4], 1 << 9);
        toggle_draft(&mut drafts, &rs[2], 1 << 11);
        toggle_draft(&mut drafts, &rs[4], 1 << 11);
        assert_eq!(unsaved_count(&rs, &drafts), 3);
        assert_eq!(shown_perms(&rs[4], &drafts), 0x310 ^ (1 << 9) ^ (1 << 11));
        let sent: Vec<_> = save_messages(&rs, &drafts).into_iter().map(|m| serde_json::to_value(m).unwrap()).collect();
        assert_eq!(sent, vec![
            json!({"t": "role", "op": "update", "id": "mod", "perms": rs[2].perms & !(1 << 11), "permsV2": true}),
            json!({"t": "role", "op": "update", "id": "vip", "perms": 0xB10 & !(1 << 9), "permsV2": true}),
        ]);
    }

    #[test]
    fn a_box_clicked_twice_is_no_change() {
        let rs = roles();
        let mut drafts = HashMap::new();
        toggle_draft(&mut drafts, &rs[4], 1 << 9);
        toggle_draft(&mut drafts, &rs[4], 1 << 9);
        assert!(drafts.is_empty());
        assert_eq!(unsaved_count(&rs, &drafts), 0);
        assert!(save_messages(&rs, &drafts).is_empty());
    }

    #[test]
    fn the_columns_go_by_rank_and_count_their_people() {
        let mut rs = roles();
        rs.reverse();
        let order: Vec<_> = ranked(&rs).into_iter().map(|r| r.id).collect();
        assert_eq!(order, ["owner", "admin", "mod", "helper", "vip", "everyone"]);
        let people: Vec<Member> = vec![
            member(&["owner"], true),
            serde_json::from_value(json!({"id": "a", "name": "A", "roleIds": ["vip"]})).unwrap(),
            serde_json::from_value(json!({"id": "b", "name": "B", "roleIds": ["vip"], "left": true})).unwrap(),
            serde_json::from_value(json!({"id": "c", "name": "C", "mod": true})).unwrap(),
        ];
        let refs: Vec<&Member> = people.iter().collect();
        let rs = roles();
        assert_eq!(member_count(&rs[0], &refs), 1, "owner");
        assert_eq!(member_count(&rs[2], &refs), 1, "a mod without roles");
        assert_eq!(member_count(&rs[4], &refs), 1, "vip, the one who left aside");
        assert_eq!(member_count(&rs[5], &refs), 3, "everyone still here");
    }

    #[test]
    fn a_rename_is_cleaned_like_the_server_and_skipped_when_nothing_changes() {
        let vip = role("vip", 20, 0);
        let sent = serde_json::to_value(rename_message(&vip, "  Super \t  VIP ").unwrap()).unwrap();
        assert_eq!(sent, json!({"t": "role", "op": "update", "id": "vip", "name": "Super VIP"}));
        assert!(rename_message(&vip, "   ").is_none());
        assert!(rename_message(&vip, " vip ").is_none());
        let long = rename_message(&vip, &"a".repeat(40)).unwrap();
        assert!(matches!(long, ClientMessage::Role { name: Some(n), .. } if n.chars().count() == ROLE_NAME_MAX));
    }

    #[test]
    fn the_owner_role_stays_frozen_for_everyone() {
        let rs = roles();
        let owner_role = &rs[0];
        assert!(!can_manage_role(Some(&member(&["owner"], true)), owner_role, &rs));
        assert!(!can_manage_role(Some(&member(&["admin"], true)), owner_role, &rs));
    }

    #[test]
    fn the_owner_and_admins_edit_every_other_role() {
        let rs = roles();
        let owner = member(&["owner"], true);
        for r in &rs[1..] {
            assert!(can_manage_role(Some(&owner), r, &rs), "{}", r.id);
        }
    }

    #[test]
    fn a_right_one_lacks_is_greyed_on_the_roles_below_but_one_the_role_holds_comes_off() {
        let rs = roles();
        let helper = member(&["helper"], false);
        assert!(unheld(Some(&helper), &rs[4], crate::roles::PERM_MANAGE_CHANNELS, &rs), "helper lacks it");
        assert!(!unheld(Some(&helper), &rs[4], crate::roles::PERM_MANAGE_ROLES, &rs), "helper holds it");
        assert!(!unheld(Some(&helper), &rs[4], 1 << 4, &rs), "vip holds it: it comes off");
        assert!(!unheld(Some(&member(&["owner"], true)), &rs[4], crate::roles::PERM_MANAGE_CHANNELS, &rs), "the owner gives any");
    }

    #[test]
    fn a_role_manager_edits_only_roles_below_their_own_and_the_default() {
        let rs = roles();
        let helper = member(&["helper"], false);
        assert!(can_manage_role(Some(&helper), &rs[4], &rs), "vip is below");
        assert!(can_manage_role(Some(&helper), &rs[5], &rs), "the default role");
        assert!(!can_manage_role(Some(&helper), &rs[3], &rs), "its own rank");
        assert!(!can_manage_role(Some(&helper), &rs[2], &rs), "mod is above");
    }

    #[test]
    fn without_manage_roles_nothing_is_editable() {
        let rs = roles();
        let vip = member(&["vip"], false);
        assert!(rs.iter().all(|r| !can_manage_role(Some(&vip), r, &rs)));
        assert!(!can_manage_role(None, &rs[4], &rs));
    }

    #[test]
    fn the_groups_hold_every_server_right_once() {
        let mut all = 0u32;
        for (_, _, items) in &PERM_GROUPS {
            for item in *items {
                assert_eq!(all & item.bit, 0);
                all |= item.bit;
            }
        }
        assert_eq!(all, ((1 << 12) - 1) | (1 << 13), "PERM_ALL");
    }

    #[test]
    fn role_member_rows_sorts_holders_first_filters_and_enforces_hierarchy() {
        let rs = roles();
        let r_owner = &rs[0];
        let r_admin = &rs[1];
        let r_mod = &rs[2];
        let owner: Member = serde_json::from_value(json!({"id": "o", "name": "Ayk", "admin": true, "roleIds": ["owner"]})).unwrap();
        let adm1: Member = serde_json::from_value(json!({"id": "a1", "name": "Heri", "roleIds": ["admin"]})).unwrap();
        let adm2: Member = serde_json::from_value(json!({"id": "a2", "name": "Ludus", "roleIds": ["admin"]})).unwrap();
        let mod_u: Member = serde_json::from_value(json!({"id": "m1", "name": "Castella", "handle": "caste", "roleIds": ["mod"]})).unwrap();
        let user: Member = serde_json::from_value(json!({"id": "u1", "name": "Liam"})).unwrap();
        let bot: Member = serde_json::from_value(json!({"id": "b1", "name": "ModBot", "bot": true})).unwrap();
        let banned: Member = serde_json::from_value(json!({"id": "x1", "name": "Bad", "banned": true})).unwrap();
        let left: Member = serde_json::from_value(json!({"id": "l1", "name": "Gone", "left": true})).unwrap();
        let all = vec![&owner, &adm1, &adm2, &mod_u, &user, &bot, &banned, &left];

        // Owner editing Admin: holders first (Heri, Ludus), then alphabetical; bots/banned/left excluded; all toggleable.
        let (rows, total) = role_member_rows(Some(&owner), r_admin, &all, &rs, true, "");
        assert_eq!(total, 5);
        assert_eq!(
            rows.iter().map(|r| (r.member.name.as_str(), r.has, r.can_toggle)).collect::<Vec<_>>(),
            vec![
                ("Heri", true, true),
                ("Ludus", true, true),
                ("Ayk", false, true),
                ("Castella", false, true),
                ("Liam", false, true),
            ]
        );

        // Search matches both display name and @handle.
        let (found, _) = role_member_rows(Some(&owner), r_admin, &all, &rs, true, "caste");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].member.id, "m1");

        // Admin editing Modérateur: can toggle Castella/Liam/self, NEVER Owner (Ayk) or peer Admin (Ludus).
        let (adm_rows, _) = role_member_rows(Some(&adm1), r_mod, &all, &rs, true, "");
        let can_map: HashMap<&str, bool> = adm_rows.iter().map(|r| (r.member.name.as_str(), r.can_toggle)).collect();
        assert_eq!(can_map["Castella"], true);
        assert_eq!(can_map["Liam"], true);
        assert_eq!(can_map["Ayk"], false);
        assert_eq!(can_map["Ludus"], false);

        // Read-only role (Owner or unauthorized viewer): shows only current holders, zero toggles.
        let (ro_rows, _) = role_member_rows(Some(&mod_u), r_owner, &all, &rs, false, "ignored");
        assert_eq!(ro_rows.len(), 1);
        assert_eq!(ro_rows[0].member.name, "Ayk");
        assert!(!ro_rows[0].can_toggle);

        // Guests without a signed-in account sort below verified accounts, match account_handle, and cannot be granted roles.
        let verified_jarvis: Member = serde_json::from_value(json!({"id": "j1", "name": "Jarvis", "accountHandle": "Jarvis", "player": true})).unwrap();
        let guest_jarvis: Member = serde_json::from_value(json!({"id": "g1", "name": "Jarvis", "player": false})).unwrap();
        let mixed = vec![&owner, &guest_jarvis, &verified_jarvis];
        let (j_rows, _) = role_member_rows(Some(&owner), r_mod, &mixed, &rs, true, "jarvis");
        assert_eq!(j_rows.len(), 2);
        assert_eq!(j_rows[0].member.id, "j1");
        assert!(j_rows[0].can_toggle);
        assert_eq!(j_rows[1].member.id, "g1");
        assert!(!j_rows[1].can_toggle);
    }
}
