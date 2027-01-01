import type { RemoteTrack, Room } from 'livekit-client'
import type { MlsClientOp, MlsServerOp, VoiceE2eeState } from '../../../../shared/mls'
import type { ScreenFps, ScreenLayer, ScreenSize } from '../../../../shared/screen-quality'
import type { VoiceMlsController } from '../crypto/voice-mls'
import type { openBlur } from './blur'
import type { openCamera } from './camera'
import type { openCapture } from './capture'
import type { openCheck } from './check'
import type { openChoices } from './choices'
import type { openHealth } from './health'
import type { openHearing } from './hearing'
import type { openMedia } from './media'
import type { openMeters } from './meters'
import type { openMics } from './mics'
import type { openMute } from './mute'
import type { openPeople } from './people'
import type { openProbe } from './probe'
import type { openQuality } from './quality'
import type { openRecording } from './recording'
import type { openSeat } from './seat'
import type { openSending } from './sending'
import type { openSharing } from './sharing'
import type { openSignals } from './signals'
import type { openState } from './state'
import type { openStats } from './stats'
import type { openWatching } from './watching'

export type VoiceMediaState = 'idle' | 'connecting' | 'connected' | 'reconnecting'

/**
 * Whoever hands the passes for a call: a server for its rooms (the connection to it), or the front desk for the calls of
 * one's conversations with friends. One call at a time, on one line or the other.
 */
export interface Line {
  /** The id we are known by in its calls. */
  readonly me: string | null
  /** Its address, for a pass that names a path. */
  readonly base: string
  readonly online: boolean
  /** Where we are and how we sound, or out (null). */
  /** `resume`: where we already were, said again (a reconnect, a mute): only walking in takes the call from another device. */
  tell(state: { target: string; muted: boolean; deafened: boolean; listen?: boolean; cam?: boolean; screen?: boolean; layers?: string; resume?: boolean; noClips?: true; recording?: true } | null): void
  /** The way into the call's room, asked again. */
  ask(): void
  /** Nobody talks there, or not this person: the microphone stays closed (AFK, a moderated room without its voice). */
  silent(target: string): boolean
  /** Send one post-quantum MLS Delivery Service signaling message (returns false if socket is offline). */
  sendMls?(target: string, op: MlsClientOp): boolean
  /** Make sure its server still answers: a line that died unseen is let go sooner. */
  check(): void
  /** When its server last said anything, by `performance.now()`; 0 before it did. */
  readonly heardAt: number
}

