import type { Participant, RemoteParticipant, RemoteTrackPublication, RoomOptions } from 'livekit-client'
import { EMPTY_VOICE_E2EE_STATE, VOICE_MLS_SUITE, voiceMlsScope, type MlsServerOp } from '../../../../shared/mls'
import { tokenRoom } from '../../../../shared/protocol'
import { shouldIgnoreLocalTrackMutedEvent } from '../call-mode'
import { createLiveKitSFrameKeyProvider, VoiceCryptoMissingError, VoiceMlsController } from '../crypto/voice-mls'
import { canEncodeAv1 } from './codecs'
import { keyTroubleOf } from './health'
import { loadKit } from './kit'
import { comesBack } from './pace'
import type { Call, Line, LivePeer, VoiceMediaState } from './types'

/** How the page stood when the keys went wrong: how long its server said nothing at all, and whether anyone looked at it. */
export const pageWords = (line: Pick<Line, 'heardAt'>, now = performance.now(), hidden = document.hidden): string =>
  `line=${line.heardAt ? `${Math.round(now - line.heardAt)}ms` : 'never'} hidden=${hidden ? 'yes' : 'no'}`

/** The error of a call ended because its encryption could not be loaded: the app asks to reload the page. */
export const VOICE_CRYPTO_UNAVAILABLE = 'voice_crypto_unavailable'

/** Whether a LiveKit disconnect reason means the server ended the room permanently (never reconnect). */
export function isRoomDeletedReason(reason: number | undefined, roomDeletedCode: number | undefined): boolean {
  return reason !== undefined && roomDeletedCode !== undefined && reason === roomDeletedCode
}

/**
 * Whether the room still carries the voices. With its signalling alone lost (it goes through our server, which restarts at
 * each update), the sound goes on and the media library takes the thread up again by itself: entering afresh would cut it.
 */
export const roomStillCarries = (state: string): boolean => state === 'connected' || state === 'signalReconnecting'

/** Whether a voice channel is still present as a voice room in an updated channel list. */
export function hasVoiceChannel(channels: readonly { id: string; kind: string }[], channelId: string | null): boolean {
  return !!channelId && channels.some((item) => item.id === channelId && item.kind === 'voice')
}

/** True only when the active LiveKit room matches BOTH room identity AND media server URL (so a regional SFU switch reconnects). */
export function isSameLiveMediaRoom(opts: {
  roomState: string | null | undefined
  roomName: string | null | undefined
  roomTarget: string | null
  roomUrl: string | null
  target: string
  expectedRoom: string | null
  nextUrl: string
}): boolean {
  if (!opts.roomState || !roomStillCarries(opts.roomState)) return false
  if (opts.roomUrl && opts.roomUrl !== opts.nextUrl) return false
  return opts.expectedRoom
    ? opts.roomName === opts.expectedRoom
    : opts.roomTarget === opts.target || opts.roomName === opts.target
}

/** Honest transport state for voice UI pills and docks (never claims connected before LiveKit is actually connected). */
export function deriveVoiceMediaState(opts: {
  on: boolean
  resuming: boolean
  roomConnected: boolean
  lineOnline: boolean
}): VoiceMediaState {
  if (!opts.on) return 'idle'
  if (opts.resuming || !opts.lineOnline) return 'reconnecting'
  return opts.roomConnected ? 'connected' : 'connecting'
}

/** A held call hangs up by itself when the way back does not open. */
const HOLD_MS = 120_000

