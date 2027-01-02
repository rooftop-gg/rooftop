/** Editing and deleting a line, and its quick actions. */
import { type Message, MESSAGE_MAX, cleanMessageText, gifIn } from '../../../../shared/protocol'
import { onlyEmoji } from '../../runtime/emoji'
import { rooftopEmojiNode } from '../../runtime/emoji-sprites'
import { icon } from '../../icons'
import { t, locale } from '../../words'
import { make, net, rooftop, voice } from '../core'
import { shell } from '../shell'
import {
  boardFor, boardOn, closeBoard, closeTags, desk, decryptChannelMessageForUi, editMessageWithE2ee, EXPANDED_LONG_MSGS_CAP, expandedLongMsgs,
  findMessageTextForTranslate, fold, getMsgTranslationState, handleInlineEditTagKeydown, home, iconButton, isEncryptedDmTarget, leadsRoom, lineIn, mainView, menu,
  jumpInView, jumpToDm, litLine, messageMenu, noteAsMessage, openBoard, openE2eeVaultSettings, openMessage, paint, paintLines, openProfileCard,
  quickEmoji, react, pressPending, requestTranslateMessage, revealedSpoilers, roomPeopleState, rooms,
  searchState, setReply, setTab, showNoticeToast, shownRoomId, textOf, thumb, tr, translateAvailable,
  saveTranslatedMsgsCache, sayOffline, translatedMsgs, translateState, updateInlineEditTags, paintThreadOf, talkViews, viewAt, whereKey,
} from '../index'
import type { TalkView, Where } from './talk-view'

/** Between a bubble and its buttons, and between these and the edge. */
const BESIDE = 6

// ---- a line taken back or rewritten: one's own, or any line of a room one leads (delete only)

