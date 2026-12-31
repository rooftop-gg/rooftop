import type { Participant } from 'livekit-client'
import { VOICE_ACTIVITY_EVERY_MS } from '../../../../shared/protocol'
import { openAudioContext, safeResumeAudioContext } from './audio'
import type { Call, Voice } from './types'

/**
 * A voice is speaking above this, in RTP audio level (0 silence to 1 full scale), or its dBFS. The level is -50 dBFS,
 * as on desktop: at -38 a voice cleaned of the noise behind it was heard and never lit.
 */
const SPEAKING_LEVEL = 0.003
const SPEAKING_DB = -52

/** And stays lit this long after its last loud frame, so a sentence does not flicker. */
const SPEAKING_HOLD = 320

/** Open mic: how often the level is read. */
const GATE_EVERY = 20
let meterScratch = new Float32Array(512)
let freqScratch = new Float32Array(256)

export interface WebAutoGateState {
  autoFloorDb: number
  winMinDb: number
  winTicks: number
  loudTicks: number
  lastLoud: number
  gateOpen: boolean
}

export const createWebAutoGateState = (): WebAutoGateState => ({
  autoFloorDb: -56,
  winMinDb: 0,
  winTicks: 0,
  loudTicks: 0,
  lastLoud: -Infinity,
  gateOpen: false,
})

/**
 * Pure 20 ms tick step for the web open-mic auto-gate.
 * Steady non-speech noise (fans / Bluetooth HFP ambient) adapts `autoFloorDb` up to -30 dBFS and
 * lifts the non-speech threshold up to -22 dBFS so it never latches open. Confirmed human speech
 * (300-3400 Hz formants) freezes the noise floor so sustained speech never closes on itself, and
 * caps the auto threshold at -34 dBFS so quiet speakers in noisy rooms are never locked out.
 */
export const stepWebAutoGate = (
  st: WebAutoGateState,
  curDb: number,
  speech: boolean,
  autoSens: boolean,
  manualGateDb: number,
  noiseOff: boolean,
  nowMs: number,
): boolean => {
  const holdMs = 350
  if (curDb <= -90) {
    st.autoFloorDb += 0.08 * (-72 - st.autoFloorDb)
    st.winMinDb = 0
    st.winTicks = 0
  } else if (speech) {
    // Freeze adaptive floor during confirmed speech so sustained utterances never raise their own threshold.
    st.winMinDb = 0
    st.winTicks = 0
  } else {
    if (curDb < st.autoFloorDb) st.autoFloorDb += 0.25 * (curDb - st.autoFloorDb)
    else if (!st.gateOpen) st.autoFloorDb = Math.min(-30, st.autoFloorDb + 0.05)
    if (st.winTicks === 0 || curDb < st.winMinDb) st.winMinDb = curDb
    st.winTicks += 1
    if (st.winTicks >= 55) { // ~1.1 s @ 20 ms ticks: steady fan / Bluetooth HFP room noise never latches auto gate open
      if (st.winMinDb > st.autoFloorDb) st.autoFloorDb = Math.min(-30, st.winMinDb)
      st.winMinDb = 0
      st.winTicks = 0
    }
  }
  const ceilingDb = speech ? -34 : -22
  const threshold = autoSens ? Math.max(-62, Math.min(ceilingDb, st.autoFloorDb + 8)) : manualGateDb
  const above = st.gateOpen ? curDb > threshold - 2 : curDb > threshold
  if (above) {
    st.loudTicks += 1
    if (st.gateOpen || noiseOff || st.loudTicks >= 2) {
      st.lastLoud = nowMs
    }
  } else {
    st.loudTicks = 0
  }
  st.gateOpen = nowMs - st.lastLoud < holdMs
  return st.gateOpen
}

