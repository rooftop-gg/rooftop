/**
 * The soundbox heard: Rooftop's own sounds carried in the app (sounds/box/starters.ts), one's own and one's friends' fetched from the front desk,
 * played through the output chosen for calls. And one's own sound made from any audio file a browser reads: from its
 * first real moment, five seconds at most, one channel, levelled to sit beside Rooftop's, as a WAV the front desk keeps.
 */
import { SOUND_SECONDS, type Starter } from '../../../shared/soundbox'
import { later } from './later'
import { bytesOf, playUnlockedClip } from './sounds'

const VOLUME = 'rooftop.soundbox'

/** How loud the soundbox plays here, from 0 to 1: kept on this device. */
export const soundboxVolume = (): number => { try { const kept = Number(localStorage.getItem(VOLUME)); return localStorage.getItem(VOLUME) === null || !Number.isFinite(kept) ? 0.6 : Math.max(0, Math.min(1, kept)) } catch { return 0.6 } }
export const setSoundboxVolume = (volume: number): void => { try { localStorage.setItem(VOLUME, String(Math.max(0, Math.min(1, volume)))) } catch { /* this launch only */ } }

let files: Record<Starter, string> | null = null
/** Rooftop's own files: asked by the start once the first screen is there, or by the first one played if it comes sooner. */
export const loadStarters = async (): Promise<Record<Starter, string>> => files ??= (await later(() => import('./sounds/box/starters'))).FILES

/** Rooftop's sounds as the page's rules let an audio element play them: carried as data, played from a blob. */
const blobs = new Map<Starter, string>()
function blobOf(id: Starter, data: string): string {
  let url = blobs.get(id)
  if (!url) {
    url = URL.createObjectURL(new Blob([bytesOf(data)], { type: 'audio/mpeg' }))
    blobs.set(id, url)
  }
  return url
}

const soundPlayListeners = new Set<(url: string, volume: number) => void>()
/** Tap played soundbox sounds (used by the local recorder to mix soundbox effects into recordings & clips). */
export function onSoundPlay(handler: (url: string, volume: number) => void): () => void {
  soundPlayListeners.add(handler)
  return () => { soundPlayListeners.delete(handler) }
}

const isIosSoundbox = (): boolean =>
  typeof navigator !== 'undefined'
  && (/iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1))

const ANON_SENDER = '__anon__'
const activeSounds = new Map<string, Set<() => void>>()

/** Target active RMS for Soundbox playback loudness normalization (~-18 dBFS). */
export const SOUNDBOX_TARGET_RMS = 0.125
const SOUNDBOX_ACTIVE_THRESH = 0.01
const SOUNDBOX_PEAK_CEIL = 0.95
const SOUNDBOX_NORM_MIN_GAIN = 0.25
const SOUNDBOX_NORM_MAX_GAIN = 3.0
const NORMALIZED_CACHE_MAX = 48

/**
 * Compute playback loudness normalization gain for a decoded AudioBuffer.
 * Measures active RMS across all channels (ignoring near-silence < 0.01), targets -18 dBFS (0.125),
 * clamps to [0.25, 3.0], and caps so true peak never exceeds 0.95.
 */
export function computeAudioBufferNormGain(
  buffer: Pick<AudioBuffer, 'numberOfChannels' | 'getChannelData'>,
): number {
  const channels = Math.max(1, buffer.numberOfChannels)
  let sumSq = 0
  let active = 0
  let peak = 0
  for (let ch = 0; ch < channels; ch += 1) {
    const data = buffer.getChannelData(ch)
    for (let i = 0; i < data.length; i += 1) {
      const a = Math.abs(data[i] ?? 0)
      if (a > peak) peak = a
      if (a >= SOUNDBOX_ACTIVE_THRESH) {
        sumSq += a * a
        active += 1
      }
    }
  }
  if (active === 0 || peak <= 1e-6) return 1
  const activeRms = Math.sqrt(sumSq / active)
  if (activeRms <= 1e-6) return 1
  const desired = Math.max(
    SOUNDBOX_NORM_MIN_GAIN,
    Math.min(SOUNDBOX_NORM_MAX_GAIN, SOUNDBOX_TARGET_RMS / activeRms),
  )
  return Math.min(desired, SOUNDBOX_PEAK_CEIL / peak)
}

/**
 * Normalize a decoded AudioBuffer in place toward -18 dBFS active RMS without clipping.
 * Returns the applied linear gain.
 */
