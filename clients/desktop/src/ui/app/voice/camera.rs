//! The camera.
use crate::ui::*;

impl RooftopApp {
    pub fn toggle_camera(&mut self) {
        if self.cam_on {
            self.stop_camera();
        } else {
            self.start_camera();
        }
    }

    pub fn start_camera(&mut self) {
        if !self.ensure_voice_media_ready(
            "Rejoins un salon vocal pour allumer la caméra",
            "Join a voice room first to turn on your camera",
        ) {
            return;
        }
        if !self.may_talk_in_current_voice() {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Caméra désactivée en mode écoute.",
                "Camera is disabled in listen-only mode.",
            ));
            return;
        }
        self.available_cameras = list_cameras();
        self.cam_on = true;
        self.cam_preview_on = false;
        let ctx = if self.active_voice_is_home {
            "dm"
        } else {
            "room"
        };
        self.audio_shared
            .push_telemetry("feat_webcam", ctx.to_string());
        let _ = self.media_cmd_tx.send(MediaCommand::StartCamera {
            device: self.store.cam_device.clone(),
            quality: self.store.cam_quality,
            mirror: self.store.cam_mirror,
            bg_blur: self.cam_bg_blur.clone(),
        });
        self.push_voice_state();
    }

    pub fn set_cam_bg_blur(&mut self, enabled: bool) {
        self.store.cam_bg_blur = enabled;
        self.cam_bg_blur
            .store(enabled, std::sync::atomic::Ordering::Relaxed);
        self.store.save();
    }

    pub fn toggle_pin_cam(&mut self, key: &str) {
        if let Some(pos) = self.pinned_cam_peers.iter().position(|k| k == key) {
            self.pinned_cam_peers.remove(pos);
            let fs_key = format!("cam:{key}");
            if self
                .stream_focus
                .as_ref()
                .is_some_and(|f| f.peer == fs_key)
            {
                self.stream_focus = None;
            }
        } else {
            self.pinned_cam_peers.push(key.to_string());
            let max_cams = crate::ui::stream_view::MAX_WATCHED_STREAMS;
            if self.pinned_cam_peers.len() > max_cams {
                let drop_n = self.pinned_cam_peers.len() - max_cams;
                self.pinned_cam_peers.drain(..drop_n);
            }
        }
    }

    pub fn unpin_cam(&mut self, key: &str) {
        self.pinned_cam_peers.retain(|k| k != key);
        let fs_key = format!("cam:{key}");
        if self
            .stream_focus
            .as_ref()
            .is_some_and(|f| f.peer == fs_key)
        {
            self.stream_focus = None;
        }
    }

    pub fn stop_camera(&mut self) {
        self.cam_on = false;
        self.unpin_cam("self");
        if let Some(prev) = self.local_cam_frame.take() {
            self.retired_images.push(prev.image);
        }
        let _ = self.media_cmd_tx.send(MediaCommand::StopCamera);
        self.push_voice_state();
    }

    pub fn restart_camera_if_active(&mut self) {
        if self.cam_on {
            let _ = self.media_cmd_tx.send(MediaCommand::StartCamera {
                device: self.store.cam_device.clone(),
                quality: self.store.cam_quality,
                mirror: self.store.cam_mirror,
                bg_blur: self.cam_bg_blur.clone(),
            });
        } else if self.cam_preview_on {
            let _ = self.media_cmd_tx.send(MediaCommand::StartCamPreview {
                device: self.store.cam_device.clone(),
                quality: self.store.cam_quality,
                mirror: self.store.cam_mirror,
                bg_blur: self.cam_bg_blur.clone(),
            });
        }
    }

    pub fn toggle_cam_preview(&mut self) {
        if self.cam_preview_on {
            self.stop_cam_preview();
        } else {
            self.available_cameras = list_cameras();
            self.cam_preview_on = true;
            let _ = self.media_cmd_tx.send(MediaCommand::StartCamPreview {
                device: self.store.cam_device.clone(),
                quality: self.store.cam_quality,
                mirror: self.store.cam_mirror,
                bg_blur: self.cam_bg_blur.clone(),
            });
        }
    }

    pub fn stop_cam_preview(&mut self) {
        if self.cam_preview_on {
            self.cam_preview_on = false;
            let _ = self.media_cmd_tx.send(MediaCommand::StopCamPreview);
        }
        if let Some(prev) = self.cam_preview_frame.take() {
            self.retired_images.push(prev.image);
        }
    }

    pub fn refresh_cameras(&mut self) {
        self.available_cameras = list_cameras();
    }

    pub fn cycle_camera(&mut self) {
        self.refresh_cameras();
        if self.available_cameras.len() < 2 {
            return;
        }
        let cur_idx = self
            .available_cameras
            .iter()
            .position(|c| c.id == self.store.cam_device)
            .unwrap_or(0);
        let next = self.available_cameras[(cur_idx + 1) % self.available_cameras.len()].clone();
        self.store.cam_device = next.id;
        self.store.save();
        self.restart_camera_if_active();
        let w = Words::new(self.store.lang);
        self.push_toast(format!("{} : {}", w.t("Caméra", "Camera"), next.label));
    }
}
