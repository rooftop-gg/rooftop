//! My language, text size, status and mood, and being away.
use crate::ui::*;

impl RooftopApp {
    pub fn set_lang(&mut self, lang: Lang) {
        self.store.lang = lang;
        self.store.ui_lang = None;
        crate::i18n::set_extra(None);
        self.store.save();
        self.lang_telemetry(lang.code());
    }

    fn lang_telemetry(&self, code: &str) {
        let http = self.http.clone();
        let detail = code.to_string();
        tokio::spawn(async move {
            http.send_telemetry("ux_lang_changed", &detail).await;
        });
    }

    /// A language made from the English (`i18n::EXTRA_LANGS`): the code speaks English, the words come from its file.
    pub fn set_extra_lang(&mut self, code: &str) {
        self.store.lang = Lang::En;
        self.store.ui_lang = Some(code.to_string());
        crate::i18n::set_extra(Some(code));
        self.store.save();
        self.lang_telemetry(code);
    }

    /// One language picked in a list of them all (`i18n::read_langs`).
    pub fn pick_lang(&mut self, code: &str) {
        match code {
            "fr" => self.set_lang(Lang::Fr),
            "en" => self.set_lang(Lang::En),
            other => self.set_extra_lang(other),
        }
    }

    /// The language someone reads: "fr", "en", or one of `i18n::EXTRA_LANGS`.
    pub fn read_lang(&self) -> &str {
        match (self.store.lang, crate::i18n::extra()) {
            (Lang::Fr, _) => "fr",
            (Lang::En, Some(code)) => code,
            (Lang::En, None) => "en",
        }
    }

    pub fn set_font_size(&mut self, size: u8) {
        let clamped = size.clamp(12, 20);
        if self.store.font_size == clamped {
            return;
        }
        self.store.font_size = clamped;
        self.store.save();
        self.sync_account_prefs(crate::account::AccountPrefs {
            font_size: Some(clamped),
            ..Default::default()
        });
        let http = self.http.clone();
        let detail = clamped.to_string();
        tokio::spawn(async move {
            http.send_telemetry("ux_font_size_changed", &detail).await;
        });
    }

    /// Changes font size while keeping the clicked font-size bar anchored under the cursor
    /// when invoked from Settings so `window.set_rem_size` never causes a scroll jump.
    pub fn set_font_size_anchored(
        &mut self,
        sz: u8,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let clamped = sz.clamp(12, 20);
        if self.store.font_size == clamped {
            return;
        }
        let old_scale = self.store.font_scale();
        let is_settings = self.active_view == ActiveView::Settings;
        if is_settings {
            self.settings_smooth_scroll.cancel();
            let vp_top = f32::from(self.settings_scroll.bounds().top());
            let anchor_top = self
                .settings_font_bar_rect
                .get()
                .map(|b| f32::from(b.top()))
                .or_else(|| {
                    self.settings_scroll
                        .bounds_for_item(Self::settings_section_index(SettingsTab::Appearance))
                        .map(|b| f32::from(b.top()))
                });
            self.pending_settings_font_anchor = anchor_top.map(|top| top - vp_top);
        }

        self.set_font_size(clamped);
        let new_scale = self.store.font_scale();
        window.set_rem_size(px(16.0 * new_scale));

        if is_settings {
            if old_scale > 0.0 {
                let cur_off = self.settings_scroll.offset();
                let scaled_y = (f32::from(cur_off.y) * (new_scale / old_scale)).min(0.0);
                self.settings_scroll
                    .set_offset(gpui::point(cur_off.x, px(scaled_y)));
            }
            let ent = cx.entity().downgrade();
            window.on_next_frame(move |_window, cx| {
                let _ = ent.update(cx, |this, cx| {
                    if let Some(desired_rel_y) = this.pending_settings_font_anchor.take() {
                        if this.active_view == ActiveView::Settings {
                            let vp_top = f32::from(this.settings_scroll.bounds().top());
                            let cur_top = this
                                .settings_font_bar_rect
                                .get()
                                .map(|b| f32::from(b.top()))
                                .or_else(|| {
                                    this.settings_scroll
                                        .bounds_for_item(Self::settings_section_index(
                                            SettingsTab::Appearance,
                                        ))
                                        .map(|b| f32::from(b.top()))
                                });
                            if let Some(cur_top) = cur_top {
                                let cur_rel_y = cur_top - vp_top;
                                let drift = cur_rel_y - desired_rel_y;
                                if drift.abs() > 0.5 {
                                    let cur_off = this.settings_scroll.offset();
                                    let max_y =
                                        f32::from(this.settings_scroll.max_offset().y).max(0.0);
                                    let next_y =
                                        (f32::from(cur_off.y) - drift).clamp(-max_y, 0.0);
                                    this.settings_scroll
                                        .set_offset(gpui::point(cur_off.x, px(next_y)));
                                    cx.notify();
                                }
                            }
                        }
                    }
                });
            });
        }
        cx.notify();
    }

