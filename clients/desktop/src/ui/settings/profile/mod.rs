//! The profile: the card others see, changed in place, and how one writes.

mod avatars;
mod colours;
mod hero;
mod presence;
mod preview;
mod reading;
pub(crate) mod style;

use gpui::{AnyElement, Context, div, prelude::*};

use crate::{
    i18n::Words,
    profiles::parse_hex,
    theme::{BannerAmbiance, ThemeTokens},
    ui::{
        RooftopApp, pieces::settings::page_header,
        settings::search::{KW_PROF_HERO, KW_PROF_READING, KW_PROF_STYLE, card_matches},
    },
};

pub(super) fn render_tab_profile(
    app: &mut RooftopApp,
    t: ThemeTokens,
    tokens: &[String],
    cx: &mut Context<RooftopApp>,
) -> Option<(usize, AnyElement)> {
    let show_hero = card_matches(tokens, KW_PROF_HERO);
    let show_style = card_matches(tokens, KW_PROF_STYLE);
    let show_reading = card_matches(tokens, KW_PROF_READING);
    let matched = [show_hero, show_style, show_reading]
        .into_iter()
        .filter(|&b| b)
        .count();
    if matched == 0 {
        return None;
    }

    let w = Words::new(app.store.lang);
    let editing = app.editing_profile();

    let kept_code = parse_hex(&editing.color).unwrap_or(app.store.banner.0);
    let kept = BannerAmbiance(kept_code);
    // The card shows the colour under the mouse (a swatch or the bar), else the one kept for this profile.
    let shown_amb = app.banner_drag.or(app.banner_preview).unwrap_or(kept);

    let mut sec = div()
        .flex()
        .flex_col()
        .gap_5()
        .child(page_header("user", 0x6554FA, w.sec_profile(), w.profile_sub(), t));

    if show_hero {
        sec = sec.child(hero::hero(app, &editing, kept, shown_amb, w, t, cx));
    }
    if show_style {
        sec = sec.child(style::style(app, &editing, shown_amb, kept, w, t, cx));
    }
    if show_reading {
        sec = sec.child(reading::reading(app, w, t, cx));
    }
    Some((matched, sec.into_any_element()))
}
