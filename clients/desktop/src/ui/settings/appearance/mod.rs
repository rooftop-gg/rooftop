//! Appearance and language: the theme and the text, the two languages, the start, the overlay.

mod language;
mod overlay;
mod startup;
mod theme;

use gpui::{AnyElement, Context, div, prelude::*};

use crate::{
    i18n::Words,
    theme::ThemeTokens,
    ui::{
        RooftopApp, pieces::settings::page_header,
        settings::search::{KW_APP_LANG, KW_APP_OVERLAY, KW_APP_STARTUP, KW_APP_THEME, card_matches},
    },
};

pub(super) fn render_tab_appearance(
    app: &mut RooftopApp,
    t: ThemeTokens,
    tokens: &[String],
    cx: &mut Context<RooftopApp>,
) -> Option<(usize, AnyElement)> {
    let show_theme = card_matches(tokens, KW_APP_THEME);
    let show_language = card_matches(tokens, KW_APP_LANG);
    let show_startup = card_matches(tokens, KW_APP_STARTUP);
    let show_overlay = card_matches(tokens, KW_APP_OVERLAY);
    let matched = [show_theme, show_language, show_startup, show_overlay]
        .into_iter()
        .filter(|&b| b)
        .count();
    if matched == 0 {
        return None;
    }

    let w = Words::new(app.store.lang);

    let mut sec = div()
        .flex()
        .flex_col()
        .gap_5()
        .child(page_header(
            "palette",
            0xD97706,
            w.sec_appearance(),
            w.t(
                "Thème, langue, traduction, démarrage et overlay.",
                "Theme, language, translation, startup and overlay.",
            ),
            t,
        ));
    if show_theme {
        sec = sec.child(theme::theme(app, w, t, cx));
    }
    if show_language {
        sec = sec.child(language::language(app, w, t, cx));
    }
    if show_startup {
        sec = sec.child(startup::startup(app, w, t, cx));
    }
    if show_overlay {
        sec = sec.child(overlay::overlay(app, w, t, cx));
    }
    Some((matched, sec.into_any_element()))
}
