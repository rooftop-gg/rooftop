/**
 * The sounds of Rooftop: warm smoked glass, felt haptics and mellow Rhodes chimes in one unified key,
 * carried in a part of the app of their own (sounds/files.ts) that comes right after the first screen: kept in memory
 * from then on, they play with zero latency, the connection lost included.
 *
 * Mastering & gain staging:
 *   - All 25 assets are ITU-R BS.1770-4 K-weighted loudness calibrated with a silk 2-pole LPF to
 *     eliminate 3-6 kHz headphone sting.
 *   - Runtime audio runs through a perceptual master volume fader (v^1.8) and a soft-knee
 *     DynamicsCompressorNode safety limiter so simultaneous arrivals never stack or clip.
 */
import { later } from './later'

const KEY = 'rooftop.sounds'
const VOLUME_KEY = 'rooftop.soundVolume'
const PACK_KEY = 'rooftop.soundPack'
const CAT_PREFIX = 'rooftop.soundCat.'
const ACTIVE_CHAT_KEY = 'rooftop.soundActiveChat'
const ANNOUNCE_KEY = 'rooftop.announce'
const DEFAULT_VOLUME = 0.75

export type SoundPack = 'neutral' | 'rooftop' | 'classic' | 'msn'
export const SOUND_PACKS: readonly SoundPack[] = ['neutral', 'rooftop', 'classic', 'msn'] as const
export type SoundCategory = 'presence' | 'dm' | 'room' | 'mention' | 'wizz' | 'chat' | 'online' | 'ui' | 'system'

let context: AudioContext | null = null
let masterGain: GainNode | null = null
let safetyLimiter: DynamicsCompressorNode | null = null
let outputSinkId = ''
let unlocked = false
let inVoiceCall = false
let unlockListenersInstalled = false
const lastPlayedAt = new Map<Sound, number>()
const clipCache = new Map<string, Promise<AudioBuffer>>()

const isIosWebKit = (): boolean => {
  if (typeof navigator === 'undefined') return false
  return /iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1)
}

/**
 * Pure audio-session policy for iOS WebKit (`navigator.audioSession`, iOS 16.4+):
 * - In an active voice room or DM call: `'play-and-record'` so WebRTC mic + remote audio coexist cleanly.
 * - Idle / browsing outside any call: `'ambient'` so Rooftop mixes with background music (Spotify, Apple Music)
 *   and NEVER cuts or interrupts the user's music on launch or tap.
 */
export const iosAudioSessionType = (activeCall: boolean): 'play-and-record' | 'ambient' =>
  activeCall ? 'play-and-record' : 'ambient'

/**
 * Only eagerly unlock Web Audio on a user gesture when an AudioContext already exists or the user
 * is actively in a voice call. Avoids spinning up an AudioContext on iOS while simply browsing
 * with Spotify/background audio playing.
 */
export const shouldEagerUnlockAudio = (hasContext: boolean, activeCall: boolean): boolean =>
  hasContext || activeCall

export function syncIosAudioSession(activeCall: boolean): void {
  const changed = inVoiceCall !== activeCall
  inVoiceCall = activeCall
  if (typeof navigator === 'undefined') return
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession
  if (session) {
    const target = iosAudioSessionType(activeCall)
    try {
      if (session.type !== target) session.type = target
    } catch { /* unsupported session transition */ }
  }
  if (!changed || !context || context.state === 'closed') return
  const ctx = context
  if (!activeCall) {
    // Leaving a voice call on iOS: suspend idle Web Audio so CoreAudio releases exclusive routing cleanly.
    if (isIosWebKit() && (ctx.state as string) === 'running') {
      void ctx.suspend().catch(() => undefined)
    }
    return
  }
  // When iOS WebKit switches into play-and-record (WebRTC VoiceProcessingIO),
  // it briefly moves AudioContext to 'interrupted'; nudge resume once the route settles.
  const wake = (): void => {
    if (ctx === context && inVoiceCall && (ctx.state as string) !== 'running' && ctx.state !== 'closed') {
      void ctx.resume().catch(() => undefined)
    }
  }
  wake()
  if (typeof setTimeout !== 'undefined') setTimeout(wake, 350)
}

