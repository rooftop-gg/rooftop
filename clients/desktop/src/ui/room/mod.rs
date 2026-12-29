use gpui::{
    AnimationExt, AnyElement, App, BoxShadow, Bounds, Context, CursorStyle, DispatchPhase, Element,
    ElementId, Entity, Focusable, FontStyle, FontWeight, GlobalElementId, HighlightStyle, Hitbox,
    HitboxBehavior, Hsla, InspectorElementId, IntoElement, LayoutId, MouseButton, MouseDownEvent,
    MouseMoveEvent, MouseUpEvent, ObjectFit, Pixels, RenderImage, SharedString,
    StrikethroughStyle, StyledText, UnderlineStyle, Window, div, img, point, prelude::*, px, rgb,
    rgba,
};
use chrono::{Datelike, Timelike};
use std::{
    ops::Range,
    rc::Rc,
    sync::{Arc, atomic::Ordering},
};

use crate::{
    assets::{brand_svg, icon},
    i18n::Words,
    protocol::{FileRef, PlayedSound, Reaction, ReplyRef},
    theme::ThemeTokens,
    ui::{
        ActiveView, BoardTab, ModalKind, RooftopApp, names_list,
        a11y::{self, TipButton},
        chrome::{Avatar, AvatarStatus, render_avatar, render_bot_badge, render_official_avatar, render_official_badge, render_official_trust_banner, render_team_badge},
        dm_panel::{
            DM_READING_COLUMN_MAX_W, collapse_long_message, compute_dm_bubble_max_width,
            dm_info_panel_effective_open, dm_mine_bubble_colors, render_dm_info_overlay_wrap,
            With, render_info_panel, toggle_expanded_long_msg,
        },
        menu::{MenuKind, new_anchor_slot, track_anchor_bounds},
        motion,
        sidebar::{space_initial_of, space_tint_of},
        stream_view::{self, StreamCell, StreamMode},
        styled_text_input, tooltip_pill,
    },
};

// The room's pieces, one file each. Their functions are room's own names, as before the split.
mod attachments;
mod audio_cards;
pub(in crate::ui) use audio_cards::format_clip_clock;
mod cards;
mod chat_column;
mod chat_line;
mod chat_scroll;
mod composer;
mod dm_head;
mod dock;
mod empty_states;
mod no_conversation;
mod format;
mod highlights;
mod inbox;
mod rich_text;
mod room_frame;
mod room_head;
mod search;
mod sound_bubbles;
mod stage;
mod stream_text;
mod switcher;
mod voice_stage;
#[cfg(test)]
pub(crate) use voice_stage::compute_cam_grid_tile_size;
pub(super) use attachments::render_file_attachments;
use attachments::*;
use audio_cards::*;
use cards::*;
use chat_column::*;
use chat_line::*;
use chat_scroll::*;
use composer::*;
use dm_head::*;
use dock::*;
use empty_states::*;
use format::*;
use highlights::*;
pub(in crate::ui) use highlights::word_range_at;
use rich_text::*;
use room_frame::*;
use room_head::*;
use sound_bubbles::*;
use stage::*;
use stream_text::*;
use voice_stage::*;
pub(crate) use format::local_date_and_hhmm;
pub(super) use format::format_bytes;
pub(super) use format::is_jumbo_emoji;
pub(super) use format::is_gif_url;
pub(in crate::ui) use format::{line_cards, line_gif, LineCards};
use cards::extract_preview_url;
pub(in crate::ui) use chat_line::OutboxAnnouncer;
pub(in crate::ui) use chat_column::{ChatColumnCache, render_dm_dock_thread};
pub use no_conversation::{FriendsFilter, render_no_conversation};
#[cfg(test)]
pub(super) use no_conversation::friends_for;
pub use switcher::render_switcher;
pub use inbox::render_inbox_popover;
pub use search::render_msg_search;

const GROUP_GAP_MS: u64 = 7 * 60 * 1000;

/// Unified internal message view model so Room messages & DM notes render with 100% identical ISO UI.
struct UnifiedMsg {
    id: u64,
    author_id: String,
    author_name: String,
    author_color: gpui::Rgba,
    avatar: crate::assets::ResolvedAvatar,
    is_official: bool,
    is_rooftop_team: bool,
    is_bot: bool,
    text: String,
    at: u64,
    is_mine: bool,
    wizz: bool,
    call_event: bool,
    call_duration_sec: Option<u64>,
    call_missed: bool,
    sound: Option<PlayedSound>,
    system_event: Option<crate::protocol::SystemEvent>,
    reply: Option<ReplyRef>,
    /// A room reply that does not tell the one it answers.
    quiet: bool,
    files: Vec<FileRef>,
    reactions: Vec<Reaction>,
    embeds: Vec<crate::protocol::WebhookEmbed>,
    webhook: Option<crate::protocol::WebhookMeta>,
    /// Its author changed its words: « (modifié) » beside its time.
    edited: bool,
    edited_at: u64,
    persona: Option<crate::profiles::MessagePersona>,
    /// It came encrypted, readable here or not: nothing of its links is loaded by itself (`line_cards`).
    encrypted: bool,
    e2ee_unreadable: Option<rooftop_core::e2ee_store::E2eeUnreadableReason>,
}

