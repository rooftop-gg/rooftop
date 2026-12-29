/** Mounting the right player for what the room watches, keeping it in step, and taking it down. */

import { WATCH_DRIFT_SEEK_MS, watchExternalUrl, watchMountStartSec, watchPositionMs, type WatchProvider, type WatchState, youtubeEmbedUrl } from '../../../shared/protocol'
import { el, fmtTwitchTime } from './helpers'
import { loadTwitchEmbedSdk, type TwitchEmbedPlayer } from './twitch-sdk'
import type { WatchStageDeps, WatchStageState } from './types'

/** What it uses of createWatchController. */
interface Uses {
  applyLocalAudio: () => void
  applyTwitchVodSync: (watch: WatchState, player: TwitchEmbedPlayer) => void
  availableStageWidth: () => number
  clearYtError: () => void
  deps: WatchStageDeps
  frameWrap: HTMLDivElement
  isEffectivelyMuted: () => boolean
  mountTwitchFallbackIframe: (watch: WatchState, kind: "live" | "vod" | "clip", parent: string, expectedSec: number) => void
  s: WatchStageState
  syncTwitchChat: (watch: WatchState | null) => void
  syncTwitchVodDriftIfNeeded: (watch: WatchState) => void
  syncYouTubeDriftIfNeeded: (watch: WatchState) => void
  tr: (fr: string, en: string) => string
  watchKeyOf: (w: Pick<WatchState, "provider" | "kind" | "videoId">) => string
  webTwitchParent: () => string | null
  ytCommand: (func: string, args?: unknown[]) => void
}

