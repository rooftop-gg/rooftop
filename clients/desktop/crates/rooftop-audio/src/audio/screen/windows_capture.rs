//! Takes the sound of a Windows computer, or of one app, without Rooftop's own.
//!
//! Native Windows 10 (build 20348+) / Windows 11 WASAPI Process Loopback capture configured with
//! `PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE` on `GetCurrentProcessId()`.
//! Captures all desktop/game audio EXCEPT Rooftop's own voice playback so viewers never hear
//! call participants echoed in double during screen sharing.

use cpal::traits::DeviceTrait;

use crate::audio::{SAMPLE_RATE, device::resolve_default_output_device};
use super::{ScreenAudioTarget, capture::Capture};

use std::mem::ManuallyDrop;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use windows::Win32::Foundation::{
    CloseHandle, E_INVALIDARG, E_NOINTERFACE, E_NOTIMPL, HANDLE, REGDB_E_CLASSNOTREG,
    RPC_E_CHANGED_MODE, S_FALSE, S_OK, WAIT_FAILED,
};
use windows::Win32::Media::Audio::{
    AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
    AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
    AUDIOCLIENT_ACTIVATION_PARAMS, AUDIOCLIENT_ACTIVATION_PARAMS_0,
    AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS,
    ActivateAudioInterfaceAsync, IActivateAudioInterfaceAsyncOperation,
    IActivateAudioInterfaceCompletionHandler, IActivateAudioInterfaceCompletionHandler_Impl,
    IAudioCaptureClient, IAudioClient, PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
    PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
    VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, WAVEFORMATEX,
};
use windows::Win32::System::Com::StructuredStorage::{
    PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0,
};
use windows::Win32::System::Com::{
    BLOB, COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize, IAgileObject, IAgileObject_Impl,
};
use windows::Win32::System::Threading::{
    CreateEventW, GetCurrentProcessId, WaitForSingleObject,
};
use windows::Win32::System::Variant::VT_BLOB;
use windows_core::{HRESULT, Interface};

enum LoopbackOutcome {
    Stopped,
    NeedsRestart,
    Unsupported,
}

struct ComGuard(bool);
impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            unsafe {
                CoUninitialize();
            }
        }
    }
}

struct OwnedHandle(HANDLE);
impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

struct AudioClientStopGuard<'a>(&'a IAudioClient);
impl Drop for AudioClientStopGuard<'_> {
    fn drop(&mut self) {
        unsafe {
            let _ = self.0.Stop();
        }
    }
}

#[windows_core::implement(IActivateAudioInterfaceCompletionHandler, IAgileObject)]
struct LoopbackCompletionHandler {
    done: Arc<(Mutex<bool>, Condvar)>,
    /// Heap-pinned activation parameters owned by the COM handler itself so the `VT_BLOB`
    /// pointer passed to `ActivateAudioInterfaceAsync` stays valid for the full async
    /// activation lifetime even if the caller returns early on stop or timeout.
    _params: Box<AUDIOCLIENT_ACTIVATION_PARAMS>,
}

impl IAgileObject_Impl for LoopbackCompletionHandler_Impl {}

impl IActivateAudioInterfaceCompletionHandler_Impl for LoopbackCompletionHandler_Impl {
    fn ActivateCompleted(
        &self,
        _activateoperation: windows_core::Ref<'_, IActivateAudioInterfaceAsyncOperation>,
    ) -> windows_core::Result<()> {
        let (lock, cvar) = &*self.done;
        if let Ok(mut ready) = lock.lock() {
            *ready = true;
            cvar.notify_all();
        }
        Ok(())
    }
}

