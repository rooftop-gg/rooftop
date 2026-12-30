//! The toasts: their box and each kind (online, messages, live, update, microphone, rejoin, voice, call moved).
use super::*;

impl RooftopApp {
    /// Draws the stack of notification cards in the bottom right corner.
    pub(super) fn render_toasts_box(&self, t: ThemeTokens, cx: &mut Context<Self>) -> gpui::Div {
        let dock_visible = !self.dm_dock.bubbles.is_empty() && self.dm_dock_right == 0.;
        let dock_tip_visible = dock_visible
            && self
                .dm_dock_tip
                .as_ref()
                .is_some_and(|(id, _, _)| !self.dm_dock.is_open(id));
        let toast_bottom = if dock_tip_visible {
            dm_dock::dm_dock_bottom_px(self) + 74.0
        } else {
            42.0
        };
        let mut toasts_box = div()
            .absolute()
            .bottom(px(toast_bottom))
            // The other cards step aside from the private messages' bubbles.
            .right(px(if dock_visible { 92. } else { 16. }))
            .w(px(toast::TOAST_WIDTH))
            .flex()
            .flex_col()
            .items_end()
            .gap_2();

        toasts_box = self.add_app_toasts(toasts_box, t, cx);
        toasts_box = self.add_friend_voice_toasts(toasts_box, t, cx);
        toasts_box = self.add_online_toasts(toasts_box, t, cx);
        toasts_box = self.add_msg_toasts(toasts_box, t, cx);
        toasts_box = self.add_live_toasts(toasts_box, t, cx);
        toasts_box = self.add_update_toast(toasts_box, t, cx);
        toasts_box = self.add_mic_switch_toast(toasts_box, t, cx);
        toasts_box = self.add_rejoin_toast(toasts_box, t, cx);
        toasts_box = self.add_voice_switch_toast(toasts_box, t, cx);
        toasts_box = self.add_call_moved_toast(toasts_box, t, cx);
        toasts_box
    }

    /// On the door, which shows no other: the account that was just deleted is gone.
    pub(super) fn render_gone_toast(&mut self, t: ThemeTokens, cx: &mut Context<Self>) -> Option<gpui::Div> {
        self.goodbye.gone &= !self.toasts.is_empty();
        self.goodbye.gone.then(|| {
            let place = div().absolute().bottom(px(42.)).right(px(16.)).w(px(toast::TOAST_WIDTH)).flex().flex_col().items_end().gap_2();
            self.add_app_toasts(place, t, cx)
        })
    }

    fn track_toast_cutout(
        &self,
        card: gpui::Stateful<gpui::Div>,
        radius: f32,
    ) -> gpui::Stateful<gpui::Div> {
        card.child(menu::track_overlay_cutout(
            self.overlay_cutouts.clone(),
            radius,
        ))
    }

