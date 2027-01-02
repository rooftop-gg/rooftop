//! The loot page around the stage: crates and badges one has.
use super::*;
use crate::ui::pieces::moving::moving_img;

use gpui::{RenderImage, Rgba};
use std::sync::Arc;

pub fn render_loot(
    app: &RooftopApp,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let w = Words::new(app.store.lang);
    let inv = &app.inventory;
    let owned_count = inv.badges.len();

    let show_o4b = inv.badges.iter().any(|b| b.id == O4B_BADGE)
        || inv.crates.iter().any(|c| c.reward_id == O4B_BADGE && c.opened_at.is_none());
    let show_wolf = inv.badges.iter().any(|b| b.id == WEREWOLF_BADGE)
        || inv.crates.iter().any(|c| c.reward_id == WEREWOLF_BADGE && c.opened_at.is_none());
    let total_shown = 1 + usize::from(show_o4b) + usize::from(show_wolf);

    // Until the badge is earned: how long one has talked, or that the edition is over.
    let early_hint = if chrono::Utc::now().timestamp_millis().max(0) as u64 >= EARLY_26_CUTOFF_MS {
        w.t("Édition 2026 clôturée", "2026 edition closed").to_string()
    } else {
        let pct = ((inv.early26_voice_ms as f32 / EARLY_26_VOICE_MS as f32) * 100.0)
            .clamp(0.0, 100.0)
            .round() as u32;
        format!("{} / 10:00 · {pct}%", fmt_voice_progress(inv.early26_voice_ms))
    };
    let early_card = badge_card(
        app,
        BadgeCard {
            id: EARLY_26_BADGE,
            name: "Early Adopter '26",
            edition: "COLLECTOR · 2026",
            edition_ink: rgb(0xF5C451),
            owned_rim: t.ca(t.accent, 0x55),
            picture_rim: t.hairline(),
            picture: early26_spin_image().or_else(early26_front_image),
            hint: early_hint,
        },
        t,
        w,
        cx,
    );
    let o4b_card = show_o4b.then(|| {
        badge_card(
            app,
            BadgeCard {
                id: O4B_BADGE,
                name: "Out 4 Blood",
                edition: "COLLECTOR · O4B",
                edition_ink: rgb(0xF87171),
                owned_rim: rgba(0xDC3E4466),
                picture_rim: rgba(0xDC3E4455),
                picture: o4b_badge_spin_image().or_else(o4b_badge_front_image),
                hint: w.t("Badge collector archivé", "Archived collector badge").to_string(),
            },
            t,
            w,
            cx,
        )
    });
    let wolf_card = show_wolf.then(|| {
        badge_card(
            app,
            BadgeCard {
                id: WEREWOLF_BADGE,
                name: "Werewolf",
                edition: "COLLECTOR · WEREWOLF",
                edition_ink: rgb(0xC7D2FE),
                owned_rim: rgba(0x8A96FF66),
                picture_rim: rgba(0x9AAAE855),
                picture: werewolf_badge_spin_image().or_else(werewolf_badge_front_image),
                hint: w.t("Badge collector archivé", "Archived collector badge").to_string(),
            },
            t,
            w,
            cx,
        )
    });

    let mystery_card = |title: &'static str, desc: &'static str| {
        div()
            .flex_1()
            .min_w(px(280.))
            .max_w(px(460.))
            .p(px(16.))
            .rounded(px(14.))
            .bg(t.c(t.s2))
            .opacity(0.72)
            .border_1()
            .border_color(t.hairline())
            .flex()
            .flex_col()
            .justify_between()
            .gap(px(12.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(14.))
                    .child(
                        div()
                            .w(px(64.))
                            .h(px(64.))
                            .rounded(px(14.))
                            .bg(t.c(t.s1))
                            .border_1()
                            .border_color(t.hairline())
                            .flex()
                            .items_center()
                            .justify_center()
                            .flex_shrink_0()
                            .child(icon("lock", 20., t.c(t.t3))),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .gap(px(4.))
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(10.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t3))
                                    .child(w.t("BIENTÔT", "SOON")),
                            )
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(14.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t2))
                                    .child(title),
                            )
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(12.))
                                    .text_color(t.c(t.t3))
                                    .child(desc),
                            ),
                    ),
            )
    };

    let collection = div()
        .flex()
        .flex_col()
        .gap(px(14.))
        .child(
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .justify_between()
                .gap(px(8.))
                .child(
                    div()
                        .text_size(crate::theme::fsz(16.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(w.t("Badges à collectionner", "Collectible badges")),
                )
                .child(
                    div()
                        .px(px(9.))
                        .py(px(3.))
                        .rounded_full()
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.hairline())
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t2))
                        .child(format!("{owned_count} / {total_shown}")),
                ),
        )
        .child(
            div()
                .flex()
                .flex_wrap()
                .gap(px(14.))
                .child(early_card)
                .when_some(o4b_card, |el, c| el.child(c))
                .when_some(wolf_card, |el, c| el.child(c))
                .child(mystery_card(
                    w.t("Prochain drop", "Next drop"),
                    w.t(
                        "De nouveaux badges à collectionner arrivent dans de futurs coffres Rooftop.",
                        "New collectible badges are coming in future Rooftop lootboxes.",
                    ),
                ))
                .child(mystery_card(
                    w.t("Édition future", "Future edition"),
                    w.t(
                        "Déblocable en passant du temps sur Rooftop lors des prochains événements.",
                        "Unlockable by hanging out on Rooftop during upcoming community events.",
                    ),
                )),
        );

    let scroller = div()
        .id("loot-scroll")
        .track_scroll(&app.loot_scroll)
        .size_full()
        .overflow_y_scroll()
        .bg(t.shell_chat_bg())
        .child(
            div()
                .w_full()
                .max_w(px(1000.))
                .mx_auto()
                .px(px(28.))
                .py(px(26.))
                .pb(px(96.))
                .flex()
                .flex_col()
                .gap(px(24.))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(4.))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(24.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .child(w.t("Inventaire & Loots", "Loot & Inventory")),
                        )
                        .child(
                            div()
                                .text_size(crate::theme::fsz(13.))
                                .text_color(t.c(t.t2))
                                .child(w.t(
                                    "Ouvre tes coffres Rooftop et équipe tes badges collector sur ton profil.",
                                    "Crack open your Rooftop lootboxes and equip your collectible badges on your profile.",
                                )),
                        ),
                )
                .child(render_hero(app, t, w, cx))
                .child(collection),
        );

    div()
        .relative()
        .flex_1()
        .min_w_0()
        .min_h_0()
        .size_full()
        .child(scroller)
        .child(crate::ui::scrollbar::overlay_scrollbar_always(
            "loot-page",
            app.loot_scroll.clone(),
            t,
            app,
            cx.entity().downgrade(),
        ))
        .into_any_element()
}

