//! The language the app speaks, picked at the door or in the settings.

use gpui::{Context, prelude::*};

use crate::{
    i18n::{self, Words},
    theme::ThemeTokens,
    ui::RooftopApp,
};
use super::pieces::{Card, RowSpec, menu_row};

/// Every language, in its own words; the one read now is checked.
pub(super) fn app_language(app: &RooftopApp, mut card: Card, _w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Card {
    let current = app.read_lang().to_string();
    for (code, name) in i18n::read_langs() {
        let spec = RowSpec::new(format!("lang-{code}"), name).checked(current == code);
        card = card.child(menu_row(
            spec,
            t,
            move |this, _, _| {
                this.pick_lang(code);
                this.close_menu();
            },
            cx,
        ));
    }
    card
}
