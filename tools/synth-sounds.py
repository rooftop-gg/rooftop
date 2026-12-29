#!/usr/bin/env python3
"""
Rooftop UI Sound Kit Synthesizer (all 25 interface sounds).

Sonically tailored to Rooftop's exact Art Direction (Intimate Obsidian #0A0A0C,
Electric Violet #6554FA, Emerald Live #34E58C, Tactile Machined GUI, warm night lounge):
  - ZERO cartoon rubbery boings or flat AI-slop drones.
  - Five strictly separated tactile materials in one cohesive D-major / B-minor9 key so every
    event is unmistakable on first listen (Discord-level clarity, 100% Rooftop luxury dark-mode DA):

  1. Room presence (join, leave, enter, out, hangup, moved):
     Tight smoked-glass + velvet-felt magnetic pulses (short, punchy, non-bell sustain).
     UP crisp glass = arriving / entering; DOWN muted obsidian-felt = leaving / disconnecting.

  2. Hardware switches (mute, unmute, deafen, undeafen, pttOn, pttOff, tick):
     Machined anodized-metal / matte-rubber mechanical detents & deep ANC earcup seals.

  3. Chat & social (message, mention, chat, online, knock, wizz):
     Warm electric-violet Rhodes chimes with musical tail, studio wood knocks, tight haptic buzz.

  4. Broadcast & network (shareOn, shareOff, cut, back):
     Luminous LIVE chord bloom and weighted dark-synth diagnostic tones.

  5. Calls (ring, calling):
     Warm late-night lounge Rhodes-vibraphone ringtone and velvet outgoing purr.
"""
import math
import pathlib
import random
import struct
import subprocess
import tempfile

SR = 44100
OUT_DIR = pathlib.Path(__file__).resolve().parent.parent / 'src' / 'runtime' / 'sounds'


# ---- Rooftop Obsidian / Smoked-Glass / Machined-Hardware DSP primitives ----

def add_glass_pulse(
    buf: list[float],
    start_s: float,
    freq: float,
    amp: float,
    decay_s: float,
    bright: float = 0.65,
    sub_felt: float = 0.25,
    attack_s: float = 0.0028,
    micro_lift: float = 1.0,
) -> None:
    """
    Signature Rooftop presence voice: crisp smoked-glass resonant strike anchored by a warm
    velvet sub-felt impulse (short damped body, NOT a long melodic bell, NOT a rubbery boing).
    `micro_lift` applies a subtle 10 ms initial acoustic pitch settle (1.03 = tiny crisp settle).
    """
    start = int(start_s * SR)
    n = int(min(len(buf) - start, (decay_s * 5.2 + 0.03) * SR))
    if n <= 0:
        return
    rng = random.Random(int(freq * 31) + start)
    lp = 0.0
    phase = 0.0
    phase2 = 0.0
    phase3 = 0.0
    phase_sub = 0.0
    for i in range(n):
        t = i / SR
        # Ultra-subtle 9 ms physical impact settle (gives tactile crispness without "boing")
        settle = 1.0 + (micro_lift - 1.0) * math.exp(-t / 0.008)
        f = freq * settle
        phase += 2.0 * math.pi * f / SR
        phase2 += 2.0 * math.pi * (f * 2.0) / SR
        phase3 += 2.0 * math.pi * (f * 2.998) / SR
        phase_sub += 2.0 * math.pi * (freq * 0.5) / SR

        env_a = 0.5 * (1.0 - math.cos(math.pi * min(1.0, t / attack_s))) if t < attack_s else 1.0
        env1 = math.exp(-t / decay_s)
        env2 = math.exp(-t / (decay_s * 0.48))
        env3 = math.exp(-t / (decay_s * 0.22))
        env_sub = math.exp(-t / min(0.038, decay_s * 0.55))

        sig = (
            1.00 * env1 * math.sin(phase)
            + (0.12 + 0.28 * bright) * env2 * math.sin(phase2)
            + (0.02 + 0.14 * bright) * env3 * math.sin(phase3)
            + sub_felt * env_sub * math.sin(phase_sub)
        )
        # Tight smoked-glass felt mallet transient (first 6 ms)
        if t < 0.007:
            lp = 0.62 * lp + 0.38 * rng.uniform(-1.0, 1.0)
            sig += (0.06 + 0.09 * bright) * math.exp(-t / 0.0016) * lp

        buf[start + i] += amp * env_a * sig


