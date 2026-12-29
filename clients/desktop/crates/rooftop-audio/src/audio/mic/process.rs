//! Turns what the microphone captures into the 10 ms frames sent to the room.

use std::{
    sync::{Arc, atomic::{AtomicBool, Ordering}, mpsc::{Receiver, RecvTimeoutError}},
    time::{Duration, Instant},
};
use tokio::sync::mpsc;

use crate::audio::{FRAME_SAMPLES, SAMPLE_RATE, shared::AudioShared, voice::MicDsp};
use super::{probe::spawn_other_mic_probe, watchdog::SilenceWatchdog};

const FRAME: Duration = Duration::from_millis(10);

/// The moment after `tick` on a fixed 10 ms grid, so that a late wake-up never makes the sound slower.
/// More than `max_late` behind, the grid starts again from now.
fn next_tick(tick: Instant, now: Instant, max_late: Duration) -> Instant {
    if now.saturating_duration_since(tick) > max_late { now + FRAME } else { tick + FRAME }
}

fn device_gen(shared: &AudioShared) -> (u32, u32) {
    (shared.input_device_gen.load(Ordering::Relaxed), shared.mic_switches.load(Ordering::Acquire))
}

pub(super) struct Processor {
    shared: Arc<AudioShared>,
    stop: Arc<AtomicBool>,
    /// A newer pipeline takes over as soon as it starts.
    pipeline_gen: u64,
    in_call: bool,
    dsp: MicDsp,
    /// The choice served, and the changes made without the user.
    device_gen: (u32, u32),
    /// What the speaker plays, for the echo canceller.
    far_end: Receiver<[i16; FRAME_SAMPLES]>,
    to_room: mpsc::Sender<Vec<i16>>,
    watchdog: SilenceWatchdog,
    /// Captured, less than a frame.
    pending: Vec<f32>,
    /// For how long the microphone has given nothing.
    starved_ms: u64,
    soundbox_tick: Instant,
    tone_tick: Instant,
    tone_phase: f32,
}

impl Processor {
    pub(super) fn new(
        shared: Arc<AudioShared>,
        stop: Arc<AtomicBool>,
        pipeline_gen: u64,
        in_call: bool,
        far_end: Receiver<[i16; FRAME_SAMPLES]>,
        to_room: mpsc::Sender<Vec<i16>>,
    ) -> Self {
        let device_gen = device_gen(&shared);
        Self {
            shared,
            stop,
            pipeline_gen,
            in_call,
            dsp: MicDsp::new(),
            device_gen,
            far_end,
            to_room,
            watchdog: SilenceWatchdog::new(device_gen.0),
            pending: Vec::with_capacity(FRAME_SAMPLES * 4),
            starved_ms: 0,
            soundbox_tick: Instant::now(),
            tone_tick: Instant::now(),
            tone_phase: 0.0,
        }
    }

    /// `captured` is missing for the test tone.
    pub(super) fn run(mut self, captured: Option<Receiver<Vec<f32>>>) {
        while self.is_current() {
            match &captured {
                Some(captured) if !self.shared.test_tone.load(Ordering::Relaxed) => {
                    if !self.take(captured) {
                        break;
                    }
                }
                _ => self.play_tone(),
            }
        }
        self.shared
            .far_end_tx
            .lock()
            .take_if(|(pipeline_gen, _)| *pipeline_gen == self.pipeline_gen);
    }

    fn is_current(&self) -> bool {
        !self.stop.load(Ordering::Acquire)
            && self.shared.mic_pipeline_gen.load(Ordering::Acquire) == self.pipeline_gen
    }

    // ---- the microphone ----

    /// Waits for the microphone, and sends what it gave. False once it is gone for good.
    fn take(&mut self, captured: &Receiver<Vec<f32>>) -> bool {
        // Use 10 ms poll cadence ONLY once no hardware mic callback has arrived for
        // >= 80 ms (no-mic / stalled-mic fallback). Working mics with 20-42 ms OS
        // periods (e.g. PipeWire 1024/2048 frames) never enter fallback and pump 1:1.
        let soundbox_alone =
            self.in_call && self.starved_ms >= 80 && self.shared.is_soundbox_tx_playing();
        let wait_ms = if soundbox_alone { 10 } else { 15 };
        match captured.recv_timeout(Duration::from_millis(wait_ms)) {
            Ok(sound) => self.on_sound(&sound),
            Err(RecvTimeoutError::Timeout) => self.on_nothing(wait_ms),
            Err(RecvTimeoutError::Disconnected) => return false,
        }
        true
    }

