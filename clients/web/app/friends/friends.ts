/** Friends and groups: requests, rows, and their menus. */
import { NAME_MAX } from '../../../../shared/protocol'
import { type Person, type Group, GROUP_MAX, pseudoIn, personStatus, MOOD_MAX, cleanMood } from '../../../../shared/home'
import { groupRowPill } from '../../../../shared/dm-ui'
import { matchesFriend, nicknamesSig, shownName } from './nicknames'
import { messagesRecentOrder, messagesOrder, messagesGroup } from '../../../../shared/messages-order'
import { icon } from '../../icons'
import { glyphButton, iconTextButton, textButton } from '../../buttons'
import { rooftopEmojiNode, setEmojiText } from '../../runtime/emoji-sprites'
import { early26PillEl, o4bPillEl, officialBadgeEl, officialPillEl, teamBadgeEl, teamPillEl, werewolfPillEl } from '../../roles-ui'
import { t, lang } from '../../words'
import { win } from '../../scene'
import { $, act, addresses, kept, make, net, norm, rooftop, voice } from '../core'
import {
  applySurfaceScroll,
  captureSurfaceScroll,
  enterSurfaceScroll,
  trackSurfaceScroll,
} from '../shell/viewport-scroll'
import {
  accountState, openTeamPage, askNotifyLater, callIn, closeDm, conversation, copyInvite, face, fold,
  friendSearchBar, friendState, goToFriend, hallState, hangUp, home, inboxState, isAfk, lastNoteWith,
  leads, marksOn, mayOpenTeamPage, me, menu, moreButton, myRoom, named, NOTIFY_ASKED, openDm, openProfileCard, outranks, paint,
  quickAddSuggestionRows, readLastNotes, reportItem, hearingItems, reportTelemetry, resolveAvatarUrl,
  roomModalState, screensState, sendInviteTo, showNoticeToast,
  statusDotClass, tr, unblockHomePerson,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const friendsState = {} as {
  addOpen: boolean
  friendNote: string
  friendTyped: string
  friendFromCard: HTMLButtonElement | null
}

// ---- friends, at the top of the list: who asked, who said yes, and where they are if you share a server

friendsState.addOpen = false
friendsState.friendNote = ''
/** The press on someone's card that is waiting for its answer. */
friendsState.friendFromCard = null
friendsState.friendTyped = ''
let blockedSectionOpen = false
export function blockedRow(person: Person): HTMLElement {
  const row = make('div', 'knownrow blocked')
  row.dataset.blocked = person.id
  const who = make('div', 'askwho')
  who.append(faceOf(person), friendWhat(person, tr('Bloqué', 'Blocked')))
  const acts = make('div', 'askacts')
  acts.append(act(t.unblock, false, () => unblockHomePerson(person)))
  row.append(who, acts)
  return row
}

export function groupDisplayName(grp: Group): string {
  const trimmed = grp.name.trim()
  if (trimmed) return trimmed
  const names = grp.people.filter((p) => p.id !== home.owner).map((p) => p.name)
  return names.length ? names.join(', ') : tr('Groupe', 'Group')
}

export function groupAvatarEl(grp: Group): HTMLElement {
  const wrap = make('span', 'grp-av')
  const ic = grp.icon?.trim()
  if (ic) {
    if (/^[a-f0-9]{32}$/.test(ic) || ic.startsWith('preset:')) {
      const av = face(groupDisplayName(grp), resolveAvatarUrl(ic, 'home'), 'round grp-av-img')
      wrap.append(av)
      return wrap
    }
    wrap.classList.add('emoji')
    wrap.append(rooftopEmojiNode(ic, 'grp-rt-emoji'))
    return wrap
  }
  const others = grp.people.filter((p) => p.id !== home.owner).slice(0, 2)
  if (others.length >= 2) {
    wrap.classList.add('stacked')
    for (const p of others) {
      const a = make('span', 'grp-av-sub')
      a.append(face(p.name, resolveAvatarUrl(p.avatar, 'home'), 'round'))
      wrap.append(a)
    }
    return wrap
  }
  wrap.innerHTML = icon('users')
  return wrap
}

/** A group in the list, built as a friend's row: its face, its name and what is going on, its count, then « … ». */
function groupRow(grp: Group): HTMLElement {
  const row = make('div', 'knownrow friend group-dm-row')
  row.dataset.id = grp.id
  const go = make('button', 'go b b-row')
  go.type = 'button'
  go.toggleAttribute('data-current', conversation() === grp.id)
  const callCount = home.calls.get(grp.id)?.length ?? 0
  const inIt = voice.call === grp.id
  go.toggleAttribute('data-calling', inIt || callCount > 0)
  const what = make('span', 'what')
  what.append(make('b', '', groupDisplayName(grp)), make('small', 'who', inIt
    ? tr('En appel', 'In call')
    : callCount > 0
      ? `${tr('Appel en cours', 'Active call')} · ${callCount}`
      : `${grp.people.length} ${tr('membres', 'members')}`))
  go.append(groupAvatarEl(grp), what)
  const pill = groupRowPill(grp.unread, marksOn())
  if (pill) go.append(make('b', 'count', pill))
  go.addEventListener('click', () => openDm(grp.id))
  row.append(go, moreButton())
  return row
}

export function openGroupModal(mode: 'create' | 'add', groupId?: string): void {
  document.getElementById('group-dm-modal')?.remove()
  const existing = mode === 'add' && groupId ? new Set((home.groups.get(groupId)?.people ?? []).map((p) => p.id)) : new Set<string>()
  const maxPick = mode === 'create' ? GROUP_MAX - 1 : Math.max(0, GROUP_MAX - existing.size)
  const selected = new Set<string>()
  let filter = ''

  const backdrop = make('div', 'group-modal-backdrop')
  backdrop.id = 'group-dm-modal'
  const card = make('div', 'group-modal-card')
  const head = make('div', 'group-modal-head')
  const titleWrap = make('div', 'group-modal-titles')
  const titleEl = make('h4', '', mode === 'create' ? tr('Nouveau groupe', 'New group') : tr('Ajouter des amis', 'Add friends'))
  const subEl = make('p', 'group-modal-sub', '')
  titleWrap.append(titleEl, subEl)
  const closeBtn = glyphButton('b b-quiet b-icon b-sm', 'x', t.close)
  const close = (): void => { backdrop.remove() }
  closeBtn.addEventListener('click', close)
  backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) close() })
  head.append(titleWrap, closeBtn)
  card.append(head)

  let nameInput: HTMLInputElement | null = null
  if (mode === 'create') {
    nameInput = make('input', 'group-modal-input') as HTMLInputElement
    nameInput.placeholder = tr('Nom du groupe (optionnel)', 'Group name (optional)')
    nameInput.maxLength = 40
    card.append(nameInput)
  }

  const filterInput = make('input', 'group-modal-input') as HTMLInputElement
  filterInput.placeholder = tr('Filtrer tes amis…', 'Filter friends…')
  card.append(filterInput)

  const listEl = make('div', 'group-modal-list')
  card.append(listEl)

  const foot = make('div', 'group-modal-foot')
  const cancelBtn = textButton('b b-soft b-sm', tr('Annuler', 'Cancel'), close)
  const submitBtn = make('button', 'b b-main b-sm', mode === 'create' ? tr('Créer le groupe', 'Create group') : tr('Ajouter', 'Add')) as HTMLButtonElement
  submitBtn.type = 'button'
  foot.append(cancelBtn, submitBtn)
  card.append(foot)
  backdrop.append(card)
  document.body.append(backdrop)

  const renderList = (): void => {
    const q = fold(filter.trim())
    const eligible = [...home.friends.values()]
      .filter((p) => !p.official && !existing.has(p.id) && (!q || fold(p.name).includes(q)))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name, lang))
    subEl.textContent = mode === 'create'
      ? `${tr('Sélectionne au moins 2 amis', 'Select at least 2 friends')} (${selected.size}/${maxPick})`
      : `${tr('Places disponibles', 'Available spots')} (${selected.size}/${maxPick})`
    submitBtn.disabled = mode === 'create' ? selected.size < 2 : selected.size < 1
    listEl.replaceChildren()
    if (!eligible.length) {
      listEl.append(make('p', 'group-modal-empty', tr('Aucun ami disponible.', 'No available friends.')))
      return
    }
    for (const p of eligible) {
      const checked = selected.has(p.id)
      const disabled = !checked && selected.size >= maxPick
      const item = make('button', `group-modal-item${checked ? ' on' : ''}`) as HTMLButtonElement
      item.type = 'button'
      item.disabled = disabled
      const left = make('span', 'group-modal-item-left')
      left.append(presenceOf(p, false), make('span', 'group-modal-item-name', p.name))
      const box = make('span', `group-modal-check${checked ? ' on' : ''}`)
      if (checked) box.innerHTML = icon('check')
      item.append(left, box)
      item.addEventListener('click', () => {
        if (selected.has(p.id)) selected.delete(p.id)
        else if (selected.size < maxPick) selected.add(p.id)
        renderList()
      })
      listEl.append(item)
    }
  }

  filterInput.addEventListener('input', () => { filter = filterInput.value; renderList() })
  submitBtn.addEventListener('click', () => {
    const picked = [...selected]
    if (mode === 'create') {
      if (picked.length < 2) return
      const name = nameInput?.value.trim() || undefined
      home.group(picked[0]!, picked.slice(1), name)
    } else if (groupId && picked.length >= 1) {
      home.group(groupId, picked)
    }
    close()
  })
  renderList()
  ;(nameInput ?? filterInput).focus()
}

