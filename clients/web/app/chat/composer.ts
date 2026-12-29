/** Writing: tag suggestions, drafts, long texts, the input and replies. */
import { type Channel, MESSAGE_MAX, PURGE_MAX, cleanMessageText, cleanTopic, parseDeleteCommand, replySnippet } from '../../../../shared/protocol'
import { canIn, PERM } from '../../../../shared/roles'
import {
  type ShortcodeMatch, type EmojiSuggestion, matchShortcodeQuery, suggestEmojis, applyEmojiSuggestion,
} from '../../../../shared/emoji-shortcodes'
import { isGroupId } from '../../../../shared/home'
import { suggestTyping, choose as chooseTag } from '../../../../shared/mentions'
import { icon } from '../../icons'
import { rooftopEmojiNode } from '../../runtime/emoji-sprites'
import { type ChatStyle, cleanChatStyle } from '../../../../shared/profiles'
import { lang, locale, t } from '../../words'
import { win } from '../../scene'
import { $, coreState, kept, make, net, norm, voice } from '../core'
import '../shell'
import {
  activeMessageStyle, activeProfileForContext, appliedAgentDraft, applyAgentDraft, boardBox, boardMode,
  buildChannelMentionIndex, channelMentionSlug, closeBoard, conversation, customEmojiImg, distFromBottom, drafts, DRAFTS, face, fold,
  friendsProfileState, home, iconButton, lastOwnLine, linesBox, listedRooms, mayEditTopic, me, myName, myRoom, navigationState,
  online, openBoard, paintDraftStyle, paintStyleButton, personOf, placeBoard, prepareOutgoingMessage, resolveAvatarUrl, roomMembers, rooms,
  scrollToEnd, searchState, sendChannelTextWithE2ee, sendDmTextWithE2ee, sendStaged, showNoticeToast, shownRoomId, stage, startEdit, textTarget, thumb, tr, triggerAttachmentPick,
} from '../index'
import {
  computeComposerMaxHeight, computeLayoutViewportShrink, computeMobileKeyboardInset, computeViewportKeyboardHeight,
  detectHardwareKeyboard, isMobileKeyboardOpen, memorizedDrawerHeight,
  shouldDismissKeyboardOnLinesDrag, shouldEnterSend, shouldPinScrollOnKeyboardOpen, shouldResetOuterScroll,
} from './composer-helpers'

// ---- the names offered after « @ »: arrows to move, Tab or Enter to take one, Escape to close

let tagAt: { start: number; word: string } | null = null
let tagPick = 0
let tagFound: { name: string; online?: boolean }[] = []
let channelAt: { start: number; word: string } | null = null
let channelFound: Channel[] = []
let emojiAt: ShortcodeMatch | null = null
let emojiFound: EmojiSuggestion[] = []
let tagField: HTMLTextAreaElement | null = null
function matchChannelQuery(value: string, cursor: number): { start: number; word: string } | null {
  const before = value.slice(0, cursor)
  const m = /(?:^|\s)#([^\s#]{0,100})$/u.exec(before)
  if (!m) return null
  return { start: cursor - m[1]!.length - 1, word: m[1]! }
}
function placeTagBox(input: HTMLTextAreaElement): void {
  const box = $('#tagbox')
  if (input.id === 'sayinput') {
    box.style.position = ''
    box.style.left = ''
    box.style.right = ''
    box.style.top = ''
    box.style.bottom = ''
    box.style.width = ''
    return
  }
  if (!input.isConnected) {
    closeTags()
    return
  }
  const rect = input.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) {
    closeTags()
    return
  }
  const width = Math.min(380, Math.max(280, rect.width || 320))
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
  box.style.position = 'fixed'
  box.style.left = `${left}px`
  box.style.right = 'auto'
  box.style.width = `${width}px`
  const spaceAbove = rect.top - 8
  const spaceBelow = window.innerHeight - rect.bottom - 26
  if (spaceAbove >= 220 || spaceAbove >= spaceBelow) {
    box.style.top = 'auto'
    box.style.bottom = `${Math.max(8, window.innerHeight - rect.top + 6)}px`
  } else {
    box.style.bottom = 'auto'
    box.style.top = `${Math.min(window.innerHeight - 120, rect.bottom + 24)}px`
  }
}
function repositionInlineTagBox(): void {
  const box = document.getElementById('tagbox')
  if (!box || box.hidden || !tagField || tagField.id === 'sayinput') return
  placeTagBox(tagField)
}
window.addEventListener('resize', repositionInlineTagBox)
document.getElementById('lines')?.addEventListener('scroll', repositionInlineTagBox, { passive: true })
export function closeTags(onlyIfField?: HTMLTextAreaElement): void {
  if (onlyIfField && tagField !== onlyIfField) return
  tagAt = null
  tagFound = []
  channelAt = null
  channelFound = []
  emojiAt = null
  emojiFound = []
  tagField = null
  const box = $('#tagbox')
  box.hidden = true
  box.style.position = ''
  box.style.left = ''
  box.style.right = ''
  box.style.top = ''
  box.style.bottom = ''
  box.style.width = ''
}
/** Grow the chat composer cleanly for multiline pastes and Shift+Enter, snapping back to one line when empty. */
// ---- one draft per room and per conversation: what is typed in Lobby stays in Lobby, and comes back with it.
function saveDrafts(): void {
  try { localStorage.setItem(DRAFTS, JSON.stringify(Object.fromEntries(drafts))) } catch { /* memory still has them */ }
}
/** What is in the field, kept for what is on screen. */
function keepDraft(): void {
  if (!navigationState.draftFor) return
  const value = $<HTMLTextAreaElement>('#sayinput').value
  if (value.trim()) drafts.set(navigationState.draftFor, value)
  else drafts.delete(navigationState.draftFor)
  saveDrafts()
}
/** Another room or conversation on screen: its own draft in the field. */
export function swapDraft(): void {
  const target = textTarget()
  if (target === navigationState.draftFor) return
  closeComposerDrawer()
  queueMicrotask(paintTooLong)
  const input = $<HTMLTextAreaElement>('#sayinput')
  // Words the agent got ready for the conversation now open belong to it, not to the one left.
  if (!appliedAgentDraft || input.value !== appliedAgentDraft) keepDraft()
  navigationState.draftFor = target
  input.value = drafts.get(target) ?? ''
  replyingTo = target ? (replyDrafts.get(target) ?? null) : null
  paintReplyBar()
  sizeSayInput()
  syncSendButton()
  const friend = conversation()
  if (friend) applyAgentDraft(friend)
}
// ---- words over MESSAGE_MAX: « 5 546 / 4 000 » and « Send as a text file », never cut without a word.
function paintTooLong(): void {
  const length = $<HTMLTextAreaElement>('#sayinput').value.length
  const over = length > MESSAGE_MAX
  const box = $('#saylong')
  if (box.hidden === !over && (!over || box.dataset.length === String(length))) return
  box.hidden = !over
  box.dataset.length = String(length)
  if (!over) return
  const number = new Intl.NumberFormat(locale)
  $('#saycount').textContent = `${number.format(length)} / ${number.format(MESSAGE_MAX)}`
  $('#saytxt').textContent = t.sendAsTextFile
}
$('#saytxt').addEventListener('click', () => {
  const input = $<HTMLTextAreaElement>('#sayinput')
  const text = input.value
  if (!text.trim()) return
  const reply = replyingTo && replyingTo.target === textTarget() ? replyingTo.id : undefined
  const quiet = replyQuiet()
  stage([new File([text], t.textFileName, { type: 'text/plain' })])
  if (!coreState.staged.length) return
  if (reply) setReply(null)
  input.value = ''
  keepDraft()
  paintTooLong()
  sizeSayInput()
  sendStaged('', reply, quiet)
})
export function sizeSayInput(): void {
  const input = $<HTMLTextAreaElement>('#sayinput')
  if (!input.value) {
    input.style.height = ''
    input.style.overflowY = 'hidden'
    $('#say').classList.remove('multiline')
    paintDraftStyle(input)
    return
  }
  input.style.height = '0px'
  const compact = win.classList.contains('compact')
  const isPhone = document.documentElement.classList.contains('phone')
  const min = isPhone ? 38 : 36
  const max = computeComposerMaxHeight({
    isCompact: compact,
    isPhone,
    viewportWidth: window.innerWidth,
    viewportHeight: window.visualViewport?.height ?? window.innerHeight,
  })
  const needed = input.scrollHeight
  const height = Math.max(min, Math.min(needed, max))
  input.style.height = `${height}px`
  input.style.overflowY = needed > max ? 'auto' : 'hidden'
  $('#say').classList.toggle('multiline', height > min + 4)
  paintDraftStyle(input)
}
/**
 * `@` candidate list (rooms AND group DMs): voice participants first, then recent writers,
 * then room members & friends (with real avatar, presence, and contextual badge), plus `@here` / `@everyone`.
 */