export interface Voice {
  /** The voice channel we are in, or null. */
  readonly channel: string | null
  /** The conversation whose call we are in (a friend's or a group's), or null. */
  readonly call: string | null
  /** Local epoch ms when the current voice room or call session started on this device, or null when out of voice. */
  readonly joinedAt: number | null
  /** The line of the call we are in. */
  readonly line: Line
  /** In the call without a microphone. */
  readonly listening: boolean
  /** True when the active call holds at least one live (non-ended) microphone MediaStreamTrack. */
  readonly hasLiveMic: boolean
  readonly pushMuted: boolean
  readonly muted: boolean
  /** Whether our voice may be included in other members' local recordings and clips. */
  readonly allowVoiceInClips: boolean
  setAllowVoiceInClips(allow: boolean): void
  /** Advertise local call recording state in server VoiceState so late joiners and mobile clients see it immediately. */
  setRecording(on: boolean): void
  /** Deafened: you hear nobody, and nobody hears you. */
  readonly deafened: boolean
  /** Server-enforced deafen by a moderator: mutes both mic and incoming audio until lifted. */
  readonly serverDeafened: boolean
  readonly sharing: boolean
  /** Mid-way through swapping the shared window/screen: keeps viewers attached without dropping the stream. */
  readonly switching: boolean
  /** Human-readable label of the screen or window currently shared, when known. */
  readonly shareLabel: string
  readonly camera: boolean
  readonly facing: 'user' | 'environment'
  /** The connection dropped mid-call: the call is held, mic kept, and comes back with it. */
  readonly resuming: boolean
  /** Honest LiveKit + signalling state so the UI never displays "connected" while voice media is still connecting or reconnecting. */
  readonly mediaState: VoiceMediaState
  /** True while the microphone capture is still initializing in parallel with voice connection. */
  readonly micOpening: boolean
  /**
   * The browser holds the sound back until a press (Safari and Firefox, on a page where nothing
   * was pressed yet). unblock(), called from any press, lets it out.
   */
  readonly blocked: boolean
  /** Your voice goes out right now (not muted, not deafened, the key held in push to talk, loud enough in open mic). */
  readonly transmitting: boolean
  readonly micLabel: string
  /** Into a room of the server (its line, by default), or into a conversation's call through the front desk's. Pass `{ listen: true }` to join silently as a spectator without opening the microphone. */
  join(channel: string, through?: Line, options?: { listen?: boolean; bitrate?: number; muted?: boolean; deafened?: boolean }): Promise<void>
  /** Given the voice where only who has it talks: the microphone sent again, or opened first for who came in listening. Returns true only when this call acquired/published a mic for the active session. */
  micBack(): Promise<boolean>
  /** The pass a line handed for its call's room. */
  pass(through: Line, url: string, token: string, target: string, serverE2ee?: string): void
  /** Incoming MLS Delivery Service signaling message for the active voice room/call. */
  mls(through: Line, target: string, op: MlsServerOp): void
  /** Live post-quantum voice/video E2EE verification state, epoch, and Voice Privacy Code. */
  readonly e2ee: VoiceE2eeState
  /** The line took us out of its call (moved to another device, or nothing to come back to). */
  ended(through: Line): void
  /** The line came back after a cut: where we are, said again. */
  again(through: Line): void
  /** A sound of the soundbox to everyone in the call: false when the call's room is not there. */
  sendSound(payload: object): boolean
  /** A sound someone in the call played: who, and what. */
  onSound(handler: (from: string, payload: unknown) => void): void
  /** Reliable custom signal over LiveKit DataChannel (used for recording transparency notices, etc.). */
  sendSignal(topic: string, payload: object): boolean
  onSignal(topic: string, handler: (from: string, payload: unknown) => void): () => void
  onPeerJoined(handler: (who: LivePeer) => void): () => void
  /** Live audio & video tracks currently active in the room/call, for local meeting recording and instant clipping. */
  recordingSources(): RecordingSources
  /** Where a sound plays: the output chosen in the settings. */
  outputTo(element: HTMLMediaElement): void
  leave(): void
  mute(on: boolean): void
  deafen(on: boolean): void
  /** Apply or lift server-enforced deafen (mutes incoming audio & mic locally regardless of local deafen toggle). */
  setServerDeafened(on: boolean): void
  /** Update active channel Opus audio bitrate (bps, 8000 to 384000) for published mic audio. */
  setBitrate(bps: number): void
  /** Push to talk: the key is held. */
  ptt(held: boolean): void
  share(): Promise<void>
  switchShare(): Promise<boolean>
  unshare(): void
  setCamera(on: boolean): Promise<void>
  /** Flip between front and back camera on mobile, or cycle to the next webcam on desktop without dropping the call. */
  flipCamera(): Promise<boolean>
  /** Live local camera preview for Settings (outside or inside a call). */
  previewCamera(on: boolean): Promise<MediaStream | null>
  unblock(): void
  /** Re-sync playback and recover any iOS-interrupted audio elements or dead mic track after CallKit activation. */
  recoverAudio(): void
  /** Whether someone in our call is speaking, ourselves included. */
  speaking(id: string): boolean
  /** Whether LiveKit media transport is actively connected (stays true across silent signaling server deploys). */
  readonly mediaLive: boolean
  /** Active remote participants currently inside our LiveKit room (ground-truth safety net alongside server presence). */
  readonly livePeers: ReadonlyMap<string, LivePeer>
  /** The shared screens of our call, by member id (ours under our own id): a playing video each. */
  readonly screens: ReadonlyMap<string, HTMLVideoElement>
  /** The faces of our call, by member id. */
  readonly cams: ReadonlyMap<string, HTMLVideoElement>
  /** How loud you hear someone, and whether you muted them for you: kept on this browser. */
  heardVoice(id: string): { track: MediaStreamTrack; volume: number } | null
  listenTo(id: string): Listen
  setListen(id: string, listen: Listen): void
  /** Whose voice is never played here, whatever their volume: the people one blocked. Asked again at every silenceAgain(). */
  silence(who: (id: string) => boolean): void
  silenceAgain(): void
  /** The screens on view. A shared screen's sound is heard by those watching it, and only sent to them. */
  watch(ids: readonly string[]): void
  /** Screens currently shown outside the main window (pop-out or PiP) so they stay active even when backgrounded. */
  setKeepScreenVisible(ids: readonly string[]): void
  /** Live video MediaStream for a shared screen (local or remote), used by pop-out windows. */
  screenStream(id: string): MediaStream | null
  /** Who in the call watches someone's screen (one's own included), this browser and the desktop app alike. */
  viewersOf(id: string): string[]
  /** Whether someone shares a screen now, watched here or not (one's own included). */
  shares(id: string): boolean
  /** Whether someone's shared screen comes with its sound (a Windows computer's does). */
  screenSound(id: string): boolean
  /** Whether our own active screen share has an audio track, and whether we muted it for viewers. */
  readonly sharingAudio: boolean
  readonly shareAudioMuted: boolean
  setShareAudioMuted(muted: boolean): void
  /** The size someone's screen is asked in here: « auto » follows the tile and the connection, the others hold one size. */
  screenView(id: string): ScreenView
  /** Hold one of the layers `layers` (smallest first, as announced) by its height, or go back to « auto ». */
  setScreenView(id: string, view: ScreenView, layers?: readonly { height: number }[]): void
  readonly settings: VoiceSettings
  setSettings(next: Partial<VoiceSettings>): Promise<void>
  /** Our screen: the size and frame rate it goes out at (chosen, or recommended while not), the sizes offered for what is shown, the layers sent. */
  screenChoice(): { size: ScreenSize; fps: ScreenFps }
  screenSizes(): ScreenSize[]
  /** « Recommandé »: what the upload last measured on a call and the encoder hold. */
  screenRecommended(): { size: ScreenSize; fps: ScreenFps }
  /** Read the call's upload again (kept for the next share). */
  measureUpload(): Promise<number>
  /** While sharing: « 720p30 » when the upload measured no longer holds what goes out, else null. */
  screenTighter(): Promise<string | null>
  readonly sentLayers: ScreenLayer[]
  /** Why the AI suppression is not the one at work: the computer could not keep up, or it would not load. The standard one stands in. */
  readonly noiseTrouble: '' | 'overload' | 'failed'
  /** Why microphone capture failed on the last join or mic test ('denied' = OS/browser blocked, 'missing' = no hardware found). */
  readonly micError: '' | 'denied' | 'missing'
  clearMicError(): void
  /** Another connected microphone with active speech detected while the current mic stayed silent. */
  readonly micSuggestion: MicSuggestion | null
  acceptMicSuggestion(): Promise<'switched' | 'cancelled' | 'failed'>
  dismissMicSuggestion(): void
  /** Subscribe to anonymous, privacy-safe mic/audio UX and streaming performance telemetry events (zero PII). */
  onTelemetry(handler: (event: VoiceTelemetryEvent) => void): () => void
  /** Subscribe to unexpected voice and screen-share runtime errors for diagnostics reporting. */
  onError(handler: (where: 'voice_web' | 'stream_web', error: unknown) => void): () => void
  /** Rolling local structured performance log lines (60 entries, video encode/decode health). */
  perfReport(): string[]
  readonly devices: Devices
  /** Choose a device; '' is the system's default, followed when it changes (a headset plugged in). */
  choose(kind: keyof Devices, id: string, options?: { silent?: boolean; dismissId?: string }): Promise<void>
  list(): Promise<{ input: MediaDeviceInfo[]; output: MediaDeviceInfo[]; camera: MediaDeviceInfo[] }>
  /** Whether this browser can send sound to a chosen output (Safari cannot: the system's then). */
  readonly canChooseOutput: boolean
  /** The settings' test: the mic opened with nobody hearing it when no call holds it. */
  checkMic(on: boolean): Promise<void>
  /** The mic's level now, in dB below full scale, whatever the key does; -100 with no mic open. */
  micLevel(): number
  /** Your own voice back in your ears, a moment late: the test a mic is judged by. */
  hearSelf(on: boolean): void
  /** The way to the media server, from the connection's own account: round trip, loss, jitter, negotiated codecs, and upload estimate. */
  link(): Promise<{ ms: number | null; lost: number | null; jitterMs: number | null; audioCodec: string | null; videoCodec: string | null; uploadKbps: number | null }>
  /**
   * What is received from each person of the call, from the connection's own account: packets of
   * sound and of pictures, of their screen's sound apart, what we sent in all, the state of the room, and where their sound
   * comes from (`via`: the media server's address, never theirs).
   */
  stats(): Promise<Record<string, { audio: number; video: number; sound: number; energy: number; frames: number; sent: number; state: string; via: string }>>
  /**
   * What our shared screen goes out as: its codec, images a second, height, what gives way first, the most images asked and how
   * much smaller each size is; and to tell where it is held back: the images the capture gives, what limits the encoder
   * (`cpu`, `bandwidth` or `none`), which encoder (the computer's chip or software) and the megabits a second sent.
   */
  screenSent(): Promise<{ codec: string; fps: number; width: number; height: number; keeps: string; most: number; maxBitrate: number; sizes: number[]; captured: number; limit: string; encoder: string; mbps: number } | null>
  /** Someone's screen as it arrives here: its size, images a second, megabits a second, codec and how often it froze. */
  screenSeen(id: string): Promise<{ width: number; height: number; fps: number; mbps: number; codec: string; freezes: number } | null>
  onChange(handler: () => void): () => void
}

