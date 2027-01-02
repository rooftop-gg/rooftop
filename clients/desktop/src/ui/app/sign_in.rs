//! Signing in, the first launch and its choices, the onboarding, signing out.
use crate::ui::*;

/// How many digits the mail carries.
pub const CODE_LENGTH: usize = 6;
/// The longest handle an account takes: `PSEUDO_RE`, on the server, refuses the next letter.
pub const PSEUDO_MAX: usize = 16;

/// Normalizes fullwidth IME punctuation (`＠`, `．`, `。`), spaces around `@`, and trailing dots on an email input.
pub fn normalize_email(raw: &str) -> String {
    let mut s = raw
        .trim()
        .replace('\u{FF20}', "@")
        .replace(['\u{FF0E}', '\u{3002}'], ".")
        .to_lowercase();
    if let Some(at) = s.find('@') {
        let left = s[..at].trim_end();
        let right = s[at + 1..].trim_start();
        s = format!("{left}@{right}");
    }
    s.trim_end_matches('.').to_string()
}

/// Matches server `isValidEmail` so Desktop catches malformed addresses inline instead of sending failing OTP requests.
pub fn email_fits(raw: &str) -> bool {
    let email = normalize_email(raw);
    if email.is_empty() || email.len() > 254 {
        return false;
    }
    let Some((local, domain)) = email.split_once('@') else {
        return false;
    };
    if domain.contains('@')
        || local.is_empty()
        || local.len() > 64
        || local.starts_with('.')
        || local.ends_with('.')
        || local.contains("..")
        || !local.bytes().all(|b| {
            b.is_ascii_lowercase()
                || b.is_ascii_digit()
                || b".!#$%&'*+/=?^_`{|}~-".contains(&b)
        })
    {
        return false;
    }
    if domain.len() > 253
        || domain.starts_with('.')
        || domain.ends_with('.')
        || domain.contains("..")
    {
        return false;
    }
    let labels: Vec<&str> = domain.split('.').collect();
    if labels.len() < 2 {
        return false;
    }
    let tld = labels[labels.len() - 1];
    let tld_ok = ((2..=63).contains(&tld.len()) && tld.bytes().all(|b| b.is_ascii_lowercase()))
        || (tld.starts_with("xn--")
            && (6..=63).contains(&tld.len())
            && tld[4..].bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()));
    if !tld_ok {
        return false;
    }
    labels.iter().all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

/// Rejects mixed Latin/Cyrillic/Greek homoglyph combinations while allowing single-script and Latin+CJK handles.
pub fn has_confusable_mixed_scripts(name: &str) -> bool {
    let mut latin = false;
    let mut cyrillic = false;
    let mut greek = false;
    for ch in name.chars() {
        let cp = ch as u32;
        if ch.is_ascii_alphabetic() || (0x00C0..=0x024F).contains(&cp) || (0x1E00..=0x1EFF).contains(&cp) {
            latin = true;
        } else if (0x0400..=0x052F).contains(&cp) {
            cyrillic = true;
        } else if (0x0370..=0x03FF).contains(&cp) {
            greek = true;
        }
    }
    (latin && cyrillic) || (latin && greek) || (cyrillic && greek)
}

/// Whether the server would take this handle: 3 to 16 Unicode letters/digits plus `_ . -`, without mixed-script spoofing.
pub fn pseudo_fits(name: &str) -> bool {
    let clean = name.trim();
    let count = clean.chars().count();
    (3..=PSEUDO_MAX).contains(&count)
        && clean.starts_with(char::is_alphanumeric)
        && clean
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '.' | '-'))
        && !has_confusable_mixed_scripts(clean)
}

/// The code at the door: what is typed, and what the server already said no to.
#[derive(Default, Debug, Clone, PartialEq, Eq)]
pub struct DoorCode {
    pub typed: String,
    sent: String,
    refused: String,
}

