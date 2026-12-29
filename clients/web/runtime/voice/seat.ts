import { EMPTY_VOICE_E2EE_STATE } from '../../../../shared/mls'
import { announceLayers } from '../../../../shared/screen-quality'
import { safeCloseAudioContext } from './audio'
import { loadKit } from './kit'
import type { Call, Line } from './types'

/** In a call and out of it, and where we are said to the line. */
export const openSeat = (call: Call) => {
  const { placeLine, peers, livePeers, viewers, ios, changed, emitTelemetry, reportDeviceOpenError } = call

  /** We walked in while the server was away (an update, a cut): it is told that we enter as soon as it is back. */
  let stillToEnter = false
  /** Where we left the call while the server was away: until told, it keeps our seat for us. */
  let stillToLeave: Line | null = null

  /** Where we are and how we sound. Only walking in (`entering`) takes the call from another device of ours. */
  const announce = (walkingIn = false): void => {
    const entering = walkingIn || stillToEnter
    stillToEnter = entering && call.on && !call.line.online
    call.line.tell(call.on && call.channel ? { target: call.channel, muted: call.muted || call.micTaken || (!call.mic && call.micLostForeground), deafened: call.deafened, ...(call.mic || call.micOpening ? {} : { listen: true }), ...(call.camera ? { cam: true } : {}), ...(call.display || call.switching ? { screen: true, ...(call.sentLayers.length ? { layers: announceLayers(call.sentLayers) } : {}) } : {}), ...(call.allowVoiceInClips ? {} : { noClips: true as const }), ...(call.localRecording ? { recording: true as const } : {}), ...(entering ? {} : { resume: true }) } : null)
  }

  async function join(target: string, through: Line = placeLine, options?: { listen?: boolean; bitrate?: number; muted?: boolean; deafened?: boolean }): Promise<void> {
    if (call.on && call.channel === target && call.line === through) return
    // One call at a time: walking into another channel, or a friend's call, immediately cancels any prior call or pending join.
    if (call.on) end(true)
    const myJoinGen = ++call.joinGen
    call.channelBitrate = typeof options?.bitrate === 'number' && Number.isFinite(options.bitrate)
      ? Math.max(8_000, Math.min(384_000, Math.round(options.bitrate)))
      : undefined
    // Nobody talks in AFK or when joining as a silent spectator: the microphone stays closed.
    const away = through.silent(target) || !!options?.listen
    const startDeaf = !!options?.deafened
    const startMuted = away || startDeaf || !!options?.muted
    const joinChoiceGen = call.micChoiceGen
    // On iOS, do not create an AudioContext ahead of getUserMedia (only open on demand for boosts/self-test).
    if (!ios) call.meters.prepare()
    // Pre-fetch livekit-client and ask the server for our media pass immediately so mic capture
    // and LiveKit WebRTC handshake run in parallel instead of serially.
    if (!call.kit) void loadKit().then((m) => { call.kit ??= m }).catch(() => undefined)
    call.callGen += 1
    call.micLostForeground = false
    call.fgMicRecoverAttempts = 0
    call.fgMicRecoverWindowAt = 0
    call.audioTxSilentReported = false
    call.reconnectTimestamps = []
    call.probe.resetMicProbeState(true)
    call.channel = target
    call.joinedAt = Date.now()
    call.line = through
    call.on = true
    call.muted = startMuted
    call.deafened = startDeaf
    call.mutedBeforeDeafen = startDeaf ? (away || !!options?.muted) : false
    call.micOpening = !away
    call.sending.applyTransmit()
    announce(true)
    call.meters.startMeter()
    changed()

    if (away) return
    const openRun = (async (): Promise<void> => {
      let opened: Awaited<ReturnType<typeof call.capture.openMic>> | null = null
      try {
        opened = await call.capture.openMic()
        if (myJoinGen !== call.joinGen || !call.on || call.channel !== target || call.line !== through || call.mic) {
          opened.stop()
          return
        }
        call.micError = ''
      } catch (error) {
        if (myJoinGen !== call.joinGen || !call.on || call.channel !== target || call.line !== through) return
        const name = (error as { name?: string })?.name ?? ''
        const msg = error instanceof Error ? error.message : String(error)
        call.micError = /NotAllowed|Permission|Security/i.test(`${name} ${msg}`) ? 'denied' : 'missing'
        emitTelemetry('mic_open_failed', call.micError)
        reportDeviceOpenError('mic', error)
        console.warn('[voice] no microphone: listening', error)
        call.micOpening = false
        call.muted = true
        announce()
        changed()
        return
      }
      call.micOpening = false
      call.mic = opened.stream
      call.stopMic = opened.stop
      call.micWasTaken = opened.taken
      call.mics.recordOpenedMic(opened, true)
      void call.mics.defaultInput().then((d) => { if (myJoinGen === call.joinGen) call.lastDefault = d }).catch(() => undefined)
      call.check.stopTest()
      call.meters.meterMic()
      call.sending.applyTransmit()
      if (call.room && call.room.state === 'connected') {
        await call.sending.publish(call.mic.getAudioTracks()[0], 'mic')
      }
      // If the user explicitly changed their mic OR DeepFilterNet3 flagged overload/failure while
      // openMic() was finishing, immediately reconcile via swapMic().
      if (myJoinGen === call.joinGen && call.on && (joinChoiceGen !== call.micChoiceGen || (call.noiseTrouble && opened.usedAi))) {
        void call.mics.swapMic()
      }
      changed()
    })()
    call.micOpenPromise = openRun
    try { await openRun } finally { if (call.micOpenPromise === openRun) call.micOpenPromise = null }
  }

  /** Out of the call. `tell`: say so to the server (it already knows when it took us out). */
  function end(tell: boolean): void {
    call.joinGen += 1
    call.micOpening = false
    call.micOpenPromise = null
    call.micBackPromise = null
    stillToEnter = false
    if (call.resumeTimer) clearTimeout(call.resumeTimer)
    call.resumeTimer = null
    call.resuming = false
    if (!call.on) return
    call.health.stopPerfSampler()
    call.sharing.unshare(false)
    void call.cam.setCamera(false, false)
    call.on = false
    call.channel = null
    call.joinedAt = null
    call.roomTarget = null
    call.roomUrl = null
    call.mediaAsked = false
    call.connectFails = 0
    call.audioTxSilentReported = false
    call.reconnectTimestamps = []
    const before = call.room
    call.room = null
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
    call.watched.clear()
    call.keptScreens.clear()
    for (const id of [...peers.keys()]) call.people.closePeer(id)
    call.callGen += 1
    call.micSwapGen += 1
    call.stopMic?.()
    call.stopMic = null
    call.micWasTaken = null
    call.micTaken = false
    call.micLostForeground = false
    call.fgMicRecoverAttempts = 0
    call.fgMicRecoverWindowAt = 0
    call.mic = null
    call.micLabel = ''
    call.activeMicDeviceId = ''
    call.activeMicGroupId = ''
    call.activeMicLabel = ''
    call.probe.resetMicProbeState(true)
    call.deafened = false
    call.serverDeafened = false
    call.channelBitrate = undefined
    call.muted = false
    call.mutedBeforeDeafen = false
    call.localRecording = false
    call.blocked = false
    call.micCopy?.stop()
    call.micCopy = null
    call.micLevel = null
    call.check.stopTest()
    safeCloseAudioContext(call.context)
    call.context = null
    if (call.meter) clearInterval(call.meter)
    call.meter = null
    if (call.gateTimer) clearInterval(call.gateTimer)
    call.gateTimer = null
    call.gateOpen = false
    call.iosLocalMicDb = -100
    call.iosStatsAt = 0
    call.iosStatsInFlight = false
    call.speaking = false
    if (tell && call.line.online) call.line.tell(null)
    else if (tell) stillToLeave = call.line
    call.line = placeLine
    changed()
  }

  /** The server is back: it is told where we are now, or that we left. */
  const again = (through: Line): void => {
    const left = stillToLeave === through
    if (left) stillToLeave = null
    if (call.on && call.line === through) {
      announce()
      call.mlsController?.signallingBack()
    } else if (left) through.tell(null)
  }

  return { announce, join, end, again }
}
