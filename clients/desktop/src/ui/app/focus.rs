//! Which text field has the keyboard.
use crate::ui::*;

impl RooftopApp {
    pub fn focused_text_input(
        &self,
        window: &Window,
        cx: &App,
    ) -> Option<Entity<EditableTextState>> {
        [
            &self.email_input,
            &self.otp_input,
            &self.name_input,
            &self.mood_input,
            &self.mood_emoji_input,
            &self.stream_say_input,
            &self.friend_add_input,
            &self.group_rename_input,
            &self.room_name_input,
            &self.room_topic_input,
            &self.topic_edit_input,
            &self.watch_url_input,
            &self.gif_input,
            &self.emoji_search_input,
            &self.feedback_input,
            &self.report_detail_input,
            &self.rate_input,
            &self.goodbye_input,
            &self.device_rename_input,
            &self.pair_code_input,
            &self.hall_friend_search_input,
            &self.home_search_input,
            &self.msg_search_input,
            &self.switcher_input,
            &self.space_search_input,
            &self.space_name_input,
            &self.space_invite_input,
            &self.selfhost_password_input,
            &self.selfhost_email_input,
            &self.selfhost_account_pw_input,
            &self.selfhost_otp_input,
            &self.selfhost_handle_input,
            &self.directory_input,
            &self.server_name_input,
            &self.server_about_input,
            &self.server_site_input,
            &self.server_rules_input,
            &self.soundbox_search_input,
            &self.screen_picker_search_input,
            &self.settings_search_input,
            &self.clip_title_input,
            &self.e2ee_recovery_input,
            &self.emoji_name_input,
            &self.role_name_input,
            &self.role_member_search_input,
            &self.translate_lang_search_input,
            &self.ban_note_input,
            &self.custom_radio_name_input,
            &self.custom_radio_url_input,
            &self.group_modal_name,
            &self.group_modal_filter,
            &self.webhook_name_input,
            &self.webhook_gh_secret_input,
            &self.server_member_search_input,
            &self.edit_member_name_input,
            &self.edit_member_mood_input,
            &self.room_cfg_name_input,
            &self.room_cfg_topic_input,
            &self.prof_alt_name_input,
            &self.prof_alt_mood_input,
            &self.hosting_smtp_host_input,
            &self.hosting_smtp_port_input,
            &self.hosting_smtp_from_input,
            &self.hosting_smtp_user_input,
            &self.hosting_smtp_pass_input,
            &self.hosting_smtp_test_to_input,
            &self.hosting_account_search_input,
            &self.hosting_upload_limit_input,
            &self.event_title_input,
            &self.event_desc_input,
            &self.event_date_input,
            &self.event_time_input,
            &self.event_location_input,
        ]
        .into_iter()
        .chain(self.writing.fields())
        .chain(self.open_dock_writings().flat_map(|(_, wr)| wr.fields()))
        .find(|ent| ent.focus_handle(cx).is_focused(window))
        .cloned()
    }

    pub fn is_any_text_input_focused(&self, window: &Window, cx: &App) -> bool {
        self.focused_text_input(window, cx).is_some()
    }

    /// Extends the selection to the start or end of the current hard line in whichever text input has focus.
    pub fn handle_select_line_edge(
        &mut self,
        direction: NavigationDirection,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(ent) = self.focused_text_input(window, cx) {
            ent.update(cx, |s, cx| {
                s.select_linear(direction, TextBoundary::HardLine, cx);
            });
        }
    }

    /// Unified paste handler for macOS `Edit -> Paste` (`OsAction::Paste`) and unfocused `Cmd/Ctrl+V`:
    /// routes to Feedback screenshot/text paste, Chat image/HTML/text paste, or the focused `EditableText`.
    pub fn handle_paste_content(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.active_modal == Some(ModalKind::Feedback) {
            self.handle_feedback_paste(window, cx);
        } else if let Some(at) = self.focused_at(window, cx).filter(|at| {
            self.writing_at(at).is_some_and(|wr| wr.input.focus_handle(cx).is_focused(window))
        }) {
            self.handle_chat_paste(&at, window, cx);
        } else if self.is_any_text_input_focused(window, cx) {
            window.dispatch_action(Box::new(edit_actions::Paste), cx);
        } else if self.overlays().type_anywhere_to_chat() && self.can_accept_chat_drop(&self.touched) {
            self.handle_chat_paste(&self.touched.clone(), window, cx);
        }
    }

    /// What sits over the window, for the keyboard (`focus_gate`).
    pub fn overlays(&self) -> focus_gate::Overlays {
        focus_gate::Overlays {
            modal: self.active_modal.as_ref().map(|m| match m {
                ModalKind::Feedback => focus_gate::ModalOnTop::Feedback,
                ModalKind::PickerBoard(_) => focus_gate::ModalOnTop::ComposerBoard,
                _ => focus_gate::ModalOnTop::Other,
            }),
            rate_card: self.rate_card.is_some(),
            feedback_pending: self.feedback_opening || self.feedback_capturing,
            menu: self.open_menu.is_some(),
            popover: self.msg_search_open || self.inbox_open || self.switcher_open,
            system_gate: self.startup_update_gate != StartupUpdateGate::Done,
        }
    }

    /// While a window is over the app, the chat composer never takes the focus.
    pub fn chat_focus_blocked(&self) -> bool {
        self.overlays().blocks_chat()
    }

    /// Where the lines read there were painted last.
    pub(in crate::ui) fn lines_rect_at(&self, at: &At) -> Option<Bounds<Pixels>> {
        match at {
            At::Main => self.prev_chat_list_rect,
            At::Dock(_) => self.writing_at(at).and_then(|wr| wr.lines_rect.get()),
        }
    }

    /// Puts the keyboard back in the message being changed there.
    pub(in crate::ui) fn focus_edit_field(&self, at: &At, window: &mut Window, cx: &mut App) {
        if let Some(wr) = self.writing_at(at) {
            window.focus(&wr.edit_input.focus_handle(cx), cx);
        }
    }

    /// Puts the keyboard in the field there, unless a window is over the app.
    pub fn focus_chat_input(&self, at: &At, window: &mut Window, cx: &mut App) {
        if let Some(wr) = self.writing_at(at).filter(|_| !self.chat_focus_blocked()) {
            window.focus(&wr.input.focus_handle(cx), cx);
        }
    }
}