    fn on_sound(&mut self, sound: &[f32]) {
        self.starved_ms = 0;
        self.soundbox_tick = Instant::now();
        self.pending.extend_from_slice(sound);
        // Cap buffered audio at 160 ms (16 frames) so transient OS stalls drop
        // stale samples rather than accumulating unbounded latency.
        if self.pending.len() > FRAME_SAMPLES * 16 {
            self.pending.drain(..self.pending.len() - FRAME_SAMPLES * 4);
        }
        while self.pending.len() >= FRAME_SAMPLES && self.is_current() {
            let device_gen = device_gen(&self.shared);
            if device_gen != self.device_gen {
                self.device_gen = device_gen;
                self.dsp.reset_for_device_switch();
            }
            let mut frame = [0.0; FRAME_SAMPLES];
            for (dst, src) in frame.iter_mut().zip(self.pending.drain(..FRAME_SAMPLES)) {
                *dst = src;
            }
            let (pcm, raw_db) = self.clean(&frame);
            if !self.is_current() {
                break;
            }
            self.watch_silence(self.shared.mic_db(), raw_db, 10);
            self.send(pcm);
        }
    }

    /// No microphone, or its driver hangs: the soundbox still reaches the room.
    fn on_nothing(&mut self, waited_ms: u64) {
        self.starved_ms = self.starved_ms.saturating_add(waited_ms);
        if !self.in_call || !self.is_current() {
            return;
        }
        let now = Instant::now();
        if self.starved_ms >= 80 && self.shared.is_soundbox_tx_playing() && now >= self.soundbox_tick {
            let mut pcm = [0; FRAME_SAMPLES];
            if self.shared.pull_soundbox_tx_frame(&mut pcm) {
                let _ = self.to_room.try_send(pcm.to_vec());
            }
            self.soundbox_tick = next_tick(self.soundbox_tick, now, Duration::from_millis(40));
        }
        if self.starved_ms >= 500 {
            self.shared.mic_db_x10.store(-1000, Ordering::Relaxed);
            self.shared.transmitting.store(false, Ordering::Relaxed);
            self.watch_silence(-100.0, -100.0, waited_ms);
        }
    }

    fn watch_silence(&mut self, db: f32, raw_db: f32, elapsed_ms: u64) {
        if self.in_call && self.watchdog.listen(&self.shared, db, raw_db, elapsed_ms) {
            spawn_other_mic_probe(
                self.shared.clone(),
                self.stop.clone(),
                self.shared.input_device_gen.load(Ordering::Relaxed),
                self.watchdog.is_searching.clone(),
            );
        }
    }

    // ---- the test tone ----

    fn play_tone(&mut self) {
        let now = Instant::now();
        if self.tone_tick > now {
            std::thread::sleep((self.tone_tick - now).min(Duration::from_millis(15)));
        }
        if !self.is_current() {
            return;
        }
        self.tone_tick = next_tick(self.tone_tick, Instant::now(), Duration::from_millis(50));
        let mut frame = [0.0; FRAME_SAMPLES];
        if self.shared.test_tone.load(Ordering::Relaxed) {
            let step = std::f32::consts::TAU * 440.0 / SAMPLE_RATE as f32;
            for s in &mut frame {
                *s = self.tone_phase.sin() * 0.15;
                self.tone_phase = (self.tone_phase + step) % std::f32::consts::TAU;
            }
        }
        let (pcm, _) = self.clean(&frame);
        if self.is_current() {
            self.send(pcm);
        }
    }

    // ---- both ----