/// Only explicit "process loopback endpoint not available" HRESULTs (Windows 10 < build 20348)
/// may downgrade to legacy cpal loopback; transient COM/device/timeout errors retry instead.
fn is_capability_unsupported(hr: HRESULT) -> bool {
    const HR_ERROR_FILE_NOT_FOUND: HRESULT = HRESULT(0x8007_0002_u32 as i32);
    const HR_ERROR_PATH_NOT_FOUND: HRESULT = HRESULT(0x8007_0003_u32 as i32);
    const HR_ERROR_NOT_SUPPORTED: HRESULT = HRESULT(0x8007_0032_u32 as i32);
    matches!(
        hr,
        E_NOTIMPL
            | E_INVALIDARG
            | E_NOINTERFACE
            | REGDB_E_CLASSNOTREG
            | HR_ERROR_FILE_NOT_FOUND
            | HR_ERROR_PATH_NOT_FOUND
            | HR_ERROR_NOT_SUPPORTED
    )
}

/// Prefer WASAPI Process Loopback excluding Rooftop's own PID tree (Win10 20348+ / Win11) so viewers
/// never hear call participants echoed in double. Before its first success, up to 3 tries: Windows 10
/// before build 20348 can answer anything, and Windows 11 can fail while it starts or changes speaker.
/// Then the old loopback, for the whole computer only.
pub(super) fn run(capture: &Capture) {
    let mut has_worked = false;
    let mut refusals = 0u32;
    let mut retry_ms: u64 = 250;
    while !capture.is_stopped() {
        let started = Instant::now();
        match run_once(&capture.to_room, &capture.stop, &mut has_worked, &capture.target) {
            LoopbackOutcome::Stopped => return,
            LoopbackOutcome::Unsupported if !has_worked => break,
            LoopbackOutcome::Unsupported | LoopbackOutcome::NeedsRestart => {}
        }
        if !has_worked {
            refusals += 1;
            if refusals >= 3 {
                break;
            }
        } else if started.elapsed() >= Duration::from_secs(5) {
            retry_ms = 250;
        }
        capture.wait(retry_ms);
        retry_ms = (retry_ms * 2).min(2000);
    }
    capture.fall_back(|| {
        let device = resolve_default_output_device(&cpal::default_host())?;
        let cfg = device.default_output_config().ok()?;
        Some((device, cfg))
    });
}

