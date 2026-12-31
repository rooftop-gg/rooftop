import { codecImplTag, formatPerfDecHealth, formatPerfEncHealth, isHwCodecImpl, perfCodecTag } from './codecs'
import type { RemoteTrackPublication } from 'livekit-client'
import type { Call, Voice } from './types'

/**
 * Determine whether a 0-fps outbound screen-share stats interval indicates a genuine encoder/capture
 * freeze rather than normal browser duplicate-frame suppression on a static desktop/window.
 */
export function shouldReportScreenTxFreeze(
  framesEncoded: number,
  prevFramesEncoded: number,
  qualityLimitationReason: string | undefined,
  trackMuted: boolean,
  pubMuted: boolean,
): boolean {
  if (trackMuted || pubMuted) return false
  const dfrm = Math.max(0, framesEncoded - prevFramesEncoded)
  if (dfrm > 0) return false
  // Never encoded a single frame since capture started -> genuine encoder/capture freeze.
  if (framesEncoded === 0) return true
  // Mid-stream 0 fps while actively limited by CPU/bandwidth/other -> genuine stall.
  // Otherwise, browsers legitimately emit 0 new frames when a shared window/screen is static.
  return Boolean(qualityLimitationReason && qualityLimitationReason !== 'none')
}

const RX_BLACK_MIN_MEDIA_BYTES = 4_096

/**
 * Determine whether 0 newly decoded remote video frames indicates a genuine stuck/undecodable
 * stream rather than a static screen share where the sender emitted no new video frames.
 */
export function shouldReportScreenRxBlack(
  decoded: number,
  prevDecoded: number,
  framesReceived: number,
  prevFramesReceived: number,
  framesDropped: number,
  prevFramesDropped: number,
  bytesReceived: number,
  prevBytesReceived: number,
): boolean {
  const ddec = Math.max(0, decoded - prevDecoded)
  if (ddec > 0) return false
  if (decoded === 0) return true
  const drecv = Math.max(0, framesReceived - prevFramesReceived)
  const ddrop = Math.max(0, framesDropped - prevFramesDropped)
  const dbytes = Math.max(0, bytesReceived - prevBytesReceived)
  return drecv > 0 || ddrop > 0 || dbytes >= RX_BLACK_MIN_MEDIA_BYTES
}

const SCREEN_ASKS_MAX = 3
const SCREEN_ASK_AFTER_MS = 4_500

/**
 * A screen watched that never gave a picture is asked again, a few times, as the desktop app does. One that gave some is
 * for `shouldAskFrozenScreen`: still or paused, it has nothing new to give.
 */
export const shouldAskScreenAgain = (decoded: number, waitedMs: number, asked: number): boolean =>
  decoded === 0 && asked < SCREEN_ASKS_MAX && waitedMs >= SCREEN_ASK_AFTER_MS

/** Checks come every 5 s: about 10 s without a picture, then 20 s and 40 s once it was asked again. */
const FROZEN_ASK_AFTER_MS = [9_000, 19_000, 39_000]
/** A screen that plays this long after it was last asked again may be asked as many times. */
const SCREEN_ASKS_FORGOTTEN_MS = 300_000

/**
 * A screen that played, then gives no picture while its data still comes (`shouldReportScreenRxBlack`), is asked again
 * too, as the desktop app does. Not when its key is missing or wrong: asking again would not bring it.
 */
export const shouldAskFrozenScreen = (frozenMs: number, asked: number, keyTrouble: KeyTrouble | undefined): boolean =>
  asked < SCREEN_ASKS_MAX && keyTrouble !== 'missing' && keyTrouble !== 'invalid' && frozenMs >= FROZEN_ASK_AFTER_MS[asked]!

export interface ScreenAsk {
  /** Since when it waits for its first picture, or was last asked again; null: not counted now. */
  since: number | null
  asked: number
  /** It had played when it was asked again: what comes next counts its pictures from zero, and still is no first try. */
  played: boolean
}

/** Whether to ask again now, and remembers it. `frozenSince`: since when a screen that played gives nothing, null when it does. */
export function askScreenNow(ask: ScreenAsk, now: number, decoded: number, frozenSince: number | null, keyTrouble: KeyTrouble | undefined): boolean {
  ask.since ??= now
  const due = decoded > 0
    ? frozenSince !== null && shouldAskFrozenScreen(now - frozenSince, ask.asked, keyTrouble)
    : ask.played ? shouldAskFrozenScreen(now - ask.since, ask.asked, keyTrouble) : shouldAskScreenAgain(decoded, now - ask.since, ask.asked)
  if (!due) return false
  ask.asked += 1
  ask.since = now
  if (decoded > 0) ask.played = true
  return true
}

