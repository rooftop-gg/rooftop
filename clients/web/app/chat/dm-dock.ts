/**
 * Private messages without leaving where one is: a round bubble with the friend's photo at the bottom right, one per
 * conversation written in or opened, in place of the message card. On a computer a bubble opens a small window (two
 * at most); on a phone, a panel that comes up from the bottom, with the faces on top to go from one to the other.
 * Closing a window moves its bubble to the most recent position. The pile of bubbles never grows past the window: it scrolls.
 * Inside, the conversation is the one of Messages, small: a view (talk-view.ts) with its lines and its field.
 */
import { isGroupId, personStatus, type PresenceStatus } from '../../../../shared/home'
import { icon } from '../../icons'
import { glyphButton } from '../../buttons'
import { setEmojiText } from '../../runtime/emoji-sprites'
import { officialBadgeEl, teamBadgeEl } from '../../roles-ui'
import { t } from '../../words'
import { win } from '../../scene'
import { $, make, voice } from '../core'
import { shell } from '../shell'
import { type DmDock, DM_WINDOWS_MAX, dockArrive, dockClose, dockFit, dockOpen, dockRecent, dockReduce, emptyDock } from './dm-dock-state'
import type { TalkView } from './talk-view'
import {
  awayFromPresent, closeBoardOf, closeTagsOf, conversationsState, defaultAvatar, desk, distFromBottom, dmWhere, dropVoiceNote, fillSay, forgetVoiceNote, groupAvatarEl, groupDisplayName, putEditAside, takeEditBack,
  home, myRoom, openDm, paintStyle, paintThread, replyIn, reportTelemetry, resolveAvatarUrl, setReply, setTab, statusDotClass, statusLabel, stopEdit, syncSearch, talkView, talkViews, tr,
  touchView, typingDots, typingSentence, whereKey, wireLines, wireReading, wireSay, wireScroll, wireSwipe, composerOf, paintBar,
} from '../index'

const PREVIEW_MS = 4000
let dock: DmDock = emptyDock
/** The first line of what just arrived, beside its bubble for a few seconds. */
const previews = new Map<string, { text: string; timer: ReturnType<typeof setTimeout> }>()
/** Each open conversation, kept so its scroll and what is being typed survive a repaint. */
interface Bubble { view: TalkView; typing: HTMLElement; leave: () => void }
const views = new Map<string, Bubble>()
/** Off the screen: what waits to be sent, or the line being rewritten, stays on the desk, for when it opens again, here or in Messages. */
function leaveView(id: string): void {
  const bubble = views.get(id)
  if (!bubble) return
  putEditAside(bubble.view)
  bubble.leave()
  views.delete(id)
}

const phone = (): boolean => win.classList.contains('compact')
const WINDOW_W = 340
const PILE_W = 64
/** Two windows on a computer when they fit between the left column and the dock's right edge, else one; a phone, its panel. */
function windowsMax(): number {
  if (phone()) return 1
  const root = document.getElementById('dmdock')
  if (!root || root.hidden) return DM_WINDOWS_MAX
  let left = 0
  for (const one of document.querySelectorAll<HTMLElement>('#spacerail, #contactbook')) {
    if (one.checkVisibility?.() !== false && one.offsetWidth) left = Math.max(left, one.getBoundingClientRect().right)
  }
  const room = root.getBoundingClientRect().right - left - 10 - PILE_W
  return Math.max(1, Math.min(DM_WINDOWS_MAX, Math.floor((room + 14) / (WINDOW_W + 14))))
}

function rootEl(): HTMLElement {
  let root = document.getElementById('dmdock')
  if (!root) {
    root = make('div', 'dmdock')
    root.id = 'dmdock'
    root.setAttribute('aria-live', 'polite')
    $('#toaststack').after(root)
  }
  return root
}

