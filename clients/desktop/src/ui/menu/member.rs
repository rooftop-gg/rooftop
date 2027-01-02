//! Someone's menu in a server: who they are, hearing them, and what one may do to them.

use gpui::{AnyElement, Context, Div, FontWeight, SharedString, div, prelude::*, px, rgb};

use crate::ui::pieces::moving::moving_img;
use crate::{
    assets::{
        early26_front_image, early26_spin_image, o4b_badge_front_image, o4b_badge_spin_image,
        werewolf_badge_front_image, werewolf_badge_spin_image,
    },
    i18n::Words,
    protocol::{Channel, Member},
    roles::Step,
    theme::ThemeTokens,
    ui::{RooftopApp, SettingsTab, app::friends::blocking::blocked_as, modals::verified_member_handle},
};
use super::{
    OpenMenu, moderation::{act, is_mod_of, moderation},
    person::{friendship, inspect, mute_for_me, report, volume_for_me},
    pieces::{Card, RowSpec, menu_head, menu_row, menu_sep, settings_row},
};

pub(super) fn member(
    app: &RooftopApp,
    mut card: Card,
    member_id: &str,
    channel_id: &str,
    menu: &OpenMenu,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let Some(m) = app.members.get(member_id) else {
        return card;
    };
    let is_me = app.me.as_deref() == Some(m.id.as_str());
    // The room they talk in first: moving and muting them work from the list of a text channel too.
    let room = m
        .voice
        .as_ref()
        .and_then(|v| app.channels.iter().find(|c| c.id == v.channel))
        .or_else(|| app.channels.iter().find(|c| c.id == channel_id));
    card = card.child(head(app, m, room, is_me, w, t));
    if m.bot == Some(true) {
        let base_hex = if t.is_light { 0x0891B2 } else { 0x22D3EE };
        let ink = if t.is_light { rgb(0x0E7490) } else { rgb(0x67E8F9) };
        card = card.child(badge(
            crate::assets::icon("bot", 14., ink),
            w.t("Bot automatisé", "Automated bot"),
            t.ca(base_hex, if t.is_light { 0x1C } else { 0x26 }),
            t.ca(base_hex, if t.is_light { 0x55 } else { 0x66 }),
            t,
        ));
    }
    if m.rooftop_team == Some(true) && app.is_trusted_rooftop_server() {
        let ink = if t.is_light { t.c(t.accent) } else { t.c(t.accent_soft) };
        card = card.child(badge(
            crate::assets::icon("shield", 14., ink),
            w.t("Membre vérifié · Team Rooftop", "Verified · Rooftop Team"),
            t.ca(t.accent, if t.is_light { 0x1A } else { 0x24 }),
            t.ca(t.accent, if t.is_light { 0x4D } else { 0x62 }),
            t,
        ));
    }
    if m.early26 == Some(true)
        && let Some(badge_im) = early26_spin_image().or_else(early26_front_image)
    {
        let coin = moving_img(SharedString::from(format!("early26-card-{}", m.id)), badge_im)
            .w(px(18.))
            .h(px(18.))
            .flex_shrink_0();
        card = card.child(
            badge(coin, "Early Adopter '26", t.ca(t.accent, 0x22), t.ca(t.accent, 0x55), t)
                .id(SharedString::from(format!("mm-early26-{}", m.id)))
                .tooltip(crate::ui::tooltip_pill(
                    w.t(
                        "Badge Early Adopter '26 : offert après 10 min en vocal à deux avant 2027 (Inventaire & Loots)",
                        "Early Adopter '26 badge: earned after 10+ min in voice together before 2027 (Loot & Inventory)",
                    ),
                    t,
                )),
        );
    }
    if m.o4b == Some(true)
        && let Some(o4b_im) = o4b_badge_spin_image().or_else(o4b_badge_front_image)
    {
        let coin = moving_img(SharedString::from(format!("o4b-card-{}", m.id)), o4b_im)
            .w(px(18.))
            .h(px(18.))
            .flex_shrink_0();
        card = card.child(
            badge(coin, "Out 4 Blood", t.ca(t.red, 0x24), t.ca(t.red, 0x58), t)
                .id(SharedString::from(format!("mm-o4b-{}", m.id)))
                .tooltip(crate::ui::tooltip_pill(
                    w.t(
                        "Badge collector Out 4 Blood (O4B)",
                        "Out 4 Blood (O4B) collector badge",
                    ),
                    t,
                )),
        );
    }
    if m.werewolf == Some(true)
        && let Some(wolf_im) = werewolf_badge_spin_image().or_else(werewolf_badge_front_image)
    {
        let coin = moving_img(SharedString::from(format!("werewolf-card-{}", m.id)), wolf_im)
            .w(px(18.))
            .h(px(18.))
            .flex_shrink_0();
        card = card.child(
            badge(coin, "Werewolf", t.ca(0x6B74F5, 0x2A), t.ca(0x8A96FF, 0x62), t)
                .id(SharedString::from(format!("mm-werewolf-{}", m.id)))
                .tooltip(crate::ui::tooltip_pill(
                    w.t(
                        "Badge collector Werewolf",
                        "Werewolf collector badge",
                    ),
                    t,
                )),
        );
    }

    let mid_prof = m.id.clone();
    card = card.child(menu_row(
        RowSpec::new("mm-view-profile", w.t("Voir le profil", "View profile")).ico("user"),
        t,
        move |this, _, cx| {
            this.open_user_profile(Some(mid_prof.clone()), None, cx);
        },
        cx,
    ));

    if is_me {
        if app.local_cam_frame.is_some() {
            card = card.child(pin_cam_row(app, "self", w, t, cx)).child(menu_sep(t));
        }
        let label = w.t("Modifier mon profil", "Edit profile");
        card = card.child(settings_row("mm-profile", label, SettingsTab::Profile, t, cx));
        if app.is_platform_staff {
            card = card.child(inspect("mm-self-inspect", &m.name, w, t, cx));
        }
        return card;
    }

    let live = m.voice.as_ref().and_then(|v| v.screen) == Some(true)
        || app.live_peers.iter().any(|p| p.id == m.id && p.sharing_screen);
    let has_cam = app.peer_cams.contains_key(&m.id);
    if live || has_cam {
        if live {
            card = card.child(watch(app, m, w, t, cx));
        }
        if has_cam {
            card = card.child(pin_cam_row(app, &m.id, w, t, cx));
        }
        card = card.child(menu_sep(t));
    }
    card = card.child(mute_for_me(app, "mm-mute", &m.id, w, t, cx));
    let voice_kick = voice_room_to_kick_from(app, m);
    if let Some(cid) = voice_kick {
        let spec = RowSpec::new("mm-vkick", w.t("Déconnecter du vocal", "Disconnect from voice"));
        card = card.child(act(spec.ico("user-x").danger(), "kick", cid, &m.id, t, cx));
    }
    let volume = w.t("Volume vocal", "Voice volume");
    card = card
        .child(volume_for_me(app, "mm-vol", volume, &m.id, t, cx))
        .child(menu_sep(t))
        .child(friendship(app, "mm", &m.name, w, t, cx));
    if let Some(handle) = verified_member_handle(m, app.is_trusted_rooftop_server()) {
        if blocked_as(&app.blocked_users, m).is_none() && !app.friends.iter().any(|f| crate::ui::mentions_word_eq(&f.name, handle)) {
            let name = handle.to_string();
            card = card.child(menu_row(
                RowSpec::new("mm-dm-request", w.t("Envoyer un message privé", "Send private message")).ico("message-square"),
                t,
                move |this, _, _| {
                    let _ = this.home_cmd_tx.send(crate::home::HomeCommand::StartDm(name.clone()));
                    this.close_menu();
                },
                cx,
            ));
        }
    }
    card = moderation(app, card, m, room, channel_id, voice_kick.is_some(), menu, w, t, cx);
    let spec = RowSpec::new("mm-rep", w.t("Signaler", "Report")).danger();
    card.child(menu_sep(t)).child(report(spec, &m.id, &m.name, None, t, cx)).children(block(app, m, w, t, cx))
}

