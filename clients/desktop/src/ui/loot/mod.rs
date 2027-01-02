//! Native desktop Loot & Inventory tab (`ActiveView::Loot`).
//! Lets members crack open Rooftop Collector Lootboxes, track live voice progress
//! toward limited drops, and manage / equip their collectible badges. A crate opens at the head of the page: the badges
//! stay in sight under it.

use gpui::{
    AnyElement, Context, FontWeight, ObjectFit, SharedString, div, img, prelude::*, px, rgb, rgba,
};

use crate::ui::pieces::moving::moving_img;
use crate::{
    assets::{
        early26_front_image, early26_spin_image, icon, lootbox_closed_image,
        lootbox_cracked_image, lootbox_open_empty_image, lootbox_open_image, o4b_badge_front_image,
        o4b_badge_spin_image, werewolf_badge_front_image, werewolf_badge_spin_image,
    },
    home::LootCrate,
    i18n::{Lang, Words},
    theme::ThemeTokens,
    ui::{LootPhase, RooftopApp},
};

// One file per subject (they were here: what was private is pub(super)).
mod stage;
mod page;
pub use self::{
    page::*,
};
use self::{
    stage::*,
};

const EARLY_26_BADGE: &str = "early26";
const O4B_BADGE: &str = "o4b";
const WEREWOLF_BADGE: &str = "werewolf";
const EARLY_26_VOICE_MS: u64 = 10 * 60 * 1000;
/// 2027-01-01T00:00:00Z in Unix milliseconds.
const EARLY_26_CUTOFF_MS: u64 = 1_798_761_600_000;

/// True while a limited-time collector crate campaign is open for new earners.
pub fn has_active_loot_campaign(now_ms: u64) -> bool {
    now_ms < EARLY_26_CUTOFF_MS
}

/// Whether the Loot & Inventory shortcut appears in the far-left space rail.
/// Once no campaign is active, hide the idle chest for someone with nothing in there. Whoever owns
/// a badge keeps it: it is the only way to see, equip or hide that badge.
pub fn should_show_loot_rail_icon(unopened: u32, owned_badges: usize, in_loot: bool, now_ms: u64) -> bool {
    in_loot || unopened > 0 || owned_badges > 0 || has_active_loot_campaign(now_ms)
}

fn fmt_voice_progress(ms: u64) -> String {
    let mins = ms / 60_000;
    let secs = (ms % 60_000) / 1000;
    if mins >= 10 {
        "10:00".to_string()
    } else {
        format!("{mins}:{secs:02}")
    }
}

fn fmt_date(ms: u64, lang: Lang) -> Option<String> {
    let dt = chrono::DateTime::from_timestamp_millis(ms as i64)?;
    Some(match lang {
        Lang::Fr => dt.format("%d/%m/%Y").to_string(),
        Lang::En => dt.format("%b %d, %Y").to_string(),
    })
}

fn crate_title(reward_id: &str, w: Words) -> &'static str {
    match reward_id {
        EARLY_26_BADGE => w.t("Coffre Collector · Early Adopter '26", "Collector Lootbox · Early Adopter '26"),
        O4B_BADGE => w.t("Coffre Collector · Out 4 Blood", "Collector Lootbox · Out 4 Blood"),
        WEREWOLF_BADGE => w.t("Coffre Collector · Werewolf", "Collector Lootbox · Werewolf"),
        _ => w.t("Coffre Rooftop", "Rooftop Lootbox"),
    }
}

fn crate_subtitle(reward_id: &str, w: Words) -> &'static str {
    match reward_id {
        EARLY_26_BADGE => w.t(
            "Gagné grâce à tes 10 minutes en vocal sur Rooftop en 2026. Clique pour ouvrir ton coffre.",
            "Earned by spending 10 minutes in voice on Rooftop in 2026. Click to crack it open.",
        ),
        O4B_BADGE => w.t(
            "Gagné grâce à ton premier succès dans Out 4 Blood. Clique pour ouvrir ton coffre.",
            "Earned from your first achievement in Out 4 Blood. Click to crack it open.",
        ),
        WEREWOLF_BADGE => w.t(
            "Gagné grâce à ton premier succès dans Werewolf. Clique pour ouvrir ton coffre.",
            "Earned from your first achievement in Werewolf. Click to crack it open.",
        ),
        _ => w.t(
            "Clique sur le coffre pour révéler ta récompense.",
            "Click the lootbox to reveal your reward.",
        ),
    }
}