const nameOf = (id: string): string => {
  if (isGroupId(id)) { const grp = home.groups.get(id); return grp ? groupDisplayName(grp) : tr('Groupe', 'Group') }
  return home.friends.get(id)?.name ?? '?'
}
const photoOf = (id: string): string => {
  if (isGroupId(id)) {
    const ic = home.groups.get(id)?.icon?.trim()
    return ic && (/^[a-f0-9]{32}$/.test(ic) || ic.startsWith('preset:'))
      ? (resolveAvatarUrl(ic, 'home', nameOf(id)) ?? defaultAvatar(nameOf(id)))
      : defaultAvatar(nameOf(id))
  }
  const friend = home.friends.get(id)
  if (friend?.official) return 'assets/rooftop-mark.svg'
  return resolveAvatarUrl(friend?.avatar, 'home', nameOf(id)) ?? defaultAvatar(nameOf(id))
}
const unreadOf = (id: string): number => (home.friends.get(id) ?? home.groups.get(id))?.unread ?? 0
/** A group without a photo has the face it has in the list: two of its people, never one alone, who would be that friend. */
const face = (id: string, cls: string): HTMLElement => {
  const one = make('span', cls)
  const group = isGroupId(id) ? home.groups.get(id) : undefined
  const drawn = group && groupAvatarEl(group)
  if (drawn && !drawn.querySelector('.grp-av-img')) {
    one.classList.add('dmd-group')
    one.append(drawn)
    return one
  }
  one.style.backgroundImage = `url("${photoOf(id)}")`
  return one
}
/** What a bubble says of its friend; nothing of the official account, of a group, or of who is away from the app. */
const stateOf = (id: string): PresenceStatus | 'offline' => {
  const friend = isGroupId(id) ? undefined : home.friends.get(id)
  return friend && !friend.official ? personStatus(friend) : 'offline'
}
const badge = (id: string): HTMLElement | null => {
  const n = unreadOf(id)
  return n ? make('i', 'dmd-badge', n > 99 ? '99+' : String(n)) : null
}

// ---- what changes the dock

function set(next: DmDock): void {
  const opened = next.open.filter((id) => !dock.open.includes(id))
  dock = next
  for (const id of [...views.keys()]) if (!dock.open.includes(id)) leaveView(id)
  for (const id of opened) home.peek(id)
  if (opened.length) reportTelemetry('feat_dm_bubble', 'bubble_open')
  paintDmDock()
  // The search asked in a window goes with it: at once, not at the next picture of the whole page.
  syncSearch()
  // On a computer the window is written in at once; a phone's keyboard comes only when the line is touched.
  // Now, not at the next picture: a key pressed right after the click must not reach the conversation behind.
  const view = views.get(opened.at(-1) ?? '')?.view
  if (view) touchView(view)
  if (view && !phone()) (view.state.editing?.field ?? view.say.field).focus({ preventScroll: true })
}

/** Its window on screen, its history loaded on this connection, its last line in view, the app in front: only then is what came read. */
function seenIn(id: string): boolean {
  const view = views.get(id)?.view
  if (!view || !home.talkSynced(id) || document.visibilityState !== 'visible' || !document.hasFocus() || !view.box.isConnected || !view.box.checkVisibility()) return false
  return !awayFromPresent(view) && distFromBottom(view) < 40
}
const readIfSeen = (id: string): void => { if (unreadOf(id) && seenIn(id)) home.read(id) }