/// Blocking someone on a Rooftop account, friend or not, which their card asks first; or unblocking them.
fn block(app: &RooftopApp, m: &Member, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Option<AnyElement> {
    let blocked = blocked_as(&app.blocked_users, m).map(|one| one.id.clone());
    if blocked.is_none() {
        verified_member_handle(m, app.is_trusted_rooftop_server())?;
    }
    let label = if blocked.is_some() { w.t("Débloquer", "Unblock") } else { w.t("Bloquer", "Block") };
    let id = m.id.clone();
    Some(menu_row(
        RowSpec::new("mm-block", label).ico("ban").danger(),
        t,
        move |this, _, cx| {
            this.close_menu();
            match &blocked {
                Some(account) => this.send_block(account, false),
                None => this.ask_to_block(Some(id.clone()), None, cx),
            }
        },
        cx,
    ))
}

/// Who they are: their picture, their name here, their mood, their rank.
fn head(
    app: &RooftopApp,
    m: &Member,
    room: Option<&Channel>,
    is_me: bool,
    w: Words,
    t: ThemeTokens,
) -> AnyElement {
    let self_prof = is_me.then(|| app.active_profile_for_server());
    let av = if let Some(ref sp) = self_prof {
        app.profile_avatar_image(sp)
    } else {
        app.resolve_avatar(m.avatar.as_deref(), false, &m.name)
    };
    let shown_name = self_prof.as_ref().map(|p| p.name.clone()).unwrap_or_else(|| m.name.clone());
    let base_sub = self_prof
        .as_ref()
        .and_then(|p| p.mood.clone().filter(|s| !s.trim().is_empty()))
        .or_else(|| app.member_mood(m))
        .or_else(|| {
            (m.bot == Some(true)).then(|| {
                if m.online || m.voice.is_some() {
                    w.t("Bot actif", "Bot active").to_string()
                } else {
                    w.t("Bot hors ligne", "Bot offline").to_string()
                }
            })
        });
    let staff_ver = (app.server_is_staff || app.is_platform_staff)
        .then(|| m.client_version.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .flatten();
    let member_sub = match (base_sub, staff_ver) {
        (Some(sub), Some(ver)) => Some(format!("{sub} · {ver}")),
        (Some(sub), None) => Some(sub),
        (None, Some(ver)) => Some(ver.to_string()),
        (None, None) => None,
    };
    menu_head(av, "user", shown_name, member_sub, rank(app, m, room, w), t)
}

/// Their role, or their step where we see them (`shared/roles.ts` `stepIn`): never « admin ».
fn rank(app: &RooftopApp, m: &Member, room: Option<&Channel>, w: Words) -> Option<(String, u32)> {
    let disp_role = crate::roles::member_display_role(Some(m), &app.roles);
    if disp_role.is_custom_or_staff {
        let lbl = app
            .roles
            .iter()
            .find(|r| r.id == disp_role.id)
            .map(|r| crate::roles::role_display_name(r, w).to_string())
            .unwrap_or_else(|| disp_role.name.clone());
        return Some((lbl, disp_role.color_rgb));
    }
    let step = crate::roles::step_in(room, Some(m));
    match step {
        Step::Owner => Some((step.word(w).to_string(), crate::roles::WOW_LEGENDARY)),
        Step::Mod => {
            let is_room_mod = room.is_some_and(|c| c.owner.is_some() && is_mod_of(c, m));
            let lbl = if is_room_mod {
                w.t("Modo du salon", "Room mod")
            } else {
                step.word(w)
            };
            Some((lbl.to_string(), crate::roles::WOW_RARE))
        }
        Step::Guest => Some((step.word(w).to_string(), crate::roles::WOW_POOR)),
        Step::Member => None,
    }
}

/// Something they won: its picture and its name.
fn badge(
    picture: impl IntoElement,
    label: &'static str,
    fill: gpui::Rgba,
    edge: gpui::Rgba,
    t: ThemeTokens,
) -> Div {
    div().flex().px(px(10.)).pt(px(2.)).pb(px(6.)).child(
        div()
            .flex()
            .items_center()
            .gap(px(6.))
            .px(px(7.))
            .py(px(3.))
            .rounded(px(7.))
            .bg(fill)
            .border_1()
            .border_color(edge)
            .child(picture)
            .child(
                div()
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t1))
                    .child(label),
            ),
    )
}