function getOrCreateContext(): AudioContext | null {
  if (typeof AudioContext === 'undefined') return null
  if (context && context.state === 'closed') {
    context = null
    masterGain = null
    safetyLimiter = null
    decoded.clear()
    clipCache.clear()
  }
  const fresh = !context
  const audio = context ??= new AudioContext()
  if (fresh) {
    if (outputSinkId) applySink(audio)
    audio.addEventListener('statechange', () => {
      // iOS WebKit transitions AudioContext to 'interrupted' during WebRTC route switches or lock/unlock.
      if (audio === context && (audio.state as string) !== 'running' && audio.state !== 'closed' && document.visibilityState === 'visible') {
        void audio.resume().catch(() => undefined)
      }
    })
  }
  return audio
}

/** Unlock and resume iOS/Safari Web Audio inside a user gesture (handles both 'suspended' and 'interrupted'). */
export function unlockAudio(): void {
  syncIosAudioSession(inVoiceCall)
  const audio = getOrCreateContext()
  if (!audio) return
  if ((audio.state as string) !== 'running') {
    void audio.resume().catch(() => undefined)
  }
  if (!unlocked) {
    try {
      const silent = audio.createBuffer(1, 1, audio.sampleRate)
      const src = audio.createBufferSource()
      src.buffer = silent
      src.connect(audio.destination)
      src.start(0)
      unlocked = true
    } catch { /* retry on next gesture */ }
  }
}

function installUnlockListeners(): void {
  if (unlockListenersInstalled || typeof window === 'undefined' || typeof document === 'undefined') return
  unlockListenersInstalled = true
  const kick = (): void => {
    // Only unlock eagerly when an AudioContext already exists or the user is actively in a voice call,
    // so browsing Rooftop on iOS never spins up Web Audio or interrupts Spotify / background music.
    if (shouldEagerUnlockAudio(Boolean(context), inVoiceCall)) unlockAudio()
  }
  for (const ev of ['touchstart', 'touchend', 'pointerdown', 'click', 'keydown'] as const) {
    window.addEventListener(ev, kick, { capture: true, passive: true })
  }
  const onVisible = (): void => {
    if (document.visibilityState === 'visible' && inVoiceCall && context && (context.state as string) !== 'running') {
      syncIosAudioSession(inVoiceCall)
      void context.resume().catch(() => undefined)
    }
  }
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('pageshow', onVisible)
}
installUnlockListeners()

const clamp01 = (v: number): number => Math.max(0, Math.min(1, Number.isFinite(v) ? v : DEFAULT_VOLUME))
/** Perceptual studio-fader curve (v^1.8): smooth attenuation from 100% down to whisper-quiet. */
const perceptualGain = (v: number): number => v <= 0.001 ? 0 : Math.pow(clamp01(v), 1.8)

export const soundsOn = (): boolean => { try { return localStorage.getItem(KEY) !== '0' } catch { return true } }
export const setSounds = (on: boolean): void => { try { if (on) localStorage.removeItem(KEY); else localStorage.setItem(KEY, '0') } catch { /* this tab only */ } }

export const cleanSoundPack = (raw: unknown): SoundPack =>
  raw === 'classic' || raw === 'rooftop' || raw === 'msn' ? raw : 'neutral'

export const soundPack = (): SoundPack => {
  try { return cleanSoundPack(localStorage.getItem(PACK_KEY)) } catch { return 'neutral' }
}

export const setSoundPack = (pack: SoundPack): void => {
  const next = cleanSoundPack(pack)
  try {
    if (next === 'neutral') localStorage.removeItem(PACK_KEY)
    else localStorage.setItem(PACK_KEY, next)
  } catch { /* this tab only */ }
  if (typeof window !== 'undefined') void loadSounds(next).catch(() => undefined)
}

export const soundVolume = (): number => {
  try {
    const raw = localStorage.getItem(VOLUME_KEY)
    if (raw === null || raw === '') return DEFAULT_VOLUME
    return clamp01(Number(raw))
  } catch {
    return DEFAULT_VOLUME
  }
}

export const setSoundVolume = (v: number): void => {
  const next = clamp01(v)
  try { localStorage.setItem(VOLUME_KEY, String(Math.round(next * 100) / 100)) } catch { /* this tab only */ }
  if (masterGain && context) masterGain.gain.setTargetAtTime(perceptualGain(next), context.currentTime, 0.015)
}

