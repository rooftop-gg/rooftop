/** A message's text: jumps, mentions, formatting and its line. */
import { lineAuthor } from './line-author'
import {
  type Channel, type CustomEmoji, type InviteHostScope, type Message, gifIn, type FileRef,
  isImageType, isVideoType, isAudioType,
} from '../../../../shared/protocol'
import { hasTimestamp, parseTimestamps, formatTimestamp, formatTimestampTooltip } from '../../../../shared/timestamps'
import { embedColorHex, cleanWebhookIcon, WEBHOOK_COLORS } from '../../../../shared/webhooks'
import { memberDisplayRole } from '../../../../shared/roles'
import { botBadgeEl, officialBadgeEl, teamBadgeEl } from '../../roles-ui'
import { onlyEmoji } from '../../runtime/emoji'
import { replaceEmojisInText, setEmojiText, UNICODE_EMOJI_RE } from '../../runtime/emoji-sprites'
import { isGroupId, SUPPORT_BOT_ID } from '../../../../shared/home'
import { longMessageStats } from '../../../../shared/dm-ui'
import { tagsIn } from '../../../../shared/mentions'
import { type Inline, format, highlightCode, hasFormat, wordBlockEnds } from '../../../../shared/format'
import { icon } from '../../icons'
import { textButton } from '../../buttons'
import { hasJapaneseKana } from '../../../../shared/translate'
import { type ChatStyleView, type MessagePersona, readableOn, resolveStyleForView } from '../../../../shared/profiles'
import { appendStyledText, decorateMsgBody, makeFrameGlyph } from '../../chatstyle-ui'
import { parseMessageLinks } from '../../../../shared/links'
import { makeSmartLink, wordsAndCards } from '../../links'
import { t, lang, locale } from '../../words'
import { createJumpSettle } from './jump-guard'
import {
  chatScrollScope,
  restoreChatScrollPosition,
  withProgrammaticScroll,
} from '../shell/viewport-scroll'
import { make, net, norm } from '../core'
import '../shell'
import type { TalkView, Where } from './talk-view'
import {
  conversation, createAvatar, e2eeUnreadableReasonFor, editBox, editedMark, expandedLongMsgs, face, fileCard, fold, leftTooLong, tooLongWords, getMsgTranslationState, gifImage,
  guestTag, home, inviteCard, inviteScope, isLightTheme, isTrustedRooftopServer, JUMP_BOTTOM_PX, linesBox, linkCard, longMsgKey,
  dropFiles, filesState, filesWaiting, mediaCard, messagePingsMe, myMentionAliases, openDm, openRoomChat, paint, paintLines, type PendingLine, ranked, rankIn, retryFiles, sendingFile, wordsWaiting,
  reactionRow, readerStyleView, readTags, roomIsNew, rooms, searchState, showNoticeToast, shownRoomId, stamp,
  lineIn, mainView, whereKey, tagCount, talkViews, textOf, tr, webhookEmbedCard,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const messageTextState = {} as {
  openedAtNew: boolean
}

/** Tag Japanese chat text with `lang="ja"` (unless UI is Chinese) so shared Han/Kanji render with Japanese glyphs in EN/FR UIs. */
export function applyJapaneseLangIfKana(el: HTMLElement, text: string): void {
  const uiLang = document.documentElement.lang
  if (uiLang !== 'zh-CN' && uiLang !== 'zh-TW' && hasJapaneseKana(text)) el.lang = 'ja'
}

const activeJumpScope = (view: TalkView): string => whereKey(view.where())
export const isJumpSettling = (view: TalkView = mainView): boolean => view.scroll.settle.isActive(activeJumpScope(view))
/** True only when a jump or settle is active for the channel or DM this view shows. */
export const hasActiveJumpForView = (view: TalkView = mainView): boolean => {
  if (isJumpSettling(view)) return true
  const { friend, channel } = view.where()
  if (friend) return view.state.dmJump?.with === friend
  return Boolean(searchState.jumpTo && searchState.jumpTo.channel === channel)
}

/** Open a room's text on one of its lines: centered immediately if held, else the page around it is asked. */
export function openMessage(roomId: string, id: number): void {
  const room = rooms().find((one) => one.id === roomId)
  const channel = room ? textOf(room).channel?.id : undefined
  if (!channel) return
  searchState.dmJump = null
  searchState.jumpTo = { channel, id }
  searchState.atTheEnd = false
  if (!conversation() && searchState.shownChannel === channel) {
    const existing = lineOnScreen(id)
    if (existing) {
      searchState.jumpTo = null
      litLine(existing)
      return
    }
  }
  net.around(channel, id)
  openRoomChat(net.base, roomId)
  paint()
}
/**
 * A line of the text on screen, to go to without opening anything. Behind Home, the settings or another page the lines are
 * still there, but not shown: the text must be opened first.
 */
const lineOnScreen = (id: number): HTMLElement | null =>
  linesBox.checkVisibility({ checkVisibilityCSS: true }) ? linesBox.querySelector<HTMLElement>(`:scope > p[data-message="${id}"]`) : null
/** Open a conversation on one of its notes: centered immediately if held, else fetched via `around` (with `older` fallback). */
export function jumpToDm(target: string, id: number): void {
  searchState.jumpTo = null
  searchState.dmJump = { with: target, id }
  searchState.atTheEnd = false
  if (conversation() === target && linesBox.checkVisibility({ checkVisibilityCSS: true })) {
    const existing = lineOnScreen(id)
    if (existing) {
      searchState.dmJump = null
      litLine(existing)
      return
    }
    home.around(target, id)
    paint()
    return
  }
  openDm(target)
  home.around(target, id)
  paint()
}
/** A note of the conversation a small window shows: brought there, without leaving for Messages. */
export function jumpInView(view: TalkView, id: number): void {
  const { friend } = view.where()
  const line = lineIn(view, id)
  if (line) { litLine(line, view); return }
  if (!friend) return
  view.state.dmJump = { with: friend, id }
  view.state.atTheEnd = false
  home.around(friend, id, false)
}
/** A note of a conversation, from its search or its pins: in the small window that shows it, else in Messages. */
export function jumpToNote(friend: string, id: number): void {
  const small = [...talkViews].find((view) => !view.main && view.where().friend === friend)
  if (small) jumpInView(small, id)
  else jumpToDm(friend, id)
}
/** A conversation's note asked for: on screen once painted, else `around` / older pages asked; gone, it says so. */
function followDmJump(view: TalkView): boolean {
  const asked = view.state.dmJump
  if (!asked) return false
  const line = lineIn(view, asked.id)
  if (!line) {
    const held = home.talk(asked.with)
    if (held.around?.id === asked.id && !held.around.found && !held.asking) {
      view.state.dmJump = null
      showNoticeToast(t.messageGone)
      return false
    }
    if (held.asking || !held.notes.length) return false
    if (held.more && (held.notes[0]?.id ?? 0) > asked.id) home.older(asked.with)
    else { view.state.dmJump = null; showNoticeToast(t.messageGone) }
    return false
  }
  view.state.dmJump = null
  litLine(line, view)
  return true
}
/** The line asked for, once painted: centred and lit; a line that is no longer there says so. */
export function followJump(view: TalkView = mainView): boolean {
  const { friend, channel } = view.where()
  // A conversation's note asked for is followed in that conversation only: elsewhere, a room's jump still works.
  if (view.state.dmJump && friend === view.state.dmJump.with) return followDmJump(view)
  if (!searchState.jumpTo || channel !== searchState.jumpTo.channel) return false
  const line = lineIn(view, searchState.jumpTo.id)
  const held = net.log(searchState.jumpTo.channel)
  if (!line) {
    if (held.around?.id === searchState.jumpTo.id && !held.around.found && !held.asking) {
      searchState.jumpTo = null
      showNoticeToast(t.messageGone)
    }
    return false
  }
  searchState.jumpTo = null
  litLine(line, view)
  return true
}
/** A line brought to the middle of the text, settled against async media shifts, and lit a moment. */
export function litLine(line: HTMLElement, view: TalkView = mainView): void {
  const id = Number(line.dataset.message)
  view.state.atTheEnd = false
  view.state.holdingEnd = false
  if (view.main) messageTextState.openedAtNew = true
  if (Number.isInteger(id) && id > 0) view.scroll.settle.arm(id, activeJumpScope(view))
  else line.scrollIntoView({ block: 'center' })
  line.classList.remove('reply-flash')
  void line.offsetWidth
  line.classList.add('reply-flash')
  setTimeout(() => line.classList.remove('reply-flash'), 1500)
  syncJumpBottom(view)
}
/** The text opened where it was left, once: after that, the reader scrolls. */
messageTextState.openedAtNew = false
export const newWrap = make('div', 'jump-bottom-wrap new-wrap')
newWrap.hidden = true
linesBox.before(newWrap)
/** Escape, or the tick on the banner: all of it read, the banner and the « New » line go. */
export function dismissNew(): void {
  if (!searchState.newBanner && typeof searchState.newSince !== 'number') return
  searchState.newBanner = null
  searchState.newSince = null
  searchState.manualUnreadChannel = null
  if (searchState.shownChannel && !conversation()) {
    const r = shownRoomId()
    if ((r && roomIsNew(net.base, r)) || tagCount(searchState.shownChannel) > 0) {
      net.markRead(searchState.shownChannel, Number.MAX_SAFE_INTEGER) // clamped server-side to latest message id
      readTags(searchState.shownChannel)
    }
  }
  paintLines()
}
export const distFromBottom = ({ lines }: TalkView = mainView): number => Math.max(0, lines.scrollHeight - lines.scrollTop - lines.clientHeight)
/** Away from the present: a page around a message, newer lines on the server. */
export const awayFromPresent = (view: TalkView = mainView): boolean => {
  const { friend, channel } = view.where()
  if (friend) return !!home.talk(friend).newer
  return !!channel && !!net.log(channel).newer
}
const jumpBottomLabel = (view: TalkView): string => {
  const { unreadBelow } = view.state
  if (awayFromPresent(view)) return `↓ ${t.jumpPresent}`
  if (unreadBelow > 0) {
    return unreadBelow === 1
      ? tr('↓ 1 nouveau message', '↓ 1 new message')
      : tr(`↓ ${unreadBelow} nouveaux messages`, `↓ ${unreadBelow} new messages`)
  }
  return tr('↓ Revenir en bas', '↓ Jump to bottom')
}
export const syncJumpBottom = (view: TalkView = mainView): void => {
  const { state, scroll } = view
  const show = awayFromPresent(view) || (!state.atTheEnd && !scroll.smooth && distFromBottom(view) > JUMP_BOTTOM_PX && view.lines.childElementCount > 0)
  scroll.wrap.hidden = !show
  if (show) {
    scroll.button.classList.toggle('has-unread', state.unreadBelow > 0)
    const label = jumpBottomLabel(view)
    if (scroll.button.textContent !== label) scroll.button.textContent = label
  }
}
export const cancelSmoothJump = ({ scroll }: TalkView = mainView): void => {
  if (!scroll.smooth) return
  scroll.smooth = false
  if (scroll.timer) { clearTimeout(scroll.timer); scroll.timer = null }
}
/** Views on their last line stay on it when a picture arrives or a card grows. */
export const holdTheEnd = (): void => { for (const view of talkViews) holdEndOf(view) }
function holdEndOf(view: TalkView): void {
  const { state, lines } = view
  if (!state.atTheEnd || isJumpSettling(view)) return
  if (lines.clientHeight <= 0) return
  state.holdingEnd = true
  withProgrammaticScroll(lines, () => {
    lines.scrollTop = lines.scrollHeight
  })
  cancelAnimationFrame(state.holdFrame)
  state.holdFrame = requestAnimationFrame(() => {
    if (state.atTheEnd && lines.clientHeight > 0) {
      withProgrammaticScroll(lines, () => {
        lines.scrollTop = lines.scrollHeight
      })
    }
    state.holdingEnd = false
  })
}
export const scrollToEnd = (view: TalkView = mainView): void => {
  view.scroll.settle.cancel()
  view.state.atTheEnd = true
  view.state.unreadBelow = 0
  cancelSmoothJump(view)
  holdEndOf(view)
  syncJumpBottom(view)
}
/** The scroll of a view's lines, and its way back to the last one, over them; the view leaves with what this returns. */
export function wireScroll(view: TalkView): () => void {
  const { lines, state } = view
  const wrap = make('div', 'jump-bottom-wrap')
  wrap.hidden = true
  const button = make('button', 'jump-bottom')
  button.type = 'button'
  wrap.append(button)
  lines.after(wrap)
  const scroll = view.scroll = { smooth: false, timer: null, settle: createJumpSettle(lines, () => activeJumpScope(view)), wrap, button }
  button.addEventListener('click', () => {
    // Back to the present: the latest page comes, and the thread sits at its end.
    if (awayFromPresent(view)) {
      const { friend, channel } = view.where()
      if (friend) home.present(friend)
      else if (channel) net.present(channel)
      scrollToEnd(view)
      return
    }
    state.unreadBelow = 0
    state.atTheEnd = true
    wrap.hidden = true
    cancelSmoothJump(view)
    view.scroll.smooth = true
    view.scroll.timer = setTimeout(() => {
      view.scroll.smooth = false
      view.scroll.timer = null
      syncJumpBottom(view)
    }, 700)
    lines.scrollTo({ top: lines.scrollHeight, behavior: 'smooth' })
  })
  const release = (): void => {
    cancelSmoothJump(view)
    scroll.settle.cancel()
    if (state.holdingEnd) {
      cancelAnimationFrame(state.holdFrame)
      state.holdingEnd = false
    }
  }
  lines.addEventListener('wheel', release, { passive: true })
  lines.addEventListener('touchstart', release, { passive: true })
  let lastObservedHeight = lines.clientHeight
  const sized = new ResizeObserver(() => {
    const h = lines.clientHeight
    const becameVisible = lastObservedHeight <= 0 && h > 0
    lastObservedHeight = h
    if (h <= 0) return
    if (becameVisible && view.main && !hasActiveJumpForView(view)) {
      const { friend, channel, base } = view.where()
      const scope = friend ? chatScrollScope(true, '', friend) : channel ? chatScrollScope(false, base, channel) : ''
      if (scope) {
        const res = restoreChatScrollPosition(lines, scope)
        if (res === 'restored_up') {
          state.atTheEnd = false
          syncJumpBottom(view)
          return
        }
      }
    }
    holdEndOf(view)
    syncJumpBottom(view)
  })
  sized.observe(lines)
  return () => { release(); sized.disconnect() }
}
wireScroll(mainView)

export const revealedSpoilers = new Set<string>()

const CHANNEL_PREV_BLOCK_RE = /[\p{L}\p{N}_#]/u
const CHANNEL_TRAILING_PUNCT = new Set(['.', ',', ';', ':', '!', '?', ')', ']', '}', '>', '"', "'"])

export function channelMentionSlug(name: string): string {
  return name.trim().replace(/\s+/g, '-')
}

export function buildChannelMentionIndex(): { maxLen: number; resolve: (rawName: string) => Channel | undefined } {
  const voiceNames = new Set<string>()
  const entries: { ch: Channel; rank: number; idx: number; lower: string }[] = []
  for (let idx = 0; idx < net.channels.length; idx += 1) {
    const ch = net.channels[idx]!
    if (ch.kind === 'voice') {
      const lower = norm(ch.name)
      if (lower) {
        voiceNames.add(lower)
        entries.push({ ch, rank: 1, idx, lower })
      }
    }
  }
  for (let idx = 0; idx < net.channels.length; idx += 1) {
    const ch = net.channels[idx]!
    if (ch.kind === 'text') {
      const lower = norm(ch.name)
      if (lower) {
        // Paired text channels share a voice room's trimmed lowercase name (matching `isStandaloneText` / native).
        entries.push({ ch, rank: voiceNames.has(lower) ? 2 : 0, idx, lower })
      }
    }
  }
  entries.sort((a, b) => a.rank - b.rank || a.idx - b.idx)
  const byExact = new Map<string, Channel>()
  const bySlug = new Map<string, Channel>()
  const byFold = new Map<string, Channel>()
  let maxLen = 0
  for (const { ch, lower } of entries) {
    if (ch.name.length > maxLen) maxLen = ch.name.length
    const slug = channelMentionSlug(lower)
    const folded = fold(lower)
    const foldedSlug = channelMentionSlug(folded)
    if (!byExact.has(lower)) byExact.set(lower, ch)
    if (!bySlug.has(slug)) bySlug.set(slug, ch)
    if (!byFold.has(folded)) byFold.set(folded, ch)
    if (!byFold.has(foldedSlug)) byFold.set(foldedSlug, ch)
  }
  return {
    maxLen,
    resolve(rawName: string): Channel | undefined {
      const rawLower = norm(rawName)
      if (!rawLower) return undefined
      const exact = byExact.get(rawLower) ?? bySlug.get(rawLower)
      if (exact) return exact
      const rf = fold(rawLower)
      return byFold.get(rf) ?? byFold.get(rf.replace(/-/g, ' '))
    },
  }
}

const CUSTOM_EMOJI_INLINE_RE = /:([a-z0-9_]{2,32}):/g

export function customEmojiByName(name: string): CustomEmoji | undefined {
  return net.emojis.find((e) => e.name === name)
}

export function customEmojiImg(ce: CustomEmoji, extraCls = ''): HTMLImageElement {
  const img = document.createElement('img')
  img.className = extraCls ? `custom-emoji ${extraCls}` : 'custom-emoji'
  img.src = net.file(ce.fileId)
  img.alt = `:${ce.name}:`
  img.title = `:${ce.name}:`
  img.loading = 'lazy'
  img.decoding = 'async'
  return img
}

/**
 * A message with more emoji than this keeps the system's: each picture is one more thing on the page, and a few
 * messages of thousands of them would hold it for seconds (half a second each, without a graphics card).
 */
const EMOJI_PICTURES_MAX = 100
/** What draws the emoji of a whole message: as pictures, or as they are when there are too many. */
function emojiDrawer(text: string): (chunk: string) => (string | HTMLElement)[] {
  // An emoji is one character or more: a shorter message needs no count.
  const many = text.length > EMOJI_PICTURES_MAX && (text.match(UNICODE_EMOJI_RE)?.length ?? 0) > EMOJI_PICTURES_MAX
  return many ? (chunk) => [chunk] : replaceEmojisInText
}

/** A server's channels and emojis are drawn in its rooms only, never in a private conversation. */
const withTimestampsAndChannels = (inDm: boolean, withEmoji: ReturnType<typeof emojiDrawer>) => (chunk: string): (string | HTMLElement)[] => {
  const hasTs = hasTimestamp(chunk)
  const hasCh = !inDm && chunk.includes('#')
  const hasCustomEmoji = !inDm && net.emojis.length > 0 && chunk.includes(':')
  if (!hasTs && !hasCh && !hasCustomEmoji) return withEmoji(chunk)
  type Token = { start: number; end: number; node: HTMLElement }
  const tokens: Token[] = []
  if (hasTs) {
    for (const ts of parseTimestamps(chunk)) {
      const pill = make('span', 'ts-pill', formatTimestamp(ts.unix, ts.style, lang))
      pill.title = formatTimestampTooltip(ts.unix, lang)
      tokens.push({ start: ts.start, end: ts.end, node: pill })
    }
  }
  if (hasCh) {
    const MAX_TRIM = 8
    const chIndex = buildChannelMentionIndex()
    if (chIndex.maxLen > 0) {
      let i = 0
      while (i < chunk.length) {
        const start = chunk.indexOf('#', i)
        if (start === -1) break
        const prev = start > 0 ? String.fromCodePoint(chunk.codePointAt(start - (chunk.charCodeAt(start - 1) >= 0xdc00 && chunk.charCodeAt(start - 1) <= 0xdfff && start >= 2 ? 2 : 1))!) : ''
        const prevOk = !prev || !CHANNEL_PREV_BLOCK_RE.test(prev)
        let wsEnd = start + 1
        while (wsEnd < chunk.length && !/\s/.test(chunk[wsEnd]!)) wsEnd += 1
        let matchedEnd = -1
        if (prevOk && wsEnd > start + 1 && wsEnd - (start + 1) <= chIndex.maxLen + MAX_TRIM * 2) {
          let end = wsEnd
          for (let step = 0; step <= MAX_TRIM && end > start + 1; step += 1) {
            const ch = chIndex.resolve(chunk.slice(start + 1, end))
            if (ch) {
              if (!tokens.some((tok) => start < tok.end && end > tok.start)) {
                const btn = make('button', 'ch-pill', `#${ch.name}`)
                btn.type = 'button'
                btn.dataset.jumpChannel = ch.id
                btn.title = `#${ch.name}`
                tokens.push({ start, end, node: btn })
              }
              matchedEnd = end
              break
            }
            const last = chunk[end - 1]!
            if (!CHANNEL_TRAILING_PUNCT.has(last)) break
            end -= 1
          }
        }
        i = matchedEnd !== -1 ? matchedEnd : wsEnd
      }
    }
  }
  if (hasCustomEmoji) {
    CUSTOM_EMOJI_INLINE_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = CUSTOM_EMOJI_INLINE_RE.exec(chunk)) !== null) {
      const start = m.index
      const end = m.index + m[0].length
      if (tokens.some((tok) => start < tok.end && end > tok.start)) continue
      const ce = customEmojiByName(m[1]!)
      if (!ce) continue
      tokens.push({ start, end, node: customEmojiImg(ce) })
    }
  }
  if (!tokens.length) return withEmoji(chunk)
  tokens.sort((a, b) => a.start - b.start)
  const out: (string | HTMLElement)[] = []
  let at = 0
  for (const tok of tokens) {
    if (tok.start < at) continue
    if (tok.start > at) out.push(...withEmoji(chunk.slice(at, tok.start)))
    out.push(tok.node)
    at = tok.end
  }
  if (at < chunk.length) out.push(...withEmoji(chunk.slice(at)))
  return out
}

