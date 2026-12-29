/** The YouTube player: its errors, its commands, keeping it in time with the room, its sound, and what it tells us. */

import { detectWatchScrub, WATCH_DRIFT_SEEK_MS, watchPositionMs, type WatchState } from '../../../shared/protocol'
import { textButton } from '../buttons'
import { el } from './helpers'
import type { WatchStageDeps, WatchStageState } from './types'

/** What it uses of createWatchController. */
interface Uses {
  deps: WatchStageDeps
  frameWrap: HTMLDivElement
  mountTwitchFallbackIframe: (watch: WatchState, kind: "live" | "vod" | "clip", parent: string, expectedSec: number) => void
  onAudioSync?: () => void
  s: WatchStageState
  syncIframeToState: (watch: WatchState, forceReload?: boolean) => void
  tr: (fr: string, en: string) => string
  webTwitchParent: () => string | null
}

export function youtubePart({
  deps, frameWrap, mountTwitchFallbackIframe, onAudioSync, s, syncIframeToState, tr, webTwitchParent,
}: Uses) {
  const clearYtError = (): void => {
    if (s.ytErrOverlay) {
      s.ytErrOverlay.remove()
      s.ytErrOverlay = null
    }
  }

  const showYtError = (code: number, detail: string): void => {
    if (!s.activeWatch || (s.activeWatch.provider ?? 'youtube') !== 'youtube') return
    clearYtError()
    const blocked = code === 101 || code === 150 || code === 100
    const box = el('div', 'wt-yt-error')
    box.setAttribute('role', 'alert')
    box.append(
      el(
        'b',
        '',
        blocked
          ? tr('Lecture intégrée désactivée sur cette vidéo', 'Embedded playback disabled for this video')
          : tr('Lecture YouTube interrompue', 'YouTube playback interrupted'),
      ),
      el(
        'p',
        '',
        blocked
          ? tr(
              "L'auteur de cette vidéo n'autorise pas sa lecture en dehors de YouTube.",
              'The uploader disabled playback outside YouTube for this video.',
            )
          : tr(
              `YouTube a interrompu le flux (${detail || code || 'erreur'}). Tu peux réessayer ou ouvrir la vidéo sur YouTube.`,
              `YouTube interrupted the stream (${detail || code || 'error'}). You can retry or open the video on YouTube.`,
            ),
      ),
    )
    const acts = el('div', 'wt-yt-error-acts')
    const retryBtn = textButton('b b-main b-sm', tr('Réessayer', 'Retry'), () => {
      if (!s.activeWatch || (s.activeWatch.provider ?? 'youtube') !== 'youtube') return
      s.ytRetryKey = s.mountedKey
      s.ytRetryAt = Date.now()
      syncIframeToState(s.activeWatch, true)
    })
    acts.append(retryBtn)
    const sec = Math.max(0, Math.floor(watchPositionMs(s.activeWatch) / 1000))
    const openLink = el('a', 'b b-soft b-sm', tr('Ouvrir sur YouTube ↗', 'Open on YouTube ↗'))
    openLink.href = `https://www.youtube.com/watch?v=${encodeURIComponent(s.activeWatch.videoId)}${!s.activeWatch.live && sec > 1 ? `&t=${sec}s` : ''}`
    openLink.target = '_blank'
    openLink.rel = 'noopener noreferrer'
    acts.append(openLink)
    box.append(acts)
    s.ytErrOverlay = box
    frameWrap.append(box)
  }
  const handleYtPlaybackError = (code: number, detail: string): void => {
    if (!s.activeWatch || (s.activeWatch.provider ?? 'youtube') !== 'youtube') return
    if (s.ytErrOverlay) return
    const authRetry = (detail === 'auth' || code === 153) && s.ytMainHostKey !== s.mountedKey
    if (authRetry) {
      s.ytMainHostKey = s.mountedKey
      syncIframeToState(s.activeWatch, true)
      return
    }
    const recoverable = code === 5 || /^ump\./i.test(detail)
    const now = Date.now()
    if (recoverable && s.activeWatch.playing && (s.ytRetryKey !== s.mountedKey || now - s.ytRetryAt > 30000)) {
      s.ytRetryKey = s.mountedKey
      s.ytRetryAt = now
      syncIframeToState(s.activeWatch, true)
      return
    }
    showYtError(code, detail)
  }

  const watchKeyOf = (w: Pick<WatchState, 'provider' | 'kind' | 'videoId'>): string =>
    `${w.provider ?? 'youtube'}:${w.kind ?? ''}:${w.videoId}`

  const ytCommand = (func: string, args: unknown[] = []): void => {
    if (s.mountedProvider !== 'youtube' || !s.iframe?.contentWindow) return
    s.iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args }), '*')
  }

  // Re-aligns a YouTube viewer who drifted behind the room OR got stuck in the wrong play/pause state
  // (e.g. a dropped command or pause inside suppressUntil), without touching suppressUntil on healthy repaints.
  const syncYouTubeDriftIfNeeded = (watch: WatchState): void => {
    if (s.mountedProvider !== 'youtube' || !s.iframe) return
    // YouTube ToS: never auto-resume or seek while the browser tab is hidden.
    if (typeof document !== 'undefined' && document.hidden) return
    const nowMs = Date.now()
    if (nowMs <= s.suppressUntil || s.lastPlayerState === -1) return
    if (watch.playing && s.lastPlayerState === 2) {
      s.suppressUntil = nowMs + 1400
      ytCommand('playVideo')
      return
    }
    if (!watch.playing && s.lastPlayerState === 1) {
      s.suppressUntil = nowMs + 1400
      ytCommand('pauseVideo')
      return
    }
    if (watch.live || !watch.playing || s.lastPlayerState !== 1) return
    if (s.lastTimeAt <= 0 || nowMs - s.lastTimeAt > 2500) return
    // Account for sample age so a healthy playing viewer whose last infoDelivery was ~2s ago is never falsely seeked.
    const estimatedLocalSec = s.localTimeSec + Math.max(0, nowMs - s.lastTimeAt) / 1000
    const expectedSec = watchPositionMs(watch, nowMs) / 1000
    if (Math.abs(estimatedLocalSec - expectedSec) * 1000 <= WATCH_DRIFT_SEEK_MS) return
    s.suppressUntil = nowMs + 1400
    s.localTimeSec = expectedSec
    s.lastTimeAt = nowMs
    ytCommand('seekTo', [expectedSec, true])
  }

  const isEffectivelyMuted = (): boolean => s.localMuted || Boolean(deps.isDeafened?.()) || s.localVolPct === 0

  const applyLocalAudio = (): void => {
    const vol = Math.max(0, Math.min(100, Math.round(s.localVolPct)))
    const muted = isEffectivelyMuted()
    s.lastAppliedVolPct = vol
    s.lastAppliedMuted = muted
    s.audioSuppressUntil = Date.now() + 900
    if (s.mountedProvider === 'twitch' && s.twitchPlayer) {
      try {
        s.twitchPlayer.setVolume?.(vol / 100)
        s.twitchPlayer.setMuted?.(muted)
      } catch {}
    } else if (s.mountedProvider === 'twitch' && !s.twitchPlayer && s.activeWatch) {
      const parent = webTwitchParent()
      const kind = s.activeWatch.kind ?? 'live'
      if (parent && (s.twitchFallbackMuted !== muted || (kind === 'clip' && s.clipSuppressed !== muted))) {
        if (kind === 'clip') {
          if (muted) {
            if (s.iframe) { s.iframe.remove(); s.iframe = null }
            s.clipSuppressed = true
            s.twitchFallbackMuted = true
            const fb = el('div', 'wt-twitch-fallback')
            fb.append(
              el('b', '', s.activeWatch.title),
              el('span', '', deps.isDeafened?.()
                ? tr('Son coupé (casque en sourdine).', 'Audio muted (deafened).')
                : tr('Son du clip coupé.', 'Clip audio muted.')),
            )
            frameWrap.replaceChildren(fb)
          } else {
            s.clipSuppressed = false
            mountTwitchFallbackIframe(s.activeWatch, 'clip', parent, 0)
          }
        } else if (s.iframe) {
          mountTwitchFallbackIframe(s.activeWatch, kind, parent, watchPositionMs(s.activeWatch) / 1000)
        }
      }
    } else if (s.mountedProvider === 'youtube' && s.iframe) {
      ytCommand('setVolume', [vol])
      ytCommand(muted ? 'mute' : 'unMute')
    }
  }

  // Listen to official YouTube IFrame postMessage events for bidirectional play/pause/seek/end sync
  window.addEventListener('message', (event) => {
    if (!s.iframe || event.source !== s.iframe.contentWindow) return
    if (typeof event.origin === 'string' && !/^https:\/\/www\.youtube(?:-nocookie)?\.com$/i.test(event.origin)) return
    let data: {
      event?: string
      info?: number | { playerState?: number; currentTime?: number; volume?: number; muted?: boolean; videoData?: { errorCode?: string | null } }
    } | null = null
    if (typeof event.data === 'string') {
      try { data = JSON.parse(event.data) } catch { return }
    } else if (event.data && typeof event.data === 'object') {
      data = event.data as typeof data
    }
    if (!data || !s.activeWatch || !s.activeChannelId) return
    if (data.event === 'onError') {
      handleYtPlaybackError(Number(data.info), '')
      return
    }
    if (!data.info || typeof data.info !== 'object') return
    const info = data.info
    const errCode = typeof info.videoData?.errorCode === 'string' ? info.videoData.errorCode : ''
    if (errCode) {
      handleYtPlaybackError(0, errCode)
      return
    }
    const hasVol = typeof info.volume === 'number' && Number.isFinite(info.volume)
    const hasMuted = typeof info.muted === 'boolean'
    if ((hasVol || hasMuted) && Date.now() > s.audioSuppressUntil) {
      const deafened = Boolean(deps.isDeafened?.())
      let audioChanged = false
      if (hasVol) {
        const nextVol = Math.max(0, Math.min(100, Math.round(info.volume!)))
        if (nextVol !== s.localVolPct) {
          s.localVolPct = nextVol
          audioChanged = true
        }
      }
      if (hasMuted && !deafened) {
        const nextMuted = Boolean(info.muted)
        if (nextMuted !== s.localMuted) {
          s.localMuted = nextMuted
          audioChanged = true
        }
      }
      s.lastAppliedVolPct = Math.max(0, Math.min(100, Math.round(s.localVolPct)))
      s.lastAppliedMuted = isEffectivelyMuted()
      if (deafened && hasMuted && !info.muted) {
        s.audioSuppressUntil = Date.now() + 900
        ytCommand('mute')
      } else if (audioChanged) {
        onAudioSync?.()
      }
    }
    if (typeof info.currentTime === 'number' && Number.isFinite(info.currentTime)) {
      const nowMs = Date.now()
      const prevSec = s.localTimeSec
      const elapsedMs = s.lastTimeAt > 0 ? Math.max(0, nowMs - s.lastTimeAt) : 0
      s.localTimeSec = info.currentTime
      s.lastTimeAt = nowMs
      // Detect intentional manual scrubs (including rewinds back to 0:00) by an authorized controller.
      if (
        !s.activeWatch.live
        && nowMs > s.suppressUntil
        && s.activeCanControl
        && s.lastPlayerState !== -1
        && detectWatchScrub({ prevSec, nextSec: info.currentTime, elapsedMs, playing: s.lastPlayerState === 1 })
      ) {
        s.pendingStarterAnchorChannel = ''
        s.suppressUntil = nowMs + 1500
        deps.sendWatch(s.activeChannelId, { op: 'seek', atMs: Math.max(0, Math.floor(info.currentTime * 1000)) })
      }
    }
    if (typeof info.playerState === 'number' && info.playerState !== s.lastPlayerState) {
      const state = info.playerState
      s.lastPlayerState = state
      if (state === 1) {
        clearYtError()
        // When the local starter's fresh track (atMs === 0) finishes initial YouTube buffering,
        // anchor the room clock to where playback actually started (~0:00) so the intro is never clipped.
        if (s.pendingStarterAnchorChannel === s.activeChannelId) {
          s.pendingStarterAnchorChannel = ''
          if (s.activeCanControl && !s.activeWatch.live && s.activeWatch.atMs === 0) {
            const nowMs = Date.now()
            const expectedSec = watchPositionMs(s.activeWatch, nowMs) / 1000
            if (s.localTimeSec < 1.5 && expectedSec > 1.5 && expectedSec < 15) {
              s.suppressUntil = nowMs + 1500
              deps.sendWatch(s.activeChannelId, { op: 'seek', atMs: Math.max(0, Math.floor(s.localTimeSec * 1000)) })
              return
            }
          }
        }
      }
      if (Date.now() <= s.suppressUntil) return
      // 0 = ended, 1 = playing, 2 = paused
      if (state === 0 && s.activeCanControl && !s.activeWatch.live) {
        s.suppressUntil = Date.now() + 1500
        deps.sendWatch(s.activeChannelId, { op: 'next', videoId: s.activeWatch.videoId })
      } else if (state === 1 && !s.activeWatch.playing) {
        if (s.activeCanControl) {
          s.suppressUntil = Date.now() + 900
          deps.sendWatch(s.activeChannelId, { op: 'play', atMs: Math.max(0, Math.floor(s.localTimeSec * 1000)) })
        } else {
          s.suppressUntil = Date.now() + 900
          ytCommand('pauseVideo')
        }
      } else if (state === 2 && s.activeWatch.playing) {
        if (s.activeCanControl) {
          s.suppressUntil = Date.now() + 900
          deps.sendWatch(s.activeChannelId, { op: 'pause', atMs: Math.max(0, Math.floor(s.localTimeSec * 1000)) })
        } else {
          s.suppressUntil = Date.now() + 900
          ytCommand('playVideo')
        }
      }
    }
  })
  return { clearYtError, watchKeyOf, ytCommand, syncYouTubeDriftIfNeeded, isEffectivelyMuted, applyLocalAudio }
}
