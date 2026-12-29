//! The text fields the window opens with, and what they listen to.
use super::*;

impl RooftopApp {
    /// Creates the text inputs, filled from the saved settings; also returns the chat focus handle and the starting name.
    pub(super) fn create_text_inputs(
        cfg: &UiLaunchConfig,
        store: &AppStateStore,
        cx: &mut Context<Self>,
    ) -> (StartInputs, FocusHandle, String) {
        let make_input = |init: &str, cx: &mut Context<Self>| {
            let text = init.to_string();
            cx.new(|cx| {
                let mut st = EditableTextState::new(StringStorage::default(), cx);
                if !text.is_empty() {
                    st.emplace(&text, cx);
                }
                st
            })
        };

        let init_email = if store.streamer_mode { "" } else { store.saved_email.as_str() };
        let init_name = if !cfg.display_name.is_empty() {
            cfg.display_name.clone()
        } else if !store.saved_name.is_empty() {
            store.saved_name.clone()
        } else {
            Words::new(store.lang).t("Invité", "Guest").to_string()
        };
        let chat_input = make_input("", cx);
        let chat_input_view = {
            let ci = chat_input.clone();
            cx.new(|cx| ChatInputView::new(ci, cx))
        };
        let chat_fh = chat_input.focus_handle(cx);
        let msg_edit_input = make_input("", cx);
        let msg_edit_view = {
            let mi = msg_edit_input.clone();
            cx.new(|cx| ChatInputView::new_for_edit(mi, cx))
        };
        (
            StartInputs {
                chat_input,
                chat_input_view,
                msg_edit_input,
                msg_edit_view,
                email_input: make_input(init_email, cx),
                otp_input: make_input("", cx),
                name_input: make_input(&init_name, cx),
                mood_input: make_input(&store.mood, cx),
                mood_emoji_input: make_input(&store.mood_emoji, cx),
                stream_say_input: make_input("", cx),
                friend_add_input: make_input("", cx),
                room_name_input: make_input("", cx),
                room_topic_input: make_input("", cx),
                topic_edit_input: make_input("", cx),
                watch_url_input: make_input("", cx),
                gif_input: make_input("", cx),
                emoji_search_input: make_input("", cx),
                feedback_input: make_input("", cx),
                report_detail_input: make_input("", cx),
                rate_input: make_input("", cx),
                device_rename_input: make_input("", cx),
                edit_member_name_input: make_input("", cx),
                server_member_search_input: make_input("", cx),
                edit_member_mood_input: make_input("", cx),
                room_cfg_name_input: make_input("", cx),
                room_cfg_topic_input: make_input("", cx),
                webhook_name_input: make_input("", cx),
                webhook_gh_secret_input: make_input("", cx),
                prof_alt_name_input: make_input(&init_name, cx),
                prof_alt_mood_input: make_input(&store.mood, cx),
                pair_code_input: make_input("", cx),
                hall_friend_search_input: make_input("", cx),
                home_search_input: make_input("", cx),
                msg_search_input: make_input("", cx),
                switcher_input: make_input("", cx),
                space_search_input: make_input("", cx),
                space_name_input: make_input("", cx),
                space_invite_input: make_input("", cx),
                selfhost_password_input: make_input("", cx),
                selfhost_email_input: make_input("", cx),
                selfhost_account_pw_input: make_input("", cx),
                selfhost_otp_input: make_input("", cx),
                selfhost_handle_input: make_input("", cx),
                directory_input: make_input("", cx),
                server_name_input: make_input("", cx),
                server_about_input: make_input("", cx),
                server_site_input: make_input("", cx),
                server_rules_input: make_input("", cx),
                hosting_smtp_host_input: make_input("", cx),
                hosting_smtp_port_input: make_input("587", cx),
                hosting_smtp_from_input: make_input("", cx),
                hosting_smtp_user_input: make_input("", cx),
                hosting_smtp_pass_input: make_input("", cx),
                hosting_smtp_test_to_input: make_input("", cx),
                hosting_account_search_input: make_input("", cx),
                soundbox_search_input: make_input("", cx),
                screen_picker_search_input: make_input("", cx),
                settings_search_input: make_input("", cx),
                role_member_search_input: make_input("", cx),
                translate_lang_search_input: make_input("", cx),
                ban_note_input: make_input("", cx),
                custom_radio_name_input: make_input("", cx),
                custom_radio_url_input: make_input("", cx),
            },
            chat_fh,
            init_name,
        )
    }