/** Text as it is written, each « @Name », « @here », « @everyone », « <t:...> » and « #channel » set apart as interactive pills. */
function withTags(text: string, names: readonly string[], between: (chunk: string) => (string | HTMLElement)[]): (string | HTMLElement)[] {
  const out: (string | HTMLElement)[] = []
  const mine = new Set(myMentionAliases().map((a) => fold(a)))
  let at = 0
  for (const tag of tagsIn(text, names)) {
    const isBroad = tag.kind === 'here' || tag.kind === 'everyone'
    const isMe = isBroad || mine.has(fold(tag.name))
    const pill = make('span', isMe ? (isBroad ? 'at you broad' : 'at you') : 'at', text.slice(tag.start, tag.end))
    if (!isBroad) {
      pill.dataset.mentionName = tag.name
      pill.title = `@${tag.name}`
    }
    if (tag.start > at) out.push(...between(text.slice(at, tag.start)))
    out.push(pill)
    at = tag.end
  }
  if (at < text.length) out.push(...between(text.slice(at)))
  return out
}

/** Style context passed into the canonical message text renderer (`renderMessageBody` / `formatted`). */
export interface MessageStyleContext {
  persona?: MessagePersona
  view: ChatStyleView
  isLight: boolean
  surfaces: readonly string[]
}

