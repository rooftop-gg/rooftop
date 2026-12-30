//! A room's settings, opened from the « ⋯ » of a room: one page, its parts one under the other.
//! Same parts and same server messages as the site's (`src/app/spaces/room-settings-parts.ts`).

use std::collections::HashMap;

use gpui::{Context, FontWeight, MouseButton, SharedString, div, prelude::*, px, rgb, rgba};

use crate::{
    assets::icon,
    i18n::Words,
    protocol::{Channel, ChannelCapabilities, ClientMessage, Member},
    roles::{self, Step},
    theme::ThemeTokens,
    ui::{
        RooftopApp,
        chrome::{AvatarStatus, render_avatar},
        menu::{MenuKind, new_anchor_slot, track_anchor_bounds},
        styled_text_input,
    },
};

// One file per subject (they were here: what was private is pub(super)).
mod access;
mod identity;
mod moderation;
mod notify;
mod people;
mod voice;
mod webhooks;
pub use self::moderation::*;
use self::{
    access::*,
    identity::*,
    notify::*,
    people::*,
    voice::*,
    webhooks::*,
};
use crate::ui::pieces::button::icon_button;
use crate::ui::pieces::modal::modal_card;
use crate::ui::pieces::badge::part_title;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RoomRole {
    Owner,
    Mod,
    Member,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemberRow {
    pub id: String,
    pub name: String,
    pub avatar: Option<String>,
    pub role: RoomRole,
    pub here: bool,
    pub is_me: bool,
    /// No account: shown « Invité ».
    pub guest: bool,
    /// The server's own owner: « Propriétaire » first of all, even in a room they made.
    pub owns_server: bool,
    /// « Nommer modo » / « Retirer modo »: the room's owner alone, on anyone but themselves.
    pub can_toggle_mod: bool,
    /// « Transférer »: the room's owner alone, to a signed-in non-guest, non-banned, non-bot member.
    pub can_transfer: bool,
    /// « Bannir »: whoever leads the room, on someone below them (`shared/roles.ts` `outranks`).
    pub can_ban: bool,
}

/// Who the room counts as its own (owner, moderators, who is in its voice), best first, as the
/// browser lists them, with what `me` may do to each, by the server's own rules.
pub fn member_rows(ch: &Channel, members: &HashMap<String, Member>, me: Option<&str>, roles: &[crate::protocol::Role]) -> Vec<MemberRow> {
    let owner = ch.owner.as_deref();
    let in_voice = members
        .values()
        .filter(|m| m.voice.as_ref().is_some_and(|v| v.channel == ch.id))
        .map(|m| m.id.as_str());
    let mut ids: Vec<&str> = Vec::new();
    for id in owner
        .into_iter()
        .chain(ch.mods.iter().flatten().map(String::as_str))
        .chain(in_voice)
    {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    let me_m = me.and_then(|id| members.get(id));
    let room_owner = ch.owner.as_deref().and_then(|id| members.get(id));
    // Room owner, Server Owner, or Place Admin outranking its maker can name its mods and transfer it.
    let i_own = ch.owner.is_some() && roles::can_admin_owned_room(Some(ch), me_m, room_owner, roles);
    let mut rows: Vec<MemberRow> = ids
        .into_iter()
        .filter_map(|id| members.get(id))
        .filter(|m| m.left != Some(true) && m.banned != Some(true))
        .filter(|m| !ch.bans.as_ref().is_some_and(|b| b.contains(&m.id)))
        .map(|m| {
            let step = roles::step_in(Some(ch), Some(m));
            let is_owner = step == Step::Owner;
            let is_me = me == Some(m.id.as_str());
            MemberRow {
                id: m.id.clone(),
                name: m.name.clone(),
                avatar: m.avatar.clone(),
                role: match step {
                    Step::Owner => RoomRole::Owner,
                    Step::Mod => RoomRole::Mod,
                    _ => RoomRole::Member,
                },
                here: m.voice.as_ref().is_some_and(|v| v.channel == ch.id),
                is_me,
                guest: step == Step::Guest,
                owns_server: m.platform_owner == Some(true)
                    || m.admin
                    || m.role_ids.as_ref().is_some_and(|ids| ids.iter().any(|r| r == "owner")),
                can_toggle_mod: i_own && !is_me && !is_owner && m.bot != Some(true),
                can_transfer: i_own
                    && !is_me
                    && !is_owner
                    && step != Step::Guest
                    && m.bot != Some(true),
                can_ban: roles::outranks_with_roles(Some(ch), me_m, Some(m), roles),
            }
        })
        .collect();
    let weight = |r: &MemberRow| match r.role {
        RoomRole::Owner => 3,
        RoomRole::Mod => 2,
        RoomRole::Member => u8::from(r.here),
    };
    rows.sort_by(|a, b| weight(b).cmp(&weight(a)).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    rows
}

/// What a row reads under its name. On a server, its owner alone is « Propriétaire », first of all (even in
/// a room they made): whoever else made a room there (the room's own owner, on the hub) reads « Créateur »,
/// with the same rights as before. A room handed to someone else reads its new owner « Créateur ».
pub fn room_role_word(ch: &Channel, r: &MemberRow, w: Words) -> &'static str {
    match r.role {
        RoomRole::Owner if ch.owner.as_deref() == Some(r.id.as_str()) && !r.owns_server => w.t("Créateur", "Creator"),
        RoomRole::Owner => Step::Owner.word(w),
        RoomRole::Mod => Step::Mod.word(w),
        RoomRole::Member if r.guest => Step::Guest.word(w),
        RoomRole::Member => Step::Member.word(w),
    }
}

/// Who is banned from this room alone (the server sends the list only to whoever leads it).
pub fn banned_rows(ch: &Channel, members: &HashMap<String, Member>) -> Vec<(String, String, Option<String>)> {
    let mut out: Vec<_> = ch
        .bans
        .iter()
        .flatten()
        .filter_map(|id| members.get(id))
        .map(|m| (m.id.clone(), m.name.clone(), m.avatar.clone()))
        .collect();
    out.sort_by_key(|(_, name, _)| name.to_lowercase());
    out
}

/// The old switches still on in this room (announcements, closed invitations), which its settings
/// no longer show: whoever leads it can only turn them all off.
pub fn legacy_modes(ch: &Channel) -> Vec<(&'static str, &'static str)> {
    let mut out = Vec::new();
    if ch.readonly == Some(true) {
        out.push(("mode annonces", "announcements"));
    }
    if ch.no_invite == Some(true) {
        out.push(("invitations fermées", "invites closed"));
    }
    out
}

/// A room's settings, all on one page, in the same order as the site's `room-settings-parts.ts`: each part shows
/// only to whoever may use it.
pub fn render_room_settings(
    app: &mut RooftopApp,
    ch_id: &str,
    max_w: f32,
    vp_h: f32,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> gpui::AnyElement {
    let w = Words::new(app.store.lang);
    let Some(ch) = app.channels.iter().find(|c| c.id == ch_id).cloned() else {
        return div().into_any_element();
    };
    let caps = app.channel_caps(&ch);
    let afk = app.is_afk_channel(&ch);
    let narrow = max_w < 640.0;

    let server = app.server_info.as_ref().map(|i| i.name.clone()).filter(|n| !n.is_empty()).unwrap_or_else(|| "Rooftop".into());
    let sub = if ch.ephemeral == Some(true) { format!("{server} · {}", w.t("Éphémère", "Ephemeral")) } else { server };
    let head = div()
        .flex_none()
        .px_5()
        .py(px(14.))
        .border_b_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .gap_3()
        .child(room_tile(app, &ch, 36., t))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .child(
                    div()
                        .text_base()
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .truncate()
                        .child(ch.name.clone()),
                )
                .child(div().text_xs().text_color(t.c(t.t3)).child(sub)),
        )
        .child(
            icon_button("rs-close", 28., icon("x", 14., t.c(t.t2)), t.c(t.s2))
                .role(gpui::Role::Button)
                .aria_label(w.t("Fermer", "Close"))
                .flex_none()
                .on_click(cx.listener(|this, _, _, cx| this.close_active_modal(cx))),
        );

    let mut parts: Vec<gpui::AnyElement> = Vec::new();
    parts.extend(render_identity(app, &ch, &caps, t, cx));
    parts.extend(render_voice(app, &ch, &caps, narrow, t, cx));
    parts.push(render_mine(app, &ch, &caps, t, cx));
    if caps.manage_access && !afk {
        parts.push(render_access(app, &ch, t, cx));
    }
    parts.extend(render_people(app, &ch, &caps, t, cx));
    if caps.moderate {
        if std::mem::take(&mut app.room_cfg_goto_moderation) {
            app.room_cfg_scroll.scroll_to_top_of_item(parts.len());
        }
        parts.push(render_moderation(app, &ch, t, cx));
    }
    if caps.manage_webhooks {
        parts.push(render_webhooks(app, &ch, t, cx));
    }
    if caps.delete {
        parts.push(render_delete(app, &ch, t, cx));
    }

    modal_card(760., max_w, t)
        .id("rs-card")
        .h(px((vp_h - 48.0).clamp(120.0, 736.0)))
        .child(head)
        .child(
            div()
                .id("rs-body")
                .flex_1()
                .min_h_0()
                .overflow_y_scroll()
                .track_scroll(&app.room_cfg_scroll)
                .px_5()
                .py(px(18.))
                .flex()
                .flex_col()
                .gap_5()
                .children(parts),
        )
        .into_any_element()
}

/// The room's picture, or the sign of its kind.
fn room_tile(app: &RooftopApp, ch: &Channel, size: f32, t: ThemeTokens) -> gpui::Div {
    let tile = div().flex_none().w(px(size)).h(px(size)).rounded(px(size * 0.26)).overflow_hidden().bg(t.c(t.s2));
    match app.resolve_room_image_with_tone(ch) {
        Some((im, tone)) => {
            let plate = crate::ui::icon_contrast_plate(tone, t);
            tile.when_some(plate, |el, bg_hex| el.bg(rgb(bg_hex)).p(px((size * 0.1).clamp(2., 5.))))
                .child(gpui::img(im).size_full().object_fit(if plate.is_some() {
                    gpui::ObjectFit::Contain
                } else {
                    gpui::ObjectFit::Cover
                }))
        }
        None => tile
            .flex()
            .items_center()
            .justify_center()
            .child(icon(if ch.kind == "voice" { "volume-2" } else { "hash" }, size * 0.44, t.c(t.t2))),
    }
}

/// One part: its name, what acts on the whole of it at the right, then its content.
fn part(name: &'static str, right: Vec<gpui::AnyElement>, t: ThemeTokens) -> gpui::Div {
    div().flex_none().flex().flex_col().gap(px(9.)).child(
        div().min_h(px(20.)).flex().items_center().gap_2().child(heading(name, t).flex_1().min_w_0()).children(right),
    )
}

/// Lines of one list, a hairline between them.
fn lines(rows: Vec<gpui::AnyElement>, t: ThemeTokens) -> gpui::Div {
    let mut list = div().rounded(px(12.)).border_1().border_color(t.hairline()).bg(t.c(t.s2)).overflow_hidden().flex().flex_col();
    for (i, row) in rows.into_iter().enumerate() {
        list = list.child(div().when(i > 0, |el| el.border_t_1().border_color(t.hairline())).child(row));
    }
    list
}

fn line() -> gpui::Div {
    div().min_h(px(46.)).px(px(14.)).py(px(8.)).flex().items_center().justify_between().gap_3()
}

/// White on a filled button, on every theme.
fn on_fill() -> gpui::Rgba {
    rgb(0xFFFFFF)
}

fn danger_btn(id: impl Into<SharedString>, sure: bool, t: ThemeTokens) -> gpui::Stateful<gpui::Div> {
    btn(id, if sure { t.c(t.red_hi) } else { t.ca(t.red, 0x28) })
        .bg(if sure { t.c(t.red) } else { t.ca(t.red, 0x18) })
        .border_color(t.ca(t.red, 0x55))
        .text_color(if sure { on_fill() } else { t.c(t.red_hi) })
}

fn heading(text: &'static str, t: ThemeTokens) -> gpui::Div {
    part_title(text, t)
}

fn soft_btn(id: impl Into<SharedString>, t: ThemeTokens) -> gpui::Stateful<gpui::Div> {
    btn(id, t.btn_soft_hover_bg()).bg(t.btn_soft_bg()).border_color(t.hairline_strong()).text_color(t.c(t.t1))
}

/// Every button here, its hover given once: an element takes only one hover style (gpui stops on a second).
fn btn(id: impl Into<SharedString>, hover: impl Into<gpui::Background>) -> gpui::Stateful<gpui::Div> {
    let hover = hover.into();
    div()
        .id(id.into())
        .flex_none()
        .h(px(30.))
        .px_3()
        .rounded(px(8.))
        .border_1()
        .hover(move |s| s.bg(hover))
        .flex()
        .items_center()
        .justify_center()
        .gap(px(6.))
        .text_xs()
        .font_weight(FontWeight::SEMIBOLD)
        .cursor_pointer()
}

fn seg_btn(id: impl Into<SharedString>, on: bool, t: ThemeTokens) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id.into())
        .flex_1()
        .h(px(30.))
        .px_2()
        .rounded(px(8.))
        .bg(if on { t.c(t.chosen) } else { rgba(0) })
        .hover(move |s| if on { s } else { s.bg(t.c(t.s3)) })
        .flex()
        .items_center()
        .justify_center()
        .gap(px(5.))
        .text_xs()
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(if on { t.c(t.t1) } else { t.c(t.t3) })
        .cursor_pointer()
}