def add_obsidian_thud(
    buf: list[float],
    start_s: float,
    f_hi: float,
    f_lo: float,
    amp: float,
    decay_s: float = 0.068,
    matte: float = 0.85,
) -> None:
    """Weighted matte obsidian-felt downward pulse (refined mechanical/chamber closure)."""
    start = int(start_s * SR)
    n = int(min(len(buf) - start, (decay_s * 5.0 + 0.03) * SR))
    if n <= 0:
        return
    phase = 0.0
    phase2 = 0.0
    rng = random.Random(int(f_hi * 17) + start)
    lp = 0.0
    for i in range(n):
        t = i / SR
        # Fast controlled downward settle in first 22 ms (feels heavy & matte, never cartoon)
        f = f_lo + (f_hi - f_lo) * math.exp(-t / 0.018)
        phase += 2.0 * math.pi * f / SR
        phase2 += 2.0 * math.pi * (f * 2.0) / SR
        env_a = 0.5 * (1.0 - math.cos(math.pi * min(1.0, t / 0.0035))) if t < 0.0035 else 1.0
        env = math.exp(-t / decay_s)
        h2 = (0.16 * (1.0 - 0.65 * matte)) * math.exp(-t / (decay_s * 0.4))
        sig = env * math.sin(phase) + h2 * math.sin(phase2)
        if t < 0.006:
            lp = 0.78 * lp + 0.22 * rng.uniform(-1.0, 1.0)
            sig += 0.06 * math.exp(-t / 0.0018) * lp
        buf[start + i] += amp * env_a * sig


def add_machined_detent(
    buf: list[float],
    start_s: float,
    tone_hz: float,
    amp: float,
    dur_s: float = 0.020,
    crisp: float = 0.55,
) -> None:
    """Precision anodized-metal / camera-aperture tactile detent click."""
    start = int(start_s * SR)
    n = int(min(len(buf) - start, dur_s * SR))
    if n <= 0:
        return
    rng = random.Random(int(tone_hz * 19) + start)
    bp = prev = 0.0
    for i in range(n):
        t = i / SR
        env = math.exp(-t / (dur_s * 0.22))
        wn = rng.uniform(-1.0, 1.0)
        bp = 0.52 * bp + 0.48 * (wn - prev)
        prev = wn
        body = math.sin(2.0 * math.pi * tone_hz * t) * math.exp(-t / (dur_s * 0.30))
        buf[start + i] += amp * env * (crisp * bp + (1.0 - 0.35 * crisp) * body)


def add_rhodes_bell(
    buf: list[float],
    start_s: float,
    freq: float,
    amp: float,
    decay_s: float,
    bright: float = 0.65,
    attack_s: float = 0.004,
    shimmer: float = 0.0,
) -> None:
    """Warm late-night electric-violet Rhodes bell (reserved for chat, social, LIVE, calls)."""
    start = int(start_s * SR)
    n = int(min(len(buf) - start, (decay_s * 6.0 + 0.05) * SR))
    if n <= 0:
        return
    partials = [
        (1.0, 1.00, 1.00),
        (1.0006, 0.20, 0.90),
        (2.0, 0.14 + 0.22 * bright, 0.52),
        (3.0, 0.02 + 0.10 * bright, 0.30),
        (4.0, 0.005 + 0.045 * bright, 0.18),
    ]
    if shimmer > 0:
        partials.append((2.003, shimmer, 0.68))
        partials.append((4.004, shimmer * 0.38, 0.34))
    for i in range(n):
        t = i / SR
        env_a = 0.5 * (1.0 - math.cos(math.pi * min(1.0, t / attack_s))) if t < attack_s else 1.0
        val = 0.0
        for mult, p_amp, dr in partials:
            val += p_amp * math.exp(-t / (decay_s * dr)) * math.sin(2.0 * math.pi * (freq * mult) * t)
        buf[start + i] += amp * env_a * val


def add_wood_knock(buf: list[float], start_s: float, amp: float, pitch_scale: float = 1.0) -> None:
    """Studio-close dry knuckle knock on solid dark wood door."""
    start = int(start_s * SR)
    n = int(min(len(buf) - start, int(0.11 * SR)))
    if n <= 0:
        return
    rng = random.Random(int(start_s * 10000) + 42)
    lp = 0.0
    f1, f2, f3 = 215.0 * pitch_scale, 465.0 * pitch_scale, 920.0 * pitch_scale
    for i in range(n):
        t = i / SR
        env_a = min(1.0, t / 0.0012)
        wood = (
            1.00 * math.exp(-t / 0.018) * math.sin(2.0 * math.pi * f1 * t)
            + 0.62 * math.exp(-t / 0.011) * math.sin(2.0 * math.pi * f2 * t)
            + 0.24 * math.exp(-t / 0.006) * math.sin(2.0 * math.pi * f3 * t)
        )
        lp = 0.5 * lp + 0.5 * rng.uniform(-1.0, 1.0)
        knuckle = 0.55 * math.exp(-t / 0.0025) * lp
        buf[start + i] += amp * env_a * (wood + knuckle)