/** Conversations by the last word, or by who is there. */
export function conversationSortSeg(className: string): HTMLElement {
  const sortSeg = make('div', className)
  const mkSort = (mode: 'recent' | 'presence', label: string): HTMLButtonElement => {
    return textButton(`b cb-sort-btn${roomModalState.cbSortMode === mode ? ' on' : ''}`, label, () => {
      if (roomModalState.cbSortMode === mode) return
      roomModalState.cbSortMode = mode
      try { localStorage.setItem('rooftop.msgSort', mode) } catch { /* ignore */ }
      reportTelemetry('feat_msg_sort', mode)
      paint()
    })
  }
  sortSeg.append(mkSort('recent', tr('Récents', 'Recent')), mkSort('presence', tr('En ligne', 'Online')))
  return sortSeg
}
type RecentItem = { kind: 'friend'; person: Person } | { kind: 'group'; group: Group }
/** Friends and groups in one list: unread first, then the last word, then who is there. Friends come already in their order. */
export function recentConversations(friends: Person[], groups: Group[], unreadOf: (one: Person | Group) => number, lastAtOf: (id: string) => number): RecentItem[] {
  const friendIdx = new Map(friends.map((p, i) => [p.id, i]))
  const merged: RecentItem[] = [
    ...friends.map((person): RecentItem => ({ kind: 'friend', person })),
    ...groups.map((group): RecentItem => ({ kind: 'group', group })),
  ]
  const one = (item: RecentItem): Person | Group => (item.kind === 'friend' ? item.person : item.group)
  const tierOf = (item: RecentItem): number => (item.kind === 'friend'
    ? messagesGroup(item.person)
    : (voice.call === item.group.id || (home.calls.get(item.group.id)?.length ?? 0) > 0 ? 0 : 1))
  const nameOf = (item: RecentItem): string => (item.kind === 'friend' ? item.person.name : groupDisplayName(item.group))
  return merged.sort((a, b) => {
    const aUnread = unreadOf(one(a)) > 0 ? 0 : 1
    const bUnread = unreadOf(one(b)) > 0 ? 0 : 1
    if (aUnread !== bUnread) return aUnread - bUnread
    const aAt = lastAtOf(one(a).id)
    const bAt = lastAtOf(one(b).id)
    if (aAt !== bAt) return bAt - aAt
    const aTier = tierOf(a)
    const bTier = tierOf(b)
    if (aTier !== bTier) return aTier - bTier
    if (a.kind === 'friend' && b.kind === 'friend') {
      return (friendIdx.get(a.person.id) ?? 0) - (friendIdx.get(b.person.id) ?? 0)
    }
    return nameOf(a).localeCompare(nameOf(b), lang)
  })
}
function friendsPart(box: HTMLElement, typing: boolean): void {
  const allEntries = [...home.friends.values()]
  const officialAccounts = allEntries.filter((p) => p.official)
  const everyone = allEntries.filter((p) => !p.official).sort((one, other) => Number(other.online) - Number(one.online) || one.name.localeCompare(other.name, lang))
  const blockedList = [...home.blocked.values()]
  const nothing = !everyone.length && !home.groups.size && !home.asks.size && !home.asked.size && !blockedList.length
  const title = make('h5', 'with', t.friends)
  if (conversation()) {
    const back = textButton('b b-quiet b-sm dn-back', t.friends, closeDm)
    title.replaceChildren(back)
  }
  const titleActs = make('span', 'friends-head-acts')
  if (everyone.length >= 2) {
    const newGrp = make('button', 'plus b b-soft b-sm')
    newGrp.type = 'button'
    newGrp.id = 'newgroupbtn'
    newGrp.title = tr('Nouveau groupe', 'New group')
    newGrp.innerHTML = `${icon('users')}<span>${tr('Groupe', 'Group')}</span>`
    newGrp.addEventListener('click', () => openGroupModal('create'))
    titleActs.append(newGrp)
  }
  if (!nothing) {
    const plus = make('button', 'plus b b-soft b-sm', t.friendAdd)
    plus.type = 'button'
    plus.id = 'friendplus'
    plus.addEventListener('click', () => { friendsState.addOpen = !friendsState.addOpen; friendsState.friendNote = ''; paint(); if (friendsState.addOpen) document.getElementById('addfriend')?.focus() })
    titleActs.append(plus)
  }
  if (titleActs.childElementCount) title.append(titleActs)
  box.append(title)
  // Nobody yet: what to do is on screen, a pseudo or a link.
  if (nothing && !friendsState.friendNote) box.append(make('p', '', t.friendsNone))
  if (nothing || friendsState.addOpen) {
    const form = make('form', 'addfriend')
    const input = make('input')
    input.id = 'addfriend'
    input.placeholder = t.friendPseudo
    input.value = friendsState.friendTyped
    input.spellcheck = false
    input.autocomplete = 'off'
    input.maxLength = NAME_MAX
    input.addEventListener('input', () => { friendsState.friendTyped = input.value })
    const send = make('button', 'act first b b-main', t.friendAdd)
    send.type = 'submit'
    form.append(input, send)
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      const name = input.value.trim()
      if (name) { friendsState.friendNote = ''; friendsState.friendTyped = pseudoIn(name); home.add(name) }
    })
    box.append(form)
    if (typing) setTimeout(() => { input.focus({ preventScroll: true }); input.setSelectionRange(input.value.length, input.value.length) }, 0)
    if (friendsState.friendNote) box.append(make('p', 'bad', friendsState.friendNote))
    const mine = act(t.myLink, false, () => copyInvite(mine, t.myLink, `${addresses.site}/i/@${encodeURIComponent(kept.get('rooftop.name'))}`))
    mine.id = 'mylink'
    box.append(mine)
  }
  // In a browser the system asks first, and only someone who sees why says yes: with a friend to hear from, and at their press.
  if (everyone.length && rooftop.notifyState() === 'default' && Date.now() > Number(kept.get(NOTIFY_ASKED))) {
    const asking = make('div', 'notifyask')
    const choice = make('div', 'choice')
    choice.append(
      act(t.notifyEnable, true, () => { askNotifyLater(); void rooftop.notifyAsk().then(() => { paint() }) }),
      act(t.notifyLater, false, () => { askNotifyLater(); paint() }),
    )
    asking.append(make('p', '', t.notifyInvite), choice)
    box.append(asking)
  }
  const q = fold(hallState.friendSearch.trim())
  if (everyone.length || home.groups.size) {
    box.append(conversationSortSeg('cb-sort-seg mob-msg-sort'))
  }
  const list = make('div', 'known')
  for (const history of [false, true]) {
    const rows = home.dmRequests.filter(r => Boolean(r.mode) === history && (!q || fold(r.name).includes(q)))
    if (!rows.length) continue
    const reqWrap = make('div', 'dm-req-sec')
    reqWrap.append(make('h6', 'group dm-req-hd', history ? tr('Historique des MP', 'DM history') : tr(`Demandes de messages (${rows.length})`, `Message requests (${rows.length})`)))
    for (const req of rows) {
      const row = make('button', `knownrow dm-req-row${conversation() === req.from ? ' active' : ''}`) as HTMLButtonElement
      row.type = 'button'
      row.append(face(req.name, resolveAvatarUrl(req.avatar, 'home'), 'round'), named(req.name, req.mode === 'history' ? tr('Lecture seule', 'Read only') : req.preview || tr('Demande de message', 'Message request')))
      row.addEventListener('click', () => openDm(req.from))
      reqWrap.append(row)
    }
    list.append(reqWrap)
  }

  const asks = [...home.asks.values()].filter((p) => !q || fold(p.name).includes(q))
  for (const person of asks) list.append(askRow(person))
  const matched = q
    ? everyone.filter((p) => matchesFriend(p, q, fold))
    : everyone.filter((p) => !home.dmPref(p.id).hidden)
  const matchedOfficial = q ? officialAccounts.filter((p) => fold(p.name).includes(q)) : officialAccounts
  const hasUnreadOfficial = matchedOfficial.some((p) => p.unread > 0)
  const keptLines = readLastNotes()
  const lastOf = new Map(allEntries.map((p) => [p.id, lastNoteWith(p.id, keptLines)]))
  const lastAtOf = (id: string, serverLastAt?: number): number => Math.max(lastOf.get(id)?.at ?? 0, serverLastAt ?? 0)
  const serverLastAtById = new Map<string, number>()
  for (const p of allEntries) if (p.lastAt) serverLastAtById.set(p.id, p.lastAt)
  for (const g of home.groups.values()) if (g.lastAt) serverLastAtById.set(g.id, g.lastAt)
  const appendSupportSection = (): void => {
    if (!matchedOfficial.length) return
    list.append(make('h6', 'group support', 'SUPPORT'))
    for (const person of matchedOfficial) list.append(friendRow(person))
  }
  if (hasUnreadOfficial) appendSupportSection()
  const pinnedList = matched.filter((p) => home.dmPref(p.id).pinned)
  const unpinnedList = matched.filter((p) => !home.dmPref(p.id).pinned)
  if (pinnedList.length) {
    const pinnedOrdered = roomModalState.cbSortMode === 'recent'
      ? messagesRecentOrder(pinnedList, (id) => lastAtOf(id, serverLastAtById.get(id)), lang)
      : messagesOrder(pinnedList, lang)
    list.append(make('h6', 'group', `${tr('Épinglés', 'Pinned')} (${pinnedOrdered.length})`))
    for (const person of pinnedOrdered) list.append(friendRow(person))
  }
  const matchedGroups = [...home.groups.values()].filter((g) => !q || fold(groupDisplayName(g)).includes(q) || g.people.some((p) => fold(p.name).includes(q)))
  for (const grp of matchedGroups) lastOf.set(grp.id, lastNoteWith(grp.id, keptLines))
  if (roomModalState.cbSortMode === 'recent') {
    const orderedFriends = messagesRecentOrder(unpinnedList, (id) => lastAtOf(id, serverLastAtById.get(id)), lang)
    const merged = recentConversations(orderedFriends, matchedGroups, (one) => one.unread, (id) => lastAtOf(id, serverLastAtById.get(id)))
    for (const item of merged) {
      list.append(item.kind === 'friend' ? friendRow(item.person) : groupRow(item.group))
    }
  } else {
    // Groups have no online status. Keep unread ones first, even without friends.
    const unread = matchedGroups.filter(g => marksOn() && g.unread > 0)
    const others = matchedGroups.filter(g => !unread.includes(g))
    const appendGroups = (groups: Group[], label: string): void => {
      if (!groups.length) return
      list.append(make('h6', 'group', `${label} (${groups.length})`))
      for (const group of groups) list.append(groupRow(group))
    }
    appendGroups(unread, tr('NON LUS', 'UNREAD'))
    const ordered = messagesOrder(unpinnedList, lang)
    let lastGroup: number | null = null
    for (const person of ordered) {
      const g = messagesGroup(person)
      if (g !== lastGroup) {
        lastGroup = g
        const cnt = ordered.filter((x) => messagesGroup(x) === g).length
        const gTitle = g === 0 ? tr('En vocal', 'In voice') : g === 1 ? tr('En ligne', 'Online') : tr('Hors ligne', 'Offline')
        list.append(make('h6', `group${g === 0 ? ' live' : ''}`, `${gTitle} (${cnt})`))
      }
      list.append(friendRow(person))
    }
    appendGroups(others, tr('GROUPES', 'GROUPS'))
  }
  const asked = [...home.asked.values()].filter((p) => !q || fold(p.name).includes(q))
  for (const person of asked) list.append(askedRow(person))
  const matchedBlocked = q ? blockedList.filter((p) => fold(p.name).includes(q)) : blockedList
  if (matchedBlocked.length) {
    const toggle = textButton('blocked-toggle', `${tr('Bloqués', 'Blocked')} (${matchedBlocked.length}) ${blockedSectionOpen || q ? '▾' : '▸'}`, () => { blockedSectionOpen = !blockedSectionOpen; paint() })
    list.append(toggle)
    if (blockedSectionOpen || q) {
      for (const person of matchedBlocked) list.append(blockedRow(person))
    }
  }
  if (!hasUnreadOfficial) appendSupportSection()
  if (!nothing || officialAccounts.length) {
    const submitFriend = (): void => {
      const allMatched = [...matched, ...matchedOfficial, ...matchedGroups]
      if (allMatched.length === 1) { openDm(allMatched[0]!.id); return }
      if (!allMatched.length) box.querySelector<HTMLButtonElement>('.friendfind-suggest button')?.click()
    }
    box.append(friendSearchBar('friendfind', hallState.friendSearch, (next) => { hallState.friendSearch = next; paint() }, submitFriend))
  }
  if (list.childElementCount) box.append(list)
  else if (q) box.append(make('p', 'friendfind-empty', t.searchFriendsNone))
  const suggest = quickAddSuggestionRows(hallState.friendSearch, () => { hallState.friendSearch = ''; paint() })
  if (suggest) box.append(suggest)
}
let friendsShown = ''
let friendsScrollTop = 0
let friendsWasOpen = false
/** The friends' view: the list takes the column, in both sizes; in the small one a conversation takes it in turn. */
let friendsScrollWired = false
export function paintFriends(): void {
  const box = $('#friends')
  if (!friendsScrollWired) {
    friendsScrollWired = true
    trackSurfaceScroll('friends', () => 'main', box)
  }
  if (!accountState.inside) {
    friendsWasOpen = false
    box.hidden = true
    if (friendsShown || box.childElementCount) {
      friendsShown = ''
      friendsScrollTop = 0
      box.replaceChildren()
    }
    return
  }
  const open = inboxState.tab === 'friends' && !(screensState.watching.length && win.classList.contains('compact')) && !(conversation() && win.classList.contains('compact'))
  if (!open) {
    if (friendsWasOpen) {
      if (box.clientHeight > 0) {
        friendsScrollTop = box.scrollTop
        captureSurfaceScroll('friends', 'main', box)
      } else {
        friendsScrollTop = enterSurfaceScroll('friends', 'main')
      }
      friendsWasOpen = false
    }
    if (document.activeElement instanceof HTMLElement && box.contains(document.activeElement)) {
      document.activeElement.blur()
    }
    box.hidden = true
    return
  }
  box.hidden = false
  const reopened = !friendsWasOpen
  friendsWasOpen = true
  if (reopened) {
    friendsScrollTop = Math.max(friendsScrollTop, enterSurfaceScroll('friends', 'main'))
  }
  const shown = JSON.stringify([home.version, friendsState.friendNote, friendsState.addOpen, hallState.friendSearch, roomModalState.cbSortMode, blockedSectionOpen, kept.get(NOTIFY_ASKED), rooftop.notifyState(), marksOn(), conversation(), nicknamesSig()])
  if (shown === friendsShown && box.childElementCount > 0) {
    if (reopened && friendsScrollTop > 0) {
      applySurfaceScroll(box, friendsScrollTop)
      friendsScrollTop = 0
    }
    return
  }
  const prevScroll = reopened ? friendsScrollTop : (box.clientHeight > 0 ? box.scrollTop : enterSurfaceScroll('friends', 'main'))
  if (reopened) friendsScrollTop = 0
  friendsShown = shown
  const typing = document.activeElement?.id === 'addfriend'
  const searchEl = document.activeElement?.id === 'friendfind' ? (document.activeElement as HTMLInputElement) : null
  const searching = searchEl ? [searchEl.selectionStart ?? searchEl.value.length, searchEl.selectionEnd ?? searchEl.value.length] as const : null
  box.replaceChildren()
  friendsPart(box, typing)
  if (prevScroll > 0) applySurfaceScroll(box, prevScroll)
  if (searching !== null) {
    const inp = box.querySelector<HTMLInputElement>('#friendfind')
    if (inp) { inp.focus({ preventScroll: true }); inp.setSelectionRange(searching[0], searching[1]) }
  }
}
export function typingDots(): HTMLElement {
  const dots = make('span', 'tdots')
  dots.setAttribute('aria-hidden', 'true')
  dots.append(make('i'), make('i'), make('i'))
  return dots
}
export function typingSentence(names: string[]): string {
  return names.length === 1 ? t.typingOne(names[0]!) : names.length === 2 ? t.typingTwo(names[0]!, names[1]!) : t.typingMany
}
export function friendWhat(person: Person, state: string, isTyping = false): HTMLElement {
  const what = make('span', 'what')
  const nameEl = make('b', '', shownName(person))
  if (person.official) {
    nameEl.append(' ', officialBadgeEl())
  } else if (person.rooftopTeam) {
    nameEl.append(' ', teamBadgeEl())
  }
  what.append(nameEl)
  if (state) {
    const sub = make('small', isTyping ? 'who is-typing' : person.online && person.where?.room ? 'who in-voice' : 'who')
    if (isTyping) sub.append(typingDots(), make('span', '', state))
    else setEmojiText(sub, state)
    what.append(sub)
  }
  return what
}
export const faceOf = (person: Person): HTMLElement =>
  face(person.displayName || person.name, person.official ? 'assets/rooftop-mark.svg' : resolveAvatarUrl(person.avatar, 'home'), 'round')
