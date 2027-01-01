/** The space rail and the members panel. */
import { spaceTile } from '../../spaces'
import { spaceSlug, spaceBase } from '../../../../shared/spaces'
import { shouldShowLootRailIcon } from '../../../../shared/badges'
import { type SpaceFolder, type SpaceShows, spaceFolderShows } from '../../../../shared/space-folders'
import type { Member } from '../../../../shared/protocol'
import { memberDisplayRole, roleDisplayName } from '../../../../shared/roles'
import { botBadgeEl, early26BadgeEl, o4bBadgeEl, roleBadgeEl, teamBadgeEl, werewolfBadgeEl } from '../../roles-ui'
import { icon } from '../../icons'
import { glyphButton } from '../../buttons'
import { setEmojiText } from '../../runtime/emoji-sprites'
import { adaptTextColor } from '../../../../shared/profiles'
import { lang, t } from '../../words'
import { $, addresses, kept, make, net, voice, voiceNet } from '../core'
import { shell } from '../shell'
import { MEMBER_ROW_PX, MEMBER_ROWS, measureMembers, membersWindow } from './members-window'
import {
  applySurfaceScroll,
  captureSurfaceScroll,
  enterSurfaceScroll,
  normalizeScrollServerKey,
} from '../shell/viewport-scroll'
import {
  bindRailDrag, catchupItemsCache, catchupServersCache, clearPendingSpaceAction, discoverPanel, face, hasSpaceRail, home, iconButton, inboxState, isAfk, isFolderOpen, isSpaceMuted, isStandaloneServer, isTrustedRooftopServer, justToggled, loadSpaceFolders, loadSpaceOrder, lootPanel, marksOn, myStatus, online,
  openAddSpaceModal, openFolderMenu, openFoldersSig, openSpace, openSpaceMenu, paint, railOf, resolveAvatarUrl, roomIsNew, roomMembers, roomModalState, rooms,
  setPrefs, setTab, settingsControlsState, sidebarState, tagCount, textOf, toggleSpaceFolder, tr,
} from '../index'

const voiceBadge = (mine: boolean, count: number): HTMLElement => {
  const badge = make('span', `sr-voice-badge${mine ? ' is-mine' : ' is-live'}${count > 1 ? ' has-count' : ''}`)
  badge.innerHTML = icon('volume-2')
  if (count > 1) badge.append(make('span', '', count > 99 ? '99+' : String(count)))
  return badge
}

const STANDALONE_SLUG = '__standalone__'
let lastSpaceRailStructureSig = ''

