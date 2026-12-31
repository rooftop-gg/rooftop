/**
 * The home (« Accueil »): Presence Rail -> Hero Live / Quick-Launch -> Multi-server Catch-up (« Rattrapage »).
 * 1:1 parity with the native desktop Home view (`native/src/ui/home_view.rs`).
 */
import { onlineAndOffline } from '../../../../shared/faces'
import { splitHeroAndDiscover } from '../../../../shared/home-sections'
import { tr } from '../../words'
import { make } from '../core'
import { keepCursor } from './dom'
import {
  applySurfaceScroll,
  captureSurfaceScroll,
  enterSurfaceScroll,
  trackSurfaceScroll,
} from './viewport-scroll'
import { catchupSection } from './feed'
import { freeFriendsBar, heroLaunch, heroLive, heroZeroFriendVoice } from './hero'
import { launchForm } from './launch-form'
import { presenceRail } from './presence-rail'
import type { Home, ShellDeps } from './types'

export interface HomeScreen extends Home {
  open: (withLaunch?: boolean) => void
  /** Open from the next drawing on, without drawing now. */
  ensure: () => void
  /** Closes it when one went elsewhere since it opened, and shows or hides it. */
  settle: () => void
  paint: () => void
  /** Signed out: the next account starts from a fresh home. */
  reset: () => void
}

