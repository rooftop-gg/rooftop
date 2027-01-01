//! Private messages without leaving where one is: a round bubble with the friend's photo in the bottom right corner,
//! one per conversation written in or opened, in place of the message card. A bubble opens a small window (two at
//! most, the oldest folds back into its bubble); closing a window keeps its bubble nearby; the pile of bubbles never
//! grows past the window, it scrolls. The same rules as the site and the phones (src/app/chat/dm-dock-state.ts).

use crate::ui::*;
use crate::ui::a11y::TipButton;
use gpui::{AnyElement, Div, Stateful, relative};
use crate::ui::pieces::badge::{capped, count_badge};
use crate::ui::pieces::button::icon_button;

/// Windows open at once, at most.
pub const DM_WINDOWS_MAX: usize = 2;
const WINDOW_W: f32 = 340.;
const WINDOW_H: f32 = 500.;
const BUBBLE: f32 = 52.;
/// Lines drawn in a window, and as many more each time one scrolls up to the first; past the most, Messages.
/// Every line is laid out at each frame: 120 fit in one at 60 Hz (14 ms in release), 240 took 31 ms.
const DM_LINES: usize = 60;
const DM_LINES_MAX: usize = 120;
/// Older lines asked for that did not come: scrolling up asks again after this.
const DM_OLDER_AGAIN: Duration = Duration::from_secs(3);
/// How long the first line of what arrived stays beside the pile.
pub const DM_TIP_SECS: u64 = 4;

/// The bubbles and the windows, as data.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DmDock {
    /// The conversations with a bubble, the newest last (nearest the corner).
    pub bubbles: Vec<String>,
    /// The conversations open in a window, the oldest first.
    pub open: Vec<String>,
}

/// A window whose lines no longer follow the last one: which it draws, and the one that stays in place whatever comes
/// above (older lines) or below (a new one).
#[derive(Default)]
pub struct ScrolledUp {
    /// The first line drawn; those that arrive below take none away.
    pub from: u64,
    /// The last one drawn, when a line far from the present was asked for; 0: up to the present.
    to: u64,
    /// A line asked for (a quote, a pin, a result) not in the middle of the window yet, and the first line held when
    /// older ones were last asked to find it.
    seek: Option<(u64, u64)>,
    /// The line held in place, and how far its foot was from the top of the lines at the last paint.
    held: u64,
    held_at: Option<f32>,
    /// How far down it was at the last frame.
    top: Option<f32>,
    /// The lines and the held one, as last painted.
    lines_rect: menu::AnchorBoundsSlot,
    held_rect: menu::AnchorBoundsSlot,
    /// Older lines asked for, not here yet.
    asked: Option<Instant>,
}

impl ScrolledUp {
    /// Marks the whole of the lines, to know where the held one stands in it.
    pub(in crate::ui) fn track_lines(&self) -> AnyElement {
        menu::track_anchor_bounds(self.lines_rect.clone())
    }

    /// Marks this line when it is the one held in place.
    pub(in crate::ui) fn track_line(&self, id: u64) -> Option<AnyElement> {
        (id == self.held).then(|| menu::track_anchor_bounds(self.held_rect.clone()))
    }

    fn hold(&mut self, id: u64) {
        self.held = id;
        self.held_at = None;
        self.held_rect.set(None);
    }

    /// How much lower the held line stands since the last paint.
    fn moved(&mut self) -> f32 {
        let (Some(held), Some(lines)) = (self.held_rect.take(), self.lines_rect.get()) else { return 0. };
        let now = f32::from(held.bottom() - lines.top());
        self.held_at.replace(now).map_or(0., |before| now - before)
    }
}

impl DmDock {
    /// A message arrives: its bubble comes nearest the corner. Nothing opens by itself; an open window stays put.
    pub fn arrive(&mut self, id: &str) {
        if self.open.iter().any(|o| o == id) || self.bubbles.last().is_some_and(|b| b == id) {
            return;
        }
        self.bubbles.retain(|b| b != id);
        self.bubbles.push(id.to_string());
    }

    /// A bubble opens its window; past `max`, the oldest window goes back into its bubble. The folded ones come back.
    pub fn open(&mut self, id: &str, max: usize) -> Vec<String> {
        if !self.bubbles.iter().any(|b| b == id) {
            self.bubbles.push(id.to_string());
        }
        self.open.retain(|o| o != id);
        self.open.push(id.to_string());
        let keep = max.max(1);
        let over = self.open.len().saturating_sub(keep);
        self.open.drain(..over).collect()
    }

    /// A window folded back into its bubble.
    pub fn reduce(&mut self, id: &str) {
        self.open.retain(|o| o != id);
    }

    /// Unlike removing the avatar, leaving a window keeps a recent shortcut.
    pub fn to_recent(&mut self, id: &str) {
        if self.is_open(id) {
            self.reduce(id);
            self.arrive(id);
        }
    }

    /// Remove the shortcut too, e.g. on dismissal or transfer to Messages.
    pub fn close(&mut self, id: &str) {
        self.open.retain(|o| o != id);
        self.bubbles.retain(|b| b != id);
    }

    pub fn is_open(&self, id: &str) -> bool {
        self.open.iter().any(|o| o == id)
    }
}

impl RooftopApp {
    fn dm_dock_name(&self, id: &str) -> String {
        if let Some(g) = self.dm_groups.iter().find(|g| g.id == id) {
            return g.display_name(self.home_me.as_deref().unwrap_or(""));
        }
        self.friends.iter().find(|f| f.id == id).map(|f| f.name.clone()).unwrap_or_else(|| "?".into())
    }