/// Whether a room's text can fold now, from the button at the right of the top bar, and whether it is folded: only
/// beside a stage one is in, a window wide enough to set the text beside it (narrower, only to bring folded text
/// back), no stream watched large.
/// Switch the chat composer to a spacious 2-row layout (100% full-width text input on top,
/// balanced compact action toolbar below) whenever keeping the buttons inline would leave
/// less than 220 px of typing space.
pub fn composer_should_stack(chat_col_w: f32, visible_btns: usize, btn_sz: f32) -> bool {
    let inner_w = (chat_col_w - 48.0).max(0.0);
    let toolbar_w = (visible_btns as f32) * btn_sz
        + (visible_btns.saturating_sub(1) as f32) * 4.0;
    (inner_w - toolbar_w) < 220.0
}

#[cfg(test)]
mod tests_composer {
    use super::composer_should_stack;

    #[test]
    fn narrow_room_chat_stacks_composer_to_preserve_typing_width() {
        // Side-by-side 1/3 room chat column (340-460 px) with 6 buttons must ALWAYS stack so typing gets full width.
        assert!(composer_should_stack(340.0, 6, 34.0));
        assert!(composer_should_stack(420.0, 6, 34.0));
        assert!(composer_should_stack(460.0, 6, 34.0));
        // Wide full-screen DM or read-only room (600+ px) stays on one sleek inline row.
        assert!(!composer_should_stack(600.0, 6, 34.0));
        assert!(!composer_should_stack(520.0, 4, 34.0));
    }
}

