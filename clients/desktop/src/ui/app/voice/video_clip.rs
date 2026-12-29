//! Video clips V1: zero-transcode encoded-bitstream capture, local trim/preview, and direct save or chat attachment send.
//!
//! Privacy & resource invariants:
//! - Disabled by default (`store.video_clips_enabled == false`).
//! - Never buffers inside E2EE calls unless explicitly enabled (`store.video_clips_in_e2ee == true`).
//! - Respects per-peer `noClips` opt-out for both voice and screen video.
//! - Sending to chat reuses `queue_say_with_files`, inheriting full E2EE (OpenMLS + AES-256-GCM + direct-to-R2)
//!   in encrypted rooms/DMs and standard ClamAV + signed media delivery in public channels.

use gpui::RenderImage;

use super::super::super::*;
use crate::{
    outbox::OutFile,
    store::SavedClip,
    video::{CutClip, CutError, DEFAULT_CLIP_MS, HAS_PICTURE, Held, MAX_CLIP_BYTES, OWN, SHORTEST_MS},
};

/// Filmstrip thumbnails displayed side-by-side above the trim sliders.
pub const CLIP_STRIP: usize = 10;

/// Soundbox playback key isolated to modal preview replay.
const CLIP_AGAIN: &str = "clip-again";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClipStep {
    Cutting,
    Exporting,
    Failed(String),
}

/// Destination resolved when sending a video clip directly into chat.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClipChatTarget {
    pub is_dm: bool,
    pub target_id: String,
    pub label: String,
    pub encrypted: bool,
}

/// What a drag across the filmstrip holds: a bound, or the entire selected span.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Grab {
    From,
    To,
    Whole(u64),
}

/// Active trim session displayed inside `ModalKind::VideoClip`.
pub struct ClipCut {
    pub held: Arc<Held>,
    pub who: String,
    /// Decoded preview frames (`(relative_ms, image)`).
    pub frames: Vec<(u64, Arc<RenderImage>)>,
    pub from_ms: u64,
    pub to_ms: u64,
    /// True when the user last moved the end bound (preview shows `to_ms`).
    pub shows_end: bool,
    /// Active local replay timestamp.
    pub playing: Option<Instant>,
    /// Short local path if the current selection was already saved to disk.
    pub saved: Option<String>,
    /// Title used when saved to disk (changing it renames on next save).
    pub saved_as: String,
    /// Inline confirmation/error line inside the modal.
    pub note: Option<String>,
    /// Library entry id for the current cut, if already saved.
    entry: Option<String>,
    grab: Option<Grab>,
    pub step: ClipStep,
    pub nonce: u64,
}

impl ClipCut {
    pub fn max_clip_ms(&self) -> u64 {
        self.held.longest_ms().max(SHORTEST_MS)
    }

    pub fn estimated_bytes(&self) -> usize {
        self.held.estimate_bytes(self.from_ms, self.to_ms)
    }

    fn moved(&mut self) {
        self.saved = None;
        self.note = None;
        self.entry = None;
        if matches!(self.step, ClipStep::Failed(_)) {
            self.step = ClipStep::Cutting;
        }
    }

    /// Drag inside the filmstrip: near a bound moves that bound, between bounds slides the window.
    pub fn drag_to(&mut self, ms: u64) {
        let near = self.held.length_ms() / 30;
        let grab = *self.grab.get_or_insert_with(|| {
            let (from, to) = (ms.abs_diff(self.from_ms), ms.abs_diff(self.to_ms));
            if from.min(to) > near && (self.from_ms..self.to_ms).contains(&ms) {
                Grab::Whole(ms - self.from_ms)
            } else if from <= to {
                Grab::From
            } else {
                Grab::To
            }
        });
        match grab {
            Grab::From => self.set_from(ms),
            Grab::To => self.set_to(ms),
            Grab::Whole(before) => {
                let span = self.to_ms - self.from_ms;
                let max_from = self.held.length_ms().saturating_sub(span);
                let from = self.held.start_before(ms.saturating_sub(before).min(max_from));
                if from != self.from_ms {
                    (self.from_ms, self.to_ms) = (from, (from + span).min(self.held.length_ms()));
                    self.shows_end = false;
                    self.moved();
                }
            }
        }
    }