    fn dm_dock_unread(&self, id: &str) -> u32 {
        self.friends
            .iter()
            .find(|f| f.id == id)
            .map(|f| f.unread)
            .or_else(|| self.dm_groups.iter().find(|g| g.id == id).map(|g| g.unread))
            .unwrap_or(0)
    }

    fn dm_dock_photo(&self, id: &str) -> crate::assets::ResolvedAvatar {
        let name = self.dm_dock_name(id);
        let avatar = self.friends.iter().find(|f| f.id == id).and_then(|f| f.avatar.clone());
        self.resolve_avatar_state(avatar.as_deref(), None, true, &name)
    }

    /// Nothing of the bubbles stays: signed out, or another account in.
    pub fn dm_dock_forget_all(&mut self, cx: &mut Context<Self>) {
        if self.voice_note_rec.as_ref().is_some_and(|note| matches!(note.at, At::Dock(_))) {
            self.cancel_voice_note(cx);
        }
        for id in std::mem::take(&mut self.dm_dock).bubbles {
            self.dm_dock_forget_view(&id, cx);
        }
        self.dm_dock_tip = None;
        self.dock_writing.clear();
        self.dm_dock_loaded.clear();
    }

    /// Connected (again): another account finds none of the bubbles; the open windows' lines are reloaded before
    /// anything in them is marked read (what came while away stays unread until it is shown).
    pub fn dm_dock_welcome(&mut self, me: &str, cx: &mut Context<Self>) {
        if self.dm_dock_account.as_deref() != Some(me) {
            self.dm_dock_forget_all(cx);
            self.dm_dock_account = Some(me.to_string());
        }
        self.dm_dock_loaded.clear();
        // Older lines asked before the connection dropped may never come: scrolling up asks again.
        for up in self.dm_dock_up.values_mut() {
            up.asked = None;
        }
        if self.last_window_focused {
            let open_ids = self.dm_dock.open.clone();
            for id in open_ids {
                self.send_dm_history(id, None);
            }
        }
    }

    /// The app back in front: its open windows are read, those not reloaded since the connection came back are
    /// reloaded instead (the server reads them as it sends them, and they show then).
    pub fn dm_dock_back_in_front(&mut self) {
        let open_ids = self.dm_dock.open.clone();
        for id in open_ids {
            if self.dm_dock_loaded.contains(&id) {
                self.dm_dock_read(&id);
            } else {
                self.send_dm_history(id, None);
            }
        }
    }

    /// What comes in its window is seen: the app in front, its lines here and at the last one.
    pub(in crate::ui) fn dm_dock_is_seen(&self, id: &str) -> bool {
        self.last_window_focused
            && self.dm_dock.is_open(id)
            && self.dm_dock_loaded.contains(id)
            && self.dm_dock_pinned.contains(id)
    }

    /// What waited in its window is read, once seen.
    fn dm_dock_read(&mut self, id: &str) {
        if !self.dm_dock_is_seen(id) {
            return;
        }
        let friend = self.friends.iter_mut().find(|f| f.id == id).map(|f| &mut f.unread);
        let group = self.dm_groups.iter_mut().find(|g| g.id == id).map(|g| &mut g.unread);
        if let Some(unread) = friend.or(group) {
            *unread = 0;
        }
        let _ = self.home_cmd_tx.send(HomeCommand::MarkRead(id.to_string()));
    }

    /// A private message came while its conversation is not on screen: its bubble, and its first line for a moment.
    pub fn dm_dock_arrive(&mut self, id: &str, preview: String, quiet: bool) {
        // Signed out, what was on its way for the account gone makes no bubble.
        if self.home_me.is_none() {
            return;
        }
        if self.dm_dock.is_open(id) {
            if self.dm_dock_pinned.contains(id)
                && let Some(s) = self.dm_dock_scrolls.get(id)
            {
                s.scroll_to_bottom();
            }
            return;
        }
        self.dm_dock.arrive(id);
        self.dm_dock_tip = (!quiet).then(|| (id.to_string(), preview, Instant::now() + Duration::from_secs(DM_TIP_SECS)));
        self.dm_dock_pile.scroll_to_bottom();
    }

    /// A bubble opens its window: its lines asked for and read, what was being written to them back, the keyboard in it.
    pub fn dm_dock_open(&mut self, id: &str, cx: &mut Context<Self>) {
        for folded in self.dm_dock.open(id, DM_WINDOWS_MAX) {
            self.dm_dock_forget_view(&folded, cx);
        }
        if self.dm_dock_tip.as_ref().is_some_and(|t| t.0 == id) {
            self.dm_dock_tip = None;
        }
        if !self.dock_writing.contains_key(id) {
            let key = Self::translate_scope_key(true, id);
            let draft = self.chat_drafts.get(&key).cloned().unwrap_or_default();
            let mut wr = Writing::new(At::Dock(id.to_string()), &draft, cx);
            if let Some((line, quiet)) = self.reply_drafts.remove(&key) {
                wr.reply_to = Some(line);
                wr.reply_quiet = quiet;
            }
            self.dock_writing.insert(id.to_string(), wr);
        }
        let scroll = self.dm_dock_scrolls.entry(id.to_string()).or_insert_with(gpui::ScrollHandle::new);
        self.dm_dock_pinned.insert(id.to_string());
        self.dm_dock_scroll_max.remove(id);
        scroll.scroll_to_bottom();
        self.send_dm_history(id.to_string(), None);
        let _ = self.home_cmd_tx.send(HomeCommand::MarkRead(id.to_string()));
        self.audio_shared.push_telemetry("feat_dm_bubble", "bubble_open".to_string());
        self.touched = At::Dock(id.to_string());
        self.auto_focus_chat = Some(self.touched.clone());
    }

