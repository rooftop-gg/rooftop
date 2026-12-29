//! The in-game overlay, and testing notifications.
use crate::ui::*;

impl RooftopApp {
    pub fn active_voice_label(&self) -> Option<String> {
        let ch_id = self.active_voice_channel.as_deref()?;
        if self.active_voice_is_home {
            if let Some(f) = self.friends.iter().find(|f| f.id == ch_id) {
                return Some(f.name.clone());
            }
            return Some(Words::new(self.store.lang).t("Appel privé", "Direct call").to_string());
        }
        self.voice_channels()
            .iter()
            .find(|c| c.id == ch_id)
            .map(|c| c.name.clone())
    }

    pub fn set_overlay_notice(&mut self, text: impl Into<String>) {
        self.overlay_notice = Some((text.into(), Instant::now() + Duration::from_millis(3200)));
    }

    pub fn push_overlay_notif(&mut self, author: String, channel: String, snippet: String) {
        if !self.store.overlay_show_notifs
            || self.effective_alert_status() == PresenceStatus::Busy
            || self.sharing_screen
            || self.is_streamer_mode_active()
        {
            return;
        }
        let body = if self.store.notify_text {
            truncate_chars(&snippet, 72)
        } else {
            Words::new(self.store.lang)
                .t("Nouveau message", "New message")
                .to_string()
        };
        crate::overlay::push_overlay_notif(
            &mut self.overlay_notifs,
            author,
            channel,
            body,
            Instant::now(),
        );
    }

    pub fn send_desktop_notif_test(&mut self) {
        if self.desktop_notif_test_busy {
            return;
        }
        let w = Words::new(self.store.lang);
        self.desktop_notif_test_busy = true;
        self.desktop_notif_test_verdict = None;
        let cue_played = if self.store.sounds.enabled && self.store.sounds.volume > 0.001 {
            self.sounds.play_cue("message", self.store.sounds.volume);
            true
        } else {
            false
        };
        let suppress_os_sound = self.store.notify.suppress_os_sound && cue_played;
        let title = "Rooftop".to_string();
        let body = w
            .t(
                "Les notifications système fonctionnent !",
                "System notifications are working!",
            )
            .to_string();
        let tx = self.async_tx.clone();
        std::thread::spawn(move || {
            let res = os_shell::send_test_desktop_notification(&title, &body, suppress_os_sound);
            let _ = tx.send(AsyncResult::DesktopNotifTested(res));
        });
    }

    pub fn send_phone_push_test(&mut self) {
        let w = Words::new(self.store.lang);
        if self.push_phones.0 + self.push_phones.1 == 0 {
            self.push_toast(w.t("Aucun téléphone enregistré", "No phone registered"));
            return;
        }
        if self.push_test_busy {
            return;
        }
        self.push_test_busy = true;
        self.push_test_verdict = None;
        let _ = self.home_cmd_tx.send(HomeCommand::PushTest);
    }

