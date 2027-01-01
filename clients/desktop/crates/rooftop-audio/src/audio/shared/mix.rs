//! Adds up everything the speaker plays: friends, shared screens, sounds, clips and radio.

use std::{
    array::from_fn,
    collections::HashMap,
    sync::{atomic::Ordering, mpsc::SyncSender},
};

use crate::audio::{FRAME_SAMPLES, SAMPLE_RATE, level::SoftLimiter};
use rooftop_core::store::ListenPrefs;
use super::{AudioShared, own_voice::{HEAR_SELF_DELAY_SAMPLES, SHARE_CLIP_FIRST}};

type Stereo = [Vec<f32>; 2];

/// Reusable pre-allocated buffers owned by the real-time speaker callback thread so
/// `pull_mixed_block` performs ZERO heap allocations on steady-state callbacks.
pub struct OutputScratch {
    voices: Vec<f32>,
    /// The same, without the friends who do not want to be in recordings or clips.
    clip_voices: Vec<f32>,
    screens: Stereo,
    /// Shared screen audio without peers who opted out of recordings and clips.
    clip_screens: Stereo,
    cues: Vec<f32>,
    clip: Stereo,
    radio: Stereo,
    radio_duck: f32,
    hear_self: Vec<f32>,
    mic_rec: Vec<f32>,
    last_mic_rec: f32,
    share: Vec<f32>,
    share_plays: bool,
    recording: Vec<f32>,
    clip_recording: Vec<f32>,
    limiter: SoftLimiter,
    far_end: FarEnd,
}

impl Default for OutputScratch {
    fn default() -> Self {
        let buf = || Vec::with_capacity(2048);
        let stereo = || [buf(), buf()];
        Self {
            voices: buf(),
            clip_voices: buf(),
            screens: stereo(),
            clip_screens: stereo(),
            cues: buf(),
            clip: stereo(),
            radio: stereo(),
            radio_duck: 1.0,
            hear_self: buf(),
            mic_rec: buf(),
            last_mic_rec: 0.0,
            share: buf(),
            share_plays: false,
            recording: buf(),
            clip_recording: buf(),
            limiter: SoftLimiter::default(),
            far_end: FarEnd { chunk: [0; FRAME_SAMPLES], len: 0 },
        }
    }
}

impl OutputScratch {
    /// Silence everywhere, for a block of `n` frames.
    fn start(&mut self, n: usize) {
        let Self { voices, clip_voices, screens, clip_screens, cues, clip, radio, hear_self, mic_rec, share, .. } = self;
        for buf in [voices, clip_voices, cues, hear_self, mic_rec, share]
            .into_iter()
            .chain(screens)
            .chain(clip_screens)
            .chain(clip)
            .chain(radio)
        {
            buf.clear();
            buf.resize(n, 0.0);
        }
        self.recording.clear();
        self.clip_recording.clear();
    }
}

/// What the speaker plays, handed to the echo canceller 10 ms at a time.
struct FarEnd {
    chunk: [i16; FRAME_SAMPLES],
    len: usize,
}

impl FarEnd {
    #[inline]
    fn push(&mut self, sample: f32, tx: Option<&SyncSender<[i16; FRAME_SAMPLES]>>) {
        let Some(tx) = tx else {
            self.len = 0;
            return;
        };
        self.chunk[self.len] = (sample * 32767.0) as i16;
        self.len += 1;
        if self.len >= FRAME_SAMPLES {
            let _ = tx.try_send(self.chunk);
            self.len = 0;
        }
    }
}

/// Rounds off the loudest moments of a recording.
#[inline]
fn soft_ceiling(s: f32) -> f32 {
    let a = s.abs();
    if a > 0.85 { s.signum() * (0.85 + 0.14 * ((a - 0.85) / 0.14).tanh()) } else { s }
}