    /// Moves the start bound while enforcing `[SHORTEST_MS..=max_clip_ms()]`.
    pub fn set_from(&mut self, ms: u64) {
        let len = self.held.length_ms();
        let max_len = self.max_clip_ms();
        self.from_ms = self.held.start_before(ms.min(len.saturating_sub(SHORTEST_MS)));
        self.to_ms = self
            .to_ms
            .clamp(self.from_ms + SHORTEST_MS, (self.from_ms + max_len).min(len));
        self.shows_end = false;
        self.moved();
    }

    pub fn seen_at(&self) -> Option<u64> {
        self.playing
            .map(|since| self.from_ms + since.elapsed().as_millis() as u64)
    }

    /// Moves the end bound while enforcing `[SHORTEST_MS..=max_clip_ms()]`.
    pub fn set_to(&mut self, ms: u64) {
        let len = self.held.length_ms();
        let max_len = self.max_clip_ms();
        self.to_ms = ms.max(self.from_ms + SHORTEST_MS).min(len);
        let least = self.held.start_after(self.to_ms.saturating_sub(max_len));
        self.from_ms = self
            .held
            .start_before(self.from_ms.min(self.to_ms - SHORTEST_MS))
            .max(least);
        self.shows_end = true;
        self.moved();
    }

    pub fn frame_at(&self, ms: u64) -> Option<Arc<RenderImage>> {
        let after = self.frames.partition_point(|(at, _)| *at <= ms);
        self.frames
            .get(after.saturating_sub(1))
            .map(|(_, f)| f.clone())
    }
}

/// Pure gating helper: determines whether the local video ring buffer may run.
pub(crate) fn should_buffer_video_clips(
    enabled: bool,
    in_voice: bool,
    call_is_e2ee: bool,
    allow_in_e2ee: bool,
) -> bool {
    enabled && in_voice && (!call_is_e2ee || allow_in_e2ee)
}

/// Cross-platform safe filename stem derived from the clip title.
fn file_name(called: &str) -> String {
    let clean: String = called
        .chars()
        .map(|c| if c.is_alphanumeric() || " -_'!".contains(c) { c } else { ' ' })
        .take(60)
        .collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        "Clip".into()
    } else if clean
        .to_ascii_lowercase()
        .strip_prefix("clip")
        .is_some_and(|rest| rest.is_empty() || rest.starts_with([' ', '-', '_']))
    {
        clean
    } else {
        format!("Clip - {clean}")
    }
}