interface TagCandidate {
  id?: string
  name: string
  online?: boolean
  avatar?: string
  badge?: string
  badgeTone?: 'voice' | 'role'
  special?: 'here' | 'everyone'
  desc?: string
}
function taggable(): TagCandidate[] {
  const out: TagCandidate[] = []
  const seen = new Set<string>([norm(myName())])
  const conv = conversation()
  if (conv && isGroupId(conv)) {
    const grp = home.groups.get(conv)
    if (grp) {
      for (const m of grp.people) {
        if (m.id === home.me) continue
        const key = norm(m.name)
        if (!key || seen.has(key)) continue
        seen.add(key)
        const friend = home.friends.get(m.id)
        out.push({
          id: m.id,
          name: m.name,
          online: friend?.online ?? false,
          avatar: resolveAvatarUrl(friend?.avatar ?? m.avatar, 'home'),
        })
      }
    }
    out.push(
      { name: 'here', online: true, special: 'here', desc: tr('Notifie les membres en ligne', 'Notify online members') },
      { name: 'everyone', online: true, special: 'everyone', desc: tr('Notifie tout le groupe', 'Notify everyone in this group') },
    )
    return out
  }
  const banned = new Set([...net.members.values()].filter((m) => m.banned).map((m) => norm(m.name)))
  const roomId = shownRoomId()
  const room = roomId ? rooms().find((one) => one.id === roomId) : undefined
  const activeCh = searchState.shownChannel ? net.channels.find((one) => one.id === searchState.shownChannel) : undefined
  const visitorList = room?.visitors ?? activeCh?.visitors
  const scopedVisitors = visitorList ? new Set(visitorList) : null
  if (scopedVisitors) {
    const ownerId = room?.owner ?? activeCh?.owner
    if (ownerId) scopedVisitors.add(ownerId)
    for (const mId of room?.mods ?? activeCh?.mods ?? []) scopedVisitors.add(mId)
  }
  const voiceMembers = [...net.members.values()].filter((m) => !m.left && !!m.voice?.channel)
  const voiceSet = new Set(voiceMembers.map((m) => m.id))
  const add = (one: { id?: string; name: string; online?: boolean; banned?: boolean; avatar?: string; source?: 'server' | 'home' }): void => {
    const key = norm(one.name)
    if (!one.name || one.id === net.me || one.banned || banned.has(key) || seen.has(key)) return
    if (scopedVisitors && (!one.id || !scopedVisitors.has(one.id))) return
    seen.add(key)
    const inVoice = Boolean(one.id && voiceSet.has(one.id))
    const isOwner = Boolean(one.id && room?.owner === one.id)
    const isMod = Boolean(one.id && room?.mods?.includes(one.id))
    out.push({
      id: one.id,
      name: one.name,
      online: one.online,
      avatar: resolveAvatarUrl(one.avatar, one.source ?? 'server'),
      ...(inVoice
        ? { badge: tr('En vocal', 'In voice'), badgeTone: 'voice' as const }
        : isOwner
          ? { badge: tr('Hôte', 'Host'), badgeTone: 'role' as const }
          : isMod
            ? { badge: 'Mod', badgeTone: 'role' as const }
            : {}),
    })
  }
  if (voice.channel) for (const m of roomMembers(voice.channel).sort((a, b) => a.name.localeCompare(b.name, lang))) add(m)
  for (const m of voiceMembers.sort((a, b) => a.name.localeCompare(b.name, lang))) add(m)
  const isPrivate = net.info?.open !== true
  if (searchState.shownChannel) {
    const lines = net.log(searchState.shownChannel).messages
    for (let i = lines.length - 1, n = 0; i >= 0 && n < 200; i -= 1, n += 1) {
      const line = lines[i]!
      if (line.wizz || line.sound || line.event || line.author.startsWith('hook:')) continue
      const mem = net.members.get(line.author)
      if (isPrivate && (!mem || mem.left || mem.banned)) continue
      if (scopedVisitors && line.author) scopedVisitors.add(line.author)
      add(mem ?? { id: line.author, name: line.name })
    }
  }
  for (const m of [...net.members.values()]
    .filter((one) => !one.left && !room?.bans?.includes(one.id) && (!scopedVisitors || scopedVisitors.has(one.id)))
    .sort((a, b) => Number(!!b.online) - Number(!!a.online) || a.name.localeCompare(b.name, lang))) {
    add(m)
  }
  if (!scopedVisitors && !isPrivate) {
    const byName = new Map([...net.members.values()].map((m) => [norm(m.name), m]))
    for (const friend of [...home.friends.values()].filter((f) => !f.official).sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name, lang))) {
      const existing = byName.get(norm(friend.name))
      add(existing ?? { name: friend.name, online: friend.online, avatar: friend.avatar ?? undefined, source: 'home' })
    }
  }
  out.push(
    { name: 'here', online: true, special: 'here', desc: tr('Notifie les personnes en ligne dans ce salon', 'Notify online people in this room') },
    { name: 'everyone', online: true, special: 'everyone', desc: tr('Notifie tout le monde dans ce salon', 'Notify everyone in this room') },
  )
  return out
}
function paintTags(input: HTMLTextAreaElement = $<HTMLTextAreaElement>('#sayinput')): void {
  if (!input.isConnected) { closeTags(); return }
  tagField = input
  const conv = conversation()
  const cursor = input.selectionStart ?? input.value.length
  const canTag = Boolean(input.value.includes('@') && ((online() && !conv && searchState.shownChannel) || (conv && isGroupId(conv))))
  const all = canTag ? taggable() : []
  const typed = canTag ? suggestTyping(input.value, cursor, all, Math.max(10, all.length)) : null
  tagAt = typed?.at ?? null
  if (typed) {
    const specials = (typed.found as TagCandidate[]).filter((c) => !!c.special)
    const members = (typed.found as TagCandidate[]).filter((c) => !c.special).slice(0, Math.max(0, 8 - specials.length))
    tagFound = [...members, ...specials]
  } else {
    tagFound = []
  }
  const box = $('#tagbox')
  if (tagFound.length) {
    channelAt = null
    channelFound = []
    emojiAt = null
    emojiFound = []
    tagPick = Math.min(tagPick, tagFound.length - 1)
    const head = make('div', 'tagbox-head')
    head.append(
      make('span', 'tagbox-title', tagAt?.word ? `${tr('Membres', 'Members')} · @${tagAt.word}` : tr('Mentionner quelqu’un', 'Mention someone')),
      make('span', 'tagbox-hint', tr('↑↓ · Tab / Entrée', '↑↓ · Tab / Enter')),
    )
    const rows = (tagFound as TagCandidate[]).map((member, i) => {
      const row = make('button', `${i === tagPick ? 'on ' : ''}b b-row b-sm tagbox-item${member.special ? ' special' : ''}`)
      row.type = 'button'
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', String(i === tagPick))
      if (member.special) {
        row.append(make('span', 'tagbox-at-ico', '@'))
        const copy = make('span', 'tagbox-copy')
        copy.append(make('b', '', `@${member.name}`), make('small', '', member.desc ?? ''))
        row.append(copy)
      } else {
        const avWrap = make('span', 'tagbox-ava-wrap')
        avWrap.append(face(member.name, member.avatar, 'round'), make('i', member.online ? 'tagbox-dot live' : 'tagbox-dot'))
        const copy = make('span', 'tagbox-copy')
        copy.append(make('b', '', member.name))
        row.append(avWrap, copy)
        if (member.badge) row.append(make('span', `tagbox-badge ${member.badgeTone ?? ''}`, member.badge))
      }
      // Taken before the field loses its focus.
      row.addEventListener('mousedown', (event) => { event.preventDefault(); takeTag(i, input) })
      return row
    })
    box.replaceChildren(head, ...rows)
    placeTagBox(input)
    box.hidden = false
    return
  }

  // `#channel` autocomplete in server rooms (standalone text first, then voice)
  const chMatch = !conv && online() && searchState.shownChannel && !input.disabled && !input.readOnly && input.value.includes('#')
    ? matchChannelQuery(input.value, cursor)
    : null
  channelAt = chMatch
  if (chMatch) {
    const q = fold(chMatch.word)
    const qSpace = q.replace(/-/g, ' ')
    const chIndex = buildChannelMentionIndex()
    const prefix: Channel[] = []
    const inner: Channel[] = []
    for (const ch of listedRooms()) {
      const slug = channelMentionSlug(ch.name)
      if (!slug || chIndex.resolve(slug)?.id !== ch.id) continue
      const nameF = fold(norm(ch.name))
      const slugF = fold(slug)
      if (!q || nameF.startsWith(q) || slugF.startsWith(q) || nameF.startsWith(qSpace)) prefix.push(ch)
      else if (nameF.includes(q) || slugF.includes(q) || nameF.includes(qSpace)) inner.push(ch)
    }
    channelFound = [...prefix, ...inner].slice(0, 10)
  } else {
    channelFound = []
  }
  if (channelFound.length) {
    emojiAt = null
    emojiFound = []
    tagPick = Math.min(tagPick, channelFound.length - 1)
    const head = make('div', 'tagbox-head')
    head.append(
      make('span', 'tagbox-title', channelAt?.word ? `${tr('Salons', 'Channels')} · #${channelAt.word}` : tr('Salons', 'Channels')),
      make('span', 'tagbox-hint', tr('↑↓ · Tab / Entrée', '↑↓ · Tab / Enter')),
    )
    const rows = channelFound.map((ch, i) => {
      const row = make('button', `${i === tagPick ? 'on ' : ''}b b-row b-sm tagbox-item tagbox-emoji-item`)
      row.type = 'button'
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', String(i === tagPick))
      const ico = make('span', 'tagbox-ch-ico')
      ico.innerHTML = icon(ch.kind === 'voice' ? 'volume-2' : 'hash')
      const copy = make('span', 'tagbox-copy')
      copy.append(make('b', '', ch.name))
      row.append(ico, copy)
      row.addEventListener('mousedown', (event) => { event.preventDefault(); takeTag(i, input) })
      return row
    })
    box.replaceChildren(head, ...rows)
    placeTagBox(input)
    box.hidden = false
    return
  }

  // Fallback to `:shortcode:` emoji autocomplete (custom server emojis first, then standard Unicode)
  const scMatch = matchShortcodeQuery(input.value, cursor)
  const serverEmojis = online() && !conv ? net.emojis : []
  const scSuggestions = scMatch ? suggestEmojis(scMatch.query, serverEmojis, 10) : []
  emojiAt = scMatch
  emojiFound = scSuggestions
  if (!emojiFound.length) { closeTags(); return }
  tagPick = Math.min(tagPick, emojiFound.length - 1)
  const head = make('div', 'tagbox-head')
  head.append(
    make('span', 'tagbox-title', `:${scMatch!.query}`),
    make('span', 'tagbox-hint', tr('↑↓ · Tab / Entrée', '↑↓ · Tab / Enter')),
  )
  const rows = emojiFound.map((sugg, i) => {
    const row = make('button', `${i === tagPick ? 'on ' : ''}b b-row b-sm tagbox-item tagbox-emoji-item`)
    row.type = 'button'
    row.setAttribute('role', 'option')
    row.setAttribute('aria-selected', String(i === tagPick))
    if (sugg.kind === 'custom') {
      row.append(customEmojiImg(sugg.emoji, 'tagbox-emoji-img'))
      const copy = make('span', 'tagbox-copy')
      copy.append(make('b', '', `:${sugg.code}:`))
      row.append(copy, make('span', 'tagbox-badge', tr('Serveur', 'Server')))
    } else {
      const glyphWrap = make('span', 'tagbox-emoji-glyph')
      glyphWrap.append(rooftopEmojiNode(sugg.glyph, 'tagbox-emoji-img'))
      row.append(glyphWrap)
      const copy = make('span', 'tagbox-copy')
      copy.append(make('b', '', `:${sugg.code}:`))
      row.append(copy)
    }
    row.addEventListener('mousedown', (event) => { event.preventDefault(); takeTag(i, input) })
    return row
  })
  box.replaceChildren(head, ...rows)
  placeTagBox(input)
  box.hidden = false
}
function finishTagInsert(input: HTMLTextAreaElement): void {
  closeTags()
  if (input.id === 'sayinput') {
    keepDraft()
    paintTooLong()
    sizeSayInput()
    syncSendButton()
  } else {
    input.style.height = 'auto'
    input.style.height = `${input.scrollHeight}px`
  }
}
function takeTag(i: number, target?: HTMLTextAreaElement): void {
  const input = target ?? tagField ?? $<HTMLTextAreaElement>('#sayinput')
  if (!input.isConnected) { closeTags(); return }
  if (tagAt && tagFound[i]) {
    const member = tagFound[i]!
    const done = chooseTag(input.value, tagAt, member.name)
    input.value = done.value
    input.setSelectionRange(done.caret, done.caret)
    finishTagInsert(input)
    return
  }
  if (channelAt && channelFound[i]) {
    const ch = channelFound[i]!
    const slug = channelMentionSlug(ch.name)
    const head = `${input.value.slice(0, channelAt.start)}#${slug} `
    const afterIdx = Math.min(input.value.length, channelAt.start + 1 + channelAt.word.length)
    const rawTail = input.value.slice(afterIdx)
    const tail = rawTail.startsWith(' ') ? rawTail.slice(1) : rawTail
    input.value = `${head}${tail}`
    input.setSelectionRange(head.length, head.length)
    finishTagInsert(input)
    return
  }
  if (emojiAt && emojiFound[i]) {
    const done = applyEmojiSuggestion(input.value, emojiAt, emojiFound[i]!)
    input.value = done.text
    input.setSelectionRange(done.cursor, done.cursor)
    finishTagInsert(input)
  }
}
/** Refresh `@mention` / `#channel` / `:emoji:` autocomplete for an inline message edit textarea. */
export function updateInlineEditTags(field: HTMLTextAreaElement, resetPick = false): void {
  if (resetPick) tagPick = 0
  paintTags(field)
}
/** Handle autocomplete navigation / completion / dismiss keys inside an inline message edit textarea. */
export function handleInlineEditTagKeydown(ke: KeyboardEvent, field: HTMLTextAreaElement): boolean {
  const key = ke.key
  if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'Home' || key === 'End') {
    setTimeout(() => paintTags(field))
    return false
  }
  const acCount = tagField === field ? (tagFound.length || channelFound.length || emojiFound.length) : 0
  if (acCount) {
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      ke.preventDefault()
      tagPick = (tagPick + (key === 'ArrowDown' ? 1 : acCount - 1)) % acCount
      paintTags(field)
      return true
    }
    if (key === 'Tab' || (key === 'Enter' && !ke.shiftKey && !ke.altKey && !ke.ctrlKey && !ke.metaKey && !ke.isComposing)) {
      ke.preventDefault()
      takeTag(tagPick, field)
      return true
    }
    if (key === 'Escape') {
      ke.preventDefault()
      ke.stopPropagation()
      closeTags()
      return true
    }
  } else if (key === 'ArrowUp' || key === 'ArrowDown') {
    setTimeout(() => paintTags(field))
  }
  return false
}
export function syncSendButton(): void {
  const btn = document.getElementById('sendbutton') as HTMLButtonElement | null
  if (!btn) return
  const input = document.getElementById('sayinput') as HTMLTextAreaElement | null
  const ready = Boolean(input?.value.trim() || coreState.staged.length)
  btn.disabled = !ready
  btn.classList.toggle('ready', ready)
  document.getElementById('say')?.classList.toggle('has-content', ready)
}

