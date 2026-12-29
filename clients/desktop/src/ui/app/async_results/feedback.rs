//! What comes back about a feedback note.
use super::*;

impl RooftopApp {
    /// Opens the feedback dialog with the screenshot taken for it.
    pub(super) fn on_feedback_open_captured(&mut self, session: u64, res: Result<(String, Arc<RenderImage>), String>, cx: &mut Context<Self>) {
        if session != self.feedback_session {
            if let Ok((_, thumb)) = res {
                self.retired_images.push(thumb);
            }
            return;
        }
        self.feedback_opening = false;
        if self.active_modal.is_some() {
            if let Ok((_, thumb)) = res {
                self.retired_images.push(thumb);
            }
            return;
        }
        self.report_feedback_capture(&res);
        self.finish_open_feedback_modal(res, cx);
    }

    /// Tells us why Windows gave no picture. Elsewhere, some desktops are known to give none.
    fn report_feedback_capture(&self, res: &Result<(String, Arc<RenderImage>), String>) {
        if let Err(why) = res
            && cfg!(target_os = "windows")
        {
            self.http.report_error_async("feedback_capture", why.as_str());
        }
    }

    /// Brings the feedback dialog back with the new screenshot.
    pub(super) fn on_feedback_shot_captured(&mut self, session: u64, res: Result<(String, Arc<RenderImage>), String>, cx: &mut Context<Self>) {
        if session != self.feedback_session || !self.feedback_capturing {
            if let Ok((_, thumb)) = res {
                self.retired_images.push(thumb);
            }
            return;
        }
        self.feedback_capturing = false;
        if self.active_modal.is_some() {
            // User opened another modal while feedback was temporarily hidden: never clobber it.
            if let Ok((_, thumb)) = res {
                self.retired_images.push(thumb);
            }
            self.stop_feedback_voice();
            self.restore_voice_room_after_feedback();
            return;
        }
        self.active_modal = Some(ModalKind::Feedback);
        self.pending_focus = Some(self.feedback_input.focus_handle(cx));
        self.report_feedback_capture(&res);
        match res {
            Ok((data_url, thumb)) => {
                self.push_feedback_shot(data_url, thumb, false);
                self.feedback_shot_notice = None;
            }
            Err(_) => {
                let w = Words::new(self.store.lang);
                self.push_toast_card(
                    toast::ToastTone::Warn,
                    "monitor",
                    w.t("Capture d'écran impossible", "Screenshot unavailable"),
                    Some(
                        w.t(
                            "Ajoute une image ou colle-la avec Ctrl+V.",
                            "Add an image file or paste one with Ctrl+V.",
                        )
                        .to_string(),
                    ),
                );
            }
        }
    }

    /// Adds the images picked for feedback, with a toast for those skipped.
    pub(super) fn on_feedback_images_loaded(&mut self, session: u64, loaded: Vec<(String, Arc<RenderImage>)>, failed: usize) {
        if session != self.feedback_session
            || self.active_modal != Some(ModalKind::Feedback)
        {
            for (_, thumb) in loaded {
                self.retired_images.push(thumb);
            }
            return;
        }
        let mut added = 0usize;
        for (data_url, thumb) in loaded {
            if self.push_feedback_shot(data_url, thumb, false) {
                added += 1;
            }
        }
        if added > 0 {
            self.feedback_shot_notice = None;
        }
        if failed > 0 {
            let w = Words::new(self.store.lang);
            self.push_toast_card(
                toast::ToastTone::Warn,
                "image-plus",
                w.t("Image ignorée", "Image skipped"),
                Some(
                    w.t(
                        "Format non pris en charge ou fichier > 25 Mo.",
                        "Unsupported image format or file over 25 MB.",
                    )
                    .to_string(),
                ),
            );
        }
    }

    /// Attaches a picked short video clip (MP4 / WebM / MOV, <= 12 MB) to the open feedback dialog.
    pub(super) fn on_feedback_video_loaded(&mut self, session: u64, res: Result<(String, String, u64), String>) {
        if session != self.feedback_session || self.active_modal != Some(ModalKind::Feedback) {
            return;
        }
        match res {
            Ok((name, data_url, size)) => {
                self.feedback_video = Some((name, data_url, size));
                self.feedback_shot_notice = None;
            }
            Err(err) => {
                let w = Words::new(self.store.lang);
                let msg = if err == "video_too_large" {
                    w.t("Vidéo trop lourde (12 Mo maximum).", "Video too large (12 MB max).")
                } else {
                    w.t(
                        "Format vidéo non pris en charge (MP4, WebM ou MOV uniquement).",
                        "Unsupported video format (MP4, WebM, or MOV only).",
                    )
                };
                self.push_toast_card(
                    toast::ToastTone::Warn,
                    "film",
                    w.t("Vidéo ignorée", "Video skipped"),
                    Some(msg.to_string()),
                );
            }
        }
    }

    pub(super) fn on_feedback_sent(&mut self, leaving: FeedbackLeaving) {
        self.retired_images.extend(leaving.pictures());
        let is_en = self.store.lang == Lang::En;
        self.push_toast_card(
            toast::ToastTone::Success,
            "check",
            if is_en { "Feedback sent" } else { "Avis envoyé" },
            Some(if is_en { "Thank you, we read every one." } else { "Merci, on le lit." }.to_string()),
        );
    }

    /// Puts unsent feedback back in its field, pictures included, and says it failed. Not over another begun since.
    pub(super) fn on_feedback_failed(&mut self, id: String, text: String, leaving: FeedbackLeaving, title: String, subtitle: String, cx: &mut Context<Self>) {
        let begun = !self.feedback_words.view().text.trim().is_empty() || self.feedback_video.is_some() || self.feedback_shots.iter().any(|s| !s.auto);
        if begun {
            self.retired_images.extend(leaving.pictures());
        } else {
            self.retire_feedback_shots();
            self.retired_images.extend(leaving.undrawn);
            self.feedback_shots = leaving.shots;
            self.feedback_video = leaving.video;
            self.feedback_id = id;
            self.feedback_words.set_text(&text);
            self.write_feedback_words(cx);
        }
        self.push_toast_card(toast::ToastTone::Error, "ban", title, Some(subtitle));
    }
}
