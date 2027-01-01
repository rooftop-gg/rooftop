import { classifyRgbaTone, type RoomImageTone } from './room-icon'
/** A server's hall: what it says at its door, friend search, and what is new in its rooms. */
import { baseKey } from '../../spaces'
import { play as sound } from '../../runtime/sounds'
import type { ServerInfo } from '../../../../shared/protocol'
import { pseudoIn, type Where } from '../../../../shared/home'
import type { SettingsSection } from '../../../../shared/routes'
import { icon } from '../../icons'
import { glyphButton, iconTextButton, plainGlyphButton, textButton } from '../../buttons'
import type { AccountAnswer } from '../../../../shared/account-client'
import { inviteIconUrl, inviteDoorStats } from '../../../../shared/invite-door'
import { loadRecentEmails } from '../../../../shared/recent-emails'
import { clearPendingOtp, savePendingOtp } from '../../../../shared/pending-otp'
import { CODE_LENGTH, nextCode, PSEUDO_MAX } from '../../../../shared/sign-in'
import { webmailHintFor } from '../../../../shared/email-typo'
import { t, lang, locale } from '../../words'
import { win } from '../../scene'
import { $, act, addresses, kept, make, net, norm, rooftop } from '../core'
import '../shell'
import {
  accountState, activeSettingsTab, applySettingsSection, askNotifyLater, awayFromPresent, backToSettings, callIn,
  carried, closeMenu, comeIn, conversation, copyInvite, credentials, distFromBottom,
  enter, face, field, findShared, fold, forApp, friendNamed, friendsState, friendState, frontAuthMethodsInfo, goOn, goToFriend, goToRoom,
  home, hubMarkSrc, inboxState, inviteFunnel, isStandaloneServer, isStreamerMode, leaveLinkAddress, linesBox, maskEmail, me,
  moreButton, myRoom, navigationState, notesOpen, NOTIFY_ASKED, online,
  openDeletion, openDm, openInDesktopApp, openPushPrePrompt, openRoomChat, otpSendError, paint, paintSettings, passwordCredentials, presenceOf, reportTelemetry, resolveAvatarUrl,
  roomFilter, roomFilterField, roomNotifyOf, rooms, rulesAddress, runMeters, searchState,
  serverMark, setNotes, setPrefs, setTab, settingsControlsState, shared, showNoticeToast, signedInNow, standaloneServerMeta, statusOrder,
  switchAccount, syncRoute, textOf, toPlace, tr, typingDots, wantRoutePush,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const hallState = {} as {
  provingDeletion: boolean
  /** The code as typed since the mail of that hour, and the one the server refused: kept when the step is painted again. */
  code: { sentAt: number; typed: string; refused: string }
  friendSearch: string
}

// ---- what a server says at its door, and what is new in its rooms

/** What a server's door says, or that it is gone for good; nothing when it does not answer. */
export const readDoor = (base: string): Promise<(Partial<Omit<ServerInfo, 'app'>> & { app?: string; deleted?: boolean }) | null> =>
  fetch(`${base}/api/info`, { signal: AbortSignal.timeout(6000) }).then((r) => (r.status === 410 ? { deleted: true } : r.json())).catch(() => null)
export const MARKS = 'rooftop.marks'
/** Numbers on friends, rooms lit and tagged, the app's icon: all of it can be turned off. */
export const marksOn = (): boolean => kept.get(MARKS) !== '0'
/**
 * What is new in each room: when someone else last wrote in its text (the place says it from
 * outside, the connection as it happens), against when this computer last had that text on screen.
 */
const writtenIn = new Map<string, number>()
const SEEN = (base: string): string => `rooftop.seen.${base}`
const seenOf = (base: string): Record<string, number> => { try { return JSON.parse(kept.get(SEEN(base)) || '{}') as Record<string, number> } catch { return {} } }
function noteWritten(base: string, room: string, at: number | undefined, told = false): boolean {
  const key = `${base}|${room}`
  if (typeof at !== 'number' || !at || (writtenIn.get(key) ?? 0) >= at) return false
  writtenIn.set(key, at)
  // What the place told of a room this computer never heard of is not news; a message written while it listens is.
  const seen = seenOf(base)
  if (seen[room] === undefined) { seen[room] = told ? at : 0; kept.set(SEEN(base), JSON.stringify(seen)) }
  return true
}
/** When someone else last wrote in each room, as the place says it on arrival: what was written meanwhile lights. */
export async function readWritten(base: string): Promise<void> {
  const pass = await rooftop.account.pass(new URL(base).hostname).catch(() => null)
  if (!pass) return
  const who = await fetch(`${base}/api/who`, { method: 'POST', body: pass, signal: AbortSignal.timeout(6000) })
    .then((r) => (r.ok ? r.json() as Promise<{ rooms?: { id?: string; written?: number }[] }> : null)).catch(() => null)
  if (!who || net.base !== base) return
  if ((who.rooms ?? []).map((one) => !!one.id && noteWritten(base, one.id, one.written, true)).some(Boolean)) paint()
}
export const roomIsNew = (base: string, room: string): boolean => {
  const mode = roomNotifyOf(room)
  if (mode === 'muted') return false
  // On the place we are on, the server says where we stopped reading, the same on every device.
  // For voice rooms, only check the room's own paired text channel (never bleed #general unread onto AFK/other voice rooms).
  const ch = base === net.base ? rooms().find((one) => one.id === room) : undefined
  const paired = ch ? textOf(ch) : undefined
  const textId = ch?.kind === 'text' ? ch.id : (paired?.own ? paired.channel?.id : undefined)
  const mark = textId ? serverMark(textId) : undefined
  if (mark) return mark.unread > 0
  if (ch && ch.kind === 'voice' && !paired?.own) return false
  return (writtenIn.get(`${base}|${room}`) ?? 0) > (seenOf(base)[room] ?? Infinity)
}
function readRoomText(base: string, room: string): void {
  const at = writtenIn.get(`${base}|${room}`) ?? 0
  const seen = seenOf(base)
  if (!at || (seen[room] ?? 0) >= at) return
  seen[room] = at
  kept.set(SEEN(base), JSON.stringify(seen))
  queueMicrotask(paint)
}
/** A room's text on screen, in a window someone looks at: what it holds is read. */
export function readServerText(): void {
  if (document.hidden) return
  // A room's text is read only where it is on screen: not folded, nor behind the friends or the settings, and at the live bottom.
  if (inboxState.tab !== 'community' || settingsControlsState.prefs || conversation() || win.classList.contains('chat-closed')) return
  if (awayFromPresent() || (!searchState.atTheEnd && distFromBottom() >= 24 && linesBox.childElementCount > 0)) return
  if (online() && !navigationState.door && (inboxState.reading || win.classList.contains('extended'))) {
    const room = rooms().find((one) => one.id === searchState.readRoom) ?? myRoom()
    const chId = room ? textOf(room).channel?.id : undefined
    if (room && (!chId || searchState.manualUnreadChannel !== chId)) readRoomText(net.base, room.id)
  }
}
// Written in a room of the place one is on, by someone else: that room is new until its text is on screen.
net.on((message) => {
  if (message.t !== 'message' || message.message.author === net.me) return
  const room = rooms().find((one) => textOf(one).channel?.id === message.message.channel)
  if (room && !message.message.event && noteWritten(net.base, room.id, message.message.at)) paint()
})

let doorShown = ''
/** The code being asked is the proof a deletion wants, not the way in. */
hallState.provingDeletion = false
hallState.code = { sentAt: 0, typed: '', refused: '' }
/** The pseudo as typed: a refusal keeps it in the field. */
let nameTyped = ''
export function openProfilePage(): void {
  closeMenu()
  if (notesOpen) setNotes(false)
  openSettingsAt('profile')
}
export function openSettingsAt(sec: SettingsSection): void {
  wantRoutePush()
  accountState.pendingSettingsSec = sec
  applySettingsSection(sec)
  if (!settingsControlsState.prefs) setPrefs(true)
  else {
    accountState.pendingSettingsSec = null
    paintSettings({ scrollTo: activeSettingsTab(), smooth: false })
    runMeters()
  }
  syncRoute('push')
}
function openMicTest(): void { openSettingsAt('voice') }
export let hallFriendSearch = ''
hallState.friendSearch = ''

/** Non-friend people seen in the place's rooms whose name matches the search query. */
function knownPeopleMatching(rawQuery: string, includeEmpty = false): Array<{ name: string; avatarUrl?: string; room?: string }> {
  const q = fold(rawQuery.trim())
  if (!q && !includeEmpty) return []
  const myName = norm(kept.get('rooftop.name') || me()?.name || '')
  const skip = new Set<string>([
    myName,
    ...[...home.friends.values(), ...home.asked.values(), ...home.asks.values()].map((p) => norm(p.name)),
  ])
  const out: Array<{ name: string; avatarUrl?: string; room?: string }> = []
  const seenNames = new Set<string>()
  const offer = (name: string, avatarUrl?: string, room?: string): void => {
    const k = norm(name)
    if (!k || skip.has(k) || seenNames.has(k) || (q && !fold(name).includes(q))) return
    seenNames.add(k)
    out.push({ name, avatarUrl, room })
  }
  for (const m of net.members.values()) {
    if (m.player) {
      const roomName = m.voice?.channel ? net.channels.find((c) => c.id === m.voice?.channel)?.name : undefined
      offer(m.name, resolveAvatarUrl(m.avatar, 'server'), roomName)
    }
  }
  return out.slice(0, includeEmpty ? 8 : 5)
}

export function friendSearchBar(id: string, value: string, onChange: (next: string) => void, onSubmit?: () => void): HTMLElement {
  const wrap = make('div', 'friendfind')
  const ico = make('i', 'friendfind-ico')
  ico.innerHTML = icon('search')
  const input = make('input', 'friendfind-in') as HTMLInputElement
  input.id = id
  input.type = 'search'
  input.placeholder = t.searchFriends
  input.value = value
  input.spellcheck = false
  input.autocomplete = 'off'
  input.addEventListener('input', () => { friendsState.friendNote = ''; onChange(input.value) })
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && input.value) { event.preventDefault(); friendsState.friendNote = ''; onChange('') }
    else if (event.key === 'Enter' && onSubmit) { event.preventDefault(); onSubmit() }
  })
  wrap.append(ico, input)
  if (value) {
    const clear = plainGlyphButton('b b-quiet b-icon b-sm friendfind-x', 'x', t.close, () => { friendsState.friendNote = ''; onChange(''); setTimeout(() => document.getElementById(id)?.focus(), 0) })
    wrap.append(clear)
  }
  return wrap
}

