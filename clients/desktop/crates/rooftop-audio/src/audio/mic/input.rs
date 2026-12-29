//! Opens a microphone and reads it.

use cpal::{BufferSize, SupportedStreamConfig, traits::{DeviceTrait, StreamTrait}};
use std::{cell::OnceCell, sync::{Arc, atomic::{AtomicU32, Ordering}}};

use crate::audio::{
    SAMPLE_RATE,
    device::{
        stream::{Heartbeat, best_config, format_rank, is_xrun, linux_block, listen},
    },
    downmix::SmartMicDownmixer, resample::WebRtcResampler,
};
use super::{inputs::{Inputs, Outlet}, probe::is_quiet_to_open};
#[cfg(target_os = "windows")]
use crate::audio::thread_priority::{MmcssGuard, WINDOWS_MMCSS_TASK};

/// Another microphone than `broken_name` and `skipped`: one of `first` in that order, then the most likely to be
/// spoken into, and never what only carries the sound of the computer. `is_beside`: another one stays open meanwhile.
pub(super) fn find_working_fallback_input_device<I: Inputs>(
    inputs: &I,
    broken_name: &str,
    skipped: &[String],
    first: &[Option<String>],
    is_beside: bool,
) -> Option<(I::Device, String)> {
    let place = |name: &str| first.iter().position(|f| f.as_deref() == Some(name)).unwrap_or(first.len());
    let known = OnceCell::new();
    let outputs = || known.get_or_init(|| inputs.outputs()).clone();
    inputs
        .list()
        .into_iter()
        .filter(|input| input.name != broken_name && !skipped.contains(&input.name))
        .filter(|input| !is_beside || is_quiet_to_open(input, &outputs))
        .filter_map(|input| Some((input.rank()?, input)))
        .filter(|(_, input)| inputs.is_usable(&input.device))
        .min_by_key(|(rank, input)| (place(&input.name), *rank))
        .map(|(_, input)| (input.device, input.name))
}

/// Logarithmic diagnostic cadence for capture buffer xruns so Windows Bluetooth HFP
/// (`AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY` firing ~7/sec) never floods `diag::log` or
/// contends on the diagnostic log mutex inside the WASAPI callback.
fn should_log_mic_xrun(n: u32) -> bool {
    n == 1 || n == 10 || n == 50 || n == 200 || (n >= 1000 && n % 1000 == 0)
}

