//! The window's state: everything the main window holds.
use super::*;

/// Pending history request shape tracked per channel/DM in FIFO order for response matching.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RoomHistoryReq {
    Fresh,
    Older(u64),
    Delta(u64),
}

/// The latest page of a private conversation, asked as an older one: the largest number the server takes (2^53 - 1).
pub(in crate::ui) const OLDER_THAN_ALL: u64 = (1 << 53) - 1;

/// Active post-layout settle guard keeping a jumped-to message centered while GPUI measures rows/media.
#[derive(Clone, Debug)]
pub struct ChatJumpSettle {
    pub conv: String,
    pub key: String,
    pub msg_id: u64,
    pub until: Instant,
    pub frames_left: u8,
}

pub struct RooftopApp {
    pub store: AppStateStore,
    pub http: RooftopHttp,
    pub images: Arc<ImageLibrary>,
    pub sounds: Arc<SoundPlayer>,
    pub inline_video: Arc<crate::inline_video::InlineVideoPlayer>,
    pub recorder: Arc<CallRecorder>,
    pub audio_shared: Arc<AudioShared>,
    pub video_stats: Arc<VideoStats>,

    pub(super) net_cmd_tx: mpsc::UnboundedSender<NetCommand>,
    pub(super) net_evt_rx: mpsc::UnboundedReceiver<NetEvent>,
    pub(super) home_cmd_tx: mpsc::UnboundedSender<HomeCommand>,
    pub(super) home_evt_rx: mpsc::UnboundedReceiver<HomeEvent>,
    pub(super) media_cmd_tx: mpsc::UnboundedSender<MediaCommand>,
    pub(super) media_evt_rx: mpsc::UnboundedReceiver<MediaEvent>,
    pub(super) os_cmd_rx: mpsc::UnboundedReceiver<OsCommand>,
    /// One more each time the account signs in, out or changes (`AccountTx`).
    pub(super) account_gen: Arc<AtomicU64>,
    pub(super) async_tx: mpsc::UnboundedSender<AsyncResult>,
    pub(super) async_rx: mpsc::UnboundedReceiver<AsyncResult>,