export function quickAddSuggestionRows(rawQuery: string, onAdded: () => void): HTMLElement | null {
  const trimmed = rawQuery.trim()
  if (!trimmed) return null
  const clean = pseudoIn(trimmed)
  const exactExisting = [...home.friends.values(), ...home.asked.values(), ...home.asks.values()].some((p) => norm(p.name) === norm(clean))
  const seenMatches = knownPeopleMatching(trimmed)
  if (!seenMatches.length && (exactExisting || !clean)) return null
  const box = make('div', 'friendfind-suggest')
  if (seenMatches.length) {
    box.append(make('small', 'friendfind-lbl', t.searchPeopleKnown))
    for (const p of seenMatches) {
      const row = make('div', 'friendfind-row')
      const who = make('span', 'friendfind-who')
      who.append(face(p.name, p.avatarUrl, 'round'), make('b', '', p.name))
      const add = textButton('b b-soft b-sm', t.friendAdd, () => { friendsState.friendNote = ''; friendsState.friendTyped = p.name; home.add(p.name); sound('tick'); onAdded() })
      row.append(who, add)
      box.append(row)
    }
  }
  if (clean && !exactExisting && !seenMatches.some((p) => norm(p.name) === norm(clean))) {
    const addExact = textButton('b b-soft b-sm friendfind-add', t.searchAddNamed(clean), () => { friendsState.friendNote = ''; friendsState.friendTyped = clean; home.add(clean); sound('tick'); onAdded() })
    box.append(addExact)
  }
  return box.childElementCount ? box : null
}

