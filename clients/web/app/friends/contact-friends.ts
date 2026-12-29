/** The friends in the column, and invite facts. */
import { spaceSlug, spaceBase } from '../../../../shared/spaces'
import { setSoundOutput } from '../../runtime/sounds'
import { type Channel, NAME_MAX } from '../../../../shared/protocol'
import { canIn, PERM } from '../../../../shared/roles'
import { pseudoIn, type Person, type Group, personStatus } from '../../../../shared/home'
import { groupRowPill } from '../../../../shared/dm-ui'
import { messagesRecentOrder, messagesOrder, messagesGroup } from '../../../../shared/messages-order'
import { icon } from '../../icons'
import { glyphButton, iconTextButton, textButton } from '../../buttons'
import { officialBadgeEl, syncRolesSubmenu, teamBadgeEl } from '../../roles-ui'
import { t, lang } from '../../words'
import { win } from '../../scene'
import { addresses, kept, make, net, norm, voice, voiceNet } from '../core'
import { matchesFriend, shownName } from './nicknames'
import '../shell'
import {
  closeDm, collapsedCategories, computeServerSettingsExtraSig, conversation, conversationSortSeg, copyInvite, dmCallTimerStart, face, faceOf, fold,
  friendSearchBar, friendsState, friendState, goToFriend, groupAvatarEl, groupDisplayName, hasSpaceRail, home,
  inboxState, inviteServerFacts, joiningState, LAST_ROOM, lastNoteWith, marksOn, myRoom, notesOpen,
  openDm, openGroupModal, paint, paintStyleButton, readLastNotes, recentConversations, refreshInviteCards, renderRoomModal,
  resolveAvatarUrl, rolesModal, roomIsNew, roomMembers, roomModalState, roomNotifyOf, rooms,
  serverMembers,
  searchState, serverSettings, settingsControlsState, sidebarState, spaceMenuState, stampVoiceTimer, statusLabel,
  syncActiveProfileToServer, syncRoomPrefsFromHome, syncVoicePresence, tagCount, textOf, tr, voiceAway,
} from '../index'