/// Opens a microphone and gives its sound to `outlet`, one voice at 48 kHz. Tells what was opened, for the log.
pub(super) fn open(
    device: &cpal::Device,
    outlet: &Outlet,
) -> Result<(cpal::Stream, Arc<Heartbeat>, String), cpal::Error> {
    let default = device.default_input_config()?;
    // Prefer native 48 kHz capture preserving the device's default channel count first so
    // 2-channel XLR/USB interfaces (Focusrite, Audient, GoXLR) capture both Input 1 and Input 2
    // via SmartMicDownmixer instead of silently dropping Channel 2, and always keep the default
    // configuration plus additional supported configs as automatic fallbacks if a Windows WASAPI
    // driver rejects the mix format with E_INVALIDARG (0x80070057).
    let supported: Vec<cpal::SupportedStreamConfigRange> = device
        .supported_input_configs()
        .map(|it| it.collect())
        .unwrap_or_default();
    let best = best_config(Some(supported.iter().cloned()), &default, |c| {
        let channels = match c.channels() {
            n if n == default.channels() => 0,
            1 => 1,
            2 => 2,
            _ => 3,
        };
        (format_rank(c.sample_format(), default.sample_format()), channels)
    });
    // Target 10 ms (480 frames @ 48 kHz) matching WebRTC/DeepFilterNet3's exact 10 ms DSP frame
    // so Linux PipeWire/ALSA mic capture delivers steady 10 ms frames with minimal latency.
    let block = linux_block(&best, (best.sample_rate() / 100).clamp(256, 1024));
    let key = |c: &SupportedStreamConfig| (c.sample_rate(), c.channels(), c.sample_format());
    let mut attempts: Vec<(SupportedStreamConfig, BufferSize)> = vec![(best.clone(), block)];
    if block != BufferSize::Default {
        attempts.push((best.clone(), BufferSize::Default));
    }
    if key(&best) != key(&default) {
        attempts.push((default.clone(), BufferSize::Default));
    }
    // Add bounded alternate supported configs (different channel count, format, or 48k/44.1k rate)
    // so USB headsets / virtual APOs that reject GetMixFormat() with WASAPI E_INVALIDARG recover.
    for range in &supported {
        if attempts.len() >= 8 {
            break;
        }
        for target_rate in [SAMPLE_RATE, 44_100, range.max_sample_rate()] {
            if attempts.len() >= 8 {
                break;
            }
            if target_rate < range.min_sample_rate() || target_rate > range.max_sample_rate() {
                continue;
            }
            let cand = range.with_sample_rate(target_rate);
            let k = key(&cand);
            if !attempts.iter().any(|(c, b)| *b == BufferSize::Default && key(c) == k) {
                attempts.push((cand, BufferSize::Default));
            }
        }
    }
    let mut refused = None;
    for (tries, (cfg, block)) in (1..).zip(attempts) {
        let (rate, channels, format) = key(&cfg);
        match open_with(device, &cfg, block, outlet.clone()) {
            Ok((stream, beat)) => {
                return Ok((stream, beat, format!("rate={rate} ch={channels} fmt={format:?} buf={block:?}")));
            }
            Err(err) => {
                refused = Some(cpal::Error::with_message(
                    err.kind(),
                    format!("{err}{ASKED}{rate} ch={channels} fmt={format:?} tries={tries}]"),
                ));
            }
        }
    }
    Err(refused.expect("at least one attempt"))
}

fn open_with(
    device: &cpal::Device,
    cfg: &SupportedStreamConfig,
    block: BufferSize,
    outlet: Outlet,
) -> Result<(cpal::Stream, Arc<Heartbeat>), cpal::Error> {
    let beat = Heartbeat::new();
    let mut downmixer = SmartMicDownmixer::new(cfg.channels().max(1) as usize);
    let mut resampler = WebRtcResampler::new(cfg.sample_rate().max(1), SAMPLE_RATE, 1);
    let mut mono: Vec<f32> = Vec::with_capacity(2048);
    let (mut tmp, mut resampled): (Vec<i16>, Vec<i16>) = (Vec::with_capacity(2048), Vec::with_capacity(2048));
    let mut voice: Vec<f32> = Vec::with_capacity(2048);
    let heard = beat.clone();
    #[cfg(target_os = "windows")]
    let mut priority: Option<MmcssGuard> = None;
    let on_sound = move |sound: &[f32]| {
        #[cfg(target_os = "windows")]
        priority.get_or_insert_with(|| MmcssGuard::enter(WINDOWS_MMCSS_TASK, true));
        heard.beat();
        downmixer.downmix_f32(sound, &mut mono);
        resampler.process_mono_f32(&mono, &mut tmp, &mut resampled, &mut voice);
        if !voice.is_empty() {
            outlet.send(&voice);
        }
    };
    let failed = beat.clone();
    let xruns = AtomicU32::new(0);
    let on_error = move |err: cpal::Error| {
        // Transient PipeWire/ALSA/CoreAudio/WASAPI capture xruns (including Windows Bluetooth
        // HFP AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) recover in-place; never tear down and
        // reopen the mic stream or count toward flapping (the 3 s stall watchdog handles hangs).
        if is_xrun(&err) {
            let n = xruns.fetch_add(1, Ordering::Relaxed) + 1;
            if should_log_mic_xrun(n) {
                rooftop_core::diag::log(format!("mic buffer xrun #{n}: {err}"));
            }
            return;
        }
        rooftop_core::diag::log(format!("mic stream error: {err}"));
        failed.fail();
    };
    let stream = listen(device, cfg, block, on_sound, on_error)?;
    stream.play()?;
    Ok((stream, beat))
}