export const soundCategoryOn = (category: SoundCategory): boolean => {
  if (category === 'system') return true
  try {
    const own = localStorage.getItem(CAT_PREFIX + category)
    if (own !== null) return own !== '0'
    // Preserve legacy coarse `chat = 0` preference for granular message categories until explicitly changed.
    if (category === 'dm' || category === 'room' || category === 'mention' || category === 'wizz') {
      return localStorage.getItem(CAT_PREFIX + 'chat') !== '0'
    }
    return true
  } catch {
    return true
  }
}

export const setSoundCategory = (category: SoundCategory, on: boolean): void => {
  if (category === 'system') return
  try {
    if (on) localStorage.setItem(CAT_PREFIX + category, '1')
    else localStorage.setItem(CAT_PREFIX + category, '0')
  } catch { /* this tab only */ }
}

export const soundActiveChatOn = (): boolean => {
  try { return localStorage.getItem(ACTIVE_CHAT_KEY) !== '0' } catch { return true }
}

export const setSoundActiveChat = (on: boolean): void => {
  try {
    if (on) localStorage.removeItem(ACTIVE_CHAT_KEY)
    else localStorage.setItem(ACTIVE_CHAT_KEY, '0')
  } catch { /* this tab only */ }
}

export const announceSupported = (): boolean => typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined'
export const announceOn = (): boolean => announceSupported() && (() => { try { return localStorage.getItem(ANNOUNCE_KEY) === '1' } catch { return false } })()
export const setAnnounce = (on: boolean): void => { try { if (on) localStorage.setItem(ANNOUNCE_KEY, '1'); else localStorage.removeItem(ANNOUNCE_KEY) } catch { /* this tab only */ } }

/** Optional spoken voice cue ("Alex a rejoint" / "Alex left") using OS speech synthesis. */
export function announce(text: string, lang: 'fr' | 'en'): void {
  if (!announceOn() || !soundsOn() || !text.trim()) return
  const vol = soundVolume()
  if (vol <= 0.001) return
  try {
    const synth = window.speechSynthesis
    synth.cancel()
    const u = new SpeechSynthesisUtterance(text.trim())
    const target = lang === 'fr' ? 'fr' : 'en'
    u.lang = lang === 'fr' ? 'fr-FR' : 'en-US'
    u.rate = 1.08
    u.pitch = 1.0
    u.volume = Math.max(0.1, Math.min(1, vol * 0.9))
    const voices = synth.getVoices()
    const match = voices.find((v) => v.lang.toLowerCase().startsWith(target) && v.localService)
      ?? voices.find((v) => v.lang.toLowerCase().startsWith(target))
    if (match) u.voice = match
    synth.speak(u)
  } catch {
    // Speech synthesis unavailable or blocked: chimes already played cleanly.
  }
}

function applySink(audio: AudioContext): void {
  const sinkable = audio as AudioContext & { setSinkId?: (id: string) => Promise<void> }
  if (typeof sinkable.setSinkId !== 'function') return
  void sinkable.setSinkId(outputSinkId).catch(() => undefined)
}

function ensureMasterBus(audio: AudioContext): GainNode {
  if (!masterGain || !safetyLimiter) {
    masterGain = audio.createGain()
    masterGain.gain.value = perceptualGain(soundVolume())
    safetyLimiter = audio.createDynamicsCompressor()
    safetyLimiter.threshold.value = -14
    safetyLimiter.knee.value = 12
    safetyLimiter.ratio.value = 6
    safetyLimiter.attack.value = 0.003
    safetyLimiter.release.value = 0.12
    masterGain.connect(safetyLimiter).connect(audio.destination)
  }
  return masterGain
}

/** Route UI and join/leave sounds to the same output device chosen for voice (empty = system default). */
export function setSoundOutput(deviceId: string): void {
  const next = deviceId || ''
  if (next === outputSinkId) return
  outputSinkId = next
  if (context) applySink(context)
}

