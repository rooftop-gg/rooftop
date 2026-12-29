//! What the server sends, applied to the window.
use crate::ui::*;

// One file per subject (they were here: what was private is pub(super)).
mod connection;
mod room;
mod lines;
mod moderation;

impl RooftopApp {
    /// One thing the space we look at said.
    pub(in crate::ui) fn on_net_event(&mut self, evt: NetEvent, window: &mut Window, cx: &mut Context<Self>) {
        match evt {
            NetEvent::From { .. } => {}
            NetEvent::WarmMiss { conn_id } => {
                // Defensive recovery: if the net task did not have `conn_id` in its warm pool,
                // fall back to a clean cold connect instead of leaving the server stuck in Connecting.
                if conn_id == self.active_conn_id && !self.active_server_url.trim().is_empty() {
                    let url = self.active_server_url.clone();
                    let name = self.display_name();
                    *self.dispatched_conn_id.lock() = 0;
                    self.active_conn_id = 0;
                    self.conn_status = ConnStatus::Idle;
                    self.connect_server(url, name, None);
                    cx.notify();
                }
            }
            NetEvent::Rate(rate) => {
                self.on_rate(crate::rate::RateLink::Room, rate, window, cx);
            }
            NetEvent::Status { server_url, state, detail } => {
                if !self.in_parked_voice_event && !matches!(state, ConnStatus::Online) {
                    self.on_report_connection_lost(false);
                }
                let had_pw_prompt = self.selfhost_pending_password.is_some();
                self.on_status(server_url, state, detail);
                if !had_pw_prompt {
                    if let Some(pending) = self.selfhost_pending_password.clone() {
                        self.prime_selfhost_inputs(pending.require_account, cx);
                    }
                }
            }
            NetEvent::Info(info) => {
                self.server_info = Some(info);
                if !self.in_parked_voice_event {
                    self.settle_server_save();
                }
                self.sync_active_space_icon();
                self.show_server_rules_if_due();
                cx.notify();
            }
            NetEvent::Numbers { online, members, voice } => {
                if let Some(info) = self.server_info.as_mut() {
                    (info.online, info.members, info.voice) = (Some(online), Some(members), Some(voice));
                }
                cx.notify();
            }
            NetEvent::Invite(invite) => {
                self.server_invite = Some(invite);
                cx.notify();
            }
            NetEvent::Welcome {
                server_url,
                me,
                info,
                channels,
                categories,
                roles,
                members,
                emojis,
                events,
                upload_token,
                invite,
                staff,
                caps,
            } => {
                if self
                    .invite_funnel_server
                    .as_deref()
                    .is_some_and(|expected| crate::store::same_server_url(expected, &server_url))
                {
                    self.invite_funnel_server = None;
                    self.send_telemetry("ux_invite_funnel", "joined_server".to_string());
                }
                self.images.clear_transient_failures();
                self.pending_role_assign = None;
                self.on_welcome(
                    server_url,
                    me,
                    info,
                    channels,
                    categories,
                    roles,
                    members,
                    emojis,
                    events,
                    upload_token,
                    invite,
                    staff,
                    caps,
                    cx,
                );
            }
            NetEvent::Member(m) => self.on_member(m, cx),
            NetEvent::Categories(cats) => {
                self.categories = cats;
                cx.notify();
            }
            NetEvent::Roles { server_url, roles } => {
                if self.matches_expected_server(&server_url) {
                    self.roles = roles;
                    cx.notify();
                }
            }
            NetEvent::Emojis(emojis) => {
                self.custom_emojis = emojis;
                cx.notify();
            }
            NetEvent::Events(events) => {
                if let Some((ref title, start_at)) = self.events_ui.pending_match {
                    if let Some(found) = events.iter().find(|e| e.title == *title && e.start_at.abs_diff(start_at) < 60_000) {
                        self.events_ui.share_event = Some(found.clone());
                        self.events_ui.pending_match = None;
                    }
                }
                self.server_events = events;
                cx.notify();
            }
            NetEvent::EventCalendar { url, personal_url } => {
                self.events_calendar_urls = Some((self.active_server_url.clone(), url, personal_url));
                cx.notify();
            }
            NetEvent::EventReminder { event, phase, .. } => {
                let w = Words::new(self.store.lang);
                let msg = match phase.as_str() {
                    "invited" => format!("{} : {}", w.t("Invitation", "Invited"), event.title),
                    "soon" => format!("{} : {}", w.t("Dans 15 min", "In 15 min"), event.title),
                    _ => format!("{} : {}", w.t("Événement en cours", "Event live now"), event.title),
                };
                self.push_toast(msg);
                cx.notify();
            }
            NetEvent::Channels(ch) => self.on_channels(ch, cx),
            NetEvent::Watch { channel, watch } => self.on_watch(channel, watch),
            NetEvent::Radio { channel, radio } => self.on_radio(channel, radio),
            NetEvent::MediaPass {
                channel,
                livekit_url,
                token,
                e2ee_suite,
            } => self.on_media_pass(channel, livekit_url, token, e2ee_suite),
            NetEvent::Mls { channel, op } => {
                // `on_parked_voice_event` temporarily `.take()`s `self.voice_space` while dispatching
                // events from the parked voice server, so `server_voice_here()` (and `livekit_channel`
                // while `voice_space.is_none()` during an aborted room switch) matches the voice server
                // while strictly rejecting any browsed space.
                let matches_live = self.server_voice_here() == Some(channel.as_str())
                    || (self.voice_space.is_none()
                        && !self.active_voice_is_home
                        && self.livekit_channel.as_deref() == Some(channel.as_str()));
                if matches_live {
                    let _ = self.media_cmd_tx.send(MediaCommand::MlsInbound {
                        channel,
                        is_home: false,
                        op,
                    });
                }
            }
            NetEvent::E2ee { server_url, op } => {
                if !self.in_parked_voice_event && self.matches_expected_server(&server_url) {
                    self.on_place_e2ee(op, cx);
                }
            }
            NetEvent::Message(msg) => {
                self.on_chat_message(msg, cx)
            }
            NetEvent::Reactions {
                channel,
                message,
                reactions,
            } => {
                if let Some(list) = self.messages.get_mut(&channel) {
                    if let Some(m) = list.iter_mut().find(|x| x.id == message) {
                        m.reactions = Some(reactions);
                    }
                }
            }
            NetEvent::Unsaid { channel, message } => {
                self.on_unsaid(channel, message)
            }
            NetEvent::Edited { channel, message } => {
                self.on_edited(channel, message)
            }
            NetEvent::Reads(reads) => self.on_reads(reads),
            NetEvent::Read(mark) => self.apply_channel_read(mark, false),
            NetEvent::Pins { channel, mut messages } => {
                if self.pins_open.as_ref().is_some_and(|(room, _)| *room == channel) {
                    for msg in &mut messages {
                        self.decrypt_room_message(msg);
                    }
                    self.pins_open = Some((channel, messages));
                    self.pins_loaded = true;
                    cx.notify();
                }
            }
            NetEvent::Found { q, messages, more, words, before, sort } => {
                self.on_found(q, messages, more, words, before, sort, cx);
            }
            NetEvent::History {
                channel,
                messages,
                more,
                newer,
                around,
                after,
                before,
            } => {
                self.on_history(channel, messages, more, newer, around, after, before, cx)
            }
            NetEvent::Wizz { channel, from } => self.on_wizz(channel, from),
            NetEvent::Sound { channel, from, sound } => {
                if self.server_voice_here() == Some(channel.as_str())
                {
                    self.handle_incoming_call_sound(&from, None, sound, true);
                }
            }
            NetEvent::SoundUi { channel, from, sound } => {
                if self.server_voice_here() == Some(channel.as_str())
                {
                    self.handle_incoming_call_sound(&from, None, sound, false);
                }
            }
            NetEvent::Staff(staff) => {
                self.server_is_staff = staff;
            }
            NetEvent::Caps(caps) => {
                self.server_caps = Some(caps);
                if !self.in_parked_voice_event {
                    if !self.can_open_server_options()
                        && matches!(self.active_modal, Some(ModalKind::ServerOptions))
                    {
                        self.active_modal = None;
                    }
                }
                cx.notify();
            }
            NetEvent::Moved { channel: ch, afk } => self.on_moved(ch, afk),
            NetEvent::RoomKicked { channel, banned } => self.on_room_kicked(channel, banned),
            NetEvent::ServerReboot { at, seconds, .. } => {
                self.start_reboot_countdown(at, seconds);
                cx.notify();
            }
            NetEvent::Sanction {
                kind,
                channel,
                member,
                actor,
            } => self.on_sanction(kind, channel, member, actor),
            NetEvent::RoomMuted(ch) => self.on_room_muted(ch),
            NetEvent::RoomUnmuted(ch) => self.on_room_unmuted(ch),
            NetEvent::RoomDeafened(ch) => self.on_room_deafened(ch),
            NetEvent::RoomUndeafened(ch) => self.on_room_undeafened(ch),
            NetEvent::Paused { channel, until } => self.on_paused(channel, until),
            NetEvent::Modlog { channel, entries } => {
                if !self.in_parked_voice_event {
                    let key = if channel.is_empty() {
                        self.server_audit_log_key()
                    } else {
                        channel
                    };
                    self.mod_logs.insert(key, entries);
                }
            }
            NetEvent::Reports { channel, entries } => {
                self.room_reports.insert(channel, entries);
            }
            NetEvent::Webhooks { channel, hooks } => {
                for list in self.messages.values_mut() {
                    for msg in list.iter_mut() {
                        if let Some(wh) = msg.webhook.as_mut()
                            && let Some(h) = hooks.iter().find(|h| h.id == wh.id)
                            && wh.avatar != h.avatar
                        {
                            wh.avatar = h.avatar.clone();
                        }
                    }
                }
                self.room_webhooks.insert(channel, hooks);
            }
            NetEvent::WebhookSecret {
                channel,
                id,
                url,
                github_url,
                rotated,
            } => self.on_webhook_secret(channel, id, url, github_url, rotated, cx),
            NetEvent::WebhookAvatar {
                channel: _,
                id,
                avatar,
            } => {
                for list in self.messages.values_mut() {
                    for msg in list.iter_mut() {
                        if let Some(wh) = msg.webhook.as_mut()
                            && wh.id == id
                            && wh.avatar != avatar
                        {
                            wh.avatar = avatar.clone();
                        }
                    }
                }
                for hooks in self.room_webhooks.values_mut() {
                    for hook in hooks.iter_mut() {
                        if hook.id == id {
                            hook.avatar = avatar.clone();
                        }
                    }
                }
            }
            NetEvent::RoomUnlocked(rid) => {
                if self.pending_join_room.as_deref() == Some(rid.as_str()) {
                    self.pending_join_room = None;
                }
                if self.channels.iter().any(|c| c.id == rid && matches!(c.kind.as_str(), "voice" | "text")) {
                    self.peek_room(&rid);
                }
            }
            NetEvent::LatencyMs(ms) => self.latency_ms = Some(ms),
            NetEvent::SayRefused { nonce, code, wait } => {
                if self.outbox.refuse(&nonce, Some(code.clone()), wait) {
                    self.persist_outbox();
                }
                let w = Words::new(self.store.lang);
                self.push_toast(say_refused_toast(false, &code, wait, w));
            }
            NetEvent::SayTaken(nonce) => {
                if self.outbox.settle(&nonce) {
                    self.persist_outbox();
                }
            }
            NetEvent::Reported { nonce } => {
                if !self.in_parked_voice_event {
                    self.on_report_accepted(false, nonce, cx);
                }
            }
            NetEvent::ReportRefused { nonce, code, wait } => {
                if !self.in_parked_voice_event {
                    if let Some(code) = self.on_report_refused(false, &nonce, code, wait) {
                        self.on_server_error(code, cx);
                    }
                }
            }
            NetEvent::ServerError { code, .. } if code == "call_moved" => {
                self.call_moved_away(false, None);
            }
            NetEvent::ServerError { code, wait: Some(secs), .. } if code == "slow_down" && secs > 0 => {
                self.forget_room_topics();
                self.pending_role_assign = None;
                if !self.in_parked_voice_event {
                    self.maybe_clear_report_submitting(false, &code);
                }
                self.push_toast(match self.store.lang {
                    crate::i18n::Lang::Fr => format!("Trop vite : attends {secs} s."),
                    crate::i18n::Lang::En => format!("Too fast: wait {secs} s."),
                });
            }
            NetEvent::ServerError { code: e, .. } => {
                self.pending_role_assign = None;
                if !self.in_parked_voice_event {
                    self.maybe_clear_report_submitting(false, &e);
                }
                self.on_server_error(e, cx);
            }
            NetEvent::Typing { channel, member } => self.on_typing(channel, member),
        }
    }

}

/// What `notify_room_line` needs to know about a new room line, worked out in `on_chat_message`.
struct RoomLineNotice {
    voice_room_id: String,
    voice_room_title: String,
    my_aliases: Vec<String>,
    place_names: Vec<String>,
    mentions_me: bool,
    allow_broad: bool,
    alert: RoomLineAlert,
    actively_reading: bool,
    viewing_this_text: bool,
}