    /// Its window goes: what is written there stays, not what was open over it nor a voice message being recorded.
    fn dm_dock_forget_view(&mut self, id: &str, cx: &mut Context<Self>) {
        let at = At::Dock(id.to_string());
        if let Some(wr) = self.dock_writing.get(id) {
            wr.window_rect.set(None);
            wr.lines_rect.set(None);
        }
        if self.picker_for == at {
            self.close_picker_board();
        }
        if self.touched == at {
            self.touched = At::Main;
        }
        if self.voice_note_rec.as_ref().is_some_and(|note| note.at == at) {
            self.leave_voice_note(cx);
        }
        self.dm_dock_scrolls.remove(id);
        self.dm_dock_pinned.remove(id);
        self.dm_dock_scroll_max.remove(id);
        self.dm_dock_up.remove(id);
        let scope = MsgSelectionScope::DmDock(dm_dock_scope_id(id));
        if self.msg_selection.as_ref().is_some_and(|s| s.scope == scope) {
            self.msg_selection = None;
        }
    }

    pub fn dm_dock_reduce(&mut self, id: &str, cx: &mut Context<Self>) {
        self.dm_dock.reduce(id);
        self.dm_dock_forget_view(id, cx);
    }

    /// A window closed: its words and its reply wait in the conversation, as when one leaves it in Messages.
    pub fn dm_dock_close(&mut self, id: &str, cx: &mut Context<Self>) {
        if let Some(mut wr) = self.dm_dock_take(id, cx) {
            let text = wr.input.read(cx).as_str().to_string();
            self.keep_draft(Self::translate_scope_key(true, id), text, wr.reply_to.take(), wr.reply_quiet);
        }
    }

    /// The bubble and its window go, what was being written there is handed over.
    pub(in crate::ui) fn dm_dock_take(&mut self, id: &str, cx: &mut Context<Self>) -> Option<Writing> {
        self.dm_dock.close(id);
        self.dm_dock_forget_view(id, cx);
        self.dm_dock_tip.take_if(|tip| tip.0 == id);
        self.dock_writing.remove(id)
    }

    /// The window grows into Messages: the conversation opens there with all that was being written, its bubble goes.
    pub fn dm_dock_grow(&mut self, id: &str, cx: &mut Context<Self>) {
        self.audio_shared.push_telemetry("feat_dm_bubble", "bubble_grow".to_string());
        self.open_dm(id);
        self.commit_thread_view_switch(cx);
    }

    /// Its lines follow the last one from now on: what came meanwhile is seen.
    pub(in crate::ui) fn dm_dock_pin(&mut self, id: &str) {
        if let Some(s) = self.dm_dock_scrolls.get(id) {
            s.scroll_to_bottom();
        }
        if self.dm_dock_pinned.insert(id.to_string()) && self.dm_dock_unread(id) > 0 {
            self.dm_dock_read(id);
        }
    }

    /// Page Up or Page Down in its window, as in Messages (`page_chat`). False when its lines fit in it.
    pub(in crate::ui) fn dm_dock_page(&mut self, id: &str, up: bool) -> bool {
        let Some(s) = self.dm_dock_scrolls.get(id).cloned() else { return false };
        let (max, page) = (f32::from(s.max_offset().y).max(0.0), f32::from(s.bounds().size.height) * 0.85);
        if max <= 1.0 {
            return false;
        }
        let top = (-f32::from(s.offset().y)).max(0.0);
        let next = if up { (top - page).max(0.0) } else { (top + page).min(max) };
        if up {
            self.dm_dock_pinned.remove(id);
            self.dm_dock_older_again(id);
        }
        s.set_offset(gpui::point(s.offset().x, px(-next)));
        true
    }

    /// Before each frame: the windows that follow their last line stay on it across what grows (new replies, history,
    /// embeds); those scrolled up to their first line get older ones, without what is read moving. True while it moves.
    pub(in crate::ui) fn dm_dock_follow(&mut self) -> bool {
        let mut moving = false;
        for id in self.dm_dock.open.clone() {
            let Some(s) = self.dm_dock_scrolls.get(&id).cloned() else { continue };
            let max = f32::from(s.max_offset().y).max(0.0);
            let top = (-f32::from(s.offset().y)).max(0.0);
            if self.dm_dock_pinned.contains(&id) {
                self.dm_dock_up.remove(&id);
                let grew = self.dm_dock_scroll_max.insert(id.clone(), max).is_none_or(|p| (max - p).abs() > 0.5);
                if grew || (max - top) > 1.0 {
                    s.scroll_to_bottom();
                    moving |= grew;
                }
                continue;
            }
            // The end is in sight, however one came down to it: the wheel, a key, the scroll bar, or lines that all fit.
            let up = self.dm_dock_up.entry(id.clone()).or_default();
            let went_down = up.top.is_some_and(|before| top > before + 0.5);
            if up.seek.is_none() && up.to == 0 && (max - top < 1.0 || went_down && max - top <= 24.0) {
                self.dm_dock_pin(&id);
                moving = true;
                continue;
            }
            moving |= match self.dm_dock_up.get(&id).and_then(|up| up.seek) {
                Some((line, asked)) => self.dm_dock_seek(&id, &s, max, line, asked),
                None => self.dm_dock_hold(&id, &s, top, max),
            };
            if let Some(up) = self.dm_dock_up.get_mut(&id) {
                up.top = Some((-f32::from(s.offset().y)).max(0.0));
            }
        }
        moving
    }