pub fn render_room_or_dm(
    app: &mut RooftopApp,
    t: ThemeTokens,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let vp_w: f32 = window.viewport_size().width.into();
    // Fullscreen folds the rooms panel away (see the shell in `mod.rs`); a stream put big does not.
    let left_w = if app.focused_stream(StreamMode::Fullscreen).is_some() {
        0.0
    } else if app.column_folded() {
        60.0
    } else {
        // The rail (60) and the column (264).
        match (&app.active_view, app.left_tab) {
            (ActiveView::Dm { .. } | ActiveView::Place, crate::ui::LeftTab::Friends) => 324.0,
            (ActiveView::Room { .. } | ActiveView::Place, crate::ui::LeftTab::Rooms) => 324.0,
            _ => 60.0,
        }
    };
    let ws_w = (vp_w - left_w).max(300.0);
    // Sentences for screen readers are only built while one is listening.
    let a11y_on = window.is_a11y_active();

    let (is_dm, target_id, read_only, title, topic_opt) = room_identity(app, w);

    let in_this_call = app.active_voice_channel.as_deref() == Some(target_id.as_str())
        && (is_dm == app.active_voice_is_home);
    let is_universal_lobby = app.is_viewing_universal_lobby();
    let muted = app.audio_shared.muted.load(Ordering::Relaxed);
    let deafened = app.audio_shared.is_deafened();
    let out_fps = app.video_stats.outbound_fps.load(Ordering::Relaxed);
    let in_fps = app.video_stats.inbound_fps.load(Ordering::Relaxed);
    let is_recording = app.recorder.is_recording();
    let rec_secs = app.recorder.duration_secs();

    let id_for_wizz = target_id.clone();
    let id_for_dmcall = target_id.clone();
    // A call under way in this conversation, declined or missed: it is joined, not called again.
    let call_open = if is_dm { super::joinable_call(&app.home_calls, &target_id, in_this_call) } else { 0 };
    let title_for_empty = title.clone();

    // ---- Room / DM Top Header (52px) ----
    let dm_friend = dm_friend_of(app, is_dm, &target_id);
    let dm_group = if is_dm && crate::home::is_group_id(&target_id) {
        app.dm_groups.iter().find(|g| g.id == target_id).cloned()
    } else {
        None
    };
    let is_official_dm = dm_friend.as_ref().is_some_and(|f| f.official);
    let dm_typing_names = if is_dm {
        app.typing_names_for(&target_id)
    } else {
        Vec::new()
    };

    let header_left = dm_header_identity(app, t, w, &dm_friend, &dm_group, dm_typing_names, cx);

    let dm_info_available =
        is_dm && !is_official_dm && !in_this_call && (dm_friend.is_some() || dm_group.is_some());
    let dm_info_open =
        dm_info_available && dm_info_panel_effective_open(app.store.dm_info_panel, vp_w);
    let active_room_for_dminvite = if is_dm && !is_official_dm && !app.active_voice_is_home {
        app.active_voice_channel.clone().filter(|cid| {
            app.channels
                .iter()
                .find(|c| &c.id == cid)
                .map(|c| {
                    !app.is_afk_channel(c)
                        && (c.no_invite != Some(true) || app.can_manage_room(c))
                })
                .unwrap_or(true)
        })
    } else {
        None
    };
    let has_invitable_rooms = is_dm
        && !is_official_dm
        && active_room_for_dminvite.is_none()
        && matches!(app.conn_status, crate::net::ConnStatus::Online)
        && app.channels.iter().any(|c| {
            !app.is_afk_channel(c)
                && (c.no_invite != Some(true) || app.can_manage_room(c))
        });

    let header = render_dm_header(
        app,
        t,
        w,
        ws_w,
        &target_id,
        is_dm,
        in_this_call,
        id_for_dmcall,
        call_open,
        &dm_group,
        is_official_dm,
        header_left,
        dm_info_available,
        dm_info_open,
        active_room_for_dminvite,
        has_invitable_rooms,
        cx,
    );

    // ---- Left of the text: the voice stage (live voice rooms, active DM calls) or, viewing a voice room without
    // being in its voice, one peek card with who is there, what plays (Watch Together, Radio) and « Rejoindre ».
    // Strict separation: text channels show full-width chat; voice channels show ONLY voice/stage (never embedded chat).
    let is_text_only_room = !is_dm && app.is_text_only_channel(&target_id);
    let LeftPanes { stage: show_stage, peek: show_peek } = if is_text_only_room {
        LeftPanes { stage: false, peek: false }
    } else {
        room_left_panes(is_dm, read_only, in_this_call)
    };
    // Watching a room's video while reading it: the video sits in that card, and can still go fullscreen.
    let peek_watch_video = show_peek
        && app
            .channels
            .iter()
            .find(|c| c.id == target_id)
            .is_some_and(|c| app.is_watch_stage_visible(c));
    let fullscreen_peer = app
        .focused_stream(StreamMode::Fullscreen)
        .filter(|peer| show_stage || (peek_watch_video && *peer == crate::watch::WATCH_STREAM_KEY))
        .map(str::to_string);
    let is_fullscreen_active = fullscreen_peer.is_some();
    // « Mettre en grand »: the stream large, the other streams and the people below it.
    let big_peer = app
        .focused_stream(StreamMode::Big)
        .filter(|_| show_stage)
        .map(str::to_string);
    let show_left = show_stage || show_peek;
    // Strict separation: voice channels never show an embedded text chat panel.
    let show_chat = if is_dm {
        !is_fullscreen_active
    } else {
        is_text_only_room
    };
    // Keep Stage >= 376px side-by-side so the 322-361px Voice Dock NEVER clips `dock-leave`! In a window too small
    // for that beside the column, the stage takes what is left and the dock goes on two lines.
    let stage_min_w = 376.0_f32.min(ws_w);
    let stacked_room =
        !is_fullscreen_active && show_left && show_chat && ws_w < 720.0;
    let flush_space = !is_fullscreen_active && !stacked_room;
    // Never stack a 5th members column beside the voice stage + chat; keep it strictly for text channels.
    let members_panel_fits = !is_dm && !show_left && !stacked_room && ws_w >= 720.0;
    // Responsive horizontal split on Desktop, user-adjustable via the center handle,
    // and clean vertical stack when viewport width < 720px!
    let live_chat_w = if show_left && show_chat && !stacked_room {
        clamp_room_chat_width(ws_w, stage_min_w, app.store.room_chat_width)
    } else {
        ws_w
    };
    // The private messages' dock stands left of the room's text (`dm_dock.rs`).
    if !is_dm && show_left && show_chat && !stacked_room {
        app.dm_dock_right = live_chat_w + 24.0;
    }
    let stage_w = if stacked_room || !show_chat {
        ws_w
    } else {
        (ws_w - live_chat_w - 36.0).max(stage_min_w)
    };
    let current_channel = if !is_dm {
        app.channels.iter().find(|c| c.id == target_id).cloned()
    } else {
        None
    };
    let show_dm_info = dm_info_open && !is_fullscreen_active && show_chat;
    let dm_info_docked = show_dm_info && ws_w >= 1040.0;
    let dm_info_overlay = show_dm_info && !dm_info_docked;
    let dm_chat_avail_w = if !is_dm {
        live_chat_w
    } else if show_left && !stacked_room {
        live_chat_w
    } else if dm_info_docked {
        (ws_w - 308.0).max(320.0)
    } else {
        ws_w
    };
    let dm_bubble_max_w = compute_dm_bubble_max_width(dm_chat_avail_w);
    let effective_chat_w = if is_dm {
        dm_bubble_max_w
    } else {
        let members_w = if members_panel_fits && app.store.members_panel && !is_fullscreen_active {
            248.0
        } else {
            0.0
        };
        (dm_chat_avail_w - members_w).max(200.0)
    };
    let dm_width_bucket = (effective_chat_w / 24.0).round() as u16;
    let rc = RoomCtx {
        t,
        w,
        a11y_on,
        is_dm,
        target_id: &target_id,
        title: &title,
        topic_opt: &topic_opt,
        in_this_call,
        is_universal_lobby,
        muted,
        deafened,
        out_fps,
        in_fps,
        is_recording,
        rec_secs,
        dm_group: &dm_group,
        is_official_dm,
        is_text_only_room,
        show_stage,
        fullscreen_peer: &fullscreen_peer,
        is_fullscreen_active,
        big_peer: &big_peer,
        show_left,
        show_chat,
        stage_min_w,
        stacked_room,
        flush_space,
        members_panel_fits,
        live_chat_w,
        stage_w,
        current_channel: &current_channel,
        dm_bubble_max_w,
        dm_chat_avail_w,
        dm_width_bucket,
        ws_w,
        show_peek,
        peek_watch_video,
        show_dm_info,
        dm_info_docked,
        dm_info_overlay,
    };

    // ---- The room's head, at the top of its stage (option E, 11 Dec. 2026): no bar over the room any more.
    // Line 1, the room's name, green while one talks in it. Line 2, small and grey: « 4 en vocal · + Ajouter un sujet »
    // (the count its own element, easy to take away; a topic written takes the place of « + Ajouter un sujet »).
    // « Inviter » at the right; a narrow stage keeps its icon (« Inviter dans Général » in its tip) and « + Sujet ».
    let mut room_head: Option<AnyElement> = (!is_dm && !is_fullscreen_active).then(|| render_room_head(
        app,
        &rc,
        cx,
    ));

    let (stage_el, compact_dock_el) = if show_stage {
        render_voice_stage(app, &rc, &mut room_head, cx)
    } else {
        (None, None)
    };

    // ---- Unified Chat Sheet (DM & Room) ----
    let chat_el = if show_chat {
        render_chat_column(app, &rc, id_for_wizz, title_for_empty, window, cx)
    } else {
        None
    };

    assemble_room_or_dm(
        app,
        &rc,
        dm_friend,
        header,
        room_head,
        stage_el,
        compact_dock_el,
        chat_el,
        cx,
    )
}