export function normalizeAudioBuffer(buffer: AudioBuffer): number {
  const gain = computeAudioBufferNormGain(buffer)
  if (Math.abs(gain - 1) <= 0.01) return 1
  const channels = Math.max(1, buffer.numberOfChannels)
  for (let ch = 0; ch < channels; ch += 1) {
    const data = buffer.getChannelData(ch)
    for (let i = 0; i < data.length; i += 1) {
      data[i] = Math.max(-1, Math.min(1, (data[i] ?? 0) * gain))
    }
  }
  return gain
}

let sbxContext: AudioContext | null = null
let sbxLimiter: DynamicsCompressorNode | null = null
const normalizedBufferCache = new Map<string, Promise<AudioBuffer>>()

function getSoundboxAudioBus(): { ctx: AudioContext; bus: AudioNode } | null {
  if (typeof AudioContext === 'undefined') return null
  if (sbxContext && sbxContext.state === 'closed') {
    sbxContext = null
    sbxLimiter = null
    normalizedBufferCache.clear()
  }
  const ctx = sbxContext ??= new AudioContext()
  if (!sbxLimiter) {
    sbxLimiter = ctx.createDynamicsCompressor()
    sbxLimiter.threshold.value = -10
    sbxLimiter.knee.value = 12
    sbxLimiter.ratio.value = 8
    sbxLimiter.attack.value = 0.002
    sbxLimiter.release.value = 0.1
    sbxLimiter.connect(ctx.destination)
  }
  return { ctx, bus: sbxLimiter }
}

function loadNormalizedBuffer(
  ctx: AudioContext,
  cacheKey: string,
  loader: () => Promise<ArrayBuffer>,
): Promise<AudioBuffer> {
  let pending = normalizedBufferCache.get(cacheKey)
  if (!pending) {
    pending = loader()
      .then((buf) => ctx.decodeAudioData(buf.slice(0)))
      .then((decoded) => {
        normalizeAudioBuffer(decoded)
        return decoded
      })
      .catch((err) => {
        normalizedBufferCache.delete(cacheKey)
        throw err
      })
    if (normalizedBufferCache.size >= NORMALIZED_CACHE_MAX) {
      const oldest = normalizedBufferCache.keys().next().value
      if (oldest !== undefined) normalizedBufferCache.delete(oldest)
    }
    normalizedBufferCache.set(cacheKey, pending)
  }
  return pending
}

function encodeNormalizedWavUrl(buffer: AudioBuffer): string {
  const channels = Math.max(1, Math.min(2, buffer.numberOfChannels))
  const frames = buffer.length
  const rate = Math.round(buffer.sampleRate)
  const dataBytes = frames * channels * 2
  const view = new DataView(new ArrayBuffer(44 + dataBytes))
  const put = (at: number, text: string): void => {
    for (let i = 0; i < 4; i += 1) view.setUint8(at + i, text.charCodeAt(i))
  }
  put(0, 'RIFF'); view.setUint32(4, 36 + dataBytes, true); put(8, 'WAVE'); put(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true)
  view.setUint32(24, rate, true); view.setUint32(28, rate * channels * 2, true)
  view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true)
  put(36, 'data'); view.setUint32(40, dataBytes, true)
  const chData = Array.from({ length: channels }, (_, c) => buffer.getChannelData(c))
  let offset = 44
  for (let i = 0; i < frames; i += 1) {
    for (let c = 0; c < channels; c += 1) {
      const s = Math.max(-1, Math.min(1, chData[c]![i] ?? 0))
      view.setInt16(offset, Math.round(s * 32767), true)
      offset += 2
    }
  }
  return URL.createObjectURL(new Blob([view.buffer], { type: 'audio/wav' }))
}

const normalizedBlobUrls = new Map<string, string>()