function isTextInputEl(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false
  if (el.isContentEditable) return true
  if (el.tagName === 'TEXTAREA') return true
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type.toLowerCase()
    return !['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'file', 'color', 'hidden', 'image'].includes(type)
  }
  return false
}

let lastKbOpen = false
let memorizedKbHeight = 0
let physicalKeySeen = false
let composerDrawerOpen = false
const baselineHeightByWidth = new Map<number, number>()

function sampleBaselineHeight(innerWidth: number, innerHeight: number): number {
  const w = Math.round(innerWidth)
  const h = Math.round(innerHeight)
  if (w <= 0 || h <= 0) return Math.max(0, h)
  if (!thumb) return h
  // On touch devices, the full keyboard-closed height at a given width is the maximum height observed.
  const prev = baselineHeightByWidth.get(w) ?? 0
  const next = Math.max(prev, h)
  baselineHeightByWidth.set(w, next)
  return next
}

function currentLayoutShrink(): number {
  if (!thumb) return 0
  const vv = window.visualViewport
  if (vv && vv.scale > 1.05) return 0
  const base = baselineHeightByWidth.get(Math.round(window.innerWidth)) ?? window.innerHeight
  return computeLayoutViewportShrink(base, window.innerHeight)
}

function resetOuterScroll(kbOpenNow = lastKbOpen, layoutShrinkNow = currentLayoutShrink()): void {
  const activeEl = document.activeElement
  const vv = window.visualViewport
  if (!shouldResetOuterScroll({
    compact: win.classList.contains('compact'),
    vvScale: vv?.scale ?? 1,
    kbOpen: kbOpenNow,
    focused: isTextInputEl(activeEl),
    activeInputId: activeEl?.id ?? '',
    layoutShrink: layoutShrinkNow,
  })) {
    return
  }
  if (window.scrollY !== 0 || window.scrollX !== 0 || (vv && (vv.offsetTop > 0 || vv.offsetLeft > 0))) {
    window.scrollTo(0, 0)
  }
}

