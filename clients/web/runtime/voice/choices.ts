import { DEVICES_KEY, keep, SETTINGS_KEY } from './kept'
import { classifyMicLabel, cleanMicLabel } from './mic-names'
import type { Call, Voice } from './types'

/** What is chosen in the settings, put to work in the call at once. */
export const openChoices = (call: Call) => {
  const { peers, devices, settings, changed, emitTelemetry } = call

  const setSettings: Voice['setSettings'] = async (next) => {
    // Chosen again, the AI gets another try.
    if ('noise' in next) call.noiseTrouble = ''
    if ((next.mode && next.mode !== settings.mode) || ('pushToMute' in next && next.pushToMute !== settings.pushToMute)) {
      call.mute.resetHold()
    }
    Object.assign(settings, next)
    keep(SETTINGS_KEY, settings)
    if ('volume' in next) for (const peer of peers.values()) call.hearing.applyListen(peer)
    // What the capture is made with changes the mic; the mode only what is let through.
    if ('noise' in next || 'aiSuppressionDb' in next || 'echo' in next || 'gain' in next) await call.mics.swapMic()
    if ('screenSize' in next || 'screenFps' in next) await call.quality.restyle()
    if ('camQuality' in next && call.camera) {
      try {
        const opened = await navigator.mediaDevices.getUserMedia({ video: call.cam.cameraConstraints(), audio: false })
        await call.cam.replaceCameraTrack(opened)
      } catch { /* keep active track */ }
    }
    if ('camBgBlur' in next) {
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem('rooftop.camBgBlur', String(!!settings.camBgBlur))
      } catch { /* ignore storage errors */ }
      if (call.rawCamera) {
        await call.cam.applyCameraBlurLive()
      } else if (call.previewRawStream) {
        if (call.stopPreviewBlur) { call.stopPreviewBlur(); call.stopPreviewBlur = null }
        if (settings.camBgBlur) {
          const blurred = call.blur.createBlurredCameraStream(call.previewRawStream)
          if (blurred) {
            call.stopPreviewBlur = blurred.stop
            call.previewStream = blurred.stream
          } else {
            call.previewStream = call.previewRawStream
          }
        } else {
          call.previewStream = call.previewRawStream
        }
      }
    }
    call.sending.applyTransmit()
    changed()
  }

  const choose: Voice['choose'] = async (kind, id, options) => {
    if (kind === 'input') {
      const choiceGen = ++call.micChoiceGen
      call.micSwapGen += 1
      if (options?.dismissId) call.probe.dismissedSuggestions.add(options.dismissId)
      const prevInput = devices.input
      const prevLabel = call.activeMicLabel || devices.inputLabel || ''
      // Commit the user's explicit deviceId synchronously so an internal swapMic() (e.g. DFN overload)
      // can never discard it; only a newer explicit user choice (choiceGen) supersedes the label lookup.
      devices.input = id
      devices.inputLabel = ''
      keep(DEVICES_KEY, devices)
      let nextLabel = ''
      if (id) {
        const all = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[])
        if (choiceGen !== call.micChoiceGen) return
        const found = all.find((d) => d.kind === 'audioinput' && d.deviceId === id)
        nextLabel = found ? cleanMicLabel(found.label) : ''
        devices.inputLabel = nextLabel
        keep(DEVICES_KEY, devices)
      }
      if (prevInput !== id && !options?.silent) {
        const fromCat = prevLabel ? classifyMicLabel(prevLabel) : (prevInput ? 'saved' : 'default')
        const toCat = id ? classifyMicLabel(nextLabel) : 'default'
        emitTelemetry('mic_manual_switch', `${fromCat}_to_${toCat}`)
      }
      await call.mics.swapMic()
      if (options?.dismissId) call.nextProbeAt = performance.now() + 20_000
      changed()
      return
    }
    devices[kind] = id
    keep(DEVICES_KEY, devices)
    if (kind === 'output') for (const peer of peers.values()) { if (peer.audio) call.hearing.sinkTo(peer.audio); if (peer.audioBoost) call.hearing.sinkTo(peer.audioBoost.out); if (peer.screenAudio) call.hearing.sinkTo(peer.screenAudio); if (peer.screenBoost) call.hearing.sinkTo(peer.screenBoost.out) }
    if (kind === 'camera' && call.camera) {
      try {
        const opened = await navigator.mediaDevices.getUserMedia({ video: call.cam.cameraConstraints(id), audio: false })
        await call.cam.replaceCameraTrack(opened)
      } catch {
        await call.cam.setCamera(false)
        await call.cam.setCamera(true)
      }
    }
    changed()
  }

  const list: Voice['list'] = async () => {
    const all = await navigator.mediaDevices.enumerateDevices()
    // Chrome lists « default » and « communications » beside the real devices: the choice '' covers them.
    const real = (kind: MediaDeviceKind): MediaDeviceInfo[] => all.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
    return { input: real('audioinput'), output: real('audiooutput'), camera: real('videoinput') }
  }

  const setAllowVoiceInClips: Voice['setAllowVoiceInClips'] = (allow: boolean) => {
    call.allowVoiceInClips = allow
    try { localStorage.setItem('rooftop.allowVoiceInClips', allow ? '1' : '0') } catch { /* ignore */ }
    if (call.on && call.channel) call.seat.announce(false)
    changed()
  }

  const setRecording: Voice['setRecording'] = (on: boolean) => {
    if (call.localRecording === on) return
    call.localRecording = on
    if (call.on && call.channel) call.seat.announce(false)
  }

  return { setSettings, choose, list, setAllowVoiceInClips, setRecording }
}
