/**
 * Private messages without leaving where one is: a round bubble with the friend's photo at the bottom right, one per
 * conversation written in or opened, in place of the message card. On a computer a bubble opens a small window (two
 * at most); on a phone, a panel that comes up from the bottom, with the faces on top to go from one to the other.
 * Closing a window takes its bubble away. The pile of bubbles never grows past the window: it scrolls.
 */
import { gifIn } from '../../../../shared/protocol'
import { isGroupId, type Note } from '../../../../shared/home'
import { icon } from '../../icons'
import { glyphButton, plainGlyphButton } from '../../buttons'
import { setEmojiText } from '../../runtime/emoji-sprites'
import { officialBadgeEl, teamBadgeEl } from '../../roles-ui'
import { t } from '../../words'
import { win } from '../../scene'
import { $, make, voice } from '../core'
import { shell } from '../shell'
import { type DmDock, DM_WINDOWS_MAX, dockArrive, dockClose, dockFit, dockOpen, dockReduce, emptyDock } from './dm-dock-state'
import { themeChatSurfaces } from '../../chatstyle-ui'
import { effectiveStyleView } from '../../../../shared/profiles'
import {
  appendFiles, closeBoardIfTargeting, conversationsState, defaultAvatar, dmWizzBlockedReason, dmWizzResting, e2eeUiRev, filesWaiting,
  gifImage, groupDisplayName, home, inviteScope, isLightTheme, localFileUrl, myName, myPhoto, myRoom, noteAsMessage, openBoard, openDm, pendingLine, pressAttachment, pressPending,
  readerStyleView, renderMessageBody, reportTelemetry, resolveAttachmentUrl, resolveAvatarUrl, sendDmTextWithE2ee, setTab, showNoticeToast,
  soundEmoji, stamp, tr, triggerDmWizzFor, wordsWaiting,
} from '../index'

const PREVIEW_MS = 4000
const GROUP_GAP_MS = 7 * 60 * 1000
let dock: DmDock = emptyDock
/** The first line of what just arrived, beside its bubble for a few seconds. */
const previews = new Map<string, { text: string; timer: ReturnType<typeof setTimeout> }>()
/** Each open conversation's view, kept so its draft and its scroll survive a repaint. */
const views = new Map<string, {
  box: HTMLElement
  lines: HTMLElement
  input: HTMLTextAreaElement
  wizzBtn: HTMLButtonElement
  shown: string
}>()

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
  return Math.max(1, Math.min(DM_WINDOWS_MAX, Math.floor((room + 12) / (WINDOW_W + 12))))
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
const face = (id: string, cls: string): HTMLElement => {
  const one = make('span', cls)
  one.style.backgroundImage = `url("${photoOf(id)}")`
  return one
}
const badge = (id: string): HTMLElement | null => {
  const n = unreadOf(id)
  return n ? make('i', 'dmd-badge', n > 99 ? '99+' : String(n)) : null
}

// ---- what changes the dock

function set(next: DmDock): void {
  const opened = next.open.filter((id) => !dock.open.includes(id))
  dock = next
  for (const id of [...views.keys()]) {
    if (!dock.open.includes(id)) {
      views.delete(id)
      closeBoardIfTargeting(id)
    }
  }
  for (const id of opened) home.peek(id)
  if (opened.length) reportTelemetry('feat_dm_bubble', 'bubble_open')
  paintDmDock()
  // On a computer the window is written in at once; a phone's keyboard comes only when the line is touched.
  const newest = opened.at(-1)
  if (newest && !phone()) requestAnimationFrame(() => views.get(newest)?.input.focus({ preventScroll: true }))
}