impl DoorCode {
    /// Takes what the field holds and says whether the code changed. A full code takes no more, but after a refusal
    /// the next digit starts a new one: nobody has to clear the six by hand.
    pub fn edit(&mut self, raw: &str) -> bool {
        let digits: String = raw.chars().filter(char::is_ascii_digit).collect();
        let next = match digits.strip_prefix(self.typed.as_str()) {
            Some(more) if self.refused() && !more.is_empty() => more,
            _ => digits.as_str(),
        };
        let next: String = next.chars().take(CODE_LENGTH).collect();
        let changed = next != self.typed;
        self.typed = next;
        changed
    }

    /// The code shown is the one the server refused.
    pub fn refused(&self) -> bool {
        !self.refused.is_empty() && self.typed == self.refused
    }

    pub fn can_send(&self) -> bool {
        self.typed.len() == CODE_LENGTH && !self.refused()
    }

    /// The code on its way to the server.
    pub fn send(&mut self) -> String {
        self.sent = self.typed.clone();
        self.sent.clone()
    }

    /// A code the server knows to be wrong is not sent twice; one it never heard can be.
    pub fn answered(&mut self, error: &str) {
        if error.starts_with("wrong_code") || matches!(error, "expired" | "max_attempts") {
            self.refused = self.sent.clone();
        }
    }
}

impl RooftopApp {
    pub fn submit_email_otp(&mut self, cx: &mut Context<Self>) {
        let email = self.email_input.read(cx).as_str().trim().to_string();
        let target = if self.door_step == DoorStep::Code && !self.door_active_email.trim().is_empty() {
            self.door_active_email.trim().to_string()
        } else if email.is_empty() && self.door_step == DoorStep::Code {
            self.store.saved_email.trim().to_string()
        } else {
            email
        };
        self.submit_email_otp_for(target, cx);
    }

    pub fn submit_email_otp_for(&mut self, email: String, cx: &mut Context<Self>) {
        if self.door_busy {
            return;
        }
        let email = normalize_email(&email);
        if !email_fits(&email) {
            self.door_error = Some(Words::new(self.store.lang).t("Adresse e-mail invalide.", "Invalid email address.").to_string());
            cx.notify();
            return;
        }
        self.door_busy = true;
        self.door_error = None;
        self.door_active_email = email.clone();
        let http = self.http.clone();
        let lang = self.read_lang().to_string();
        let tx = self.async_tx.clone();
        let signout_epoch = self.http.current_signout_epoch();
        tokio::spawn(async move {
            let res = http.send_otp(&email, &lang).await.map_err(|e| e.to_string());
            let _ = tx.send(AsyncResult::OtpSent { signout_epoch, res });
        });
        cx.notify();
    }

    pub fn submit_verify_otp(&mut self, cx: &mut Context<Self>) {
        let typed = self.email_input.read(cx).as_str().trim().to_string();
        let email = if !self.door_active_email.trim().is_empty() {
            self.door_active_email.trim().to_string()
        } else {
            typed
        };
        if self.door_busy || !self.door_code.can_send() {
            return;
        }
        let otp = self.door_code.send();
        self.door_busy = true;
        self.door_error = None;
        let http = self.http.clone();
        let lang = self.read_lang().to_string();
        let tx = self.async_tx.clone();
        let signout_epoch = self.http.current_signout_epoch();
        tokio::spawn(async move {
            let res = http
                .verify_otp(&email, &otp, &lang, signout_epoch)
                .await
                .map_err(|e| e.to_string());
            let _ = tx.send(AsyncResult::OtpVerified { signout_epoch, res });
        });
        cx.notify();
    }

    pub fn submit_choose_pseudo(&mut self, cx: &mut Context<Self>) {
        if self.door_busy {
            return;
        }
        let name = self.name_input.read(cx).as_str().trim().to_string();
        if !pseudo_fits(&name) {
            self.door_error = Some(Words::new(self.store.lang).name_rule().to_string());
            cx.notify();
            return;
        }
        self.door_busy = true;
        self.door_error = None;
        let http = self.http.clone();
        let lang = self.store.lang.code().to_string();
        let tx = self.async_tx.clone();
        let signout_epoch = self.http.current_signout_epoch();
        tokio::spawn(async move {
            let res = http
                .update_account(Some(&name), Some(&lang), &lang)
                .await
                .map_err(|e| e.to_string());
            let _ = tx.send(AsyncResult::PseudoSaved { signout_epoch, res });
        });
        cx.notify();
    }

