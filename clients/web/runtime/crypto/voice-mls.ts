/**
 * SOTA 2027 Post-Quantum Voice/Video/Screen E2EE controller for Web, iOS, and Android.
 *
 * Runs the exact same Rust `rooftop-crypto` OpenMLS (`MLS_128_MLKEM768X25519_AES256GCM_SHA384_Ed25519`)
 * engine compiled to WebAssembly (`wasm32-unknown-unknown`), wired directly to LiveKit's per-participant
 * SFrame WebRTC Encoded Transform (`BaseKeyProvider`, HKDF-SHA256, 16-slot key ring).
 */

import {
  EMPTY_VOICE_E2EE_STATE,
  VOICE_MLS_SUITE,
  VOICE_SFRAME_KEY_RING_SIZE,
  VOICE_SFRAME_RATCHET_SALT,
  type MlsClientOp,
  type MlsServerOp,
  type VoiceE2eeState,
} from '../../../../shared/mls'
import initWasm, { WasmVoiceCall } from './wasm/rooftop_crypto'
import { ServerWord } from './server-word'
import { wrapRawHkdfKey } from './sframe-key-wire'

export interface SenderMediaKeySnapshot {
  identity: string
  key_b64: string
}

export interface VoiceEpochSnapshot {
  epoch: number
  key_index: number
  suite: string
  privacy_code: string
  members: string[]
  sender_keys: SenderMediaKeySnapshot[]
}

let wasmReady: Promise<void> | null = null
let wasmLoaded = false

/** The WASM file is not there: this page is older than the last release, only a reload finds it again. */
export class VoiceCryptoMissingError extends Error {}

/** The WASM of this very build. A file gone after a release answers 404, or the app's own page. */
async function fetchVoiceCryptoWasm(url: URL): Promise<Response> {
  const res = await fetch(url)
  if (res.status === 404 || res.status === 410 || (res.ok && /\btext\/html\b/i.test(res.headers.get('content-type') ?? ''))) {
    throw new VoiceCryptoMissingError(`crypto wasm missing (${res.status})`)
  }
  if (!res.ok) throw new Error(`crypto wasm not served (${res.status})`)
  return res
}

/** Lazy-initialize the shared Rust OpenMLS X-Wing WebAssembly module once per runtime. */
export function ensureVoiceCryptoWasm(): Promise<void> {
  if (!wasmReady) {
    wasmReady = (async () => {
      // In browser/Vite builds pass the asset URL; in Bun unit tests load directly from disk.
      const g = globalThis as { window?: unknown; Bun?: unknown }
      if (typeof g.window === 'undefined' && typeof g.Bun !== 'undefined') {
        const fsMod = 'node:fs'
        const urlMod = 'node:url'
        const { readFileSync } = (await import(/* @vite-ignore */ fsMod)) as typeof import('node:fs')
        const { fileURLToPath } = (await import(/* @vite-ignore */ urlMod)) as typeof import('node:url')
        const wasmPath = fileURLToPath(new URL('./wasm/rooftop_crypto_bg.wasm', import.meta.url))
        await initWasm({ module_or_path: readFileSync(wasmPath) })
      } else {
        await initWasm({ module_or_path: await fetchVoiceCryptoWasm(new URL('./wasm/rooftop_crypto_bg.wasm', import.meta.url)) })
      }
      wasmLoaded = true
    })().catch((err) => {
      wasmReady = null
      throw err
    })
  }
  return wasmReady
}

/** For a call: a passing network failure is tried once more, a missing file is not. */
async function loadVoiceCryptoForCall(): Promise<void> {
  try { await ensureVoiceCryptoWasm() } catch (err) {
    if (err instanceof VoiceCryptoMissingError) throw err
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    await ensureVoiceCryptoWasm()
  }
}

export function decodeBase64Bytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}

/** What kept a voice or a picture from being read: its key, or something else. */
export type KeyTrouble = 'missing' | 'invalid' | 'other'

export interface VoiceMlsCallbacks {
  send(op: MlsClientOp): boolean | void
  onEpochKeys(snapshot: VoiceEpochSnapshot): void | Promise<void>
  onStateChange(state: VoiceE2eeState): void
  onError?(reason: string, err?: unknown): void
  /** Everyone could be read, and someone no longer can: keys may have changed on a line that died unseen. */
  onUnreadable?(): void
  /** What the call should never have had to repair, or could not, in words for an error report. */
  onReport?(words: string): void
}