    pub fn set_presence_status(&mut self, st: PresenceStatus) {
        self.store.status = st;
        self.store.save();
        self.sync_self_presence_to_members();
        let _ = self.home_cmd_tx.send(HomeCommand::Presence {
            status: Some(st.as_str().to_string()),
            auto: Some(false),
            mood: None,
            mood_emoji: None,
            mood_until: None,
        });
    }

    pub fn save_mood(&mut self, cx: &mut Context<Self>) {
        let mood = self.mood_input.read(cx).as_str().trim().chars().take(80).collect::<String>();
        let emoji = self
            .mood_emoji_input
            .read(cx)
            .as_str()
            .trim()
            .chars()
            .take(16)
            .collect::<String>();
        let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
        let until: Option<u64> = if mood.is_empty() && emoji.is_empty() {
            None
        } else {
            match self.mood_expiry_choice.as_str() {
                "30m" => Some(now_ms + 30 * 60_000),
                "1h" => Some(now_ms + 60 * 60_000),
                "4h" => Some(now_ms + 4 * 60 * 60_000),
                "today" => {
                    let local_now = chrono::Local::now();
                    let end_of_day = local_now
                        .date_naive()
                        .and_hms_milli_opt(23, 59, 59, 999)
                        .and_then(|dt| dt.and_local_timezone(chrono::Local).earliest())
                        .map(|dt| dt.timestamp_millis().max(0) as u64);
                    end_of_day.filter(|&ts| ts > now_ms)
                }
                _ => None,
            }
        };
        self.store.mood = mood.clone();
        self.store.mood_emoji = emoji.clone();
        self.store.mood_until = until;
        self.store.save();
        let _ = self.home_cmd_tx.send(HomeCommand::Presence {
            status: None,
            auto: None,
            mood: Some(mood),
            mood_emoji: Some(if emoji.is_empty() { None } else { Some(emoji) }),
            mood_until: Some(until),
        });
        self.push_toast(Words::new(self.store.lang).t("Humeur mise à jour", "Status message updated"));
    }

    pub fn mark_user_activity(&mut self) {
        self.last_activity = Instant::now();
        // Receiving direct window input means the window is genuinely visible (self-heals if an OS WM
        // ever overrides initial hidden placement without emitting an IPC Focus).
        self.window_hidden_to_tray = false;
        if self.auto_away_active {
            self.auto_away_active = false;
            if self.store.status == PresenceStatus::Online {
                let _ = self.home_cmd_tx.send(HomeCommand::Presence {
                    status: Some("online".to_string()),
                    auto: Some(true),
                    mood: None,
                    mood_emoji: None,
                    mood_until: None,
                });
            }
        }
    }

    /// Whether one is at this computer, told to the front desk when it changes: the phone stays quiet while one is.
    pub(in crate::ui) fn tell_desk(&mut self) {
        if !self.home_live {
            return;
        }
        let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
        let locked = os_shell::session_locked();
        if locked == Some(true) {
            self.locked_since.get_or_insert(now_ms);
        } else {
            self.locked_since = None;
        }
        let locked_ago = self.locked_since.map(|at| now_ms.saturating_sub(at)).unwrap_or(0);
        let (state, ago) = os_shell::desk_state(locked, locked_ago, os_shell::system_idle_secs());
        let since = now_ms.saturating_sub(ago);
        if desk_news(self.desk_told, state, since) {
            self.desk_told = Some((state, since));
            let _ = self.home_cmd_tx.send(HomeCommand::Desk { state, ago });
        }
    }

    pub(in crate::ui) fn check_auto_away(&mut self) {
        if !self.store.auto_away || self.store.status != PresenceStatus::Online {
            return;
        }
        if self.audio_shared.transmitting.load(Ordering::Relaxed) {
            self.mark_user_activity();
            return;
        }
        if self.auto_away_active {
            if let Some(idle) = os_shell::system_idle_secs() {
                if idle < 15 {
                    self.mark_user_activity();
                }
            }
            return;
        }
        let idle_secs = os_shell::system_idle_secs()
            .unwrap_or_else(|| self.last_activity.elapsed().as_secs());
        if idle_secs >= 300 {
            self.auto_away_active = true;
            let _ = self.home_cmd_tx.send(HomeCommand::Presence {
                status: Some("away".to_string()),
                auto: Some(true),
                mood: None,
                mood_emoji: None,
                mood_until: None,
            });
        }
    }
}