/** This line of a conversation, and what we may do with it: a wizz, a sound or a call is not words. */
export function lineRights({ friend, channel }: Where, id: number): { message: Message; edit: boolean; remove: boolean } | null {
  if (friend) {
    const note = home.talk(friend).notes.find((one) => one.id === id)
    if (!note || note.wizz || note.sound || note.heard || note.call || note.system) return null
    const own = note.from === home.owner
    return { message: noteAsMessage(friend)(note), edit: own, remove: own }
  }
  const rawMsg = channel ? net.log(channel).messages.find((one) => one.id === id) : undefined
  if (!rawMsg || rawMsg.wizz || rawMsg.sound || rawMsg.event) return null
  const message = rawMsg.e2ee ? decryptChannelMessageForUi(rawMsg) : rawMsg
  const own = message.author === net.me
  return { message, edit: own, remove: own || leadsRoom(rooms().find((one) => textOf(one).channel?.id === channel)) }
}
/** Drawn as what destroys, without the menu's own « Sûr ? »: the question « Supprimer ce message ? » is asked instead. */
export const redItem = (button: HTMLButtonElement): HTMLButtonElement => { button.classList.add('danger'); return button }
/** A line of a view, or its text itself when that line is not painted. */
export const lineEl = (view: TalkView, id: number): HTMLElement => lineIn(view, id) ?? view.lines
/** « (modifié) » by the time, the time of the edit in its tooltip. */
export function editedMark(at: number): HTMLElement {
  const mark = make('span', 'edited', t.edited)
  mark.title = t.editedAt(new Date(at).toLocaleString(locale))
  return mark
}
export function editBox(field: HTMLTextAreaElement): HTMLElement {
  const box = make('span', 'editbox')
  box.append(field, make('span', 'edithint', t.editHint))
  return box
}
/** The field as tall as its words, and its keys under it kept in view. */
const sizeEditField = (field: HTMLTextAreaElement): void => {
  field.style.height = 'auto'
  field.style.height = `${field.scrollHeight}px`
  field.parentElement?.scrollIntoView({ block: 'nearest' })
}
/** The field that takes the place of a line's words: Enter keeps them, Escape lets them be, Shift+Enter starts a new line. */
function editFieldOf(view: TalkView, words: string): HTMLTextAreaElement {
  const field = make('textarea', 'editfield')
  field.value = words
  field.maxLength = MESSAGE_MAX
  field.rows = 1
  field.spellcheck = true
  field.setAttribute('aria-label', t.editField)
  field.setAttribute('aria-autocomplete', 'list')
  field.setAttribute('aria-controls', 'tagbox')
  field.addEventListener('input', () => {
    sizeEditField(field)
    updateInlineEditTags(field, true)
  })
  field.addEventListener('click', () => updateInlineEditTags(field))
  field.addEventListener('blur', () => closeTags(field))
  field.addEventListener('keydown', (event) => {
    if (handleInlineEditTagKeydown(event, field)) return
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); stopEdit(view); return }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing) { event.preventDefault(); saveEdit(view) }
  })
  return field
}
const writeInEdit = (field: HTMLTextAreaElement): void => {
  field.focus({ preventScroll: true })
  field.setSelectionRange(field.value.length, field.value.length)
}
export function startEdit(view: TalkView, id: number): void {
  const where = view.where()
  const rights = lineRights(where, id)
  if (!rights?.edit) return
  const field = editFieldOf(view, rights.message.text)
  view.state.editing = { id, where, field }
  view.lines.dispatchEvent(new Event('dismiss-linebar'))
  closeTags()
  paintThreadOf(view)
  if (!field.isConnected) { view.state.editing = null; return }
  writeInEdit(field)
  requestAnimationFrame(() => sizeEditField(field))
}
/** A line being rewritten when its window folds: its words wait on the desk. Already on its way (sealing), it is done here. */
export function putEditAside(view: TalkView): void {
  const { editing } = view.state
  if (editing && !editing.field.disabled) desk.rewrite(whereKey(editing.where), { id: editing.id, text: editing.field.value })
}
/** This conversation is on screen again: the line is being rewritten where it was left, from its next paint. */
export function takeEditBack(view: TalkView): void {
  const where = view.where()
  const kept = desk.edit(whereKey(where))
  if (!kept) return
  desk.rewrite(whereKey(where), null)
  if (!lineRights(where, kept.id)?.edit) return
  const field = editFieldOf(view, kept.text)
  view.state.editing = { id: kept.id, where, field }
  requestAnimationFrame(() => {
    if (!field.isConnected) return
    sizeEditField(field)
    if (!thumb) writeInEdit(field)
  })
}
export function stopEdit(view: TalkView): void {
  if (!view.state.editing) return
  closeTags()
  view.state.editing = null
  paintThreadOf(view)
  if (!thumb) view.say.field.focus({ preventScroll: true })
}
/** The words as they are now, sent; none at all, and no file: deleting it is offered instead. */
function saveEdit(view: TalkView): void {
  const { editing } = view.state
  if (!editing) return
  const { id, field, where } = editing
  const rights = lineRights(where, id)
  if (!rights?.edit) { stopEdit(view); return }
  const text = cleanMessageText(field.value)
  if (text.length > MESSAGE_MAX) {
    showNoticeToast(tr('Message trop long (4 000 caractères max).', 'Message too long (4,000 characters max).'), 'warn')
    return
  }
  if (!text && !rights.message.files?.length) { askRemove(view, id, field); return }
  if (text !== rights.message.text) {
    const { friend, channel: chId } = where
    const wasEncrypted = Boolean(rights.message.e2ee)
    // A message from before the encryption can only be rewritten in clear: not while the conversation is encrypted.
    // Nor while that is not sure (no connection). The words stay in the field.
    if (!wasEncrypted && friend && (!home.connected || isEncryptedDmTarget(friend))) {
      if (home.connected) showNoticeToast(tr('Ce message date d’avant le chiffrement : il ne peut plus être modifié tant qu’il est activé.', 'This message is from before encryption: it can’t be edited while encryption is on.'), 'warn')
      else sayOffline()
      return
    }
    searchState.lineAsked = { at: Date.now(), where: friend ? 'dm' : 'room' }
    if (wasEncrypted) {
      field.disabled = true
      /** Its window folded meanwhile: the words wait for it, as the others do. */
      const unsealed = (): void => {
        if (view.state.editing === editing) field.disabled = false
        if (!talkViews.has(view)) desk.rewrite(whereKey(where), { id, text: field.value })
        showNoticeToast(tr('Impossible de rechiffrer ce message.', 'Could not re-encrypt this message.'), 'warn')
      }
      const ac = new AbortController()
      let editTimer: ReturnType<typeof setTimeout> | null = null
      const guardedEdit = Promise.race<'handled' | 'failed' | 'plaintext_allowed'>([
        editMessageWithE2ee(friend, chId, id, text, true, ac.signal).finally(() => {
          if (editTimer) { clearTimeout(editTimer); editTimer = null }
        }),
        new Promise<'failed'>((resolve) => {
          editTimer = setTimeout(() => { editTimer = null; ac.abort(); resolve('failed') }, 15_000)
        }),
      ])
      void guardedEdit
        .then((outcome) => {
          if (outcome === 'handled') {
            if (view.state.editing === editing) stopEdit(view)
          } else unsealed()
        })
        .catch(unsealed)
      return
    }
    if (friend) home.edit(friend, id, text)
    else net.send({ t: 'edit', message: id, text })
  }
  stopEdit(view)
}
/** « Supprimer ce message ? » next to what asked, once; `now` (Shift+click) deletes without asking. */
export function askRemove(view: TalkView, id: number, anchor: Element, now = false): void {
  const where = view.where()
  if (!lineRights(where, id)?.remove) return
  const { friend } = where
  const { editing } = view.state
  const remove = (): void => {
    // The field goes at once: a refusal leaves the line as it was, never a field nothing answers.
    if (editing?.id === id && view.state.editing === editing) { closeTags(); view.state.editing = null; paintThreadOf(view) }
    if (friend && !home.connected) { sayOffline(); return }
    searchState.lineAsked = { at: Date.now(), where: friend ? 'dm' : 'room' }
    if (friend) home.unsay(friend, id)
    else net.send({ t: 'unsay', message: id })
  }
  if (now) { remove(); return }
  const field = editing?.id === id ? editing.field : null
  menu.openFrom(anchor, (box) => {
    box.append(
      menu.note(t.removeLineAsk, 'menuhead'),
      redItem(menu.item({ icon: 'trash-2', label: t.removeLine, run: remove })),
      menu.item({ icon: 'x', label: t.cancel, run: () => { if (field?.isConnected) setTimeout(() => field.focus()) } }),
    )
  }, { tag: `unsay:${whereKey(where)}:${id}`, anchor, ariaLabel: t.removeLineAsk })
}
/** One's last line in a conversation that has words to rewrite: Arrow Up in an empty field edits it. */
export function lastOwnLine(where: Where): number | null {
  const { friend, channel } = where
  const ids = friend ? home.talk(friend).notes.map((note) => note.id) : channel ? net.log(channel).messages.map((one) => one.id) : []
  for (let i = ids.length - 1; i >= 0; i -= 1) if (lineRights(where, ids[i]!)?.edit) return ids[i]!
  return null
}
/** What answers an edit or a delete asked a moment ago, in words; true when the refusal was about it. */
export function lineRefused(where: 'room' | 'dm', code: string): boolean {
  if (!searchState.lineAsked || searchState.lineAsked.where !== where || Date.now() - searchState.lineAsked.at > 5000) return false
  const said = code === 'forbidden' ? t.lineForbidden : code === 'bad' ? t.lineGone : code === 'friends' ? t.lineNotHere : code === 'banned_room' ? t.roomBannedErr : ''
  if (!said) return false
  searchState.lineAsked = null
  showNoticeToast(said, 'warn')
  return true
}

