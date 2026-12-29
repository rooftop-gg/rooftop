//! Stops a microphone or a screen capture, and leaves nothing running.

use std::sync::{Arc, atomic::{AtomicBool, Ordering}};

use crate::audio::shared::{AudioShared, LiveCallGuard};

pub struct AudioEngineHandle {
    pub(super) stop: Arc<AtomicBool>,
    pub(super) task: Option<tokio::task::JoinHandle<()>>,
    pub(super) dsp_thread: Option<std::thread::JoinHandle<()>>,
    pub(super) shared_reset: Option<Arc<AudioShared>>,
    pub(super) _live_call_guard: Option<LiveCallGuard>,
}

impl AudioEngineHandle {
    /// The same as dropping it.
    pub fn stop(self) {}

    /// Also waits for the last frame, and leaves the levels of the microphone at rest.
    pub async fn stop_async(mut self) {
        let last_gen = self.halt();
        if let Some(dsp) = self.dsp_thread.take() {
            let _ = tokio::task::spawn_blocking(move || {
                let _ = dsp.join();
            })
            .await;
        }
        if let (Some(shared), Some(last_gen)) = (self.shared_reset.take(), last_gen)
            && shared.mic_pipeline_gen.load(Ordering::Acquire) == last_gen
        {
            shared.transmitting.store(false, Ordering::Relaxed);
            shared.noise_blocked.store(false, Ordering::Relaxed);
            shared.mic_db_x10.store(-1000, Ordering::Relaxed);
            shared.raw_mic_db_x10.store(-1000, Ordering::Relaxed);
            shared.vad_pct.store(0, Ordering::Relaxed);
            shared.mic_rec_buf.lock().clear();
        }
    }

    /// Tells everything to stop. Gives the `mic_pipeline_gen` it ends with: another one later means
    /// that a new microphone has started.
    fn halt(&mut self) -> Option<u64> {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(task) = self.task.take() {
            task.abort();
        }
        let shared = self.shared_reset.as_ref()?;
        let last_gen = shared.mic_pipeline_gen.fetch_add(1, Ordering::AcqRel).wrapping_add(1);
        *shared.far_end_tx.lock() = None;
        Some(last_gen)
    }
}

impl Drop for AudioEngineHandle {
    fn drop(&mut self) {
        self.halt();
        if let Some(shared) = &self.shared_reset {
            shared.mic_rec_buf.lock().clear();
        }
    }
}
