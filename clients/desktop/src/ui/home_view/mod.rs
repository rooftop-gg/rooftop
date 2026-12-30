//! Home (« Accueil »): Presence + Multi-server Catch-up.
//! 1. Presence Rail: friends in voice (emerald ring + room pill), online friends, + Invite, offline friends.
//! 2. Hero Live Moment (1 live room when you or friends are talking) OR compact Quick-Launch Studio.
//! 3. Multi-server Catch-up (« Rattrapage »): every active text & voice channel across all joined servers, grouped per channel.

use std::collections::{HashMap, HashSet};

use gpui::{AnyElement, Context, FontWeight, SharedString, div, img, prelude::*, px, rgb};

use crate::{
    assets::icon,
    home::FriendPerson,
    i18n::Words,
    protocol::{Channel, Member, is_afk_room},
    theme::ThemeTokens,
    ui::{
        PendingVoice, RooftopApp,
        chrome::{AvatarStatus, render_avatar},
        motion, names_list,
    },
};

// One file per subject (they were here: what was private is pub(super)).
mod presence;
mod hero;
use self::{
    presence::*,
    hero::*,
};

/// A live or persistent open room shown in the Home feed.
#[derive(Debug, Clone)]
pub struct DiscoverRoom {
    pub id: String,
    pub name: String,
    pub topic: Option<String>,
    pub image: Option<String>,
    pub active_members: Vec<(String, Option<String>)>,
    pub has_stream: bool,
    pub in_this_room: bool,
    pub persistent: bool,
    pub closed: Option<bool>,
    pub pinned: bool,
}

/// Deterministic rounded-square room cover: renders the room's uploaded cover photo when present,
/// or a crisp jewel-tone rounded-square monogram tile so every room has instant visual identity.
fn render_room_cover(
    app: &RooftopApp,
    room: &DiscoverRoom,
    size: f32,
    radius: f32,
    live: bool,
    t: ThemeTokens,
) -> AnyElement {
    let cover_img = room.image.as_deref().and_then(|_| {
        app.channels
            .iter()
            .find(|c| c.id == room.id)
            .and_then(|c| app.resolve_room_image_with_tone(c))
    });
    let border_col = if live || room.in_this_room {
        t.ca(t.green, 0x66)
    } else {
        t.hairline_strong()
    };
    if let Some((im, tone)) = cover_img {
        let plate = crate::ui::icon_contrast_plate(tone, t);
        return div()
            .flex_shrink_0()
            .w(px(size))
            .h(px(size))
            .rounded(px(radius))
            .overflow_hidden()
            .bg(plate.map(rgb).unwrap_or_else(|| t.c(t.s2)))
            .when(plate.is_some(), |el| el.p(px((size * 0.1).clamp(2., 5.))))
            .border_1()
            .border_color(border_col)
            .child(
                img(im)
                    .size_full()
                    .rounded(px(radius))
                    .object_fit(if plate.is_some() {
                        gpui::ObjectFit::Contain
                    } else {
                        gpui::ObjectFit::Cover
                    }),
            )
            .into_any_element();
    }
    const PALETTE: [(u32, u32); 6] = [
        (0x6C5BFF, 0xA89EFF), // indigo
        (0x16A34A, 0x4CE393), // emerald
        (0x0EA5E9, 0x67C8FF), // sky
        (0xD97706, 0xF7B84B), // amber
        (0xE11D48, 0xFF7B96), // rose
        (0x9333EA, 0xCA8EFF), // violet
    ];
    let hash = room
        .name
        .bytes()
        .fold(5381usize, |h, b| h.wrapping_mul(33).wrapping_add(b as usize));
    let (bg_hex, fg_hex) = PALETTE[hash % PALETTE.len()];
    let mut chars = room
        .name
        .chars()
        .filter(|c| c.is_alphanumeric());
    let mono: String = match (chars.next(), chars.next()) {
        (Some(a), Some(b)) => format!("{}{}", a.to_uppercase(), b.to_uppercase()),
        (Some(a), None) => a.to_uppercase().to_string(),
        _ => "R".to_string(),
    };
    div()
        .flex_shrink_0()
        .w(px(size))
        .h(px(size))
        .rounded(px(radius))
        .bg(gpui::linear_gradient(
            135.,
            gpui::linear_color_stop(t.ca(bg_hex, 0x42), 0.0),
            gpui::linear_color_stop(t.ca(bg_hex, 0x18), 1.0),
        ))
        .border_1()
        .border_color(if live || room.in_this_room {
            t.ca(t.green, 0x66)
        } else {
            t.ca(bg_hex, 0x55)
        })
        .flex()
        .items_center()
        .justify_center()
        .text_size(px(if size >= 52. { 18. } else { 14.5 }))
        .font_weight(FontWeight::BOLD)
        .text_color(t.c(fg_hex))
        .child(mono)
        .into_any_element()
}

