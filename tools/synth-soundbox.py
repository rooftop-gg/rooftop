#!/usr/bin/env python3
"""
Rooftop Soundbox Synthesizer (8 starter clips).

Crafted in Rooftop's exact Art Direction (Intimate Obsidian #0A0A0C, Electric Violet #6554FA,
warm night-lounge Rhodes Crepuscule, smoked glass, rosewood marimba, studio brushed jazz drums,
velvet muted brass, silk high-frequency rolloff, unified D-major / B-minor9 harmonic world,
ITU-R BS.1770-4 K-weighted loudness calibration):

  ROOFTOP (8 cohesive night-lounge sounds — replacing harsh stock/meme clips):
    1. airhorn   — Plush modern neo-soul brass-stab 3-blast fanfare in D major + Rhodes Crepuscule bloom
    2. rimshot   — Intimate jazz-lounge brushed snare rim + warm floor tom + silky close hi-hat splash
    3. applause  — Warm intimate jazz-club applause (diffused velvet multi-hand wash + soft Dmaj9 Rhodes glow)
    4. laugh     — Cheeky bouncy rosewood-marimba & kalimba 'ha-ha-ha-ha!' chuckle motif in D major
    5. trombone  — Smooth midnight-lounge muted flugel/trombone 'wah-wah-wah-waaaah' resolving to D
    6. boo       — Deep velvety obsidian low-horn & felt-thud comedic 'nope / hou!' downward groan
    7. crickets  — Authentic warm late-summer night crickets (true wing-trill stridulation, silk-tamed)
    8. levelup   — Gleaming smoked-glass & Rhodes Crepuscule D-major9 celebration fanfare

Writes 44.1 kHz mono 96 kbps MP3 assets to clients/web/runtime/sounds/box/ (the desktop app embeds the same files).
"""
from __future__ import annotations

import argparse
import math
import pathlib
import subprocess
import numpy as np

SR = 44100
ROOT = pathlib.Path(__file__).resolve().parent.parent
WEB_BOX = ROOT / "src" / "runtime" / "sounds" / "box"


# =============================================================================
# Core DSP Filters & Rooftop K-Weighted Mastering Chain
# =============================================================================

def biquad_filter(x: np.ndarray, b0: float, b1: float, b2: float, a1: float, a2: float) -> np.ndarray:
    out = np.empty_like(x, dtype=np.float64)
    z1 = 0.0
    z2 = 0.0
    for i in range(len(x)):
        xi = float(x[i])
        y = b0 * xi + z1
        z1 = b1 * xi - a1 * y + z2
        z2 = b2 * xi - a2 * y
        out[i] = y
    return out


def butter_lowpass(x: np.ndarray, cutoff_hz: float, q: float = 0.7071) -> np.ndarray:
    w0 = 2.0 * math.pi * min(cutoff_hz, SR * 0.45) / SR
    c, s = math.cos(w0), math.sin(w0)
    alpha = s / (2.0 * q)
    a0 = 1.0 + alpha
    b0 = ((1.0 - c) * 0.5) / a0
    b1 = (1.0 - c) / a0
    b2 = b0
    a1 = (-2.0 * c) / a0
    a2 = (1.0 - alpha) / a0
    return biquad_filter(x, b0, b1, b2, a1, a2)


def butter_highpass(x: np.ndarray, cutoff_hz: float = 55.0, q: float = 0.7071) -> np.ndarray:
    w0 = 2.0 * math.pi * max(20.0, cutoff_hz) / SR
    c, s = math.cos(w0), math.sin(w0)
    alpha = s / (2.0 * q)
    a0 = 1.0 + alpha
    b0 = ((1.0 + c) * 0.5) / a0
    b1 = -(1.0 + c) / a0
    b2 = b0
    a1 = (-2.0 * c) / a0
    a2 = (1.0 - alpha) / a0
    return biquad_filter(x, b0, b1, b2, a1, a2)


def bandpass(x: np.ndarray, center_hz: float, q: float = 1.5) -> np.ndarray:
    w0 = 2.0 * math.pi * min(max(center_hz, 40.0), SR * 0.45) / SR
    c, s = math.cos(w0), math.sin(w0)
    alpha = s / (2.0 * q)
    a0 = 1.0 + alpha
    b0 = alpha / a0
    b1 = 0.0
    b2 = -alpha / a0
    a1 = (-2.0 * c) / a0
    a2 = (1.0 - alpha) / a0
    return biquad_filter(x, b0, b1, b2, a1, a2)


def time_varying_svf(
    x: np.ndarray,
    freq_arr: np.ndarray,
    q: float = 1.1,
    mode: str = "lp",
) -> np.ndarray:
    """TPT-stable state-variable filter with per-sample cutoff trajectory."""
    n = len(x)
    out = np.empty(n, dtype=np.float64)
    ic1eq = 0.0
    ic2eq = 0.0
    k = 1.0 / max(0.35, q)
    for i in range(n):
        fc = min(max(float(freq_arr[i]), 60.0), SR * 0.40)
        g = math.tan(math.pi * fc / SR)
        a1 = 1.0 / (1.0 + g * (g + k))
        a2 = g * a1
        a3 = g * a2
        v0 = float(x[i])
        v3 = v0 - ic2eq
        v1 = a1 * ic1eq + a2 * v3
        v2 = ic2eq + a2 * ic1eq + a3 * v3
        ic1eq = 2.0 * v1 - ic1eq
        ic2eq = 2.0 * v2 - ic2eq
        if mode == "bp":
            out[i] = v1
        elif mode == "hp":
            out[i] = v0 - k * v1 - v2
        else:
            out[i] = v2
    return out