function isHardwareKbNow(): boolean {
  const vv = window.visualViewport
  const vpKb = vv ? computeViewportKeyboardHeight(window.innerHeight, vv.height, vv.scale) : 0
  const shrink = currentLayoutShrink()
  return detectHardwareKeyboard({
    isTouch: thumb,
    viewportKbHeight: Math.max(vpKb, shrink),
    physicalKeySeen,
  })
}

function syncEnterKeyHint(): void {
  const input = document.getElementById('sayinput') as HTMLTextAreaElement | null
  if (!input) return
  input.setAttribute('enterkeyhint', isHardwareKbNow() ? 'send' : 'enter')
}

export function closeComposerDrawer(): boolean {
  if (!composerDrawerOpen) return false
  composerDrawerOpen = false
  const drawer = document.getElementById('composerdrawer')
  if (drawer) {
    drawer.hidden = true
    drawer.classList.remove('popover')
  }
  const plus = document.getElementById('composerplus')
  if (plus) {
    plus.classList.remove('on')
    plus.setAttribute('aria-expanded', 'false')
  }
  win.classList.remove('drawer-open')
  return true
}

function triggerPhotoPick(): void {
  const input = document.getElementById('picture') as HTMLInputElement | null
  if (!input) return
  input.accept = 'image/*,video/*'
  input.value = ''
  input.multiple = true
  input.onchange = () => {
    stage([...(input.files ?? [])])
    input.multiple = false
    if (!document.documentElement.classList.contains('phone')) document.getElementById('sayinput')?.focus()
  }
  input.click()
}