    /// A line of a private conversation asked for (a quote, a pin): in the bubble it is read in, else in Messages.
    pub fn jump_to_dm_line(&mut self, with: &str, id: u64) {
        if self.at_reading(true, with) == At::Main || !self.dm_dock.is_open(with) {
            self.jump_to_dm_message(with, id);
            return;
        }
        self.dm_dock_pinned.remove(with);
        self.dm_dock_up.entry(with.to_string()).or_default().seek = Some((id, 0));
    }

    /// Brings the line asked for to the middle of the window and lights it: drawn first with those around it, looked for
    /// in older pages when it is not held; none left, it no longer exists. True while it moves.
    fn dm_dock_seek(&mut self, id: &str, s: &gpui::ScrollHandle, max: f32, line: u64, asked: u64) -> bool {
        let drawn = self.dm_dock_drawn(id);
        let Some(lines) = self.dm_notes.get(id).filter(|lines| !lines.is_empty()) else { return false };
        let Some(up) = self.dm_dock_up.get_mut(id) else { return false };
        let Some(ix) = lines.iter().position(|n| n.id == line) else {
            let first = lines[0].id;
            if first > line && self.dm_has_more.get(id).copied().unwrap_or(false) {
                if asked != first {
                    up.seek = Some((line, first));
                    self.load_older_messages(id, true);
                }
            } else if self.dm_dock_loaded.contains(id) {
                up.seek = None;
                self.push_toast(Words::new(self.store.lang).t("Ce message n’existe plus", "This message no longer exists"));
            }
            return false;
        };
        if !drawn.contains(&ix) {
            let end = ix + DM_LINES / 2;
            up.from = lines[ix.saturating_sub(DM_LINES / 2)].id;
            up.to = if end < lines.len() { lines[end - 1].id } else { 0 };
            up.hold(line);
            return true;
        }
        if up.from == 0 {
            up.from = lines[drawn.start].id;
        }
        if up.held != line {
            up.hold(line);
            return true;
        }
        let Some(rect) = up.held_rect.take() else { return true };
        let at = s.offset();
        let top = (f32::from(at.y) + f32::from(s.bounds().center().y - rect.center().y)).clamp(-max, 0.);
        s.set_offset(gpui::point(at.x, px(top)));
        up.held_at = None;
        up.seek = None;
        self.jump_flash_msg = Some((line, Instant::now() + Duration::from_millis(1600)));
        self.jump_flash_at = At::Dock(id.to_string());
        true
    }

    /// A window scrolled up: what is read stays in place, and its first line reached brings older ones, those held
    /// first, then the server's. True while it moves.
    fn dm_dock_hold(&mut self, id: &str, s: &gpui::ScrollHandle, mut top: f32, max: f32) -> bool {
        let drawn = self.dm_dock_drawn(id);
        let shown = drawn.len();
        let more = self.dm_has_more.get(id).copied().unwrap_or(false);
        let Some(lines) = self.dm_notes.get(id).filter(|lines| !lines.is_empty()) else { return false };
        let above = drawn.start;
        let up = self.dm_dock_up.entry(id.to_string()).or_default();
        if up.from == 0 {
            up.from = lines[above].id;
        }
        if !lines.iter().any(|n| n.id == up.held) {
            up.hold(lines[above].id);
        }
        let moved = up.moved();
        if moved.abs() > 0.5 {
            let at = s.offset();
            s.set_offset(gpui::point(at.x, at.y - px(moved)));
            top += moved;
        }
        if top >= 40.0 {
            // Away from the first line and back up, one asks again.
            up.asked = None;
            // Far from the present, the last line drawn brings the next ones and lets go of the first past the most.
            if up.to > 0 && max - top < 40.0 {
                let last = lines[drawn.end - 1].id;
                if up.held != last {
                    up.hold(last);
                } else if up.held_at.is_some() {
                    let end = (drawn.end + DM_LINES / 2).min(lines.len());
                    up.from = lines[end.saturating_sub(DM_LINES_MAX).max(above)].id;
                    up.to = if end < lines.len() { lines[end - 1].id } else { 0 };
                }
                return true;
            }
        } else if max > 0.0 && shown < DM_LINES_MAX && above > 0 {
            up.asked = None;
            // The first line drawn is held, and painted once so its place is known, before any is drawn above it.
            if up.held != lines[above].id {
                up.hold(lines[above].id);
            } else if up.held_at.is_some() {
                up.from = lines[above.saturating_sub(DM_LINES.min(DM_LINES_MAX - shown))].id;
            }
            return true;
        } else if up.asked.is_none() && max > 0.0 && shown < DM_LINES_MAX && more {
            up.asked = Some(Instant::now());
            self.load_older_messages(id, true);
        }
        moved.abs() > 0.5
    }

    /// Scrolling up at the first line: older ones asked for a while ago never came, they are asked again.
    fn dm_dock_older_again(&mut self, id: &str) {
        if let Some(up) = self.dm_dock_up.get_mut(id) {
            up.asked.take_if(|asked| asked.elapsed() >= DM_OLDER_AGAIN);
        }
    }