/** The media worker reports what it cannot read about once a second: silent this long, it reads again. */
const READ_AGAIN_MS = 5000
/** As long as the call logic waits before it takes its keys again. The worker stops saying it after about 5 s. */
const ODD_LASTS_MS = 4000

/** What the call logic repairs by itself and yet should never have to: worth a report. */
const REPORTED_NOTES: ReadonlySet<string> = new Set(['mls_unreadable', 'mls_back_unanswered', 'mls_commit_refused', 'mls_op_error_exhausted', 'mls_scope_mismatch'])

/** What the shared call logic is told, and what it answers: `CallEvent` and `CallAct` in rooftop-crypto/src/voice_call.rs. */
type CallEvent =
  | { on: 'start' | 'tick' | 'back' | 'again' | 'resync' | 'send_failed' | 'no_answer' }
  | { on: 'server'; op: MlsServerOp }
  | { on: 'installed'; seq: number; ok: boolean }
  | { on: 'peers'; ids: string[] }
  | { on: 'heard'; id: string; ok: boolean }

type CallAct =
  | { act: 'send'; op: MlsClientOp }
  | { act: 'keys'; seq: number; snapshot: VoiceEpochSnapshot }
  | { act: 'encrypt'; on: boolean }
  | { act: 'status'; status: CallStatus }
  | { act: 'note'; reason: string; detail: string }

interface CallStatus {
  state: Omit<VoiceE2eeState, 'warningReason'> & { warningReason: VoiceE2eeState['warningReason'] | null }
  ready: boolean
  clear: boolean
  seen: boolean
  degraded: boolean
}

/**
 * The encryption of one call, on the web. What to answer the server is decided in Rust, by the one logic every app
 * runs; here is what only a page can do: load it, send, put the keys in place, wait.
 */
export class VoiceMlsController {
  private readonly callbacks: VoiceMlsCallbacks
  private call: WasmVoiceCall | null = null
  private closed = false
  private started = false
  /** The Rust part did not load. A word from the server, or `resync`, tries again. */
  private failed = false
  private loading = false
  private status: CallStatus | null = null
  private state: VoiceE2eeState = { ...EMPTY_VOICE_E2EE_STATE }
  private snapshot: VoiceEpochSnapshot | null = null
  private installed: VoiceEpochSnapshot | null = null
  private installError: unknown
  private livePeers: string[] | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly events: CallEvent[] = []
  private feeding = false
  private lastError = 'none'
  private epochWaiters: Array<(ready: boolean) => void> = []
  private readonly unread = new Map<string, { trouble: KeyTrouble; over: ReturnType<typeof setTimeout> }>()
  private word = new ServerWord(performance.now())
  /** Since when each person's media fails for a reason that is not its keys, and when it last did. */
  private readonly odd = new Map<string, { since: number; last: number }>()
  private oddTold = false

  constructor(private readonly identity: string, private readonly scope: string, callbacks: VoiceMlsCallbacks) {
    this.callbacks = { ...callbacks, onError: (reason, err) => { this.lastError = reason; callbacks.onError?.(reason, err) } }
  }

  get currentState(): VoiceE2eeState {
    return this.state
  }

  get currentSnapshot(): VoiceEpochSnapshot | null {
    return this.snapshot
  }

  /** Where the handshake stands, for an error report: coarse sizes, never an id nor a key. */
  get handshakeReport(): string {
    return `last=${this.lastError} wasm=${wasmLoaded ? 'yes' : 'no'} ${this.call?.report() ?? 'not opened'}`
  }

  /** Whether the signaling server has answered at least one voice MLS frame in this session. */
  get seenMlsServer(): boolean {
    return this.status?.seen ?? false
  }

