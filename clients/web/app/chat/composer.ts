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
import { $, kept, make, net, norm, type StagedFile, voice } from '../core'
import '../shell'
import {
  activeMessageStyle, activeProfileForContext, appliedAgentDraft, applyAgentDraft, boardBox, boardMode,
  buildChannelMentionIndex, channelMentionSlug, customEmojiImg, distFromBottom, dmDockForget, drafts, DRAFTS, face, fold,
  friendsProfileState, home, iconButton, lastOwnLine, linesBox, listedRooms, mayEditTopic, me, myName, myRoom,
  online, paintDraftStyle, paintStyle, paintTray, pasteIn, personOf, placeBoard, prepareOutgoingMessage, resolveAvatarUrl, roomMembers, rooms,
  scrollToEnd, searchState, sendChannelTextWithE2ee, sendDmTextWithE2ee, sendStaged, showNoticeToast, shownRoomId, stage, startEdit, takeEditBack, talkViews, thumb, tr, 
  mainView, reportTelemetry, viewAt, whereKey, wireDraftStyle, wireTray, wireVoiceNote,
} from '../index'
import type { TrayTile } from './attachments'
import { type Bar, drawBar } from './bar'
import type { TalkView, Where } from './talk-view'
import { currentChatScrollGen, withProgrammaticScroll } from '../shell/viewport-scroll'
import { writingDesk } from './writing-desk'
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
const tagBox = $('#tagbox')
/** Over the field of a composer; beside the line being rewritten in Messages. In a small window, over where one writes. */
function placeTagBox(input: HTMLTextAreaElement): void {
  const box = tagBox
  const say = (viewAt(input) ?? mainView).say
  if (box.parentElement !== say.form) say.form.prepend(box)
  if (input === say.field || !say.view.main) {
    clearTagPlace()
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
const clearTagPlace = (): void => { for (const side of ['position', 'left', 'right', 'top', 'bottom', 'width']) tagBox.style.removeProperty(side) }
function repositionInlineTagBox(): void {
  if (tagBox.hidden || !tagField || tagField === mainView.say.field) return
  placeTagBox(tagField)
}
window.addEventListener('resize', repositionInlineTagBox)
linesBox.addEventListener('scroll', repositionInlineTagBox, { passive: true })
export function closeTags(onlyIfField?: HTMLTextAreaElement): void {
  if (onlyIfField && tagField !== onlyIfField) return
  tagAt = null
  tagFound = []
  channelAt = null
  channelFound = []
  emojiAt = null
  emojiFound = []
  tagField = null
  tagBox.hidden = true
  clearTagPlace()
}
/** The view goes away: its suggestions with it, never those open in another conversation. */
export const closeTagsOf = (view: TalkView): void => { if (tagField && view.box.contains(tagField)) closeTags() }
// ---- where one writes: Messages' own field, and one for each open bubble

export type ReplyDraft = { id: number; name: string; text: string; author?: string; quiet?: boolean }
/** One field to write in, with what stands around it. It writes to its view's conversation, whatever else is on screen. */
export interface Composer {
  readonly view: TalkView
  readonly form: HTMLElement
  readonly field: HTMLTextAreaElement
  /** What shows the style chosen in the field: the signs around it, and the coloured words over the ones typed. */
  readonly dress: { box: HTMLElement; layer: HTMLElement; open: HTMLElement; close: HTMLElement; worn: string }
  readonly tray: HTMLElement
  readonly replyBar: HTMLElement
  /** Words over the limit: how many, and a button that sends them as a file. */
  readonly long: HTMLElement
  /** On a phone, where Enter starts a new line. */
  readonly send: HTMLButtonElement
  /** The buttons around the words (chat/bar.ts). */
  readonly bar: Bar
  /** Where a voice message being recorded says so. */
  readonly recording: HTMLElement
  /** The field as tall as its words. */
  readonly size: () => void
  /** The conversation whose words are in the field. */
  draftFor: string
  /** What the tray was last drawn from. */
  trayDrawn: readonly TrayTile[]
  trayLang: string
}
/** The files and the reply that wait, by conversation. */
export const desk = writingDesk<StagedFile, ReplyDraft, { id: number; text: string }>((file) => { if (file.url) URL.revokeObjectURL(file.url) })
const keyOf = (say: Composer): string => whereKey(say.view.where())
export const replyIn = (say: Composer): ReplyDraft | null => desk.reply(keyOf(say))
/** Files wait to be sent from here. */
export const filesWait = (say: Composer): boolean => desk.files(keyOf(say)).length > 0
/** Where this conversation is being written in now, if it is on screen. */
export const composerFor = (key: string): Composer | undefined => {
  if (key) for (const view of talkViews) if (whereKey(view.where()) === key) return view.say
  return undefined
}

// ---- one draft per room and per conversation: what is typed in Lobby stays in Lobby, and comes back with it.
function saveDrafts(): void {
  try { localStorage.setItem(DRAFTS, JSON.stringify(Object.fromEntries(drafts))) } catch { /* memory still has them */ }
}
/** What is in the field, kept for the conversation it is written to. */
function keepDraft(say: Composer): void {
  if (!say.draftFor) return
  const { value } = say.field
  if (value.trim()) drafts.set(say.draftFor, value)
  else drafts.delete(say.draftFor)
  saveDrafts()
}
/** After the field changed otherwise than under one's fingers: its draft, its height, its button. */
export function refreshSay(say: Composer): void {
  keepDraft(say)
  paintTooLong(say)
  say.size()
  syncSendButton(say)
}
/** The field on its conversation: its words, its reply, its files. */
export function fillSay(say: Composer): void {
  const key = keyOf(say)
  say.draftFor = key
  say.field.value = drafts.get(key) ?? ''
  paintReplyBar(say)
  paintTray(say)
  say.size()
  syncSendButton(say)
  paintTooLong(say)
}
/** Another room or conversation on screen: its own draft in the field. */
export function swapDraft(): void {
  const { say } = mainView
  const { friend } = mainView.where()
  const target = keyOf(say)
  if (target === say.draftFor) { if (desk.files(target).length) paintTray(say); return }
  // Words the agent got ready for the conversation now open belong to it, not to the one left.
  if (!appliedAgentDraft || say.field.value !== appliedAgentDraft) keepDraft(say)
  // The files put in are left behind with the conversation they were for.
  desk.drop(say.draftFor)
  // Its bubble gives way: a conversation is written in at one place, with what was waiting in the other.
  if (friend) dmDockForget(friend)
  fillSay(say)
  takeEditBack(mainView)
  if (friend) applyAgentDraft(friend)
}
/** What is written for this conversation, on screen or not. */
export const draftIn = (key: string): string => composerFor(key)?.field.value ?? drafts.get(key) ?? ''
/** Where the keyboard goes back once a menu of its bar is put away. On a phone it would bring the keys up: nowhere. */
export const writingIn = ({ say }: TalkView): HTMLElement | null => (thumb ? null : say.field)
/** Other words in their place: in its field, or in its draft while it is off the screen. */
export function putDraft(key: string, text: string): void {
  const say = composerFor(key)
  if (say) { say.field.value = text; refreshSay(say) }
  else { drafts.set(key, text); saveDrafts() }
}
/** Words that did not leave: back where they were written, if that conversation is on screen and nothing was typed since. */
function giveBack(key: string, text: string, reply: ReplyDraft | null): void {
  const say = composerFor(key)
  if (draftIn(key)) return
  if (say && reply) { desk.answer(key, reply); paintReplyBar(say) }
  putDraft(key, text)
}
// ---- words over MESSAGE_MAX: « 5 546 / 4 000 » and « Send as a text file », never cut without a word.
function paintTooLong(say: Composer): void {
  const { length } = say.field.value
  const over = length > MESSAGE_MAX
  const box = say.long
  if (box.hidden === !over && (!over || box.dataset.length === String(length))) return
  box.hidden = !over
  box.dataset.length = String(length)
  if (!over) return
  const number = new Intl.NumberFormat(locale)
  box.firstElementChild!.textContent = `${number.format(length)} / ${number.format(MESSAGE_MAX)}`
  box.lastElementChild!.textContent = t.sendAsTextFile
}
function sendAsFile(say: Composer): void {
  const text = say.field.value
  if (!text.trim()) return
  const where = say.view.where()
  if (!stage(where, [new File([text], t.textFileName, { type: 'text/plain' })])) return
  const reply = takeReply(say)
  say.field.value = ''
  refreshSay(say)
  sendStaged(where, '', reply?.id, reply?.quiet)
}
/** The field as tall as its words, up to what its screen, or its small window, can give. */
function sizeField(say: Composer): void {
  const { field, view } = say
  const isPhone = document.documentElement.classList.contains('phone')
  const min = isPhone ? 40 : 36
  const max = Math.min(computeComposerMaxHeight({
    isCompact: win.classList.contains('compact'),
    isPhone,
    viewportWidth: window.innerWidth,
    viewportHeight: window.visualViewport?.height ?? window.innerHeight,
  }), view.main ? Infinity : 96)
  field.style.height = '0px'
  const needed = field.value ? field.scrollHeight : 0
  field.style.height = `${Math.max(min, Math.min(needed, max))}px`
  field.style.overflowY = needed > max ? 'auto' : 'hidden'
  paintDraftStyle(say)
}
export const sizeBars = (): void => { for (const { say } of talkViews) if (say) sizeField(say) }
/** Where one writes in this view: its bar, drawn in this form, its files and its reply. */
export function composerOf(view: TalkView, form: HTMLElement, tray: HTMLElement, replyBar: HTMLElement): Composer {
  const say: Composer = { view, ...drawBar(view, form), tray, replyBar, size: () => sizeField(say), draftFor: '', trayDrawn: [], trayLang: '' }
  return say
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
function taggable({ friend: conv, channel }: Where): TagCandidate[] {
  const out: TagCandidate[] = []
  const seen = new Set<string>([norm(myName())])
  if (conv && isGroupId(conv)) {
    const grp = home.groups.get(conv)
    if (grp) {
      for (const m of grp.people) {
        if (m.id === home.owner) continue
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
  const activeCh = channel ? net.channels.find((one) => one.id === channel) : undefined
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
  if (channel) {
    const lines = net.log(channel).messages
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
function paintTags(input: HTMLTextAreaElement): void {
  if (!input.isConnected) { closeTags(); return }
  tagField = input
  // The names of the conversation this field is in: a bubble never offers those of the room behind it.
  const where = (viewAt(input) ?? mainView).where()
  const { friend: conv, channel: shownChannel } = where
  const cursor = input.selectionStart ?? input.value.length
  const canTag = Boolean(input.value.includes('@') && ((online() && !conv && shownChannel) || (conv && isGroupId(conv))))
  const all = canTag ? taggable(where) : []
  const typed = canTag ? suggestTyping(input.value, cursor, all, Math.max(10, all.length)) : null
  tagAt = typed?.at ?? null
  if (typed) {
    const specials = (typed.found as TagCandidate[]).filter((c) => !!c.special)
    const members = (typed.found as TagCandidate[]).filter((c) => !c.special).slice(0, Math.max(0, 8 - specials.length))
    tagFound = [...members, ...specials]
  } else {
    tagFound = []
  }
  const box = tagBox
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
  const chMatch = !conv && online() && shownChannel && !input.disabled && !input.readOnly && input.value.includes('#')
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
  const say = viewAt(input)?.say
  if (say?.field === input) refreshSay(say)
  else {
    input.style.height = 'auto'
    input.style.height = `${input.scrollHeight}px`
  }
}
function takeTag(i: number, input: HTMLTextAreaElement): void {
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
/** The keys of the suggestions, in a composer or in a line being rewritten: true when they answered this one. */
export function handleInlineEditTagKeydown(ke: KeyboardEvent, field: HTMLTextAreaElement): boolean {
  const key = ke.key
  if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'Home' || key === 'End') {
    setTimeout(() => paintTags(field))
    return false
  }
  const inSay = viewAt(field)?.say.field === field
  const acCount = tagField === field ? (tagFound.length || channelFound.length || emojiFound.length) : 0
  if (acCount) {
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      ke.preventDefault()
      tagPick = (tagPick + (key === 'ArrowDown' ? 1 : acCount - 1)) % acCount
      paintTags(field)
      return true
    }
    if (key === 'Tab' || (key === 'Enter' && (inSay || (!ke.shiftKey && !ke.altKey && !ke.ctrlKey && !ke.metaKey && !ke.isComposing)))) {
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
    return inSay
  } else if (key === 'ArrowUp' || key === 'ArrowDown') {
    setTimeout(() => paintTags(field))
  }
  return false
}
export function syncSendButton(say: Composer = mainView.say): void {
  const ready = Boolean(say.field.value.trim() || desk.files(keyOf(say)).length)
  say.send.disabled = !ready
  say.send.classList.toggle('ready', ready)
  say.form.classList.toggle('has-content', ready)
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

const hintEnterKey = (say: Composer): void => say.field.setAttribute('enterkeyhint', isHardwareKbNow() ? 'send' : 'enter')
function syncEnterKeyHint(): void { for (const { say } of talkViews) if (say) hintEnterKey(say) }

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
  const pinGen = currentChatScrollGen()
  const pin = (): void => {
    if (!searchState.atTheEnd || currentChatScrollGen() !== pinGen) {
      cancelKbScrollPin()
      return
    }
    const box = document.getElementById('lines')
    if (box && box.clientHeight > 0 && box.scrollHeight > box.clientHeight) {
      withProgrammaticScroll(box, () => {
        box.scrollTop = box.scrollHeight
      })
    }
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
    isTouch: thumb,
    focused,
  })
  document.documentElement.style.setProperty('--kb-inset', insetPx > 0 ? `${insetPx}px` : '0px')
  win.classList.toggle('kb-open', kbOpen)
  win.classList.toggle('kb-lifted', kbOpen && insetPx > 0)
  // Keep fixed chat shell pinned to (0, 0) for #sayinput, shrinking viewports, and keyboard dismiss without
  // fighting iOS scroll-to-reveal for non-composer fields on non-shrinking viewports.
  resetOuterScroll(kbOpen, layoutShrink)
  syncEnterKeyHint()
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
  sizeBars()
})
window.visualViewport?.addEventListener('scroll', syncMobileKeyboard)
window.addEventListener('resize', () => {
  syncMobileKeyboard()
  sizeBars()
})
window.addEventListener('scroll', () => resetOuterScroll(), { passive: true })
document.addEventListener('focusin', (event) => {
  const target = event.target as Element | null
  if (target?.id === 'sayinput') {
    wasNearBottomOnFocus = shouldPinScrollOnKeyboardOpen(distFromBottom())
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

// Touch drag-down into the composer/keyboard edge (or pull-down at top edge) dismisses the open mobile keyboard,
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
  if (!lastKbOpen) { dismissDragActive = false; return }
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
    if (document.activeElement instanceof HTMLElement && isTextInputEl(document.activeElement)) {
      document.activeElement.blur()
    }
  }
}, { passive: true })
linesBox.addEventListener('touchend', () => { dismissDragActive = false }, { passive: true })
linesBox.addEventListener('touchcancel', () => { dismissDragActive = false }, { passive: true })

/** What a composer answers to: its keys, its buttons, what is pasted in it. */
export function wireSay(say: Composer): void {
  const { field, form, view } = say
  wireDraftStyle(say)
  field.addEventListener('input', () => {
    refreshSay(say)
    tagPick = 0
    paintTags(field)
    if (!field.value.trim()) return
    const { friend, channel } = view.where()
    if (friend) home.writing(friend)
    else if (channel) net.writing(channel)
  })
  field.addEventListener('click', () => paintTags(field))
  field.addEventListener('blur', () => closeTags(field))
  field.addEventListener('keydown', (event) => pressKey(say, event))
  field.addEventListener('paste', (event) => pasteIn(view, event))
  // Keep the iOS software keyboard open when tapping the Send button so multi-message chat flows seamlessly.
  say.send.addEventListener('pointerdown', (event) => { if (document.activeElement === field) event.preventDefault() })
  form.addEventListener('click', (event) => { if (!(event.target as Element).closest('button, .tagbox')) field.focus() })
  form.addEventListener('submit', (event) => { event.preventDefault(); submitSay(say) })
  say.long.lastElementChild!.addEventListener('click', () => sendAsFile(say))
  say.replyBar.addEventListener('click', (event) => {
    const target = event.target as Element
    const reply = replyIn(say)
    if (target.closest('[data-reply-cancel]')) setReply(view, null)
    else if (target.closest('[data-reply-ping]') && reply) {
      reply.quiet = !reply.quiet
      paintReplyBar(say)
    }
  })
  wireTray(say)
  wireVoiceNote(say)
  // Its view is not on screen yet: this field says it for itself.
  hintEnterKey(say)
}
function pressKey(say: Composer, ke: KeyboardEvent): void {
  const { field, view } = say
  const { key } = ke
  // Suggestions open: the arrows choose, Tab or Enter takes one, Escape puts them away.
  if (handleInlineEditTagKeydown(ke, field)) return
  if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'Home' || key === 'End') return
  // Arrow Up in an empty field rewrites one's last line.
  if (key === 'ArrowUp' && !ke.shiftKey && !ke.altKey && !ke.ctrlKey && !ke.metaKey && !field.value && !desk.files(keyOf(say)).length) {
    const last = lastOwnLine(view.where())
    if (last !== null) { ke.preventDefault(); startEdit(view, last) }
  }
  if (key === 'ArrowUp' || key === 'ArrowDown') return
  if (key === 'Escape' && replyIn(say)) {
    ke.preventDefault()
    ke.stopPropagation()
    setReply(view, null)
    return
  }
  // Expressive formatting shortcuts in composer: Ctrl/Cmd + B / I / U.
  if ((ke.ctrlKey || ke.metaKey) && !ke.altKey && !ke.shiftKey && !ke.isComposing) {
    const low = key.toLowerCase()
    if (low === 'b' || low === 'i' || low === 'u') {
      ke.preventDefault()
      const prof = activeProfileForContext(!!view.where().friend)
      const cur: ChatStyle = { ...(activeMessageStyle(prof) ?? {}) }
      if (low === 'b') cur.bold = !cur.bold
      else if (low === 'i') cur.italic = !cur.italic
      else cur.underline = !cur.underline
      friendsProfileState.composerStyleOverride = cleanChatStyle(cur) ?? null
      paintStyle()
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
    submitSay(say)
  }
}

/** `/topic` and `/delete`, in a room: true when the words were one of them. */
function runCommand(where: Where, text: string): boolean {
  if (where.friend || !online() || desk.files(whereKey(where)).length) return false
  if (/^\/topic(?:\s|$)/i.test(text)) {
    const target = rooms().find((r) => r.id === searchState.readRoom) ?? myRoom()
    if (target && mayEditTopic(target)) {
      const arg = text.replace(/^\/topic\s*/i, '').trim()
      net.send({ t: 'topic', channel: target.id, topic: arg === '-' ? '' : cleanTopic(arg) })
    }
    return true
  }
  // `/delete N`: the channel's last N messages, for whoever may manage messages there (the server checks it too).
  const purge = where.channel ? parseDeleteCommand(text) : null
  if (purge === null) return false
  const channel = net.channels.find((one) => one.id === where.channel)
  if (!purge) showNoticeToast(tr(`Écris /delete suivi d’un nombre de 1 à ${PURGE_MAX}.`, `Type /delete and a number from 1 to ${PURGE_MAX}.`), 'warn')
  else if (!channel || !canIn(me(), channel, PERM.MANAGE_MESSAGES, net.roles)) showNoticeToast(tr('Tu ne peux pas effacer de messages ici.', 'You cannot delete messages here.'), 'warn')
  else net.send({ t: 'purge', channel: channel.id, count: purge })
  return true
}
function submitSay(say: Composer): void {
  const { field, view } = say
  const where = view.where()
  const text = cleanMessageText(field.value)
  if (runCommand(where, text)) {
    field.value = ''
    refreshSay(say)
    return
  }
  // Too long to go as words: the counter says so, and the field keeps every word.
  if (text.length > MESSAGE_MAX) { paintTooLong(say); say.long.classList.remove('shake'); void say.long.offsetWidth; say.long.classList.add('shake'); return }
  if (desk.files(whereKey(where)).length) {
    const reply = takeReply(say)
    sendStaged(where, text, reply?.id, reply?.quiet)
    if (!view.main) reportTelemetry('feat_dm_bubble', 'bubble_send')
  } else if (text && whereKey(where)) {
    void sendWords(where, text, takeReply(say)).then((ok) => { if (ok && !view.main) reportTelemetry('feat_dm_bubble', 'bubble_send') })
  }
  field.value = ''
  refreshSay(say)
  scrollToEnd(view)
}
/** Words alone, encrypted where the conversation is; what does not leave within 15 s comes back to where it was written. */
function sendWords(where: Where, text: string, reply: ReplyDraft | null): Promise<boolean> {
  const { friend, channel } = where
  const key = whereKey(where)
  const out = prepareOutgoingMessage(text, !!friend)
  const ac = new AbortController()
  let sendTimer: ReturnType<typeof setTimeout> | null = null
  const leaving = friend
    ? sendDmTextWithE2ee(friend, out.text, reply?.id, out.persona, ac.signal)
    : sendChannelTextWithE2ee(channel!, out.text, reply?.id, !!reply?.quiet, out.persona, ac.signal)
  const guarded = Promise.race<boolean>([
    leaving.finally(() => {
      if (sendTimer) { clearTimeout(sendTimer); sendTimer = null }
    }),
    new Promise<boolean>((resolve) => {
      sendTimer = setTimeout(() => { sendTimer = null; ac.abort(); resolve(false) }, 15_000)
    }),
  ])
  const missed = (said: string): false => {
    giveBack(key, text, reply)
    showNoticeToast(said, 'warn')
    return false
  }
  return guarded
    .then((ok) => ok || missed(friend
        ? tr('Message non envoyé (session chiffrée indisponible).', 'Message not sent (encrypted session unavailable).')
        : tr('Message non envoyé dans le salon chiffré.', 'Message not sent in encrypted channel.')))
    .catch(() => missed(friend
      ? tr('Envoi bloqué pour éviter une rétrogradation non chiffrée.', 'Send blocked to prevent an unencrypted downgrade.')
      : tr('Envoi dans le salon chiffré impossible.', 'Could not send to encrypted channel.')))
}

// ---- replying to a specific message: shown above the field until sent or cancelled, kept for its conversation
/** The reply leaves with the message being sent. */
function takeReply(say: Composer): ReplyDraft | null {
  const reply = replyIn(say)
  if (reply) { desk.answer(keyOf(say), null); paintReplyBar(say) }
  return reply
}
export function setReply(view: TalkView, messageId: number | null): void {
  const where = view.where()
  const key = whereKey(where)
  const { say } = view
  if (!messageId) {
    desk.answer(key, null)
    paintReplyBar(say)
    if (!thumb) say.field.focus()
    return
  }
  const { friend, channel } = where
  if (friend) {
    const note = home.talk(friend).notes.find((one) => one.id === messageId)
    if (!note || note.wizz || note.sound || note.call || note.system) return
    const peer = home.friends.get(friend)
    const name = note.persona?.name || (note.from === home.owner ? (home.displayName || kept.get('rooftop.name') || t.you) : (peer?.displayName || peer?.name || personOf(note.from).name))
    desk.answer(key, { id: note.id, name, text: replySnippet(note.text, note.files) })
  } else if (channel) {
    const msg = net.log(channel).messages.find((one) => one.id === messageId)
    if (!msg) return
    desk.answer(key, { id: msg.id, name: msg.name, text: replySnippet(msg.text, msg.files), author: msg.author })
  } else return
  paintReplyBar(say)
  try { say.field.focus({ preventScroll: true }) } catch { say.field.focus() }
}
export function paintReplyBar(say: Composer): void {
  const bar = say.replyBar
  const reply = replyIn(say)
  bar.hidden = !reply
  if (!reply) { bar.replaceChildren(); return }
  const ico = make('i', 'replybar-ico')
  ico.innerHTML = icon('reply')
  const who = make('b', 'replybar-who', t.replyingTo(reply.name))
  const snip = make('span', 'replybar-snip', reply.text)
  const cancel = make('button', 'b b-quiet b-icon b-sm replybar-x')
  cancel.type = 'button'
  cancel.dataset.replyCancel = ''
  iconButton(cancel, 'x', t.replyCancel)
  // In a room, answering someone else tells them, like a reply ping: « @ prévenir Nora » turns it off.
  if (reply.author && reply.author !== net.me) {
    const ping = make('button', 'b b-quiet b-sm replybar-ping', t.replyPing(reply.name))
    ping.type = 'button'
    ping.dataset.replyPing = ''
    ping.setAttribute('aria-pressed', String(!reply.quiet))
    ping.title = reply.quiet ? t.replyPingOff : t.replyPingOn
    bar.replaceChildren(ico, who, snip, ping, cancel)
  } else bar.replaceChildren(ico, who, snip, cancel)
}

mainView.say = composerOf(mainView, $('#say'), $('#tray'), $('#replybar'))
mainView.say.field.id = 'sayinput'
mainView.say.field.addEventListener('focus', syncMobileKeyboard)
mainView.say.field.addEventListener('blur', () => setTimeout(syncMobileKeyboard, 60))
wireSay(mainView.say)