/// Gather non-AFK voice rooms sorted with your call & friends' rooms on top, then live rooms.
pub fn discover_rooms(
    channels: &[Channel],
    members: &HashMap<String, Member>,
    active_voice_channel: Option<&str>,
    friend_names: &HashSet<String>,
    pinned_rooms: &[String],
) -> Vec<DiscoverRoom> {
    let pinned_set: HashSet<&str> = pinned_rooms.iter().map(String::as_str).collect();
    let mut out: Vec<DiscoverRoom> = channels
        .iter()
        .filter(|c| c.kind == "voice" && !is_afk_room(&c.name))
        .map(|c| {
            let mut here: Vec<&Member> = members
                .values()
                .filter(|m| m.voice.as_ref().map(|v| v.channel.as_str()) == Some(c.id.as_str()))
                .collect();
            here.sort_by(|a, b| {
                let af = friend_names.contains(&a.name.to_lowercase());
                let bf = friend_names.contains(&b.name.to_lowercase());
                bf.cmp(&af).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            });
            let has_stream = c.watch.is_some()
                || c.radio.is_some()
                || here
                    .iter()
                    .any(|m| m.voice.as_ref().and_then(|v| v.screen) == Some(true));
            let active_members = here
                .into_iter()
                .map(|m| (m.name.clone(), m.avatar.clone()))
                .collect();
            let topic = c
                .topic
                .clone()
                .filter(|t| !t.trim().is_empty())
                .or_else(|| c.watch.as_ref().map(|ws| format!("Watch · {}", ws.title)))
                .or_else(|| c.radio.as_ref().map(|rs| format!("Radio · {}", rs.title)));
            DiscoverRoom {
                id: c.id.clone(),
                name: c.name.clone(),
                topic,
                image: c.image.clone().filter(|i| !i.trim().is_empty()),
                active_members,
                has_stream,
                in_this_room: active_voice_channel == Some(c.id.as_str()),
                persistent: !c.ephemeral.unwrap_or(false),
                closed: c.closed,
                pinned: pinned_set.contains(c.id.as_str()),
            }
        })
        .collect();
    out.sort_by(|a, b| {
        let af = a.active_members.iter().filter(|(n, _)| friend_names.contains(&n.to_lowercase())).count();
        let bf = b.active_members.iter().filter(|(n, _)| friend_names.contains(&n.to_lowercase())).count();
        b.in_this_room
            .cmp(&a.in_this_room)
            .then_with(|| (bf > 0).cmp(&(af > 0)))
            .then_with(|| bf.cmp(&af))
            .then_with(|| b.active_members.len().cmp(&a.active_members.len()))
            .then_with(|| b.has_stream.cmp(&a.has_stream))
            .then_with(|| b.persistent.cmp(&a.persistent))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    out
}

/// Pick the single #1 Hero live room ONLY when YOU or YOUR FRIENDS are inside (never spotlights strangers!).
/// Returns `(hero, remaining_discover_rooms)` with ZERO duplication.
pub fn split_hero_and_discover(
    rooms: &[DiscoverRoom],
    friend_names: &HashSet<String>,
) -> (Option<DiscoverRoom>, Vec<DiscoverRoom>) {
    let best_idx = rooms
        .iter()
        .enumerate()
        .filter_map(|(i, r)| {
            let friends_in = r
                .active_members
                .iter()
                .filter(|(n, _)| friend_names.contains(&n.to_lowercase()))
                .count();
            if !r.in_this_room && friends_in == 0 {
                return None;
            }
            Some((
                i,
                (
                    r.in_this_room,
                    friends_in,
                    r.has_stream,
                    r.active_members.len(),
                    std::cmp::Reverse(i),
                ),
            ))
        })
        .max_by_key(|(_, key)| *key)
        .map(|(i, _)| i);

    match best_idx {
        Some(idx) => {
            let hero = rooms[idx].clone();
            let rest = rooms
                .iter()
                .enumerate()
                .filter(|(i, _)| *i != idx)
                .map(|(_, r)| r.clone())
                .collect();
            (Some(hero), rest)
        }
        None => (None, rooms.to_vec()),
    }
}

/// True when a signed-in user has zero friends after initial Home sync and should see the focused
/// single-action "Invite a friend to voice" hero (even on servers where regular members cannot create rooms).
pub fn should_show_zero_friend_voice_hero(
    is_guest: bool,
    home_synced: bool,
    has_real_friends: bool,
) -> bool {
    !is_guest && home_synced && !has_real_friends
}

/// Returns true for built-in system accounts (e.g. `sys-*`, `official`) that must
/// never appear in the user's Friends Presence Rail or Home friend counts.
fn is_system_friend(f: &FriendPerson) -> bool {
    f.official || f.id.starts_with("sys-")
}

pub(super) fn section_head(title: &'static str, count: Option<usize>, t: ThemeTokens) -> gpui::Div {
    let mut row = div().flex().items_center().gap_2().child(
        div()
            .text_size(crate::theme::fsz(12.5))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(t.c(t.t3))
            .child(title),
    );
    if let Some(n) = count.filter(|&n| n > 0) {
        row = row.child(
            div()
                .px(px(7.))
                .py(px(1.))
                .rounded_full()
                .bg(t.c(t.s2))
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t2))
                .child(n.to_string()),
        );
    }
    row
}

