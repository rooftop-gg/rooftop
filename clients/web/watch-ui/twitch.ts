/** The Twitch player: its chat, keeping a video in time with the room, and the plain frame when the player cannot load. */

import { isValidTwitchParent, twitchChatEmbedUrl, twitchEmbedUrl, WATCH_DRIFT_SEEK_MS, watchExternalUrl, watchPositionMs, type WatchState } from '../../../shared/protocol'
import type { TwitchEmbedPlayer } from './twitch-sdk'
import { el } from './helpers'
import type { WatchStageDeps, WatchStageState } from './types'

/** What it uses of createWatchController. */
interface Uses {
  availableStageWidth: () => number
  deps: WatchStageDeps
  frameWrap: HTMLDivElement
  isEffectivelyMuted: () => boolean
  s: WatchStageState
  tr: (fr: string, en: string) => string
}

export function twitchPart({
  availableStageWidth, deps, frameWrap, isEffectivelyMuted, s, tr,
}: Uses) {
  const webTwitchParent = (): string | null => {
    if (typeof location === 'undefined') return null
    if (location.protocol !== 'https:' && location.protocol !== 'http:') return null
    return isValidTwitchParent(location.hostname) ? location.hostname : null
  }

  const syncTwitchChat = (watch: WatchState | null): void => {
    const parent = webTwitchParent()
    const allow = Boolean(
      watch && watch.provider === 'twitch' && (watch.kind ?? 'live') === 'live'
      && s.twitchChatOpen && parent && availableStageWidth() >= 520,
    )
    if (!allow) {
      if (s.chatIframe) { s.chatIframe.remove(); s.chatIframe = null }
      return
    }
    const chatUrl = twitchChatEmbedUrl(watch!.videoId, parent)
    if (!chatUrl) {
      if (s.chatIframe) { s.chatIframe.remove(); s.chatIframe = null }
      return
    }
    if (s.chatIframe && s.chatIframe.src === chatUrl) return
    if (s.chatIframe) s.chatIframe.remove()
    const cf = document.createElement('iframe')
    cf.className = 'wt-twitch-chat'
    cf.src = chatUrl
    cf.title = `${watch!.title} · Twitch Chat`
    cf.referrerPolicy = 'strict-origin-when-cross-origin'
    s.chatIframe = cf
    frameWrap.append(cf)
  }

  const applyTwitchVodSync = (watch: WatchState, player: TwitchEmbedPlayer): void => {
    const expectedSec = watchPositionMs(watch) / 1000
    s.suppressUntil = Date.now() + 1400
    try {
      const cur = Number(player.getCurrentTime?.() ?? NaN)
      if (Number.isFinite(cur) && Math.abs(cur - expectedSec) * 1000 > WATCH_DRIFT_SEEK_MS) {
        s.localTimeSec = expectedSec
        s.lastTimeAt = Date.now()
        player.seek(expectedSec)
      }
      if (watch.playing) player.play()
      else player.pause()
    } catch {}
  }

  // Re-aligns a playing Twitch VOD viewer who buffered/stalled behind the room without resetting
  // suppressUntil on routine repaints or interfering with a controller's manual scrub.
  const syncTwitchVodDriftIfNeeded = (watch: WatchState): void => {
    if (watch.provider !== 'twitch' || watch.kind !== 'vod' || !watch.playing) return
    const nowMs = Date.now()
    if (nowMs <= s.suppressUntil) return
    const expectedSec = watchPositionMs(watch, nowMs) / 1000
    if (s.twitchPlayer && s.twitchVodReady) {
      try {
        const cur = Number(s.twitchPlayer.getCurrentTime?.() ?? NaN)
        if (Number.isFinite(cur) && cur >= 0 && Math.abs(cur - expectedSec) * 1000 > WATCH_DRIFT_SEEK_MS) {
          s.suppressUntil = nowMs + 1400
          s.localTimeSec = expectedSec
          s.lastTimeAt = nowMs
          s.twitchPlayer.seek(expectedSec)
        }
      } catch {}
    }
  }

  const mountTwitchFallbackIframe = (
    watch: WatchState,
    kind: 'live' | 'vod' | 'clip',
    parent: string,
    expectedSec: number,
  ): void => {
    const mutedNow = isEffectivelyMuted()
    if (kind === 'clip' && mutedNow) {
      if (s.iframe) { s.iframe.remove(); s.iframe = null }
      s.clipSuppressed = true
      s.twitchFallbackMuted = true
      const fb = el('div', 'wt-twitch-fallback')
      fb.append(
        el('b', '', watch.title),
        el('span', '', deps.isDeafened?.()
          ? tr('Son coupé (casque en sourdine).', 'Audio muted (deafened).')
          : tr('Son du clip coupé.', 'Clip audio muted.')),
      )
      frameWrap.replaceChildren(fb)
      syncTwitchChat(watch)
      return
    }
    s.clipSuppressed = false
    const embedUrl = twitchEmbedUrl(watch.videoId, kind, parent, {
      autoplay: kind === 'vod' ? watch.playing : true,
      muted: mutedNow,
      startSec: kind === 'vod' ? expectedSec : 0,
    })
    if (!embedUrl) {
      const fb = el('div', 'wt-twitch-fallback')
      fb.append(
        el('b', '', watch.title),
        el('span', '', tr('Ouvre ce live sur Twitch (lecteur intégré requis >= 400×300 sur domaine HTTPS).', 'Open this stream on Twitch (embedded player requires >= 400x300 on an HTTPS host).')),
      )
      const link = el('a', 'b b-main b-sm', 'Twitch ↗')
      link.href = watchExternalUrl(watch)
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      fb.append(link)
      frameWrap.replaceChildren(fb)
      return
    }
    const next = document.createElement('iframe')
    next.className = 'wt-iframe'
    next.src = embedUrl
    next.title = watch.title
    next.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture'
    next.allowFullscreen = true
    next.referrerPolicy = 'strict-origin-when-cross-origin'
    s.iframe = next
    s.twitchFallbackPlaying = watch.playing
    s.twitchFallbackMuted = mutedNow
    frameWrap.replaceChildren(next)
    syncTwitchChat(watch)
  }
  return {
    webTwitchParent, syncTwitchChat, applyTwitchVodSync, syncTwitchVodDriftIfNeeded, mountTwitchFallbackIframe,
  }
}