export function createHome(deps: ShellDeps): HomeScreen {
  const win = document.querySelector<HTMLElement>('#win')!
  const view = make('section')
  view.id = 'homeview'
  view.hidden = true
  view.setAttribute('aria-label', tr('Accueil', 'Home'))
  document.querySelector<HTMLElement>('.ui')!.append(view)
  trackSurfaceScroll('home', () => 'main', view)

  const state: Home['state'] = { open: false, launchOpen: false, copiedUntil: 0, quickVoiceBusy: false }
  /** Where one stood when it opened. */
  let standing: string | null = null
  let shownSig = ''
  let feedToldAs = ''
  let savedScrollTop = 0
  /** « + Salon »: one form from its opening to its closing, so a drawing does not wipe what is being typed. */
  let form: HTMLFormElement | null = null

  const openAs = (withLaunch: boolean): void => {
    state.open = true
    state.launchOpen = withLaunch
    standing = null
    if (withLaunch) shownSig = ''
  }
  const show = (): void => {
    const wasHidden = view.hidden
    win.classList.toggle('home-open', state.open)
    view.hidden = !state.open
    if (state.open && wasHidden) {
      const target = Math.max(savedScrollTop, enterSurfaceScroll('home', 'main'))
      if (target > 0) applySurfaceScroll(view, target)
      savedScrollTop = 0
    }
  }
  const home: HomeScreen = {
    deps,
    view,
    state,
    open(withLaunch = false) {
      deps.clearForHome()
      openAs(withLaunch)
      deps.onOpenHome()
      deps.repaint()
      if (withLaunch) requestAnimationFrame(() => {
        if (!view.querySelector('.hv-launch')?.contains(document.activeElement)) {
          view.querySelector<HTMLInputElement>('.hv-launch-input')?.focus({ preventScroll: true })
        }
      })
    },
    ensure() { if (!state.open) openAs(false) },
    close() {
      if (!state.open) return
      // Only read `view.scrollTop` when still laid out; if CSS (`shell.css`) already hid
      // `#homeview` via `display: none !important`, keep the passively tracked visible offset.
      if (view.clientHeight > 0) {
        savedScrollTop = view.scrollTop
        captureSurfaceScroll('home', 'main', view)
      } else {
        savedScrollTop = enterSurfaceScroll('home', 'main')
      }
      const hadLaunch = state.launchOpen
      state.open = false
      state.launchOpen = false
      form = null
      standing = null
      if (hadLaunch) shownSig = ''
      show()
    },
    settle() {
      const now = deps.standing()
      if (state.open && standing === null) standing = now
      else if (state.open && standing !== now) home.close()
      show()
    },
    redraw() { shownSig = ''; paint() },
    paint,
    reset() {
      feedToldAs = ''
      shownSig = ''
      deps.onResetHome()
      home.close()
      savedScrollTop = 0
      view.replaceChildren()
      show()
    },
  }

  function paint(): void {
    const friends = deps.friends().filter((f) => !f.official && !f.id.startsWith('sys-'))
    const rooms = deps.discoverRooms()
    const catchup = deps.catchupItems()
    const inVoice = deps.inRoomVoice()
    const spot = deps.activeVoiceSpot()
    const canCreate = deps.canCreateRoom()

    const sig = JSON.stringify([
      state.launchOpen,
      state.quickVoiceBusy,
      canCreate,
      deps.isSelfGuest(),
      deps.catchupStatus(),
      deps.feedSelectedServer(),
      deps.catchupUnreadOnly(),
      [...deps.catchupHiddenServers()].sort().join(','),
      deps.feedServers().map((s) => [s.slug, s.name, s.iconSrc, s.unread, s.mentions, s.liveCount]),
      Date.now() < state.copiedUntil,
      inVoice,
      spot?.slug ?? '',
      spot?.channelId ?? '',
      catchup.map((it) => [it.serverSlug, it.channelId, it.channelName, it.channelKind, it.unread, it.mentions, it.muted, it.lastAt, it.lastAuthor, it.lastAuthorAvatar ?? '', it.lastAuthorIsWebhook ? 1 : 0, it.lastAuthorColor ?? '', it.lastSnippet, it.lastMediaKind, it.lastMediaUrl, it.lastMediaCount, it.unreadAuthors, it.liveCount, (it.liveMembers ?? []).map((m) => m.name).join(',')]),
      friends.map((f) => [f.id, f.name, f.online, f.avatar, f.unread ?? 0, f.where?.room, f.mood]),
      rooms.map((r) => [r.id, r.name, r.topic, r.image, r.hasStream, r.inThisRoom, r.closed, r.pinned, r.mentions, r.canManage, r.members]),
    ])
    if (sig === shownSig) return
    shownSig = sig

    const friendNames = new Set(friends.map((f) => f.name.toLowerCase()))
    const { hero } = splitHeroAndDiscover(rooms, friendNames)
    const freeFriends = onlineAndOffline(friends).online
    const catchupBlock = catchupSection(home)
    const putCursorBack = keepCursor(view)

    const wrap = make('div', 'hv-feed')
    form = state.launchOpen ? form ?? launchForm(home) : null
    if (form) wrap.append(form)
    const top = make('div', 'hv-top')
    top.append(presenceRail(home, friends))
    wrap.append(top)
    const download = deps.downloadApp()
    if (download) {
      const link = make('a', 'b b-soft hv-download', download.label) as HTMLAnchorElement
      link.href = download.url
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      top.append(link)
    }
    if (hero) {
      wrap.append(heroLive(home, hero, friendNames))
      if (canCreate && !inVoice && freeFriends.length) wrap.append(freeFriendsBar(home, freeFriends))
    } else if (!friends.length && !deps.isSelfGuest()) {
      wrap.append(heroZeroFriendVoice(home))
    } else if (canCreate || freeFriends.length) { // nothing to press for whoever may not make a room and has no friend around
      wrap.append(heroLaunch(home, freeFriends))
    }
    wrap.append(catchupBlock)

    const prevScroll = view.clientHeight > 0 ? view.scrollTop : Math.max(savedScrollTop, enterSurfaceScroll('home', 'main'))
    const prevRailLeft = view.querySelector<HTMLElement>('.hv-rail')?.scrollLeft ?? 0
    const prevFiltersLeft = view.querySelector<HTMLElement>('.hv-feed-filters')?.scrollLeft ?? 0
    view.replaceChildren(wrap)
    if (prevScroll > 0) applySurfaceScroll(view, prevScroll)
    if (prevRailLeft > 0) {
      const nextRail = view.querySelector<HTMLElement>('.hv-rail')
      if (nextRail) nextRail.scrollLeft = prevRailLeft
    }
    if (prevFiltersLeft > 0) {
      const nextFilters = view.querySelector<HTMLElement>('.hv-feed-filters')
      if (nextFilters) nextFilters.scrollLeft = prevFiltersLeft
    }
    putCursorBack()

    // « j0 »: nothing to catch up on yet, and no friend.
    const mode = !deps.catchupItems().length && !friends.length && deps.catchupStatus() === 'ready' ? 'j0' : 'normal'
    if (mode !== feedToldAs) {
      feedToldAs = mode
      deps.onFeedTelemetry('ux_feed_loaded', mode)
    }
  }

  return home
}