    /// Which of its lines a window draws: the last ones, or those around what is read.
    pub(in crate::ui) fn dm_dock_drawn(&self, id: &str) -> std::ops::Range<usize> {
        let lines = self.dm_notes.get(id).map_or(&[][..], Vec::as_slice);
        let (from, to) = self.dm_dock_up.get(id).map_or((0, 0), |up| (up.from, up.to));
        let start = lines.partition_point(|n| n.id < from);
        let end = if to > 0 { lines.partition_point(|n| n.id <= to) } else { lines.len() };
        if from > 0 && start < end { start..end } else { lines.len().saturating_sub(DM_LINES)..lines.len() }
    }

    /// Its last lines are not drawn: one reads far above.
    pub(in crate::ui) fn dm_dock_is_away(&self, id: &str) -> bool {
        self.dm_dock_up.get(id).is_some_and(|up| up.to > 0)
    }
}

fn face(resolved: crate::assets::ResolvedAvatar, name: &str, size: f32, t: ThemeTokens) -> AnyElement {
    let initial = name
        .chars()
        .next()
        .unwrap_or('?')
        .to_uppercase()
        .to_string();
    chrome::Avatar::user(resolved, size)
        .borderless()
        .fallback_initial(initial, t.c(t.s3), t.c(t.t1))
        .render(t)
}

/// A group with no picture of its own, shown by two of its people as in the list: a face alone would be that friend's.
pub(in crate::ui) fn shows_two_faces(app: &RooftopApp, id: &str) -> bool {
    let me = app.home_me.as_deref().unwrap_or("");
    app.dm_groups
        .iter()
        .find(|g| g.id == id)
        .is_some_and(|g| g.icon.as_deref().is_none_or(|ic| ic.trim().is_empty()) && g.people.iter().filter(|p| p.id != me).count() >= 2)
}

/// Who a conversation is with, on its bubble (`round`: inside its circle) and at the head of its window.
fn dock_face(app: &mut RooftopApp, id: &str, size: f32, round: bool, t: ThemeTokens) -> AnyElement {
    if app.friends.iter().any(|f| f.id == id && f.official) {
        return chrome::render_official_avatar(size, t);
    }
    let Some(group) = app.dm_groups.iter().find(|g| g.id == id).cloned() else {
        let name = app.dm_dock_name(id);
        return face(app.dm_dock_photo(id), &name, size, t);
    };
    if !shows_two_faces(app, id) || !round {
        return crate::ui::sidebar::render_group_avatar(app, &group, size, t.c(t.s1), t);
    }
    // Two faces in a corner each: smaller, so that the circle holds them whole.
    div()
        .size(px(size))
        .rounded_full()
        .bg(t.c(t.s2))
        .flex()
        .items_center()
        .justify_center()
        .child(crate::ui::sidebar::render_group_avatar(app, &group, size - 8., t.c(t.s2), t))
        .into_any_element()
}

fn badge(n: u32, t: ThemeTokens) -> Div {
    // Two concentric pills so GPUI never bleeds or slices border strokes across the unread badge.
    div()
        .absolute()
        .top(px(-4.))
        .right(px(-4.))
        .rounded_full()
        .bg(t.c(t.s0))
        .p(px(2.))
        .flex()
        .items_center()
        .justify_center()
        .child(
            count_badge(capped(n as usize), t),
        )
}

/// Bottom offset of the DM dock so bubbles and whisper previews clear the bottom chat composer
/// on text channels and DMs instead of covering it, however tall it grows.
pub fn dm_dock_bottom_px(app: &RooftopApp) -> f32 {
    let has_bottom_composer = match &app.active_view {
        ActiveView::Dm { .. } => true,
        ActiveView::Room { channel_id, .. } => app
            .channels
            .iter()
            .any(|c| c.id == *channel_id && c.kind == "text"),
        _ => false,
    };
    if has_bottom_composer && app.dm_dock_right == 0. {
        (app.bar_top.get() - 2.).max(88.)
    } else {
        42.
    }
}

fn head_button(id: String, ico: &'static str, label: &'static str, t: ThemeTokens) -> Stateful<Div> {
    icon_button(SharedString::from(id), 26., icon(ico, 14., t.c(t.t2)), t.c(t.s3))
        .rounded(px(6.))
        .tip_button(label, t)
}

