//! A room's notifications, pin and recent visits.
use crate::ui::*;

impl RooftopApp {
    /// Default notification mode when a room has no explicit per-room preference:
    /// on the shared public hub (`open == true`), default to `@mentions` so strangers never spam notifications.
    pub fn default_room_notify_mode(&self) -> &'static str {
        if self.server_info.as_ref().and_then(|i| i.open) == Some(true) {
            "mentions"
        } else {
            "all"
        }
    }

    /// What a room says now, cut for a while or not.
    pub fn room_notify_now(&self, room: &str) -> Option<String> {
        self.store.room_notify_now(room, chrono::Utc::now().timestamp_millis().max(0) as u64)
    }

    pub fn is_room_pinned(&self, room_id: &str) -> bool {
        self.store.is_room_pinned(room_id)
    }

    pub fn toggle_room_pin(&mut self, room_id: &str) {
        let next = !self.store.is_room_pinned(room_id);
        self.store.set_room_pinned(room_id, next);
        self.store.save();
        let _ = self.home_cmd_tx.send(HomeCommand::RoomPref {
            room: room_id.to_string(),
            pinned: Some(next),
            notify: None,
            until: None,
        });
        let w = Words::new(self.store.lang);
        self.push_toast(if next {
            w.t("Salon ajouté aux favoris", "Room added to favorites")
        } else {
            w.t("Salon retiré des favoris", "Room removed from favorites")
        });
        self.refresh_home_feed();
    }

    pub fn record_recent_room(&mut self, room_id: &str) {
        if self
            .channels
            .iter()
            .any(|c| c.id == room_id && crate::protocol::is_afk_room(&c.name))
        {
            return;
        }
        self.store
            .room_last_visited
            .insert(room_id.to_string(), unix_now_ms());
        self.store.save();
    }

    pub fn set_room_notify(&mut self, ch_id: &str, mode: &str) {
        self.store.room_cut.remove(ch_id);
        self.store.room_notify.insert(ch_id.to_string(), mode.to_string());
        self.store.save();
        let _ = self.home_cmd_tx.send(HomeCommand::RoomPref {
            room: ch_id.to_string(),
            pinned: None,
            notify: Some(mode.to_string()),
            until: None,
        });
        // Muted, it says nothing at all: what it had lit goes out with it.
        if mode == "muted" {
            self.clear_room_unread(ch_id);
        }
    }

    /// « Réactiver »: immediately clears any active snooze and restores the room's previous
    /// notification mode (or the server default if it was already muted before snoozing).
    pub fn unmute_room(&mut self, ch_id: &str) {
        let target = self
            .store
            .room_cut
            .get(ch_id)
            .map(|(_, back)| back.as_str())
            .filter(|mode| *mode != "muted" && !mode.is_empty())
            .unwrap_or_else(|| self.default_room_notify_mode())
            .to_string();
        self.set_room_notify(ch_id, &target);
    }

    /// « Couper pendant… » 15 min, 1 h, 8 h or until tomorrow 8 h: muted until then, then back to what it says now.
    pub fn cut_room_until(&mut self, ch_id: &str, until: u64) {
        let now = chrono::Utc::now().timestamp_millis().max(0) as u64;
        let back = match self.store.room_cut.get(ch_id) {
            Some((u, b)) if now < *u => b.clone(),
            _ => self
                .room_notify_now(ch_id)
                .unwrap_or_else(|| self.default_room_notify_mode().to_string()),
        };
        self.store.room_cut.insert(ch_id.to_string(), (until, back));
        self.store.room_notify.insert(ch_id.to_string(), "muted".to_string());
        self.store.save();
        let _ = self.home_cmd_tx.send(HomeCommand::RoomPref {
            room: ch_id.to_string(),
            pinned: None,
            notify: Some("muted".to_string()),
            until: Some(until),
        });
        self.clear_room_unread(ch_id);
    }

    /// True when the entire server (`slug`) is currently muted (indefinitely or snoozed).
    pub fn is_space_muted(&self, slug: &str) -> bool {
        let now = chrono::Utc::now().timestamp_millis().max(0) as u64;
        self.store.is_space_muted(slug, now)
    }

    /// True when the currently active connected space is muted.
    pub fn is_current_space_muted(&self) -> bool {
        self.current_space_slug()
            .as_deref()
            .is_some_and(|slug| self.is_space_muted(slug))
    }

    /// Expiry timestamp (ms) for a server's timed snooze, if active.
    pub fn space_cut_until(&self, slug: &str) -> Option<u64> {
        let now = chrono::Utc::now().timestamp_millis().max(0) as u64;
        self.store.space_cut_until(slug, now)
    }

    /// Mutes an entire server permanently (`until = None`) or until `until` (ms) across all devices.
    pub fn mute_space(&mut self, slug: &str, until: Option<u64>) {
        let key = crate::store::AppStateStore::space_notify_key(slug);
        if key.is_empty() {
            return;
        }
        if let Some(u) = until {
            self.store.room_cut.insert(key.clone(), (u, "all".to_string()));
        } else {
            self.store.room_cut.remove(&key);
        }
        self.store.room_notify.insert(key.clone(), "muted".to_string());
        self.store.save();
        let _ = self.home_cmd_tx.send(HomeCommand::RoomPref {
            room: key,
            pinned: None,
            notify: Some("muted".to_string()),
            until,
        });
        let w = Words::new(self.store.lang);
        self.push_toast(w.t("Notifications du serveur coupées", "Server notifications muted"));
    }

    /// Immediately unmutes an entire server and restores its notifications.
    pub fn unmute_space(&mut self, slug: &str) {
        let key = crate::store::AppStateStore::space_notify_key(slug);
        if key.is_empty() {
            return;
        }
        self.store.room_cut.remove(&key);
        self.store.room_notify.insert(key.clone(), "all".to_string());
        self.store.save();
        let _ = self.home_cmd_tx.send(HomeCommand::RoomPref {
            room: key,
            pinned: None,
            notify: Some("all".to_string()),
            until: None,
        });
        let w = Words::new(self.store.lang);
        self.push_toast(w.t("Notifications du serveur réactivées", "Server notifications unmuted"));
    }

    /// Computes a snooze end timestamp matching `shared/home.ts::snoozeEnd` (`"15m" | "1h" | "8h" | "tomorrow"`).
    pub fn snooze_end_ms(choice: &str) -> u64 {
        use chrono::{Datelike, Duration, Local, TimeZone, Timelike};
        let now = Local::now();
        let target = match choice {
            "15m" => now + Duration::minutes(15),
            "1h" => now + Duration::hours(1),
            "8h" => now + Duration::hours(8),
            "tomorrow" => {
                let day = if now.hour() >= 4 {
                    now.date_naive() + Duration::days(1)
                } else {
                    now.date_naive()
                };
                Local
                    .with_ymd_and_hms(day.year(), day.month(), day.day(), 8, 0, 0)
                    .earliest()
                    .unwrap_or_else(|| now + Duration::hours(8))
            }
            _ => now + Duration::hours(1),
        };
        target.timestamp_millis().max(0) as u64
    }
}