/** Chosen devices, '' for the system's default; kept on this browser. */
export interface Devices { input: string; inputLabel?: string; output: string; camera: string }

/** Another connected microphone detected with active speech while the current mic stayed silent. */
export interface MicSuggestion { deviceId: string; label: string; category: string }

/** Anonymous mic/audio UX and streaming perf telemetry event (strict allowlist, zero PII, zero raw device names). */
export interface VoiceTelemetryEvent {
  event:
    | 'mic_open_default'
    | 'mic_open_comms'
    | 'mic_open_saved'
    | 'mic_rebound_label'
    | 'mic_open_failed'
    | 'mic_manual_switch'
    | 'mic_silent_detected'
    | 'mic_suggestion_accepted'
    | 'mic_suggestion_dismissed'
    | 'perf_hw_probe'
    | 'perf_stream_enc_init'
    | 'perf_stream_enc_health'
    | 'perf_stream_dec_health'
    | 'stream_track_ended'
  detail: string
}

/**
 * Noise suppression: « ai » runs the mic through DeepFilterNet3 (a neural network made for
 * speech at 48 kHz, in an AudioWorklet, nothing leaves the computer) and keeps keyboards, fans,
 * dogs and the street out; « browser » is the browser's own; « off » sends it raw. Echo
 * cancellation and automatic gain are the browser's.
 */