/** A private message came while its conversation is not on screen: its bubble, and its first line for a moment. */
export function dmDockArrive(id: string, words: string, quiet = false): void {
  if (dock.open.includes(id)) { readIfSeen(id); paintDmDock(); return }
  const was = previews.get(id)
  if (was) clearTimeout(was.timer)
  if (quiet) previews.delete(id)
  else previews.set(id, { text: words, timer: setTimeout(() => { previews.delete(id); paintDmDock() }, PREVIEW_MS) })
  set(dockArrive(dock, id))
}
/** The conversation is open in Messages now: its bubble and its window have no use any more. */
export function dmDockForget(id: string): void { if (dock.bubbles.includes(id)) set(dockClose(dock, id)) }
export const dmDockOpen = (id: string): void => set(dockOpen(dock, id, windowsMax()))
export const dmDockReduce = (id: string): void => set(dockReduce(dock, id))
/** A window closes back into recent conversations. Only dismissing the avatar removes the shortcut. */
function closeWindow(id: string): void {
  set(dockRecent(dock, id))
}
/** Closed for good: the files put in it are taken back and its line is no longer rewritten, as when one leaves a conversation of Messages. */
export function dmDockClose(id: string): void {
  const key = whereKey(dmWhere(id))
  set(dockClose(dock, id))
  desk.drop(key)
  desk.rewrite(key, null)
}
/** Escape in a small window: the line being rewritten is let be, then the reply, then, with nothing written, it folds. True when it was for one. */
export function escapeDock(view: TalkView): boolean {
  const { friend } = view.where()
  if (view.main || !friend) return false
  if (view.state.editing) stopEdit(view)
  else if (replyIn(view.say)) setReply(view, null)
  else if (!view.say.field.value) dmDockReduce(friend)
  return true
}
/** This conversation has its bubble, open or folded: what is written in it is still being written. */
export const dmDockHolds = (id: string | null): boolean => !!id && dock.bubbles.includes(id)
/** A conversation's window or panel on screen now. */
export const dmDockShows = (id: string): boolean => dock.open.includes(id) && !win.classList.contains('login')

function grow(id: string): void {
  reportTelemetry('feat_dm_bubble', 'bubble_grow')
  set(dockClose(dock, id))
  openDm(id)
}
function toMessages(): void {
  set(dockFit(dock, 0))
  shell.closeHome()
  conversationsState.dmWith = null
  setTab('friends')
}

// ---- one conversation, small

/** Where one writes: the bar of Messages (chat/bar.ts), in the width of a small window. */
function sayOf(view: TalkView, id: string): HTMLElement[] {
  const tray = make('div', 'tray')
  tray.hidden = true
  const replyBar = make('div', 'replybar')
  replyBar.hidden = true
  const form = make('form')
  view.say = composerOf(view, form, tray, replyBar)
  view.say.field.placeholder = tr(`Écrire à ${nameOf(id)}`, `Message ${nameOf(id)}`)
  wireSay(view.say)
  return [tray, replyBar, form]
}

function bubbleViewOf(id: string): Bubble {
  const known = views.get(id)
  if (known) return known
  const box = make('section', 'dmd-win')
  box.dataset.id = id
  box.dataset.drop = t.dropHere
  // Their words on one side, mine on the other, as in Messages.
  box.classList.add('dm-bubbles')
  box.classList.toggle('dm-group', isGroupId(id))
  box.setAttribute('role', 'dialog')
  box.setAttribute('aria-label', nameOf(id))
  const lines = make('div', 'lines')
  lines.setAttribute('role', 'log')
  lines.setAttribute('aria-label', t.chatLog)
  const where = dmWhere(id)
  const view = talkView(box, lines, () => where)
  const typing = make('div', 'typingbar')
  typing.hidden = true
  const [tray, replyBar, form] = sayOf(view, id)
  box.append(lines, tray!, typing, replyBar!, form!)
  talkViews.add(view)
  const leaveScroll = wireScroll(view)
  const leaveLines = wireLines(view)
  wireSwipe(view)
  // Scrolled back down to the last line: what came meanwhile is seen now.
  wireReading(view, () => readIfSeen(id))
  const bubble: Bubble = {
    view, typing,
    leave: () => {
      dropVoiceNote(view.say)
      closeBoardOf(view)
      closeTagsOf(view)
      leaveScroll()
      leaveLines()
      talkViews.delete(view)
    },
  }
  views.set(id, bubble)
  paintStyle()
  takeEditBack(view)
  return bubble
}
function paintBubble(id: string): void {
  const bubble = views.get(id)
  if (!bubble) return
  const { view, typing } = bubble
  // Once on screen: a draft of several lines is as tall as its words.
  if (!view.say.draftFor) fillSay(view.say)
  paintBar(view.say)
  view.lines.dataset.empty = t.dmEmpty(nameOf(id))
  const writing = home.typing(id).map((one) => (isGroupId(id) ? home.groups.get(id)?.people.find((p) => p.id === one)?.name : nameOf(id)) ?? '').filter(Boolean)
  const said = writing.length ? typingSentence(writing) : ''
  if (typing.dataset.shown !== said) {
    typing.dataset.shown = said
    typing.replaceChildren(...said ? [typingDots(), make('span', '', said)] : [])
    typing.hidden = !said
  }
  // Back from a cut, until its lines asked for again come: those on screen stay, and one stays where one was. During it
  // they are all still known, and what one writes is drawn under them.
  if (home.talkSynced(id) || !view.lines.querySelector(':scope > p[data-message]')) paintThread(view)
  readIfSeen(id)
}
export const paintBubbles = (): void => { for (const id of dock.open) paintBubble(id) }

