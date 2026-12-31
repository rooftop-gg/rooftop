import { EMPTY_VOICE_E2EE_STATE } from '../../../../shared/mls'
import { mayTalk } from '../../../../shared/protocol'
import type { Net } from '../net'
import { isIosDevice } from './audio'
import { openEvents } from './events'
import { DEVICES_KEY, keep, LISTEN_KEY, SETTINGS_KEY, stored } from './kept'
import type { Changing, Devices, Line, Listen, LivePeer, Peer, VoiceSettings } from './types'

/** What a call holds from the start, and what changes while it lasts. */
export const openState = (net: Net) => {
  /** A server's rooms: its own connection hands their passes. */
  const placeLine: Line = {
    get me() { return net.me ?? null },
    get base() { return net.base },
    get online() { return net.status === 'online' },
    tell: (state) => net.voice(state ? { channel: state.target, muted: state.muted, deafened: state.deafened, ...(state.listen ? { listen: true } : {}), ...(state.cam ? { cam: true } : {}), ...(state.screen ? { screen: true, ...(state.layers ? { layers: state.layers } : {}) } : {}), ...(state.noClips ? { noClips: true as const } : {}), ...(state.recording ? { recording: true as const } : {}) } : null, state?.resume),
    ask: () => net.send({ t: 'media' }),
    silent: (target) => !mayTalk(net.channels.find((one) => one.id === target), net.members.get(net.me ?? '')),
    sendMls: (channel, op) => net.status === 'online' && net.trySend({ t: 'mls', channel, ...op }),
    check: () => net.check(),
    get heardAt() { return net.heardAt },
  }
  const soundHandlers = new Set<(from: string, payload: unknown) => void>()
  const signalHandlers = new Map<string, Set<(from: string, payload: unknown) => void>>()
  const peerJoinHandlers = new Set<(who: LivePeer) => void>()
  const peers = new Map<string, Peer>()
  const livePeers = new Map<string, LivePeer>()
  /** The screens each other person in the call says they watch, by their id, as the desktop app says it. */
  const viewers = new Map<string, string[]>()
  const devices = stored<Devices>(DEVICES_KEY, { input: '', output: '', camera: '' })
  const ios = isIosDevice()
  const phone = ios || /Android/i.test(navigator.userAgent)
  // Echo cancellation ON by default on every platform () so speakers, laptops, and open headsets never echo the room.
  // The AI suppression unless on a phone, whose own system already cleans its mic.
  const settings = stored<VoiceSettings>(SETTINGS_KEY, { noise: phone ? 'browser' : 'ai', aiSuppressionDb: 70, keyboardFilter: true, gateHoldMs: 350, autoSensitivity: true, echo: true, gain: true, mode: 'voice', pttReleaseMs: 200, gate: -50, volume: 1, screenSize: 0, screenFps: 0, camQuality: '720', camMirror: true, camBgBlur: false })
  try {
    const savedBlur = typeof localStorage !== 'undefined' ? localStorage.getItem('rooftop.camBgBlur') : null
    if (savedBlur === 'true' || savedBlur === '1') settings.camBgBlur = true
    else if (savedBlur === 'false' || savedBlur === '0') settings.camBgBlur = false
  } catch { /* ignore storage errors */ }
  // One-time migration for existing desktop users who inherited the old echo: false default.
  try {
    const ECHO_MIGRATED_KEY = 'rooftop.echoDefaultV2'
    if (!localStorage.getItem(ECHO_MIGRATED_KEY)) {
      localStorage.setItem(ECHO_MIGRATED_KEY, '1')
      if (!settings.echo) {
        settings.echo = true
        keep(SETTINGS_KEY, settings)
      }
    }
  } catch { /* ignore */ }
  const listen = stored<Record<string, Listen>>(LISTEN_KEY, {})
  const canChooseOutput = typeof (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId === 'function'
  const changing: Changing = {
    // The call: the line it is on, where, and since when.
    line: placeLine, channel: null, joinedAt: null, on: false, joinGen: 0, callGen: 0,
    // The way to the media server.
    room: null, kit: null, roomTarget: null, roomUrl: null, mediaAsked: false, connectFails: 0, resuming: false, resumeTimer: null, reconnectTimestamps: [],
    channelBitrate: undefined,
    e2ee: { ...EMPTY_VOICE_E2EE_STATE }, e2eeGatePending: false, mlsController: null, e2eeWorker: null, e2eeKeyProvider: null,
    // Muted, deafened, the key held.
    muted: false, deafened: false, serverDeafened: false, mutedBeforeDeafen: false, muteDeafenGen: 0, pttHeld: false, ptmHeld: false, silenced: () => false,
    allowVoiceInClips: (() => {
      try { return localStorage.getItem('rooftop.allowVoiceInClips') !== '0' } catch { return true }
    })(),
    localRecording: false,
    // The microphone.
    mic: null, stopMic: null, micWasTaken: null, micTaken: false, micOpening: false, micOpenPromise: null, micBackPromise: null,
    micLostForeground: false, fgMicRecoverAttempts: 0, fgMicRecoverWindowAt: 0, micLabel: '', activeMicDeviceId: '', activeMicGroupId: '',
    activeMicLabel: '', micChoiceGen: 0, micSwapGen: 0, lastMicSenderActive: null, localMuteActionAt: 0, lastDefault: '', noiseTrouble: '',
    micError: '', audioTxSilentReported: false,
    // Its silence, and another one offered.
    micSuggestion: null, micHeard: false, micLoudMs: 0, deadSilenceMs: 0, unmutedSilentMs: 0, micProbeCount: 0, micProbeRunning: false, nextProbeAt: 0,
    probeCleanup: null,
    // The levels read.
    context: null, micLevel: null, micCopy: null, meter: null, gateTimer: null, gateOpen: false, iosLocalMicDb: -100, iosStatsAt: 0,
    iosStatsInFlight: false, speaking: false, test: null, testLevel: null,
    // What is heard and watched.
    blocked: false, watched: new Set<string>(), keptScreens: new Set<string>(),
    // The camera.
    camera: null, rawCamera: null, cameraVideo: null, facing: 'user', previewStream: null, previewRawStream: null, stopPreviewBlur: null,
    // The screen shared.
    display: null, localVideo: null, switching: false, shareLabel: '', shareAudioMuted: false, screenSource: 0, screenSurface: undefined,
    sentLayers: [], sentWith: null, hardwareEncoder: true,
  }
  return {
    net, placeLine, soundHandlers, signalHandlers, peerJoinHandlers, peers, livePeers, viewers, devices, ios, phone, settings, listen, canChooseOutput,
    ...openEvents(), ...changing,
  }
}