fn render_window(
    app: &mut RooftopApp,
    id: &str,
    slot: usize,
    t: ThemeTokens,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let at = At::Dock(id.to_string());
    if let Some(wr) = app.writing_at_mut(&at) {
        wr.listen_focus(&at, window, cx);
    }
    let a11y_on = window.is_a11y_active();
    let w = Words::new(app.store.lang);
    let name = app.dm_dock_name(id);
    let friend_opt = app.friends.iter().find(|f| f.id == id);
    let is_official = friend_opt.is_some_and(|f| f.official);
    let is_team = !is_official && friend_opt.is_some_and(|f| f.rooftop_team);
    let presence = friend_opt.filter(|f| !f.official).map(|f| app.presence_for_friend(f).label(app.store.status, w));
    let head_av = dock_face(app, id, 34., true, t);
    let head = div()
        .flex_none()
        .flex()
        .items_center()
        .gap(px(8.))
        .px(px(10.))
        .py(px(8.))
        .bg(t.c(t.s2))
        .border_b_1()
        .border_color(t.hairline())
        .child(div().id(SharedString::from(format!("dm-dock-face-{slot}"))).role(gpui::Role::Image).flex_none().child(head_av))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap(px(5.))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .min_w_0()
                        .truncate()
                        .text_size(crate::theme::fsz(14.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(name.clone())
                        .when_some(presence, |el, label| {
                            el.child(div().truncate().text_size(crate::theme::fsz(12.)).font_weight(FontWeight::NORMAL).text_color(t.c(t.t2)).child(label))
                        }),
                )
                .when(is_official, |el| {
                    el.child(
                        chrome::render_official_badge(w, t)
                            .id(SharedString::from(format!("dm-dock-official-badge-{slot}")))
                            .role(gpui::Role::Label)
                            .aria_label(w.t(
                                "Compte officiel Rooftop vérifié",
                                "Verified official Rooftop account",
                            )),
                    )
                })
                .when(is_team, |el| {
                    el.child(
                        chrome::render_team_badge(w, t)
                            .id(SharedString::from(format!("dm-dock-team-badge-{slot}")))
                            .role(gpui::Role::Label)
                            .aria_label(w.t(
                                "Membre vérifié de l'équipe Rooftop",
                                "Verified Rooftop team member",
                            )),
                    )
                }),
        )
        .child({
            let id = id.to_string();
            head_button(format!("dm-dock-grow-{slot}"), "maximize-2", w.t("Ouvrir dans Messages", "Open in Messages"), t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.dm_dock_grow(&id, cx);
                    cx.notify();
                }))
        })
        .child({
            let id = id.to_string();
            head_button(format!("dm-dock-fold-{slot}"), "minus", w.t("Réduire", "Minimize"), t).on_click(cx.listener(
                move |this, _, _, cx| {
                    this.dm_dock_reduce(&id, cx);
                    cx.notify();
                },
            ))
        })
        .child({
            let id = id.to_string();
            head_button(format!("dm-dock-close-{slot}"), "x", w.t("Fermer", "Close"), t).on_click(cx.listener(
                move |this, _, _, cx| {
                    this.dm_dock.to_recent(&id);
                    this.dm_dock_forget_view(&id, cx);
                    this.dm_dock_pile.scroll_to_bottom();
                    cx.notify();
                },
            ))
        });
    let dock_scroll = app.dm_dock_scrolls.get(id).cloned();
    let wheel_id = id.to_string();
    let mut lines = div()
        .id(SharedString::from(format!("dm-dock-lines-{slot}")))
        .size_full()
        .flex()
        .flex_col()
        .overflow_y_scroll()
        .pl(px(10.))
        .pr(px(14.))
        .py(px(10.))
        .on_mouse_down(
            MouseButton::Left,
            cx.listener({
                let at = at.clone();
                move |this, _, window, cx| {
                    if this.writing_at(&at).is_some_and(|wr| wr.editing.is_none()) {
                        this.focus_chat_input(&at, window, cx);
                    }
                }
            }),
        )
        .on_scroll_wheel(cx.listener(move |this, ev: &gpui::ScrollWheelEvent, window, _| {
            let delta_y = f32::from(ev.delta.pixel_delta(window.line_height()).y);
            if delta_y > 0.0 {
                this.dm_dock_pinned.remove(&wheel_id);
                this.dm_dock_older_again(&wheel_id);
            }
        }));
    if let Some(ref scroll) = dock_scroll {
        lines = lines.track_scroll(scroll);
    }
    let stack = crate::ui::room::render_dm_dock_thread(app, id, slot, WINDOW_W - 68., a11y_on, t, cx);
    // Few lines sit just above where one writes, as in Messages.
    lines = lines.child(stack.mt_auto());
    let (foot, suggestions) = crate::ui::room::render_dock_composer(app, id, &name, is_official, WINDOW_W, w, t, window, cx);
    let dropping = app.is_file_drag_active(&at, cx);
    let (window_rect, lines_rect) = match app.writing_at(&at) {
        Some(wr) => (wr.window_rect.clone(), wr.lines_rect.clone()),
        None => (menu::new_anchor_slot(), menu::new_anchor_slot()),
    };
    let dock_scroll_key = format!("dm-dock:{id}");
    // Scrolled up, the way back to the last line, as in Messages.
    let far = app.dm_dock_scrolls.get(id).is_some_and(|s| f32::from(s.max_offset().y) + f32::from(s.offset().y) > 110.0);
    let back_to_end = (!app.dm_dock_pinned.contains(id) && (far || app.dm_dock_is_away(id))).then(|| {
        let id = id.to_string();
        crate::ui::room::jump_to_end_pill(SharedString::from(format!("dm-dock-end-{slot}")), None, app.dm_dock_unread(&id), t, w)
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.dm_dock_pin(&id);
                cx.notify();
            }))
    });
    let back_to_end = back_to_end.map(crate::ui::room::jump_to_end_row);
    let lines_wrap = div()
        .relative()
        .flex_1()
        .min_h_0()
        .w_full()
        .child(menu::track_anchor_bounds(lines_rect))
        .child(lines)
        .when_some(dock_scroll, |el, scroll| {
            el.child(crate::ui::scrollbar::overlay_scrollbar_always(
                dock_scroll_key,
                scroll,
                t,
                app,
                cx.entity().downgrade(),
            ))
        })
        .children(back_to_end)
        .children(suggestions);
    div()
        .id(SharedString::from(format!("dm-dock-win-{slot}")))
        .capture_any_mouse_down(cx.listener(move |this, _, window, cx| this.touch(&at, window, cx)))
        .relative()
        .child(menu::track_anchor_bounds(window_rect))
        .role(gpui::Role::Dialog)
        .aria_label(format!("{} {name}", w.t("Conversation avec", "Conversation with")))
        .w(px(WINDOW_W))
        .h(px(WINDOW_H))
        .max_h(relative(1.))
        .flex_none()
        .flex()
        .flex_col()
        .overflow_hidden()
        .rounded(px(14.))
        .bg(t.c(t.s1))
        .border_1()
        .border_color(t.hairline())
        .shadow_lg()
        .occlude()
        .on_hover(cx.listener({
            let dock_scope = crate::ui::room::dm_dock_hover_scope(slot, id);
            move |this, hovered: &bool, _, cx| {
                if *hovered
                    && this
                        .hovered_msg
                        .as_ref()
                        .is_some_and(|(k, _)| k != &dock_scope)
                {
                    this.clear_hovered_msg();
                    cx.notify();
                }
            }
        }))
        .child(head)
        .child(lines_wrap)
        .child(foot)
        .when(dropping, |el| el.child(crate::ui::room::render_chat_drop_overlay(app.file_drag_count, w, t)))
        .child(menu::track_overlay_cutout(
            app.overlay_cutouts.clone(),
            14.0,
        ))
        .into_any_element()
}