const headButton = (ico: string, label: string, cls: string, press: () => void): HTMLButtonElement => {
  const one = glyphButton(`b b-quiet b-icon b-sm ${cls}`, ico, label, (event) => { event.stopPropagation(); press() })
  return one
}

/** A small window on a computer: the friend, three buttons (to Messages, fold, close), the lines, a line to write. */
function headOf(id: string): HTMLElement {
  const head = make('header', 'dmd-head')
  const friend = isGroupId(id) ? undefined : home.friends.get(id)
  const title = make('span', 'dmd-title')
  title.append(make('b', 'dmd-name', nameOf(id)))
  if (friend?.official) title.append(officialBadgeEl())
  else if (friend?.rooftopTeam) title.append(teamBadgeEl())
  const identity = make('div', 'dmd-identity')
  identity.append(title)
  const status = stateOf(id)
  if (friend && !friend.official) identity.append(make('span', 'dmd-status', status === 'offline' ? tr('Hors ligne', 'Offline') : statusLabel(status)))
  head.append(face(id, 'dmd-face'), identity,
    headButton('maximize-2', tr('Ouvrir dans Messages', 'Open in Messages'), 'dmd-grow', () => grow(id)),
    headButton('minus', tr('Réduire', 'Minimize'), 'dmd-fold', () => dmDockReduce(id)),
    headButton('x', t.close, 'dmd-close', () => closeWindow(id)))
  return head
}

/** Puts these nodes in this box in this order, moving only what is out of place (a moved field loses its focus). */
function place(box: HTMLElement, nodes: readonly HTMLElement[]): void {
  nodes.forEach((node, i) => { if (box.children[i] !== node) box.insertBefore(node, box.children[i] ?? null) })
  while (box.children.length > nodes.length) box.lastElementChild!.remove()
}
/** A part rebuilt only when what it shows changed. */
function swap(box: HTMLElement, cls: string, key: string, build: () => HTMLElement): HTMLElement {
  const was = box.querySelector<HTMLElement>(`:scope > .${cls}`)
  if (was && was.dataset.key === key) return was
  const made = build()
  made.classList.add(cls)
  made.dataset.key = key
  if (was) was.replaceWith(made)
  return made
}

// ---- a phone's panel: the faces on top, the conversation, swiped down to close

function topOf(id: string, sheet: HTMLElement): HTMLElement {
  const top = make('header', 'dmd-top')
  top.append(make('span', 'dmd-grab'))
  const faces = make('div', 'dmd-faces')
  for (const one of [id, ...dock.bubbles.filter(one => one !== id).reverse()]) {
    const pick = make('button', `dmd-pick${one === id ? ' on' : ''}`) as HTMLButtonElement
    pick.type = 'button'
    pick.dataset.id = one
    const ring = face(one, 'dmd-face')
    const n = one === id ? null : badge(one)
    if (n) ring.append(n)
    pick.append(ring, make('span', 'dmd-pick-name', nameOf(one)))
    pick.addEventListener('click', () => dmDockOpen(one))
    faces.append(pick)
  }
  const all = make('button', 'dmd-pick dmd-all') as HTMLButtonElement
  all.type = 'button'
  all.innerHTML = `<span class="dmd-face dmd-all-ico">${icon('message-square')}</span>`
  all.append(make('span', 'dmd-pick-name', tr('Messages', 'Messages')))
  all.addEventListener('click', toMessages)
  const remove = headButton('x', `${tr('Fermer la bulle de', 'Close bubble of')} ${nameOf(id)}`, 'dmd-dismiss', () => dmDockClose(id))
  const reduce = headButton('minus', tr('Réduire', 'Minimize'), 'dmd-reduce', () => closeWindow(id))
  top.append(faces, all, reduce, remove)
  swipeToClose(top, sheet, id)
  return top
}