    pub fn sync_overlay(&mut self, cx: &mut Context<Self>) {
        // Match Electron src/main.ts:13014: show in-game overlay when previewing OR when in voice & app unfocused.
        let should_show = self.overlay_preview
            || (self.store.overlay.enabled && self.livekit_connected && !self.last_window_focused);
        let active_voice_prof = self.active_profile_for(self.active_voice_is_home);
        let mut speakers = vec![OverlaySpeaker {
            id: self.me.clone().unwrap_or_else(|| "me".into()),
            name: active_voice_prof.name.clone(),
            talking: self.audio_shared.transmitting.load(Ordering::Relaxed) || self.overlay_preview,
            muted: self.audio_shared.muted.load(Ordering::Relaxed),
            deafened: self.audio_shared.deafened.load(Ordering::Relaxed),
            live: self.sharing_screen,
            cam: self.cam_on,
            is_self: true,
            avatar: self.profile_avatar_image(&active_voice_prof),
        }];
        for p in &self.live_peers {
            let m_opt = self.voice_members().get(&p.id);
            let f_opt = self.friends.iter().find(|f| f.id == p.id);
            let muted = m_opt
                .and_then(|m| m.voice.as_ref())
                .map(|v| v.muted)
                .unwrap_or(false);
            let deafened = m_opt
                .and_then(|m| m.voice.as_ref())
                .map(|v| v.deafened)
                .unwrap_or(false);
            let live = m_opt
                .and_then(|m| m.voice.as_ref())
                .and_then(|v| v.screen)
                .unwrap_or(p.sharing_screen);
            let cam = m_opt
                .and_then(|m| m.voice.as_ref())
                .and_then(|v| v.cam)
                .unwrap_or(p.cam_on);
            let av = if let Some(m) = m_opt {
                self.resolve_avatar(m.avatar.as_deref(), false, &p.name)
            } else {
                self.resolve_avatar(f_opt.and_then(|f| f.avatar.as_deref()), true, &p.name)
            };
            speakers.push(OverlaySpeaker {
                id: p.id.clone(),
                name: p.name.clone(),
                talking: p.speaking,
                muted,
                deafened,
                live,
                cam,
                is_self: false,
                avatar: av,
            });
        }
        let show_notifs = self.store.overlay_show_notifs
            && self.effective_alert_status() != PresenceStatus::Busy
            && !self.sharing_screen;
        let next_snap = OverlaySnapshot {
            room_name: self
                .active_voice_label()
                .unwrap_or_else(|| "Rooftop".to_string()),
            preview: self.overlay_preview,
            recording: self.recorder.is_recording(),
            is_en: self.store.lang == Lang::En,
            notice: self.overlay_notice.as_ref().map(|(text, _)| text.clone()),
            notifs: if show_notifs {
                self.overlay_notifs.clone()
            } else {
                Vec::new()
            },
            speakers,
            settings: self.store.overlay.clone(),
        };
        let (changed, anchor, w, h) = {
            let mut st = self.overlay_state.lock();
            let changed = !st.visually_eq(&next_snap);
            if changed {
                *st = next_snap;
            }
            (
                changed,
                overlay_anchor_key(&st),
                overlay_width(st.settings.size),
                overlay_height(&st).round() as u32,
            )
        };

        if should_show {
            let same_anchor = self.overlay_window.is_some() && self.overlay_anchor == Some(anchor);
            if same_anchor {
                if self.overlay_last_h != Some(h) {
                    if overlay_can_resize_in_place(anchor.0) {
                        if let Some(ref handle) = self.overlay_window {
                            let _ = handle.update(cx, |_, window, cx| {
                                crate::overlay::resize_overlay_window(
                                    window,
                                    anchor.0,
                                    w,
                                    h as f32,
                                    cx,
                                );
                                cx.notify();
                            });
                            self.overlay_last_h = Some(h);
                        }
                    } else {
                        if let Some(handle) = self.overlay_window.take() {
                            let _ = handle.update(cx, |_, window, _| window.remove_window());
                        }
                        self.overlay_window = open_overlay_window(self.overlay_state.clone(), cx);
                        self.overlay_anchor = self.overlay_window.as_ref().map(|_| anchor);
                        self.overlay_last_h = self.overlay_window.as_ref().map(|_| h);
                    }
                } else if changed {
                    if let Some(ref handle) = self.overlay_window {
                        let _ = handle.update(cx, |_, _, cx| cx.notify());
                    }
                }
            } else {
                if let Some(handle) = self.overlay_window.take() {
                    let _ = handle.update(cx, |_, window, _| window.remove_window());
                }
                self.overlay_window = open_overlay_window(self.overlay_state.clone(), cx);
                self.overlay_anchor = self.overlay_window.as_ref().map(|_| anchor);
                self.overlay_last_h = self.overlay_window.as_ref().map(|_| h);
            }
        } else {
            if let Some(handle) = self.overlay_window.take() {
                let _ = handle.update(cx, |_, window, _| window.remove_window());
            }
            self.overlay_anchor = None;
            self.overlay_last_h = None;
        }
    }
}
