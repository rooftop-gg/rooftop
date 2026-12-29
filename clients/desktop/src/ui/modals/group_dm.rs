//! A private group: creating it, adding people, naming it.

use gpui::{Context, FontWeight, MouseButton, SharedString, div, prelude::*, px, rgb};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{RooftopApp, styled_text_input},
};
use crate::ui::pieces::button::{Kind, icon_button, text_button};

pub(super) fn render_group_dm_modal(
    app: &mut RooftopApp,
    mode: crate::ui::GroupModalMode,
    max_w: f32,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let is_create = matches!(mode, crate::ui::GroupModalMode::Create);
    let existing_members: std::collections::HashSet<String> = match &mode {
        crate::ui::GroupModalMode::Create => std::collections::HashSet::new(),
        crate::ui::GroupModalMode::AddMembers { group_id } => app
            .dm_groups
            .iter()
            .find(|g| g.id == *group_id)
            .map(|g| g.people.iter().map(|p| p.id.clone()).collect())
            .unwrap_or_default(),
    };
    let max_pick = if is_create {
        crate::home::GROUP_MAX.saturating_sub(1)
    } else {
        crate::home::GROUP_MAX.saturating_sub(existing_members.len().max(1))
    };
    let picked_count = app.group_modal_selected.len();
    let can_submit = if is_create {
        picked_count >= 2 && picked_count <= max_pick
    } else {
        picked_count >= 1 && picked_count <= max_pick
    };
    let filter_q = app.group_modal_filter.read(cx).as_str().trim().to_lowercase();
    let eligible_friends: Vec<_> = app
        .friends
        .iter()
        .filter(|f| {
            !f.official
                && !f.blocked
                && !existing_members.contains(&f.id)
                && (filter_q.is_empty()
                    || f.name.to_lowercase().contains(&filter_q)
                    || crate::ui::friend_shown_name(f)
                        .to_lowercase()
                        .contains(&filter_q))
        })
        .cloned()
        .collect();

    let title = if is_create {
        w.t("Nouveau groupe", "New group")
    } else {
        w.t("Ajouter des amis", "Add friends")
    };
    let subtitle = if is_create {
        format!(
            "{} ({}/{max_pick})",
            w.t("Sélectionne au moins 2 amis", "Select at least 2 friends"),
            picked_count
        )
    } else {
        format!(
            "{} ({}/{max_pick})",
            w.t("Places disponibles dans le groupe", "Available spots in group"),
            picked_count
        )
    };

    let mut list = div()
        .id("group-modal-friend-list")
        .flex_1()
        .min_h(px(160.))
        .max_h(px(300.))
        .overflow_y_scroll()
        .flex()
        .flex_col()
        .gap(px(4.));

    if eligible_friends.is_empty() {
        list = list.child(
            div()
                .py_6()
                .text_center()
                .text_xs()
                .text_color(t.c(t.t3))
                .child(w.t("Aucun ami disponible.", "No available friends.")),
        );
    } else {
        for f in eligible_friends {
            let fid = f.id.clone();
            let selected = app.group_modal_selected.contains(&fid);
            let disabled = !selected && picked_count >= max_pick;
            let shown = crate::ui::friend_shown_name(&f).to_string();
            let av = app.resolve_avatar(f.avatar.as_deref(), true, &shown);
            list = list.child(
                div()
                    .id(SharedString::from(format!("gmodal-f-{fid}")))
                    .px_2()
                    .py(px(6.))
                    .rounded(px(8.))
                    .bg(if selected {
                        t.ca(t.accent, 0x22)
                    } else {
                        t.c(t.s1)
                    })
                    .border_1()
                    .border_color(if selected {
                        t.ca(t.accent, 0x77)
                    } else {
                        t.hairline()
                    })
                    .when(!disabled, |el| {
                        el.cursor_pointer()
                            .hover(|s| s.bg(if selected { t.ca(t.accent, 0x2E) } else { t.c(t.s2) }))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.toggle_group_modal_friend(fid.clone(), cx);
                            }))
                    })
                    .when(disabled, |el| el.opacity(0.45))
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
                            .child(crate::ui::chrome::render_avatar(
                                av,
                                28.,
                                app.presence_for_friend(&f).status,
                                false,
                                false,
                                t.c(t.s1),
                                t,
                            ))
                            .child(
                                div()
                                    .text_sm()
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(t.c(t.t1))
                                    .truncate()
                                    .child(shown),
                            ),
                    )
                    .child(
                        div()
                            .w(px(18.))
                            .h(px(18.))
                            .rounded(px(5.))
                            .border_1()
                            .border_color(if selected { t.c(t.accent) } else { t.hairline_strong() })
                            .bg(if selected { t.c(t.accent) } else { t.c(t.s0) })
                            .flex()
                            .items_center()
                            .justify_center()
                            .when(selected, |el| el.child(icon("check", 12., rgb(0xFFFFFF)))),
                    ),
            );
        }
    }

    div()
        .w(px(420.0f32.min(max_w)))
        .p_4()
        .rounded(px(14.))
        .bg(t.c(t.s1))
        .border_1()
        .border_color(t.hairline_strong())
        .shadow_lg()
        .flex()
        .flex_col()
        .gap_3()
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(2.))
                        .child(
                            div()
                                .text_base()
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .child(title),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(t.c(t.t3))
                                .child(subtitle),
                        ),
                )
                .child(
                    icon_button("group-modal-close", 28., icon("x", 15., t.c(t.t2)), t.c(t.s2))
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Fermer", "Close"))
                        .rounded(px(8.))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.close_group_modal(cx);
                        })),
                ),
        )
        .when(is_create, |el| {
            el.child(
                styled_text_input(
                    "group-modal-name-input",
                    app.group_modal_name.downgrade(),
                    w.t("Nom du groupe (optionnel)", "Group name (optional)"),
                    t.c(t.input_well),
                    t.hairline(),
                    t.c(t.t1),
                    t.c(t.t3),
                )
                .w_full()
                .h(px(34.))
                .px_3()
                .py(px(7.))
                .rounded(px(9.))
                .text_sm(),
            )
        })
        .child(
            styled_text_input(
                "group-modal-filter-input",
                app.group_modal_filter.downgrade(),
                w.t("Filtrer tes amis…", "Filter friends…"),
                t.c(t.input_well),
                t.hairline(),
                t.c(t.t1),
                t.c(t.t3),
            )
            .w_full()
            .h(px(32.))
            .px_3()
            .py(px(6.))
            .rounded(px(9.))
            .text_xs(),
        )
        .child(list)
        .child(
            div()
                .flex()
                .items_center()
                .justify_end()
                .gap_2()
                .child(
                    text_button("group-modal-cancel", Kind::Soft, w.t("Annuler", "Cancel"), t)
                        .h(px(32.))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.close_group_modal(cx);
                        })),
                )
                .child(
                    div()
                        .id("group-modal-submit")
                        .aria_disabled(!can_submit)
                        .role(gpui::Role::Button)
                        .aria_label(if is_create {
                        w.t("Créer le groupe", "Create group")
                    } else {
                        w.t("Ajouter", "Add")
                    })
                        .h(px(32.))
                        .px_3()
                        .rounded(px(8.))
                        .bg(if can_submit { t.btn_pri_bg() } else { t.c(t.s3).into() })
                        .when(can_submit, |el| {
                            el.hover(|s| s.bg(t.btn_pri_hover_bg()))
                                .cursor_pointer()
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.submit_group_modal(cx);
                                }))
                        })
                        .when(!can_submit, |el| el.opacity(0.5))
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xFFFFFF))
                        .child(if is_create {
                            w.t("Créer le groupe", "Create group")
                        } else {
                            w.t("Ajouter", "Add")
                        }),
                ),
        )
}