export function playerPart({
  applyLocalAudio, applyTwitchVodSync, availableStageWidth, clearYtError, deps, frameWrap, isEffectivelyMuted,
  mountTwitchFallbackIframe, s, syncTwitchChat, syncTwitchVodDriftIfNeeded, syncYouTubeDriftIfNeeded, tr,
  watchKeyOf, webTwitchParent, ytCommand,
}: Uses) {
  const syncIframeToState = (watch: WatchState, forceReload = false): void => {
    const provider: WatchProvider = watch.provider === 'twitch' ? 'twitch' : 'youtube'
    const key = watchKeyOf(watch)
    const syncSig = `${key}|${watch.playing ? 1 : 0}|${watch.live ? 1 : 0}|${Math.floor(watch.atMs)}|${watch.updatedAt}`
    const expectedSec = watchPositionMs(watch) / 1000
    frameWrap.classList.toggle('twitch', provider === 'twitch')

    if (provider === 'twitch') {
      const kind = watch.kind ?? 'live'
      const parent = webTwitchParent()
      if (!parent || availableStageWidth() < 400) {
        s.twitchMountToken += 1
        s.twitchVodReady = false
        if (s.twitchPlayer) { try { s.twitchPlayer.pause() } catch {}; s.twitchPlayer = null }
        if (s.twitchSlot) { s.twitchSlot.remove(); s.twitchSlot = null }
        if (s.iframe) { s.iframe.remove(); s.iframe = null }
        if (s.chatIframe) { s.chatIframe.remove(); s.chatIframe = null }
        s.mountedKey = key
        s.mountedProvider = 'twitch'
        s.twitchMode = ''
        const fb = el('div', 'wt-twitch-fallback')
        fb.append(
          el('b', '', watch.title),
          el('span', '', tr('Agrandis la fenêtre ou ferme le chat (>= 400×300) pour le lecteur intégré, ou ouvre sur Twitch.', 'Widen the window or close chat (>= 400x300) for the embedded player, or open on Twitch.')),
        )
        const link = el('a', 'b b-main b-sm', 'Twitch ↗')
        link.href = watchExternalUrl(watch)
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        fb.append(link)
        frameWrap.replaceChildren(fb)
        return
      }

      if (!forceReload && s.mountedKey === key && (s.iframe || s.twitchPlayer || s.twitchSlot || s.clipSuppressed)) {
        applyLocalAudio()
        if (kind === 'vod') {
          if (syncSig !== s.lastSyncedSig) {
            if (s.twitchPlayer) {
              // Only consume syncSig once the Twitch SDK player is ready; otherwise READY will apply the latest state.
              if (s.twitchVodReady) {
                s.lastSyncedSig = syncSig
                applyTwitchVodSync(watch, s.twitchPlayer)
              }
            } else if (s.iframe) {
              s.lastSyncedSig = syncSig
              if (s.twitchFallbackPlaying !== watch.playing || Math.abs(s.localTimeSec - expectedSec) * 1000 > WATCH_DRIFT_SEEK_MS) {
                s.localTimeSec = expectedSec
                s.lastTimeAt = Date.now()
                mountTwitchFallbackIframe(watch, 'vod', parent, expectedSec)
              }
            }
          } else {
            syncTwitchVodDriftIfNeeded(watch)
          }
        }
        syncTwitchChat(watch)
        return
      }

      if (!forceReload && s.mountedProvider === 'twitch' && s.twitchPlayer && kind === 'live' && (s.twitchMode === 'live' || s.twitchMode === 'vod')) {
        try {
          s.twitchMountToken += 1
          s.twitchVodReady = false
          s.twitchPlayer.setChannel(watch.videoId)
          s.mountedKey = key
          s.twitchMode = 'live'
          syncTwitchChat(watch)
          return
        } catch {}
      }

      s.twitchMountToken += 1
      s.twitchVodReady = false
      const token = s.twitchMountToken
      if (s.twitchPlayer) { try { s.twitchPlayer.pause() } catch {}; s.twitchPlayer = null }
      if (s.twitchSlot) { s.twitchSlot.remove(); s.twitchSlot = null }
      if (s.iframe) { ytCommand('pauseVideo'); s.iframe.remove(); s.iframe = null }
      if (s.chatIframe) { s.chatIframe.remove(); s.chatIframe = null }
      s.mountedKey = key
      s.mountedProvider = 'twitch'
      s.twitchMode = kind
      s.lastSyncedSig = kind === 'vod' ? '' : syncSig
      s.localTimeSec = expectedSec
      s.lastTimeAt = Date.now()
      s.lastPlayerState = -1

      if (kind === 'clip') {
        mountTwitchFallbackIframe(watch, 'clip', parent, 0)
        return
      }

      const slot = el('div', 'wt-twitch-slot')
      s.twitchSlot = slot
      frameWrap.replaceChildren(slot)
      syncTwitchChat(watch)

      void loadTwitchEmbedSdk().then((PlayerCtor) => {
        if (token !== s.twitchMountToken || !s.activeWatch || watchKeyOf(s.activeWatch) !== key) return
        const curWatch = s.activeWatch
        const expNow = watchPositionMs(curWatch) / 1000
        if (!PlayerCtor) {
          s.twitchSlot = null
          mountTwitchFallbackIframe(curWatch, kind, parent, expNow)
          return
        }
        try {
          s.suppressUntil = Date.now() + 2500
          const opts: Record<string, unknown> = {
            width: '100%',
            height: '100%',
            parent: [parent],
            autoplay: kind === 'vod' ? curWatch.playing : true,
            muted: isEffectivelyMuted(),
          }
          if (kind === 'vod') {
            opts.video = curWatch.videoId
            s.localTimeSec = expNow
            if (expNow > 1) opts.time = fmtTwitchTime(expNow)
          } else {
            opts.channel = curWatch.videoId
          }
          const player = new PlayerCtor(slot, opts)
          s.twitchPlayer = player
          player.addEventListener(PlayerCtor.READY, () => {
            if (token !== s.twitchMountToken || !s.activeWatch || watchKeyOf(s.activeWatch) !== key) return
            applyLocalAudio()
            if (kind === 'vod') {
              s.lastSyncedSig = `${watchKeyOf(s.activeWatch)}|${s.activeWatch.playing ? 1 : 0}|${s.activeWatch.live ? 1 : 0}|${Math.floor(s.activeWatch.atMs)}|${s.activeWatch.updatedAt}`
              applyTwitchVodSync(s.activeWatch, player)
              s.localTimeSec = watchPositionMs(s.activeWatch) / 1000
              s.lastTimeAt = Date.now()
              s.twitchVodReady = true
            }
          })
          if (kind === 'vod') {
            player.addEventListener(PlayerCtor.PLAY, () => {
              if (token !== s.twitchMountToken || Date.now() <= s.suppressUntil) return
              if (!s.activeWatch || !s.activeChannelId || s.activeWatch.provider !== 'twitch' || s.activeWatch.kind !== 'vod') return
              if (s.activeWatch.playing) return
              if (s.activeCanControl) {
                s.suppressUntil = Date.now() + 900
                const cur = Number(player.getCurrentTime?.() ?? s.localTimeSec)
                if (Number.isFinite(cur) && cur >= 0) s.localTimeSec = cur
                deps.sendWatch(s.activeChannelId, { op: 'play', atMs: Math.max(0, Math.floor(s.localTimeSec * 1000)) })
              } else {
                s.suppressUntil = Date.now() + 900
                try { player.pause() } catch {}
              }
            })
            player.addEventListener(PlayerCtor.PAUSE, () => {
              if (token !== s.twitchMountToken || Date.now() <= s.suppressUntil) return
              if (!s.activeWatch || !s.activeChannelId || s.activeWatch.provider !== 'twitch' || s.activeWatch.kind !== 'vod') return
              if (!s.activeWatch.playing) return
              if (s.activeCanControl) {
                s.suppressUntil = Date.now() + 900
                const cur = Number(player.getCurrentTime?.() ?? s.localTimeSec)
                if (Number.isFinite(cur) && cur >= 0) s.localTimeSec = cur
                deps.sendWatch(s.activeChannelId, { op: 'pause', atMs: Math.max(0, Math.floor(s.localTimeSec * 1000)) })
              } else {
                s.suppressUntil = Date.now() + 900
                try { player.play() } catch {}
              }
            })
            player.addEventListener(PlayerCtor.ENDED, () => {
              if (token !== s.twitchMountToken || Date.now() <= s.suppressUntil) return
              if (!s.activeWatch || !s.activeChannelId || !s.activeCanControl) return
              s.suppressUntil = Date.now() + 1500
              deps.sendWatch(s.activeChannelId, { op: 'next', videoId: s.activeWatch.videoId })
            })
          }
        } catch {
          s.twitchSlot = null
          s.twitchPlayer = null
          mountTwitchFallbackIframe(curWatch, kind, parent, expNow)
        }
      })
      return
    }

    s.twitchMountToken += 1
    s.twitchVodReady = false
    if (s.twitchPlayer) { try { s.twitchPlayer.pause() } catch {}; s.twitchPlayer = null }
    if (s.twitchSlot) { s.twitchSlot.remove(); s.twitchSlot = null }
    s.twitchMode = ''
    if (s.chatIframe) { s.chatIframe.remove(); s.chatIframe = null }
    if (forceReload || !s.iframe || s.mountedKey !== key) {
      clearYtError()
      if (s.mountedKey !== key) s.ytRetryKey = ''
      s.mountedKey = key
      s.mountedProvider = 'youtube'
      s.lastSyncedSig = syncSig
      s.suppressUntil = Date.now() + 1400
      const mountStartSec = watchMountStartSec(expectedSec, watch.live)
      s.localTimeSec = mountStartSec
      s.lastTimeAt = Date.now()
      s.lastPlayerState = -1
      const origin = typeof location !== 'undefined' && /^https?:/.test(location.origin) ? location.origin : undefined
      const next = document.createElement('iframe')
      next.className = 'wt-iframe'
      next.src = youtubeEmbedUrl(watch.videoId, origin, {
        autoplay: watch.playing,
        muted: isEffectivelyMuted(),
        startSec: mountStartSec,
        host: s.ytMainHostKey === key ? 'youtube' : 'youtube-nocookie',
      })
      next.title = watch.title
      next.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share'
      next.allowFullscreen = true
      next.referrerPolicy = 'strict-origin-when-cross-origin'
      next.addEventListener('load', () => {
        next.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), '*')
        setTimeout(() => {
          if (s.iframe !== next || !s.activeWatch || (s.activeWatch.provider ?? 'youtube') !== 'youtube') return
          s.suppressUntil = Date.now() + 1200
          applyLocalAudio()
          if (s.activeWatch.playing) ytCommand('playVideo')
          else ytCommand('pauseVideo')
        }, 350)
      })
      s.iframe = next
      frameWrap.replaceChildren(next)
      return
    }
    if (s.lastAppliedMuted !== isEffectivelyMuted() || s.lastAppliedVolPct !== Math.round(s.localVolPct)) applyLocalAudio()
    // Unrelated room repaints (presence, voice ticks, chat lines) carry the same server WatchState:
    // keep suppressUntil and play/pause untouched, while still correcting real viewer drift when playing.
    if (syncSig === s.lastSyncedSig) {
      syncYouTubeDriftIfNeeded(watch)
      return
    }
    s.lastSyncedSig = syncSig
    s.suppressUntil = Date.now() + 1400
    if (!watch.live && Math.abs(s.localTimeSec - expectedSec) * 1000 > WATCH_DRIFT_SEEK_MS) {
      s.localTimeSec = expectedSec
      s.lastTimeAt = Date.now()
      ytCommand('seekTo', [expectedSec, true])
    }
    if (watch.playing && !(typeof document !== 'undefined' && document.hidden)) ytCommand('playVideo')
    else ytCommand('pauseVideo')
  }

  const tearDownPlayer = (): void => {
    s.twitchMountToken += 1
    s.twitchVodReady = false
    if (s.twitchPlayer) {
      try { s.twitchPlayer.pause() } catch {}
      s.twitchPlayer = null
    }
    if (s.twitchSlot) {
      s.twitchSlot.remove()
      s.twitchSlot = null
    }
    s.twitchMode = ''
    s.clipSuppressed = false
    s.twitchFallbackMuted = false
    if (s.iframe) {
      ytCommand('pauseVideo')
      s.iframe.remove()
      s.iframe = null
    }
    if (s.chatIframe) {
      s.chatIframe.remove()
      s.chatIframe = null
    }
    clearYtError()
    s.mountedKey = ''
    s.mountedProvider = 'youtube'
    frameWrap.classList.remove('twitch')
    s.localTimeSec = 0
    s.lastTimeAt = 0
    s.lastPlayerState = -1
    s.lastSyncedSig = ''
    if (s.clockTimer) {
      clearInterval(s.clockTimer)
      s.clockTimer = null
    }
  }
  return { syncIframeToState, tearDownPlayer }
}
