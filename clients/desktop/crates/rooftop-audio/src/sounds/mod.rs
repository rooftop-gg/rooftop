use parking_lot::Mutex;
use std::{
    collections::{HashMap, VecDeque},
    io::Cursor,
    sync::{
        Arc,
        atomic::{AtomicU8, Ordering},
    },
    time::{Duration, Instant},
};
use symphonia::core::{
    audio::SampleBuffer,
    codecs::{CODEC_TYPE_NULL, CODEC_TYPE_OPUS, DecoderOptions},
    formats::FormatOptions,
    io::MediaSourceStream,
    meta::MetadataOptions,
    probe::Hint,
};

use rooftop_core::{assets_gen::SOUND_ASSETS, store::SoundPack};
use crate::audio::SAMPLE_RATE;

// One file per subject (they were here: what was private is pub(super)).
mod clip_state;
mod soundbox;
mod decode;
pub use self::{
    clip_state::*,
    soundbox::*,
    decode::*,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SoundCategory {
    Presence,
    Dm,
    RoomChat,
    Mention,
    Wizz,
    Online,
    Ui,
    Soundbox,
    System,
}

pub use rooftop_core::soundbox::{SOUNDBOX_STARTERS, SoundboxStarter};

/// Exact per-cue loudness trim table matching `src/runtime/sounds.ts`.
pub fn cue_trim(key: &str) -> f32 {
    if key.starts_with("box/") {
        return 0.72;
    }
    match key {
        "wizz" => 0.64,
        "join" => 0.72,
        "leave" => 0.82,
        "enter" => 0.65,
        "out" => 0.78,
        "message" => 0.74,
        "chat" => 0.80,
        "mention" => 0.84,
        "mute" | "unmute" => 0.55,
        "deafen" | "undeafen" => 0.58,
        "online" => 0.62,
        "ring" => 0.65,
        "calling" => 0.45,
        "hangup" => 0.65,
        "pttOn" | "pttOff" => 0.42,
        "tick" => 0.45,
        "shareSwitch" => 0.38,
        "shareOn" | "shareOff" => 0.58,
        "back" | "cut" | "moved" => 0.60,
        "kick" => 0.76,
        "ban" => 0.78,
        _ => 0.65,
    }
}

/// Decodes embedded Rooftop MP3 cues, Soundbox clips, and inline stereo chat audio attachments
/// into 48 kHz PCM and mixes them directly into the `cpal` audio output.
pub struct SoundPlayer {
    pack: AtomicU8,
    custom: Mutex<HashMap<String, Arc<Vec<i16>>>>,
    decoded_cache: Mutex<HashMap<String, Arc<Vec<i16>>>>,
    last_played: Mutex<HashMap<String, Instant>>,
    cue_queue: Mutex<VecDeque<i16>>,
    soundbox_clips: Mutex<Vec<ActiveSoundboxClip>>,
    clip_state: Mutex<ClipPlaybackState>,
    clip_raw_cache: Mutex<ClipRawCache>,
    clip_meta_cache: Mutex<ClipMetaCache>,
    pub radio: Arc<crate::radio::RadioPlayer>,
    on_activity: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

impl SoundPlayer {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            pack: AtomicU8::new(SoundPack::Neutral.to_u8()),
            custom: Mutex::new(custom::load()),
            decoded_cache: Mutex::new(HashMap::new()),
            last_played: Mutex::new(HashMap::new()),
            cue_queue: Mutex::new(VecDeque::with_capacity(SAMPLE_RATE as usize * 2)),
            soundbox_clips: Mutex::new(Vec::with_capacity(MAX_ACTIVE_SOUNDBOX_CLIPS)),
            clip_state: Mutex::new(ClipPlaybackState::default()),
            clip_raw_cache: Mutex::new(ClipRawCache::default()),
            clip_meta_cache: Mutex::new(ClipMetaCache::default()),
            radio: crate::radio::RadioPlayer::new(crate::radio::RADIO_DEFAULT_VOLUME),
            on_activity: Mutex::new(None),
        })
    }

    pub fn set_activity_hook(&self, hook: Option<Arc<dyn Fn() + Send + Sync>>) {
        self.radio.set_activity_hook(hook.clone());
        *self.on_activity.lock() = hook;
    }

    fn notify_activity(&self) {
        if let Some(hook) = self.on_activity.lock().clone() {
            hook();
        }
    }

    /// True while any UI cue, Soundbox clip, chat audio clip, or background radio stream needs output.
    pub fn has_active_output(&self) -> bool {
        !self.cue_queue.lock().is_empty()
            || !self.soundbox_clips.lock().is_empty()
            || self.clip_state.lock().playing
            || self.radio.is_active()
    }

    pub fn set_pack(&self, pack: SoundPack) {
        let prev = self.pack.swap(pack.to_u8(), Ordering::Relaxed);
        if prev != pack.to_u8() {
            // Evict cached UI cues from the previous pack while preserving soundbox & custom clips.
            self.decoded_cache
                .lock()
                .retain(|k, _| k.starts_with("box/") || k.starts_with("file:"));
        }
    }

    pub fn pack(&self) -> SoundPack {
        SoundPack::from_u8(self.pack.load(Ordering::Relaxed))
    }

    fn resolve_cue_asset_key(&self, key: &str) -> String {
        if let Some(group) = custom::group(key) {
            if self.has_custom_sound(group) {
                return format!("custom/{group}");
            }
        }
        let base = match key {
            "shareSwitch" => "moved",
            other => other,
        };
        let pack = self.pack();
        if pack == SoundPack::Msn
            && matches!(
                base,
                "wizz" | "message" | "chat" | "mention" | "online" | "join" | "enter" | "leave" | "out"
            )
        {
            return format!("msn/{base}");
        }
        if pack != SoundPack::Classic
            && !base.starts_with("box/")
            && !base.starts_with("reboot_")
        {
            let prefix = if pack == SoundPack::Neutral { "neutral" } else { "rooftop" };
            let candidate = format!("{prefix}/{base}");
            if SOUND_ASSETS.iter().any(|(k, _)| *k == candidate) {
                return candidate;
            }
        }
        base.to_string()
    }

    pub fn play_cue(&self, key: &str, volume: f32) {
        if volume <= 0.001 {
            return;
        }
        let asset_key = self.resolve_cue_asset_key(key);
        // 45ms per-cue debounce matching src/runtime/sounds.ts
        {
            let now = Instant::now();
            let mut lp = self.last_played.lock();
            if let Some(prev) = lp.get(&asset_key) {
                if now.duration_since(*prev) < Duration::from_millis(45) {
                    return;
                }
            }
            lp.insert(asset_key.clone(), now);
        }
        let Some(pcm) = self.get_or_decode(&asset_key) else {
            return;
        };
        // Perceptual volume curve v^1.8 * per-cue trim matching src/runtime/sounds.ts
        let gain = volume.clamp(0.0, 1.0).powf(1.8) * cue_trim(key);
        self.mix_pcm(&pcm, gain);
        self.notify_activity();
    }

    fn mix_cue_after(&self, key: &str, pcm: &[i16], volume: f32, delay_ms: u64) {
        let gain = volume.clamp(0.0, 1.0).powf(1.8) * cue_trim(key);
        let offset = ((SAMPLE_RATE as u64 * delay_ms) / 1000) as usize;
        Self::mix_into_queue_at(&self.cue_queue, pcm, gain, offset);
        self.notify_activity();
    }

    /// A cue `delay_ms` from now, laid sample-accurately in the cue queue.
    pub fn play_cue_after(&self, key: &str, volume: f32, delay_ms: u64) {
        if volume <= 0.001 {
            return;
        }
        let asset_key = self.resolve_cue_asset_key(key);
        let Some(pcm) = self.get_or_decode(&asset_key) else {
            return;
        };
        self.mix_cue_after(key, &pcm, volume, delay_ms);
    }

    fn push_soundbox_clip(&self, sender: Option<&str>, pcm: Arc<Vec<i16>>, volume: f32) {
        if volume <= 0.001 || pcm.is_empty() {
            return;
        }
        let gain = volume.clamp(0.0, 1.0).powf(1.8) * 0.72;
        let mut clips = self.soundbox_clips.lock();
        if clips.len() >= MAX_ACTIVE_SOUNDBOX_CLIPS {
            clips.remove(0);
        }
        clips.push(ActiveSoundboxClip {
            sender: sender.map(str::to_string),
            pcm,
            pos: 0,
            gain,
        });
        drop(clips);
        self.notify_activity();
    }

    /// Play a bundled Soundbox starter locally tagged with an optional `sender` identity
    /// and return its cached 48 kHz mono PCM for optional live WebRTC broadcast.
    pub fn play_soundbox_cue_from(
        &self,
        sender: Option<&str>,
        key: &str,
        volume: f32,
    ) -> Option<Arc<Vec<i16>>> {
        let pcm = self.get_or_decode(key)?;
        if volume > 0.001 {
            self.push_soundbox_clip(sender, pcm.clone(), volume);
        }
        Some(pcm)
    }

    /// Play a bundled Soundbox starter locally into the dedicated stoppable Soundbox mixer
    /// and return its cached 48 kHz mono PCM for optional live WebRTC broadcast.
    #[cfg(test)]
    pub fn play_soundbox_cue(&self, key: &str, volume: f32) -> Option<Arc<Vec<i16>>> {
        self.play_soundbox_cue_from(None, key, volume)
    }

    /// Return decoded 48 kHz mono PCM for a bundled cue/starter (`box/airhorn`) without playing it.
    pub fn pcm_for_cue(&self, key: &str) -> Option<Arc<Vec<i16>>> {
        self.get_or_decode(key)
    }

    /// Return previously cached custom Soundbox PCM by key (`file:<id>`).
    pub fn get_cached_pcm(&self, key: &str) -> Option<Arc<Vec<i16>>> {
        self.decoded_cache.lock().get(key).cloned()
    }

    /// Play 48 kHz mono PCM locally tagged with an optional `sender` identity.
    pub fn play_soundbox_pcm_from(&self, sender: Option<&str>, pcm: &[i16], volume: f32) {
        if volume <= 0.001 || pcm.is_empty() {
            return;
        }
        self.push_soundbox_clip(sender, Arc::new(pcm.to_vec()), volume);
    }

    /// Play 48 kHz mono PCM locally into the dedicated stoppable Soundbox mixer.
    pub fn play_soundbox_pcm(&self, pcm: &[i16], volume: f32) {
        self.play_soundbox_pcm_from(None, pcm, volume);
    }

    /// Decode a custom Soundbox clip (probing common container hints), loudness-normalize it
    /// toward `-18 dBFS` (peak-capped at `0.95`), cache its 48 kHz PCM, and return it.
    pub fn decode_and_cache_bytes(&self, key: &str, bytes: &[u8], ext: &str) -> Option<Arc<Vec<i16>>> {
        let mut decoded = decode_audio_bytes_any(bytes, ext)?;
        normalize_soundbox_pcm(&mut decoded);
        let pcm = Arc::new(decoded);
        self.decoded_cache
            .lock()
            .insert(key.to_string(), pcm.clone());
        Some(pcm)
    }

    /// Toggle play/pause on a chat audio attachment, returning `Some(generation)` when the UI
    /// needs to fetch/decode the audio bytes in the background, or `None` when handled immediately.
    pub fn clip_toggle_or_begin_load(&self, url: &str) -> Option<u64> {
        let mut st = self.clip_state.lock();
        if st.loading_url.as_deref() == Some(url) {
            st.loading_url = None;
            st.pending_seek_frac = None;
            st.loading_gen = st.loading_gen.wrapping_add(1);
            return None;
        }
        if st.active_url.as_deref() == Some(url) {
            if let Some(clip) = &st.clip {
                let total = clip.total_frames();
                if st.playing {
                    st.playing = false;
                } else {
                    if st.frame_pos >= total {
                        st.frame_pos = 0;
                        st.frame_pos_f = 0.0;
                    }
                    st.fade_in_pos = 0;
                    st.playing = true;
                    drop(st);
                    self.notify_activity();
                    return None;
                }
                return None;
            }
        }
        st.playing = false;
        st.active_url = None;
        st.clip = None;
        st.frame_pos = 0;
        st.frame_pos_f = 0.0;
        st.error = None;
        st.pending_seek_frac = None;
        st.loading_url = Some(url.to_string());
        st.loading_gen = st.loading_gen.wrapping_add(1);
        Some(st.loading_gen)
    }

    /// Begin loading a clip with an initial target seek fraction (0.0..=1.0), used when clicking
    /// or dragging on the scrub bar of an unloaded audio card. Returns `None` if `url` is already
    /// loading so dragging never spawns duplicate downloads or decodes (only updates seek target).
    pub fn clip_begin_load_at(&self, url: &str, seek_frac: f32) -> Option<u64> {
        let clamped = seek_frac.clamp(0.0, 1.0);
        let mut st = self.clip_state.lock();
        if st.loading_url.as_deref() == Some(url) {
            st.pending_seek_frac = Some(clamped);
            return None;
        }
        st.playing = false;
        st.active_url = None;
        st.clip = None;
        st.frame_pos = 0;
        st.frame_pos_f = 0.0;
        st.error = None;
        st.pending_seek_frac = Some(clamped);
        st.loading_url = Some(url.to_string());
        st.loading_gen = st.loading_gen.wrapping_add(1);
        Some(st.loading_gen)
    }

    /// Complete a background load/decode for `url` if `load_gen` is still current.
    pub fn clip_finish_load(
        &self,
        url: &str,
        load_gen: u64,
        result: Result<DecodedClip, String>,
        autoplay: bool,
    ) -> bool {
        if let Ok(ref decoded) = result {
            self.clip_meta_cache
                .lock()
                .insert(url.to_string(), decoded.meta.clone());
        }
        let mut st = self.clip_state.lock();
        if st.loading_gen != load_gen || st.loading_url.as_deref() != Some(url) {
            return false;
        }
        st.loading_url = None;
        match result {
            Ok(decoded) => {
                let total = decoded.total_frames();
                let start = st
                    .pending_seek_frac
                    .take()
                    .map(|f| ((f.clamp(0.0, 1.0) as f64) * total as f64).round() as usize)
                    .unwrap_or(0)
                    .min(total.saturating_sub(1));
                st.active_url = Some(url.to_string());
                st.clip = Some(decoded);
                st.frame_pos = start;
                st.frame_pos_f = start as f64;
                st.fade_in_pos = 0;
                st.error = None;
                st.playing = autoplay && total > 0;
                let started = st.playing;
                drop(st);
                if started {
                    self.notify_activity();
                }
                return true;
            }
            Err(err) => {
                st.pending_seek_frac = None;
                st.active_url = None;
                st.clip = None;
                st.frame_pos = 0;
                st.playing = false;
                st.error = Some((url.to_string(), err));
            }
        }
        true
    }

    /// Seek within the active clip (`frac` in `0.0..=1.0`). Returns `true` if `url` is loaded.
    pub fn clip_seek_fraction(&self, url: &str, frac: f32) -> bool {
        let mut st = self.clip_state.lock();
        if st.active_url.as_deref() != Some(url) {
            return false;
        }
        let Some(clip) = &st.clip else {
            return false;
        };
        let total = clip.total_frames();
        if total == 0 {
            return true;
        }
        let target = ((frac.clamp(0.0, 1.0) as f64) * total as f64).round() as usize;
        st.frame_pos = target.min(total);
        st.frame_pos_f = st.frame_pos as f64;
        st.fade_in_pos = 0;
        if st.frame_pos >= total {
            st.playing = false;
        }
        true
    }

    /// Stop active inline clip playback and free its decoded PCM buffer (e.g. on sign-out).
    pub fn clip_stop(&self) {
        let mut st = self.clip_state.lock();
        st.playing = false;
        st.active_url = None;
        st.loading_url = None;
        st.pending_seek_frac = None;
        st.loading_gen = st.loading_gen.wrapping_add(1);
        st.clip = None;
        st.frame_pos = 0;
        st.frame_pos_f = 0.0;
        st.error = None;
        self.clip_raw_cache.lock().clear();
    }

    pub fn clip_set_volume(&self, vol: f32) {
        let mut st = self.clip_state.lock();
        st.volume = vol.clamp(0.0, 1.0);
        if st.volume > 0.001 {
            st.muted = false;
        }
    }

    pub fn clip_toggle_mute(&self) {
        let mut st = self.clip_state.lock();
        st.muted = !st.muted;
    }

    pub fn clip_cycle_playback_rate(&self) -> f32 {
        let mut st = self.clip_state.lock();
        st.playback_rate = next_clip_playback_rate(st.playback_rate);
        st.playback_rate
    }

    #[cfg(test)]
    pub fn clip_playback_rate(&self) -> f32 {
        self.clip_state.lock().playback_rate
    }

    pub fn is_clip_playing(&self) -> bool {
        self.clip_state.lock().playing
    }

    pub fn clip_snapshot(&self) -> ClipSnapshot {
        let st = self.clip_state.lock();
        let (position_ms, duration_ms, progress) = if let Some(clip) = &st.clip {
            let total = clip.total_frames();
            let pos = st.frame_pos.min(total);
            let dur_ms = clip.meta.duration_ms;
            let pos_ms = if total > 0 {
                ((pos as u64) * 1000) / (SAMPLE_RATE as u64)
            } else {
                0
            }
            .min(dur_ms);
            let prog = if total > 0 {
                (pos as f32 / total as f32).clamp(0.0, 1.0)
            } else {
                0.0
            };
            (pos_ms, dur_ms, prog)
        } else {
            (0, 0, 0.0)
        };
        ClipSnapshot {
            active_url: st.active_url.clone(),
            loading_url: st.loading_url.clone(),
            error: st.error.clone(),
            playing: st.playing,
            position_ms,
            duration_ms,
            progress,
            volume: st.volume,
            muted: st.muted,
            playback_rate: st.playback_rate,
        }
    }

    pub fn clip_meta(&self, url: &str) -> Option<ClipMeta> {
        self.clip_meta_cache.lock().get(url)
    }

    pub fn clip_cached_raw(&self, url: &str) -> Option<Arc<Vec<u8>>> {
        self.clip_raw_cache.lock().get(url)
    }

    pub fn clip_put_raw(&self, url: String, bytes: Arc<Vec<u8>>) {
        self.clip_raw_cache.lock().insert(url, bytes);
    }

    /// Pull a stereo 48 kHz block from the active chat audio clip without ever blocking the
    /// real-time audio callback thread (`try_lock`).
    pub fn pull_clip_stereo(&self, out_l: &mut [f32], out_r: &mut [f32]) {
        let n = out_l.len().min(out_r.len());
        if n == 0 {
            return;
        }
        let Some(mut st) = self.clip_state.try_lock() else {
            return;
        };
        if !st.playing {
            return;
        }
        let gain = if st.muted || st.volume <= 0.001 {
            0.0
        } else {
            st.volume.clamp(0.0, 1.0).powf(1.5)
        };
        let Some(clip) = st.clip.as_ref() else {
            st.playing = false;
            return;
        };
        let ch = (clip.channels as usize).max(1);
        let total = clip.samples.len() / ch;
        let samples = clip.samples.as_slice();
        let rate = (st.playback_rate as f64).clamp(0.5, 4.0);
        let mut pos_f = st.frame_pos_f.max(st.frame_pos as f64);
        let mut fade = st.fade_in_pos;
        for i in 0..n {
            let pos = pos_f as usize;
            if pos >= total {
                st.playing = false;
                break;
            }
            let frac = (pos_f - pos as f64) as f32;
            let next_pos = (pos + 1).min(total.saturating_sub(1));
            let env = if fade < CLIP_FADE_FRAMES {
                let e = fade as f32 / CLIP_FADE_FRAMES as f32;
                fade += 1;
                e
            } else {
                1.0
            };
            let g = gain * env / 32768.0;
            if ch == 1 {
                let s0 = samples[pos] as f32;
                let s1 = samples[next_pos] as f32;
                let v = (s0 + (s1 - s0) * frac) * g;
                out_l[i] = v;
                out_r[i] = v;
            } else {
                let b0 = pos * 2;
                let b1 = next_pos * 2;
                let l = samples[b0] as f32 + (samples[b1] as f32 - samples[b0] as f32) * frac;
                let r = samples[b0 + 1] as f32 + (samples[b1 + 1] as f32 - samples[b0 + 1] as f32) * frac;
                out_l[i] = l * g;
                out_r[i] = r * g;
            }
            pos_f += rate;
        }
        st.frame_pos_f = pos_f.min(total as f64);
        st.frame_pos = (pos_f as usize).min(total);
        st.fade_in_pos = fade;
        if st.frame_pos >= total {
            st.playing = false;
        }
    }

    /// Pull a stereo 48 kHz block from the active background Radio stream without ever blocking
    /// the real-time `cpal` audio callback thread.
    pub fn pull_radio_stereo(&self, out_l: &mut [f32], out_r: &mut [f32], deafened: bool) {
        self.radio.pull_stereo(out_l, out_r, deafened);
    }

    /// Immediately stop all locally playing Soundbox clips started by `sender`, leaving clips
    /// from other senders untouched.
    pub fn stop_soundbox_from(&self, sender: &str) {
        self.soundbox_clips
            .lock()
            .retain(|c| c.sender.as_deref() != Some(sender));
    }

    /// Immediately stop all locally playing Soundbox clips without interrupting UI cues.
    pub fn stop_soundbox(&self) {
        self.soundbox_clips.lock().clear();
    }

    /// True while at least one Soundbox clip is actively playing locally.
    pub fn is_soundbox_playing(&self) -> bool {
        !self.soundbox_clips.lock().is_empty()
    }

    fn mix_pcm(&self, pcm: &[i16], gain: f32) {
        Self::mix_into_queue(&self.cue_queue, pcm, gain);
    }

    fn mix_into_queue(queue: &Mutex<VecDeque<i16>>, pcm: &[i16], gain: f32) {
        Self::mix_into_queue_at(queue, pcm, gain, 0);
    }

    fn mix_into_queue_at(queue: &Mutex<VecDeque<i16>>, pcm: &[i16], gain: f32, offset: usize) {
        let mut q = queue.lock();
        // Mix into existing queue with soft tanh limiter (approximating DynamicsCompressorNode -14 dB)
        let needed = offset.saturating_add(pcm.len());
        if q.len() < needed {
            q.resize(needed, 0);
        }
        for (i, &s) in pcm.iter().enumerate() {
            let idx = offset + i;
            let mixed = (q[idx] as f32 / 32768.0) + (s as f32 / 32768.0) * gain;
            // Smooth soft-clip above -6 dB so overlapping cues never clip harsh digital distortion
            let limited = if mixed.abs() > 0.5 {
                mixed.signum() * (0.5 + 0.48 * ((mixed.abs() - 0.5) * 2.0).tanh())
            } else {
                mixed
            };
            q[idx] = (limited * 32767.0).clamp(-32768.0, 32767.0) as i16;
        }
    }

    /// Pull a full block of 48 kHz mono cue + Soundbox samples with minimal mutex contention.
    pub fn pull_block(&self, out: &mut [f32]) {
        {
            let mut q = self.cue_queue.lock();
            for dst in out.iter_mut() {
                *dst = q.pop_front().map(|s| s as f32 / 32768.0).unwrap_or(0.0);
            }
        }
        {
            let mut clips = self.soundbox_clips.lock();
            if !clips.is_empty() {
                for dst in out.iter_mut() {
                    let mut sum = 0.0f32;
                    let mut any = false;
                    for clip in clips.iter_mut() {
                        if clip.pos < clip.pcm.len() {
                            sum += (clip.pcm[clip.pos] as f32 / 32768.0) * clip.gain;
                            clip.pos += 1;
                            any = true;
                        }
                    }
                    if !any {
                        break;
                    }
                    let sb = soft_limit_soundbox(sum);
                    let mixed = *dst + sb;
                    *dst = if mixed.abs() > 0.7 {
                        mixed.signum() * (0.7 + 0.28 * ((mixed.abs() - 0.7) / 0.3).tanh())
                    } else {
                        mixed
                    };
                }
                clips.retain(|c| c.pos < c.pcm.len());
            }
        }
    }

    fn get_or_decode(&self, key: &str) -> Option<Arc<Vec<i16>>> {
        let asset_key = match key {
            "shareSwitch" => "moved",
            other => other,
        };
        if let Some(group) = asset_key.strip_prefix("custom/") {
            return self.custom.lock().get(group).cloned();
        }
        if let Some(hit) = self.decoded_cache.lock().get(asset_key) {
            return Some(hit.clone());
        }
        if let Some(msn_cue) = asset_key.strip_prefix("msn/") {
            if let Some(raw) = synthesize_msn_cue_pcm(msn_cue, SAMPLE_RATE) {
                let pcm = Arc::new(raw);
                self.decoded_cache.lock().insert(asset_key.to_string(), pcm.clone());
                return Some(pcm);
            }
        }
        let bytes = SOUND_ASSETS.iter().find(|(k, _)| *k == asset_key).map(|(_, b)| *b)?;
        let mut decoded = decode_audio_bytes(bytes, "mp3")?;
        if asset_key.starts_with("box/") {
            normalize_soundbox_pcm(&mut decoded);
        }
        let pcm = Arc::new(decoded);
        self.decoded_cache.lock().insert(asset_key.to_string(), pcm.clone());
        Some(pcm)
    }
}