const VOICE_ASKS_MAX = 5
const VOICE_ASK_AFTER_MS = 6_000

/** Someone speaks in the room and nothing here plays their voice: asked again, each time after a longer wait. */
export const shouldAskVoiceAgain = (waitedMs: number, asked: number): boolean => asked < VOICE_ASKS_MAX && waitedMs >= VOICE_ASK_AFTER_MS * (asked + 1)

const PLAY_AGAIN_AFTER_MS = 5_000
const PLAY_AGAIN_AT_MOST_MS = 30_000

/** The browser took the voices and gives them no loudspeaker: handed to it again, less and less often, for as long as it lasts. */
export const shouldPlayAgain = (waitedMs: number, tried: number): boolean => waitedMs >= Math.min(PLAY_AGAIN_AFTER_MS * (tried + 1), PLAY_AGAIN_AT_MOST_MS)

/** Nobody watches: the media library switches every layer off until someone does. Nothing goes out, and nothing is frozen. */
export function sendingPaused(sender: Pick<RTCRtpSender, 'getParameters'>): boolean {
  const encodings = sender.getParameters().encodings ?? []
  return encodings.length > 0 && encodings.every((one) => one.active === false)
}

// What a report says beside its first words comes in a few steps only: the server tells two reports apart by their
// words (`appErrorDedupKey`), and an exact number would make each one new.
const countStep = (n: number): string => n <= 0 ? '0' : n < 100 ? '1_99' : '100+'
const bytesStep = (n: number): string => n <= 0 ? '0' : n < RX_BLACK_MIN_MEDIA_BYTES ? 'lt4k' : '4k+'
const networkStep = (bps: number | undefined): string => bps === undefined ? 'unknown' : bps < 100_000 ? 'lt100k' : bps < 1_000_000 ? 'lt1m' : '1m+'
const viewersStep = (n: number): string => n < 2 ? String(n) : n < 5 ? '2_4' : '5+'
const ageStep = (ms: number): string => ms < 60_000 ? 'lt1m' : ms < 600_000 ? '1_10m' : '10m+'

/** What a counter gained; taken again, a stream counts from zero. */
export const grownBy = (now: number, before: number): number => now < before ? now : now - before

export interface TxFreezeFacts {
  secs: number; limit: string | undefined; sentBefore: number; viewers: number
  layersActive: number; layers: number
  /** Pictures the capture gave since the last check; undefined where the browser does not say. */
  captured: number | undefined
  encoder: string | undefined; sharedForMs: number
  /** What the browser thinks the connection can take, in bits per second: almost nothing, and the freeze is the network's. */
  network: number | undefined
}

/** A frozen share, said without a name, an id or an exact count. */
export const txFreezeWords = (f: TxFreezeFacts): string =>
  `stream_tx_freeze: 0fps for ${f.secs}s, limit ${f.limit ?? 'none'}, ${countStep(f.sentBefore)} sent before, watched by ${viewersStep(f.viewers)}, `
  + `layers ${f.layersActive}/${f.layers}, captured ${f.captured === undefined ? 'unknown' : countStep(f.captured)}, encoder ${codecImplTag(f.encoder)}, shared ${ageStep(f.sharedForMs)}, network ${networkStep(f.network)}`

export type KeyTrouble = 'missing' | 'invalid' | 'other'

/** What the decryption says went wrong: only its words cross from its worker. */
export const keyTroubleOf = (message: string): KeyTrouble =>
  /missing key|key (?:is )?missing|key set not found/i.test(message) ? 'missing' : /decrypt(?:ion|ing)? .*fail|decryption failed|invalid ?key/i.test(message) ? 'invalid' : 'other'

export interface RxBlackFacts {
  secs: number; decodedBefore: number
  /** What arrived since the pictures stopped. */
  bytes: number; received: number; dropped: number
  codec: string | undefined; decoder: string | undefined
  e2ee: string; keyTrouble: KeyTrouble | undefined
  /** How many times it was asked again. */
  asked: number
}

/**
 * A black screen, said the same way. Data without a whole picture: the key, or pictures cut on their way. Pictures and
 * none decoded: the decoder. No data: the one who shares, or the media server.
 */