function paintComposerDrawer(): void {
  const drawer = document.getElementById('composerdrawer')
  if (!drawer) return
  const isCompact = win.classList.contains('compact')
  drawer.classList.toggle('popover', !isCompact)
  const items: Array<{ id: string; glyph?: string; textGlyph?: string; label: string; run: () => void }> = [
    { id: 'photos', glyph: 'image-plus', label: tr('Photos & vidéos', 'Photos & videos'), run: () => { closeComposerDrawer(); triggerPhotoPick() } },
    { id: 'file', glyph: 'paperclip', label: tr('Fichier', 'File'), run: () => { closeComposerDrawer(); triggerAttachmentPick() } },
    { id: 'gif', glyph: 'gif', label: 'GIF', run: () => { closeComposerDrawer(); openBoard('gif', 0, document.getElementById('composerplus')) } },
  ]
  const styleBtn = document.getElementById('stylebutton') as HTMLButtonElement | null
  if (styleBtn && !styleBtn.hidden) {
    items.push({ id: 'style', textGlyph: 'Aa', label: tr('Style', 'Style'), run: () => { closeComposerDrawer(); styleBtn.click() } })
  }
  const soundBtn = document.getElementById('soundbutton') as HTMLButtonElement | null
  if (soundBtn && !soundBtn.hidden) {
    items.push({ id: 'sound', glyph: 'music', label: tr('Sons', 'Sounds'), run: () => { closeComposerDrawer(); openBoard('sound', 0, document.getElementById('composerplus')) } })
  }
  const wizzBtn = document.getElementById('wizz') as HTMLButtonElement | null
  if (wizzBtn && !wizzBtn.hidden) {
    items.push({ id: 'wizz', glyph: 'zap', label: 'Wizz', run: () => { closeComposerDrawer(); wizzBtn.click() } })
  }
  const trBtn = document.getElementById('translatebutton') as HTMLButtonElement | null
  if (trBtn && !trBtn.hidden) {
    items.push({ id: 'translate', glyph: 'globe', label: tr('Traduire', 'Translate'), run: () => { closeComposerDrawer(); trBtn.click() } })
  }
  const nodes = items.map((item) => {
    const btn = make('button', 'b composer-drawer-item') as HTMLButtonElement
    btn.type = 'button'
    btn.dataset.drawerAction = item.id
    const ico = make('span', 'cd-ic')
    if (item.glyph) ico.innerHTML = icon(item.glyph)
    else ico.textContent = item.textGlyph ?? ''
    btn.append(ico, make('span', 'cd-lbl', item.label))
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      item.run()
    })
    return btn
  })
  drawer.replaceChildren(...nodes)
}

function openComposerDrawer(): void {
  if (boardMode) closeBoard()
  closeTags()
  composerDrawerOpen = true
  const drawer = document.getElementById('composerdrawer')
  const plus = document.getElementById('composerplus')
  paintComposerDrawer()
  if (drawer) drawer.hidden = false
  if (plus) {
    plus.classList.add('on')
    plus.setAttribute('aria-expanded', 'true')
  }
  const isCompact = win.classList.contains('compact')
  win.classList.toggle('drawer-open', isCompact)
  if (isCompact) {
    const input = document.getElementById('sayinput') as HTMLTextAreaElement | null
    if (document.activeElement === input) input?.blur()
  }
}

document.getElementById('composerplus')?.addEventListener('click', (ev) => {
  ev.stopPropagation()
  if (composerDrawerOpen) closeComposerDrawer()
  else openComposerDrawer()
})

document.addEventListener('click', (ev) => {
  if (!composerDrawerOpen) return
  const target = ev.target as Element | null
  if (target?.closest('#composerdrawer, #composerplus')) return
  closeComposerDrawer()
})

let lastKbInsetPx = 0
let wasNearBottomOnFocus = false
let kbPinTimers: ReturnType<typeof setTimeout>[] = []

function cancelKbScrollPin(): void {
  if (!kbPinTimers.length) return
  for (const id of kbPinTimers) clearTimeout(id)
  kbPinTimers = []
}

function scheduleKbScrollPin(): void {
  cancelKbScrollPin()
  searchState.atTheEnd = true
  const pin = (): void => {
    if (!searchState.atTheEnd) return
    const box = document.getElementById('lines')
    if (box && box.scrollHeight > box.clientHeight) box.scrollTop = box.scrollHeight
  }
  requestAnimationFrame(pin)
  // Re-pin across keyboard opening transitions so the newest messages stay above the composer.
  for (const delay of [90, 200, 340]) {
    kbPinTimers.push(setTimeout(pin, delay))
  }
}