/** A line's words with Markdown drawn (shared/format.ts): links stay written as they are, tags still stand out, and persona.style layers underneath cleanly. */
export function formatted(
  text: string,
  scope: InviteHostScope,
  names: readonly string[],
  styleCtx?: MessageStyleContext,
  inDm = !!conversation(),
  showFrames = true,
): (string | Node)[] {
  const resolved = styleCtx
    ? resolveStyleForView(styleCtx.persona?.style, styleCtx.persona?.color, styleCtx.view, styleCtx.isLight, styleCtx.surfaces)
    : undefined
  const between = withTimestampsAndChannels(inDm, emojiDrawer(text))
  const words = (plain: string): (string | Node)[] => {
    const segs = parseMessageLinks(plain, scope).segments
    if (!resolved?.expressive || !styleCtx) {
      return segs.flatMap((seg) =>
        seg.type === 'link' && seg.href ? [makeSmartLink(seg.href, seg.display || seg.text)] : withTags(seg.text, names, between))
    }
    const frag = document.createElement('span')
    for (const seg of segs) {
      if (seg.type === 'link' && seg.href) {
        frag.append(makeSmartLink(seg.href, seg.display || seg.text))
      } else {
        appendStyledText(frag, seg.text, styleCtx.persona, styleCtx.view, styleCtx.isLight, (chunk) => withTags(chunk, names, between), styleCtx.surfaces, resolved)
      }
    }
    return Array.from(frag.childNodes)
  }
  const of = (nodes: readonly Inline[]): (string | Node)[] => nodes.flatMap((one): (string | Node)[] => {
    if (one.kind === 'text') return words(one.text)
    if (one.kind === 'code') return [make('code', 'mdcode', one.text)]
    const tag = one.kind === 'bold' ? 'strong'
      : one.kind === 'italic' ? 'em'
        : one.kind === 'underline' ? 'u'
          : one.kind === 'strike' ? 's'
            : 'span'
    const el = make(tag, one.kind === 'spoiler' ? 'spoiler' : '')
    if (one.kind === 'spoiler') {
      el.tabIndex = 0
      el.title = t.spoilerShow
      el.addEventListener('click', (event) => { event.stopPropagation(); el.classList.add('shown') })
      el.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); el.classList.add('shown') } })
    }
    el.append(...of(one.children))
    return [el]
  })
  const blocks = format(text)
  const [firstWords, lastWords] = wordBlockEnds(blocks)
  const frameOpen = showFrames ? (resolved?.frameOpen || '') : ''
  const frameClose = showFrames ? (resolved?.frameClose || '') : ''
  const frameColor = resolved?.frameColor || ''
  const wrapBlock = (idx: number, content: (string | Node)[]): (string | Node)[] => {
    const out: (string | Node)[] = []
    if (frameOpen && idx === firstWords) out.push(makeFrameGlyph(frameOpen, frameColor))
    out.push(...content)
    if (frameClose && idx === lastWords) out.push(makeFrameGlyph(frameClose, frameColor))
    return out
  }
  return blocks.flatMap((block, idx): (string | Node)[] => {
    if (block.kind === 'para') return wrapBlock(idx, of(block.children))
    if (block.kind === 'heading') {
      const h = make('span', `mdh mdh${block.level}`)
      h.append(...wrapBlock(idx, of(block.children)))
      return [h]
    }
    if (block.kind === 'subtext') {
      const sub = make('span', 'mdsubtext')
      sub.append(...wrapBlock(idx, of(block.children)))
      return [sub]
    }
    if (block.kind === 'list') {
      const list = make('span', `mdlist ${block.ordered ? 'mdol' : 'mdul'}`)
      for (let ii = 0; ii < block.items.length; ii++) {
        const item = block.items[ii]!
        const row = make('span', 'mdli')
        if (item.indent > 0) row.style.paddingLeft = `${item.indent * 16}px`
        const marker = make('span', 'mdli-mark', item.marker ?? '•')
        if (resolved?.expressive) {
          marker.style.color = resolved.accent
          marker.style.fontWeight = 'inherit'
          marker.style.fontStyle = 'inherit'
        }
        const body = make('span', 'mdli-body')
        const children = of(item.children)
        if (frameOpen && idx === firstWords && ii === 0) row.append(makeFrameGlyph(frameOpen, frameColor))
        body.append(...children)
        if (frameClose && idx === lastWords && ii === block.items.length - 1) body.append(makeFrameGlyph(frameClose, frameColor))
        row.append(marker, body)
        list.append(row)
      }
      return [list]
    }
    if (block.kind === 'quote') {
      const quote = make('span', 'mdquote')
      quote.append(...wrapBlock(idx, of(block.children)))
      return [quote]
    }
    const pre = make('pre', 'mdpre')
    const head = make('span', 'mdpre-head')
    const langLabel = make('span', 'mdpre-lang', block.lang || 'code')
    const copyBtn = textButton('mdpre-copy', t.copyText, (event) => {
      event.stopPropagation()
      void navigator.clipboard?.writeText(block.text).then(() => {
        copyBtn.textContent = t.copied
        copyBtn.classList.add('copied')
        window.setTimeout(() => {
          copyBtn.textContent = t.copyText
          copyBtn.classList.remove('copied')
        }, 1600)
      }).catch(() => {})
    })
    head.append(langLabel, copyBtn)
    const code = make('code', 'mdpre-code')
    for (const tok of highlightCode(block.text, block.lang)) {
      if (tok.kind === 'plain') code.append(tok.text)
      else code.append(make('span', `tok-${tok.kind}`, tok.text))
    }
    pre.append(head, code)
    return [pre]
  })
}

