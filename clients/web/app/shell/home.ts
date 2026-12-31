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
  let topSig = ''
  let heroSig = ''
  let catchupSig = ''
  let feedWrap: HTMLElement | null = null
  let topEl: HTMLElement | null = null
  let heroEls: HTMLElement[] = []
  let catchupEl: HTMLElement | null = null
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
    redraw() { shownSig = ''; topSig = ''; heroSig = ''; catchupSig = ''; paint() },
    paint,
    reset() {
      feedToldAs = ''
      shownSig = ''
      topSig = ''
      heroSig = ''
      catchupSig = ''
      feedWrap = null
      topEl = null
      heroEls = []
      catchupEl = null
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
    const download = deps.downloadApp()
    const friendsSig = friends.map((f) => [f.id, f.name, f.online, f.avatar, f.unread ?? 0, f.where?.room, f.mood])
    const roomsSig = rooms.map((r) => [r.id, r.name, r.topic, r.image, r.hasStream, r.inThisRoom, r.closed, r.pinned, r.mentions, r.canManage, r.members])
    const nextTopSig = JSON.stringify([friendsSig, download?.url ?? '', download?.label ?? ''])
    const nextHeroSig = JSON.stringify([state.quickVoiceBusy, canCreate, deps.isSelfGuest(), Date.now() < state.copiedUntil, inVoice, spot?.slug ?? '', spot?.channelId ?? '', friendsSig, roomsSig])
    const nextCatchupSig = JSON.stringify([
      deps.catchupStatus(),
      deps.feedSelectedServer(),
      deps.catchupUnreadOnly(),
      [...deps.catchupHiddenServers()].sort().join(','),
      deps.feedServers().map((s) => [s.slug, s.name, s.iconSrc, s.unread, s.mentions, s.liveCount]),
      catchup.map((it) => [it.serverSlug, it.channelId, it.channelName, it.channelKind, it.unread, it.mentions, it.muted, it.lastAt, it.lastAuthor, it.lastAuthorAvatar ?? '', it.lastAuthorIsWebhook ? 1 : 0, it.lastAuthorColor ?? '', it.lastSnippet, it.lastMediaKind, it.lastMediaUrl, it.lastMediaCount, it.unreadAuthors, it.liveCount, (it.liveMembers ?? []).map((m) => m.name).join(',')]),
    ])
    const sig = `${state.launchOpen ? '1' : '0'}|${nextTopSig}|${nextHeroSig}|${nextCatchupSig}`
    if (sig === shownSig) return
    shownSig = sig

    const prevScroll = view.clientHeight > 0 ? view.scrollTop : Math.max(savedScrollTop, enterSurfaceScroll('home', 'main'))
    const putCursorBack = keepCursor(view)
    form = state.launchOpen ? form ?? launchForm(home) : null

    if (nextTopSig !== topSig || !topEl) {
      const prevRailLeft = topEl?.querySelector<HTMLElement>('.hv-rail')?.scrollLeft ?? 0
      topSig = nextTopSig
      const nextTop = make('div', 'hv-top')
      nextTop.append(presenceRail(home, friends))
      if (download) {
        const link = make('a', 'b b-soft hv-download', download.label) as HTMLAnchorElement
        link.href = download.url
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        nextTop.append(link)
      }
      topEl = nextTop
      if (prevRailLeft > 0) {
        const nextRail = topEl.querySelector<HTMLElement>('.hv-rail')
        if (nextRail) nextRail.scrollLeft = prevRailLeft
      }
    }

    if (nextHeroSig !== heroSig) {
      heroSig = nextHeroSig
      const friendNames = new Set(friends.map((f) => f.name.toLowerCase()))
      const { hero } = splitHeroAndDiscover(rooms, friendNames)
      const freeFriends = onlineAndOffline(friends).online
      const nextHero: HTMLElement[] = []
      if (hero) {
        nextHero.push(heroLive(home, hero, friendNames))
        if (canCreate && !inVoice && freeFriends.length) nextHero.push(freeFriendsBar(home, freeFriends))
      } else if (!friends.length && !deps.isSelfGuest()) {
        nextHero.push(heroZeroFriendVoice(home))
      } else if (canCreate || freeFriends.length) {
        nextHero.push(heroLaunch(home, freeFriends))
      }
      heroEls = nextHero
    }

    let nextFiltersLeft = 0
    if (nextCatchupSig !== catchupSig || !catchupEl) {
      nextFiltersLeft = catchupEl?.querySelector<HTMLElement>('.hv-feed-filters')?.scrollLeft ?? 0
      catchupSig = nextCatchupSig
      catchupEl = catchupSection(home)
    }

    if (!feedWrap || feedWrap.parentElement !== view) {
      feedWrap = make('div', 'hv-feed')
      view.replaceChildren(feedWrap)
    }
    const desired: HTMLElement[] = []
    if (form) desired.push(form)
    desired.push(topEl, ...heroEls, catchupEl)
    // Reconcile only changed section nodes inside persistent `.hv-feed` so unchanged avatars/media stay mounted.
    for (let i = 0; i < desired.length; i++) {
      const node = desired[i]!
      const cur = feedWrap.children[i]
      if (cur !== node) feedWrap.insertBefore(node, cur ?? null)
    }
    while (feedWrap.children.length > desired.length) feedWrap.lastElementChild?.remove()

    if (prevScroll > 0 && view.scrollTop !== prevScroll) applySurfaceScroll(view, prevScroll)
    if (nextFiltersLeft > 0) {
      const nextFilters = catchupEl.querySelector<HTMLElement>('.hv-feed-filters')
      if (nextFilters) nextFilters.scrollLeft = nextFiltersLeft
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
