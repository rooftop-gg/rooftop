//! The soundbox: its loudness evened out and limited, its sounds as WAV.
use super::*;

pub(super) const MAX_ACTIVE_SOUNDBOX_CLIPS: usize = 16;

/// Target active RMS for Soundbox playback loudness normalization (~-18 dBFS).
pub const SOUNDBOX_TARGET_RMS: f32 = 0.125;

/// Minimum sample amplitude counted toward active RMS (ignores near-silence < -40 dBFS).
pub(super) const SOUNDBOX_ACTIVE_THRESH: f32 = 0.01;

/// True-peak safety ceiling (~-0.45 dBFS) so boosted clips never clip.
pub(super) const SOUNDBOX_PEAK_CEIL: f32 = 0.95;

/// Bounded playback normalization gain range (~-12 dB to +9.5 dB).
pub(super) const SOUNDBOX_NORM_MIN_GAIN: f32 = 0.25;

pub(super) const SOUNDBOX_NORM_MAX_GAIN: f32 = 3.0;

/// Compute playback loudness normalization gain for a 48 kHz `i16` Soundbox clip.
/// Measures active RMS (ignoring near-silence `< 0.01`), targets `-18 dBFS` (`0.125`),
/// clamps to `[0.25, 3.0]`, and caps so true peak never exceeds `0.95`.
pub fn compute_soundbox_norm_gain(pcm: &[i16]) -> f32 {
    if pcm.is_empty() {
        return 1.0;
    }
    let mut sum_sq = 0.0f64;
    let mut active = 0usize;
    let mut peak = 0.0f32;
    for &s in pcm {
        let a = (s as f32 / 32768.0).abs();
        if a > peak {
            peak = a;
        }
        if a >= SOUNDBOX_ACTIVE_THRESH {
            sum_sq += (a as f64) * (a as f64);
            active += 1;
        }
    }
    if active == 0 || peak <= 1e-6 {
        return 1.0;
    }
    let active_rms = (sum_sq / active as f64).sqrt() as f32;
    if active_rms <= 1e-6 {
        return 1.0;
    }
    let desired = (SOUNDBOX_TARGET_RMS / active_rms)
        .clamp(SOUNDBOX_NORM_MIN_GAIN, SOUNDBOX_NORM_MAX_GAIN);
    let peak_cap = SOUNDBOX_PEAK_CEIL / peak;
    desired.min(peak_cap)
}

/// Normalize a Soundbox clip in place toward `-18 dBFS` active RMS without clipping.
/// Returns the applied linear gain.
pub fn normalize_soundbox_pcm(pcm: &mut [i16]) -> f32 {
    let gain = compute_soundbox_norm_gain(pcm);
    if (gain - 1.0).abs() <= 0.01 {
        return 1.0;
    }
    for s in pcm.iter_mut() {
        let scaled = (*s as f32 / 32768.0) * gain;
        *s = (scaled.clamp(-1.0, 1.0) * 32767.0).round() as i16;
    }
    gain
}

pub(super) struct ActiveSoundboxClip {
    pub(super) sender: Option<String>,
    pub(super) pcm: Arc<Vec<i16>>,
    pub(super) pos: usize,
    pub(super) gain: f32,
}

pub(super) fn soft_limit_soundbox(mixed: f32) -> f32 {
    if mixed.abs() > 0.5 {
        mixed.signum() * (0.5 + 0.48 * ((mixed.abs() - 0.5) * 2.0).tanh())
    } else {
        mixed
    }
}

/// Stable machine-readable error code returned by [`encode_soundbox_wav`] when a clip is silent or too short.
pub const SOUND_SILENT_CODE: &str = "sound_silent";

/// Convert any supported audio file into Rooftop's exact Soundbox WAV format
/// (matching `src/runtime/soundbox.ts`: trim leading silence, max 5.0 s, mono 48 kHz 16-bit PCM,
/// RMS-leveled to ~-18 dBFS capped at 0.95 peak, 20 ms fade-out, <= 520 000 bytes).
pub fn encode_soundbox_wav(bytes: &[u8], ext: &str) -> Result<Vec<u8>, String> {
    let pcm = decode_audio_bytes_any(bytes, ext)
        .ok_or_else(|| "Format audio non supporté (MP3, WAV, OGG, OPUS, WEBA, M4A, AAC, FLAC ou AIFF)".to_string())?;

    // Trim leading silence (|sample| < 0.003 * 32768 ~= 98), falling back to 0.0015 (~-56 dBFS) for quiet clips.
    let mut start = pcm
        .iter()
        .position(|&s| (s as f32).abs() / 32768.0 >= 0.003)
        .unwrap_or(pcm.len());
    if start >= pcm.len() {
        start = pcm
            .iter()
            .position(|&s| (s as f32).abs() / 32768.0 >= 0.0015)
            .unwrap_or(pcm.len());
    }
    let max_samples = (SAMPLE_RATE as usize) * 5;
    let slice = &pcm[start..pcm.len().min(start + max_samples)];
    if slice.len() < (SAMPLE_RATE as usize) / 10 {
        return Err(SOUND_SILENT_CODE.to_string());
    }

    // RMS-level audible samples toward ~-18 dBFS (0.125), never exceeding 0.95 peak.
    let mut sum = 0.0f64;
    let mut heard = 0usize;
    let mut peak = 0.0f32;
    for &s in slice {
        let f = (s as f32 / 32768.0).abs();
        if f > peak {
            peak = f;
        }
        if f > 0.01 {
            sum += (f as f64) * (f as f64);
            heard += 1;
        }
    }
    let loud = if heard > 0 {
        (sum / heard as f64).sqrt() as f32
    } else {
        0.0
    };
    let gain = if loud > 1e-6 {
        (0.125 / loud).min(0.95 / peak.max(1e-6))
    } else {
        1.0
    };

    let fade = slice.len().min((SAMPLE_RATE as usize) / 50); // 20 ms fade-out
    let data_bytes = (slice.len() * 2) as u32;
    let mut wav = Vec::with_capacity(44 + data_bytes as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36u32 + data_bytes).to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes()); // PCM chunk size
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM format
    wav.extend_from_slice(&1u16.to_le_bytes()); // 1 channel (mono)
    wav.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    wav.extend_from_slice(&(SAMPLE_RATE * 2).to_le_bytes()); // byte rate
    wav.extend_from_slice(&2u16.to_le_bytes()); // block align
    wav.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());

    let n = slice.len();
    for (i, &s) in slice.iter().enumerate() {
        let f = s as f32 / 32768.0;
        let faded = if i >= n - fade && fade > 0 {
            (n - i) as f32 / fade as f32
        } else {
            1.0
        };
        let v = (f * gain * faded).clamp(-1.0, 1.0);
        let sample = (v * 32767.0).round() as i16;
        wav.extend_from_slice(&sample.to_le_bytes());
    }
    Ok(wav)
}