/**
 * Each sound: [fineTrimGain, category]; its file is in sounds/files.ts.
 * Assets are K-weighted loudness calibrated; trims position each event cleanly under voices
 * (~-27 dBFS active K-RMS at default 75% volume, ~10 dB calmer than raw peak-normalized chimes).
 */
const SOUNDS = {
  /** Family 1 - Room presence: warm house front-door ding-dong chime on entry/join, dying-embers candle-snuff whoosh on leave/out. */
  join: [0.50, 'presence'],
  leave: [0.60, 'presence'],
  enter: [0.48, 'presence'],
  out: [0.58, 'presence'],
  hangup: [0.44, 'presence'],
  moved: [0.46, 'presence'],
  /** Family 2 — Machined hardware switches: anodized-metal detents & ANC earcup seals. */
  mute: [0.46, 'ui'],
  unmute: [0.48, 'ui'],
  deafen: [0.46, 'ui'],
  undeafen: [0.48, 'ui'],
  pttOn: [0.38, 'ui'],
  pttOff: [0.34, 'ui'],
  tick: [0.28, 'ui'],
  /** Family 3 — Chat & social: warm electric-violet Rhodes chimes, haptic wizz. */
  message: [0.68, 'dm'],
  mention: [0.78, 'mention'],
  online: [0.54, 'online'],
  chat: [0.74, 'room'],
  wizz: [0.64, 'wizz'],
  /** Family 4 — Broadcast & network: shimmering LIVE chord & dark-synth diagnostic sweeps. */
  shareOn: [0.46, 'ui'],
  shareOff: [0.42, 'ui'],
  shareSwitch: [0.38, 'ui'],
  cut: [0.48, 'system'],
  back: [0.46, 'system'],
  kick: [0.66, 'system'],
  ban: [0.68, 'system'],
  /** Family 5 — Calls: late-night lounge ringtone & velvet outgoing purr. */
  ring: [0.54, 'system'],
  calling: [0.44, 'system'],
} as const
export type Sound = keyof typeof SOUNDS
export type FileSound = Sound

const filesByPack: Partial<Record<SoundPack, Promise<Record<FileSound, string>>>> = {}
/** The files for the active (or requested) pack: loaded lazily right after the first screen, never blocking boot. */
export const loadSounds = (pack: SoundPack = soundPack()): Promise<Record<FileSound, string>> => {
  const key = cleanSoundPack(pack)
  const filePack = key === 'msn' ? 'rooftop' : key
  return filesByPack[filePack] ??= (filePack === 'neutral' ? later(() => import('./sounds/neutral-files'))
    : filePack === 'rooftop' ? later(() => import('./sounds/rooftop-files')) : later(() => import('./sounds/files')))
    .then((all) => all.FILES)
    .catch((error) => { delete filesByPack[filePack]; throw error })
}

/** The bytes of a file carried in the app as a `data:` address. */
export const bytesOf = (data: string): ArrayBuffer =>
  Uint8Array.from(atob(data.slice(data.indexOf(',') + 1)), (letter) => letter.charCodeAt(0)).buffer

export type MsnSynthesizedCue = 'wizz' | 'message' | 'chat' | 'mention' | 'online' | 'join' | 'enter' | 'leave' | 'out'

export function isMsnSynthesizedCue(kind: Sound): kind is MsnSynthesizedCue {
  return kind === 'wizz' || kind === 'message' || kind === 'chat' || kind === 'mention'
    || kind === 'online' || kind === 'join' || kind === 'enter' || kind === 'leave' || kind === 'out'
}

/**
 * Pure procedural PCM synthesis for the nostalgic 2005 MSN-inspired sound pack.
 * Kept 1:1 with `native/crates/rooftop-audio/src/sounds/mod.rs` `synthesize_msn_cue_pcm`.
 */
