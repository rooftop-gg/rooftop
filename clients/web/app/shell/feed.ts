/**
 * Multi-server Home Catch-up (« Rattrapage »):
 * One compact row per active text or voice channel across EVERY joined server,
 * with a single optional server filter strip, unread toggle, author preview, and 1-click jump / voice join.
 */
import { namesList } from '../../../../shared/faces'
import { filterCatchupItems, type CatchupChannelItem, type CatchupMediaKind } from '../../../../shared/home-catchup'
import { icon } from '../../icons'
import { spaceTile } from '../../spaces'
import { setEmojiText } from '../../runtime/emoji-sprites'
import { tr } from '../../words'
import { make } from '../core'
import { button, sectionHead } from './dom'
import type { Home } from './types'

const MAX_VISIBLE_ROWS = 20

function relTime(atMs: number): string {
  const secs = Math.max(0, Math.floor((Date.now() - atMs) / 1000))
  if (secs < 60) return tr("à l'instant", 'now')
  if (secs < 3600) return `${Math.floor(secs / 60)}m`
  if (secs < 86_400) return `${Math.floor(secs / 3600)}h`
  const d = Math.max(1, Math.floor(secs / 86_400))
  return tr(`${d}j`, `${d}d`)
}

function mediaLabel(kind: CatchupMediaKind | undefined): string | null {
  switch (kind) {
    case 'image': return tr('Photo', 'Photo')
    case 'video': return tr('Vidéo', 'Video')
    case 'audio': return tr('Vocal', 'Voice note')
    case 'file': return tr('Fichier', 'File')
    default: return null
  }
}

/** Single horizontal server filter strip (rendered only when >= 2 servers exist). */
function serverFilterStrip(home: Home): HTMLElement | null {
  const { deps } = home
  const servers = deps.feedServers()
  if (servers.length < 2) return null

  const selected = deps.feedSelectedServer()
  const strip = make('div', 'hv-feed-filters hv-feed-servers')
  strip.setAttribute('role', 'tablist')
  strip.setAttribute('aria-label', tr('Filtrer par serveur', 'Filter by server'))

  const allOn = selected === null
  const allPill = button('', `b hv-feed-filter hv-feed-server-pill${allOn ? ' on' : ''}`)
  allPill.setAttribute('role', 'tab')
  allPill.setAttribute('aria-selected', String(allOn))
  allPill.innerHTML = `${icon('globe')}<span></span>`
  allPill.lastElementChild!.textContent = tr('Tous', 'All')
  allPill.addEventListener('click', () => {
    if (selected === null) return
    deps.onSelectFeedServer(null)
    home.redraw()
  })
  strip.append(allPill)

  const hidden = deps.catchupHiddenServers()
  for (const srv of servers) {
    const active = selected === srv.slug
    const isHiddenInAll = hidden.has(srv.slug)
    const pill = button('', `b hv-feed-filter hv-feed-server-pill${active ? ' on' : ''}${isHiddenInAll && selected === null ? ' is-hidden-srv' : ''}`)
    pill.title = isHiddenInAll
      ? tr(`${srv.name} (masqué dans Tous · clic droit pour réafficher)`, `${srv.name} (hidden from All · right-click to show)`)
      : tr(`${srv.name} (clic droit pour masquer dans Tous)`, `${srv.name} (right-click to hide from All)`)
    pill.setAttribute('role', 'tab')
    pill.setAttribute('aria-selected', String(active))
    if (srv.iconSrc) {
      const img = document.createElement('img')
      img.className = 'hv-feed-server-ava'
      img.src = srv.iconSrc
      img.alt = ''
      pill.append(img)
    } else {
      const tile = spaceTile(srv.name)
      tile.classList.add('hv-feed-server-ava', 'is-init')
      pill.append(tile)
    }
    pill.append(make('span', '', srv.name))
    const dotTone = (srv.mentions ?? 0) > 0
      ? 'is-mention'
      : (srv.unread ?? 0) > 0
        ? 'is-unread'
        : (srv.liveCount ?? 0) > 0
          ? 'is-live'
          : ''
    if (dotTone) stripDot(pill, dotTone)
    if (isHiddenInAll && selected === null) {
      const hideIco = make('span', 'hv-cu-srv-hidden')
      hideIco.innerHTML = icon('eye-off')
      pill.append(hideIco)
    }
    pill.addEventListener('click', () => {
      if (selected === srv.slug) return
      deps.onSelectFeedServer(srv.slug)
      home.redraw()
    })
    pill.addEventListener('contextmenu', (ev) => {
      ev.preventDefault()
      deps.onToggleCatchupHiddenServer(srv.slug)
      home.redraw()
    })
    strip.append(pill)
  }
  return strip
}