export function hallFriendsSection(): HTMLElement | null {
  if (!accountState.inside) return null
  const allFriends = [...home.friends.values()]
    .filter((f) => !f.official)
    .sort((a, b) => Number(b.online) - Number(a.online) || Number(!!b.where?.room) - Number(!!a.where?.room) || statusOrder(a) - statusOrder(b) || Number(b.unread > 0) - Number(a.unread > 0) || a.name.localeCompare(b.name, lang))
  const onlineCount = allFriends.filter((f) => f.online).length
  const hasAny = allFriends.length > 0
  const sec = make('section', 'hall-friends')
  const head = make('div', 'hall-friends-head')
  const titleText = onlineCount > 0 ? t.hallOnlineFriends(onlineCount) : t.hallSquadTitle
  const openAddFriend = (): void => { friendsState.addOpen = true; setTab('friends'); setTimeout(() => $<HTMLInputElement>('#addfriend')?.focus(), 0) }
  head.append(make('span', '', titleText))
  if (hasAny) {
    const addBtn = textButton('b b-soft b-sm hall-addfriend', t.hallAddFriend, openAddFriend)
    head.append(addBtn)
  }
  sec.append(head)
  if (!hasAny) {
    const empty = make('div', 'hall-squad-empty')
    const top = make('div', 'hall-squad-top')
    const ico = make('i', 'hall-squad-ico')
    ico.innerHTML = icon('user-plus')
    const copy = make('div', 'hall-squad-copy')
    copy.append(make('b', '', t.hallSquadEmptyTitle), make('small', '', t.hallSquadEmptyBody))
    top.append(ico, copy)
    const acts = make('div', 'hall-squad-acts')
    const mine = textButton('b b-soft b-sm', t.myLink, () => copyInvite(mine, t.myLink, `${addresses.site}/i/@${encodeURIComponent(kept.get('rooftop.name'))}`))
    const add = textButton('b b-quiet b-sm hall-addfriend', t.hallAddByName, openAddFriend)
    acts.append(mine, add)
    empty.append(top, acts)
    sec.append(empty)
    return sec
  }
  const q = fold(hallFriendSearch.trim())
  const shownFriends = q ? allFriends.filter((f) => fold(f.displayName || f.name).includes(q) || fold(f.name).includes(q)) : allFriends.slice(0, 12)
  const submitHall = (): void => {
    const total = shownFriends.length
    if (total === 1) { openDm(shownFriends[0]!.id); return }
    if (!total) sec.querySelector<HTMLButtonElement>('.friendfind-suggest button')?.click()
  }
  sec.append(friendSearchBar('hallfriendfind', hallFriendSearch, (next) => { hallFriendSearch = next; paint() }, submitHall))
  if (friendsState.friendNote) sec.append(make('p', 'bad friendfind-err', friendsState.friendNote))
  const strip = make('div', 'friends-strip')
  const makeChipActs = (convId: string, where?: Where): HTMLElement => {
    const acts = make('span', 'fchip-acts')
    if (where?.roomId) {
      const joinBtn = glyphButton('b b-quiet b-icon b-sm fchip-act', 'headphones', t.joinThem(where.room ?? where.server), (event) => { event.stopPropagation(); goToFriend(where) })
      acts.append(joinBtn)
    }
    const callBtn = glyphButton('b b-quiet b-icon b-sm fchip-act', 'phone', t.call, (event) => { event.stopPropagation(); callIn(convId) })
    const msgBtn = glyphButton('b b-quiet b-icon b-sm fchip-act', 'message-square', t.write, (event) => { event.stopPropagation(); openDm(convId) })
    const moreBtn = moreButton()
    moreBtn.classList.add('fchip-act')
    acts.append(callBtn, msgBtn, moreBtn)
    return acts
  }
  for (const person of shownFriends) {
    const chip = make('div', `fchip${person.online ? '' : ' away'}`)
    chip.setAttribute('role', 'button')
    chip.tabIndex = 0
    chip.dataset.hallfriend = person.id
    chip.dataset.friend = person.id
    const presence = presenceOf(person, true)
    const isTyping = home.typing(person.id).length > 0
    const txt = make('span', 'fchip-txt')
    const subText = isTyping
      ? t.typingShort
      : person.where?.room
        ? t.friendInRoom(person.where.room)
        : person.online
          ? (person.unread && marksOn() ? `${friendState(person)} · ${t.unreadShort(person.unread)}` : friendState(person))
          : (person.unread && marksOn() ? t.unreadShort(person.unread) : t.offlineSub)
    const sub = make('small', isTyping ? 'is-typing' : person.where?.room ? 'in' : '', '')
    if (isTyping) sub.append(typingDots(), make('span', '', subText))
    else sub.textContent = subText
    txt.append(make('b', '', person.displayName || person.name), sub)
    chip.append(presence, txt, makeChipActs(person.id, person.where))
    chip.addEventListener('click', () => openDm(person.id))
    chip.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openDm(person.id) } })
    strip.append(chip)
  }
  if (strip.childElementCount) sec.append(strip)
  else if (q) sec.append(make('p', 'friendfind-empty', t.searchFriendsNone))
  const suggest = quickAddSuggestionRows(hallFriendSearch, () => { hallFriendSearch = ''; paint() })
  if (suggest) sec.append(suggest)
  return sec
}
export interface HallRoomEntry {
  id: string
  kind?: 'text' | 'voice'
  name: string
  topic?: string
  /** Where its picture is, when it has one. */
  image?: string
  ephemeral: boolean
  permanent: boolean
  readonly: boolean
  mine: boolean
  peopleCount: number
  hasLiveScreen: boolean
  isMyVoice: boolean
  isNew: boolean
  /** The unread lines that tag you there. */
  tags: number
  peopleNames: string[]
  renderFaces: () => HTMLElement[]
  openMore?: (x: number, y: number, anchor: HTMLElement) => void
}

