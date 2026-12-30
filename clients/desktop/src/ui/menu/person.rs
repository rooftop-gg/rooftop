//! What the menus say alike of someone: writing to them, hearing them, reporting them.

use gpui::{AnyElement, Context};

use crate::{
    home::FriendPerson,
    i18n::Words,
    theme::ThemeTokens,
    ui::{RooftopApp, mentions_word_eq},
};
use super::{pieces::{RowSpec, menu_row}, sliders::menu_slider};

/// Writing to someone who is a friend, or becoming one: the one row that fits.
pub(super) fn friendship(
    app: &RooftopApp,
    id: &str,
    name: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let named = |list: &[FriendPerson]| {
        list.iter().find(|f| mentions_word_eq(&f.name, name)).map(|f| f.id.clone())
    };
    if let Some(fid) = named(&app.friends) {
        return menu_row(
            RowSpec::new(format!("{id}-dm"), w.t("Envoyer un message privé", "Send private message"))
                .ico("message-square"),
            t,
            move |this, _, _| {
                this.open_dm(&fid);
                this.close_menu();
            },
            cx,
        );
    }
    if let Some(aid) = named(&app.friend_asks) {
        return menu_row(
            RowSpec::new(
                format!("{id}-accept-dm"),
                w.t("Accepter en ami et écrire", "Accept friend & message"),
            )
            .ico("user-check"),
            t,
            move |this, _, _| {
                this.accept_friend(&aid);
                this.open_dm(&aid);
                this.close_menu();
            },
            cx,
        );
    }
    if let Some(aid) = named(&app.friend_asked) {
        return menu_row(
            RowSpec::new(
                format!("{id}-cancel-ask"),
                w.t("Annuler la demande d’ami", "Cancel friend request"),
            )
            .ico("x"),
            t,
            move |this, _, _| {
                this.remove_friend(&aid);
                this.close_menu();
            },
            cx,
        );
    }
    let name = name.to_string();
    menu_row(
        RowSpec::new(format!("{id}-addf"), w.t("Ajouter en ami", "Add friend")).ico("user-plus"),
        t,
        move |this, _, _| {
            this.add_friend_by_name(&name);
            this.close_menu();
        },
        cx,
    )
}

/// Telling the Rooftop team about someone, or about one message of theirs.
pub(super) fn report(
    spec: RowSpec<'_>,
    account: &str,
    name: &str,
    message: Option<(bool, u64)>,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let (account, name) = (account.to_string(), name.to_string());
    menu_row(
        spec.ico("flag"),
        t,
        move |this, _, cx| {
            this.close_menu();
            this.open_report(&account, &name, message, cx);
        },
        cx,
    )
}

/// Their account as the Rooftop team sees it, on its page. `who`: an account, or a name.
pub(super) fn inspect(
    id: &str,
    who: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let who = who.to_string();
    menu_row(
        RowSpec::new(
            id,
            w.t("Fiche (e-mail, IP, comptes liés)", "Profile (email, IP, linked accounts)"),
        )
        .ico("shield"),
        t,
        move |this, _, _| {
            this.close_menu();
            this.open_team_page(Some(&who));
        },
        cx,
    )
}

/// For a mod or admin: their name (and phrase on private servers).
pub(super) fn edit_profile(
    id: &str,
    member_id: &str,
    can_set_mood: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let mid_edit = member_id.to_string();
    let label = if can_set_mood {
        w.t("Modifier nom et phrase", "Edit name & phrase")
    } else {
        w.t("Modifier le pseudo", "Edit name")
    };
    menu_row(
        RowSpec::new(id, label).ico("pencil"),
        t,
        move |this, _, cx| {
            this.close_menu();
            this.open_member_settings(&mid_edit, cx);
        },
        cx,
    )
}

/// No longer hearing them, for oneself alone.
pub(super) fn mute_for_me(
    app: &RooftopApp,
    id: &str,
    peer: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let muted = app.audio_shared.get_peer_listen(peer).muted;
    let peer = peer.to_string();
    menu_row(
        RowSpec::new(
            id,
            if muted {
                w.t("Rétablir son son", "Unmute for me")
            } else {
                w.t("Couper pour moi", "Mute for me")
            },
        )
        .ico(if muted { "volume-x" } else { "volume-2" })
        .checked(muted),
        t,
        move |this, _, _| {
            this.toggle_peer_mute(&peer);
        },
        cx,
    )
}

/// How loud they are, for oneself alone.
pub(super) fn volume_for_me(
    app: &RooftopApp,
    id: &'static str,
    label: &str,
    peer: &str,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let volume = app.audio_shared.get_peer_listen(peer).volume;
    let peer = peer.to_string();
    menu_slider(
        id,
        label.to_string(),
        "volume-2",
        volume,
        0.0,
        2.0,
        t,
        move |this, v| this.set_peer_volume(&peer, v),
        cx,
    )
}