function stripDot(parent: HTMLElement, tone: string): void {
  parent.append(make('span', `hv-cu-srv-dot ${tone}`))
}

/** One grouped channel row inside « Rattrapage ». */
function catchupRow(home: Home, item: CatchupChannelItem, showServerBadge: boolean): HTMLElement {
  const { deps } = home
  const isUnread = item.unread > 0 || item.mentions > 0
  const isLive = item.liveCount > 0
  const isVoice = item.channelKind === 'voice'
  const spot = deps.activeVoiceSpot()
  const inThisVoice = Boolean(isVoice && spot && spot.slug === item.serverSlug && spot.channelId === item.channelId)

  const mediaUrl = deps.catchupMediaUrl(item.serverSlug, item.lastMediaUrl)
  const row = make('div', `hv-cu-row${isUnread ? ' is-unread' : ''}${isLive ? ' is-live' : ''}${mediaUrl ? ' has-media' : ''}`)
  row.tabIndex = 0
  row.setAttribute('role', 'button')
  row.dataset.server = item.serverSlug
  row.dataset.channel = item.channelId
  row.dataset.kind = item.channelKind
  const openRow = () => {
    deps.onFeedTelemetry('ux_feed_action', 'open_room')
    home.close()
    deps.peekFeedPostRoom(item.serverSlug, item.channelId)
  }
  row.addEventListener('click', openRow)
  row.addEventListener('keydown', (e) => {
    if (e.target === row && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault()
      openRow()
    }
  })

  // Left: server squircle icon (36x36) + emerald dot when live in voice
  const left = make('div', 'hv-cu-left')
  // Rooftop's own server without a picture: its mark, as on the rail.
  const iconSrc = deps.catchupServerIconUrl(item.serverSlug, item.serverIcon) ?? (item.serverSlug === 'hub' ? new URL('assets/rooftop-mark.svg', document.baseURI).href : undefined)
  if (iconSrc) {
    const img = document.createElement('img')
    img.className = 'hv-cu-srv-img'
    img.src = iconSrc
    img.alt = ''
    left.append(img)
  } else {
    left.append(spaceTile(item.serverName))
  }
  if (isLive) left.append(make('span', 'hv-cu-live-dot'))

  // Middle: identity line + single-line message preview
  const main = make('div', 'hv-cu-main')
  const head = make('div', 'hv-cu-head')
  const kindIco = make('span', `hv-cu-kind${isLive ? ' is-live' : isUnread ? ' is-unread' : ''}`)
  kindIco.innerHTML = icon(isVoice ? 'volume-2' : 'hash')
  const title = make('b', 'hv-cu-name')
  setEmojiText(title, item.channelName)
  head.append(kindIco, title)
  if (showServerBadge) head.append(make('span', 'hv-cu-srv-tag', item.serverName))
  if (isLive) {
    head.append(make('span', 'hv-cu-live-pill', tr(`● ${item.liveCount} en vocal`, `● ${item.liveCount} in voice`)))
  }

  const preview = make('div', 'hv-cu-prev')
  if (item.lastAuthor && item.lastAuthor.trim()) {
    const avaWrap = make('span', 'hv-cu-ava')
    avaWrap.append(deps.catchupAuthorFace(item.serverSlug, item.lastAuthor, item.lastAuthorAvatar, {
      isWebhook: item.lastAuthorIsWebhook,
      color: item.lastAuthorColor,
    }))
    preview.append(avaWrap, make('span', 'hv-cu-author', `${item.lastAuthor} :`))
    const media = mediaLabel(item.lastMediaKind)
    if (media) preview.append(make('span', 'hv-cu-media', media))
    if (item.lastSnippet) {
      const snip = make('span', 'hv-cu-snippet')
      setEmojiText(snip, item.lastSnippet)
      preview.append(snip)
    }
    if (item.unreadAuthors && item.unreadAuthors > 1) {
      const others = item.unreadAuthors - 1
      preview.append(make('span', 'hv-cu-others', others > 1 ? tr(`+${others} autres`, `+${others} others`) : tr(`+${others} autre`, `+${others} other`)))
    }
  } else if (isLive) {
    const names = (item.liveMembers ?? []).map((m) => m.name)
    const who = names.length
      ? tr(`${namesList(names, 'et')} en vocal`, `${namesList(names, 'and')} in voice`)
      : tr(`${item.liveCount} en vocal en ce moment`, `${item.liveCount} in voice right now`)
    preview.append(make('span', 'hv-cu-live-who', who))
  } else {
    preview.append(make('span', 'hv-cu-snippet', tr('Ouvrir le salon', 'Open channel')))
  }
  main.append(head, preview)
  if (mediaUrl) {
    const mediaBtn = button('', 'hv-cu-media-wrap')
    mediaBtn.setAttribute('aria-label', tr('Voir la photo', 'View photo'))
    const im = document.createElement('img')
    im.className = 'hv-cu-media-img'
    im.src = mediaUrl
    im.alt = ''
    im.loading = 'lazy'
    im.decoding = 'async'
    mediaBtn.append(im)
    const extraPhotos = (item.lastMediaCount ?? 1) - 1
    if (extraPhotos > 0) mediaBtn.append(make('span', 'hv-cu-media-more', `+${extraPhotos}`))
    mediaBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      deps.openImage(mediaUrl)
    })
    main.append(mediaBtn)
  }

  // Right: relative time (omitted on pure live voice rows where ● N en vocal already shows live) + badge + Rejoindre
  const right = make('div', 'hv-cu-right')
  if (!isLive || (item.lastAuthor && item.lastAuthor.trim())) {
    right.append(make('span', 'hv-cu-time', relTime(item.lastAt)))
  }
  if (item.mentions > 0) {
    right.append(make('span', 'hv-cu-badge is-mention', item.mentions > 99 ? '@99+' : `@${item.mentions}`))
  } else if (item.unread > 0) {
    right.append(make('span', 'hv-cu-badge is-unread', item.unread > 99 ? '99+' : String(item.unread)))
  }
  if (isLive) {
    const joinBtn = button('', 'b b-sm hv-cu-join')
    joinBtn.innerHTML = `${icon(inThisVoice ? 'arrow-right' : 'audio-lines')}<span></span>`
    joinBtn.lastElementChild!.textContent = inThisVoice ? tr('Revenir', 'Return') : tr('Rejoindre', 'Join')
    joinBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      deps.onFeedTelemetry('ux_feed_action', 'join_voice')
      home.close()
      if (inThisVoice) deps.backToVoice()
      else deps.joinCatchupVoice(item.serverSlug, item.channelId)
    })
    right.append(joinBtn)
  }

  row.append(left, main, right)
  return row
}

