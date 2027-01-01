import {
  offeredSizes, recommendScreen, type ScreenFps, type ScreenLayer, screenLayers, type ScreenSize, tighterScreen,
} from '../../../../shared/screen-quality'
import { keep, UPLOAD_KEY } from './kept'
import type { Call, Voice } from './types'

/**
 * What a screen is: a game moves (its frames kept before its sharpness), a whole screen or a browser tab is mostly
 * text: the « text » hint tells the encoder to keep every letter sharp (screen-content tools, no blur on edges),
 * frames given up first. The browser does not say which app a window is: a window counts as a game.
 * A frame rate the streamer picks says it instead: 30 « texte net » keeps the letters, 60 « mouvement fluide » the frames.
 */
export type ScreenHint = 'motion' | 'text'

export function screenHintFor(
  surface: string | undefined,
  picked: number = 0,
  effectiveFps: number = 0,
): ScreenHint {
  if (picked === 30) return 'text'
  if (picked >= 60 || effectiveFps >= 60) return 'motion'
  return surface === 'monitor' || surface === 'browser' ? 'text' : 'motion'
}

/** What the encoder gives up first when the connection tightens: the sharpness of what moves, the frames of what is text. */
export function screenKeeps(hint: ScreenHint): RTCDegradationPreference {
  return hint === 'motion' ? 'maintain-framerate' : 'maintain-resolution'
}

const H264_HW_PROBE_PROFILES = [
  'video/h264; profile-level-id=42e01f',
  'video/h264; profile-level-id=42001f',
  'video/h264; profile-level-id=4d001f',
  'video/h264',
] as const

/**
 * Probes browser WebRTC H.264 hardware encoder support across standard profile-level-id strings.
 * Chromium/Edge often report `supported: false` or `powerEfficient: false` for bare `video/h264`
 * without `profile-level-id`, which previously downgraded capable GPUs to single-layer 1080p30.
 * Returns `false` when the browser answers for H.264 without any power-efficient profile, and
 * `null` only when `encodingInfo` is absent or throws on every probe.
 */
export async function probeWebHardwareEncoder(
  encodingInfo?: (cfg: MediaEncodingConfiguration) => Promise<{ supported?: boolean; powerEfficient?: boolean }>,
): Promise<boolean | null> {
  if (!encodingInfo) return null
  let sawAnswer = false
  for (const contentType of H264_HW_PROBE_PROFILES) {
    try {
      const info = await encodingInfo({
        type: 'webrtc',
        video: { contentType, width: 1920, height: 1080, bitrate: 6_000_000, framerate: 60 },
      })
      if (!info) continue
      sawAnswer = true
      if (info.supported && info.powerEfficient) return true
    } catch { /* ignore unsupported codec string */ }
  }
  return sawAnswer ? false : null
}

/** The part of a sender a screen's new quality needs (RTCRtpSender). */
export type ScreenSender = Pick<RTCRtpSender, 'getParameters' | 'setParameters'>

/**
 * Another size or frame rate on a screen that already goes out: each layer it sends takes its new height, frame rate
 * and bitrate in place, so viewers keep the same stream, without a blink. A live sender keeps its number of layers:
 * with fewer new layers the smallest goes out twice, with more the smallest are left out. `sourceHeight`: the height
 * the capture gives now. Returns the layers really sent (smallest first, each once: what viewers may pick), or null when
 * the browser refuses (the screen then goes out again).
 */
export async function retuneScreenSender(sender: ScreenSender | undefined, layers: ScreenLayer[], sourceHeight: number, keeps?: RTCDegradationPreference): Promise<ScreenLayer[] | null> {
  if (!sender || layers.length === 0) return null
  const params = sender.getParameters() as RTCRtpSendParameters & { degradationPreference?: RTCDegradationPreference }
  const encodings = params.encodings ?? []
  if (encodings.length === 0) return null
  const sent: ScreenLayer[] = []
  // Smallest first, as the layers are: the most scaled down is the smallest picture (equal ones stay in their order).
  const order = encodings.map((_, i) => i).sort((a, b) => (encodings[b]!.scaleResolutionDownBy ?? 1) - (encodings[a]!.scaleResolutionDownBy ?? 1))
  order.forEach((index, rank) => {
    const layer = layers[Math.max(0, layers.length - order.length + rank)]!
    if (sent[sent.length - 1] !== layer) sent.push(layer)
    const encoding = encodings[index]!
    encoding.maxBitrate = layer.kbps * 1000
    encoding.maxFramerate = layer.fps
    if (sourceHeight > 0) encoding.scaleResolutionDownBy = Math.max(1, sourceHeight / layer.height)
  })
  try {
    if (keeps) params.degradationPreference = keeps
    await sender.setParameters(params)
    return sent
  } catch {
    // A browser that does not take what to give up first still takes the new layers.
    if (!keeps) return null
    try {
      delete params.degradationPreference
      await sender.setParameters(params)
      return sent
    } catch {
      return null
    }
  }
}