/**
 * Canonical Web base message text renderer shared across room chat, DMs, threads, DM dock, and live style previews.
 * Always executes the canonical Markdown contract (`shared/format.ts`) AND layers `persona.style` (`resolveStyleForView`)
 * underneath cleanly, matching Desktop Rust GPUI, Android Compose, and iOS SwiftUI.
 */
export function renderMessageBody(
  host: HTMLElement,
  text: string,
  opts: {
    scope: InviteHostScope
    names: readonly string[]
    style?: MessageStyleContext
    /** Optional pre-parsed link segments to avoid duplicate link scanning on the non-markdown fast path. */
    parsedSegments?: ReturnType<typeof parseMessageLinks>['segments']
    /** Skip link parsing (e.g. compact preview where only text/markdown/style matter). */
    skipMentions?: boolean
    /** In a private conversation, whatever Messages shows meanwhile. */
    inDm?: boolean
    /** Show prefix/suffix signs (true on first message of a group, false on grouped follow-ups). */
    showFrames?: boolean
  },
): void {
  host.classList.add('rooftop-rich')
  applyJapaneseLangIfKana(host, text)
  const styleCtx = opts.style
  const inDm = opts.inDm ?? !!conversation()
  const showFrames = opts.showFrames ?? true
  const resolved = styleCtx
    ? resolveStyleForView(styleCtx.persona?.style, styleCtx.persona?.color, styleCtx.view, styleCtx.isLight, styleCtx.surfaces)
    : undefined
  if (hasFormat(text)) {
    host.append(...formatted(text, opts.scope, opts.names, styleCtx, inDm, showFrames))
    if (styleCtx) decorateMsgBody(host, styleCtx.persona, styleCtx.view, styleCtx.isLight, styleCtx.surfaces, false, resolved)
  } else {
    const segments = opts.parsedSegments ?? parseMessageLinks(text, opts.scope).segments
    const between = withTimestampsAndChannels(inDm, emojiDrawer(text))
    const mentionFn = opts.skipMentions ? (chunk: string) => [chunk] : (chunk: string) => withTags(chunk, opts.names, between)
    for (const seg of segments) {
      if (seg.type === 'link' && seg.href) {
        host.append(makeSmartLink(seg.href, seg.display || seg.text))
      } else if (styleCtx) {
        appendStyledText(host, seg.text, styleCtx.persona, styleCtx.view, styleCtx.isLight, mentionFn, styleCtx.surfaces, resolved)
      } else {
        host.append(...mentionFn(seg.text))
      }
    }
    if (styleCtx) decorateMsgBody(host, styleCtx.persona, styleCtx.view, styleCtx.isLight, styleCtx.surfaces, showFrames, resolved)
  }
}