let lastPointerX = -1
let lastPointerY = -1
document.addEventListener('pointerdown', (event) => {
  lastPointerX = (event as PointerEvent).clientX
  lastPointerY = (event as PointerEvent).clientY
}, { capture: true, passive: true })
/** A press on what covers a file: its spoiler lifted, or its description. True when it was one. */
function pressAttachment(target: Element, event: Event): boolean {
  const revealBtn = target.closest<HTMLElement>('[data-reveal-spoiler]')
  if (revealBtn) {
    event.stopPropagation()
    const key = revealBtn.dataset.revealSpoiler!
    revealedSpoilers.add(key)
    revealBtn.closest('.att-wrap')?.classList.remove('att-spoiler')
    revealBtn.remove()
    return true
  }
  const altBtn = target.closest<HTMLElement>('[data-alt-text]')
  if (altBtn) {
    event.stopPropagation()
    const desc = altBtn.dataset.altText ?? ''
    menu.openFrom(altBtn, (box) => {
      box.append(menu.note(tr('Texte alternatif', 'Alt text'), 'menuhead'), menu.note(desc, 'att-alt-pop'))
    }, { tag: 'att-alt', anchor: altBtn, ariaLabel: tr('Texte alternatif', 'Alt text') })
    return true
  }
  return false
}
/** The words of a line inside a selection, each emoji picture as its emoji, without reply previews, reactions or buttons. */
function wordsPicked(line: HTMLElement, range: Range): string {
  const parts: string[] = []
  for (const body of line.querySelectorAll('.msgtext, .jumbo, .msg-tr-box')) {
    if (!range.intersectsNode(body)) continue
    const part = range.cloneRange()
    if (!body.contains(part.startContainer)) part.setStart(body, 0)
    if (!body.contains(part.endContainer)) part.setEnd(body, body.childNodes.length)
    const fragment = part.cloneContents()
    for (const img of fragment.querySelectorAll('img')) img.replaceWith(img.alt)
    for (const br of fragment.querySelectorAll('br')) br.replaceWith('\n')
    if (fragment.textContent?.trim()) parts.push(fragment.textContent)
  }
  return parts.join('\n')
}
// A selection can start or end halfway through a message: only its words are copied. Inside one message, the browser
// does it, unless an emoji is among them: not every browser copies what a picture stands for.
document.addEventListener('copy', (event) => {
  const selection = document.getSelection()
  if (event.defaultPrevented || !event.clipboardData || !selection || selection.isCollapsed || selection.rangeCount !== 1) return
  const range = selection.getRangeAt(0)
  const from = range.commonAncestorContainer
  const view = viewAt(from instanceof Element ? from : from.parentElement)
  if (!view?.lines.contains(from) || document.activeElement?.matches('input, textarea, [contenteditable=true]')) return
  const rows: string[] = []
  let only = ''
  for (const line of view.lines.querySelectorAll<HTMLElement>(':scope > p[data-message]')) {
    if (!range.intersectsNode(line)) continue
    const author = line.dataset.copyAuthor
    const time = line.querySelector(':scope > .who > time, :scope > time')?.textContent
    if (!author || !time || line.classList.contains('is-editing')) return
    const words = wordsPicked(line, range)
    if (words) { rows.push(`[${time}] ${author}: ${words}`); only = words }
  }
  const body = (from instanceof Element ? from : from.parentElement)?.closest('.msgtext, .jumbo, .msg-tr-box')
  const withEmoji = !!body && !!range.cloneContents().querySelector('img.rt-emoji')
  if (rows.length < 2 && !(only && withEmoji)) return
  event.clipboardData.setData('text/plain', rows.length < 2 ? only : rows.join('\n'))
  event.preventDefault()
})