/** The room the main area shows: the one being read, else the one one is in. */
export function shownRoomId(): string | null {
  if (searchState.readRoom && rooms().some((r) => r.id === searchState.readRoom)) return searchState.readRoom
  return voice.channel && !voiceAway() ? voice.channel : null
}
/** The room to open when none is, as on the desktop app: the last one looked at, else the first text room, else the Lobby, else the first. */
export function roomToOpen(): string | null {
  const list = listedRooms()
  const last = kept.get(LAST_ROOM)
  return list.find((r) => r.id === last)?.id ?? list.find((r) => r.kind === 'text')?.id ?? list.find((r) => r.kind === 'voice' && norm(r.name) === 'lobby')?.id ?? list[0]?.id ?? null
}
/** The rooms the list shows: standalone text channels first, then voice rooms. */
export const listedRooms = (): Channel[] => {
  let all = rooms()
  const prevRole = joiningState.previewRoleId ? net.roles.find((r) => r.id === joiningState.previewRoleId) : undefined
  if (prevRole) {
    const fake = { id: '__preview__', player: true, admin: prevRole.id === 'owner', mod: prevRole.id === 'mod', roleIds: prevRole.isDefault ? [] : [prevRole.id] }
    all = all.filter((r) => canIn(fake, r, PERM.VIEW_CHANNEL, net.roles))
  }
  const texts = all.filter((r) => r.kind === 'text')
  const voices = all.filter((r) => r.kind === 'voice')
  return [...texts, ...voices]
}
/** What the rooms list shows, for its repaint to know it changed. */
export const roomsListSig = (): string => JSON.stringify([
  hasSpaceRail(),
  sidebarState.spaceTextCollapsed,
  sidebarState.spaceVoiceCollapsed,
  [...collapsedCategories].sort(),
  net.categories.map((c) => [c.id, c.name, c.position]),
  joiningState.previewRoleId ?? '',
  spaceSlug(addresses.front, net.base),
  net.info?.name ?? '',
  net.info?.access ?? '',
  Boolean(net.info?.open),
  voice.channel ? spaceSlug(addresses.front, voiceNet.base) : '',
  voice.joinedAt ?? 0,
  home.spaces.map((s) => [s.slug, s.name, s.unread ?? 0, s.mentions ?? 0]),
  net.events.map((e) => [e.id, e.status, e.nextStartAt ?? e.startAt, e.rsvps.length]),
  listedRooms().map((r) => [r.id, r.hasRoomKey, r.kind, r.name, r.image ?? '', r.categoryId ?? '', r.topic ?? '', r.voiceStartedAt ?? 0, roomNotifyOf(r.id), roomIsNew(net.base, r.id), tagCount(textOf(r).channel?.id), roomMembers(r.id).map((m) => [m.id, m.name, m.avatar ?? '', !!m.voice?.muted, !!m.voice?.deafened, !!m.voice?.serverDeafened, !!m.voice?.screen])]),
])
export let cbFriendSearch = ''
/** The field to add a friend by name, at the top of the column: open or closed. */
export function showAddFriend(open: boolean): void {
  roomModalState.cbAddFriendOpen = open
  friendsState.friendNote = ''
  paint()
  if (open) setTimeout(() => document.getElementById('cbaddfriend')?.focus(), 0)
}
/** Who asks to be a friend: yes or no. */
function askRow(person: Person): HTMLElement {
  const row = make('div', 'cb-ask')
  row.dataset.ask = person.id
  const who = make('div', 'cb-ask-who')
  const ava = make('span', 'cb-ava cb-ava-sm')
  ava.dataset.status = 'online'
  ava.append(faceOf(person))
  const meta = make('div', 'cb-f-meta')
  meta.append(make('div', 'cb-f-name', person.name), make('div', 'cb-f-mood', t.friendAsks))
  who.append(ava, meta)
  const acts = make('div', 'cb-ask-acts')
  const ok = textButton('b b-main b-sm', t.accept, () => home.accept(person.id))
  const no = glyphButton('b b-quiet b-icon b-sm', 'x', t.refuse, () => home.remove(person.id))
  acts.append(ok, no)
  row.append(who, acts)
  return row
}
/** Friends and their conversations, one list: who wrote first, then who is online, then the rest. */
export function cbFriendsPart(conv: string | null): HTMLElement {
  const sec = make('section', 'cb-sec cb-friends')
  const q = fold(cbFriendSearch.trim())
  const allEntries = [...home.friends.values()]
  const officialAccounts = allEntries.filter((p) => p.official)
  const everyone = allEntries.filter((p) => !p.official)
  const allGroups = [...home.groups.values()]
  const asks = [...home.asks.values()].filter((p) => !q || fold(p.name).includes(q))
  if (asks.length) sec.append(make('div', 'cb-group-hd cb-asks-hd', `${tr('DEMANDES', 'REQUESTS')} · ${asks.length}`), ...asks.map(askRow))
  const head = make('div', 'cb-fr-head')
  const onlineCount = everyone.filter((p) => p.online).length
  const label = `${t.friends.toUpperCase()}${home.connected ? ` · ${onlineCount} ${tr('en ligne', 'online')}` : ''}`
  if (conv && win.classList.contains('extended')) {
    const back = textButton('cb-fr-title b b-quiet b-sm dn-back', label, closeDm)
    back.title = tr('Retour', 'Back') + ' · ' + t.friends
    head.append(back)
  } else head.append(make('span', 'cb-fr-title', label))
  const newGrpBtn = glyphButton('b b-quiet b-icon cb-newgroup-btn', 'users', tr('Nouveau groupe', 'New group'), () => openGroupModal('create'))
  const addBtn = glyphButton('b b-quiet b-icon cb-addfriend-btn', roomModalState.cbAddFriendOpen ? 'x' : 'user-plus', roomModalState.cbAddFriendOpen ? t.cancel : t.cbAddFriend, () => showAddFriend(!roomModalState.cbAddFriendOpen))
  head.append(newGrpBtn, addBtn)
  sec.append(head)
  if (everyone.length || officialAccounts.length || allGroups.length) {
    if (everyone.length || allGroups.length) {
      sec.append(conversationSortSeg('cb-sort-seg'))
    }
    const submit = (): void => {
      const found = allEntries.filter((p) => matchesFriend(p, q, fold))
      if (found.length === 1) { openDm(found[0]!.id); return }
      const foundGroups = allGroups.filter((g) => fold(groupDisplayName(g)).includes(q))
      if (!found.length && foundGroups.length === 1) openDm(foundGroups[0]!.id)
    }
    sec.append(friendSearchBar('cbfriendfind', cbFriendSearch, (next) => { cbFriendSearch = next; paint() }, submit))
  }
  if (roomModalState.cbAddFriendOpen) {
    const form = make('form', 'cb-addform')
    const row = make('div', 'cb-addrow')
    const input = make('input') as HTMLInputElement
    input.id = 'cbaddfriend'
    input.placeholder = t.friendPseudo
    input.value = friendsState.friendTyped
    input.spellcheck = false
    input.autocomplete = 'off'
    input.maxLength = NAME_MAX
    input.addEventListener('input', () => { friendsState.friendTyped = input.value })
    const send = make('button', 'b b-main b-sm', t.friendAdd)
    send.type = 'submit'
    row.append(input, send)
    form.append(row)
    form.addEventListener('submit', (ev) => {
      ev.preventDefault()
      const name = input.value.trim()
      if (name) { friendsState.friendNote = ''; friendsState.friendTyped = pseudoIn(name); home.add(name) }
    })
    if (friendsState.friendNote) form.append(make('p', 'cb-err', friendsState.friendNote))
    const linkBtn = textButton('b b-soft b-sm cb-copy-link', t.myLink, () => copyInvite(linkBtn, t.myLink, `${addresses.site}/i/@${encodeURIComponent(kept.get('rooftop.name'))}`))
    form.append(linkBtn)
    sec.append(form)
  }

  for (const history of [false, true]) {
    const rows = home.dmRequests.filter(r => Boolean(r.mode) === history && (!q || fold(r.name).includes(q)))
    if (!rows.length) continue
    const reqBox = make('div', 'cb-dm-reqs')
    reqBox.append(make('div', 'cb-group-hd', history ? tr('Historique des MP', 'DM history') : tr(`DEMANDES DE MESSAGES (${rows.length})`, `MESSAGE REQUESTS (${rows.length})`)))
    for (const req of rows) {
      const row = make('div', `cb-friend cb-dm-req${conv === req.from ? ' active' : ''}`)
      const go = make('button', 'go b b-row cb-friend-go')
      go.type = 'button'
      const ava = make('span', 'cb-ava cb-ava-sm')
      ava.append(face(req.name, resolveAvatarUrl(req.avatar, 'home'), 'round'))
      const meta = make('span', 'cb-f-meta')
      meta.append(make('span', 'cb-f-name', req.name), make('span', 'cb-f-mood', req.mode === 'history' ? tr('Lecture seule', 'Read only') : req.preview || tr('Demande de message', 'Message request')))
      go.append(ava, meta)
      if (req.unread > 0) go.append(make('span', 'cb-pill cnt', req.unread > 99 ? '99+' : String(req.unread)))
      go.addEventListener('click', () => openDm(req.from))
      row.append(go)
      reqBox.append(row)
    }
    sec.append(reqBox)
  }

  const unreadOf = (p: Person): number => (marksOn() ? p.unread : 0)
  const keptLines = readLastNotes()
  const lastOf = new Map(allEntries.map((p) => [p.id, lastNoteWith(p.id, keptLines)]))
  const serverLastAtById = new Map<string, number>()
  for (const p of allEntries) if (p.lastAt) serverLastAtById.set(p.id, p.lastAt)
  for (const g of allGroups) if (g.lastAt) serverLastAtById.set(g.id, g.lastAt)
  const filtered = q ? everyone.filter((p) => matchesFriend(p, q, fold)) : everyone
  const filteredGroups = allGroups.filter((g) => !q || fold(groupDisplayName(g)).includes(q) || g.people.some((p) => fold(p.name).includes(q)))
  for (const grp of filteredGroups) lastOf.set(grp.id, lastNoteWith(grp.id, keptLines))
  const filteredOfficial = q ? officialAccounts.filter((p) => fold(p.name).includes(q)) : officialAccounts
  const hasUnreadOfficial = filteredOfficial.some((p) => p.unread > 0)
  const shown = roomModalState.cbSortMode === 'recent'
    ? messagesRecentOrder(filtered, (id) => Math.max(lastOf.get(id)?.at ?? 0, serverLastAtById.get(id) ?? 0), lang)
    : messagesOrder(filtered, lang)
  const renderCbGroupRow = (grp: Group): HTMLElement => {
    const row = make('div', `cb-friend cb-group${conv === grp.id ? ' active' : ''}`)
    row.dataset.id = grp.id
    const go = make('button', 'go b b-row cb-friend-go')
    go.type = 'button'
    const ava = make('span', 'cb-ava cb-ava-sm cb-grp-ava')
    ava.append(groupAvatarEl(grp))
    const callCount = home.calls.get(grp.id)?.length ?? 0
    const inIt = voice.call === grp.id
    const sub = inIt
      ? tr('En appel', 'In call')
      : callCount > 0
        ? `${tr('Appel en cours', 'Active call')} · ${callCount}`
        : `${grp.people.length} ${tr('membres', 'members')}`
    const last = lastOf.get(grp.id)
    const meta = make('span', 'cb-f-meta')
    const name = make('span', 'cb-f-name', groupDisplayName(grp))
    const moodEl = make('span', `cb-f-mood${inIt || callCount > 0 ? ' in-voice' : ''}`)
    const callSince = (inIt || callCount > 0) ? dmCallTimerStart(grp.id) : null
    if (callSince !== null) {
      const timerEl = make('span', 'cb-call-timer')
      stampVoiceTimer(timerEl, callSince)
      moodEl.append(document.createTextNode(`${sub} · `), timerEl)
    } else {
      moodEl.textContent = sub
    }
    meta.append(name, moodEl)
    if (last) meta.append(make('span', 'cb-f-last', `${last.from === home.me ? `${t.you} : ` : ''}${last.text}`))
    go.append(ava, meta)
    const pill = groupRowPill(grp.unread, marksOn())
    if (pill) go.append(make('span', 'cb-pill cnt', pill))
    go.addEventListener('click', () => openDm(grp.id))
    row.append(go)
    return row
  }
  const renderCbRow = (person: Person): HTMLElement => {
    const isOfficial = !!person.official
    const pSt = person.online ? personStatus(person) : 'offline'
    const row = make('div', `cb-friend${conv === person.id ? ' active' : ''}${!isOfficial && !person.online ? ' is-off' : ''}${isOfficial ? ' is-official' : ''}`)
    row.dataset.friend = person.id
    const go = make('button', 'go b b-row cb-friend-go')
    go.type = 'button'
    const ava = make('span', `cb-ava cb-ava-sm${isOfficial ? ' official' : ''}`)
    if (!isOfficial) ava.dataset.status = pSt
    ava.append(faceOf(person))
    if (!isOfficial) ava.append(make('i', 'cb-dot'))
    const calling = isOfficial ? 0 : (home.calls.get(person.id)?.length ?? 0)
    const isTyping = home.typing(person.id).length > 0
    const inIt = !isOfficial && voice.call === person.id
    const sub = isTyping ? t.typingShort
      : inIt ? tr('En appel', 'In call')
        : calling ? t.inCall(calling)
        : isOfficial ? friendState(person)
          : person.online && person.where?.room ? t.friendInRoom(person.where.room)
            : statusLabel(pSt)
    const last = lastOf.get(person.id)
    const meta = make('span', 'cb-f-meta')
    const nameEl = make('span', 'cb-f-name', shownName(person))
    if (isOfficial) {
      nameEl.append(' ', officialBadgeEl())
    } else if (person.rooftopTeam) {
      nameEl.append(' ', teamBadgeEl())
    }
    const moodEl = make('span', `cb-f-mood${isTyping ? ' is-typing' : ''}${calling > 0 || (!isOfficial && person.online && person.where?.roomId) ? ' in-voice' : ''}`)
    const callSince = !isTyping && calling > 0 ? dmCallTimerStart(person.id) : null
    if (callSince !== null) {
      const timerEl = make('span', 'cb-call-timer')
      stampVoiceTimer(timerEl, callSince)
      moodEl.append(document.createTextNode(`${sub} · `), timerEl)
    } else {
      moodEl.textContent = sub
    }
    if (!isTyping && moodEl.classList.contains('in-voice')) moodEl.insertAdjacentHTML('afterbegin', icon(calling ? 'phone' : 'volume-2'))
    meta.append(nameEl, moodEl)
    if (last) meta.append(make('span', 'cb-f-last', `${last.from === home.me ? `${t.you} : ` : ''}${last.text}`))
    go.append(ava, meta)
    const unread = unreadOf(person)
    if (unread) go.append(make('span', 'cb-pill cnt', unread > 99 ? '99+' : String(unread)))
    go.addEventListener('click', () => openDm(person.id))
    row.append(go)
    const where = !isOfficial && !inIt && person.online && person.where?.roomId ? person.where : null
    if (where) {
      row.classList.add('has-join')
      const joinBtn = iconTextButton('cb-f-join b b-sm', 'audio-lines', tr('Rejoindre', 'Join'), (e) => { e.stopPropagation(); goToFriend(where) })
      joinBtn.title = t.joinThem(where.room ?? where.server)
      joinBtn.setAttribute('aria-label', joinBtn.title)
      row.append(joinBtn)
    }
    return row
  }
  const appendSupportSection = (target: HTMLElement): void => {
    if (!filteredOfficial.length) return
    target.append(make('div', 'cb-group-hd cb-group-support', 'SUPPORT'))
    for (const person of filteredOfficial) target.append(renderCbRow(person))
  }
  const list = make('div', 'cb-friend-list')
  if (hasUnreadOfficial) appendSupportSection(list)
  if (roomModalState.cbSortMode === 'recent') {
    const merged = recentConversations(shown, filteredGroups, (one) => (marksOn() ? one.unread : 0), (id) => lastOf.get(id)?.at ?? 0)
    for (const item of merged) {
      list.append(item.kind === 'friend' ? renderCbRow(item.person) : renderCbGroupRow(item.group))
    }
  } else {
    const unreadGroups = filteredGroups.filter((g) => marksOn() && g.unread > 0)
    if (unreadGroups.length) {
      list.append(make('div', 'cb-group-hd', `${tr('NON LUS', 'UNREAD')} · ${unreadGroups.length}`))
      for (const grp of unreadGroups) list.append(renderCbGroupRow(grp))
    }
    const otherGroups = filteredGroups.filter((g) => !unreadGroups.includes(g))
    let lastGroup: number | null = null
    let groupsRendered = false
    const appendGroups = (): void => {
      if (groupsRendered || !otherGroups.length) return
      groupsRendered = true
      list.append(make('div', 'cb-group-hd', `${tr('GROUPES', 'GROUPS')} · ${otherGroups.length}`))
      for (const grp of otherGroups) list.append(renderCbGroupRow(grp))
    }
    for (const person of shown) {
      const g = messagesGroup(person)
      if (g === 2) appendGroups()
      if (g !== lastGroup) {
        lastGroup = g
        const cnt = shown.filter((x) => messagesGroup(x) === g).length
        const gTitle = g === 0 ? tr('EN VOCAL', 'IN VOICE') : g === 1 ? tr('EN LIGNE', 'ONLINE') : tr('HORS LIGNE', 'OFFLINE')
        list.append(make('div', `cb-group-hd${g === 0 ? ' live' : ''}`, `${gTitle} · ${cnt}`))
      }
      list.append(renderCbRow(person))
    }
    appendGroups()
  }
  if (!hasUnreadOfficial) appendSupportSection(list)
  if (list.childElementCount) sec.append(list)
  else if (q && (everyone.length || officialAccounts.length || allGroups.length)) sec.append(make('p', 'cb-empty', t.searchFriendsNone))

  const asked = [...home.asked.values()].filter((p) => !q || fold(p.name).includes(q))
  for (const person of asked) {
    const row = make('div', 'cb-asked')
    row.dataset.asked = person.id
    const ava = make('span', 'cb-ava cb-ava-sm')
    ava.dataset.status = 'offline'
    ava.append(faceOf(person))
    const meta = make('span', 'cb-f-meta')
    meta.append(make('span', 'cb-f-name', person.name), make('span', 'cb-f-mood', t.friendAsked))
    const cancel = glyphButton('b b-quiet b-icon b-sm', 'x', t.cancelAsk, () => home.remove(person.id))
    row.append(ava, meta, cancel)
    sec.append(row)
  }
  if (!everyone.length && !allGroups.length && !asks.length && !asked.length && !roomModalState.cbAddFriendOpen) {
    const copy = textButton('b b-soft b-sm cb-copy-my-link', t.myLink, () => copyInvite(copy, t.myLink, `${addresses.site}/i/@${encodeURIComponent(kept.get('rooftop.name'))}`))
    sec.append(make('p', 'cb-fr-hint', t.cbEmptyFriends), copy)
  }
  return sec
}