def add_lounge_space(x: np.ndarray, wet: float = 0.09, tail_ms: float = 95.0) -> np.ndarray:
    """Intimate dark night-lounge early reflections + velvety damped short studio room tail."""
    if wet <= 0.0:
        return x
    warm = butter_lowpass(x, 2400.0)
    taps = [
        (0.011, 0.95),
        (0.019, 0.68),
        (0.029, 0.48),
        (0.041, 0.34),
        (0.056, 0.22),
        (0.074, 0.14),
    ]
    out = x.copy()
    scale = tail_ms / 95.0
    for dt_s, g in taps:
        d = int(dt_s * scale * SR)
        if 0 < d < len(x):
            out[d:] += (wet * g) * warm[:-d]
    return out


def add_smooth_room_diffusion(x: np.ndarray, wet: float = 0.28, dur_s: float = 0.16, seed: int = 99) -> np.ndarray:
    """FFT convolution with a smooth warm exponentially-decayed studio room impulse response."""
    rng = np.random.default_rng(seed)
    ir_n = int(dur_s * SR)
    t = np.arange(ir_n, dtype=np.float64) / SR
    ir = rng.standard_normal(ir_n) * np.exp(-t / (dur_s * 0.26))
    ir = butter_lowpass(butter_highpass(ir, 180.0), 3200.0)
    ir /= max(1e-9, float(np.sqrt(np.sum(ir * ir))))
    # Direct + smooth room wash via FFT
    n_fft = 1 << int(math.ceil(math.log2(len(x) + ir_n)))
    conv = np.fft.irfft(np.fft.rfft(x, n_fft) * np.fft.rfft(ir, n_fft), n_fft)[: len(x)]
    return x + wet * conv


def k_weighted_active_rms_db(x: np.ndarray) -> float:
    """ITU-R BS.1770-4 K-weighted active loudness (dBFS) at 44.1 kHz."""
    s1 = biquad_filter(
        x,
        1.5308412300503478,
        -2.650979995154729,
        1.1690790799215869,
        -1.6636551132560204,
        0.7125954280732254,
    )
    kw = biquad_filter(
        s1,
        1.0,
        -2.0,
        1.0,
        -1.9891696736297957,
        0.9891990357870394,
    )
    pk = float(np.max(np.abs(kw))) if len(kw) else 1e-9
    gate = pk * (10.0 ** (-36.0 / 20.0))
    active = kw[np.abs(kw) >= gate]
    if len(active) == 0:
        return -90.0
    rms = float(np.sqrt(np.mean(active * active)))
    return 20.0 * math.log10(max(rms, 1e-9))


def master(
    buf: np.ndarray,
    target_lufs: float = -16.0,
    max_peak_db: float = -4.5,
    fade_ms: float = 24.0,
    sat: float = 1.06,
    hp_hz: float = 55.0,
    silk_hz: float | None = 4800.0,
) -> np.ndarray:
    x = butter_highpass(buf.astype(np.float64), hp_hz)
    if silk_hz is not None:
        x = butter_lowpass(x, silk_hz)
    x = np.tanh(x * sat) / math.tanh(sat)
    fade = min(len(x), int((fade_ms / 1000.0) * SR))
    if fade > 1:
        k = np.linspace(0.0, 1.0, fade)
        x[-fade:] *= 0.5 * (1.0 + np.cos(math.pi * k))
    cur_lufs = k_weighted_active_rms_db(x)
    gain_db = target_lufs - cur_lufs
    pk = float(np.max(np.abs(x))) if len(x) else 1e-9
    pk_db = 20.0 * math.log10(max(pk, 1e-9))
    if pk_db + gain_db > max_peak_db:
        gain_db = max_peak_db - pk_db
    scale = 10.0 ** (gain_db / 20.0)
    return np.clip(x * scale, -0.96, 0.96)


def mix_into(dst: np.ndarray, start_s: float, src: np.ndarray, gain: float = 1.0) -> None:
    st = int(round(start_s * SR))
    if st >= len(dst):
        return
    if st < 0:
        src = src[-st:]
        st = 0
    n = min(len(src), len(dst) - st)
    if n > 0:
        dst[st : st + n] += gain * src[:n]


# =============================================================================
# Rooftop Shared Instrument Primitives
# =============================================================================

def synth_rhodes(
    freq: float,
    decay_s: float,
    dur_s: float | None = None,
    bright: float = 0.62,
    attack_s: float = 0.005,
    shimmer: float = 0.10,
    tine_bite: float = 0.10,
) -> np.ndarray:
    """Signature Rooftop 'Rhodes Crepuscule' electric piano voice."""
    if dur_s is None:
        dur_s = min(2.0, decay_s * 5.2 + 0.04)
    n = int(dur_s * SR)
    t = np.arange(n, dtype=np.float64) / SR
    env_a = np.where(t < attack_s, 0.5 * (1.0 - np.cos(math.pi * np.minimum(1.0, t / attack_s))), 1.0)
    partials = [
        (1.0, 1.00, 1.00),
        (1.0007, 0.22, 0.90),
        (2.0, 0.14 + 0.24 * bright, 0.50),
        (3.0, 0.02 + 0.11 * bright, 0.28),
        (4.0, 0.008 + 0.045 * bright, 0.18),
    ]
    if shimmer > 0.0:
        partials.append((2.0032, shimmer, 0.66))
        partials.append((4.0045, shimmer * 0.36, 0.34))
    val = np.zeros(n, dtype=np.float64)
    for mult, p_amp, dr in partials:
        val += p_amp * np.exp(-t / (decay_s * dr)) * np.sin(2.0 * math.pi * (freq * mult) * t)
    if tine_bite > 0.0:
        tine_f = min(freq * 6.27, 4200.0)
        val += tine_bite * np.exp(-t / 0.016) * np.sin(2.0 * math.pi * tine_f * t)
    return env_a * val


