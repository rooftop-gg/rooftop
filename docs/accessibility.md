# Screen readers in the native app

What `gpui-ce 0.3.0` (the version in `clients/desktop/Cargo.lock`) gives to screen readers, what Rooftop exposes in the AccessKit tree, and how to wire a new control.

## What gpui-ce 0.3.0 offers

- **AccessKit is built in.** `gpui-ce` depends on `accesskit 0.24` and re-exports it
  (`gpui::accesskit`, `gpui::Role`, `gpui::Toggled`; `gpui-ce/src/gpui.rs`). Each window builds
  an AccessKit tree during prepaint and sends it to the platform adapter
  (`gpui-ce/src/window/a11y.rs`, module docs).
- **Every desktop platform has its adapter.** Linux: `accesskit_unix` (AT-SPI over D-Bus, Orca),
  in both the X11 and the Wayland window (`gpui_ce_linux/src/linux/{x11,wayland}/window.rs`,
  `a11y_init`); our patched copy in `clients/desktop/patches/gpui_ce_linux` keeps it untouched (the patch only
  touches emoji fonts, clipboard and drag-and-drop). Windows: `accesskit_windows` (UI Automation, NVDA and
  Narrator, `gpui_ce_windows/src/window.rs`). macOS: `accesskit_macos` (VoiceOver, in
  `gpui_ce_macos`'s dependencies in `Cargo.lock`).
- **The tree is only built while a screen reader is connected**, so it costs nothing otherwise.
  `Window::is_a11y_active()` says whether this frame builds it (gate costly labels on it).
  `Application::new_inaccessible` turns it off; Rooftop does not call it.
- **On `div().id(..)`** (`StatefulInteractiveElement`, `gpui-ce/src/elements/div.rs`):
  `role`, `aria_label`, `aria_description`, `aria_hidden`, `aria_selected`, `aria_expanded`,
  `aria_toggled`, `aria_disabled`, `aria_value`, `aria_placeholder`, numeric values, `aria_level`,
  `aria_position_in_set` / `aria_size_of_set`, grid indices, `aria_modal`, `aria_live`,
  `aria_live_atomic`, `aria_keyshortcuts`, `on_a11y_action`, `a11y_synthetic_children`.
- **`on_click` already answers the screen reader's Click action** on a node, and focus
  handles answer Focus (guide « Respond to actions »).
- **Text inputs are already exposed.** `gpui_ce_elements`' `text_input` / `text_area` report
  `TextInput` / `MultilineTextInput` with their value, caret, selection and placeholder
  (`gpui_ce_elements/src/editable_text/element.rs:310-350`).
- **Announcements go through live regions.** A node whose `live` is not `Off` (set on itself or
  inherited from an ancestor) is announced when it **appears with a name** or when **its name
  changes**: `accesskit_atspi_common/src/adapter.rs:72-77` and `node.rs:575-577` (AT-SPI
  `object:announcement`), `accesskit_windows/src/adapter.rs:257-263, 314-324`
  (`UIA_LiveRegionChangedEventId`). There is no « announce this string » call.
- **Testing without a screen reader:** `TestApp` + `Window::set_a11y_forced(true)` +
  `Window::a11y_tree()` in tests (needs gpui's `test-support` feature);
  `Application::with_accessibility_forced()` + `Window::debug_a11y_tree_json()` in a running app.
- Guide: `gpui-ce-0.3.0/docs/guides/accessibility.md`.

## The rules that bite

1. **No id, no node.** A node needs a `GlobalElementId` (`a11y.rs`, « Nodes without
   GlobalElementId… are not included »). A plain string child (`.child("Envoyer")`) is a `Text`
   with no id: it is **not in the tree** (`gpui-ce/src/elements/text.rs`). Use `aria_label` on the
   control, or `text!()` when the text must be its own node.
2. **No role, no node.** A `div` gets a node only with `.role(..)` other than `GenericContainer`
   (`div.rs:2738-2744`). `.role(Role::GenericContainer)` panics in debug builds (`div.rs:1754`).
3. **Children without a node are skipped**, nodes attach to the nearest ancestor that has one.
4. **Live regions announce on appear or rename only.** The same name twice is not announced
   again; switching rooms re-adds every child of a live container, so a live message list would
   read the whole history. Hence one small announcer node per new message, below.
5. **`on_mouse_down` alone gives no Click action.** Only `on_click` (or `on_a11y_action`) does.
6. Debug builds panic on `set_focus` for a node not registered as focusable and on
   `set_active_descendant` on the focused node (`a11y.rs:237-272`): don't hand-roll those.

## Baseline before accessibility wiring

Before adding explicit AccessKit wiring in `clients/desktop/src/ui/`, only the top-level window
(named « Rooftop » from its title) and text inputs (chat composer, search, dialogs) appeared in
the tree: rooms, messages, people, and icon buttons had no roles or labels.

## How to wire a control

```rust
use gpui::{Role, Toggled, accesskit};

// Icon button: the tooltip text is its name.
div().id("chat-send-btn").role(Role::Button).aria_label(w.t("Envoyer", "Send"))
    .tooltip(tooltip_pill(w.t("Envoyer", "Send"), t)).on_click(..)

// On/off button.
div().id("mic").role(Role::Button).aria_label(label).aria_toggled(Toggled::from(muted))

// A list and its rows: the row carries the whole sentence.
div().id("rooms-scroll").role(Role::List).aria_label(w.rooms())
div().id(row_id).role(Role::ListItem).aria_label(a11y::room_label(..)).aria_selected(on)

// Decoration that would repeat the label.
div().id("x").aria_hidden()
```

New message read aloud: `ui/a11y.rs` keeps, per open conversation, the last message already
known (`ChatAnnouncer`); a message from someone else that arrives after the conversation is
open renders one zero-size node `("chat-announce", msg_id)` with `Role::Status`,
`aria_live(Polite)` and the label « Liam, 18:43 : on y va ? ». A new id is a new node, so it is
announced once, without cutting speech, even when two messages have the same words.

## Current accessibility coverage

- Left column: the `Salons | Amis` tabs (`TabList` / `Tab`, selected, unread count), the room
  list (`List`) with one `ListItem` per room (« Général, fermé, 2 en vocal, tu y es, 3 mentions »,
  selected when open, Click opens it) and per person in its voice (« Liam, micro coupé »), the
  friends list (« Léa, En vocal · Musique, 2 non lus »), « Nouveau salon », « Copier mon lien ».
- Conversation: the message list (`List` « Messages ») with one `ListItem` per message, wizz,
  sound and call line on screen (the thread uses a virtualized `gpui::list`, so off-screen rows
  are materialized as the screen reader scrolls to reach them), and per message still being sent (« Envoi : … », « Pas envoyé : … » with
  Réessayer and Supprimer); « Charger plus anciens », « En bas ». Sentences are built only while
  `is_a11y_active()`.
- Buttons named by their tooltip through `TipButton::tip_button` (`ui/a11y.rs`): micro, son,
  caméra, partage, soundbox, quitter le vocal, répondre, réagir, modifier, supprimer, GIF, émoji,
  soundbox, wizz, fichier, envoyer, ajouter un ami, the fold arrows.
- The composer is named by its placeholder.
- New message read aloud: `ChatAnnouncer` + `a11y::announcer`, above.
- Private message bubbles: « Bulle de Léa », with her state as its description, read when one comes to
  the bubble and never announced when it changes; in a conversation, whose face and what time.
- Left as they were, because their action is a menu a screen reader cannot read yet: « Gérer le
  salon », « Plus d'actions » on a message, the audio tools.
- Tests: `cargo test a11y` checks the sentences, the announcer's choices and, through
  `TestApp`, that the button, the row and the polite live node are in the real AccessKit tree and
  that the screen reader's Click runs the click handler.

## Not possible or not done with 0.3.0

- No direct « speak this » API: announcements need a live node (rule 4).
- On Wayland, window position is unknown (`a11y_update_window_bounds` is a no-op in
  `wayland/window.rs`), so Orca's on-screen highlight and mouse review may be offset. Reading
  and actions are unaffected.
- Tab order: Rooftop's buttons are not focusable from the keyboard (no `track_focus` /
  `tab_index`); a screen reader reaches them through its object navigation (Orca flat review,
  NVDA object navigation, Narrator scan mode), not with Tab. Keyboard focus is a separate effort.
- Menus and dialogs (`menu/`, `modals/`, `settings/`) are still being labelled incrementally.
- Manual end-to-end verification with platform screen readers (Orca on Linux, NVDA/Narrator on Windows, VoiceOver on macOS) is tracked as ongoing QA alongside automated `TestApp` AccessKit tree assertions.
