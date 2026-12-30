//! Sound and video in messages: voice notes, audio clips, inline videos.
use crate::ui::*;

/// A voice message being recorded: it leaves for the conversation it was started in, or for nobody.
pub struct VoiceNoteUnderWay {
    pub at: At,
    /// That conversation (`voice_note_thread`): another one may be shown at the same place since.
    thread: String,
    pub rec: crate::voice_note::VoiceNoteRecorder,
}

impl RooftopApp {
    pub fn toggle_audio_clip(&mut self, url: String, ext: String, cx: &mut Context<Self>) {
        if let Some(load_gen) = self.sounds.clip_toggle_or_begin_load(&url) {
            self.spawn_audio_clip_load(url, ext, load_gen);
        }
        cx.notify();
    }

    pub fn seek_audio_clip(&mut self, url: String, ext: String, frac: f32, cx: &mut Context<Self>) {
        if !self.sounds.clip_seek_fraction(&url, frac) {
            if let Some(load_gen) = self.sounds.clip_begin_load_at(&url, frac) {
                self.spawn_audio_clip_load(url, ext, load_gen);
            }
        }
        cx.notify();
    }

    pub fn cycle_audio_clip_speed(&mut self, cx: &mut Context<Self>) {
        self.sounds.clip_cycle_playback_rate();
        cx.notify();
    }

    pub fn start_voice_note(&mut self, at: &At, cx: &mut Context<Self>) {
        if self.voice_note_rec.is_some() {
            return;
        }
        let Some(thread) = self.voice_note_thread(at) else { return };
        let shared = self.active_voice_channel.is_some().then(|| self.audio_shared.clone());
        match crate::voice_note::VoiceNoteRecorder::start(shared, &self.store.input_device) {
            Ok(rec) => {
                self.voice_note_rec = Some(VoiceNoteUnderWay { at: at.clone(), thread, rec });
                cx.notify();
            }
            Err(err) => {
                let w = Words::new(self.store.lang);
                self.push_toast(w.t("Impossible d’accéder au microphone", "Unable to access microphone"));
                self.http.report_error_async("voice_note_mic", err);
                cx.notify();
            }
        }
    }

    pub fn cancel_voice_note(&mut self, cx: &mut Context<Self>) {
        if let Some(note) = self.voice_note_rec.take() {
            note.rec.cancel();
            cx.notify();
        }
    }

    /// The conversation written to there, its server included, when one may write.
    fn voice_note_thread(&self, at: &At) -> Option<String> {
        self.thread_key_at(at)?;
        let (is_dm, target) = self.target_at(at)?;
        Some(self.chat_conv_key(is_dm, &target))
    }

    /// Its conversation is left: the voice message is canceled, and says so.
    pub(in crate::ui) fn leave_voice_note(&mut self, cx: &mut Context<Self>) {
        if self.voice_note_rec.is_some() {
            self.cancel_voice_note(cx);
            let w = Words::new(self.store.lang);
            self.push_toast(w.t("Message vocal annulé", "Voice message canceled"));
        }
    }

    /// Another conversation is where the voice message was started: it is canceled.
    pub(in crate::ui) fn leave_voice_note_if_moved(&mut self, cx: &mut Context<Self>) {
        let moved = self.voice_note_rec.as_ref().is_some_and(|note| self.voice_note_thread(&note.at).as_ref() != Some(&note.thread));
        if moved {
            self.leave_voice_note(cx);
        }
    }

