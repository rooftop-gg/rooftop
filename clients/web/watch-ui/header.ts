/** The stage's head: what plays, its controls, the sound, the room's leader. */

import { type Channel, watchExternalUrl, watchPositionMs, type WatchState } from '../../../shared/protocol'
import { glyphButton, iconTextButton } from '../buttons'
import { el, fmtTime } from './helpers'
import type { TwitchEmbedPlayer } from './twitch-sdk'
import type { WatchStageDeps, WatchStageState } from './types'

/** What it uses of createWatchController. */
interface Uses {
  applyLocalAudio: () => void
  applyTwitchVodSync: (watch: WatchState, player: TwitchEmbedPlayer) => void
  availableStageWidth: () => number
  clearLocalJoin: (channelId: string) => void
  deps: WatchStageDeps
  drawer: HTMLDivElement
  frameWrap: HTMLDivElement
  head: HTMLDivElement
  isEffectivelyMuted: () => boolean
  joinedWatch: Set<string>
  queueStrip: HTMLDivElement
  renderDrawer: (room: Channel, watch: WatchState, canLead: boolean, canControl: boolean, dismissed: boolean) => void
  root: HTMLDivElement
  s: WatchStageState
  syncIframeToState: (watch: WatchState, forceReload?: boolean) => void
  syncTwitchChat: (watch: WatchState | null) => void
  tearDownPlayer: () => void
  tr: (fr: string, en: string) => string
  watchKeyOf: (w: Pick<WatchState, "provider" | "kind" | "videoId">) => string
}