/** A room's picture where its icon would be: square, rounded, never a link. */
const roomImageToneCache = new Map<string, RoomImageTone>()

function probeRoomImageTone(img: HTMLImageElement, src: string): void {
  const cached = roomImageToneCache.get(src)
  if (cached) {
    if (cached !== 'normal') img.dataset.tone = cached
    return
  }
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 24
    canvas.height = 24
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return
    ctx.drawImage(img, 0, 0, 24, 24)
    const tone = classifyRgbaTone(ctx.getImageData(0, 0, 24, 24).data)
    if (roomImageToneCache.size > 256) roomImageToneCache.clear()
    roomImageToneCache.set(src, tone)
    if (tone !== 'normal') img.dataset.tone = tone
  } catch {
    // Cross-origin image without CORS headers: leave untouched.
  }
}

export function roomPicture(src: string): HTMLElement {
  const img = make('img', 'roomimg') as HTMLImageElement
  img.crossOrigin = 'anonymous'
  img.src = src
  img.alt = ''
  img.loading = 'lazy'
  img.draggable = false
  const cached = roomImageToneCache.get(src)
  if (cached) {
    if (cached !== 'normal') img.dataset.tone = cached
  } else {
    img.addEventListener('load', () => probeRoomImageTone(img, src), { once: true })
  }
  return img
}
function buildHallChanCard(r: HallRoomEntry, base: string, compact: boolean): HTMLElement {
  const card = make('div', `room hall-chan${r.peopleCount > 0 ? ' live' : ''}${r.isMyVoice ? ' mine' : ''}${compact ? ' compact' : ''}`)
  card.setAttribute('role', 'button')
  card.tabIndex = 0
  card.dataset.room = r.id
  card.toggleAttribute('data-here', r.peopleCount > 0)
  card.toggleAttribute('data-new', marksOn() && r.isNew)
  const top = make('div', 'hc-top')
  const glyph = r.image ? roomPicture(r.image) : make('i', `roomico${r.peopleCount > 0 ? ' live' : ''}`)
  if (!r.image) glyph.innerHTML = icon(r.peopleCount > 0 ? 'audio-lines' : 'hash')
  const titleWrap = make('div', 'hc-titles')
  const nameRow = make('div', 'hc-namerow')
  nameRow.append(make('span', 'rname', r.name))
  if (r.readonly) {
    const ro = make('span', 'hc-ro')
    ro.innerHTML = icon('megaphone')
    nameRow.append(ro)
  }
  if (r.hasLiveScreen) nameRow.append(make('span', 'hc-live', 'LIVE'))
  if (marksOn() && r.isNew) nameRow.append(make('i', 'hc-unread'))
  if (marksOn() && r.tags) nameRow.append(make('i', 'dot tagged', r.tags > 99 ? '99+' : String(r.tags)))
  titleWrap.append(nameRow)
  if (r.topic) titleWrap.append(make('p', 'hc-topic', r.topic))

  const acts = make('div', 'hc-acts')
  if (r.kind === 'text') {
    const readBtn = textButton('b b-quiet b-sm hc-read', t.hallReadBtn, (ev) => { ev.stopPropagation(); openRoomChat(base, r.id) })
    acts.append(readBtn)
  } else {
    const voiceBtn = iconTextButton(`b b-sm hc-voice${r.peopleCount > 0 || r.isMyVoice ? ' live' : ' b-soft'}`, 'audio-lines', r.isMyVoice ? t.inVoiceBadge : r.peopleCount > 0 ? `${t.joinRoomBtn} · ${r.peopleCount}` : t.hallVoiceBtn, (ev) => { ev.stopPropagation(); goToRoom(base, r.id) })
    acts.append(voiceBtn)
  }
  if (r.openMore) {
    const more = moreButton()
    more.addEventListener('click', (ev) => {
      ev.stopPropagation()
      const rect = more.getBoundingClientRect()
      r.openMore!(rect.left, rect.bottom + 4, more)
    })
    acts.append(more)
  }
  top.append(glyph, titleWrap, acts)
  card.append(top)

  if (r.peopleCount > 0) {
    const faces = make('div', 'card-faces')
    for (const f of r.renderFaces()) faces.append(f)
    card.append(faces)
  }
  // Clicking a text card opens chat; clicking a voice card joins voice directly.
  card.addEventListener('click', () => {
    if (r.kind === 'text') openRoomChat(base, r.id)
    else goToRoom(base, r.id)
  })
  card.addEventListener('keydown', (event) => {
    if ((event.target as Element | null)?.closest('button')) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (r.kind === 'text') openRoomChat(base, r.id)
      else goToRoom(base, r.id)
    }
  })
  return card
}

