//! The menus: a right click, the buttons of the call, the name of a room. One file per subject; here, which one
//! opens and the frame around it.

mod camera;
mod chat_style;
mod composer;
mod connection;
mod dock;
mod event;
mod friend;
mod invite;
mod language;
mod member;
mod message;
pub(crate) mod moderation;
mod person;
mod pins;
mod pieces;
mod place;
mod room;
mod sliders;
mod sounds;
mod space;
mod space_folder;
mod status;
mod stream;
mod switcher;
mod tools;
mod viewers;

use gpui::{AnimationExt, AnyElement, Context, MouseButton, Pixels, Point, Window, div, prelude::*, px};

use crate::{
    i18n::Words,
    theme::ThemeTokens,
    ui::{At, RooftopApp, motion},
};

use pieces::{Card, menu_sec, menu_surface};

pub use place::{
    AnchorBoundsSlot, MenuAnchor, OverlayCutoutCollector, compute_stage_cutouts, new_anchor_slot,
    new_overlay_cutout_collector, track_anchor_bounds, track_overlay_cutout,
};
pub use sliders::{draggable_range_hits, inline_volume_slider};
pub(in crate::ui) use place::point_in_submenu_triangle;
use place::{AnchoredMenu, AnchoredSubmenu, MENU_MARGIN, compute_menu_max_height};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MenuKind {
    Status,
    Friend(String),
    FriendAsk(String),
    FriendAsked(String),
    Room(String),
    Category(String),
    SpaceMenu(String),
    /// The « … » of a server one is in, in « Découvrir ».
    DiscoverPlace { slug: String, name: String },
    /// A folder of servers in the rail.
    SpaceFolder(String),
    Message {
        is_dm: bool,
        target: String,
        msg_id: u64,
        file_id: Option<String>,
    },
    Image {
        url: String,
        mime: Option<String>,
    },
    Member {
        member_id: String,
        channel_id: String,
    },
    DockMic,
    DockHead,
    DockCam,
    DockTools,
    /// Clickable Connection Info Popover: RTT, loss, jitter, codecs, upload, room/server.
    ConnectionInfo,
    /// The friends to invite into this room, and its link.
    Invite(String),
    /// Pick a server room to invite a DM friend into when not currently in voice.
    DmInviteRoom(String),
    Sound(String),
    /// Picker for the user's personal voice entrance sound (from Soundbox footer).
    EntranceSound,
    StreamTile(String),
    /// Linux: which sound goes with one's own share (from the tile's sound line).
    ShareSound,
    StreamViewers {
        streamer_id: String,
    },
    /// Cut, copy, paste, in the field of what is written there.
    ChatInput(At),
    /// « + » of the bar: a file, the writing style, one's answer translated.
    WritingMore(At),
    /// Room switcher dropdown anchored under `#room-title`.
    RoomSwitch,
    ChatStyle(At),
    /// Floating volume & mute popover for inline chat audio playback.
    ClipVolume,
    /// Target language picker for chat translation in Settings › Apparence.
    TranslateLang,
    /// Target language picker for translating the outgoing composer draft in the current conversation.
    DraftTranslateLang(At),
    /// The language the app speaks, at the door or in Settings › Apparence.
    AppLang,
    /// Quick notification mode menu for a room (`all` / `mentions` / `muted` + snooze durations).
    RoomNotify(String),
    /// The pinned messages of a room or a conversation, under the pin of its head.
    Pins { is_dm: bool, target: String },
    /// Floating actions popup for a scheduled server event card (`···` button).
    Event(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MenuSub {
    MoveMember(String),
    /// Toggleable server roles for one member, keeping the submenu open on click.
    Roles(String),
    /// How long to pause someone in a room: 10 min, 1 h, 1 day, 1 week.
    Pause { channel: String, member: String },
    /// Ban from a room, with or without wiping their last 24 hours.
    BanRoom { channel: String, member: String },
    ClipOptions,
    OverlayOptions,
    ShareSound,
    MuteSpace(String),
    MuteRoom(String),
    /// Which folder of the rail a server goes in.
    SpaceToFolder(String),
}

#[derive(Debug, Clone)]
pub struct OpenMenu {
    pub tag: String,
    pub kind: MenuKind,
    pub anchor: MenuAnchor,
    pub prefer_above: bool,
    pub sub: Option<MenuSub>,
    pub sub_seq: u64,
    pub armed_confirm: Option<String>,
    scroll: gpui::ScrollHandle,
    pub parent_bounds: AnchorBoundsSlot,
    pub sub_anchor_bounds: AnchorBoundsSlot,
    pub sub_flyout_bounds: AnchorBoundsSlot,
    pub sub_hover_seq: u64,
    pub sub_card_hovered: bool,
    pub sub_trigger_hovered: bool,
    pub sub_close_scheduled: bool,
    pub sub_close_fast: bool,
    pub sub_pending_hover: Option<MenuSub>,
    pub sub_last_trigger_pos: Option<Point<Pixels>>,
}

impl OpenMenu {
    pub fn new(tag: String, kind: MenuKind, anchor: MenuAnchor, prefer_above: bool) -> Self {
        Self {
            tag,
            kind,
            anchor,
            prefer_above,
            sub: None,
            sub_seq: 0,
            armed_confirm: None,
            scroll: gpui::ScrollHandle::new(),
            parent_bounds: new_anchor_slot(),
            sub_anchor_bounds: new_anchor_slot(),
            sub_flyout_bounds: new_anchor_slot(),
            sub_hover_seq: 0,
            sub_card_hovered: false,
            sub_trigger_hovered: false,
            sub_close_scheduled: false,
            sub_close_fast: false,
            sub_pending_hover: None,
            sub_last_trigger_pos: None,
        }
    }

    /// Whether this row was clicked once and waits for the second click.
    fn armed(&self, key: &str) -> bool {
        self.armed_confirm.as_deref() == Some(key)
    }
}

/// Render the currently active anchored context menu / popover with full click-outside backdrop
/// and exact layout-measured, viewport-clamped placement.
pub fn render_open_menu(
    app: &mut RooftopApp,
    t: ThemeTokens,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> Option<AnyElement> {
    let menu = app.open_menu.clone()?;
    // The pins panel belongs to the room or conversation shown, or to an open bubble: gone with it.
    if let MenuKind::Pins { is_dm, target } = &menu.kind {
        let shown = match &app.active_view {
            crate::ui::ActiveView::Dm { with } => *is_dm && with == target,
            crate::ui::ActiveView::Room { channel_id, .. } => !*is_dm && channel_id == target,
            _ => false,
        };
        if !shown && !(*is_dm && app.dm_dock.is_open(target)) {
            app.close_menu();
            return None;
        }
    }
    let w = Words::new(app.store.lang);
    let vp = window.viewport_size();
    let vp_w: f32 = vp.width.into();
    let vp_h: f32 = vp.height.into();

    let card_w: f32 = match &menu.kind {
        MenuKind::Status | MenuKind::Member { .. } | MenuKind::Friend(_) | MenuKind::ConnectionInfo => 272.0,
        MenuKind::DockTools | MenuKind::Invite(_) | MenuKind::DmInviteRoom(_) => 276.0,
        MenuKind::DockMic | MenuKind::DockHead => 296.0,
        MenuKind::StreamViewers { .. } => 264.0,
        MenuKind::ChatInput(_) => 214.0,
        MenuKind::RoomSwitch => 304.0,
        MenuKind::SpaceMenu(_) | MenuKind::DiscoverPlace { .. } | MenuKind::SpaceFolder(_) => 244.0,
        MenuKind::ChatStyle(_) => 388.0,
        MenuKind::ClipVolume => 236.0,
        MenuKind::TranslateLang => 336.0,
        MenuKind::DraftTranslateLang(_) => 336.0,
        MenuKind::AppLang => 240.0,
        MenuKind::RoomNotify(_) => 252.0,
        MenuKind::Pins { .. } => 420.0,
        MenuKind::Event(_) => 212.0,
        _ => 256.0,
    };
    let max_w = (vp_w - 2.0 * MENU_MARGIN).max(180.0);
    let max_h = compute_menu_max_height(menu.anchor, menu.prefer_above, vp_h);

    let member_menu = matches!(menu.kind, MenuKind::Member { .. });
    let max_h = if member_menu { member_height(max_h, vp_h) } else { max_h };
    let card = menu_surface(t)
        .w(px(card_w.min(max_w)))
        .max_h(px(max_h))
        .id("rooftop-menu-card")
        .when(member_menu, |card| card.track_scroll(&menu.scroll))
        .overflow_y_scroll()
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation());

    let card = fill_root(app, card, &menu, w, t, cx);

    let menu_seq = app.menu_open_seq;
    let slide_dir = if menu.prefer_above { 5.0_f32 } else { -5.0_f32 };
    let parent_wrap = div()
        .relative()
        .on_mouse_move(cx.listener(|this, ev: &gpui::MouseMoveEvent, _, cx| {
            this.on_menu_parent_mouse_move(ev.position, cx);
        }))
        .child(card)
        .when(member_menu, |wrap| wrap.child(crate::ui::scrollbar::overlay_scrollbar_always(
            "member-menu", menu.scroll.clone(), t, app, cx.entity().downgrade(),
        )))
        .child(track_anchor_bounds(menu.parent_bounds.clone()))
        .child(track_overlay_cutout(app.overlay_cutouts.clone(), 14.0));
    let animated_card = div()
        .child(parent_wrap)
        .with_animation(("menu-in", menu_seq), motion::anim_menu_in(), move |el, d| {
            el.opacity(d).relative().top(px(slide_dir * (1.0 - d)))
        })
        .into_any_element();

    let submenu_el = menu.sub.as_ref().map(|sub| {
        let sub_w = submenu_card_width(sub).min(max_w);
        let sub_max_h = (vp_h - 2.0 * MENU_MARGIN).max(120.0);
        let sub_card = menu_surface(t)
            .w(px(sub_w))
            .max_h(px(sub_max_h))
            .id("rooftop-submenu-card")
            .overflow_y_scroll()
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation());
        let sub_card = fill_sub(app, sub_card, sub, w, t, cx);
        let sub_seq = menu.sub_seq;
        let sub_wrap = div()
            .id("rooftop-submenu-wrap")
            .relative()
            .on_hover(cx.listener(|this, hovered: &bool, _, _| {
                this.set_menu_sub_card_hovered(*hovered);
            }))
            .child(sub_card)
            .child(track_anchor_bounds(menu.sub_flyout_bounds.clone()))
            .child(track_overlay_cutout(app.overlay_cutouts.clone(), 14.0));
        let animated_sub = div()
            .child(sub_wrap)
            .with_animation(("submenu-in", sub_seq), motion::anim_menu_in(), |el, d| {
                el.opacity(d)
            })
            .into_any_element();
        AnchoredSubmenu {
            child: animated_sub,
            parent_bounds: menu.parent_bounds.clone(),
            row_bounds: menu.sub_anchor_bounds.clone(),
            fallback_anchor: menu.anchor,
        }
        .into_any_element()
    });

    Some(
        div()
            .id("menu-backdrop")
            .occlude()
            .absolute()
            .inset_0()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _, _, cx| {
                    cx.stop_propagation();
                    this.close_menu();
                    cx.notify();
                }),
            )
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(|this, _, _, cx| {
                    cx.stop_propagation();
                    this.close_menu();
                    cx.notify();
                }),
            )
            .child(
                AnchoredMenu {
                    child: animated_card,
                    anchor: menu.anchor,
                    prefer_above: menu.prefer_above,
                }
                .into_any_element(),
            )
            .when_some(submenu_el, |el, sub| el.child(sub))
            .into_any_element(),
    )
}

