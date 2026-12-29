//! Asks Windows to schedule real-time call audio smoothly without starving DWM or mouse input.

/// Windows MMCSS task class used for VoIP audio threads.
/// `"Audio"` with `AVRT_PRIORITY_HIGH` prevents dropouts without triggering `"Pro Audio"` /
/// `AVRT_PRIORITY_CRITICAL` system-wide `SystemResponsiveness` throttling that stutters DWM and
/// cursor movement on desktop systems.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) const WINDOWS_MMCSS_TASK: &str = "Audio";

/// Whether the always-on speaker callback thread should hold a Windows MMCSS reservation.
/// Idle chat / notification playback needs zero MMCSS boost so DWM and input stay untouched.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[inline]
pub(crate) const fn should_engage_speaker_mmcss(live_call_active: bool) -> bool {
    live_call_active
}

/// Windows MMCSS ("Audio") + EcoQoS opt-out guard for live call audio threads.
/// Reverts MMCSS registration, fallback Win32 thread priority, and EcoQoS throttling when dropped
/// on the owning thread.
#[cfg(target_os = "windows")]
pub(super) struct MmcssGuard {
    handle: Option<windows::Win32::Foundation::HANDLE>,
    prior_priority: Option<i32>,
    ecoqos_applied: bool,
    owner: std::thread::ThreadId,
}

// SAFETY: When captured lazily in cpal audio callbacks, `Option<MmcssGuard>` is `None` while moved
// across threads and only populated on the audio callback thread itself. `Drop` verifies the
// current thread matches `owner` before calling thread-local Win32 scheduler APIs.
#[cfg(target_os = "windows")]
unsafe impl Send for MmcssGuard {}

#[cfg(target_os = "windows")]
impl MmcssGuard {
    pub(super) fn enter(task: &str, high: bool) -> Self {
        use std::ffi::c_void;
        use windows::Win32::System::Threading::{
            AVRT_PRIORITY_HIGH, AVRT_PRIORITY_NORMAL, AvSetMmThreadCharacteristicsW,
            AvSetMmThreadPriority, GetCurrentThread, GetThreadPriority, SetThreadInformation,
            SetThreadPriority, THREAD_POWER_THROTTLING_CURRENT_VERSION,
            THREAD_POWER_THROTTLING_EXECUTION_SPEED, THREAD_POWER_THROTTLING_STATE,
            THREAD_PRIORITY_ABOVE_NORMAL, THREAD_PRIORITY_NORMAL, ThreadPowerThrottling,
        };
        use windows::core::PCWSTR;
        // WinBase.h: #define THREAD_PRIORITY_ERROR_RETURN (MAXLONG)
        const THREAD_PRIORITY_ERROR_RETURN: i32 = i32::MAX;

        let owner = std::thread::current().id();
        unsafe {
            let thread = GetCurrentThread();
            let state = THREAD_POWER_THROTTLING_STATE {
                Version: THREAD_POWER_THROTTLING_CURRENT_VERSION,
                ControlMask: THREAD_POWER_THROTTLING_EXECUTION_SPEED,
                StateMask: 0,
            };
            let ecoqos_applied = SetThreadInformation(
                thread,
                ThreadPowerThrottling,
                (&raw const state).cast::<c_void>(),
                std::mem::size_of::<THREAD_POWER_THROTTLING_STATE>() as u32,
            )
            .is_ok();

            let wide: Vec<u16> = task.encode_utf16().chain(std::iter::once(0)).collect();
            let mut task_index: u32 = 0;
            match AvSetMmThreadCharacteristicsW(PCWSTR(wide.as_ptr()), &mut task_index) {
                Ok(handle) => {
                    let prio = if high {
                        AVRT_PRIORITY_HIGH
                    } else {
                        AVRT_PRIORITY_NORMAL
                    };
                    if let Err(err) = AvSetMmThreadPriority(handle, prio) {
                        rooftop_core::diag::log(format!(
                            "win-sched: AvSetMmThreadPriority(high={high}) failed: {err}"
                        ));
                    }
                    Self {
                        handle: Some(handle),
                        prior_priority: None,
                        ecoqos_applied,
                        owner,
                    }
                }
                Err(err) => {
                    rooftop_core::diag::log(format!(
                        "win-sched: AvSetMmThreadCharacteristicsW({task}) failed: {err}; falling back to SetThreadPriority"
                    ));
                    let prev = GetThreadPriority(thread);
                    let prior_priority = (prev != THREAD_PRIORITY_ERROR_RETURN).then_some(prev);
                    let prio = if high {
                        THREAD_PRIORITY_ABOVE_NORMAL
                    } else {
                        THREAD_PRIORITY_NORMAL
                    };
                    let _ = SetThreadPriority(thread, prio);
                    Self {
                        handle: None,
                        prior_priority,
                        ecoqos_applied,
                        owner,
                    }
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for MmcssGuard {
    fn drop(&mut self) {
        use std::ffi::c_void;
        use windows::Win32::System::Threading::{
            AvRevertMmThreadCharacteristics, GetCurrentThread, SetThreadInformation,
            SetThreadPriority, THREAD_POWER_THROTTLING_CURRENT_VERSION,
            THREAD_POWER_THROTTLING_STATE, THREAD_PRIORITY, ThreadPowerThrottling,
        };

        let on_owner = std::thread::current().id() == self.owner;
        if !on_owner {
            if self.handle.is_some() || self.prior_priority.is_some() || self.ecoqos_applied {
                rooftop_core::diag::log(
                    "win-sched: MmcssGuard dropped off owning thread; skipping Win32 thread revert",
                );
            }
            return;
        }
        if let Some(handle) = self.handle.take() {
            unsafe {
                let _ = AvRevertMmThreadCharacteristics(handle);
            }
        }
        let thread = unsafe { GetCurrentThread() };
        if let Some(prev) = self.prior_priority.take() {
            unsafe {
                let _ = SetThreadPriority(thread, THREAD_PRIORITY(prev));
            }
        }
        if self.ecoqos_applied {
            // Reset ControlMask=0 so Windows returns this thread to default OS power scheduling.
            let state = THREAD_POWER_THROTTLING_STATE {
                Version: THREAD_POWER_THROTTLING_CURRENT_VERSION,
                ControlMask: 0,
                StateMask: 0,
            };
            unsafe {
                let _ = SetThreadInformation(
                    thread,
                    ThreadPowerThrottling,
                    (&raw const state).cast::<c_void>(),
                    std::mem::size_of::<THREAD_POWER_THROTTLING_STATE>() as u32,
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_mmcss_uses_audio_class_and_stays_off_when_idle() {
        assert_eq!(WINDOWS_MMCSS_TASK, "Audio");
        assert!(!should_engage_speaker_mmcss(false));
        assert!(should_engage_speaker_mmcss(true));
    }
}