    /// Listens to the text inputs (and the chat input's focus) so the window redraws and reacts as they change.
    pub(super) fn subscribe_text_inputs(
        inputs: &StartInputs,
        chat_fh: &FocusHandle,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Vec<Subscription> {
        let msg_edit_fh = inputs.msg_edit_input.focus_handle(cx);
        vec![
            cx.subscribe(&inputs.email_input, |this, _, _: &TextChanged, cx| {
                this.door_remember_email = false;
                cx.notify();
            }),
            cx.subscribe(&inputs.otp_input, |this, entity, _: &TextChanged, cx| {
                if this.active_view == ActiveView::Door && this.door_step == DoorStep::Code {
                    let raw = entity.read(cx).as_str().to_string();
                    let changed = this.door_code.edit(&raw);
                    let typed = this.door_code.typed.clone();
                    if raw != typed {
                        entity.update(cx, |s, cx| s.emplace(&typed, cx));
                    }
                    if changed {
                        // The refusal was about the code before.
                        this.door_error = None;
                        this.submit_verify_otp(cx);
                    }
                }
                cx.notify();
            }),
            cx.subscribe(&inputs.name_input, |this, entity, _: &TextChanged, cx| {
                let raw = entity.read(cx).as_str().to_string();
                let kept: String = raw.chars().take(super::super::sign_in::PSEUDO_MAX).collect();
                if raw != kept {
                    entity.update(cx, |s, cx| s.emplace(&kept, cx));
                }
                if this.door_step == DoorStep::Pseudo {
                    this.door_error = None;
                }
                cx.notify();
            }),
            cx.subscribe(&inputs.mood_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.on_focus(chat_fh, window, |this, _, cx| {
                this.chat_input_view.update(cx, |_, cx| cx.notify());
                cx.notify();
            }),
            cx.on_blur(chat_fh, window, |this, _, cx| {
                this.mention_index = 0;
                this.mention_dismissed_at = None;
                this.channel_dismissed_at = None;
                this.emoji_dismissed_at = None;
                this.chat_input_view.update(cx, |_, cx| cx.notify());
                cx.notify();
            }),
            cx.on_focus(&msg_edit_fh, window, |this, _, cx| {
                this.msg_edit_view.update(cx, |_, cx| cx.notify());
                cx.notify();
            }),
            cx.on_blur(&msg_edit_fh, window, |this, _, cx| {
                this.mention_index = 0;
                this.mention_dismissed_at = None;
                this.channel_dismissed_at = None;
                this.emoji_dismissed_at = None;
                this.msg_edit_view.update(cx, |_, cx| cx.notify());
                cx.notify();
            }),
            cx.subscribe(&inputs.chat_input, |this, _, _: &TextChanged, cx| {
                let (txt, caret) = {
                    let s = this.chat_input.read(cx);
                    (s.as_str(), s.caret_byte_offset())
                };
                if !txt.trim().is_empty() {
                    this.notify_typing();
                }
                let may_mention = matches!(this.active_view, ActiveView::Room { .. })
                    || matches!(&this.active_view, ActiveView::Dm { with } if rooftop_net::home::is_group_id(with));
                let may_channel = matches!(this.active_view, ActiveView::Room { .. });
                let (has_at, has_hash, has_colon) =
                    has_active_composer_trigger(txt, caret, may_mention, may_channel);
                let over_limit = txt.len() > crate::protocol::MESSAGE_MAX
                    && txt.encode_utf16().count() > crate::protocol::MESSAGE_MAX;
                let limit_dirty = over_limit || this.chat_input_was_over_limit;
                this.chat_input_was_over_limit = over_limit;
                if this.mention_dismissed_at.as_ref().is_some_and(|(s, w)| {
                    !has_at || !should_keep_dismissed(txt, '@', *s, w)
                }) {
                    this.mention_dismissed_at = None;
                }
                if this.channel_dismissed_at.as_ref().is_some_and(|(s, w)| {
                    !has_hash || !should_keep_dismissed(txt, '#', *s, w)
                }) {
                    this.channel_dismissed_at = None;
                }
                if this.emoji_dismissed_at.as_ref().is_some_and(|(s, w)| {
                    !has_colon || !should_keep_dismissed(txt, ':', *s, w)
                }) {
                    this.emoji_dismissed_at = None;
                }
                let suggest_dirty = has_at || has_hash || has_colon || this.mention_was_open;
                if suggest_dirty {
                    this.mention_index = 0;
                }
                if suggest_dirty || limit_dirty {
                    cx.notify();
                }
            }),
            cx.subscribe(&inputs.friend_add_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.room_name_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.server_name_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.server_about_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.server_site_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.server_rules_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.hosting_smtp_host_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.hosting_smtp_port_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.hosting_smtp_from_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.hosting_smtp_user_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.hosting_smtp_pass_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.hosting_smtp_test_to_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.hosting_account_search_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.room_topic_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.topic_edit_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.watch_url_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.msg_edit_input, |this, _, _: &TextChanged, cx| {
                let (txt, caret) = {
                    let s = this.msg_edit_input.read(cx);
                    (s.as_str(), s.caret_byte_offset())
                };
                let next_bucket = msg_edit_height_bucket(txt);
                let bucket_changed = next_bucket != this.msg_edit_lines_bucket;
                if bucket_changed {
                    this.msg_edit_lines_bucket = next_bucket;
                }
                let may_mention = matches!(this.active_view, ActiveView::Room { .. })
                    || matches!(&this.active_view, ActiveView::Dm { with } if rooftop_net::home::is_group_id(with));
                let may_channel = matches!(this.active_view, ActiveView::Room { .. });
                let (has_at, has_hash, has_colon) =
                    has_active_composer_trigger(txt, caret, may_mention, may_channel);
                if this.mention_dismissed_at.as_ref().is_some_and(|(s, w)| {
                    !has_at || !should_keep_dismissed(txt, '@', *s, w)
                }) {
                    this.mention_dismissed_at = None;
                }
                if this.channel_dismissed_at.as_ref().is_some_and(|(s, w)| {
                    !has_hash || !should_keep_dismissed(txt, '#', *s, w)
                }) {
                    this.channel_dismissed_at = None;
                }
                if this.emoji_dismissed_at.as_ref().is_some_and(|(s, w)| {
                    !has_colon || !should_keep_dismissed(txt, ':', *s, w)
                }) {
                    this.emoji_dismissed_at = None;
                }
                let suggest_dirty = has_at || has_hash || has_colon || this.mention_was_open;
                if suggest_dirty {
                    this.mention_index = 0;
                }
                if bucket_changed || suggest_dirty {
                    cx.notify();
                }
            }),
            cx.subscribe(&inputs.gif_input, |this, _, _: &TextChanged, cx| {
                this.gif_search_seq = this.gif_search_seq.wrapping_add(1);
                let seq = this.gif_search_seq;
                cx.spawn(async move |this, cx| {
                    cx.background_executor()
                        .timer(Duration::from_millis(250))
                        .await;
                    let _ = this.update(cx, |app, cx| {
                        if app.gif_search_seq == seq
                            && matches!(
                                app.active_modal,
                                Some(ModalKind::PickerBoard(BoardTab::Gifs))
                            )
                        {
                            app.search_gifs(cx);
                        }
                    });
                })
                .detach();
                cx.notify();
            }),
            cx.subscribe(&inputs.emoji_search_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.rate_input, |this, _, _: &TextChanged, cx| {
                if let Some(card) = this.rate_card.as_mut() {
                    card.touch();
                }
                cx.notify();
            }),
            cx.subscribe(&inputs.feedback_input, |this, _, _: &TextChanged, cx| {
                // Only what the person typed. The module may already hold newer words than those it wrote here.
                let text = this.feedback_input.read(cx).as_str().to_string();
                if this.feedback_shown != text {
                    this.feedback_words.set_text(&text);
                    this.feedback_shown = text;
                }
                cx.notify();
            }),
            cx.subscribe(&inputs.server_member_search_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.edit_member_name_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.report_detail_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.edit_member_mood_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.room_cfg_name_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.room_cfg_topic_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.webhook_name_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.webhook_gh_secret_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.prof_alt_name_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.prof_alt_mood_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.hall_friend_search_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.home_search_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.switcher_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.msg_search_input, |this, _, _: &TextChanged, cx| {
                this.msg_search_sel = 0;
                this.msg_search_due = Some(Instant::now() + Duration::from_millis(250));
                cx.notify();
            }),
            cx.subscribe(&inputs.space_search_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.space_name_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.space_invite_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.selfhost_password_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.selfhost_email_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.selfhost_account_pw_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.selfhost_otp_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.selfhost_handle_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.directory_input, |this, _, _: &TextChanged, cx| this.directory_typed(cx)),
            cx.subscribe(&inputs.soundbox_search_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.screen_picker_search_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.settings_search_input, |this, entity, _: &TextChanged, cx| {
                if !entity.read(cx).as_str().trim().is_empty() {
                    this.settings_smooth_scroll.cancel();
                    this.settings_scroll.set_offset(gpui::point(px(0.), px(0.)));
                }
                cx.notify();
            }),
            cx.subscribe(&inputs.role_member_search_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.translate_lang_search_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.ban_note_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.custom_radio_name_input, |_, _, _: &TextChanged, cx| cx.notify()),
            cx.subscribe(&inputs.custom_radio_url_input, |_, _, _: &TextChanged, cx| cx.notify()),
        ]
    }
}

/// The text inputs `new` creates, handed to the window's state.
pub(super) struct StartInputs {
    pub(super) email_input: Entity<EditableTextState>,
    pub(super) otp_input: Entity<EditableTextState>,
    pub(super) name_input: Entity<EditableTextState>,
    pub(super) mood_input: Entity<EditableTextState>,
    pub(super) mood_emoji_input: Entity<EditableTextState>,
    pub(super) chat_input: Entity<EditableTextState>,
    pub(super) chat_input_view: Entity<ChatInputView>,
    pub(super) stream_say_input: Entity<EditableTextState>,
    pub(super) friend_add_input: Entity<EditableTextState>,
    pub(super) room_name_input: Entity<EditableTextState>,
    pub(super) room_topic_input: Entity<EditableTextState>,
    pub(super) topic_edit_input: Entity<EditableTextState>,
    pub(super) watch_url_input: Entity<EditableTextState>,
    pub(super) msg_edit_input: Entity<EditableTextState>,
    pub(super) msg_edit_view: Entity<ChatInputView>,
    pub(super) gif_input: Entity<EditableTextState>,
    pub(super) emoji_search_input: Entity<EditableTextState>,
    pub(super) feedback_input: Entity<EditableTextState>,
    pub(super) report_detail_input: Entity<EditableTextState>,
    pub(super) rate_input: Entity<EditableTextState>,
    pub(super) device_rename_input: Entity<EditableTextState>,
    pub(super) edit_member_name_input: Entity<EditableTextState>,
    pub(super) server_member_search_input: Entity<EditableTextState>,
    pub(super) edit_member_mood_input: Entity<EditableTextState>,
    pub(super) room_cfg_name_input: Entity<EditableTextState>,
    pub(super) room_cfg_topic_input: Entity<EditableTextState>,
    pub(super) webhook_name_input: Entity<EditableTextState>,
    pub(super) webhook_gh_secret_input: Entity<EditableTextState>,
    pub(super) prof_alt_name_input: Entity<EditableTextState>,
    pub(super) prof_alt_mood_input: Entity<EditableTextState>,
    pub(super) pair_code_input: Entity<EditableTextState>,
    pub(super) hall_friend_search_input: Entity<EditableTextState>,
    pub(super) home_search_input: Entity<EditableTextState>,
    pub(super) msg_search_input: Entity<EditableTextState>,
    pub(super) switcher_input: Entity<EditableTextState>,
    pub(super) space_search_input: Entity<EditableTextState>,
    pub(super) space_name_input: Entity<EditableTextState>,
    pub(super) space_invite_input: Entity<EditableTextState>,
    pub(super) selfhost_password_input: Entity<EditableTextState>,
    pub(super) selfhost_email_input: Entity<EditableTextState>,
    pub(super) selfhost_account_pw_input: Entity<EditableTextState>,
    pub(super) selfhost_otp_input: Entity<EditableTextState>,
    pub(super) selfhost_handle_input: Entity<EditableTextState>,
    pub(super) directory_input: Entity<EditableTextState>,
    pub(super) server_name_input: Entity<EditableTextState>,
    pub(super) server_about_input: Entity<EditableTextState>,
    pub(super) server_site_input: Entity<EditableTextState>,
    pub(super) server_rules_input: Entity<EditableTextState>,
    pub(super) hosting_smtp_host_input: Entity<EditableTextState>,
    pub(super) hosting_smtp_port_input: Entity<EditableTextState>,
    pub(super) hosting_smtp_from_input: Entity<EditableTextState>,
    pub(super) hosting_smtp_user_input: Entity<EditableTextState>,
    pub(super) hosting_smtp_pass_input: Entity<EditableTextState>,
    pub(super) hosting_smtp_test_to_input: Entity<EditableTextState>,
    pub(super) hosting_account_search_input: Entity<EditableTextState>,
    pub(super) soundbox_search_input: Entity<EditableTextState>,
    pub(super) screen_picker_search_input: Entity<EditableTextState>,
    pub(super) settings_search_input: Entity<EditableTextState>,
    pub(super) role_member_search_input: Entity<EditableTextState>,
    pub(super) translate_lang_search_input: Entity<EditableTextState>,
    pub(super) ban_note_input: Entity<EditableTextState>,
    pub(super) custom_radio_name_input: Entity<EditableTextState>,
    pub(super) custom_radio_url_input: Entity<EditableTextState>,
}