function syncMobileKeyboard(): void {
  const compact = win.classList.contains('compact')
  const vv = window.visualViewport
  const vpKb = vv ? computeViewportKeyboardHeight(window.innerHeight, vv.height, vv.scale) : 0
  const activeEl = document.activeElement
  const focused = isTextInputEl(activeEl)
  const baselineH = sampleBaselineHeight(window.innerWidth, window.innerHeight)
  const layoutShrink = !thumb || (vv && vv.scale > 1.05) ? 0 : computeLayoutViewportShrink(baselineH, window.innerHeight)
  const kb = Math.max(
    vpKb > 80 ? vpKb : 0,
    thumb && focused && layoutShrink > 100 ? layoutShrink : 0,
  )
  const kbActive = vpKb > 80 || (thumb && focused && layoutShrink > 100)
  if (kbActive && kb >= 140) memorizedKbHeight = kb
  const drawerPx = memorizedDrawerHeight(memorizedKbHeight, baselineH)
  document.documentElement.style.setProperty('--kb-height', `${drawerPx}px`)
  const insetPx = computeMobileKeyboardInset({
    viewportKbHeight: vpKb,
  })
  const kbOpen = isMobileKeyboardOpen({
    compact,
    viewportKbHeight: vpKb,
    layoutShrink,
    isTouch: thumb,
    focused,
    drawerOpen: composerDrawerOpen,
  })
  document.documentElement.style.setProperty('--kb-inset', insetPx > 0 ? `${insetPx}px` : '0px')
  win.classList.toggle('kb-open', kbOpen)
  win.classList.toggle('kb-lifted', kbOpen && insetPx > 0)
  // Keep fixed chat shell pinned to (0, 0) for #sayinput, shrinking viewports, and keyboard dismiss without
  // fighting iOS scroll-to-reveal for non-composer fields on non-shrinking viewports.
  resetOuterScroll(kbOpen, layoutShrink)
  syncEnterKeyHint()
  if (kbOpen && composerDrawerOpen && activeEl?.id === 'sayinput') closeComposerDrawer()
  if (boardMode && !boardBox.hidden) placeBoard()
  const openedOrGrew = (kbOpen && !lastKbOpen) || (kbOpen && insetPx > lastKbInsetPx)
  // Signing in on a phone held sideways: the button to press next shows above the keyboard, under the field.
  if (openedOrGrew && insetPx > 0 && activeEl?.closest('#door')) document.querySelector('#door form [type=submit]')?.scrollIntoView({ block: 'nearest' })
  if (openedOrGrew && activeEl?.id === 'sayinput') {
    const nearBottom = wasNearBottomOnFocus || shouldPinScrollOnKeyboardOpen(distFromBottom())
    if (nearBottom) scheduleKbScrollPin()
    wasNearBottomOnFocus = false
  } else if (!kbOpen) {
    cancelKbScrollPin()
  }
  lastKbOpen = kbOpen
  lastKbInsetPx = kbOpen ? insetPx : 0
}

window.visualViewport?.addEventListener('resize', () => {
  syncMobileKeyboard()
  sizeSayInput()
})
window.visualViewport?.addEventListener('scroll', syncMobileKeyboard)
window.addEventListener('resize', () => {
  syncMobileKeyboard()
  sizeSayInput()
})
window.addEventListener('scroll', () => resetOuterScroll(), { passive: true })
document.addEventListener('focusin', (event) => {
  const target = event.target as Element | null
  if (target?.id === 'sayinput') {
    wasNearBottomOnFocus = shouldPinScrollOnKeyboardOpen(distFromBottom())
    if (composerDrawerOpen) closeComposerDrawer()
  }
  if (isTextInputEl(target)) syncMobileKeyboard()
})
document.addEventListener('focusout', (event) => {
  const target = event.target as Element | null
  if (target?.id === 'sayinput') {
    wasNearBottomOnFocus = false
    cancelKbScrollPin()
  }
  if (isTextInputEl(target)) setTimeout(syncMobileKeyboard, 60)
})
syncMobileKeyboard()

// Touch drag-down into the composer/keyboard edge (or pull-down at top edge) dismisses open mobile keyboard / `+` drawer,
// without ever interrupting normal upward scrolling through chat history on iOS/Android.
let dismissDragStartX = 0
let dismissDragStartY = 0
let dismissDragStartScrollTop = 0
let dismissDragLinesBottom = 0
let dismissDragActive = false
linesBox.addEventListener('wheel', cancelKbScrollPin, { passive: true })
linesBox.addEventListener('touchstart', (ev) => {
  cancelKbScrollPin()
  if (ev.touches.length !== 1 || !win.classList.contains('compact')) { dismissDragActive = false; return }
  if (!lastKbOpen && !composerDrawerOpen) { dismissDragActive = false; return }
  const pt = ev.touches[0]!
  dismissDragStartX = pt.clientX
  dismissDragStartY = pt.clientY
  dismissDragStartScrollTop = linesBox.scrollTop
  dismissDragLinesBottom = linesBox.getBoundingClientRect().bottom
  dismissDragActive = true
}, { passive: true })
linesBox.addEventListener('touchmove', (ev) => {
  if (!dismissDragActive || ev.touches.length !== 1) return
  const pt = ev.touches[0]!
  if (shouldDismissKeyboardOnLinesDrag({
    dy: pt.clientY - dismissDragStartY,
    dx: pt.clientX - dismissDragStartX,
    startScrollTop: dismissDragStartScrollTop,
    pointerY: pt.clientY,
    linesBottom: dismissDragLinesBottom,
  })) {
    dismissDragActive = false
    if (composerDrawerOpen) closeComposerDrawer()
    if (document.activeElement instanceof HTMLElement && isTextInputEl(document.activeElement)) {
      document.activeElement.blur()
    }
  }
}, { passive: true })
linesBox.addEventListener('touchend', () => { dismissDragActive = false }, { passive: true })
linesBox.addEventListener('touchcancel', () => { dismissDragActive = false }, { passive: true })

