/**
 * The pinned messages of a text room or of a conversation, in a panel under the pin of its header: the latest pinned first, each with its author, its time, its words and its pictures, « Aller » to its line in
 * the text (older pages asked if it is not held) and, for who may, « Désépingler ».
 */
import { type Message, isImageType, replySnippet } from '../../../../shared/protocol'
import type { Note } from '../../../../shared/home'
import { icon } from '../../icons'
import { glyphButton, textButton } from '../../buttons'
import { lang, t } from '../../words'
import { make, net } from '../core'
import {
  applyJapaneseLangIfKana, channelCaps, composerFor, conversation, dayName, decryptChannelMessageForUi, e2eeUiRev, face, home, jumpToNote, myRoom, noteAsMessage, openMessage,
  personOf, resolveAttachmentUrl, roomLinePicture, rooms, searchState, stamp, tr,
} from '../index'

type PinsScope = { kind: 'room'; room: string } | { kind: 'dm'; with: string }

const pop = make('div', 'pinspop')
pop.hidden = true
pop.setAttribute('role', 'dialog')
pop.setAttribute('aria-modal', 'false')
pop.dataset.feature = 'chat.pins_panel'
document.body.append(pop)

let scope: PinsScope | null = null
let anchor: HTMLElement | null = null
/** What the server said is pinned, as it is read here; null while it is asked. An encrypted one is read again as its keys come. */
let pinned: Message[] | null = null
let readPins: (() => Message[]) | null = null
/** A room's pins as the server gave them, encrypted ones too. */
let roomPins: Message[] = []
let paintedRev = 0
/** The conversation's pins as last read here: another list once one is pinned, taken off, edited or deleted. */
let dmSeen: readonly Note[] | null = null
let paintedMay = false
/** The room's pins when they were asked: when they change, they are asked again. */
let askedSig = ''

const sameScope = (a: PinsScope | null, b: PinsScope): boolean =>
  !!a && a.kind === b.kind && (a.kind === 'room' ? a.room === (b as { room: string }).room : a.with === (b as { with: string }).with)


/** The panel under its button, or closed when it was already open for the same place (unless `keep`). */
export function togglePins(from: HTMLElement | null, asked: PinsScope, keep = false): void {
  if (!pop.hidden && sameScope(scope, asked)) { if (!keep) closePins(); return }
  if (!pop.hidden) closePins()
  scope = asked
  anchor = from
  pinned = null
  readPins = null
  roomPins = []
  dmSeen = null
  ask(true)
  pop.hidden = false
  if (anchor instanceof HTMLButtonElement) anchor.setAttribute('aria-expanded', 'true')
  paintPins()
}

export function closePins(): void {
  if (pop.hidden) return
  pop.hidden = true
  if (anchor instanceof HTMLButtonElement) anchor.setAttribute('aria-expanded', 'false')
  scope = null
  anchor = null
  pinned = null
  readPins = null
  roomPins = []
  dmSeen = null
}

/** Its pins asked; `shown` when the reader opened it (counted once), not when they are asked again as they change. */
function ask(shown = false): void {
  if (!scope) return
  if (scope.kind === 'room') {
    const room = rooms().find((one) => one.id === (scope as { room: string }).room)
    askedSig = (room?.pins ?? []).join(',')
    net.send(shown ? { t: 'pins', channel: scope.room, shown: true } : { t: 'pins', channel: scope.room })
  } else {
    home.dmPins(scope.with, shown)
  }
}

/** Under its button, its right edge on the button's, whole in the window; without one on screen, at the top right of the window. */
function place(): void {
  const box = anchor?.isConnected && anchor.offsetParent ? anchor.getBoundingClientRect() : null
  pop.style.top = `${Math.max(8, Math.min(Math.round(box ? box.bottom + 6 : 64), window.innerHeight - pop.offsetHeight - 8))}px`
  pop.style.right = `${Math.max(8, Math.round(box ? window.innerWidth - box.right : 8))}px`
}

/** Kept in step with what is on screen: closed when its place is no longer shown, asked again when its pins change. */
export function syncPins(): void {
  if (pop.hidden || !scope) return
  const keysMoved = paintedRev !== e2eeUiRev() && !!pinned?.some((one) => one.e2ee)
  if (scope.kind === 'dm') {
    // In Messages or in its small window: neither shows it any more, it closes.
    if (!composerFor(`dm:${scope.with}`)) closePins()
    else if (pinned && (keysMoved || dmSeen !== home.pinnedNotes(scope.with))) readDmPins(scope.with)
    return
  }
  const room = rooms().find((one) => one.id === (scope as { room: string }).room)
  const shown = rooms().find((one) => one.id === searchState.readRoom) ?? myRoom()
  if (!room || conversation() || shown?.id !== room.id) { closePins(); return }
  const sig = (room.pins ?? []).join(',')
  if (sig !== askedSig) ask()
  if (anchor && !anchor.isConnected) { closePins(); return }
  if (readPins && keysMoved) { pinned = readPins(); paintPins() } else if (paintedMay !== mayUnpin()) paintPins()
}

function authorPicture(message: Message): string | undefined {
  if (scope?.kind === 'dm') return personOf(message.author).picture
  return roomLinePicture(message.author)
}

/** Whether the reader may take pins off here, as the server says it now. */
function mayUnpin(): boolean {
  if (scope?.kind !== 'room') return true
  const { room } = scope
  const held = rooms().find((one) => one.id === room)
  return !!held && channelCaps(held).pinMessages
}