/** The room on the media server: entered, held while the way to it is found again, and what the server says of it. */
export const openMedia = (call: Call) => {
  const { net, placeLine, soundHandlers, signalHandlers, peerJoinHandlers, peers, livePeers, viewers, ios, changed, emitTelemetry, emitError } = call
  let hwProbeTelemetrySent = false

  /** Hold the call while the way to the media server is found again; hang up if it is not. */
  const hold = (): void => {
    if (call.resuming) return
    call.resuming = true
    if (call.resumeTimer) clearTimeout(call.resumeTimer)
    call.resumeTimer = setTimeout(() => { call.resumeTimer = null; if (call.resuming) call.seat.end(true) }, HOLD_MS)
    changed()
  }

  const held = (): void => {
    if (call.resumeTimer) clearTimeout(call.resumeTimer)
    call.resumeTimer = null
    if (!call.resuming) return
    call.resuming = false
    changed()
  }

  let askTimer: ReturnType<typeof setTimeout> | null = null
  let enterSeq = 0
  let unavailableRoom: InstanceType<typeof import('livekit-client').Room> | null = null
  let e2eeEnableRetryKey: string | null = null
  let lockedE2eeCallKey: string | null = null

  const blockUnavailableE2eeMedia = (targetRoom: InstanceType<typeof import('livekit-client').Room> | null): void => {
    if (targetRoom && call.room === targetRoom) {
      unavailableRoom = targetRoom
    }
    call.e2ee = {
      ...EMPTY_VOICE_E2EE_STATE,
      status: 'warning',
      warningReason: 'e2ee_unavailable',
    }
    if (targetRoom) {
      for (const who of targetRoom.remoteParticipants.values()) {
        for (const pub of who.trackPublications.values()) {
          pub.setSubscribed(false)
        }
      }
      for (const pub of targetRoom.localParticipant.trackPublications.values()) {
        if (pub.track) void targetRoom.localParticipant.unpublishTrack(pub.track, false).catch(() => undefined)
      }
    }
    call.sending.applyTransmit()
    changed()
  }
  /** The way in did not open: asked again a little later, while the call is held (fast first retry on mobile network switches). */
  const askAgain = (through: Line): void => {
    call.connectFails += 1
    hold()
    const retryDelayMs = call.connectFails <= 1 ? 1200 : 2500
    const gen = call.callGen
    // One at a time, and for this call only: left and joined again, it has asked for itself.
    if (askTimer) clearTimeout(askTimer)
    askTimer = setTimeout(() => {
      askTimer = null
      if (call.on && gen === call.callGen && !call.room && call.line === through && through.online) { call.mediaAsked = true; through.ask() }
    }, retryDelayMs)
  }

  /** Enter the room of our channel with the pass the server gave. */
  async function enter(url: string, token: string, target: string, through: Line, serverE2ee?: string): Promise<void> {
    const myEnter = ++enterSeq
    try { call.kit ??= await loadKit() } catch (error) {
      if (!call.on || call.channel !== target || call.line !== through || myEnter !== enterSeq) return
      console.warn('[voice] the media library', error)
      call.mediaAsked = false
      askAgain(through)
      if (call.connectFails === 3 && navigator.onLine) emitError('voice_web', new Error('media_library: not loaded, 3 tries'))
      return
    }
    const { Room: MediaRoom, RoomEvent, DisconnectReason } = call.kit
    if (!call.on || call.channel !== target || call.line !== through || myEnter !== enterSeq) return
    call.mediaAsked = false
    // Already in that exact LiveKit room (matched via JWT video.room, which handles hosted `<place>.<id>` and `call:<hash>` names):
    // keep the live room unless the server just upgraded this call to require MLS while we are still plaintext.
    const callKey = `${call.callGen}:${target}`
    const normalizedServerE2ee = typeof serverE2ee === 'string' ? serverE2ee.trim() : ''
    const originBase = through.base || (typeof location !== 'undefined' ? location.origin : 'https://rooftop.gg')
    const mlsPinKey = `rooftop.voiceMlsOrigin:${originBase.trim().toLowerCase().replace(/\/+$/, '')}`
    const unknownSuite = Boolean(normalizedServerE2ee) && normalizedServerE2ee !== VOICE_MLS_SUITE
    const passRequiresMls = normalizedServerE2ee === VOICE_MLS_SUITE
    let originPinnedMls = false
    try {
      if (typeof localStorage !== 'undefined') {
        if (passRequiresMls) {
          localStorage.setItem(mlsPinKey, VOICE_MLS_SUITE)
          originPinnedMls = true
        } else {
          originPinnedMls = localStorage.getItem(mlsPinKey) === VOICE_MLS_SUITE
        }
      }
    } catch { /* ignore */ }
    if (passRequiresMls) lockedE2eeCallKey = callKey
    const wasE2eeLocked = lockedE2eeCallKey === callKey || originPinnedMls
    const expectedRoom = tokenRoom(token)
    const address = /^wss?:\/\//i.test(url)
      ? url
      : /^https?:\/\//i.test(url)
        ? url.replace(/^http/i, 'ws')
        : `${through.base.replace(/^http/i, 'ws')}${url}`
    const sameLiveRoom = isSameLiveMediaRoom({
      roomState: call.room?.state,
      roomName: call.room?.name,
      roomTarget: call.roomTarget,
      roomUrl: call.roomUrl,
      target,
      expectedRoom,
      nextUrl: address,
    })
    if (sameLiveRoom && !(passRequiresMls && !call.mlsController)) {
      held()
      call.people.syncLivePeers(call.room!)
      // If initial MLS join never converged OR any MLS op was dropped while the signaling socket
      // was offline, resync now that the signaling socket is back.
      if (call.mlsController) {
        call.mlsController.goOn()
      }
      changed()
      return
    }
    const before = call.room
    call.room = null
    call.roomTarget = null
    call.roomUrl = null
    unavailableRoom = null
    void before?.disconnect(false)
    call.mlsController?.dispose()
    call.mlsController = null
    call.e2eeKeyProvider?.dispose()
    call.e2eeKeyProvider = null
    call.e2eeWorker?.terminate()
    call.e2eeWorker = null
    call.e2eeGatePending = false
    call.e2ee = { ...EMPTY_VOICE_E2EE_STATE }
    livePeers.clear()
    viewers.clear()
    for (const id of [...peers.keys()]) call.people.closePeer(id)

    // Unknown non-empty `e2eeSuite` MUST fail closed (matching native clients), never downgrade to plaintext.
    if (unknownSuite) {
      call.e2ee = {
        ...EMPTY_VOICE_E2EE_STATE,
        status: 'warning',
        suite: null,
        warningReason: 'e2ee_unavailable',
      }
      changed()
      return
    }

    // Active-call & per-origin anti-downgrade: once this call or origin has advertised
    // `VOICE_MLS_SUITE`, a `media` pass omitting `e2eeSuite` MUST fail closed (`downgrade_blocked`)
    // instead of creating an unencrypted Room.
    if (wasE2eeLocked && !passRequiresMls) {
      call.e2ee = {
        ...EMPTY_VOICE_E2EE_STATE,
        status: 'warning',
        suite: VOICE_MLS_SUITE,
        warningReason: 'downgrade_blocked',
      }
      // Keep the call held with bounded `askAgain` retry (`HOLD_MS` ends the seat cleanly if the
      // server keeps omitting `e2eeSuite`, while recovering automatically after a rolling deploy).
      askAgain(through)
      changed()
      return
    }

    // Wire post-quantum OpenMLS X-Wing + LiveKit SFrame E2EE whenever browser supports WebRTC Encoded Transform.
    let connectedRoom: InstanceType<typeof MediaRoom> | null = null
    let keyProvider: Awaited<ReturnType<typeof createLiveKitSFrameKeyProvider>> | null = null
    let e2eeWorker: Worker | null = null
    let mlsController: VoiceMlsController | null = null
    let sframeEnabled = false
    let sframeFailed = false
    let initialE2eeGateDone = false
    let mediaReleased = false
    let e2eeGateTimer: ReturnType<typeof setTimeout> | null = null
    const clearE2eeGateTimer = (): void => {
      if (e2eeGateTimer) {
        clearTimeout(e2eeGateTimer)
        e2eeGateTimer = null
      }
    }
    const releaseMediaOnce = (targetRoom: InstanceType<typeof MediaRoom>): void => {
      if (mediaReleased || call.room !== targetRoom || !call.on || call.channel !== target || call.line !== through) return
      clearE2eeGateTimer()
      mediaReleased = true
      call.e2eeGatePending = false
      initialE2eeGateDone = true
      for (const who of targetRoom.remoteParticipants.values()) call.hearing.subscribeAs(who)
      held()
      changed()
      if (call.watching.watchesOthers()) call.watching.tellWatching()
      if (!hwProbeTelemetrySent) {
        hwProbeTelemetrySent = true
        void canEncodeAv1(1920, 1080, 60, 6_000_000, true).then((av1Hw) => {
          emitTelemetry('perf_hw_probe', `${call.hardwareEncoder ? 'h264hw' : 'h264sw'}_${av1Hw ? 'av1hw' : 'av1no'}`)
        }).catch(() => undefined)
      }
      call.health.startPerfSampler()
      void call.sending.publishAll().then(() => { call.sending.applyTransmit(); changed() })
    }
    // Full resource teardown: ONLY call when `next` is NOT connected (before connect, connect error, or room end/disconnect).
    const teardownE2eeResources = (): void => {
      clearE2eeGateTimer()
      if (connectedRoom && unavailableRoom === connectedRoom) unavailableRoom = null
      if (!connectedRoom || call.room === connectedRoom || call.room === null) {
        call.e2eeGatePending = false
      }
      const kp = keyProvider
      keyProvider = null
      if (kp && call.e2eeKeyProvider === kp) call.e2eeKeyProvider = null
      kp?.dispose()
      const ctrl = mlsController
      mlsController = null
      if (ctrl && call.mlsController === ctrl) {
        call.mlsController = null
        call.e2ee = { ...EMPTY_VOICE_E2EE_STATE }
      }
      ctrl?.dispose()
      const worker = e2eeWorker
      e2eeWorker = null
      if (worker && call.e2eeWorker === worker) call.e2eeWorker = null
      worker?.terminate()
      changed()
    }
    // Fail-closed live-room fallback: NEVER terminate `e2eeWorker` or dispose `keyProvider` while `next` is
    // connected with `roomOpts.encryption`, and immediately block local publishing & remote ciphertext decoding.
    const clearLiveE2eeBadge = (): void => {
      sframeEnabled = false
      sframeFailed = true
      if (connectedRoom && call.room === connectedRoom) {
        blockUnavailableE2eeMedia(connectedRoom)
      } else if (mlsController && call.mlsController === mlsController) {
        blockUnavailableE2eeMedia(null)
      }
    }
    const handleSframeEnableFailure = async (targetRoom: InstanceType<typeof MediaRoom>, err: unknown): Promise<void> => {
      console.warn('[voice-e2ee] setE2EEEnabled(true) failed; blocking media on MLS room', err)
      await targetRoom.setE2EEEnabled(false).catch(() => undefined)
      const retryKey = `${call.callGen}:${target}`
      if (e2eeEnableRetryKey !== retryKey && call.room === targetRoom && call.on && call.line === through) {
        // Bounded 1-attempt clean reconnect via `askAgain` on transient SFrame worker failure; a 2nd
        // failure stays fail-closed in `e2ee_unavailable` so a broken browser never flaps in a loop.
        e2eeEnableRetryKey = retryKey
        sframeEnabled = false
        sframeFailed = true
        call.room = null
        call.roomTarget = null
        call.roomUrl = null
        teardownE2eeResources()
        livePeers.clear()
        viewers.clear()
        for (const id of [...peers.keys()]) call.people.closePeer(id)
        void targetRoom.disconnect(false)
        askAgain(through)
        return
      }
      clearE2eeGateTimer()
      clearLiveE2eeBadge()
      call.e2eeGatePending = false
      initialE2eeGateDone = true
      held()
      changed()
    }
    const publishVisibleE2eeState = (st: typeof call.e2ee): void => {
      if (!mlsController || call.mlsController !== mlsController) return
      if (sframeFailed) {
        call.e2ee = {
          ...EMPTY_VOICE_E2EE_STATE,
          status: 'warning',
          warningReason: 'e2ee_unavailable',
        }
        changed()
        return
      }
      // Never display an active or warning E2EE shield (or privacy code / verified count) before SFrame
      // encryption is actually enabled on `connectedRoom` (both pre-connect and during passthrough fallback).
      // Once SFrame IS enabled, `warning` states (`legacy_mixed`, `ghost_peer`, `downgrade_blocked`)
      // intentionally KEEP SFrame enabled per fail-closed active-call anti-downgrade policy (a legacy
      // non-E2EE client joining an encrypted room cannot downgrade active peers down to plaintext).
      const roomEncrypted = sframeEnabled || Boolean(connectedRoom?.isE2EEEnabled)
      const allowPreEncryptWarning = st.status === 'warning' && (st.warningReason === 'downgrade_blocked' || st.warningReason === 'e2ee_unavailable')
      if ((st.status === 'active' || (st.status === 'warning' && !allowPreEncryptWarning)) && !roomEncrypted) {
        call.e2ee = {
          ...EMPTY_VOICE_E2EE_STATE,
          status: 'negotiating',
          suite: st.suite,
          legacyPeers: st.legacyPeers,
        }
        changed()
        return
      }
      call.e2ee = st
      changed()
    }
    const tryAgain = comesBack(
      () => fetch(`${address.replace(/^ws/, 'http')}/rtc/validate`, { cache: 'no-store', signal: AbortSignal.timeout(3000) }).then((answer) => answer.status < 500),
      () => { const engine = (call.room as unknown as { engine?: { fullReconnectOnNext: boolean } } | null)?.engine; if (engine) engine.fullReconnectOnNext = true },
    )
    // The server opens the one-connection way in to iPhones only (server/host/listen.ts). Left to itself, the library tries
    // it first each time, and Firefox holds a page back after lines that failed: calls took a minute to come back.
    const roomOpts: RoomOptions = { singlePeerConnection: false, adaptiveStream: false, dynacast: true, disconnectOnPageLeave: true, stopLocalTrackOnUnpublish: false, reconnectPolicy: { nextRetryDelayInMs: (tried) => tryAgain(tried.retryCount, tried.elapsedMs) } }
    const serverRequiresMls = serverE2ee === VOICE_MLS_SUITE
    if (serverRequiresMls) {
      if (call.kit.isE2EESupported() && through.me && through.sendMls) {
        try {
          // Route LiveKit SFrame worker diagnostics through our own RoomEvent.EncryptionError handler
          // instead of emitting transient UDP-vs-WS epoch-boundary MissingKey notices as uncaught console.error.
          call.kit.setLogLevel(call.kit.LogLevel.silent, call.kit.LoggerNames.E2EE)
          keyProvider = await createLiveKitSFrameKeyProvider(call.kit, { wireFormat: 'raw' })
          // Re-check call ownership after async keyProvider init so overlapping/cancelled `enter()` calls never leak resources.
          if (!call.on || call.channel !== target || call.line !== through || myEnter !== enterSeq) {
            keyProvider.dispose()
            return
          }
          e2eeWorker = new Worker(new URL('../crypto/sframe-worker.ts', import.meta.url), { type: 'module' })
          roomOpts.encryption = { keyProvider, worker: e2eeWorker }
          const scope = voiceMlsScope(originBase, expectedRoom || target)
          const kp = keyProvider
          mlsController = new VoiceMlsController(through.me, scope, {
            send: (op) => {
              if (!call.on || call.channel !== target || call.line !== through) return false
              return through.sendMls?.(target, op) ?? false
            },
            onEpochKeys: async (snap) => {
              await kp.applyEpochKeys(snap, through.me ?? undefined, 250)
              if (connectedRoom && call.room === connectedRoom && connectedRoom.state === 'connected' && !sframeFailed) {
                if (!sframeEnabled) {
                  try {
                    await connectedRoom.setE2EEEnabled(true)
                    sframeEnabled = true
                    sframeFailed = false
                    // Re-publish state immediately for late-Welcome upgrades so UI never remains stuck on `negotiating`.
                    if (mlsController) publishVisibleE2eeState(mlsController.currentState)
                  } catch (err) {
                    await handleSframeEnableFailure(connectedRoom, err)
                    return
                  }
                }
                // Release media gate automatically once epoch keys arrive after an initial handshake timeout.
                if (call.e2eeGatePending) {
                  releaseMediaOnce(connectedRoom)
                }
              }
            },
            onStateChange: (st) => {
              publishVisibleE2eeState(st)
            },
            onUnreadable: () => through.check?.(),
            onRepaired: (words) => emitError('voice_web', new Error(`voice_keys: ${words} ${pageWords(through)}`)),
            onError: (reason, err) => {
              console.warn(`[voice-e2ee] ${reason}`, err)
              // Without its encryption this call can never open: say so now, not after the handshake deadline.
              if (reason === 'wasm_init_failed' && mlsController && call.mlsController === mlsController && call.on) {
                emitError('voice_web', new Error(`${VOICE_CRYPTO_UNAVAILABLE}: ${err instanceof VoiceCryptoMissingError ? 'missing' : 'not loaded'}`))
                call.seat.end(true)
              }
            },
          })
        } catch (err) {
          console.warn('[voice-e2ee] init failed; blocking media on MLS-required room', err)
          keyProvider?.dispose()
          keyProvider = null
          e2eeWorker?.terminate()
          e2eeWorker = null
          mlsController?.dispose()
          mlsController = null
          delete roomOpts.encryption
          sframeFailed = true
        }
      } else {
        // Server requires voice MLS (`e2eeSuite: VOICE_MLS_SUITE`) while this browser lacks Encoded
        // Transform or MLS signaling/identity is unavailable: fail closed immediately so plaintext
        // never leaks and raw ciphertext never reaches decoders.
        sframeFailed = true
      }
    }
    if (!call.on || call.channel !== target || call.line !== through || myEnter !== enterSeq) {
      keyProvider?.dispose()
      e2eeWorker?.terminate()
      mlsController?.dispose()
      return
    }

    // Explicit subscription (autoSubscribe: false) handles off-screen screens; disabling adaptiveStream ensures
    // viewers get full 1080p60 by default and manual quality switching (Source / 720p / 360p) is never overridden.
    const next = new MediaRoom(roomOpts)
    /** Whether the way in opened: a first connection that fails says Disconnected too. */
    let entered = false
    connectedRoom = next
    call.room = next
    call.roomTarget = target
    call.roomUrl = address
    call.e2eeGatePending = serverRequiresMls
    if (serverRequiresMls && sframeFailed) {
      blockUnavailableE2eeMedia(next)
    }
    call.e2eeWorker = e2eeWorker
    call.e2eeKeyProvider = keyProvider
    call.mlsController = mlsController
    if (mlsController) {
      void mlsController.start().catch((err) => console.warn('[voice-e2ee] mls start failed', err))
    }
    initialE2eeGateDone = !serverRequiresMls
    const subscribeWhenReady = (who: RemoteParticipant): void => {
      // Never subscribe remote tracks before the initial E2EE gate completes or when SFrame E2EE is
      // unavailable on a confirmed MLS room (prevents raw SFrame ciphertext from entering decoders).
      if (!initialE2eeGateDone || call.e2eeGatePending || call.e2ee.warningReason === 'e2ee_unavailable') return
      call.hearing.subscribeAs(who)
    }
    next
      .on(RoomEvent.EncryptionError, (err: Error, who?: Participant) => {
        if (call.room !== next) return
        console.warn('[voice-e2ee] sframe notice', who?.identity ?? 'local', err?.message ?? err)
        if (who && who !== next.localParticipant) call.mlsController?.cannotRead(who.identity, keyTroubleOf(err?.message ?? ''))
      })
      .on(RoomEvent.TrackSubscribed, call.people.arrived)
      .on(RoomEvent.TrackPublished, (publication: RemoteTrackPublication, who: RemoteParticipant) => {
        subscribeWhenReady(who)
        if (call.kit && (publication.source === call.kit.Track.Source.ScreenShare || publication.source === call.kit.Track.Source.ScreenShareAudio || publication.source === call.kit.Track.Source.Camera)) changed()
      })
      .on(RoomEvent.TrackUnpublished, (publication: RemoteTrackPublication) => {
        if (call.kit && (publication.source === call.kit.Track.Source.ScreenShare || publication.source === call.kit.Track.Source.ScreenShareAudio || publication.source === call.kit.Track.Source.Camera)) changed()
      })
      .on(RoomEvent.ParticipantConnected, (who: RemoteParticipant) => {
        if (call.room !== next) return
        const joined: LivePeer = { id: who.identity, name: who.name || who.identity }
        livePeers.set(who.identity, joined)
        call.mlsController?.setLivePeers(livePeers.keys())
        subscribeWhenReady(who)
        // Someone new learns what one watches, as the desktop app tells them.
        if (call.watching.watchesOthers()) call.watching.tellWatching()
        for (const handler of peerJoinHandlers) handler(joined)
        changed()
      })
      .on(RoomEvent.TrackUnsubscribed, call.people.left)
      .on(RoomEvent.ParticipantDisconnected, (who: RemoteParticipant) => {
        if (call.room !== next) return
        call.people.closePeer(who.identity)
        call.mlsController?.setLivePeers(livePeers.keys())
      })
      // Reliable data messages: soundbox SFX and room signals (e.g. recording transparency notices).
      .on(RoomEvent.DataReceived, (payload: Uint8Array, who?: RemoteParticipant, _kind?: unknown, topic?: string) => {
        if (!who || call.room !== next || !topic) return
        let said: unknown
        try { said = JSON.parse(new TextDecoder().decode(payload)) } catch { return }
        if (topic === 'sound') {
          for (const handler of soundHandlers) handler(who.identity, said)
        }
        if (topic === 'watch') {
          const list = said && typeof said === 'object' ? (said as { watching?: unknown }).watching : undefined
          const ids = Array.isArray(list) ? list.filter((one): one is string => typeof one === 'string') : []
          if (ids.length) viewers.set(who.identity, ids)
          else viewers.delete(who.identity)
          changed()
        }
        const listeners = signalHandlers.get(topic)
        if (listeners) for (const handler of listeners) handler(who.identity, said)
      })
      .on(RoomEvent.TrackMuted, (publication: { source?: unknown }, who: Participant) => {
        if (call.room !== next || !call.kit || who !== next.localParticipant) return
        if (publication.source !== call.kit.Track.Source.Microphone) return
        // A microphone that died: the media library mutes its track by itself. Nobody asked for it, and it is being taken again.
        if (!call.mics.micAlive()) return
        if (shouldIgnoreLocalTrackMutedEvent({
          ios,
          localMuteAgeMs: Date.now() - call.localMuteActionAt,
          alreadyMuted: call.muted,
          alreadyDeafened: call.deafened,
        })) return
        call.muted = true
        call.sending.applyTransmit()
        changed()
      })
      .on(RoomEvent.Reconnecting, () => {
        if (call.room !== next) return
        const now = Date.now()
        call.reconnectTimestamps = call.reconnectTimestamps.filter((ts) => now - ts <= 60_000)
        call.reconnectTimestamps.push(now)
        if (call.reconnectTimestamps.length >= 3 && navigator.onLine) {
          emitError('voice_web', new Error(`livekit_flapping: ${call.reconnectTimestamps.length}/60s`))
        }
        hold()
      })
      .on(RoomEvent.Reconnected, () => {
        if (call.room !== next) return
        held()
        call.people.syncLivePeers(next)
        call.mlsController?.setLivePeers(livePeers.keys())
        // Always re-announce server voice seat state & reset mic sender cache across ICE reconnects
        // even when media publishing/subscription is currently gated on E2EE convergence.
        if (call.line.online) call.seat.announce()
        call.lastMicSenderActive = null
        // Do NOT subscribe remote tracks or publish plaintext local tracks if ICE reconnected while
        // `enter()` is still awaiting the initial E2EE gate or while media is blocked on an MLS room.
        // If initial epoch keys arrived while LiveKit was reconnecting, enable SFrame and release now.
        if (!initialE2eeGateDone && mlsController && call.mlsController === mlsController && mlsController.currentSnapshot && !sframeFailed) {
          void (async () => {
            if (call.room !== next || sframeFailed) return
            if (!sframeEnabled) {
              try {
                await next.setE2EEEnabled(true)
                sframeEnabled = true
                sframeFailed = false
                publishVisibleE2eeState(mlsController.currentState)
              } catch (err) {
                await handleSframeEnableFailure(next, err)
                return
              }
            }
            releaseMediaOnce(next)
          })()
        } else if (initialE2eeGateDone && !call.e2eeGatePending && call.e2ee.warningReason !== 'e2ee_unavailable') {
          for (const who of next.remoteParticipants.values()) call.hearing.subscribeAs(who)
          if (call.watching.watchesOthers()) call.watching.tellWatching()
          void call.sending.publishAll().then(() => { call.sending.applyTransmit(); changed() })
        }
        changed()
      })
      .on(RoomEvent.Disconnected, (reason?: number) => {
        if (call.room !== next) return
        call.room = null
        call.roomTarget = null
        call.roomUrl = null
        teardownE2eeResources()
        livePeers.clear()
        viewers.clear()
        for (const id of [...peers.keys()]) call.people.closePeer(id)
        if (!call.on) return
        // Server-side room deletion (`DeleteRoom`): the room is gone, never hold or ask for a pass again.
        if (isRoomDeletedReason(reason, DisconnectReason?.ROOM_DELETED)) { call.seat.end(false); return }
        const expectedDisconnect = reason !== undefined && (
          reason === DisconnectReason?.CLIENT_INITIATED
          || reason === DisconnectReason?.DUPLICATE_IDENTITY
          || reason === DisconnectReason?.PARTICIPANT_REMOVED
          || reason === DisconnectReason?.ROOM_DELETED
        )
        if (entered && navigator.onLine && !expectedDisconnect) {
          emitError('voice_web', new Error(`disconnected: reason=${reason ?? 'unknown'}`))
        }
        // The room let go of us. Whether the call is over is the server's to say (removed, moved
        // to another device, the channel gone): until it does, the call is held and the way in
        // asked for again.
        // Never entered, it is asked for a little later: at once, each refusal would ask the next one in the same breath.
        if (!entered) { askAgain(through); return }
        hold()
        if (call.line.online) { call.mediaAsked = true; call.line.ask() }
      })
    try {
      await next.connect(address, token, { autoSubscribe: false })
      entered = true
      call.connectFails = 0
    } catch (error) {
      if (call.room !== next) return
      console.warn('[voice] the media server', error)
      call.room = null
      call.roomTarget = null
      call.roomUrl = null
      teardownE2eeResources()
      livePeers.clear()
      viewers.clear()
      askAgain(through)
      const msg = error instanceof Error ? error.message : String(error)
      const name = error instanceof Error ? error.name : ''
      if (call.connectFails >= 2 && navigator.onLine && !/Failed to fetch|NetworkError|AbortError/.test(`${name} ${msg}`)) {
        emitError('voice_web', new Error(`connect: ${msg}`))
      }
      return
    }
    if (call.room !== next || !call.on || call.channel !== target || call.line !== through) { void next.disconnect(false); return }
    call.people.syncLivePeers(next)
    call.mlsController?.setLivePeers(livePeers.keys())
    // On servers advertising voice MLS (`serverRequiresMls`), NEVER downgrade to plaintext on a
    // slow handshake: wait up to 10s for initial X-Wing epoch keys and hold SFrame enabled fail-closed
    // while the controller watchdog retries. Older pre-MLS servers omit `e2ee` on `media` and connect
    // directly over honest `TLS / DTLS` (`status: 'off'`) with zero timeout delay or silent fallback.
    if (serverRequiresMls && sframeFailed) {
      call.e2eeGatePending = false
      initialE2eeGateDone = true
      blockUnavailableE2eeMedia(next)
      held()
      changed()
      return
    }
    if (mlsController && call.mlsController === mlsController) {
      const mlsReady = await mlsController.waitForInitialEpoch(10_000)
      if (call.room !== next || !call.on || call.channel !== target || call.line !== through) { void next.disconnect(false); return }
      if (!mlsReady) {
        // Do NOT release the media gate or publish/subscribe under a missing SFrame key: trigger one
        // clean resync first, then surface an explicit warning (`downgrade_blocked`) with a bounded
        // 20s terminal handshake timeout (30s total) so a stalled Delivery Service never traps the user.
        console.warn('[voice-e2ee] initial MLS epoch still pending after 10s; keeping media gated with 20s terminal deadline')
        mlsController.resync()
        call.e2ee = {
          ...EMPTY_VOICE_E2EE_STATE,
          status: 'warning',
          suite: VOICE_MLS_SUITE,
          warningReason: 'downgrade_blocked',
        }
        clearE2eeGateTimer()
        const giveUp = (): void => {
          e2eeGateTimer = null
          if (call.room !== next || !call.on || mediaReleased || sframeFailed) return
          // No keys can come while the network is away: the call is held as any other, and the wait starts again once back.
          if (!call.line.online || call.resuming || !navigator.onLine) { e2eeGateTimer = setTimeout(giveUp, 20_000); return }
          console.warn('[voice-e2ee] MLS handshake timed out after 30s; ending gated call cleanly')
          emitError('voice_web', new Error(`mls_handshake_timeout: ${mlsController?.handshakeReport ?? 'no controller'}`))
          call.seat.end(true)
        }
        e2eeGateTimer = setTimeout(giveUp, 20_000)
        held()
        changed()
        return
      }
      if (!sframeEnabled) {
        try {
          await next.setE2EEEnabled(true)
          sframeEnabled = true
          sframeFailed = false
          publishVisibleE2eeState(mlsController.currentState)
        } catch (err) {
          await handleSframeEnableFailure(next, err)
          return
        }
      }
      // Re-check call ownership after async E2EE toggle so a leave/switch mid-toggle never starts samplers or publishes tracks.
      if (call.room !== next || !call.on || call.channel !== target || call.line !== through || sframeFailed) {
        if (!sframeFailed) void next.disconnect(false)
        return
      }
    }
    if (unavailableRoom === next && call.e2ee.warningReason === 'e2ee_unavailable') {
      // SFrame E2EE is unavailable or failed to initialize in a confirmed MLS room: stay fail-closed
      // with local publishing and remote subscriptions blocked while surfacing `e2ee_unavailable`.
      call.e2eeGatePending = false
      initialE2eeGateDone = true
      held()
      changed()
      return
    }
    releaseMediaOnce(next)
  }

  const handleMls = (through: Line, target: string, op: MlsServerOp): void => {
    if (!call.on || call.line !== through || call.channel !== target) return
    if (call.mlsController) {
      call.mlsController.handleServerOp(op)
    } else if (call.room && call.e2ee.warningReason !== 'e2ee_unavailable') {
      // Server sent MLS signaling without an active local SFrame engine: fail closed immediately so
      // plaintext never leaks and raw SFrame ciphertext never reaches decoders.
      blockUnavailableE2eeMedia(call.room)
    }
  }

  net.on((message) => {
    // What the server says of its rooms counts only while we are in one of them.
    if (call.line !== placeLine) return
    if (message.t === 'media') void enter(message.url, message.token, message.channel, placeLine, message.e2eeSuite)
    else if (message.t === 'mls') {
      const { t: _t, channel, ...op } = message
      handleMls(placeLine, channel, op)
    } else if (message.t === 'channels') {
      // Our channel was deleted under us: the server already took us out.
      if (call.on && !hasVoiceChannel(message.channels, call.channel)) call.seat.end(false)
    } else if (message.t === 'room_kicked') {
      // Kicked or banned from the voice room: drop cleanly without attempting a ghost reconnect.
      if (call.on && call.channel === message.channel) call.seat.end(false)
    } else if (message.t === 'error') {
      if (message.code === 'call_full' || message.code === 'no_media' || message.code === 'call_moved') call.seat.end(false)
      // The room refused us on the way in (a key we lack, a ban, no guests), not a message of ours another room refused (it has its nonce).
      else if ((message.code === 'private_room' || message.code === 'banned_room' || message.code === 'no_guests') && call.on && !call.room && !message.nonce) call.seat.end(true)
      else if (message.code === 'bad' && call.on && call.mediaAsked) {
        // Our server-side voice seat expired just before `media` was requested: reclaim the seat cleanly.
        call.mediaAsked = false
        call.seat.announce()
      } else if (message.code === 'slow_down' && call.on && call.mediaAsked) {
        call.mediaAsked = false
        askAgain(placeLine)
      }
    } else if (message.t === 'welcome') {
      if (!call.on) { call.seat.again(placeLine); return }
      // The server lost sight of us (its connection dropped, or it restarted): say where we are
      // again. The room, if the way to it held, goes on as it was.
      if (!hasVoiceChannel(message.channels, call.channel)) { call.seat.end(false); return }
      call.seat.again(placeLine)
      for (const peer of peers.values()) call.hearing.applyListen(peer)
    }
  })
  // Being turned away, or leaving the server, ends the call; a dropped connection does not.
  net.onStatus((status) => {
    if ((status === 'refused' || status === 'idle') && call.line === placeLine) call.seat.end(false)
  })

  return { enter, handleMls }
}