/** Its window on screen, its history loaded on this connection, its last line in view, the app in front: only then is what came read. */
function seenIn(id: string): boolean {
  const view = views.get(id)
  if (!view || !home.talkSynced(id) || document.visibilityState !== 'visible' || !document.hasFocus() || !view.box.isConnected || !view.box.checkVisibility()) return false
  return view.lines.scrollHeight - view.lines.scrollTop - view.lines.clientHeight < 40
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
export const dmDockClose = (id: string): void => set(dockClose(dock, id))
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

// ---- one conversation, as the window shows it

function noteWords(note: Note): (string | HTMLElement)[] {
  if (note.sound) return [`${soundEmoji(note.sound)} ${t.notifySound}`]
  if (note.wizz) return [note.from === home.me ? t.wizzYou : t.wizzed]
  const gif = gifIn(note.text)
  if (gif) return [gifImage(gif)]
  if (note.text) {
    const body = make('span', 'msgtext')
    const isLight = isLightTheme()
    renderMessageBody(body, note.text, {
      scope: inviteScope(),
      names: [],
      style: { persona: note.persona, view: effectiveStyleView(readerStyleView(), 'full'), isLight, surfaces: themeChatSurfaces(isLight) },
    })
    return [body]
  }
  return []
}

function authorOf(convId: string, note: Note): { name: string; photo: string; official: boolean } {
  const mine = note.from === home.me
  if (mine) {
    const name = note.persona?.name ?? home.displayName ?? (myName() || t.you)
    const photo = note.persona?.avatar
      ? (resolveAvatarUrl(note.persona.avatar, 'home', name) ?? myPhoto() ?? defaultAvatar(name))
      : (myPhoto() || defaultAvatar(name))
    return { name, photo, official: false }
  }
  if (isGroupId(convId)) {
    const person = home.groups.get(convId)?.people.find((one) => one.id === note.from)
    const friend = home.friends.get(note.from)
    const name = note.persona?.name ?? person?.name ?? friend?.name ?? '?'
    const photo = friend?.official
      ? 'assets/rooftop-mark.svg'
      : (resolveAvatarUrl(note.persona?.avatar ?? person?.avatar ?? friend?.avatar, 'home', name) ?? defaultAvatar(name))
    return { name, photo, official: Boolean(friend?.official) }
  }
  const friend = home.friends.get(convId)
  const name = note.persona?.name ?? friend?.name ?? '?'
  const photo = friend?.official
    ? 'assets/rooftop-mark.svg'
    : (resolveAvatarUrl(note.persona?.avatar ?? friend?.avatar, 'home', name) ?? defaultAvatar(name))
  return { name, photo, official: Boolean(friend?.official) }
}

/** On its last line, unless people went up to read. */
const toEnd = (lines: HTMLElement): void => { if (!lines.dataset.up) lines.scrollTop = lines.scrollHeight }
function paintNotes(id: string, lines: HTMLElement): void {
  const notes = home.talk(id).notes.filter((one) => !one.call && !one.system).slice(-60)
  const pending = filesWaiting(id, '', home.pending(id))
  // A player stays the same from one drawing to the next: it would stop, or start over.
  const media = new Map([...lines.querySelectorAll<HTMLElement>('.mediacard[data-media-key]')].map((card) => [card.dataset.mediaKey!, card]))
  const playing = [...lines.querySelectorAll<HTMLMediaElement>('.mediacard :is(video, audio)')].filter((one) => !one.paused)
  const fileAt = (file: string): string => localFileUrl(file) ?? resolveAttachmentUrl(file, home.file, home.front || undefined)
  const rows: HTMLElement[] = []
  let prevFrom = ''
  let prevAt = 0
  let prevSpecial = true
  for (const rawNote of notes) {
    const decMsg = rawNote.e2ee ? noteAsMessage(id)(rawNote) : null
    const note: Note = decMsg ? { ...rawNote, text: decMsg.text, ...(decMsg.files ? { files: decMsg.files } : {}) } : rawNote
    const mine = note.from === home.me
    const words = noteWords(note)
    if (!words.length && !note.files?.length) continue
    const hhmm = note.at > 0 ? stamp(note.at) : ''
    if (note.wizz || note.sound) {
      const ev = make('div', `dmd-event ${note.wizz ? 'wizz' : 'sound'}`)
      const label = note.wizz
        ? (mine ? t.wizzYou : `${authorOf(id, note).name} ${t.wizzed}`)
        : `${soundEmoji(note.sound!)} ${authorOf(id, note).name} ${t.notifySound}`
      const text = make('span', 'dmd-event-txt')
      setEmojiText(text, note.wizz ? `⚡ ${label}` : label)
      ev.append(text)
      if (hhmm) ev.append(make('time', 'dmd-event-time', hhmm))
      rows.push(ev)
      prevSpecial = true
      continue
    }
    const follows = !prevSpecial && prevFrom === note.from && note.at > 0 && prevAt > 0 && (note.at - prevAt) < GROUP_GAP_MS
    const author = authorOf(id, note)
    const msg = make('div', `dmd-msg ${mine ? 'mine' : 'theirs'}${follows ? ' follows' : ''}`)
    const av = make('span', `dmd-av${follows ? ' spacer' : ''}${author.official ? ' official' : ''}`)
    if (!follows) av.style.backgroundImage = `url("${author.photo}")`
    const col = make('div', 'dmd-col')
    if (!follows) {
      const meta = make('div', 'dmd-meta')
      meta.append(make('span', 'dmd-who', author.name))
      if (hhmm) meta.append(make('time', 'dmd-time', hhmm))
      col.append(meta)
    }
    const bubble = make('div', `dmd-line ${mine ? 'mine' : 'theirs'}${follows ? ' follows' : ''}`)
    bubble.append(...words)
    if (words.length) col.append(bubble)
    if (note.files?.length) {
      const out = make('div', 'dmd-out')
      const line = make('p')
      appendFiles(line, note, fileAt, media)
      out.append(line)
      col.append(out)
    }
    if (mine) msg.append(col, av)
    else msg.append(av, col)
    rows.push(msg)
    prevFrom = note.from
    prevAt = note.at
    prevSpecial = false
  }
  for (const one of pending) {
    const msg = make('div', 'dmd-msg mine follows')
    const col = make('div', 'dmd-col')
    if (one.text) {
      const row = make('div', 'dmd-line mine pending')
      setEmojiText(row, one.text)
      col.append(row)
    }
    // Its files and its state, as the conversation draws them.
    const out = make('div', 'dmd-out')
    const line = make('p')
    if (one.out) appendFiles(line, { id: 0, files: one.out }, fileAt)
    out.append(pendingLine(line, one))
    col.append(out)
    msg.append(col, make('span', 'dmd-av spacer'))
    rows.push(msg)
  }
  lines.replaceChildren(...rows)
  for (const one of playing) if (one.isConnected && one.paused) void one.play().catch(() => undefined)
  toEnd(lines)
}

function syncDockWizzButton(id: string, btn: HTMLButtonElement): void {
  const official = !isGroupId(id) && Boolean(home.friends.get(id)?.official)
  if (official) {
    btn.hidden = true
    btn.disabled = true
    return
  }
  const resting = dmWizzResting(id)
  const blocked = isGroupId(id) ? null : dmWizzBlockedReason(id)
  const tip = blocked === 'offline' ? t.wizzOffline : blocked === 'busy' ? t.wizzBusy : t.wizzSend
  btn.hidden = false
  btn.disabled = resting || !!blocked
  btn.title = tip
  btn.setAttribute('aria-label', tip)
}

function viewOf(id: string): {
  box: HTMLElement
  lines: HTMLElement
  input: HTMLTextAreaElement
  wizzBtn: HTMLButtonElement
  shown: string
} {
  const known = views.get(id)
  if (known) return known
  const box = make('section', 'dmd-win')
  box.dataset.id = id
  box.setAttribute('role', 'dialog')
  box.setAttribute('aria-label', nameOf(id))
  const lines = make('div', 'dmd-lines')
  // Scrolled back down to the last line: what came meanwhile is seen now.
  let was = 0
  lines.addEventListener('scroll', () => {
    // Only people go up: a picture that arrives makes the end further without a move.
    if (lines.scrollHeight - lines.scrollTop - lines.clientHeight < 40) delete lines.dataset.up
    else if (lines.scrollTop < was) lines.dataset.up = '1'
    was = lines.scrollTop
    readIfSeen(id)
  }, { passive: true })
  for (const grown of ['load', 'loadedmetadata']) lines.addEventListener(grown, () => toEnd(lines), true)
  lines.addEventListener('click', (event) => { const target = event.target as Element; if (!pressAttachment(target, event)) pressPending(target) })
  const input = make('textarea', 'dmd-say') as HTMLTextAreaElement
  input.rows = 1
  input.maxLength = 4000
  input.placeholder = tr(`Écrire à ${nameOf(id)}`, `Message ${nameOf(id)}`)
  const autosize = (): void => {
    input.style.height = 'auto'
    input.style.height = `${Math.min(96, Math.max(36, input.scrollHeight))}px`
  }
  input.addEventListener('input', () => { autosize(); if (input.value.trim()) home.writing(id) })
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); dmDockReduce(id); return }
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
    event.preventDefault()
    const text = input.value.trim()
    if (!text) return
    input.value = ''
    autosize()
    const ac = new AbortController()
    let sendTimer: ReturnType<typeof setTimeout> | null = null
    const guardedBubble = Promise.race<boolean>([
      sendDmTextWithE2ee(id, text, undefined, undefined, ac.signal).finally(() => {
        if (sendTimer) { clearTimeout(sendTimer); sendTimer = null }
      }),
      new Promise<boolean>((resolve) => {
        sendTimer = setTimeout(() => { sendTimer = null; ac.abort(); resolve(false) }, 15_000)
      }),
    ])
    void guardedBubble
      .then((ok) => {
        if (ok) {
          reportTelemetry('feat_dm_bubble', 'bubble_send')
        } else {
          if (!input.value) { input.value = text; autosize() }
          showNoticeToast(
            tr('Message non envoyé (session chiffrée indisponible).', 'Message not sent (encrypted session unavailable).'),
            'warn',
          )
        }
      })
      .catch(() => {
        if (!input.value) { input.value = text; autosize() }
        showNoticeToast(tr('Envoi bloqué pour éviter une rétrogradation non chiffrée.', 'Send blocked to prevent an unencrypted downgrade.'), 'warn')
      })
  })
  const emojiBtn = glyphButton('b b-quiet b-icon b-sm dmd-emoji', 'smile', tr('Émojis', 'Emojis'), (event) => {
    event.stopPropagation()
    openBoard('emoji', 0, emojiBtn, { input, dmId: id })
  })
  const wizzBtn = make('button', 'b b-quiet b-icon b-sm dmd-wizz') as HTMLButtonElement
  wizzBtn.type = 'button'
  wizzBtn.innerHTML = icon('zap')
  wizzBtn.addEventListener('click', (event) => {
    event.stopPropagation()
    if (triggerDmWizzFor(id, () => syncDockWizzButton(id, wizzBtn))) {
      syncDockWizzButton(id, wizzBtn)
    }
  })
  syncDockWizzButton(id, wizzBtn)
  const send = plainGlyphButton('b b-quiet b-icon b-sm dmd-send', 'send', tr('Envoyer', 'Send'), () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); input.focus() })
  const foot = make('div', 'dmd-foot')
  foot.append(input, emojiBtn, wizzBtn, send)
  box.append(lines, foot)
  const view = { box, lines, input, wizzBtn, shown: '' }
  views.set(id, view)
  return view
}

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
  head.append(face(id, 'dmd-face'), title,
    headButton('maximize-2', tr('Ouvrir dans Messages', 'Open in Messages'), 'dmd-grow', () => grow(id)),
    headButton('minus', tr('Réduire', 'Minimize'), 'dmd-fold', () => dmDockReduce(id)),
    headButton('x', t.close, 'dmd-close', () => dmDockClose(id)))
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
  for (const one of [...dock.bubbles].reverse()) {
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
  top.append(faces, all)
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

/** Pulled down past a third of its height, or flicked, the panel closes with its conversation's bubble. */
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
    if (dy > sheet.offsetHeight / 3 || fast) dmDockClose(id)
  }
  handle.addEventListener('pointerup', end)
  handle.addEventListener('pointercancel', end)
}