fn submenu_card_width(sub: &MenuSub) -> f32 {
    match sub {
        MenuSub::Roles(_) | MenuSub::OverlayOptions => 248.0,
        MenuSub::MoveMember(_) | MenuSub::ShareSound => 240.0,
        MenuSub::BanRoom { .. } | MenuSub::ClipOptions => 268.0,
        MenuSub::Pause { .. } | MenuSub::MuteSpace(_) | MenuSub::MuteRoom(_) | MenuSub::SpaceToFolder(_) => 216.0,
    }
}

/// The rows of a cascading side-flyout submenu.
fn fill_sub(
    app: &RooftopApp,
    card: Card,
    sub: &MenuSub,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    match sub {
        MenuSub::MoveMember(id) => moderation::move_to(app, card, id, w, t, cx),
        MenuSub::Roles(id) => moderation::roles_sub(app, card, id, w, t, cx),
        MenuSub::Pause { channel, member } => moderation::pause_for(card, channel, member, w, t, cx),
        MenuSub::BanRoom { channel, member } => moderation::ban_from(card, channel, member, w, t, cx),
        MenuSub::ClipOptions => tools::clip_options(app, card, w, t, cx),
        MenuSub::OverlayOptions => tools::overlay(app, card, w, t, cx),
        MenuSub::ShareSound => stream::share_sound(app, card, w, t, cx),
        MenuSub::MuteSpace(slug) => space::mute_space_sub(card, slug, w, t, cx),
        MenuSub::SpaceToFolder(slug) => space_folder::to_folder_sub(app, card, slug, w, t, cx),
        MenuSub::MuteRoom(cid) => room::mute_room_sub(card, cid, w, t, cx),
    }
}