export function synthesizeMsnCueSamples(kind: MsnSynthesizedCue, sr: number): Float32Array {
  const tau = Math.PI * 2
  const dt = 1 / sr
  const addBell = (out: Float32Array, startSec: number, freq: number, amp: number, decay: number): void => {
    const startIdx = Math.max(0, Math.round(startSec * sr))
    for (let i = startIdx; i < out.length; i += 1) {
      const u = (i - startIdx) * dt
      const env = (1 - Math.exp(-u * 340)) * Math.exp(-u * decay)
      if (env < 0.0005 && u > 0.04) break
      const s = Math.sin(tau * freq * u)
        + 0.28 * Math.sin(tau * freq * 2 * u) * Math.exp(-u * 8)
        + 0.12 * Math.sin(tau * freq * 3 * u) * Math.exp(-u * 14)
      out[i] = out[i]! + amp * s * env
    }
  }
  const finalize = (out: Float32Array, fadeSec = 0.018): Float32Array => {
    const fadeLen = Math.max(1, Math.round(fadeSec * sr))
    for (let i = 0; i < out.length; i += 1) {
      let v = out[i]!
      const rem = out.length - 1 - i
      if (rem < fadeLen) v *= rem / fadeLen
      out[i] = Math.max(-0.96, Math.min(0.96, v))
    }
    return out
  }

  if (kind === 'wizz') {
    // Iconic dual-burst 2005 messenger nudge buzz/rattle (~620 ms), synced to the 600 ms diagonal window shake.
    const duration = 0.62
    const out = new Float32Array(Math.round(sr * duration))
    let ph1 = 0
    let ph2 = 0
    for (let i = 0; i < out.length; i += 1) {
      const t = i * dt
      // Two crisp tactile bursts (0.00–0.24s and 0.29–0.58s) with 28 Hz wooden-spring AM rattle.
      let burstEnv = 0
      if (t < 0.24) {
        const u = t
        burstEnv = (1 - Math.exp(-u * 260)) * Math.exp(-Math.max(0, u - 0.14) * 26)
      } else if (t >= 0.29 && t < 0.59) {
        const u = t - 0.29
        burstEnv = (1 - Math.exp(-u * 260)) * Math.exp(-Math.max(0, u - 0.17) * 20)
      }
      const rattle = 0.52 + 0.48 * Math.sin(tau * 28.0 * t)
      const baseHz = 188 - 44 * (t / duration) + 22 * Math.sin(tau * 14.0 * t)
      ph1 += tau * baseHz * dt
      ph2 += tau * (baseHz * 2.02) * dt
      const body = 0.42 * Math.sin(ph1) + 0.26 * Math.sin(ph2) + 0.14 * Math.sin(ph1 * 3.0)
      // Subtle percussive clack taps at each rattle peak for authentic MSN nudge bite.
      const tapPhase = (t * 28.0) % 1
      const tap = tapPhase < 0.16 ? 0.18 * Math.sin(tau * 860 * t) * Math.exp(-tapPhase * 28) : 0
      out[i] = (body + tap) * burstEnv * rattle
    }
    return finalize(out, 0.025)
  }

  if (kind === 'message') {
    const out = new Float32Array(Math.round(sr * 0.34))
    addBell(out, 0.000, 587.33, 0.36, 15) // D5
    addBell(out, 0.070, 739.99, 0.38, 13) // F#5
    addBell(out, 0.140, 880.00, 0.42, 10) // A5
    return finalize(out)
  }
  if (kind === 'chat') {
    const out = new Float32Array(Math.round(sr * 0.25))
    addBell(out, 0.000, 587.33, 0.32, 17) // D5
    addBell(out, 0.068, 880.00, 0.34, 13) // A5
    return finalize(out)
  }
  if (kind === 'mention') {
    const out = new Float32Array(Math.round(sr * 0.38))
    addBell(out, 0.000, 659.25, 0.36, 14) // E5
    addBell(out, 0.065, 830.61, 0.38, 12) // G#5
    addBell(out, 0.130, 987.77, 0.44, 9.5) // B5
    return finalize(out)
  }
  if (kind === 'online') {
    const out = new Float32Array(Math.round(sr * 0.50))
    addBell(out, 0.000, 440.00, 0.30, 11) // A4
    addBell(out, 0.075, 554.37, 0.33, 10) // C#5
    addBell(out, 0.150, 659.25, 0.36, 9.5) // E5
    addBell(out, 0.225, 880.00, 0.40, 8.0) // A5
    return finalize(out)
  }
  if (kind === 'join' || kind === 'enter') {
    const out = new Float32Array(Math.round(sr * 0.30))
    addBell(out, 0.000, 523.25, 0.34, 14) // C5
    addBell(out, 0.080, 783.99, 0.40, 10.5) // G5
    return finalize(out)
  }
  // leave / out
  const out = new Float32Array(Math.round(sr * 0.30))
  addBell(out, 0.000, 783.99, 0.34, 14) // G5
  addBell(out, 0.080, 523.25, 0.38, 10.5) // C5
  return finalize(out)
}