def synth_glass_marimba(
    freq: float,
    decay_s: float,
    bright: float = 0.58,
    sub_felt: float = 0.22,
    micro_lift: float = 1.0,
    attack_s: float = 0.0035,
    seed: int = 1,
) -> np.ndarray:
    """Signature Rooftop warm rosewood-marimba / smoked-glass pluck."""
    dur_s = decay_s * 5.0 + 0.03
    n = int(dur_s * SR)
    t = np.arange(n, dtype=np.float64) / SR
    settle = 1.0 + (micro_lift - 1.0) * np.exp(-t / 0.011)
    f = freq * settle
    ph = np.cumsum(2.0 * math.pi * f / SR)
    ph2 = np.cumsum(2.0 * math.pi * (f * 2.0) / SR)
    ph4 = np.cumsum(2.0 * math.pi * (f * 3.98) / SR)
    ph_sub = np.cumsum(2.0 * math.pi * (freq * 0.5) / SR)

    env_a = np.where(t < attack_s, 0.5 * (1.0 - np.cos(math.pi * np.minimum(1.0, t / attack_s))), 1.0)
    sig = (
        1.00 * np.exp(-t / decay_s) * np.sin(ph)
        + (0.14 + 0.22 * bright) * np.exp(-t / (decay_s * 0.42)) * np.sin(ph2)
        + (0.08 + 0.18 * bright) * np.exp(-t / (decay_s * 0.20)) * np.sin(ph4)
        + sub_felt * np.exp(-t / min(0.035, decay_s * 0.55)) * np.sin(ph_sub)
    )
    rng = np.random.default_rng(seed)
    mallet_n = min(n, int(0.012 * SR))
    if mallet_n > 0:
        wn = rng.standard_normal(mallet_n)
        mallet = butter_lowpass(wn, 2200.0) * np.exp(-t[:mallet_n] / 0.0022)
        sig[:mallet_n] += (0.09 + 0.08 * bright) * mallet
    return env_a * sig


def synth_detent(tone_hz: float, dur_s: float = 0.018, crisp: float = 0.48, seed: int = 7) -> np.ndarray:
    n = int(dur_s * SR)
    t = np.arange(n, dtype=np.float64) / SR
    rng = np.random.default_rng(seed)
    wn = rng.standard_normal(n)
    bp = bandpass(wn, tone_hz * 1.4, q=1.5)
    env = np.exp(-t / (dur_s * 0.24))
    body = np.sin(2.0 * math.pi * tone_hz * t) * np.exp(-t / (dur_s * 0.30))
    return env * (crisp * bp + (1.0 - 0.35 * crisp) * body)


def synth_fm_horn_voice(
    f_arr: np.ndarray,
    amp_env: np.ndarray,
    index_peak: float = 2.1,
    index_sustain: float = 0.65,
    attack_s: float = 0.030,
    phase0: float = 0.0,
) -> np.ndarray:
    """
    Chowning-style physical FM brass voice (1:1 carrier:modulator ratio).
    Unlike static organ harmonics, FM brass swells smoothly from pure fundamental -> warm golden
    brass bloom -> rounded velvet sustain, sounding genuinely organic and silky!
    """
    n = len(f_arr)
    t = np.arange(n, dtype=np.float64) / SR
    ph = phase0 + np.cumsum(2.0 * math.pi * f_arr / SR)
    # Brass brightness blooms slightly AFTER amplitude onset (real acoustic lip-buzz physics!)
    idx_rise = 1.0 - np.exp(-t / max(0.006, attack_s))
    idx_settle = index_sustain + (index_peak - index_sustain) * np.exp(-np.maximum(0.0, t - attack_s) / 0.14)
    mod_idx = idx_rise * idx_settle
    # Soft 1:1 brass carrier + subtle sub-warmth
    return amp_env * (np.sin(ph + mod_idx * np.sin(ph)) + 0.20 * np.sin(ph))


def synth_obsidian_kick(start_f: float = 128.0, end_f: float = 58.0, dur_s: float = 0.16) -> np.ndarray:
    """Tight warm felt sub-punch anchoring brass/fanfare hits."""
    n = int(dur_s * SR)
    t = np.arange(n, dtype=np.float64) / SR
    f = end_f + (start_f - end_f) * np.exp(-t / 0.018)
    ph = np.cumsum(2.0 * math.pi * f / SR)
    env = (1.0 - np.exp(-t / 0.0025)) * np.exp(-t / 0.048)
    return env * np.sin(ph)


# =============================================================================
# The 8 Rooftop DA Soundboard Clips (V2 — Studio-Polished, Zero Harshness/Cheesiness)
# =============================================================================