$('#sayinput').addEventListener('focus', syncMobileKeyboard)
$('#sayinput').addEventListener('input', () => {
  keepDraft()
  paintTooLong()
  sizeSayInput()
  syncSendButton()
  tagPick = 0
  paintTags()
  if (!$<HTMLTextAreaElement>('#sayinput').value.trim()) return
  const friend = conversation()
  if (friend) home.writing(friend)
  else if (searchState.shownChannel) net.writing(searchState.shownChannel)
})
$('#sayinput').addEventListener('click', () => paintTags())
$('#sayinput').addEventListener('blur', () => {
  closeTags($<HTMLTextAreaElement>('#sayinput'))
  setTimeout(syncMobileKeyboard, 60)
})
$('#sayinput').addEventListener('keydown', (event) => {
  const ke = event as KeyboardEvent
  const key = ke.key
  if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'Home' || key === 'End') { setTimeout(() => paintTags()); return }
  const acCount = tagField === document.getElementById('sayinput') ? (tagFound.length || channelFound.length || emojiFound.length) : 0
  if (acCount) {
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      ke.preventDefault()
      tagPick = (tagPick + (key === 'ArrowDown' ? 1 : acCount - 1)) % acCount
      paintTags()
    } else if (key === 'Tab' || key === 'Enter') {
      ke.preventDefault()
      takeTag(tagPick)
    } else if (key === 'Escape') {
      ke.preventDefault()
      ke.stopPropagation()
      closeTags()
    }
    return
  }
  // Arrow Up in an empty field rewrites one's last line.
  if (key === 'ArrowUp' && !ke.shiftKey && !ke.altKey && !ke.ctrlKey && !ke.metaKey && !$<HTMLTextAreaElement>('#sayinput').value && !coreState.staged.length) {
    const last = lastOwnLine()
    if (last !== null) { ke.preventDefault(); startEdit(last); return }
  }
  if (key === 'ArrowUp' || key === 'ArrowDown') { setTimeout(() => paintTags()); return }
  if (key === 'Escape' && replyingTo) {
    ke.preventDefault()
    ke.stopPropagation()
    setReply(null)
    return
  }
  // Expressive formatting shortcuts in composer: Ctrl/Cmd + B / I / U
  if ((ke.ctrlKey || ke.metaKey) && !ke.altKey && !ke.shiftKey && !ke.isComposing) {
    const low = key.toLowerCase()
    if (low === 'b' || low === 'i' || low === 'u') {
      ke.preventDefault()
      const prof = activeProfileForContext(!!conversation())
      const cur: ChatStyle = { ...(activeMessageStyle(prof) ?? {}) }
      if (low === 'b') cur.bold = !cur.bold
      else if (low === 'i') cur.italic = !cur.italic
      else cur.underline = !cur.underline
      friendsProfileState.composerStyleOverride = cleanChatStyle(cur) ?? null
      paintStyleButton()
      return
    }
  }
  // Track Bluetooth/iPad hardware keyboard presence when modifier or arrow keys arrive without software IME.
  if (thumb && (ke.shiftKey || ke.ctrlKey || ke.metaKey || ke.altKey || key === 'Tab' || key.startsWith('Arrow'))) {
    physicalKeySeen = true
    syncEnterKeyHint()
  }
  // Desktop & hardware Bluetooth keyboards: Enter sends, Shift+Enter inserts a newline.
  // Touch mobile software keyboards: Return inserts a newline cleanly; only the Send button sends.
  if (key === 'Enter' && shouldEnterSend({
    isTouch: thumb,
    hardwareKeyboard: isHardwareKbNow(),
    shiftKey: ke.shiftKey,
    altKey: ke.altKey,
    ctrlKey: ke.ctrlKey,
    metaKey: ke.metaKey,
    isComposing: ke.isComposing,
    keyCode: ke.keyCode,
  })) {
    ke.preventDefault()
    $<HTMLFormElement>('#say').requestSubmit()
  }
})

// Keep the iOS software keyboard open when tapping the Send button so multi-message chat flows seamlessly.
document.getElementById('sendbutton')?.addEventListener('pointerdown', (event) => {
  if (document.activeElement === document.getElementById('sayinput')) event.preventDefault()
})

$('#say').addEventListener('click', (event) => {
  if (!(event.target as Element).closest('button, .tagbox')) $<HTMLTextAreaElement>('#sayinput').focus()
})
$('#say').addEventListener('submit', (event) => {
  event.preventDefault()
  const input = $<HTMLTextAreaElement>('#sayinput')
  const text = cleanMessageText(input.value)
  const friend = conversation()
  if (!coreState.staged.length && !friend && online() && /^\/topic(?:\s|$)/i.test(text)) {
    const target = rooms().find((r) => r.id === searchState.readRoom) ?? myRoom()
    if (target && mayEditTopic(target)) {
      const arg = text.replace(/^\/topic\s*/i, '').trim()
      net.send({ t: 'topic', channel: target.id, topic: arg === '-' ? '' : cleanTopic(arg) })
    }
    input.value = ''
    keepDraft()
    sizeSayInput()
    return
  }
  // `/delete N`: the channel's last N messages, for whoever may manage messages there (the server checks it too).
  const purge = !coreState.staged.length && !friend && online() && searchState.shownChannel ? parseDeleteCommand(text) : null
  if (purge !== null) {
    const channel = net.channels.find((one) => one.id === searchState.shownChannel)
    if (!purge) showNoticeToast(tr(`Écris /delete suivi d’un nombre de 1 à ${PURGE_MAX}.`, `Type /delete and a number from 1 to ${PURGE_MAX}.`), 'warn')
    else if (!channel || !canIn(me(), channel, PERM.MANAGE_MESSAGES, net.roles)) showNoticeToast(tr('Tu ne peux pas effacer de messages ici.', 'You cannot delete messages here.'), 'warn')
    else net.send({ t: 'purge', channel: channel.id, count: purge })
    input.value = ''
    keepDraft()
    sizeSayInput()
    return
  }
  const reply = replyingTo && replyingTo.target === textTarget() ? replyingTo.id : undefined
  const quiet = replyQuiet()
  // Too long to go as words: the counter says so, and the field keeps every word.
  if (text.length > MESSAGE_MAX) { paintTooLong(); $('#saylong').classList.remove('shake'); void $('#saylong').offsetWidth; $('#saylong').classList.add('shake'); return }
  if (coreState.staged.length) {
    if (reply) setReply(null)
    sendStaged(text, reply, quiet)
    input.value = ''
    keepDraft()
    sizeSayInput()
    syncSendButton()
    return
  }
  if (text && friend) {
    const savedReply = replyingTo && replyingTo.target === textTarget() ? { ...replyingTo } : null
    if (reply) setReply(null)
    const out = prepareOutgoingMessage(text, true)
    const restoreDm = (): boolean => {
      if (conversation() === friend && !input.value) {
        input.value = text
        if (savedReply) restoreReplyDraft(savedReply)
        keepDraft()
        sizeSayInput()
        syncSendButton()
        return true
      }
      // Preserve unsent text under the original DM draft key so switching views never drops it.
      const dmDraftKey = `dm:${friend}`
      if (!drafts.get(dmDraftKey)) {
        drafts.set(dmDraftKey, text)
        saveDrafts()
      }
      return false
    }
    const ac = new AbortController()
    let sendTimer: ReturnType<typeof setTimeout> | null = null
    const guardedDm = Promise.race<boolean>([
      sendDmTextWithE2ee(friend, out.text, reply, out.persona, ac.signal).finally(() => {
        if (sendTimer) { clearTimeout(sendTimer); sendTimer = null }
      }),
      new Promise<boolean>((resolve) => {
        sendTimer = setTimeout(() => { sendTimer = null; ac.abort(); resolve(false) }, 15_000)
      }),
    ])
    void guardedDm
      .then((ok) => {
        if (!ok) {
          restoreDm()
          showNoticeToast(
            tr('Message non envoyé (session chiffrée indisponible).', 'Message not sent (encrypted session unavailable).'),
            'warn',
          )
        }
      })
      .catch(() => {
        restoreDm()
        showNoticeToast(tr('Envoi bloqué pour éviter une rétrogradation non chiffrée.', 'Send blocked to prevent an unencrypted downgrade.'), 'warn')
      })
  } else if (text && searchState.shownChannel) {
    const ch = searchState.shownChannel
    const savedReply = replyingTo && replyingTo.target === textTarget() ? { ...replyingTo } : null
    if (reply) setReply(null)
    const out = prepareOutgoingMessage(text, false)
    const restoreCh = (): boolean => {
      if (searchState.shownChannel === ch && !input.value) {
        input.value = text
        if (savedReply) restoreReplyDraft(savedReply)
        keepDraft()
        sizeSayInput()
        syncSendButton()
        return true
      }
      // Preserve unsent text under the canonical `room:${id}` draft key (matching `textTarget()`) so switching rooms never drops it.
      const chDraftKey = `room:${ch}`
      if (!drafts.get(chDraftKey)) {
        drafts.set(chDraftKey, text)
        saveDrafts()
      }
      return false
    }
    const ac = new AbortController()
    let sendTimer: ReturnType<typeof setTimeout> | null = null
    const guardedCh = Promise.race<boolean>([
      sendChannelTextWithE2ee(ch, out.text, reply, quiet, out.persona, ac.signal).finally(() => {
        if (sendTimer) { clearTimeout(sendTimer); sendTimer = null }
      }),
      new Promise<boolean>((resolve) => {
        sendTimer = setTimeout(() => { sendTimer = null; ac.abort(); resolve(false) }, 15_000)
      }),
    ])
    void guardedCh
      .then((ok) => {
        if (!ok) {
          restoreCh()
          showNoticeToast(
            tr('Message non envoyé dans le salon chiffré.', 'Message not sent in encrypted channel.'),
            'warn',
          )
        }
      })
      .catch(() => {
        restoreCh()
        showNoticeToast(tr('Envoi dans le salon chiffré impossible.', 'Could not send to encrypted channel.'), 'warn')
      })
  }
  input.value = ''
  keepDraft()
  sizeSayInput()
  syncSendButton()
  scrollToEnd()
})