    /// Cleans one frame, and shows its level. Gives what can be sent, and the level before cleaning.
    fn clean(&mut self, frame: &[f32; FRAME_SAMPLES]) -> ([i16; FRAME_SAMPLES], f32) {
        // Feed EVERY far-end 10 ms render frame directly into WebRTC AEC3's internal
        // 500 ms RenderDelayBuffer (even while muted or PTT-idle!) so AEC3 stays 100%
        // converged on speaker playback and never echoes on the first word after unmute/PTT.
        if self.dsp.will_run_apm(&self.shared) {
            for mut far_frame in self.far_end.try_iter().take(40) {
                self.dsp.feed_far_end(&mut far_frame);
            }
        } else {
            self.far_end.try_iter().for_each(drop);
        }
        let mut pcm = [0; FRAME_SAMPLES];
        let shared = &self.shared;
        let res = self.dsp.process_frame(frame, self.in_call, shared, &mut pcm);
        if self.is_current() {
            let x10 = |db: f32| (db * 10.0).round() as i32;
            shared.mic_db_x10.store(x10(res.mic_db), Ordering::Relaxed);
            shared.raw_mic_db_x10.store(x10(res.raw_db), Ordering::Relaxed);
            shared.vad_pct.store(res.vad_pct, Ordering::Relaxed);
            shared.noise_blocked.store(res.noise_blocked, Ordering::Relaxed);
            shared.push_hear_self(&pcm);
            if self.in_call {
                shared.push_mic_rec(&pcm);
            }
            shared.transmitting.store(res.transmitting, Ordering::Relaxed);
        }
        (pcm, res.raw_db)
    }

    /// The voice and the soundbox, to the room.
    fn send(&self, mut pcm: [i16; FRAME_SAMPLES]) {
        if self.in_call {
            self.shared.pull_soundbox_tx_frame(&mut pcm);
            let _ = self.to_room.try_send(pcm.to_vec());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_grid_of_10_ms_holds_until_it_is_too_late() {
        let t0 = Instant::now();
        let late = Duration::from_millis(40);
        assert_eq!(next_tick(t0, t0 + Duration::from_millis(3), late), t0 + FRAME);
        assert_eq!(next_tick(t0, t0 + late, late), t0 + FRAME, "it catches up");
        let now = t0 + Duration::from_millis(41);
        assert_eq!(next_tick(t0, now, late), now + FRAME, "it starts again");
    }

    #[test]
    fn a_change_of_microphone_in_a_call_starts_the_voice_afresh_without_a_gap() {
        use crate::{recorder::CallRecorder, sounds::SoundPlayer};
        let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
        shared.ai_noise_suppression.store(false, Ordering::Relaxed);
        let (to_room, mut room) = mpsc::channel(10_000);
        let (_far, far_end) = std::sync::mpsc::sync_channel(1);
        let mut processor = Processor::new(shared.clone(), Arc::default(), 0, true, far_end, to_room);
        let mut quiet_frames = |processor: &mut Processor, from: usize| {
            for n in from..from + 100 {
                // A voice, more or less: harmonics that rise and fall.
                let sound: Vec<f32> = (0..FRAME_SAMPLES)
                    .map(|i| {
                        let t = (n * FRAME_SAMPLES + i) as f32 / SAMPLE_RATE as f32;
                        let tone = |hz: f32| (std::f32::consts::TAU * hz * t).sin();
                        (tone(180.0) + tone(360.0) + tone(720.0)) * 0.06 * (1.2 + tone(4.0))
                    })
                    .collect();
                processor.on_sound(&sound);
            }
            let sent = std::iter::from_fn(|| room.try_recv().ok());
            sent.filter(|pcm: &Vec<i16>| pcm.iter().all(|s| s.abs() < 30)).count()
        };
        quiet_frames(&mut processor, 0);
        let without = quiet_frames(&mut processor, 100);
        shared.mic_sends("one");
        shared.mic_sends("another");
        let with = quiet_frames(&mut processor, 200);
        eprintln!("QUIET {without} {with}");
        assert_eq!(processor.device_gen, (0, 1));
        assert!(with <= without + 5, "{with} quiet frames of 10 ms, {without} without a change");
    }
}