export interface VoiceSettings {
  noise: 'ai' | 'browser' | 'off'
  /** DeepFilterNet3 attenuation strength in dB (calibrated default: 70 dB). */
  aiSuppressionDb: number
  /** Reject short 10-30 ms mechanical keyboard transients before opening an idle open-mic gate. */
  keyboardFilter: boolean
  /** Open-mic release hold after last spoken frame, in ms (200..500). */
  gateHoldMs: number
  /** automatic input sensitivity (tracks ambient floor dynamically; hides manual threshold). */
  autoSensitivity?: boolean
  echo: boolean
  gain: boolean
  mode: 'voice' | 'ptt'
  /** Push-to-Talk release delay after key up, in ms (0..2000, default 200). */
  pttReleaseMs?: number
  pushToMute?: boolean
  /** In open mic with manual sensitivity, nothing goes out below this level, in dB. */
  gate: number
  /** How loud everyone is, on top of what is set per person: 0 to 1. */
  volume: number
  /** The size our screen goes out at, and its images a second (0: not chosen, the recommended one). Same table as the native app. */
  screenSize: ScreenSize | 0
  screenFps: ScreenFps | 0
  /** Camera outbound resolution preset. */
  camQuality: CamQuality
  /** Mirror local front-camera preview horizontally (remote viewers always see unmirrored). */
  camMirror: boolean
  /** Lightweight canvas radial center-preserve background blur (zero external CDN deps). */
  camBgBlur?: boolean
}

export type CamQuality = '720' | '1080' | '360'

