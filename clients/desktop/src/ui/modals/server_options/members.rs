//! « Membres »: everyone on the server, and on a line what one may change there: their name here, their phrase,
//! their roles, and the server itself, handed over.

use gpui::{Context, Div, FontWeight, ObjectFit, SharedString, Stateful, div, img, prelude::*, px};

use super::{count_pill, heading, line, soft};
use crate::{
    assets::icon,
    i18n::Words,
    protocol::Member,
    theme::ThemeTokens,
    ui::{RooftopApp, styled_text_input},
};

/// More lines than this at once say nothing: the search finds the others.
const SHOWN: usize = 80;

/// Everyone still there that the search leaves, the highest first, then by name.
pub(crate) fn listed<'a>(members: &'a [Member], roles: &[crate::protocol::Role], query: &str) -> Vec<&'a Member> {
    let q = query.trim().to_lowercase();
    let rank = |m: &Member| {
        if m.admin {
            return i64::MAX;
        }
        m.role_ids
            .iter()
            .flatten()
            .filter_map(|id| roles.iter().find(|r| &r.id == id))
            .map(|r| r.position as i64)
            .max()
            .unwrap_or(0)
    };
    let mut out: Vec<&Member> = members
        .iter()
        .filter(|m| m.left != Some(true) && m.banned != Some(true))
        .filter(|m| q.is_empty() || m.name.to_lowercase().contains(&q) || m.handle.as_deref().is_some_and(|h| h.to_lowercase().contains(&q)))
        .collect();
    out.sort_by_cached_key(|m| (std::cmp::Reverse(rank(m)), m.name.to_lowercase()));
    out
}

pub(super) fn members(card: Stateful<Div>, app: &RooftopApp, everyone: &[Member], w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Stateful<Div> {
    let query = app.server_member_search_input.read(cx).as_str().to_string();
    let total = everyone.iter().filter(|m| m.left != Some(true) && m.banned != Some(true)).count();
    let mut found = listed(everyone, &app.roles, &query);
    // Whoever is opened stays drawn, wherever the sort and the limit would put them.
    if let Some(at) = app.server_opt_member.as_deref().and_then(|id| found.iter().position(|m| m.id == id)).filter(|at| *at >= SHOWN) {
        let one = found.remove(at);
        found.insert(0, one);
    }
    let more = found.len() > SHOWN;
    let mut card = card
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(heading(w.t("Membres du serveur", "Server members"), t))
                .child(count_pill(total, t)),
        )
        .child(
            styled_text_input(
                "so-member-search",
                app.server_member_search_input.downgrade(),
                w.t("Rechercher un membre…", "Search members…"),
                t.c(t.input_well),
                t.hairline_strong(),
                t.c(t.t1),
                t.c(t.t3),
            )
            .w_full()
            .rounded(px(8.)),
        );
    if found.is_empty() {
        return card.child(line(w.t("Aucun membre trouvé.", "No matching members.").into(), t));
    }
    let mut list = div().flex().flex_col().gap(px(2.));
    for m in found.into_iter().take(SHOWN) {
        list = list.child(row(app, m, w, t, cx));
    }
    card = card.child(list);
    if more {
        card = card.child(line(w.t("Cherche un pseudo pour voir les autres membres.", "Search for a name to see the other members.").into(), t));
    }
    card
}

