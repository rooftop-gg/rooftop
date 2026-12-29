import type { Room } from 'livekit-client'
import { screenLayers } from '../../../../shared/screen-quality'
import { CAM_LAYERS, CAM_PRESETS } from './camera'
import { canEncodeAv1, formatPerfEncInit } from './codecs'
import { screenKeeps } from './quality'
import type { Call, Voice } from './types'

/**
 * How a voice is sent: one channel, in both ears of whoever listens, whatever the device gives;
 * desktop uses 96 kbps mono Opus with RED; iOS Safari/WKWebView uses 48 kbps mono Opus with RED
 * disabled to avoid WebKit packetizer jitter/crackling on constrained mobile audio threads.
 */
const EXPECTED_PUBLISH_ABORT = /NOT_ALLOWED|no permission to publish|cancelled publication|publication cancelled|aborted/i

/** True when a LiveKit `publishTrack` rejection is a benign local teardown/permission race rather than a voice bug. */
export function shouldSuppressPublishError(
  message: string,
  state: { roomStillConnected: boolean; trackEnded: boolean },
): boolean {
  if (!state.roomStillConnected || state.trackEnded) return true
  return EXPECTED_PUBLISH_ABORT.test(message)
}

export function buildMicPublishOptions(ios: boolean, channelBitrate?: number) {
  const defaultBitrate = ios ? 48_000 : 96_000
  const maxBitrate = typeof channelBitrate === 'number' && Number.isFinite(channelBitrate)
    ? Math.max(8_000, Math.min(384_000, Math.round(channelBitrate)))
    : defaultBitrate
  return {
    forceStereo: false,
    audioPreset: { maxBitrate, priority: 'high' as const },
    dtx: false,
    red: !ios,
  }
}