/** Snapshot of live audio/video tracks for local recording & instant clipping. */
export interface RecordingSources {
  localMic: MediaStreamTrack | null
  localScreenAudio: MediaStreamTrack | null
  remoteAudio: Array<{ id: string; track: MediaStreamTrack; gain: number; muted: boolean; kind: 'voice' | 'screen' }>
  screens: ReadonlyMap<string, HTMLVideoElement>
  cams: ReadonlyMap<string, HTMLVideoElement>
  speaking: (id: string) => boolean
}

/**
 * What a viewer asks of a screen: « auto » follows the tile and the connection; a number holds one of the layers the
 * streamer announced, by its height.
 */
export type ScreenView = 'auto' | number

/** Someone as you hear them: 0 to 2 (up to 200% boost), and muted for you alone; the sound of their shared screen too. */
export interface Listen { volume: number; muted: boolean; screenMuted?: boolean; screenVolume?: number }

/** A remote participant currently present in the active LiveKit room. */
export interface LivePeer { id: string; name: string }

/** Web Audio gain boost + broadcast soft-limiter used when a peer's voice or screen volume exceeds 100% (up to 200%). */
export interface AudioBoost {
  source: MediaStreamAudioSourceNode
  gain: GainNode
  limiter: DynamicsCompressorNode
  dest: MediaStreamAudioDestinationNode
  out: HTMLAudioElement
}

/** Someone else in the call, as this browser receives them. */
export interface Peer {
  id: string
  audio: HTMLAudioElement | null
  audioBoost: AudioBoost | null
  /** The sound of their shared screen, apart from their voice. */
  screenAudio: HTMLAudioElement | null
  screenBoost: AudioBoost | null
  screenAudioTrack: RemoteTrack | null
  cam: HTMLVideoElement | null
  screen: HTMLVideoElement | null
  /** What plays in it: asked again, the new one may arrive before the old one leaves. */
  screenTrack: RemoteTrack | null
  /** Their screen is being asked again: its video waits for it, for a time once it has left. */
  screenHeld?: { until?: ReturnType<typeof setTimeout> }
  /** Their voice as it arrives: its level comes with the packets when they carry it, else it is measured here. */
  voice: RemoteTrack | null
  level: AnalyserNode | null
  lastVoice: number
  speaking: boolean
  /** Someone blocked, as last applied to their sound. */
  silenced?: boolean
}

/** A microphone as it was opened, and how. */
export type OpenedMic = {
  stream: MediaStream
  label: string
  deviceId: string
  groupId: string
  how: 'saved' | 'rebound' | 'comms' | 'default'
  usedAi: boolean
  stop(): void
  taken(): boolean
}

/** What changes while one is in a call. */
export interface Changing {
  // The call: the line it is on, where, and since when.
  line: Line
  channel: string | null
  joinedAt: number | null
  on: boolean
  joinGen: number
  callGen: number

  // The way to the media server.
  /** The room of our channel on the media server, and the library that speaks to it (loaded with the first call). */
  room: Room | null
  kit: typeof import('livekit-client') | null
  roomTarget: string | null
  roomUrl: string | null
  mediaAsked: boolean
  connectFails: number
  /** The way to the media server is being found again: the call is held meanwhile. */
  resuming: boolean
  resumeTimer: ReturnType<typeof setTimeout> | null
  reconnectTimestamps: number[]
  channelBitrate: number | undefined
  /** Post-quantum OpenMLS X-Wing + SFrame live state for the active voice/video call. */
  e2ee: VoiceE2eeState
  /** True while awaiting the initial E2EE gate before subscribing remote tracks or publishing local tracks. */
  e2eeGatePending: boolean
  mlsController: VoiceMlsController | null
  e2eeWorker: Worker | null
  e2eeKeyProvider: { dispose(): void } | null

  // Muted, deafened, the key held.
  muted: boolean
  deafened: boolean
  serverDeafened: boolean
  mutedBeforeDeafen: boolean
  muteDeafenGen: number
  ptmHeld: boolean
  pttHeld: boolean
  /** Someone blocked: their voice is not played, their volume and one's own mute of them are left as they are. */
  silenced: (id: string) => boolean
  allowVoiceInClips: boolean
  localRecording: boolean

