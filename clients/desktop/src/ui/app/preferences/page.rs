//! The settings page: its sections and scrolling.
use crate::ui::*;

impl RooftopApp {
    pub fn settings_section_index(tab: SettingsTab) -> usize {
        match tab {
            SettingsTab::Profile => 0,
            SettingsTab::AudioVideo => 1,
            SettingsTab::Notifications => 2,
            SettingsTab::Appearance => 3,
            SettingsTab::Agent => 4,
            SettingsTab::Account => 5,
        }
    }

    pub fn scroll_settings_to(&mut self, tab: SettingsTab) {
        self.settings_tab = tab;
        self.confirm_reset_e2ee_vault = false;
        if tab == SettingsTab::AudioVideo {
            self.refresh_cameras();
        } else if self.mic_test_active {
            self.stop_mic_test();
        }
        self.settings_smooth_scroll.cancel();
        let handle = self.settings_scroll.clone();
        self.set_scroll_handle_programmatic("settings", &handle, 0.0);
    }

    pub fn leave_settings_if_needed(&mut self) {
        if self.active_view == ActiveView::Settings {
            self.settings_smooth_scroll.cancel();
            self.stop_mic_test();
            self.stop_cam_preview();
            self.set_hotkey_capture(None);
            self.confirm_sign_out = false;
            self.confirm_reset_e2ee_vault = false;
            self.editing_display_name = false;
            self.profile_panel = false;
            self.leave_profile_crop();
            self.editing_account_handle = false;
            self.settings_search_needs_clear = true;
            self.pending_settings_font_anchor = None;
            self.active_view = self.settings_prev_view.take().unwrap_or(ActiveView::Place);
        }
    }

    pub fn open_settings(&mut self, tab: SettingsTab) {
        if self.active_view != ActiveView::Settings {
            self.detach_chat_scroll_for_navigation();
            self.settings_prev_view = Some(self.active_view.clone());
        }
        self.active_view = ActiveView::Settings;
        self.in_dev_menu_open = false;
        self.out_dev_menu_open = false;
        self.cam_dev_menu_open = false;
        self.audio_advanced_open = false;
        if !self.store.ephemeral {
            let os_enabled = crate::autostart::is_enabled();
            self.store.launch_at_startup = os_enabled;
            if os_enabled {
                self.store.start_minimized = crate::autostart::is_minimized();
            }
        }
        self.refresh_audio_devices();
        self.refresh_cameras();
        self.refresh_display_max_height();
        self.refresh_devices_and_updates();
        self.scroll_settings_to(tab);
    }

    pub fn handle_settings_wheel(
        &mut self,
        ev: &ScrollWheelEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let delta_y = ev.delta.pixel_delta(window.line_height()).y;
        if delta_y == px(0.0) {
            return;
        }
        if !ev.delta.precise() {
            cx.stop_propagation();
            self.settings_smooth_scroll
                .add_wheel_delta(&self.settings_scroll, delta_y);
            cx.notify();
        } else {
            self.settings_smooth_scroll.cancel();
        }
    }
}