function playNormalizedDesktop(
  cacheKey: string,
  loader: () => Promise<ArrayBuffer>,
  fallbackUrl: string,
  clamped: number,
  output: ((element: HTMLMediaElement) => void) | undefined,
  sender: string | undefined,
): void {
  const audioBus = getSoundboxAudioBus()
  if (!audioBus) {
    const audio = new Audio(fallbackUrl)
    audio.volume = clamped
    output?.(audio)
    const cleanup = attachAudioElement(audio, sender)
    void audio.play().catch(() => { cleanup() })
    return
  }
  const { ctx, bus } = audioBus
  let stopped = false
  let activeSource: AudioBufferSourceNode | null = null
  let activeGain: GainNode | null = null
  let activeElement: HTMLAudioElement | null = null
  const cleanup = trackActiveSound(sender, () => {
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
    if (activeElement) {
      try {
        activeElement.pause()
        activeElement.currentTime = 0
      } catch { /* ignore */ }
      activeElement = null
    }
  })
  void loadNormalizedBuffer(ctx, cacheKey, loader)
    .then(async (buffer) => {
      if (stopped) return
      if (output) {
        let blobUrl = normalizedBlobUrls.get(cacheKey)
        if (!blobUrl) {
          blobUrl = encodeNormalizedWavUrl(buffer)
          if (normalizedBlobUrls.size >= NORMALIZED_CACHE_MAX) {
            const oldestKey = normalizedBlobUrls.keys().next().value
            if (oldestKey !== undefined) {
              const oldUrl = normalizedBlobUrls.get(oldestKey)
              normalizedBlobUrls.delete(oldestKey)
              if (oldUrl) URL.revokeObjectURL(oldUrl)
            }
          }
          normalizedBlobUrls.set(cacheKey, blobUrl)
        }
        const el = new Audio(blobUrl)
        el.volume = clamped
        output(el)
        activeElement = el
        el.addEventListener('ended', cleanup, { once: true })
        el.addEventListener('error', cleanup, { once: true })
        await el.play()
        return
      }
      if ((ctx.state as string) !== 'running') {
        await ctx.resume()
      }
      if (stopped) return
      const source = ctx.createBufferSource()
      const gain = ctx.createGain()
      source.buffer = buffer
      gain.gain.value = clamped
      source.connect(gain).connect(bus)
      activeSource = source
      activeGain = gain
      source.onended = () => {
        activeSource = null
        activeGain = null
        try { source.disconnect() } catch { /* ignore */ }
        try { gain.disconnect() } catch { /* ignore */ }
        cleanup()
      }
      source.start()
    })
    .catch(() => {
      if (stopped) return
      const fallback = new Audio(fallbackUrl)
      fallback.volume = clamped
      output?.(fallback)
      activeElement = fallback
      fallback.addEventListener('ended', cleanup, { once: true })
      fallback.addEventListener('error', cleanup, { once: true })
      void fallback.play().catch(() => { cleanup() })
    })
}

function trackActiveSound(sender: string | undefined, stop: () => void): () => void {
  const key = sender || ANON_SENDER
  let set = activeSounds.get(key)
  if (!set) {
    set = new Set()
    activeSounds.set(key, set)
  }
  const cleanup = (): void => {
    set!.delete(wrapped)
    if (set!.size === 0) activeSounds.delete(key)
  }
  const wrapped = (): void => {
    cleanup()
    stop()
  }
  set.add(wrapped)
  return cleanup
}

/** Immediately stop all in-flight soundbox clips triggered by a specific sender (e.g. on voice kick/ban). */
export function stopSoundsFrom(sender: string): void {
  if (!sender) return
  const set = activeSounds.get(sender)
  if (!set) return
  activeSounds.delete(sender)
  for (const stop of [...set]) {
    try { stop() } catch { /* ignore */ }
  }
}

/** Immediately stop all in-flight soundbox clips across all senders (e.g. when leaving voice or kicked). */
export function stopAllSounds(): void {
  const all = [...activeSounds.values()]
  activeSounds.clear()
  for (const set of all) {
    for (const stop of [...set]) {
      try { stop() } catch { /* ignore */ }
    }
  }
}

function attachAudioElement(audio: HTMLAudioElement, sender: string | undefined): () => void {
  const cleanup = trackActiveSound(sender, () => {
    try {
      audio.pause()
      audio.currentTime = 0
    } catch { /* ignore */ }
  })
  audio.addEventListener('ended', cleanup, { once: true })
  audio.addEventListener('error', cleanup, { once: true })
  return cleanup
}