function synthesizeMsnCueBuffer(audio: BaseAudioContext, kind: MsnSynthesizedCue): AudioBuffer {
  const samples = synthesizeMsnCueSamples(kind, audio.sampleRate)
  const buf = audio.createBuffer(1, samples.length, audio.sampleRate)
  buf.getChannelData(0).set(samples)
  return buf
}

/** A sound still waiting for its file after this long is dropped: heard late, it would say something wrong. */
const TOO_LATE_MS = 2000

const decoded = new Map<string, Promise<AudioBuffer>>()
const CUSTOM_PREFIX = 'rooftop.customCue.'
const customKey = (kind: Sound): string => CUSTOM_PREFIX + SOUNDS[kind][1]

export function hasCustomSound(kind: Sound): boolean {
  try { return !!localStorage.getItem(customKey(kind)) } catch { return false }
}

export async function setCustomSound(kind: Sound, file: File | null): Promise<void> {
  const key = customKey(kind)
  if (file) {
    if (!file.size || file.size > 512 * 1024) throw new Error('size')
    const audio = getOrCreateContext()
    if (!audio) throw new Error('audio')
    const raw = await file.arrayBuffer()
    const buffer = await audio.decodeAudioData(raw.slice(0))
    if (!buffer.duration || buffer.duration > 5) throw new Error('duration')
    let binary = ''
    const bytes = new Uint8Array(raw)
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    localStorage.setItem(key, btoa(binary))
    decoded.set(key, Promise.resolve(buffer))
  } else {
    localStorage.removeItem(key)
    decoded.delete(key)
  }
}

if (typeof window !== 'undefined') window.addEventListener('storage', ({ key }) => {
  if (!key) decoded.clear()
  else if (key.startsWith(CUSTOM_PREFIX)) decoded.delete(key)
})

function decode(audio: BaseAudioContext, kind: Sound, pack: SoundPack = soundPack()): Promise<AudioBuffer> {
  const key = customKey(kind)
  const cached = decoded.get(key)
  if (cached) return cached
  try {
    const saved = localStorage.getItem(key)
    if (saved && saved.length <= 700000) {
      const ready = audio.decodeAudioData(bytesOf(saved)).then(buffer => {
        if (!buffer.duration || buffer.duration > 5) throw new Error('duration')
        return buffer
      }).catch(() => {
        if (decoded.get(key) === ready) decoded.delete(key)
        return decodePack(audio, kind, pack)
      })
      decoded.set(key, ready)
      return ready
    }
  } catch { /* Local storage unavailable or corrupt. */ }
  return decodePack(audio, kind, pack)
}

function decodePack(audio: BaseAudioContext, kind: Sound, pack: SoundPack = soundPack()): Promise<AudioBuffer> {
  const key = cleanSoundPack(pack)
  const cacheKey = `${key}:${kind}`
  let ready = decoded.get(cacheKey)
  if (!ready) {
    if (key === 'msn' && isMsnSynthesizedCue(kind)) {
      ready = Promise.resolve(synthesizeMsnCueBuffer(audio, kind))
    } else {
      ready = loadSounds(key).then((all) => audio.decodeAudioData(bytesOf(all[kind]))).catch((err) => {
        decoded.delete(cacheKey)
        throw err
      })
    }
    decoded.set(cacheKey, ready)
  }
  return ready
}

/**
 * Play an arbitrary decoded MP3/WAV clip (soundbox) through the unlocked Web Audio
 * context with true GainNode volume control. On iOS WKWebView this works during active WebRTC calls
 * and respects volume (whereas `HTMLAudioElement.volume` is read-only and autoplay/route-prone).
 */