def build_airhorn() -> np.ndarray:
    """
    1. airhorn (Klaxon): Plush Neo-Soul / Rooftop Obsidian Hype Horn (3-blast fanfare in D major).
    Uses Chowning FM velvet brass voices + warm felt sub-punch + glowing Rhodes Crepuscule chord
    on the sustained 3rd blast! Instantly hype & fun, zero Casio buzz, zero MLG ear-bleed.
    """
    dur = 1.24
    b = np.zeros(int(dur * SR), dtype=np.float64)

    def plush_blast(blast_dur: float, gain: float, bright: float, vib: float = 0.0) -> np.ndarray:
        n = int((blast_dur + 0.18) * SR)
        t = np.arange(n, dtype=np.float64) / SR
        scoop = 1.0 - 0.022 * np.exp(-t / 0.016)
        vib_mod = 1.0 + vib * (1.0 - np.exp(-t / 0.15)) * np.sin(2.0 * math.pi * 5.2 * t)
        atk = np.minimum(1.0, t / 0.012) ** 0.7
        rel = np.where(t < blast_dur, 1.0, np.exp(-(t - blast_dur) / 0.045))
        env = atk * rel
        # Warm open French-horn / flugelhorn triad voicing (D4, A4, D5, F#5) with subtle lush chorus
        voicing = [
            (293.66, 0.58, 0.0),
            (440.00, 0.52, 0.6),
            (587.33, 0.72, 1.3),
            (589.10, 0.34, 2.2),  # gentle 5-cent ensemble shimmer
            (739.99, 0.36, 2.9),
        ]
        out = np.zeros(n, dtype=np.float64)
        for f0, va, p0 in voicing:
            f_arr = f0 * scoop * vib_mod
            out += va * synth_fm_horn_voice(
                f_arr, env,
                index_peak=1.55 * bright,
                index_sustain=0.55 * bright,
                attack_s=0.020,
                phase0=p0,
            )
        return gain * butter_lowpass(out, 2850.0)

    # Iconic syncopated 3-hit celebration: BA! — BA! — BAAAAH!
    mix_into(b, 0.000, synth_obsidian_kick(132.0, 62.0), gain=0.48)
    mix_into(b, 0.000, plush_blast(0.108, gain=0.86, bright=1.00))

    mix_into(b, 0.158, synth_obsidian_kick(138.0, 66.0), gain=0.50)
    mix_into(b, 0.158, plush_blast(0.108, gain=0.92, bright=1.08))

    mix_into(b, 0.316, synth_obsidian_kick(146.8, 68.0, dur_s=0.22), gain=0.56)
    mix_into(b, 0.316, plush_blast(0.600, gain=1.00, bright=1.18, vib=0.0045))

    # Signature Rooftop Rhodes Crepuscule sparkle bloom right on the 3rd big hit
    mix_into(b, 0.316, synth_rhodes(587.33, decay_s=0.38, bright=0.64, shimmer=0.14), gain=0.40)
    mix_into(b, 0.324, synth_rhodes(880.00, decay_s=0.40, bright=0.68, shimmer=0.16), gain=0.36)
    mix_into(b, 0.332, synth_rhodes(1174.66, decay_s=0.42, bright=0.72, shimmer=0.18), gain=0.32)
    mix_into(b, 0.340, synth_rhodes(1479.98, decay_s=0.44, bright=0.74, shimmer=0.18), gain=0.26)

    b = add_smooth_room_diffusion(add_lounge_space(b, wet=0.08), wet=0.16, dur_s=0.18, seed=101)
    return master(b, target_lufs=-15.8, max_peak_db=-4.5, fade_ms=42, sat=1.10, silk_hz=4300.0)


def build_rimshot() -> np.ndarray:
    """
    2. rimshot (Ba dum tss): Intimate studio jazz-lounge rimshot.
    Crisp maple snare + wood stick-rim -> warm resonant floor tom -> silky airy dark hi-hat splash
    (smooth non-ringing shimmer, zero synth-bell artifacts!).
    """
    dur = 1.18
    b = np.zeros(int(dur * SR), dtype=np.float64)
    rng = np.random.default_rng(209)

    # "Ba" (0.00s): authentic tight studio acoustic snare (wood crack + tuned drumhead + crisp snare wires)
    n_sn = int(0.24 * SR)
    t = np.arange(n_sn, dtype=np.float64) / SR
    f_sn = 198.0 + 165.0 * np.exp(-t / 0.009)
    ph_sn = np.cumsum(2.0 * math.pi * f_sn / SR)
    head = 0.85 * np.exp(-t / 0.038) * np.sin(ph_sn) + 0.32 * np.exp(-t / 0.018) * np.sin(1.62 * ph_sn)
    # Crisp maple stick-on-hoop crack (ultra-short 3ms broadband wood snap)
    crack = bandpass(rng.standard_normal(n_sn), 1850.0, q=0.8) * np.exp(-t / 0.0038)
    # Realistic snare wire rattle (two broad non-ringing bands: 1.5k body + 3.4k air)
    wn_sn = rng.standard_normal(n_sn)
    wires = (
        0.75 * bandpass(wn_sn, 1900.0, q=0.65)
        + 0.90 * bandpass(wn_sn, 3600.0, q=0.70)
    ) * (1.0 - np.exp(-t / 0.0018)) * (0.65 * np.exp(-t / 0.032) + 0.35 * np.exp(-t / 0.088))
    snare = head + 1.15 * crack + 0.88 * wires
    mix_into(b, 0.000, snare, gain=0.96)

    # "Dum" (0.210s): warm round studio floor tom (D3/A2 vibe)
    n_tom = int(0.32 * SR)
    t = np.arange(n_tom, dtype=np.float64) / SR
    f_tom = 116.0 + 82.0 * np.exp(-t / 0.019)
    ph_tom = np.cumsum(2.0 * math.pi * f_tom / SR)
    tom = (
        1.00 * np.exp(-t / 0.095) * np.sin(ph_tom)
        + 0.34 * np.exp(-t / 0.040) * np.sin(1.58 * ph_tom)
    )
    stick = butter_lowpass(rng.standard_normal(n_tom), 1650.0) * np.exp(-t / 0.0032)
    tom = (1.0 - np.exp(-t / 0.002)) * (tom + 0.30 * stick)
    mix_into(b, 0.210, tom, gain=1.08)

    # "Tss!" (0.425s): silky close-miked dark-jazz hi-hat / sizzle splash
    # Pure dense metallic shimmer (broad shaped noise + ultra-subtle high bronze wash, ZERO ringy sine tones!)
    n_hat = int(0.72 * SR)
    t = np.arange(n_hat, dtype=np.float64) / SR
    wn = rng.standard_normal(n_hat)
    # 3 overlapping smooth shimmer bands (dark Turkish jazz bronze profile, silk-rolled above 5 kHz)
    hat_wash = (
        0.52 * bandpass(wn, 2400.0, q=0.60)
        + 0.88 * bandpass(wn, 3900.0, q=0.65)
        + 0.72 * bandpass(wn, 5400.0, q=0.70)
    )
    # Subtle bronze shimmer texture via 40 quiet random-phase high partials (smooth metallic sheen, no single pitch!)
    sheen = np.zeros(n_hat, dtype=np.float64)
    for _ in range(36):
        f_p = rng.uniform(2100.0, 5600.0)
        p_0 = rng.uniform(0.0, 2.0 * math.pi)
        sheen += np.sin(2.0 * math.pi * f_p * t + p_0)
    sheen *= 0.045
    # Crisp wood tip strike + natural dark-hat swell & silky release
    tip = bandpass(rng.standard_normal(n_hat), 3200.0, q=1.2) * np.exp(-t / 0.004)
    hat_env = (1.0 - np.exp(-t / 0.0035)) * (0.55 * np.exp(-t / 0.115) + 0.45 * np.exp(-t / 0.330))
    hat = hat_env * (hat_wash + sheen) + 0.55 * tip
    mix_into(b, 0.425, hat, gain=0.92)

    b = add_smooth_room_diffusion(add_lounge_space(b, wet=0.07), wet=0.14, dur_s=0.14, seed=209)
    return master(b, target_lufs=-16.0, max_peak_db=-4.5, fade_ms=35, sat=1.08, silk_hz=5400.0)