fn room_avatar_circle(app: &RooftopApp, name: &str, avatar: Option<&str>, size: f32, border_col: u32, t: ThemeTokens) -> gpui::Div {
    let resolved = app.resolve_avatar_state(avatar, None, false, name);
    let initials: String = name.chars().take(1).collect::<String>().to_uppercase();
    div().flex_shrink_0().child(
        crate::ui::chrome::Avatar::user(resolved, size)
            .border(2., t.c(border_col))
            .fallback_initial(initials, t.c(t.s3), t.c(t.t1))
            .render(t),
    )
}

/// Home (« Accueil »): Presence Rail -> Hero Live / Quick-Launch -> Multi-server Catch-up (« Rattrapage »).
pub fn render_home(
    app: &mut RooftopApp,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let default_base = app.place_url.lock().clone();

    let friend_names: HashSet<String> = app
        .friends
        .iter()
        .filter(|f| !is_system_friend(f))
        .map(|f| f.name.to_lowercase())
        .collect();

    let all_rooms = discover_rooms(
        &app.channels,
        &app.members,
        app.active_voice_channel.as_deref(),
        &friend_names,
        &app.store.pinned_rooms,
    );
    let (hero_room, _non_hero_rooms) = split_hero_and_discover(&all_rooms, &friend_names);

    let mut avail_friends: Vec<&FriendPerson> = app
        .friends
        .iter()
        .filter(|f| {
            !is_system_friend(f)
                && f.online
                && f.room.as_deref().is_none_or(|r| r.trim().is_empty())
        })
        .collect();
    avail_friends.sort_by_key(|f| super::friend_shown_name(f).to_lowercase());
    let user_not_in_voice = app.active_voice_channel.is_none();

    let mut feed = div()
        .w_full()
        .max_w(px(960.))
        .mx_auto()
        .px(px(28.))
        .py(px(22.))
        .flex()
        .flex_col()
        .gap(px(22.));

    // 1. Presence Rail: friends in voice, online friends, + Invite, offline friends.
    feed = feed.child(render_presence_rail(app, &default_base, t, w, cx));

    // 2. Hero Live Spotlight OR compact Quick-Launch Studio.
    match &hero_room {
        Some(hero) => {
            feed = feed.child(render_hero_live(app, hero, &friend_names, t, w, cx));
            if app.can_create_room() {
                feed = feed.child(
                    div().flex().items_center().justify_start().child(
                        div()
                            .id("home-live-new-room")
                            .role(gpui::Role::Button)
                            .aria_label(w.t("Créer un salon", "Start a room"))
                            .relative()
                            .h(px(32.))
                            .px(px(12.))
                            .rounded(px(9.))
                            .bg(t.c(t.s2))
                            .border_1()
                            .border_color(t.hairline_strong())
                            .hover(|s| s.bg(t.ca(t.accent, 0x26)).border_color(t.ca(t.accent, 0x77)))
                            .transitions(motion::tr_btn)
                            .cursor_pointer()
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .text_size(crate::theme::fsz(12.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t1))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.open_create_room(cx);
                            }))
                            .child(icon("plus", 13., t.c(t.accent_soft)))
                            .child(w.t("Créer un salon", "Start a room")),
                    ),
                );
            }
            if app.can_create_room() && user_not_in_voice && !avail_friends.is_empty() {
                feed = feed.child(render_avail_friends_nudge(app, &avail_friends, t, w, cx));
            }
        }
        // Zero real friends after sync: single focused gesture to open a private voice room and copy its Web link.
        None if should_show_zero_friend_voice_hero(
            app.is_self_guest(),
            app.home_synced,
            !friend_names.is_empty(),
        ) => {
            feed = feed.child(render_hero_zero_friend_voice(app, t, w, cx));
        }
        // Nothing to press for whoever may not make a room and has no friend around: no card then.
        None if !app.is_self_guest() && (app.can_create_room() || !avail_friends.is_empty() || !app.home_synced) => {
            feed = feed.child(render_hero_launch(
                app,
                &avail_friends,
                t,
                w,
                cx,
            ))
        }
        None => {}
    }

    // 3. Multi-server Catch-up (« Rattrapage »).
    feed = feed.child(super::home_catchup::render_catchup_section(app, t, w, cx));

    let home_list = div()
        .id("home-view-scroll")
        .flex_1()
        .min_w_0()
        .min_h_0()
        .size_full()
        .overflow_y_scroll()
        .track_scroll(&app.home_scroll)
        .bg(t.shell_chat_bg())
        .child(feed);
    div()
        .id("home-scroll-wrap")
        .relative()
        .flex_1()
        .min_w_0()
        .min_h_0()
        .size_full()
        .flex()
        .flex_col()
        .on_hover(cx.listener(|this, hovered, _, cx| {
            this.set_scrollbar_container_hover("home", *hovered, cx);
        }))
        .child(home_list)
        .child(crate::ui::scrollbar::overlay_scrollbar(
            "home",
            app.home_scroll.clone(),
            t,
            app,
            cx.entity().downgrade(),
        ))
}

#[cfg(test)]
mod tests;