def add_dark_synth(buf: list[float], start_s: float, freq: float, dur_s: float, amp: float, soft: float = 0.35) -> None:
    """Sleek dark-mode electronic diagnostic tone (network lost / restored)."""
    start = int(start_s * SR)
    n = int(min(len(buf) - start, dur_s * SR))
    if n <= 0:
        return
    for i in range(n):
        t = i / SR
        u = t / dur_s
        env_a = min(1.0, t / 0.005)
        env_d = math.exp(-u * 3.1) * (0.5 * (1.0 + math.cos(math.pi * (u - 0.8) / 0.2)) if u > 0.8 else 1.0)
        s1 = math.sin(2.0 * math.pi * freq * t)
        s3 = math.sin(2.0 * math.pi * freq * 3.0 * t) / 9.0
        s5 = math.sin(2.0 * math.pi * freq * 5.0 * t) / 25.0
        sig = (1.0 - soft) * s1 + soft * (s1 - s3 + s5)
        buf[start + i] += amp * env_a * env_d * sig


def lowpass(buf: list[float], cutoff_hz: float) -> list[float]:
    rc = 1.0 / (2.0 * math.pi * cutoff_hz)
    dt = 1.0 / SR
    a = dt / (rc + dt)
    out = [0.0] * len(buf)
    y = 0.0
    for i, x in enumerate(buf):
        y += a * (x - y)
        out[i] = y
    return out


def highpass(buf: list[float], cutoff_hz: float = 55.0) -> list[float]:
    rc = 1.0 / (2.0 * math.pi * cutoff_hz)
    dt = 1.0 / SR
    a = rc / (rc + dt)
    out = [0.0] * len(buf)
    py = px = 0.0
    for i, x in enumerate(buf):
        y = a * (py + x - px)
        out[i] = y
        py, px = y, x
    return out


def add_lounge_space(buf: list[float], wet: float = 0.075) -> list[float]:
    """Tight intimate night-lounge early reflections (10 ms & 19 ms) — close, never muddy."""
    if wet <= 0:
        return buf
    out = list(buf)
    d1, d2 = int(0.010 * SR), int(0.019 * SR)
    for i in range(len(buf)):
        if i >= d1:
            out[i] += wet * buf[i - d1]
        if i >= d2:
            out[i] += (wet * 0.52) * buf[i - d2]
    return out


def biquad(buf: list[float], b0: float, b1: float, b2: float, a1: float, a2: float) -> list[float]:
    """Direct Form II Transposed biquad filter."""
    out = [0.0] * len(buf)
    z1 = z2 = 0.0
    for i, x in enumerate(buf):
        y = b0 * x + z1
        z1 = b1 * x - a1 * y + z2
        z2 = b2 * x - a2 * y
        out[i] = y
    return out


def silk_lowpass(buf: list[float], cutoff_hz: float, q: float = 0.7071) -> list[float]:
    """Smooth 2nd-order Butterworth lowpass to tame 3-6 kHz headphone harshness."""
    w0 = 2.0 * math.pi * cutoff_hz / SR
    c, s = math.cos(w0), math.sin(w0)
    alpha = s / (2.0 * q)
    a0 = 1.0 + alpha
    b0 = ((1.0 - c) * 0.5) / a0
    b1 = (1.0 - c) / a0
    b2 = b0
    a1 = (-2.0 * c) / a0
    a2 = (1.0 - alpha) / a0
    return biquad(buf, b0, b1, b2, a1, a2)


def k_weighted_active_rms_db(buf: list[float]) -> float:
    """
    ITU-R BS.1770-4 K-weighted active loudness (dBFS) at 44.1 kHz.
    Stage 1: +4 dB acoustic head-model high-shelf (~1.6 kHz).
    Stage 2: RLB high-pass (~38 Hz).
    Active gate: samples within -36 dB of peak so silent tails/loops don't skew loudness.
    """
    # Exact BS.1770-4 coefficients derived for 44100 Hz
    s1 = biquad(buf, 1.5308412300503478, -2.650979995154729, 1.1690790799215869, -1.6636551132560204, 0.7125954280732254)
    kw = biquad(s1, 1.0, -2.0, 1.0, -1.9891696736297957, 0.9891990357870394)
    pk = max((abs(v) for v in kw), default=1e-9)
    gate = pk * (10.0 ** (-36.0 / 20.0))
    active = [v * v for v in kw if abs(v) >= gate]
    if not active:
        return -90.0
    rms = math.sqrt(sum(active) / len(active))
    return 20.0 * math.log10(max(rms, 1e-9))


