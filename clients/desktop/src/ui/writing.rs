//! What one is writing, one per conversation: the text on screen (a room, or a conversation in Messages) holds one, each
//! bubble holds its own. Whatever writes, attaches, answers or edits is told which (`At`) and never guesses it from the
//! view on screen, so a word or a file never leaves for somebody else.
use crate::ui::*;

/// Where one writes.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum At {
    /// The room or the conversation on screen.
    #[default]
    Main,
    /// The bubble of this conversation.
    Dock(String),
}

/// The field with its draft, the files and the reply that leave with it, and one's own message being changed there.
pub struct Writing {
    pub input: Entity<EditableTextState>,
    pub view: Entity<ChatInputView>,
    /// Whether the words were over `MESSAGE_MAX` at the last keystroke: the bar that says so follows without redrawing the
    /// window on ordinary drafts.
    pub(in crate::ui) over_limit: bool,
    pub reply_to: Option<(u64, String, String)>,
    /// The reply being written, in a room, to someone else's line: whether « @ prévenir » is off (Some(true)) or on
    /// (Some(false)). None when there is nothing to turn off (a conversation, or one's own line).
    pub reply_quiet: Option<bool>,
    pub staged_files: Vec<StagedAttachment>,
    pub staged_for: Option<String>,
    /// The file about to be sent whose panel is open: its description, HD, spoiler.
    pub staged_open: Option<u64>,
    /// The description being written for each file about to be sent (`sync_alt_inputs`).
    pub alt_inputs: HashMap<u64, Entity<EditableTextState>>,
    pub mention_index: usize,
    pub mention_dismissed_at: Option<(usize, String)>,
    pub channel_dismissed_at: Option<(usize, String)>,
    pub emoji_dismissed_at: Option<(usize, String)>,
    pub mention_was_open: bool,
    /// The translation of the draft under way (`draft_translating_seq`).
    pub translating: Option<u64>,
    /// One's own message whose words are being changed in place, and the field that holds them.
    pub editing: Option<EditingMsg>,
    pub edit_input: Entity<EditableTextState>,
    pub edit_view: Entity<ChatInputView>,
    pub edit_rect: menu::AnchorBoundsSlot,
    pub prev_edit_rect: Option<gpui::Bounds<gpui::Pixels>>,
    pub edit_lines_bucket: u8,
    pub(in crate::ui) last_typing_sent: Option<Instant>,
    /// A bubble's window and its lines, as last painted (the text on screen has `chat_list_rect`).
    pub window_rect: menu::AnchorBoundsSlot,
    pub lines_rect: menu::AnchorBoundsSlot,
    /// « + » of its bar, and its GIF, emoji and sound buttons, as last painted.
    pub more_rect: menu::AnchorBoundsSlot,
    pub boards_rect: menu::AnchorBoundsSlot,
    /// The bar itself, which its board stands over.
    pub bar_rect: menu::AnchorBoundsSlot,
    listens: Vec<Subscription>,
    listens_focus: bool,
}

impl Writing {
    /// An empty one, or one that opens on `draft` (nobody is told of it as typing).
    pub(in crate::ui) fn new(at: At, draft: &str, cx: &mut Context<RooftopApp>) -> Self {
        let field = |text: &str, cx: &mut Context<RooftopApp>| {
            cx.new(|cx| {
                let mut st = EditableTextState::new(StringStorage::default(), cx);
                if !text.is_empty() {
                    st.emplace(text, cx);
                    st.move_to(text.len(), cx);
                }
                st
            })
        };
        let input = field(draft, cx);
        let edit_input = field("", cx);
        let view = cx.new(|cx| match at {
            At::Main => ChatInputView::new(input.clone(), cx),
            // Its window is small: the lines keep their place.
            At::Dock(_) => ChatInputView::new(input.clone(), cx).no_taller_than(96.),
        });
        let edit_view = cx.new(|cx| ChatInputView::new_for_edit(edit_input.clone(), cx));
        let at_edit = at.clone();
        let listens = vec![
            cx.subscribe(&input, move |this, _, _: &TextChanged, cx| this.on_written(&at, false, cx)),
            cx.subscribe(&edit_input, move |this, _, _: &TextChanged, cx| this.on_written(&at_edit, true, cx)),
        ];
        Self {
            input,
            view,
            over_limit: false,
            reply_to: None,
            reply_quiet: None,
            staged_files: Vec::new(),
            staged_for: None,
            staged_open: None,
            alt_inputs: HashMap::new(),
            mention_index: 0,
            mention_dismissed_at: None,
            channel_dismissed_at: None,
            emoji_dismissed_at: None,
            mention_was_open: false,
            translating: None,
            editing: None,
            edit_input,
            edit_view,
            edit_rect: menu::new_anchor_slot(),
            prev_edit_rect: None,
            edit_lines_bucket: 0,
            last_typing_sent: None,
            window_rect: menu::new_anchor_slot(),
            lines_rect: menu::new_anchor_slot(),
            more_rect: menu::new_anchor_slot(),
            boards_rect: menu::new_anchor_slot(),
            bar_rect: menu::new_anchor_slot(),
            listens,
            listens_focus: false,
        }
    }