def build_applause() -> np.ndarray:
    """
    3. applause (Bravo): Warm intimate studio 'Bravo!' — crisp, unmistakably human rhythmic
    close-miked handclaps from 3 friends clapping together in unison (clear rhythmic beats so
    zero rain/static smear!) cradled by a celebratory Rooftop Rhodes Crepuscule D-major9 flourish.
    """
    dur = 1.38
    n_tot = int(dur * SR)
    b = np.zeros(n_tot, dtype=np.float64)
    rng = np.random.default_rng(333)

    def crisp_studio_clap(pitch_scale: float = 1.0) -> np.ndarray:
        """Studio TR-808/acoustic-hybrid crisp palm clap: 3 rapid finger-flams + cupped palm body."""
        n = int(0.085 * SR)
        t = np.arange(n, dtype=np.float64) / SR
        wn = rng.standard_normal(n)
        # Wide palm resonance (1.15 kHz chest/cup + 2.2 kHz skin slap, gentle Q=1.25 = natural palm!)
        slap_noise = (
            1.00 * bandpass(wn, 1150.0 * pitch_scale, q=1.25)
            + 0.72 * bandpass(wn, 2250.0 * pitch_scale, q=1.10)
        )
        # Signature human handclap 3-micro-slap flam (0ms, 9ms, 18ms) -> instant palm recognition!
        env = np.zeros(n, dtype=np.float64)
        for st_ms, amp_f, dec_ms in [(0.0, 0.65, 3.2), (8.5, 0.80, 3.6), (17.0, 1.00, 16.0)]:
            st_s = st_ms / 1000.0
            m = t >= st_s
            env[m] += amp_f * np.exp(-(t[m] - st_s) / (dec_ms / 1000.0))
        # Subtle warm cupped-palm hollow thump (~310 Hz)
        cup = 0.24 * np.sin(2.0 * math.pi * (310.0 * pitch_scale) * t) * np.exp(-t / 0.011)
        return env * slap_noise + cup

    # 5 rhythmic enthusiastic studio claps (3 friends clapping together with tiny ~14-26 ms human spread!)
    # Pattern: clap — clap — clap — clap — CLAP! (instant 'Bravo!' energy, zero continuous noise hiss!)
    clap_beats = [
        (0.000, 0.78),
        (0.185, 0.88),
        (0.370, 0.96),
        (0.555, 1.00),
        (0.760, 0.82),
        (0.975, 0.56),
    ]
    friends = [
        (0.000, 0.96, 1.00),  # close warm palm
        (0.016, 1.10, 0.82),  # slightly brighter palm
        (0.031, 0.86, 0.74),  # deeper cupped palm
        (0.044, 1.04, 0.58),  # 4th friend slightly off-beat
    ]
    claps = np.zeros(n_tot, dtype=np.float64)
    for beat_t, beat_amp in clap_beats:
        for f_off, f_pitch, f_amp in friends:
            jit_t = float(rng.uniform(-0.006, 0.009))
            jit_p = float(rng.uniform(0.95, 1.05))
            mix_into(claps, max(0.0, beat_t + f_off + jit_t), crisp_studio_clap(f_pitch * jit_p), gain=beat_amp * f_amp * 0.42)

    claps = add_smooth_room_diffusion(add_lounge_space(claps, wet=0.09), wet=0.22, dur_s=0.14, seed=333)
    b += claps

    # Warm celebratory Rooftop 'Bravo!' Rhodes + smoked-glass cadence blooming joyfully alongside the claps
    mix_into(b, 0.004, synth_glass_marimba(587.33, decay_s=0.09, bright=0.58, sub_felt=0.18, seed=340), gain=0.38)
    mix_into(b, 0.092, synth_glass_marimba(739.99, decay_s=0.10, bright=0.62, sub_felt=0.16, seed=341), gain=0.44)
    mix_into(b, 0.185, synth_rhodes(587.33, decay_s=0.42, bright=0.56, shimmer=0.12, tine_bite=0.06), gain=0.42)
    mix_into(b, 0.195, synth_rhodes(880.00, decay_s=0.44, bright=0.60, shimmer=0.14, tine_bite=0.06), gain=0.38)
    mix_into(b, 0.205, synth_rhodes(1108.73, decay_s=0.46, bright=0.64, shimmer=0.16, tine_bite=0.06), gain=0.34)
    mix_into(b, 0.215, synth_rhodes(1479.98, decay_s=0.48, bright=0.66, shimmer=0.16, tine_bite=0.06), gain=0.26)

    return master(b, target_lufs=-16.0, max_peak_db=-4.5, fade_ms=48, sat=1.06, silk_hz=4500.0)


