# Rooftop Product & UX Design Invariants

Canonical product, navigation, and interaction invariants for Rooftop across Desktop (`clients/desktop/`), Web (`clients/web/`), iOS (`clients/ios/`), Android (`clients/android/`), and the instance back office. Read this document before changing navigation, layout, presence, or core room flows.

---

## 1. Core Purpose

**Be together to talk, play, and share screens, only when you choose to be there.**

- **Intentional presence**: opening Rooftop means you are available; closing or signing out means you are gone. Rooftop never broadcasts what application or game you are running, never displays "last seen X minutes ago" surveillance, and never gates basic communication behind identity checks or ad-tech upsells.
- **Direct access**: the primary question on opening the app is who is here and how to join them in one click.

## 2. Presence & Status

- **Online vs. Offline**: friends are grouped cleanly into **Online** and **Offline** lists.
- **Three explicit statuses** (accessible from the avatar menu, system tray, and profile):
  - **Online** (green): available and receiving normal alerts.
  - **Away** (amber): manual, or automatic after 5 minutes of inactivity or on entering an AFK voice channel; clears automatically when you return.
  - **Busy** (red): quiet mode that silences alert sounds, OS/push notifications, toasts, and wizz shakes.
- **Short personal status**: optional custom message (up to 80 characters) displayed under your display name and synchronized across devices.
- **Sign-out means exit**: signing out closes the active session cleanly without leaving a passive ghost presence.

### Profile banners

The profile palette opens the image picker. Drag and zoom to frame a 3:1 banner, then apply to upload only the cropped 1200 × 400 image. Removing it restores the original gradient. The accent, avatar and message style stay independent.

Home stores the optional `profileBanner` file ID on the account and shares it with the profile, friends and hosted member cards. Omitting the field preserves the image, while an explicit null removes it. Older clients keep displaying the accent. Banners are never stamped onto messages.

## 3. Navigation & Unified Layout

- **One layout across wide screens**: Desktop and Web share one unified navigation model regardless of account state.
  - The left rail leads everywhere: Home / Messages at the top, followed by joined servers, plus **Create** and **Join** actions.
  - **Settings** replaces the left rail with its own navigation menu and a clear **Back** control.
  - No stacked top tab bars and no divergent UI layouts per account tier or state.
- **Mobile navigation**: iOS and Android place the same top-level destinations in the native bottom bar while preserving native sheets, context menus, and OS back gestures.
- **Startup & restore**: Rooftop opens on Messages (restoring the last active conversation across restarts and updates).
- **Window sizing on desktop**: compact and extended window sizes share the same hierarchy and remember their last size on relaunch.

## 4. Rooms, Voice, Screen Sharing & Private Channels

- **One voice seat at a time**: entering a voice channel or DM/group call immediately leaves any other active voice seat across servers and direct calls.
- **Direct room canvas**:
  - No extra toolbar stacked above a room. The stage and chat start directly beneath the top bar.
  - Top-left of the room shows the channel name (highlighted when voice is active) and a compact subtitle with live participant count and an editable topic.
  - Top-right shows **Invite** (friends list, channel link, and friend link).
  - Top bar keeps the sidebar toggle on the left, global/space search (`Ctrl+K` / `Cmd+K`) centered, and the text-panel toggle anchored on the right (with its unread dot even outside voice).
- **Reading is not joining**: browsing a server shows channel messages without placing you in a voice room until you explicitly click to join.
- **Unread indicators**: channels with unread messages stand out in bold with a clean marker rather than noisy numeric counters. `@Name` mentions notify directly and jump straight to the referenced line.
- **Recent mentions** appear under Inbox > Mentions on desktop and web, and in the room chat menu on Android and iOS. The list searches the active server for the current member name and keeps read messages visible. Each excerpt opens the original message. The server returns the latest page of searchable messages in accessible channels. Desktop and web also include matches from locally loaded conversations.
- **Private channels**: locked channels hide text and voice from non-members; outsiders see the lock and can knock to request access from someone inside.
- **Direct & group calls**: launched from a conversation header (voice, up to 4K 120 fps screen sharing, and soundboard; up to 10 participants in a group call), ringing for 45 seconds with a joinable call card persisted in the conversation history.
- **Mobile screen sharing**: iOS (iOS 27+ in-process ScreenCaptureKit) and Android (MediaProjection via `CallService` with notification stop control and even H.264 dimensions) both broadcast and view shared screens inside E2EE voice rooms and calls.
- **Soundboard**: built-in sounds plus up to 12 user-uploaded clips (trimmed to 5 seconds from audio onset and loudness-normalized), playable in live rooms/calls or sent inline in chat.

## 5. Cold Start & First Value

- **Honest empty states, zero fake data**: a fresh account or new server never displays fabricated sample messages, contacts, or dashboards. Empty states explain what is missing and offer one real action (add a friend, create a server, join by link).
- **Zero audio-wizard friction**: joining a voice channel immediately lets you listen without blocking behind a mandatory microphone setup screen. Audio devices, push-to-talk, and local AI noise suppression live in Settings.
- **Explicit invite consent**: opening a `rooftop://` or web invite link always asks explicit confirmation before joining a server.
- **Self-hosted independence**: a standalone self-hosted server serves the web client, built-in **Server settings** (login methods, SMTP, local accounts, container health), configurable local authentication (email + password, email code via SMTP, passkey), and embedded voice with zero external SaaS calls ([`self-hosting.md`](self-hosting.md)).

## 6. Design System & Cross-Platform Parity

- **Single token source**: `shared/design/tokens.json` is the canonical source for colors, spacing, and scale across Web, Desktop, iOS, and Android (`npm run design`).
- **Six themes**: `obsidian`, `onyx`, `sumi`, `ruri`, `hinoki`, and `paper`, paired with Barlow typography.
- **Platform roles**: Desktop (`clients/desktop/`, Rust GPUI) is the visual reference for Web (`clients/web/`, verified by `npm run test:iso`). Native iOS (SwiftUI) and Android (Kotlin / Jetpack Compose) share colors, copy, icons, permissions, and behavior while following native platform conventions.
- **Instance back office**: the overview screen fits a single viewport with zero vertical scroll, displaying `4 ± 1` clickable summary cards that navigate directly into dedicated detail views (including live host and relay telemetry in the Nodes view).
- **11-language parity**: every user-facing string ships with translations across all supported locales (`shared/lang/`).

## 7. Privacy, Security & Delivery Guarantees

- After unfriending, both participants can read their previous direct messages in DM history. The archive stops at removal. Blocking removes access to it on both sides. A message request requires the recipient’s permission, with friends only as the default. On a shared server, use the verified account handle to start a request. The server checks permission again when sending.
- **Post-quantum E2EE**: OpenMLS (X-Wing) + SFrame encrypts voice, video, and screen sharing, alongside 1-click opt-in post-quantum E2EE for DMs, group DMs, and encrypted private channels across all four apps ([`cryptography.md`](cryptography.md)).
- **Zero third-party scripts on E2EE origins**: the web app and native clients never load external analytics or ad-tracking scripts.
- **Fail-closed uploads & honest delivery states**: messages appear immediately with inline delivery states (`Sending…`, `Waiting for connection`, `Problem on our side`, `Not sent · Retry`, `Refused`) and never misattribute server outages to the user's network ([`sending.md`](sending.md)).