export async function playUnlockedClip(
  cacheKey: string,
  loadBytes: () => Promise<ArrayBuffer>,
  volume: number,
  onStop?: (stop: () => void) => (() => void) | void,
): Promise<boolean> {
  const level = clamp01(volume)
  if (level <= 0.001) return false
  syncIosAudioSession(inVoiceCall)
  const audio = getOrCreateContext()
  if (!audio) return false
  let stopped = false
  let activeSource: AudioBufferSourceNode | null = null
  let activeGain: GainNode | null = null
  const stop = (): void => {
    stopped = true
    if (activeSource) {
      try { activeSource.stop() } catch { /* already ended */ }
      try { activeSource.disconnect() } catch { /* ignore */ }
      activeSource = null
    }
    if (activeGain) {
      try { activeGain.disconnect() } catch { /* ignore */ }
      activeGain = null
    }
  }
  const cleanup = onStop?.(stop)
  try {
    if ((audio.state as string) !== 'running') {
      await audio.resume()
    }
    if (stopped) { cleanup?.(); return true }
    if ((audio.state as string) !== 'running') { cleanup?.(); return false }
    let pending = clipCache.get(cacheKey)
    if (!pending) {
      pending = loadBytes()
        .then((buf) => audio.decodeAudioData(buf.slice(0)))
        .catch((err) => {
          clipCache.delete(cacheKey)
          throw err
        })
      if (clipCache.size > 48) {
        const oldest = clipCache.keys().next().value
        if (oldest !== undefined) clipCache.delete(oldest)
      }
      clipCache.set(cacheKey, pending)
    }
    const buffer = await pending
    if (stopped) { cleanup?.(); return true }
    const source = audio.createBufferSource()
    const gain = audio.createGain()
    source.buffer = buffer
    gain.gain.value = level
    source.connect(gain).connect(audio.destination)
    activeSource = source
    activeGain = gain
    source.onended = () => {
      activeSource = null
      activeGain = null
      try { source.disconnect() } catch { /* ignore */ }
      try { gain.disconnect() } catch { /* ignore */ }
      cleanup?.()
    }
    source.start()
    return true
  } catch {
    cleanup?.()
    return false
  }
}

function trigger(kind: Sound, ignoreCategory: boolean, packOverride?: SoundPack): boolean {
  if (!soundsOn()) return false
  const [trim, category] = SOUNDS[kind]
  if (!ignoreCategory && !soundCategoryOn(category)) return false
  if (soundVolume() <= 0.001) return false
  const now = Date.now()
  if (!ignoreCategory && now - (lastPlayedAt.get(kind) ?? 0) < 45) return false
  lastPlayedAt.set(kind, now)
  const activePack = packOverride ? cleanSoundPack(packOverride) : soundPack()
  try {
    syncIosAudioSession(inVoiceCall)
    const audio = getOrCreateContext()
    if (!audio) return false
    const bus = ensureMasterBus(audio)
    const run = (): void => {
      if ((audio.state as string) !== 'running') return
      void decode(audio, kind, activePack).then((buffer) => {
        if (Date.now() - now > TOO_LATE_MS) return
        const source = audio.createBufferSource()
        const level = audio.createGain()
        source.buffer = buffer
        level.gain.value = trim
        source.connect(level).connect(bus)
        source.start()
      }).catch(() => undefined)
    }
    if ((audio.state as string) === 'running') { run(); return true }
    // A brand-new or iOS-interrupted AudioContext may take 100-500ms to resume across AVAudioSession routes.
    const started = Date.now()
    void audio.resume().then(() => { if (Date.now() - started < 1200) run() }).catch(() => undefined)
    return true
  } catch {
    // No sound is not worth an error.
    return false
  }
}

let streamerModeMuted = false
export function setStreamerModeMuted(muted: boolean): void {
  streamerModeMuted = muted
}

export function play(kind: Sound): boolean {
  if (streamerModeMuted) return false
  return trigger(kind, false)
}

/** Play a sound preview in Settings at the current master volume, even if its category is muted. */
export function previewSound(kind: Sound, pack?: SoundPack): void {
  trigger(kind, true, pack)
}

/** How long each one lasts, once decoded: for a test. */
export const allSounds = async (pack: SoundPack = soundPack()): Promise<number[]> => {
  const audio = context ??= new AudioContext()
  return Promise.all((Object.keys(SOUNDS) as Sound[]).map(async (kind) => (await decode(audio, kind, pack)).duration))
}