/** One sound, Rooftop's by its id or one's own by its address, at this loudness, out of this output. */
export function playSound(source: { box: Starter } | { url: string }, volume: number, output?: (element: HTMLMediaElement) => void, sender?: string): void {
  if (volume <= 0) return
  if ('box' in source && !files) {
    // Its file is not there yet: it plays as it comes, unless everything was stopped meanwhile.
    let stopped = false
    const came = trackActiveSound(sender, () => { stopped = true })
    void loadStarters().then(() => { came(); if (!stopped) playSound(source, volume, output, sender) }).catch(came)
    return
  }
  const file = 'box' in source ? files![source.box] : ''
  const url = 'box' in source ? blobOf(source.box, file) : source.url
  const clamped = Math.max(0, Math.min(1, volume))
  for (const listener of soundPlayListeners) listener(url, clamped)
  const cacheKey = 'box' in source ? `sbx:box:${source.box}` : `sbx:url:${source.url}`
  const loader = 'box' in source
    ? () => Promise.resolve(bytesOf(file))
    : async () => {
      const res = await fetch(source.url, { credentials: 'include' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.arrayBuffer()
    }
  // On iOS WKWebView, route soundbox through the unlocked Web Audio context so remote triggers
  // play cleanly alongside WebRTC VoiceProcessingIO and honor volume (HTMLAudioElement.volume is read-only).
  if (isIosSoundbox()) {
    void playUnlockedClip(cacheKey, loader, clamped, (stop) => trackActiveSound(sender, stop)).then((ok) => {
      if (ok) return
      const fallback = new Audio(url)
      fallback.volume = clamped
      output?.(fallback)
      const cleanup = attachAudioElement(fallback, sender)
      void fallback.play().catch(() => { cleanup() })
    })
    return
  }
  playNormalizedDesktop(cacheKey, loader, url, clamped, output, sender)
}

/** A sound of one's own from an audio file: a WAV of five seconds at most, one channel at 48 kHz, levelled. */
export async function makeSound(file: Blob): Promise<Blob> {
  const rate = 48_000
  const reading = new AudioContext()
  let decoded: AudioBuffer
  try {
    decoded = await reading.decodeAudioData(await file.arrayBuffer())
  } catch {
    throw new Error('sound_decode_failed')
  } finally {
    if (reading.state !== 'closed') void reading.close().catch(() => undefined)
  }
  // From its first real moment across all channels: the silence a recording starts with is no part of the joke.
  const channels = Math.max(1, decoded.numberOfChannels)
  const len = decoded.length
  const samplePeakAt = (index: number): number => {
    let best = 0
    for (let ch = 0; ch < channels; ch += 1) {
      const v = Math.abs(decoded.getChannelData(ch)[index] ?? 0)
      if (v > best) best = v
    }
    return best
  }
  let start = 0
  while (start < len && samplePeakAt(start) < 0.003) start += 1
  if (start >= len) {
    start = 0
    while (start < len && samplePeakAt(start) < 0.0015) start += 1
  }
  const from = start / decoded.sampleRate
  const seconds = Math.min(SOUND_SECONDS, decoded.duration - from)
  if (seconds < 0.1) throw new Error('sound_silent')
  const mixing = new OfflineAudioContext(1, Math.ceil(seconds * rate), rate)
  const source = mixing.createBufferSource()
  source.buffer = decoded
  source.connect(mixing.destination)
  source.start(0, from, seconds)
  const samples = (await mixing.startRendering()).getChannelData(0)
  // As loud as Rooftop's: its loudness where it sounds, about -18 dB, never past its peak.
  let sum = 0, heard = 0, peak = 0
  for (const sample of samples) { const level = Math.abs(sample); peak = Math.max(peak, level); if (level > 0.01) { sum += sample * sample; heard += 1 } }
  const loud = heard ? Math.sqrt(sum / heard) : 0
  const gain = loud ? Math.min(0.125 / loud, 0.95 / Math.max(peak, 1e-6)) : 1
  // Ending on nothing: the last fiftieth of a second fades.
  const fade = Math.min(samples.length, Math.round(rate * 0.02))
  const data = new DataView(new ArrayBuffer(44 + samples.length * 2))
  const put = (at: number, text: string): void => { for (let i = 0; i < 4; i += 1) data.setUint8(at + i, text.charCodeAt(i)) }
  put(0, 'RIFF'); data.setUint32(4, 36 + samples.length * 2, true); put(8, 'WAVE'); put(12, 'fmt ')
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true); data.setUint32(24, rate, true)
  data.setUint32(28, rate * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true); put(36, 'data'); data.setUint32(40, samples.length * 2, true)
  samples.forEach((sample, i) => {
    const faded = i >= samples.length - fade ? (samples.length - i) / fade : 1
    data.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, sample * gain * faded)) * 32767), true)
  })
  return new Blob([data.buffer], { type: 'audio/wav' })
}