impl AudioShared {
    /// Mix a full block of 48 kHz stereo frames (`out_l.len() == out_r.len()`) with ZERO heap
    /// allocations (using caller-owned `OutputScratch`), smooth jitter underrun recovery (never
    /// re-priming on 1-2 ms clock drift), stereo screen audio, transparent soft-knee limiting
    /// (matching Electron's `DynamicsCompressorNode`), and non-blocking AEC3 far-end reference push.
    pub fn pull_mixed_block(&self, out_l: &mut [f32], out_r: &mut [f32], scratch: &mut OutputScratch) {
        let n = out_l.len().min(out_r.len());
        if n == 0 {
            return;
        }
        // Track observed callback size (capped at 1 s) so large Linux ALSA periods never starve
        // remote voice buffers via premature trim or re-prime resets.
        self.max_callback_frames
            .fetch_max(n.min(SAMPLE_RATE as usize), Ordering::Relaxed);
        let deafened = self.is_deafened();
        scratch.start(n);
        {
            let prefs = self.peer_listen.lock();
            self.add_voices(n, &prefs, deafened, scratch);
            self.add_screens(n, &prefs, deafened, scratch);
        }
        self.sounds.pull_block(&mut scratch.cues);
        let [clip_l, clip_r] = &mut scratch.clip;
        self.sounds.pull_clip_stereo(clip_l, clip_r);
        if deafened {
            clip_l.fill(0.0);
            clip_r.fill(0.0);
        }
        let [radio_l, radio_r] = &mut scratch.radio;
        self.sounds.pull_radio_stereo(radio_l, radio_r, deafened);
        let capturing = self.recorder.is_capturing();
        self.add_own_voice(capturing, scratch);
        self.add_own_share(scratch);
        self.sum_up(out_l, out_r, capturing, scratch);
        if capturing {
            self.recorder
                .push_mixed_blocks(&scratch.recording, &scratch.clip_recording);
        }
    }

    /// Whether the speaker is needed: something plays, or may at any moment. A call keeps it, even silent: its first
    /// word must not wait, and the echo canceller listens to it.
    pub(crate) fn has_something_to_play(&self) -> bool {
        self.is_live_call_active()
            || self.hear_self.load(Ordering::Relaxed)
            || self.far_end_tx.lock().is_some()
            || self.recorder.is_recording()
            || self.sounds.has_something_to_play()
            || !self.mixer.lock().is_empty()
            || !self.screen_mixer.lock().is_empty()
    }

    fn add_voices(
        &self,
        n: usize,
        prefs: &HashMap<String, ListenPrefs>,
        deafened: bool,
        scratch: &mut OutputScratch,
    ) {
        let (prebuffer, silence) =
            (self.effective_prebuffer_frames(), self.effective_reprime_silence_frames());
        let silenced = self.silenced_peers.lock();
        let no_clips = self.recorder.try_lock_no_clips_peers();
        for (peer_id, peer) in self.mixer.lock().iter_mut() {
            if !peer.buf.is_ready(prebuffer) {
                continue;
            }
            let waiting = peer.buf.frames();
            self.peer_min_buf_frames.fetch_min(waiting, Ordering::Relaxed);
            self.peer_max_buf_frames.fetch_max(waiting, Ordering::Relaxed);
            let pref = prefs.get(peer_id);
            let in_clips = !no_clips.as_ref().is_some_and(|s| s.contains(peer_id));
            let gain = pref.map_or(1.0, |p| p.volume).clamp(0.0, 2.0);
            let leveler = &mut peer.leveler;
            let ran_out = peer.buf.play(
                n,
                prebuffer,
                silence,
                deafened
                    || pref.is_some_and(|p| p.muted)
                    || silenced.contains(peer_id),
                |[v]| [leveler.process_sample(v) * gain],
                |i, [v]| {
                    scratch.voices[i] += v;
                    if in_clips {
                        scratch.clip_voices[i] += v;
                    }
                },
            );
            self.count_underruns(ran_out);
        }
    }

