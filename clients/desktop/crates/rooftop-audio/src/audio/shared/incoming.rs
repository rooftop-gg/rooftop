//! Puts the sound that arrives from friends and shared screens in their queues.

use std::{collections::HashSet, sync::atomic::Ordering, time::Instant};

use crate::audio::peer::{
    PeerVoice,
    buffer::{
        MAX_PEER_BUFFER_SAMPLES, PEER_PREBUFFER_FRAMES, PEER_REPRIME_SILENCE_FRAMES,
        PEER_TRIM_FRAMES, PeerAudioBuf,
    },
    speaking::is_loud,
};
use rooftop_core::store::ListenPrefs;
use super::AudioShared;

impl AudioShared {
    pub fn set_watched_streams(&self, watched: HashSet<String>) {
        let mut smixer = self.screen_mixer.lock();
        smixer.retain(|peer_id, _| watched.contains(peer_id));
        drop(smixer);
        *self.watched_streams.lock() = watched;
    }

    pub fn set_peer_listen(&self, peer_id: &str, prefs: ListenPrefs) {
        self.peer_listen.lock().insert(peer_id.to_string(), prefs);
    }

    pub fn get_peer_listen(&self, peer_id: &str) -> ListenPrefs {
        self.peer_listen
            .lock()
            .get(peer_id)
            .cloned()
            .unwrap_or_default()
    }

    /// Effective remote peer pre-buffer (frames at 48 kHz): at least 40 ms (`PEER_PREBUFFER_FRAMES`)
    /// and never smaller than the observed hardware speaker callback size, preventing immediate
    /// first-callback underruns on 20 ms Linux (`Fixed(960)`) or 10.67 ms macOS (`512`) streams.
    pub(super) fn effective_prebuffer_frames(&self) -> usize {
        let cb = self.max_callback_frames.load(Ordering::Relaxed);
        PEER_PREBUFFER_FRAMES.max(cb)
    }

    /// Effective remote peer playout FIFO cap (frames at 48 kHz), scaled above any observed Linux
    /// ALSA/PipeWire callback size so large periods can never starve or trim away remote speech.
    fn effective_max_peer_frames(&self) -> usize {
        let cb = self.max_callback_frames.load(Ordering::Relaxed);
        MAX_PEER_BUFFER_SAMPLES.max(cb.saturating_mul(3))
    }

    fn effective_trim_peer_frames(&self) -> usize {
        let cb = self.max_callback_frames.load(Ordering::Relaxed);
        PEER_TRIM_FRAMES.max(cb.saturating_mul(2))
    }

    pub(super) fn effective_reprime_silence_frames(&self) -> usize {
        let cb = self.max_callback_frames.load(Ordering::Relaxed);
        PEER_REPRIME_SILENCE_FRAMES.max(cb.saturating_add(PEER_REPRIME_SILENCE_FRAMES))
    }

    pub fn push_remote_pcm(
        &self,
        peer_id: &str,
        samples: &[i16],
        src_rate: u32,
        src_channels: u32,
        is_screen_audio: bool,
    ) {
        if samples.is_empty() {
            return;
        }
        let ch = src_channels.max(1) as usize;
        if is_screen_audio {
            if !self.watched_streams.lock().contains(peer_id) {
                return;
            }
            let mut smixer = self.screen_mixer.lock();
            let buf = smixer.entry(peer_id.to_string()).or_default();
            buf.push(samples, src_rate, ch);
            self.trim(buf);
        } else {
            // Before the lock: the loudspeaker waits for it.
            let loud = is_loud(samples);
            let mut mixer = self.mixer.lock();
            let PeerVoice { buf, speaking, .. } = mixer.entry(peer_id.to_string()).or_default();
            speaking.hear(loud, Instant::now());
            buf.push(samples, src_rate, ch);
            self.trim(buf);
        }
        let peak = samples.iter().map(|s| s.saturating_abs() as u32).max().unwrap_or(0);
        self.remote_peak_pcm.fetch_max(peak, Ordering::Relaxed);
        self.frames_recv.fetch_add(1, Ordering::Relaxed);
        self.wake_output();
    }

    /// The friends whose voice arrives now, or did a moment ago.
    pub fn who_is_speaking(&self) -> HashSet<String> {
        let now = Instant::now();
        let mixer = self.mixer.lock();
        mixer.iter().filter(|(_, p)| p.speaking.is_on(now)).map(|(id, _)| id.clone()).collect()
    }

    /// Too much sound is waiting: the friend would be heard late.
    fn trim<const CH: usize>(&self, buf: &mut PeerAudioBuf<CH>) {
        if buf.frames() > self.effective_max_peer_frames() {
            let dropped = buf.trim_crossfade(self.effective_trim_peer_frames());
            self.peer_trim_events.fetch_add(1, Ordering::Relaxed);
            self.peer_trim_samples.fetch_add(dropped as u64, Ordering::Relaxed);
        }
    }

    pub fn remove_peer(&self, peer_id: &str) {
        self.mixer.lock().remove(peer_id);
        self.screen_mixer.lock().remove(peer_id);
    }

    pub fn remove_peer_mic(&self, peer_id: &str) {
        self.mixer.lock().remove(peer_id);
    }

    pub fn remove_peer_screen_audio(&self, peer_id: &str) {
        self.screen_mixer.lock().remove(peer_id);
    }

    pub fn clear_mixer(&self) {
        self.clear_playback_buffers();
    }

    pub fn clear_playback_buffers(&self) {
        self.mixer.lock().clear();
        self.screen_mixer.lock().clear();
    }
}
