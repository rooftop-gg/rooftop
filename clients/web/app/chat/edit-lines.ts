/** Editing and deleting a line, and its quick actions. */
import { type Message, MESSAGE_MAX, cleanMessageText, gifIn } from '../../../../shared/protocol'
import { onlyEmoji } from '../../runtime/emoji'
import { rooftopEmojiNode } from '../../runtime/emoji-sprites'
import { icon } from '../../icons'
import { t, locale } from '../../words'
import { $, make, net, rooftop, voice } from '../core'
import { shell } from '../shell'
import {
  boardFor, closeBoard, closeTags, conversation, decryptChannelMessageForUi, editMessageWithE2ee, EXPANDED_LONG_MSGS_CAP, expandedLongMsgs,
  findMessageTextForTranslate, fold, getMsgTranslationState, handleInlineEditTagKeydown, home, iconButton, isEncryptedDmTarget, leadsRoom, linesBox, menu,
  jumpToDm, litLine, messageMenu, noteAsMessage, openBoard, openE2eeVaultSettings, openMessage, paint, paintDmDock, paintLines, openProfileCard,
  quickEmoji, react, pressPending, requestTranslateMessage, revealedSpoilers, roomPeopleState, rooms,
  searchState, setReply, setTab, showNoticeToast, shownRoomId, textOf, textTarget, thumb, tr, translateAvailable,
  saveTranslatedMsgsCache, translatedMsgs, translateState, updateInlineEditTags,
} from '../index'

// ---- a line taken back or rewritten: one's own, or any line of a room one leads (delete only)