/**
 * Computes `applyConstraints` bounds for a live screen track without permanently trapping
 * mid-share upgrades (e.g. 1080p -> 4K) when a browser or canvas capture omits `getCapabilities()`.
 */
export function computeFitConstraints(
  choice: { size: ScreenSize; fps: ScreenFps },
  capabilities: { width?: { max?: number }; height?: { max?: number } } | undefined,
  settings: { width?: number; height?: number },
  knownSourceHeight: number,
): MediaTrackConstraints {
  const curW = settings.width || 1920
  const curH = settings.height || 1080
  const aspect = curW > 0 && curH > 0 ? curW / curH : 16 / 9
  const ownHeight = capabilities?.height?.max || Math.max(knownSourceHeight || 0, curH)
  const ownWidth = capabilities?.width?.max || (ownHeight > curH ? Math.round(ownHeight * aspect) : curW)
  const scale = Math.min(1, choice.size / ownHeight)
  return {
    frameRate: { ideal: choice.fps },
    width: { max: Math.round(ownWidth * scale) },
    height: { max: Math.round(ownHeight * scale) },
  }
}

/** Screen height in physical pixels for the browser's display (browser zoom-out never shrinks below screen.height). */
export function displayPixelHeight(screenHeight: number, dpr: number): number {
  if (!Number.isFinite(screenHeight) || screenHeight <= 0) return 0
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
  return Math.max(Math.round(screenHeight), Math.round(screenHeight * scale))
}

/** Resolves the effective web screen choice from saved settings, live source height (0 when idle), and display height. */
export function resolveWebScreenChoice(
  savedSize: ScreenSize | 0 | undefined,
  savedFps: ScreenFps | 0 | undefined,
  screenSource: number,
  displayHeight: number,
  uploadKbps: number,
  hardwareEncoder: boolean,
  liveSentWith: { size: ScreenSize; fps: ScreenFps } | null,
): { size: ScreenSize; fps: ScreenFps } {
  const source = screenSource || displayHeight
  const offered = offeredSizes(source)
  const fit = liveSentWith || recommendScreen(uploadKbps, hardwareEncoder, source)
  const size = savedSize && offered.includes(savedSize) ? savedSize : fit.size
  return { size, fps: savedFps || fit.fps }
}