/**
 * What the lines of a view answer to: the bar over the one under the mouse, the keys, every press on them. The view
 * leaves with what this returns.
 */
export function wireLines(view: TalkView): () => void {
  const { lines, state, where } = view
  /** The line of this view an element is in. */
  const lineHere = (el: EventTarget | null): HTMLElement | null => {
    const line = el instanceof Element ? el.closest<HTMLElement>('.lines > p[data-message]') : null
    return line?.parentElement === lines ? line : null
  }
  /** Over the line under the mouse (or touched), three emoji and the board. */
  const acts = make('span', 'linebar')
  acts.hidden = true
  for (let i = 0; i < 3; i += 1) {
    const button = make('button', 'b b-quiet b-icon')
    button.type = 'button'
    acts.append(button)
  }
  /** The bar's three: one's most used, read again each time it shows. */
  function paintQuick(): void {
    quickEmoji(3).forEach((emoji, i) => {
      const button = acts.children[i] as HTMLElement
      if (button.dataset.quick === emoji) return
      button.dataset.quick = emoji
      button.replaceChildren(rooftopEmojiNode(emoji, 'quick-emoji'))
      button.title = t.reactWith(emoji)
    })
  }
  const actsMore = make('button', 'b b-quiet b-icon')
  actsMore.type = 'button'
  actsMore.dataset.reactAdd = ''
  iconButton(actsMore, 'smile-plus', t.addReaction)
  const actsReply = make('button', 'b b-quiet b-icon')
  actsReply.type = 'button'
  actsReply.dataset.reply = ''
  iconButton(actsReply, 'reply', t.reply)
  const actsCopy = make('button', 'b b-quiet b-icon')
  actsCopy.type = 'button'
  actsCopy.dataset.copyLine = ''
  iconButton(actsCopy, 'copy', t.copyText)
  let copiedLineId: number | null = null
  let copiedLineTimer: ReturnType<typeof setTimeout> | null = null
  const paintCopyBtn = (id: number): void => {
    const isCopied = copiedLineId === id
    actsCopy.classList.toggle('copied', isCopied)
    iconButton(actsCopy, isCopied ? 'check' : 'copy', isCopied ? t.copied : t.copyText)
  }
  const actsTranslate = make('button', 'b b-quiet b-icon')
  actsTranslate.type = 'button'
  actsTranslate.dataset.translateLine = ''
  iconButton(actsTranslate, 'globe', tr('Traduire', 'Translate'))
  const actsEdit = make('button', 'b b-quiet b-icon')
  actsEdit.type = 'button'
  actsEdit.dataset.editLine = ''
  iconButton(actsEdit, 'pencil', t.editLine)
  const actsRemove = make('button', 'b b-quiet b-icon')
  actsRemove.type = 'button'
  actsRemove.dataset.removeLine = ''
  iconButton(actsRemove, 'trash-2', t.removeLineTitle)
  const actsMenu = make('button', 'b b-quiet b-icon')
  actsMenu.type = 'button'
  actsMenu.dataset.msgMore = ''
  iconButton(actsMenu, 'more', t.moreActions)
  acts.append(actsMore, actsReply, actsCopy, actsTranslate, actsEdit, actsRemove, actsMenu)
  /** Beside its bubble when there is room for it, as on the desktop app (chat_line/actions.rs): the name and the words
   * answered above the bubble stay readable. */
  function besideBubble(line: HTMLElement, bubble: HTMLElement): boolean {
    const start = line.offsetLeft + bubble.offsetLeft
    const left = line.classList.contains('dm-mine') ? start - BESIDE - acts.offsetWidth : start + bubble.offsetWidth + BESIDE
    if (left < BESIDE || left + acts.offsetWidth > lines.clientWidth - BESIDE) return false
    acts.style.top = `${line.offsetTop + bubble.offsetTop + 2}px`
    acts.style.left = `${left}px`
    acts.style.right = 'auto'
    return true
  }
  function showActs(line: HTMLElement): void {
    if (thumb) { acts.hidden = true; return }
    paintQuick()
    const id = Number(line.dataset.message)
    const rights = lineRights(where(), id)
    const canCopy = Boolean(rights && rights.message.text.trim() && state.editing?.id !== id)
    actsCopy.hidden = !canCopy
    if (canCopy) paintCopyBtn(id)
    const foundTr = translateAvailable() ? findMessageTextForTranslate(where(), id) : null
    const canTr = Boolean(foundTr && foundTr.text.trim() && !gifIn(foundTr.text) && !onlyEmoji(foundTr.text))
    actsTranslate.hidden = !canTr
    if (canTr && foundTr) {
      const st = getMsgTranslationState(foundTr.scope, id)
      const showingTr = Boolean(st?.entry && !st.entry.showOriginal && !st.entry.sameLanguage)
      iconButton(actsTranslate, 'globe', showingTr ? tr("Voir l'original", 'Show original') : tr('Traduire', 'Translate'))
    }
    actsEdit.hidden = !rights?.edit || state.editing?.id === id
    actsRemove.hidden = !rights?.remove
    acts.dataset.line = line.dataset.message
    const bubble = view.box.classList.contains('dm-bubbles') ? line.querySelector<HTMLElement>('.bub') : null
    // Clamp top so the very first message never clips the quick bar above the scroll viewport.
    acts.style.top = `${Math.max(28, line.offsetTop + (line.querySelector<HTMLElement>('.bub')?.offsetTop ?? 0))}px`
    if (view.box.classList.contains('dm-bubbles')) {
      const boxW = lines.clientWidth
      const trackRight = Math.max(12, Math.floor((boxW - 820) / 2))
      if (line.classList.contains('dm-mine')) {
        acts.style.right = 'auto'
        acts.style.left = `${Math.max(12, trackRight)}px`
      } else {
        acts.style.left = 'auto'
        acts.style.right = `${Math.max(12, trackRight)}px`
      }
    } else {
      acts.style.left = ''
      acts.style.right = ''
    }
    acts.hidden = false
    if (acts.parentElement !== lines) lines.append(acts)
    acts.classList.toggle('beside', !!bubble && besideBubble(line, bubble))
  }
  let dismissedPoint: { x: number; y: number } | null = null
  function dismissActs(x?: number, y?: number): void {
    const px = typeof x === 'number' && Number.isFinite(x) ? x : lastPointerX
    const py = typeof y === 'number' && Number.isFinite(y) ? y : lastPointerY
    dismissedPoint = px >= 0 && py >= 0 ? { x: px, y: py } : { x: -999, y: -999 }
    acts.hidden = true
  }
  lines.addEventListener('pointermove', (event) => {
    const pe = event as PointerEvent
    if (pe.pointerType !== 'mouse') return
    lastPointerX = pe.clientX
    lastPointerY = pe.clientY
    if (dismissedPoint && Math.hypot(pe.clientX - dismissedPoint.x, pe.clientY - dismissedPoint.y) >= 8) {
      dismissedPoint = null
    }
  }, { passive: true })
  lines.addEventListener('dismiss-linebar', () => {
    dismissActs()
  })
  lines.addEventListener('pointerover', (event) => {
    const pe = event as PointerEvent
    if (pe.pointerType !== 'mouse') return
    const line = lineHere(event.target)
    if (!line) return
    if (dismissedPoint && Math.hypot(pe.clientX - dismissedPoint.x, pe.clientY - dismissedPoint.y) < 8) return
    dismissedPoint = null
    showActs(line)
  })
  lines.addEventListener('pointerleave', (event) => {
    if ((event as PointerEvent).pointerType !== 'mouse') return
    dismissedPoint = null
    acts.hidden = true
  })
  // Dismiss touch `.linebar` cleanly when tapping outside messages.
  const pressedOut = (event: Event): void => {
    if (!acts.hidden && !lineHere(event.target) && !acts.contains(event.target as Node)) acts.hidden = true
  }
  document.addEventListener('pointerdown', pressedOut, true)
  // The lines painted again (a message came, a reaction changed): the bar stays over the same line.
  lines.addEventListener('painted', () => {
    if (acts.hidden) return
    const line = lineIn(view, acts.dataset.line ?? '')
    if (line) showActs(line)
    else acts.hidden = true
  })
  // The thread by keyboard: ↑ ↓ from line to line, R answers, E rewrites one's own, Escape back to writing.
  lines.tabIndex = 0
  lines.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || (event.target as Element).closest('textarea, input, button, a')) return
    const all = [...lines.querySelectorAll<HTMLElement>(':scope > p[data-message]')]
    if (!all.length) return
    const here = lineHere(document.activeElement)
    const at = here ? all.indexOf(here) : all.length
    const go = (index: number): void => {
      const line = all[Math.max(0, Math.min(all.length - 1, index))]!
      line.tabIndex = -1
      line.focus({ preventScroll: true })
      line.scrollIntoView({ block: 'nearest' })
    }
    const id = here ? Number(here.dataset.message) : NaN
    if (event.key === 'ArrowUp') { event.preventDefault(); go(at - 1) }
    else if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (here && at === all.length - 1) view.say.field.focus()
      else go(at + 1)
    } else if ((event.key === 'r' || event.key === 'R') && here && !event.shiftKey) { event.preventDefault(); setReply(view, id) }
    else if ((event.key === 'e' || event.key === 'E') && here && !event.shiftKey && lineRights(where(), id)?.edit) { event.preventDefault(); startEdit(view, id) }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); view.say.field.focus() }
  })
  lines.addEventListener('click', (event) => {
    const target = event.target as Element
    if (pressAttachment(target, event)) return
    const chBtn = target.closest<HTMLElement>('[data-jump-channel]')
    if (chBtn && !where().friend) {
      event.stopPropagation()
      const targetChId = chBtn.dataset.jumpChannel!
      const ch = net.channels.find((c) => c.id === targetChId)
      if (ch) {
        const targetRoom = ch.kind === 'voice'
          ? ch
          : rooms().find((r) => textOf(r).channel?.id === ch.id)
        if (targetRoom) {
          searchState.readRoom = targetRoom.id === voice.channel ? null : targetRoom.id
          roomPeopleState.browseHall = false
          shell.closeHome()
          setTab('community')
          paint()
        } else {
          searchState.shownChannel = ch.id
          net.watch(ch.id)
          paint()
        }
      }
      return
    }
    const mentionPill = target.closest<HTMLElement>('.at[data-mention-name]')
    if (mentionPill) {
      const needle = fold(mentionPill.dataset.mentionName ?? '')
      const dm = where().friend
      const people = dm
        ? home.groups.get(dm)?.people ?? [...home.friends.values()].filter((friend) => friend.id === dm)
        : [...net.members.values()]
      const matches = people.filter((person) => fold(person.name) === needle)
      if (matches.length === 1 && matches[0]) {
        event.stopPropagation()
        const id = matches[0].id
        openProfileCard(dm ? { friendId: id } : { memberId: id })
        return
      }
    }
    if (pressPending(target)) return
    const lineOfIt = (el: Element): number => Number(el.closest<HTMLElement>('p[data-message]')?.dataset.message ?? acts.dataset.line)
    const chip = target.closest<HTMLElement>('[data-react]')
    if (chip) { const id = lineOfIt(chip); react(where(), id, chip.dataset.react!); if (boardFor) closeBoard(); dismissActs(event.clientX, event.clientY); return }
    const quick = target.closest<HTMLElement>('[data-quick]')
    if (quick) { const id = Number(acts.dataset.line); react(where(), id, quick.dataset.quick!); dismissActs(event.clientX, event.clientY); return }
    const more = target.closest<HTMLElement>('[data-react-add]')
    if (more) { const id = lineOfIt(more); dismissActs(event.clientX, event.clientY); if (boardOn(view, id)) closeBoard(); else openBoard('emoji', id, more, view); return }
    const msgMore = target.closest<HTMLElement>('[data-msg-more]')
    if (msgMore) {
      event.stopPropagation()
      const id = lineOfIt(msgMore)
      const r = msgMore.getBoundingClientRect()
      acts.hidden = true
      messageMenu(view, id, r.left, r.bottom + 4, msgMore)
      return
    }
    const replyBtn = target.closest<HTMLElement>('[data-reply]')
    if (replyBtn) { setReply(view, lineOfIt(replyBtn)); acts.hidden = true; return }
    const copyBtn = target.closest<HTMLElement>('[data-copy-line]')
    if (copyBtn) {
      event.stopPropagation()
      const id = lineOfIt(copyBtn)
      const rights = lineRights(where(), id)
      const line = lineEl(view, id)
      const sel = window.getSelection()
      const picked = sel && !sel.isCollapsed && line.contains(sel.anchorNode) ? wordsPicked(line, sel.getRangeAt(0)) || sel.toString() : ''
      const text = picked || rights?.message.text || ''
      if (text) {
        void rooftop.copy(text)
        showNoticeToast(t.copied)
        copiedLineId = id
        paintCopyBtn(id)
        if (copiedLineTimer) clearTimeout(copiedLineTimer)
        copiedLineTimer = setTimeout(() => {
          copiedLineTimer = null
          if (copiedLineId === id) {
            copiedLineId = null
            if (!acts.hidden && Number(acts.dataset.line) === id) paintCopyBtn(id)
          }
        }, 1600)
      }
      return
    }
    const trBtn = target.closest<HTMLElement>('[data-translate-line]')
    if (trBtn) {
      event.stopPropagation()
      const id = lineOfIt(trBtn)
      const found = findMessageTextForTranslate(where(), id)
      acts.hidden = true
      if (found) void requestTranslateMessage(found.scope, id, found.text, true, Boolean(found.e2ee))
      return
    }
    const openVaultBtn = target.closest<HTMLElement>('[data-open-e2ee-vault]')
    if (openVaultBtn) {
      event.stopPropagation()
      openE2eeVaultSettings()
      return
    }
    const toggleTrBtn = target.closest<HTMLElement>('[data-toggle-tr]')
    if (toggleTrBtn) {
      event.stopPropagation()
      const entry = translatedMsgs.get(toggleTrBtn.dataset.toggleTr || '')
      if (entry) {
        entry.showOriginal = !entry.showOriginal
        saveTranslatedMsgsCache()
        translateState.translateUiRev += 1
        paintLines()
      }
      return
    }
    const editBtn = target.closest<HTMLElement>('[data-edit-line]')
    if (editBtn) { startEdit(view, lineOfIt(editBtn)); return }
    const removeBtn = target.closest<HTMLElement>('[data-remove-line]')
    if (removeBtn) {
      event.stopPropagation()
      askRemove(view, lineOfIt(removeBtn), removeBtn, (event as MouseEvent).shiftKey)
      return
    }
    const expandBtn = target.closest<HTMLButtonElement>('[data-expand-msg]')
    if (expandBtn) {
      event.stopPropagation()
      const key = expandBtn.dataset.expandMsg!
      const linesCount = Number(expandBtn.dataset.lines) || 15
      const wrap = expandBtn.previousElementSibling as HTMLElement | null
      const opening = !expandedLongMsgs.has(key)
      if (opening) {
        if (expandedLongMsgs.size >= EXPANDED_LONG_MSGS_CAP) expandedLongMsgs.clear()
        expandedLongMsgs.add(key)
      } else {
        expandedLongMsgs.delete(key)
      }
      if (wrap?.classList.contains('msg-fold')) wrap.dataset.expanded = opening ? '1' : '0'
      expandBtn.setAttribute('aria-expanded', opening ? 'true' : 'false')
      expandBtn.innerHTML = `${icon(opening ? 'chevron-up' : 'chevron-down')}<span></span>`
      expandBtn.lastElementChild!.textContent = opening ? t.showLess : t.showMoreLines(linesCount)
      return
    }
    const jumpReply = target.closest<HTMLElement>('[data-jump-reply]')
    if (jumpReply) {
      const targetId = Number(jumpReply.dataset.jumpReply)
      const dest = lineIn(view, targetId)
      if (dest) {
        litLine(dest, view)
      } else if (Number.isInteger(targetId) && targetId > 0) {
        const { friend } = where()
        if (!view.main) jumpInView(view, targetId)
        else if (friend) jumpToDm(friend, targetId)
        else {
          const rid = shownRoomId()
          if (rid) openMessage(rid, targetId)
        }
      }
      return
    }
    // On non-phone touch devices (tablets), a tap toggles the quick bar; on phones (`thumb`),
    // long-press opens the mobile bottom sheet (#menu.sheet) instead of overflowing .linebar.
    const line = lineHere(target)
    if (line && !target.closest('a, button, img, video, audio, textarea, .filecard, .mediacard, .invitecard, .linkcard') && (event as PointerEvent).pointerType !== 'mouse') {
      if (thumb) { acts.hidden = true; return }
      if (!acts.hidden && acts.dataset.line === line.dataset.message) acts.hidden = true
      else showActs(line)
    }
  })
  return () => document.removeEventListener('pointerdown', pressedOut, true)
}
wireLines(mainView)