/** Zone 3: Multi-server Catch-up (« Rattrapage »). */
export function catchupSection(home: Home): HTMLElement {
  const { deps } = home
  const allItems = deps.catchupItems()
  const status = deps.catchupStatus()
  const selectedServer = deps.feedSelectedServer()
  const unreadOnly = deps.catchupUnreadOnly()
  const hiddenServers = deps.catchupHiddenServers()
  const servers = deps.feedServers()
  const activeHiddenCount = selectedServer === null ? servers.filter((s) => hiddenServers.has(s.slug)).length : 0

  const sec = make('div', 'hv-sec hv-sec-feed')
  sec.dataset.feature = 'home.room_feed'

  const unreadChannels = allItems.filter((it) =>
    (selectedServer !== null ? it.serverSlug === selectedServer : !hiddenServers.has(it.serverSlug)) && (it.unread > 0 || it.mentions > 0),
  ).length

  const topRow = make('div', 'hv-cu-top')
  topRow.append(sectionHead(tr('Rattrapage', 'Catch-up'), unreadChannels > 0 ? unreadChannels : undefined))

  const topActions = make('div', 'hv-cu-actions')
  if (servers.length >= 2 && selectedServer === null) {
    const filterBtn = button('', `b hv-cu-unread-toggle hv-cu-filter-btn${activeHiddenCount > 0 ? ' on' : ''}`)
    filterBtn.setAttribute('aria-haspopup', 'menu')
    filterBtn.innerHTML = `${icon('sliders')}<span></span>`
    filterBtn.lastElementChild!.textContent = activeHiddenCount > 0
      ? tr(`Masqués (${activeHiddenCount})`, `Hidden (${activeHiddenCount})`)
      : tr('Filtrer', 'Filter')
    filterBtn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      deps.openCatchupFilterMenu(filterBtn)
    })
    topActions.append(filterBtn)
  }
  if (unreadChannels > 0 || unreadOnly) {
    const unreadBtn = button('', `b hv-cu-unread-toggle${unreadOnly ? ' on' : ''}`)
    unreadBtn.setAttribute('aria-pressed', String(unreadOnly))
    unreadBtn.textContent = tr('Non lus', 'Unread')
    unreadBtn.addEventListener('click', () => {
      deps.onToggleCatchupUnread()
      home.redraw()
    })
    topActions.append(unreadBtn)
  }
  if (topActions.childElementCount > 0) topRow.append(topActions)
  sec.append(topRow)

  const strip = serverFilterStrip(home)
  if (strip) sec.append(strip)

  const visible = filterCatchupItems(allItems, selectedServer, unreadOnly, hiddenServers).slice(0, MAX_VISIBLE_ROWS)
  const distinctServers = new Set(allItems.map((it) => it.serverSlug))
  const showServerBadge = selectedServer === null && distinctServers.size > 1

  const list = make('div', 'hv-cu-list')
  if (visible.length === 0) {
    const empty = make('div', 'hv-cu-empty')
    if (status === 'error') {
      empty.append(make('span', '', tr('Impossible de charger le rattrapage.', 'Could not load catch-up.')))
      const retry = button('', 'b b-soft b-sm hv-cu-reset')
      retry.textContent = tr('Réessayer', 'Retry')
      retry.addEventListener('click', () => { deps.retryCatchup() })
      empty.append(retry)
    } else if (status === 'loading' && !allItems.length) {
      empty.append(make('span', '', tr('Chargement du rattrapage…', 'Loading catch-up…')))
    } else {
      empty.append(make('span', '', unreadOnly
        ? tr('Tout est lu.', 'All caught up.')
        : selectedServer !== null
          ? tr('Aucune activité récente sur ce serveur.', 'No recent activity on this server.')
          : activeHiddenCount > 0
            ? tr('Certains serveurs sont masqués dans « Tous ».', 'Some servers are hidden from "All".')
            : tr('Tout est à jour.', 'All caught up.')))
      if (unreadOnly || selectedServer !== null || activeHiddenCount > 0) {
        const reset = button('', 'b b-soft b-sm hv-cu-reset')
        reset.textContent = tr('Tout voir', 'Show all')
        reset.addEventListener('click', () => {
          if (unreadOnly) deps.onToggleCatchupUnread()
          if (selectedServer !== null) deps.onSelectFeedServer(null)
          if (activeHiddenCount > 0) deps.onClearCatchupHiddenServers()
          home.redraw()
        })
        empty.append(reset)
      }
    }
    list.append(empty)
  } else {
    for (const item of visible) list.append(catchupRow(home, item, showServerBadge))
  }

  sec.append(list)
  return sec
}