/// Procedural synthesis for the nostalgic 2005 MSN-inspired sound pack.
/// Kept 1:1 with `src/runtime/sounds.ts` `synthesizeMsnCueSamples`.
fn synthesize_msn_cue_pcm(cue: &str, sample_rate: u32) -> Option<Vec<i16>> {
    let sr = sample_rate as f32;
    let dt = 1.0 / sr;
    let tau = std::f32::consts::TAU;

    let add_bell = |buf: &mut [f32], start_sec: f32, freq: f32, amp: f32, decay: f32| {
        let start_idx = (start_sec * sr).round().max(0.0) as usize;
        for (idx, dst) in buf.iter_mut().enumerate().skip(start_idx) {
            let u = (idx - start_idx) as f32 * dt;
            let env = (1.0 - (-u * 340.0).exp()) * (-u * decay).exp();
            if env < 0.0005 && u > 0.04 {
                break;
            }
            let s = (tau * freq * u).sin()
                + 0.28 * (tau * freq * 2.0 * u).sin() * (-u * 8.0).exp()
                + 0.12 * (tau * freq * 3.0 * u).sin() * (-u * 14.0).exp();
            *dst += amp * s * env;
        }
    };
    let finalize = |mut buf: Vec<f32>, fade_sec: f32| -> Vec<i16> {
        let fade_len = (fade_sec * sr).round().max(1.0) as usize;
        let len = buf.len();
        let mut pcm = Vec::with_capacity(len);
        for (i, sample) in buf.drain(..).enumerate() {
            let mut v = sample;
            let rem = len - 1 - i;
            if rem < fade_len {
                v *= rem as f32 / fade_len as f32;
            }
            let clamped = v.clamp(-0.96, 0.96);
            pcm.push((clamped * 32767.0).clamp(-32768.0, 32767.0) as i16);
        }
        pcm
    };

    match cue {
        "wizz" => {
            let duration = 0.62f32;
            let len = (sr * duration).round() as usize;
            let mut buf = vec![0.0f32; len];
            let mut ph1 = 0.0f32;
            let mut ph2 = 0.0f32;
            for (i, dst) in buf.iter_mut().enumerate() {
                let t = i as f32 * dt;
                let burst_env = if t < 0.24 {
                    (1.0 - (-t * 260.0).exp()) * (-((t - 0.14).max(0.0)) * 26.0).exp()
                } else if (0.29..0.59).contains(&t) {
                    let u = t - 0.29;
                    (1.0 - (-u * 260.0).exp()) * (-((u - 0.17).max(0.0)) * 20.0).exp()
                } else {
                    0.0
                };
                let rattle = 0.52 + 0.48 * (tau * 28.0 * t).sin();
                let base_hz = 188.0 - 44.0 * (t / duration) + 22.0 * (tau * 14.0 * t).sin();
                ph1 += tau * base_hz * dt;
                ph2 += tau * (base_hz * 2.02) * dt;
                let body = 0.42 * ph1.sin() + 0.26 * ph2.sin() + 0.14 * (ph1 * 3.0).sin();
                let tap_phase = (t * 28.0) % 1.0;
                let tap = if tap_phase < 0.16 {
                    0.18 * (tau * 860.0 * t).sin() * (-tap_phase * 28.0).exp()
                } else {
                    0.0
                };
                *dst = (body + tap) * burst_env * rattle;
            }
            Some(finalize(buf, 0.025))
        }
        "message" => {
            let mut buf = vec![0.0f32; (sr * 0.34).round() as usize];
            add_bell(&mut buf, 0.000, 587.33, 0.36, 15.0);
            add_bell(&mut buf, 0.070, 739.99, 0.38, 13.0);
            add_bell(&mut buf, 0.140, 880.00, 0.42, 10.0);
            Some(finalize(buf, 0.018))
        }
        "chat" => {
            let mut buf = vec![0.0f32; (sr * 0.25).round() as usize];
            add_bell(&mut buf, 0.000, 587.33, 0.32, 17.0);
            add_bell(&mut buf, 0.068, 880.00, 0.34, 13.0);
            Some(finalize(buf, 0.018))
        }
        "mention" => {
            let mut buf = vec![0.0f32; (sr * 0.38).round() as usize];
            add_bell(&mut buf, 0.000, 659.25, 0.36, 14.0);
            add_bell(&mut buf, 0.065, 830.61, 0.38, 12.0);
            add_bell(&mut buf, 0.130, 987.77, 0.44, 9.5);
            Some(finalize(buf, 0.018))
        }
        "online" => {
            let mut buf = vec![0.0f32; (sr * 0.50).round() as usize];
            add_bell(&mut buf, 0.000, 440.00, 0.30, 11.0);
            add_bell(&mut buf, 0.075, 554.37, 0.33, 10.0);
            add_bell(&mut buf, 0.150, 659.25, 0.36, 9.5);
            add_bell(&mut buf, 0.225, 880.00, 0.40, 8.0);
            Some(finalize(buf, 0.018))
        }
        "join" | "enter" => {
            let mut buf = vec![0.0f32; (sr * 0.30).round() as usize];
            add_bell(&mut buf, 0.000, 523.25, 0.34, 14.0);
            add_bell(&mut buf, 0.080, 783.99, 0.40, 10.5);
            Some(finalize(buf, 0.018))
        }
        "leave" | "out" => {
            let mut buf = vec![0.0f32; (sr * 0.30).round() as usize];
            add_bell(&mut buf, 0.000, 783.99, 0.34, 14.0);
            add_bell(&mut buf, 0.080, 523.25, 0.38, 10.5);
            Some(finalize(buf, 0.018))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests;

mod custom;