export function buildSharedHallSections(all: HallRoomEntry[], base: string, opts: { canCreate: boolean; onCreate: () => void; onRefresh: () => void }): HTMLElement[] {
  const out: HTMLElement[] = []
  const friendNames = new Set([...home.friends.values()].map((f) => norm(f.name)))
  const hasFriend = (names: string[]): boolean => names.some((n) => friendNames.has(norm(n)))

  if (all.length > 6) out.push(roomFilterField(opts.onRefresh))
  const q = all.length > 6 ? roomFilter.trim().toLowerCase() : ''
  const filtered = q ? all.filter((r) => r.name.toLowerCase().includes(q) || (r.topic ?? '').toLowerCase().includes(q)) : all

  // One list of every room one may join, even empty: one's own call first, then one's own rooms, then where
  // people are (friends first), then the rest by name. An empty room that closes by itself is no longer one to join.
  const listed = filtered.filter((r) => !r.ephemeral || r.peopleCount > 0 || r.isMyVoice)
  const ownFirst = (r: HallRoomEntry): number => Number(r.mine)
  listed.sort((a, b) => Number(b.isMyVoice) - Number(a.isMyVoice) || ownFirst(b) - ownFirst(a) || Number(b.peopleCount > 0) - Number(a.peopleCount > 0)
    || Number(hasFriend(b.peopleNames)) - Number(hasFriend(a.peopleNames)) || b.peopleCount - a.peopleCount
    || Number(b.tags > 0) - Number(a.tags > 0) || Number(b.isNew) - Number(a.isNew) || a.name.localeCompare(b.name, lang))
  const anyLiveAnywhere = filtered.some((r) => r.peopleCount > 0)

  // On browsers with 'default' permission, offer a non-blocking banner once the user has signed in.
  if (accountState.inside && rooftop.notifyState() === 'default' && Date.now() > Number(kept.get(NOTIFY_ASKED))) {
    const banner = make('div', 'hall-push-banner')
    banner.append(make('p', '', t.notifyInvite))
    const acts = make('div', 'hall-push-acts')
    acts.append(
      act(t.notifyEnable, true, () => { openPushPrePrompt() }),
      act(t.notifyLater, false, () => { askNotifyLater(); paint() }),
    )
    banner.append(acts)
    out.push(banner)
  }

  // The rooms, in one list: a card with who is in it where people are, a line where it is empty.
  if (listed.length) {
    const sec = make('section', 'hall-sec hall-sec-rooms')
    const head = make('div', 'hall-sec-head')
    head.append(make('h5', '', t.hallRooms), make('small', 'hall-sec-cnt', String(listed.length)), make('span', 'hall-sec-sub', t.hallRoomsHint))
    sec.append(head)
    const list = make('div', 'hall-chan-list')
    for (const r of listed) list.append(buildHallChanCard(r, base, r.peopleCount === 0 && !r.isMyVoice))
    sec.append(list)
    out.push(sec)
  }

  // Nobody talks anywhere: one bar to start a room or try one's microphone.
  if (!anyLiveAnywhere) {
    const bar = make('div', 'hall-quickbar')
    const left = make('div', 'hq-txt')
    left.innerHTML = `${icon('audio-lines')}<div><b></b><small></small></div>`
    left.querySelector('b')!.textContent = t.nobodyLiveTitle
    left.querySelector('small')!.textContent = t.nobodyLiveBody
    const acts = make('div', 'hq-acts')
    if (opts.canCreate) acts.append(act(`+ ${t.openRoom}`, true, opts.onCreate))
    acts.append(act(t.testMic, false, openMicTest))
    bar.append(left, acts)
    out.push(bar)
  }

  return out
}

/** The address given, folded into one line above the step at hand; « Changer » goes back to it. */
function givenAddress(email: string, change?: () => void): HTMLElement {
  const row = make('div', 'door-given')
  row.innerHTML = icon('check')
  row.append(make('span', '', isStreamerMode() ? maskEmail(email) : email))
  if (change) {
    const button = make('button', '', tr('Changer', 'Change'))
    button.type = 'button'
    button.setAttribute('aria-label', t.doorChangeEmail)
    button.addEventListener('click', change)
    row.append(button)
  }
  return row
}

/** All the door is painted from. */
function doorNow(): string {
  const big = win.classList.contains('extended')
  const recentSig = navigationState.door === 'account' ? loadRecentEmails(typeof localStorage !== 'undefined' ? localStorage : null).join(',') : ''
  // The address is left out while it is typed: it alone never builds its own field again.
  const mailing = navigationState.door === 'account' ? '' : accountState.mailing
  const standalone = isStandaloneServer()
  const meta = standaloneServerMeta()
  const auth = frontAuthMethodsInfo()
  const authSig = `${auth.emailCode ? 1 : 0}${auth.emailPassword ? 1 : 0}${auth.passkey ? 1 : 0}${auth.emailCodeReady ? 1 : 0}`
  return `${navigationState.door}|${navigationState.note}|${net.status === 'online'}|${net.base}|${shared}|${standalone ? 1 : 0}|${meta.name}|${meta.icon}|${meta.hasRules ? 1 : 0}|${authSig}|${accountState.loginMode}|${accountState.passwordMode}|${navigationState.asked?.base}|${navigationState.asked?.icon ?? ''}|${navigationState.asked?.online ?? ''}|${navigationState.asked?.voice ?? ''}|${navigationState.asked?.members ?? ''}|${navigationState.asked?.name ?? ''}|${navigationState.asked?.about ?? ''}|${navigationState.asked?.admin ? 1 : 0}|${mailing}|${navigationState.door === 'code' ? accountState.otpSentAt : 0}|${recentSig}|${isStreamerMode() ? 1 : 0}|${navigationState.befriend}|${big}`
}

function effectiveLoginMode(): 'code' | 'password' {
  const auth = frontAuthMethodsInfo()
  if (auth.emailCode && auth.emailPassword) {
    if (accountState.loginMode === 'code' || accountState.loginMode === 'password') return accountState.loginMode
    // First-boot owner claiming #admin= lands directly on password creation (zero SMTP required).
    if (navigationState.asked?.admin) return 'password'
    return auth.emailCodeReady ? 'code' : 'password'
  }
  if (auth.emailPassword && !auth.emailCode) return 'password'
  return 'code'
}