/// Displays the last three path components so filenames stay visible inside narrow modals.
fn short_path(path: &std::path::Path) -> String {
    let parts: Vec<_> = path
        .components()
        .rev()
        .take(3)
        .map(|p| p.as_os_str().to_string_lossy())
        .collect();
    parts.into_iter().rev().collect::<Vec<_>>().join("/")
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

impl RooftopApp {
    /// True when the active voice call uses (or defaults to) end-to-end encryption.
    pub fn is_active_voice_e2ee(&self) -> bool {
        if self.active_voice_channel.is_none() {
            return false;
        }
        let unavailable = self.voice_e2ee.warning_reason
            == Some(rooftop_core::mls::VoiceE2eeWarning::E2eeUnavailable);
        if self.voice_e2ee.status != rooftop_core::mls::VoiceE2eeStatus::Off && !unavailable {
            return true;
        }
        if self.active_voice_is_home && !unavailable {
            return true;
        }
        self.active_voice_channel
            .as_deref()
            .is_some_and(|ch| self.is_channel_encrypted(ch))
    }

    /// True when the encoded video clip ring is actively buffering frames in RAM.
    pub fn video_clips_active(&self) -> bool {
        should_buffer_video_clips(
            self.store.video_clips_enabled,
            self.active_voice_channel.is_some(),
            self.is_active_voice_e2ee(),
            self.store.video_clips_in_e2ee,
        )
    }

    /// Reconciles the C++ WebRTC frame tap and audio clip ring with user settings & E2EE state.
    pub fn sync_video_clip_state(&self) {
        let active = self.video_clips_active();
        self.video_stats.clips.set_on(active);
        let tier = self.video_stats.clips.tier();
        self.recorder
            .set_video_clip_config(active, tier.kept_ms / 1_000);
    }

    pub fn set_video_clips_enabled(&mut self, enabled: bool) {
        self.store.video_clips_enabled = enabled;
        self.store.save();
        self.sync_video_clip_state();
    }

    pub fn set_video_clips_in_e2ee(&mut self, allow: bool) {
        self.store.video_clips_in_e2ee = allow;
        self.store.save();
        self.sync_video_clip_state();
    }

    /// Resolves the active writable chat room or DM where a clip can be sent as an attachment.
    pub fn clip_chat_target(&self) -> Option<ClipChatTarget> {
        let dm_label = |with: &str| -> String {
            if let Some(g) = self.dm_groups.iter().find(|g| g.id == with) {
                return g.display_name(self.home_me.as_deref().unwrap_or(""));
            }
            self.friends
                .iter()
                .find(|f| f.id == with)
                .map(|f| f.name.clone())
                .unwrap_or_else(|| with.to_string())
        };
        let room_target = |room_id: &str| -> Option<ClipChatTarget> {
            let text_ch = self.text_channel_for_room(room_id)?;
            let name = self
                .channels
                .iter()
                .find(|c| c.id == text_ch)
                .map(|c| format!("#{}", c.name))
                .unwrap_or_else(|| format!("#{text_ch}"));
            Some(ClipChatTarget {
                is_dm: false,
                target_id: text_ch.clone(),
                label: name,
                encrypted: self.is_channel_encrypted(&text_ch),
            })
        };

        let default_server_text = || -> Option<ClipChatTarget> {
            let last_text = self
                .last_room
                .as_deref()
                .and_then(|id| self.text_channel_for_room(id));
            let first_text = self
                .channels
                .iter()
                .find(|c| c.kind == "text")
                .map(|c| c.id.clone());
            room_target(&last_text.or(first_text)?)
        };

        match &self.active_view {
            ActiveView::Dm { with } if self.home_me.is_some() => Some(ClipChatTarget {
                is_dm: true,
                target_id: with.clone(),
                label: dm_label(with),
                encrypted: self.is_dm_e2ee_enabled(with),
            }),
            ActiveView::Room { channel_id, .. } => {
                if let Some(target) = room_target(channel_id) {
                    Some(target)
                } else if !self.in_parked_voice_event {
                    // Viewing a standalone voice room: offer the server's active/first text channel, named explicitly on the button.
                    default_server_text()
                } else {
                    None
                }
            }
            _ => {
                let vch = self.active_voice_channel.as_deref()?;
                if self.active_voice_is_home && self.home_me.is_some() {
                    Some(ClipChatTarget {
                        is_dm: true,
                        target_id: vch.to_string(),
                        label: dm_label(vch),
                        encrypted: self.is_dm_e2ee_enabled(vch),
                    })
                } else if !self.in_parked_voice_event {
                    room_target(vch).or_else(default_server_text)
                } else {
                    None
                }
            }
        }
    }

    /// Scissors button on a watched stream or on one's own screen share.
    pub fn clip_stream(&mut self, peer: &str, cx: &mut Context<Self>) {
        if !HAS_PICTURE {
            return self.save_instant_clip();
        }
        let w = Words::new(self.store.lang);
        let own = peer == OWN || self.me.as_deref() == Some(peer);
        let peer_key = if own { OWN } else { peer };

        if !self.store.video_clips_enabled {
            self.push_toast(w.t(
                "Les clips vidéo sont désactivés par défaut. Active-les dans Paramètres › Audio & Vidéo.",
                "Video clips are off by default. Enable them in Settings › Audio & Video.",
            ));
            return;
        }
        if self.is_active_voice_e2ee() && !self.store.video_clips_in_e2ee {
            self.push_toast(w.t(
                "Clips vidéo désactivés dans les appels chiffrés (E2EE). Autorise-les dans Paramètres › Audio & Vidéo.",
                "Video clips are off in encrypted (E2EE) calls. Allow them in Settings › Audio & Video.",
            ));
            return;
        }
        if !own
            && (self.recorder.is_peer_excluded_from_clips(peer_key)
                || self.video_stats.clips.is_excluded(peer_key))
        {
            self.push_toast(w.t(
                "Cette personne ne veut pas être dans les clips.",
                "This person does not want to be in clips.",
            ));
            return;
        }

        let held = self
            .video_stats
            .clips
            .hold(peer_key, self.recorder.snapshot_kept());
        match held.filter(|h| h.length_ms() >= SHORTEST_MS) {
            Some(held) => {
                let who = if own {
                    self.display_name()
                } else {
                    self.voice_members()
                        .get(peer_key)
                        .or_else(|| self.members.get(peer_key))
                        .map(|m| m.name.clone())
                        .unwrap_or_default()
                };
                self.open_clip_cut(held, who, cx);
            }
            None => self.push_toast(w.t(
                "Encore quelques secondes de stream, et tu pourras faire un clip.",
                "A few more seconds of stream and you can make a clip.",
            )),
        }
    }

    /// Shortcut or Tools menu: clips own share if active & buffered, otherwise falls back to audio clip.
    pub fn clip_now(&mut self, cx: &mut Context<Self>) {
        let can_video = self.sharing_screen && self.video_clips_active();
        let held = can_video
            .then(|| self.video_stats.clips.hold(OWN, self.recorder.snapshot_kept()))
            .flatten();
        let Some(held) = held.filter(|h| h.length_ms() >= SHORTEST_MS) else {
            return self.save_instant_clip();
        };
        if self
            .clip_cut
            .as_ref()
            .is_some_and(|c| c.saved.is_none() && !matches!(c.step, ClipStep::Exporting))
        {
            self.save_clip_cut(cx);
        }
        let who = self.display_name();
        self.open_clip_cut(held, who, cx);
    }

    pub fn open_clip_cut(&mut self, held: Held, who: String, cx: &mut Context<Self>) {
        let held = Arc::new(held);
        let nonce = self.clip_nonce.wrapping_add(1);
        self.clip_nonce = nonce;
        let to_ms = held.length_ms();
        let default_span = DEFAULT_CLIP_MS.min(held.longest_ms());
        let from_ms = held.start_before(to_ms.saturating_sub(default_span));
        let from_ms = from_ms.min(to_ms.saturating_sub(SHORTEST_MS));
        self.clip_title_input.update(cx, |s, cx| {
            s.emplace("", cx);
            s.move_to(0, cx);
        });
        self.leave_clip_cut();
        self.clip_cut = Some(ClipCut {
            held: held.clone(),
            who,
            frames: Vec::new(),
            from_ms,
            to_ms,
            shows_end: false,
            playing: None,
            saved: None,
            saved_as: String::new(),
            note: None,
            entry: None,
            grab: None,
            step: ClipStep::Cutting,
            nonce,
        });
        self.active_modal = Some(ModalKind::VideoClip);
        let tx = self.async_tx.clone();
        self.rt_handle.spawn_blocking(move || {
            let pictures: Vec<_> = held.pictures().collect();
            if pictures.is_empty() {
                return;
            }
            let length = held.length_ms();
            let opens: Vec<usize> = (0..CLIP_STRIP as u64)
                .map(|i| length * (2 * i + 1) / (2 * CLIP_STRIP as u64))
                .chain([from_ms, length])
                .map(|ms| pictures.partition_point(|(at, _)| *at <= ms).saturating_sub(1))
                .collect();
            let mut frames: Vec<(u64, Arc<RenderImage>)> = Vec::new();
            for first in [true, false] {
                frames.extend(
                    pictures
                        .iter()
                        .enumerate()
                        .filter(|(n, _)| opens.contains(n) == first)
                        .filter_map(|(_, (at, jpeg))| {
                            Some((*at, crate::assets::decode_bytes_to_render_image(jpeg)?))
                        }),
                );
                frames.sort_by_key(|(at, _)| *at);
                let _ = tx.send(AsyncResult::ClipFrames {
                    nonce,
                    frames: frames.clone(),
                });
            }
        });
        cx.notify();
    }

    /// Closes preview audio and frees decoded thumbnail textures from the GPU.
    pub fn leave_clip_cut(&mut self) {
        self.stop_clip_again();
        if let Some(cut) = self.clip_cut.take() {
            self.retired_images
                .extend(cut.frames.into_iter().map(|(_, f)| f));
        }
    }

    pub fn see_clip_again(&mut self) {
        let Some(cut) = self.clip_cut.as_mut() else {
            return;
        };
        cut.playing = Some(Instant::now());
        self.sounds.stop_soundbox_from(CLIP_AGAIN);
        self.sounds.play_soundbox_pcm_from(
            Some(CLIP_AGAIN),
            &cut.held.heard(cut.from_ms, cut.to_ms),
            self.store.sounds.volume,
        );
    }

    pub fn stop_clip_again(&mut self) {
        if self
            .clip_cut
            .as_mut()
            .is_some_and(|c| c.playing.take().is_some())
        {
            self.sounds.stop_soundbox_from(CLIP_AGAIN);
        }
    }

    pub fn tick_clip_again(&mut self) -> bool {
        let released = self.slider_drag.is_none();
        let Some(cut) = self.clip_cut.as_mut() else {
            return false;
        };
        if released {
            cut.grab = None;
        }
        let Some(at) = cut.seen_at() else {
            return false;
        };
        if at >= cut.to_ms || !matches!(self.active_modal, Some(ModalKind::VideoClip)) {
            self.stop_clip_again();
        }
        true
    }

    pub fn on_clip_frames(&mut self, nonce: u64, frames: Vec<(u64, Arc<RenderImage>)>) {
        if let Some(cut) = self.clip_cut.as_mut().filter(|c| c.nonce == nonce) {
            cut.frames = frames;
        } else {
            self.retired_images
                .extend(frames.into_iter().map(|(_, f)| f));
        }
    }

    fn clip_entry(&self, cx: &Context<Self>) -> SavedClip {
        let cut = self.clip_cut.as_ref();
        let w = Words::new(self.store.lang);
        let typed = self.clip_title_input.read(cx).as_str().trim().to_string();
        let title = if !typed.is_empty() {
            typed
        } else if let Some(who) = cut.map(|c| c.who.trim()).filter(|s| !s.is_empty()) {
            w.t("Clip de {0}", "Clip of {0}").replace("{0}", who)
        } else {
            w.t("Clip vidéo", "Video clip").to_string()
        };
        let duration_secs = cut
            .map(|c| c.to_ms.saturating_sub(c.from_ms).div_ceil(1000))
            .unwrap_or(0);
        let now_sec = now_ms() / 1000;
        SavedClip {
            id: format!("vclip-{}", now_ms()),
            title,
            path: String::new(),
            created_at: now_sec,
            duration_secs,
            size_bytes: 0,
            is_clip: true,
            has_video: true,
            channel_id: self.active_voice_channel.clone(),
            server_url: (!self.active_voice_is_home).then(|| self.active_server_url.clone()),
            is_dm: self.active_voice_is_home,
            ..Default::default()
        }
    }

    fn keep_clip_entry(&mut self, nonce: u64, part: (u64, u64), clip: SavedClip) {
        let cut = self
            .clip_cut
            .as_mut()
            .filter(|c| c.nonce == nonce && part == (c.from_ms, c.to_ms));
        let known = cut.as_ref().and_then(|c| c.entry.clone());
        if let Some(there) = self
            .store
            .clips
            .iter_mut()
            .find(|c| Some(&c.id) == known.as_ref())
        {
            if !clip.path.is_empty() {
                there.path = clip.path;
                there.title = clip.title;
                there.size_bytes = clip.size_bytes;
                there.has_video = true;
            }
        } else {
            if let Some(cut) = cut {
                cut.entry = Some(clip.id.clone());
            }
            self.store.clips.push(clip);
        }
        crate::store::enforce_clips_storage_cap(
            &mut self.store.clips,
            crate::store::MAX_CLIPS_STORAGE_BYTES,
        );
        self.store.save();
    }

    pub fn on_clip_saved_here(&mut self, nonce: u64, part: (u64, u64), clip: Option<SavedClip>) {
        let w = Words::new(self.store.lang);
        let path = clip
            .as_ref()
            .map(|c| short_path(std::path::Path::new(&c.path)));
        let called = clip.as_ref().map(|c| c.title.clone()).unwrap_or_default();
        if let Some(clip) = clip {
            self.keep_clip_entry(nonce, part, clip);
            self.send_telemetry("feat_video_clip", "clip_save".into());
        }
        let cut = self.clip_cut.as_mut().filter(|c| c.nonce == nonce);
        match (cut, path) {
            (Some(cut), Some(path)) => {
                cut.note = None;
                cut.saved_as = called;
                cut.saved = Some(path).filter(|_| part == (cut.from_ms, cut.to_ms));
            }
            (None, Some(_)) => {
                self.push_toast(w.t("Clip enregistré sur ton PC", "Clip saved on your computer"))
            }
            (Some(cut), None) => {
                cut.note = Some(
                    w.t(
                        "Le clip n'a pas pu être enregistré.",
                        "The clip could not be saved.",
                    )
                    .to_string(),
                )
            }
            (None, None) => self.push_toast(w.t(
                "Le clip n'a pas pu être enregistré.",
                "The clip could not be saved.",
            )),
        }
    }

    /// Exports and saves the trimmed `.mp4` (or `.webm`) locally in `clips_dir()`.
    pub fn save_clip_cut(&mut self, cx: &mut Context<Self>) {
        let Some(cut) = self.clip_cut.as_ref() else {
            return;
        };
        let clip = self.clip_entry(cx);
        if cut.saved.is_some() && cut.saved_as == clip.title {
            crate::os_shell::open_local_path(&crate::store::clips_dir().to_string_lossy());
            return;
        }
        let (held, from, to, nonce) = (cut.held.clone(), cut.from_ms, cut.to_ms, cut.nonce);
        let ext = held.ext();
        let there = cut.entry.as_ref().filter(|_| cut.saved.is_some());
        let there = self
            .store
            .clips
            .iter()
            .find(|c| Some(&c.id) == there)
            .map(|c| (c.path.clone(), c.size_bytes));
        let tx = self.async_tx.clone();
        self.rt_handle.spawn_blocking(move || {
            let dir = crate::store::clips_dir();
            let _ = std::fs::create_dir_all(&dir);
            let stem = file_name(&clip.title);
            let path = (1..)
                .map(|n| {
                    dir.join(if n == 1 {
                        format!("{stem}.{ext}")
                    } else {
                        format!("{stem} ({n}).{ext}")
                    })
                })
                .find(|p| !p.exists());
            let kept = path.and_then(|path| {
                let size_bytes = match there {
                    Some((old, size)) if std::fs::rename(&old, &path).is_ok() => size,
                    _ => {
                        // Local save allows up to 64 MB so users can always keep longer high-bitrate clips locally.
                        let cut_res = held.cut_clip(from, to, 64 * 1024 * 1024).ok()?;
                        std::fs::write(&path, &cut_res.bytes).ok()?;
                        cut_res.bytes.len() as u64
                    }
                };
                Some(SavedClip {
                    path: path.to_string_lossy().into_owned(),
                    size_bytes,
                    ..clip
                })
            });
            let _ = tx.send(AsyncResult::ClipSavedHere {
                nonce,
                part: (from, to),
                clip: kept.map(Box::new),
            });
        });
    }

    /// Cuts the clip under `MAX_CLIP_BYTES` (24 MB) and queues it into the active room or DM via outbox.
    pub fn send_clip_cut_to_chat(&mut self, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        let Some(target) = self.clip_chat_target() else {
            if let Some(cut) = self.clip_cut.as_mut() {
                cut.step = ClipStep::Failed(
                    w.t(
                        "Ouvre un salon texte ou une conversation pour envoyer ce clip.",
                        "Open a text channel or conversation to send this clip.",
                    )
                    .to_string(),
                );
            }
            cx.notify();
            return;
        };
        let caption = self.clip_title_input.read(cx).as_str().trim().to_string();
        let clip_meta = self.clip_entry(cx);
        let Some(cut) = self.clip_cut.as_mut() else {
            return;
        };
        if matches!(cut.step, ClipStep::Exporting) {
            return;
        }
        cut.step = ClipStep::Exporting;
        cut.note = None;
        let (held, from, to, nonce) = (cut.held.clone(), cut.from_ms, cut.to_ms, cut.nonce);
        let title_for_name = clip_meta.title;
        let tx = self.async_tx.clone();
        self.rt_handle.spawn_blocking(move || {
            let res = held.cut_clip(from, to, MAX_CLIP_BYTES);
            let _ = tx.send(AsyncResult::ClipReadyToSend {
                nonce,
                target,
                title: title_for_name,
                caption,
                res,
            });
        });
        cx.notify();
    }

    pub fn on_clip_ready_to_send(
        &mut self,
        nonce: u64,
        target: ClipChatTarget,
        title: String,
        caption: String,
        res: Result<CutClip, CutError>,
        cx: &mut Context<Self>,
    ) {
        let w = Words::new(self.store.lang);
        match res {
            Ok(cut_clip) => {
                let filename = format!("{}.{}", file_name(&title), cut_clip.ext);
                let mut file = OutFile::new(
                    filename,
                    cut_clip.mime.to_string(),
                    Arc::new(cut_clip.bytes),
                );
                file.width = cut_clip.width;
                file.height = cut_clip.height;
                let (_, persona) = self.prepare_outgoing_message("", target.is_dm);
                self.queue_say_with_files(
                    target.is_dm,
                    &target.target_id,
                    &caption,
                    vec![file],
                    None,
                    false,
                    persona,
                );
                self.send_telemetry(
                    "feat_video_clip",
                    if target.is_dm {
                        "clip_send_dm".into()
                    } else {
                        "clip_send_room".into()
                    },
                );
                if self.clip_cut.as_ref().is_some_and(|c| c.nonce == nonce) {
                    self.close_active_modal(cx);
                }
                self.push_toast(
                    w.t("Clip envoyé dans {0}", "Clip sent to {0}")
                        .replace("{0}", &target.label),
                );
            }
            Err(err) => {
                let msg = match err {
                    CutError::TooLarge { .. } => w
                        .t(
                            "Le clip dépasse 24 Mo. Raccourcis la durée ou enregistre-le sur ton PC.",
                            "The clip is over 24 MB. Shorten it or save it on your computer.",
                        )
                        .to_string(),
                    CutError::Empty | CutError::MuxFailed => w
                        .t(
                            "Le clip n'a pas pu être préparé.",
                            "The clip could not be prepared.",
                        )
                        .to_string(),
                };
                if let Some(cut) = self.clip_cut.as_mut().filter(|c| c.nonce == nonce) {
                    cut.step = ClipStep::Failed(msg);
                } else {
                    self.push_toast(msg);
                }
            }
        }
    }

    /// Sends an already saved local video clip from the Clips Library into the current chat target.
    pub fn send_saved_clip_to_chat(&mut self, clip_id: &str, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        let Some(target) = self.clip_chat_target() else {
            self.push_toast(w.t(
                "Ouvre un salon texte ou une conversation pour envoyer ce clip.",
                "Open a text channel or conversation to send this clip.",
            ));
            return;
        };
        let Some(clip) = self.store.clips.iter().find(|c| c.id == clip_id).cloned() else {
            return;
        };
        let path = std::path::PathBuf::from(&clip.path);
        let Ok(bytes) = std::fs::read(&path) else {
            self.push_toast(w.t(
                "Fichier introuvable sur ce PC.",
                "File not found on this computer.",
            ));
            return;
        };
        if bytes.len() > MAX_CLIP_BYTES {
            self.push_toast(w.t(
                "Ce clip dépasse 24 Mo et ne peut pas être envoyé dans le chat.",
                "This clip exceeds 24 MB and cannot be sent in chat.",
            ));
            return;
        }
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("mp4")
            .to_ascii_lowercase();
        let mime = match ext.as_str() {
            "webm" => "video/webm",
            "ogg" => "audio/ogg",
            "wav" => "audio/wav",
            _ => "video/mp4",
        };
        let filename = path
            .file_name()
            .and_then(|s| s.to_str())
            .map(str::to_string)
            .unwrap_or_else(|| format!("{}.{ext}", file_name(&clip.title)));
        let file = OutFile::new(filename, mime.to_string(), Arc::new(bytes));
        let (_, persona) = self.prepare_outgoing_message("", target.is_dm);
        self.queue_say_with_files(
            target.is_dm,
            &target.target_id,
            "",
            vec![file],
            None,
            false,
            persona,
        );
        // A recorded call is sent from here too, and is no video clip.
        if clip.is_video() {
            self.send_telemetry("feat_video_clip", if target.is_dm { "clip_send_dm".into() } else { "clip_send_room".into() });
        }
        self.close_active_modal(cx);
        self.push_toast(
            w.t("Clip envoyé dans {0}", "Clip sent to {0}")
                .replace("{0}", &target.label),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::{ClipCut, ClipStep, SHORTEST_MS, file_name, should_buffer_video_clips};

    #[test]
    fn video_clips_gate_defaults_off_and_respects_e2ee_opt_in() {
        assert!(!should_buffer_video_clips(false, true, false, false));
        assert!(!should_buffer_video_clips(true, false, false, true));
        assert!(should_buffer_video_clips(true, true, false, false));
        // E2EE call blocks buffering unless explicitly opted in.
        assert!(!should_buffer_video_clips(true, true, true, false));
        assert!(should_buffer_video_clips(true, true, true, true));
    }

    #[test]
    fn a_clip_is_never_under_5_seconds_nor_over_longest() {
        let held = std::sync::Arc::new(crate::video::made_up(75).expect("a stream"));
        let length = held.length_ms();
        assert!(length > 70_000, "{length}");
        let mut cut = ClipCut {
            held,
            who: String::new(),
            frames: Vec::new(),
            from_ms: 0,
            to_ms: 30_000,
            shows_end: false,
            playing: None,
            saved: None,
            saved_as: String::new(),
            note: None,
            entry: None,
            grab: None,
            step: ClipStep::Cutting,
            nonce: 1,
        };
        let max_len = cut.max_clip_ms();
        for n in 0..400u64 {
            let at = n * 7919 % 90_000;
            match n % 3 {
                0 => cut.set_from(at),
                1 => cut.set_to(at),
                _ => {
                    cut.grab = None;
                    cut.drag_to(at);
                }
            }
            let long = cut.to_ms - cut.from_ms;
            assert!(
                (SHORTEST_MS..=max_len).contains(&long) && cut.to_ms <= length,
                "{at}: {}..{}",
                cut.from_ms,
                cut.to_ms
            );
            assert!(n % 100 != 0 || cut.held.cut(cut.from_ms, cut.to_ms).is_some());
        }
    }

    #[test]
    fn a_file_is_named_after_its_clip_on_every_system() {
        assert_eq!(file_name("Le saut de Nora"), "Clip - Le saut de Nora");
        assert_eq!(file_name("Clip de Nora"), "Clip de Nora");
        assert_eq!(file_name("Clip of Nora"), "Clip of Nora");
        assert_eq!(file_name("../../con: \"x\" / y?"), "Clip - con x y");
        assert_eq!(file_name("  "), "Clip");
        assert_eq!(file_name("クリップ"), "Clip - クリップ");
    }

    #[test]
    fn a_drag_between_the_bounds_moves_both_and_keeps_the_length() {
        let held = std::sync::Arc::new(crate::video::made_up(30).expect("a stream"));
        let mut cut = ClipCut {
            held,
            who: String::new(),
            frames: Vec::new(),
            from_ms: 0,
            to_ms: 30_000,
            shows_end: false,
            playing: None,
            saved: None,
            saved_as: String::new(),
            note: None,
            entry: None,
            grab: None,
            step: ClipStep::Cutting,
            nonce: 1,
        };
        cut.set_from(10_000);
        cut.set_to(20_000);
        let (from, span) = (cut.from_ms, cut.to_ms - cut.from_ms);
        cut.saved = Some("x".into());
        cut.drag_to(15_000);
        assert_eq!(
            (cut.from_ms, cut.saved.is_some()),
            (from, true),
            "a press alone moves nothing"
        );
        cut.drag_to(11_000);
        assert!(
            cut.from_ms < from && cut.to_ms - cut.from_ms == span && cut.saved.is_none(),
            "{}..{}",
            cut.from_ms,
            cut.to_ms
        );
        cut.drag_to(30_000);
        assert!(cut.to_ms <= cut.held.length_ms() && cut.to_ms - cut.from_ms == span);
        let from = cut.from_ms;
        cut.set_to(0);
        assert_eq!((cut.from_ms, cut.to_ms), (from, from + SHORTEST_MS));
        cut.grab = None;
        let to = cut.to_ms;
        cut.drag_to(cut.from_ms);
        cut.drag_to(5_000);
        assert!(cut.from_ms <= 5_000 && cut.to_ms == to);
    }
}