    /// Follows the keyboard in and out of its two fields, once there is a window to ask.
    pub(in crate::ui) fn listen_focus(&mut self, at: &At, window: &mut Window, cx: &mut Context<RooftopApp>) {
        if std::mem::replace(&mut self.listens_focus, true) {
            return;
        }
        for for_edit in [false, true] {
            let fh = self.field(for_edit).focus_handle(cx);
            let (at_in, at_out) = (at.clone(), at.clone());
            self.listens.push(cx.on_focus(&fh, window, move |this, _, cx| {
                this.touched = at_in.clone();
                this.on_field_focus(&at_in, for_edit, cx);
            }));
            self.listens.push(cx.on_blur(&fh, window, move |this, _, cx| {
                if let Some(wr) = this.writing_at_mut(&at_out) {
                    wr.forget_suggestions();
                }
                this.on_field_focus(&at_out, for_edit, cx);
            }));
        }
    }

    /// The field of the message being changed, or the one of the next message.
    pub fn field(&self, for_edit: bool) -> &Entity<EditableTextState> {
        if for_edit { &self.edit_input } else { &self.input }
    }

    /// Whether the keyboard is in the field of the message being changed.
    pub fn is_editing_focused(&self, window: &Window, cx: &App) -> bool {
        self.editing.is_some() && self.edit_input.focus_handle(cx).is_focused(window)
    }

    /// Whether the keyboard is anywhere in what is written here.
    fn is_focused(&self, window: &Window, cx: &App) -> bool {
        self.fields().any(|input| input.focus_handle(cx).is_focused(window))
    }

    /// Its fields: the next message, the message being changed, the description of each file.
    pub fn fields(&self) -> impl Iterator<Item = &Entity<EditableTextState>> {
        [&self.input, &self.edit_input].into_iter().chain(self.alt_inputs.values())
    }

    pub(in crate::ui) fn forget_suggestions(&mut self) {
        self.mention_index = 0;
        self.mention_dismissed_at = None;
        self.channel_dismissed_at = None;
        self.emoji_dismissed_at = None;
    }

    /// The message being changed is left as it was.
    pub(in crate::ui) fn forget_edit(&mut self) {
        self.editing = None;
        self.edit_rect.set(None);
        self.prev_edit_rect = None;
        self.edit_lines_bucket = 0;
    }

    pub(in crate::ui) fn clear_staged(&mut self) {
        self.staged_files.clear();
        self.staged_for = None;
        self.staged_open = None;
    }

    pub(in crate::ui) fn empty_field(&self, cx: &mut App) {
        self.set_field("", cx);
    }

    /// Other words in the field, the caret after them.
    pub(in crate::ui) fn set_field(&self, text: &str, cx: &mut App) {
        self.input.update(cx, |s, cx| {
            s.emplace(text, cx);
            s.move_to(text.len(), cx);
        });
    }
}

impl RooftopApp {
    /// What is being written there; none once the bubble is gone: nothing is written nor sent any more.
    pub fn writing_at(&self, at: &At) -> Option<&Writing> {
        match at {
            At::Main => Some(&self.writing),
            At::Dock(id) => self.dock_writing.get(id),
        }
    }

    pub fn writing_at_mut(&mut self, at: &At) -> Option<&mut Writing> {
        match at {
            At::Main => Some(&mut self.writing),
            At::Dock(id) => self.dock_writing.get_mut(id),
        }
    }

    pub(in crate::ui) fn writings_mut(&mut self) -> impl Iterator<Item = &mut Writing> {
        std::iter::once(&mut self.writing).chain(self.dock_writing.values_mut())
    }

    /// Everywhere one is writing.
    pub(in crate::ui) fn places(&self) -> Vec<At> {
        std::iter::once(At::Main).chain(self.dock_writing.keys().cloned().map(At::Dock)).collect()
    }