/// The dock: the windows, the newest first line, the pile. Nothing when no conversation has a bubble.
pub fn render_dm_dock(app: &mut RooftopApp, t: ThemeTokens, window: &mut Window, cx: &mut Context<RooftopApp>) -> Option<AnyElement> {
    if app.dm_dock.bubbles.is_empty() || app.home_me.is_none() || app.active_view == ActiveView::Door {
        return None;
    }
    let w = Words::new(app.store.lang);
    let mut pile = div()
        .id("dm-dock-pile")
        .role(gpui::Role::List)
        .aria_label(w.t("Bulles des messages privés", "Private message bubbles"))
        .flex_none()
        .max_h(relative(1.))
        .overflow_y_scroll()
        .track_scroll(&app.dm_dock_pile)
        .p(px(6.))
        .flex()
        .flex_col()
        .gap(px(10.));
    for (i, id) in app.dm_dock.bubbles.clone().iter().enumerate() {
        let name = app.dm_dock_name(id);
        let open = app.dm_dock.is_open(id);
        let unread = app.dm_dock_unread(id);
        let is_official = app.friends.iter().any(|f| f.id == *id && f.official);
        let bubble_presence = (!is_official)
            .then(|| app.friends.iter().find(|f| f.id == *id).map(|f| app.presence_for_friend(f)))
            .flatten()
            .filter(|p| p.online);
        let id_click = id.clone();
        let id_close = id.clone();
        let bubble_grp = SharedString::from(format!("dm-dock-bubble-grp-{i}"));
        let bubble_face = dock_face(app, id, BUBBLE - 4., true, t);
        let avatar_ring = div()
            .size_full()
            .rounded_full()
            .overflow_hidden()
            .border_2()
            .border_color(if open { t.c(t.accent) } else { t.c(t.s0) })
            .shadow_lg()
            .child(bubble_face);
        pile = pile.child(
            div()
                .id(("dm-dock-bubble", i))
                .group(bubble_grp.clone())
                .role(gpui::Role::Button)
                .aria_label(format!("{} {name}", w.t("Bulle de", "Bubble of")))
                // Said with the bubble when one comes to it, never on its own when it changes.
                .when_some(bubble_presence, |e, p| e.aria_description(p.label(app.store.status, w)))
                .tooltip(tooltip_pill(name.clone(), t))
                .relative()
                .flex_none()
                .size(px(BUBBLE))
                .cursor_pointer()
                // A press on the bubble stops here: never pass through to the member listed under it.
                .block_mouse_except_scroll()
                .child(avatar_ring)
                .when_some(bubble_presence, |e, p| {
                    e.child(
                        chrome::render_presence_dot(p.status, 11., t.c(t.s0), false, t)
                            .id(("dm-dock-bubble-state", i))
                            .role(gpui::Role::Image)
                            .aria_label(p.label(app.store.status, w))
                            .absolute()
                            .bottom(px(0.))
                            .right(px(0.)),
                    )
                })
                .when(unread > 0, |e| {
                    e.child(badge(unread, t).child(menu::track_overlay_cutout(
                        app.overlay_cutouts.clone(),
                        11.0,
                    )))
                })
                .child(menu::track_overlay_cutout(
                    app.overlay_cutouts.clone(),
                    BUBBLE * 0.5,
                ))
                .child(
                    div()
                        .id(("dm-dock-bubble-x", i))
                        .role(gpui::Role::Button)
                        .aria_label(format!("{} {name}", w.t("Fermer la bulle de", "Close bubble of")))
                        .absolute()
                        .top(px(-4.))
                        .left(px(-4.))
                        .size(px(20.))
                        .rounded_full()
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.hairline_strong())
                        .flex()
                        .items_center()
                        .justify_center()
                        .cursor_pointer()
                        .opacity(0.0)
                        .group_hover(bubble_grp, |s| s.opacity(1.0))
                        .hover(|s| s.bg(t.c(t.red)).opacity(1.0))
                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.dm_dock_close(&id_close, cx);
                            cx.notify();
                        }))
                        .child(icon("x", 11., t.c(t.t1))),
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    if this.dm_dock.is_open(&id_click) {
                        this.dm_dock_reduce(&id_click, cx);
                    } else {
                        this.dm_dock_open(&id_click, cx);
                    }
                    cx.notify();
                })),
        );
    }
    let tip = app.dm_dock_tip.as_ref().filter(|(id, _, _)| !app.dm_dock.is_open(id)).map(|(id, text, _)| {
        let id_click = id.clone();
        div()
            .id("dm-dock-tip")
            .relative()
            .role(gpui::Role::Status)
            .aria_label(format!("{} {}", w.t("Aperçu du message de", "Message preview from"), app.dm_dock_name(id)))
            .flex_none()
            .max_w(px(268.))
            .mb(px(6.))
            .px(px(12.))
            .py(px(9.))
            .rounded_tl(px(14.))
            .rounded_tr(px(14.))
            .rounded_bl(px(14.))
            .rounded_br(px(4.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(t.hairline_strong())
            .shadow(t.floating_shadow())
            .occlude()
            .cursor_pointer()
            .flex()
            .items_start()
            .gap(px(8.))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap(px(2.))
                    .child(
                        div()
                            .truncate()
                            .text_size(crate::theme::fsz(13.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t1))
                            .child(app.dm_dock_name(id)),
                    )
                    .child(
                        div()
                            .truncate()
                            .text_size(crate::theme::fsz(12.5))
                            .text_color(t.c(t.t2))
                            .child(text.clone()),
                    ),
            )
            .child(
                icon_button("dm-dock-tip-close", 20., icon("x", 12., t.c(t.t3)), t.c(t.s3))
                    .role(gpui::Role::Button)
                    .aria_label(w.t("Fermer", "Close"))
                    .flex_shrink_0()
                    .rounded(px(6.))
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(cx.listener(|this, _, _, cx| {
                        cx.stop_propagation();
                        this.dm_dock_tip = None;
                        cx.notify();
                    })),
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                this.dm_dock_open(&id_click, cx);
                cx.notify();
            }))
            .child(menu::track_overlay_cutout(
                app.overlay_cutouts.clone(),
                14.0,
            ))
    });
    let open_ids = app.dm_dock.open.clone();
    let mut windows = div().flex().items_end().gap(px(12.)).h_full().min_w_0();
    for (slot, id) in open_ids.iter().enumerate() {
        windows = windows.child(render_window(app, id, slot, t, window, cx));
    }
    Some(
        div()
            .id("dm-dock")
            .absolute()
            .top(px(60.))
            .bottom(px(dm_dock_bottom_px(app)))
            .right(px(16. + app.dm_dock_right))
            .flex()
            .items_end()
            .gap(px(12.))
            .when(!app.dm_dock.open.is_empty(), |e| e.child(windows))
            .when_some(tip, |e, tip| e.child(tip))
            .child(pile)
            .into_any_element(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_message_gives_its_conversation_one_bubble_the_newest_nearest_the_corner() {
        let mut dock = DmDock::default();
        for id in ["ludus", "patrick", "ludus"] {
            dock.arrive(id);
        }
        assert_eq!(dock.bubbles, ["patrick", "ludus"]);
        assert!(dock.open.is_empty(), "nothing opens by itself");
        dock.open("patrick", DM_WINDOWS_MAX);
        let before = dock.clone();
        dock.arrive("patrick");
        assert_eq!(dock, before, "an open window keeps its place");
    }

    #[test]
    fn two_windows_at_most_the_third_folds_the_oldest() {
        let mut dock = DmDock::default();
        let mut folded = Vec::new();
        for id in ["a", "b", "c"] {
            dock.arrive(id);
            folded.extend(dock.open(id, DM_WINDOWS_MAX));
        }
        assert_eq!(dock.open, ["b", "c"]);
        assert_eq!(folded, ["a"]);
        assert_eq!(dock.bubbles, ["a", "b", "c"], "the folded one keeps its bubble");
        dock.open("b", DM_WINDOWS_MAX);
        assert_eq!(dock.open, ["c", "b"]);
    }

    #[test]
    fn closing_a_window_keeps_one_recent_shortcut_until_dismissed() {
        let mut dock = DmDock::default();
        dock.open("a", 2);
        dock.open("b", 2);
        dock.to_recent("a");
        dock.to_recent("a");
        assert_eq!(dock.open, ["b"]);
        assert_eq!(dock.bubbles, ["b", "a"]);
        dock.close("a");
        assert_eq!(dock.bubbles, ["b"]);
    }

    #[test]
    fn dismissing_an_avatar_removes_its_bubble_folding_keeps_it() {
        let mut dock = DmDock::default();
        dock.open("a", DM_WINDOWS_MAX);
        dock.open("b", DM_WINDOWS_MAX);
        dock.reduce("a");
        assert_eq!(dock.bubbles, ["a", "b"]);
        assert_eq!(dock.open, ["b"]);
        dock.close("b");
        assert_eq!(dock.bubbles, ["a"]);
        assert!(dock.open.is_empty());
    }

    #[test]
    fn dock_hover_scope_matches_rendered_message_rows_across_all_slots() {
        for slot in 0..=2 {
            let scope = crate::ui::room::dm_dock_hover_scope(slot, "friend-42");
            let row_scope = format!("{}{}", crate::ui::room::dm_dock_group_prefix(slot), "friend-42");
            assert_eq!(scope, row_scope, "dock window hover guard must share exact scope with its message rows");
            assert_ne!(scope, "dm-dock-friend-42", "stale hardcoded prefix would clear every hovered message toolbar");
        }
        assert_ne!(
            crate::ui::room::dm_dock_hover_scope(0, "friend-42"),
            crate::ui::room::dm_dock_hover_scope(1, "friend-42"),
            "distinct dock slots keep distinct hover scopes"
        );
    }
}