  /** Wait until the first MLS epoch snapshot is installed, or return false on timeout/failure/disposal. */
  waitForInitialEpoch(timeoutMs = 1500): Promise<boolean> {
    if (this.snapshot) return Promise.resolve(true)
    if (this.closed || this.failed || this.status?.clear) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer)
        this.epochWaiters = this.epochWaiters.filter((fn) => fn !== done)
        resolve(ok)
      }
      const timer = setTimeout(() => done(false), timeoutMs)
      this.epochWaiters.push(done)
    })
  }

  /** Load the encryption and ask to be let into the group. */
  async start(): Promise<void> {
    if (this.closed || this.started) return
    this.started = true
    this.show({ ...this.state, status: 'negotiating', suite: VOICE_MLS_SUITE })
    await this.open(loadVoiceCryptoForCall)
  }

  private async open(load: () => Promise<void>): Promise<void> {
    if (this.closed || this.call || this.loading) return
    this.loading = true
    try {
      await load()
      if (this.closed) return
      this.call = new WasmVoiceCall(this.identity, this.scope, false)
      this.word = new ServerWord(performance.now())
      this.failed = false
    } catch (err) {
      this.failed = true
      this.callbacks.onError?.('wasm_init_failed', err)
      if (!this.closed) {
        this.answerWaiters(false)
        this.show({ ...EMPTY_VOICE_E2EE_STATE })
      }
      return
    } finally {
      this.loading = false
    }
    this.feed({ on: 'start' })
    if (this.livePeers) this.feed({ on: 'peers', ids: this.livePeers })
  }

  /** Start over, whatever we hold. */
  resync(): void {
    if (!this.started) return
    if (this.failed) void this.open(ensureVoiceCryptoWasm)
    else this.feed({ on: 'resync' })
  }

  /** The connection to the server is back, our seat said again: whatever we asked before it dropped may be lost. */
  signallingBack(): void {
    if (this.failed) this.resync()
    else this.feed({ on: 'back' })
  }

  /** The same call goes on under a new pass: asks again only if it holds no key, or if a request never left. */
  goOn(): void {
    if (this.failed) this.resync()
    else this.feed({ on: 'again' })
  }

  /** What the server says of this room's group. */
  handleServerOp(op: MlsServerOp): void {
    if (this.failed && (op.op === 'state' || op.op === 'welcome')) this.resync()
    else this.feed({ on: 'server', op })
  }

  /** Who the media server says is in the room: held against who is in the group. */
  setLivePeers(peerIds: Iterable<string>): void {
    this.livePeers = [...peerIds]
    this.feed({ on: 'peers', ids: this.livePeers })
  }

  /**
   * Something of theirs arrived that we cannot read. The media worker says it again about once a second while it lasts,
   * and never says that it is over. What no key explains is only reported: new keys would not repair it.
   */
  cannotRead(id: string, trouble: KeyTrouble): void {
    if (trouble === 'other') { this.failsOddly(id); return }
    const first = this.unread.size === 0
    const already = this.unread.get(id)
    if (already) clearTimeout(already.over)
    this.unread.set(id, { trouble, over: setTimeout(() => { this.unread.delete(id); this.feed({ on: 'heard', id, ok: true }) }, READ_AGAIN_MS) })
    if (!already) this.feed({ on: 'heard', id, ok: false })
    if (first) this.callbacks.onUnreadable?.()
  }

  /** Told once a call, when it lasts: a single bad packet is nothing. */
  private failsOddly(id: string): void {
    const now = performance.now()
    const before = this.odd.get(id)
    const since = before && now - before.last < READ_AGAIN_MS ? before.since : now
    this.odd.set(id, { since, last: now })
    if (this.oddTold || now - since < ODD_LASTS_MS) return
    this.oddTold = true
    this.callbacks.onReport?.(`${this.word.report('media_unreadable', this.call?.report() ?? 'not opened', now)} ${this.unreadWords()}`)
  }

  /** How many cannot be read, of how many others in the room, and why. */
  private unreadWords(): string {
    const others = this.livePeers?.filter((id) => id !== this.identity).length ?? 0
    const troubles = new Set([...this.unread.values()].map((one) => one.trouble))
    return `unread=${this.unread.size}/${others} trouble=${[...troubles].sort().join(',') || 'none'}`
  }

  dispose(): void {
    if (this.closed) return
    this.closed = true
    for (const { over } of this.unread.values()) clearTimeout(over)
    this.unread.clear()
    this.answerWaiters(false)
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    this.events.length = 0
    if (!this.feeding) this.free()
    this.snapshot = null
    this.show({ ...EMPTY_VOICE_E2EE_STATE })
  }

  private free(): void {
    try { this.call?.free() } catch { /* ignore */ }
    this.call = null
  }

  /** One at a time: what an answer sets off is told after everything it asked for is done. */
  private feed(event: CallEvent): void {
    if (this.closed || !this.call) return
    this.events.push(event)
    if (this.feeding) return
    this.feeding = true
    let next: number | null = null
    try {
      for (let e = this.events.shift(); e && !this.closed; e = this.events.shift()) {
        const now = performance.now()
        if (e.on === 'back') this.word.back(now)
        else if (e.on === 'server') this.word.heard(now, e.op)
        const standing = this.call.report()
        const step = JSON.parse(this.call.feed(now, JSON.stringify(e))) as { acts: CallAct[]; next: number | null }
        next = step.next
        for (const act of step.acts) if (!this.closed) this.obey(act, standing, now)
      }
    } finally {
      this.feeding = false
      if (this.closed) this.free()
    }
    if (this.closed) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = next === null ? null : setTimeout(() => { this.timer = null; this.feed({ on: 'tick' }) }, next)
  }

  private obey(act: CallAct, standing: string, now: number): void {
    switch (act.act) {
      case 'send':
        if (this.callbacks.send(act.op) === false) this.feed({ on: 'send_failed' })
        break
      case 'keys':
        this.install(act.seq, act.snapshot)
        break
      case 'status': {
        const { state, ready, clear, degraded } = act.status
        this.status = act.status
        this.snapshot = ready ? this.installed : null
        this.show({ ...state, warningReason: state.warningReason ?? undefined })
        if (ready) this.answerWaiters(true)
        else if (clear || degraded) this.answerWaiters(false)
        break
      }
      case 'note':
        this.callbacks.onError?.(act.reason, act.reason === 'sframe_key_install_failed' ? this.installError : act.detail || undefined)
        if (REPORTED_NOTES.has(act.reason)) this.callbacks.onReport?.(`${this.word.report(act.reason, standing, now)} ${this.unreadWords()}`)
        break
      case 'encrypt':
        // The page reads it from the state: `off` is a call in clear.
        break
    }
  }

  private install(seq: number, snapshot: VoiceEpochSnapshot): void {
    const done = (ok: boolean, err?: unknown): void => {
      // The same keys put in place again are not new ones.
      if (ok && this.installed?.epoch !== snapshot.epoch) this.word.newKeys(performance.now())
      if (ok) this.installed = snapshot
      else this.installError = err
      this.feed({ on: 'installed', seq, ok })
    }
    try {
      const waiting = this.callbacks.onEpochKeys(snapshot)
      if (waiting && typeof waiting.then === 'function') waiting.then(() => done(true), (err) => done(false, err))
      else done(true)
    } catch (err) {
      done(false, err)
    }
  }

  private answerWaiters(ready: boolean): void {
    for (const waiter of this.epochWaiters.splice(0)) waiter(ready)
  }

  private show(state: VoiceE2eeState): void {
    this.state = state
    this.callbacks.onStateChange(state)
  }
}