/// Enlarging or minimizing someone's live camera on the voice stage.
fn pin_cam_row(
    app: &RooftopApp,
    cam_key: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let pinned = app.pinned_cam_peers.iter().any(|k| k == cam_key);
    let key = cam_key.to_string();
    menu_row(
        RowSpec::new(
            "mm-cam-pin",
            if pinned {
                w.t("Réduire la caméra", "Minimize camera")
            } else {
                w.t("Agrandir la caméra", "Enlarge camera")
            },
        )
        .ico(if pinned { "minimize-2" } else { "maximize-2" }),
        t,
        move |this, _, _| {
            this.toggle_pin_cam(&key);
            this.close_menu();
        },
        cx,
    )
}

/// Watching the screen they share, or no longer.
fn watch(
    app: &RooftopApp,
    m: &Member,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let watching = app.watching_streams.contains(&m.id);
    let mid_watch = m.id.clone();
    menu_row(
        RowSpec::new(
            "mm-watch",
            if watching {
                w.t("Ne plus regarder le stream", "Stop watching stream")
            } else {
                w.t("Regarder le stream", "Watch stream")
            },
        )
        .ico(if watching { "eye-off" } else { "monitor" }),
        t,
        move |this, _, _| {
            if this.watching_streams.contains(&mid_watch) {
                this.unwatch_stream(&mid_watch);
            } else {
                this.watch_stream(&mid_watch);
            }
            this.close_menu();
        },
        cx,
    )
}

/// The room we both talk in, when I may put them out of it.
fn voice_room_to_kick_from<'a>(app: &'a RooftopApp, m: &Member) -> Option<&'a str> {
    let cid = app.active_voice_channel.as_deref().filter(|_| !app.active_voice_is_home)?;
    let together = m.voice.as_ref().is_some_and(|v| v.channel == cid)
        || app.live_peers.iter().any(|p| p.id == m.id);
    let ch = app.channels.iter().find(|c| c.id == cid).filter(|_| together)?;
    let may = !crate::protocol::is_afk_room(&ch.name)
        && crate::roles::may_kick_in_room_with_roles(Some(ch), app.my_member(), Some(m), true, &app.roles);
    may.then_some(cid)
}