def build_laugh() -> np.ndarray:
    """
    4. laugh (Rires): Cheeky Rooftop rosewood-marimba & kalimba 'ha-ha-ha-ha!' giggle motif!
    Distinct laughing rhythm: 3 playful rising 'he-he-he' hops + joyous 'HA-ha-ha-ha!' cascade
    in D major with bouncy vocal-like pitch flicks — warm, fun, unmistakably Rooftop.
    """
    dur = 1.02
    b = np.zeros(int(dur * SR), dtype=np.float64)

    # Unmistakable comedic chuckle rhythm: quick cheeky burst + playful descending giggle tumble!
    notes = [
        # Quick cheeky "he-he-HE!" inhale/spark
        (0.000, 739.99, 0.72, 0.048, 0.92),   # F#5
        (0.075, 880.00, 0.84, 0.052, 0.94),   # A5
        (0.150, 1174.66, 0.98, 0.070, 1.06),  # D6 "HE!"
        # Playful bouncy chuckle "ha - ha - ha - ha!"
        (0.275, 1174.66, 0.94, 0.062, 1.07),  # D6 "ha"
        (0.375, 987.77, 0.90, 0.064, 1.06),   # B5 "ha"
        (0.475, 1174.66, 0.92, 0.064, 1.07),  # D6 "ha"
        (0.580, 987.77, 0.82, 0.068, 1.05),   # B5 "ha"
        (0.688, 880.00, 0.74, 0.078, 1.04),   # A5 "ha"
        (0.800, 739.99, 0.62, 0.120, 1.02),   # F#5 warm amused wink
    ]
    for idx, (st, freq, amp, dec, lift) in enumerate(notes):
        mix_into(
            b,
            st,
            synth_glass_marimba(freq, decay_s=dec, bright=0.62, sub_felt=0.20, micro_lift=lift, attack_s=0.0028, seed=420 + idx),
            gain=amp,
        )
    # Soft warm Rhodes shimmer accent on the two chuckle peaks so it sits right next to join/wizz
    mix_into(b, 0.150, synth_rhodes(587.33, decay_s=0.14, bright=0.50, shimmer=0.08, tine_bite=0.04), gain=0.22)
    mix_into(b, 0.275, synth_rhodes(440.00, decay_s=0.18, bright=0.45, shimmer=0.08, tine_bite=0.04), gain=0.24)
    mix_into(b, 0.800, synth_rhodes(587.33, decay_s=0.16, bright=0.42, shimmer=0.06, tine_bite=0.02), gain=0.18)

    return master(add_lounge_space(b, wet=0.085), target_lufs=-16.0, max_peak_db=-4.5, fade_ms=28, sat=1.06, silk_hz=4700.0)


def build_trombone() -> np.ndarray:
    """
    5. trombone (Raté): Smooth midnight jazz-club velvety muted flugel/trombone!
    Classic 4-note comedic descent (F#4 -> F4 -> E4 -> Eb4 sliding sadly down to D4) using warm
    Chowning FM brass + gentle mellow plunger sweep (ZERO nasal kazoo buzz!).
    """
    dur = 1.54
    b = np.zeros(int(dur * SR), dtype=np.float64)

    def velvet_wah_note(
        f_start: float,
        f_end: float,
        note_dur: float,
        amp: float,
        wah_peak: float = 1.65,
        vibrato: bool = False,
    ) -> np.ndarray:
        n = int((note_dur + 0.14) * SR)
        t = np.arange(n, dtype=np.float64) / SR
        u = np.minimum(1.0, t / max(note_dur, 0.05))
        if f_start != f_end:
            slide = np.clip((u - 0.16) / 0.74, 0.0, 1.0)
            slide_s = 0.5 * (1.0 - np.cos(math.pi * slide))
            f = f_start + (f_end - f_start) * slide_s
        else:
            f = np.full(n, f_start, dtype=np.float64)
        # Expressive warm jazz lip bend up into note
        f = f * (1.0 - 0.020 * np.exp(-t / 0.024))
        if vibrato:
            vib_env = np.clip((u - 0.22) / 0.35, 0.0, 1.0)
            f = f * (1.0 + 0.015 * vib_env * np.sin(2.0 * math.pi * 5.2 * t))
        atk = np.minimum(1.0, t / 0.026) ** 0.85
        rel = np.where(t < note_dur, 1.0, np.exp(-(t - note_dur) / 0.045))
        env = atk * rel
        # Smooth FM velvet horn (mod index swells & dips gently = authentic warm plunger 'wah'!)
        ph = np.cumsum(2.0 * math.pi * f / SR)
        wah_curve = np.sin(math.pi * np.minimum(1.0, u * 1.06)) ** 0.9
        mod_idx = 0.35 + (wah_peak - 0.35) * wah_curve
        horn = env * (0.85 * np.sin(ph + mod_idx * np.sin(ph)) + 0.35 * np.sin(ph))
        # Gentle smooth low-pass wah polish (low Q = velvety jazz horn, NEVER nasal kazoo!)
        fc = 680.0 + 1150.0 * wah_curve
        smooth = time_varying_svf(horn, fc, q=0.95, mode="lp")
        return amp * smooth

    # Classic 4-note sad trombone resolving into Rooftop's D key (crisp articulation gaps!)
    mix_into(b, 0.000, velvet_wah_note(369.99, 369.99, 0.195, amp=0.88, wah_peak=1.60))           # F#4 "Wah"
    mix_into(b, 0.275, velvet_wah_note(349.23, 349.23, 0.195, amp=0.90, wah_peak=1.50))           # F4  "wah"
    mix_into(b, 0.550, velvet_wah_note(329.63, 329.63, 0.195, amp=0.92, wah_peak=1.40))           # E4  "wah"
    mix_into(b, 0.825, velvet_wah_note(311.13, 286.00, 0.580, amp=1.00, wah_peak=1.28, vibrato=True))  # Eb4 -> D4 "waaaah~"

    # Whisper-soft moody Rhodes Crepuscule minor chord landing with the final sad slide
    mix_into(b, 0.825, synth_rhodes(293.66, decay_s=0.38, bright=0.28, shimmer=0.04, tine_bite=0.02), gain=0.16)
    mix_into(b, 0.835, synth_rhodes(349.23, decay_s=0.38, bright=0.28, shimmer=0.04, tine_bite=0.02), gain=0.13)

    b = add_smooth_room_diffusion(add_lounge_space(b, wet=0.09), wet=0.18, dur_s=0.18, seed=505)
    return master(b, target_lufs=-16.0, max_peak_db=-4.5, fade_ms=42, sat=1.06, silk_hz=3600.0)