    // Editable inputs & scroll/focus/motion coordination
    pub root_focus: FocusHandle,
    /// The thread's lines: a list that draws only the rows on screen (C18).
    pub chat_list: gpui::ListState,
    /// Which conversation `chat_list` holds, its rows as last given, and the text size and language they were measured in.
    pub(super) chat_list_conv: String,
    pub(super) chat_list_rows: std::rc::Rc<Vec<(room::ChatRowKey, u64)>>,
    pub(super) chat_list_style: (u32, bool),
    /// An image or a link card came: rows off screen are measured again.
    pub(super) chat_list_remeasure: bool,
    /// Bounded LRU cache of already-measured `gpui::ListState` instances so A->B->A switches
    /// reuse row measurements in <1ms without re-measuring the thread.
    pub(super) chat_list_lru: HashMap<String, app::chat::scroll::CachedChatList>,
    pub(super) chat_list_lru_seq: u64,
    pub chat_msg_indices: HashMap<u64, usize>,
    /// Per-frame memoization caches for hot render paths (members panel, mention name tables, chat column).
    pub members_panel_cache: Option<sidebar::MembersPanelCache>,
    pub(in crate::ui) mention_names_cache: std::cell::RefCell<app::chat::suggestions::MentionNamesCache>,
    pub(in crate::ui) chat_column_cache: room::ChatColumnCache,
    /// Local date and `HH:MM` of each minute the thread shows, and the time zone they were read in.
    pub chat_clock: (i32, HashMap<u64, Option<(chrono::NaiveDate, String)>>),
    /// The new message a screen reader reads aloud in the open conversation.
    pub chat_announcer: a11y::ChatAnnouncer,
    pub outbox_announcer: room::OutboxAnnouncer,
    pub chat_pinned_bottom: bool,
    /// Per-conversation saved scroll anchor (bounded LRU) preserved across server, room, and DM switches.
    pub(super) chat_scroll_memory: HashMap<String, app::chat::scroll::SavedChatScroll>,
    pub(super) chat_scroll_seq: u64,
    /// Deferred scroll-position restore waiting for the newly switched conversation list to lay out.
    pub(in crate::ui) chat_scroll_restore: Option<app::chat::scroll::PendingChatScrollRestore>,
    /// Per-server vertical scroll offset of the left channel list (bounded LRU).
    pub(super) rooms_scroll_memory: HashMap<String, (f32, u64)>,
    pub(super) rooms_scroll_seq: u64,
    /// Deferred rooms sidebar restore waiting until `rooms_synced && !channels.is_empty()` so
    /// loading frames never clamp the restored offset to 0.
    pub(super) pending_rooms_scroll_restore: Option<(String, f32)>,
    /// Per-server vertical scroll offset of the members sidebar (bounded LRU).
    pub(super) members_scroll_memory: HashMap<String, (f32, u64)>,
    pub(super) members_scroll_seq: u64,
    /// Deferred members sidebar restore applied once the new server's members list arrives.
    pub(super) pending_members_scroll_restore: Option<(String, f32)>,
    /// Per-DM vertical scroll offset of the DM info right panel (bounded LRU).
    pub(super) dm_info_scroll_memory: HashMap<String, (f32, u64)>,
    pub(super) dm_info_scroll_seq: u64,
    pub(super) dm_info_scroll_conv: String,
    pub chat_glide: motion::Glide,
    /// The thread's scrollbar thumb held by the mouse: where in the thumb it was taken, in pixels from its top.
    pub chat_scrollbar_drag: Option<f32>,
    /// The pointer is over the thread's scrollbar: the thumb widens to be taken.
    pub chat_scrollbar_hover: bool,
    pub settings_smooth_scroll: motion::SmoothScroll,
    pub recent_msg_ids: HashSet<u64>,
    /// Single hovered message row across rooms, DMs, and mini-chats (`(group_prefix + target_id, msg_id)`),
    /// ensuring at most one message action toolbar is mounted at any time (zero overlap, zero invisible hit-targets).
    pub hovered_msg: Option<(String, u64)>,
    pub hovered_msg_row_active: bool,
    pub hovered_msg_bridge_active: bool,
    pub hovered_msg_bar_active: bool,
    pub hovered_msg_seq: u64,
    /// Tracks banner URLs that painted a loading placeholder so reveal fades fire once on load (never on refocus/cache hit).
    pub banner_loading_urls: std::cell::RefCell<HashSet<String>>,
    pub banner_reveal_started: std::cell::RefCell<HashMap<String, Instant>>,
    pub menu_open_seq: u64,
    pub modal_open_seq: u64,
    pub(super) last_modal_open: bool,
    pub viewer_zoom: f32,
    pub viewer_pan_x: f32,
    pub viewer_pan_y: f32,
    pub viewer_drag: Option<ViewerDrag>,
    pub viewing: Viewing,
    /// What waits to be asked of the page of the video, and whether it was told that the viewer holds it.
    pub video_page_asks: Vec<String>,
    pub video_page_big: Option<(bool, bool)>,
    pub viewer_save: Option<ViewerSaveState>,
    pub pdf_viewer: crate::pdf_viewer::PdfViewerState,
    pub(super) last_view_key: String,
    pub pending_focus: Option<FocusHandle>,
    /// The field to put the keyboard in as soon as nothing lies over it.
    pub auto_focus_chat: Option<At>,
    pub last_door_step: Option<DoorStep>,
    pub chat_drafts: HashMap<String, String>,
    pub reply_drafts: HashMap<String, ((u64, String, String), Option<bool>)>,
    pub active_draft_key: Option<String>,
    pub email_input: Entity<EditableTextState>,
    pub otp_input: Entity<EditableTextState>,
    pub name_input: Entity<EditableTextState>,
    pub mood_input: Entity<EditableTextState>,
    pub mood_emoji_input: Entity<EditableTextState>,
    pub mood_expiry_choice: String,
    /// What is written in the room or the conversation on screen; each bubble has its own (`dock_writing`).
    pub writing: Writing,
    /// The field over a fullscreen stream: its own words, apart from the composer's draft, files and reply.
    pub stream_say_input: Entity<EditableTextState>,
    pub friend_add_input: Entity<EditableTextState>,
    pub room_name_input: Entity<EditableTextState>,
    pub room_topic_input: Entity<EditableTextState>,
    pub topic_edit_input: Entity<EditableTextState>,
    pub watch_url_input: Entity<EditableTextState>,
    pub watch_picker_room: Option<String>,
    /// Cached remote screen-share hover thumbnails keyed by `"{channel_id}:{member_id}"`.
    pub stream_preview_cache: HashMap<String, (Arc<RenderImage>, Instant)>,
    pub stream_preview_inflight: HashMap<String, u64>,
    /// Currently hovered live stream occupant in the sidebar, anchored to its row bounds.
    pub hovered_live_preview: Option<HoveredLivePreview>,
    pub hovered_live_preview_card: bool,
    pub hovered_live_preview_seq: u64,
    /// Short-lived intent to auto-watch a streamer after clicking their sidebar preview card:
    /// `(server_url, channel_id, member_id, created_at)`. Cleared on cancel/fail/leave/logout or 20s TTL.
    pub pending_preview_watch: Option<(String, String, String, Instant)>,
    pub last_stream_preview_upload: Option<Instant>,
    pub watch_drawer_open: bool,
    pub watch_launcher_radio: bool,
    /// Active planned server restart countdown (visual banner + ElevenLabs FR/EN voice cues).
    pub reboot_notice: Option<RebootCountdownState>,
    /// Rooms where the user explicitly opted into Watch Together (launched or clicked "Watch").
    /// Strictly opt-in: never auto-launches for other members or while peeking outside voice.
    pub watch_joined: HashSet<String>,
    pub last_radio_snap: Option<crate::radio::RadioSnapshot>,
    pub watch_stage_rect: menu::AnchorBoundsSlot,
    pub overlay_cutouts: menu::OverlayCutoutCollector,
    pub inventory: crate::home::InventorySnapshot,
    pub loot_phase: LootPhase,
    pub loot_open_seq: u64,
    pub loot_open_confirmed: bool,
    pub loot_anim_done: bool,
    pub loot_revealed_crate: Option<crate::home::LootCrate>,
    pub loot_scroll: gpui::ScrollHandle,
    pub discover_scroll: gpui::ScrollHandle,
    pub inline_video_embed_url: Option<String>,
    pub inline_video_embed_view: Option<ActiveView>,
    pub inline_video_embed_from_modal: bool,
    pub inline_video_embed_rect: menu::AnchorBoundsSlot,
    /// True when the viewer itself entered OS fullscreen so closing restores windowed state cleanly.
    pub video_viewer_os_fullscreen: bool,
    pub chat_list_rect: menu::AnchorBoundsSlot,
    pub prev_chat_list_rect: Option<gpui::Bounds<gpui::Pixels>>,
    /// How far up from the foot of the window the bar of the text on screen goes, with what it holds: the bubbles stand
    /// above it.
    pub bar_top: std::rc::Rc<std::cell::Cell<f32>>,
    pub video_embed_failed: bool,
    pub video_embed_failed_urls: HashSet<String>,
    pub watch_host: crate::watch::WatchHost,
    pub watch_volume_pct: u8,
    pub watch_muted: bool,
    pub watch_twitch_chat_open: bool,
    pub watch_resync_nonce: u64,
    pub watch_focus_handle: FocusHandle,
    pub watch_last_move_at: Option<Instant>,
    pub watch_last_cdp_pos: (f32, f32),
    pub watch_left_pressed: bool,
    pub gif_input: Entity<EditableTextState>,
    /// Monotonic debounce generation bumped on every `gif_input` edit and on immediate `search_gifs`.
    pub gif_search_seq: u64,
    /// Monotonic generation for the latest in-flight GIF HTTP request (prevents stale `gif_loading`).
    pub gif_in_flight_seq: u64,
    pub emoji_search_input: Entity<EditableTextState>,
    pub feedback_input: Entity<EditableTextState>,
    pub report_detail_input: Entity<EditableTextState>,
    pub report_submitting: bool,
    /// Which connection owns the in-flight report (`Some(true)` = Home DM, `Some(false)` = Room server).
    pub report_submit_is_home: Option<bool>,
    /// Request nonce (`rep-<gen>`) correlating the in-flight report with its `reported` / `ReportRefused` reply.
    pub report_submit_nonce: Option<String>,
    /// Monotonic token for the 8 s report ack timeout so stale timers never clobber a new attempt.
    pub report_submit_gen: u64,
    /// Optional Granola-style quick bullet notes taken during an active voice recording.
    pub device_rename_input: Entity<EditableTextState>,
    pub pair_code_input: Entity<EditableTextState>,
    pub hall_friend_search_input: Entity<EditableTextState>,
    /// Inline search filter inside Home « Salons à découvrir ».
    pub home_search_input: Entity<EditableTextState>,
    /// The search of the place's texts (the magnifier in a room's head): open, its field, what it found.
    pub msg_search_open: bool,
    pub msg_search_open_seq: u64,
    /// Whose messages it looks through: those on screen, or a bubble's.
    pub msg_search_at: At,
    pub msg_search_input: Entity<EditableTextState>,
    /// The words asked last, and when the field changed (asked 250 ms after the last key).
    pub msg_search_asked: String,
    pub msg_search_sort: crate::protocol::SearchSort,
    pub msg_search_due: Option<Instant>,
    pub msg_search_found: Option<MsgSearchFound>,
    /// Active scope toggle for message search (current server/DM, all DMs, or everywhere).
    pub msg_search_mode: MsgSearchScopeMode,
    /// Cross-DM / cross-server hit routing metadata keyed by `(message.channel, message.id)`.
    pub msg_search_origins: HashMap<(String, u64), MsgSearchOrigin>,
    /// Currently highlighted suggestion or result index for keyboard navigation inside message search.
    pub msg_search_sel: usize,
    /// Scope key (`dm:<id>` or `space:<url>`) of the active message search so switching scopes resets stale state.
    pub msg_search_scope: String,
    /// Where the search button of the active header sits so the search popover anchors cleanly beneath it.
    pub search_btn_rect: menu::AnchorBoundsSlot,
    /// Previous frame's measured header search button bounds (read during `render()` before prepaint re-measures).
    pub prev_search_btn_rect: Option<gpui::Bounds<gpui::Pixels>>,
    /// The panel of a room's pinned messages, open under the pin of its head: the room, and its pins once they came.
    pub pins_open: Option<(String, Vec<crate::protocol::Message>)>,
    /// The room's pins came for the open panel (until then it says « Chargement… »).
    pub pins_loaded: bool,
    /// Pinned messages per DM conversation.
    pub dm_pins: HashMap<String, Vec<crate::home::DirectNote>>,
    /// Where the pin of the head shown is (a room's or a conversation's): its panel opens under it.
    pub pins_btn_rect: menu::AnchorBoundsSlot,
    /// Cached mutual friends & mutual servers per person.
    pub dm_mutuals: HashMap<String, (Vec<crate::home::MutualFriend>, Vec<crate::home::MutualServer>)>,
    pub dm_mutuals_asked: Option<String>,
    /// Manual unread divider target message id per DM.
    pub dm_fresh_id: HashMap<String, u64>,
    /// Ctrl+K: go to a room, a friend, or search the messages.
    pub switcher_open: bool,
    /// Unified Inbox popover & Bookmarks.
    pub inbox_open: bool,
    pub inbox_tab: InboxTab,
    // Separate from the normal search, scoped to the current server and member.
    pub inbox_mentions: Option<(String, String, Vec<Message>)>,
    /// In-flight guard preventing duplicate native OS file pickers on double-click.
    pub ambiance_picking: bool,
    /// Monotonic generation bumped on every successful custom ambiance import so stale async loads cannot overwrite newer imports.
    pub ambiance_custom_gen: u64,
    /// Decoded custom wallpaper (crisp thumbnail + cached bokeh backdrop) loaded from disk or user picker.
    pub ambiance_custom_image: Option<Arc<crate::assets::CustomAmbianceImage>>,
    /// The voice message being recorded, and the conversation it is for.
    pub voice_note_rec: Option<app::chat::media::VoiceNoteUnderWay>,
    pub switcher_input: Entity<EditableTextState>,
    /// The search of the page of spaces.
    pub space_search_input: Entity<EditableTextState>,
    /// The name of a space being created.
    pub space_name_input: Entity<EditableTextState>,
    /// An invite link pasted to join an existing space.
    pub space_invite_input: Entity<EditableTextState>,
    /// Password input for password-protected self-hosted servers inside the Add Server modal.
    pub selfhost_password_input: Entity<EditableTextState>,
    /// Email input for sovereign local `/account` sign-in on a self-hosted server.
    pub selfhost_email_input: Entity<EditableTextState>,
    /// Account password input for sovereign local `/account` sign-in on a self-hosted server.
    pub selfhost_account_pw_input: Entity<EditableTextState>,
    /// 6-digit OTP input for sovereign local `/account` email-code sign-in on a self-hosted server.
    pub selfhost_otp_input: Entity<EditableTextState>,
    /// Handle input for sovereign local `/account` sign-up on a self-hosted server.
    pub selfhost_handle_input: Entity<EditableTextState>,
    /// Verified self-hosted server awaiting local account sign-in and/or server password before connecting natively.
    pub selfhost_pending_password: Option<PendingSelfHost>,
    /// Whether password fields inside the self-hosted sign-in card are temporarily revealed in cleartext.
    pub selfhost_show_password: bool,
    /// Newly added self-hosted server URL awaiting its first `Welcome` before showing the "Server added" toast.
    pub pending_selfhost_added_url: Option<String>,
    /// In-memory one-shot `#admin=` claim key for a self-hosted server (preserved across password retry, never saved to disk).
    pub pending_selfhost_admin: Option<(String, String)>,
    /// The search among the public servers.
    pub directory_input: Entity<EditableTextState>,
    pub directory: Directory,
    pub server_name_input: Entity<EditableTextState>,
    pub server_about_input: Entity<EditableTextState>,
    pub server_site_input: Entity<EditableTextState>,
    pub server_rules_input: Entity<EditableTextState>,
    pub server_opt_private: bool,
    /// The server's settings as they were when this admin opened them: only what they change is sent.
    pub(in crate::ui) server_opt_opened: crate::ui::app::spaces::room_options::ServerFields,
    /// What these settings sent and the server has not said back yet: kept as saved only once it does.
    pub(in crate::ui) server_opt_saving: Option<crate::ui::app::spaces::room_options::ServerFields>,
    /// Pending room name/topic save awaiting server confirmation (avoids premature « Salon enregistré. » toast).
    pub(in crate::ui) room_cfg_saving: Option<(String, String, String, Instant)>,
    /// Pending member rename/mood edit awaiting server confirmation (avoids premature confirmation toast).
    pub(in crate::ui) member_edit_saving: Option<(String, String, String, Instant)>,
    pub server_icon_upload_gen: u64,
    pub pending_space_action: Option<(String, PendingSpaceAction, Instant)>,
    /// The space being created is private (by its link only).
    pub space_private: bool,
    /// A space is being created: the button waits.
    pub space_creating: bool,
    /// A self-hosted server probe is currently in flight.
    pub selfhost_checking: bool,
    /// What went wrong while adding a server, under the part where it did.
    pub add_server_error: Option<(AddServerPart, String)>,
    /// Bumped each time the window opens or closes: what was asked in an earlier one is dropped.
    pub(super) first_launch_req_gen: u64,
    /// True once the current first-launch modal already recorded a terminal completion action.
    pub(super) first_launch_completed: bool,
    /// True once we evaluated the first-launch choice gate for `first_launch_checked_for`.
    pub(super) first_launch_checked: bool,
    pub(super) first_launch_checked_for: Option<String>,
    /// True when the session started from a non-hub server/room/friend invite link.
    pub(super) first_launch_from_link: bool,
    /// Server URL awaiting `joined_server` invite funnel attribution (local-only, never sent).
    pub(super) invite_funnel_server: Option<String>,
    /// Server URL awaiting `joined_voice` invite funnel attribution (local-only, never sent).
    pub(super) invite_funnel_voice: Option<String>,
    /// True when a brand-new account just completed its pseudo step in this session.
    pub(super) just_signed_up: bool,
    /// True when the user clicked the 1-click voice launcher and expects auto-join + invite copy on welcome.
    pub(super) pending_first_voice_copy: Option<String>,
    pub soundbox_search_input: Entity<EditableTextState>,
    pub screen_picker_search_input: Entity<EditableTextState>,
    pub settings_search_input: Entity<EditableTextState>,
    pub settings_search_needs_clear: bool,
    pub(super) _subs: Vec<Subscription>,