export function paintDoor(): void {
  const box = $('#door')
  // Rebuilt only when it changes: a field being typed in survives whatever the server says meanwhile.
  const shown = doorNow()
  if (shown === doorShown) return
  doorShown = shown
  const typing = document.activeElement?.id
  box.replaceChildren()
  if (!navigationState.door) return
  const heading = (text: string): void => { box.append(make('h4', '', text)) }
  /** Why it was refused, under the field it is about. */
  const noteLine = (field?: Element): void => {
    if (!navigationState.note) return
    const p = make('p', 'bad', navigationState.note)
    p.id = 'door-note'
    p.setAttribute('role', 'alert')
    if (field) field.after(p)
    else box.append(p)
  }
  box.classList.toggle('welcome', navigationState.door === 'none')
  if (!accountState.inside && (navigationState.door === 'account' || navigationState.door === 'code' || navigationState.door === 'name' || navigationState.door === 'linked')) {
    if (isStandaloneServer()) {
      const meta = standaloneServerMeta()
      const srvName = meta.name || navigationState.asked?.name || (typeof location !== 'undefined' ? location.hostname : 'Rooftop')
      const srvIcon = meta.icon || navigationState.asked?.icon || ''
      const hero = make('div', 'door-hero')
      const badge = make('div', 'door-hero-mark')
      const glyph = make('img', 'door-hero-glyph') as HTMLImageElement
      glyph.src = srvIcon && shared ? `${shared}/files/${encodeURIComponent(srvIcon)}` : 'assets/rooftop-logomark.svg'
      glyph.alt = ''
      glyph.draggable = false
      glyph.addEventListener('error', () => { glyph.src = 'assets/rooftop-logomark.svg' }, { once: true })
      badge.append(glyph)
      const wordmark = make('strong', 'door-hero-name', srvName)
      hero.append(badge, wordmark)
      box.append(hero)
    } else {
      const hero = make('div', 'door-hero')
      const badge = make('div', 'door-hero-mark')
      const glyph = make('img', 'door-hero-glyph') as HTMLImageElement
      glyph.src = 'assets/rooftop-logomark.svg'
      glyph.alt = ''
      glyph.draggable = false
      badge.append(glyph)
      const wordmark = make('strong', 'door-hero-name', 'ROOFTOP')
      wordmark.append(make('em', '', '.GG'))
      hero.append(badge, wordmark)
      box.append(hero)
    }
  }
  switch (navigationState.door) {
    case 'account': {
      const auth = frontAuthMethodsInfo()
      const mode = effectiveLoginMode()
      const bothAccountModes = auth.emailCode && auth.emailPassword
      if (mode === 'password') {
        heading(accountState.passwordMode === 'signup' ? t.doorPasswordSignupTitle : t.doorPasswordTitle)
        box.append(make('p', 'tagline', accountState.passwordMode === 'signup' ? t.doorPasswordSignupLine : t.doorPasswordLine))
      } else {
        heading(t.accountTitle)
        box.append(make('p', 'tagline', t.accountLine))
      }
      if (bothAccountModes) {
        const tabs = make('div', 'door-mode-tabs')
        tabs.setAttribute('role', 'tablist')
        const makeModeTab = (id: 'code' | 'password', label: string): HTMLButtonElement => {
          const btn = make('button', `door-mode-tab${mode === id ? ' on' : ''}`, label) as HTMLButtonElement
          btn.type = 'button'
          btn.setAttribute('role', 'tab')
          btn.setAttribute('aria-selected', String(mode === id))
          btn.dataset.mode = id
          btn.addEventListener('click', () => {
            if (mode === id) return
            accountState.loginMode = id
            navigationState.note = ''
            paintDoor()
          })
          return btn
        }
        tabs.append(makeModeTab('code', t.doorModeCode), makeModeTab('password', t.doorModePassword))
        box.append(tabs)
      }
      box.append(mode === 'password' ? passwordCredentials(paintDoor) : credentials(paintDoor))
      noteLine(mode === 'password' ? $('#door .door-pw-wrap') : $('#door .door-email-wrap'))
      // The keyboard stays open on a phone, and the next letter goes where the last one went.
      if (typing === 'door-email') $('#door-email')?.focus()
      // Coming in is agreeing to the rules, which say what may be reported and what is done about it.
      if (rooftop.platform === 'web' && isStandaloneServer()) {
        const openApp = make('button', 'b b-quiet door-open-app', tr('Ouvrir dans l’app Rooftop ↗', 'Open in Rooftop app ↗'))
        openApp.type = 'button'
        openApp.style.cssText = 'margin-top:8px;width:100%;justify-content:center'
        openApp.addEventListener('click', () => { openInDesktopApp(forApp()) })
        box.append(openApp)
      }
      if (!isStandaloneServer() || standaloneServerMeta().hasRules) {
        const rules = make('p', 'rulesline', t.doorRules)
        const link = make('a', '', t.doorRulesLink)
        link.href = rulesAddress()
        link.addEventListener('click', (event) => { event.preventDefault(); void rooftop.open(link.href) })
        rules.append(link, '.')
        box.append(rules)
      }
      break
    }
    case 'code': {
      heading(t.codeTitle)
      box.append(make('p', 'tagline', t.codeLine))
      const { provingDeletion } = hallState
      box.append(givenAddress(accountState.mailing, provingDeletion ? undefined : () => {
        clearPendingOtp(typeof sessionStorage !== 'undefined' ? sessionStorage : null)
        navigationState.note = ''
        if (isStreamerMode()) accountState.mailing = ''
        navigationState.door = 'account'
        paint()
      }))
      if (hallState.code.sentAt !== accountState.otpSentAt) hallState.code = { sentAt: accountState.otpSentAt, typed: '', refused: '' }
      const typed = hallState.code
      const refused = (): boolean => !!typed.refused && typed.typed === typed.refused
      // Single accessible numeric input overlaid cleanly over 6 visual DA digit slots (full iOS/Android autofill + paste support).
      let trying = false
      const form = make('form', 'door-otp-form')
      form.noValidate = true
      const otpWrap = make('div', 'door-otp-wrap')
      const slotsBox = make('div', 'door-otp-slots')
      slotsBox.setAttribute('aria-hidden', 'true')
      const slots: HTMLElement[] = []
      for (let i = 0; i < CODE_LENGTH; i++) {
        const s = make('span', 'door-otp-slot')
        slots.push(s)
        slotsBox.append(s)
      }
      const input = make('input', 'door-otp-input') as HTMLInputElement
      input.id = 'door-otp'
      input.type = 'text'
      input.inputMode = 'numeric'
      input.autocomplete = 'one-time-code'
      input.maxLength = 64
      input.spellcheck = false
      input.value = typed.typed
      input.setAttribute('aria-label', t.codePlaceholder)
      if (navigationState.note) input.setAttribute('aria-describedby', 'door-note')
      const submitBtn = act(t.sendCode, true, () => undefined)
      submitBtn.type = 'submit'
      const paintSlots = (): void => {
        const digits = typed.typed
        const focused = document.activeElement === input
        for (let i = 0; i < CODE_LENGTH; i++) {
          const ch = digits[i] ?? ''
          slots[i]!.textContent = ch
          slots[i]!.classList.toggle('filled', Boolean(ch))
          slots[i]!.classList.toggle('active', focused && i === digits.length)
        }
        otpWrap.classList.toggle('is-invalid', refused())
        input.setAttribute('aria-invalid', String(refused()))
        submitBtn.disabled = trying || digits.length < CODE_LENGTH || refused()
      }
      const submitCode = async (): Promise<void> => {
        const code = typed.typed
        if (code.length < CODE_LENGTH || trying || refused()) return
        trying = true
        paintSlots()
        const now = await rooftop.account.signIn(accountState.mailing, code, locale)
          .catch((): AccountAnswer => ({ error: 'down' }))
        trying = false
        // A code the server knows to be wrong is not sent twice; one it never heard can be.
        if (now.error === 'wrong' || now.error === 'expired' || now.error === 'max_attempts') typed.refused = code
        paintSlots()
        if (hallState.provingDeletion && now.signedIn) { hallState.provingDeletion = false; backToSettings(); openDeletion(now); return }
        signedInNow(now, t.wrongCode)
      }
      form.addEventListener('submit', (event) => {
        event.preventDefault()
        void submitCode()
      })
      input.addEventListener('focus', paintSlots)
      input.addEventListener('blur', paintSlots)
      input.addEventListener('paste', (event) => {
        const pasted = event.clipboardData?.getData('text') ?? ''
        const digits = pasted.replace(/\D/g, '')
        if (!digits) return
        event.preventDefault()
        const before = typed.typed
        typed.typed = nextCode(before, digits, true)
        input.value = typed.typed
        if (typed.typed !== before && navigationState.note) { navigationState.note = ''; doorShown = doorNow(); box.querySelector('#door-note')?.remove() }
        paintSlots()
        if (typed.typed.length === CODE_LENGTH) void submitCode()
      })
      input.addEventListener('input', () => {
        const before = typed.typed
        typed.typed = nextCode(before, input.value, refused())
        if (input.value !== typed.typed) input.value = typed.typed
        // The refusal was about the code before: it leaves, without the field being built again under the finger.
        if (typed.typed !== before && navigationState.note) { navigationState.note = ''; doorShown = doorNow(); box.querySelector('#door-note')?.remove() }
        paintSlots()
        if (typed.typed !== before) void submitCode()
      })
      otpWrap.append(slotsBox, input)
      form.append(otpWrap, submitBtn)
      if (provingDeletion) form.append(act(t.back, false, () => { hallState.provingDeletion = false; backToSettings() }))
      box.append(form)
      noteLine(otpWrap)

      const webmail = !isStreamerMode() ? webmailHintFor(accountState.mailing) : null
      if (webmail) {
        const mailBtn = iconTextButton('door-webmail', 'external-link', t.doorOpenMail(webmail.name), () => { void rooftop.open(webmail.url) })
        box.append(mailBtn)
      }

      const again = make('p', 'door-again')
      const wait = make('span')
      const resend = make('button', 'door-resend', t.doorResendCode)
      resend.type = 'button'
      again.append(wait, ' ', resend)
      let resending = false
      const syncCooldown = (): void => {
        const left = Math.ceil((accountState.otpCooldownUntil - Date.now()) / 1000)
        if (left > 0) wait.replaceChildren(t.doorSpamHint, make('br'), t.doorResendIn(left))
        else wait.textContent = t.doorSpamHint
        resend.hidden = left > 0
        resend.disabled = resending
      }
      syncCooldown()
      const timer = setInterval(() => {
        if (!resend.isConnected) { clearInterval(timer); return }
        syncCooldown()
      }, 500)
      resend.addEventListener('click', () => {
        if (resending || !accountState.mailing || Date.now() < accountState.otpCooldownUntil) return
        resending = true
        syncCooldown()
        void rooftop.account.askCode(accountState.mailing, locale)
          .catch((): AccountAnswer => ({ error: 'down' }))
          .then((sent) => {
            if (sent.error) {
              if (sent.retryAfter && sent.retryAfter > 0) {
                accountState.otpCooldownUntil = Date.now() + sent.retryAfter * 1000
              }
              showNoticeToast(otpSendError(sent.error, sent.retryAfter), 'warn')
              return
            }
            const cd = sent.cooldownSec ?? 30
            accountState.otpSentAt = Date.now()
            accountState.otpCooldownUntil = accountState.otpSentAt + cd * 1000
            if (!provingDeletion) {
              savePendingOtp(
                typeof sessionStorage !== 'undefined' ? sessionStorage : null,
                { email: accountState.mailing, sentAt: accountState.otpSentAt, cooldownUntil: accountState.otpCooldownUntil },
                isStreamerMode(),
              )
            }
            navigationState.note = ''
            showNoticeToast(t.doorResentToast, 'info')
            // The new code takes the place of the one before.
            paint()
          })
          .finally(() => {
            resending = false
            syncCooldown()
          })
      })
      box.append(again)
      paintSlots()
      if (typeof document !== 'undefined') {
        if (typing === 'door-otp') input.focus()
        setTimeout(() => { input.focus(); paintSlots() }, 0)
      }
      break
    }
    case 'name': {
      heading(t.name)
      box.append(make('p', 'tagline', t.pseudoRule))
      const leave = (): void => { nameTyped = ''; navigationState.note = ''; void switchAccount() }
      if (!online() && accountState.account.email) box.append(givenAddress(accountState.account.email, leave))
      const form = field(t.namePlaceholder, (nameTyped || kept.get('rooftop.name')).slice(0, PSEUDO_MAX), async (name) => {
        nameTyped = name
        const saved = await rooftop.account.save({ name })
        if (saved.error) { navigationState.note = saved.error === 'taken' ? t.pseudoTaken : saved.error === 'reserved' ? t.pseudoReserved : saved.error === 'chars' ? t.pseudoRule : t.accountDown; paintDoor(); return }
        const wasNewAccount = !accountState.account.name && !online()
        accountState.account = { ...accountState.account, ...saved }
        kept.set('rooftop.name', name)
        void home.refreshPass()
        nameTyped = ''
        navigationState.note = ''
        if (online()) { net.send({ t: 'rename', name }); navigationState.door = null; paint(); return }
        if (wasNewAccount) {
          navigationState.firstLaunchJustSignedUp = true
          if (inviteFunnel.recordSignup()) reportTelemetry('ux_invite_funnel', 'signup')
        }
        if (net.base && net.status === 'refused') { enter(net.base, carried); return }
        goOn()
      }, t.enterRooftop, online() ? toPlace : accountState.account.email ? undefined : leave)
      const input = form.querySelector('input')!
      input.maxLength = PSEUDO_MAX
      input.addEventListener('input', () => {
        nameTyped = input.value
        // The refusal was about the name before: it leaves, without the field being built again under the finger.
        if (navigationState.note) { navigationState.note = ''; doorShown = doorNow(); box.querySelector('#door-note')?.remove() }
      })
      box.append(form)
      noteLine(input)
      break
    }
    case 'connecting':
      box.append(make('p', navigationState.note ? 'bad' : '', navigationState.note || t.connecting))
      if (navigationState.note) box.append(act(t.retry, true, () => { navigationState.note = ''; enter(net.base || shared, net.base ? carried : {}) }))
      // Stuck on another place: back to the shared one; on the shared one, stop asking.
      box.append(act(t.back, false, () => {
        navigationState.entering += 1
        net.disconnect()
        navigationState.note = ''
        if (shared && net.base !== shared) enter(shared)
        else { navigationState.door = 'none'; paint() }
      }))
      break
    case 'befriend': {
      const pendingIncoming = friendNamed(navigationState.befriend, home.asks)
      heading(pendingIncoming
        ? `${tr('Accepter la demande de', 'Accept request from')} @${pendingIncoming.name} ?`
        : t.addAsk(navigationState.befriend))
      box.append(act(pendingIncoming ? tr('Accepter', 'Accept') : t.friendAdd, true, () => {
        if (pendingIncoming) home.accept(pendingIncoming.id)
        else home.add(navigationState.befriend)
        navigationState.befriend = ''
        leaveLinkAddress()
        toPlace()
        // The request is with the friends, where its answer will come.
        setTab('friends')
      }))
      box.append(act(t.later, false, () => {
        navigationState.befriend = ''
        leaveLinkAddress()
        toPlace()
      }))
      break
    }
    case 'linked': {
      // A browser's tab opened by a link. The app is the first way in; a click on it asks the system to open it.
      if (navigationState.befriend) {
        const avatar = make('div', 'door-invite-ico round')
        avatar.append(face(navigationState.befriend, undefined, 'round'))
        box.append(avatar)
      } else if (navigationState.asked) {
        const isHub = Boolean(!isStandaloneServer() && shared && baseKey(navigationState.asked.base) === baseKey(shared))
        const iconSrc = inviteIconUrl(navigationState.asked.base, navigationState.asked.icon, isHub, hubMarkSrc())
        const badge = make('div', 'door-invite-ico')
        const fallbackName = navigationState.asked.name || '?'
        if (iconSrc) {
          const img = make('img', 'door-invite-img')
          img.src = iconSrc
          img.alt = ''
          img.width = 76
          img.height = 76
          img.decoding = 'async'
          img.draggable = false
          img.addEventListener('error', () => { badge.replaceChildren(face(fallbackName, undefined, '')) }, { once: true })
          badge.append(img)
        } else {
          badge.append(face(fallbackName, undefined, ''))
        }
        box.append(badge)
      }
      heading(navigationState.befriend ? t.addAsk(navigationState.befriend) : t.joinAsk(navigationState.asked?.name ?? ''))
      if (!navigationState.befriend && navigationState.asked) {
        const stats = inviteDoorStats(navigationState.asked, t)
        if (stats.length) {
          const row = make('div', 'door-invite-stats')
          for (const item of stats) {
            const pill = make('span', 'door-invite-stat')
            const dotClass = item.kind === 'online'
              ? 'door-invite-dot online'
              : item.kind === 'voice'
                ? 'door-invite-dot voice'
                : 'door-invite-dot muted'
            pill.append(make('i', dotClass), make('span', '', item.label))
            row.append(pill)
          }
          box.append(row)
        }
      }
      if (navigationState.asked?.about) box.append(make('p', '', navigationState.asked.about))
      const inApp = forApp()
      box.append(act(t.openInApp, true, () => { openInDesktopApp(inApp) }))
      box.append(act(t.continueWeb, false, () => { navigationState.answered = true; navigationState.door = 'connecting'; paint(); void comeIn() }))
      const download = make('a', 'quiet', t.getTheApp)
      download.href = `${addresses.site}/download?lang=${lang}`
      box.append(download)
      break
    }
    case 'password':
      heading(t.password); noteLine()
      box.append(field(t.passwordPlaceholder, '', (password) => enter(net.base, { password, ...carried }), t.enter, () => { navigationState.note = ''; navigationState.door = 'none'; paint() }, true))
      break
    case 'none':
      // Where the place everyone shares is, not known yet: the front desk is asked again.
      heading(t.hello(kept.get('rooftop.name')))
      if (navigationState.note || !shared) box.append(make('p', 'bad', navigationState.note || t.cantReach))
      if (shared) box.append(act(navigationState.note ? t.retry : t.enter, true, () => { navigationState.note = ''; enter(shared) }))
      else void findShared()
      break
  }
}