    /// The room or the conversation written to there.
    pub fn view_at(&self, at: &At) -> ActiveView {
        match at {
            At::Main => self.active_view.clone(),
            At::Dock(id) => ActiveView::Dm { with: id.clone() },
        }
    }

    /// Who receives what is written there: whether it is a conversation, and its id or the room's.
    pub fn target_at(&self, at: &At) -> Option<(bool, String)> {
        match self.view_at(at) {
            ActiveView::Dm { with } => Some((true, with)),
            ActiveView::Room { channel_id, .. } => Some((false, channel_id)),
            _ => None,
        }
    }

    /// The name of the thread written to there (`dm:…`, `room:…`), when one may write: drafts, files being read and
    /// translations under way carry it.
    pub fn thread_key_at(&self, at: &At) -> Option<String> {
        match self.target_at(at)? {
            (true, with) => Some(Self::translate_scope_key(true, &with)),
            (false, room) => self.may_write_room(&room).then(|| Self::translate_scope_key(false, &room)),
        }
    }

    /// Where this thread is written now: on screen, else in its bubble, open or folded. None: left meanwhile.
    pub fn at_for_thread(&self, key: &str) -> Option<At> {
        if self.thread_key_at(&At::Main).as_deref() == Some(key) {
            return Some(At::Main);
        }
        let id = key.strip_prefix("dm:")?;
        self.dock_writing.contains_key(id).then(|| At::Dock(id.to_string()))
    }

    /// Where one reads this line, and so where it is answered or changed: its bubble, unless its thread is on screen.
    pub(in crate::ui) fn at_reading(&self, is_dm: bool, target: &str) -> At {
        if !is_dm || matches!(&self.active_view, ActiveView::Dm { with } if with == target) {
            return At::Main;
        }
        At::Dock(target.to_string())
    }

    /// Its field is on screen: not that of a bubble folded or gone.
    pub(in crate::ui) fn is_shown(&self, at: &At) -> bool {
        match at {
            At::Main => true,
            At::Dock(id) => self.dm_dock.is_open(id),
        }
    }

    /// A stream in fullscreen covers the field of the text on screen; the bubbles stay over the picture.
    pub(in crate::ui) fn is_composer_hidden(&self, at: &At) -> bool {
        *at == At::Main && self.focused_stream(stream_view::StreamMode::Fullscreen).is_some()
    }

    /// Whether the bar to write there is on screen: a voice room, a room one only reads or a folded bubble have none.
    pub(in crate::ui) fn has_bar(&self, at: &At) -> bool {
        let voice_room = matches!(self.target_at(at), Some((false, room)) if !self.is_text_only_channel(&room));
        self.is_shown(at) && !self.is_composer_hidden(at) && !voice_room && self.thread_key_at(at).is_some()
    }

    /// What is written in the bubbles whose window is open: a folded one keeps its words, not the keyboard.
    pub(in crate::ui) fn open_dock_writings(&self) -> impl Iterator<Item = (&String, &Writing)> {
        self.dock_writing.iter().filter(|(id, _)| self.dm_dock.is_open(id))
    }

    /// The keyboard is still in the field of a bubble folded since: nothing typed would show anywhere.
    pub(in crate::ui) fn is_folded_field_focused(&self, window: &Window, cx: &App) -> bool {
        self.dock_writing.iter().any(|(id, wr)| !self.dm_dock.is_open(id) && wr.is_focused(window, cx))
    }

    /// Where the keyboard is, among what can be written.
    pub fn focused_at(&self, window: &Window, cx: &App) -> Option<At> {
        if self.writing.is_focused(window, cx) {
            return Some(At::Main);
        }
        self.open_dock_writings().find(|(_, wr)| wr.is_focused(window, cx)).map(|(id, _)| At::Dock(id.clone()))
    }

    /// A click there: what is typed next is for it, no longer for the bar one was writing in.
    pub(in crate::ui) fn touch(&mut self, at: &At, window: &mut Window, cx: &mut App) {
        self.touched = at.clone();
        if self.focused_at(window, cx).is_some_and(|was| was != *at) {
            window.focus(&self.root_focus, cx);
        }
    }

    /// The bubble one is typing in, and which field was about to take the keyboard.
    pub(in crate::ui) fn bubble_typed_in(&self, window: &Window, cx: &App) -> Option<(At, Option<At>)> {
        let at = self.focused_at(window, cx).filter(|at| *at != At::Main)?;
        Some((at, self.auto_focus_chat.clone()))
    }