fn badge_name(id: &str) -> &'static str {
    match id {
        EARLY_26_BADGE => "Early Adopter '26",
        O4B_BADGE => "Out 4 Blood",
        WEREWOLF_BADGE => "Werewolf",
        _ => "Rooftop Collector",
    }
}

fn badge_description(id: &str, w: Words) -> &'static str {
    match id {
        EARLY_26_BADGE => w.t(
            "Badge collector réservé aux membres qui ont passé 10 minutes en vocal ensemble en 2026.",
            "Collector badge for members who spent 10 minutes in voice together during 2026.",
        ),
        O4B_BADGE => w.t(
            "Badge collector Out 4 Blood + style d'écriture dédié. Conservé à vie par les comptes qui l'ont débloqué.",
            "Collector Out 4 Blood profile badge + matching chat style. Kept forever by accounts that unlocked it.",
        ),
        WEREWOLF_BADGE => w.t(
            "Badge collector Werewolf (Loup / Pleine Lune) + style d'écriture dédié. Conservé à vie par les comptes qui l'ont débloqué.",
            "Collector Werewolf (Wolf / Full Moon) profile badge + matching chat style. Kept forever by accounts that unlocked it.",
        ),
        _ => w.t("Badge collector Rooftop.", "Rooftop collector badge."),
    }
}

/// Under the name of a badge just unlocked: whether one wears it.
fn badge_worn_line(id: &str, worn: bool, w: Words) -> &'static str {
    match id {
        _ if !worn => w.t("Masqué", "Hidden"),
        O4B_BADGE | WEREWOLF_BADGE => w.t(
            "Badge équipé automatiquement · Style de chat débloqué",
            "Badge equipped automatically · Chat style unlocked",
        ),
        _ => w.t("Badge équipé sur ton profil.", "Badge equipped on your profile."),
    }
}

fn badge_reveal_image(id: &str) -> Option<std::sync::Arc<gpui::RenderImage>> {
    match id {
        O4B_BADGE => o4b_badge_spin_image().or_else(o4b_badge_front_image),
        WEREWOLF_BADGE => werewolf_badge_spin_image().or_else(werewolf_badge_front_image),
        _ => early26_spin_image().or_else(early26_front_image),
    }
}

fn render_loot_stage_art(
    img_opt: Option<std::sync::Arc<gpui::RenderImage>>,
    dimmed: bool,
    gold_glow: bool,
    t: ThemeTokens,
) -> gpui::Div {
    div()
        .relative()
        .w(px(210.))
        .h(px(210.))
        .flex_shrink_0()
        .rounded(px(16.))
        .bg(if gold_glow { rgba(0xF5C45114) } else { t.ca(t.accent, 0x10) })
        .border_1()
        .border_color(if gold_glow { rgba(0xF5C45144) } else { t.hairline() })
        .flex()
        .items_center()
        .justify_center()
        .overflow_hidden()
        .when_some(img_opt, |el, im| {
            let pic = img(im).w(px(196.)).h(px(196.)).object_fit(ObjectFit::Contain);
            el.child(if dimmed { pic.opacity(0.65) } else { pic })
        })
}

fn render_loot_reveal_stage(reward_id: &str, t: ThemeTokens) -> gpui::Div {
    if reward_id == EARLY_26_BADGE {
        return render_loot_stage_art(lootbox_open_image(), false, true, t);
    }
    render_loot_stage_art(lootbox_open_empty_image().or_else(lootbox_open_image), false, true, t)
        .when_some(badge_reveal_image(reward_id), |el, badge_im| {
            el.child(
                div()
                    .absolute()
                    .top(px(42.))
                    .left(px(76.))
                    .w(px(62.))
                    .h(px(62.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(
                        moving_img(SharedString::from(format!("loot-stage-badge-{reward_id}")), badge_im)
                            .w(px(58.))
                            .h(px(58.))
                            .object_fit(ObjectFit::Contain),
                    ),
            )
        })
}

#[cfg(test)]
mod tests;