/// The rows of the parent menu card.
fn fill_root(
    app: &RooftopApp,
    card: Card,
    menu: &OpenMenu,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let share_sound = w.t("Son du partage", "Stream audio");
    match &menu.kind {
        MenuKind::Status => status::status(app, card, w, t, cx),
        MenuKind::Friend(id) => friend::friend(app, card, id, menu, w, t, cx),
        MenuKind::FriendAsk(id) => friend::ask_received(app, card, id, w, t, cx),
        MenuKind::FriendAsked(id) => friend::ask_sent(app, card, id, w, t, cx),
        MenuKind::Room(id) => room::room(app, card, id, menu, w, t, cx),
        MenuKind::RoomSwitch => switcher::switcher(app, card, w, t, cx),
        MenuKind::Category(id) => space::category(app, card, id, w, t, cx),
        MenuKind::SpaceMenu(slug) => space::space(app, card, slug, w, t, cx),
        MenuKind::DiscoverPlace { slug, name } => space::leave(card, slug, name, w, t, cx),
        MenuKind::SpaceFolder(id) => space_folder::folder(app, card, id, w, t, cx),
        MenuKind::Message { is_dm, target, msg_id, file_id } => {
            message::message(app, card, *is_dm, target, *msg_id, file_id.as_deref(), w, t, cx)
        }
        MenuKind::Image { url, mime } => {
            message::image_menu(card, url, mime.as_deref(), w, t, cx)
        }
        MenuKind::Member { member_id, channel_id } => {
            member::member(app, card, member_id, channel_id, menu, w, t, cx)
        }
        MenuKind::DockMic => dock::microphone(app, card, w, t, cx),
        MenuKind::DockHead => dock::headphones(app, card, w, t, cx),
        MenuKind::DockCam => camera::camera(app, card, w, t, cx),
        MenuKind::DockTools => tools::tools(app, card, w, t, cx),
        MenuKind::ConnectionInfo => connection::connection(app, card, w, t),
        MenuKind::Invite(room) => invite::invite(app, card, room, w, t, cx),
        MenuKind::DmInviteRoom(id) => invite::choose_room(app, card, id, w, t, cx),
        MenuKind::Sound(file) => sounds::sound(app, card, file, menu, w, t, cx),
        MenuKind::EntranceSound => sounds::entrance(app, card, w, t, cx),
        MenuKind::ClipVolume => sounds::clip_volume(app, card, w, t, cx),
        MenuKind::StreamTile(peer) => stream::stream(app, card, peer, w, t, cx),
        MenuKind::ShareSound => stream::share_sound(app, card.child(menu_sec(share_sound, t)), w, t, cx),
        MenuKind::StreamViewers { streamer_id } => viewers::viewers(app, card, streamer_id, w, t, cx),
        MenuKind::ChatInput(at) => composer::writing(app, card, at, w, t, cx),
        MenuKind::TranslateLang => composer::chat_language(app, card, w, t, cx),
        MenuKind::WritingMore(at) => composer::more(app, card, at, w, t, cx),
        MenuKind::DraftTranslateLang(at) => composer::reply_language(app, card, at, w, t, cx),
        MenuKind::ChatStyle(at) => chat_style::chat_style(app, card, at, w, t, cx),
        MenuKind::AppLang => language::app_language(app, card, w, t, cx),
        MenuKind::RoomNotify(id) => room::room_notify(app, card, id, w, t, cx),
        MenuKind::Pins { is_dm, target } => pins::pins(app, card, *is_dm, target, w, t, cx),
        MenuKind::Event(id) => event::event(app, card, id, w, t, cx),
    }
}

fn member_height(available: f32, viewport: f32) -> f32 {
    available.min(viewport * 0.75).min(560.)
}

#[test]
fn member_menu_leaves_space_around_the_scrollable_actions() {
    assert_eq!(member_height(1060., 1080.), 560.);
    assert_eq!(member_height(580., 600.), 450.);
    assert_eq!(member_height(220., 600.), 220.);
}
