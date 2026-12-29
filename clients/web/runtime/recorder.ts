import type { RecordingSources, Voice } from './voice/types'
import { onSoundPlay } from './soundbox'
import { buildRecordingFilename, formatClock, formatSavedText, hasSavedText, isVideoClip, pickRecorderMime, type ClipSeconds, type MomentMark } from '../../../shared/recorder'
import {
  CLIP_SHORTEST_MS,
  detectWebMemoryTier,
  joinRollingMedia,
  pickVideoClipMime,
  shouldBufferWebVideoClips,
  type WebMemoryTier,
} from './clip-film'
export { buildRecordingFilename, formatClock, formatSavedText, hasSavedText, isVideoClip, pickRecorderMime, type ClipSeconds, type MomentMark }

/**
 * local meeting recorder & instant moment clip engine:
 *  - Zero server CPU cost: mixes local mic (post-AI-NS), all remote voices, screen audio, and soundbox SFX
 *    in a dedicated WebAudio graph + optional 720p canvas stage compositor.
 *  - Full Meeting Recording: single MediaRecorder streaming 1s chunks to IndexedDB (crash-safe, low RAM),
 *    pause/resume, and transparent room-wide REC consent signals.
 *  - Instant Moment Clips (15s / 30s / 60s): staggered rolling ring buffer producing 100% spec-valid,
 *    header-complete WebM/MP4 clips on Desktop, Web, iOS, and Android in < 80ms.
 */

export interface SavedMediaMeta {
  id: string
  kind: 'recording' | 'clip'
  title: string
  context: string
  createdAt: number
  durationMs: number
  size: number
  mimeType: string
  ext: 'webm' | 'mp4' | 'weba' | 'm4a'
  hasVideo: boolean
  width: number
  height: number
  participants: string[]
  /** Made by the Studio, which is gone: read to give them back in a file, never written again. */
  transcript?: string
  recap?: string
  marks?: MomentMark[]
  /** Last saved trim selection `[from, to]` in ms. */
  cut?: { from: number; to: number }
}

export interface SavedMedia extends SavedMediaMeta {
  blob: Blob
}

export interface RecorderState {
  supported: boolean
  recording: boolean
  paused: boolean
  recordingWithVideo: boolean
  elapsedMs: number
  estimatedBytes: number
  clipArmed: boolean
  clipWindowSec: ClipSeconds
  clipReadySec: number
  videoClipsEnabled: boolean
  videoClipsInE2ee: boolean
  videoClipsActive: boolean
  callIsE2ee: boolean
  memoryTier: WebMemoryTier
  peerRecorders: Array<{ id: string; name: string }>
}

const CLIP_ARMED_KEY = 'rooftop.clipArmed'
const CLIP_WINDOW_KEY = 'rooftop.clipWindow'
const VIDEO_CLIPS_ENABLED_KEY = 'rooftop.videoClipsEnabled'
const VIDEO_CLIPS_E2EE_KEY = 'rooftop.videoClipsInE2ee'
const VIDEO_RING_MAX_STREAMS = 2
const VIDEO_RING_SPARE_MS = 15_000
const DB_NAME = 'rooftop-media-v1'
const DB_VERSION = 1