/** What we send: the microphone let through or held back, and each track told to the room once. */
export const openSending = (call: Call) => {
  const { ios, settings, emitTelemetry, emitError } = call

  // On iOS, native hardware VoiceProcessingIO gates open-mic speech cleanly; toggling `track.enabled`
  // from a 20 ms JS AudioContext meter causes CoreAudio pops/crackling. Explicit Mute, Deafen, and
  // Push-To-Talk (`mode === 'ptt'`) still gate `track.enabled` directly.
  const live = (): boolean => call.on && !!call.mic && !call.e2eeGatePending && call.e2ee.warningReason !== 'e2ee_unavailable' && !call.muted && !call.mute.isDeaf() && (settings.mode === 'voice' ? !call.ptmHeld && (ios || call.gateOpen) : call.pttHeld)

  let micSyncGen = 0

  const needsMicRecovery = (): boolean =>
    call.mic ? !call.mics.micAlive() : call.micLostForeground

  const syncMicSenderActive = (): void => {
    const wantActive = !call.e2eeGatePending && call.e2ee.warningReason !== 'e2ee_unavailable' && !call.muted && !call.mute.isDeaf()
    const micPub = call.kit ? [...call.room?.localParticipant.trackPublications.values() ?? []].find((one) => one.source === call.kit!.Track.Source.Microphone) : undefined
    if (!wantActive) call.localMuteActionAt = Date.now()
    const gen = ++micSyncGen
    const applySenderActive = (): void => {
      if (gen !== micSyncGen || !call.on) return
      const activeNow = !call.e2eeGatePending && call.e2ee.warningReason !== 'e2ee_unavailable' && !call.muted && !call.mute.isDeaf()
      const sender = micPub?.track?.sender
      if (!sender) return
      if (call.lastMicSenderActive === activeNow) return
      const params = sender.getParameters()
      if (!params.encodings?.length) return
      let changedEnc = false
      for (const enc of params.encodings) {
        if (enc.active !== activeNow) { enc.active = activeNow; changedEnc = true }
      }
      call.lastMicSenderActive = activeNow
      if (changedEnc) void sender.setParameters(params).catch(() => { call.lastMicSenderActive = null })
    }
    if (micPub) {
      if (!wantActive && !micPub.isMuted) {
        void micPub.mute().catch(() => undefined).finally(applySenderActive)
        return
      }
      if (wantActive && micPub.isMuted) {
        void micPub.unmute().catch(() => undefined).finally(() => {
          if (gen === micSyncGen && call.on && !call.muted && !call.mute.isDeaf()) {
            for (const track of call.mic?.getAudioTracks() ?? []) track.enabled = live()
          }
          applySenderActive()
        })
        return
      }
    }
    applySenderActive()
  }

  const applyTransmit = (): void => {
    for (const track of call.mic?.getAudioTracks() ?? []) track.enabled = live()
    syncMicSenderActive()
  }

  const publishingTracks = new WeakMap<Room, WeakSet<MediaStreamTrack>>()

  /** What we send, by what it is: the room is told once per track, and again if we come back to it. */
  const publish = async (track: MediaStreamTrack | undefined, what: 'mic' | 'cam' | 'screen' | 'screenSound'): Promise<void> => {
    const targetRoom = call.room
    if (!track || !targetRoom || !call.kit || targetRoom.state !== 'connected' || call.e2eeGatePending || call.e2ee.warningReason === 'e2ee_unavailable') return
    const { Track } = call.kit
    const local = targetRoom.localParticipant
    let roomPublishing = publishingTracks.get(targetRoom)
    if (roomPublishing?.has(track)) return
    if ([...local.trackPublications.values()].some((publication) => publication.track?.mediaStreamTrack === track)) return
    if (!roomPublishing) {
      roomPublishing = new WeakSet<MediaStreamTrack>()
      publishingTracks.set(targetRoom, roomPublishing)
    }
    roomPublishing.add(track)
    try {
      if (what === 'mic') {
        call.lastMicSenderActive = null
        await local.publishTrack(track, { source: Track.Source.Microphone, name: 'mic', ...buildMicPublishOptions(ios, call.channelBitrate) })
        // The media library switches a track on when it takes it: without this, a muted mic or a
        // push-to-talk key not held still sends everything, until the next press.
        applyTransmit()
      }
      else if (what === 'cam') {
        const preset = CAM_PRESETS[settings.camQuality] ?? CAM_PRESETS['720']
        const hwAv1 = await canEncodeAv1(preset.width, preset.height, preset.fps, preset.bitrate, true)
        await local.publishTrack(track, {
          source: Track.Source.Camera,
          name: 'cam',
          simulcast: true,
          ...(hwAv1 ? { videoCodec: 'av1', scalabilityMode: 'L1T3', backupCodec: { codec: 'h264' } } : {}),
          videoSimulcastLayers: CAM_LAYERS.map(([width, height, rate, fps]) => new call.kit!.VideoPreset(width, height, rate, fps, 'medium')),
          videoEncoding: { maxBitrate: preset.bitrate, maxFramerate: preset.fps, priority: 'medium' },
        })
      }
      // A game moves: it keeps its frames and gives up sharpness first (GPU AV1 when hardware-accelerated, else H.264).
      // Text and code stand still: hardware AV1 Screen Content Coding keeps colored letters razor-sharp when available,
      // and falls back to H.264 instead of burning CPU on software libaom AV1.
      else if (what === 'screen') {
        // The chosen size and frame rate in simulcast layers (shared/screen-quality.json): with hardware encoding
        // multiple layers are sent so each viewer picks theirs; without hardware encoding a single 30fps layer avoids
        // double CPU encoding.
        const choice = call.quality.screenChoice()
        const own = track.getSettings?.() ?? {}
        const layers = screenLayers(choice.size, choice.fps, call.hardwareEncoder, call.screenSource || own.height || 0)
        const top = layers[layers.length - 1]!
        const aspect = own.width && own.height ? own.width / own.height : 16 / 9
        const wide = (height: number): number => Math.round((height * aspect) / 2) * 2
        const useAv1 = await canEncodeAv1(wide(top.height), top.height, top.fps, top.kbps * 1000, true)
        const simulcast = layers.length > 1
        await local.publishTrack(track, {
          source: Track.Source.ScreenShare,
          name: 'screen',
          simulcast,
          ...(simulcast
            ? { screenShareSimulcastLayers: layers.slice(0, -1).map((layer) => new call.kit!.VideoPreset(wide(layer.height), layer.height, layer.kbps * 1000, layer.fps, 'medium')) }
            : {}),
          videoCodec: useAv1 ? 'av1' : 'h264',
          ...(useAv1 ? { scalabilityMode: 'L1T3', backupCodec: { codec: 'h264' } } : {}),
          degradationPreference: screenKeeps(call.quality.screenHint()),
          screenShareEncoding: { maxBitrate: top.kbps * 1000, maxFramerate: top.fps, priority: 'medium' },
        })
        call.sentLayers = layers
        call.sentWith = choice
        emitTelemetry('perf_stream_enc_init', formatPerfEncInit(useAv1 ? 'av1' : 'h264', useAv1 || call.hardwareEncoder, layers.length, top.height, top.fps))
        // Viewers learn what they may pick, also when the screen goes out only once the room is reached.
        call.seat.announce()
      }
      else {
        await local.publishTrack(track, {
          source: Track.Source.ScreenShareAudio,
          name: 'screen-sound',
          forceStereo: true,
          audioPreset: { maxBitrate: 128_000, priority: 'high' },
          dtx: false,
          red: false,
        })
      }
    } catch (error) {
      console.warn('[voice] send', what, error)
      const msg = error instanceof Error ? error.message : String(error)
      const roomStillConnected = call.room === targetRoom && targetRoom.state === 'connected'
      const trackEnded = track.readyState === 'ended'
      if (!shouldSuppressPublishError(msg, { roomStillConnected, trackEnded })) {
        const tag = what === 'screen' || what === 'screenSound' ? 'stream_web' : 'voice_web'
        emitError(tag, new Error(`publish(${what}): ${msg}`))
      }
    } finally {
      roomPublishing.delete(track)
    }
  }

  const unpublish = (stream: MediaStream | null): void => {
    for (const track of stream?.getTracks() ?? []) {
      // Ours to stop: the room only forgets it.
      try { void call.room?.localParticipant.unpublishTrack(track, false) } catch { /* not sent yet */ }
    }
  }

  /** Everything open is sent: on entering the room, and on coming back to it. */
  const publishAll = async (): Promise<void> => {
    await publish(call.mic?.getAudioTracks()[0], 'mic')
    await publish(call.camera?.getVideoTracks()[0], 'cam')
    await publish(call.display?.getVideoTracks()[0], 'screen')
    await publish(call.display?.getAudioTracks()[0], 'screenSound')
  }

  const setBitrate: Voice['setBitrate'] = (bps) => {
    if (typeof bps !== 'number' || !Number.isFinite(bps)) return
    const clamped = Math.max(8_000, Math.min(384_000, Math.round(bps)))
    if (call.channelBitrate === clamped) return
    call.channelBitrate = clamped
    const micPub = call.kit ? [...call.room?.localParticipant.trackPublications.values() ?? []].find((one) => one.source === call.kit!.Track.Source.Microphone) : undefined
    const sender = micPub?.track?.sender
    if (sender) {
      const params = sender.getParameters()
      if (params.encodings?.length) {
        for (const enc of params.encodings) enc.maxBitrate = clamped
        void sender.setParameters(params).catch(() => undefined)
      }
    }
  }

  return { live, needsMicRecovery, applyTransmit, publish, unpublish, publishAll, setBitrate }
}