/// When a cut chosen now ends (`snoozeEnd` in `shared/home.ts`): 15 min, 1 h, 8 h, or the next morning at 8 h in the
/// computer's own time (chosen in the small hours, that is this very morning).
pub fn snooze_end<Tz: chrono::TimeZone>(choice: &str, now: chrono::DateTime<Tz>) -> u64 {
    use chrono::Timelike;
    let minutes = match choice {
        "15m" => 15,
        "1h" => 60,
        "8h" => 480,
        _ => {
            let day = if now.hour() >= 4 { now.date_naive().succ_opt().unwrap_or(now.date_naive()) } else { now.date_naive() };
            let at = day.and_hms_opt(8, 0, 0).expect("8:00 exists");
            return now
                .timezone()
                .from_local_datetime(&at)
                .earliest()
                .map(|one| one.timestamp_millis().max(0) as u64)
                .unwrap_or_else(|| (now.timestamp_millis().max(0) as u64) + 8 * 3_600_000);
        }
    };
    (now.timestamp_millis().max(0) as u64) + minutes * 60_000
}

fn seg_row(t: ThemeTokens) -> gpui::Div {
    div().flex().gap_1().p(px(3.)).rounded(px(10.)).bg(t.c(t.s2))
}

fn person(
    app: &RooftopApp,
    id_key: String,
    name: String,
    avatar: Option<&str>,
    sub: Option<String>,
    here: bool,
    t: ThemeTokens,
) -> gpui::Div {
    let av = app.resolve_avatar(avatar, false, &name);
    let status = app
        .members
        .get(&id_key)
        .map(|m| app.presence_for_member(m).status)
        .unwrap_or(AvatarStatus::Offline);
    let mut meta = div().min_w_0().flex().flex_col().child(
        div()
            .text_size(crate::theme::fsz(13.))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(t.c(t.t1))
            .truncate()
            .child(name),
    );
    if let Some(sub) = sub {
        meta = meta.child(
            div()
                .text_xs()
                .text_color(if here { t.c(t.green) } else { t.c(t.t3) })
                .child(sub),
        );
    }
    div()
        .flex_1()
        .min_w_0()
        .flex()
        .items_center()
        .gap_2()
        .child(render_avatar(av, 28., status, false, false, t.c(t.s1), t))
        .child(meta)
}

#[cfg(test)]
mod tests;