export function paintSpaceRail(visible: boolean): void {
  const host = $('#spacerail')
  host.hidden = !visible
  if (!visible) return
  const standalone = isStandaloneServer()
  const inDiscover = !standalone && discoverPanel.isOpen()
  const inLoot = lootPanel.isOpen()
  const unopenedLoot = home.unopenedLootCount
  const showLootIcon = !standalone && shouldShowLootRailIcon(unopenedLoot, inLoot)
  const inHome = !inLoot && !inDiscover && shell.isHomeOpen()
  const inDm = !inLoot && !inDiscover && inboxState.tab === 'friends' && !inHome
  const inSpace = !inLoot && !inDiscover && inboxState.tab === 'community' && !inHome
  const connectedSlug = standalone ? (online() ? STANDALONE_SLUG : '') : (online() ? spaceSlug(addresses.front, net.base) : '')
  const curSlug = inSpace ? (standalone ? STANDALONE_SLUG : connectedSlug) : ''
  const voiceSlug = voice.channel ? (standalone ? STANDALONE_SLUG : spaceSlug(addresses.front, voiceNet.base)) : ''
  let dmUnread = 0
  if (marksOn()) {
    dmUnread = home.asks.size
    for (const p of home.friends.values()) dmUnread += p.unread || 0
  }
  let connectedUnread = 0
  let connectedMentions = 0
  if (connectedSlug && connectedSlug !== curSlug && marksOn()) {
    for (const r of rooms()) {
      if (roomIsNew(net.base, r.id)) connectedUnread += 1
      connectedMentions += tagCount(textOf(r).channel?.id)
    }
  }
  const activeInfoIcon = net.info?.icon ?? ''
  const activeInfoName = net.info?.name ?? ''
  const activeInfoAccess = net.info?.access ?? ''
  // A phone's rail has no folders: their servers follow each other.
  const flat = !hasSpaceRail()
  const liveVoiceBySlug = new Map<string, { count: number; names: string[] }>()
  const addVoiceName = (slug: string, name: string): void => {
    const entry = liveVoiceBySlug.get(slug) ?? { count: 0, names: [] }
    if (!entry.names.some((n) => n.toLowerCase() === name.toLowerCase())) entry.names.push(name)
    entry.count = Math.max(entry.count, entry.names.length)
    liveVoiceBySlug.set(slug, entry)
  }
  if (connectedSlug) {
    const names: string[] = []
    for (const r of rooms()) {
      if (r.kind !== 'voice' || isAfk(r)) continue
      for (const m of roomMembers(r.id)) {
        if (!names.some((n) => n.toLowerCase() === m.name.toLowerCase())) names.push(m.name)
      }
    }
    names.sort((a, b) => a.localeCompare(b, lang))
    liveVoiceBySlug.set(connectedSlug, { count: names.length, names })
  }
  for (const sv of catchupServersCache) {
    if (sv.slug === connectedSlug || sv.liveCount <= 0) continue
    const entry = liveVoiceBySlug.get(sv.slug) ?? { count: 0, names: [] }
    entry.count = Math.max(entry.count, sv.liveCount)
    liveVoiceBySlug.set(sv.slug, entry)
  }
  for (const it of catchupItemsCache) {
    if (it.serverSlug === connectedSlug || it.liveCount <= 0) continue
    for (const m of it.liveMembers ?? []) addVoiceName(it.serverSlug, m.name)
  }
  for (const f of home.friends.values()) {
    if (!f.online || !f.where?.room || !f.where.base) continue
    const fSlug = spaceSlug(addresses.front, f.where.base)
    if (!fSlug || fSlug === connectedSlug) continue
    addVoiceName(fSlug, f.name)
  }
  const liveVoiceSig = [...liveVoiceBySlug.entries()]
    .filter(([, v]) => v.count > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([slug, v]) => [slug, v.count, v.names.slice(0, 2).join(',')])
  const hubOptedOut = home.hubLeft || kept.get('rooftop.hubLeft') === '1'
  const activeKey = inHome ? 'home' : inDm ? 'dm' : inDiscover ? 'discover' : inLoot ? 'loot' : curSlug ? `space:${curSlug}` : ''
  const spaceBadgesSig = home.spaces.map((s) => {
    const active = curSlug === s.slug
    const isConnected = connectedSlug === s.slug
    const muted = isSpaceMuted(s.slug)
    const u = active || muted || !marksOn() ? 0 : isConnected ? connectedUnread : (s.unread ?? 0)
    const m = active || muted || !marksOn() ? 0 : isConnected ? connectedMentions : (s.mentions ?? 0)
    return [s.slug, s.name, s.access, s.icon ?? '', u, m, muted]
  })
  const structureSig = JSON.stringify([lang, standalone, unopenedLoot, showLootIcon, connectedSlug, voiceSlug, dmUnread, activeInfoIcon, activeInfoName, activeInfoAccess, marksOn(), flat, loadSpaceOrder(), loadSpaceFolders(), openFoldersSig(), liveVoiceSig, hubOptedOut, spaceBadgesSig, isSpaceMuted('hub')])
  const sig = `${structureSig}|${activeKey}`
  // Drawn again, it would drop what is being dragged: once let go.
  if (sig === roomModalState.spaceRailSig || (roomModalState.draggedSpace && document.querySelector('#spacerail .dragging'))) return
  // Fast path: when only the active selection changed (no badge/order/folder/icon change), toggle `.on` in-place
  // so server icon <img> tiles are never torn down or reloaded on tab/server switches.
  if (structureSig === lastSpaceRailStructureSig && host.childElementCount > 0 && !host.querySelector('.sr-folder:not(.open)')) {
    roomModalState.spaceRailSig = sig
    host.querySelectorAll<HTMLElement>('[data-rail-key]').forEach((item) => {
      const isOn = item.dataset.railKey === activeKey
      item.classList.toggle('on', isOn)
      const btn = item.firstElementChild
      if (btn instanceof HTMLElement) btn.classList.toggle('on', isOn)
    })
    return
  }
  roomModalState.spaceRailSig = sig
  lastSpaceRailStructureSig = structureSig
  const nodes: HTMLElement[] = []
  const homeWrap = make('div', `sr-item${inHome ? ' on' : ''}`)
  homeWrap.dataset.railKey = 'home'
  const homeBtn = glyphButton(`go sr-btn sr-home${inHome ? ' on' : ''}`, 'house', tr('Accueil', 'Home'), () => { clearPendingSpaceAction(); discoverPanel.close(); lootPanel.close(); if (settingsControlsState.prefs) setPrefs(false); shell.openHome(false); paint() })
  homeWrap.append(homeBtn)
  nodes.push(homeWrap)
  const dmWrap = make('div', `sr-item${inDm ? ' on' : dmUnread > 0 ? ' unread' : ''}`)
  dmWrap.dataset.railKey = 'dm'
  const dmBtn = glyphButton(`go sr-btn sr-dm${inDm ? ' on' : ''}`, 'message-square', tr('Messages', 'Messages'))
  if (dmUnread > 0) dmBtn.append(make('span', 'sr-badge', dmUnread > 99 ? '99+' : String(dmUnread)))
  dmBtn.addEventListener('click', () => { clearPendingSpaceAction(); discoverPanel.close(); lootPanel.close(); shell.closeHome(); if (inboxState.tab !== 'friends') setTab('friends'); paint() })
  dmWrap.append(dmBtn)
  const discoverWrap = make('div', `sr-item${inDiscover ? ' on' : ''}`)
  discoverWrap.dataset.railKey = 'discover'
  const discoverLabel = `${tr('Découvrir les serveurs', 'Discover servers')} (/list)`
  const discoverBtn = glyphButton(`go sr-btn sr-discover${inDiscover ? ' on' : ''}`, 'globe', discoverLabel, () => {
    clearPendingSpaceAction()
    lootPanel.close()
    shell.closeHome()
    if (settingsControlsState.prefs) setPrefs(false)
    discoverPanel.open()
    paint()
  })
  discoverBtn.dataset.feature = 'rail.discover'
  discoverWrap.append(discoverBtn)
  const lootWrap = make('div', `sr-item${inLoot ? ' on' : unopenedLoot > 0 ? ' unread' : ''}`)
  lootWrap.dataset.railKey = 'loot'
  const lootBtn = make('button', `go sr-btn sr-loot${inLoot ? ' on' : ''}${unopenedLoot > 0 ? ' has-loot' : ''}`) as HTMLButtonElement
  lootBtn.type = 'button'
  lootBtn.dataset.feature = 'rail.loot'
  const lootLabel = unopenedLoot > 0
    ? (unopenedLoot === 1
      ? tr('Inventaire & Loots (1 coffre)', 'Loot & Inventory (1 crate)')
      : tr(`Inventaire & Loots (${unopenedLoot} coffres)`, `Loot & Inventory (${unopenedLoot} crates)`))
    : tr('Inventaire & Loots', 'Loot & Inventory')
  lootBtn.title = lootLabel
  lootBtn.setAttribute('aria-label', lootLabel)
  lootBtn.innerHTML = icon('chest')
  if (unopenedLoot > 0) lootBtn.append(make('span', 'sr-badge sr-badge-gold', unopenedLoot > 99 ? '99+' : String(unopenedLoot)))
  lootBtn.addEventListener('click', () => {
    clearPendingSpaceAction()
    discoverPanel.close()
    shell.closeHome()
    if (settingsControlsState.prefs) setPrefs(false)
    lootPanel.open()
    paint()
  })
  lootWrap.append(lootBtn)
  nodes.push(dmWrap, ...(!standalone ? [discoverWrap] : []), ...(showLootIcon ? [lootWrap] : []), make('div', 'sr-sep'))
  const spaces = standalone
    ? [{ slug: STANDALONE_SLUG, name: activeInfoName || 'My server', kind: 'mine' as const, talked: 0, added: 0, access: (activeInfoAccess === 'public' ? 'public' : 'private') as 'public' | 'private', ...(activeInfoIcon ? { icon: activeInfoIcon } : {}) }]
    : [...home.spaces]
  if (!standalone && !hubOptedOut && !spaces.some((s) => s.slug === 'hub') && spaceBase(addresses.front, 'hub')) {
    spaces.push({ slug: 'hub', name: 'Rooftop', kind: 'recent', talked: 0, added: 0, access: 'public' })
  }
  const urlForSlug = (slug: string): string => (slug === STANDALONE_SLUG ? addresses.front : spaceBase(addresses.front, slug))
  const bySlug = new Map<string, typeof spaces[number]>()
  const visibleSlugs: string[] = []
  for (const sp of spaces) {
    if (!urlForSlug(sp.slug) || bySlug.has(sp.slug)) continue
    bySlug.set(sp.slug, sp)
    visibleSlugs.push(sp.slug)
  }
  /** A server's tile, and what it shows, for the folder it may be in. */
  const serverRow = (slug: string) => {
    const sp = bySlug.get(slug)!
    const url = urlForSlug(sp.slug)
    const active = curSlug === sp.slug
    const isConnected = connectedSlug === sp.slug
    const inVoice = !!voiceSlug && voiceSlug === sp.slug
    const liveInfo = liveVoiceBySlug.get(sp.slug)
    const liveVoiceCount = inVoice ? Math.max(1, liveInfo?.count ?? 0) : (liveInfo?.count ?? 0)
    const liveVoiceNames = liveInfo?.names ?? []
    const muted = isSpaceMuted(sp.slug)
    const unread = active || muted || !marksOn() ? 0 : isConnected ? connectedUnread : (sp.unread ?? 0)
    const mentions = active || muted || !marksOn() ? 0 : isConnected ? connectedMentions : (sp.mentions ?? 0)
    const wrap = make('div', `sr-item${active ? ' on' : unread > 0 || mentions > 0 ? ' unread' : ''}`)
    wrap.dataset.railKey = `space:${sp.slug}`
    const btn = make('button', `go sr-btn${active ? ' on' : ''}${muted ? ' is-muted' : ''}`) as HTMLButtonElement
    btn.type = 'button'
    btn.dataset.spaceSlug = sp.slug
    const displayName = (isConnected && net.info?.name) ? net.info.name : sp.name
    const isPriv = isConnected && net.info?.access ? net.info.access === 'private' : sp.access === 'private'
    const baseTip = isPriv ? `${displayName} (${tr('privé', 'private')})` : displayName
    const mutedSuffix = muted ? ` · ${tr('muet', 'muted')}` : ''
    const tip = liveVoiceCount > 0
      ? (liveVoiceNames.length > 0 && liveVoiceNames.length <= 2 && liveVoiceCount <= liveVoiceNames.length
        ? `${baseTip} · ${liveVoiceNames.join(', ')} ${tr('en vocal', 'in voice')}${mutedSuffix}`
        : `${baseTip} · ${liveVoiceCount} ${tr('en vocal', 'in voice')}${mutedSuffix}`)
      : `${baseTip}${mutedSuffix}`
    btn.title = tip
    btn.setAttribute('aria-label', tip)
    const hubIconSrc = new URL('assets/rooftop-mark.svg', document.baseURI).href
    const iconId = (isConnected && net.info ? (net.info.icon ?? '') : (sp.icon ?? '')).trim()
    // Connected space reuses net.file(); inactive spaces are not connected yet, and /files/<id> is the same URL net.file builds.
    const iconSrc = iconId && /^[a-zA-Z0-9_-]+$/.test(iconId)
      ? (isConnected ? net.file(iconId) : `${url.replace(/\/$/, '')}/files/${iconId}`)
      : (sp.slug === 'hub' ? hubIconSrc : '')
    const picture = (on: HTMLElement): HTMLElement => {
      if (!iconSrc) return spaceTile(displayName)
      const im = document.createElement('img')
      im.className = 'sr-img'
      im.alt = ''
      im.draggable = false
      let triedHub = iconSrc === hubIconSrc
      im.addEventListener('error', () => {
        if (sp.slug === 'hub' && !triedHub) {
          triedHub = true
          im.src = hubIconSrc
          return
        }
        im.replaceWith(spaceTile(displayName))
        on.classList.remove('has-img')
      })
      im.src = iconSrc
      on.classList.add('has-img')
      return im
    }
    btn.append(picture(btn))
    if (inVoice || liveVoiceCount > 0) btn.append(voiceBadge(inVoice, liveVoiceCount))
    if (muted) {
      const mb = make('span', 'sr-muted-badge')
      mb.innerHTML = icon('bell-off')
      btn.append(mb)
    } else if (mentions > 0) btn.append(make('span', 'sr-badge', mentions > 99 ? '99+' : String(mentions)))
    else if (unread > 0) btn.append(make('i', 'sr-unread'))
    if (sp.slug !== STANDALONE_SLUG) bindRailDrag(wrap, btn, { slug: sp.slug }, flat, displayName)
    btn.addEventListener('click', () => openSpace(url))
    btn.addEventListener('contextmenu', (ev) => { ev.preventDefault(); ev.stopPropagation(); openSpaceMenu({ x: ev.clientX, y: ev.clientY }, sp.slug === STANDALONE_SLUG ? '' : sp.slug) })
    wrap.append(btn)
    const shows: SpaceShows = { name: displayName, mentions, unread: unread > 0, mine: inVoice, live: liveVoiceCount }
    return { wrap, picture, active, shows }
  }
  const mentionWords = (n: number): string => (n === 1 ? tr('1 mention', '1 mention') : tr(`${n} mentions`, `${n} mentions`))
  const folderRow = (folder: SpaceFolder): HTMLElement => {
    const open = isFolderOpen(folder.id)
    const inside = folder.slugs.map(serverRow)
    const { mentions, unread, voice: speaking, title, lines, rest } = spaceFolderShows(folder.name, inside.map((one) => one.shows))
    // Open, its servers show each their own.
    const active = !open && inside.some((one) => one.active)
    const head = make('div', `sr-item${active ? ' on' : !open && unread ? ' unread' : ''}`)
    const btn = make('button', 'go sr-btn sr-folder-btn') as HTMLButtonElement
    btn.type = 'button'
    btn.dataset.feature = 'rail.folders'
    btn.dataset.spaceFolder = folder.id
    const details = open ? [] : [...lines.map((one) => [one.name, ...(one.mentions ? [mentionWords(one.mentions)] : []), ...(one.live ? [`${one.live} ${tr('en vocal', 'in voice')}`] : [])].join(' · ')), ...(rest ? [rest] : [])]
    btn.title = [title, ...details].join('\n')
    btn.setAttribute('aria-label', [tr(`Dossier ${title}`, `Folder ${title}`), ...(!open && mentions ? [mentionWords(mentions)] : []), ...details].join(', '))
    btn.setAttribute('aria-expanded', String(open))
    if (open) btn.innerHTML = icon('folder-open')
    else {
      const grid = make('span', 'sr-grid')
      for (const one of inside.slice(0, 4)) {
        const mini = make('span', 'sr-mini')
        mini.append(one.picture(mini))
        grid.append(mini)
      }
      btn.append(grid)
      if (speaking) btn.append(voiceBadge(speaking === 'mine', 1))
      if (mentions > 0) btn.append(make('span', 'sr-badge', mentions > 99 ? '99+' : String(mentions)))
      else if (unread) btn.append(make('i', 'sr-unread'))
    }
    bindRailDrag(head, btn, { folder: folder.id }, flat, title)
    btn.addEventListener('click', () => toggleSpaceFolder(folder.id))
    btn.addEventListener('keydown', (ev) => {
      if (ev.key !== (open ? 'ArrowLeft' : 'ArrowRight')) return
      ev.preventDefault()
      toggleSpaceFolder(folder.id)
    })
    btn.addEventListener('contextmenu', (ev) => { ev.preventDefault(); ev.stopPropagation(); openFolderMenu({ x: ev.clientX, y: ev.clientY }, folder.id, unread) })
    head.append(btn)
    const box = make('div', `sr-folder${open ? ' open' : ''}${justToggled === folder.id ? ' just' : ''}`)
    if (folder.color) box.style.setProperty('--folder', folder.color)
    box.append(head)
    if (open) {
      box.setAttribute('role', 'group')
      box.setAttribute('aria-label', title)
      box.append(...inside.map((one) => one.wrap))
    }
    return box
  }
  for (const item of railOf(visibleSlugs)) {
    if (typeof item === 'string') nodes.push(serverRow(item).wrap)
    else if (flat) nodes.push(...item.slugs.map((slug) => serverRow(slug).wrap))
    else nodes.push(folderRow(item))
  }
  if (!standalone) {
    const addWrap = make('div', 'sr-item')
    const addBtn = make('button', 'go sr-btn sr-add') as HTMLButtonElement
    addBtn.type = 'button'
    const addTip = tr('Ajouter un serveur', 'Add a server')
    addBtn.title = addTip
    addBtn.setAttribute('aria-label', addTip)
    addBtn.innerHTML = icon('plus')
    addBtn.addEventListener('click', () => openAddSpaceModal())
    addWrap.append(addBtn)
    // Dropped on the « + »: under everything, in no folder.
    bindRailDrag(addWrap, addBtn, null, flat)
    nodes.push(addWrap)
  }
  const prevRailScroll = host.clientHeight > 0 ? host.scrollTop : enterSurfaceScroll('spacerail', 'main')
  if (host.clientHeight > 0) captureSurfaceScroll('spacerail', 'main', host)
  host.replaceChildren(...nodes)
  applySurfaceScroll(host, prevRailScroll)
  if (!host.dataset.scrollTracked) {
    host.dataset.scrollTracked = '1'
    host.addEventListener('scroll', () => captureSurfaceScroll('spacerail', 'main', host), { passive: true })
  }
}