/// What sits left of a room's or a conversation's text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct LeftPanes {
    /// The voice stage: seats, streams, the dock.
    stage: bool,
    /// Reading a room without being in its voice: who is there, what plays and « Rejoindre », in one card.
    peek: bool,
}

/// One card at most left of the text. A room read from outside its voice always shows the reading card, Watch
/// Together or Radio included (they play inside it): stage and card side by side made three panels with the text.
fn room_left_panes(is_dm: bool, read_only: bool, in_this_call: bool) -> LeftPanes {
    if is_dm {
        LeftPanes { stage: in_this_call, peek: false }
    } else {
        LeftPanes { stage: !read_only, peek: read_only }
    }
}

/// Clamp the room chat width so both the vocal stage (`>= stage_min_w`) and chat (`>= 280px`) remain legible.
pub fn clamp_room_chat_width(ws_w: f32, stage_min_w: f32, saved: Option<f32>) -> f32 {
    let min_chat: f32 = 280.0;
    let max_chat = (ws_w - stage_min_w - 36.0).max(min_chat).min(760.0);
    let desired = saved.unwrap_or_else(|| (ws_w * 0.34).clamp(340.0, 460.0));
    desired.clamp(min_chat, max_chat)
}

struct SeatInfo {
    id: String,
    name: String,
    mood: Option<String>,
    speaking: bool,
    sound_cue: Option<crate::ui::ActiveSoundCue>,
    muted: bool,
    deafened: bool,
    server_deafened: bool,
    live: bool,
    reconnecting: bool,
    cut: bool,
    is_self: bool,
    is_host: bool,
    is_listener: bool,
    name_color: gpui::Rgba,
    avatar: Option<Arc<RenderImage>>,
    cam_image: Option<Arc<RenderImage>>,
}

/// What the room's pieces read from the frame that draws them (`render_room_or_dm`), worked out once per frame.
struct RoomCtx<'a> {
    t: ThemeTokens,
    w: Words,
    a11y_on: bool,
    is_dm: bool,
    target_id: &'a String,
    title: &'a String,
    topic_opt: &'a Option<String>,
    in_this_call: bool,
    is_universal_lobby: bool,
    muted: bool,
    deafened: bool,
    out_fps: u32,
    in_fps: u32,
    is_recording: bool,
    rec_secs: u64,
    dm_group: &'a Option<crate::home::DmGroup>,
    is_official_dm: bool,
    is_text_only_room: bool,
    show_stage: bool,
    fullscreen_peer: &'a Option<String>,
    is_fullscreen_active: bool,
    big_peer: &'a Option<String>,
    show_left: bool,
    show_chat: bool,
    stage_min_w: f32,
    stacked_room: bool,
    flush_space: bool,
    members_panel_fits: bool,
    live_chat_w: f32,
    stage_w: f32,
    current_channel: &'a Option<crate::protocol::Channel>,
    dm_bubble_max_w: f32,
    dm_chat_avail_w: f32,
    dm_width_bucket: u16,
    ws_w: f32,
    show_peek: bool,
    peek_watch_video: bool,
    show_dm_info: bool,
    dm_info_docked: bool,
    dm_info_overlay: bool,
}

/// What the thread's rows need from the frame that built them (`render_room_or_dm`).
struct ChatCtx {
    t: ThemeTokens,
    w: Words,
    a11y_on: bool,
    is_dm: bool,
    dm_bubble_max_w: f32,
    chat_media_max_w: f32,
    target_id: String,
    text_channel_id: String,
    my_id_for_rx: Option<String>,
    my_aliases: Rc<Vec<String>>,
    allow_broad: bool,
    known_mention_names: Rc<Vec<String>>,
    may_delete_others: bool,
    may_edit_mine: bool,
    editing_id: Option<u64>,
    flash_id: Option<u64>,
    unified: Rc<Vec<UnifiedMsg>>,
    rows: Rc<Vec<ChatRow>>,
    pending: Vec<crate::outbox::Pending>,
    style_view: crate::profiles::ChatStyleView,
    /// Every colour a line's words can sit on here (`chat_text_surfaces`): styled text is readable on all.
    text_surfaces: Rc<Vec<u32>>,
    /// Top 3 frecent quick-react emojis computed once per frame for message hover toolbars.
    quick_reacts: Vec<String>,
    /// Selection scope isolating drag-select across main chat and each floating DM dock window.
    selection_scope: crate::ui::MsgSelectionScope,
    /// Prefix for GPUI hover group names so rows in main chat and mini-chat never share a group.
    group_prefix: &'static str,
    /// True inside a 340 px floating DM dock window (compact bubble geometry; omits main-composer Reply/Edit).
    compact_dock: bool,
}