    /// A screen that changed by itself (moved by a moderator, the connection back) leaves the keyboard in the bubble one
    /// is typing in, unless that bubble went.
    pub(in crate::ui) fn keep_typing(&mut self, bubble: Option<(At, Option<At>)>, cx: &mut Context<Self>) {
        let Some((at, next)) = bubble else { return };
        self.commit_thread_view_switch(cx);
        if self.is_shown(&at) {
            self.touched = at;
            self.auto_focus_chat = next;
        }
    }

    /// Whether `@` offers people there, and `#` rooms.
    pub(in crate::ui) fn suggests_at(&self, at: &At) -> (bool, bool) {
        match self.view_at(at) {
            ActiveView::Room { .. } => (true, true),
            ActiveView::Dm { with } => (rooftop_net::home::is_group_id(&with), false),
            _ => (false, false),
        }
    }

    /// Whether the caret stands in an `@`, `#` or `:` being typed, or the list was open: the window looks again.
    pub(in crate::ui) fn suggestions_stir(&self, at: &At, for_edit: bool, cx: &App) -> bool {
        let Some(wr) = self.writing_at(at) else { return false };
        let (people, rooms) = self.suggests_at(at);
        let field = wr.field(for_edit).read(cx);
        let (a, b, c) = has_active_composer_trigger(field.as_str(), field.caret_byte_offset(), people, rooms);
        wr.mention_was_open || a || b || c
    }

    /// A line is answered there: the reply waits over the field, ready to type.
    pub fn start_reply(&mut self, at: &At, line: (u64, String, String), quiet: Option<bool>) {
        let Some(wr) = self.writing_at_mut(at) else { return };
        wr.reply_to = Some(line);
        wr.reply_quiet = quiet;
        self.auto_focus_chat = Some(at.clone());
    }

    /// Escape: the reply goes first, then the files. False when there was neither.
    pub(in crate::ui) fn let_go_at(&mut self, at: &At) -> bool {
        let Some(wr) = self.writing_at_mut(at) else { return false };
        if wr.reply_to.take().is_some() {
            return true;
        }
        let had = !wr.staged_files.is_empty();
        wr.clear_staged();
        had
    }

    /// The lines there go to the last one.
    pub(in crate::ui) fn pin_lines_at(&mut self, at: &At) {
        match at {
            At::Main => self.pin_chat_to_bottom(),
            At::Dock(id) => self.dm_dock_pin(id),
        }
    }

    fn on_field_focus(&mut self, at: &At, for_edit: bool, cx: &mut Context<Self>) {
        if let Some(wr) = self.writing_at(at) {
            let view = if for_edit { &wr.edit_view } else { &wr.view };
            view.update(cx, |_, cx| cx.notify());
        }
        cx.notify();
    }

    /// A keystroke in one of its fields: tells the others one types, and redraws the window only when something around
    /// the words changes (suggestions, the length limit, the height of the message being changed).
    fn on_written(&mut self, at: &At, for_edit: bool, cx: &mut Context<Self>) {
        let (people, rooms) = self.suggests_at(at);
        let Some(field) = self.writing_at(at).map(|wr| wr.field(for_edit).clone()) else { return };
        let (txt, caret) = {
            let s = field.read(cx);
            (s.as_str(), s.caret_byte_offset())
        };
        if !for_edit && !txt.trim().is_empty() {
            self.notify_typing(at);
        }
        let (has_at, has_hash, has_colon) = has_active_composer_trigger(txt, caret, people, rooms);
        let Some(wr) = self.writing_at_mut(at) else { return };
        let mut dirty = false;
        if for_edit {
            let bucket = msg_edit_height_bucket(txt);
            dirty |= std::mem::replace(&mut wr.edit_lines_bucket, bucket) != bucket;
        } else {
            let over = txt.len() > crate::protocol::MESSAGE_MAX
                && txt.encode_utf16().count() > crate::protocol::MESSAGE_MAX;
            dirty |= std::mem::replace(&mut wr.over_limit, over) || over;
        }
        for (dismissed, sign, there) in [
            (&mut wr.mention_dismissed_at, '@', has_at),
            (&mut wr.channel_dismissed_at, '#', has_hash),
            (&mut wr.emoji_dismissed_at, ':', has_colon),
        ] {
            if dismissed.as_ref().is_some_and(|(s, w)| !there || !should_keep_dismissed(txt, sign, *s, w)) {
                *dismissed = None;
            }
        }
        if has_at || has_hash || has_colon || wr.mention_was_open {
            wr.mention_index = 0;
            dirty = true;
        }
        if dirty {
            cx.notify();
        }
    }
}