function readDmPins(target: string): void {
  dmSeen = home.pinnedNotes(target)
  pinned = dmSeen.map(noteAsMessage(target))
  paintPins()
}

/** Asked of the server: the row goes once it said yes, never before. */
function unpin(id: number): void {
  if (!scope) return
  if (scope.kind === 'room') net.send({ t: 'roomcfg', channel: scope.room, unpin: id })
  else home.pinDm(scope.with, id, false)
}

function jump(id: number): void {
  const at = scope
  closePins()
  if (!at) return
  if (at.kind === 'room') openMessage(at.room, id)
  else jumpToNote(at.with, id)
}

function paintPins(): void {
  if (pop.hidden || !scope) return
  paintedRev = e2eeUiRev()
  paintedMay = mayUnpin()
  const head = make('div', 'pinspop-head')
  const title = make('b', 'pinspop-title')
  title.innerHTML = icon('pin')
  title.append(tr('Messages épinglés', 'Pinned messages'))
  const x = glyphButton('b b-quiet b-icon b-sm pinspop-x', 'x', t.close, (event) => { event.stopPropagation(); closePins() })
  head.append(title, x)
  pop.setAttribute('aria-label', tr('Messages épinglés', 'Pinned messages'))
  const list = make('div', 'pinspop-list')
  list.setAttribute('role', 'list')
  if (!pinned) {
    list.append(make('p', 'pinspop-empty', tr('Chargement…', 'Loading…')))
  } else if (!pinned.length) {
    const empty = make('div', 'pinspop-empty')
    const ico = make('span', 'pinspop-empty-ico')
    ico.innerHTML = icon('pin')
    empty.append(
      ico,
      make('b', '', scope.kind === 'room'
        ? tr('Aucun message épinglé dans ce salon pour l’instant.', 'This channel has no pinned messages yet.')
        : tr('Aucun message épinglé dans cette conversation pour l’instant.', 'This conversation has no pinned messages yet.')),
      make('span', '', tr('Épingle un message depuis ses actions : il sera gardé ici.', 'Pin a message from its actions and it will be kept here.')),
    )
    list.append(empty)
  } else {
    const fileAt = scope.kind === 'dm' ? home.file : net.file
    for (const message of pinned) {
      const row = make('div', 'pinsrow')
      row.setAttribute('role', 'listitem')
      row.append(face(message.name, authorPicture(message), 'round'))
      const body = make('div', 'pinsrow-body')
      const meta = make('div', 'pinsrow-head')
      meta.append(make('b', '', message.persona?.name || message.name || '?'), make('time', '', `${dayName(message.at)} ${stamp(message.at)}`))
      body.append(meta)
      if (message.text.trim()) {
        const pinText = make('p', 'pinsrow-text', message.text)
        applyJapaneseLangIfKana(pinText, message.text)
        body.append(pinText)
      }
      const pictures = (message.files ?? []).filter((one) => isImageType(one.type) && !one.spoiler)
      const others = (message.files ?? []).filter((one) => !pictures.includes(one))
      if (pictures.length) {
        const pics = make('div', 'pinsrow-pics')
        for (const one of pictures.slice(0, 3)) {
          const img = make('img', '') as HTMLImageElement
          img.src = resolveAttachmentUrl(one.id, fileAt)
          img.alt = one.alt ?? ''
          img.loading = 'lazy'
          img.draggable = false
          pics.append(img)
        }
        body.append(pics)
      }
      if (others.length || (!message.text.trim() && !pictures.length)) {
        body.append(make('p', 'pinsrow-file', others.length ? `📎 ${others.map((one) => one.name || replySnippet('', [one])).join(', ')}` : t.roomPinnedLabel))
      }
      const acts = make('div', 'pinsrow-acts')
      const go = textButton('b b-soft b-sm pinsrow-go', tr('Aller', 'Jump'), (event) => { event.stopPropagation(); jump(message.id) })
      go.title = t.replyJump
      acts.append(go)
      if (paintedMay) {
        const off = glyphButton('b b-quiet b-icon b-sm pinsrow-off', 'x', t.roomUnpinMsg, (event) => { event.stopPropagation(); unpin(message.id) })
        acts.append(off)
      }
      row.append(body, acts)
      list.append(row)
    }
  }
  const scrolled = pop.querySelector('.pinspop-list')?.scrollTop ?? 0
  pop.replaceChildren(head, list)
  list.scrollTop = scrolled
  pop.dataset.lang = lang
  place()
}

net.on((message) => {
  if (scope?.kind !== 'room') return
  // Edited or deleted while the panel is open: its row follows.
  if ((message.t === 'edited' || message.t === 'unsaid') && message.channel === scope.room) {
    const id = message.t === 'edited' ? message.message.id : message.message
    if (!roomPins.some((one) => one.id === id)) return
    roomPins = message.t === 'edited' ? roomPins.map((one) => (one.id === id ? message.message : one)) : roomPins.filter((one) => one.id !== id)
  } else if (message.t === 'pins' && message.channel === scope.room) roomPins = message.messages
  else return
  const got = roomPins
  readPins = () => got.map(decryptChannelMessageForUi)
  pinned = readPins()
  paintPins()
})
home.onDmPins(({ with: target }) => { if (scope?.kind === 'dm' && scope.with === target) readDmPins(target) })
document.addEventListener('pointerdown', (event) => {
  if (pop.hidden) return
  const target = event.target as Node
  if (pop.contains(target) || anchor?.contains(target)) return
  closePins()
}, true)
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !pop.hidden) { event.stopPropagation(); closePins() }
}, true)
addEventListener('resize', () => { if (!pop.hidden) place() })
