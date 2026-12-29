import { openAudioContext, prepareCaptureSession, safeCloseAudioContext, safeResumeAudioContext } from './audio'
import { DEVICES_KEY, keep } from './kept'
import { cleanMicLabel, GENERIC_MIC_LABEL_RE, normalizeMicMatchKey } from './mic-names'
import { loadDfnBundle } from './noise'
import type { Call, OpenedMic, VoiceSettings } from './types'

/**
 * Build `getUserMedia` audio constraints.
 * On iOS Safari / WKWebView, forcing `sampleRate: 48_000`, `sampleSize: 16`, or `latency: 0.01`
 * fights iOS `VoiceProcessingIO` and Bluetooth HFP (16/24 kHz) buffer sizing and causes mic
 * crackling; let iOS negotiate its native hardware rate and IO buffer duration.
 */
export function buildMicConstraints(
  settings: Pick<VoiceSettings, 'echo' | 'noise' | 'gain'>,
  useAi: boolean,
  ios: boolean,
): MediaTrackConstraints & { latency?: ConstrainDouble } {
  if (ios) {
    return {
      channelCount: 1,
      echoCancellation: settings.echo,
      noiseSuppression: settings.noise !== 'off',
      autoGainControl: settings.gain,
    }
  }
  return {
    channelCount: 1,
    sampleRate: { ideal: 48_000 },
    sampleSize: { ideal: 16 },
    latency: { ideal: 0.01 },
    echoCancellation: settings.echo,
    noiseSuppression: settings.noise === 'browser' || (settings.noise === 'ai' && !useAi),
    autoGainControl: settings.gain,
  }
}

/**
 * Open the system default microphone with preferred constraints, retrying plain `{ audio: true }`
 * when a browser/route (notably iOS WebKit / Bluetooth HFP) rejects constraints with
 * `OverconstrainedError` or `TypeError`. Never falls back on permission denial or missing hardware.
 */
export async function openDefaultMicStream(
  mediaDevices: Pick<MediaDevices, 'getUserMedia'>,
  audio: MediaTrackConstraints,
): Promise<MediaStream> {
  try {
    return await mediaDevices.getUserMedia({ audio })
  } catch (error) {
    const name = (error as { name?: string })?.name ?? ''
    if (name === 'OverconstrainedError' || name === 'TypeError') {
      return await mediaDevices.getUserMedia({ audio: true })
    }
    throw error
  }
}

/**
 * Open a specific microphone (`exactDeviceId`) with preferred constraints, retrying plain
 * `{ audio: { deviceId: { exact } } }` when a browser/driver rejects `sampleRate`/`latency`/DSP
 * constraints with `OverconstrainedError` or `TypeError`. Never falls back to a different device.
 */
export async function openMicStreamForDevice(
  mediaDevices: Pick<MediaDevices, 'getUserMedia'>,
  audio: MediaTrackConstraints,
  exactDeviceId: string,
): Promise<MediaStream> {
  try {
    return await mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: exactDeviceId } } })
  } catch (error) {
    const name = (error as { name?: string })?.name ?? ''
    if (name === 'OverconstrainedError' || name === 'TypeError') {
      return await mediaDevices.getUserMedia({ audio: { deviceId: { exact: exactDeviceId } } })
    }
    throw error
  }
}

/** Expected OS/tab background mic suspension (`hidden=true`) recovers silently via `micWatch()`. */
export function shouldReportMicTrackEnded(inCall: boolean, hidden: boolean): boolean {
  return inCall && !hidden
}