function voiceStripOf(id: string): HTMLElement {
  const strip = make('button', 'dmd-voice') as HTMLButtonElement
  strip.type = 'button'
  strip.innerHTML = icon('audio-lines')
  const room = myRoom()
  strip.append(make('span', '', tr(`${room?.name ?? ''} · tu parles toujours`, `${room?.name ?? ''} · still talking`)))
  strip.addEventListener('click', () => dmDockReduce(id))
  return strip
}

/** Pulled down past a third of its height, or flicked, the panel folds back into the recent bubbles. */
function swipeToClose(handle: HTMLElement, sheet: HTMLElement, id: string): void {
  let from: { y: number; at: number; pointer: number } | null = null
  handle.addEventListener('pointerdown', (event) => {
    if ((event.target as Element).closest('button')) return
    from = { y: event.clientY, at: Date.now(), pointer: event.pointerId }
    handle.setPointerCapture?.(event.pointerId)
  })
  handle.addEventListener('pointermove', (event) => {
    if (!from || event.pointerId !== from.pointer) return
    sheet.style.transform = `translateY(${Math.max(0, event.clientY - from.y)}px)`
  })
  const end = (event: PointerEvent): void => {
    if (!from || event.pointerId !== from.pointer) return
    const dy = event.clientY - from.y
    const fast = dy > 40 && Date.now() - from.at < 250
    from = null
    sheet.style.transform = ''
    if (dy > sheet.offsetHeight / 3 || fast) closeWindow(id)
  }
  handle.addEventListener('pointerup', end)
  handle.addEventListener('pointercancel', end)
}

// ---- the dock, painted

/** The friend's state on their bubble, as a dot and in words: alone, for the keyboard to stay on a bubble while it changes. */
function paintState(one: HTMLElement, id: string): void {
  const state = stateOf(id)
  const said = state === 'offline' ? nameOf(id) : `${nameOf(id)}, ${statusLabel(state)}`
  if (one.getAttribute('aria-label') === said) return
  one.setAttribute('aria-label', said)
  one.querySelector(':scope > .presence')?.remove()
  if (state === 'offline') return
  const presence = make('span', 'presence')
  presence.append(make('i', statusDotClass(state)))
  one.querySelector(':scope > .dmd-face')!.after(presence)
}
function bubbleOf(id: string): HTMLElement {
  const one = make('button', `dmd-bubble${dock.open.includes(id) ? ' on' : ''}`) as HTMLButtonElement
  one.type = 'button'
  one.dataset.id = id
  one.title = nameOf(id)
  one.setAttribute('aria-expanded', String(dock.open.includes(id)))
  one.append(face(id, 'dmd-face'))
  paintState(one, id)
  const n = badge(id)
  if (n) one.append(n)
  one.addEventListener('click', () => {
    if (dock.open.includes(id) && !phone()) dmDockReduce(id)
    else dmDockOpen(id)
  })
  // Its cross stands on it, not in it: a button holds no other.
  const spot = make('span', 'dmd-spot')
  spot.append(one, glyphButton('b b-quiet dmd-x', 'x', `${tr('Fermer la bulle de', 'Close bubble of')} ${nameOf(id)}`, (event) => { event.stopPropagation(); dmDockClose(id) }))
  return spot
}

/** The newest first line, beside the corner, where the newest bubble is. */
function tipOf(id: string, text: string): HTMLElement {
  const tip = make('button', 'dmd-tip') as HTMLButtonElement
  tip.type = 'button'
  const tipTxt = make('span')
  setEmojiText(tipTxt, text)
  tip.append(make('b', '', nameOf(id)), tipTxt)
  tip.addEventListener('click', () => dmDockOpen(id))
  return tip
}

