import type { Net } from '../net'
import { openBlur } from './blur'
import { openCamera } from './camera'
import { openCapture } from './capture'
import { openCheck } from './check'
import { openChoices } from './choices'
import { openHealth } from './health'
import { openHearing } from './hearing'
import { deriveVoiceMediaState, openMedia } from './media'
import { openMeters } from './meters'
import { openMics } from './mics'
import { openMute } from './mute'
import { warmUp } from './noise'
import { openPeople } from './people'
import { openProbe } from './probe'
import { openQuality } from './quality'
import { openRecording } from './recording'
import { openSeat } from './seat'
import { openSending } from './sending'
import { openSharing } from './sharing'
import { openSignals } from './signals'
import { openState } from './state'
import { openStats } from './stats'
import type { Call, Parts, Voice } from './types'
import { openWatching } from './watching'

/**
 * Voice, cameras and screen sharing in a voice channel. Everything goes through the server's
 * media server (LiveKit): this browser sends its voice, its camera and its screen once, and is
 * sent what the others send. Nobody in the call learns anybody's address.
 *
 * The server says who is in which channel and hands a pass for the room of the one we enter
 * (« media »); with it this browser connects to the media server, at the address the pass names.
 *
 * Without a microphone (none plugged in, or refused), joining still works: the call is heard,
 * and the others see a listener.
 */
export function createVoice(net: Net): Voice {
  const call = openState(net) as Call
  warmUp(call)
  const parts: Parts = {
    mute: openMute(call),
    sending: openSending(call),
    hearing: openHearing(call),
    capture: openCapture(call),
    probe: openProbe(call),
    mics: openMics(call),
    meters: openMeters(call),
    check: openCheck(call),
    people: openPeople(call),
    seat: openSeat(call),
    blur: openBlur(call),
    cam: openCamera(call),
    sharing: openSharing(call),
    quality: openQuality(call),
    watching: openWatching(call),
    recording: openRecording(call),
    health: openHealth(call),
    signals: openSignals(call),
    stats: openStats(call),
    choices: openChoices(call),
    media: openMedia(call),
  }
  Object.assign(call, parts)
  const { placeLine, peers, livePeers, devices, settings, listen, canChooseOutput, changed, onChange, onTelemetry, onError } = call
  return {
    get channel() { return call.on && call.line === placeLine ? call.channel : null },
    get call() { return call.on && call.line !== placeLine ? call.channel : null },
    get joinedAt() { return call.on ? call.joinedAt : null },
    get line() { return call.line },
    get e2ee() { return call.e2ee },
    pass(through, url, token, target, serverE2ee) { if (call.line === through) void call.media.enter(url, token, target, through, serverE2ee) },
    mls(through, target, op) { call.media.handleMls(through, target, op) },
    ended(through) { if (call.on && call.line === through) call.seat.end(false) },
    again: call.seat.again,
    sendSound: call.signals.sendSound,
    onSound: call.signals.onSound,
    sendSignal: call.signals.sendSignal,
    onSignal: call.signals.onSignal,
    onPeerJoined: call.signals.onPeerJoined,
    recordingSources: call.recording.recordingSources,
    outputTo: (element) => call.hearing.sinkTo(element),
    get listening() { return call.on && !call.mic && !call.micOpening },
    get hasLiveMic() { return call.mics.micAlive() },
    get micOpening() { return call.on && call.micOpening },
    get mediaState() {
      return deriveVoiceMediaState({
        on: call.on,
        resuming: call.resuming,
        roomConnected: call.room?.state === 'connected',
        lineOnline: call.line.online,
      })
    },
    get pushMuted() { return call.ptmHeld },
    get muted() { return call.muted || call.serverDeafened || (!call.mic && call.micLostForeground) },
    get deafened() { return call.deafened || call.serverDeafened },
    get serverDeafened() { return call.serverDeafened },
    get sharing() { return !!call.display || call.switching },
    get switching() { return call.switching },
    get shareLabel() { return call.shareLabel },
    get camera() { return !!call.camera },
    get facing() { return call.facing },
    get resuming() { return call.resuming },
    get blocked() { return call.blocked && call.on },
    get transmitting() { return call.sending.live() },
    get micLabel() { return call.micLabel },
    join: call.seat.join,
    micBack: call.mics.micBack,
    leave() { call.seat.end(true) },
    mute: call.mute.mute,
    deafen: call.mute.deafen,
    setServerDeafened: call.mute.setServerDeafened,
    setBitrate: call.sending.setBitrate,
    ptt: call.mute.ptt,
    share: call.sharing.share,
    switchShare: call.sharing.switchShare,
    unshare: () => call.sharing.unshare(),
    setCamera: (next) => call.cam.setCamera(next),
    flipCamera: call.cam.flipCamera,
    previewCamera: call.cam.previewCamera,
    unblock: call.hearing.unblock,
    recoverAudio: call.hearing.recoverAudio,
    speaking(id) { return id === call.line.me ? call.speaking : peers.get(id)?.speaking ?? false },
    get mediaLive() { return call.room?.state === 'connected' },
    livePeers,
    get screens() { return call.people.shown('screen', call.localVideo) },
    shares(id) { return id === call.line.me ? (!!call.localVideo || call.switching) : !!call.watching.screenOf(id) },
    get cams() { return call.people.shown('cam', call.cameraVideo) },
    heardVoice: call.hearing.heardVoice,
    listenTo(id) { return listen[id] ?? { volume: 1, muted: false } },
    silence(who) { call.silenced = who; call.hearing.silenceAgain() },
    silenceAgain: call.hearing.silenceAgain,
    watch: call.watching.watch,
    setKeepScreenVisible: call.watching.setKeepScreenVisible,
    screenStream: call.watching.screenStream,
    viewersOf: call.watching.viewersOf,
    screenSound(id) { return !!call.watching.screenSoundOf(id) },
    get sharingAudio() { return !!(call.display && call.display.getAudioTracks().some((t) => t.readyState === 'live')) },
    get shareAudioMuted() { return call.shareAudioMuted },
    setShareAudioMuted: call.sharing.setShareAudioMuted,
    screenView(id) { return call.watching.views.get(id) ?? 'auto' },
    setScreenView: call.watching.setScreenView,
    setListen: call.hearing.setListen,
    settings,
    screenChoice: call.quality.screenChoice,
    screenRecommended: call.quality.screenRecommended,
    measureUpload: call.quality.uploadKbps,
    screenTighter: call.quality.screenTighter,
    screenSizes: call.quality.screenSizes,
    get sentLayers() { return call.sentLayers },
    setSettings: call.choices.setSettings,
    get noiseTrouble() { return call.noiseTrouble },
    get micError() { return call.micError },
    clearMicError() { if (call.micError) { call.micError = ''; changed() } },
    get micSuggestion() { return call.micSuggestion },
    acceptMicSuggestion: call.probe.acceptMicSuggestion,
    dismissMicSuggestion: call.probe.dismissMicSuggestion,
    onTelemetry,
    onError,
    perfReport: call.health.perfReport,
    devices,
    canChooseOutput,
    checkMic: call.check.checkMic,
    micLevel: call.meters.micLevel,
    hearSelf: call.check.hearSelf,
    link: call.stats.link,
    choose: call.choices.choose,
    list: call.choices.list,
    stats: call.stats.stats,
    screenSent: call.stats.screenSent,
    screenSeen: call.stats.screenSeen,
    get allowVoiceInClips() { return call.allowVoiceInClips },
    setAllowVoiceInClips: call.choices.setAllowVoiceInClips,
    setRecording: call.choices.setRecording,
    onChange,
  }
}