    // Navigation & View state
    pub active_view: ActiveView,
    pub settings_prev_view: Option<ActiveView>,
    pub nav_history: Vec<app::nav_history::NavEntry>,
    pub nav_cursor: usize,
    pub nav_replaying: bool,
    pub door_step: DoorStep,
    pub door_busy: bool,
    pub door_error: Option<String>,
    pub door_active_email: String,
    pub door_remember_email: bool,
    pub door_otp_cooldown_until: Option<Instant>,
    pub door_code: app::sign_in::DoorCode,
    pub settings_tab: SettingsTab,
    pub settings_scroll: gpui::ScrollHandle,
    pub members_scroll: gpui::UniformListScrollHandle,
    pub(super) pending_settings_font_anchor: Option<f32>,
    pub settings_font_bar_rect: menu::AnchorBoundsSlot,
    pub open_menu: Option<menu::OpenMenu>,
    pub hovered_member_badge: Option<String>,
    pub add_friend_open: bool,
    pub left_tab: LeftTab,
    /// The room last opened in the Salons tab, reopened by a click on that tab.
    pub last_room: Option<String>,
    /// The private conversation last opened in the Amis tab.
    pub last_dm: Option<String>,
    pub editing_topic: bool,
    /// A message just deleted here, still ours to bring back until its time is up.
    pub unsaying: Option<Unsaying>,
    /// An edit or a deletion sent and not answered yet: a refusal that follows is about it.
    pub(super) msg_action_pending: Option<(MsgAction, bool, String, u64, Instant)>,
    pub active_modal: Option<ModalKind>,
    pub avatar_crop: Option<AvatarCropState>,
    pub react_target: Option<(bool, String, u64)>,
    /// Screen-space anchor (the clicked reaction / composer button) for `ModalKind::PickerBoard`.
    pub picker_anchor: Option<gpui::Point<gpui::Pixels>>,
    /// Active Apple emoji category tab in the picker (`None` = Frequently Used + Smileys).
    pub emoji_active_cat: Option<usize>,
    pub msg_selection: Option<MsgSelection>,
    pub jump_flash_msg: Option<(u64, Instant)>,
    /// Where that line is lit: the text on screen, or a bubble.
    pub jump_flash_at: At,
    pub in_dev_menu_open: bool,
    pub out_dev_menu_open: bool,
    pub afk_channel_menu_open: bool,
    pub cam_dev_menu_open: bool,
    pub audio_advanced_open: bool,
    pub editing_display_name: bool,
    pub editing_account_handle: bool,
    pub saving_account_handle: bool,
    pub hotkey_capture: Option<HotkeyCapture>,
    pub last_modifiers: gpui::Modifiers,
    pub last_capslock: bool,
    pub hotkey_capture_pending_mod: Option<&'static str>,
    pub in_window_pending_mod: Option<&'static str>,
    pub hotkey_notice: Option<(crate::ptt::VoiceToggleAction, String, Instant)>,
    pub hotkey_flash: Option<(crate::ptt::VoiceToggleAction, Instant)>,
    /// What asked for the next mic / deafen toggle (a shortcut, the tray), written to the diagnostics with it:
    /// a « my mic came back on by itself » report then says which way it went. A click when nothing set it.
    pub voice_toggle_via: Option<String>,
    /// The last mic / deafen changes with their time and source, newest last: the feedback report carries them
    /// in its header, where the WebRTC chatter that fills the recent events cannot push them out.
    pub mic_changes: std::collections::VecDeque<String>,
    /// What someone who deletes their account says of it (`modals::delete_account`), and their own words.
    pub(super) goodbye: modals::delete_account::Farewell,
    pub goodbye_input: Entity<EditableTextState>,
    pub confirm_sign_out: bool,
    pub link_previews: HashMap<String, Option<LinkPreview>>,
    pub link_preview_failed_at: HashMap<String, Instant>,
    pub invite_server_infos: HashMap<String, InviteInfoCacheEntry>,
    pub typing_peers: HashMap<String, HashMap<String, Instant>>,
    pub dm_has_more: HashMap<String, bool>,
    pub room_has_more: HashMap<String, bool>,
    pub room_unread: HashMap<String, u32>,
    /// Unread lines that tag me, by room or text channel id.
    pub room_mentions: HashMap<String, u32>,
    pub room_fresh_id: HashMap<String, u64>,
    /// Where we stopped reading each text channel, as the server keeps it for all our devices.
    pub room_reads: HashMap<String, u64>,
    /// The first line we asked older lines before (once per line), and the line to keep in sight when they come.
    pub older_asked: Option<u64>,
    /// Text channels shown away from the present (a page around a message): newer lines wait on the server.
    pub room_newer: HashSet<String>,
    /// A line to bring on screen once its page is here: (text channel, message).
    pub jump_to: Option<(String, u64)>,
    /// Post-layout centering & viewport settle window for a jumped message (cancelled on manual scroll).
    pub chat_jump_settle: Option<ChatJumpSettle>,
    /// The page after the last line held was asked, for this last line.
    pub newer_asked: Option<u64>,
    pub older_anchor: Option<u64>,
    /// Messages whose spoilers were clicked open.
    pub shown_spoilers: HashSet<u64>,
    /// Recently copied Markdown code block key + timestamp for "Copié" button feedback.
    pub copied_code_key: Option<(String, Instant)>,
    /// Monotonic generation bumped on every `copy_remote_image_to_clipboard` request so an older
    /// async image refetch never races a newer request (paired with a clipboard snapshot check so
    /// any intervening in-app or external copy aborts the pending image write).
    pub copy_image_gen: u64,
    /// File attachments whose spoiler veil was clicked open (`"{msg_id}:{file_id}"`).
    pub shown_file_spoilers: HashSet<String>,
    pub clip_title_input: Entity<EditableTextState>,
    pub clip_cut: Option<ClipCut>,
    pub clip_sure: Option<String>,
    pub clip_nonce: u64,
    /// Long messages explicitly expanded via "Show more", scoped by `(is_dm, msg_id)` and bounded.
    pub expanded_long_msgs: HashSet<(bool, u64)>,
    /// What was new in the text on screen when it opened, said over its lines until Escape.
    pub new_banner: Option<NewBanner>,
    /// Channel explicitly rewound via « Mark unread » while still viewing it (skip auto-ack until left/Escape/read).
    pub manual_unread_channel: Option<String>,
    /// The text just opened goes to its first new line once its lines are painted.
    pub new_jump_pending: bool,
    pub watching_streams: HashSet<String>,
    /// Timestamp when each watched stream started waiting for video frames (powers stall UI + retry).
    pub watching_since: HashMap<String, Instant>,
    pub stream_popouts: HashMap<String, (WindowHandle<StreamPopoutView>, Arc<Mutex<PopoutSnapshot>>)>,
    pub main_display_id: Option<gpui::DisplayId>,
    pub(super) popout_cmd_tx: mpsc::UnboundedSender<PopoutCommand>,
    pub(super) popout_cmd_rx: mpsc::UnboundedReceiver<PopoutCommand>,
    pub(super) popout_meta_sync_at: Instant,
    pub stream_viewers: HashMap<String, Vec<String>>,
    pub viewer_stream_quality: HashMap<String, String>,
    /// The stream watched large (put big or fullscreen), if any.
    pub stream_focus: Option<stream_view::StreamFocus>,
    /// A click on a stream waits a moment for a second one (fullscreen) before it puts it big.
    pub(super) stream_click_due: Option<(Option<stream_view::StreamFocus>, Instant)>,
    /// Keeps the window's system fullscreen in step with `stream_focus`.
    pub stream_os_fullscreen: stream_view::OsFullscreen,
    pub share_label: String,
    pub share_target_id: Option<(Option<u32>, bool)>,
    pub share_use_portal: bool,
    pub portal_pick_pending: bool,
    pub(super) pending_share_label: Option<String>,
    /// Sound of the share in progress, reused when it restarts (quality change).
    pub(super) share_audio: Option<ScreenAudioTarget>,
    /// Sound asked with a Wayland portal request, applied once the portal share starts.
    pub(super) pending_share_audio: Option<ScreenAudioTarget>,
    /// Active PipeWire audio playback apps (Linux) for per-app screen-share audio selection.
    pub pipewire_audio_apps: Vec<crate::audio::PipeWireAudioApp>,
    /// Linux: no sound could be guessed for the source being picked in the system's picker.
    pub(super) pending_share_sound_ask: bool,
    /// Linux: the picture went out silent because no sound could be guessed; the tile asks « Quel son ? ».
    pub share_sound_ask: bool,
    /// What is shown moves (a game) rather than holding text (a screen, an editor).
    pub(super) share_motion: bool,
    /// The layers our screen goes out in, as last announced (`None` until it goes out).
    pub(super) share_layers: Option<String>,
    /// Wayland: the portal request under way is a « Repartager » (its answer counts the misses).
    pub(super) pending_reshare: bool,
    /// Wayland: a quality picked while the portal was still answering, applied once it has.
    pub(super) pending_quality_restart: bool,
    pub screen_picker_tab: share_source::PickerTab,
    /// Source picked in the share window, as (id, is_window).
    pub screen_picker_sel: Option<(u32, bool)>,
    pub(super) screen_picker_reset_search: bool,
    /// Thumbnails refreshed in the background while the share window is open.
    pub(super) screen_picker_refresh: Option<std::sync::mpsc::Receiver<Vec<CaptureTarget>>>,
    pub(super) screen_picker_refreshed_at: Instant,
    pub live_toasts: Vec<(String, String, Instant)>,
    pub msg_toasts: Vec<MsgToast>,
    /// Private messages in bubbles and small windows (`dm_dock.rs`).
    pub dm_dock: dm_dock::DmDock,
    /// The first line of what just arrived, beside the pile until then: (conversation, words, until).
    pub dm_dock_tip: Option<(String, String, Instant)>,
    /// What is written in each bubble, kept while it is folded.
    pub dock_writing: HashMap<String, Writing>,
    /// The conversation last touched (a click in it, its field taken): what is typed, pasted or searched with no field
    /// focused is for it. Never a bubble folded or closed.
    pub touched: At,
    /// Where the board of GIFs, emoji and sounds puts what is picked.
    pub picker_for: At,
    /// Who receives what is written there, when the board was opened: it serves nobody else.
    pub picker_target: Option<(bool, String)>,
    pub dm_dock_scrolls: HashMap<String, gpui::ScrollHandle>,
    /// Floating minichat windows currently pinned to the bottom (stay at the latest message as lines/embeds lay out).
    pub dm_dock_pinned: HashSet<String>,
    /// Last observed `max_offset.y` per floating minichat window so pinned windows re-pin after layout grows.
    pub dm_dock_scroll_max: HashMap<String, f32>,
    /// The windows one scrolled up in, and what is read there.
    pub dm_dock_up: HashMap<String, dm_dock::ScrolledUp>,
    pub dm_dock_pile: gpui::ScrollHandle,
    /// The panel beside a conversation: leaving a group asks at its foot, brought into view.
    pub dm_info_scroll: gpui::ScrollHandle,
    /// The account the bubbles belong to: another one signing in finds none of them.
    pub dm_dock_account: Option<String>,
    /// The conversations whose lines came since the last connection: only those may be marked read from a window.
    pub dm_dock_loaded: HashSet<String>,
    /// How far from the right the dock stands this frame: the room's text, when it shows, is left alone.
    pub dm_dock_right: f32,
    pub(super) msg_toast_seq: u64,
    pub online_toasts: Vec<OnlineToast>,
    pub(super) online_toast_seq: u64,
    pub friend_voice_toasts: Vec<FriendVoiceToast>,
    pub(super) friend_voice_toast_seq: u64,
    pub(super) friend_voice_last_told: Option<Instant>,
    pub(super) friend_online_told: HashMap<String, Instant>,
    /// Suppress "just came online" alerts briefly after a Home WS reconnect so staggered reconnects never spam.
    pub(super) home_reconnect_quiet_until: Option<Instant>,
    /// Friends who were already online when the Home WS dropped (stamped into `friend_online_told` on Welcome).
    pub(super) pre_disconnect_online_friends: HashSet<String>,
    pub pending_deep_link: Option<String>,
    pub media_reconnecting_since: Option<Instant>,
    pub voice_conn_stats: Option<crate::livekit_client::VoiceConnStats>,
    pub(super) media_next_retry_at: Option<Instant>,
    pub(super) media_retry_attempts: u32,
    pub(super) pending_media_request: bool,
    pub(super) media_seat_reclaim_tried: bool,
    pub(super) in_parked_voice_event: bool,
    pub(super) recent_sanctioned: HashMap<String, Instant>,
    pub(super) last_sanction_cue: Option<(&'static str, Instant)>,
    pub resume_pending: Option<(ResumeState, Instant)>,
    pub(super) pending_resume_cam: bool,
    pub(super) pending_resume_watch: Vec<String>,
    pub(super) pending_resume_focus: Option<(String, stream_view::StreamMode)>,
    pub known_live_peers: HashSet<String>,
    pub invited_cooldowns: HashMap<String, Instant>,
    pub pending_join_room: Option<String>,
    /// Target `(room_id, msg_id)` queued across a space switch so welcome lands directly on that message.
    pub pending_jump_msg: Option<(String, u64)>,
    /// In-flight room `around` request `(text_ch, msg_id)` (cleared on disconnect or response).
    pub around_in_flight: Option<(String, u64)>,
    pub pending_space_landing: bool,
    pub(super) pending_cached_landing: bool,
    pub pending_open_lobby: bool,
    pub pending_room_key: Option<(String, String, String)>,
    /// What « Nouveau salon » holds beside the name and the topic.
    pub room_draft: RoomDraft,
    pub space_text_collapsed: bool,
    pub space_voice_collapsed: bool,
    pub space_voice_chat_open: bool,
    pub file_drag_over: bool,
    /// Where the files dragged over the window would go, let go now.
    pub file_drag_at: At,
    pub file_drag_count: usize,
    /// Active drag-and-drop insertion indicator for channel reordering: `(kind, target_channel_id, insert_before)`.
    pub channel_drag_target: Option<(String, String, bool)>,
    /// Active drag-and-drop insertion indicator for space rail reordering: what is under the pointer (`None`: the
    /// end of the rail), and whether the drop goes above, under or with it.
    pub space_rail_drag_target: Option<(Option<crate::store::SpaceRef>, crate::store::SpaceDrop)>,
    /// The front desk keeps the servers column on the account (an older one never says so).
    pub space_layout_on_account: bool,
    /// When the column changed here goes to the account.
    pub space_layout_due: Option<Instant>,
    /// The folder just made here, until the account says it back: a column without it was sent before the account had it.
    pub space_folder_unsaid: Option<String>,
    /// Server channel categories sorted by position.
    pub categories: Vec<Category>,
    /// Server roles sorted by hierarchy position descending.
    pub roles: Vec<crate::protocol::Role>,
    /// Expanded role id inside the server options modal (for inline swatch/hoist editing).
    pub selected_role_id: Option<String>,
    /// Collapsed category ids (in-memory per session).
    pub collapsed_categories: HashSet<String>,
    /// Active drag-and-drop highlight target for dropping a channel into a category header (`"__uncat_text__"`, `"__uncat_voice__"`, or category id).
    pub category_drag_target: Option<String>,
    /// Active drag-and-drop target voice channel id when dragging a voice occupant between rooms.
    pub member_drag_target: Option<String>,
    /// Active drag-and-drop insertion indicator for category reordering: `(target_category_id, insert_before)`.
    pub category_reorder_target: Option<(String, bool)>,
    pub(super) staged_seq: u64,
    /// Files being read for a message: their ticket, and the thread they were added in.
    pub(super) files_adding: Vec<(u64, String)>,
    pub whats_new_filter: Option<&'static str>,
    pub recording_peers: crate::recorder::PeerRecorders,
    pub(super) last_rec_announce: Instant,
    pub(super) last_activity: Instant,
    pub auto_away_active: bool,
    pub(super) last_idle_check: Instant,
    /// Whether one is at this computer, as last told to the front desk (state, since in local ms); when we first saw
    /// the screen locked; when we last looked.
    pub(super) desk_told: Option<(&'static str, u64)>,
    /// The place, the voice room and whether it is the AFK one, as last told to the front desk.
    pub(super) where_told: Option<(Option<String>, Option<String>, bool)>,
    pub(super) locked_since: Option<u64>,
    pub(super) last_desk_check: Instant,
    pub(super) last_transmitting: bool,
    /// When the place we talk in was last told we are talking (`voice_activity`); `None` outside a place call.
    pub(super) voice_activity_sent_at: Option<Instant>,
    /// Topics typed for rooms being created, until the server lists the rooms (`room_topic_step`).
    pub(super) pending_room_topics: Vec<PendingRoomTopic>,
    pub(super) last_meter_tick: Instant,
    pub(super) last_ring_tick: Option<Instant>,
    pub(super) last_calling_tick: Option<Instant>,
    pub(super) last_chat_cue_at: Option<Instant>,
    pub(super) last_dm_cue_at: Option<Instant>,
    pub(super) last_room_desktop_at: HashMap<String, Instant>,
    pub(super) last_online_cue_at: Option<Instant>,
    pub(super) notified_update_version: Option<String>,
    pub(super) was_offline_in_voice: bool,
    pub(super) voice_reconnect_quiet: Option<VoiceReconnectQuiet>,
    pub last_window_focused: bool,
    pub window_hidden_to_tray: bool,
    /// The window's last move or resize, until its place is written.
    pub(super) window_moved_at: Option<Instant>,
    /// Started hidden and never shown yet: the window is put back at its place when it is.
    pub(super) settle_when_shown: bool,
    pub(super) last_hidden_video: (bool, HashSet<String>),
    pub(super) tray_idle_telemetry_sent: bool,
    pub rooms_synced: bool,
    pub home_synced: bool,
    pub home_scroll: gpui::ScrollHandle,
    pub presence_scroll: gpui::ScrollHandle,
    pub presence_arrows: (bool, bool),
    pub friends_scroll: gpui::ScrollHandle,
    pub rooms_scroll: gpui::ScrollHandle,
    pub scrollbars: HashMap<String, scrollbar::ScrollbarState>,
    // Auto-audio incident reporter per-session dedup (30-min TTL, max 3/session)
    pub audio_incident_dedup: HashMap<String, Instant>,
    pub audio_incidents_sent: u32,
    pub room_history_synced: HashSet<String>,
    pub room_synced_id: HashMap<String, u64>,
    pub room_synced_at_ms: HashMap<String, u64>,
    pub room_history_queue: HashMap<String, VecDeque<RoomHistoryReq>>,
    pub room_history_pending: HashMap<String, Instant>,
    pub dm_history_synced: HashSet<String>,
    pub dm_synced_id: HashMap<String, u64>,
    pub dm_synced_at_ms: HashMap<String, u64>,
    pub dm_notes_queue: HashMap<String, VecDeque<RoomHistoryReq>>,
    pub hydrated_from_cache: bool,
    pub(super) startup_cache_dirty: bool,
    pub(super) last_cache_save: Instant,

    // Server / Room state
    /// The common place's server: the front's `main` once known, else the launch default.
    /// The app never moves to another server (invite links to one are refused).
    pub place_url: Arc<Mutex<String>>,
    pub active_server_url: String,
    pub conn_status: ConnStatus,
    /// When the viewed space entered `ConnStatus::Connecting` (used to avoid flashing "Connecting…" on fast cached switches).
    pub(super) conn_connecting_since: Option<Instant>,
    /// Flips true once `conn_connecting_since` exceeds `CONNECTING_UI_GRACE_MS` so `pump_events` repaints the status bar once.
    pub(super) conn_connecting_grace_elapsed: bool,
    /// When the viewed space was lost; the status bar says nothing of it before `SHORT_CUT_SECS` (`short_cut`).
    pub(super) conn_lost_at: Option<Instant>,
    pub server_info: Option<ServerInfo>,
    pub front_translate_available: bool,
    /// What the front said of its GIFs; `None` until it answers.
    pub front_gifs_available: Option<bool>,
    /// Cooldown guard for retrying `/api/info` when startup fetch failed transiently.
    pub(super) front_info_fetching_at: Option<Instant>,
    pub translated_msgs: HashMap<String, TranslatedMsgEntry>,
    pub translating_keys: HashMap<String, (String, String)>,
    pub draft_translating_seq: u64,
    pub translate_failed_auto: HashSet<(String, String, String)>,
    pub translate_auto_paused_until: Option<Instant>,
    pub translate_quota_toast_at: Option<Instant>,
    pub me: Option<String>,
    pub server_upload_token: Option<String>,
    pub server_invite: Option<String>,
    /// True when the background process probe detected OBS / Streamlabs / XSplit.
    pub streamer_auto_detected: bool,
    /// True when the user clicked Disable while a streaming app is still running.
    pub streamer_manual_override: bool,
    pub(super) last_streamer_probe: Instant,
    pub(super) streamer_probe_in_flight: bool,
    pub catchup_items: Vec<CatchupChannelItem>,
    pub catchup_servers: Vec<CatchupServerSummary>,
    pub catchup_unread_only: bool,
    pub catchup_filter_open: bool,
    pub catchup_in_flight: bool,
    pub catchup_dirty: bool,
    pub catchup_error: bool,
    pub catchup_gen: u64,
    pub last_catchup_at: Option<Instant>,
    pub feed_loaded_once: bool,
    pub channels: Vec<Channel>,
    pub custom_emojis: Vec<CustomEmoji>,
    pub server_events: Vec<crate::protocol::ServerEvent>,
    pub events_calendar_urls: Option<(String, String, String)>,
    pub events_ui: modals::events::EventsModalState,
    pub event_title_input: Entity<EditableTextState>,
    pub event_desc_input: Entity<EditableTextState>,
    pub event_date_input: Entity<EditableTextState>,
    pub event_time_input: Entity<EditableTextState>,
    pub event_location_input: Entity<EditableTextState>,
    pub members: HashMap<String, Member>,
    pub messages: HashMap<String, Vec<Message>>,
    pub latency_ms: Option<u32>,
    /// The space where we talk, while we look at another one: its connection is kept for the voice.
    pub voice_space: Option<VoiceSpace>,
    /// Bounded LRU pool of recently visited connected servers kept warm in the foreground (oldest first).
    pub warm_spaces: Vec<VoiceSpace>,
    /// Canonical server URLs whose warm connection dropped offline so cached history is not appended across a gap.
    pub(super) warm_stale_urls: HashSet<String>,
    /// True after a warm/voice activation when `cx`-dependent pending space actions should run on the next pump tick.
    pub(super) pending_warm_post_actions: bool,
    /// Bounded LRU cache of visited spaces for instant frame-0 switching (cleared on sign-out).
    pub(super) space_cache: SpaceViewCache,
    /// Monotonic token serialized with `net_cmd_tx.send(Connect)` via `Mutex` so stale async
    /// `get_pass` / cold-launch handshakes can never race ahead of a newer server switch.
    pub(super) server_connect_gen: Arc<Mutex<u64>>,
    /// Connection ID actually dispatched onto `net_cmd_tx` for the active view slot (0 while `get_pass` is still in flight).
    pub(super) dispatched_conn_id: Arc<Mutex<u64>>,
    /// Connection ID of the currently viewed server socket (`0` when disconnected); swapped with
    /// `VoiceSpace::conn_id` on `Park`/`Unpark` so stale events from other spaces are dropped.
    pub(super) active_conn_id: u64,
    /// Generation captured by `connect_home_and_hub` while waiting for its initial/re-login hub URL.
    pub(super) hub_connect_gen: Option<u64>,
    /// Slug of a space the user is intentionally leaving right now (suppresses kick toast/cue on server eviction).
    pub(super) leaving_space_slug: Option<String>,
    /// Monotonic token cancelling the cold-launch Hub fallback once Home welcome or any switch/sign-out runs.
    pub(super) hub_boot_fallback_gen: u64,
    /// True while an explicit user-initiated Hub rejoin handshake is in flight (prevents stale `hubLeft: true` pushes from aborting it).
    pub(super) pending_hub_rejoin: bool,

    // Home / Friends / DMs / Groups state
    pub home_me: Option<String>,
    pub home_e2ee: Option<rooftop_core::e2ee_store::NativeE2eeManager>,
    pub home_e2ee_failed: bool,
    pub place_e2ee: Option<rooftop_core::e2ee_store::NativeE2eeManager>,
    pub place_e2ee_failed: bool,
    pub channel_e2ee_failed: HashSet<String>,
    pub e2ee_gen: u64,
    pub e2ee_attachments: HashMap<String, rooftop_core::e2ee::E2eeAttachmentDescriptor>,
    pub e2ee_attachment_order: std::collections::VecDeque<String>,
    pub e2ee_decrypted_msgs: HashSet<String>,
    pub e2ee_temp_files: Vec<std::path::PathBuf>,
    pub e2ee_temp_dir: Option<std::path::PathBuf>,
    pub e2ee_recovery_reveal: bool,
    pub confirm_reset_e2ee_vault: bool,
    pub e2ee_recovery_input: Entity<EditableTextState>,
    pub my_avatar: Option<String>,
    pub local_preset_chosen: bool,
    /// The card colour under the mouse in Réglages › Profil, shown on the card until the mouse leaves.
    pub banner_preview: Option<crate::theme::BannerAmbiance>,
    /// The card colour under the mouse while the rainbow bar is dragged, kept on release.
    pub banner_drag: Option<crate::theme::BannerAmbiance>,
    /// Whether the full 32-avatar preset grid is expanded in Réglages › Profil.
    pub avatars_expanded: bool,
    /// The photo and the colour are open in the profile card.
    pub profile_panel: bool,
    /// Counts the choices of a picture: a photo still on its way when another choice is made is not put on.
    pub avatar_pick: u64,
    /// The last photo of mine sent to each self-hosted server since the app opened, by its address (`carry_photo`).
    pub photos_going: HashMap<String, String>,
    /// Active drag on the vocal/chat divider (`start_mouse_x`, `start_chat_w`).
    pub room_split_drag: Option<(f32, f32)>,
    /// Per-tile flex weights inside the voice stage grid (keyed by tile key such as `screen:peer` or `cam:self`).
    pub stage_tile_weights: HashMap<String, f32>,
    /// Per-row flex weights inside the voice stage grid when tiles span multiple rows.
    pub stage_row_weights: Vec<f32>,
    /// Active drag on a stage tile column or row divider.
    pub stage_split_drag: Option<stream_view::StageSplitDrag>,
    /// Latest measured width and height (px) of the voice stage grid container.
    pub stage_grid_bounds: std::rc::Rc<std::cell::Cell<(f32, f32)>>,
    /// The slider being dragged (its id), so moving over another one never changes it.
    pub slider_drag: Option<SharedString>,
    /// Active drag on an inline chat audio player scrubber: `(url, ext, bounds)`.
    pub clip_scrub_drag: Option<(String, String, gpui::Bounds<gpui::Pixels>)>,
    pub(super) last_clip_playing: bool,
    /// Synced user profile (default profile with display name, avatar, mood, bio, color, bg, style).
    pub profiles: Vec<crate::profiles::Profile>,
    pub composer_style_override: Option<Option<crate::profiles::ChatStyle>>,
    /// Writing Style v2 studio state (shared across composer `+` popover and Profile settings).
    pub style_editor_tab: u8,
    pub style_editor_color_slot: usize,
    pub style_editor_mirror: bool,
    pub style_editor_sign_side: u8,
    pub style_editor_reader_open: bool,
    pub style_editor_undo: Vec<Option<crate::profiles::ChatStyle>>,
    pub prof_alt_name_input: Entity<EditableTextState>,
    pub emoji_name_input: Entity<EditableTextState>,
    /// The open role's name, in the server settings' « Rôles ».
    pub role_name_input: Entity<EditableTextState>,
    /// Live filter for the server settings' « Rôles › Membres » tab.
    pub role_member_search_input: Entity<EditableTextState>,
    /// Live search input inside the translation language picker menus.
    pub translate_lang_search_input: Entity<EditableTextState>,
    /// Inline editable moderator note for a banned server member (`server_options › Modération`).
    pub ban_note_input: Entity<EditableTextState>,
    /// Member ID currently having its ban note edited inline, if any.
    pub editing_ban_note_member: Option<String>,
    /// Inline creator for custom radios from playlists / stream URLs.
    pub custom_radio_name_input: Entity<EditableTextState>,
    pub custom_radio_url_input: Entity<EditableTextState>,
    pub custom_radio_all_servers: bool,
    pub custom_radio_form_open: bool,
    /// The rights table's boxes clicked and not yet saved: a role's id and the rights it would get.
    pub role_drafts: HashMap<String, u32>,
    /// The roles' window tab: `perms`, `look` or `members`.
    pub roles_tab: &'static str,
    /// Horizontal scroll handles for the frozen-header + frozen-left-column permissions matrix.
    pub roles_matrix_scroll_x: gpui::ScrollHandle,
    pub roles_matrix_head_scroll_x: gpui::ScrollHandle,
    /// In-flight role assignment from the stay-open `Roles ›` submenu: `(member_id, desired_role_ids, in_flight, updated_at)`.
    pub pending_role_assign: Option<(String, Vec<String>, u32, Instant)>,
    pub prof_alt_mood_input: Entity<EditableTextState>,
    pub home_upload_token: Option<String>,
    pub friends: Vec<FriendPerson>,
    pub dm_groups: Vec<DmGroup>,
    pub group_modal: Option<GroupModalMode>,
    pub group_modal_selected: HashSet<String>,
    pub group_modal_name: Entity<EditableTextState>,
    pub group_modal_filter: Entity<EditableTextState>,
    pub group_renaming: Option<String>,
    /// What the group's panel is asking before doing it.
    pub group_ask: Option<group_ask::GroupAsk>,
    /// The conversation whose encryption line is unfolded, in its panel.
    pub e2ee_unfolded: Option<String>,
    pub group_rename_input: Entity<EditableTextState>,
    /// One's spaces as the hub keeps them: « Tes espaces » then « Récents », last talked first.
    pub spaces: Vec<SpaceEntry>,
    pub friend_asks: Vec<FriendPerson>,
    /// Which friends Messages lists while no conversation is open.
    pub friends_filter: room::FriendsFilter,
    pub friend_asked: Vec<FriendPerson>,
    pub blocked_users: Vec<FriendPerson>,
    pub(in crate::ui) block_seq: u64,
    pub(in crate::ui) profile_card: super::app::friends::blocking::ProfileCard,
    pub blocked_section_open: bool,
    pub dm_prefs: HashMap<String, crate::home::DmPref>,
    /// DM friend IDs and group IDs (`g:...`) where opt-in post-quantum E2EE is enabled for new messages.
    pub dm_e2ee_enabled: HashSet<String>,
    /// Targets explicitly disabled locally on this device (authorizes server echo of our own disable).
    pub dm_e2ee_local_disabled: HashSet<String>,
    pub dm_privacy: String,
    pub friend_privacy: String,
    pub dm_requests: Vec<crate::home::DmRequest>,
    pub dm_notes: HashMap<String, Vec<DirectNote>>,
    pub custom_sounds: Vec<CustomSound>,
    pub pending_sound_add: Option<(String, Instant)>,
    pub sound_heard_at: HashMap<String, Instant>,
    pub soundbox_opened_from_voice: bool,
    pub soundbox_prev_volume: f32,
    pub last_soundbox_trigger: Option<Instant>,
    pub last_entrance_sound_at: Option<Instant>,
    pub pending_entrance_sound_channel: Option<String>,
    pub active_soundbox_key: Option<(String, Instant)>,
    pub active_sound_cues: Vec<ActiveSoundCue>,
    pub(super) soundbox_sanction_cutoff: Arc<Mutex<HashMap<String, Instant>>>,
    pub(super) last_soundbox_playing: bool,
    pub is_platform_staff: bool,
    pub server_is_staff: bool,
    /// Server-authoritative place-wide capabilities (`welcome.caps` / `{ t: "caps" }`).
    pub server_caps: Option<crate::protocol::PlaceCapabilities>,
    pub incoming_ring: Option<IncomingRing>,
    /// Who is in each call of one's conversations, as the front desk says it (`call`): one declined can still be joined.
    pub home_calls: HashMap<String, Vec<String>>,
    /// Per-DM/group call peers who opted out of clips & recordings (`noClips: true`).
    pub home_call_no_clips: HashMap<String, Vec<String>>,
    /// Per-DM/group call peers currently recording (`recording: true`).
    pub home_call_recorders: HashMap<String, Vec<String>>,
    /// Server-synced epoch ms when each active DM/group call started.
    pub home_call_started_at: HashMap<String, u64>,
    /// Our call that went on on another device of ours: home call or not, its room or friend, until when it is offered back.
    pub call_moved: Option<(bool, String, Instant)>,
    /// The call we just left by joining another: « Revenir dans … » takes us back for 8 s.
    pub voice_switch_back: Option<(VoiceSpot, Instant)>,
    /// A room whose voice we enter as soon as its space welcomes us (« Revenir », a friend's room in another space).
    pub(super) pending_voice_join: Option<PendingVoice>,
    /// Offered after an update restart so the user can rejoin voice in 1 click instead of surprise hot-mic auto-connect.
    pub rejoin_prompt: Option<(bool, String, String, Instant)>,
    pub push_phones: (u32, u32),
    pub push_test_busy: bool,
    pub push_test_verdict: Option<(bool, String)>,
    pub desktop_notif_test_busy: bool,
    pub desktop_notif_test_verdict: Option<(bool, String)>,

    // Media & Overlay state
    pub active_voice_channel: Option<String>,
    pub active_voice_is_home: bool,
    /// Rooms a mod muted us in: it holds, leaving and coming back included, until they lift it (`room_unmuted`).
    pub room_muted: HashSet<String>,
    pub room_deafened: HashSet<String>,
    /// Where we are paused, until when (ms since the epoch), as `paused` told us.
    pub paused_until: HashMap<String, u64>,
    /// Room settings: whose ban asks « effacer les 24 dernières heures ? », whose ownership transfer is armed, which report picks a pause length.
    pub room_cfg_ban_armed: Option<String>,
    pub room_cfg_transfer_armed: Option<String>,
    pub room_cfg_report_pausing: Option<u64>,
    /// What is unfolded in it: its log, the new webhook's form, one webhook's actions (`hook:<id>`).
    pub room_cfg_unfolded: HashSet<String>,
    pub room_cfg_scroll: gpui::ScrollHandle,
    /// « Modération (2) » in a room's menu opens its settings there.
    pub room_cfg_goto_moderation: bool,
    /// The moderation log and the open reports of a room, as last asked (owner and mods alone).
    pub mod_logs: HashMap<String, Vec<crate::protocol::ModLogEntry>>,
    pub room_reports: HashMap<String, Vec<crate::protocol::RoomReport>>,
    /// Incoming webhooks for rooms the user owns (never contains secret tokens).
    pub room_webhooks: HashMap<String, Vec<crate::protocol::WebhookSummary>>,
    /// One-time webhook secret URL shown strictly on creation or rotation and cleared when leaving the window.
    pub webhook_secret_reveal: Option<WebhookSecretReveal>,
    pub webhook_name_input: Entity<EditableTextState>,
    pub webhook_gh_secret_input: Entity<EditableTextState>,
    pub webhook_color_idx: usize,
    pub webhook_delete_armed: Option<String>,
    pub livekit_connected: bool,
    /// Channel (server room or DM/group id) currently joined on the live LiveKit connection.
    /// Kept separate from `active_voice_channel` so a refused/aborted room switch never leaves
    /// `livekit_connected` permanently stuck at `false` when returning to the still-live room.
    pub livekit_channel: Option<String>,
    /// LiveKit media URL currently joined (tracked alongside `livekit_channel` so mid-call regional SFU
    /// switches tear down the old node and join the new node instead of being treated as a WS reconnect).
    pub livekit_url: Option<String>,
    pub voice_e2ee: rooftop_core::mls::VoiceE2eeState,
    pub(super) last_local_mute_toggle: Option<Instant>,
    pub(super) muted_before_deafen: bool,
    pub live_peers: Vec<LivePeer>,
    pub sharing_screen: bool,
    pub cam_on: bool,
    pub cam_preview_on: bool,
    pub mic_test_active: bool,
    pub cam_bg_blur: Arc<std::sync::atomic::AtomicBool>,
    pub synthetic_screen: bool,
    pub auto_join_voice: bool,
    pub auto_share_screen: bool,
    pub audit_scene: Option<String>,
    pub home_feed_server_filter: Option<String>,
    pub messages_sort: MessagesSort,
    pub watched_videos: HashMap<String, DecodedVideoFrame>,
    pub local_cam_frame: Option<DecodedVideoFrame>,
    pub peer_cams: HashMap<String, DecodedVideoFrame>,
    pub cam_preview_frame: Option<DecodedVideoFrame>,
    /// Enlarged/pinned webcams rendered in the full-stage cinema grid (up to `MAX_WATCHED_STREAMS`,
    /// mirroring Web `cameraState.pinnedCams`): `"self"` or remote peer IDs.
    pub pinned_cam_peers: Vec<String>,
    pub in_app_pip: stream_view::InAppPipState,
    pub(super) retired_images: Vec<Arc<RenderImage>>,
    pub capture_targets: Vec<CaptureTarget>,
    pub available_cameras: Vec<CameraDevice>,
    pub input_devices: Vec<String>,
    pub output_devices: Vec<String>,
    pub gif_results: Vec<Gif>,
    pub gif_loading: bool,
    pub trending_gifs_cache: Option<(String, Instant, Vec<Gif>)>,
    pub devices: Vec<DeviceEntry>,
    pub editing_device_id: Option<String>,
    pub edit_member_name_input: Entity<EditableTextState>,
    pub edit_member_mood_input: Entity<EditableTextState>,
    pub room_cfg_name_input: Entity<EditableTextState>,
    pub room_cfg_topic_input: Entity<EditableTextState>,
    /// « Supprimer ce salon » was clicked once in the room's settings: the next click deletes it.
    pub room_cfg_delete_armed: bool,
    /// Which of the space options the last click acted on ("name", "about", "link", "link-armed", "deleting").
    pub server_opt_state: Option<&'static str>,
    /// Active section tab in Server Settings ("overview", "roles", "voice_emojis", "members", "audit", "danger", or "" for auto).
    pub server_opt_tab: &'static str,
    /// Whose line is open in Server Settings › Membres.
    pub server_opt_member: Option<String>,
    /// « Transférer la propriété » was clicked once on that line: the next click hands the server over.
    pub server_opt_transfer_armed: bool,
    pub server_member_search_input: Entity<EditableTextState>,
    /// Active filter in the Server Settings Audit Log ("all", "mod", "move", "config").
    pub server_audit_filter: &'static str,
    /// State for the Self-hosted VPS tabs inside Server Settings (standalone owner only).
    pub hosting_panel: app::spaces::hosting::HostingPanelState,
    pub hosting_smtp_host_input: Entity<EditableTextState>,
    pub hosting_smtp_port_input: Entity<EditableTextState>,
    pub hosting_smtp_from_input: Entity<EditableTextState>,
    pub hosting_smtp_user_input: Entity<EditableTextState>,
    pub hosting_smtp_pass_input: Entity<EditableTextState>,
    pub hosting_smtp_test_to_input: Entity<EditableTextState>,
    pub hosting_account_search_input: Entity<EditableTextState>,
    pub hosting_upload_limit_input: Entity<EditableTextState>,
    pub pair_pending: Option<(String, String, Vec<String>)>,
    pub pair_allow_servers: bool,
    pub agent_tier: u8,
    pub agent_allow_servers: bool,
    pub feedback_shots: Vec<FeedbackShot>,
    /// Optional short feedback video `(filename, data_url, bytes_len)` (MP4 / WebM / MOV, <= 12 MB).
    pub feedback_video: Option<(String, String, u64)>,
    pub(super) feedback_shot_seq: u64,
    pub(super) feedback_session: u64,
    /// The screenshot shown large, to draw on: the last one when none was chosen.
    pub feedback_preview_shot_id: Option<u64>,
    pub feedback_tool: shot_marks::MarkTool,
    /// The mark being drawn, until the button is let go.
    pub feedback_drawing: Option<shot_marks::Mark>,
    pub feedback_opening: bool,
    pub feedback_capturing: bool,
    pub feedback_shot_notice: Option<String>,
    pub feedback_voice: Option<crate::feedback_voice::FeedbackVoiceHandle>,
    pub(super) feedback_voice_using_shared_tap: bool,
    pub(super) feedback_voice_fallback_attempted: bool,
    /// What is written and said in the feedback window: the shared module, kept across openings.
    pub feedback_words: zenhook_feedback::Feedback,
    /// The text last shown or typed in the field: anything else there was typed since.
    pub(super) feedback_shown: String,
    /// Something new in it, from any thread.
    pub(super) feedback_words_changed: Arc<std::sync::atomic::AtomicBool>,
    /// Where its sound goes when no account is signed in: the server being visited.
    pub(super) feedback_server: Arc<parking_lot::Mutex<String>>,
    /// The feedback being written, for the server: kept when it failed, so that trying again never files it twice.
    pub(super) feedback_id: String,
    /// Send was pressed: it leaves once the last words said are there.
    pub(super) feedback_leaving: Option<FeedbackLeaving>,
    pub feedback_voice_error: Option<String>,
    pub feedback_prev_voice_state: Option<(bool, bool)>,
    /// The « C'était comment ? » card the server asked for, while it is up.
    pub rate_card: Option<crate::rate::RateCard>,
    pub rate_seq: u64,
    pub rate_input: Entity<EditableTextState>,
    /// A sign-out or quit held while the server may ask for a rating.
    pub pending_exit: Option<crate::rate::PendingExit>,
    /// True once clean shutdown teardown has already executed (prevents double teardown across
    /// `on_window_should_close` and `on_app_quit`).
    pub clean_quit_done: bool,
    /// The front desk welcomed us and is still connected.
    pub home_live: bool,
    /// Our messages not written yet, rooms and conversations (`outbox.rs`).
    pub outbox: crate::outbox::Outbox,
    /// What the lines of the outbox showed when last drawn (`Outbox::look`).
    pub outbox_look: u64,
    /// The outbox on the disk, and whose it is here; true once what it kept was read. None in tests.
    pub outbox_disk: Option<crate::outbox::disk::Disk>,
    pub outbox_owner: Option<(String, bool)>,
    pub voice_started_at: Option<Instant>,
    /// Local wall-clock epoch ms when our current voice session started (fallback when server timestamp is absent).
    pub voice_started_epoch_ms: Option<u64>,
    /// Last epoch second painted for live voice timers so idle windows do not redraw every second.
    pub(super) last_voice_timer_sec: u64,
    pub call_counts: crate::rate::CallCounts,
    /// The last call left, for the card.
    pub last_call: Option<crate::rate::EndedCall>,
    pub remote_release_notes: Vec<updater::RemoteReleaseNote>,
    /// True once at least one network attempt to fetch `notes.json` has settled.
    pub(super) release_notes_fetched: bool,
    /// True when the latest `notes.json` fetch failed (surfaced cleanly if cache is empty).
    pub(super) release_notes_failed: bool,
    pub update_status: UpdateStatus,
    /// Active startup / pre-install update overlay phase (`Done` during normal use).
    pub startup_update_gate: StartupUpdateGate,
    pub startup_update_started_at: Option<Instant>,
    /// When true, once the latest verified download finishes (and passes the freshness check),
    /// launch the installer automatically in a single restart.
    pub(super) update_auto_install: bool,
    /// True when the user explicitly confirmed restarting out of an active voice call.
    pub(super) update_confirmed_leave_voice: bool,
    /// Bounds consecutive pre-install re-jumps if releases publish back-to-back.
    pub(super) update_recheck_hops: u8,
    /// Monotonic sequence counter to discard superseded in-flight manifest checks.
    pub(super) update_check_seq: u64,
    pub(super) update_check_in_flight: bool,
    /// Consecutive failed manifest checks; once >= 3, surfaces the manual Download fallback in the status bar.
    pub(super) update_check_fail_streak: u32,
    /// Timestamp of the last successful fresh manifest read.
    pub(super) last_manifest_ok_at: Option<Instant>,
    /// Newer version detected while in voice with an older `Ready` build already staged.
    pub update_newer_live_major: Option<u32>,
    /// True when this process just booted into `>= pending_update_target`.
    pub(super) just_updated_from_restart: bool,
    /// Previous version this session upgraded from (used to render one packed What's New card).
    pub upgraded_from_version: Option<u32>,
    /// Auto-open What's New once after an upgrade once the user lands in the app.
    pub(super) pending_whats_new_after_update: bool,
    /// Keeps an already-downloaded update ready as fallback while silently fetching a newer version
    /// so the user jumps straight to the latest release in 1 restart (e.g. 12 -> 17, never 12 -> 13 -> 17).
    pub staged_fallback_update: Option<(String, std::path::PathBuf)>,
    /// A download found its file gone from the storage, and none has succeeded since.
    pub(super) update_file_gone: bool,
    pub update_toast: Option<(String, Instant)>,
    pub(super) update_toast_seen_version: Option<String>,
    pub(super) update_toast_dismissed_at: Option<Instant>,
    pub update_sure_until: Option<Instant>,
    pub(super) last_update_check: Option<Instant>,
    pub(super) last_unread_badge: Option<u32>,
    /// Queued OS attention request (`true` = critical incoming call, `false` = informational) consumed on the next tick.
    pub(super) pending_user_attention: Option<bool>,
    pub(super) pending_cancel_attention: bool,
    pub(super) last_tray_snap: Option<TraySnapshot>,
    pub(super) pending_tray_snap: Option<TraySnapshot>,

    // Native Overlay window handle
    pub(super) overlay_state: Arc<Mutex<OverlaySnapshot>>,
    pub(super) overlay_window: Option<WindowHandle<OverlayView>>,
    pub(super) overlay_anchor: Option<(OverlayCorner, OverlaySize, i32, i32, usize)>,
    pub(super) overlay_last_h: Option<u32>,
    pub overlay_notice: Option<(String, Instant)>,
    pub overlay_notifs: Vec<crate::overlay::OverlayNotif>,
    pub overlay_preview: bool,

    // Transient UX
    pub wizz_until: Option<Instant>,
    pub wizz_started: Option<Instant>,
    pub wizz_cooldowns: HashMap<String, Instant>,
    pub(super) toast_seq: u64,
    pub toasts: Vec<toast::AppToast>,
    pub(super) last_mic_suggestion: Option<String>,
    /// Interactive Undo toast after a 1-click mic switch: `(prev_input, switched_to_label, expires_at)`.
    pub mic_switch_undo: Option<(String, String, Instant)>,
    pub(super) rt_handle: tokio::runtime::Handle,

    // Telemetry
    pub(super) first_frame_ms: Option<f64>,
    pub(super) startup_instant: Instant,
    pub(super) last_metrics_tick: Instant,
    /// When the call's upload was last asked for, and whether a hardware H.264 encoder is there.
    pub(super) last_upload_ask: Instant,
    pub(super) hw_encoder: bool,
    /// While sharing: the recommendation it went out with (a new measure only shows as a note).
    pub(super) share_sent_with: Option<crate::screen_quality::Choice>,
    /// Tallest OS monitor in physical pixels (refreshed at startup, settings, and share picker).
    pub(super) display_max_height: u32,
    /// Current window's display in physical pixels (fallback for pure Wayland without X11 monitors).
    pub(super) window_display_height: u32,
    /// Physical pixel height of the actively selected/running capture target (0 when unknown/idle).
    pub(super) active_share_source_height: u32,
    /// True once `MediaEvent::ScreenStarted` confirms `video_stats.source_height` belongs to the current share.
    pub(super) share_source_confirmed: bool,
}