def build_boo() -> np.ndarray:
    """
    6. boo (Hou): Deep velvety obsidian 'nope / hou!' downward comedic muted-horn + felt thud.
    Clean 2-beat dark-lounge disapproval cadence (Eb3 -> A2 tritone drop) — silky, resonant,
    comical, zero stadium mud, zero buzzy synth harshness!
    """
    dur = 0.94
    b = np.zeros(int(dur * SR), dtype=np.float64)

    def obsidian_nope(f_start: float, f_end: float, g_dur: float, amp: float, wobble: bool = False) -> np.ndarray:
        n = int((g_dur + 0.14) * SR)
        t = np.arange(n, dtype=np.float64) / SR
        u = np.minimum(1.0, t / max(g_dur, 0.05))
        f = f_start + (f_end - f_start) * (u ** 1.35)
        if wobble:
            f = f * (1.0 + 0.014 * np.sin(2.0 * math.pi * 6.0 * t) * np.minimum(1.0, u * 2.2))
        atk = np.minimum(1.0, t / 0.016) ** 0.8
        rel = np.where(t < g_dur, 1.0, np.exp(-(t - g_dur) / 0.048))
        env = atk * rel
        # Smooth FM baritone horn + soft octave-down velvet sub-body (classy & comedic!)
        main = synth_fm_horn_voice(f, env, index_peak=1.35, index_sustain=0.50, attack_s=0.025)
        ph_sub = np.cumsum(2.0 * math.pi * (f * 0.5) / SR)
        sub = 0.34 * env * np.sin(ph_sub)
        # Tiny minor-2nd velvet tension rub tucked gently in the attack only (subtle 'nope' color)
        rub = 0.16 * synth_fm_horn_voice(f * 0.94387, env * np.exp(-t / 0.22), index_peak=0.8, index_sustain=0.3)
        return amp * butter_lowpass(main + sub + rub, 1450.0)

    # Beat 1: blunt short obsidian knock + muted low horn; Beat 2: deep comical downward groan
    mix_into(b, 0.000, synth_detent(680.0, dur_s=0.016, crisp=0.35, seed=610), gain=0.18)
    mix_into(b, 0.004, synth_obsidian_kick(155.0, 92.0, dur_s=0.12), gain=0.32)
    mix_into(b, 0.006, obsidian_nope(185.00, 174.61, 0.145, amp=0.88, wobble=False))     # F#3 -> F3 "Uh-"

    mix_into(b, 0.195, synth_obsidian_kick(124.0, 66.0, dur_s=0.18), gain=0.38)
    mix_into(b, 0.195, obsidian_nope(155.56, 110.00, 0.580, amp=1.00, wobble=True))      # Eb3 -> A2 "uuuh~"

    b = add_smooth_room_diffusion(add_lounge_space(b, wet=0.08), wet=0.15, dur_s=0.15, seed=606)
    return master(b, target_lufs=-16.0, max_peak_db=-4.5, fade_ms=42, sat=1.08, hp_hz=45.0, silk_hz=2800.0)


def build_crickets() -> np.ndarray:
    """
    7. crickets (Grillons): Authentic warm late-summer night rooftop crickets!
    Real biological Gryllus field-cricket stridulation: 4 rapid crisp syllables per chirp, each
    syllable amplitude-modulated by ~48 Hz wing-tooth micro-trill around 4.15 kHz + subtle natural
    harmonics, gently silk-warmed so it sounds 100% like REAL crickets (zero microwave beep,
    zero ear-stabbing 8 kHz screech!) over a whisper-soft warm dusk air bed.
    """
    dur = 1.66
    n_tot = int(dur * SR)
    b = np.zeros(n_tot, dtype=np.float64)
    rng = np.random.default_rng(717)

    # Whisper-soft warm dusk breeze bed (fades gently in & out)
    t_all = np.arange(n_tot, dtype=np.float64) / SR
    breeze = butter_lowpass(rng.standard_normal(n_tot), 340.0)
    breeze_env = np.minimum(1.0, t_all / 0.16) * np.minimum(1.0, (dur - t_all) / 0.24)
    b += 0.022 * breeze * breeze_env

    def add_real_cricket(start_s: float, base_hz: float, amp: float, syllables: int = 4, jitter_seed: int = 1) -> None:
        r_loc = np.random.default_rng(jitter_seed)
        syl_dur = 0.032
        syl_step = 0.044
        for s_idx in range(syllables):
            st = start_s + s_idx * syl_step + float(r_loc.uniform(-0.0015, 0.0015))
            n = int(syl_dur * SR)
            t = np.arange(n, dtype=np.float64) / SR
            u = t / syl_dur
            # Organic wing-scraper amplitude contour + subtle natural tooth-strike flutter
            # Real field crickets produce a clean carrier modulated by wing closing (~140 Hz micro-ripple)
            # plus tiny natural frequency FM wobble so it sounds like an insect wing, NEVER a digital beep!
            env = (np.sin(math.pi * u) ** 1.6) * (0.78 + 0.22 * np.sin(2.0 * math.pi * 165.0 * t))
            if s_idx == 0:
                env *= 0.72
            elif s_idx == syllables - 1:
                env *= 0.85
            # Slight downward scraper drag + organic micro-FM shimmer
            f_inst = base_hz * (1.015 - 0.028 * u + 0.004 * np.sin(2.0 * math.pi * 130.0 * t))
            ph = np.cumsum(2.0 * math.pi * f_inst / SR)
            # Wing-membrane resonance: warm fundamental + natural scraping breath noise around carrier
            scrape_noise = bandpass(r_loc.standard_normal(n), base_hz, q=4.5) * 0.42
            sig = (
                1.00 * np.sin(ph)
                + 0.26 * np.sin(ph * 1.005 + 1.1)
                + 0.14 * np.sin(ph * 2.0)  # delicate upper wing overtone (softened by silk LPF)
                + scrape_noise
            )
            mix_into(b, st, env * sig, gain=amp)

    # 3 classic awkward-silence rooftop chirps (natural field cricket pitch ~4.25 kHz, silk-tamed!)
    add_real_cricket(0.035, base_hz=4220.0, amp=0.78, syllables=4, jitter_seed=701)
    add_real_cricket(0.575, base_hz=4195.0, amp=0.84, syllables=4, jitter_seed=702)
    add_real_cricket(1.115, base_hz=4210.0, amp=0.76, syllables=4, jitter_seed=703)
    # Whisper-soft distant second cricket for warm summer night depth
    add_real_cricket(0.330, base_hz=4520.0, amp=0.14, syllables=3, jitter_seed=704)
    add_real_cricket(0.880, base_hz=4495.0, amp=0.12, syllables=3, jitter_seed=705)

    b = add_smooth_room_diffusion(add_lounge_space(b, wet=0.12), wet=0.18, dur_s=0.14, seed=717)
    return master(b, target_lufs=-17.2, max_peak_db=-5.5, fade_ms=55, sat=1.03, silk_hz=5100.0)


