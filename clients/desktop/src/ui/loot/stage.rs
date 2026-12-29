//! The crate stage: the next crate to open, shaking, cracking, what it reveals.
use super::*;
use crate::ui::pieces::button::{Kind, text_button};

pub(super) fn render_hero(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let inv = &app.inventory;
    let unopened: Vec<LootCrate> = inv
        .crates
        .iter()
        .filter(|c| c.opened_at.is_none())
        .cloned()
        .collect();
    let early_owned = inv.badges.iter().any(|b| b.id == EARLY_26_BADGE);
    let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;

    // 1. Opening sequence (Shaking -> Cracked)
    if matches!(app.loot_phase, LootPhase::Shaking | LootPhase::Cracked)
        && let Some(crate_item) = app.loot_revealed_crate.as_ref()
    {
        let art = if app.loot_phase == LootPhase::Cracked {
            lootbox_cracked_image().or_else(lootbox_closed_image)
        } else {
            lootbox_closed_image()
        };
        let status_label = if app.loot_phase == LootPhase::Cracked {
            w.t("Le coffre s'ouvre…", "Cracking open…")
        } else {
            w.t("Ouverture en cours…", "Opening crate…")
        };
        return div()
            .p(px(22.))
            .rounded(px(18.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(rgba(0xF5C45166))
            .flex()
            .flex_wrap()
            .items_center()
            .gap(px(24.))
            .child(render_loot_stage_art(art, false, true, t))
            .child(
                div()
                    .flex_1()
                    .min_w(px(240.))
                    .flex()
                    .flex_col()
                    .gap(px(10.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .text_size(crate::theme::fsz(11.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(rgb(0xF5C451))
                            .child(icon("sparkles", 13., rgb(0xF5C451)))
                            .child(status_label),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(21.))
                            .font_weight(FontWeight::BOLD)
                            .text_color(t.c(t.t1))
                            .child(crate_title(&crate_item.reward_id, w)),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(13.))
                            .text_color(t.c(t.t2))
                            .child(w.t(
                                "Déverrouillage de ta récompense collector.",
                                "Unlocking your collector reward.",
                            )),
                    ),
            )
            .into_any_element();
    }

    // 2. Celebratory revealed state
    if app.loot_phase == LootPhase::Revealed
        && let Some(crate_item) = app.loot_revealed_crate.as_ref()
    {
        let remaining = unopened.len();
        let btn_label = if remaining > 0 {
            if app.store.lang == Lang::Fr {
                format!("Ouvrir le suivant ({remaining})")
            } else {
                format!("Open next ({remaining})")
            }
        } else {
            w.t("Voir ma collection", "View collection").to_string()
        };
        let reward = crate_item.reward_id.clone();
        let worn = inv.badges.iter().find(|b| b.id == reward).is_none_or(|b| b.equipped);
        let wear_label = if worn { w.t("Masquer du profil", "Hide on profile") } else { w.t("Équiper sur mon profil", "Equip on profile") };
        return div()
            .p(px(22.))
            .rounded(px(18.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(rgba(0xF5C45177))
            .flex()
            .flex_wrap()
            .items_center()
            .gap(px(24.))
            .child(render_loot_reveal_stage(&crate_item.reward_id, t))
            .child(
                div()
                    .flex_1()
                    .min_w(px(260.))
                    .flex()
                    .flex_col()
                    .gap(px(12.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .text_size(crate::theme::fsz(11.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(rgb(0xF5C451))
                            .child(icon("sparkles", 13., rgb(0xF5C451)))
                            .child(w.t("Objet obtenu !", "Unlocked!")),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(22.))
                            .font_weight(FontWeight::BOLD)
                            .text_color(t.c(t.t1))
                            .child(badge_name(&crate_item.reward_id)),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(13.))
                            .text_color(t.c(t.t2))
                            .child(badge_worn_line(&reward, worn, w)),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_wrap()
                            .gap(px(8.))
                            .pt(px(4.))
                            .child(
                                text_button("loot-reveal-continue", Kind::Flat, btn_label, t).h(px(36.)).px_4().rounded(px(10.)).text_size(crate::theme::fsz(13.)).on_click(
                                    cx.listener(|this, _, _, cx| {
                                        this.loot_phase = LootPhase::Idle;
                                        this.loot_revealed_crate = None;
                                        cx.notify();
                                    }),
                                ),
                            )
                            .child(
                                text_button("loot-reveal-wear", Kind::Soft, wear_label, t).h(px(36.)).px_4().rounded(px(10.)).text_size(crate::theme::fsz(13.)).on_click(
                                    cx.listener(move |this, _, _, cx| this.toggle_badge_equipped(&reward, !worn, cx)),
                                ),
                            ),
                    ),
            )
            .into_any_element();
    }

    // 3. Ready-to-open unopened crate
    if let Some(next_crate) = unopened.first().cloned() {
        let count = unopened.len();
        let kicker = if count > 1 {
            if app.store.lang == Lang::Fr {
                format!("{count} coffres à ouvrir")
            } else {
                format!("{count} crates ready")
            }
        } else {
            w.t("1 coffre à ouvrir", "1 crate ready").to_string()
        };
        let click_crate = next_crate.clone();
        let btn_crate = next_crate.clone();
        return div()
            .p(px(22.))
            .rounded(px(18.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(rgba(0xF5C45155))
            .flex()
            .flex_wrap()
            .items_center()
            .gap(px(24.))
            .child(
                div()
                    .id("loot-stage-click")
                    .role(gpui::Role::Button)
                    .cursor_pointer()
                    .hover(|s| s.opacity(0.95))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.start_open_loot_crate(click_crate.clone(), cx);
                    }))
                    .child(render_loot_stage_art(lootbox_closed_image(), false, true, t)),
            )
            .child(
                div()
                    .flex_1()
                    .min_w(px(260.))
                    .flex()
                    .flex_col()
                    .gap(px(10.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .text_size(crate::theme::fsz(11.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(rgb(0xF5C451))
                            .child(icon("sparkles", 13., rgb(0xF5C451)))
                            .child(kicker),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(22.))
                            .font_weight(FontWeight::BOLD)
                            .text_color(t.c(t.t1))
                            .child(crate_title(&next_crate.reward_id, w)),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(13.))
                            .text_color(t.c(t.t2))
                            .child(crate_subtitle(&next_crate.reward_id, w)),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .pt(px(4.))
                            .child(
                                div()
                                    .id("loot-open-primary")
                                    .role(gpui::Role::Button)
                                    .min_h(px(38.))
                                    .px(px(18.))
                                    .py(px(8.))
                                    .rounded(px(10.))
                                    .bg(t.btn_pri_bg())
                                    .shadow(t.btn_pri_shadow())
                                    .hover(|s| s.bg(t.btn_pri_hover_bg()))
                                    .flex()
                                    .items_center()
                                    .gap(px(7.))
                                    .cursor_pointer()
                                    .text_size(crate::theme::fsz(13.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(rgb(0xFFFFFF))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.start_open_loot_crate(btn_crate.clone(), cx);
                                    }))
                                    .child(icon("sparkles", 14., rgb(0xFFFFFF)))
                                    .child(w.t("Ouvrir le coffre", "Open lootbox")),
                            ),
                    ),
            )
            .into_any_element();
    }

    // 4. Charging towards Early Adopter '26 crate (before Jan 1, 2027 UTC)
    if !early_owned && now_ms < EARLY_26_CUTOFF_MS {
        let voice_ms = inv.early26_voice_ms.min(EARLY_26_VOICE_MS);
        let pct = ((voice_ms as f32 / EARLY_26_VOICE_MS as f32) * 100.0).clamp(0.0, 100.0);
        let progress_str = format!("{} / 10:00", fmt_voice_progress(voice_ms));
        return div()
            .p(px(22.))
            .rounded(px(18.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(t.hairline())
            .flex()
            .flex_wrap()
            .items_center()
            .gap(px(24.))
            .child(render_loot_stage_art(lootbox_closed_image(), true, false, t))
            .child(
                div()
                    .flex_1()
                    .min_w(px(260.))
                    .flex()
                    .flex_col()
                    .gap(px(10.))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(11.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t3))
                            .child(w.t("Coffre à débloquer · 2026", "Crate to unlock · 2026")),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(21.))
                            .font_weight(FontWeight::BOLD)
                            .text_color(t.c(t.t1))
                            .child(crate_title(EARLY_26_BADGE, w)),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(13.))
                            .text_color(t.c(t.t2))
                            .child(w.t(
                                "Passe 10 minutes cumulées en vocal avec au moins une autre personne avant le 1er janvier 2027 (UTC).",
                                "Spend 10 cumulative minutes in voice with at least one other person before January 1, 2027 (UTC).",
                            )),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(6.))
                            .pt(px(2.))
                            .child(
                                div()
                                    .flex()
                                    .flex_wrap()
                                    .items_center()
                                    .justify_between()
                                    .gap(px(8.))
                                    .child(
                                        div()
                                            .text_size(crate::theme::fsz(12.))
                                            .text_color(t.c(t.t2))
                                            .child(w.t("Progression en vocal à deux", "Voice time together")),
                                    )
                                    .child(
                                        div()
                                            .text_size(crate::theme::fsz(12.))
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(t.c(t.t1))
                                            .child(progress_str),
                                    ),
                            )
                            .child(
                                div()
                                    .h(px(8.))
                                    .w_full()
                                    .rounded_full()
                                    .bg(t.c(t.s3))
                                    .overflow_hidden()
                                    .child(
                                        div()
                                            .h_full()
                                            .w(gpui::relative(pct / 100.0))
                                            .rounded_full()
                                            .bg(t.c(t.accent)),
                                    ),
                            ),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .pt(px(4.))
                            .child(
                                div()
                                    .id("loot-join-hub")
                                    .role(gpui::Role::Button)
                                    .min_h(px(36.))
                                    .px(px(16.))
                                    .py(px(7.))
                                    .rounded(px(10.))
                                    .bg(t.btn_pri_bg())
                                    .hover(|s| s.bg(t.btn_pri_hover_bg()))
                                    .flex()
                                    .items_center()
                                    .gap(px(6.))
                                    .cursor_pointer()
                                    .text_size(crate::theme::fsz(12.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(rgb(0xFFFFFF))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        if let Some(url) = this.space_url("hub") {
                                            this.open_space(url);
                                        } else {
                                            this.go_home();
                                        }
                                        cx.notify();
                                    }))
                                    .child(w.t("Rejoindre un salon vocal", "Join a voice room")),
                            ),
                    ),
            )
            .into_any_element();
    }

    // 5. All crates opened (or no active drop after cutoff)
    let has_opened_history = inv.crates.iter().any(|c| c.opened_at.is_some()) || !inv.badges.is_empty();
    div()
        .p(px(18.))
        .rounded(px(16.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .gap(px(14.))
        .child(
            div()
                .w(px(42.))
                .h(px(42.))
                .rounded(px(12.))
                .bg(t.ca(t.accent, 0x1E))
                .flex()
                .items_center()
                .justify_center()
                .flex_shrink_0()
                .child(icon("chest", 18., t.c(t.accent_soft))),
        )
        .child(
            div()
                .flex()
                .flex_col()
                .gap(px(2.))
                .child(
                    div()
                        .text_size(crate::theme::fsz(14.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(w.t("Aucun coffre en attente", "No crates waiting")),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(12.5))
                        .text_color(t.c(t.t2))
                        .child(if has_opened_history {
                            w.t(
                                "Tous tes coffres ont été ouverts. Tes récompenses sont dans ton inventaire ci-dessous.",
                                "All your crates are open. Your unlocked rewards live in your inventory below.",
                            )
                        } else {
                            w.t(
                                "De nouveaux coffres Rooftop arriveront lors des prochains événements.",
                                "New Rooftop lootboxes will drop during upcoming community events.",
                            )
                        }),
                ),
        )
        .into_any_element()
}