/// One row of the thread. The list (`gpui::list`) draws only the rows on screen (C18).
enum ChatRow {
    /// « Messages plus anciens… » while older lines may come.
    Older,
    Day(chrono::NaiveDate),
    /// The red « NOUVEAU » line.
    Fresh,
    /// `unified[ix]`, grouped under the one above when `follows`.
    Line { ix: usize, follows: bool, hhmm: String },
    /// `pending[ix]`, one of our lines not written yet.
    Pending(usize),
}

/// Which row it is, kept from frame to frame so the list keeps its place and its measures.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ChatRowKey {
    Older,
    Day(i32),
    Fresh,
    Line(u64),
    Pending(String),
}

impl ChatRow {
    /// The row's key and a sum of what sets its height: a new sum has the list measure it again.
    #[allow(clippy::too_many_arguments)]
    fn key(
        &self,
        unified: &[UnifiedMsg],
        readable_reply_texts: &std::collections::HashMap<u64, &str>,
        pending: &[crate::outbox::Pending],
        editing_id: Option<u64>,
        editing_lines_bucket: u8,
        expanded_long: &std::collections::HashSet<(bool, u64)>,
        is_dm: bool,
        dm_width_bucket: u16,
        first: bool,
        last: bool,
        tr_hash: u64,
    ) -> (ChatRowKey, u64) {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (first, last, is_dm, dm_width_bucket, tr_hash).hash(&mut h);
        let key = match self {
            ChatRow::Older => ChatRowKey::Older,
            ChatRow::Day(day) => ChatRowKey::Day(day.num_days_from_ce()),
            ChatRow::Fresh => ChatRowKey::Fresh,
            ChatRow::Line { ix, follows, .. } => {
                let m = &unified[*ix];
                let is_editing = editing_id == Some(m.id);
                (
                    follows,
                    &m.text,
                    m.edited,
                    is_editing,
                    if is_editing { editing_lines_bucket } else { 0 },
                    expanded_long.contains(&(is_dm, m.id)),
                    m.files.len(),
                    m.reply.as_ref().map(|r| {
                        (
                            r.gone,
                            chat_line::resolve_reply_text_indexed(r, readable_reply_texts),
                        )
                    }),
                )
                    .hash(&mut h);
                (
                    m.wizz,
                    m.call_event,
                    m.sound.is_some(),
                    m.system_event.is_some(),
                    m.reactions.len(),
                    m.is_official,
                )
                    .hash(&mut h);
                for rx in &m.reactions {
                    (&rx.emoji, rx.by.len()).hash(&mut h);
                }
                ChatRowKey::Line(m.id)
            }
            ChatRow::Pending(pi) => {
                let one = &pending[*pi];
                (&one.text, one.state, &one.refusal_code, one.refusal_wait, one.reading.len()).hash(&mut h);
                for file in &one.files {
                    (&file.key, file.thumb.is_some(), file.refused.as_deref()).hash(&mut h);
                }
                ChatRowKey::Pending(one.nonce.clone())
            }
        };
        (key, h.finish())
    }
}

/// The address a hidden spoiler answers to when clicked: it shows, it opens nothing.
const SPOILER_LINK: &str = "rooftop-spoiler:";
/// Clickable `#channel` link inside a server message.
const CHANNEL_LINK: &str = "rooftop-channel:";
/// Dynamic `<t:UNIX[:STYLE]>` timestamp pill carrying its full formatted date.
const TIMESTAMP_LINK: &str = "rooftop-ts:";
/// Clickable `@Pseudo` mention link: opens that member's profile.
const MENTION_LINK: &str = "rooftop-mention:";