/// Between the words of an error and what was asked of the microphone.
const ASKED: &str = " [rate=";

/// The function of the Linux sound library that failed and its number: « ALSA function '…' failed with
/// error '… (5)' ». Both come from the library, never from a device.
fn alsa_failure(err: &str) -> Option<(&str, i32)> {
    let (_, rest) = err.split_once("ALSA function '")?;
    let (function, rest) = rest.split_once("' failed with error '")?;
    let is_function = function.starts_with("snd_")
        && function.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    let code = rest.split_once(")'")?.0.rsplit_once('(')?.1.parse().ok()?;
    is_function.then_some((function, code))
}

/// The number the system gave, whatever the language of its words: `0x80070057`, or `2` on Linux.
fn os_error_code(err: &str) -> Option<String> {
    if let Some((_, code)) = alsa_failure(err) {
        return Some(code.to_string());
    }
    let at = err.rfind("(os error ")? + "(os error ".len();
    let code: i32 = err[at..].split(')').next()?.parse().ok()?;
    Some(if code < 0 { format!("{code:#010x}") } else { code.to_string() })
}

/// What a report says of a microphone that did not open: the reason, then the system's number and
/// what was asked of it when the reason alone does not explain it. Never the name of a device.
pub(super) fn describe_mic_open_error(err: &str) -> String {
    let mut said = classify_mic_open_error(err);
    if matches!(said.as_str(), "missing" | "denied" | "busy" | "audio_service") {
        return said;
    }
    if let Some(code) = os_error_code(err) {
        said.push_str(&format!(" code={code}"));
    }
    if let Some((_, asked)) = err.rsplit_once(ASKED) {
        said.push_str(&format!(" rate={}", asked.trim_end_matches(']')));
    }
    said
}