// ---- replying to a specific message: shown above #say until sent, cancelled, or conversation switches (preserved per room/DM)
export type ReplyDraft = { target: string; id: number; name: string; text: string; author?: string; quiet?: boolean }
const replyDrafts = new Map<string, ReplyDraft>()
export let replyingTo: ReplyDraft | null = null
/** The reply being written does not tell the one it answers: « @ prévenir » turned off. Read with the reply's id. */
export const replyQuiet = (): boolean => !!replyingTo && replyingTo.target === textTarget() && !!replyingTo.quiet
export function restoreReplyDraft(draft: ReplyDraft): void {
  if (draft.target !== textTarget()) return
  replyingTo = { ...draft }
  replyDrafts.set(draft.target, replyingTo)
  paintReplyBar()
}
export function setReply(messageId: number | null): void {
  const curTarget = textTarget()
  if (!messageId) {
    if (replyingTo) replyDrafts.delete(replyingTo.target)
    if (curTarget) replyDrafts.delete(curTarget)
    replyingTo = null
    paintReplyBar()
    if (!thumb) document.getElementById('sayinput')?.focus()
    return
  }
  const target = curTarget
  if (!target) return
  const friend = conversation()
  if (friend) {
    const note = home.talk(friend).notes.find((one) => one.id === messageId)
    if (!note || note.wizz || note.sound || note.call || note.system) return
    const peer = home.friends.get(friend)
    const name = note.persona?.name || (note.from === home.me ? (home.displayName || kept.get('rooftop.name') || t.you) : (peer?.displayName || peer?.name || personOf(note.from).name))
    replyingTo = { target, id: note.id, name, text: replySnippet(note.text, note.files) }
  } else if (searchState.shownChannel) {
    const msg = net.log(searchState.shownChannel).messages.find((one) => one.id === messageId)
    if (!msg) return
    replyingTo = { target, id: msg.id, name: msg.name, text: replySnippet(msg.text, msg.files), author: msg.author }
  } else return
  replyDrafts.set(target, replyingTo)
  paintReplyBar()
  const sayInput = $<HTMLTextAreaElement>('#sayinput')
  try { sayInput.focus({ preventScroll: true }) } catch { sayInput.focus() }
}
export function paintReplyBar(): void {
  const bar = $('#replybar')
  if (replyingTo && replyingTo.target !== textTarget()) replyingTo = null
  bar.hidden = !replyingTo
  if (!replyingTo) { bar.replaceChildren(); return }
  const ico = make('i', 'replybar-ico')
  ico.innerHTML = icon('reply')
  const who = make('b', 'replybar-who', t.replyingTo(replyingTo.name))
  const snip = make('span', 'replybar-snip', replyingTo.text)
  const cancel = make('button', 'b b-quiet b-icon b-sm replybar-x')
  cancel.type = 'button'
  cancel.dataset.replyCancel = ''
  iconButton(cancel, 'x', t.replyCancel)
  // In a room, answering someone else tells them, like a reply ping: « @ prévenir Nora » turns it off.
  if (replyingTo.author && replyingTo.author !== net.me) {
    const ping = make('button', 'b b-quiet b-sm replybar-ping', t.replyPing(replyingTo.name))
    ping.type = 'button'
    ping.dataset.replyPing = ''
    ping.setAttribute('aria-pressed', String(!replyingTo.quiet))
    ping.title = replyingTo.quiet ? t.replyPingOff : t.replyPingOn
    bar.replaceChildren(ico, who, snip, ping, cancel)
  } else bar.replaceChildren(ico, who, snip, cancel)
}
$('#replybar').addEventListener('click', (event) => {
  if ((event.target as Element).closest('[data-reply-cancel]')) setReply(null)
  else if ((event.target as Element).closest('[data-reply-ping]') && replyingTo) {
    replyingTo.quiet = !replyingTo.quiet
    paintReplyBar()
  }
})