fn row(app: &RooftopApp, m: &Member, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let can_edit = app.can_admin_edit_member(m);
    let me = app.my_member().cloned();
    let can_roles = m.bot != Some(true)
        && app.place_caps().manage_roles
        && app.roles.iter().any(|r| crate::roles::can_assign_role_to(me.as_ref(), m, r, &app.roles));
    let can_give = app.can_transfer_owner_to(&m.id);
    let any = can_edit || can_roles || can_give;
    let open = any && app.server_opt_member.as_deref() == Some(m.id.as_str());
    let badge = if m.admin {
        Some((w.t("Propriétaire", "Owner").to_string(), t.c(t.rank_op)))
    } else {
        super::roles::ranked(&app.roles)
            .iter()
            .find(|r| r.is_default != Some(true) && super::roles::holds(r, m))
            .map(|r| (crate::roles::role_display_name(r, w).to_string(), t.c(crate::roles::parse_hex_rgb(&r.color).unwrap_or(crate::roles::WOW_UNCOMMON))))
    };
    let id = m.id.clone();
    let head = div()
        .id(SharedString::from(format!("so-member-{}", m.id)))
        .aria_label(m.name.clone())
        .min_h(px(40.))
        .px(px(8.))
        .rounded(px(10.))
        .flex()
        .items_center()
        .gap(px(10.))
        .child(
            div()
                .flex_none()
                .w(px(28.))
                .h(px(28.))
                .rounded_full()
                .overflow_hidden()
                .bg(t.c(t.s3))
                .flex()
                .items_center()
                .justify_center()
                .text_xs()
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(t.t1))
                .map(|el| match app.resolve_avatar(m.avatar.as_deref(), false, &m.name) {
                    Some(im) => el.child(img(im).size_full().rounded_full().object_fit(ObjectFit::Cover)),
                    None => el.child(m.name.chars().take(1).collect::<String>().to_uppercase()),
                }),
        )
        .child(
            div()
                .flex_1()
                .min_w_0()
                .truncate()
                .text_size(crate::theme::fsz(13.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(t.c(t.t1))
                .child(m.name.clone()),
        )
        .when_some(badge, |el, (word, col)| el.child(div().flex_none().text_size(crate::theme::fsz(11.5)).text_color(col).child(word)))
        .when(any, |el| {
            el.role(gpui::Role::Button)
                .aria_expanded(open)
                .cursor_pointer()
                .hover(|s| s.bg(t.c(t.s3)))
                .child(icon(if open { "chevron-up" } else { "chevron-down" }, 14., t.c(t.t3)))
                .on_click(cx.listener(move |this, _, _, cx| {
                    if this.server_opt_member.as_deref() == Some(id.as_str()) {
                        this.server_opt_member = None;
                        cx.notify();
                    } else {
                        this.show_member(&id, cx);
                    }
                }))
        });
    div()
        .rounded(px(10.))
        .when(open, |el| el.bg(t.c(t.s1)))
        .child(head)
        .when(open, |el| el.child(editor(app, m, can_edit, can_roles, can_give, w, t, cx)))
}

#[allow(clippy::too_many_arguments)]
fn editor(app: &RooftopApp, m: &Member, can_edit: bool, can_roles: bool, can_give: bool, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let can_rename = app.can_rename_member(m);
    let can_set_mood = app.can_set_member_mood(m);
    let can_clear_mood = app.can_clear_member_mood(m);
    let raw_name = app.edit_member_name_input.read(cx).as_str().to_string();
    let raw_mood = app.edit_member_mood_input.read(cx).as_str().to_string();
    let clean_name: String = raw_name
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(32)
        .collect();
    let clean_mood: String = raw_mood
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(80)
        .collect();
    let name_len = raw_name.trim().chars().count();
    let mood_len = raw_mood.trim().chars().count();
    let cur_mood = app.member_mood(m).unwrap_or_default();
    let name_changed = can_rename && !clean_name.is_empty() && clean_name != m.name;
    let mood_changed = if can_set_mood {
        clean_mood != cur_mood
    } else if can_clear_mood {
        !cur_mood.is_empty() && clean_mood.is_empty()
    } else {
        false
    };
    let has_changes = (!can_rename || !clean_name.is_empty()) && (name_changed || mood_changed);
    let mid_save = m.id.clone();

    let name_counter_col = if name_len == 0 || name_len > 32 {
        t.c(t.red_hi)
    } else if name_len >= 26 {
        t.c(t.amber)
    } else {
        t.c(t.t3)
    };
    let mood_counter_col = if mood_len > 80 {
        t.c(t.red_hi)
    } else if mood_len >= 68 {
        t.c(t.amber)
    } else {
        t.c(t.t3)
    };

    let armed = can_give && app.server_opt_transfer_armed;
    let (name_roles, id_give) = (m.name.clone(), m.id.clone());

    div()
        .pl(px(46.))
        .pr(px(10.))
        .pt(px(6.))
        .pb(px(12.))
        .flex()
        .flex_col()
        .gap(px(12.))
        // Name field (shown only when `can_rename_member` allows renaming this member)
        .when(can_rename, |card| {
            card.child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(11.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t2))
                                    .child(w.t("Pseudo sur le serveur", "Name on this server")),
                            )
                            .child(
                                div()
                                    .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                                    .text_size(crate::theme::fsz(10.5))
                                    .text_color(name_counter_col)
                                    .child(format!("{name_len}/32")),
                            ),
                    )
                    .child(
                        styled_text_input(
                            "em-name-in",
                            app.edit_member_name_input.downgrade(),
                            w.t("Pseudo du membre", "Member name"),
                            t.c(t.input_well),
                            t.hairline_strong(),
                            t.c(t.t1),
                            t.c(t.t3),
                        )
                        .w_full()
                        .rounded(px(8.)),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(11.))
                            .text_color(t.c(t.t3))
                            .child(w.t(
                                "Nom affiché dans les salons vocaux et le chat. Conservé à la reconnexion.",
                                "Display name shown in voice rooms and chat. Kept on reconnect.",
                            )),
                    ),
            )
        })
        // Phrase (mood) field: editable on private servers, clear-only on open Hub
        .when(can_set_mood, |card| {
            card.child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(11.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t2))
                                    .child(w.t("Phrase perso", "Personal phrase")),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap_2()
                                    .when(!raw_mood.is_empty(), |row| {
                                        row.child(
                                            div()
                                                .id("em-clear-mood")
                                                .px(px(7.))
                                                .py(px(2.))
                                                .rounded(px(6.))
                                                .bg(t.c(t.s2))
                                                .hover(|s| s.bg(t.c(t.s3)))
                                                .text_size(crate::theme::fsz(10.5))
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(t.c(t.t2))
                                                .cursor_pointer()
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.edit_member_mood_input
                                                        .update(cx, |s, cx| s.emplace("", cx));
                                                    cx.notify();
                                                }))
                                                .child(w.t("Effacer", "Clear")),
                                        )
                                    })
                                    .child(
                                        div()
                                            .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                                            .text_size(crate::theme::fsz(10.5))
                                            .text_color(mood_counter_col)
                                            .child(format!("{mood_len}/80")),
                                    ),
                            ),
                    )
                    .child(
                        styled_text_input(
                            "em-mood-in",
                            app.edit_member_mood_input.downgrade(),
                            w.t(
                                "Phrase perso (vide pour effacer)...",
                                "Personal phrase (leave empty to clear)...",
                            ),
                            t.c(t.input_well),
                            t.hairline_strong(),
                            t.c(t.t1),
                            t.c(t.t3),
                        )
                        .w_full()
                        .rounded(px(8.)),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(11.))
                            .text_color(t.c(t.t3))
                            .child(w.t(
                                "Visible sous son nom dans les salons et dans la liste d'amis.",
                                "Shown under their name in rooms and in the friends list.",
                            )),
                    ),
            )
        })
        .when(!can_set_mood && can_clear_mood && !cur_mood.is_empty(), |card| {
            let cleared = raw_mood.trim().is_empty();
            card.child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(11.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t2))
                                    .child(w.t("Phrase perso", "Personal phrase")),
                            )
                            .when(!cleared, |row| {
                                row.child(
                                    div()
                                        .id("em-clear-mood")
                                        .px(px(8.))
                                        .py(px(3.))
                                        .rounded(px(6.))
                                        .bg(t.ca(t.red, 0x1E))
                                        .hover(|s| s.bg(t.ca(t.red, 0x30)))
                                        .text_size(crate::theme::fsz(10.5))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.red_hi))
                                        .cursor_pointer()
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.edit_member_mood_input
                                                .update(cx, |s, cx| s.emplace("", cx));
                                            cx.notify();
                                        }))
                                        .child(w.t("Effacer la phrase", "Clear phrase")),
                                )
                            }),
                    )
                    .child(
                        div()
                            .px_3()
                            .py(px(8.))
                            .rounded(px(8.))
                            .bg(t.c(t.s2))
                            .border_1()
                            .border_color(t.hairline())
                            .text_xs()
                            .text_color(if cleared { t.c(t.t3) } else { t.c(t.t2) })
                            .child(if cleared {
                                w.t("Phrase effacée (clique sur Enregistrer).", "Phrase cleared (click Save).").to_string()
                            } else {
                                cur_mood.clone()
                            }),
                    ),
            )
        })
        .child(
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap_2()
                .when(can_edit, |el| {
                    el.child(
                        div()
                            .id("em-save")
                            .aria_disabled(!has_changes)
                            .role(gpui::Role::Button)
                            .aria_label(w.t("Enregistrer", "Save"))
                            .px_4()
                            .py(px(7.))
                            .rounded(px(8.))
                            .bg(t.c(t.accent))
                            .text_xs()
                            .font_weight(FontWeight::BOLD)
                            .text_color(gpui::white())
                            .when(!has_changes, |el| el.opacity(0.45).cursor_default())
                            .when(has_changes, |el| el.cursor_pointer().hover(|s| s.opacity(0.92)))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if has_changes {
                                    this.submit_edit_member(&mid_save, cx);
                                }
                            }))
                            .child(w.t("Enregistrer", "Save")),
                    )
                })
                .when(can_roles, |el| {
                    el.child(
                        soft("so-member-roles".into(), w.t("Rôles", "Roles").into(), false, t)
                            .on_click(cx.listener(move |this, _, _, cx| this.show_roles_of(&name_roles, cx))),
                    )
                })
                .when(can_give, |el| {
                    let label = if armed { w.t("Confirmer le transfert", "Confirm transfer") } else { w.t("Transférer la propriété", "Transfer ownership") };
                    el.child(soft("so-member-transfer".into(), label.into(), true, t).on_click(cx.listener(move |this, _, _, cx| {
                        if this.server_opt_transfer_armed {
                            this.confirm_transfer_owner(&id_give, cx);
                        } else {
                            this.server_opt_transfer_armed = true;
                            cx.notify();
                        }
                    })))
                }),
        )
        .when(armed, |el| {
            let who = &m.name;
            let server = app.server_info.as_ref().map(|i| i.name.as_str()).filter(|s| !s.trim().is_empty()).unwrap_or(w.t("ce serveur", "this server"));
            el.child(line(transfer_text(app.store.lang, who, server), t))
        })
}

fn transfer_text(lang: crate::i18n::Lang, who: &str, server: &str) -> String {
    if matches!(lang, crate::i18n::Lang::Fr) {
        format!("{who} deviendra propriétaire de « {server} ». Tu passeras Admin et seul {who} pourra te rendre la propriété.")
    } else {
        format!("{who} will become the owner of \"{server}\". You will become Admin and only {who} can transfer ownership back.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_puts_the_highest_first_and_leaves_out_who_is_gone() {
        let person = |id: &str, name: &str| serde_json::from_value::<Member>(serde_json::json!({ "id": id, "name": name })).unwrap();
        let mut all = vec![person("a", "Zoé"), person("b", "ana"), person("c", "Marc"), person("d", "Parti"), person("e", "Banni")];
        all[0].admin = true;
        all[3].left = Some(true);
        all[4].banned = Some(true);
        let names = |q: &str| listed(&all, &[], q).into_iter().map(|m| m.name.clone()).collect::<Vec<_>>();
        assert_eq!(names(""), vec!["Zoé", "ana", "Marc"]);
        assert_eq!(names(" AN "), vec!["ana"]);
    }
}