export function isVoiceAway(inLiveRoom: boolean): boolean {
  if (win.classList.contains('login')) return false
  const liveRoom = voice.channel ? myRoom() : undefined
  const liveCallAway = !!voice.call && (conversation() !== voice.call || inboxState.tab !== 'friends' || settingsControlsState.prefs || notesOpen)
  const liveRoomAway = !!liveRoom && (!inLiveRoom || settingsControlsState.prefs || notesOpen)
  return liveRoomAway || liveCallAway
}

net.onChange(() => {
  syncVoicePresence()
  if (rolesModal.isOpen()) rolesModal.sync()
  serverMembers.sync()
  syncRolesSubmenu()
  if (joiningState.roomModalId) renderRoomModal()
  if (serverSettings.open) {
    const nextSig = computeServerSettingsExtraSig()
    if (nextSig !== spaceMenuState.serverSettingsExtraSig) {
      spaceMenuState.serverSettingsExtraSig = nextSig
      serverSettings.onExtraChanged()
    }
  } else {
    spaceMenuState.serverSettingsExtraSig = ''
  }
})
voice.onChange(() => { setSoundOutput(voice.devices.output); syncVoicePresence() })
const lastSpaceCardSig = new Map<string, string>()
function syncInviteFactsFromSpaces(): void {
  let dirty = false
  const seen = new Set<string>()
  for (const sp of home.spaces) {
    seen.add(sp.slug)
    const sig = `${sp.name}\0${sp.icon ?? ''}\0${sp.access}`
    const prev = lastSpaceCardSig.get(sp.slug)
    if (prev !== undefined && prev !== sig) {
      const base = spaceBase(addresses.front, sp.slug)
      if (base && inviteServerFacts.delete(base)) dirty = true
    }
    lastSpaceCardSig.set(sp.slug, sig)
  }
  for (const slug of [...lastSpaceCardSig.keys()]) {
    if (!seen.has(slug)) lastSpaceCardSig.delete(slug)
  }
  if (dirty) refreshInviteCards()
}

home.onChange(() => { syncRoomPrefsFromHome(); syncVoicePresence(); syncActiveProfileToServer(); syncInviteFactsFromSpaces(); paintStyleButton() })