    fn add_screens(
        &self,
        n: usize,
        prefs: &HashMap<String, ListenPrefs>,
        deafened: bool,
        scratch: &mut OutputScratch,
    ) {
        let (prebuffer, silence) =
            (self.effective_prebuffer_frames(), self.effective_reprime_silence_frames());
        let watched = self.watched_streams.lock();
        let no_clips = self.recorder.try_lock_no_clips_peers();
        for (peer_id, buf) in self.screen_mixer.lock().iter_mut() {
            if !watched.contains(peer_id) {
                buf.clear();
                continue;
            }
            if !buf.is_ready(prebuffer) {
                continue;
            }
            let pref = prefs.get(peer_id);
            let in_clips = !no_clips.as_ref().is_some_and(|s| s.contains(peer_id));
            let gain = pref.map_or(1.0, |p| p.screen_volume).clamp(0.0, 2.0);
            let ran_out = buf.play(
                n,
                prebuffer,
                silence,
                deafened || pref.is_some_and(|p| p.screen_muted),
                |frame| frame.map(|v| v * gain),
                |i, [l, r]| {
                    scratch.screens[0][i] += l;
                    scratch.screens[1][i] += r;
                    if in_clips {
                        scratch.clip_screens[0][i] += l;
                        scratch.clip_screens[1][i] += r;
                    }
                },
            );
            self.count_underruns(ran_out);
        }
    }

    fn count_underruns(&self, (events, frames): (u64, u64)) {
        if frames > 0 {
            self.peer_underrun_events.fetch_add(events, Ordering::Relaxed);
            self.peer_underrun_samples.fetch_add(frames, Ordering::Relaxed);
        }
    }

    /// Our own voice, heard late when testing the microphone, and kept for the recordings.
    fn add_own_voice(&self, capturing: bool, scratch: &mut OutputScratch) {
        if self.hear_self.load(Ordering::Relaxed) {
            let mut q = self.hear_self_buf.lock();
            if q.len() >= HEAR_SELF_DELAY_SAMPLES {
                scratch.hear_self.fill_with(|| q.pop_front().unwrap_or(0.0));
            }
        }
        if !capturing {
            scratch.last_mic_rec = 0.0;
            return;
        }
        let mut q = self.mic_rec_buf.try_lock();
        let last = &mut scratch.last_mic_rec;
        scratch.mic_rec.fill_with(|| {
            *last = q.as_mut().and_then(|q| q.pop_front()).unwrap_or(*last * 0.992);
            *last
        });
    }

    /// Sound of our own share, mixed into clips only (never looped back to speakers).
    fn add_own_share(&self, scratch: &mut OutputScratch) {
        let Some(mut q) = self.share_clip_buf.try_lock() else { return };
        if !scratch.share_plays && q.len() < SHARE_CLIP_FIRST.max(scratch.share.len()) {
            return;
        }
        let there = q.len().min(scratch.share.len());
        for (to, from) in scratch.share.iter_mut().zip(q.drain(..there)) {
            *to = from;
        }
        scratch.share_plays = there == scratch.share.len();
    }