/// Classify a microphone open failure into a clean telemetry bucket without stripping Unicode text.
pub(super) fn classify_mic_open_error(err: &str) -> String {
    let err = err.rsplit_once(ASKED).map_or(err, |(words, _)| words);
    // Strip Rust's Windows `FormatMessageW() returned error 317` fallback text before matching
    // `"format"` so unmapped WASAPI HRESULTs are never misclassified as sample-format errors.
    let msg = err.to_lowercase().replace("formatmessagew", "");
    if msg.contains("denied")
        || msg.contains("permission")
        || msg.contains("access")
        || msg.contains("refus")
        || msg.contains("0x80070005")
        || msg.contains("-2147024891")
    {
        "denied".to_string()
    } else if msg.contains("0x88890004")
        || msg.contains("-2004287484") // AUDCLNT_E_DEVICE_INVALIDATED
        || msg.contains("0x8889000f")
        || msg.contains("-2004287473") // AUDCLNT_E_ENDPOINT_CREATE_FAILED
        || msg.contains("0x88890026")
        || msg.contains("-2004287450") // AUDCLNT_E_RESOURCES_INVALIDATED
        || msg.contains("0x80070490")
        || msg.contains("-2147023728") // ERROR_NOT_FOUND
        || msg.contains("not found")
        || msg.contains("no longer")
        || msg.contains("missing")
        || msg.contains("disconnected")
        || msg.contains("unplugged")
        || msg.contains("introuvable")
    {
        "missing".to_string()
    } else if msg.contains("0x8889000a")
        || msg.contains("-2004287478") // AUDCLNT_E_DEVICE_IN_USE
        || msg.contains("0x8889000e")
        || msg.contains("-2004287474") // AUDCLNT_E_EXCLUSIVE_MODE_NOT_ALLOWED
        || msg.contains("in use")
        || msg.contains("busy")
        || msg.contains("exclusive")
    {
        "busy".to_string()
    } else if msg.contains("0x80070424")
        || msg.contains("-2147023836")
        || msg.contains("0x88890010")
        || msg.contains("-2004287472") // AUDCLNT_E_SERVICE_NOT_RUNNING
        || msg.contains("audclnt_e_service_not_running")
        || msg.contains("service does not exist")
        || msg.contains("n'existe pas en tant que service")
        || msg.contains("audiosrv")
        || (msg.contains("audio client") && msg.contains("service"))
    {
        "audio_service".to_string()
    } else if msg.contains("0x88890008")
        || msg.contains("-2004287480") // AUDCLNT_E_UNSUPPORTED_FORMAT
        || msg.contains("0x80070057")
        || msg.contains("-2147024809") // E_INVALIDARG (WASAPI Initialize)
        || msg.contains("e_invalidarg")
        || msg.contains("parameter is incorrect")
        || msg.contains("parâmetro incorreto")
        || msg.contains("parametro incorreto")
        || msg.contains("paramètre incorrect")
        || msg.contains("parametre incorrect")
        || msg.contains("falsche parameter")
        || msg.contains("format")
        || msg.contains("sample")
        || msg.contains("config")
        || msg.contains("unsupported")
    {
        "format".to_string()
    } else {
        // The system's own words change with its language: its number says the same, so only the step
        // that failed is kept. Between quotes is the name of a device.
        let step = if let Some((function, _)) = alsa_failure(err) {
            format!("alsa {function}")
        } else {
            let step = match (os_error_code(err), msg.split_once(": ")) {
                (Some(_), Some((step, _))) => step,
                _ => msg.as_str(),
            };
            match step.split_once(" '") {
                Some((before, name)) => {
                    format!("{before} {}", name.rsplit_once('\'').map_or("", |(_, after)| after))
                }
                None => step.to_string(),
            }
        };
        let brief: String = step
            .chars()
            .map(|c| {
                if c.is_alphanumeric() || matches!(c, ' ' | '_' | '-' | ':') {
                    c
                } else {
                    ' '
                }
            })
            .collect();
        let collapsed = brief.split_whitespace().collect::<Vec<_>>().join(" ");
        if collapsed.is_empty() {
            "unknown".to_string()
        } else {
            collapsed.chars().take(64).collect()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_mic_open_error_buckets_windows_audio_service_and_preserves_unicode() {
        assert_eq!(
            classify_mic_open_error(
                "failed to get audio client: Le service spécifié n'existe pas en tant que service installé. (0x80070424)"
            ),
            "audio_service"
        );
        assert_eq!(
            classify_mic_open_error(
                "failed to get audio client: The specified service does not exist as an installed service."
            ),
            "audio_service"
        );
        assert_eq!(classify_mic_open_error("permission denied"), "denied");
        assert_eq!(classify_mic_open_error("device unplugged"), "missing");
        assert_eq!(classify_mic_open_error("device in use"), "busy");
        assert_eq!(classify_mic_open_error("unsupported sample format"), "format");
        // Windows WASAPI HRESULTs with Rust's `FormatMessageW() returned error 317` must never
        // falsely match `"format"` on `"FormatMessageW"`.
        assert_eq!(
            classify_mic_open_error(
                "Failed to initialize audio client: OS Error -2004287484 (FormatMessageW() returned error 317) (os error -2004287484)"
            ),
            "missing"
        );
        assert_eq!(
            classify_mic_open_error(
                "Failed to initialize audio client: OS Error -2004287478 (FormatMessageW() returned error 317)"
            ),
            "busy"
        );
        assert_eq!(
            classify_mic_open_error(
                "Failed to initialize audio client: OS Error -2004287472 (FormatMessageW() returned error 317)"
            ),
            "audio_service"
        );
        assert_eq!(
            classify_mic_open_error(
                "Failed to initialize audio client: OS Error -2004287480 (FormatMessageW() returned error 317)"
            ),
            "format"
        );
        assert_eq!(
            classify_mic_open_error("OS Error -2147024891 (FormatMessageW() returned error 317)"),
            "denied"
        );
        assert_eq!(
            classify_mic_open_error(
                "failed to initialize audio client: parâmetro incorreto (os error -2147024809)"
            ),
            "format"
        );
        assert_eq!(
            classify_mic_open_error(
                "failed to initialize audio client: The parameter is incorrect. (0x80070057)"
            ),
            "format"
        );
        assert_eq!(
            classify_mic_open_error("Erreur périphérique inconnu"),
            "erreur périphérique inconnu"
        );
    }

    #[test]
    fn a_refused_microphone_says_the_code_and_what_was_asked_but_no_name() {
        // The report of 23/12/2026, cut in the middle of « os error » until then.
        assert_eq!(
            describe_mic_open_error(
                "Failed to initialize audio client: Parâmetro incorreto. (os error -2147024809) [rate=48000 ch=2 fmt=F32 tries=2]"
            ),
            "format code=0x80070057 rate=48000 ch=2 fmt=F32 tries=2"
        );
        assert_eq!(
            describe_mic_open_error(
                "Failed to initialize audio client: OS Error -2004287480 (FormatMessageW() returned error 317) (os error -2004287480) [rate=44100 ch=1 fmt=I16 tries=1]"
            ),
            "format code=0x88890008 rate=44100 ch=1 fmt=I16 tries=1"
        );
        // A code without a reason of its own: the step that failed, in no language.
        assert_eq!(
            describe_mic_open_error(
                "Failed to initialize audio client: Erro não especificado. (os error -2147467259) [rate=48000 ch=2 fmt=F32 tries=8]"
            ),
            "failed to initialize audio client code=0x80004005 rate=48000 ch=2 fmt=F32 tries=8"
        );
        // A known reason stays one word, for the counts and for what is not a fault.
        assert_eq!(
            describe_mic_open_error("Failed to build audio client: Accès refusé. (os error -2147024891) [rate=48000 ch=2 fmt=F32 tries=1]"),
            "denied"
        );
        // On Linux the function that failed is between quotes too, and is no name.
        assert_eq!(
            describe_mic_open_error("ALSA function 'snd_pcm_open' failed with error 'I/O error (5)' [rate=48000 ch=1 fmt=F32 tries=2]"),
            "alsa snd_pcm_open code=5 rate=48000 ch=1 fmt=F32 tries=2"
        );
        assert_eq!(
            describe_mic_open_error("PipeWire input 'Micro d'Alice': ALSA function 'snd_pcm_hw_params' failed with error 'Invalid argument (22)'"),
            "alsa snd_pcm_hw_params code=22"
        );
        for named in [
            "ALSA function 'Micro d'Alice' failed with error 'I/O error (5)'",
            "PipeWire input 'Micro d'Alice' failed: broken (os error 5)",
            "PipeWire input 'Micro d'Alice' has no target node",
            "Bluetooth headset 'Micro d'Alice' failed to expose HFP microphone",
        ] {
            assert!(!describe_mic_open_error(named).contains("alice"), "{named}");
        }
    }

    #[test]
    fn mic_xrun_log_cadence_is_logarithmic_for_bt_hfp() {
        assert!(should_log_mic_xrun(1));
        assert!(!should_log_mic_xrun(2));
        assert!(should_log_mic_xrun(10));
        assert!(!should_log_mic_xrun(25));
        assert!(should_log_mic_xrun(50));
        assert!(!should_log_mic_xrun(75));
        assert!(should_log_mic_xrun(200));
        assert!(!should_log_mic_xrun(500));
        assert!(should_log_mic_xrun(1000));
        assert!(!should_log_mic_xrun(9950));
        assert!(should_log_mic_xrun(10000));
    }
}
