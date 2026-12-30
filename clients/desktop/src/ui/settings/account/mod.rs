//! The account: signing in, one's privacy, the key vault, the devices, the app, the way out. The same parts, in the same
//! order, as on the web (`src/app/settings/page.ts`), the iPhone and Android.

mod application;
mod danger;
mod devices;
mod login;
mod privacy;

use gpui::{AnyElement, Context, div, prelude::*};

use crate::{
    i18n::Words,
    theme::ThemeTokens,
    ui::{
        RooftopApp, pieces::settings::page_header,
        settings::search::{KW_ACC_APP, KW_ACC_DANGER, KW_ACC_DEVICES, KW_ACC_E2EE, KW_ACC_LOGIN, KW_ACC_STREAMER, card_matches},
    },
};

pub(super) fn render_tab_account(
    app: &mut RooftopApp,
    t: ThemeTokens,
    tokens: &[String],
    cx: &mut Context<RooftopApp>,
) -> Option<(usize, AnyElement)> {
    let show_login = card_matches(tokens, KW_ACC_LOGIN);
    let show_e2ee = app.home_me.is_some() && card_matches(tokens, KW_ACC_E2EE);
    let show_streamer = card_matches(tokens, KW_ACC_STREAMER);
    let show_devices = card_matches(tokens, KW_ACC_DEVICES);
    let show_app = card_matches(tokens, KW_ACC_APP);
    let show_danger = card_matches(tokens, KW_ACC_DANGER);
    let matched = [show_login, show_e2ee, show_streamer, show_devices, show_app, show_danger]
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
            "lock",
            0x6366F1,
            w.sec_account(),
            w.t(
                "Connexion, confidentialité et sécurité.",
                "Sign-in, privacy and security.",
            ),
            t,
        ));
    let vault_locked = matches!(
        app.home_e2ee.as_ref().map(|m| m.vault_state()),
        Some(rooftop_core::e2ee_store::NativeVaultState::Locked)
    );
    if show_e2ee && vault_locked {
        sec = sec.child(privacy::e2ee_vault(app, w, t, cx));
    }
    if show_login {
        sec = sec.child(login::login(app, w, t, cx));
    }
    if show_streamer {
        sec = sec.child(privacy::privacy(app, w, t, cx));
    }
    if show_e2ee && !vault_locked {
        sec = sec.child(privacy::e2ee_vault(app, w, t, cx));
    }
    if show_devices {
        sec = sec.child(devices::devices(app, w, t, cx));
    }
    if show_app {
        sec = sec.child(application::application(app, w, t, cx));
    }
    if show_danger {
        sec = sec.child(danger::danger(app, w, t, cx));
    }
    Some((matched, sec.into_any_element()))
}