/** How loud: ours, the others', the gate of the open mic, and who speaks. */
export const openMeters = (call: Call) => {
  const { net, peers, ios, settings, listen, changed } = call

  /** What a call needs before the first connection: the meters' interactive 48 kHz context. */
  const prepare = (): void => {
    if (call.context && call.context.state !== 'closed') return
    call.context = openAudioContext(48_000, ios)
    if (call.context.state === 'suspended') addEventListener('pointerdown', () => { void safeResumeAudioContext(call.context) }, { once: true })
  }

  const analyser = (stream: MediaStream): AnalyserNode | null => {
    if (!call.context || call.context.state === 'closed') return null
    try {
      const node = call.context.createAnalyser()
      node.fftSize = 512
      call.context.createMediaStreamSource(stream).connect(node)
      return node
    } catch (error) {
      console.warn('[voice] analyser', error)
      return null
    }
  }

  /** Read the level from a copy of the mic, which stays open whatever is sent. */
  const meterMic = (): void => {
    call.micCopy?.stop()
    call.micCopy = null
    call.micLevel = null
    // On iOS Safari / WKWebView, cloning the live mic track and piping it into an AudioContext
    // (`createMediaStreamSource`) fights WebRTC's VoiceProcessingIO unit and causes severe mic
    // crackling. On iOS, self level and speaking state come from WebRTC `media-source` stats.
    if (ios) return
    call.micCopy = call.mic?.getAudioTracks()[0]?.clone() ?? null
    if (call.micCopy) call.micCopy.enabled = true
    call.micLevel = call.micCopy ? analyser(new MediaStream([call.micCopy])) : null
  }

  /** A node's level now, in dB below full scale; -100 when there is none. Reuses one scratch buffer for zero GC pressure. */
  const dbfs = (node: AnalyserNode | null): number => {
    if (!node) return -100
    if (meterScratch.length !== node.fftSize) meterScratch = new Float32Array(node.fftSize)
    node.getFloatTimeDomainData(meterScratch)
    let sum = 0
    for (let i = 0; i < meterScratch.length; i += 1) {
      const v = meterScratch[i]!
      sum += v * v
    }
    return 10 * Math.log10(sum / meterScratch.length + 1e-10)
  }

  /** Verify spectral energy is concentrated in human speech formants (300-3400 Hz) rather than wideband music/hiss or low bass rumble. */
  const isSpeechSpectrum = (node: AnalyserNode | null): boolean => {
    if (!node || !call.context) return false
    const bins = node.frequencyBinCount
    if (freqScratch.length !== bins) freqScratch = new Float32Array(bins)
    node.getFloatFrequencyData(freqScratch)
    const binHz = call.context.sampleRate / (bins * 2)
    const bandAvg = (loHz: number, hiHz: number): number => {
      const a = Math.max(1, Math.floor(loHz / binHz))
      const b = Math.min(bins - 1, Math.ceil(hiHz / binHz))
      if (b < a) return -120
      let sum = 0
      for (let i = a; i <= b; i += 1) sum += Math.max(-120, freqScratch[i] ?? -120)
      return sum / (b - a + 1)
    }
    const voice = bandAvg(300, 3400)
    const high = bandAvg(5500, 14000)
    return voice > -58 && (voice - high) >= 6
  }

  // Who speaks: yours from the level of what you send, theirs from the level each of their
  // packets carries (the browser's own measure), lit at once and held a moment, so the ring
  // follows a sentence instead of flickering on its syllables.
  const startMeter = (): void => {
    if (call.meter) return
    let lastMine = 0
    let lastActivitySent = -Infinity
    // Open mic opens with the voice, read often: every frame it waits is the start of a word lost.
    // Skipped on iOS where hardware VoiceProcessingIO handles open-mic gating without track toggles.
    const gateState = createWebAutoGateState()
    if (!ios) {
      call.gateTimer = setInterval(() => {
        if (settings.mode !== 'voice' || !call.mic) return
        const now = performance.now()
        const cur = dbfs(call.micLevel)
        const autoSens = settings.autoSensitivity !== false
        const speech = autoSens && isSpeechSpectrum(call.micLevel)
        const open = stepWebAutoGate(
          gateState,
          cur,
          speech,
          autoSens,
          settings.gate,
          settings.noise === 'off',
          now,
        )
        if (open !== call.gateOpen) { call.gateOpen = open; call.sending.applyTransmit(); changed() }
      }, GATE_EVERY)
    }
    call.meter = setInterval(() => {
      let dirty = false
      const now = performance.now()
      if (ios) {
        if (!call.mic || !call.sending.live()) {
          call.iosLocalMicDb = -100
        } else if (now - call.iosStatsAt >= 120 && !call.iosStatsInFlight) {
          const micPub = call.kit ? [...call.room?.localParticipant.trackPublications.values() ?? []].find((one) => one.source === call.kit!.Track.Source.Microphone) : undefined
          const sender = micPub?.track?.sender
          if (sender) {
            call.iosStatsAt = now
            call.iosStatsInFlight = true
            const snapGen = call.callGen
            void sender.getStats().then((stats) => {
              if (snapGen !== call.callGen || !call.on || !call.mic || !call.sending.live()) { call.iosLocalMicDb = -100; return }
              for (const report of stats.values() as Iterable<{ type?: string; kind?: string; audioLevel?: number }>) {
                if (report.type === 'media-source' && report.kind === 'audio' && typeof report.audioLevel === 'number') {
                  call.iosLocalMicDb = report.audioLevel > 0 ? 20 * Math.log10(report.audioLevel) : -100
                  return
                }
              }
            }).catch(() => undefined).finally(() => { call.iosStatsInFlight = false })
          }
        }
      }
      const curDb = call.mic ? (ios ? call.iosLocalMicDb : dbfs(call.micLevel)) : -100
      if (call.mic && call.sending.live() && (curDb > SPEAKING_DB || (ios && !!call.room?.localParticipant.isSpeaking))) {
        lastMine = now
        // The server moves members who stay silent too long to the AFK room: tell it we talk (this timer keeps
        // running when the tab is hidden, unlike the drawing loop).
        if (now - lastActivitySent >= VOICE_ACTIVITY_EVERY_MS) { lastActivitySent = now; net.send({ t: 'voice_activity' }) }
      }
      const me = now - lastMine < SPEAKING_HOLD
      if (me !== call.speaking) { call.speaking = me; dirty = true }
      // Silent-mic watchdog: require sustained speech (>= 180 ms) to consider the mic working;
      // if it stays dead silent while unmuted (8 s open-mic, 2 s continuous PTT hold so brief accidental
      // taps never trigger) or drops to digital-zero silence (<= -90 dBFS for 15 s), briefly probe other mics.
      const expectingSpeech = call.on && !call.ptmHeld && !!call.mic && !call.muted && !call.deafened && (settings.mode === 'voice' || call.pttHeld)
      if (expectingSpeech) {
        if (curDb > -46) {
          call.micLoudMs += 60
          call.deadSilenceMs = 0
          if (call.micLoudMs >= 180) {
            call.micHeard = true
            call.micProbeCount = 0
            call.unmutedSilentMs = 0
            if (call.probeCleanup) call.probe.cancelMicProbe()
            if (call.micSuggestion) { call.micSuggestion = null; dirty = true }
          }
        } else {
          call.micLoudMs = 0
          if (call.micHeard) {
            if (curDb <= -90) {
              call.deadSilenceMs += 60
              if (call.deadSilenceMs >= 15_000) {
                call.micHeard = false
                call.deadSilenceMs = 0
                call.unmutedSilentMs = 0
              }
            } else {
              call.deadSilenceMs = 0
            }
          }
          if (!call.micHeard) {
            call.unmutedSilentMs += 60
            const thresholdMs = settings.mode === 'ptt' ? 2000 : 8000
            if (!call.micProbeRunning && !call.micSuggestion && call.micProbeCount < 2 && call.unmutedSilentMs >= thresholdMs && now >= call.nextProbeAt) {
              void call.probe.probeOtherMics()
            }
          }
        }
      } else {
        call.micLoudMs = 0
        call.deadSilenceMs = 0
        call.unmutedSilentMs = 0
        if (call.probeCleanup) call.probe.cancelMicProbe()
      }
      for (const peer of peers.values()) {
        const source = peer.voice?.receiver?.getSynchronizationSources?.()[0]
        const hasRtpLevel = typeof source?.audioLevel === 'number'
        const fresh = hasRtpLevel && (Math.abs((performance.timeOrigin + now) - source!.timestamp) < 500 || Math.abs(now - source!.timestamp) < 500)
        // Prefer zero-CPU C++ RTP audio levels; create a fallback WebAudio analyser only when RTP packets lack audioLevel (never on iOS).
        if (!ios && !hasRtpLevel && !peer.level && peer.voice?.mediaStreamTrack) {
          peer.level = analyser(new MediaStream([peer.voice.mediaStreamTrack]))
        }
        const loudNow = (fresh && (source!.audioLevel ?? 0) > SPEAKING_LEVEL) || (peer.level ? dbfs(peer.level) > SPEAKING_DB : false) || !!(call.room?.remoteParticipants.get(peer.id) as Participant | undefined)?.isSpeaking
        // Lit from what you chose to hear, not from the element: a boosted voice plays through Web Audio with
        // its element muted and still speaks. One you muted or deafened does not.
        if (loudNow && peer.audio && !listen[peer.id]?.muted && !call.mute.isDeaf()) peer.lastVoice = now
        const talking = now - peer.lastVoice < SPEAKING_HOLD
        if (talking !== peer.speaking) { peer.speaking = talking; dirty = true }
      }
      if (dirty) changed()
    }, 60)
  }

  const micLevel: Voice['micLevel'] = () => { return call.micLevel ? dbfs(call.micLevel) : call.testLevel ? dbfs(call.testLevel) : (ios && call.mic && call.sending.live() ? call.iosLocalMicDb : -100) }

  return { prepare, analyser, meterMic, dbfs, isSpeechSpectrum, startMeter, micLevel }
}