/// Insert zero-width space (`\u{200B}`) soft-wrap opportunities inside long unbroken non-whitespace
/// tokens (e.g. long Amazon/tracking URLs) so GPUI wraps them inside chat/DM bubbles instead of
/// overflowing horizontally. Breaks are inserted ONLY between adjacent ASCII characters (never
/// inside multi-codepoint emoji ZWJ/flag/skin-tone sequences or combining/Thai clusters).
/// Returns `None` when no token needs soft-wrapping (fast path).
/// Returns `(wrapped, plain_to_wrapped, inserted_breaks)` where `inserted_breaks` stores the exact
/// sorted byte offsets in `wrapped` of every `\u{200B}` WE inserted (distinct from any pre-existing
/// `\u{200B}` in the user's message).
pub(super) fn soft_wrap_long_tokens(plain: &str) -> Option<(String, Vec<usize>, Vec<usize>)> {
    const MAX_UNBROKEN_ASCII: usize = 24;
    let mut needs = false;
    let mut ascii_run = 0usize;
    for ch in plain.chars() {
        if ch.is_ascii() && !ch.is_ascii_whitespace() {
            ascii_run += 1;
            if ascii_run > MAX_UNBROKEN_ASCII {
                needs = true;
                break;
            }
        } else {
            ascii_run = 0;
        }
    }
    if !needs {
        return None;
    }

    let mut out = String::with_capacity(plain.len() + plain.len() / 8);
    let mut map = vec![0usize; plain.len() + 1];
    let mut inserted_breaks: Vec<usize> = Vec::new();
    let mut ascii_run = 0usize;
    let mut since_break = 0usize;
    let mut it = plain.char_indices().peekable();
    while let Some((byte_idx, ch)) = it.next() {
        map[byte_idx] = out.len();
        out.push(ch);
        if !ch.is_ascii() || ch.is_ascii_whitespace() {
            ascii_run = 0;
            since_break = 0;
            continue;
        }
        ascii_run += 1;
        since_break += 1;
        let next_is_non_ws_ascii = it
            .peek()
            .is_some_and(|(_, nc)| nc.is_ascii() && !nc.is_ascii_whitespace());
        if next_is_non_ws_ascii {
            let is_url_sep = matches!(ch, '/' | '?' | '&' | '=' | '%' | '_' | ';' | ',' | '#' | ':');
            if (is_url_sep && since_break >= 4) || (ascii_run >= MAX_UNBROKEN_ASCII && since_break >= 16) {
                inserted_breaks.push(out.len());
                out.push('\u{200B}');
                since_break = 0;
            }
        }
    }
    map[plain.len()] = out.len();
    if inserted_breaks.is_empty() {
        return None;
    }
    Some((out, map, inserted_breaks))
}

/// Convert a byte offset inside `styled`'s display string back to the clean `plain` byte offset,
/// subtracting `prefix_bytes` and ONLY the `\u{200B}` bytes inserted at `inserted_breaks` (preserving
/// any pre-existing `\u{200B}` characters that were already in the user's message).
pub(super) fn display_to_plain_offset(
    inserted_breaks: Option<&[usize]>,
    prefix_bytes: usize,
    raw_idx: usize,
    plain_len: usize,
) -> usize {
    let body_idx = raw_idx.saturating_sub(prefix_bytes);
    let Some(breaks) = inserted_breaks else {
        return body_idx.min(plain_len);
    };
    const ZWS_LEN: usize = '\u{200B}'.len_utf8();
    let mut subtracted = 0usize;
    for &b in breaks {
        if body_idx >= b + ZWS_LEN {
            subtracted += ZWS_LEN;
        } else if body_idx > b {
            subtracted += body_idx - b;
            break;
        } else {
            break;
        }
    }
    body_idx.saturating_sub(subtracted).min(plain_len)
}

