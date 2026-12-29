/**
 * Security boundary: Rooftop's Web app origin holds user E2EE keys in IndexedDB, so we NEVER
 * inject third-party JavaScript (`https://player.twitch.tv/js/embed/v1.js`) into the app document
 * (`script-src 'self' 'wasm-unsafe-eval'`). Callers fall back cleanly to the cross-origin Twitch
 * `<iframe>` player.
 */

export interface TwitchEmbedPlayer {
  play(): void
  pause(): void
  seek(timestampSec: number): void
  setChannel(channel: string): void
  setVolume?(volume: number): void
  setMuted?(muted: boolean): void
  getCurrentTime(): number
  addEventListener(event: string, cb: () => void): void
}

interface TwitchPlayerCtor {
  new (element: HTMLElement | string, options: Record<string, unknown>): TwitchEmbedPlayer
  READY: string
  PLAY: string
  PAUSE: string
  ENDED: string
}

export function loadTwitchEmbedSdk(): Promise<TwitchPlayerCtor | null> {
  return Promise.resolve(null)
}