    pub fn door_back(&mut self, cx: &mut Context<Self>) {
        self.door_busy = false;
        self.door_error = None;
        match self.door_step {
            DoorStep::Pseudo => {
                // Backing out of handle choice cancels the half-created/accidental session so another email can sign in.
                self.sign_out(cx);
            }
            DoorStep::Code => {
                self.door_step = DoorStep::Email;
                cx.notify();
            }
            DoorStep::Email => {}
        }
    }

    pub fn maybe_open_first_launch_choice(
        &mut self,
        onboarded_at_server: bool,
        cx: &mut Context<Self>,
    ) -> bool {
        if self.active_view == ActiveView::Door
            || self.active_modal.is_some()
            || self.incoming_ring.is_some()
        {
            return false;
        }
        if self.first_launch_checked {
            return false;
        }
        self.first_launch_checked = true;
        let hub_url = self.place_url.lock().clone();
        let hub_slug = crate::store::space_slug(&self.http.front_url, &hub_url);
        let has_non_hub = self.spaces.iter().any(|s| {
            let slug = s.slug.trim();
            !slug.is_empty()
                && !slug.eq_ignore_ascii_case("hub")
                && hub_slug
                    .as_deref()
                    .is_none_or(|h| !slug.eq_ignore_ascii_case(h))
        });
        let show = should_show_first_launch_choice(FirstLaunchChoiceInput {
            is_guest: self.is_self_guest(),
            is_audit: self.audit_scene.is_some(),
            from_deep_link: self.first_launch_from_link
                || self.pending_deep_link.is_some()
                || self.pending_join_room.is_some()
                || self.resume_pending.is_some(),
            onboarded_at_server,
            already_seen_locally: self.store.first_launch_choice_seen
                || self.store.home_onboarded
                || self.store.startup_prompt_seen,
            just_signed_up: self.just_signed_up,
            has_non_hub_space: has_non_hub,
            has_friends: !self.friends.is_empty(),
        });
        if !show {
            self.just_signed_up = false;
            if !self.is_self_guest() && self.audit_scene.is_none() && (!onboarded_at_server || !self.store.first_launch_choice_seen) {
                self.store.first_launch_choice_seen = true;
                self.store.home_onboarded = true;
                self.store.startup_prompt_seen = true;
                self.store.save();
                if !onboarded_at_server && self.store.account_cookie.is_some() {
                    let _ = self.home_cmd_tx.send(HomeCommand::Onboarded);
                }
            }
            return false;
        }
        self.first_launch_completed = false;
        self.reset_add_server(cx);
        self.active_modal = Some(ModalKind::FirstLaunchChoice);
        self.send_telemetry("ux_onboarding_choice", "shown".to_string());
        true
    }

    pub(in crate::ui) fn mark_first_launch_done(&mut self, action: &'static str) {
        if self.first_launch_completed {
            return;
        }
        self.first_launch_completed = true;
        self.just_signed_up = false;
        self.store.first_launch_choice_seen = true;
        self.store.home_onboarded = true;
        self.store.startup_prompt_seen = true;
        self.store.save();
        if self.store.account_cookie.is_some() {
            let _ = self.home_cmd_tx.send(HomeCommand::Onboarded);
        }
        self.send_telemetry("ux_onboarding_choice", action.to_string());
    }

    pub fn complete_first_launch_choice(&mut self, action: &'static str, cx: &mut Context<Self>) {
        self.mark_first_launch_done(action);
        self.first_launch_req_gen = self.first_launch_req_gen.wrapping_add(1);
        self.selfhost_checking = false;
        self.selfhost_pending_password = None;
        self.selfhost_show_password = false;
        self.pending_selfhost_added_url = None;
        self.pending_selfhost_admin = None;
        self.add_server_error = None;
        if matches!(self.active_modal, Some(ModalKind::FirstLaunchChoice)) {
            self.active_modal = None;
        }
        cx.notify();
    }