/** On a phone, the pile stands above what is at the bottom of the screen: the room's line to write, its buttons, the tabs. */
function phoneFloor(): number {
  let top = innerHeight
  for (const one of document.querySelectorAll<HTMLElement>('#win .oneself, #mobiletabs, #say')) {
    if (one.checkVisibility?.() === false || !one.offsetHeight) continue
    top = Math.min(top, one.getBoundingClientRect().top)
  }
  return Math.max(12, Math.round(innerHeight - top + 12))
}

/** On a computer, its windows and its pile stand above the bar one writes in and the buttons of a call, whatever their
 * height; beside them, or without them, at the bottom. */
const ABOVE_BAR = 2
const ABOVE_CONTROLS = 8
const WINDOW_GAP = 12
function barFloor(root: HTMLElement): number {
  const { right } = root.getBoundingClientRect()
  // One window's place is kept when none is open: opening it does not move the pile.
  const windows = Math.max(1, dock.open.length)
  const from = right - PILE_W - WINDOW_GAP - windows * WINDOW_W - (windows - 1) * WINDOW_GAP
  const under = [win.classList.contains('chat-closed') ? null : $('#say'), document.querySelector<HTMLElement>('#win .controls')].map((one, i) => {
    if (!one || one.hidden || !one.checkVisibility()) return 0
    const at = one.getBoundingClientRect()
    return at.width && at.right > from && at.left < right ? Math.round(innerHeight - at.top + (i ? ABOVE_CONTROLS : ABOVE_BAR)) : 0
  })
  return Math.max(...under)
}
const floorOf = (root: HTMLElement): void => { root.style.setProperty('--dmd-floor', `${phone() ? phoneFloor() : barFloor(root)}px`) }

/** What a face is drawn from. A friend's state is not in it: it changes on its own (paintState). */
const looks = (id: string): string => {
  const f = isGroupId(id) ? undefined : home.friends.get(id)
  const group = isGroupId(id) ? home.groups.get(id) : undefined
  const people = group ? `${group.icon ?? ''}${group.people.map((one) => `${one.id}${one.avatar ?? ''}`).join()}` : ''
  return `${id}:${nameOf(id)}:${photoOf(id)}${people}:${unreadOf(id)}:${f?.official ? 'o' : f?.rooftopTeam ? 't' : ''}`
}