export function headerPart({
  applyLocalAudio, applyTwitchVodSync, availableStageWidth, clearLocalJoin, deps, drawer, frameWrap, head,
  isEffectivelyMuted, joinedWatch, queueStrip, renderDrawer, root, s, syncIframeToState, syncTwitchChat, tearDownPlayer,
  tr, watchKeyOf,
}: Uses) {
  function renderHeader(room: Channel, watch: WatchState, canLead: boolean, canControl: boolean, dismissed: boolean): void {
    const isTwitch = watch.provider === 'twitch'
    const twitchKind = isTwitch ? (watch.kind ?? 'live') : null
    const isTwitchClip = twitchKind === 'clip'
    const canTransport = !isTwitch || twitchKind === 'vod'
    const canShowChat = availableStageWidth() >= 520
    const deafenedNow = Boolean(deps.isDeafened?.())
    const nextIds = watch.queue.slice(0, 2).map((item) => `${item.id}:${item.title}`)
    const sig = JSON.stringify([room.id, watchKeyOf(watch), watch.title, watch.playing, watch.live ?? false, watch.by, watch.hostOnly ?? false, watch.queue.length, nextIds, canLead, canControl, s.drawerOpen, dismissed, s.twitchChatOpen, canShowChat, s.localMuted, deafenedNow, s.localVolPct, Boolean(document.fullscreenElement === root), deps.lang()])
    if (s.lastMetaSig === sig) return
    s.lastMetaSig = sig

    const left = el('div', 'wt-head-left')
    const badge = el('span', `wt-badge${isTwitch ? ' twitch' : (watch.live ? ' live' : '')}`)
    badge.innerHTML = `${deps.icon(watch.live && !isTwitch ? 'music' : 'film')}<span></span>`
    badge.lastElementChild!.textContent = isTwitch
      ? (watch.kind === 'vod' ? 'TWITCH VOD' : watch.kind === 'clip' ? 'TWITCH CLIP' : 'TWITCH LIVE')
      : (watch.live ? 'LIVE' : 'WATCH')
    const meta = el('div', 'wt-meta')
    const titleEl = el('b', 'wt-title', watch.title)
    titleEl.title = watch.title
    const sub = el('small', 'wt-sub')
    if (dismissed) {
      sub.textContent = `${tr('Watch Together en cours', 'Watch Together live')} · ${tr('par', 'by')} ${watch.by}`
    } else {
      const timeSpan = el('span', 'wt-time', watch.live ? tr('En direct', 'Live') : isTwitchClip ? 'Clip' : fmtTime(watchPositionMs(watch)))
      const bySpan = el('span', '', ` · ${tr('par', 'by')} ${watch.by}`)
      sub.append(timeSpan, bySpan)
    }
    meta.append(titleEl, sub)
    left.append(badge, meta)

    const acts = el('div', 'wt-acts')
    if (dismissed) {
      const showBtn = iconTextButton('b b-main b-sm', 'play', tr('Regarder', 'Watch'), () => {
        joinedWatch.add(room.id)
        s.lastMetaSig = ''
        s.lastDrawerSig = ''
        root.classList.add('stage-video')
        root.classList.toggle('twitch-active', watch.provider === 'twitch')
        root.parentElement?.parentElement?.classList.add('has-watch-video')
        frameWrap.hidden = false
        renderHeader(room, watch, canLead, canControl, false)
        syncIframeToState(watch)
      })
      acts.append(showBtn)
    } else {
      if (canControl) {
        if (canTransport) {
          const pp = glyphButton('b b-soft b-icon b-sm', watch.playing ? 'pause' : 'play', watch.playing ? tr('Pause', 'Pause') : tr('Lecture', 'Play'), () => {
            if (isTwitch && s.twitchPlayer) {
              try {
                const cur = Number(s.twitchPlayer.getCurrentTime?.() ?? s.localTimeSec)
                if (Number.isFinite(cur) && cur >= 0) s.localTimeSec = cur
              } catch {}
            }
            const atMs = Math.max(0, Math.floor(s.localTimeSec * 1000))
            deps.sendWatch(room.id, watch.playing ? { op: 'pause', atMs } : { op: 'play', atMs })
          })
          acts.append(pp)
        }

        if (watch.queue.length > 0) {
          // A labelled, accented button beside Play/Pause so it is not misread as a queue counter.
          const nextBtn = iconTextButton('b b-soft b-sm wt-skip', 'arrow-right', `${tr('Passer', 'Skip')} (${watch.queue.length})`, () => deps.sendWatch(room.id, { op: 'next' }))
          nextBtn.title = tr('Passer à la vidéo suivante de la file', 'Skip to the next video in the queue')
          acts.append(nextBtn)
        }

        const addToggle = iconTextButton(`b b-soft b-sm${s.drawerOpen ? ' on' : ''}`, 'plus', watch.queue.length ? `${tr('File', 'Queue')} (${watch.queue.length})` : tr('Changer', 'Switch'), () => {
          s.drawerOpen = !s.drawerOpen
          s.lastMetaSig = ''
          s.lastDrawerSig = ''
          renderHeader(room, watch, canLead, canControl, false)
          renderDrawer(room, watch, canLead, canControl, false)
        })
        addToggle.title = tr('Changer de vidéo ou gérer la file', 'Change video or manage queue')
        acts.append(addToggle)
      }

      const volWrap = el('div', 'wt-vol-wrap')
      const muteBtn = el('button', 'b b-quiet b-icon b-sm')
      muteBtn.type = 'button'
      const isMutedNow = isEffectivelyMuted()
      muteBtn.title = deafenedNow
        ? tr('Casque coupé', 'Deafened')
        : isMutedNow
          ? tr('Réactiver le son', 'Unmute')
          : tr('Couper le son', 'Mute')
      muteBtn.innerHTML = deps.icon(isMutedNow ? 'volume-x' : 'volume-2')
      muteBtn.addEventListener('click', () => {
        s.localMuted = !s.localMuted
        if (!s.localMuted && s.localVolPct === 0) s.localVolPct = 80
        applyLocalAudio()
        s.lastMetaSig = ''
        renderHeader(room, watch, canLead, canControl, false)
      })
      const volInput = el('input', 'wt-vol')
      volInput.type = 'range'
      volInput.min = '0'
      volInput.max = '100'
      const shownPct = isMutedNow ? 0 : s.localVolPct
      volInput.value = String(shownPct)
      volInput.style.setProperty('--fill', `${shownPct}%`)
      volInput.title = `${tr('Volume local', 'Local volume')} (${shownPct}%)`
      volInput.setAttribute('aria-label', tr('Volume local', 'Local volume'))
      const volPctEl = el('span', 'wt-vol-pct', `${shownPct}%`)
      volInput.addEventListener('input', () => {
        s.localVolPct = Number(volInput.value)
        s.localMuted = s.localVolPct === 0
        volInput.style.setProperty('--fill', `${s.localVolPct}%`)
        volPctEl.textContent = `${s.localVolPct}%`
        applyLocalAudio()
      })
      volWrap.append(muteBtn, volInput, volPctEl)
      acts.append(volWrap)

      if (isTwitch) {
        if (!isTwitchClip) {
          const resyncBtn = iconTextButton('b b-soft b-sm', 'refresh-cw', 'Re-sync', () => {
            if (s.twitchPlayer) {
              try {
                if (twitchKind === 'vod') {
                  applyTwitchVodSync(watch, s.twitchPlayer)
                  return
                }
                s.twitchPlayer.setChannel(watch.videoId)
                return
              } catch {}
            }
            syncIframeToState(watch, true)
          })
          resyncBtn.title = twitchKind === 'vod' ? tr('Resynchroniser la VOD', 'Re-sync VOD') : tr('Revenir au direct', 'Re-sync to live')
          acts.append(resyncBtn)
        }

        if ((watch.kind ?? 'live') === 'live' && canShowChat) {
          const chatBtn = iconTextButton(`b b-soft b-sm wt-chat-btn${s.twitchChatOpen ? ' on' : ''}`, 'message-square', 'Chat', () => {
            s.twitchChatOpen = !s.twitchChatOpen
            s.lastMetaSig = ''
            renderHeader(room, watch, canLead, canControl, false)
            syncTwitchChat(watch)
          })
          chatBtn.title = tr('Afficher ou masquer le chat Twitch', 'Toggle Twitch chat')
          acts.append(chatBtn)
        }

        const extLink = el('a', 'b b-quiet b-icon b-sm')
        extLink.href = watchExternalUrl(watch)
        extLink.target = '_blank'
        extLink.rel = 'noopener noreferrer'
        extLink.title = tr('Ouvrir sur Twitch', 'Open on Twitch')
        extLink.setAttribute('aria-label', tr('Ouvrir sur Twitch', 'Open on Twitch'))
        extLink.innerHTML = deps.icon('external-link')
        acts.append(extLink)
      }

      if (typeof root.requestFullscreen === 'function') {
        const fsActive = document.fullscreenElement === root
        const fsBtn = glyphButton('b b-soft b-icon b-sm', fsActive ? 'minimize-2' : 'maximize-2', fsActive ? tr('Quitter le plein écran', 'Exit fullscreen') : tr('Plein écran', 'Fullscreen'), () => {
          if (document.fullscreenElement === root) {
            void document.exitFullscreen?.()
          } else {
            void root.requestFullscreen?.().catch(() => {})
          }
        })
        acts.append(fsBtn)
      }

      const muteLocalBtn = glyphButton('b b-soft b-icon b-sm wt-local-off', 'eye-off', tr('Masquer le lecteur pour moi', 'Hide player for me'), () => {
        clearLocalJoin(room.id)
        s.drawerOpen = false
        tearDownPlayer()
        root.classList.remove('stage-video', 'twitch-active')
        root.parentElement?.parentElement?.classList.remove('has-watch-video')
        frameWrap.hidden = true
        drawer.hidden = true
        s.lastMetaSig = ''
        s.lastDrawerSig = ''
        renderHeader(room, watch, canLead, canControl, true)
      })
      acts.append(muteLocalBtn)
    }

    if (canLead) {
      const lockSays = watch.hostOnly
        ? tr('Hôte seul (cliquer pour ouvrir à tous)', 'Host only (click to allow everyone)')
        : tr('Ouvert à tous (cliquer pour réserver à l’hôte)', 'Open to all (click to lock to host)')
      const lockBtn = glyphButton(`b b-quiet b-icon b-sm wt-lock${watch.hostOnly ? ' locked' : ''}`, watch.hostOnly ? 'lock' : 'unlock', lockSays, () => deps.sendWatch(room.id, { op: 'policy', hostOnly: !watch.hostOnly }))
      acts.append(lockBtn)
    } else if (watch.hostOnly && !canControl) {
      const owner = deps.roomOwnerName?.(room) ?? null
      const pill = el('span', 'wt-hostonly-pill')
      pill.innerHTML = `${deps.icon('lock')}<span>${tr('Hôte seul', 'Host only')}</span>`
      pill.title = owner
        ? tr(`Seul ${owner} (hôte du salon) peut changer ou mettre en pause. Demande-lui de cliquer sur le cadenas pour ouvrir à tous.`, `Only ${owner} (room host) can change or pause. Ask them to unlock it.`)
        : tr("Seul l'hôte du salon ou un modo peut contrôler la lecture.", 'Only the room host or a moderator can control playback.')
      acts.append(pill)
    }

    if (canControl && !dismissed) {
      const stopBtn = glyphButton('b b-quiet b-icon b-sm wt-stop-btn', 'square', tr('Arrêter Watch Together pour tout le salon', 'Stop Watch Together for everyone in the room'), () => {
        s.drawerOpen = false
        clearLocalJoin(room.id)
        tearDownPlayer()
        deps.sendWatch(room.id, { op: 'stop' })
      })
      acts.append(stopBtn)
    }

    head.replaceChildren(left, acts)

    // Compact always-visible "Up next" strip under the player bar when the drawer is closed.
    const showStrip = !dismissed && watch.queue.length > 0 && !s.drawerOpen
    queueStrip.hidden = !showStrip
    if (showStrip) {
      const first = watch.queue[0]!
      const second = watch.queue[1]
      const stripLeft = el('div', 'wt-qstrip-left')
      const badgeEl = el('span', 'wt-qstrip-lbl', `${tr('À suivre', 'Up next')} (${watch.queue.length})`)
      const titles = el('span', 'wt-qstrip-titles')
      const firstEl = el('b', '', first.title)
      firstEl.title = first.title
      titles.append(firstEl)
      if (second) {
        const sep = el('span', 'wt-qstrip-sep', ' · ')
        const secondEl = el('span', 'wt-qstrip-next', second.title)
        secondEl.title = second.title
        titles.append(sep, secondEl)
      }
      stripLeft.append(badgeEl, titles)
      const openBtn = iconTextButton('b b-quiet b-sm wt-qstrip-open', 'list', tr('Voir la file', 'View queue'), () => {
        s.drawerOpen = true
        s.launcherTab = 'youtube'
        s.lastMetaSig = ''
        s.lastDrawerSig = ''
        renderHeader(room, watch, canLead, canControl, false)
        renderDrawer(room, watch, canLead, canControl, false)
      })
      queueStrip.replaceChildren(stripLeft, openBtn)
    } else {
      queueStrip.replaceChildren()
    }
  }
  return { renderHeader }
}
