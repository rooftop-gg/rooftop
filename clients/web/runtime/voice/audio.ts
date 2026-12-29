/** The sound of this browser: which kind it is, and its audio contexts opened and closed without trouble. */

/** Detect iPhone / iPad / iPod (including iPadOS 13+ reporting MacIntel with touch points). */
export function isIosDevice(
  userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '',
  platform = typeof navigator !== 'undefined' ? navigator.platform : '',
  maxTouchPoints = typeof navigator !== 'undefined' ? (navigator.maxTouchPoints ?? 0) : 0,
): boolean {
  return /iPhone|iPad|iPod/i.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1)
}

/**
 * True when an audio track should be routed through a Web Audio GainNode.
 * - `want === 0`: mute the element directly (no GainNode needed).
 * - `want > 1`: boost above 100% requires GainNode on every platform.
 * - `0 < want < 1`: on iOS, `HTMLAudioElement.volume` is read-only (`1.0`), so attenuation
 *   MUST also go through a Web Audio `GainNode`.
 */
export function needsGainNodeRouting(want: number, isIos: boolean): boolean {
  if (!Number.isFinite(want) || want <= 0) return false
  if (want > 1) return true
  return isIos && want !== 1
}

/**
 * Safari's audio session (`navigator.audioSession`, iOS 16.4+) refuses to capture while it is 'ambient', the mode
 * Rooftop keeps outside calls so music from other apps plays on: getUserMedia throws InvalidStateError « AudioSession
 * category is not compatible with audio capture ». The call turns it to 'play-and-record' only once it is up, after
 * the microphone opened (iPhone app 1341, 2026-12-18), so every microphone opens after this.
 */
export function prepareCaptureSession(nav: unknown = typeof navigator === 'undefined' ? undefined : navigator): void {
  const session = (nav as { audioSession?: { type: string } } | undefined)?.audioSession
  if (!session || session.type === 'play-and-record') return
  try { session.type = 'play-and-record' } catch { /* a transition this WebKit refuses: getUserMedia says why */ }
}

export const openAudioContext = (sampleRate = 48_000, ios = false): AudioContext => {
  // On iOS Safari / WKWebView, forcing 48 kHz + interactive low-latency buffers collides with
  // WebRTC's `VoiceProcessingIO` AudioUnit and causes mic crackling; inherit the OS hardware rate.
  if (ios) return new AudioContext()
  try { return new AudioContext({ latencyHint: 'interactive', sampleRate }) }
  catch { return new AudioContext({ latencyHint: 'interactive' }) }
}

/** Resume a suspended AudioContext without emitting an unhandled `AudioContext is closed.` rejection. */
export const safeResumeAudioContext = (
  ctx: { state?: string; resume?: () => Promise<void> } | null | undefined,
): Promise<void> => {
  if (!ctx || ctx.state === 'closed' || ctx.state === 'running' || typeof ctx.resume !== 'function') {
    return Promise.resolve()
  }
  try { return Promise.resolve(ctx.resume()).catch(() => undefined) }
  catch { return Promise.resolve() }
}

/** Close an AudioContext idempotently without emitting an unhandled rejection if already closed. */
export const safeCloseAudioContext = (
  ctx: { state?: string; close?: () => Promise<void> } | null | undefined,
): void => {
  if (!ctx || ctx.state === 'closed' || typeof ctx.close !== 'function') return
  try { void Promise.resolve(ctx.close()).catch(() => undefined) }
  catch { /* already closed */ }
}