    /// What an account wrote and had not sent, files being uploaded included: none of it goes under the next one.
    pub(in crate::ui) fn forget_unsent(&mut self, cx: &mut Context<Self>) {
        self.account_gen.fetch_add(1, Ordering::Relaxed);
        self.cancel_voice_note(cx);
        self.outbox.forget_all();
        self.outbox_look = 0;
        self.outbox_owner = None;
        self.files_adding.clear();
        if let Some(disk) = self.outbox_disk.as_mut() {
            disk.wipe();
        }
        if !self.store.ephemeral {
            crate::outbox::Outbox::remove_legacy_disk_file();
        }
        self.writing.clear_staged();
        self.writing.reply_to = None;
        self.writing.reply_quiet = None;
        self.writing.translating = None;
        // Its conversations keep no word of it either, on screen, in a bubble or waiting as a draft.
        self.dm_dock_forget_all(cx);
        self.reply_drafts.clear();
        self.chat_drafts.retain(|key, _| !key.starts_with("dm:"));
        self.persist_chat_drafts();
        if self.active_draft_key.as_ref().is_some_and(|key| key.starts_with("dm:")) {
            self.writing.forget_edit();
            self.writing.empty_field(cx);
        }
    }

    pub fn sign_out(&mut self, cx: &mut Context<Self>) {
        self.next_banner_pick();
        self.settle_delete();
        // Saved for the account that made it, while the names of the call are still here.
        self.end_recording_with_call();
        self.clear_incoming_ring();
        self.pending_user_attention = None;
        self.pending_cancel_attention = true;
        os_shell::dismiss_all_delivered_notifications();
        self.home_calls.clear();
        self.home_call_no_clips.clear();
        self.home_call_recorders.clear();
        self.home_call_started_at.clear();
        // A menu open under the account does not stay open on the door.
        self.close_menu();
        // Atomically snapshot & clear the cookie on the UI thread BEFORE spawning revocation so
        // the server always receives the actual cookie and in-flight verify_otp cancels immediately.
        if let Some(cookie) = self.http.take_cookie_for_signout() {
            let lang = self.store.lang.code().to_string();
            self.http.spawn_revoke_cookie(&cookie, &lang);
        }
        self.store.account_cookie = None;
        self.store.custom_servers.clear();
        self.store.saved_name.clear();
        let remembered = self
            .store
            .recent_emails
            .iter()
            .any(|r| r.eq_ignore_ascii_case(&self.store.saved_email));
        if !remembered {
            self.store.saved_email.clear();
            self.email_input.update(cx, |s, cx| s.emplace("", cx));
        } else if self.store.streamer_mode {
            self.email_input.update(cx, |s, cx| s.emplace("", cx));
        } else {
            let saved = self.store.saved_email.clone();
            self.email_input.update(cx, |s, cx| s.emplace(&saved, cx));
        }
        self.door_active_email.clear();
        self.door_remember_email = false;
        self.door_otp_cooldown_until = None;
        self.door_code = Default::default();
        self.pair_pending = None;
        self.pair_allow_servers = false;
        self.agent_allow_servers = false;
        self.sounds.clip_stop();
        self.clip_scrub_drag = None;
        self.last_clip_playing = false;
        // Signed out: nothing queued goes under the next account, and private avatars leave disk.
        self.images.clear_avatar_cache();
        self.forget_unsent(cx);
        self.avatar_crop = None;
        self.pending_sound_add = None;
        self.profile_panel = false;
        self.hovered_live_preview = None;
        self.hovered_live_preview_card = false;
        self.hovered_live_preview_seq = self.hovered_live_preview_seq.wrapping_add(1);
        self.pending_preview_watch = None;
        self.forget_feedback(cx);
        self.e2ee_recovery_input.update(cx, |s, cx| {
            s.emplace("", cx);
            s.move_to(0, cx);
        });
        self.wipe_e2ee_on_logout();
        self.home_me = None;
        self.my_avatar = None;
        self.local_preset_chosen = false;
        self.profiles.clear();
        self.composer_style_override = None;
        self.prof_alt_name_input.update(cx, |s, cx| s.emplace("", cx));
        self.prof_alt_mood_input.update(cx, |s, cx| s.emplace("", cx));
        self.is_platform_staff = false;
        self.server_is_staff = false;
        self.server_caps = None;
        self.room_cfg_saving = None;
        self.member_edit_saving = None;
        self.active_sound_cues.clear();
        self.channels.clear();
        self.clear_stream_previews();
        self.members.clear();
        self.messages.clear();
        self.catchup_gen = self.catchup_gen.wrapping_add(1);
        self.catchup_items.clear();
        self.catchup_servers.clear();
        self.catchup_unread_only = false;
        self.catchup_in_flight = false;
        self.catchup_dirty = false;
        self.catchup_error = false;
        self.feed_loaded_once = false;
        self.last_catchup_at = None;
        self.home_feed_server_filter = None;
        self.friends.clear();
        self.dm_mutuals.clear();
        self.friend_asks.clear();
        self.friend_asked.clear();
        self.dm_requests.clear();
        self.blocked_users.clear();
        self.friends_filter = Default::default();
        self.group_ask = None;
        self.group_renaming = None;
        self.e2ee_unfolded = None;
        self.inventory = crate::home::InventorySnapshot::default();
        self.loot_phase = LootPhase::Idle;
        self.loot_open_confirmed = false;
        self.loot_anim_done = false;
        self.loot_revealed_crate = None;
        self.dm_privacy = "private_servers".to_string();
        self.friend_privacy = "everyone".to_string();
        self.dm_notes.clear();
        self.last_room = None;
        self.pending_cached_landing = false;
        self.last_dm = None;
        self.rooms_synced = false;
        self.home_synced = false;
        self.friend_online_told.clear();
        self.friend_voice_toasts.clear();
        self.friend_voice_last_told = None;
        self.home_reconnect_quiet_until = None;
        self.pre_disconnect_online_friends.clear();
        self.room_history_synced.clear();
        self.room_synced_id.clear();
        self.room_synced_at_ms.clear();
        self.room_history_queue.clear();
        self.room_history_pending.clear();
        self.space_cache.clear();
        self.clear_chat_list_lru();
        self.clear_viewer();
        self.inline_video.stop();
        self.inline_video_embed_url = None;
        self.inline_video_embed_view = None;
        self.inline_video_embed_from_modal = false;
        self.inline_video_embed_rect.set(None);
        if self.viewer_open() {
            self.active_modal = None;
        }
        {
            let mut g = self.server_connect_gen.lock();
            next_server_conn_id(&mut g);
        }
        self.active_conn_id = 0;
        self.hub_connect_gen = None;
        self.leaving_space_slug = None;
        self.hub_boot_fallback_gen = self.hub_boot_fallback_gen.wrapping_add(1);
        self.pending_hub_rejoin = false;
        self.store.hub_left = false;
        self.forget_space_layout();
        self.active_server_url.clear();
        self.conn_status = ConnStatus::Idle;
        self.custom_emojis.clear();
        self.dm_history_synced.clear();
        self.dm_synced_id.clear();
        self.dm_synced_at_ms.clear();
        self.dm_notes_queue.clear();
        self.hydrated_from_cache = false;
        self.startup_cache_dirty = false;
        self.first_launch_checked = false;
        self.first_launch_checked_for = None;
        self.first_launch_from_link = false;
        self.invite_funnel_server = None;
        self.invite_funnel_voice = None;
        self.add_server_error = None;
        self.first_launch_req_gen = self.first_launch_req_gen.wrapping_add(1);
        self.first_launch_completed = false;
        self.just_signed_up = false;
        self.pending_first_voice_copy = None;
        self.pending_room_key = None;
        self.space_creating = false;
        self.selfhost_checking = false;
        self.selfhost_pending_password = None;
        self.selfhost_show_password = false;
        self.pending_selfhost_added_url = None;
        self.pending_selfhost_admin = None;
        // Keep device-level `home_onboarded` / `first_launch_choice_seen` so returning desktop users
        // without a server `onboardedAt` marker are not re-prompted; brand-new signups bypass via `just_signed_up`.
        if matches!(
            self.active_modal,
            Some(ModalKind::FirstLaunchChoice | ModalKind::AddSpace)
        ) {
            self.active_modal = None;
        }
        if !self.store.ephemeral {
            crate::startup_cache::clear();
        }
        self.store.save();
        self.otp_input.update(cx, |s, cx| s.emplace("", cx));
        self.door_busy = false;
        self.door_error = None;
        self.editing_account_handle = false;
        self.saving_account_handle = false;
        self.leave_settings_if_needed();
        self.leave_voice();
        self.push_phones = (0, 0);
        self.push_test_busy = false;
        self.push_test_verdict = None;
        self.overlay_notice = None;
        self.overlay_notifs.clear();
        self.clear_warm_spaces();
        *self.dispatched_conn_id.lock() = 0;
        let _ = self.home_cmd_tx.send(HomeCommand::Disconnect);
        let _ = self.net_cmd_tx.send(NetCommand::Disconnect);
        self.active_view = ActiveView::Door;
        self.door_step = DoorStep::Email;
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn refused(code: &str) -> DoorCode {
        let mut door = DoorCode::default();
        door.edit(code);
        door.send();
        door.answered("wrong_code:2");
        door
    }

    #[test]
    fn the_code_keeps_six_digits_however_they_are_pasted() {
        let mut door = DoorCode::default();
        assert!(door.edit("48a"));
        assert_eq!(door.typed, "48");
        assert!(!door.can_send());
        assert!(door.edit("482 913"));
        assert!(door.can_send());
        assert!(!door.edit("4829137"), "a full code takes no more");
        assert_eq!(door.typed, "482913");
    }

    #[test]
    fn a_refused_code_is_not_sent_twice_and_the_next_digit_starts_another() {
        let mut door = refused("482913");
        assert!(door.refused() && !door.can_send());
        assert!(door.edit("4829137"));
        assert_eq!(door.typed, "7");
        assert!(!door.refused());

        let mut pasted = refused("482913");
        assert!(pasted.edit("482913123456"));
        assert_eq!(pasted.typed, "123456");
        assert!(pasted.can_send());
    }

    #[test]
    fn a_code_the_server_never_heard_can_be_sent_again() {
        let mut door = DoorCode::default();
        door.edit("482913");
        door.send();
        door.answered("network");
        assert!(door.can_send());
        door.answered("expired");
        assert!(!door.can_send());
    }

    #[test]
    fn a_handle_is_three_to_sixteen_unicode_letters_without_mixed_script_spoofing() {
        for yes in ["Mia", "mia_01", "Zoé", "タロウ", "Kenta_健太", "민수01", "أحمد", "Иван", &"a".repeat(PSEUDO_MAX)] {
            assert!(pseudo_fits(yes), "expected valid handle: {yes}");
        }
        for no in ["Mi", &"a".repeat(PSEUDO_MAX + 1), "_mia", "mia b", "Аyk", "Ρooftop", "a\u{200B}bc"] {
            assert!(!pseudo_fits(no), "expected rejected handle: {no}");
        }
    }

    #[test]
    fn email_normalization_and_validation_match_server() {
        assert_eq!(normalize_email("  User＠Gmail．com. "), "user@gmail.com");
        assert_eq!(normalize_email("user @outlook.fr"), "user@outlook.fr");
        assert!(email_fits("user＠gmail．com."));
        assert!(!email_fits("user@gmail"));
        assert!(!email_fits("user@.com"));
        assert!(!email_fits("not-an-email"));
    }
}
