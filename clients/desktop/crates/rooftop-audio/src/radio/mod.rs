//! Native Background Radio / Ambiance streaming engine (Icecast / direct HTTPS MP3, AAC, Ogg, FLAC).
//! Streams directly into Rooftop's 48 kHz stereo `cpal` mixer (via `SoundPlayer` -> `AudioShared::mix_output`)
//! so music keeps playing cleanly in the background across Home, Messages, other rooms, or minimized while gaming,
//! with zero YouTube ToS restrictions, full WebRTC AEC3 echo cancellation, and automatic gentle voice ducking.

use std::collections::{HashSet, VecDeque};
use std::io::{self, Read, Seek, SeekFrom};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use symphonia::core::{
    audio::SampleBuffer,
    codecs::{CODEC_TYPE_NULL, DecoderOptions},
    formats::FormatOptions,
    io::{MediaSource, MediaSourceStream},
    meta::MetadataOptions,
    probe::Hint,
};
use tokio::sync::watch;

use rooftop_core::protocol::{Channel, RadioState};

// One file per subject (they were here: what was private is pub(super)).
mod stations;
mod radio_stream;
pub use self::{
    stations::*,
    radio_stream::*,
};

pub const RADIO_SAMPLE_RATE: u32 = 48_000;
pub const RADIO_TITLE_MAX: usize = 120;
pub const RADIO_URL_MAX: usize = 512;
pub const RADIO_DEFAULT_VOLUME: f32 = 0.35;