    /// The voice message recorded leaves for the conversation it was started in.
    pub fn send_voice_note(&mut self, cx: &mut Context<Self>) {
        self.leave_voice_note_if_moved(cx);
        let Some(VoiceNoteUnderWay { at, rec, .. }) = self.voice_note_rec.take() else { return };
        let Some(wav) = rec.finish_wav() else {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t("Message vocal trop court", "Voice message too short"));
            cx.notify();
            return;
        };
        let id = self.alloc_staged_ids(1);
        self.stage_file(&at, StagedAttachment {
            id,
            name: crate::voice_note::voice_note_filename(),
            mime: "audio/wav",
            size: wav.len() as u64,
            bytes: Arc::new(wav),
            disk_path: None,
            is_image: false,
            is_video: false,
            thumb: None,
            width: 0,
            height: 0,
            duration_sec: None,
            spoiler: false,
            alt: None,
            hd: false,
            orig_bytes: None,
            orig_name: None,
            orig_mime: None,
            orig_size: 0,
        });
        self.send_chat(&at, cx);
    }

    pub fn uses_webview_inline_video(&self) -> bool {
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        {
            !self.video_embed_failed
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        {
            false
        }
    }

    pub fn uses_webview_for_video(&self, url: &str) -> bool {
        self.uses_webview_inline_video() && !self.video_embed_failed_urls.contains(url)
    }

    pub fn can_play_video_inline(&self) -> bool {
        self.uses_webview_inline_video() || crate::inline_video::ffmpeg_available()
    }

    pub fn card_fits_inline_video(&self, bounds: Option<gpui::Bounds<gpui::Pixels>>) -> bool {
        if self.pins_panel_open() || self.msg_search_open || !self.chat_list_can_fit_video() {
            return false;
        }
        let (Some(b), Some(cb)) = (bounds, self.chat_list_rect.get()) else {
            return true;
        };
        let top = (f32::from(b.origin.y) + 28.0).max(f32::from(cb.origin.y));
        let bot = f32::from(b.origin.y + b.size.height).min(f32::from(cb.origin.y + cb.size.height));
        f32::from(b.size.width) >= 200.0 && (bot - top) >= 120.0
    }

    pub fn chat_list_can_fit_video(&self) -> bool {
        self.chat_list_rect.get().is_none_or(|cb| {
            f32::from(cb.size.width) >= 298.0 && f32::from(cb.size.height) >= 160.0
        })
    }

    pub fn close_inline_video_embed(&mut self, cx: &mut Context<Self>) {
        self.inline_video_embed_url = None;
        self.inline_video_embed_view = None;
        self.inline_video_embed_from_modal = false;
        self.inline_video_embed_rect.set(None);
        cx.notify();
    }

    /// Resolve a server-generated video poster file ID to a local server URL.
    /// Strictly validates a 32-hex server ID so untrusted payloads can never inject external URLs.
    pub fn video_poster_url(&self, is_dm: bool, poster_id: Option<&str>) -> Option<String> {
        let id = poster_id?.trim();
        if !rooftop_core::media_url::is_valid_poster_id(id) {
            return None;
        }
        Some(self.attachment_file_url(is_dm, id))
    }

    /// Return the cached pure-Rust decoded poster image for a video URL, if the server provided one.
    pub fn video_poster_image_for_url(&self, target_url: &str) -> Option<Arc<gpui::RenderImage>> {
        let find_poster = |is_dm: bool, files: Option<&Vec<FileRef>>| -> Option<String> {
            for f in files? {
                if self.attachment_file_url(is_dm, &f.id) == target_url {
                    return self.video_poster_url(is_dm, f.poster.as_deref());
                }
            }
            None
        };
        let poster_url = self
            .messages
            .values()
            .flat_map(|msgs| msgs.iter().rev())
            .find_map(|m| find_poster(false, m.files.as_ref()))
            .or_else(|| {
                self.dm_notes
                    .values()
                    .flat_map(|notes| notes.iter().rev())
                    .find_map(|n| find_poster(true, n.files.as_ref()))
            })?;
        self.images.get_remote(&poster_url)
    }

    /// Opens a video in the viewer, with the pictures and videos of the message it is in.
    pub fn open_video(&mut self, url: String, cx: &mut Context<Self>) {
        if !self.open_message_file(&url, cx) {
            self.open_viewer([ViewFile::at(ViewKind::Video, url, None)].into(), 0, cx);
        }
    }

    /// Opens in the viewer the file of a loaded message whose address is `url`. `false`: there is none, or it is not read there.
    pub(in crate::ui) fn open_message_file(&mut self, url: &str, cx: &mut Context<Self>) -> bool {
        let of = |is_dm: bool, id: u64, files: Option<&Vec<FileRef>>| {
            let files = files?;
            let f = files.iter().find(|f| self.attachment_file_url(is_dm, &f.id) == url)?;
            Some((is_dm, id, files.clone(), f.id.clone()))
        };
        let found = (self.messages.values().flat_map(|all| all.iter().rev()))
            .find_map(|m| of(false, m.id, m.files.as_ref()))
            .or_else(|| self.dm_notes.values().flat_map(|all| all.iter().rev()).find_map(|n| of(true, n.id, n.files.as_ref())));
        found.is_some_and(|(is_dm, id, files, file_id)| self.open_attachment(is_dm, id, &files, &file_id, cx))
    }

    /// Toggle fullscreen playback when the user clicks the native `<video controls>` fullscreen button
    /// or double-clicks inside an embedded inline WebView video.
    pub fn toggle_inline_video_fullscreen(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(url) = self.inline_video_embed_url.clone() else {
            return;
        };
        if self.viewed_video() == Some(url.as_str()) {
            self.toggle_video_viewer_os_fullscreen(window, cx);
        } else {
            self.open_video(url, cx);
            if !window.is_fullscreen() {
                window.toggle_fullscreen();
                self.video_viewer_os_fullscreen = true;
            }
        }
    }

    /// Toggle OS window fullscreen while keeping the viewer open.
    pub fn toggle_video_viewer_os_fullscreen(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.viewing_kind() != Some(ViewKind::Video) {
            return;
        }
        // The window may have left it by itself (the system's own button): it follows, it does not decide.
        let going_fs = !self.video_viewer_os_fullscreen;
        if window.is_fullscreen() != going_fs {
            window.toggle_fullscreen();
        }
        self.video_viewer_os_fullscreen = going_fs;
        cx.notify();
    }

    pub fn mark_video_media_failed(&mut self) {
        let failed_url = self.inline_video_embed_url.take();
        self.inline_video_embed_view = None;
        self.inline_video_embed_from_modal = false;
        self.inline_video_embed_rect.set(None);
        let viewed = failed_url.is_some() && self.viewed_video() == failed_url.as_deref();
        if let Some(url) = failed_url {
            if self.video_embed_failed_urls.len() >= 64 {
                self.video_embed_failed_urls.clear();
            }
            self.video_embed_failed_urls.insert(url.clone());
            if viewed {
                // The other player tries; when there is none, the viewer says so.
                self.viewer_play();
                return;
            }
            let tx = self.async_tx.clone();
            if !self.inline_video.toggle(url.clone(), move || {
                let _ = tx.send(AsyncResult::RemoteImageReady { remeasure_chat: false });
            }) {
                crate::os_shell::open_external(&url);
            }
        }
    }

    pub fn mark_video_embed_failed(&mut self) {
        self.video_embed_failed = true;
        self.http
            .report_error_async("video_webview", "embedded inline video webview failed");
        self.mark_video_media_failed();
    }

    #[cfg_attr(not(any(target_os = "windows", target_os = "macos", test)), allow(dead_code))]
    fn has_open_popover(&self) -> bool {
        self.open_menu.is_some() || self.inbox_open || self.incoming_ring.is_some()
    }

    /// Whether a popover is open and covers part of `stage`, as last drawn.
    #[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
    pub(in crate::ui) fn popover_lies_over(&self, stage: gpui::Bounds<gpui::Pixels>) -> bool {
        self.has_open_popover() && !self.webview_cutouts_for_stage(stage).is_empty()
    }

    pub fn desired_video_webview(&self) -> Option<crate::watch::WatchWebViewDesired> {
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        {
            let url = self.inline_video_embed_url.as_deref()?;
            if self.video_embed_failed || !crate::inline_video::is_safe_video_url(url) {
                return None;
            }
            let in_modal = self.viewed_video() == Some(url);
            let bounds = self.inline_video_embed_rect.get();
            #[cfg(target_os = "windows")]
            let mut scroll_clip_cutouts: Vec<crate::watch::WebViewCutout> = Vec::new();
            let (x, y, w, h, slot_ok) = if let Some(b) = bounds {
                let bx = f32::from(b.origin.x) as f64;
                let by = f32::from(b.origin.y) as f64;
                let bw = f32::from(b.size.width) as f64;
                let bh = f32::from(b.size.height) as f64;
                if in_modal {
                    (bx, by, bw, bh, bw >= 198.0 && bh >= 120.0)
                } else if let Some(cb) = self.chat_list_rect.get() {
                    let cy = f32::from(cb.origin.y) as f64;
                    let ch = f32::from(cb.size.height) as f64;
                    #[cfg(target_os = "windows")]
                    {
                        let cx_left = f32::from(cb.origin.x) as f64;
                        let cw = f32::from(cb.size.width) as f64;
                        let vis_top = by.max(cy);
                        let vis_bot = (by + bh).min(cy + ch);
                        let vis_h = vis_bot - vis_top;
                        // Keep the WebView2 bounds at the full unshrunk video size while scrolling
                        // and clip any overflow outside `chat_list_rect` via `SetWindowRgn` cutouts
                        // so `<video>` never shrinks as the chat scrolls past the header/composer.
                        scroll_clip_cutouts = compute_inline_video_clip_cutouts(
                            (bx, by, bw, bh),
                            (cx_left, cy, cw, ch),
                        );
                        (bx, by, bw, bh, bw >= 198.0 && bh >= 120.0 && vis_h >= 40.0)
                    }
                    #[cfg(not(target_os = "windows"))]
                    {
                        // Keep WKWebView unshrunk too: hide cleanly when scrolling past the viewport
                        // boundary instead of shrinking the video box.
                        let unclipped = by >= cy - 2.0 && (by + bh) <= (cy + ch + 2.0);
                        (bx, by, bw, bh, bw >= 198.0 && bh >= 120.0 && unclipped)
                    }
                } else {
                    (bx, by, bw, bh, false)
                }
            } else {
                (0.0, 0.0, 200.0, 120.0, false)
            };
            // Hide inline video under any context menu or floating popover so right-click Edit / Reply / Reactions
            // on messages near the video never get intercepted by the WebView. On Windows, only when it lies over the
            // video: elsewhere the video keeps playing, and a click on it closes the popover (`dismiss_on_click`).
            #[cfg(target_os = "windows")]
            let popover_hides_video = bounds.is_some_and(|stage| self.popover_lies_over(stage));
            #[cfg(not(target_os = "windows"))]
            let popover_hides_video = self.has_open_popover();
            let overlay_covering = !slot_ok
                || self.has_blocking_webview_overlay(in_modal)
                || popover_hides_video
                || (!in_modal
                    && (self.pins_panel_open()
                        || self.msg_search_open));
            #[cfg(target_os = "windows")]
            let cutouts = if overlay_covering {
                Vec::new()
            } else {
                let stage = gpui::Bounds::new(
                    gpui::point(gpui::px(x as f32), gpui::px(y as f32)),
                    gpui::size(gpui::px(w.max(200.0) as f32), gpui::px(h.max(120.0) as f32)),
                );
                let mut all = self.webview_cutouts_for_stage(stage);
                all.extend(scroll_clip_cutouts);
                all
            };
            Some(crate::watch::WatchWebViewDesired {
                url: url.to_string(),
                html: Some(crate::inline_video::inline_video_html(url)),
                ephemeral: true,
                bounds: (x, y, w.max(200.0), h.max(120.0)),
                visible: !overlay_covering,
                #[cfg(target_os = "windows")]
                cutouts,
                #[cfg(target_os = "windows")]
                dismiss_on_click: !overlay_covering && self.has_dismissible_webview_popover(),
            })
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        {
            None
        }
    }

    pub fn toggle_inline_video(&mut self, url: String, cx: &mut Context<Self>) {
        if !crate::inline_video::is_safe_video_url(&url) {
            return;
        }
        if self.uses_webview_for_video(&url) {
            if self.inline_video_embed_url.as_deref() == Some(url.as_str()) {
                self.close_inline_video_embed(cx);
            } else if !self.card_fits_inline_video(None) {
                self.open_video(url, cx);
            } else {
                self.inline_video.stop();
                self.inline_video_embed_url = Some(url);
                self.inline_video_embed_view = Some(self.active_view.clone());
                self.inline_video_embed_from_modal = false;
                self.inline_video_embed_rect.set(None);
                cx.notify();
            }
            return;
        }
        if self.inline_video_embed_url.take().is_some() {
            self.inline_video_embed_view = None;
            self.inline_video_embed_rect.set(None);
        }
        let tx = self.async_tx.clone();
        let started = self.inline_video.toggle(url.clone(), move || {
            let _ = tx.send(AsyncResult::RemoteImageReady { remeasure_chat: false });
        });
        if !started {
            crate::os_shell::open_external(&url);
        }
        cx.notify();
    }

    pub fn seek_inline_video(&mut self, url: String, frac: f32, cx: &mut Context<Self>) {
        let tx = self.async_tx.clone();
        self.inline_video.seek(url, frac, move || {
            let _ = tx.send(AsyncResult::RemoteImageReady { remeasure_chat: false });
        });
        cx.notify();
    }

    pub fn toggle_inline_video_mute(&mut self, cx: &mut Context<Self>) {
        self.inline_video.toggle_mute();
        cx.notify();
    }

    pub fn toggle_staged_audio_clip(
        &mut self,
        item_id: u64,
        bytes: Arc<Vec<u8>>,
        ext: String,
        cx: &mut Context<Self>,
    ) {
        let key = format!("staged:{item_id}");
        if let Some(load_gen) = self.sounds.clip_toggle_or_begin_load(&key) {
            let tx = self.async_tx.clone();
            let key_done = key.clone();
            tokio::task::spawn_blocking(move || {
                let res = crate::sounds::decode_clip_audio(&bytes, &ext)
                    .ok_or_else(|| "Format audio non supporté".to_string());
                let _ = tx.send(AsyncResult::AudioClipLoaded {
                    url: key_done,
                    load_gen,
                    result: res,
                });
            });
        }
        cx.notify();
    }

    pub(in crate::ui) fn spawn_audio_clip_load(&self, url: String, ext: String, load_gen: u64) {
        let tx = self.async_tx.clone();
        let sounds = self.sounds.clone();
        if let Some(local_path) = url.strip_prefix("local-clip:") {
            let allowed = self.store.clips.iter().any(|c| c.path == local_path);
            if !allowed {
                let _ = tx.send(AsyncResult::AudioClipLoaded {
                    url,
                    load_gen,
                    result: Err("Fichier audio introuvable".to_string()),
                });
                return;
            }
            let path_owned = local_path.to_string();
            let url_done = url.clone();
            tokio::task::spawn_blocking(move || {
                let res = std::fs::read(&path_owned)
                    .map_err(|_| "Fichier audio introuvable".to_string())
                    .and_then(|bytes| {
                        crate::sounds::decode_clip_audio_bounded(
                            &bytes,
                            &ext,
                            crate::sounds::LOCAL_REC_MAX_DECODED_SAMPLES,
                        )
                        .ok_or_else(|| "Format audio non supporté".to_string())
                    });
                let _ = tx.send(AsyncResult::AudioClipLoaded {
                    url: url_done,
                    load_gen,
                    result: res,
                });
            });
            return;
        }
        if let Some(cached) = sounds.clip_cached_raw(&url) {
            let url_done = url.clone();
            tokio::task::spawn_blocking(move || {
                let res = crate::sounds::decode_clip_audio(&cached, &ext)
                    .ok_or_else(|| "Format audio non supporté".to_string());
                let _ = tx.send(AsyncResult::AudioClipLoaded {
                    url: url_done,
                    load_gen,
                    result: res,
                });
            });
            return;
        }
        let client = self.http.client.clone();
        tokio::spawn(async move {
            let fetch_res: Result<Vec<u8>, String> = async {
                let mut resp = client
                    .get(&url)
                    .send()
                    .await
                    .map_err(|_| "Téléchargement impossible".to_string())?;
                if !resp.status().is_success() {
                    return Err(format!("HTTP {}", resp.status().as_u16()));
                }
                if let Some(cl) = resp.content_length() {
                    if cl as usize > crate::sounds::CLIP_MAX_DOWNLOAD_BYTES {
                        return Err("Fichier audio trop lourd".to_string());
                    }
                }
                let mut buf = Vec::with_capacity(
                    resp.content_length()
                        .map(|l| (l as usize).min(crate::sounds::CLIP_MAX_DOWNLOAD_BYTES))
                        .unwrap_or(32_768),
                );
                while let Some(chunk) = resp
                    .chunk()
                    .await
                    .map_err(|_| "Téléchargement interrompu".to_string())?
                {
                    if buf.len() + chunk.len() > crate::sounds::CLIP_MAX_DOWNLOAD_BYTES {
                        return Err("Fichier audio trop lourd".to_string());
                    }
                    buf.extend_from_slice(&chunk);
                }
                Ok(buf)
            }
            .await;

            let result = match fetch_res {
                Ok(raw) => {
                    let raw = Arc::new(raw);
                    sounds.clip_put_raw(url.clone(), raw.clone());
                    let ext_c = ext.clone();
                    tokio::task::spawn_blocking(move || {
                        crate::sounds::decode_clip_audio(&raw, &ext_c)
                            .ok_or_else(|| "Format audio non supporté".to_string())
                    })
                    .await
                    .unwrap_or_else(|_| Err("Décodage impossible".to_string()))
                }
                Err(e) => Err(e),
            };
            let _ = tx.send(AsyncResult::AudioClipLoaded {
                url,
                load_gen,
                result,
            });
        });
    }
}

/// Computes stage-local clipping rectangles for an inline chat video whose unshrunk box `(bx, by, bw, bh)`
/// partially overflows the chat viewport `(cx, cy, cw, ch)` while scrolling, so `SetWindowRgn` clips the
/// overflow cleanly without resizing or shrinking the `<video>` element.
#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
pub(crate) fn compute_inline_video_clip_cutouts(
    video: (f64, f64, f64, f64),
    viewport: (f64, f64, f64, f64),
) -> Vec<crate::watch::WebViewCutout> {
    let (bx, by, bw, bh) = video;
    let (vx, vy, vw, vh) = viewport;
    let mut out = Vec::new();
    if bw <= 0.0 || bh <= 0.0 || vw <= 0.0 || vh <= 0.0 {
        return out;
    }
    if by < vy {
        let clip_h = (vy - by).min(bh);
        if clip_h > 0.0 {
            out.push(crate::watch::WebViewCutout { x: 0.0, y: 0.0, w: bw, h: clip_h, radius: 0.0 });
        }
    }
    if by + bh > vy + vh {
        let y_start = (vy + vh - by).max(0.0);
        let clip_h = (bh - y_start).max(0.0);
        if clip_h > 0.0 {
            out.push(crate::watch::WebViewCutout { x: 0.0, y: y_start, w: bw, h: clip_h, radius: 0.0 });
        }
    }
    if bx < vx {
        let clip_w = (vx - bx).min(bw);
        if clip_w > 0.0 {
            out.push(crate::watch::WebViewCutout { x: 0.0, y: 0.0, w: clip_w, h: bh, radius: 0.0 });
        }
    }
    if bx + bw > vx + vw {
        let x_start = (vx + vw - bx).max(0.0);
        let clip_w = (bw - x_start).max(0.0);
        if clip_w > 0.0 {
            out.push(crate::watch::WebViewCutout { x: x_start, y: 0.0, w: clip_w, h: bh, radius: 0.0 });
        }
    }
    out
}

#[cfg(test)]
mod inline_video_clip_tests {
    use super::*;

    #[test]
    fn inline_video_scroll_overflow_clips_via_cutouts_without_shrinking_video_box() {
        let viewport = (300.0, 100.0, 800.0, 500.0);
        assert!(compute_inline_video_clip_cutouts((320.0, 150.0, 480.0, 270.0), viewport).is_empty());

        // Scrolled 80px above top of chat viewport: clips top 80px cleanly while keeping 480x270 box.
        let top_clips = compute_inline_video_clip_cutouts((320.0, 20.0, 480.0, 270.0), viewport);
        assert_eq!(top_clips.len(), 1);
        assert_eq!(top_clips[0].y, 0.0);
        assert_eq!(top_clips[0].h, 80.0);
        assert_eq!(top_clips[0].w, 480.0);

        // Scrolled 70px below bottom of chat viewport (y=400..670 vs viewport y=100..600).
        let bot_clips = compute_inline_video_clip_cutouts((320.0, 400.0, 480.0, 270.0), viewport);
        assert_eq!(bot_clips.len(), 1);
        assert_eq!(bot_clips[0].y, 200.0);
        assert_eq!(bot_clips[0].h, 70.0);
    }
}