/** One message. The first of a block shows the face, the name and the time; the next ones only their words, the time
 * on hover in the margin, the name kept for screen readers. */
/** Whose reactions are mine, and the name of each one who reacted. */
export interface Reacting { me: string; nameOf: (id: string) => string }
// Its name is its own: whichever outbox does not have it does nothing.
const retryPending = (nonce: string): void => { if (retryFiles(nonce)) return; home.retry(nonce); net.retry(nonce) }
const dropPending = (nonce: string): void => { if (dropFiles(nonce)) return; home.drop(nonce); net.drop(nonce) }
/** A press on a message of ours on its way: again, or taken back, whole or one file. True when it was one. */
export function pressPending(target: Element): boolean {
  const { retry, dropFile, dropSend } = target.closest<HTMLElement>('[data-retry], [data-drop-file], [data-drop-send]')?.dataset ?? {}
  if (retry) retryPending(retry)
  else if (dropFile) { const [nonce, slot] = dropFile.split(':'); dropFiles(nonce!, Number(slot)) }
  else if (dropSend) dropPending(dropSend)
  else return false
  return true
}
/** Our messages of this conversation, or this room's text, that the server has not written yet. */
export function pendingHere({ friend, channel }: Where): PendingLine[] {
  return friend ? filesWaiting(friend, '', home.pending(friend)) : channel ? filesWaiting(channel, net.base, net.pending(channel)) : []
}
/** A line of ours not written yet: greyed « Sending… », or « Not sent » with Retry and Delete. */
export function pendingLine(line: HTMLElement, one: PendingLine): HTMLElement {
  line.classList.add('pending')
  if (one.state === 'failed') line.classList.add('failed')
  delete line.dataset.message
  line.dataset.pending = one.nonce
  // Our own words, and a state said aloud once elsewhere: the log does not read them again at each change.
  line.setAttribute('aria-live', 'off')
  const said = line.querySelector('.bub') ?? line
  const files = one.out ? filesState(one.nonce) : null
  if (files) { line.classList.add('has-files'); said.append(files); return line }
  const state = make('span', 'sendstate')
  if (one.state === 'sending') state.append(make('em', '', wordsWaiting(one)))
  else {
    const retry = make('button', 'b b-quiet sendretry', t.sendRetry)
    retry.type = 'button'
    retry.dataset.retry = one.nonce
    const drop = make('button', 'b b-quiet senddrop', t.sendDrop)
    drop.type = 'button'
    drop.dataset.dropSend = one.nonce
    state.append(make('em', '', t.sendFailed), ' · ', retry, ' ', drop)
  }
  said.append(state)
  return line
}
const LOADED_PIC_URLS = new Set<string>()
const MAX_LOADED_PIC_URLS = 400
function rememberLoadedPic(src: string): void {
  if (!src) return
  if (LOADED_PIC_URLS.size >= MAX_LOADED_PIC_URLS && !LOADED_PIC_URLS.has(src)) {
    const first = LOADED_PIC_URLS.values().next().value
    if (first !== undefined) LOADED_PIC_URLS.delete(first)
  }
  LOADED_PIC_URLS.add(src)
}