  // The microphone.
  /** The microphone: with it we talk, without it (and `on`) we only listen. */
  mic: MediaStream | null
  /** What stops the mic in use: the capture, and the suppression's chain when there is one. */
  stopMic: (() => void) | null
  micWasTaken: (() => boolean) | null
  micTaken: boolean
  micOpening: boolean
  micOpenPromise: Promise<void> | null
  micBackPromise: Promise<boolean> | null
  micLostForeground: boolean
  fgMicRecoverAttempts: number
  fgMicRecoverWindowAt: number
  micLabel: string
  activeMicDeviceId: string
  activeMicGroupId: string
  activeMicLabel: string
  micChoiceGen: number
  micSwapGen: number
  lastMicSenderActive: boolean | null
  localMuteActionAt: number
  lastDefault: string
  noiseTrouble: '' | 'overload' | 'failed'
  micError: '' | 'denied' | 'missing'
  audioTxSilentReported: boolean

  // Its silence, and another one offered.
  micSuggestion: MicSuggestion | null
  micHeard: boolean
  micLoudMs: number
  deadSilenceMs: number
  unmutedSilentMs: number
  micProbeCount: number
  micProbeRunning: boolean
  nextProbeAt: number
  probeCleanup: (() => void) | null

  // The levels read.
  context: AudioContext | null
  micLevel: AnalyserNode | null
  /** A copy of the mic for the meters: the mic's own track goes silent whenever nothing is sent, and the gate must hear what is said. */
  micCopy: MediaStreamTrack | null
  meter: ReturnType<typeof setInterval> | null
  gateTimer: ReturnType<typeof setInterval> | null
  gateOpen: boolean
  iosLocalMicDb: number
  iosStatsAt: number
  iosStatsInFlight: boolean
  speaking: boolean
  /** The settings' test while no call holds the mic. */
  test: { stream: MediaStream; stop(): void } | null
  testLevel: AnalyserNode | null

  // What is heard and watched.
  blocked: boolean
  /** The screens on view here: theirs alone are heard. */
  watched: Set<string>
  /** Screens shown in external pop-out or PiP windows that must stay decoded even when the main tab is hidden. */
  keptScreens: Set<string>

  // The camera.
  camera: MediaStream | null
  rawCamera: MediaStream | null
  cameraVideo: HTMLVideoElement | null
  facing: 'user' | 'environment'
  previewStream: MediaStream | null
  previewRawStream: MediaStream | null
  stopPreviewBlur: (() => void) | null

  // The screen shared.
  display: MediaStream | null
  localVideo: HTMLVideoElement | null
  /** Swapping the live source: keeps viewers and presence steady until the new window arrives or cancels. */
  switching: boolean
  shareLabel: string
  shareAudioMuted: boolean
  /** The height of what is shown now, how it moves, and the layers it goes out in. */
  screenSource: number
  /** What the browser says is shown (a whole screen, a tab, a window): with the frame rate picked, how it moves. */
  screenSurface: string | undefined
  sentLayers: ScreenLayer[]
  sentWith: { size: ScreenSize; fps: ScreenFps } | null
  /** A video encoder in the graphics chip: the browser says H.264 is power efficient. Without one, never 60 images. */
  hardwareEncoder: boolean
}

/** What a call can do, by subject: one file each. */
export interface Parts {
  mute: ReturnType<typeof openMute>
  sending: ReturnType<typeof openSending>
  hearing: ReturnType<typeof openHearing>
  capture: ReturnType<typeof openCapture>
  probe: ReturnType<typeof openProbe>
  mics: ReturnType<typeof openMics>
  meters: ReturnType<typeof openMeters>
  check: ReturnType<typeof openCheck>
  people: ReturnType<typeof openPeople>
  seat: ReturnType<typeof openSeat>
  blur: ReturnType<typeof openBlur>
  cam: ReturnType<typeof openCamera>
  sharing: ReturnType<typeof openSharing>
  quality: ReturnType<typeof openQuality>
  watching: ReturnType<typeof openWatching>
  recording: ReturnType<typeof openRecording>
  health: ReturnType<typeof openHealth>
  signals: ReturnType<typeof openSignals>
  stats: ReturnType<typeof openStats>
  choices: ReturnType<typeof openChoices>
  media: ReturnType<typeof openMedia>
}

/** The calls of this browser: what they hold, and what they can do. */
export interface Call extends ReturnType<typeof openState>, Parts {}
