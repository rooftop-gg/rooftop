// Every screen of Rooftop, app by app: what there is to look at, count, and cut. Each one names the place in Rooftop's code
// that draws it ("file#words found there"); rooftop-screens.test.ts refuses a place that is gone and a window that is missing.
export const PLATFORMS = { web: "Web", desktop: "Desktop", ios: "iPhone", android: "Android" } as const;
export type Platform = keyof typeof PLATFORMS;
export const KINDS = { page: "Screen", tab: "Tab", window: "Window", panel: "Panel", outside: "Outside the app" } as const;
export type Kind = keyof typeof KINDS;
export type Screen = { id: string; group: string; kind: Kind; name: string; at: Partial<Record<Platform, string>>; staff?: true };

/** Where the short places start from; one that begins with "/" starts from the repository. */
export const ROOTS: Record<Platform, string> = {
  web: "clients/web/", desktop: "clients/desktop/src/ui/", ios: "clients/ios/App/RooftopApp/Sources/RooftopApp/Views/", android: "clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/",
};

type At = Screen["at"];
const s = (id: string, kind: Kind, name: string, at: At, staff?: true): Omit<Screen, "group"> => ({ id, kind, name, at, ...(staff ? { staff } : {}) });
const modal = (kind: string) => `modals/mod.rs#ModalKind::${kind}`;
const profile = "Profile/ProfileView.swift#struct ";
const chat = "Chat/ChatView.swift#";
const chats = "screens/ChatScreens.kt#";
const me = "screens/ProfileScreen.kt#";