/** The microphone opened: the one chosen, else the system's, through the noise suppression. */
export const openCapture = (call: Call) => {
  const { devices, ios, phone, settings, changed, emitError } = call

  /** The capture as chosen, rebinding by label if deviceId rotated, else OS default. */
  const capture = async (ai: boolean, exactDeviceId?: string): Promise<{ stream: MediaStream; how: 'saved' | 'rebound' | 'comms' | 'default' }> => {
    const audio = buildMicConstraints(settings, ai, ios)
    if (exactDeviceId) {
      // Strict exact-device open with constraint fallback only (never falls back to OS default
      // so an unplugged candidate never silently replaces the live call mic).
      const stream = await openMicStreamForDevice(navigator.mediaDevices, audio, exactDeviceId)
      return { stream, how: 'saved' }
    }
    const snapChoiceGen = call.micChoiceGen
    const wantedInput = devices.input
    const wantedInputLabel = devices.inputLabel
    if (wantedInput) {
      try {
        const stream = await openMicStreamForDevice(navigator.mediaDevices, audio, wantedInput)
        return { stream, how: 'saved' }
      } catch {
        // USB re-plug / OS reboot can rotate Chromium's deviceId: try rebinding ONLY on a unique,
        // non-generic hardware label match (never overwrite on generic "USB Audio Device" labels).
        const wantedLabel = normalizeMicMatchKey(wantedInputLabel)
        if (wantedLabel && !GENERIC_MIC_LABEL_RE.test(wantedLabel)) {
          const all = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[])
          const matches = all.filter(
            (d) =>
              d.kind === 'audioinput'
              && d.deviceId
              && d.deviceId !== 'default'
              && d.deviceId !== 'communications'
              && normalizeMicMatchKey(d.label) === wantedLabel,
          )
          const matched = matches.length === 1 ? matches[0] : undefined
          if (matched) {
            try {
              const stream = await openMicStreamForDevice(navigator.mediaDevices, audio, matched.deviceId)
              // Never overwrite a newer user selection that committed while we were awaiting.
              if (snapChoiceGen === call.micChoiceGen && devices.input === wantedInput) {
                devices.input = matched.deviceId
                devices.inputLabel = cleanMicLabel(matched.label)
                keep(DEVICES_KEY, devices)
              }
              return { stream, how: 'rebound' }
            } catch { /* fall through to default */ }
          }
        }
      }
    }
    // System default mode faithfully follows the OS default device (never overrides it with a stale
    // Windows Communications role); if the user's real mic is another device, probeOtherMics surfaces it.
    const stream = await openDefaultMicStream(navigator.mediaDevices, audio)
    return { stream, how: 'default' }
  }

  /** The mic as sent: the capture, through DeepFilterNet3 when chosen. Its label is the device's. */
  const openMic = async (exactDeviceId?: string): Promise<OpenedMic> => {
    prepareCaptureSession()
    // On iOS, always use Apple's hardware VoiceProcessingIO rather than a WASM AudioWorklet.
    const ai = !ios && settings.noise === 'ai' && !call.noiseTrouble
    const openChoiceGen = call.micChoiceGen
    const openWantedInput = devices.input
    const plain = async (cap: { stream: MediaStream; how: 'saved' | 'rebound' | 'comms' | 'default' }): Promise<OpenedMic> => {
      const { stream: raw, how } = cap
      const rawTrack = raw.getAudioTracks()[0]
      const trackSettings = rawTrack?.getSettings?.() ?? {}
      const label = rawTrack?.label ?? ''
      if (!exactDeviceId && openChoiceGen === call.micChoiceGen && openWantedInput && devices.input === openWantedInput && how === 'saved' && label) {
        const cleaned = cleanMicLabel(label)
        if (cleaned && devices.inputLabel !== cleaned) {
          devices.inputLabel = cleaned
          keep(DEVICES_KEY, devices)
        }
      }
      let intentionalStop = false
      // A phone gives the microphone back only to the page in front: coming back opens it again (micWatch). On a
      // computer the page is often behind a game: it is taken again at once.
      const awaited = (): boolean => document.hidden && phone
      // Recover both background track loss (visibilitychange) and foreground iOS CallKit / route kills.
      rawTrack?.addEventListener('ended', () => {
        if (intentionalStop) return
        if (shouldReportMicTrackEnded(call.on, document.hidden)) {
          emitError('voice_web', new Error(`mic_track_ended: hidden=${document.hidden}`))
        }
        if (document.hidden) call.mics.micWatch()
        if (awaited()) return
        if (call.on && call.mic && !call.mics.micAlive()) {
          const snapCallGen = call.callGen
          const scheduleRetry = (): void => {
            const now = Date.now()
            if (now - call.fgMicRecoverWindowAt > 15_000) {
              call.fgMicRecoverWindowAt = now
              call.fgMicRecoverAttempts = 0
            }
            // Never fight an active hold/deafen or spin indefinitely when OS audio rejects capture:
            // cap at 2 backed-off retries per 15 s window, then park in recoverable listening state
            // while preserving the user's mute intent so CallKit activation can auto-recover.
            if (call.mute.isDeaf() || call.fgMicRecoverAttempts >= 2) {
              call.mics.dropDeadMic()
              return
            }
            call.fgMicRecoverAttempts += 1
            const delayMs = call.fgMicRecoverAttempts === 1 ? 250 : 1000
            setTimeout(() => {
              if (!call.on || snapCallGen !== call.callGen || awaited()) return
              if (!call.mic || call.mics.micAlive()) return
              if (call.mute.isDeaf()) {
                call.mics.dropDeadMic()
                return
              }
              void call.mics.swapMic().catch(() => {
                if (!call.on || snapCallGen !== call.callGen || awaited()) return
                if (!call.mic || call.mics.micAlive()) return
                scheduleRetry()
              })
            }, delayMs)
          }
          scheduleRetry()
        }
      })
      return {
        stream: raw,
        label,
        deviceId: trackSettings.deviceId ?? '',
        groupId: trackSettings.groupId ?? '',
        how,
        usedAi: false,
        stop: () => { intentionalStop = true; for (const track of raw.getTracks()) track.stop() },
        taken: () => rawTrack?.readyState === 'ended',
      }
    }
    const cap = await capture(ai, exactDeviceId)
    if (!ai) return plain(cap)
    const given = await plain(cap)
    // What the AI could not do, the standard suppression does: the capture is opened again with it.
    const instead = async (why: 'overload' | 'failed', error?: unknown): Promise<OpenedMic> => {
      console.warn(`[voice] DeepFilterNet3 ${why}, the standard suppression stands in`, error ?? '')
      call.noiseTrouble = why
      given.stop()
      return plain(await capture(false, exactDeviceId))
    }
    let dfnCtx: AudioContext | null = null
    try {
      const [{ createDeepFilterNetAudioWorklet, DEEPFILTERNET_SAMPLE_RATE }, worklet, wasm, model] = await loadDfnBundle()
      const ctx = openAudioContext(DEEPFILTERNET_SAMPLE_RATE)
      dfnCtx = ctx
      // Started without a press (a call resumed after a reload), it may stay suspended: then the standard suppression rather than silence.
      await Promise.race([safeResumeAudioContext(ctx), new Promise((resolve) => setTimeout(resolve, 400))])
      if (ctx.state !== 'running') { safeCloseAudioContext(ctx); dfnCtx = null; given.stop(); return plain(await capture(false, exactDeviceId)) }
      // Until the network is loaded the voice goes through as it is; a computer that cannot keep up hands over to the standard suppression.
      const attenDb = 70
      const filter = await createDeepFilterNetAudioWorklet(ctx, {
        moduleUrl: worklet.default, wasmUrl: wasm.default, modelUrl: model.default,
        speechAttenuationDb: 25,
        pauseAttenuationDb: attenDb,
        onOverload: () => { if (call.noiseTrouble) return; call.noiseTrouble = 'overload'; console.warn('[voice] DeepFilterNet3 cannot keep up'); void call.mics.swapMic().then(changed) },
      })
      filter.ready.catch((error: unknown) => { if (call.noiseTrouble) return; call.noiseTrouble = 'failed'; console.warn('[voice] DeepFilterNet3 failed', error); void call.mics.swapMic().then(changed) })
      const out = ctx.createMediaStreamDestination()
      out.channelCount = 1
      // Down to one channel before it, whatever the device gives.
      const one = ctx.createGain()
      one.channelCount = 1
      one.channelCountMode = 'explicit'
      ctx.createMediaStreamSource(cap.stream).connect(one).connect(filter.node).connect(out)
      dfnCtx = null
      return {
        stream: out.stream,
        label: given.label,
        deviceId: given.deviceId,
        groupId: given.groupId,
        how: given.how,
        usedAi: true,
        taken: given.taken,
        stop: () => { filter.dispose(); given.stop(); for (const track of out.stream.getTracks()) track.stop(); safeCloseAudioContext(ctx) },
      }
    } catch (error) {
      safeCloseAudioContext(dfnCtx)
      return instead('failed', error)
    }
  }

  return { openMic }
}