export const rxBlackWords = (f: RxBlackFacts): string =>
  `stream_rx_black: 0dec for ${f.secs}s, ${f.decodedBefore > 0 ? 'stopped' : 'never started'}, data ${bytesStep(f.bytes)}, frames ${countStep(f.received)}, dropped ${countStep(f.dropped)}, `
  + `codec ${perfCodecTag(f.codec)}, decoder ${codecImplTag(f.decoder)}, e2ee ${f.e2ee}, key trouble ${f.keyTrouble ?? 'none'}, asked again ${f.asked}`

/**
 * Only sample outbound audio TX silence when the call has a live, unmuted microphone track.
 * Prevents false `audio_tx_silent` cascades right after an OS `mic_track_ended` drop or OS mic mute.
 */
export function shouldCheckAudioTx(p: {
  on: boolean
  hasMic: boolean
  micAlive: boolean
  muted: boolean
  deafened: boolean
  micTaken: boolean
  hasSender: boolean
  pubMuted: boolean
  trackReadyState?: string
  trackMuted?: boolean
  alreadyReported: boolean
}): boolean {
  return (
    p.on &&
    p.hasMic &&
    p.micAlive &&
    !p.muted &&
    !p.deafened &&
    !p.micTaken &&
    p.hasSender &&
    !p.pubMuted &&
    p.trackReadyState === 'live' &&
    !p.trackMuted &&
    !p.alreadyReported
  )
}

