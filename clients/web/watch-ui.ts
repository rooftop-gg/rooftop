import { detectWatchScrub, watchPositionMs, type Channel } from '../../shared/protocol'
import type { WatchStageDeps, WatchStageState } from './watch-ui/types'
import { el, fmtTime } from './watch-ui/helpers'
import { youtubePart } from './watch-ui/youtube'
import { twitchPart } from './watch-ui/twitch'
import { playerPart } from './watch-ui/player'
import { urlFormPart } from './watch-ui/url-form'
import { headerPart } from './watch-ui/header'
import { drawerPart } from './watch-ui/drawer'
import { radioFormPart } from './watch-ui/radio-form'
import { radioStagePart } from './watch-ui/radio-stage'
import { launcherPart } from './watch-ui/launcher'

// Its types and helpers, the Twitch player, and each piece of the stage are in files of their own (`watch-ui/`).
export {
  type WatchStageDeps,
} from './watch-ui/types'

/**
 * Persistent synchronized Watch Together controller for the web room stage.
 * Keeps the official YouTube IFrame mounted across stage repaints, syncs play/pause/seek/queue via postMessage,
 * and strictly honors YouTube API Developer Policies (visible >= 200x200 player, pauses when hidden/left).
 */
export function createWatchController(deps: WatchStageDeps): {
  /** Mounts or updates the Watch Together panel inside `host` if `room.watch` or the picker is open. Returns true when rendered. */
  render: (host: HTMLElement, room: Channel, pickerOpen: boolean, closePicker: () => void) => boolean
  /** Toggles the queue & add-video drawer when a Watch session is active. */
  toggleDrawer: () => void
  /** Hides the Watch Together stage. When `opts.keepAlive` is true, parks the live player off-screen so playback continues while navigating away; otherwise pauses and tears down the player. */
  hide: (opts?: { keepAlive?: boolean }) => void
} {
  const { tr } = deps

  const root = el('div', 'wt-root')
  if (typeof document !== 'undefined') {
    document.addEventListener('fullscreenchange', () => {
      if (s.activeWatch && s.activeRoomRef) {
        s.lastMetaSig = ''
        renderHeader(s.activeRoomRef, s.activeWatch, deps.canLeadRoom(s.activeRoomRef), s.activeCanControl, !joinedWatch.has(s.activeRoomRef.id))
      }
    })
  }
  const availableStageWidth = (): number => {
    const rw = root.clientWidth
    if (rw > 0) return rw
    return typeof window !== 'undefined' ? window.innerWidth : 1280
  }

  const s: WatchStageState = {
    hiddenKeepAlive: false,
    layoutTimer: null,
    iframe: null,
    chatIframe: null,
    twitchPlayer: null,
    twitchSlot: null,
    twitchMode: '',
    twitchVodReady: false,
    twitchMountToken: 0,
    twitchFallbackPlaying: true,
    mountedKey: '',
    mountedProvider: 'youtube',
    twitchChatOpen: false,
    localVolPct: 100,
    localMuted: false,
    lastAppliedVolPct: null,
    lastAppliedMuted: null,
    audioSuppressUntil: 0,
    twitchFallbackMuted: false,
    clipSuppressed: false,
    activeChannelId: '',
    activeRoomRef: null,
    activeWatch: null,
    activeRadioRoom: null,
    activeCanControl: false,
    drawerOpen: false,
    pendingStarterAnchorChannel: '',
    lastVoiceChannelId: null,
    launcherTab: null,
    localTimeSec: 0,
    lastTimeAt: 0,
    lastPlayerState: -1,
    lastSyncedSig: '',
    suppressUntil: 0,
    lastMetaSig: '',
    lastRadioSig: '',
    lastDrawerSig: '',
    lastLauncherSig: '',
    ytRetryKey: '',
    ytRetryAt: 0,
    ytErrOverlay: null,
    clockTimer: null,
    ytMainHostKey: '',
  }
  const supportsMoveBefore = typeof Element !== 'undefined' && typeof (Element.prototype as unknown as { moveBefore?: unknown }).moveBefore === 'function'
  const getKeepAliveHost = (): HTMLElement | null => {
    if (typeof document === 'undefined' || !document.body) return null
    let host = document.getElementById('wt-keepalive')
    if (!host) {
      host = document.createElement('div')
      host.id = 'wt-keepalive'
      host.setAttribute('aria-hidden', 'true')
      host.style.cssText = 'position: fixed; left: -9999px; top: 0; width: 1px; height: 1px; visibility: hidden; pointer-events: none; overflow: hidden;'
      document.body.appendChild(host)
    }
    return host
  }
  const moveNode = (parent: HTMLElement, child: HTMLElement, position: 'append' | 'prepend'): void => {
    const mover = (parent as HTMLElement & { moveBefore?: (node: Node, ref: Node | null) => void }).moveBefore
    if (typeof mover === 'function' && parent.isConnected && child.isConnected) {
      try {
        mover.call(parent, child, position === 'prepend' ? parent.firstChild : null)
        return
      } catch {}
    }
    if (position === 'prepend') parent.prepend(child)
    else parent.appendChild(child)
  }
  const scheduleResponsiveSync = (): void => {
    if (s.hiddenKeepAlive) return
    if (s.layoutTimer) clearTimeout(s.layoutTimer)
    s.layoutTimer = setTimeout(() => {
      s.layoutTimer = null
      if (s.hiddenKeepAlive || !s.activeWatch || !s.activeRoomRef) return
      const dismissed = !joinedWatch.has(s.activeRoomRef.id)
      renderHeader(s.activeRoomRef, s.activeWatch, deps.canLeadRoom(s.activeRoomRef), s.activeCanControl, dismissed)
      if (!dismissed && s.activeWatch.provider === 'twitch') {
        syncIframeToState(s.activeWatch)
        syncTwitchChat(s.activeWatch)
      }
    }, 150)
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('resize', scheduleResponsiveSync)
  }
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => scheduleResponsiveSync())
    ro.observe(root)
  }
  const head = el('div', 'wt-head')
  const queueStrip = el('div', 'wt-queue-strip')
  queueStrip.hidden = true
  const frameWrap = el('div', 'wt-frame-wrap')
  const radioStage = el('div', 'wt-radio-stage')
  const drawer = el('div', 'wt-drawer')
  drawer.dataset.feature = 'room.watch_together'
  const launcher = el('div', 'wt-launcher')
  root.append(frameWrap, radioStage, head, queueStrip, drawer, launcher)
  // Strictly opt-in: only rooms where the user launched Watch Together or explicitly clicked "Watch" mount the player.
  const joinedWatch = new Set<string>()
  // Keeps local start intent alive across the synchronous picker-close repaint before the server echoes `room.watch`.
  const pendingJoinUntil = new Map<string, number>()
  const markLocalStartJoin = (channelId: string): void => {
    joinedWatch.add(channelId)
    pendingJoinUntil.set(channelId, Date.now() + 10_000)
    s.pendingStarterAnchorChannel = channelId
  }
  const clearLocalJoin = (channelId: string): void => {
    joinedWatch.delete(channelId)
    pendingJoinUntil.delete(channelId)
    if (s.pendingStarterAnchorChannel === channelId) s.pendingStarterAnchorChannel = ''
  }

  const {
    clearYtError, watchKeyOf, ytCommand, syncYouTubeDriftIfNeeded, isEffectivelyMuted, applyLocalAudio,
  } = youtubePart({
    deps, frameWrap, mountTwitchFallbackIframe: (...args) => mountTwitchFallbackIframe(...args),
    onAudioSync: () => {
      if (!s.activeWatch || !s.activeRoomRef) return
      s.lastMetaSig = ''
      renderHeader(s.activeRoomRef, s.activeWatch, deps.canLeadRoom(s.activeRoomRef), s.activeCanControl, !joinedWatch.has(s.activeRoomRef.id))
    },
    s,
    syncIframeToState: (...args) => syncIframeToState(...args), tr,
    webTwitchParent: (...args) => webTwitchParent(...args),
  })

  const {
    webTwitchParent, syncTwitchChat, applyTwitchVodSync, syncTwitchVodDriftIfNeeded, mountTwitchFallbackIframe,
  } = twitchPart({
    availableStageWidth, deps, frameWrap, isEffectivelyMuted, s, tr,
  })

  const { syncIframeToState, tearDownPlayer } = playerPart({
    applyLocalAudio, applyTwitchVodSync, availableStageWidth, clearYtError, deps, frameWrap, isEffectivelyMuted,
    mountTwitchFallbackIframe, s, syncTwitchChat, syncTwitchVodDriftIfNeeded, syncYouTubeDriftIfNeeded, tr,
    watchKeyOf, webTwitchParent, ytCommand,
  })

  // Pause automatically when browser tab is hidden (YouTube ToS: no background playback)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && s.iframe) {
      s.suppressUntil = Date.now() + 1200
      ytCommand('pauseVideo')
    } else if (!document.hidden && s.iframe && s.activeWatch?.playing) {
      s.lastSyncedSig = ''
      syncIframeToState(s.activeWatch)
    }
  })

  const { buildUrlForm } = urlFormPart({ deps, markLocalStartJoin, tr })

  const { renderHeader } = headerPart({
    applyLocalAudio, applyTwitchVodSync, availableStageWidth, clearLocalJoin, deps, drawer, frameWrap, head,
    isEffectivelyMuted, joinedWatch, queueStrip, renderDrawer: (...args) => renderDrawer(...args), root, s,
    syncIframeToState, syncTwitchChat, tearDownPlayer, tr, watchKeyOf,
  })

  const { renderDrawer } = drawerPart({
    buildCustomRadiosSection: (...args) => buildCustomRadiosSection(...args),
    buildRadioForm: (...args) => buildRadioForm(...args),
    buildRadioPresetsGrid: (...args) => buildRadioPresetsGrid(...args), buildUrlForm, clearLocalJoin, deps, drawer,
    frameWrap, joinedWatch, renderHeader, root, s, syncIframeToState, tearDownPlayer, tr,
  })

  const { buildCustomRadiosSection, buildRadioForm, buildRadioPresetsGrid } = radioFormPart({
    clearLocalJoin, deps, markLocalStartJoin, tearDownPlayer, tr,
  })

  const { renderRadioStage, renderRadioDrawer } = radioStagePart({
    buildCustomRadiosSection, buildRadioForm, buildRadioPresetsGrid, buildUrlForm, deps, drawer,
    radioStage, s, tr,
  })

  const { renderLauncher } = launcherPart({
    buildCustomRadiosSection, buildRadioForm, buildRadioPresetsGrid, buildUrlForm, deps, launcher, s,
    tr,
  })

  return {
    render(host, room, pickerOpen, closePicker) {
      const wasKeepAlive = s.hiddenKeepAlive
      s.hiddenKeepAlive = false
      const curVoice = deps.voiceChannelId?.() ?? null
      const reconnecting = Boolean(deps.isReconnecting?.())
      if (curVoice !== s.lastVoiceChannelId) {
        if (!reconnecting || curVoice !== null) {
          if (s.lastVoiceChannelId) clearLocalJoin(s.lastVoiceChannelId)
          s.lastVoiceChannelId = curVoice
        }
      }
      if (s.activeChannelId && s.activeChannelId !== room.id && curVoice !== s.activeChannelId && !reconnecting) {
        clearLocalJoin(s.activeChannelId)
      }
      const watch = room.watch ?? null
      if (watch) {
        pendingJoinUntil.delete(room.id)
        if (s.pendingStarterAnchorChannel === room.id && (watch.provider === 'twitch' || watch.live)) {
          s.pendingStarterAnchorChannel = ''
        }
      } else {
        const pendingUntil = pendingJoinUntil.get(room.id) ?? 0
        if (!reconnecting && pendingUntil <= Date.now()) {
          clearLocalJoin(room.id)
        }
      }
      const radio = !watch ? (room.radio ?? null) : null
      const canLead = deps.canLeadRoom(room)
      const hostOnly = watch
        ? Boolean(watch.hostOnly)
        : radio
          ? Boolean(radio.hostOnly)
          : false
      const canControl = !hostOnly || canLead
      if (!watch && !radio && !pickerOpen) {
        if (root.parentElement === host || (wasKeepAlive && root.parentElement?.id === 'wt-keepalive')) root.remove()
        root.classList.remove('stage-video', 'twitch-active')
        host.parentElement?.classList.remove('has-watch-video')
        tearDownPlayer()
        s.activeWatch = null
        s.activeRoomRef = null
        s.activeRadioRoom = null
        s.activeChannelId = ''
        return false
      }
      s.activeChannelId = room.id
      s.activeRoomRef = room
      s.activeWatch = watch
      s.activeRadioRoom = radio ? room : null
      s.activeCanControl = canControl
      if (root.parentElement !== host) moveNode(host, root, 'prepend')

      if (watch) {
        const dismissed = !joinedWatch.has(room.id)
        const stageVideo = !dismissed
        root.classList.toggle('stage-video', stageVideo)
        root.classList.toggle('twitch-active', stageVideo && watch.provider === 'twitch')
        host.parentElement?.classList.toggle('has-watch-video', stageVideo)
        head.hidden = false
        frameWrap.hidden = dismissed
        radioStage.hidden = true
        launcher.hidden = true
        renderHeader(room, watch, canLead, canControl, dismissed)
        renderDrawer(room, watch, canLead, canControl, dismissed)
        if (dismissed) {
          tearDownPlayer()
        } else {
          syncIframeToState(watch)
          if (!s.clockTimer) {
            s.clockTimer = setInterval(() => {
              if (!s.activeWatch || s.activeWatch.live) return
              if (s.activeWatch.provider === 'twitch' && s.activeWatch.kind === 'clip') return
              syncYouTubeDriftIfNeeded(s.activeWatch)
              if (s.activeWatch.provider === 'twitch' && s.activeWatch.kind === 'vod' && s.twitchPlayer && s.twitchVodReady) {
                try {
                  const cur = Number(s.twitchPlayer.getCurrentTime?.() ?? NaN)
                  if (Number.isFinite(cur) && cur >= 0) {
                    const nowMs = Date.now()
                    const prev = s.localTimeSec
                    const elapsedMs = s.lastTimeAt > 0 ? Math.max(0, nowMs - s.lastTimeAt) : 1000
                    s.localTimeSec = cur
                    s.lastTimeAt = nowMs
                    if (
                      nowMs > s.suppressUntil
                      && s.activeCanControl
                      && s.activeChannelId
                      && detectWatchScrub({ prevSec: prev, nextSec: cur, elapsedMs, playing: s.activeWatch.playing })
                    ) {
                      s.suppressUntil = nowMs + 1500
                      deps.sendWatch(s.activeChannelId, { op: 'seek', atMs: Math.floor(cur * 1000) })
                    } else {
                      syncTwitchVodDriftIfNeeded(s.activeWatch)
                    }
                  }
                } catch {}
              }
              const node = head.querySelector('.wt-time')
              if (node) node.textContent = fmtTime(watchPositionMs(s.activeWatch))
            }, 1000)
          }
        }
      } else if (radio) {
        root.classList.remove('stage-video', 'twitch-active')
        host.parentElement?.classList.remove('has-watch-video')
        tearDownPlayer()
        head.hidden = true
        queueStrip.hidden = true
        frameWrap.hidden = true
        radioStage.hidden = false
        launcher.hidden = true
        renderRadioStage(room, radio, canLead, canControl)
        renderRadioDrawer(room, radio, canLead, canControl)
      } else {
        root.classList.remove('stage-video', 'twitch-active')
        host.parentElement?.classList.remove('has-watch-video')
        tearDownPlayer()
        head.hidden = true
        queueStrip.hidden = true
        frameWrap.hidden = true
        radioStage.hidden = true
        drawer.hidden = true
        launcher.hidden = false
        renderLauncher(room, canLead, canControl, closePicker)
      }

      return true
    },
    toggleDrawer() {
      if (!s.activeWatch && !s.activeRadioRoom) return
      s.drawerOpen = !s.drawerOpen
      if (s.drawerOpen) {
        s.launcherTab = s.activeWatch ? 'youtube' : 'radio'
      }
      s.lastMetaSig = ''
      s.lastRadioSig = ''
      s.lastDrawerSig = ''
    },
    hide(opts) {
      const curVoice = deps.voiceChannelId?.() ?? null
      const reconnecting = Boolean(deps.isReconnecting?.())
      if (s.activeChannelId && curVoice !== s.activeChannelId && !reconnecting) {
        clearLocalJoin(s.activeChannelId)
      }
      if (curVoice !== s.lastVoiceChannelId) {
        if (!reconnecting || curVoice !== null) {
          if (s.lastVoiceChannelId) clearLocalJoin(s.lastVoiceChannelId)
          s.lastVoiceChannelId = curVoice
        }
      }
      if (opts?.keepAlive && supportsMoveBefore && s.activeWatch && s.activeChannelId && curVoice === s.activeChannelId && (s.iframe || s.twitchPlayer || s.twitchSlot)) {
        const keepHost = getKeepAliveHost()
        if (keepHost) {
          if (root.parentElement && root.parentElement !== keepHost) {
            root.parentElement.parentElement?.classList.remove('has-watch-video')
          }
          if (root.parentElement !== keepHost) {
            moveNode(keepHost, root, 'append')
          }
          s.hiddenKeepAlive = true
          s.drawerOpen = false
          drawer.hidden = true
          s.lastMetaSig = ''
          s.lastDrawerSig = ''
          return
        }
      }
      s.hiddenKeepAlive = false
      if (s.iframe) {
        s.suppressUntil = Date.now() + 1200
        ytCommand('pauseVideo')
      }
      tearDownPlayer()
      root.classList.remove('stage-video', 'twitch-active')
      root.parentElement?.parentElement?.classList.remove('has-watch-video')
      s.activeWatch = null
      s.activeRoomRef = null
      s.activeRadioRoom = null
      s.activeChannelId = ''
      s.drawerOpen = false
      if (root.parentElement) root.remove()
    },
  }
}
