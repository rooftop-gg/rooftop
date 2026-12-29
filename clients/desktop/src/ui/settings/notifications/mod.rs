//! Notifications and sounds: what alerts, how, and in which rooms.

mod desktop;
mod pause;
mod rooms;
mod sounds;

use gpui::{AnyElement, Context, Div, FontWeight, div, prelude::*};

use crate::{
    i18n::Words,
    store::PresenceStatus,
    theme::ThemeTokens,
    ui::{
        RooftopApp, pieces::settings::page_header,
        settings::search::{KW_NOTIF_DESKTOP, KW_NOTIF_ROOMS, KW_NOTIF_SOUNDS, card_matches},
    },
};

pub(super) fn render_tab_notifications(
    app: &mut RooftopApp,
    t: ThemeTokens,
    tokens: &[String],
    cx: &mut Context<RooftopApp>,
) -> Option<(usize, AnyElement)> {
    let show_desktop = card_matches(tokens, KW_NOTIF_DESKTOP);
    let show_sounds = card_matches(tokens, KW_NOTIF_SOUNDS);
    let show_rooms = card_matches(tokens, KW_NOTIF_ROOMS);
    let matched = [show_desktop, show_sounds, show_rooms]
        .into_iter()
        .filter(|&b| b)
        .count();
    if matched == 0 {
        return None;
    }

    let w = Words::new(app.store.lang);

    let is_busy = app.store.status == PresenceStatus::Busy;

    let mut sec = div()
        .flex()
        .flex_col()
        .gap_5()
        .child(page_header(
            "bell",
            0xF43F5E,
            w.sec_notifications(),
            w.t(
                "Notifications système, alertes de messages, sons et réglages par salon.",
                "System notifications, message alerts, sounds, and per-room overrides.",
            ),
            t,
        ));
    if show_desktop {
        sec = sec.child(pause::mute_all(app, w, t, cx));
    }
    if is_busy && show_desktop {
        sec = sec.child(pause::busy_notice(w, t, cx));
    }
    if show_desktop {
        sec = sec.child(desktop::desktop(app, w, t, cx));
    }
    if show_sounds {
        sec = sec.child(sounds::sounds(app, w, t, cx));
    }
    if show_rooms {
        sec = sec.child(rooms::rooms(app, w, t, cx));
    }
    Some((matched, sec.into_any_element()))
}

/// What the rows under it are about.
fn heading(text: &'static str, t: ThemeTokens) -> Div {
    div().px_4().pt_3().pb_1().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t3)).child(text)
}