export interface SFrameKeyProviderOptions {
  /**
   * `'raw'` wraps HKDF key bytes in a plain structured-cloneable envelope decoded inside
   * `sframe-worker.ts`, avoiding Safari / iOS WKWebView `DataCloneError` when posting HKDF
   * `CryptoKey` instances to a Web Worker. Defaults to `'cryptokey'` for direct callers/tests.
   */
  wireFormat?: 'cryptokey' | 'raw'
}

/**
 * Creates a LiveKit `BaseKeyProvider` subclass wired to per-sender HKDF-SHA256 keys matching
 * `livekit` Rust `0.12.2` (`KeyDerivationAlgorithm::HKDF`, `shared_key = false`, `key_ring_size = 16`).
 */
export async function createLiveKitSFrameKeyProvider(
  kit: typeof import('livekit-client'),
  options?: SFrameKeyProviderOptions,
) {
  const useRawWire = options?.wireFormat === 'raw'

  const toWireMaterial = async (raw: Uint8Array): Promise<CryptoKey> => {
    if (useRawWire) {
      return wrapRawHkdfKey(raw) as unknown as CryptoKey
    }
    const buf = raw.slice().buffer
    return crypto.subtle.importKey('raw', buf, 'HKDF', false, ['deriveBits', 'deriveKey'])
  }

  class RooftopSFrameKeyProvider extends kit.BaseKeyProvider {
    private localSwitchTimer: ReturnType<typeof setTimeout> | null = null
    private hasInstalledLocal = false
    private applySeq = 0
    private disposed = false
    private lastMembers = new Set<string>()

    constructor() {
      super({
        sharedKey: false,
        ratchetSalt: VOICE_SFRAME_RATCHET_SALT,
        // Every key comes from the group, none is derived from the one before: what we cannot read is dropped at once,
        // as in the other apps.
        ratchetWindowSize: 0,
        failureTolerance: -1,
        keyringSize: VOICE_SFRAME_KEY_RING_SIZE,
      })
    }

    clearPendingSwitch(): void {
      if (this.localSwitchTimer) {
        clearTimeout(this.localSwitchTimer)
        this.localSwitchTimer = null
      }
    }

    dispose(): void {
      this.disposed = true
      this.applySeq += 1
      this.clearPendingSwitch()
    }

    async applyEpochKeys(snapshot: VoiceEpochSnapshot, localIdentity?: string, transitionDelayMs = 0): Promise<void> {
      if (this.disposed) return
      const mySeq = ++this.applySeq
      const keyIndex = snapshot.key_index % VOICE_SFRAME_KEY_RING_SIZE
      const imported = await Promise.all(
        snapshot.sender_keys.map(async (entry) => {
          const raw = decodeBase64Bytes(entry.key_b64)
          const material = await toWireMaterial(raw)
          return { identity: entry.identity, material }
        }),
      )

      // Strictly reject out-of-order async completions (or post-dispose completions) via a monotonic
      // sequence counter so slower earlier promises can NEVER overwrite newer keys, while still
      // permitting legitimate epoch-0 restarts after `state { reset: true }`.
      if (this.disposed || mySeq !== this.applySeq) return

      const nextMembers = new Set(snapshot.members)
      const removedMembers: string[] = []
      for (const prev of this.lastMembers) {
        if (!nextMembers.has(prev)) {
          removedMembers.push(prev)
        }
      }
      const memberRemoved = removedMembers.length > 0
      const delayLocal = Boolean(
        localIdentity
        && transitionDelayMs > 0
        && this.hasInstalledLocal
        && this.lastMembers.size > 1
        && !memberRemoved,
      )

      // 0. Cryptographically shred all 16 SFrame key-ring slots for every departed/evicted member so
      //    an evicted peer (or colluding SFU) can never replay/inject media under an old keyIndex (instant PCS).
      if (removedMembers.length > 0) {
        const shredBuf = new Uint8Array(32)
        crypto.getRandomValues(shredBuf)
        const shredKey = await toWireMaterial(shredBuf)
        if (this.disposed || mySeq !== this.applySeq) return
        for (const departedId of removedMembers) {
          for (let slot = 0; slot < VOICE_SFRAME_KEY_RING_SIZE; slot += 1) {
            this.onSetEncryptionKey(shredKey, departedId, slot)
          }
        }
      }

      // 1. Install all remote receiver keys immediately so we can decrypt incoming frames on the new epoch at t=0.
      let localEntry: { identity: string; material: CryptoKey } | null = null
      for (const item of imported) {
        if (localIdentity && item.identity === localIdentity) {
          localEntry = item
        } else {
          this.onSetEncryptionKey(item.material, item.identity, keyIndex)
        }
      }

      // 2. Activate our local sender key immediately on initial join, solo->pair join, or member eviction (instant PCS),
      //    or after a brief transition grace window on multi-peer additive joins so remote peers' TCP/WS commits
      //    install `keyIndex` before UDP media packets switch (eliminates transient MissingKey pops).
      this.clearPendingSwitch()
      if (localEntry) {
        this.hasInstalledLocal = true
        if (delayLocal) {
          const pending = localEntry
          this.localSwitchTimer = setTimeout(() => {
            this.localSwitchTimer = null
            if (this.disposed || mySeq !== this.applySeq) return
            try {
              this.onSetEncryptionKey(pending.material, pending.identity, keyIndex)
            } catch (err) {
              console.warn('[voice-e2ee] delayed local SFrame key install failed', err)
            }
          }, transitionDelayMs)
        } else {
          this.onSetEncryptionKey(localEntry.material, localEntry.identity, keyIndex)
        }
      }
      this.lastMembers = nextMembers
    }
  }
  return new RooftopSFrameKeyProvider()
}