    /// The final sum: for the speaker, the echo canceller and the recordings.
    fn sum_up(&self, out_l: &mut [f32], out_r: &mut [f32], capturing: bool, scratch: &mut OutputScratch) {
        let master = self.master_volume_pct.load(Ordering::Relaxed) as f32 / 100.0;
        let mut env = self.speaker_rms_x1000.load(Ordering::Relaxed) as f32 / 1000.0;
        let far_end_tx = self.far_end_tx.try_lock();
        let far_end_tx = far_end_tx.as_ref().and_then(|g| g.as_ref().map(|(_, tx)| tx));

        for (i, (out_l, out_r)) in out_l.iter_mut().zip(out_r).enumerate() {
            let (cue, own) = (scratch.cues[i], scratch.hear_self[i]);
            let clip = [scratch.clip[0][i], scratch.clip[1][i]];
            let screen = [scratch.screens[0][i], scratch.screens[1][i]];
            let with_screen = |voices: f32| screen.map(|s| (voices + s) * master);
            let far = with_screen(scratch.voices[i]);

            // The radio steps back while someone speaks.
            let target_duck = if scratch.voices[i].abs() > 0.012 { 0.62 } else { 1.0 };
            let duck_alpha = if target_duck < scratch.radio_duck { 0.00055 } else { 0.00004 };
            scratch.radio_duck += (target_duck - scratch.radio_duck) * duck_alpha;
            let radio = [scratch.radio[0][i], scratch.radio[1][i]].map(|s| s * scratch.radio_duck);

            let [raw_l, raw_r] = from_fn(|c| far[c] + cue + clip[c] + radio[c] + own);
            let (l, r) = scratch.limiter.process_stereo(raw_l, raw_r);
            (*out_l, *out_r) = (l, r);

            let mono = |far: [f32; 2], radio: [f32; 2]| {
                ((far[0] + far[1] + clip[0] + clip[1] + radio[0] + radio[1]) * 0.5 + cue).clamp(-1.0, 1.0)
            };
            // What was played, never with our own voice: the echo canceller would remove it.
            let played = |radio| if own == 0.0 { (l + r) * 0.5 } else { mono(far, radio) };
            scratch.far_end.push(played(radio), far_end_tx);

            let far_abs = far[0].abs().max(far[1].abs()).min(1.0);
            let alpha = if far_abs > env { 0.04 } else { 0.002 };
            env += alpha * (far_abs - env);

            if capturing {
                let mic = scratch.mic_rec[i];
                let clip_screen = [scratch.clip_screens[0][i], scratch.clip_screens[1][i]];
                let clip_far = clip_screen.map(|s| (scratch.clip_voices[i] + s) * master);
                scratch.recording.push(soft_ceiling(mono(clip_far, [0.0; 2]) + mic));
                scratch.clip_recording.push(soft_ceiling(mono(clip_far, radio) + mic + scratch.share[i]));
            }
        }
        self.speaker_rms_x1000
            .store((env * 1000.0) as u32, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::SAMPLE_RATE;
    use std::collections::HashSet;

    use crate::{
        audio::peer::buffer::{PEER_PREBUFFER_FRAMES, PeerAudioBuf},
        recorder::CallRecorder, sounds::SoundPlayer,
    };

    #[test]
    fn the_speaker_is_needed_by_each_sound_until_it_ends() {
        let recorder = CallRecorder::new(true, 30);
        let shared = AudioShared::new(false, SoundPlayer::new(), recorder.clone());
        let mut scratch = OutputScratch::default();
        let mut play = |blocks: usize| {
            for _ in 0..blocks {
                let (mut l, mut r) = ([0.0; 480], [0.0; 480]);
                shared.pull_mixed_block(&mut l, &mut r, &mut scratch);
            }
        };
        assert!(!shared.has_something_to_play(), "nothing plays, clips kept or not");

        shared.sounds.play_cue("message", 1.0);
        assert!(shared.has_something_to_play(), "a message sounds");
        play(1_000);
        assert!(!shared.has_something_to_play(), "it sounded");

        shared.sounds.play_soundbox_pcm(&[9_000; 48_000], 1.0);
        assert!(shared.has_something_to_play(), "the soundbox");
        play(1_000);
        assert!(!shared.has_something_to_play());

        shared.hear_self.store(true, Ordering::Relaxed);
        assert!(shared.has_something_to_play(), "one tries one's microphone");
        shared.hear_self.store(false, Ordering::Relaxed);

        shared.live_call_count.fetch_add(1, Ordering::AcqRel);
        assert!(shared.has_something_to_play(), "a call, even silent");
        shared.live_call_count.fetch_sub(1, Ordering::AcqRel);

        shared.push_remote_pcm("ana", &[9_000; 480], 48_000, 1, false);
        assert!(shared.has_something_to_play(), "someone's voice waits");
        shared.clear_mixer();

        recorder.start_recording();
        assert!(shared.has_something_to_play(), "a recording goes at the pace of the speaker");
        recorder.take_session_for_save();
        assert!(!shared.has_something_to_play());
    }

    #[test]
    fn the_sound_of_our_share_is_in_clips_and_never_played_to_us() {
        let clips = CallRecorder::new(true, 30);
        let shared = AudioShared::new(false, SoundPlayer::new(), clips.clone());
        let mut scratch = OutputScratch::default();
        let mut heard = 0.0f32;
        for _ in 0..50 {
            shared.push_share_clip(&[8_000; 960]);
            let (mut l, mut r) = ([0.0; 480], [0.0; 480]);
            shared.pull_mixed_block(&mut l, &mut r, &mut scratch);
            heard = l.iter().chain(&r).fold(heard, |m, v| m.max(v.abs()));
        }
        assert_eq!(heard, 0.0, "the app that makes it is heard already");
        let kept = clips.snapshot_kept();
        let loud = kept.iter().filter(|s| (7_900..8_100).contains(*s)).count();
        assert!(loud >= 45 * 480, "{loud} of {}", kept.len());
        clips.set_clip_config(false, 30);
        shared.push_share_clip(&[8_000; 960]);
        assert!(shared.share_clip_buf.lock().is_empty(), "nothing is kept with clips off");
    }

    #[test]
    fn a_blocked_voice_is_silent_and_comes_back_at_the_volume_chosen_for_it() {
        let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
        shared.set_peer_listen("theo", ListenPrefs { volume: 0.5, ..ListenPrefs::default() });
        let chunk = vec![9000; PEER_PREBUFFER_FRAMES];
        let peak = || {
            shared.clear_playback_buffers();
            shared.push_remote_pcm("theo", &chunk, SAMPLE_RATE, 1, false);
            let (mut l, mut r) = ([0.0; 256], [0.0; 256]);
            shared.pull_mixed_block(&mut l, &mut r, &mut OutputScratch::default());
            l.iter().fold(0.0f32, |max, v| max.max(v.abs()))
        };
        let before = peak();
        assert!(before > 0.0);
        shared.silenced_peers.lock().insert("theo".into());
        assert_eq!(peak(), 0.0);
        assert_eq!(shared.get_peer_listen("theo").volume, 0.5);
        shared.silenced_peers.lock().clear();
        assert_eq!(peak(), before);
    }

    #[test]
    fn screen_audio_mixer_respects_watched_streams_and_preserves_stereo() {
        let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
        // Unwatched stream must NOT be queued or played.
        let stereo_chunk: Vec<i16> = (0..PEER_PREBUFFER_FRAMES)
            .flat_map(|_| [12_000i16, -6_000i16])
            .collect();
        shared.push_remote_pcm("heri", &stereo_chunk, SAMPLE_RATE, 2, true);
        let mut l = vec![0.0f32; 256];
        let mut r = vec![0.0f32; 256];
        let mut scratch = OutputScratch::default();
        shared.pull_mixed_block(&mut l, &mut r, &mut scratch);
        assert!(l.iter().all(|&x| x == 0.0) && r.iter().all(|&x| x == 0.0));

        // Once watched, stereo L/R channels play cleanly and scale by master volume.
        let mut watched = HashSet::new();
        watched.insert("heri".to_string());
        shared.set_watched_streams(watched);
        shared.push_remote_pcm("heri", &stereo_chunk, SAMPLE_RATE, 2, true);
        shared.pull_mixed_block(&mut l, &mut r, &mut scratch);
        assert!(l[0] > 0.25 && r[0] < -0.10, "expected stereo L>0 R<0, got l={} r={}", l[0], r[0]);
    }

    #[test]
    fn large_linux_alsa_callbacks_never_starve_or_reprime_remote_voice() {
        let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
        let mut scratch = OutputScratch::default();
        // Simulate a large Linux ALSA/Pulse period (8192 frames = ~170 ms > old 7200-frame cap).
        let cb_frames = 8192usize;
        let mut l = vec![0.0f32; cb_frames];
        let mut r = vec![0.0f32; cb_frames];
        // First silent callback records the observed callback size.
        shared.pull_mixed_block(&mut l, &mut r, &mut scratch);

        // Push 8192 frames of remote speech in realistic 480-sample (10 ms) WebRTC chunks.
        let chunk = vec![10_000i16; FRAME_SAMPLES];
        for _ in 0..18 {
            shared.push_remote_pcm("heri", &chunk, SAMPLE_RATE, 1, false);
        }
        // Pull a full 8192-frame callback: EVERY single sample must contain continuous remote audio
        // (previously MAX_PEER_BUFFER_SAMPLES=7200 trimmed back to 2400, starving >70% of the block).
        shared.pull_mixed_block(&mut l, &mut r, &mut scratch);
        let audible = l.iter().filter(|&&v| v > 0.15).count();
        assert_eq!(
            audible, cb_frames,
            "large ALSA callback must deliver full remote voice without trim starvation (audible={audible}/{cb_frames})"
        );
    }

    #[test]
    fn linux_20ms_and_macos_512_speaker_callbacks_have_zero_startup_or_jitter_underruns() {
        for &(cb_frames, label) in &[(960usize, "Linux 20ms"), (512usize, "macOS 512")] {
            let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
            let mut scratch = OutputScratch::default();
            let mut l = vec![0.0f32; cb_frames];
            let mut r = vec![0.0f32; cb_frames];
            // Prime observed callback size on initial silent callback.
            shared.pull_mixed_block(&mut l, &mut r, &mut scratch);

            let chunk = vec![9_000i16; FRAME_SAMPLES];
            let mut pushed = 0usize;
            let mut pulled = 0usize;
            // Simulate 2 seconds of remote speech arriving in realistic jittery 10 ms software-timer
            // bursts (alternating 0, 2, 1, 1 frames per 10 ms slot, ±10 ms jitter).
            let mut tick = 0usize;
            while pulled < SAMPLE_RATE as usize * 2 {
                // Push ~cb_frames worth of 10 ms frames with realistic burst jitter.
                while pushed < pulled + PEER_PREBUFFER_FRAMES + 480 {
                    shared.push_remote_pcm("peer1", &chunk, SAMPLE_RATE, 1, false);
                    pushed += FRAME_SAMPLES;
                }
                // Occasionally pull an extra callback early to simulate ±10 ms timer jitter.
                shared.pull_mixed_block(&mut l, &mut r, &mut scratch);
                pulled += cb_frames;
                if tick % 7 == 3 {
                    shared.pull_mixed_block(&mut l, &mut r, &mut scratch);
                    pulled += cb_frames;
                }
                tick += 1;
            }
            assert_eq!(
                shared.peer_underrun_events.load(Ordering::Relaxed),
                0,
                "{label}: 40 ms callback-aware prebuffer must produce ZERO underruns under ±10 ms jitter"
            );
            assert_eq!(
                shared.peer_trim_events.load(Ordering::Relaxed),
                0,
                "{label}: nominal stream must produce ZERO trims"
            );
        }
    }

    #[test]
    fn micro_asrc_absorbs_clock_drift_without_trims_or_underruns_and_trim_crossfades_cleanly() {
        // 1. Simulate +2000 ppm (+0.2%) faster sender clock over 40 seconds (would overflow by
        //    80 ms -> trim without ASRC; with ±0.4% micro-ASRC, stays locked with zero trims/underruns).
        let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
        let mut scratch = OutputScratch::default();
        let cb = 960usize;
        let mut l = vec![0.0f32; cb];
        let mut r = vec![0.0f32; cb];
        shared.pull_mixed_block(&mut l, &mut r, &mut scratch);

        let mut phase = 0usize;
        let mut make_sine = |n: usize| -> Vec<i16> {
            (0..n)
                .map(|_| {
                    let t = phase as f32 / SAMPLE_RATE as f32;
                    phase += 1;
                    ((2.0 * std::f32::consts::PI * 440.0 * t).sin() * 12_000.0) as i16
                })
                .collect()
        };
        // Initial prebuffer
        for _ in 0..5 {
            let f = make_sine(FRAME_SAMPLES);
            shared.push_remote_pcm("drift", &f, SAMPLE_RATE, 1, false);
        }
        // Push 480 frames every 10 ms, plus 1 extra 480-frame chunk every 250 callbacks (+0.2% faster)
        for step in 0..2000usize {
            let f1 = make_sine(FRAME_SAMPLES);
            let f2 = make_sine(FRAME_SAMPLES);
            shared.push_remote_pcm("drift", &f1, SAMPLE_RATE, 1, false);
            shared.push_remote_pcm("drift", &f2, SAMPLE_RATE, 1, false);
            if step > 0 && step % 250 == 0 {
                let extra = make_sine(FRAME_SAMPLES);
                shared.push_remote_pcm("drift", &extra, SAMPLE_RATE, 1, false);
            }
            shared.pull_mixed_block(&mut l, &mut r, &mut scratch);
        }
        assert_eq!(
            shared.peer_underrun_events.load(Ordering::Relaxed),
            0,
            "ASRC must absorb +2000 ppm drift with zero underruns"
        );
        assert_eq!(
            shared.peer_trim_events.load(Ordering::Relaxed),
            0,
            "ASRC must absorb +2000 ppm drift with zero overflow trims"
        );

        // 2. Verify forced overflow trim crossfades cleanly with ZERO step click discontinuity.
        let mut buf = PeerAudioBuf::<1>::default();
        // First 6000 samples at +20000, next 4000 samples at -20000 (worst-case opposite polarity step).
        for _ in 0..6000 {
            buf.samples.push_back(20_000);
        }
        for _ in 0..4000 {
            buf.samples.push_back(-20_000);
        }
        let dropped = buf.trim_crossfade(2400);
        assert_eq!(dropped, 7600);
        assert_eq!(buf.samples.len(), 2400);
        // Without crossfade, sample[0] would jump directly from +20000 to -20000 (delta = 40000).
        // With 480-sample crossfade, max adjacent step across the splice is <= 100!
        let mut max_step = 0i32;
        let mut prev = 20_000i32;
        for &s in buf.samples.iter().take(600) {
            let d = (s as i32 - prev).abs();
            if d > max_step {
                max_step = d;
            }
            prev = s as i32;
        }
        assert!(
            max_step < 200,
            "crossfade trim must eliminate hard waveform step clicks (max_step={max_step})"
        );
    }

    #[test]
    fn opted_out_peer_is_audible_in_speakers_but_excluded_from_recording_and_clips() {
        let rec = CallRecorder::new(true, 30);
        rec.set_no_clips_peers(HashSet::from(["private-peer".to_string()]));
        rec.start_recording();
        let shared = AudioShared::new(false, SoundPlayer::new(), rec.clone());
        let chunk = vec![10_000i16; PEER_PREBUFFER_FRAMES * 2];
        shared.push_remote_pcm("private-peer", &chunk, SAMPLE_RATE, 1, false);
        let mut l = vec![0.0f32; 480];
        let mut r = vec![0.0f32; 480];
        let mut scratch = OutputScratch::default();
        shared.pull_mixed_block(&mut l, &mut r, &mut scratch);

        let speaker_peak = l.iter().chain(&r).fold(0.0f32, |m, v| m.max(v.abs()));
        assert!(speaker_peak > 0.05, "opted-out peer must stay audible in speakers");

        let rec_peak = scratch.recording.iter().fold(0.0f32, |m, v| m.max(v.abs()));
        let clip_peak = scratch.clip_recording.iter().fold(0.0f32, |m, v| m.max(v.abs()));
        assert_eq!(rec_peak, 0.0, "opted-out peer must be excluded from full call recording");
        assert_eq!(clip_peak, 0.0, "opted-out peer must be excluded from clip recording");
    }
}