def master(
    buf: list[float],
    target_lufs: float = -17.0,
    max_peak_db: float = -5.5,
    fade_ms: float = 18.0,
    sat: float = 1.06,
    hp_hz: float = 55.0,
    silk_hz: float | None = 5200.0,
) -> list[float]:
    """
    Perceptually calibrated mastering chain:
      1. Sub-rumble HPF (55 Hz)
      2. Optional 2-pole silk LPF to soften 3-6 kHz ear-canal sting
      3. Gentle analog soft-knee saturation
      4. Smooth cosine fade-out
      5. ITU-R BS.1770-4 K-weighted active loudness calibration with true-peak ceiling
    """
    x = highpass(buf, hp_hz)
    if silk_hz is not None:
        x = silk_lowpass(x, silk_hz)
    x = [math.tanh(v * sat) for v in x]
    fade = min(len(x), int((fade_ms / 1000.0) * SR))
    for i in range(fade):
        k = i / max(1, fade)
        x[len(x) - 1 - i] *= 0.5 * (1.0 - math.cos(math.pi * k))
    cur_lufs = k_weighted_active_rms_db(x)
    gain_db = target_lufs - cur_lufs
    pk = max((abs(v) for v in x), default=1e-9)
    pk_db = 20.0 * math.log10(pk)
    if pk_db + gain_db > max_peak_db:
        gain_db = max_peak_db - pk_db
    scale = 10.0 ** (gain_db / 20.0)
    return [max(-0.95, min(0.95, v * scale)) for v in x]