fn run_once(
    pcm_tx: &mpsc::Sender<Vec<i16>>,
    stop_cap: &AtomicBool,
    supported_flag: &mut bool,
    target: &ScreenAudioTarget,
) -> LoopbackOutcome {
    // 1. Initialize COM first so `_com_guard` drops LAST after every COM object is released.
    let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let _com_guard = if hr == S_OK || hr == S_FALSE {
        ComGuard(true)
    } else if hr == RPC_E_CHANGED_MODE {
        ComGuard(false)
    } else {
        return LoopbackOutcome::NeedsRestart;
    };

    // 2. Create the WASAPI sample event BEFORE any COM audio client so it outlives them all.
    let Ok(raw_event) = (unsafe { CreateEventW(None, false, false, None) }) else {
        return LoopbackOutcome::NeedsRestart;
    };
    let sample_event = OwnedHandle(raw_event);

    // 3. Activate `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK`: everything but Rooftop's own PID tree,
    //    or only the shared window's app tree.
    let (target_pid, loopback_mode) = match target {
        ScreenAudioTarget::System => (
            unsafe { GetCurrentProcessId() },
            PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
        ),
        ScreenAudioTarget::App(pid) => (
            *pid,
            PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
        ),
        ScreenAudioTarget::NamedApp { pid: Some(pid), .. } => (
            *pid,
            PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
        ),
        ScreenAudioTarget::NamedApp { pid: None, .. } => {
            return LoopbackOutcome::Unsupported;
        }
    };
    let done = Arc::new((Mutex::new(false), Condvar::new()));
    let mut boxed_params = Box::new(AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: target_pid,
                ProcessLoopbackMode: loopback_mode,
            },
        },
    });
    let params_ptr = (&mut *boxed_params as *mut AUDIOCLIENT_ACTIVATION_PARAMS).cast::<u8>();
    let handler: IActivateAudioInterfaceCompletionHandler = LoopbackCompletionHandler {
        done: done.clone(),
        _params: boxed_params,
    }
    .into();

    // Wrap in ManuallyDrop so PropVariantClear is never invoked on our handler-owned VT_BLOB.
    let prop = ManuallyDrop::new(PROPVARIANT {
        Anonymous: PROPVARIANT_0 {
            Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 {
                vt: VT_BLOB,
                wReserved1: 0,
                wReserved2: 0,
                wReserved3: 0,
                Anonymous: PROPVARIANT_0_0_0 {
                    blob: BLOB {
                        cbSize: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
                        pBlobData: params_ptr,
                    },
                },
            }),
        },
    });

    let op = match unsafe {
        ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&*prop),
            &handler,
        )
    } {
        Ok(op) => op,
        Err(e) => {
            return if !*supported_flag && is_capability_unsupported(e.code()) {
                LoopbackOutcome::Unsupported
            } else {
                LoopbackOutcome::NeedsRestart
            };
        }
    };

    // Wait interruptibly (up to 3 s) for async WASAPI activation so Stop Share never blocks.
    // A timeout retries Process Loopback instead of downgrading to voice-including cpal.
    let deadline = Instant::now() + Duration::from_secs(3);
    let (lock, cvar) = &*done;
    let activated = loop {
        if stop_cap.load(Ordering::Relaxed) {
            return LoopbackOutcome::Stopped;
        }
        let Ok(guard) = lock.lock() else {
            return LoopbackOutcome::NeedsRestart;
        };
        if *guard {
            break true;
        }
        let now = Instant::now();
        if now >= deadline {
            break false;
        }
        let wait = (deadline - now).min(Duration::from_millis(50));
        let Ok((guard, _)) = cvar.wait_timeout(guard, wait) else {
            return LoopbackOutcome::NeedsRestart;
        };
        if *guard {
            break true;
        }
    };
    if !activated {
        return LoopbackOutcome::NeedsRestart;
    }

    let mut activate_hr = HRESULT(0);
    let mut activated_unk: Option<windows_core::IUnknown> = None;
    if let Err(e) = unsafe { op.GetActivateResult(&mut activate_hr, &mut activated_unk) } {
        return if !*supported_flag && is_capability_unsupported(e.code()) {
            LoopbackOutcome::Unsupported
        } else {
            LoopbackOutcome::NeedsRestart
        };
    }
    if activate_hr.is_err() {
        return if !*supported_flag && is_capability_unsupported(activate_hr) {
            LoopbackOutcome::Unsupported
        } else {
            LoopbackOutcome::NeedsRestart
        };
    }
    let Ok(audio_client) = activated_unk
        .ok_or(())
        .and_then(|u| u.cast::<IAudioClient>().map_err(|_| ()))
    else {
        return LoopbackOutcome::NeedsRestart;
    };

    // 4. Process Loopback does not implement GetMixFormat; specify 48 kHz stereo s16 PCM
    // directly (matches LiveKit AudioFrame with zero resampling or format conversion).
    // Retry Initialize with AUTOCONVERTPCM if the endpoint rejects bare LOOPBACK|EVENTCALLBACK.
    const WAVE_FORMAT_PCM: u16 = 1;
    let fmt = WAVEFORMATEX {
        wFormatTag: WAVE_FORMAT_PCM,
        nChannels: 2,
        nSamplesPerSec: SAMPLE_RATE,
        wBitsPerSample: 16,
        nBlockAlign: 4,
        nAvgBytesPerSec: SAMPLE_RATE * 4,
        cbSize: 0,
    };
    let base_flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK;
    let init_ok = unsafe {
        audio_client.Initialize(AUDCLNT_SHAREMODE_SHARED, base_flags, 0, 0, &fmt, None)
    }
    .or_else(|_| unsafe {
        audio_client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            base_flags
                | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
            0,
            0,
            &fmt,
            None,
        )
    });
    if init_ok.is_err() {
        return LoopbackOutcome::NeedsRestart;
    }
    if unsafe { audio_client.SetEventHandle(sample_event.0) }.is_err() {
        return LoopbackOutcome::NeedsRestart;
    }
    let Ok(capture_client) = (unsafe { audio_client.GetService::<IAudioCaptureClient>() })
    else {
        return LoopbackOutcome::NeedsRestart;
    };
    if unsafe { audio_client.Start() }.is_err() {
        return LoopbackOutcome::NeedsRestart;
    }
    // Only mark Process Loopback supported once Initialize + GetService + Start all succeed,
    // so persistent setup failures on older Windows builds still fall back cleanly to cpal.
    *supported_flag = true;
    let _stop_guard = AudioClientStopGuard(&audio_client);

    // 5. Event-driven capture loop.
    while !stop_cap.load(Ordering::Relaxed) {
        let wait_res = unsafe { WaitForSingleObject(sample_event.0, 50) };
        if wait_res == WAIT_FAILED {
            return LoopbackOutcome::NeedsRestart;
        }
        if stop_cap.load(Ordering::Relaxed) {
            break;
        }
        loop {
            let Ok(packet_frames) = (unsafe { capture_client.GetNextPacketSize() }) else {
                return LoopbackOutcome::NeedsRestart;
            };
            if packet_frames == 0 {
                break;
            }
            let mut data_ptr: *mut u8 = std::ptr::null_mut();
            let mut frames_read: u32 = 0;
            let mut flags: u32 = 0;
            if unsafe {
                capture_client.GetBuffer(
                    &mut data_ptr,
                    &mut frames_read,
                    &mut flags,
                    None,
                    None,
                )
            }
            .is_err()
            {
                return LoopbackOutcome::NeedsRestart;
            }
            let sample_count = (frames_read as usize).checked_mul(2);
            let byte_len = sample_count.and_then(|s| s.checked_mul(2));
            let pcm_opt = match (sample_count, byte_len) {
                (Some(0), _) => Some(Vec::new()),
                (Some(sc), Some(bl)) => {
                    let is_silent = (flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) != 0
                        || data_ptr.is_null();
                    if is_silent {
                        Some(vec![0i16; sc])
                    } else {
                        // Read as &[u8] + from_le_bytes to avoid any alignment assumption on data_ptr.
                        let bytes = unsafe { std::slice::from_raw_parts(data_ptr, bl) };
                        let mut pcm = Vec::with_capacity(sc);
                        for pair in bytes.chunks_exact(2) {
                            pcm.push(i16::from_le_bytes([pair[0], pair[1]]));
                        }
                        Some(pcm)
                    }
                }
                _ => None,
            };
            let release_ok = unsafe { capture_client.ReleaseBuffer(frames_read) }.is_ok();
            if !release_ok {
                return LoopbackOutcome::NeedsRestart;
            }
            match pcm_opt {
                Some(pcm) if !pcm.is_empty() => {
                    let _ = pcm_tx.try_send(pcm);
                }
                Some(_) => {}
                None => return LoopbackOutcome::NeedsRestart,
            }
        }
    }
    LoopbackOutcome::Stopped
}

/// Whether Windows can capture one app's sound alone: WASAPI Process Loopback needs build 20348
/// (Windows 11 on desktops).
pub fn windows_has_process_loopback() -> bool {
    use windows_sys::Wdk::System::SystemServices::RtlGetVersion;
    use windows_sys::Win32::System::SystemInformation::OSVERSIONINFOW;
    // RtlGetVersion reports the real build, unlike GetVersionEx without a compatibility manifest.
    let mut info: OSVERSIONINFOW = unsafe { std::mem::zeroed() };
    info.dwOSVersionInfoSize = std::mem::size_of::<OSVERSIONINFOW>() as u32;
    let status = unsafe { RtlGetVersion(&mut info) };
    status == 0 && info.dwBuildNumber >= 20348
}