let memberRowsOf = ''
/** Gone up to rows not built: the next paint starts at this one at most, so it always gets closer to the top. */
let membersFromAtMost = Infinity
let moreMembers: IntersectionObserver | null = null
let membersScrollWired = false

export function paintMembersPanel(visible: boolean, overlay = false, roomBans?: readonly string[]): void {
  const host = $('#memberspanel')
  const serverScope = normalizeScrollServerKey(net.base)
  if (!membersScrollWired) {
    membersScrollWired = true
    host.addEventListener('scroll', () => {
      const cur = host.dataset.scrollScope ?? ''
      if (cur) captureSurfaceScroll('members', cur, host)
    }, { passive: true })
  }
  const wasHidden = host.hidden
  if (!visible) {
    const prevScope = host.dataset.scrollScope ?? serverScope
    if (!wasHidden && prevScope) captureSurfaceScroll('members', prevScope, host)
    host.hidden = true
    const backdrop = document.getElementById('membersbackdrop')
    if (backdrop) backdrop.hidden = true
    return
  }
  host.hidden = false
  const backdrop = document.getElementById('membersbackdrop')
  if (backdrop) backdrop.hidden = !(visible && overlay)
  const roomBanSet = roomBans?.length ? new Set(roomBans) : null
  const list = [...net.members.values()].filter((m) => !m.banned && !m.left && (!roomBanSet || !roomBanSet.has(m.id)))
  const roles = net.roles
  const uiLang: 'fr' | 'en' = lang === 'fr' ? 'fr' : 'en'
  const isLight = document.documentElement.dataset.theme === 'light'
  const dispOf = (m: Member) => memberDisplayRole(m, roles)
  list.sort((a, b) => dispOf(b).position - dispOf(a).position || a.name.localeCompare(b.name, lang))
  const onlineList = list.filter((m) => m.online || !!m.voice)
  const offlineList = list.filter((m) => !m.online && !m.voice)
  const chName = (cid: string | undefined): string => (cid ? net.channels.find((c) => c.id === cid)?.name ?? '' : '')
  // The status each one chose (away, busy), as their server says it; one's own as chosen, at once.
  const mine = myStatus()
  const toneOf = (m: Member): '' | 'away' | 'busy' | 'off' | 'bot' => {
    if (m.bot) return 'bot'
    if (m.id !== net.me) return m.status ?? ''
    return mine === 'invisible' ? 'off' : mine === 'away' || mine === 'busy' ? mine : ''
  }
  const trustedServer = isTrustedRooftopServer(net.base)
  const sig = JSON.stringify([
    lang,
    isLight,
    trustedServer ? 1 : 0,
    overlay ? 1 : 0,
    roomBanSet ? [...roomBanSet].sort() : [],
    roles.map((r) => [r.id, r.name, r.color, r.badge ?? '', r.icon ?? '', r.position, r.hoist]),
    onlineList.map((m) => [m.id, m.name, m.admin, m.mod ?? false, m.bot ?? false, m.player ?? true, m.platformOwner ?? false, m.rooftopTeam ?? false, m.roleIds ?? [], m.early26 ?? false, m.o4b ?? false, m.werewolf ?? false, m.mood ?? '', m.voice?.channel ?? '', chName(m.voice?.channel), m.avatar ?? '', toneOf(m)]),
    offlineList.map((m) => [m.id, m.name, m.admin, m.mod ?? false, m.bot ?? false, m.player ?? true, m.rooftopTeam ?? false, m.roleIds ?? [], m.early26 ?? false, m.o4b ?? false, m.werewolf ?? false, m.mood ?? '', m.avatar ?? '']),
  ])
  const prevMemberScope = host.dataset.scrollScope ?? ''
  if (sig === sidebarState.membersPanelSig) {
    if ((wasHidden || prevMemberScope !== serverScope) && serverScope) {
      host.dataset.scrollScope = serverScope
      applySurfaceScroll(host, enterSurfaceScroll('members', serverScope))
    }
    return
  }
  sidebarState.membersPanelSig = sig
  if (prevMemberScope && prevMemberScope !== serverScope) {
    captureSurfaceScroll('members', prevMemberScope, host)
  } else if (prevMemberScope && !wasHidden) {
    captureSurfaceScroll('members', prevMemberScope, host)
  }
  host.dataset.scrollScope = serverScope
  const targetMemberScroll = serverScope ? enterSurfaceScroll('members', serverScope) : 0
  // Only what is around the rows in sight is built again. Another server: its own rows are not measured yet.
  const measured = memberRowsOf === net.base ? measureMembers(host) : null
  memberRowsOf = net.base
  moreMembers?.disconnect()
  moreMembers = null
  const nodes: HTMLElement[] = []
  if (overlay) {
    const head = make('div', 'mp-overlay-head')
    head.append(make('span', 'mp-overlay-title', `${tr('Membres', 'Members')} · ${list.length}`))
    const closeBtn = make('button', 'b b-quiet b-icon b-sm') as HTMLButtonElement
    closeBtn.type = 'button'
    closeBtn.id = 'membersclose'
    iconButton(closeBtn, 'x', t.close)
    head.append(closeBtn)
    nodes.push(head)
  }

  // Group online members by hoisted roles (highest position first), remaining online humans, online bots, then offline.
  const hoistedRoles = roles.filter((r) => r.hoist && !r.isDefault).sort((a, b) => b.position - a.position)
  const placed = new Set<string>()
  const groups: { heading: string; color?: string; items: Member[]; off: boolean }[] = []
  for (const r of hoistedRoles) {
    const items = onlineList.filter((m) => !m.bot && !placed.has(m.id) && dispOf(m).id === r.id)
    if (!items.length) continue
    for (const m of items) placed.add(m.id)
    groups.push({ heading: roleDisplayName(r, uiLang), color: r.color, items, off: false })
  }
  const restOnline = onlineList.filter((m) => !m.bot && !placed.has(m.id))
  if (restOnline.length) groups.push({ heading: tr('En ligne', 'Online'), items: restOnline, off: false })
  const onlineBots = onlineList.filter((m) => Boolean(m.bot) && !placed.has(m.id))
  if (onlineBots.length) groups.push({ heading: 'Bots', color: '#22D3EE', items: onlineBots, off: false })
  if (offlineList.length) groups.push({ heading: tr('Hors ligne', 'Offline'), items: offlineList, off: true })

  const heads = groups.map(({ heading, color, items, off }) => {
    const sec = make('div', 'mp-sec')
    const cat = make('div', 'mp-cat', `${heading} · ${items.length}`)
    if (color && !off) cat.style.color = adaptTextColor(color, isLight)
    sec.append(cat)
    return sec
  })
  const everyone = groups.flatMap(({ items, off }, i) => items.map((m) => ({ m, off, sec: heads[i]! })))
  const { pitch, gap } = measured ?? { pitch: MEMBER_ROW_PX, gap: 0 }
  const around = measured ? membersWindow(targetMemberScroll, groups.map(({ items }) => items.length), measured) : { from: 0, to: MEMBER_ROWS }
  const from = Math.min(around.from, membersFromAtMost)
  membersFromAtMost = Infinity
  // The rows above keep their exact place, group by group: nothing moves under the eyes.
  const above: HTMLElement[] = []
  let start = 0
  groups.forEach(({ items }, i) => {
    const skipped = Math.min(items.length, from - start)
    start += items.length
    if (skipped <= 0) return
    const hole = make('div', 'mp-rest')
    hole.style.height = `${skipped * pitch - gap}px`
    heads[i]!.append(hole)
    nodes.push(heads[i]!)
    above.push(hole)
  })
  // Holds the place of the rows not built yet, so the scrollbar says how long the list is.
  const rest = make('div', 'mp-rest')
  let built = from
  const build = (upTo: number): void => {
    for (const { m, off, sec } of everyone.slice(built, upTo)) {
      const disp = dispOf(m)
      const row = make('button', `go mp-row${off ? ' off' : ''}`) as HTMLButtonElement
      row.type = 'button'
      row.dataset.id = m.id
      const avWrap = make('div', 'mp-av')
      avWrap.append(face(m.name, resolveAvatarUrl(m.avatar, 'server'), 'round'), make('i', `mp-dot${off ? ' off' : toneOf(m) ? ` ${toneOf(m)}` : ''}`))
      const info = make('div', 'mp-info')
      const nr = make('div', 'mp-nr')
      const nm = make('span', `mp-name${disp.id === 'owner' && !off ? ' admin' : ''}`, m.name)
      if (!off && disp.isCustomOrStaff) nm.style.color = adaptTextColor(disp.color, isLight)
      else if (!off && disp.id === 'guest') nm.style.color = adaptTextColor(disp.color, isLight)
      nr.append(nm)
      if (m.bot) nr.append(botBadgeEl())
      if (m.rooftopTeam && trustedServer) nr.append(teamBadgeEl())
      if (!off) {
        const badge = roleBadgeEl(disp)
        // The owner's star, as on the desktop app.
        if (badge && disp.icon === 'crown') badge.innerHTML = icon('star')
        if (badge) nr.append(badge)
        if (m.early26) nr.append(early26BadgeEl('hover', row))
        if (m.o4b) nr.append(o4bBadgeEl('hover', row))
        if (m.werewolf) nr.append(werewolfBadgeEl('hover', row))
      }
      info.append(nr)
      const vcName = m.voice?.channel ? net.channels.find((c) => c.id === m.voice!.channel)?.name : ''
      const isActiveBotSub = Boolean(m.bot && !off && !vcName && !m.mood?.trim())
      const sub = vcName
        ? `${tr('En vocal', 'In voice')} · ${vcName}`
        : (m.mood?.trim() || (off ? tr('Hors ligne', 'Offline') : isActiveBotSub ? tr('Bot actif', 'Bot active') : ''))
      if (sub) {
        const subEl = make('div', `mp-sub${vcName ? ' voice' : isActiveBotSub ? ' bot' : ''}`)
        setEmojiText(subEl, sub)
        info.append(subEl)
      }
      row.append(avWrap, info)
      if (!sec.isConnected && !nodes.includes(sec)) {
        if (rest.isConnected) rest.before(sec)
        else nodes.push(sec)
      }
      sec.append(row)
    }
    built = Math.min(upTo, everyone.length)
    rest.style.height = `${(everyone.length - built) * pitch}px`
  }
  build(around.to)
  if (built < everyone.length) nodes.push(rest)
  host.replaceChildren(...nodes)
  applySurfaceScroll(host, targetMemberScroll)
  if (built >= everyone.length && !above.length) return
  const observer = new IntersectionObserver((seen) => {
    const near = seen.filter((one) => one.isIntersecting)
    if (near.some((one) => one.target !== rest)) {
      // Going back up: the list is built again around where one is now, and the keyboard stays on its row.
      const held = host.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.id : undefined
      membersFromAtMost = Math.max(0, from - MEMBER_ROWS)
      sidebarState.membersPanelSig = ''
      paintMembersPanel(true, overlay, roomBans)
      if (held) host.querySelector<HTMLElement>(`.mp-row[data-id="${CSS.escape(held)}"]`)?.focus({ preventScroll: true })
      return
    }
    if (!near.length) return
    build(built + MEMBER_ROWS)
    observer.unobserve(rest)
    // Asked again: still in sight after a long jump, it goes on with the next rows.
    if (built < everyone.length) observer.observe(rest)
    else rest.remove()
  }, { root: host, rootMargin: '100% 0px' })
  if (built < everyone.length) observer.observe(rest)
  for (const hole of above) observer.observe(hole)
  moreMembers = observer
}
export const LAST_ROOM = 'rooftop.lastRoom'