// ---- the dock, painted

function bubbleOf(id: string): HTMLElement {
  const one = make('button', `dmd-bubble${dock.open.includes(id) ? ' on' : ''}`) as HTMLButtonElement
  one.type = 'button'
  one.dataset.id = id
  one.setAttribute('aria-label', nameOf(id))
  one.title = nameOf(id)
  one.append(face(id, 'dmd-face'))
  const n = badge(id)
  if (n) one.append(n)
  one.addEventListener('click', () => {
    if (dock.open.includes(id) && !phone()) dmDockReduce(id)
    else dmDockOpen(id)
  })
  return one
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
  for (const one of document.querySelectorAll<HTMLElement>('#win .oneself, #mobiletabs, #sayinput')) {
    if (one.checkVisibility?.() === false || !one.offsetHeight) continue
    top = Math.min(top, one.getBoundingClientRect().top)
  }
  return Math.max(12, Math.round(innerHeight - top + 12))
}

const looks = (id: string): string => {
  const f = isGroupId(id) ? undefined : home.friends.get(id)
  return `${id}:${nameOf(id)}:${photoOf(id)}:${unreadOf(id)}:${f?.official ? 'o' : f?.rooftopTeam ? 't' : ''}`
}

export function paintDmDock(): void {
  const root = rootEl()
  if (dock.open.length > windowsMax()) {
    dock = dockFit(dock, windowsMax())
    for (const id of [...views.keys()]) if (!dock.open.includes(id)) views.delete(id)
  }
  const off = win.classList.contains('login') || !home.me
  root.hidden = off || !dock.bubbles.length
  root.classList.toggle('phone', phone())
  if (off && dock.bubbles.length) {
    // Signed out: nothing of this account stays for the next one.
    dock = emptyDock
    for (const p of previews.values()) clearTimeout(p.timer)
    previews.clear()
    views.clear()
    closeBoardIfTargeting()
  }
  if (root.hidden) { root.replaceChildren(); return }
  const shownId = dock.open.at(-1)
  const sheetOpen = phone() && !!shownId
  root.classList.toggle('sheet-open', sheetOpen)
  if (phone() && !sheetOpen) root.style.setProperty('--dmd-floor', `${phoneFloor()}px`)
  const pileKey = [...dock.bubbles.map(looks), dock.open.join(',')].join('|')
  const parts: HTMLElement[] = []
  if (sheetOpen) {
    const sheet = root.querySelector<HTMLElement>(':scope > .dmd-sheet') ?? make('section', 'dmd-sheet')
    const strip = voice.channel && myRoom() ? swap(sheet, 'dmd-voice', `${shownId}|${myRoom()?.name}`, () => voiceStripOf(shownId)) : null
    const top = swap(sheet, 'dmd-top', `${shownId}|${pileKey}`, () => topOf(shownId, sheet))
    const view = viewOf(shownId)
    view.box.querySelector(':scope > .dmd-head')?.remove()
    place(sheet, strip ? [strip, top, view.box] : [top, view.box])
    parts.push(sheet)
  } else {
    const wins = root.querySelector<HTMLElement>(':scope > .dmd-wins') ?? make('div', 'dmd-wins')
    const boxes = dock.open.map((id) => {
      const view = viewOf(id)
      const head = swap(view.box, 'dmd-head', looks(id), () => headOf(id))
      if (view.box.firstElementChild !== head) view.box.prepend(head)
      return view.box
    })
    place(wins, boxes)
    if (boxes.length) parts.push(wins)
    const said = [...dock.bubbles].reverse().find((id) => previews.has(id) && !dock.open.includes(id))
    if (said) parts.push(swap(root, 'dmd-tip', `${said}|${previews.get(said)!.text}`, () => tipOf(said, previews.get(said)!.text)))
    // The pile: the newest nearest the corner, scrolled there when it is longer than the window.
    const was = root.querySelector<HTMLElement>(':scope > .dmd-pile')
    const pile = was ?? make('div', 'dmd-pile')
    if (pile.dataset.key !== pileKey) {
      const fromEnd = was ? was.scrollHeight - was.scrollTop - was.clientHeight : 0
      const grew = !was || was.childElementCount < dock.bubbles.length
      pile.dataset.key = pileKey
      pile.replaceChildren(...dock.bubbles.map(bubbleOf))
      requestAnimationFrame(() => { pile.scrollTop = pile.scrollHeight - pile.clientHeight - (grew ? 0 : fromEnd) })
    }
    parts.push(pile)
  }
  place(root, parts)
  for (const id of dock.open) {
    const view = views.get(id)
    if (!view) continue
    syncDockWizzButton(id, view.wizzBtn)
    const talk = home.talk(id)
    const shown = `${talk.notes.length}|${talk.notes.at(-1)?.id ?? 0}|${talk.notes.at(-1)?.edited ?? ''}|${filesWaiting(id, '', home.pending(id)).map((one) => `${one.nonce}${one.state}${one.look ?? wordsWaiting(one)}`).join()}|${e2eeUiRev()}`
    if (view.shown !== shown) {
      view.shown = shown
      paintNotes(id, view.lines)
      readIfSeen(id)
    }
  }
}

// What the home says changes the lines, the names, the counts; a friend gone takes their bubble.
home.onWelcome(() => { for (const id of dock.open) home.peek(id) })
home.onChange(() => { if (dock.bubbles.length) paintDmDock() })
home.onGone((id) => { if (dock.bubbles.includes(id)) set(dockClose(dock, id)) })
home.onNote((other, said) => { if (dock.open.includes(other) && said.from !== home.me && !said.heard && seenIn(other)) home.read(other) })
// Back to the app: what came into its open windows meanwhile is seen now, if their last line shows.
addEventListener('focus', () => { for (const id of dock.open) readIfSeen(id) })
document.addEventListener('visibilitychange', () => { for (const id of dock.open) readIfSeen(id) })
addEventListener('resize', () => { if (dock.bubbles.length) paintDmDock() })
// Into a room, out of it, signed out: the window's classes say it, and the dock follows.
new MutationObserver(() => { if (dock.bubbles.length) paintDmDock() }).observe(win, { attributes: true, attributeFilter: ['class'] })