/** The files of a message, or of one on its way. */
function appendFiles(line: HTMLElement, message: Pick<Message, 'id' | 'files'>, fileAt: (id: string) => string, liveMedia?: Map<string, HTMLElement>): void {
  const wrapAttachment = (el: HTMLElement, file: FileRef): HTMLElement => {
    const spKey = `${message.id}:${file.id}`
    const isSpoiler = Boolean(file.spoiler) && !revealedSpoilers.has(spKey)
    if (file.id.startsWith('local:')) return sendingFile(el, file.id)
    if (!isSpoiler && !file.alt) return el
    const wrap = make('span', `att-wrap${isSpoiler ? ' att-spoiler' : ''}`)
    wrap.append(el)
    if (isSpoiler) {
      const veil = make('button', 'att-spoiler-veil', 'SPOILER')
      veil.type = 'button'
      veil.dataset.revealSpoiler = spKey
      veil.title = t.spoilerShow
      wrap.append(veil)
    }
    if (file.alt) {
      const altBtn = make('button', 'att-alt-badge', 'ALT')
      altBtn.type = 'button'
      altBtn.title = file.alt
      altBtn.dataset.altText = file.alt
      wrap.append(altBtn)
    }
    return wrap
  }
  for (const file of message.files ?? []) {
    if (isImageType(file.type)) {
      const picture = make('img', 'pic')
      picture.dataset.feature = 'media.animated_gif_webp'
      picture.dataset.fileId = file.id
      picture.dataset.fileName = file.name || `image.${file.type.split('/')[1] ?? 'png'}`
      picture.dataset.fileType = file.type
      if (file.size) picture.dataset.fileSize = t.bytes(file.size)
      picture.alt = file.alt ?? ''
      picture.loading = 'lazy'
      picture.draggable = false
      if (file.width && file.height) {
        picture.width = file.width
        picture.height = file.height
        picture.style.aspectRatio = `${file.width} / ${file.height}`
        picture.style.width = `min(100%, ${file.width}px, calc(var(--pic-max-h, 180px) * ${file.width / file.height}))`
      }
      const srcUrl = fileAt(file.id)
      const alreadyLoaded = LOADED_PIC_URLS.has(srcUrl)
      if (!alreadyLoaded) picture.classList.add('pic-loading')
      let retryCount = 0
      const markReady = (animate: boolean): void => {
        picture.classList.remove('pic-loading', 'pic-failed')
        picture.removeAttribute('data-pic-failed')
        rememberLoadedPic(srcUrl)
        if (animate && !alreadyLoaded) picture.classList.add('pic-ready')
      }
      picture.addEventListener('load', () => {
        markReady(true)
        holdTheEnd()
      })
      picture.addEventListener('error', () => {
        picture.classList.remove('pic-loading', 'pic-ready')
        picture.classList.add('pic-failed')
        picture.dataset.picFailed = '1'
        picture.title = tr("Échec du chargement · Cliquer pour réessayer", 'Failed to load · Click to retry')
      })
      picture.addEventListener('click', (event) => {
        if (picture.dataset.picFailed !== '1') return
        event.preventDefault()
        event.stopPropagation()
        retryCount += 1
        picture.classList.remove('pic-failed', 'pic-ready')
        picture.removeAttribute('data-pic-failed')
        picture.classList.add('pic-loading')
        picture.removeAttribute('title')
        const sep = srcUrl.includes('?') ? '&' : '?'
        picture.src = `${srcUrl}${sep}r=${retryCount}`
      })
      picture.src = srcUrl
      if (picture.complete && picture.naturalWidth > 0) markReady(false)
      line.append(wrapAttachment(picture, file))
    } else if (isVideoType(file.type) || isAudioType(file.type)) {
      const mediaKey = `${message.id}:${file.id}`
      const posterUrl = isVideoType(file.type) && file.poster && /^[a-f0-9]{32}$/.test(file.poster) ? fileAt(file.poster) : undefined
      const card = liveMedia?.get(mediaKey) ?? mediaCard(file, fileAt(file.id), mediaKey, posterUrl)
      line.append(wrapAttachment(card, file))
    } else {
      line.append(wrapAttachment(fileCard(file, fileAt(file.id)), file))
    }
  }
}
/** What a line is drawn from, beside its message: the conversation, the reader's look, what is already on screen. */
export interface LineLook {
  /** The conversation it is in; null in a room's text. */
  friend: string | null
  fileAt: (id: string) => string
  names?: readonly string[]
  /** The first of a block: the face, the name and the time. */
  head?: boolean
  picture?: string
  reacting?: Reacting
  liveMedia?: Map<string, HTMLElement>
  liveLinks?: Map<string, HTMLElement>
  styleView?: ChatStyleView
  dmSide?: 'mine' | 'theirs'
  trScope?: string
  surfaces?: readonly string[]
  replyImageFallback?: string
  replyTextFallback?: string
  willEncrypt?: boolean
  /** Ours, not written yet: its time is the server's to say. */
  waiting?: boolean
  /** The field its words are being rewritten in. */
  rewriting?: HTMLTextAreaElement
}
export function lineOf(message: Message, look: LineLook): HTMLElement {
  const {
    friend: dmConv, fileAt, names = [], head = true, picture, reacting, liveMedia, liveLinks, styleView = readerStyleView(), dmSide,
    trScope = '', surfaces = [], replyImageFallback, replyTextFallback, willEncrypt = false, waiting = false, rewriting,
  } = look
  const e2eeUnreadable = e2eeUnreadableReasonFor(message)
  const isMentionedRow = !e2eeUnreadable && !message.wizz && !message.sound && !message.event && messagePingsMe(message, message.channel, names)
  const dmCls = dmSide ? (dmSide === 'mine' ? ' dm-mine' : ' dm-theirs') : ''
  const line = make('p', `${head ? 'opens' : 'follows'}${message.reply ? ' has-reply' : ''}${isMentionedRow ? ' mentions-me' : ''}${dmCls}`)
  line.dataset.message = String(message.id)
  line.title = new Date(message.at).toLocaleString(locale)
  const isLight = isLightTheme()
  const persona = message.persona
  const shownName = lineAuthor(message, () => undefined, () => undefined).name
  line.dataset.copyAuthor = shownName
  if (message.reply) {
    if (message.reply.gone) {
      const ref = make('span', 'replyref gone')
      const ico = make('i', 'replyref-ico')
      ico.innerHTML = icon('reply')
      ref.append(ico, make('em', '', t.replyDeleted))
      line.append(ref)
    } else {
      const ref = make('button', 'replyref b b-quiet')
      ref.type = 'button'
      ref.dataset.jumpReply = String(message.reply.id)
      ref.title = t.replyJump
      const ico = make('i', 'replyref-ico')
      ico.innerHTML = icon('reply')
      const thumbId = message.reply.image || replyImageFallback
      const replyShownText = replyTextFallback || message.reply.text
      const snipEl = make('span', 'replyref-text')
      applyJapaneseLangIfKana(snipEl, replyShownText)
      snipEl.append(...withTags(replyShownText, names, replaceEmojisInText))
      if (thumbId) {
        const thumb = make('img', 'replyref-thumb') as HTMLImageElement
        thumb.src = fileAt(thumbId)
        thumb.alt = ''
        thumb.loading = 'lazy'
        thumb.decoding = 'async'
        ref.append(ico, make('b', '', message.reply.name), thumb, snipEl)
      } else {
        ref.append(ico, make('b', '', message.reply.name), snipEl)
      }
      line.append(ref)
    }
  }
  if (rewriting) line.classList.add('is-editing')
  const edited = message.edited && !rewriting ? editedMark(message.edited) : null
  if (head) {
    const who = make('span', 'who')
    const authorMember = net.members.get(message.author)
    const rank = rankIn(authorMember, message.channel)
    const dispRole = !message.webhook && !isGroupId(message.channel) && authorMember ? memberDisplayRole(authorMember, net.roles) : null
    const explicitCol = !message.webhook && styleView !== 'sober' ? (persona?.color ?? authorMember?.color) : undefined
    const nameCol = explicitCol ?? (dispRole?.isCustomOrStaff ? dispRole.color : undefined)
    // A rank's colour is stronger than any other: given only when nobody chose one.
    const nameEl = explicitCol ? make('b', '', shownName) : ranked(make('b', '', shownName), rank)
    if (nameCol) nameEl.style.color = readableOn(nameCol, isLight, surfaces)
    const dmFriend = dmConv ? home.friends.get(message.author) : undefined
    const dmGroupMember = dmConv && isGroupId(dmConv) ? home.groups.get(dmConv)?.people.find((p) => p.id === message.author) : undefined
    const isAltPersona = Boolean(persona?.handle && norm(persona.handle) !== norm(shownName))
    const isOfficialAuthor = Boolean(dmConv && !isAltPersona && (message.author === SUPPORT_BOT_ID || dmFriend?.official))
    const isRooftopTeamAuthor = !isOfficialAuthor && !isAltPersona && (dmConv
      ? Boolean((dmSide !== 'mine' && (dmFriend?.rooftopTeam || dmGroupMember?.rooftopTeam)) || (!dmSide && message.author === home.owner && home.staff))
      : Boolean(authorMember?.rooftopTeam && isTrustedRooftopServer(net.base)))
    const isBotAuthor = Boolean(!dmConv && !isOfficialAuthor && !isAltPersona && !message.webhook && authorMember?.bot)
    const verifiedNode = isOfficialAuthor ? officialBadgeEl() : isRooftopTeamAuthor ? teamBadgeEl() : null
    const botNode = isBotAuthor ? botBadgeEl() : null
    who.append(nameEl, ...(botNode ? [botNode] : []), ...(verifiedNode ? [verifiedNode] : []), ...guestTag(rank))
    if (message.webhook) {
      const badge = make('span', 'wh-badge', 'WEBHOOK')
      const col = /^#[0-9a-fA-F]{6}$/.test(message.webhook.color ?? '') ? message.webhook.color! : WEBHOOK_COLORS[0]
      badge.style.setProperty('--wh-col', col)
      who.append(badge)
    } else {
      const realHandle = persona?.handle ?? net.members.get(message.author)?.handle
      if (realHandle && norm(realHandle) !== norm(shownName)) {
        const hEl = make('span', 'persona-handle', `@${realHandle}`)
        hEl.title = t.profileRealHandle(realHandle)
        who.append(hEl)
      }
    }
    if (!waiting) who.append(make('time', '', stamp(message.at)))
    if (edited) who.append(edited)
    if (message.webhook) {
      const col = /^#[0-9a-fA-F]{6}$/.test(message.webhook.color ?? '') ? message.webhook.color! : WEBHOOK_COLORS[0]
      const firstEmb = message.embeds?.[0]
      const avCol = firstEmb?.color !== undefined && !firstEmb?.workflow ? embedColorHex(firstEmb.color, col) : col
      const avIcon = cleanWebhookIcon(firstEmb?.icon) ?? (firstEmb?.workflow ? 'rocket' : 'zap')
      const avId = typeof message.webhook.avatar === 'string' && /^[0-9a-f]{32}$/.test(message.webhook.avatar) ? message.webhook.avatar : ''
      const av = createAvatar({
        kind: 'webhook',
        name: shownName,
        src: avId ? fileAt(avId) : undefined,
        color: avCol,
        iconName: avIcon,
        alt: shownName,
      })
      line.append(av, who, ' ')
    } else if (isOfficialAuthor) {
      line.append(createAvatar({ kind: 'official', name: shownName }), who, ' ')
    } else {
      const av = face(shownName, picture, 'round')
      // Its ring says a writing style's colour, never a rank's: that one is on the name.
      if (persona?.color && styleView !== 'sober') av.style.setProperty('--face-ring', `color-mix(in srgb, ${persona.color} 72%, transparent)`)
      line.append(av, who, ' ')
    }
  } else line.append(...(waiting ? [] : [make('time', '', stamp(message.at))]), make('b', 'sr', shownName), ' ')
  // Between two, the words are in a bubble of their own: its time and what it answers stand over it, its reactions under.
  const said = dmSide ? make('span', 'bub') : line
  if (dmSide) line.append(said)
  const gif = e2eeUnreadable ? null : gifIn(message.text)
  // Its words being rewritten: the field stands where they were, the rest of the line as it is.
  if (rewriting) said.append(editBox(rewriting))
  else if (e2eeUnreadable) {
    const notice = make('span', `msg-e2ee-notice is-${e2eeUnreadable.replace(/_/g, '-')}`)
    const icoName = e2eeUnreadable === 'syncing'
      ? 'refresh-cw'
      : e2eeUnreadable === 'waiting_for_peer_invite'
        ? 'clock'
        : 'lock'
    const ico = make('i', 'msg-e2ee-ico')
    ico.innerHTML = icon(icoName)
    const label = e2eeUnreadable === 'syncing'
      ? tr('Synchronisation des clés en cours…', 'Syncing encryption keys…')
      : e2eeUnreadable === 'waiting_for_peer_invite'
        ? tr('En attente d’une clé d’un autre appareil ou membre en ligne.', 'Waiting for a key from another online device or member.')
        : e2eeUnreadable === 'store_unavailable'
          ? tr('Clés chiffrées indisponibles : recharge la page ou réessaie dans Paramètres > Compte.', 'Encrypted keys unavailable: reload the page or retry in Settings > Account.')
          : tr('Message chiffré avant l’ajout de cet appareil.', 'Encrypted before this device joined.')
    notice.append(ico, make('span', 'msg-e2ee-text', label))
    if (e2eeUnreadable === 'pre_join_vault_locked') {
      const btn = make('button', 'msg-e2ee-unlock') as HTMLButtonElement
      btn.type = 'button'
      btn.dataset.openE2eeVault = '1'
      btn.innerHTML = `${icon('shield')}<span></span>`
      btn.lastElementChild!.textContent = tr('Déverrouiller le coffre', 'Unlock key vault')
      notice.append(btn)
    }
    said.append(notice)
  }
  // A GIF plays where its link would be; one to three emoji alone are shown large, as people mean them.
  else if (gif) said.append(gifImage(gif))
  else if (onlyEmoji(message.text)) {
    const jumbo = make('span', 'jumbo')
    setEmojiText(jumbo, message.text.trim(), 'jumbo-emoji')
    said.append(jumbo)
  }
  else {
    const scope = inviteScope()
    const trState = getMsgTranslationState(trScope, message.id, message.text)
    const showingTranslated = Boolean(trState?.entry && !trState.entry.showOriginal && !trState.entry.sameLanguage)
    const { text: rawDisplayText, invites, parsed } = wordsAndCards(message, scope, willEncrypt)
    const displayText = rawDisplayText
    if (displayText) {
      if (!parsed.linksOnly) {
        const body = make('span', 'msgtext')
        renderMessageBody(body, displayText, {
          scope,
          names,
          parsedSegments: parsed.segments,
          style: { persona, view: styleView, isLight, surfaces },
          inDm: !!dmConv,
          // Keep chosen text frame decorations on grouped continuation messages too (matches Desktop, iOS, and Android).
          showFrames: true,
        })
        const foldInfo = message.id > 0 ? longMessageStats(displayText) : { collapsible: false, lines: 0 }
        if (foldInfo.collapsible) {
          const expKey = longMsgKey(dmConv, message.id)
          const isExp = expandedLongMsgs.has(expKey)
          const foldWrap = make('div', 'msg-fold')
          foldWrap.dataset.expanded = isExp ? '1' : '0'
          foldWrap.append(body)
          const btn = make('button', 'b b-soft b-sm msg-expand')
          btn.type = 'button'
          btn.dataset.expandMsg = expKey
          btn.dataset.lines = String(foldInfo.lines)
          btn.setAttribute('aria-expanded', isExp ? 'true' : 'false')
          btn.innerHTML = `${icon(isExp ? 'chevron-up' : 'chevron-down')}<span></span>`
          btn.lastElementChild!.textContent = isExp ? t.showLess : t.showMoreLines(foldInfo.lines)
          said.append(foldWrap, btn)
        } else {
          said.append(body)
        }
        if (trState?.loading) {
          said.append(make('span', 'msg-tr-note', tr('Traduction…', 'Translating…')))
        } else if (trState?.entry && !trState.entry.sameLanguage) {
          if (showingTranslated) {
            const trBox = make('div', 'msg-tr-box')
            applyJapaneseLangIfKana(trBox, trState.entry.text)
            trBox.append(...emojiDrawer(trState.entry.text)(trState.entry.text))
            said.append(trBox)
          }
          const note = make('span', 'msg-tr-note')
          const toggleBtn = make('button', 'msg-tr-toggle')
          toggleBtn.type = 'button'
          toggleBtn.dataset.toggleTr = trState.key
          if (showingTranslated) {
            note.append(make('span', '', tr('Traduit', 'Translated')), make('span', '', '·'))
            toggleBtn.textContent = tr('Masquer', 'Hide')
          } else {
            note.append(make('span', '', tr('Traduction masquée', 'Translation hidden')), make('span', '', '·'))
            toggleBtn.textContent = tr('Afficher la traduction', 'Show translation')
          }
          note.append(toggleBtn)
          said.append(note)
        } else if (leftTooLong(trScope, message, (dmConv ? home.owner : net.me) ?? '')) {
          said.append(make('span', 'msg-tr-note', tooLongWords()))
        }
      }
      for (const hint of parsed.links) {
        const linkKey = `${message.id}:${hint.href}`
        said.append(liveLinks?.get(linkKey) ?? linkCard(hint, linkKey))
      }
    }
    for (const invite of invites) said.append(inviteCard(invite))
    if (dmSide && !rawDisplayText.trim() && invites.length > 0 && !message.files?.length && !message.embeds?.length) {
      line.classList.add('dm-invite-only')
    }
  }
  // Custom webhook logos replace the generic wireframe icon on primary cards; without one, avoid repeating the head tile icon.
  const hasCustomWebhookAvatar = Boolean(message.webhook?.avatar && /^[0-9a-f]{32}$/.test(message.webhook.avatar))
  const updatedAt = Math.max(message.at ?? 0, message.edited ?? 0)
  for (const [eidx, emb] of (message.embeds ?? []).entries()) {
    const hideCardIcon = Boolean(message.webhook) && eidx === 0 && (hasCustomWebhookAvatar || head)
    said.append(webhookEmbedCard(emb, message.webhook?.color, updatedAt, hideCardIcon))
  }
  // A line under a block's head says it was edited after its words, where its time shows only on hover.
  if (edited && !head) (said.querySelector('.msgtext') ?? said).append(' ', edited)
  appendFiles(said, message, fileAt, liveMedia)
  if (message.reactions?.length && reacting) line.append(reactionRow(message.reactions, reacting))
  return line
}

net.on(() => { if (net.status !== 'online' && searchState.jumpTo) searchState.jumpTo = null })