def build_levelup() -> np.ndarray:
    """
    8. levelup (Level up): Rooftop Signature Electric-Violet Rhodes Crepuscule Celebration Fanfare!
    Snappy rising D-major9 smoked-glass arpeggio blooming into a radiant Rhodes Crepuscule chord.
    """
    dur = 1.20
    b = np.zeros(int(dur * SR), dtype=np.float64)

    mix_into(b, 0.000, synth_detent(1520.0, dur_s=0.015, crisp=0.45, seed=801), gain=0.20)

    # Snappy gleaming rising smoked-glass + Rhodes arpeggio (58ms steps = ultra-crisp celebration!)
    arp = [
        (0.006, 587.33, 0.58, 0.080),   # D5
        (0.062, 739.99, 0.66, 0.090),   # F#5
        (0.118, 880.00, 0.74, 0.100),   # A5
        (0.174, 1108.73, 0.80, 0.115),  # C#6
        (0.230, 1318.51, 0.86, 0.135),  # E6
    ]
    for idx, (st, freq, amp, dec) in enumerate(arp):
        mix_into(b, st, synth_glass_marimba(freq, decay_s=dec, bright=0.68, sub_felt=0.14, micro_lift=0.98, seed=810 + idx), gain=amp * 0.70)
        mix_into(b, st, synth_rhodes(freq, decay_s=dec * 1.6, bright=0.66, shimmer=0.10), gain=amp * 0.44)

    # Radiant landing chord at t=0.292s: lush D-major9 Rhodes Crepuscule bloom + crystal bell
    chord = [
        (0.292, 293.66, 0.44, 0.36, 0.38, 0.04),  # D4 warm velvet anchor
        (0.292, 587.33, 0.70, 0.38, 0.58, 0.12),  # D5
        (0.299, 880.00, 0.68, 0.40, 0.64, 0.14),  # A5
        (0.306, 1174.66, 0.74, 0.42, 0.70, 0.16), # D6
        (0.313, 1479.98, 0.66, 0.44, 0.74, 0.18), # F#6 luminous top bell
        (0.320, 1760.00, 0.44, 0.42, 0.72, 0.18), # A6 airy sparkle
    ]
    for st, freq, amp, dec, br, sh in chord:
        mix_into(b, st, synth_rhodes(freq, decay_s=dec, bright=br, shimmer=sh, tine_bite=0.10), gain=amp)
    mix_into(b, 0.292, synth_glass_marimba(1479.98, decay_s=0.12, bright=0.76, sub_felt=0.06, seed=888), gain=0.45)

    b = add_smooth_room_diffusion(add_lounge_space(b, wet=0.10), wet=0.14, dur_s=0.16, seed=808)
    return master(b, target_lufs=-16.0, max_peak_db=-4.5, fade_ms=45, sat=1.06, silk_hz=5000.0)


def save_box_mp3(name: str, samples: np.ndarray) -> None:
    WEB_BOX.mkdir(parents=True, exist_ok=True)
    pcm = np.clip(samples * 32767.0, -32768.0, 32767.0).astype("<i2").tobytes()
    web_out = WEB_BOX / f"{name}.mp3"
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "s16le", "-ar", str(SR), "-ac", "1", "-i", "pipe:0",
            "-ac", "1", "-ar", str(SR), "-b:a", "96k",
            str(web_out),
        ],
        input=pcm,
        check=True,
    )
    rms = float(np.sqrt(np.mean(samples * samples)))
    pk = float(np.max(np.abs(samples)))
    klufs = k_weighted_active_rms_db(samples)
    print(
        f"{name:14s} dur={len(samples)/SR*1000:4.0f}ms "
        f"peak={20*math.log10(pk+1e-9):5.1f}dB "
        f"rms={20*math.log10(rms+1e-9):5.1f}dB "
        f"kActive={klufs:5.1f}dB "
        f"bytes={web_out.stat().st_size}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Synthesize Rooftop Soundbox MP3 clips.")
    parser.parse_args()

    print("=== Generating 8 Rooftop Soundbox Clips ===")
    save_box_mp3("airhorn", build_airhorn())
    save_box_mp3("rimshot", build_rimshot())
    save_box_mp3("applause", build_applause())
    save_box_mp3("laugh", build_laugh())
    save_box_mp3("trombone", build_trombone())
    save_box_mp3("boo", build_boo())
    save_box_mp3("crickets", build_crickets())
    save_box_mp3("levelup", build_levelup())


if __name__ == "__main__":
    main()