/** The size and the images a second our screen goes out at: chosen, or what the connection and the computer hold. */
export const openQuality = (call: Call) => {
  const { settings } = call
  const screenHint = (): ScreenHint => {
    const choice = screenChoice()
    const effectiveFps = call.hardwareEncoder ? choice.fps : Math.min(choice.fps, 30)
    return screenHintFor(call.screenSurface, settings.screenFps, effectiveFps)
  }

  const isWayland = (): boolean => Boolean((globalThis as { rooftop?: { wayland?: boolean } }).rooftop?.wayland)

  /** What is shown, at its own size: the most the capture says it can give (a 1440p option needs a source that tall). */
  function sourceHeight(track: MediaStreamTrack): number {
    const can = track.getCapabilities?.() as { height?: { max?: number } } | undefined
    return can?.height?.max || track.getSettings().height || 0
  }

  /** The chosen size and frame rate, or the recommended one while nothing is chosen. */
  function screenChoice(): { size: ScreenSize; fps: ScreenFps } {
    return resolveWebScreenChoice(
      settings.screenSize,
      settings.screenFps,
      call.screenSource,
      ownScreenHeight(),
      lastUploadKbps(),
      call.hardwareEncoder,
      call.display ? call.sentWith : null,
    )
  }

  /**
   * What the upload holds: the bandwidth estimate of the call's connection (`availableOutgoingBitrate` of its active
   * candidate pair, read on any track we send), kept for the next share. No test of its own: the call measures it.
   */
  async function uploadKbps(): Promise<number> {
    const sender = [...call.room?.localParticipant.trackPublications.values() ?? []].map((one) => one.track?.sender).find(Boolean)
    if (!sender) return 0
    type Report = { type: string; id?: string; selectedCandidatePairId?: string; nominated?: boolean; state?: string; availableOutgoingBitrate?: number }
    const reports = [...((await sender.getStats().catch(() => new Map())).values() as Iterable<Report>)]
    const chosen = reports.find((one) => one.type === 'transport')?.selectedCandidatePairId
    const pair = reports.find((one) => one.type === 'candidate-pair' && (chosen ? one.id === chosen : one.nominated && one.state === 'succeeded'))
    const kbps = Math.round((pair?.availableOutgoingBitrate ?? 0) / 1000)
    if (kbps > 0) keep(UPLOAD_KEY, kbps)
    return kbps
  }

  /** Before anything is shown: this screen's own height, in pixels. */
  const ownScreenHeight = (): number => typeof screen !== 'undefined' ? displayPixelHeight(screen.height, devicePixelRatio) : 0

  const lastUploadKbps = (): number => { try { const kept = Number(localStorage.getItem(UPLOAD_KEY)); return Number.isFinite(kept) && kept > 0 ? kept : 0 } catch { return 0 } }

  void (async () => {
    const mc = typeof navigator !== 'undefined' ? navigator.mediaCapabilities : undefined
    const hw = await probeWebHardwareEncoder(mc?.encodingInfo ? (cfg) => mc.encodingInfo(cfg) : undefined)
    if (hw !== null) call.hardwareEncoder = hw
  })()

  /** Down to the chosen size when the screen or window is larger, never up: its own size is the most the capture can give.
   *  On Linux/Wayland PipeWire, applyConstraints() tears down the DesktopCaptureDevice and reopens xdg-desktop-portal a second time,
   *  so we never mutate constraints on the live display track there (the WebRTC encoder caps resolution & fps cleanly). */
  async function fit(track: MediaStreamTrack): Promise<void> {
    if (isWayland()) return
    const choice = screenChoice()
    const can = track.getCapabilities?.() as { width?: { max?: number }; height?: { max?: number } } | undefined
    const constraints = computeFitConstraints(choice, can, track.getSettings?.() ?? {}, call.screenSource)
    await track.applyConstraints(constraints).catch(() => undefined)
  }

  /**
   * Another size or frame rate, while sharing: the layers already sent take it in place (Wayland too, the capture is not
   * touched there), viewers keep watching. Only a browser that refuses sends the screen again (a blink for viewers).
   */
  async function restyle(): Promise<void> {
    const track = call.display?.getVideoTracks()[0]
    if (!track) return
    track.contentHint = screenHint()
    await fit(track)
    const local = call.room?.state === 'connected' ? call.room.localParticipant : null
    const screenPub = local && call.kit ? [...local.trackPublications.values()].find((p) => p.source === call.kit!.Track.Source.ScreenShare) : undefined
    const sent = screenPub?.track as (NonNullable<typeof screenPub>['track'] & { simulcastCodecs?: Map<string, { sender?: RTCRtpSender }> }) | undefined
    if (sent?.sender && sent.mediaStreamTrack === track) {
      const choice = screenChoice()
      const height = track.getSettings?.().height ?? 0
      const layers = screenLayers(choice.size, choice.fps, call.hardwareEncoder, call.screenSource || height)
      // The backup codec (H.264 under AV1) goes out on its own sender, with the same layers.
      const senders = [...new Set([sent.sender, ...[...sent.simulcastCodecs?.values() ?? []].map((one) => one.sender)])].filter((one): one is RTCRtpSender => !!one)
      const tuned = await Promise.all(senders.map((sender) => retuneScreenSender(sender, layers, height, screenKeeps(screenHint()))))
      if (tuned[0]) {
        // What viewers may pick: the layers the main sender really carries (a live sender keeps its number of layers).
        call.sentLayers = tuned[0]
        call.sentWith = choice
        call.seat.announce()
        return
      }
    }
    if (screenPub?.track) try { await local?.unpublishTrack(screenPub.track, false) } catch { /* already gone */ }
    await call.sending.publish(track, 'screen')
    call.seat.announce()
  }

  const screenRecommended: Voice['screenRecommended'] = () => { return recommendScreen(lastUploadKbps(), call.hardwareEncoder, call.screenSource || ownScreenHeight()) }

  const screenTighter: Voice['screenTighter'] = async () => {
    if (!call.display) return null
    const now = screenChoice()
    return tighterScreen(now.size, now.fps, await uploadKbps(), call.hardwareEncoder, call.screenSource)
  }

  const screenSizes: Voice['screenSizes'] = () => { return offeredSizes(call.screenSource || ownScreenHeight()) }

  return { screenHint, isWayland, sourceHeight, screenChoice, uploadKbps, fit, restyle, screenRecommended, screenTighter, screenSizes }
}