/** The line on screen with this id, and what we may do with it: a wizz, a sound or a call is not words. */
export function lineRights(id: number, dmId?: string): { message: Message; edit: boolean; remove: boolean } | null {
  const friend = dmId ?? conversation()
  if (friend) {
    const note = home.talk(friend).notes.find((one) => one.id === id)
    if (!note || note.wizz || note.sound || note.heard || note.call || note.system) return null
    const own = note.from === home.me
    return { message: noteAsMessage(friend)(note), edit: own, remove: own }
  }
  const rawMsg = searchState.shownChannel ? net.log(searchState.shownChannel).messages.find((one) => one.id === id) : undefined
  if (!rawMsg || rawMsg.wizz || rawMsg.sound || rawMsg.event) return null
  const message = rawMsg.e2ee ? decryptChannelMessageForUi(rawMsg) : rawMsg
  const own = message.author === net.me
  return { message, edit: own, remove: own || leadsRoom(rooms().find((one) => textOf(one).channel?.id === searchState.shownChannel)) }
}
/** Drawn as what destroys, without the menu's own « Sûr ? »: the question « Supprimer ce message ? » is asked instead. */
export const redItem = (button: HTMLButtonElement): HTMLButtonElement => { button.classList.add('danger'); return button }
/** A line of the text on screen, or the text itself when it is not painted. */
export const lineEl = (id: number, container: HTMLElement = linesBox): HTMLElement =>
  container.querySelector<HTMLElement>(`:scope > p[data-message="${id}"]`) ?? container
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
/** Its words become a field where they stand: Enter keeps them, Escape lets them be, Shift+Enter starts a new line. */
export function startEdit(id: number, dmId?: string, container: HTMLElement = linesBox): void {
  const rights = lineRights(id, dmId)
  if (!rights?.edit) return
  const target = dmId ? `dm:${dmId}` : textTarget()
  if (!target) return
  const field = make('textarea', 'editfield')
  field.value = rights.message.text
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
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); stopEdit(); return }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing) { event.preventDefault(); saveEdit() }
  })
  searchState.editing = { id, target, dmId, container, field }
  acts.hidden = true
  closeTags()
  paintLines()
  paintDmDock()
  if (!field.isConnected) { searchState.editing = null; return }
  field.focus({ preventScroll: true })
  field.setSelectionRange(field.value.length, field.value.length)
  requestAnimationFrame(() => sizeEditField(field))
}
function stopEdit(): void {
  if (!searchState.editing) return
  const prevContainer = searchState.editing.container
  closeTags()
  searchState.editing = null
  paintLines()
  paintDmDock()
  if (!thumb) {
    const dockInput = prevContainer?.closest('.dmd-win')?.querySelector<HTMLTextAreaElement>('.dmd-say')
    ;(dockInput ?? $<HTMLTextAreaElement>('#sayinput')).focus({ preventScroll: true })
  }
}
/** The words as they are now, sent; none at all, and no file: deleting it is offered instead. */
function saveEdit(): void {
  if (!searchState.editing) return
  const { id, field, dmId } = searchState.editing
  const rights = lineRights(id, dmId)
  if (!rights?.edit) { stopEdit(); return }
  const text = cleanMessageText(field.value)
  if (text.length > MESSAGE_MAX) {
    showNoticeToast(tr('Message trop long (4 000 caractères max).', 'Message too long (4,000 characters max).'), 'warn')
    return
  }
  if (!text && !rights.message.files?.length) { askRemove(id, field, false, dmId); return }
  if (text !== rights.message.text) {
    const friend = dmId ?? conversation()
    const chId = dmId ? null : searchState.shownChannel
    const wasEncrypted = Boolean(rights.message.e2ee)
    // A message from before the encryption can only be rewritten in clear: not while the conversation is encrypted.
    // Nor while that is not sure (no connection). The words stay in the field.
    if (!wasEncrypted && friend && (!home.connected || isEncryptedDmTarget(friend))) {
      showNoticeToast(home.connected
        ? tr('Ce message date d’avant le chiffrement : il ne peut plus être modifié tant qu’il est activé.', 'This message is from before encryption: it can’t be edited while encryption is on.')
        : tr('Hors-ligne : action non envoyée, reconnexion en cours…', 'Offline: action not sent, reconnecting…'), 'warn')
      return
    }
    searchState.lineAsked = { at: Date.now(), where: friend ? 'dm' : 'room' }
    if (wasEncrypted) {
      field.disabled = true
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
            if (searchState.editing?.id === id) stopEdit()
          } else {
            if (searchState.editing?.id === id) field.disabled = false
            showNoticeToast(tr('Impossible de rechiffrer ce message.', 'Could not re-encrypt this message.'), 'warn')
          }
        })
        .catch(() => {
          if (searchState.editing?.id === id) field.disabled = false
          showNoticeToast(tr('Impossible de rechiffrer ce message.', 'Could not re-encrypt this message.'), 'warn')
        })
      return
    }
    if (friend) home.edit(friend, id, text)
    else net.send({ t: 'edit', message: id, text })
  }
  stopEdit()
}
/** « Supprimer ce message ? » next to what asked, once; `now` (Shift+click) deletes without asking. */
export function askRemove(id: number, anchor: Element, now = false, dmId?: string): void {
  if (!lineRights(id, dmId)?.remove) return
  const friend = dmId ?? conversation()
  const remove = (): void => {
    // The field goes at once: a refusal leaves the line as it was, never a field nothing answers.
    if (searchState.editing?.id === id) { closeTags(); searchState.editing = null; paintLines(); paintDmDock() }
    searchState.lineAsked = { at: Date.now(), where: friend ? 'dm' : 'room' }
    if (friend) home.unsay(friend, id)
    else net.send({ t: 'unsay', message: id })
  }
  if (now) { remove(); return }
  const field = searchState.editing?.id === id ? searchState.editing.field : null
  menu.openFrom(anchor, (box) => {
    box.append(
      menu.note(t.removeLineAsk, 'menuhead'),
      redItem(menu.item({ icon: 'trash-2', label: t.removeLine, run: remove })),
      menu.item({ icon: 'x', label: t.cancel, run: () => { if (field?.isConnected) setTimeout(() => field.focus()) } }),
    )
  }, { tag: `unsay:${id}`, anchor, ariaLabel: t.removeLineAsk })
}
/** One's last line in the text on screen that has words to rewrite: Arrow Up in an empty field edits it. */
export function lastOwnLine(): number | null {
  const friend = conversation()
  const ids = friend ? home.talk(friend).notes.map((note) => note.id) : searchState.shownChannel ? net.log(searchState.shownChannel).messages.map((one) => one.id) : []
  for (let i = ids.length - 1; i >= 0; i -= 1) if (lineRights(ids[i]!)?.edit) return ids[i]!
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
function showActs(line: HTMLElement, container: HTMLElement, dmId?: string): void {
  if (thumb) { acts.hidden = true; return }
  paintQuick()
  const id = Number(line.dataset.message)
  const rights = lineRights(id, dmId)
  const canCopy = Boolean(rights && rights.message.text.trim() && searchState.editing?.id !== id)
  actsCopy.hidden = !canCopy
  if (canCopy) paintCopyBtn(id)
  const foundTr = translateAvailable() ? findMessageTextForTranslate(id, dmId) : null
  const canTr = Boolean(foundTr && foundTr.text.trim() && !gifIn(foundTr.text) && !onlyEmoji(foundTr.text))
  actsTranslate.hidden = !canTr
  if (canTr && foundTr) {
    const st = getMsgTranslationState(foundTr.scope, id)
    const showingTr = Boolean(st?.entry && !st.entry.showOriginal && !st.entry.sameLanguage)
    iconButton(actsTranslate, 'globe', showingTr ? tr("Voir l'original", 'Show original') : tr('Traduire', 'Translate'))
  }
  actsEdit.hidden = !rights?.edit || searchState.editing?.id === id
  actsRemove.hidden = !rights?.remove
  acts.dataset.line = line.dataset.message
  if (dmId) acts.dataset.dmTarget = dmId
  else delete acts.dataset.dmTarget
  // Clamp top so the very first message never clips the quick bar above the scroll viewport.
  acts.style.top = `${Math.max(28, line.offsetTop)}px`
  if (container.classList.contains('dm-bubbles')) {
    const boxW = container.clientWidth
    const trackEdge = Math.max(8, Math.floor((boxW - 820) / 2))
    if (line.classList.contains('dm-mine')) {
      acts.style.right = 'auto'
      acts.style.left = `${trackEdge}px`
    } else {
      acts.style.left = 'auto'
      acts.style.right = `${trackEdge}px`
    }
  } else {
    acts.style.left = ''
    acts.style.right = ''
  }
  acts.hidden = false
  if (acts.parentElement !== container) container.append(acts)
}
let lastPointerX = -1
let lastPointerY = -1
let dismissedPoint: { x: number; y: number } | null = null
function dismissActs(x?: number, y?: number): void {
  const px = typeof x === 'number' && Number.isFinite(x) ? x : lastPointerX
  const py = typeof y === 'number' && Number.isFinite(y) ? y : lastPointerY
  dismissedPoint = px >= 0 && py >= 0 ? { x: px, y: py } : { x: -999, y: -999 }
  acts.hidden = true
}
document.addEventListener('pointerdown', (event) => {
  lastPointerX = (event as PointerEvent).clientX
  lastPointerY = (event as PointerEvent).clientY
}, { capture: true, passive: true })
// Dismiss touch `.linebar` cleanly when tapping outside messages.
document.addEventListener('pointerdown', (event) => {
  if (acts.hidden) return
  if (!(event.target as Element).closest('.lines > p[data-message], .linebar')) acts.hidden = true
}, true)
// A selection can start or end halfway through a message. Keep only the selected
// body fragments, without reply previews, reactions or the surrounding controls.
document.addEventListener('copy', (event) => {
  const selection = document.getSelection()
  if (event.defaultPrevented || !event.clipboardData || !selection || selection.isCollapsed || selection.rangeCount !== 1) return
  const range = selection.getRangeAt(0)
  const ancestor = range.commonAncestorContainer
  const container = (ancestor instanceof Element ? ancestor : ancestor.parentElement)?.closest<HTMLElement>('.lines')
  if (!container || document.activeElement?.matches('input, textarea, [contenteditable=true]')) return
  const rows: string[] = []
  for (const line of container.querySelectorAll<HTMLElement>(':scope > p[data-message]')) {
    if (!range.intersectsNode(line)) continue
    const author = line.dataset.copyAuthor
    const time = line.querySelector(':scope > .who > time, :scope > time')?.textContent
    if (!author || !time || line.classList.contains('is-editing')) return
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
    if (parts.length) rows.push(`[${time}] ${author}: ${parts.join('\n')}`)
  }
  if (rows.length < 2) return
  event.clipboardData.setData('text/plain', rows.join('\n'))
  event.preventDefault()
})

export interface ThreadInteractionOptions {
  dmId?: () => string | undefined
  onReply?: (id: number) => void
  onJumpLocal?: (id: number) => boolean
  signal?: AbortSignal
}

/** Binds the canonical hover bar, click actions, reactions, edit/delete, spoiler/alt, translation, and reply jump to any `.lines` thread container. */
export function bindThreadInteractions(container: HTMLElement, opts: ThreadInteractionOptions = {}): void {
  const getDmId = (): string | undefined => opts.dmId ? opts.dmId() : (container.dataset.dmTarget || undefined)
  const listenOpts = opts.signal ? { signal: opts.signal } : undefined
  const passiveOpts = opts.signal ? { passive: true, signal: opts.signal } : { passive: true }

  container.addEventListener('pointermove', (event) => {
    const pe = event as PointerEvent
    if (pe.pointerType !== 'mouse') return
    lastPointerX = pe.clientX
    lastPointerY = pe.clientY
    if (dismissedPoint && Math.hypot(pe.clientX - dismissedPoint.x, pe.clientY - dismissedPoint.y) >= 8) {
      dismissedPoint = null
    }
  }, passiveOpts)

  container.addEventListener('dismiss-linebar', () => {
    dismissActs()
  }, listenOpts)

  container.addEventListener('pointerover', (event) => {
    const pe = event as PointerEvent
    if (pe.pointerType !== 'mouse') return
    const line = (event.target as Element).closest<HTMLElement>('.lines > p[data-message]')
    if (!line || line.parentElement !== container) return
    if (dismissedPoint && Math.hypot(pe.clientX - dismissedPoint.x, pe.clientY - dismissedPoint.y) < 8) return
    dismissedPoint = null
    showActs(line, container, getDmId())
  }, listenOpts)

  container.addEventListener('pointerleave', (event) => {
    if ((event as PointerEvent).pointerType !== 'mouse') return
    dismissedPoint = null
    if (acts.parentElement === container) acts.hidden = true
  }, listenOpts)

  // The lines painted again (a message came, a reaction changed): the bar stays over the same line.
  container.addEventListener('painted', () => {
    if (acts.hidden || acts.parentElement !== container) return
    const line = container.querySelector<HTMLElement>(`:scope > p[data-message="${acts.dataset.line}"]`)
    if (line) showActs(line, container, getDmId())
    else acts.hidden = true
  }, listenOpts)

  container.addEventListener('click', (event) => {
    const target = event.target as Element
    const dmId = getDmId()
    if (pressAttachment(target, event)) return
    const chBtn = target.closest<HTMLElement>('[data-jump-channel]')
    if (chBtn && !dmId && !conversation()) {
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
      const dm = dmId ?? conversation()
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
    if (chip) { const id = lineOfIt(chip); react(id, chip.dataset.react!, dmId); if (boardFor) closeBoard(); dismissActs(event.clientX, event.clientY); return }
    const quick = target.closest<HTMLElement>('[data-quick]')
    if (quick) { const id = Number(acts.dataset.line); react(id, quick.dataset.quick!, dmId); dismissActs(event.clientX, event.clientY); return }
    const more = target.closest<HTMLElement>('[data-react-add]')
    if (more) {
      const id = lineOfIt(more)
      dismissActs(event.clientX, event.clientY)
      if (boardFor === id) closeBoard()
      else openBoard('emoji', id, more, dmId ? { dmId } : null)
      return
    }
    const msgMore = target.closest<HTMLElement>('[data-msg-more]')
    if (msgMore) {
      event.stopPropagation()
      const id = lineOfIt(msgMore)
      const r = msgMore.getBoundingClientRect()
      acts.hidden = true
      messageMenu(id, r.left, r.bottom + 4, msgMore, undefined, undefined, { dmId, container, onReply: opts.onReply })
      return
    }
    const replyBtn = target.closest<HTMLElement>('[data-reply]')
    if (replyBtn) {
      const id = lineOfIt(replyBtn)
      if (opts.onReply) opts.onReply(id)
      else setReply(id)
      acts.hidden = true
      return
    }
    const copyBtn = target.closest<HTMLElement>('[data-copy-line]')
    if (copyBtn) {
      event.stopPropagation()
      const id = lineOfIt(copyBtn)
      const rights = lineRights(id, dmId)
      const line = lineEl(id, container)
      const sel = window.getSelection()
      const picked = sel && !sel.isCollapsed && line.contains(sel.anchorNode) ? sel.toString() : ''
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
      const found = findMessageTextForTranslate(id, dmId)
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
        paintDmDock()
      }
      return
    }
    const editBtn = target.closest<HTMLElement>('[data-edit-line]')
    if (editBtn) { startEdit(lineOfIt(editBtn), dmId, container); return }
    const removeBtn = target.closest<HTMLElement>('[data-remove-line]')
    if (removeBtn) {
      event.stopPropagation()
      askRemove(lineOfIt(removeBtn), removeBtn, (event as MouseEvent).shiftKey, dmId)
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
      if (opts.onJumpLocal && opts.onJumpLocal(targetId)) return
      const dest = container.querySelector<HTMLElement>(`:scope > p[data-message="${jumpReply.dataset.jumpReply}"]`)
      if (dest && container === linesBox) {
        litLine(dest)
      } else if (dest) {
        dest.scrollIntoView({ block: 'center' })
        dest.classList.remove('reply-flash')
        void dest.offsetWidth
        dest.classList.add('reply-flash')
        setTimeout(() => dest.classList.remove('reply-flash'), 1500)
      } else if (Number.isInteger(targetId) && targetId > 0) {
        const friend = dmId ?? conversation()
        if (friend) jumpToDm(friend, targetId)
        else {
          const rid = shownRoomId()
          if (rid) openMessage(rid, targetId)
        }
      }
      return
    }
    // On non-phone touch devices (tablets), a tap toggles the quick bar; on phones (`thumb`),
    // long-press opens the mobile bottom sheet (#menu.sheet) instead of overflowing .linebar.
    const line = target.closest<HTMLElement>('.lines > p[data-message]')
    if (line && line.parentElement === container && !target.closest('a, button, img, video, audio, textarea, .filecard, .mediacard, .invitecard, .linkcard') && (event as PointerEvent).pointerType !== 'mouse') {
      if (thumb) { acts.hidden = true; return }
      if (!acts.hidden && acts.dataset.line === line.dataset.message && acts.parentElement === container) acts.hidden = true
      else showActs(line, container, dmId)
    }
  }, listenOpts)
}

bindThreadInteractions(linesBox)

// The thread by keyboard: ↑ ↓ from line to line, R answers, E rewrites one's own, Escape back to writing.
linesBox.tabIndex = 0
linesBox.addEventListener('keydown', (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey || (event.target as Element).closest('textarea, input, button, a')) return
  const lines = [...linesBox.querySelectorAll<HTMLElement>(':scope > p[data-message]')]
  if (!lines.length) return
  const here = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('#lines > p[data-message]') ?? null
  const at = here ? lines.indexOf(here) : lines.length
  const go = (index: number): void => {
    const line = lines[Math.max(0, Math.min(lines.length - 1, index))]!
    line.tabIndex = -1
    line.focus({ preventScroll: true })
    line.scrollIntoView({ block: 'nearest' })
  }
  const id = here ? Number(here.dataset.message) : NaN
  if (event.key === 'ArrowUp') { event.preventDefault(); go(at - 1) }
  else if (event.key === 'ArrowDown') {
    event.preventDefault()
    if (here && at === lines.length - 1) $('#sayinput').focus()
    else go(at + 1)
  } else if ((event.key === 'r' || event.key === 'R') && here && !event.shiftKey) { event.preventDefault(); setReply(id); $('#sayinput').focus() }
  else if ((event.key === 'e' || event.key === 'E') && here && !event.shiftKey && lineRights(id)?.edit) { event.preventDefault(); startEdit(id) }
  else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); $('#sayinput').focus() }
})
/** A press on what covers a file: its spoiler lifted, or its description. True when it was one. */
export function pressAttachment(target: Element, event: Event): boolean {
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