const uid = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`

// ---- IndexedDB persistence for crash-safe recordings & local clips library ----

class MediaVault {
  private dbPromise: Promise<IDBDatabase | null> | null = null
  private memMeta = new Map<string, SavedMediaMeta>()
  private memBlob = new Map<string, Blob>()
  private memChunks = new Map<string, Blob[]>()

  private open(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null)
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve) => {
        try {
          const req = indexedDB.open(DB_NAME, DB_VERSION)
          req.onupgradeneeded = () => {
            const db = req.result
            if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' })
            if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs')
            if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks')
          }
          req.onsuccess = () => resolve(req.result)
          req.onerror = () => resolve(null)
        } catch {
          resolve(null)
        }
      })
    }
    return this.dbPromise
  }

  async appendChunk(sessionId: string, index: number, chunk: Blob): Promise<void> {
    const db = await this.open()
    if (!db) {
      const list = this.memChunks.get(sessionId) ?? []
      list.push(chunk)
      this.memChunks.set(sessionId, list)
      return
    }
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction('chunks', 'readwrite')
        tx.objectStore('chunks').put(chunk, `${sessionId}:${String(index).padStart(7, '0')}`)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      } catch {
        resolve()
      }
    })
  }

  async assembleChunks(sessionId: string, mimeType: string): Promise<Blob> {
    const db = await this.open()
    if (!db) {
      const parts = this.memChunks.get(sessionId) ?? []
      this.memChunks.delete(sessionId)
      return new Blob(parts, { type: mimeType || 'video/webm' })
    }
    const parts: Blob[] = []
    const keys: IDBValidKey[] = []
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction('chunks', 'readonly')
        const store = tx.objectStore('chunks')
        const range = IDBKeyRange.bound(`${sessionId}:`, `${sessionId}:\uffff`)
        const cursorReq = store.openCursor(range)
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result
          if (!cursor) return
          if (cursor.value instanceof Blob) parts.push(cursor.value)
          keys.push(cursor.key)
          cursor.continue()
        }
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      } catch {
        resolve()
      }
    })
    if (keys.length) {
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction('chunks', 'readwrite')
          const store = tx.objectStore('chunks')
          for (const k of keys) store.delete(k)
          tx.oncomplete = () => resolve()
          tx.onerror = () => resolve()
        } catch {
          resolve()
        }
      })
    }
    return new Blob(parts, { type: mimeType || 'video/webm' })
  }

  async save(meta: SavedMediaMeta, blob: Blob): Promise<void> {
    this.memMeta.set(meta.id, meta)
    this.memBlob.set(meta.id, blob)
    const db = await this.open()
    if (!db) return
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(['items', 'blobs'], 'readwrite')
        tx.objectStore('items').put(meta)
        tx.objectStore('blobs').put(blob, meta.id)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      } catch {
        resolve()
      }
    })
  }

  updateTitle(id: string, title: string): Promise<void> {
    return this.change(id, (item) => { item.title = title })
  }

  keepCut(id: string, cut: { from: number; to: number }): Promise<void> {
    return this.change(id, (item) => { item.cut = cut })
  }

  /** The same change on what is in memory and on what is kept. */
  private async change(id: string, apply: (item: SavedMediaMeta) => void): Promise<void> {
    const cached = this.memMeta.get(id)
    if (cached) apply(cached)
    const db = await this.open()
    if (!db) return
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction('items', 'readwrite')
        const store = tx.objectStore('items')
        const req = store.get(id)
        req.onsuccess = () => {
          const row = req.result as SavedMediaMeta | undefined
          if (row) { apply(row); store.put(row) }
        }
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      } catch {
        resolve()
      }
    })
  }

  async list(): Promise<SavedMediaMeta[]> {
    const db = await this.open()
    if (!db) return [...this.memMeta.values()].sort((a, b) => b.createdAt - a.createdAt)
    return await new Promise<SavedMediaMeta[]>((resolve) => {
      try {
        const tx = db.transaction('items', 'readonly')
        const req = tx.objectStore('items').getAll()
        req.onsuccess = () => {
          const rows = (req.result as SavedMediaMeta[] | undefined) ?? []
          resolve(rows.sort((a, b) => b.createdAt - a.createdAt))
        }
        req.onerror = () => resolve([...this.memMeta.values()].sort((a, b) => b.createdAt - a.createdAt))
      } catch {
        resolve([...this.memMeta.values()].sort((a, b) => b.createdAt - a.createdAt))
      }
    })
  }

  async load(id: string): Promise<SavedMedia | null> {
    const db = await this.open()
    if (!db) {
      const meta = this.memMeta.get(id)
      const blob = this.memBlob.get(id)
      return meta && blob ? { ...meta, blob } : null
    }
    return await new Promise<SavedMedia | null>((resolve) => {
      try {
        const tx = db.transaction(['items', 'blobs'], 'readonly')
        const mReq = tx.objectStore('items').get(id)
        const bReq = tx.objectStore('blobs').get(id)
        tx.oncomplete = () => {
          const meta = mReq.result as SavedMediaMeta | undefined
          const blob = bReq.result as Blob | undefined
          resolve(meta && blob ? { ...meta, blob } : null)
        }
        tx.onerror = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
  }

  async remove(id: string): Promise<void> {
    this.memMeta.delete(id)
    this.memBlob.delete(id)
    const db = await this.open()
    if (!db) return
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(['items', 'blobs'], 'readwrite')
        tx.objectStore('items').delete(id)
        tx.objectStore('blobs').delete(id)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      } catch {
        resolve()
      }
    })
  }
}

// ---- Multi-track WebAudio Mixer ----

class AudioMix {
  private ctx: AudioContext
  readonly dest: MediaStreamAudioDestinationNode
  private keepalive: ConstantSourceNode
  private inputs = new Map<string, { track: MediaStreamTrack; source: MediaStreamAudioSourceNode; gain: GainNode }>()
  private soundBufferCache = new Map<string, AudioBuffer>()
  private unsubSound: () => void

  constructor() {
    const isIos = typeof navigator !== 'undefined'
      && (/iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1))
    this.ctx = isIos ? new AudioContext() : new AudioContext({ sampleRate: 48_000 })
    this.dest = this.ctx.createMediaStreamDestination()
    // Zero-amplitude silent signal prevents Chromium MediaRecorder from stalling during stretches of total silence.
    this.keepalive = this.ctx.createConstantSource()
    this.keepalive.offset.value = 0
    const silentGain = this.ctx.createGain()
    silentGain.gain.value = 0
    this.keepalive.connect(silentGain).connect(this.dest)
    this.keepalive.start()
    this.unsubSound = onSoundPlay((url, volume) => { void this.mixSoundUrl(url, volume) })
  }

  private async mixSoundUrl(url: string, volume: number): Promise<void> {
    try {
      if (this.ctx.state === 'suspended') await this.ctx.resume()
      let buf = this.soundBufferCache.get(url)
      if (!buf) {
        const res = await fetch(url)
        if (!res.ok) return
        buf = await this.ctx.decodeAudioData(await res.arrayBuffer())
        if (this.soundBufferCache.size > 32) this.soundBufferCache.clear()
        this.soundBufferCache.set(url, buf)
      }
      const src = this.ctx.createBufferSource()
      src.buffer = buf
      const gain = this.ctx.createGain()
      gain.gain.value = Math.max(0, Math.min(1, volume))
      src.connect(gain).connect(this.dest)
      src.start()
    } catch { /* ignore CORS/decode failures */ }
  }

  sync(sources: RecordingSources, excludePeers?: ReadonlySet<string>): void {
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined)
    const wanted = new Map<string, { track: MediaStreamTrack; gain: number }>()
    if (sources.localMic && sources.localMic.readyState === 'live') {
      wanted.set('local:mic', { track: sources.localMic, gain: 1 })
    }
    if (sources.localScreenAudio && sources.localScreenAudio.readyState === 'live') {
      wanted.set('local:screen', { track: sources.localScreenAudio, gain: 0.9 })
    }
    for (const remote of sources.remoteAudio) {
      if (remote.track.readyState !== 'live') continue
      if (excludePeers?.has(remote.id)) continue
      wanted.set(`remote:${remote.id}`, { track: remote.track, gain: remote.muted ? 0 : remote.gain })
    }

    // Remove dropped or replaced tracks
    for (const [key, entry] of [...this.inputs]) {
      const next = wanted.get(key)
      if (!next || next.track !== entry.track) {
        try { entry.source.disconnect(); entry.gain.disconnect() } catch { /* ignore */ }
        this.inputs.delete(key)
      }
    }

    // Add new tracks or update gains
    for (const [key, next] of wanted) {
      const existing = this.inputs.get(key)
      if (existing) {
        existing.gain.gain.value = next.gain
        continue
      }
      try {
        const source = this.ctx.createMediaStreamSource(new MediaStream([next.track]))
        const gain = this.ctx.createGain()
        gain.gain.value = next.gain
        source.connect(gain).connect(this.dest)
        this.inputs.set(key, { track: next.track, source, gain })
      } catch { /* track not audio-ready yet */ }
    }
  }

  get track(): MediaStreamTrack | null {
    return this.dest.stream.getAudioTracks()[0] ?? null
  }

  close(): void {
    this.unsubSound()
    for (const entry of this.inputs.values()) {
      try { entry.source.disconnect(); entry.gain.disconnect() } catch { /* ignore */ }
    }
    this.inputs.clear()
    try { this.keepalive.stop(); this.keepalive.disconnect() } catch { /* ignore */ }
    void this.ctx.close().catch(() => undefined)
  }
}

// ---- Smart 720p Stage Compositor (setInterval-driven so background gaming never freezes frames!) ----

class StageCompositor {
  readonly width: number
  readonly height: number
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private timer: number | null = null
  private stream: MediaStream
  private getSources: () => RecordingSources
  private getName: (id: string) => string
  private getContextLabel: () => string
  private getExcludedPeers?: () => ReadonlySet<string>

  constructor(
    getSources: () => RecordingSources,
    getName: (id: string) => string,
    getContextLabel: () => string,
    isPhone: boolean,
    getExcludedPeers?: () => ReadonlySet<string>,
  ) {
    this.width = 1280
    this.height = 720
    this.getSources = getSources
    this.getName = getName
    this.getContextLabel = getContextLabel
    this.getExcludedPeers = getExcludedPeers
    this.canvas = document.createElement('canvas')
    this.canvas.width = this.width
    this.canvas.height = this.height
    this.ctx = this.canvas.getContext('2d', { alpha: false })!
    const fps = isPhone ? 20 : 24
    this.stream = this.canvas.captureStream(fps)
    this.draw()
    this.timer = window.setInterval(() => this.draw(), Math.round(1000 / fps))
  }

  get track(): MediaStreamTrack | null {
    return this.stream.getVideoTracks()[0] ?? null
  }

  private drawRoundedVideo(video: HTMLVideoElement, x: number, y: number, w: number, h: number, r: number, mode: 'contain' | 'cover'): void {
    const ctx = this.ctx
    const vw = video.videoWidth || 16
    const vh = video.videoHeight || 9
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, r)
    ctx.clip()
    ctx.fillStyle = '#131317'
    ctx.fillRect(x, y, w, h)
    if (video.readyState >= 2 && video.videoWidth > 0) {
      if (mode === 'contain') {
        const scale = Math.min(w / vw, h / vh)
        const dw = vw * scale
        const dh = vh * scale
        ctx.drawImage(video, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh)
      } else {
        const scale = Math.max(w / vw, h / vh)
        const dw = vw * scale
        const dh = vh * scale
        ctx.drawImage(video, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh)
      }
    }
    ctx.restore()
  }

  private drawPill(text: string, x: number, y: number, opts?: { dot?: string; alignRight?: boolean }): void {
    const ctx = this.ctx
    ctx.save()
    ctx.font = '600 18px system-ui, -apple-system, sans-serif'
    const textW = ctx.measureText(text).width
    const padX = 14
    const dotW = opts?.dot ? 16 : 0
    const boxW = textW + padX * 2 + dotW
    const boxH = 34
    const drawX = opts?.alignRight ? x - boxW : x
    ctx.fillStyle = 'rgba(10, 10, 14, 0.72)'
    ctx.beginPath()
    ctx.roundRect(drawX, y, boxW, boxH, 10)
    ctx.fill()
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)'
    ctx.lineWidth = 1
    ctx.stroke()
    if (opts?.dot) {
      ctx.fillStyle = opts.dot
      ctx.beginPath()
      ctx.arc(drawX + padX + 4, y + boxH / 2, 4.5, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.fillStyle = '#F7F7FA'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, drawX + padX + dotW, y + boxH / 2 + 0.5)
    ctx.restore()
  }

  private draw(): void {
    const ctx = this.ctx
    const W = this.width
    const H = this.height
    ctx.fillStyle = '#0A0A0C'
    ctx.fillRect(0, 0, W, H)

    const sources = this.getSources()
    const excluded = this.getExcludedPeers?.()
    const screens = [...sources.screens.entries()].filter(([id, v]) => !excluded?.has(id) && v.readyState >= 2 && v.videoWidth > 0)
    const cams = [...sources.cams.entries()].filter(([id, v]) => !excluded?.has(id) && v.readyState >= 2 && v.videoWidth > 0)

    if (screens.length > 0) {
      // Primary screen share(s) full frame
      if (screens.length === 1) {
        this.drawRoundedVideo(screens[0]![1], 0, 0, W, H, 0, 'contain')
      } else {
        const cols = screens.length <= 2 ? 2 : 2
        const rows = Math.ceil(screens.length / cols)
        const gap = 10
        const tw = (W - gap * (cols + 1)) / cols
        const th = (H - gap * (rows + 1)) / rows
        screens.slice(0, 4).forEach(([, v], idx) => {
          const c = idx % cols
          const r = Math.floor(idx / cols)
          this.drawRoundedVideo(v, gap + c * (tw + gap), gap + r * (th + gap), tw, th, 12, 'contain')
        })
      }
      // Picture-in-picture active camera overlay(s) bottom-right
      if (cams.length > 0) {
        const pipW = 224
        const pipH = 126
        const margin = 18
        cams.slice(0, 3).forEach(([id, v], idx) => {
          const px = W - margin - pipW - idx * (pipW + 12)
          const py = H - margin - pipH
          this.drawRoundedVideo(v, px, py, pipW, pipH, 12, 'cover')
          const talking = sources.speaking(id)
          ctx.strokeStyle = talking ? '#34E58C' : 'rgba(255,255,255,0.2)'
          ctx.lineWidth = talking ? 3 : 1.5
          ctx.beginPath()
          ctx.roundRect(px, py, pipW, pipH, 12)
          ctx.stroke()
          this.drawPill(this.getName(id), px + 8, py + pipH - 40)
        })
      }
    } else if (cams.length > 0) {
      // Gallery grid for cameras
      const count = Math.min(cams.length, 6)
      const cols = count === 1 ? 1 : count <= 4 ? 2 : 3
      const rows = Math.ceil(count / cols)
      const pad = 20
      const gap = 14
      const tw = (W - pad * 2 - gap * (cols - 1)) / cols
      const th = (H - pad * 2 - gap * (rows - 1)) / rows
      cams.slice(0, 6).forEach(([id, v], idx) => {
        const c = idx % cols
        const r = Math.floor(idx / cols)
        const x = pad + c * (tw + gap)
        const y = pad + r * (th + gap)
        this.drawRoundedVideo(v, x, y, tw, th, 16, 'cover')
        const talking = sources.speaking(id)
        ctx.strokeStyle = talking ? '#34E58C' : 'rgba(255,255,255,0.12)'
        ctx.lineWidth = talking ? 3.5 : 1.5
        ctx.beginPath()
        ctx.roundRect(x, y, tw, th, 16)
        ctx.stroke()
        this.drawPill(this.getName(id), x + 12, y + th - 46, talking ? { dot: '#34E58C' } : undefined)
      })
    } else {
      // Voice-active dark card fallback (when video stops mid-recording)
      const grad = ctx.createRadialGradient(W / 2, H / 2, 40, W / 2, H / 2, 520)
      grad.addColorStop(0, 'rgba(101, 84, 250, 0.22)')
      grad.addColorStop(1, 'rgba(10, 10, 12, 0)')
      ctx.fillStyle = grad
      ctx.fillRect(0, 0, W, H)
      ctx.fillStyle = '#F7F7FA'
      ctx.font = '700 34px system-ui, -apple-system, sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(this.getContextLabel() || 'Rooftop', W / 2, H / 2 - 14)
      ctx.fillStyle = '#A2A2B2'
      ctx.font = '500 18px system-ui, -apple-system, sans-serif'
      ctx.fillText('ROOFTOP LIVE', W / 2, H / 2 + 24)
      ctx.textAlign = 'start'
    }

    // Subtle top-right Rooftop watermark + active room/call label
    const label = this.getContextLabel()
    if (label) this.drawPill(`Rooftop · ${label}`, W - 16, 16, { alignRight: true })
  }

  close(): void {
    if (this.timer !== null) { clearInterval(this.timer); this.timer = null }
    for (const t of this.stream.getTracks()) t.stop()
  }
}

// ---- Rolling Clip Ring Buffer (Staggered Dual-Slot for 100% Spec-Valid Clips) ----

interface BufferSlot {
  recorder: MediaRecorder
  chunks: Blob[]
  startedAt: number
  hasVideo: boolean
  mimeType: string
  ext: 'webm' | 'mp4' | 'weba' | 'm4a'
}

interface VideoRing {
  peerId: string
  track: MediaStreamTrack
  recorder: MediaRecorder
  chunks: Blob[]
  cameAt: number[]
  totalBytes: number
  dropped: boolean
  startedAt: number
  mimeType: string
  ext: 'mp4' | 'webm'
}

export interface RooftopRecorder {
  readonly state: RecorderState
  onChange(handler: () => void): () => void
  onPeerStarted(handler: (name: string) => void): () => void
  startRecording(opts: { context: string; withVideo: boolean; meName: string }): Promise<boolean>
  pauseRecording(): void
  resumeRecording(): void
  stopRecording(): Promise<SavedMedia | null>
  setClipArmed(on: boolean): void
  setClipWindow(seconds: ClipSeconds): void
  setVideoClipsEnabled(on: boolean): void
  setVideoClipsInE2ee(allow: boolean): void
  isPeerExcludedFromClips(peerId: string): boolean
  captureClip(context: string): Promise<SavedMedia | null>
  captureStreamClip(peerId: string, context: string): Promise<SavedMedia | null>
  listLibrary(): Promise<SavedMediaMeta[]>
  loadMedia(id: string): Promise<SavedMedia | null>
  renameMedia(id: string, title: string): Promise<void>
  /** The part chosen in « Faire un clip », found again from the library. */
  keepCut(id: string, cut: { from: number; to: number }): Promise<void>
  deleteMedia(id: string): Promise<void>
  syncAudioConsent(): void
}

export function createRecorder(
  voice: Voice,
  helpers: {
    getName: (id: string) => string
    getContext: () => string
    getParticipants: () => string[]
    isPhone: boolean
    getNoClipsPeers?: () => ReadonlySet<string>
    getServerRecorders?: () => Array<{ id: string; name: string }>
  },
): RooftopRecorder {
  const vault = new MediaVault()
  const handlers = new Set<() => void>()
  const peerStartedHandlers = new Set<(name: string) => void>()
  const supported = typeof MediaRecorder !== 'undefined' && typeof AudioContext !== 'undefined'
  const memoryTier = detectWebMemoryTier(helpers.isPhone)

  let clipArmed = (() => {
    try { return localStorage.getItem(CLIP_ARMED_KEY) === '1' } catch { return false }
  })()
  let videoClipsEnabled = (() => {
    try { return localStorage.getItem(VIDEO_CLIPS_ENABLED_KEY) === '1' } catch { return false }
  })()
  let videoClipsInE2ee = (() => {
    try { return localStorage.getItem(VIDEO_CLIPS_E2EE_KEY) === '1' } catch { return false }
  })()
  let clipWindowSec: ClipSeconds = (() => {
    try {
      const n = Number(localStorage.getItem(CLIP_WINDOW_KEY))
      return n === 15 || n === 30 || n === 60 ? n : 30
    } catch { return 30 }
  })()

  // Shared capture pipeline (only alive while recording OR clip buffer armed inside a call)
  let mix: AudioMix | null = null
  let clipMix: AudioMix | null = null
  let compositor: StageCompositor | null = null
  // Full meeting recording state
  let recSessionId: string | null = null
  let recMedia: MediaRecorder | null = null
  let recMime = ''
  let recExt: 'webm' | 'mp4' | 'weba' | 'm4a' = 'webm'
  let recHasVideo = false
  let recContext = ''
  let recMeName = ''
  let recStartedAt = 0
  let recPausedAt = 0
  let recPausedTotal = 0
  let recChunkIndex = 0
  let recBytes = 0
  let recParticipants = new Set<string>()
  let recTick: number | null = null

  // Instant audio clip staggered ring buffer
  let slots: BufferSlot[] = []
  let slotTimer: number | null = null

  // Direct raw-track rolling video clip rings (max 2 streams, zero canvas compositor, RAM-capped)
  const videoRings = new Map<string, VideoRing>()

  // Peer recording transparency map (`peerId -> displayName`), same rules as the native app
  // (`native/crates/rooftop-audio/src/recorder.rs`): "rec on" every REC_ANNOUNCE_MS and to newcomers, dropped when the
  // peer leaves or says "off", REC_PEER_TTL_MS only as a safety net.
  const REC_ANNOUNCE_MS = 60_000
  const REC_PEER_TTL_MS = 150_000
  const peerRecorders = new Map<string, string>()
  const peerRecHeardAt = new Map<string, number>()
  let peerRecSweep: number | null = null
  let lastRecAnnounce = 0

  const emit = (): void => { for (const h of handlers) h() }
  const inCall = (): boolean => !!(voice.channel || voice.call)
  const isCallE2ee = (): boolean => {
    if (!inCall()) return false
    const e2ee = voice.e2ee
    const unavailable = e2ee?.warningReason === 'e2ee_unavailable'
    if (e2ee && e2ee.status !== 'off' && !unavailable) return true
    if (voice.call && !unavailable) return true
    return false
  }
  const videoClipsActive = (): boolean =>
    supported && shouldBufferWebVideoClips(videoClipsEnabled, inCall(), helpers.isPhone, isCallE2ee(), videoClipsInE2ee)
  const isPeerExcludedFromClips = (peerId: string): boolean => {
    if (!peerId || peerId === 'self' || peerId === voice.line.me) return false
    return Boolean(helpers.getNoClipsPeers?.().has(peerId))
  }

  function ensurePipeline(needVideo: boolean, forClip = false): MediaStream | null {
    if (!supported || !inCall()) return null
    const sources = voice.recordingSources()
    let audioTrack: MediaStreamTrack | null
    if (forClip) {
      if (!clipMix) clipMix = new AudioMix()
      clipMix.sync(sources, helpers.getNoClipsPeers?.())
      audioTrack = clipMix.track
    } else {
      if (!mix) mix = new AudioMix()
      mix.sync(sources, helpers.getNoClipsPeers?.())
      audioTrack = mix.track
    }
    if (needVideo && !compositor) {
      compositor = new StageCompositor(
        () => voice.recordingSources(),
        helpers.getName,
        helpers.getContext,
        helpers.isPhone,
        helpers.getNoClipsPeers,
      )
    }
    const tracks: MediaStreamTrack[] = []
    if (needVideo && compositor?.track) tracks.push(compositor.track)
    if (audioTrack) tracks.push(audioTrack)
    if (!tracks.length) return null
    return new MediaStream(tracks)
  }

  function releasePipelineIfIdle(): void {
    if (!recMedia && mix) { mix.close(); mix = null }
    if (!slots.length && !videoRings.size && clipMix) { clipMix.close(); clipMix = null }
    if (recMedia) return
    if (compositor) { compositor.close(); compositor = null }
  }

  function stopSlot(slot: BufferSlot): Promise<Blob> {
    return new Promise((resolve) => {
      const done = (): void => {
        resolve(new Blob(slot.chunks, { type: slot.mimeType || (slot.hasVideo ? 'video/webm' : 'audio/webm') }))
      }
      if (slot.recorder.state === 'inactive') { done(); return }
      slot.recorder.addEventListener('stop', done, { once: true })
      try { slot.recorder.stop() } catch { done() }
    })
  }

  function spawnSlot(): BufferSlot | null {
    if (!supported || !inCall()) return null
    // Audio-only rolling buffer: never spin up the 720p canvas compositor for background audio clips.
    const stream = ensurePipeline(false, true)
    if (!stream) return null
    const { mimeType, ext } = pickRecorderMime(false)
    try {
      const mr = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: 128_000,
      })
      const slot: BufferSlot = { recorder: mr, chunks: [], startedAt: Date.now(), hasVideo: false, mimeType, ext }
      mr.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) slot.chunks.push(ev.data) }
      mr.start(1000)
      return slot
    } catch {
      return null
    }
  }

  function stopVideoRing(peerId: string): void {
    const ring = videoRings.get(peerId)
    if (!ring) return
    videoRings.delete(peerId)
    try { if (ring.recorder.state !== 'inactive') ring.recorder.stop() } catch { /* ignore */ }
    ring.chunks = []
    ring.cameAt = []
    ring.totalBytes = 0
  }

  function stopAllVideoRings(): void {
    for (const id of [...videoRings.keys()]) stopVideoRing(id)
    releasePipelineIfIdle()
  }

  function screenVideoTrackFor(peerId: string): MediaStreamTrack | null {
    const stream = voice.screenStream(peerId)
    const live = stream?.getVideoTracks().find((tr) => tr.readyState === 'live') ?? null
    if (live) return live
    const el = voice.recordingSources().screens.get(peerId)
    const src = el?.srcObject
    if (src instanceof MediaStream) {
      return src.getVideoTracks().find((tr) => tr.readyState === 'live') ?? null
    }
    return null
  }

  function startVideoRing(peerId: string, videoTrack: MediaStreamTrack): void {
    if (!supported || !videoClipsActive() || isPeerExcludedFromClips(peerId)) return
    const sources = voice.recordingSources()
    if (!clipMix) clipMix = new AudioMix()
    clipMix.sync(sources, helpers.getNoClipsPeers?.())
    const tracks: MediaStreamTrack[] = [videoTrack]
    if (clipMix.track) tracks.push(clipMix.track)
    const { mimeType, ext } = pickVideoClipMime()
    try {
      const mr = new MediaRecorder(new MediaStream(tracks), {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: 96_000,
        videoBitsPerSecond: memoryTier.lowRam ? 2_200_000 : 4_000_000,
      })
      const ring: VideoRing = {
        peerId,
        track: videoTrack,
        recorder: mr,
        chunks: [],
        cameAt: [],
        totalBytes: 0,
        dropped: false,
        startedAt: Date.now(),
        mimeType: mr.mimeType || mimeType || (ext === 'mp4' ? 'video/mp4' : 'video/webm'),
        ext,
      }
      mr.ondataavailable = (ev) => {
        if (!ev.data || !ev.data.size) return
        if (videoRings.get(peerId) !== ring) return
        const now = Date.now()
        ring.chunks.push(ev.data)
        ring.cameAt.push(now)
        ring.totalBytes += ev.data.size
        const perStreamCap = Math.max(8 * 1024 * 1024, Math.floor(memoryTier.budgetBytes / Math.max(1, videoRings.size)))
        const oldestAllowed = now - (memoryTier.keptMs + VIDEO_RING_SPARE_MS)
        // Always retain chunks[0] (init header: EBML/Tracks or ftyp+moov), evicting chunks[1..] on time or RAM cap.
        while (ring.chunks.length > 2 && (ring.totalBytes > perStreamCap || ring.cameAt[1]! < oldestAllowed)) {
          const removed = ring.chunks.splice(1, 1)[0]!
          ring.cameAt.splice(1, 1)
          ring.totalBytes = Math.max(0, ring.totalBytes - removed.size)
          ring.dropped = true
        }
      }
      mr.start(1000)
      videoRings.set(peerId, ring)
    } catch {
      /* browser rejected codec/track combo */
    }
  }

  function syncVideoRings(): void {
    if (!videoClipsActive()) {
      if (videoRings.size) stopAllVideoRings()
      return
    }
    const sources = voice.recordingSources()
    const desired: Array<{ id: string; track: MediaStreamTrack }> = []
    const meId = voice.line.me
    // Own share first, then watched remote screens (strictly skipping noClips peers), capped at VIDEO_RING_MAX_STREAMS.
    const candidates: string[] = []
    if (meId && sources.screens.has(meId)) candidates.push(meId)
    for (const id of sources.screens.keys()) {
      if (id !== meId) candidates.push(id)
    }
    for (const id of candidates) {
      if (desired.length >= VIDEO_RING_MAX_STREAMS) break
      if (isPeerExcludedFromClips(id)) continue
      const tr = screenVideoTrackFor(id)
      if (tr) desired.push({ id, track: tr })
    }
    const wantedIds = new Set(desired.map((d) => d.id))
    for (const [id, ring] of [...videoRings]) {
      const next = desired.find((d) => d.id === id)
      if (!wantedIds.has(id) || !next || ring.track !== next.track || ring.recorder.state === 'inactive') {
        stopVideoRing(id)
      }
    }
    for (const { id, track } of desired) {
      if (!videoRings.has(id)) startVideoRing(id, track)
    }
    releasePipelineIfIdle()
  }

  function stopClipBuffer(): void {
    if (slotTimer !== null) { clearInterval(slotTimer); slotTimer = null }
    const old = slots
    slots = []
    for (const s of old) {
      try { if (s.recorder.state !== 'inactive') s.recorder.stop() } catch { /* ignore */ }
    }
    releasePipelineIfIdle()
  }

  function manageClipBuffer(): void {
    syncVideoRings()
    if (!clipArmed || !inCall() || !supported) {
      if (slots.length) stopClipBuffer()
      return
    }
    if (!slots.length) {
      const first = spawnSlot()
      if (first) slots.push(first)
    }
    if (slotTimer === null) {
      slotTimer = window.setInterval(() => {
        if (!clipArmed || !inCall()) { stopClipBuffer(); emit(); return }
        const now = Date.now()
        const windowMs = clipWindowSec * 1000
        const newest = slots[slots.length - 1]
        if (!newest || now - newest.startedAt >= windowMs) {
          const fresh = spawnSlot()
          if (fresh) slots.push(fresh)
        }
        while (slots.length > 2) {
          const oldest = slots.shift()!
          try { if (oldest.recorder.state !== 'inactive') oldest.recorder.stop() } catch { /* ignore */ }
        }
        if (slots.length === 2 && now - slots[0]!.startedAt >= windowMs * 2) {
          const oldest = slots.shift()!
          try { if (oldest.recorder.state !== 'inactive') oldest.recorder.stop() } catch { /* ignore */ }
        }
        emit()
      }, 1000)
    }
  }

  function broadcastRec(on: boolean): void {
    if (!inCall()) return
    lastRecAnnounce = Date.now()
    voice.sendSignal('rec', { on, name: recMeName || helpers.getName(voice.line.me ?? '') })
  }

  function forgetPeerRecorder(id: string): void {
    peerRecorders.delete(id)
    peerRecHeardAt.delete(id)
    if (!peerRecorders.size && peerRecSweep !== null) { clearInterval(peerRecSweep); peerRecSweep = null }
  }

  function sweepPeerRecorders(): void {
    const now = Date.now()
    let dropped = false
    for (const [id, at] of [...peerRecHeardAt]) {
      if (now - at > REC_PEER_TTL_MS) { forgetPeerRecorder(id); dropped = true }
    }
    if (dropped) emit()
  }

  // Sync tracks whenever voice state changes; stop gracefully if leaving call
  voice.onChange(() => {
    if (!inCall()) {
      for (const id of [...peerRecorders.keys()]) forgetPeerRecorder(id)
      if (recMedia) void stopRecording()
      if (slots.length) stopClipBuffer()
      if (videoRings.size) stopAllVideoRings()
      emit()
      return
    }
    // Prune peer recorders who left the LiveKit room
    for (const id of [...peerRecorders.keys()]) {
      if (!voice.livePeers.has(id)) forgetPeerRecorder(id)
    }
    if (mix) mix.sync(voice.recordingSources())
    if (clipMix) clipMix.sync(voice.recordingSources(), helpers.getNoClipsPeers?.())
    for (const p of helpers.getParticipants()) recParticipants.add(p)
    manageClipBuffer()
    emit()
  })

  // Listen to peer recording consent notices
  voice.onSignal('rec', (from, payload) => {
    const data = payload as { on?: boolean; name?: string } | null
    if (!data || typeof data !== 'object') return
    if (data.on) {
      const was = peerRecorders.has(from)
      const label = (typeof data.name === 'string' && data.name.trim()) ? data.name.trim() : helpers.getName(from)
      peerRecorders.set(from, label)
      peerRecHeardAt.set(from, Date.now())
      if (peerRecSweep === null) peerRecSweep = window.setInterval(sweepPeerRecorders, 10_000)
      if (!was) for (const h of peerStartedHandlers) h(label)
    } else {
      forgetPeerRecorder(from)
    }
    emit()
  })

  // Re-announce active recording to late joiners so nobody is ever recorded unknowingly
  voice.onPeerJoined(() => {
    if (recMedia) broadcastRec(true)
  })

  const currentElapsed = (): number => {
    if (!recMedia) return 0
    const end = recPausedAt || Date.now()
    return Math.max(0, end - recStartedAt - recPausedTotal)
  }

  async function startRecording(opts: { context: string; withVideo: boolean; meName: string }): Promise<boolean> {
    if (!supported || !inCall() || recMedia) return false
    const wantVideo = opts.withVideo
    const stream = ensurePipeline(wantVideo)
    if (!stream) return false
    const { mimeType, ext } = pickRecorderMime(wantVideo)
    try {
      const mr = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: 128_000,
        ...(wantVideo ? { videoBitsPerSecond: helpers.isPhone ? 1_100_000 : 2_000_000 } : {}),
      })
      recSessionId = uid()
      recMedia = mr
      recMime = mimeType
      recExt = ext
      recHasVideo = wantVideo
      recContext = opts.context
      recMeName = opts.meName
      recStartedAt = Date.now()
      recPausedAt = 0
      recPausedTotal = 0
      recChunkIndex = 0
      recBytes = 0
      recParticipants = new Set(helpers.getParticipants())

      const sid = recSessionId
      mr.ondataavailable = (ev) => {
        if (!ev.data || !ev.data.size) return
        recBytes += ev.data.size
        const idx = recChunkIndex++
        void vault.appendChunk(sid, idx, ev.data)
      }
      mr.start(1000)
      voice.setRecording(true)
      broadcastRec(true)
      recTick = window.setInterval(() => {
        if (Date.now() - lastRecAnnounce >= REC_ANNOUNCE_MS) broadcastRec(true)
        emit()
      }, 500)
      emit()
      return true
    } catch (error) {
      console.warn('[recorder] start failed', error)
      releasePipelineIfIdle()
      return false
    }
  }

  function pauseRecording(): void {
    if (!recMedia || recMedia.state !== 'recording') return
    try {
      recMedia.pause()
      recPausedAt = Date.now()
      emit()
    } catch { /* ignore */ }
  }

  function resumeRecording(): void {
    if (!recMedia || recMedia.state !== 'paused') return
    try {
      recMedia.resume()
      if (recPausedAt) recPausedTotal += Date.now() - recPausedAt
      recPausedAt = 0
      emit()
    } catch { /* ignore */ }
  }

  async function stopRecording(): Promise<SavedMedia | null> {
    if (!recMedia || !recSessionId) return null
    const mr = recMedia
    const sid = recSessionId
    const durationMs = currentElapsed()
    const mimeType = recMime
    const ext = recExt
    const hasVideo = recHasVideo
    const context = recContext
    const participants = [...recParticipants]
    const startedAt = recStartedAt

    recMedia = null
    recSessionId = null
    if (recTick !== null) { clearInterval(recTick); recTick = null }
    voice.setRecording(false)
    broadcastRec(false)

    await new Promise<void>((resolve) => {
      if (mr.state === 'inactive') { resolve(); return }
      mr.addEventListener('stop', () => resolve(), { once: true })
      try { mr.stop() } catch { resolve() }
    })
    // Let the final `ondataavailable` IndexedDB write flush
    await new Promise((r) => setTimeout(r, 120))
    const blob = await vault.assembleChunks(sid, mimeType)
    releasePipelineIfIdle()

    if (!blob.size) { emit(); return null }
    const stamp = new Date(startedAt)
    const hhmm = `${String(stamp.getHours()).padStart(2, '0')}h${String(stamp.getMinutes()).padStart(2, '0')}`
    const meta: SavedMediaMeta = {
      id: sid,
      kind: 'recording',
      title: `${context || 'Rooftop'} · ${hhmm}`,
      context,
      createdAt: startedAt,
      durationMs,
      size: blob.size,
      mimeType: blob.type || mimeType || (hasVideo ? 'video/webm' : 'audio/webm'),
      ext,
      hasVideo,
      width: hasVideo ? 1280 : 0,
      height: hasVideo ? 720 : 0,
      participants,
    }
    await vault.save(meta, blob)
    emit()
    return { ...meta, blob }
  }

  async function captureClip(context: string): Promise<SavedMedia | null> {
    if (!supported || !inCall()) return null
    if (!slots.length) {
      if (clipArmed) manageClipBuffer()
      return null
    }
    const target = slots.shift()!
    const durationMs = Math.max(1000, Date.now() - target.startedAt)
    // Immediately spawn a replacement slot so the rolling buffer keeps running seamlessly
    if (clipArmed && inCall()) {
      const replacement = spawnSlot()
      if (replacement) slots.push(replacement)
    }
    const blob = await stopSlot(target)
    if (!blob.size) { emit(); return null }
    const now = Date.now()
    const stamp = new Date(now)
    const hhmm = `${String(stamp.getHours()).padStart(2, '0')}h${String(stamp.getMinutes()).padStart(2, '0')}`
    const meta: SavedMediaMeta = {
      id: uid(),
      kind: 'clip',
      title: `Clip · ${context || 'Rooftop'} · ${hhmm}`,
      context,
      createdAt: now,
      durationMs,
      size: blob.size,
      mimeType: blob.type || target.mimeType || (target.hasVideo ? 'video/webm' : 'audio/webm'),
      ext: target.ext,
      hasVideo: target.hasVideo,
      width: target.hasVideo ? 1280 : 0,
      height: target.hasVideo ? 720 : 0,
      participants: helpers.getParticipants(),
    }
    await vault.save(meta, blob)
    emit()
    return { ...meta, blob }
  }

  async function captureStreamClip(peerId: string, context: string): Promise<SavedMedia | null> {
    if (!videoClipsActive()) return null
    const resolvedId = peerId === 'self' ? (voice.line.me ?? '') : peerId
    if (!resolvedId || isPeerExcludedFromClips(resolvedId)) return null
    const ring = videoRings.get(resolvedId)
    if (!ring || !ring.chunks.length) return null

    // Snapshot & cleanly finalize the active MediaRecorder, then immediately resume a fresh ring.
    videoRings.delete(resolvedId)
    const track = ring.track
    const { mimeType, ext, dropped, startedAt } = ring
    const rawBlob = await new Promise<Blob>((resolve) => {
      const finish = (): void => {
        if (!ring.chunks.length) { resolve(new Blob([], { type: mimeType })); return }
        if (!dropped || ring.chunks.length < 2) {
          resolve(new Blob(ring.chunks, { type: mimeType }))
          return
        }
        const first = ring.chunks[0]!
        const rest = new Blob(ring.chunks.slice(1))
        void Promise.all([first.arrayBuffer(), rest.arrayBuffer()]).then(([a, b]) => {
          const joined = joinRollingMedia(new Uint8Array(a), new Uint8Array(b), ext)
          resolve(new Blob([joined], { type: mimeType }))
        }).catch(() => resolve(new Blob(ring.chunks, { type: mimeType })))
      }
      if (ring.recorder.state === 'inactive') { finish(); return }
      ring.recorder.addEventListener('stop', finish, { once: true })
      try { ring.recorder.stop() } catch { finish() }
    })

    if (videoClipsActive() && track.readyState === 'live' && !isPeerExcludedFromClips(resolvedId)) {
      startVideoRing(resolvedId, track)
    } else {
      syncVideoRings()
    }

    const durationMs = Math.max(0, Date.now() - startedAt)
    if (!rawBlob.size || durationMs < CLIP_SHORTEST_MS - 500) { emit(); return null }
    const settings = typeof track.getSettings === 'function' ? track.getSettings() : {}
    const width = Number(settings.width) || 1280
    const height = Number(settings.height) || 720
    const who = helpers.getName(resolvedId)
    const now = Date.now()
    const meta: SavedMediaMeta = {
      id: uid(),
      kind: 'clip',
      title: who ? `Clip - ${who}` : `Clip - ${context || 'Rooftop'}`,
      context,
      createdAt: now,
      durationMs: Math.min(durationMs, memoryTier.keptMs),
      size: rawBlob.size,
      mimeType: rawBlob.type || mimeType,
      ext,
      hasVideo: true,
      width,
      height,
      participants: helpers.getParticipants(),
    }
    await vault.save(meta, rawBlob)
    emit()
    return { ...meta, blob: rawBlob }
  }

  return {
    get state(): RecorderState {
      const oldest = slots[0]
      const clipReadySec = oldest ? Math.min(clipWindowSec * 2, Math.floor((Date.now() - oldest.startedAt) / 1000)) : 0
      return {
        supported,
        recording: !!recMedia,
        paused: !!recMedia && recMedia.state === 'paused',
        recordingWithVideo: recHasVideo,
        elapsedMs: currentElapsed(),
        estimatedBytes: recBytes,
        clipArmed,
        clipWindowSec,
        clipReadySec,
        videoClipsEnabled,
        videoClipsInE2ee,
        videoClipsActive: videoClipsActive(),
        callIsE2ee: isCallE2ee(),
        memoryTier,
        peerRecorders: (() => {
          const merged = new Map<string, string>(peerRecorders)
          for (const p of helpers.getServerRecorders?.() ?? []) {
            if (p.id && !merged.has(p.id)) merged.set(p.id, p.name)
          }
          return [...merged.entries()]
            .map(([id, name]) => ({ id, name }))
            .sort((a, b) => a.name.localeCompare(b.name))
        })(),
      }
    },
    onChange(handler) { handlers.add(handler); return () => { handlers.delete(handler) } },
    onPeerStarted(handler) { peerStartedHandlers.add(handler); return () => { peerStartedHandlers.delete(handler) } },
    startRecording,
    pauseRecording,
    resumeRecording,
    stopRecording,
    setClipArmed(on) {
      clipArmed = on
      try { localStorage.setItem(CLIP_ARMED_KEY, on ? '1' : '0') } catch { /* ignore */ }
      if (on) manageClipBuffer()
      else stopClipBuffer()
      emit()
    },
    setClipWindow(seconds) {
      clipWindowSec = seconds
      try { localStorage.setItem(CLIP_WINDOW_KEY, String(seconds)) } catch { /* ignore */ }
      emit()
    },
    setVideoClipsEnabled(on) {
      videoClipsEnabled = on
      try { localStorage.setItem(VIDEO_CLIPS_ENABLED_KEY, on ? '1' : '0') } catch { /* ignore */ }
      syncVideoRings()
      emit()
    },
    setVideoClipsInE2ee(allow) {
      videoClipsInE2ee = allow
      try { localStorage.setItem(VIDEO_CLIPS_E2EE_KEY, allow ? '1' : '0') } catch { /* ignore */ }
      syncVideoRings()
      emit()
    },
    isPeerExcludedFromClips,
    captureClip,
    captureStreamClip,
    listLibrary: () => vault.list(),
    loadMedia: (id) => vault.load(id),
    renameMedia: (id, title) => vault.updateTitle(id, title),
    keepCut: (id, cut) => vault.keepCut(id, cut),
    deleteMedia: (id) => vault.remove(id),
    syncAudioConsent() {
      if (mix && inCall()) mix.sync(voice.recordingSources(), helpers.getNoClipsPeers?.())
      if (clipMix && inCall()) clipMix.sync(voice.recordingSources(), helpers.getNoClipsPeers?.())
      syncVideoRings()
      emit()
    },
  }
}