export function presenceOf(person: Person, showOff = false): HTMLElement {
  const presence = make('span', person.official ? 'presence official' : 'presence')
  presence.append(faceOf(person))
  if (!person.official) {
    const st = personStatus(person)
    if (st !== 'offline') presence.append(make('i', statusDotClass(st)))
    else if (showOff) presence.append(make('i', 'dot off'))
  }
  return presence
}
export function friendRow(person: Person): HTMLElement {
  const row = make('div', person.official ? 'knownrow friend official' : 'knownrow friend')
  row.dataset.friend = person.id
  const go = make('button', 'go b b-row')
  go.type = 'button'
  go.toggleAttribute('data-here', !person.official && person.online)
  go.toggleAttribute('data-current', person.id === conversation())
  // Under « Offline » the group says it: the name alone, quieter.
  if (!person.online && !person.official) row.classList.add('off')
  // Online is a green dot on the face, AFK an amber one, offline a muted ring; the words under the name stay grey.
  const presence = presenceOf(person, true)
  // A call going on with them shows on their row, as a way in.
  const calling = person.official ? 0 : (home.calls.get(person.id)?.length ?? 0)
  const isTyping = home.typing(person.id).length > 0
  go.toggleAttribute('data-calling', calling > 0)
  const dmPref = person.official ? undefined : home.dmPref(person.id)
  const dmMuted = !person.official && home.isDmMuted(person.id)
  go.append(presence, friendWhat(person, isTyping ? t.typingShort : calling ? t.inCall(calling) : (person.official || person.online) ? friendState(person) : '', isTyping))
  if (dmPref?.pinned) {
    const pinEl = make('span', 'dm-pin-ico')
    pinEl.title = tr('Épinglé', 'Pinned')
    pinEl.innerHTML = icon('pin')
    go.append(pinEl)
  }
  if (dmMuted) {
    const muteEl = make('span', 'dm-mute-ico')
    muteEl.title = tr('Notifications coupées', 'Notifications muted')
    muteEl.innerHTML = icon('bell-off')
    go.append(muteEl)
  }
  if (person.unread && marksOn()) go.append(make('b', 'count', person.unread > 99 ? '99+' : String(person.unread)))
  go.addEventListener('click', () => openDm(person.id))
  row.append(go)
  const where = person.official ? undefined : person.where
  if (where?.roomId) {
    row.toggleAttribute('data-join', true)
    const there = iconTextButton('jointhem b b-sm', 'audio-lines', tr('Rejoindre', 'Join'), (e) => { e.stopPropagation(); goToFriend(where) })
    there.title = t.joinThem(where.room ?? where.server)
    there.setAttribute('aria-label', there.title)
    row.append(there)
  } else if (person.online && !person.official) {
    row.toggleAttribute('data-join', true)
    const ring = glyphButton('callthem b b-quiet b-icon b-sm', 'phone', t.call, () => callIn(person.id))
    row.append(ring)
  }
  const more = moreButton()
  row.append(more)
  return row
}
export function askRow(person: Person): HTMLElement {
  const row = make('div', 'knownrow ask')
  row.dataset.ask = person.id
  const who = make('div', 'askwho')
  who.append(faceOf(person), friendWhat(person, t.friendAsks))
  const answers = make('div', 'askacts')
  answers.append(act(t.accept, true, () => home.accept(person.id)), act(t.refuse, false, () => home.remove(person.id)))
  row.append(who, answers)
  return row
}
export function askedRow(person: Person): HTMLElement {
  const row = make('div', 'knownrow asked')
  row.dataset.asked = person.id
  const who = make('div', 'askwho')
  who.append(faceOf(person), friendWhat(person, t.friendAsked))
  const cancel = glyphButton('info b b-quiet b-icon b-sm', 'x', t.cancelAsk, () => home.remove(person.id))
  row.append(who, cancel)
  return row
}
export function friendMenu(id: string, x: number, y: number, anchor?: Element | null): void {
  const person = home.friends.get(id)
  if (!person) return
  const tag = `friend:${id}`
  const inDm = conversation() === id
  if (person.official) {
    menu.openAt(x, y, (box) => {
      box.append(menu.head(presenceOf(person, true), person.name, friendState(person)))
      const wrap = make('div', 'menu-verified-wrap')
      wrap.append(officialPillEl())
      box.append(wrap)
      if (!inDm) {
        box.append(
          menu.sep(),
          menu.item({ icon: 'message-square', label: t.writeTo, run: () => openDm(id) }),
        )
      }
    }, { tag, anchor, classes: ['person'], dataset: { friend: id }, ariaLabel: person.name })
    return
  }
  const inCallWith = voice.call === id
  const myLiveRoom = voice.channel ? myRoom() : undefined
  const canInviteRoom = !!(myLiveRoom && !isAfk(myLiveRoom) && person.where?.roomId !== myLiveRoom.id)
  menu.openAt(x, y, (box) => {
    box.append(menu.head(presenceOf(person, true), person.name, friendState(person)))
    const badgeWrap = make('div', 'menu-verified-wrap')
    if (person.rooftopTeam) badgeWrap.append(teamPillEl())
    if (person.early26) badgeWrap.append(early26PillEl())
    if (person.o4b) badgeWrap.append(o4bPillEl())
    if (person.werewolf) badgeWrap.append(werewolfPillEl())
    if (badgeWrap.childElementCount > 0) box.append(badgeWrap)
    if (person.online && person.mood && person.where?.room) {
      const moodNote = make('p', 'mood-note')
      setEmojiText(moodNote, person.mood)
      box.append(moodNote)
    }
    box.append(menu.item({
      icon: 'user',
      label: tr('Voir le profil', 'View profile'),
      run: () => openProfileCard({ friendId: id }),
    }))
    if (inCallWith) box.append(menu.section(t.menuAudio), ...hearingItems(id))
    box.append(menu.section(t.menuSocial))
    if (!inDm) box.append(menu.item({ icon: 'message-square', label: t.writeTo, run: () => openDm(id) }))
    const pref = home.dmPref(id)
    const dmMuted = home.isDmMuted(id)
    box.append(menu.item({
      icon: 'pin',
      label: pref.pinned ? tr('Désépingler', 'Unpin') : tr('Épingler', 'Pin'),
      run: () => home.setDmPref(id, { pinned: !pref.pinned }),
    }))
    if (dmMuted) {
      box.append(menu.item({
        icon: 'bell',
        label: tr('Réactiver les notifications', 'Unmute notifications'),
        run: () => home.setDmPref(id, { muted: false, mutedUntil: null }),
      }))
    } else {
      box.append(menu.sub({
        icon: 'bell-off',
        label: tr('Couper les notifications', 'Mute notifications'),
        title: tr('Couper les notifications', 'Mute notifications'),
        build: (subBox) => {
          subBox.append(
            menu.item({ icon: 'clock', label: '15 min', run: () => home.setDmPref(id, { mutedUntil: Date.now() + 15 * 60_000 }) }),
            menu.item({ icon: 'clock', label: '1 h', run: () => home.setDmPref(id, { mutedUntil: Date.now() + 60 * 60_000 }) }),
            menu.item({ icon: 'clock', label: '8 h', run: () => home.setDmPref(id, { mutedUntil: Date.now() + 8 * 60 * 60_000 }) }),
            menu.item({ icon: 'bell-off', label: tr("Jusqu'à réactivation", 'Until unmuted'), run: () => home.setDmPref(id, { muted: true }) }),
          )
        },
      }))
    }
    box.append(menu.item({
      icon: 'x',
      label: tr('Fermer la conversation', 'Close conversation'),
      run: () => {
        home.setDmPref(id, { hidden: true })
        if (conversation() === id) closeDm()
      },
    }))
    box.append(menu.item({
      icon: inCallWith ? 'hang-up' : 'phone',
      label: inCallWith ? t.hangUp : t.call,
      danger: inCallWith,
      run: () => { if (inCallWith) hangUp(); else callIn(id) },
    }))
    if (person.where?.roomId && voice.channel !== person.where.roomId) {
      box.append(menu.item({ icon: 'headphones', label: t.joinThem(person.where.room ?? person.where.server), run: () => goToFriend(person.where!) }))
    }
    if (canInviteRoom && myLiveRoom) {
      box.append(menu.item({
        icon: 'user-plus',
        label: t.inviteTo(myLiveRoom.name),
        run: () => { sendInviteTo(id, myLiveRoom); showNoticeToast(t.invited) },
      }))
    }
    const selfMember = me()
    const matchedMember = (() => {
      if (!selfMember || !leads()) return undefined
      const candidates = [...net.members.values()].filter(
        (m) => m.id !== net.me && norm(m.name) === norm(person.name) && outranks(m),
      )
      const accountMatches = candidates.filter((m) => m.player)
      if (accountMatches.length === 1) return accountMatches[0]
      return candidates.length === 1 ? candidates[0] : undefined
    })()
    if (matchedMember) {
      box.append(
        menu.sep(),
        menu.section(t.menuModeration),
        menu.sub({
          icon: 'pencil',
          label: t.editMemberProfile,
          title: t.editMemberProfile,
          build: (subBox) => {
            subBox.append(menu.form({
              label: t.renameThem,
              value: matchedMember.name,
              maxLength: NAME_MAX,
              secondary: {
                label: t.editMemberMood,
                value: matchedMember.mood ?? person.mood ?? '',
                placeholder: t.editMemberMoodPlaceholder,
                maxLength: MOOD_MAX,
              },
              submitLabel: t.menuSave,
              onSubmit: (rawName, rawMood) => {
                const nextName = rawName.trim()
                if (nextName && nextName !== matchedMember.name) net.send({ t: 'rename', member: matchedMember.id, name: nextName })
                if (rawMood !== undefined) {
                  const nextMood = cleanMood(rawMood)
                  const prevMood = cleanMood(matchedMember.mood ?? person.mood ?? '')
                  if (nextMood !== prevMood) net.send({ t: 'set_mood', member: matchedMember.id, mood: nextMood })
                }
              },
            }))
          },
        }),
      )
    }
    if (mayOpenTeamPage()) {
      box.append(
        menu.sep(),
        menu.item({
          icon: 'shield',
          label: tr('Fiche admin (éditer, sanctions)', 'Admin profile (edit, sanctions)'),
          run: () => openTeamPage(id),
        }),
      )
    }
    box.append(
      menu.sep(),
      menu.item({ icon: 'user-minus', label: t.removeFriend, danger: true, run: () => openProfileCard({ friendId: id, ask: 'unfriend' }) }),
      reportItem((why, detail) => home.report(id, why, undefined, detail), { requireDetail: true }),
      menu.item({ icon: 'ban', label: t.block, danger: true, run: () => openProfileCard({ friendId: id, ask: 'block' }) }),
    )
  }, { tag, anchor, classes: ['person'], dataset: { friend: id }, ariaLabel: person.name })
}
export function askMenu(id: string, x: number, y: number, anchor?: Element | null): void {
  const person = home.asks.get(id)
  if (!person) return
  menu.openAt(x, y, (box) => {
    box.append(
      menu.head(faceOf(person), person.name, t.friendAsks),
      menu.sep(),
      menu.item({ icon: 'check', label: t.accept, run: () => home.accept(id) }),
      menu.item({ icon: 'x', label: t.refuse, run: () => home.remove(id) }),
      menu.sep(),
      reportItem((why, detail) => home.report(id, why, undefined, detail), { requireDetail: true }),
      menu.item({ icon: 'ban', label: t.block, danger: true, run: () => openProfileCard({ friendId: id, ask: 'block' }) }),
    )
  }, { tag: `ask:${id}`, anchor, classes: ['person'], ariaLabel: person.name })
}
export function askedMenu(id: string, x: number, y: number, anchor?: Element | null): void {
  const person = home.asked.get(id)
  if (!person) return
  menu.openAt(x, y, (box) => {
    box.append(
      menu.head(faceOf(person), person.name, t.friendAsked),
      menu.sep(),
      menu.item({ icon: 'x', label: t.cancelAsk, danger: true, run: () => home.remove(id) }),
    )
  }, { tag: `asked:${id}`, anchor, classes: ['person'], ariaLabel: person.name })
}