#[cfg(test)]
thread_local! {
    /// What each code block card last painted as selected, by message (for the chat bench).
    pub(crate) static CODE_SELECTED: std::cell::RefCell<Vec<(u64, Range<usize>)>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

struct SelectableMessageText {
    id: ElementId,
    scope: crate::ui::MsgSelectionScope,
    msg_id: u64,
    /// Clean copyable text (without decorative inline mIRC prefix/suffix glyphs or soft-wrap ZWS).
    text: SharedString,
    /// Sorted body-relative byte offsets in `styled` where soft-wrap `\u{200B}` breaks were injected.
    inserted_breaks: Option<Arc<Vec<usize>>>,
    /// Byte length of the decorative prefix prepended inside `styled` (0 when unframed).
    prefix_bytes: usize,
    styled: StyledText,
    /// Link byte ranges in `text` (plain) coordinates; mapped back from `styled` when hit-testing.
    links: Arc<Vec<(Range<usize>, String)>>,
    /// True in 1-on-1 DM bubbles so short messages hug their natural text width instead of stretching to max width.
    hug_content: bool,
    /// The message's whole selectable text (`format::shown`), of which `text` is a piece: a message with a list,
    /// a heading or a quote is drawn in several pieces. Selection offsets count in `whole`; `piece` says where
    /// this piece's words lie in it (`[(0, 0)]` for a message drawn whole).
    whole: SharedString,
    piece: Arc<crate::format::Piece>,
    app_entity: Entity<RooftopApp>,
}

impl IntoElement for SelectableMessageText {
    type Element = Self;

    fn into_element(self) -> Self::Element {
        self
    }
}

impl Element for SelectableMessageText {
    type RequestLayoutState = LayoutId;
    type PrepaintState = Hitbox;

    fn id(&self) -> Option<ElementId> {
        Some(self.id.clone())
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _id: Option<&GlobalElementId>,
        inspector_id: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, Self::RequestLayoutState) {
        let (styled_layout_id, _) = self.styled.request_layout(None, inspector_id, window, cx);
        // Wrap in a Flex container node that publishes no `InlineContent::Text` so gpui-ce 0.3
        // never absorbs `self.styled` into an ancestor Block div's inline paragraph (which skips
        // `StyledText`'s own Taffy measurement and makes `layout.index_for_position()` panic).
        let mut style = gpui::Style::default();
        style.display = gpui::Display::Flex;
        style.flex_direction = gpui::FlexDirection::Column;
        if self.hug_content {
            style.max_size.width = gpui::relative(1.0).into();
        } else {
            style.size.width = gpui::relative(1.0).into();
        }
        style.min_size.width = px(0.).into();
        let outer_id = window.request_layout(style, [styled_layout_id], cx);
        (outer_id, styled_layout_id)
    }

    fn prepaint(
        &mut self,
        _id: Option<&GlobalElementId>,
        inspector_id: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        styled_layout_id: &mut Self::RequestLayoutState,
        window: &mut Window,
        cx: &mut App,
    ) -> Self::PrepaintState {
        let child_bounds = window.layout_bounds(*styled_layout_id);
        self.styled
            .prepaint(None, inspector_id, child_bounds, &mut (), window, cx);
        window.insert_hitbox(bounds, HitboxBehavior::Normal)
    }

    fn paint(
        &mut self,
        _id: Option<&GlobalElementId>,
        inspector_id: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        _state: &mut Self::RequestLayoutState,
        hitbox: &mut Self::PrepaintState,
        window: &mut Window,
        cx: &mut App,
    ) {
        self.styled
            .paint(None, inspector_id, bounds, &mut (), &mut (), window, cx);

        let prefix_bytes = self.prefix_bytes;
        let breaks_hover = self.inserted_breaks.as_deref().map(Vec::as_slice);
        let layout = self.styled.layout().clone();
        let on_link = layout
            .index_for_position(window.mouse_position())
            .ok()
            .filter(|&ix| ix >= prefix_bytes)
            .map(|ix| display_to_plain_offset(breaks_hover, prefix_bytes, ix, self.text.len()))
            .is_some_and(|ix| self.links.iter().any(|(r, _)| r.contains(&ix)));
        window.set_cursor_style(
            if on_link {
                CursorStyle::PointingHand
            } else {
                CursorStyle::IBeam
            },
            hitbox,
        );

        let scope = self.scope;
        let msg_id = self.msg_id;
        let piece_down = self.piece.clone();
        let at = move |local: usize| crate::format::piece_to_shown(&piece_down, local);
        let whole_down = self.whole.clone();
        let text_down = self.text.clone();
        let breaks_down = self.inserted_breaks.clone();
        let links_down = self.links.clone();
        let layout_down = layout.clone();
        let hitbox_down = hitbox.clone();
        let app_down = self.app_entity.clone();
        window.on_mouse_event(move |ev: &MouseDownEvent, phase, window, cx| {
            if phase != DispatchPhase::Bubble
                || ev.button != MouseButton::Left
                || !hitbox_down.is_hovered(window)
            {
                return;
            }
            cx.stop_propagation();
            let raw_idx = match layout_down.index_for_position(ev.position) {
                Ok(i) | Err(i) => i,
            };
            let body_idx = display_to_plain_offset(
                breaks_down.as_deref().map(Vec::as_slice),
                prefix_bytes,
                raw_idx,
                text_down.len(),
            );
            let idx = snap_char_boundary(&text_down, body_idx);
            let down_link = layout_down
                .index_for_position(ev.position)
                .ok()
                .filter(|&ok_ix| ok_ix >= prefix_bytes)
                .map(|ok_ix| {
                    display_to_plain_offset(
                        breaks_down.as_deref().map(Vec::as_slice),
                        prefix_bytes,
                        ok_ix,
                        text_down.len(),
                    )
                })
                .and_then(|ok_ix| {
                    links_down
                        .iter()
                        .find(|(r, _)| r.contains(&ok_ix))
                        .map(|(_, u)| u.clone())
                });

            app_down.update(cx, |app, cx| {
                let (anchor_msg_id, anchor_offset, anchor_text, focus_offset, dragging, keep_link) =
                    if ev.click_count == 2 {
                        let (a, b) = word_range_at(&text_down, idx, &links_down);
                        (msg_id, at(a), whole_down.clone(), at(b), false, false)
                    } else if ev.click_count >= 3 {
                        let (a, b) = line_range_at(&text_down, idx);
                        (msg_id, at(a), whole_down.clone(), at(b), false, false)
                    } else if ev.modifiers.shift {
                        if let Some(existing) = app
                            .msg_selection
                            .as_ref()
                            .filter(|s| s.scope == scope)
                        {
                            (
                                existing.anchor_msg_id,
                                existing.anchor_offset,
                                existing.anchor_text.clone(),
                                at(idx),
                                true,
                                false,
                            )
                        } else {
                            (msg_id, at(idx), whole_down.clone(), at(idx), true, false)
                        }
                    } else {
                        (msg_id, at(idx), whole_down.clone(), at(idx), true, true)
                    };

                app.msg_selection = Some(crate::ui::MsgSelection {
                    scope,
                    anchor_msg_id,
                    anchor_offset,
                    anchor_text,
                    focus_msg_id: msg_id,
                    focus_offset,
                    focus_text: whole_down.clone(),
                    dragging,
                    down_pos: ev.position,
                    down_link: if keep_link && ev.click_count == 1 {
                        down_link.clone()
                    } else {
                        None
                    },
                });
                window.focus(&app.root_focus, cx);
                cx.notify();
            });
        });

        let text_move = self.text.clone();
        let whole_move = self.whole.clone();
        let piece_move = self.piece.clone();
        let breaks_move = self.inserted_breaks.clone();
        let layout_move = layout.clone();
        let app_move = self.app_entity.clone();
        window.on_mouse_event(move |ev: &MouseMoveEvent, phase, _window, cx| {
            if phase != DispatchPhase::Bubble {
                return;
            }
            let drag_state = app_move
                .read(cx)
                .msg_selection
                .as_ref()
                .filter(|s| s.dragging && s.scope == scope)
                .map(|s| (s.focus_msg_id, s.focus_offset));
            let Some((cur_focus_id, cur_focus_off)) = drag_state else {
                return;
            };
            // The message is known by its id and the place of this piece in it, never by its words, which may
            // change under the drag (« il y a 10 secondes »).
            let start = crate::format::piece_to_shown(&piece_move, 0);
            let end = crate::format::piece_to_shown(&piece_move, text_move.len());

            let y = ev.position.y;
            let in_band = y >= bounds.top() && y <= bounds.bottom();
            let new_focus = if in_band {
                let raw_idx = match layout_move.index_for_position(ev.position) {
                    Ok(i) | Err(i) => i,
                };
                let body_idx = display_to_plain_offset(
                    breaks_move.as_deref().map(Vec::as_slice),
                    prefix_bytes,
                    raw_idx,
                    text_move.len(),
                );
                let idx = snap_char_boundary(&text_move, body_idx);
                Some((msg_id, crate::format::piece_to_shown(&piece_move, idx)))
            } else if cur_focus_id == msg_id && (start..=end).contains(&cur_focus_off) {
                // Only the piece holding the focus pins it to its start or end: another piece of the same
                // message, above or below the pointer, would otherwise drag the focus to its own end.
                if y < bounds.top() {
                    Some((msg_id, start))
                } else {
                    Some((msg_id, end))
                }
            } else {
                None
            };

            let Some((next_id, next_off)) = new_focus else {
                return;
            };
            if next_id == cur_focus_id && next_off == cur_focus_off {
                return;
            }
            app_move.update(cx, |app, cx| {
                if let Some(sel) = app.msg_selection.as_mut() {
                    if sel.dragging && sel.scope == scope {
                        sel.focus_msg_id = next_id;
                        sel.focus_offset = next_off;
                        sel.focus_text = whole_move.clone();
                        cx.notify();
                    }
                }
            });
        });

        let app_up = self.app_entity.clone();
        window.on_mouse_event(move |ev: &MouseUpEvent, phase, _window, cx| {
            if phase != DispatchPhase::Bubble || ev.button != MouseButton::Left {
                return;
            }
            let is_dragging = app_up
                .read(cx)
                .msg_selection
                .as_ref()
                .is_some_and(|s| s.dragging);
            if !is_dragging {
                return;
            }
            app_up.update(cx, |app, cx| {
                if let Some(sel) = app.msg_selection.as_mut() {
                    if sel.dragging {
                        sel.dragging = false;
                        let dx: f32 = (ev.position.x - sel.down_pos.x).into();
                        let dy: f32 = (ev.position.y - sel.down_pos.y).into();
                        let anchor_id = sel.anchor_msg_id;
                        if dx * dx + dy * dy < 16.0
                            && sel.anchor_msg_id == sel.focus_msg_id
                            && sel.anchor_offset == sel.focus_offset
                        {
                            if let Some(url) = sel.down_link.take() {
                                // A spoiler is a « link » that only shows what it hides.
                                if url.starts_with(SPOILER_LINK) {
                                    app.shown_spoilers.insert(anchor_id);
                                } else if let Some(ch_id) = url.strip_prefix(CHANNEL_LINK) {
                                    app.peek_room(ch_id);
                                } else if let Some(full_ts) = url.strip_prefix(TIMESTAMP_LINK) {
                                    app.push_toast(full_ts.to_string());
                                } else if let Some(target_name) = url.strip_prefix(MENTION_LINK) {
                                    app.open_mention_target(target_name, cx);
                                } else if let Some((room, id)) = crate::os_shell::message_link(&url, &app.http.front_url)
                                    && app.channels.iter().any(|c| c.id == room)
                                {
                                    // A link to a message of this place: its room's text, on that line.
                                    app.open_message(&room, id);
                                } else if !crate::os_shell::extract_invites(&url, &app.http.front_url).1.is_empty() {
                                    // An invite left in the words of an encrypted line does what its card does.
                                    app.handle_deep_link(&url, cx);
                                } else {
                                    crate::os_shell::open_external(&url);
                                }
                            }
                        }
                        cx.notify();
                    }
                }
            });
        });
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EmbedProvider {
    YouTube,
    Spotify,
    Twitch,
    X,
    GitHub,
    Generic,
}

impl EmbedProvider {
    fn accent_hex(self, fallback: u32) -> u32 {
        match self {
            EmbedProvider::YouTube => 0xFF3B30,
            EmbedProvider::Spotify => 0x1DB954,
            EmbedProvider::Twitch => 0x9146FF,
            EmbedProvider::X => 0xE7E7EE,
            EmbedProvider::GitHub => 0x8B949E,
            EmbedProvider::Generic => fallback,
        }
    }

    fn label(self, site: Option<&str>) -> String {
        match self {
            EmbedProvider::YouTube => "YouTube".to_string(),
            EmbedProvider::Spotify => "Spotify".to_string(),
            EmbedProvider::Twitch => "Twitch".to_string(),
            EmbedProvider::X => "X".to_string(),
            EmbedProvider::GitHub => "GitHub".to_string(),
            EmbedProvider::Generic => site.unwrap_or("Lien").to_string(),
        }
    }
}

#[cfg(test)]
mod tests;