/** How the call holds: a frozen screen, a black one, a voice that no longer goes out, and the pace of the pictures. */
export const openHealth = (call: Call) => {
  const { emitTelemetry, emitError } = call
  const perfLog: string[] = []

  const pushPerfLog = (line: string): void => {
    const entry = `[${new Date().toISOString().slice(11, 19)}] ${line}`
    perfLog.push(entry)
    if (perfLog.length > 60) perfLog.shift()
    console.info('[rooftop-perf]', line)
  }

  let perfTimer: ReturnType<typeof setInterval> | null = null
  let healthTimer: ReturnType<typeof setInterval> | null = null
  let prevWebTx: { at: number; frames: number; bytes: number; encTime: number } | null = null
  let prevWebRx: { at: number; decoded: number; dropped: number; bytes: number; decTime: number; freezes: number } | null = null
  let healthTxPrev: { at: number; frames: number; captured: number | undefined; trackId: string } | null = null
  let healthTxSince: { at: number; trackId: string } | null = null
  let txFreezeStreak = 0
  let txFreezeSince: number | null = null
  let txFreezeReportedFor: string | null = null
  const healthRxMap = new Map<string, { at: number; decoded: number; received: number; dropped: number; bytes: number; zeroSince: number | null; sinceStuck: { received: number; dropped: number; bytes: number }; reported: boolean }>()
  /** The screens watched, and what was asked again of each. */
  const screenAsks = new Map<string, ScreenAsk>()

  /** Left and taken again: a new way in, and a whole picture to start from. */
  const askScreenAgain = (id: string, publication: RemoteTrackPublication): void => {
    const room = call.room
    call.people.holdScreen(id)
    publication.setSubscribed(false)
    setTimeout(() => {
      const who = call.on && call.room === room ? room?.remoteParticipants.get(id) : undefined
      if (!who) return
      call.hearing.subscribeAs(who)
      call.watching.tellWatching()
    }, 150)
  }
  /** The voices of the room that nothing here plays, since when, and how many times each was asked again. */
  const voiceAsks = new Map<string, { since: number; asked: number }>()

  /**
   * The media library may lose a voice on its way to us (one that arrives during a reconnection, before its 2.26): its
   * owner is in the call, seen by all, and never heard. Whatever lost it, it is taken again.
   */
  const repairVoices = (room: NonNullable<Call['room']>): void => {
    const now = performance.now()
    for (const id of [...voiceAsks.keys()]) if (!room.remoteParticipants.has(id)) voiceAsks.delete(id)
    for (const who of room.remoteParticipants.values()) {
      const publication = [...who.trackPublications.values()].find((one) => one.source === call.kit!.Track.Source.Microphone)
      if (!publication || publication.isMuted || !publication.isDesired || call.peers.get(who.identity)?.voice) { voiceAsks.delete(who.identity); continue }
      const ask = voiceAsks.get(who.identity) ?? { since: now, asked: 0 }
      voiceAsks.set(who.identity, ask)
      if (!shouldAskVoiceAgain(now - ask.since, ask.asked)) continue
      ask.asked += 1
      ask.since = now
      const came = publication.track
      if (ask.asked === 1) emitError('voice_web', new Error(`voice_not_played: ${came ? 'came, never told' : 'never came'}`))
      if (came) { call.people.arrived(came, publication, who); continue }
      publication.setSubscribed(false)
      setTimeout(() => { if (call.on && call.room === room && room.remoteParticipants.get(who.identity) === who) call.hearing.subscribeAs(who) }, 150)
    }
  }
  /** The voices the browser says it plays while their clock stands still: since when, how many times they were handed again, and where each clock stood. */
  let stuck: { since: number; tried: number } | null = null
  const clocks = new WeakMap<HTMLMediaElement, number>()

  /**
   * The system refuses a loudspeaker (too many open, a device going away): the browser says it plays, no sound comes out,
   * and it never tries again by itself. All the voices share one way out, so all are let go of, then handed over again.
   */
  const repairLoudspeaker = (): void => {
    const now = performance.now()
    const played = [...call.peers.values()].flatMap((peer) => [peer.audio, peer.audioBoost?.out]).filter((one): one is HTMLAudioElement => !!one?.srcObject && !one.muted && !one.paused)
    const still = played.filter((one) => clocks.get(one) === one.currentTime)
    for (const one of played) clocks.set(one, one.currentTime)
    if (!still.length || still.length < played.length) { stuck = null; return }
    stuck ??= { since: now, tried: 0 }
    if (!shouldPlayAgain(now - stuck.since, stuck.tried)) return
    if (!stuck.tried) emitError('voice_web', new Error('voice_no_loudspeaker: played, no sound out'))
    stuck.tried += 1
    stuck.since = now
    void call.context?.resume().catch(() => undefined)
    const streams = still.map((one) => one.srcObject)
    for (const one of still) one.srcObject = null
    still.forEach((one, n) => { one.srcObject = streams[n]!; call.hearing.play(one) })
  }
  /** The last trouble decrypting each person's media, in the room it was heard in. */
  const keyTroubles = new Map<string, { at: number; kind: KeyTrouble }>()
  let keysHeardIn: Call['room'] = null

  const hearKeyTroubles = (): void => {
    const room = call.room
    if (!room || !call.kit || room === keysHeardIn) return
    keysHeardIn = room
    keyTroubles.clear()
    room.on(call.kit.RoomEvent.EncryptionError, (error: Error, who?: { identity: string }) => {
      if (call.room === room && who) keyTroubles.set(who.identity, { at: performance.now(), kind: keyTroubleOf(error?.message ?? '') })
    })
  }
  let healthAudioTxPrev: { at: number; pkts: number; trackId: string } | null = null
  let audioTxSilentSince: number | null = null
  let audioTxRecoverAttempted = false

  const resetTxFreezeHealth = (): void => {
    healthTxPrev = null
    healthTxSince = null
    txFreezeStreak = 0
    txFreezeSince = null
    txFreezeReportedFor = null
  }

  const stopPerfSampler = (): void => {
    if (perfTimer) clearInterval(perfTimer)
    perfTimer = null
    if (healthTimer) clearInterval(healthTimer)
    healthTimer = null
    prevWebTx = null
    prevWebRx = null
    resetTxFreezeHealth()
    healthRxMap.clear()
    screenAsks.clear()
    voiceAsks.clear()
    stuck = null
    keyTroubles.clear()
    keysHeardIn = null
    healthAudioTxPrev = null
    audioTxSilentSince = null
    audioTxRecoverAttempted = false
  }

  const startPerfSampler = (): void => {
    stopPerfSampler()
    healthTimer = setInterval(() => {
      if (!call.room || call.room.state !== 'connected' || !call.kit) return
      hearKeyTroubles()
      repairVoices(call.room)
      repairLoudspeaker()
      const localPubs = [...call.room.localParticipant.trackPublications.values()]
      const screenPub = localPubs.find((p) => p.source === call.kit!.Track.Source.ScreenShare)
      const micPub = localPubs.find((p) => p.source === call.kit!.Track.Source.Microphone)
      const remoteScreenPubs: { key: string; id: string; receiver: RTCRtpReceiver; publication: RemoteTrackPublication }[] = []
      const watchedScreens = new Set<string>()
      if (!document.hidden) {
        for (const who of call.room.remoteParticipants.values()) {
          if (!call.watched.has(who.identity)) continue
          for (const pub of who.trackPublications.values()) {
            if (pub.source !== call.kit!.Track.Source.ScreenShare) continue
            const key = `${who.identity}:${pub.trackSid || pub.track?.mediaStreamTrack?.id || 'screen'}`
            watchedScreens.add(key)
            if (pub.track?.receiver && !pub.isMuted) {
              remoteScreenPubs.push({ key, id: who.identity, receiver: pub.track.receiver, publication: pub })
            }
          }
        }
      }
      // A page behind another asks for no picture: the wait starts again on coming back, the times it was asked stay.
      for (const [key, ask] of screenAsks) {
        if (!document.hidden && !watchedScreens.has(key)) screenAsks.delete(key)
        else if (!remoteScreenPubs.some((one) => one.key === key)) ask.since = null
      }
      const micTrack = micPub?.track?.mediaStreamTrack
      const checkAudioTx = shouldCheckAudioTx({
        on: call.on,
        hasMic: !!call.mic,
        micAlive: call.mics.micAlive(),
        muted: call.muted,
        deafened: call.deafened,
        micTaken: call.micTaken,
        hasSender: !!micPub?.track?.sender,
        pubMuted: !!micPub?.isMuted,
        trackReadyState: micTrack?.readyState,
        trackMuted: micTrack?.muted,
        alreadyReported: call.audioTxSilentReported,
      })
      const screenTrack = screenPub?.track?.mediaStreamTrack
      const screenLive = !!call.display && !!screenPub?.track?.sender && !screenPub.isMuted && screenTrack?.readyState === 'live' && !screenTrack.muted && !sendingPaused(screenPub.track.sender)
      if (!screenLive) {
        healthTxPrev = null
        txFreezeStreak = 0
        txFreezeSince = null
      }
      if (document.hidden || remoteScreenPubs.length === 0) {
        healthRxMap.clear()
      }
      if (!checkAudioTx) {
        healthAudioTxPrev = null
        audioTxSilentSince = null
      }
      if (!screenLive && remoteScreenPubs.length === 0 && !checkAudioTx) return
      void (async () => {
        const now = performance.now()
        type HealthRep = {
          type: string; kind?: string; id?: string; codecId?: string; mimeType?: string
          frames?: number; encoderImplementation?: string; decoderImplementation?: string
          framesEncoded?: number; framesDecoded?: number; framesReceived?: number; framesDropped?: number; bytesReceived?: number; packetsSent?: number
          qualityLimitationReason?: string; availableOutgoingBitrate?: number
        }
        // 1) Screen Share TX Freeze (0 FPS for 2 consecutive intervals / >= 10s on genuine stall)
        if (screenLive && screenPub?.track?.sender) {
          const trackId = screenPub.track.mediaStreamTrack?.id ?? screenPub.trackSid ?? 'screen'
          if (healthTxPrev && healthTxPrev.trackId !== trackId) {
            healthTxPrev = null
            txFreezeStreak = 0
            txFreezeSince = null
          }
          if (healthTxSince?.trackId !== trackId) healthTxSince = { at: now, trackId }
          const reps = [...((await screenPub.track.sender.getStats().catch(() => new Map())).values() as Iterable<HealthRep>)]
          const outs = reps.filter((r) => r.type === 'outbound-rtp' && r.kind === 'video')
          if (outs.length > 0) {
            const frames = outs.reduce((sum, r) => sum + (r.framesEncoded ?? 0), 0)
            const captured = reps.find((r) => r.type === 'media-source' && r.kind === 'video')?.frames
            const limReason = outs.find((r) => r.qualityLimitationReason && r.qualityLimitationReason !== 'none')?.qualityLimitationReason
            if (healthTxPrev) {
              const frozen = shouldReportScreenTxFreeze(
                frames,
                healthTxPrev.frames,
                limReason,
                Boolean(screenPub.track.mediaStreamTrack?.muted),
                Boolean(screenPub.isMuted),
              )
              if (frozen) {
                txFreezeStreak += 1
                if (txFreezeSince === null) txFreezeSince = healthTxPrev.at
                const secs = Math.round((now - txFreezeSince) / 1000)
                if (txFreezeStreak >= 2 && secs >= 10 && txFreezeReportedFor !== trackId) {
                  txFreezeReportedFor = trackId
                  const encodings = screenPub.track.sender.getParameters().encodings ?? []
                  emitError('stream_web', new Error(txFreezeWords({
                    secs, limit: limReason, sentBefore: frames, viewers: call.watching.viewersOf(call.line.me ?? '').length,
                    layersActive: encodings.filter((one) => one.active !== false).length, layers: encodings.length,
                    captured: captured === undefined || healthTxPrev.captured === undefined ? undefined : captured - healthTxPrev.captured,
                    encoder: outs.find((r) => r.encoderImplementation)?.encoderImplementation, sharedForMs: now - healthTxSince.at,
                    network: reps.find((r) => r.type === 'candidate-pair' && r.availableOutgoingBitrate !== undefined)?.availableOutgoingBitrate,
                  })))
                }
              } else {
                txFreezeStreak = 0
                txFreezeSince = null
              }
            }
            healthTxPrev = { at: now, frames, captured, trackId }
          }
        }
        // 2) Remote Screen Share RX Black Screen (0 decoded frames for >= 8s while visible)
        if (!document.hidden && remoteScreenPubs.length > 0) {
          const activeKeys = new Set<string>()
          for (const one of remoteScreenPubs) {
            activeKeys.add(one.key)
            const reps = [...((await one.receiver.getStats().catch(() => new Map())).values() as Iterable<HealthRep>)]
            const ins = reps.filter((r) => r.type === 'inbound-rtp' && r.kind === 'video')
            const decoded = ins.reduce((sum, r) => sum + (r.framesDecoded ?? 0), 0)
            const ask = screenAsks.get(one.key) ?? { since: null, asked: 0, played: false }
            screenAsks.set(one.key, ask)
            const trouble = keyTroubles.get(one.id)
            const keyTrouble = trouble && now - trouble.at < 60_000 ? trouble.kind : undefined
            if (!document.hidden && askScreenNow(ask, now, decoded, null, keyTrouble)) askScreenAgain(one.id, one.publication)
            if (ins.length === 0) continue
            const received = ins.reduce((sum, r) => sum + (r.framesReceived ?? 0), 0)
            const dropped = ins.reduce((sum, r) => sum + (r.framesDropped ?? 0), 0)
            const bytes = ins.reduce((sum, r) => sum + (r.bytesReceived ?? 0), 0)
            const prev = healthRxMap.get(one.key)
            if (prev) {
              if (shouldReportScreenRxBlack(decoded, prev.decoded, received, prev.received, dropped, prev.dropped, bytes, prev.bytes)) {
                if (prev.zeroSince === null) prev.zeroSince = prev.at
                prev.sinceStuck.bytes += grownBy(bytes, prev.bytes)
                prev.sinceStuck.received += grownBy(received, prev.received)
                prev.sinceStuck.dropped += grownBy(dropped, prev.dropped)
                const secs = Math.round((now - prev.zeroSince) / 1000)
                if (secs >= 8 && !prev.reported) {
                  prev.reported = true
                  emitError('stream_web', new Error(rxBlackWords({
                    secs, decodedBefore: decoded, ...prev.sinceStuck,
                    codec: reps.find((r) => r.type === 'codec' && r.id === ins[0]!.codecId)?.mimeType, decoder: ins[0]!.decoderImplementation,
                    e2ee: call.e2ee.status, keyTrouble, asked: ask.asked,
                  })))
                }
                if (decoded > 0 && askScreenNow(ask, now, decoded, prev.zeroSince, keyTrouble)) {
                  askScreenAgain(one.id, one.publication)
                  // What comes next counts from zero.
                  Object.assign(prev, { at: now, decoded: 0, received: 0, dropped: 0, bytes: 0, zeroSince: null })
                  continue
                }
              } else {
                prev.zeroSince = null
                prev.sinceStuck = { received: 0, dropped: 0, bytes: 0 }
                if (decoded > prev.decoded && ask.since !== null && now - ask.since >= SCREEN_ASKS_FORGOTTEN_MS) Object.assign(ask, { asked: 0, played: false })
              }
              prev.at = now
              prev.decoded = decoded
              prev.received = received
              prev.dropped = dropped
              prev.bytes = bytes
            } else {
              healthRxMap.set(one.key, { at: now, decoded, received, dropped, bytes, zeroSince: null, sinceStuck: { received: 0, dropped: 0, bytes: 0 }, reported: false })
            }
          }
          for (const k of [...healthRxMap.keys()]) {
            if (!activeKeys.has(k)) healthRxMap.delete(k)
          }
        }
        // 3) Silent Audio TX drop (0 outbound audio packetsSent for >= 10s while unmuted & connected)
        if (checkAudioTx && micPub?.track?.sender) {
          const audioTrackId = micPub.track.mediaStreamTrack?.id ?? micPub.trackSid ?? 'mic'
          if (healthAudioTxPrev && healthAudioTxPrev.trackId !== audioTrackId) {
            healthAudioTxPrev = null
            audioTxSilentSince = null
          }
          const reps = [...((await micPub.track.sender.getStats().catch(() => new Map())).values() as Iterable<HealthRep>)]
          const outs = reps.filter((r) => r.type === 'outbound-rtp' && r.kind === 'audio')
          if (outs.length > 0) {
            const pkts = outs.reduce((sum, r) => sum + (r.packetsSent ?? 0), 0)
            if (healthAudioTxPrev && pkts < healthAudioTxPrev.pkts) {
              healthAudioTxPrev = null
              audioTxSilentSince = null
            }
            if (healthAudioTxPrev) {
              const dpkts = Math.max(0, pkts - healthAudioTxPrev.pkts)
              if (dpkts === 0) {
                if (audioTxSilentSince === null) audioTxSilentSince = healthAudioTxPrev.at
                const secs = Math.round((now - audioTxSilentSince) / 1000)
                if (secs >= 10 && !call.audioTxSilentReported) {
                  if (!audioTxRecoverAttempted && call.on && !call.muted && !call.deafened && !call.micTaken && !call.mute.isDeaf()) {
                    audioTxRecoverAttempted = true
                    healthAudioTxPrev = null
                    audioTxSilentSince = null
                    // If DeepFilterNet3 AudioWorklet stalled silently, fall back to standard capture on swapMic().
                    if (call.settings.noise === 'ai' && !call.noiseTrouble) {
                      call.noiseTrouble = 'failed'
                    }
                    const snapCallGen = call.callGen
                    void call.mics.swapMic().catch(() => {
                      if (call.on && snapCallGen === call.callGen && !call.audioTxSilentReported) {
                        call.audioTxSilentReported = true
                        emitError('voice_web', new Error('audio_tx_silent: 0pkts/10s'))
                      }
                    })
                    return
                  }
                  call.audioTxSilentReported = true
                  emitError('voice_web', new Error('audio_tx_silent: 0pkts/10s'))
                }
              } else {
                audioTxSilentSince = null
              }
            }
            healthAudioTxPrev = { at: now, pkts, trackId: audioTrackId }
          }
        }
      })().catch(() => undefined)
    }, 5_000)
    perfTimer = setInterval(() => {
      if (!call.room || call.room.state !== 'connected' || !call.kit) return
      const screenPub = [...call.room.localParticipant.trackPublications.values()].find((p) => p.source === call.kit!.Track.Source.ScreenShare)
      const remoteVideoPubs: { receiver?: RTCRtpReceiver }[] = []
      for (const who of call.room.remoteParticipants.values()) {
        for (const pub of who.trackPublications.values()) {
          if (pub.track?.kind === 'video' && pub.track.receiver) remoteVideoPubs.push({ receiver: pub.track.receiver })
        }
      }
      if (!screenPub?.track?.sender && remoteVideoPubs.length === 0) {
        prevWebTx = null
        prevWebRx = null
        return
      }
      void (async () => {
        const now = performance.now()
        type RtpRep = {
          type: string; kind?: string; id?: string; codecId?: string; mimeType?: string
          framesEncoded?: number; totalEncodeTime?: number; bytesSent?: number
          frameWidth?: number; frameHeight?: number; qualityLimitationReason?: string
          encoderImplementation?: string; powerEfficientEncoder?: boolean
          framesDecoded?: number; framesDropped?: number; totalDecodeTime?: number
          bytesReceived?: number; freezeCount?: number; decoderImplementation?: string; powerEfficientDecoder?: boolean
        }
        if (screenPub?.track?.sender) {
          const reps = [...((await screenPub.track.sender.getStats().catch(() => new Map())).values() as Iterable<RtpRep>)]
          const outs = reps.filter((r) => r.type === 'outbound-rtp' && r.kind === 'video' && (r.framesEncoded ?? 0) > 0)
          const top = outs.sort((a, b) => (b.frameHeight ?? 0) - (a.frameHeight ?? 0))[0]
          if (top) {
            const bytes = outs.reduce((s, o) => s + (o.bytesSent ?? 0), 0)
            const cur = { at: now, frames: top.framesEncoded ?? 0, bytes, encTime: top.totalEncodeTime ?? 0 }
            if (prevWebTx) {
              const dt = (cur.at - prevWebTx.at) / 1000
              const dfrm = Math.max(0, cur.frames - prevWebTx.frames)
              const dbytes = Math.max(0, cur.bytes - prevWebTx.bytes)
              const denc = Math.max(0, cur.encTime - prevWebTx.encTime)
              if (dt >= 5 && dfrm >= 30) {
                const fps = dfrm / dt
                const kbps = (dbytes * 8) / (dt * 1000)
                const encMs = (denc * 1000) / dfrm
                const codec = reps.find((r) => r.type === 'codec' && r.id === top.codecId)?.mimeType ?? ''
                const hw = isHwCodecImpl(top.encoderImplementation, Boolean(top.powerEfficientEncoder))
                const lim = top.qualityLimitationReason ?? 'none'
                pushPerfLog(`video tx ${Math.round(dt)}s codec=${codec} impl='${top.encoderImplementation ?? ''}' hw=${hw} res=${top.frameWidth ?? 0}x${top.frameHeight ?? 0} fps=${fps.toFixed(1)} kbps=${Math.round(kbps)} enc_ms=${encMs.toFixed(2)} lim=${lim}`)
                emitTelemetry('perf_stream_enc_health', formatPerfEncHealth(hw, fps, lim))
              }
            }
            prevWebTx = cur
          }
        } else {
          prevWebTx = null
        }
        if (remoteVideoPubs.length > 0) {
          let decoded = 0, dropped = 0, bytes = 0, decTime = 0, freezes = 0, width = 0, height = 0
          let codec = '', impl = '', powerEff = false
          for (const one of remoteVideoPubs) {
            const reps = [...((await one.receiver?.getStats().catch(() => new Map()))?.values() as Iterable<RtpRep> ?? [])]
            for (const r of reps) {
              if (r.type !== 'inbound-rtp' || r.kind !== 'video' || !(r.framesDecoded ?? 0)) continue
              decoded += r.framesDecoded ?? 0
              dropped += r.framesDropped ?? 0
              bytes += r.bytesReceived ?? 0
              decTime += r.totalDecodeTime ?? 0
              freezes += r.freezeCount ?? 0
              if ((r.frameHeight ?? 0) >= height) {
                width = r.frameWidth ?? 0
                height = r.frameHeight ?? 0
                codec = reps.find((c) => c.type === 'codec' && c.id === r.codecId)?.mimeType ?? ''
                impl = r.decoderImplementation ?? ''
                powerEff = Boolean(r.powerEfficientDecoder)
              }
            }
          }
          const cur = { at: now, decoded, dropped, bytes, decTime, freezes }
          if (prevWebRx && decoded > 0) {
            const dt = (cur.at - prevWebRx.at) / 1000
            const ddec = Math.max(0, cur.decoded - prevWebRx.decoded)
            const ddrop = Math.max(0, cur.dropped - prevWebRx.dropped)
            const dbytes = Math.max(0, cur.bytes - prevWebRx.bytes)
            const dtime = Math.max(0, cur.decTime - prevWebRx.decTime)
            const dfrz = Math.max(0, cur.freezes - prevWebRx.freezes)
            if (dt >= 5 && ddec >= 30) {
              const fps = ddec / dt
              const kbps = (dbytes * 8) / (dt * 1000)
              const decMs = (dtime * 1000) / ddec
              const hw = isHwCodecImpl(impl, powerEff)
              const dropPct = (ddrop * 100) / Math.max(1, ddec + ddrop)
              pushPerfLog(`video rx ${Math.round(dt)}s streams=${remoteVideoPubs.length} codec=${codec} impl='${impl}' hw=${hw} res=${width}x${height} fps=${fps.toFixed(1)} kbps=${Math.round(kbps)} dec_ms=${decMs.toFixed(2)} drop=${ddrop}/${ddec + ddrop}(${dropPct.toFixed(1)}%) freezes=${dfrz}`)
              emitTelemetry('perf_stream_dec_health', formatPerfDecHealth(codec, hw, fps, ddrop, ddec))
            }
          }
          prevWebRx = cur
        } else {
          prevWebRx = null
        }
      })().catch(() => undefined)
    }, 60_000)
  }

  const perfReport: Voice['perfReport'] = () => { return [...perfLog] }

  return { resetTxFreezeHealth, stopPerfSampler, startPerfSampler, perfReport }
}
