import { openMicStreamForDevice } from './capture'
import { DEVICES_KEY, keep } from './kept'
import { classifyMicLabel, cleanMicLabel, NON_MIC_LOOPBACK_RE, normalizeMicMatchKey, SAFE_COMBO_INPUT_RE, WINDOWS_BT_HEADSET_RE } from './mic-names'
import type { Call, OpenedMic, Voice } from './types'

/** Ours stays silent: another microphone where someone is heard is offered instead. */
export const openProbe = (call: Call) => {
  const { peers, devices, phone, settings, changed, emitTelemetry } = call
  let micProbeGen = 0
  let micAcceptGen = 0
  const dismissedSuggestions = new Set<string>()

  const cancelMicProbe = (): void => {
    micProbeGen += 1
    const clean = call.probeCleanup
    call.probeCleanup = null
    if (clean) clean()
    call.micProbeRunning = false
  }

  const resetMicProbeState = (clearDismissed = false): void => {
    cancelMicProbe()
    call.micHeard = false
    call.micLoudMs = 0
    call.deadSilenceMs = 0
    call.unmutedSilentMs = 0
    call.micProbeCount = 0
    call.nextProbeAt = 0
    if (clearDismissed) dismissedSuggestions.clear()
    call.micSuggestion = null
  }

  // Simultaneous multi-mic probing is only safe on desktop Chromium: iOS/Safari kills the
  // active single capture track on a second getUserMedia, and Firefox can pop a mid-call permission prompt.
  const canProbeOtherMics = !phone && !/Firefox/i.test(navigator.userAgent) && /Chrome|Chromium|Edg\//i.test(navigator.userAgent)

  /**
   * Briefly listen on up to 3 other connected microphones when the active mic stays dead silent
   * while unmuted. If clear speech (> -38 dBFS for >= 240 ms, >= 18 dB above active mic) appears
   * on another device, surface a 1-click switch suggestion and close all probe streams at once.
   */
  const probeOtherMics = async (): Promise<void> => {
    if (!canProbeOtherMics || call.micProbeRunning || !call.on || !call.mic || call.muted || call.deafened || call.micHeard || !call.context) return
    if (settings.mode === 'ptt' && !call.pttHeld) return
    const gen = ++micProbeGen
    call.micProbeRunning = true
    call.micProbeCount += 1
    try {
      const all = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[])
      if (gen !== micProbeGen) return
      if (!call.on || !call.mic || call.muted || call.deafened || call.micHeard || !call.context) {
        call.micProbeRunning = false
        return
      }
      const seenGroups = new Set<string>()
      const activeKey = normalizeMicMatchKey(call.activeMicLabel)
      const commsAlias = all.find((d) => d.kind === 'audioinput' && d.deviceId === 'communications')
      const commsKey = normalizeMicMatchKey(commsAlias?.label)
      const outputGroups = new Set<string>()
      const outputKeys = new Set<string>()
      for (const dev of all) {
        if (dev.kind !== 'audiooutput') continue
        if (dev.groupId) outputGroups.add(dev.groupId)
        const k = normalizeMicMatchKey(dev.label)
        if (k) outputKeys.add(k)
      }
      const rawCandidates: MediaDeviceInfo[] = []
      for (const dev of all) {
        if (dev.kind !== 'audioinput' || !dev.deviceId || dev.deviceId === 'default' || dev.deviceId === 'communications') continue
        if (dismissedSuggestions.has(dev.deviceId)) continue
        if (call.activeMicDeviceId && dev.deviceId === call.activeMicDeviceId) continue
        if (call.activeMicGroupId && dev.groupId && dev.groupId === call.activeMicGroupId) continue
        const cleanDev = cleanMicLabel(dev.label)
        const devKey = normalizeMicMatchKey(cleanDev)
        if (activeKey && devKey === activeKey) continue
        if (NON_MIC_LOOPBACK_RE.test(dev.label)) continue
        // Never probe Bluetooth headsets (forces A2DP -> narrowband HFP glitch) or virtual
        // cables/mixers (VB-Cable, Voicemeeter, Steam Streaming) carrying desktop audio.
        const cat = classifyMicLabel(cleanDev)
        if (cat === 'bluetooth' || cat === 'virtual' || WINDOWS_BT_HEADSET_RE.test(cleanDev)) continue
        // Any combo playback+capture device (shares groupId or label with an audiooutput) that does
        // not prove a wired/USB/built-in interface could be an unbranded Bluetooth headset: skip it.
        const isComboOutput = (!!dev.groupId && outputGroups.has(dev.groupId)) || (!!devKey && outputKeys.has(devKey))
        if (isComboOutput && !SAFE_COMBO_INPUT_RE.test(cleanDev)) continue
        if (dev.groupId) {
          if (seenGroups.has(dev.groupId)) continue
          seenGroups.add(dev.groupId)
        }
        rawCandidates.push(dev)
      }
      // Prioritize the Windows Communications device first when present among safe candidates.
      rawCandidates.sort((a, b) => {
        const aComms = commsKey && normalizeMicMatchKey(a.label) === commsKey ? 0 : 1
        const bComms = commsKey && normalizeMicMatchKey(b.label) === commsKey ? 0 : 1
        return aComms - bComms
      })
      const candidates = rawCandidates.slice(0, 3)
      if (!candidates.length) {
        call.micProbeRunning = false
        call.nextProbeAt = performance.now() + 12_000
        return
      }
      type OpenedProbe = {
        dev: MediaDeviceInfo
        stream: MediaStream
        source: MediaStreamAudioSourceNode
        node: AnalyserNode
        hits: number
        peakDb: number
      }
      const openCandidate = (dev: MediaDeviceInfo): Promise<{ dev: MediaDeviceInfo; stream: MediaStream } | null> =>
        new Promise((resolve) => {
          let settled = false
          const timer = setTimeout(() => {
            if (!settled) { settled = true; resolve(null) }
          }, 2500)
          // Enable noiseSuppression + echoCancellation on probe captures so background room/TV
          // noise or speaker bleed matches the active mic's suppression and never causes false banners.
          void openMicStreamForDevice(
            navigator.mediaDevices,
            {
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: false,
            },
            dev.deviceId,
          ).then((stream) => {
            clearTimeout(timer)
            if (settled || gen !== micProbeGen) {
              for (const track of stream.getTracks()) track.stop()
              if (!settled) { settled = true; resolve(null) }
              return
            }
            settled = true
            resolve({ dev, stream })
          }).catch(() => {
            clearTimeout(timer)
            if (!settled) { settled = true; resolve(null) }
          })
        })
      const openedStreams = await Promise.all(candidates.map(openCandidate))
      const valid = openedStreams.filter((x): x is { dev: MediaDeviceInfo; stream: MediaStream } => !!x)
      if (gen !== micProbeGen) {
        for (const item of valid) for (const track of item.stream.getTracks()) track.stop()
        return
      }
      if (!call.on || !call.mic || call.muted || call.deafened || call.micHeard || !call.context || !valid.length || (settings.mode === 'ptt' && !call.pttHeld)) {
        for (const item of valid) for (const track of item.stream.getTracks()) track.stop()
        call.micProbeRunning = false
        call.nextProbeAt = performance.now() + 12_000
        return
      }
      const probes: OpenedProbe[] = []
      for (const { dev, stream } of valid) {
        try {
          const source = call.context.createMediaStreamSource(stream)
          const node = call.context.createAnalyser()
          node.fftSize = 512
          source.connect(node)
          probes.push({ dev, stream, source, node, hits: 0, peakDb: -100 })
        } catch {
          for (const track of stream.getTracks()) track.stop()
        }
      }
      if (!probes.length) {
        call.micProbeRunning = false
        call.nextProbeAt = performance.now() + 12_000
        return
      }
      let timer: ReturnType<typeof setInterval> | null = null
      let cleaned = false
      const cleanup = (): void => {
        if (cleaned) return
        cleaned = true
        if (timer) { clearInterval(timer); timer = null }
        for (const p of probes) {
          try { p.source.disconnect() } catch { /* ignore */ }
          for (const track of p.stream.getTracks()) track.stop()
        }
        if (call.probeCleanup === cleanup) call.probeCleanup = null
        if (gen === micProbeGen) call.micProbeRunning = false
      }
      call.probeCleanup = cleanup
      let ticks = 0
      timer = setInterval(() => {
        ticks += 1
        if (gen !== micProbeGen || !call.on || !call.mic || call.muted || call.deafened || call.micHeard || (settings.mode === 'ptt' && !call.pttHeld)) {
          cleanup()
          return
        }
        const activeDb = call.meters.dbfs(call.micLevel)
        if (activeDb > -48) {
          cleanup()
          if (gen === micProbeGen) call.nextProbeAt = performance.now() + 12_000
          return
        }
        // Ignore ticks while remote voices or watched screen audio are playing out of speakers,
        // so desktop speaker bleed into a webcam/laptop mic never triggers a false mic suggestion.
        const remoteAudioPlaying = [...peers.values()].some(
          (peer) => peer.speaking || (peer.screenAudio && !peer.screenAudio.muted && !peer.screenAudio.paused),
        )
        if (remoteAudioPlaying) {
          for (const p of probes) p.hits = 0
          if (ticks >= 25) {
            cleanup()
            if (gen === micProbeGen) call.nextProbeAt = performance.now() + 12_000
          }
          return
        }
        let winner: OpenedProbe | null = null
        for (const p of probes) {
          const db = call.meters.dbfs(p.node)
          if (db > p.peakDb) p.peakDb = db
          if (db > -34 && activeDb < -58 && (db - activeDb) >= 22 && call.meters.isSpeechSpectrum(p.node)) {
            p.hits += 1
            if (p.hits >= 3 && (!winner || p.peakDb > winner.peakDb)) winner = p
          } else {
            p.hits = Math.max(0, p.hits - 1)
          }
        }
        if (winner) {
          const label = cleanMicLabel(winner.dev.label) || winner.dev.label || winner.dev.deviceId.slice(0, 12)
          const category = classifyMicLabel(label)
          cleanup()
          if (gen === micProbeGen) {
            call.nextProbeAt = performance.now() + 20_000
            call.micSuggestion = { deviceId: winner.dev.deviceId, label, category }
            emitTelemetry('mic_silent_detected', `${classifyMicLabel(call.activeMicLabel)}_to_${category}`)
            changed()
          }
          return
        }
        if (ticks >= 25) {
          cleanup()
          if (gen === micProbeGen) call.nextProbeAt = performance.now() + 12_000
        }
      }, 80)
    } catch {
      if (gen === micProbeGen) {
        call.micProbeRunning = false
        call.nextProbeAt = performance.now() + 12_000
      }
    }
  }

  const acceptMicSuggestion: Voice['acceptMicSuggestion'] = async () => {
    const s = call.micSuggestion
    if (!s || !call.on || !call.mic) return 'cancelled'
    const acceptGen = ++micAcceptGen
    const startChoiceGen = call.micChoiceGen
    const startCallGen = call.callGen
    const fromCat = classifyMicLabel(call.activeMicLabel)
    call.micSuggestion = null
    cancelMicProbe()
    // Notify UI immediately so the banner disappears on the first click and cannot be double-pressed.
    changed()
    // Open the exact suggested device FIRST without bumping micChoiceGen/micSwapGen yet, so if it
    // fails any concurrent choose('input', ...) still finishes cleanly. Checking callGen (not
    // micSwapGen) lets an explicit user Switch win even if the old mic's DFN filter fired swapMic().
    let next: OpenedMic
    try {
      next = await call.capture.openMic(s.deviceId)
    } catch {
      const wasCancelled = acceptGen !== micAcceptGen || startChoiceGen !== call.micChoiceGen || startCallGen !== call.callGen
      if (!wasCancelled) {
        dismissedSuggestions.add(s.deviceId)
        call.nextProbeAt = performance.now() + 20_000
      }
      changed()
      return wasCancelled ? 'cancelled' : 'failed'
    }
    const track = next.stream.getAudioTracks()[0]
    if (acceptGen !== micAcceptGen || startChoiceGen !== call.micChoiceGen || startCallGen !== call.callGen || !track || !call.on || !call.mic) {
      next.stop()
      changed()
      return 'cancelled'
    }
    call.micChoiceGen += 1
    call.micSwapGen += 1
    call.sending.unpublish(call.mic)
    call.stopMic?.()
    call.mic = next.stream
    call.stopMic = next.stop
    call.micWasTaken = next.taken
    devices.input = s.deviceId
    devices.inputLabel = cleanMicLabel(next.label || s.label)
    keep(DEVICES_KEY, devices)
    call.mics.recordOpenedMic(next, false)
    call.sending.applyTransmit()
    call.meters.meterMic()
    emitTelemetry('mic_suggestion_accepted', `${fromCat}_to_${s.category}`)
    try { await call.sending.publish(track, 'mic') } catch { /* publish already logs warning */ }
    if (call.noiseTrouble && next.usedAi) void call.mics.swapMic()
    changed()
    return 'switched'
  }

  const dismissMicSuggestion: Voice['dismissMicSuggestion'] = () => {
    // Bump only micAcceptGen so dismissing cancels an in-flight acceptMicSuggestion()
    // without ever aborting an unrelated swapMic() or choose('input', ...).
    micAcceptGen += 1
    if (!call.micSuggestion) return
    dismissedSuggestions.add(call.micSuggestion.deviceId)
    emitTelemetry('mic_suggestion_dismissed', call.micSuggestion.category)
    call.micSuggestion = null
    call.unmutedSilentMs = 0
    call.nextProbeAt = performance.now() + 20_000
    cancelMicProbe()
    changed()
  }

  return { dismissedSuggestions, cancelMicProbe, resetMicProbeState, probeOtherMics, acceptMicSuggestion, dismissMicSuggestion }
}