const GROUPS: Record<string, Omit<Screen, "group">[]> = {
  "Getting started": [
    s("splash", "page", "Launch screen", { ios: "RootView.swift#launchSplash", android: "RooftopViewModel.kt#LOADING, OFFLINE" }),
    s("door", "page", "Sign-in: email, code, username", { web: "app/door.ts#", desktop: "mod.rs#Email,", ios: "Auth/SignInView.swift#struct SignInView", android: "screens/AuthScreen.kt#fun AuthScreen" }),
    s("push-ask", "window", "Prompt to turn on notifications", { web: "app/spaces/onboarding.ts#aria-modal" }),
  ],
  "Home": [
    s("home", "page", "Home", { web: "app/shell/home.ts#", desktop: "home_view/mod.rs#pub fn render_home", ios: "Home/HomeView.swift#struct HomeView", android: "screens/HomeScreen.kt#fun HomeScreen" }),
    s("inbox", "panel", "Inbox, mentions and bookmarks", { web: "app/chat/inbox.ts#type InboxTab", desktop: "room/inbox.rs#fn render_inbox_popover" }),
    s("switcher", "panel", "Quick switcher: rooms and friends", { web: "app/chat/search.ts#quick switcher", desktop: "room/switcher.rs#fn render_switcher" }),
  ],
  "Servers": [
    s("servers", "page", "Server and its rooms", { web: "app/spaces/sidebar.ts#", desktop: "sidebar/rooms.rs#fn render_rooms_list", ios: "Servers/ServersView.swift#struct ServersView", android: "screens/ServersScreen.kt#fun ServersScreen" }),
    s("discover", "page", "Discover public servers", { web: "discover-ui.ts#", desktop: "discover/mod.rs#pub fn render_discover", ios: "Servers/DiscoverServersView.swift#struct DiscoverServersView", android: "screens/DiscoverServersScreen.kt#fun DiscoverServersScreen" }),
    s("server-add", "window", "Add a server, including first launch", { web: "app/spaces/add-space.ts#aria-modal", desktop: modal("AddSpace"), ios: "Servers/AddServerView.swift#struct AddServerView", android: "screens/AddServerScreen.kt#fun AddServerScreen" }),
    s("server-invite", "window", "Invite to a server", { android: "screens/ServersScreen.kt#fun ServerInviteSheet" }),
    s("looked-room", "window", "Voice room a link leads to", { ios: "Servers/LookedRoomSheet.swift#struct LookedRoomSheet", android: "screens/LookedRoomSheet.kt#fun LookedRoomSheet" }),
    s("server-rules", "window", "Server rules on arrival", { web: "app/spaces/rules-card.ts#aria-modal", desktop: modal("ServerRules"), ios: "Servers/ServerCardView.swift#struct ServerRulesWindow", android: "screens/ServerCard.kt#fun ServerRulesWindow" }),
    s("server-settings", "window", "Server settings", { web: "server-settings.ts#'Server settings')", desktop: modal("ServerOptions"), ios: "Servers/ServerSettingsView.swift#struct ServerSettingsView", android: "screens/ServerSettingsScreen.kt#fun ServerSettingsScreen" }),
    s("server-leave", "window", "Leave a server", { desktop: modal("LeaveSpace"), android: "screens/ServerSettingsScreen.kt#fun LeaveServerDialog" }),
    s("folder", "window", "Server folder", { web: "app/spaces/space-folders.ts#function openFolderSettings", desktop: modal("SpaceFolder"), ios: "Servers/ServerRailItems.swift#struct FolderSettingsSheet", android: "screens/ServerRail.kt#fun FolderSettingsDialog" }),
    s("members", "panel", "Members", { web: "index.html#memberspanel", desktop: "sidebar/members.rs#pub fn render_members_panel", ios: chat + "$showMembers", android: chats + "fun MembersSheet" }),
    s("events", "window", "Server events", { web: "app/spaces/events.ts#export function openEventsModal", desktop: modal("Events") }),
  ],
  "Rooms": [
    s("room", "page", "Text room", { web: "app/chat/chat-lines.ts#", desktop: "mod.rs#Room { channel_id", ios: chat + "struct ChatView", android: chats + "fun ChannelChatScreen" }),
    s("room-new", "window", "New room", { web: "app/spaces/room-new.ts#export function openRoomWindow", desktop: modal("CreateRoom"), ios: "Servers/NewRoomSheet.swift#struct NewRoomSheet", android: "screens/RoomSheet.kt#fun RoomSheet" }),
    s("room-settings", "window", "Room settings", { web: "app/spaces/room-modal.ts#export function renderRoomModal", desktop: modal("RoomSettings"), ios: "Servers/RoomSettingsView.swift#struct RoomSettingsView", android: "screens/RoomSettingsScreen.kt#fun RoomSettingsScreen" }),
    s("pins", "panel", "Pinned messages", { web: "app/chat/pins-panel.ts#", desktop: "menu/mod.rs#Pins", ios: chat + "$showPins", android: chats + "fun PinsSheet" }),
    s("search", "panel", "Message search", { web: "app/chat/search.ts#Message search", desktop: "room/search.rs#", ios: chat + "$showSearch", android: chats + "fun ChatSearchSheet" }),
  ],
  "Writing": [
    s("board", "panel", "GIFs, emojis, sounds", { web: "app/chat/emoji-board.ts#", desktop: modal("PickerBoard"), ios: "Common/CommonComponents.swift#struct GifPickerSheet", android: chats + "fun GifPickerSheet" }),
    s("attach", "panel", "Attach a file", { android: chats + "if (showAttachMenu)" }),
    s("message-actions", "panel", "Message actions", { android: chats + "actionTarget = null }" }),
    s("select-text", "window", "Select a message's text", { ios: "Chat/MessageReactions.swift#struct SelectTextSheet" }),
    s("style", "panel", "Writing style", { web: "chatstyle-ui.ts#", desktop: "menu/mod.rs#ChatStyle", ios: "Common/ChatStyleSheetView.swift#struct ChatStyleSheetView", android: "components/ChatStyleSheet.kt#fun ChatStyleSheet" }),
    s("draft-lang", "window", "Language of a translated reply", { ios: "Chat/DraftTranslateButton.swift#struct DraftLangSheet", android: "screens/DraftTranslate.kt#fun DraftLangSheet" }),
    s("send-to", "window", "Send to…: share from another app", { ios: "Common/SendToSheet.swift#struct SendToSheet", android: "screens/SendToSheet.kt#fun SendToSheet" }),
    s("report", "window", "Report", { desktop: modal("Report"), ios: chat + "confirmationDialog(app.l10n.report", android: chats + "strings.reportTitle" }),
    s("image", "window", "Viewer: image, video, PDF, text", { web: "viewer.ts#", desktop: modal("Viewer"), ios: "Viewer/MediaViewer.swift#struct MediaViewer", android: "viewer/ViewerScreen.kt#fun ViewerScreen" }),
  ],
  "Direct messages": [
    s("messages", "page", "Messages", { web: "app/spaces/contact-book.ts#", desktop: "sidebar/friends.rs#", ios: "Messages/MessagesView.swift#struct MessagesView", android: "screens/MessagesScreen.kt#fun MessagesScreen" }),
    s("dm", "page", "Direct message conversation", { web: "app/chat/conversations.ts#", desktop: "mod.rs#Dm { with", ios: "Messages/MessagesView.swift#ChatView(destination", android: chats + "fun DmChatScreen" }),
    s("dm-info", "panel", "Conversation info", { web: "app/chat/dm-info.ts#", desktop: "dm_panel/info_panel.rs#fn render_info_panel", ios: "Messages/ConversationInfoView.swift#struct ConversationInfoView", android: "screens/DmInfoSheet.kt#fun DmInfoSheet" }),
    s("dm-bubble", "panel", "Conversation bubble over the app", { web: "app/chat/dm-dock.ts#", desktop: "dm_dock.rs#fn render_dm_dock" }),
    s("friend-add", "window", "Add a friend", { ios: "Messages/MessagesView.swift#struct AddFriendSheet", android: "screens/MessagesScreen.kt#if (showAddFriend)" }),
    s("group-new", "window", "New group", { web: "app/friends/friends.ts#'New group'", desktop: modal("GroupDm"), ios: "Messages/MessagesView.swift#struct CreateGroupSheet", android: "screens/MessagesScreen.kt#if (showNewGroup)" }),
    s("person", "window", "Profile card", { web: "app/friends/profile-card.ts#aria-modal", desktop: modal("UserProfile"), ios: "Profile/PersonCardView.swift#struct PersonCard: View", android: "screens/PersonSheet.kt#fun PersonSheet" }),
    s("e2ee", "window", "Conversation encryption", { ios: chat + "struct E2eeSessionSheet", android: chats + "fun E2eeSessionBottomSheet" }),
  ],
  "Voice and calls": [
    s("voice", "page", "Voice room or call", { web: "app/voice/room-stage.ts#", desktop: "room/voice_stage/mod.rs#fn render_voice_stage", ios: "Voice/VoiceStageView.swift#struct VoiceStageView", android: "screens/VoiceRoomScreen.kt#fun VoiceRoomScreen" }),
    s("voice-full", "window", "Full-screen camera or share", { web: "app/voice/screens.ts#full screen", desktop: "stream_view.rs#", ios: "Voice/VoiceStageView.swift#struct FullscreenVoiceTileView", android: "screens/VoiceRoomScreen.kt#fun FullscreenVideoDialog" }),
    s("ring", "panel", "Incoming call", { web: "index.html#ringcard", desktop: "app/render/mod.rs#render_incoming_ring", ios: "RootView.swift#func incomingCallBanner", android: "components/CommonComponents.kt#fun IncomingCallOverlay" }),
    s("voice-code", "window", "Call privacy code", { ios: "Voice/VoiceStageView.swift#$showPrivacyCode", android: "screens/VoiceRoomScreen.kt#if (showPrivacyCodeDialog)" }),
    s("voice-settings", "window", "Microphone, sound and camera of the call", { ios: "Voice/VoiceSettingsSheet.swift#struct VoiceSettingsSheet", android: "components/VoiceSettingsSheet.kt#fun VoiceSettingsSheet" }),
    s("soundbox", "panel", "Soundboard", { ios: "Voice/SoundboxSheet.swift#struct SoundboxSheet", android: "screens/SoundboxSheet.kt#fun SoundboxSheet" }),
    s("screen-pick", "window", "Choose the screen to share", { desktop: modal("ScreenPicker") }),
    s("watch", "panel", "Watch together", { web: "watch-ui/launcher.ts#", desktop: "watch/mod.rs#pub fn render_watch_panel", ios: "Voice/WatchStageView.swift#struct WatchListSheet", android: "watch/WatchStage.kt#fun WatchChoices" }),
    s("radio", "panel", "Room radio", { web: "watch-ui/radio-stage.ts#", desktop: "watch/mod.rs#render_active_radio" }),
    s("clips", "window", "Clips & recordings", { web: "rec-ui.ts#function openLibrary", desktop: modal("ClipsLibrary") }),
    s("clip-cut", "window", "Make a video clip", { web: "rec-ui.ts#'Make a clip')", desktop: modal("VideoClip") }),
    s("rate", "window", "Rating after a call", { web: "rate.ts#", desktop: "rate_card.rs#fn render_rate_card" }),
  ],
  "Loot": [
    s("loot", "page", "Loot & Inventory", { web: "loot-ui.ts#", desktop: "loot/mod.rs#", ios: "Profile/DropsInventoryView.swift#struct DropsInventoryView", android: "screens/LootScreen.kt#fun LootScreen" }),
  ],
  "Profile and settings": [
    s("me", "page", "Profile", { web: "app/account.ts#'profile' | 'voice'", desktop: "settings/profile/mod.rs#fn render_tab_profile", ios: profile + "ProfileView", android: me + "fun ProfileScreen" }),
    s("set-audio", "tab", "Settings: Audio & video", { web: "app/settings/page.ts#t.secAudioVideo", desktop: "settings/audio/mod.rs#fn render_tab_audio", ios: profile + "AudioSettingsView" }),
    s("set-notifications", "tab", "Settings: Notifications", { web: "app/account.ts#'notifications'", desktop: "settings/notifications/mod.rs#fn render_tab_notifications", ios: profile + "NotificationSettingsView" }),
    s("set-look", "tab", "Settings: Appearance & language", { web: "app/account.ts#'prefs'", desktop: "settings/appearance/mod.rs#fn render_tab_appearance", ios: "Profile/AppearanceSettingsView.swift#struct AppearanceSettingsView", android: "screens/LookScreen.kt#fun LookScreen" }),
    s("set-account", "tab", "Settings: Account", { web: "app/settings/page.ts#t.secAccount", desktop: "settings/account/mod.rs#fn render_tab_account", ios: "Profile/AccountSettingsView.swift#struct AccountSettingsView", android: "screens/AccountScreen.kt#fun AccountScreen" }),
    s("account-delete", "window", "Delete one's account", { web: "goodbye.ts#", desktop: modal("DeleteAccount"), ios: "Profile/DeleteAccountSheet.swift#struct DeleteAccountSheet", android: "screens/GoodbyeSheet.kt#fun GoodbyeSheet" }),
    s("set-agent", "tab", "Settings: AI agents", { desktop: "settings/agent.rs#fn render_tab_agent" }),
    s("vault", "window", "Key vault", { ios: profile + "E2eeVaultSheet", android: me + "fun E2eeVaultModalSheet" }),
  ],
  "Feedback and what's new": [
    s("feedback", "window", "Send feedback", { web: "feedback.ts#", desktop: modal("Feedback"), ios: "Common/FeedbackAndWhatsNewSheets.swift#struct FeedbackSheet", android: "screens/FeedbackSheet.kt#fun FeedbackSheet" }),
    s("news", "window", "What's new", { web: "index.html#id=\"notes\"", desktop: modal("WhatsNew"), ios: "Common/FeedbackAndWhatsNewSheets.swift#struct WhatsNewSheet", android: "screens/ExtrasScreens.kt#fun WhatsNewSheet" }),
    s("update", "window", "Update in progress", { desktop: "chrome/updates.rs#fn render_update_overlay" }),
  ],
  "Outside the app": [
    s("widget", "outside", "Home screen widget", { ios: "/clients/ios/App/Widgets/RooftopWidgets.swift#struct RooftopLiveWidget: Widget", android: "/clients/android/app/src/main/AndroidManifest.xml#.RooftopVoiceWidgetProvider" }),
    s("live-activity", "outside", "Ongoing call, outside the app", { ios: "/clients/ios/App/Widgets/RooftopWidgets.swift#struct RooftopVoiceLiveActivity" }),
    s("share-extension", "outside", "Rooftop in the Share menu", { ios: "/clients/ios/App/Share/ShareViewController.swift#" }),
    s("overlay", "outside", "Who is speaking, on top of a game", { desktop: "/clients/desktop/crates/rooftop-platform/src/overlay.rs#" }),
    s("popout", "outside", "Screen share in its own window", { web: "stream-popout.ts#", desktop: "/clients/desktop/crates/rooftop-platform/src/stream_popout.rs#pub fn open_stream_popout_window" }),
    s("tray", "outside", "Tray menu, next to the clock", { desktop: "/clients/desktop/crates/rooftop-platform/src/os_shell/tray/native.rs#pub fn spawn_system_tray" }),
    s("patch-notes", "outside", "Release notes page", { web: "/worker/app.ts#'/patch-notes'" }),
    s("invite-page", "outside", "Invite page", { web: "/worker/app.ts#/i/" }),
  ],
  "Rooftop team": [
    s("admin-page", "outside", "/admin page, on its own", { web: "/server/admin/ui/bundle.ts#" }, true),
  ],
};

export const SCREENS: Screen[] = Object.entries(GROUPS).flatMap(([group, all]) => all.map((one) => ({ ...one, group })));

/** The file and the words that prove a screen, from the repository. */
export function placeOf(platform: Platform, at: string): { file: string; words: string } {
  const cut = at.indexOf("#");
  const short = at.slice(0, cut);
  return { file: short.startsWith("/") ? short.slice(1) : ROOTS[platform] + short, words: at.slice(cut + 1) };
}

export const countOf = (platform: Platform): number => SCREENS.filter((one) => one.at[platform]).length;