export function paintDmDock(): void {
  const root = rootEl()
  if (dock.open.length > windowsMax()) {
    dock = dockFit(dock, windowsMax())
    for (const id of [...views.keys()]) if (!dock.open.includes(id)) leaveView(id)
  }
  const off = win.classList.contains('login') || !home.signedIn
  root.hidden = off || !dock.bubbles.length
  root.classList.toggle('phone', phone())
  if (off && dock.bubbles.length) {
    // Signed out: nothing of this account stays for the next one.
    const left = dock.bubbles
    forgetVoiceNote()
    dock = emptyDock
    for (const p of previews.values()) clearTimeout(p.timer)
    previews.clear()
    for (const id of [...views.keys()]) leaveView(id)
    for (const id of left) desk.clear(whereKey(dmWhere(id)))
  }
  if (root.hidden) { root.replaceChildren(); return }
  const shownId = dock.open.at(-1)
  const sheetOpen = phone() && !!shownId
  root.classList.toggle('sheet-open', sheetOpen)
  if (!sheetOpen) floorOf(root)
  const pileKey = [...dock.bubbles.map(looks), dock.open.join(',')].join('|')
  const parts: HTMLElement[] = []
  if (sheetOpen) {
    const sheet = root.querySelector<HTMLElement>(':scope > .dmd-sheet') ?? make('section', 'dmd-sheet')
    const strip = voice.channel && myRoom() ? swap(sheet, 'dmd-voice', `${shownId}|${myRoom()?.name}`, () => voiceStripOf(shownId)) : null
    const top = swap(sheet, 'dmd-top', `${shownId}|${pileKey}`, () => topOf(shownId, sheet))
    const { box } = bubbleViewOf(shownId).view
    box.querySelector(':scope > .dmd-head')?.remove()
    place(sheet, strip ? [strip, top, box] : [top, box])
    parts.push(sheet)
  } else {
    const wins = root.querySelector<HTMLElement>(':scope > .dmd-wins') ?? make('div', 'dmd-wins')
    const boxes = dock.open.map((id) => {
      const { box } = bubbleViewOf(id).view
      const head = swap(box, 'dmd-head', looks(id) + ':' + stateOf(id), () => headOf(id))
      if (box.firstElementChild !== head) box.prepend(head)
      return box
    })
    place(wins, boxes)
    if (boxes.length) parts.push(wins)
    const said = [...dock.bubbles].reverse().find((id) => previews.has(id) && !dock.open.includes(id))
    if (said) parts.push(swap(root, 'dmd-tip', `${said}|${previews.get(said)!.text}`, () => tipOf(said, previews.get(said)!.text)))
    // The pile: the newest nearest the corner, scrolled there when it is longer than the window.
    const was = root.querySelector<HTMLElement>(':scope > .dmd-pile')
    const pile = was ?? make('div', 'dmd-pile')
    // A line that comes is said by its tip; the pile, drawn again for a face or a count, is not read out each time.
    pile.setAttribute('aria-live', 'off')
    if (pile.dataset.key !== pileKey) {
      const fromEnd = was ? was.scrollHeight - was.scrollTop - was.clientHeight : 0
      const grew = !was || was.childElementCount < dock.bubbles.length || pile.dataset.latest !== dock.bubbles.at(-1)
      pile.dataset.latest = dock.bubbles.at(-1) ?? ''
      pile.dataset.key = pileKey
      pile.replaceChildren(...dock.bubbles.map(bubbleOf))
      pile.scrollTop = Math.max(0, pile.scrollHeight - pile.clientHeight - (grew ? 0 : fromEnd))
    }
    for (const one of pile.querySelectorAll<HTMLElement>('.dmd-bubble')) paintState(one, one.dataset.id!)
    parts.push(pile)
  }
  place(root, parts)
  paintBubbles()
}

// What the home says changes the lines, the names, the counts; a friend gone takes their bubble.
home.onWelcome(() => {
  for (const id of dock.open) {
    const view = views.get(id)?.view
    // Asking for the last lines reads them. Gone up, or looking elsewhere, one asks for those around the line in sight.
    const top = view?.lines.getBoundingClientRect().top ?? 0
    const all = view ? [...view.lines.querySelectorAll<HTMLElement>(':scope > p[data-message]')] : []
    const line = !view || (view.state.atTheEnd && document.visibilityState === 'visible' && document.hasFocus()) ? undefined
      : view.state.atTheEnd ? all.at(-1) : all.find((one) => one.getBoundingClientRect().bottom > top)
    const known = Number(line?.dataset.message)
    if (known) home.around(id, known, false)
    else home.peek(id)
  }
})
home.onChange(() => { if (dock.bubbles.length) paintDmDock() })
home.onGone((id) => {
  if (dock.bubbles.includes(id)) set(dockClose(dock, id))
  desk.clear(whereKey(dmWhere(id)))
})
home.onNote((other, said) => { if (dock.open.includes(other) && said.from !== home.me && !said.heard && seenIn(other)) home.read(other) })
// Back to the app: what came into its open windows meanwhile is seen now, if their last line shows.
addEventListener('focus', () => { for (const id of dock.open) readIfSeen(id) })
document.addEventListener('visibilitychange', () => { for (const id of dock.open) readIfSeen(id) })
addEventListener('resize', () => { if (dock.bubbles.length) paintDmDock() })
// The bar of Messages shown, hidden, taller by a line: what stands above it follows.
new ResizeObserver(() => { const root = rootEl(); if (dock.bubbles.length && !root.hidden && !root.classList.contains('sheet-open')) floorOf(root) }).observe($('#say'))
// Into a room, out of it, signed out: the window's classes say it, and the dock follows.
new MutationObserver(() => { if (dock.bubbles.length) paintDmDock() }).observe(win, { attributes: true, attributeFilter: ['class'] })