/// ~200 ms pre-buffer before playback starts (eliminates initial burst stutter).
const PRIME_FRAMES: usize = (RADIO_SAMPLE_RATE as usize) / 5;
/// Hard cap on ring buffer (~2.0 s of stereo 48 kHz frames) so memory stays tiny and latency stays live.
const MAX_RING_FRAMES: usize = (RADIO_SAMPLE_RATE as usize) * 2;
/// Backpressure threshold for decoder thread (~1.4 s buffered).
const BACKPRESSURE_FRAMES: usize = (RADIO_SAMPLE_RATE as usize * 7) / 5;
/// Max silence/stall on live HTTP stream chunks before triggering automatic reconnect.
const STREAM_READ_TIMEOUT: Duration = Duration::from_secs(12);
/// 15 ms anti-click fade-in ramp.
const FADE_IN_FRAMES: u32 = 720;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RadioStatus {
    Idle,
    Connecting,
    Playing,
    Paused,
    Error,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RadioSnapshot {
    pub room_id: Option<String>,
    pub room_name: String,
    pub radio: Option<RadioState>,
    pub volume: f32,
    pub muted: bool,
    pub status: RadioStatus,
    pub now_playing: Option<String>,
}

struct RadioPlaybackState {
    generation: u64,
    room_id: Option<String>,
    room_name: String,
    radio: Option<RadioState>,
    opted_out_rooms: HashSet<String>,
    optimistic_target: Option<(String, Instant)>,
    last_voice_channel: Option<String>,
    volume: f32,
    muted: bool,
    status: RadioStatus,
    now_playing: Option<String>,
    primed: bool,
    fade_in_pos: u32,
    cancel_tx: Option<watch::Sender<bool>>,
}

impl RadioPlaybackState {
    fn new(volume: f32) -> Self {
        Self {
            generation: 0,
            room_id: None,
            room_name: String::new(),
            radio: None,
            opted_out_rooms: HashSet::new(),
            optimistic_target: None,
            last_voice_channel: None,
            volume: volume.clamp(0.0, 1.0),
            muted: false,
            status: RadioStatus::Idle,
            now_playing: None,
            primed: false,
            fade_in_pos: 0,
            cancel_tx: None,
        }
    }
}

/// Shared native background Radio player mixed directly into Rooftop's 48 kHz `cpal` audio output.
pub struct RadioPlayer {
    generation: AtomicU64,
    ring: Mutex<VecDeque<(f32, f32)>>,
    state: Mutex<RadioPlaybackState>,
    on_activity: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

impl RadioPlayer {
    pub fn new(initial_volume: f32) -> Arc<Self> {
        Arc::new(Self {
            generation: AtomicU64::new(0),
            ring: Mutex::new(VecDeque::with_capacity(PRIME_FRAMES * 2)),
            state: Mutex::new(RadioPlaybackState::new(initial_volume)),
            on_activity: Mutex::new(None),
        })
    }

    pub fn set_activity_hook(&self, hook: Option<Arc<dyn Fn() + Send + Sync>>) {
        *self.on_activity.lock() = hook;
    }

    fn notify_activity(&self) {
        if let Some(hook) = self.on_activity.lock().clone() {
            hook();
        }
    }

    pub fn snapshot(&self) -> RadioSnapshot {
        let st = self.state.lock();
        RadioSnapshot {
            room_id: st.room_id.clone(),
            room_name: st.room_name.clone(),
            radio: st.radio.clone(),
            volume: st.volume,
            muted: st.muted,
            status: st.status,
            now_playing: st.now_playing.clone(),
        }
    }

    pub fn is_active(&self) -> bool {
        let st = self.state.lock();
        st.room_id.is_some() && st.radio.is_some()
    }

    pub fn set_initial_volume(&self, vol: f32) {
        self.state.lock().volume = vol.clamp(0.0, 1.0);
    }

    pub fn set_volume(self: &Arc<Self>, rt: &tokio::runtime::Handle, vol: f32) {
        let clamped = vol.clamp(0.0, 1.0);
        let should_resume = {
            let mut st = self.state.lock();
            st.volume = clamped;
            if clamped > 0.001 && st.muted && st.radio.is_some() {
                st.muted = false;
                true
            } else {
                false
            }
        };
        if should_resume {
            self.restart_stream(rt);
        }
    }

    pub fn toggle_mute(self: &Arc<Self>, rt: &tokio::runtime::Handle) {
        let (now_muted, has_radio) = {
            let mut st = self.state.lock();
            if st.radio.is_none() {
                return;
            }
            st.muted = !st.muted;
            (st.muted, true)
        };
        if !has_radio {
            return;
        }
        if now_muted {
            self.abort_network_keep_session(RadioStatus::Paused);
        } else {
            self.restart_stream(rt);
        }
    }

    pub fn retry(self: &Arc<Self>, rt: &tokio::runtime::Handle) {
        {
            let mut st = self.state.lock();
            if st.radio.is_none() {
                return;
            }
            st.muted = false;
        }
        self.restart_stream(rt);
    }

    pub fn tune(
        self: &Arc<Self>,
        rt: &tokio::runtime::Handle,
        room_id: String,
        room_name: String,
        radio: RadioState,
        explicit_user: bool,
    ) {
        let need_start = {
            let mut st = self.state.lock();
            if explicit_user {
                st.opted_out_rooms.remove(&room_id);
                st.muted = false;
                st.optimistic_target = Some((radio.url.clone(), Instant::now() + Duration::from_secs(3)));
            } else if st.opted_out_rooms.contains(&room_id) {
                return;
            }
            let url_changed = st.radio.as_ref().map(|r| r.url.as_str()) != Some(radio.url.as_str());
            st.room_id = Some(room_id);
            st.room_name = room_name;
            st.radio = Some(radio);
            if url_changed {
                st.now_playing = None;
            }
            url_changed
                || explicit_user
                || matches!(st.status, RadioStatus::Idle | RadioStatus::Error | RadioStatus::Paused)
        };
        if need_start {
            self.restart_stream(rt);
        }
    }

    pub fn sync_rooms(
        self: &Arc<Self>,
        rt: &tokio::runtime::Handle,
        channels: &[Channel],
        active_voice_channel: Option<&str>,
    ) {
        let action = {
            let mut st = self.state.lock();
            let prev_voice = st.last_voice_channel.clone();
            let voice_changed = prev_voice.as_deref() != active_voice_channel;
            st.last_voice_channel = active_voice_channel.map(str::to_string);

            if let Some(cur_rid) = st.room_id.clone() {
                let cur_ch = channels.iter().find(|c| c.id == cur_rid);
                let Some(ch) = cur_ch else {
                    drop(st);
                    self.stop_internal(false);
                    return;
                };
                // Hold optimistic start/switch until the server echoes the exact target URL
                // (prevents killing playback OR bouncing back to the previous station before server echo arrives).
                if let Some((expected_url, until)) = st.optimistic_target.clone() {
                    if Instant::now() < until {
                        if ch.radio.as_ref().map(|r| r.url.as_str()) == Some(expected_url.as_str()) {
                            st.optimistic_target = None;
                        } else {
                            return;
                        }
                    } else {
                        st.optimistic_target = None;
                    }
                }
                let Some(live_radio) = ch.radio.clone() else {
                    drop(st);
                    self.stop_internal(false);
                    return;
                };
                // Only react to actual voice-channel transitions (not steady-state frames), so listening to
                // Room B while in voice in Room A keeps playing cleanly until you switch voice rooms.
                // Leaving the radio's own voice room (disconnecting from voice or switching away) stops playback cleanly.
                // Strictly opt-in: never auto-tune another room's radio without an explicit click on "Listen".
                if voice_changed && active_voice_channel != Some(cur_rid.as_str()) {
                    if prev_voice.as_deref() == Some(cur_rid.as_str()) {
                        drop(st);
                        self.stop_internal(false);
                        return;
                    } else {
                        None
                    }
                } else {
                    let url_changed =
                        st.radio.as_ref().map(|r| r.url.as_str()) != Some(live_radio.url.as_str());
                    if url_changed {
                        // Only auto-follow curated presets; switching to a custom third-party URL requires
                        // an explicit click on "Listen" so listener IPs are never leaked silently.
                        if find_radio_preset(&live_radio.url).is_none() {
                            drop(st);
                            self.stop_internal(false);
                            return;
                        }
                        st.room_name = ch.name.clone();
                        st.radio = Some(live_radio);
                        st.now_playing = None;
                        Some(!st.muted)
                    } else {
                        st.room_name = ch.name.clone();
                        st.radio = Some(live_radio);
                        None
                    }
                }
            } else {
                // Strictly opt-in: never auto-tune any room's radio when joining voice, switching rooms, or peeking.
                None
            }
        };
        if action == Some(true) {
            self.restart_stream(rt);
        }
    }

    pub fn disconnect_local(&self) {
        self.stop_internal(true);
    }

    pub fn stop_room(&self, room_id: &str) {
        let should_stop = {
            let mut st = self.state.lock();
            st.opted_out_rooms.remove(room_id);
            st.room_id.as_deref() == Some(room_id)
        };
        if should_stop {
            self.stop_internal(false);
        }
    }

    pub fn stop_all(&self) {
        {
            let mut st = self.state.lock();
            st.opted_out_rooms.clear();
        }
        self.stop_internal(false);
    }

    fn stop_internal(&self, record_opt_out: bool) {
        {
            let mut st = self.state.lock();
            if record_opt_out {
                if let Some(rid) = st.room_id.clone() {
                    st.opted_out_rooms.insert(rid);
                }
            }
            st.generation = st.generation.wrapping_add(1);
            self.generation.store(st.generation, Ordering::Release);
            if let Some(tx) = st.cancel_tx.take() {
                let _ = tx.send(true);
            }
            st.room_id = None;
            st.room_name.clear();
            st.radio = None;
            st.optimistic_target = None;
            st.muted = false;
            st.status = RadioStatus::Idle;
            st.now_playing = None;
            st.primed = false;
            st.fade_in_pos = 0;
        }
        self.ring.lock().clear();
    }

    fn abort_network_keep_session(&self, next_status: RadioStatus) {
        {
            let mut st = self.state.lock();
            st.generation = st.generation.wrapping_add(1);
            self.generation.store(st.generation, Ordering::Release);
            if let Some(tx) = st.cancel_tx.take() {
                let _ = tx.send(true);
            }
            st.status = next_status;
            st.primed = false;
            st.fade_in_pos = 0;
        }
        self.ring.lock().clear();
    }

    fn restart_stream(self: &Arc<Self>, rt: &tokio::runtime::Handle) {
        let (session_gen, url, cancel_rx) = {
            let mut st = self.state.lock();
            let Some(url) = st.radio.as_ref().map(|r| r.url.clone()) else {
                return;
            };
            st.generation = st.generation.wrapping_add(1);
            self.generation.store(st.generation, Ordering::Release);
            if let Some(old) = st.cancel_tx.take() {
                let _ = old.send(true);
            }
            let (tx, rx) = watch::channel(false);
            st.cancel_tx = Some(tx);
            st.status = RadioStatus::Connecting;
            st.primed = false;
            st.fade_in_pos = 0;
            (st.generation, url, rx)
        };
        self.ring.lock().clear();
        self.notify_activity();

        let player = self.clone();
        rt.spawn(async move {
            run_radio_session(player, session_gen, url, cancel_rx).await;
        });
    }

    /// Real-time lock-free-friendly pull into `cpal` 48 kHz stereo output (`try_lock`, never blocks).
    /// When `deafened` is true, frames are still drained so playback stays at the live edge on undeafen.
    pub fn pull_stereo(&self, out_l: &mut [f32], out_r: &mut [f32], deafened: bool) {
        let n = out_l.len().min(out_r.len());
        if n == 0 {
            return;
        }
        let Some(mut st) = self.state.try_lock() else {
            return;
        };
        if st.muted || !matches!(st.status, RadioStatus::Playing | RadioStatus::Connecting) {
            return;
        }
        let Some(mut ring) = self.ring.try_lock() else {
            return;
        };
        if !st.primed {
            if ring.len() < PRIME_FRAMES {
                return;
            }
            st.primed = true;
            st.fade_in_pos = 0;
            if st.status == RadioStatus::Connecting {
                st.status = RadioStatus::Playing;
            }
        }
        let gain = if deafened || st.volume <= 0.001 {
            0.0
        } else {
            st.volume.clamp(0.0, 1.0).powf(1.5) * 0.72
        };
        let mut fade = st.fade_in_pos;
        let mut underran = false;
        for i in 0..n {
            if let Some((l, r)) = ring.pop_front() {
                let env = if fade < FADE_IN_FRAMES {
                    let e = fade as f32 / FADE_IN_FRAMES as f32;
                    fade += 1;
                    e
                } else {
                    1.0
                };
                let g = gain * env;
                out_l[i] = l * g;
                out_r[i] = r * g;
            } else {
                underran = true;
                break;
            }
        }
        st.fade_in_pos = fade;
        if underran && ring.is_empty() {
            st.primed = false;
            st.fade_in_pos = 0;
            if st.status == RadioStatus::Playing {
                st.status = RadioStatus::Connecting;
            }
        }
    }

    fn is_current(&self, session_gen: u64) -> bool {
        self.generation.load(Ordering::Acquire) == session_gen
    }

    fn push_resampled_batch(&self, session_gen: u64, batch: &[(f32, f32)]) -> bool {
        if batch.is_empty() {
            return true;
        }
        loop {
            if !self.is_current(session_gen) {
                return false;
            }
            {
                let mut ring = self.ring.lock();
                if ring.len() < BACKPRESSURE_FRAMES {
                    for &frame in batch {
                        if ring.len() >= MAX_RING_FRAMES {
                            ring.pop_front();
                        }
                        ring.push_back(frame);
                    }
                    return true;
                }
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

#[cfg(test)]
mod tests;