/// One collectible badge of the loot page: what its card says, whoever has it or not.
struct BadgeCard {
    /// The badge's id, also the end of its buttons' ids.
    id: &'static str,
    name: &'static str,
    edition: &'static str,
    edition_ink: Rgba,
    owned_rim: Rgba,
    picture_rim: Rgba,
    picture: Option<Arc<RenderImage>>,
    /// How to earn it, said until its crate is there.
    hint: String,
}

/// A badge's card: its picture and state, then to equip it, to open its crate, or how to earn it.
fn badge_card(
    app: &RooftopApp,
    card: BadgeCard,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let id = card.id;
    let owned = app.inventory.badges.iter().find(|b| b.id == id);
    let pending = app
        .inventory
        .crates
        .iter()
        .find(|c| c.reward_id == id && c.opened_at.is_none())
        .cloned();

    let (status_text, status_color, status_bg) = match owned {
        Some(b) if b.equipped => (w.t("Équipé", "Equipped"), t.c(t.green), t.ca(t.green, 0x22)),
        Some(_) => (w.t("Masqué", "Hidden"), t.c(t.t3), t.c(t.s3)),
        None if pending.is_some() => (w.t("Dans ton coffre", "In your crate"), rgb(0xF5C451), rgba(0xF5C45124)),
        None => (w.t("Bientôt disponible", "Coming soon"), t.c(t.t3), t.c(t.s3)),
    };
    let rim = if owned.is_some() {
        card.owned_rim
    } else if pending.is_some() {
        rgba(0xF5C45166)
    } else {
        t.hairline()
    };

    let mut foot = div()
        .pt(px(10.))
        .border_t_1()
        .border_color(t.hairline())
        .flex()
        .flex_wrap()
        .items_center()
        .justify_between()
        .gap(px(10.));
    if let Some(b) = owned {
        let equipped = b.equipped;
        let date_label = fmt_date(b.earned_at, app.store.lang)
            .map(|d| {
                if app.store.lang == Lang::Fr {
                    format!("Débloqué le {d}")
                } else {
                    format!("Unlocked {d}")
                }
            })
            .unwrap_or_default();
        foot = foot
            .child(div().text_size(crate::theme::fsz(11.5)).text_color(t.c(t.t3)).child(date_label))
            .child(
                card_button(format!("loot-toggle-{id}"))
                    .bg(if equipped { t.btn_soft_bg() } else { t.btn_pri_bg() })
                    .border_1()
                    .border_color(if equipped { t.hairline_strong() } else { t.c(t.accent) })
                    .hover(|s| {
                        if equipped {
                            s.bg(t.c(t.s3))
                        } else {
                            s.bg(t.btn_pri_hover_bg())
                        }
                    })
                    .text_color(if equipped { t.c(t.t1) } else { rgb(0xFFFFFF) })
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.toggle_badge_equipped(id, !equipped, cx);
                    }))
                    .child(if equipped {
                        w.t("Masquer du profil", "Hide on profile")
                    } else {
                        w.t("Équiper sur mon profil", "Equip on profile")
                    }),
            );
    } else if let Some(crate_item) = pending {
        foot = foot
            .child(
                div()
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(rgb(0xF5C451))
                    .child(w.t("Coffre gagné !", "Crate earned!")),
            )
            .child(
                card_button(format!("loot-card-open-{id}"))
                    .bg(t.btn_pri_bg())
                    .hover(|s| s.bg(t.btn_pri_hover_bg()))
                    .text_color(rgb(0xFFFFFF))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.start_open_loot_crate(crate_item.clone(), cx);
                    }))
                    .child(w.t("Ouvrir le coffre", "Open lootbox")),
            );
    } else {
        foot = foot.child(
            div()
                .text_size(crate::theme::fsz(11.5))
                .text_color(t.c(t.t3))
                .child(card.hint),
        );
    }

    div()
        .flex_1()
        .min_w(px(280.))
        .max_w(px(460.))
        .p(px(16.))
        .rounded(px(14.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(rim)
        .flex()
        .flex_col()
        .gap(px(12.))
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(14.))
                .child(
                    div()
                        .w(px(64.))
                        .h(px(64.))
                        .rounded(px(14.))
                        .bg(t.c(t.s1))
                        .border_1()
                        .border_color(card.picture_rim)
                        .flex()
                        .items_center()
                        .justify_center()
                        .flex_shrink_0()
                        .when_some(card.picture, |el, im| {
                            el.child(
                                moving_img(SharedString::from(format!("loot-collection-{id}")), im)
                                    .w(px(48.))
                                    .h(px(48.)),
                            )
                        }),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(4.))
                        .child(
                            div()
                                .flex()
                                .flex_wrap()
                                .items_center()
                                .justify_between()
                                .gap(px(6.))
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(10.5))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(card.edition_ink)
                                        .child(card.edition),
                                )
                                .child(
                                    div()
                                        .px(px(7.))
                                        .py(px(2.))
                                        .rounded_full()
                                        .bg(status_bg)
                                        .text_size(crate::theme::fsz(10.5))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(status_color)
                                        .child(status_text),
                                ),
                        )
                        .child(
                            div()
                                .text_size(crate::theme::fsz(15.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .child(card.name),
                        )
                        .child(
                            div()
                                .text_size(crate::theme::fsz(12.))
                                .text_color(t.c(t.t2))
                                .child(badge_description(id, w)),
                        ),
                ),
        )
        .child(foot)
}

/// The shape of a button at the foot of a badge's card; its colours, action and words come from the caller.
fn card_button(id: String) -> gpui::Stateful<gpui::Div> {
    div()
        .id(SharedString::from(id))
        .role(gpui::Role::Button)
        .min_h(px(30.))
        .px(px(12.))
        .py(px(6.))
        .rounded(px(8.))
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .text_size(crate::theme::fsz(12.))
        .font_weight(FontWeight::SEMIBOLD)
}