def save_mp3(name: str, samples: list[float]) -> None:
    out_path = OUT_DIR / f'{name}.mp3'
    pcm = struct.pack(f'<{len(samples)}h', *(int(max(-1.0, min(1.0, s)) * 32767) for s in samples))
    with tempfile.NamedTemporaryFile(suffix='.pcm', delete=True) as tmp:
        tmp.write(pcm)
        tmp.flush()
        subprocess.run(
            [
                'ffmpeg', '-y', '-v', 'error',
                '-f', 's16le', '-ar', str(SR), '-ac', '1', '-i', tmp.name,
                '-ac', '1', '-ar', str(SR), '-b:a', '96k',
                str(out_path),
            ],
            check=True,
        )
    rms = math.sqrt(sum(v * v for v in samples) / max(1, len(samples)))
    pk = max((abs(v) for v in samples), default=1e-9)
    klufs = k_weighted_active_rms_db(samples)
    print(f'{name:10s} dur={len(samples)/SR*1000:4.0f}ms peak={20*math.log10(pk+1e-9):5.1f}dB rms={20*math.log10(rms+1e-9):5.1f}dB kActive={klufs:5.1f}dB')


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    # =========================================================================
    # FAMILY 1: ROOM PRESENCE — Rooftop Smoked-Glass & Velvet-Felt Magnetic Latch
    # Tight, percussive, zero cartoon boing, zero long bell ring -> 100% explicit UP vs DOWN!
    # =========================================================================

    # join: Someone arrives -> crisp magnetic felt tick + warm rising smoked-glass fifth (D5 -> A5)
    b = [0.0] * int(0.27 * SR)
    add_machined_detent(b, 0.000, 1150.0, amp=0.18, dur_s=0.014, crisp=0.40)
    add_glass_pulse(b, 0.004, 587.33, amp=0.76, decay_s=0.046, bright=0.58, sub_felt=0.30, attack_s=0.0042, micro_lift=0.96)
    add_glass_pulse(b, 0.082, 880.00, amp=0.92, decay_s=0.074, bright=0.68, sub_felt=0.22, attack_s=0.0045, micro_lift=0.97)
    save_mp3('join', master(add_lounge_space(b, 0.065), target_lufs=-16.5, max_peak_db=-5.5, fade_ms=18, silk_hz=4400.0))

    # leave: Someone leaves -> weighted falling obsidian-felt double pulse (E4 -> A3, matte low-pass)
    b = [0.0] * int(0.29 * SR)
    add_obsidian_thud(b, 0.000, f_hi=355.0, f_lo=329.63, amp=0.86, decay_s=0.056, matte=0.78)
    add_obsidian_thud(b, 0.095, f_hi=246.94, f_lo=220.00, amp=0.98, decay_s=0.085, matte=0.92)
    save_mp3('leave', master(lowpass(add_lounge_space(b, 0.05), 2200), target_lufs=-16.5, max_peak_db=-5.5, fade_ms=18, silk_hz=3200.0))

    # enter: YOU step into a voice room -> tactile magnetic snap + sleek 3-step rising glass latch (A4 -> D5 -> A5)
    b = [0.0] * int(0.36 * SR)
    add_machined_detent(b, 0.000, 1050.0, amp=0.22, dur_s=0.015, crisp=0.42)
    add_glass_pulse(b, 0.006, 440.00, amp=0.68, decay_s=0.048, bright=0.52, sub_felt=0.36, attack_s=0.0040, micro_lift=0.96)
    add_glass_pulse(b, 0.074, 587.33, amp=0.80, decay_s=0.056, bright=0.62, sub_felt=0.28, attack_s=0.0042, micro_lift=0.97)
    add_glass_pulse(b, 0.144, 880.00, amp=0.92, decay_s=0.092, bright=0.70, sub_felt=0.24, attack_s=0.0048, micro_lift=0.98)
    save_mp3('enter', master(add_lounge_space(b, 0.075), target_lufs=-16.5, max_peak_db=-5.5, fade_ms=20, silk_hz=4400.0))

    # out: YOU leave a voice room -> weighted 3-step falling obsidian close (E4 -> D4 -> A3)
    b = [0.0] * int(0.34 * SR)
    add_obsidian_thud(b, 0.000, f_hi=350.0, f_lo=329.63, amp=0.76, decay_s=0.048, matte=0.72)
    add_obsidian_thud(b, 0.080, f_hi=310.0, f_lo=293.66, amp=0.84, decay_s=0.056, matte=0.82)
    add_obsidian_thud(b, 0.162, f_hi=235.0, f_lo=220.00, amp=0.96, decay_s=0.085, matte=0.92)
    save_mp3('out', master(lowpass(add_lounge_space(b, 0.055), 2200), target_lufs=-17.0, max_peak_db=-6.0, fade_ms=20, silk_hz=3200.0))

    # hangup: DM / group call ended -> clean matte 2-step falling obsidian closure (D4 -> A3)
    b = [0.0] * int(0.32 * SR)
    add_machined_detent(b, 0.000, 750.0, amp=0.20, dur_s=0.014, crisp=0.38)
    add_obsidian_thud(b, 0.008, f_hi=315.0, f_lo=293.66, amp=0.82, decay_s=0.058, matte=0.75)
    add_obsidian_thud(b, 0.105, f_hi=235.0, f_lo=220.00, amp=0.96, decay_s=0.095, matte=0.90)
    save_mp3('hangup', master(lowpass(add_lounge_space(b, 0.06), 2400), target_lufs=-17.0, max_peak_db=-6.0, fade_ms=20, silk_hz=3200.0))

    # moved: Moved into another room -> quick silky rising 2-step transfer latch (B4 -> F#5)
    b = [0.0] * int(0.30 * SR)
    add_machined_detent(b, 0.000, 950.0, amp=0.18, dur_s=0.014, crisp=0.40)
    add_glass_pulse(b, 0.010, 493.88, amp=0.70, decay_s=0.048, bright=0.58, sub_felt=0.30, attack_s=0.0040, micro_lift=0.95)
    add_glass_pulse(b, 0.088, 739.99, amp=0.92, decay_s=0.082, bright=0.68, sub_felt=0.22, attack_s=0.0045, micro_lift=0.97)
    save_mp3('moved', master(add_lounge_space(b, 0.075), target_lufs=-17.0, max_peak_db=-6.0, fade_ms=18, silk_hz=4400.0))

    # =========================================================================
    # FAMILY 2: MACHINED HARDWARE SWITCHES — precision anodized detents & ANC seals
    # =========================================================================

    # mute: Tight matte-metal detent + muted low stop (mic locked OFF)
    b = [0.0] * int(0.130 * SR)
    add_machined_detent(b, 0.000, 1050.0, amp=0.60, dur_s=0.018, crisp=0.52)
    add_obsidian_thud(b, 0.016, f_hi=330.0, f_lo=247.0, amp=0.84, decay_s=0.036, matte=0.90)
    save_mp3('mute', master(lowpass(b, 2800), target_lufs=-18.0, max_peak_db=-6.5, fade_ms=12, silk_hz=3600.0))

    # unmute: Tight machined detent + crisp open glass tick (mic LIVE)
    b = [0.0] * int(0.135 * SR)
    add_machined_detent(b, 0.000, 1420.0, amp=0.58, dur_s=0.018, crisp=0.58)
    add_glass_pulse(b, 0.016, 659.25, amp=0.82, decay_s=0.036, bright=0.68, sub_felt=0.18, attack_s=0.0038, micro_lift=0.96)
    save_mp3('unmute', master(b, target_lufs=-18.0, max_peak_db=-6.5, fade_ms=12, silk_hz=4600.0))

    # deafen: Heavy muffled double ANC earcup seal DOWN (ears closed!)
    b = [0.0] * int(0.24 * SR)
    add_machined_detent(b, 0.000, 720.0, amp=0.35, dur_s=0.016, crisp=0.35)
    add_obsidian_thud(b, 0.008, f_hi=240.0, f_lo=196.0, amp=0.84, decay_s=0.048, matte=0.95)
    add_obsidian_thud(b, 0.088, f_hi=175.0, f_lo=130.8, amp=1.00, decay_s=0.072, matte=0.98)
    save_mp3('deafen', master(lowpass(b, 1300), target_lufs=-18.0, max_peak_db=-6.5, fade_ms=16, hp_hz=45, silk_hz=2400.0))

    # undeafen: Clean two-step acoustic chamber open UP (ears open!)
    b = [0.0] * int(0.24 * SR)
    add_machined_detent(b, 0.000, 1200.0, amp=0.30, dur_s=0.015, crisp=0.48)
    add_glass_pulse(b, 0.008, 392.00, amp=0.72, decay_s=0.045, bright=0.54, sub_felt=0.28, attack_s=0.0038, micro_lift=0.96)
    add_glass_pulse(b, 0.082, 587.33, amp=0.92, decay_s=0.068, bright=0.70, sub_felt=0.20, attack_s=0.0042, micro_lift=0.97)
    save_mp3('undeafen', master(add_lounge_space(b, 0.05), target_lufs=-18.0, max_peak_db=-6.5, fade_ms=16, silk_hz=4400.0))

    # pttOn: Ultra-fast dry machined radio-switch press
    b = [0.0] * int(0.052 * SR)
    add_machined_detent(b, 0.000, 1320.0, amp=0.74, dur_s=0.020, crisp=0.52)
    add_glass_pulse(b, 0.006, 523.25, amp=0.36, decay_s=0.016, bright=0.50, sub_felt=0.16)
    save_mp3('pttOn', master(b, target_lufs=-20.5, max_peak_db=-8.5, fade_ms=8, silk_hz=4600.0))

    # pttOff: Softer, darker release click
    b = [0.0] * int(0.048 * SR)
    add_machined_detent(b, 0.000, 900.0, amp=0.68, dur_s=0.018, crisp=0.42)
    add_obsidian_thud(b, 0.005, f_hi=330.0, f_lo=260.0, amp=0.34, decay_s=0.015, matte=0.90)
    save_mp3('pttOff', master(lowpass(b, 3200), target_lufs=-21.5, max_peak_db=-9.5, fade_ms=8, silk_hz=3600.0))

    # tick: Hairline obsidian glass micro-tap
    b = [0.0] * int(0.042 * SR)
    add_machined_detent(b, 0.000, 1650.0, amp=0.68, dur_s=0.016, crisp=0.54)
    save_mp3('tick', master(b, target_lufs=-23.0, max_peak_db=-10.5, fade_ms=6, silk_hz=4800.0))

    # =========================================================================
    # FAMILY 3: CHAT & SOCIAL — electric-violet Rhodes chimes / knocks / haptic wizz
    # (Melodic bell resonance — 100% distinct from Family 1 tight damped presence pulses!)
    # =========================================================================

    # message: Signature Rooftop 2-note warm Rhodes chime (F#5 -> B5, distinct musical fourth)
    b = [0.0] * int(0.36 * SR)
    add_rhodes_bell(b, 0.000, 739.99, 0.74, decay_s=0.095, bright=0.56, attack_s=0.005)
    add_rhodes_bell(b, 0.088, 987.77, 0.96, decay_s=0.155, bright=0.68, attack_s=0.0055, shimmer=0.10)
    save_mp3('message', master(add_lounge_space(b, 0.085), target_lufs=-17.0, max_peak_db=-6.0, fade_ms=22, silk_hz=4400.0))

    # mention: Sparkling electric-violet high ping (B5 -> F#6, unmistakable @tag)
    b = [0.0] * int(0.38 * SR)
    add_rhodes_bell(b, 0.000, 987.77, 0.78, decay_s=0.085, bright=0.70, attack_s=0.005)
    add_rhodes_bell(b, 0.072, 1479.98, 0.92, decay_s=0.160, bright=0.76, attack_s=0.006, shimmer=0.14)
    save_mp3('mention', master(add_lounge_space(b, 0.09), target_lufs=-16.0, max_peak_db=-5.5, fade_ms=24, silk_hz=4800.0))

    # chat: Discreet single smoked-glass droplet for background room chat
    b = [0.0] * int(0.18 * SR)
    add_rhodes_bell(b, 0.000, 880.00, 0.88, decay_s=0.065, bright=0.45, attack_s=0.005)
    save_mp3('chat', master(add_lounge_space(b, 0.055), target_lufs=-19.5, max_peak_db=-8.0, fade_ms=14, silk_hz=4000.0))

    # online: Warm cozy late-night major-7th 3-note lounge motif (D5 -> F#5 -> C#6)
    b = [0.0] * int(0.54 * SR)
    add_rhodes_bell(b, 0.000, 587.33, 0.66, decay_s=0.11, bright=0.48, attack_s=0.006)
    add_rhodes_bell(b, 0.092, 739.99, 0.78, decay_s=0.13, bright=0.56, attack_s=0.006)
    add_rhodes_bell(b, 0.184, 1108.73, 0.90, decay_s=0.20, bright=0.64, attack_s=0.007, shimmer=0.10)
    save_mp3('online', master(add_lounge_space(b, 0.095), target_lufs=-19.0, max_peak_db=-7.5, fade_ms=26, silk_hz=4200.0))

    # knock: Three crisp studio wooden door knocks
    b = [0.0] * int(0.56 * SR)
    add_wood_knock(b, 0.000, amp=0.90, pitch_scale=0.98)
    add_wood_knock(b, 0.165, amp=1.00, pitch_scale=1.03)
    add_wood_knock(b, 0.330, amp=0.92, pitch_scale=0.96)
    save_mp3('knock', master(add_lounge_space(b, 0.05), target_lufs=-15.0, max_peak_db=-4.5, fade_ms=16, silk_hz=4800.0))

    # wizz: Rooftop Obsidian Haptic Wizz — 3 tight DualSense/Taptic-style machined rattle kicks
    # synced to the window shake (zero pigeon sine-coo!) + crisp electric-violet smoked-glass snap.
    b = [0.0] * int(0.44 * SR)
    rng_w = random.Random(2026)
    kicks = [
        (0.000, 0.078, 112.0, 1150.0, 0.88),
        (0.102, 0.078, 122.0, 1380.0, 0.96),
        (0.204, 0.088, 134.0, 1620.0, 1.00),
    ]
    for k_start, k_dur, f_base, f_click, k_amp in kicks:
        add_machined_detent(b, k_start, f_click, amp=0.44 * k_amp, dur_s=0.016, crisp=0.62)
        st = int(k_start * SR)
        n_k = int(min(len(b) - st, k_dur * SR))
        bp = prev_n = 0.0
        for i in range(n_k):
            t = i / SR
            u = t / k_dur
            # Snappy 2.5 ms attack + tight mechanical gate release
            env_a = min(1.0, t / 0.0025)
            env_r = 1.0 if u < 0.72 else max(0.0, 1.0 - (u - 0.72) / 0.28)
            env = env_a * (env_r ** 1.4)
            # Crisp 58 Hz linear-actuator haptic rattle modulation (mechanical buzz, not soft tremolo)
            rattle = 0.38 + 0.62 * (0.5 + 0.5 * math.tanh(2.8 * math.sin(2.0 * math.pi * 58.0 * t)))
            # Rich odd+even chassis harmonics (machined metal on desk, never a hollow sine coo)
            w = 2.0 * math.pi * f_base * t
            motor = (
                0.70 * math.sin(w)
                + 0.48 * math.sin(2.0 * w)
                + 0.34 * math.sin(3.0 * w)
                + 0.20 * math.sin(4.0 * w)
                + 0.14 * math.sin(5.0 * w)
            )
            # Tight tactile buzz grit (band-passed noise)
            wn = rng_w.uniform(-1.0, 1.0)
            bp = 0.60 * bp + 0.40 * (wn - prev_n)
            prev_n = wn
            b[st + i] += k_amp * env * (0.72 * rattle * motor + 0.22 * rattle * bp)
    # Signature Rooftop smoked-glass finish snap right after the 3rd shake
    add_glass_pulse(b, 0.292, 739.99, amp=0.68, decay_s=0.042, bright=0.72, sub_felt=0.14, attack_s=0.0035, micro_lift=0.97)
    add_glass_pulse(b, 0.326, 1174.66, amp=0.56, decay_s=0.055, bright=0.76, sub_felt=0.08, attack_s=0.0040, micro_lift=0.98)
    save_mp3('wizz', master(add_lounge_space(b, 0.045), target_lufs=-15.5, max_peak_db=-4.5, fade_ms=16, sat=1.18, silk_hz=4600.0))

    # =========================================================================
    # FAMILY 4: BROADCAST & NETWORK — Electric-Violet LIVE shimmer & dark synth
    # =========================================================================

    # shareOn: Someone goes LIVE -> crisp shutter tick + luminous wide broadcast chord (E5 -> B5 -> F#6)
    b = [0.0] * int(0.42 * SR)
    add_machined_detent(b, 0.000, 1550.0, amp=0.22, dur_s=0.015, crisp=0.40)
    add_rhodes_bell(b, 0.008, 659.25, 0.66, decay_s=0.14, bright=0.66, attack_s=0.005, shimmer=0.12)
    add_rhodes_bell(b, 0.068, 987.77, 0.84, decay_s=0.18, bright=0.72, attack_s=0.0055, shimmer=0.15)
    add_rhodes_bell(b, 0.125, 1479.98, 0.70, decay_s=0.20, bright=0.74, attack_s=0.006, shimmer=0.14)
    save_mp3('shareOn', master(add_lounge_space(b, 0.10), target_lufs=-17.0, max_peak_db=-6.0, fade_ms=24, silk_hz=4600.0))

    # shareOff: Stream ended -> clean smooth descending broadcast close (B5 -> E5)
    b = [0.0] * int(0.32 * SR)
    add_rhodes_bell(b, 0.000, 987.77, 0.72, decay_s=0.09, bright=0.45, attack_s=0.005)
    add_rhodes_bell(b, 0.088, 659.25, 0.88, decay_s=0.14, bright=0.26, attack_s=0.005)
    save_mp3('shareOff', master(lowpass(add_lounge_space(b, 0.07), 3600), target_lufs=-18.0, max_peak_db=-6.5, fade_ms=20, silk_hz=3800.0))

    # cut: Connection lost -> clear descending dark-synth warning (E4 -> B3 -> E3)
    b = [0.0] * int(0.42 * SR)
    add_dark_synth(b, 0.000, 329.63, 0.125, amp=0.80, soft=0.38)
    add_dark_synth(b, 0.115, 246.94, 0.135, amp=0.86, soft=0.42)
    add_dark_synth(b, 0.235, 164.81, 0.175, amp=0.94, soft=0.45)
    save_mp3('cut', master(lowpass(b, 2400), target_lufs=-17.0, max_peak_db=-6.0, fade_ms=18, silk_hz=3000.0))

    # back: Connection restored -> reassuring ascending lock-on (B3 -> E4 -> B4)
    b = [0.0] * int(0.38 * SR)
    add_dark_synth(b, 0.000, 246.94, 0.105, amp=0.72, soft=0.28)
    add_dark_synth(b, 0.095, 329.63, 0.115, amp=0.82, soft=0.28)
    add_dark_synth(b, 0.190, 493.88, 0.180, amp=0.95, soft=0.24)
    save_mp3('back', master(add_lounge_space(b, 0.06), target_lufs=-17.5, max_peak_db=-6.5, fade_ms=18, silk_hz=3400.0))

    # =========================================================================
    # FAMILY 5: CALL RINGING — Intimate night-lounge ringtone & velvet purr
    # =========================================================================

    # ring: Warm late-night Rhodes-vibraphone major-9th lounge motif + breathing silence (1.9s loop)
    b = [0.0] * int(1.90 * SR)
    add_rhodes_bell(b, 0.000, 587.33, 0.72, decay_s=0.18, bright=0.58, attack_s=0.006)
    add_rhodes_bell(b, 0.150, 739.99, 0.80, decay_s=0.20, bright=0.64, attack_s=0.006)
    add_rhodes_bell(b, 0.300, 880.00, 0.90, decay_s=0.24, bright=0.68, attack_s=0.006, shimmer=0.10)
    add_rhodes_bell(b, 0.450, 1174.66, 0.92, decay_s=0.30, bright=0.72, attack_s=0.006, shimmer=0.12)
    add_rhodes_bell(b, 0.660, 880.00, 0.78, decay_s=0.32, bright=0.60, attack_s=0.006, shimmer=0.08)
    save_mp3('ring', master(add_lounge_space(b, 0.10), target_lufs=-15.5, max_peak_db=-5.0, fade_ms=30, silk_hz=4400.0))

    # calling: Outgoing call waiting tone -> warm soft velvet telephone purr (1.9s loop)
    b = [0.0] * int(1.90 * SR)
    pulse_n = int(0.68 * SR)
    for i in range(pulse_n):
        t = i / SR
        u = t / 0.68
        env = math.sin(math.pi * u) ** 0.55
        b[i] = 0.60 * env * (math.sin(2.0 * math.pi * 440.0 * t) + 0.55 * math.sin(2.0 * math.pi * 554.37 * t))
    save_mp3('calling', master(lowpass(b, 1800), target_lufs=-19.5, max_peak_db=-8.0, fade_ms=30, silk_hz=2600.0))


if __name__ == '__main__':
    main()