    /// Adds the plain in-app notices.
    pub(super) fn add_app_toasts(
        &self,
        mut toasts_box: gpui::Div,
        t: ThemeTokens,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        // Unified notification cards: every in-app toast uses `ui::toast` primitives.
        let w = Words::new(self.store.lang);
        let dismiss_lbl = w.t("Fermer la notification", "Dismiss notification");
        for item in self.toasts.clone() {
            let tid = item.id;
            let card = toast::toast_card(format!("app-toast-{tid}"), item.tone, false, t)
                .child(toast::toast_icon_badge(item.icon_name, item.tone, t))
                .child(toast::toast_copy(item.title, item.subtitle, None, t))
                .when_some(item.act, |card, act| {
                    let (id, label) = match act {
                        toast::ToastAct::UndoDelete(_) => ("undo-delete", w.t("Annuler", "Undo")),
                    };
                    card.child(toast::toast_action_pill(id, toast::ToastActionKind::Soft, label, t).on_click(cx.listener(
                        move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.toasts.retain(|x| x.id != tid);
                            match &act {
                                toast::ToastAct::UndoDelete(_) => this.undo_delete(),
                            }
                            cx.notify();
                        },
                    )))
                })
                .child(
                    toast::toast_close_btn(format!("app-toast-x-{tid}"), dismiss_lbl, t).on_click(cx.listener(
                        move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.toasts.retain(|x| x.id != tid);
                            cx.notify();
                        },
                    )),
                );
            toasts_box = toasts_box.child(toast::animate_toast_in(
                self.track_toast_cutout(card, toast::TOAST_RADIUS),
                ("toast-in", tid),
            ));
        }
        toasts_box
    }

    /// Adds a one-click join card when a friend starts a voice session (capped to once per evening).
    pub(super) fn add_friend_voice_toasts(
        &self,
        mut toasts_box: gpui::Div,
        t: ThemeTokens,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        for ft in self.friend_voice_toasts.clone() {
            let w = Words::new(self.store.lang);
            let av = self.resolve_avatar(ft.avatar_id.as_deref(), true, &ft.name);
            let subtitle = format!("{} · {}", w.t("Est en vocal", "In voice"), ft.room_name);
            let subtitle_col = toast::ToastTone::Success.accent_fg(t);
            let tid_open = ft.id;
            let tid_btn = ft.id;
            let tid_dismiss = ft.id;
            let base_open = ft.space_url.clone();
            let room_open = ft.room_name.clone();
            let base_btn = ft.space_url.clone();
            let room_btn = ft.room_name.clone();
            let card = toast::toast_card(
                format!("friend-voice-toast-{}", ft.id),
                toast::ToastTone::Success,
                true,
                t,
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.friend_voice_toasts.retain(|o| o.id != tid_open);
                this.send_telemetry("feat_friend_voice_notify", "opened".to_string());
                this.preview_voice_room_in(&base_open, &room_open);
                cx.notify();
            }))
            .child(chrome::render_avatar(
                av,
                toast::TOAST_BADGE_SIZE,
                chrome::AvatarStatus::Online,
                false,
                false,
                t.c(t.s1),
                t,
            ))
            .child(toast::toast_copy(
                ft.name.clone(),
                Some(subtitle),
                Some(subtitle_col),
                t,
            ))
            .child(
                toast::toast_action_pill(
                    format!("friend-voice-join-{}", ft.id),
                    toast::ToastActionKind::Success,
                    w.t("Rejoindre", "Join"),
                    t,
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.friend_voice_toasts.retain(|o| o.id != tid_btn);
                    this.send_telemetry("feat_friend_voice_notify", "joined".to_string());
                    this.join_voice_in(&base_btn, PendingVoice::Name(room_btn.clone()));
                    cx.notify();
                })),
            )
            .child(
                toast::toast_close_btn(
                    format!("friend-voice-x-{}", ft.id),
                    w.t("Fermer la notification", "Dismiss notification"),
                    t,
                )
                .on_click(
                    cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.friend_voice_toasts.retain(|o| o.id != tid_dismiss);
                        cx.notify();
                    }),
                ),
            );
            toasts_box = toasts_box.child(toast::animate_toast_in(
                self.track_toast_cutout(card, toast::TOAST_RADIUS),
                ("friend-voice-toast-in", ft.id),
            ));
        }
        toasts_box
    }

    /// Adds a card for each friend who just came online, with a quick invite to my voice room.
    pub(super) fn add_online_toasts(
        &self,
        mut toasts_box: gpui::Div,
        t: ThemeTokens,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        // Friend-online cards (MSN-style presence + quick invite)
        let live_room_for_invite = if !self.active_voice_is_home {
            self.server_voice_here()
                .and_then(|cid| self.channels.iter().find(|c| c.id == cid))
                .filter(|c| !crate::protocol::is_afk_room(&c.name))
                .map(|c| c.id.clone())
        } else {
            None
        };
        for ot in self.online_toasts.clone() {
            let w = Words::new(self.store.lang);
            let av = self.resolve_avatar(ot.avatar_id.as_deref(), true, &ot.name);
            let dot_status = match ot.status.as_str() {
                "away" => chrome::AvatarStatus::Away,
                "busy" => chrome::AvatarStatus::Busy,
                _ => chrome::AvatarStatus::Online,
            };
            let fid_open = ot.friend_id.clone();
            let oid_open = ot.id;
            let oid_dismiss = ot.id;
            let already_in_room = live_room_for_invite.as_deref().is_some_and(|rid| {
                self.members.values().any(|m| {
                    m.online
                        && m.voice.as_ref().map(|v| v.channel.as_str()) == Some(rid)
                        && m.name.eq_ignore_ascii_case(&ot.name)
                })
            });
            let can_invite_room = live_room_for_invite.clone().filter(|_| !already_in_room);
            let invited_now = ot.invited || self.is_friend_recently_invited(&ot.friend_id);
            let subtitle_col = toast::ToastTone::Success.accent_fg(t);
            let card = toast::toast_card(
                format!("online-toast-{}", ot.id),
                toast::ToastTone::Success,
                true,
                t,
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.online_toasts.retain(|o| o.id != oid_open);
                this.open_dm(&fid_open);
                cx.notify();
            }))
            .child(chrome::render_avatar(
                av,
                toast::TOAST_BADGE_SIZE,
                dot_status,
                false,
                false,
                t.c(t.s1),
                t,
            ))
            .child(toast::toast_copy(
                ot.name.clone(),
                Some(w.t("Vient de se connecter", "Just came online").to_string()),
                Some(subtitle_col),
                t,
            ))
            .when_some(can_invite_room, |card, rid_inv| {
                let fid_inv = ot.friend_id.clone();
                let oid_inv = ot.id;
                let pill = if invited_now {
                    div()
                        .id(gpui::SharedString::from(format!("online-toast-inv-{}", ot.id)))
                        .flex_shrink_0()
                        .h(px(26.))
                        .px(px(10.))
                        .rounded_full()
                        .bg(t.ca(t.green, 0x22))
                        .border_1()
                        .border_color(t.ca(t.green, 0x77))
                        .flex()
                        .items_center()
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(subtitle_col)
                        .child(format!("✓ {}", w.t("Invité", "Invited")))
                } else {
                    toast::toast_action_pill(
                        format!("online-toast-inv-{}", ot.id),
                        toast::ToastActionKind::Soft,
                        format!("+ {}", w.t("Inviter", "Invite")),
                        t,
                    )
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        if !this.is_friend_recently_invited(&fid_inv) {
                            this.send_room_invite_dm(&fid_inv, Some(&rid_inv));
                            this.play_ui_cue("tick");
                            if let Some(card) = this
                                .online_toasts
                                .iter_mut()
                                .find(|o| o.id == oid_inv)
                            {
                                card.invited = true;
                                card.expires = Instant::now() + Duration::from_secs(2);
                            }
                            cx.notify();
                        }
                    }))
                };
                card.child(pill)
            })
            .child(
                toast::toast_close_btn(
                    format!("online-toast-x-{}", ot.id),
                    w.t("Fermer la notification", "Dismiss notification"),
                    t,
                )
                .on_click(
                    cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.online_toasts.retain(|o| o.id != oid_dismiss);
                        cx.notify();
                    }),
                ),
            );
            toasts_box = toasts_box.child(toast::animate_toast_in(
                self.track_toast_cutout(card, toast::TOAST_RADIUS),
                ("online-toast-in", ot.id),
            ));
        }
        toasts_box
    }

    /// Adds a card for each new message or mention that opens its conversation.
    pub(super) fn add_msg_toasts(
        &self,
        mut toasts_box: gpui::Div,
        t: ThemeTokens,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        let w = Words::new(self.store.lang);
        let dismiss_lbl = w.t("Fermer la notification", "Dismiss notification");
        for mt in self.msg_toasts.clone() {
            let tid_open = mt.target_id.clone();
            let space_open = mt.space_url.clone();
            let tid_dismiss = mt.id;
            let is_dm_open = mt.is_dm;
            let msg_open = mt.msg_id;
            let tone = if mt.is_mention {
                toast::ToastTone::Live
            } else {
                toast::ToastTone::Info
            };
            let border_col = tone.border(t);
            let avatar_el: gpui::AnyElement = if let Some(wh_col) = mt.webhook_color {
                let av = self.resolve_webhook_avatar_state(
                    mt.avatar_id.as_deref(),
                    mt.avatar_space_url.as_deref(),
                );
                chrome::Avatar::webhook(av, wh_col, "rocket", toast::TOAST_BADGE_SIZE).render(t)
            } else {
                let av = self.resolve_avatar_state(
                    mt.avatar_id.as_deref(),
                    mt.avatar_space_url.as_deref(),
                    mt.avatar_is_home,
                    &mt.sender_name,
                );
                chrome::Avatar::user(av, toast::TOAST_BADGE_SIZE)
                    .border(1.0, border_col)
                    .render(t)
            };
            let card = toast::toast_card(format!("msg-toast-{}", mt.id), tone, true, t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.open_msg_toast_target(is_dm_open, &tid_open, space_open.as_deref(), msg_open);
                    cx.notify();
                }))
                .child(avatar_el)
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(1.5))
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap(px(6.))
                                .min_w_0()
                                .child(
                                    div()
                                        .truncate()
                                        .text_size(crate::theme::fsz(13.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.t1))
                                        .child(mt.sender_name),
                                )
                                .when(mt.is_mention, |row| {
                                    row.child(
                                        div()
                                            .flex_shrink_0()
                                            .px(px(5.))
                                            .py(px(1.))
                                            .rounded_full()
                                            .bg(t.c(t.red))
                                            .text_size(crate::theme::fsz(10.))
                                            .font_weight(FontWeight::BOLD)
                                            .text_color(gpui::rgb(0xFFFFFF))
                                            .child("@"),
                                    )
                                })
                                .when_some(mt.context_label, |row, ctx| {
                                    row.child(
                                        div()
                                            .truncate()
                                            .text_size(crate::theme::fsz(11.5))
                                            .font_weight(FontWeight::MEDIUM)
                                            .text_color(t.c(t.t3))
                                            .child(ctx),
                                    )
                                }),
                        )
                        .child(
                            div()
                                .truncate()
                                .text_size(crate::theme::fsz(11.5))
                                .text_color(t.c(t.t2))
                                .child(mt.preview),
                        ),
                )
                .child(
                    toast::toast_close_btn(format!("msg-toast-x-{}", mt.id), dismiss_lbl, t).on_click(
                        cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.msg_toasts.retain(|m| m.id != tid_dismiss);
                            cx.notify();
                        }),
                    ),
                );
            toasts_box = toasts_box.child(toast::animate_toast_in(
                self.track_toast_cutout(card, toast::TOAST_RADIUS),
                ("msg-toast-in", mt.id),
            ));
        }
        toasts_box
    }

    /// Adds a card for each friend who starts sharing their screen, with a Watch button.
    pub(super) fn add_live_toasts(
        &self,
        mut toasts_box: gpui::Div,
        t: ThemeTokens,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        for (peer_id, peer_name, _) in self.live_toasts.clone() {
            let w = Words::new(self.store.lang);
            let av = if let Some(m) = self.members.get(&peer_id) {
                self.resolve_avatar_state(m.avatar.as_deref(), None, false, &m.name)
            } else if let Some(f) = self
                .friends
                .iter()
                .find(|f| f.id == peer_id || f.name.eq_ignore_ascii_case(&peer_name))
            {
                self.resolve_avatar_state(f.avatar.as_deref(), None, true, &f.name)
            } else {
                self.resolve_avatar_state(None, None, false, &peer_name)
            };
            let pid_watch = peer_id.clone();
            let pid_dismiss = peer_id.clone();
            let card = toast::toast_card(
                format!("live-toast-{peer_id}"),
                toast::ToastTone::Live,
                false,
                t,
            )
            .child(
                chrome::Avatar::user(av, toast::TOAST_BADGE_SIZE)
                    .border(2.0, t.c(t.red))
                    .render(t),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap(px(1.5))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .min_w_0()
                            .child(
                                div()
                                    .flex_shrink_0()
                                    .px(px(6.))
                                    .py(px(1.))
                                    .rounded_full()
                                    .bg(t.c(t.red))
                                    .text_size(crate::theme::fsz(9.5))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(gpui::rgb(0xFFFFFF))
                                    .child("LIVE"),
                            )
                            .child(
                                div()
                                    .truncate()
                                    .text_size(crate::theme::fsz(13.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t1))
                                    .child(peer_name),
                            ),
                    )
                    .child(
                        div()
                            .truncate()
                            .text_size(crate::theme::fsz(11.5))
                            .text_color(t.c(t.t2))
                            .child(w.t("partage son écran", "is sharing screen")),
                    ),
            )
            .child(
                toast::toast_action_pill(
                    format!("live-toast-watch-{peer_id}"),
                    toast::ToastActionKind::Primary,
                    w.t("Regarder", "Watch"),
                    t,
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.watch_stream(&pid_watch);
                    this.open_active_voice_room();
                    cx.notify();
                })),
            )
            .child(
                toast::toast_close_btn(
                    format!("live-toast-close-{peer_id}"),
                    w.t("Fermer la notification", "Dismiss notification"),
                    t,
                )
                .on_click(
                    cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.live_toasts.retain(|(pid, _, _)| pid != &pid_dismiss);
                        cx.notify();
                    }),
                ),
            );
            toasts_box = toasts_box.child(toast::animate_toast_in(
                self.track_toast_cutout(card, toast::TOAST_RADIUS),
                gpui::SharedString::from(format!("live-toast-in-{peer_id}")),
            ));
        }
        toasts_box
    }

    /// Adds the card saying an update is ready, with its restart button.
    pub(super) fn add_update_toast(
        &self,
        mut toasts_box: gpui::Div,
        t: ThemeTokens,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        if let Some((ref upd_ver, _)) = self.update_toast.clone() {
            let w = Words::new(self.store.lang);
            let is_en = self.store.lang == crate::i18n::Lang::En;
            let short = updater::short_ver(upd_ver);
            let title = if is_en {
                format!("Version {short} ready")
            } else {
                format!("Version {short} prête")
            };
            let sure = self.is_update_sure_active();
            let go_lbl = if sure {
                w.t("Redémarrer ?", "Restart?")
            } else {
                w.t("Redémarrer", "Restart")
            };
            let card = toast::toast_card("update-ready-toast", toast::ToastTone::Info, true, t)
                .on_click(cx.listener(|this, _, _, cx| {
                    cx.stop_propagation();
                    this.update_toast = None;
                    this.open_whats_new();
                    cx.notify();
                }))
                .child(toast::toast_icon_badge("download", toast::ToastTone::Info, t))
                .child(toast::toast_copy(
                    title,
                    Some(
                        w.t(
                            "Redémarrer pour installer",
                            "Restart to install",
                        )
                        .to_string(),
                    ),
                    None,
                    t,
                ))
                .child(
                    toast::toast_action_pill(
                        "update-toast-go",
                        if sure {
                            toast::ToastActionKind::Danger
                        } else {
                            toast::ToastActionKind::Primary
                        },
                        go_lbl,
                        t,
                    )
                    .on_click(cx.listener(|this, _, _, cx| {
                        cx.stop_propagation();
                        this.press_install_update(cx);
                    })),
                )
                .child(
                    toast::toast_close_btn(
                        "update-toast-close",
                        w.t("Fermer la notification", "Dismiss notification"),
                        t,
                    )
                    .on_click(cx.listener(
                        |this, _, _, cx| {
                            cx.stop_propagation();
                            this.update_toast = None;
                            this.update_toast_dismissed_at = Some(Instant::now());
                            cx.notify();
                        },
                    )),
                );
            toasts_box = toasts_box.child(toast::animate_toast_in(
                self.track_toast_cutout(card, toast::TOAST_RADIUS),
                "update-toast-in",
            ));
        }
        toasts_box
    }

    /// Adds the card saying the microphone switched, with Undo.
    pub(super) fn add_mic_switch_toast(
        &self,
        mut toasts_box: gpui::Div,
        t: ThemeTokens,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        if let Some((_, ref switched_to, _)) = self.mic_switch_undo {
            let w = Words::new(self.store.lang);
            let card = toast::toast_card("mic-switch-undo", toast::ToastTone::Info, false, t)
                .child(toast::toast_icon_badge("mic", toast::ToastTone::Info, t))
                .child(toast::toast_copy(
                    w.t("Micro basculé", "Microphone switched"),
                    Some(w.mic_switched_toast(switched_to)),
                    None,
                    t,
                ))
                .child(
                    toast::toast_action_pill(
                        "mic-switch-undo-btn",
                        toast::ToastActionKind::Soft,
                        w.undo(),
                        t,
                    )
                    .on_click(cx.listener(|this, _, _, cx| {
                        cx.stop_propagation();
                        this.undo_mic_switch();
                        cx.notify();
                    })),
                )
                .child(
                    toast::toast_close_btn(
                        "mic-switch-undo-close",
                        w.t("Fermer la notification", "Dismiss notification"),
                        t,
                    )
                    .on_click(cx.listener(
                        |this, _, _, cx| {
                            cx.stop_propagation();
                            this.mic_switch_undo = None;
                            cx.notify();
                        },
                    )),
                );
            toasts_box = toasts_box.child(toast::animate_toast_in(
                self.track_toast_cutout(card, toast::TOAST_RADIUS),
                "mic-switch-undo-in",
            ));
        }
        toasts_box
    }

    /// Adds the card offering to rejoin a voice room.
    pub(super) fn add_rejoin_toast(
        &self,
        mut toasts_box: gpui::Div,
        t: ThemeTokens,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        if let Some((_, _, ref label, _)) = self.rejoin_prompt {
            let w = Words::new(self.store.lang);
            let card = toast::toast_card("rejoin-voice-prompt", toast::ToastTone::Success, false, t)
                .child(toast::toast_icon_badge(
                    "audio-lines",
                    toast::ToastTone::Success,
                    t,
                ))
                .child(toast::toast_copy(
                    w.t("Vocal prêt", "Voice ready"),
                    Some(label.clone()),
                    Some(toast::ToastTone::Success.accent_fg(t)),
                    t,
                ))
                .child(
                    toast::toast_action_pill(
                        "rejoin-voice-go",
                        toast::ToastActionKind::Success,
                        w.t("Rejoindre", "Join"),
                        t,
                    )
                    .on_click(cx.listener(|this, _, _, cx| {
                        cx.stop_propagation();
                        this.accept_rejoin_prompt();
                        cx.notify();
                    })),
                )
                .child(
                    toast::toast_close_btn(
                        "rejoin-voice-dismiss",
                        w.t("Fermer la notification", "Dismiss notification"),
                        t,
                    )
                    .on_click(cx.listener(
                        |this, _, _, cx| {
                            cx.stop_propagation();
                            this.rejoin_prompt = None;
                            cx.notify();
                        },
                    )),
                );
            toasts_box = toasts_box.child(toast::animate_toast_in(
                self.track_toast_cutout(card, toast::TOAST_RADIUS),
                "rejoin-voice-in",
            ));
        }
        toasts_box
    }

    /// Adds the bar saying where I now talk, with a way back to the previous voice room.
    pub(super) fn add_voice_switch_toast(
        &self,
        mut toasts_box: gpui::Div,
        t: ThemeTokens,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        if let Some((prev, _)) = self.voice_switch_back.clone() {
            let w = Words::new(self.store.lang);
            let now_label = self.voice_spot().map(|s| s.label).unwrap_or_default();
            toasts_box = toasts_box.child(
                div()
                    .id("voice-switched")
                    .relative()
                    .occlude()
                    .pl_3()
                    .pr(px(6.))
                    .py(px(6.))
                    .rounded(px(10.))
                    .bg(t.c(t.s2))
                    .border_1()
                    .border_color(t.hairline_strong())
                    .shadow_lg()
                    .flex()
                    .items_center()
                    .gap_3()
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation())
                    .child(icon("audio-lines", 14., t.c(t.green)))
                    .child(
                        div()
                            .flex()
                            .gap(px(4.))
                            .text_xs()
                            .text_color(t.c(t.t2))
                            .child(w.t("Tu parles dans", "You talk in"))
                            .child(
                                div()
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(t.c(t.t1))
                                    .child(now_label),
                            ),
                    )
                    .child(
                        div()
                            .id("voice-switch-back")
                            .px_2()
                            .py_1()
                            .rounded(px(8.))
                            .cursor_pointer()
                            .bg(t.c(t.s3))
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .text_xs()
                            .font_weight(FontWeight::BOLD)
                            .text_color(t.c(t.t1))
                            .hover(|s| s.bg(t.c(t.s4)))
                            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                            .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation())
                            .on_click(cx.listener(|this, _, _, cx| {
                                cx.stop_propagation();
                                this.switch_back_voice();
                                cx.notify();
                            }))
                            .child(icon("arrow-left", 13., t.c(t.t1)))
                            .child(format!("{} {}", w.t("Revenir dans", "Back to"), prev.label)),
                    )
                    .child(menu::track_overlay_cutout(
                        self.overlay_cutouts.clone(),
                        10.0,
                    )),
            );
        }
        toasts_box
    }

    /// Adds the card saying the call moved to my other device, with Take it here.
    pub(super) fn add_call_moved_toast(
        &self,
        mut toasts_box: gpui::Div,
        t: ThemeTokens,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        if self.call_moved.is_some() {
            let w = Words::new(self.store.lang);
            let card = toast::toast_card("call-moved", toast::ToastTone::Info, false, t)
                .child(toast::toast_icon_badge("smartphone", toast::ToastTone::Info, t))
                .child(toast::toast_copy(
                    w.t("Appel déplacé", "Call moved"),
                    Some(
                        w.t(
                            "Continue sur ton autre appareil.",
                            "Ongoing on your other device.",
                        )
                        .to_string(),
                    ),
                    None,
                    t,
                ))
                .child(
                    toast::toast_action_pill(
                        "call-take-back",
                        toast::ToastActionKind::Primary,
                        w.t("Reprendre ici", "Take it here"),
                        t,
                    )
                    .on_click(cx.listener(|this, _, _, cx| {
                        cx.stop_propagation();
                        this.take_call_back();
                        cx.notify();
                    })),
                );
            toasts_box = toasts_box.child(toast::animate_toast_in(
                self.track_toast_cutout(card, toast::TOAST_RADIUS),
                "call-moved-in",
            ));
        }
        toasts_box
    }
}
