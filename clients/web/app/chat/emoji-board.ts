/** The emoji and GIF board. */
import { type CustomEmoji, type Gif, gifIn, customEmojiTokenName, gifText } from '../../../../shared/protocol'
import { QUICK, EMOJI_CATEGORIES, type EmojiEntry, matchesCustomEmojiQuery, searchUnicodeEmojis } from '../../runtime/emoji'
import { icon } from '../../icons'
import { rooftopEmojiNode } from '../../runtime/emoji-sprites'
import { frecent } from '../../runtime/frecency'
import { isStarter, type Played } from '../../../../shared/soundbox'
import { lang, t } from '../../words'
import { clamp } from '../../scene'
import { $, addresses, kept, make, net } from '../core'
import '../shell'
import {
  addSound, composerFor, customEmojiImg, desk, frontGifsAvailable, home, maySoundIn, online,
  paintControls, playIn, paintReplyBar, refreshSay, replyIn,
  reportTelemetry, scrollToEnd, sendChannelTextWithE2ee, sendDmTextWithE2ee, showNoticeToast, soundBoard,
  soundboxState, soundMenu, mainView, thumb, toggleSoundboxFav, tr, 
  closeMenu, menu, whereKey, paintBars,
} from '../index'
import type { TalkView, Where } from './talk-view'

// ---- emoji and GIFs: a board for the text being written or for a reaction under a line, a bar of three
// emoji over the line under the mouse, and the emoji people put under a message

// The emoji and GIFs one uses most come first: how often, and how lately.
const emojiUsed = frecent<string>(kept, 'rooftop.emoji.used', (emoji) => emoji, 48, (item): item is string => typeof item === 'string' && item.length <= 16)
// The list kept before (the last sixteen, newest first) is where the ranking starts.
try { const before: unknown = JSON.parse(kept.get('rooftop.emoji') || '[]'); if (Array.isArray(before)) emojiUsed.seed(before.filter((one): one is string => typeof one === 'string')) } catch { /* nothing kept */ }
const keepEmoji = (emoji: string): void => emojiUsed.use(emoji)
/** Until one has used others, the board starts on these, as the desktop app does (rooftop-core's store). */
const STARTING = ['😂', '🔥', '❤️', '👍', '🎉', '👀', '🫡', '💀']
/** The emoji offered first: one's most used, and the usual six until there are enough of them. */
export const quickEmoji = (count: number): string[] => [...new Set([...emojiUsed.top(count), ...QUICK])].slice(0, count)
const gifsUsed = frecent<Gif>(kept, 'rooftop.gifs.used', (gif) => gif.url, 48, (item): item is Gif => !!item && typeof item === 'object' && typeof (item as Gif).url === 'string' && !!gifIn((item as Gif).url) && typeof (item as Gif).preview === 'string')
/** An emoji under a line of this conversation, or taken back when it was already mine. */
export function react({ friend, channel }: Where, id: number, emoji: string): void {
  if (friend) home.react(friend, id, emoji)
  else if (channel) net.react(id, emoji)
  else return
  keepEmoji(emoji)
}

export const boardBox = $('#board')
export let boardMode: 'gif' | 'emoji' | 'sound' | null = null
/** The line a reaction goes under; 0 when the board writes into the text. */
export let boardFor = 0
export let boardAnchor: Element | null = null
let gifs: Gif[] = []
let gifQuery = '', gifPage = 0, gifMore = false, gifAsk = 0, gifNext = false, gifTimer = 0
let emojiQuery = ''
/** Active Apple emoji category tab (`null` = Frequently Used + Smileys, `0..8` = specific category). */
let emojiActiveCat: number | null = null
const MAX_EMOJI_SEARCH_RESULTS = 120
let gifState: 'loading' | 'ready' | 'down' = 'loading'
/** An id this install keeps for KLIPY, so the GIFs it offers learn what this person sends: never their account. */
function gifWho(): string {
  let who = kept.get('rooftop.gifs')
  if (!who) { who = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`; kept.set('rooftop.gifs', who) }
  return who
}
/** The view it was opened from: the text it writes in, or the line it reacts to, is there. */
export let boardView: TalkView = mainView
/** The conversation it was opened for. Another one in that view since: nothing chosen in it may leave. */
let boardWhere = ''
const placeOf = (view: TalkView): string => { const where = view.where(); return `${whereKey(where)}|${where.channel ? where.base : ''}` }
/** Opened from a bar, and not from a line or from the block of a call. */
const fromBar = (): boolean => !boardFor && (!boardAnchor || !!boardAnchor.closest('.say'))
/** From the block of a call: the sounds of that call, and nothing for the conversation Messages keeps behind. */
const fromCall = (): boolean => !boardFor && !fromBar()
/** Its conversation has changed, or the bar or the lines it was opened from are no longer on screen. */
function boardStray(): boolean {
  if (!boardMode) return true
  if (fromCall()) return false
  if (placeOf(boardView) === boardWhere && (boardFor ? boardView.lines : boardView.say.form).checkVisibility({ visibilityProperty: true })) return false
  closeBoard()
  return true
}
export function openBoard(
  mode: 'gif' | 'emoji' | 'sound',
  forLine = 0,
  anchor: Element | null = null,
  view: TalkView = mainView,
): void {
  boardFor = forLine
  boardAnchor = anchor
  if (fromCall()) mode = 'sound'
  // No GIF service here: its board is never shown, whatever asks for it.
  if (mode === 'gif' && !frontGifsAvailable) mode = 'emoji'
  if (mode !== 'sound') soundboxState.boardNote = ''
  if (mode === 'emoji' && boardMode !== 'emoji') {
    emojiQuery = ''
    emojiActiveCat = null
    $<HTMLInputElement>('#emojifind').value = ''
    $('#emojifindclear').hidden = true
  }
  boardMode = mode
  boardView = view
  boardWhere = placeOf(view)
  if (thumb && !forLine) {
    if (document.activeElement === view.say.field) view.say.field.blur()
  }
  boardBox.hidden = false
  paintBars()
  paintBoard()
  placeBoard()
  paintControls()
  if (mode === 'gif') { if (!gifs.length || gifState === 'down') void loadGifs(); if (!thumb) $<HTMLInputElement>('#gifind').focus() }
  if (mode === 'emoji' && !thumb) $<HTMLInputElement>('#emojifind').focus()
}
/** The service has no GIFs after all: open on them, the board shows the emoji, as on the desktop app. */
export function leaveGifs(): void {
  if (boardMode === 'gif') openBoard('emoji', boardFor, boardAnchor, boardView)
}
/** The board opened from this view goes with it. */
export const closeBoardOf = (view: TalkView): void => { if (boardMode && boardView === view) closeBoard() }
/** The button that opened it, pressed again, puts it away. */
export function toggleBoard(mode: 'gif' | 'emoji' | 'sound', anchor: Element, view: TalkView = mainView): void {
  if (boardMode === mode && !boardFor && boardView === view) closeBoard()
  else openBoard(mode, 0, anchor, view)
}
/** The same for the line a reaction goes under. */
export const boardOn = (view: TalkView, id: number): boolean => !!boardMode && boardFor === id && boardView === view
export function closeBoard(): void {
  const from = boardMode && fromBar() ? boardView : null
  // Drawn again at the next opening: what one uses most may have changed meanwhile.
  $('#boardbody').dataset.shown = ''
  boardMode = null
  boardFor = 0
  boardView = mainView
  boardBox.hidden = true
  paintBars()
  boardBox.classList.remove('sheet')
  boardBox.style.bottom = ''
  soundboxState.boardNote = ''
  // A search is for now: the board opens again on one's own GIFs and what is trending.
  if (gifQuery) { gifQuery = ''; $<HTMLInputElement>('#gifind').value = ''; gifs = []; clearTimeout(gifTimer) }
  if (emojiQuery) { emojiQuery = ''; $<HTMLInputElement>('#emojifind').value = ''; $('#emojifindclear').hidden = true }
  $<HTMLInputElement>('#soundfind').value = ''
  emojiActiveCat = null
  if (from) writeAgain(from)
  paintControls()
}
/** The board put away: the keyboard goes back to the bar it was opened from, unless something else has it. */
function writeAgain({ say }: TalkView): void {
  const now = document.activeElement
  if (thumb || !say.field.checkVisibility() || (now && now !== document.body && !boardBox.contains(now) && !say.form.contains(now))) return
  say.field.focus({ preventScroll: true })
}
/** Over what opened it, anchored to the trigger button (works even when room chat is collapsed!). */
export function placeBoard(): void {
  const isSheet = thumb
  boardBox.classList.toggle('sheet', isSheet)
  if (isSheet) {
    boardBox.style.left = ''
    boardBox.style.top = ''
    boardBox.style.bottom = 'var(--kb-inset, 0px)'
    return
  }
  boardBox.style.bottom = ''
  // From a bar, over it, at its end: the same place whichever button opened it. From the voice dock or a line, over that.
  const bar = fromBar() ? boardView.say.form.getBoundingClientRect() : null
  const at = bar?.width ? bar : (boardAnchor ?? boardView.say.form).getBoundingClientRect()
  const { offsetWidth: width, offsetHeight: height } = boardBox
  const left = clamp(at !== bar && at.left + width + 8 <= innerWidth ? at.left - 16 : at.right - width, 8, innerWidth - width - 8)
  boardBox.style.left = `${left}px`
  boardBox.style.top = `${at.top - height - 8 >= 8 ? at.top - height - 8 : clamp(at.bottom + 8, 8, innerHeight - height - 8)}px`
}
async function loadGifs(next = false): Promise<void> {
  const asked = ++gifAsk
  const page = next ? gifPage + 1 : 1
  gifNext = next
  if (!next) { gifState = 'loading'; paintBoard() }
  try {
    const got = await fetch(`${addresses.front}/api/gifs?${new URLSearchParams({ q: gifQuery.trim(), page: String(page), lang, who: gifWho() })}`)
    if (!got.ok) throw new Error(`gifs ${got.status}`)
    const read = await got.json() as { gifs: Gif[]; more: boolean }
    if (asked !== gifAsk) return
    gifs = next ? [...gifs, ...read.gifs] : read.gifs
    gifMore = read.more
    gifPage = page
    gifState = 'ready'
  } catch {
    if (asked !== gifAsk) return
    if (!next) { gifs = []; gifState = 'down' }
    gifMore = false
  }
  gifNext = false
  paintBoard()
}
/** A server's own emoji in the board; `top` is the first answer to a search. */
function customEmojiButton(ce: CustomEmoji, top = false): HTMLButtonElement {
  const token = `:${ce.name}:`
  const button = make('button', top ? 'b emoji-custom-btn emoji-top-hit' : 'b emoji-custom-btn')
  button.type = 'button'
  button.dataset.emoji = token
  button.title = token
  button.append(customEmojiImg(ce, 'picker-emoji'))
  return button
}
function unicodeEmojiButton(entry: EmojiEntry, top = false): HTMLButtonElement {
  const button = make('button', top ? 'b emoji-top-hit' : 'b')
  button.type = 'button'
  button.dataset.emoji = entry.glyph
  button.title = entry.keywords.split(' ').slice(0, 3).join(' · ')
  button.append(rooftopEmojiNode(entry.glyph, 'picker-emoji'))
  return button
}
export function paintBoard(): void {
  if (!boardMode) return
  boardBox.classList.toggle('reacting', !!boardFor)
  boardBox.classList.toggle('gif', boardMode === 'gif')
  boardBox.classList.toggle('emoji', boardMode === 'emoji')
  boardBox.classList.toggle('sound', boardMode === 'sound')
  for (const tab of boardBox.querySelectorAll<HTMLElement>('[data-board]')) {
    tab.classList.toggle('on', tab.dataset.board === boardMode)
    tab.hidden = tab.dataset.board === 'sound' ? boardMode !== 'sound' && !maySoundIn(boardView.where()) : fromCall() || (tab.dataset.board === 'gif' && !frontGifsAvailable)
  }
  const body = $('#boardbody')
  if (boardMode === 'sound') { soundBoard(body, fromCall() ? null : boardView.where().friend); return }
  if (boardMode === 'emoji') {
    const serverEmojis = online() && !boardView.where().friend ? net.emojis : []
    const q = emojiQuery.trim()
    paintEmojiCategoryDock(!!q)
    const emojiKey = `emoji:${q}:${emojiActiveCat ?? 'rec'}:${serverEmojis.map((e) => e.id).join(',')}`
    if (body.dataset.shown === emojiKey) return
    body.dataset.shown = emojiKey
    const sections: HTMLElement[] = []
    if (q) {
      const matchedCustom = serverEmojis.filter((ce) => matchesCustomEmojiQuery(ce.name, q))
      const matchedUnicode = searchUnicodeEmojis(q).slice(0, MAX_EMOJI_SEARCH_RESULTS)
      if (matchedCustom.length) {
        const grid = make('div', 'emojigrid')
        grid.append(...matchedCustom.map((ce, idx) => customEmojiButton(ce, idx === 0)))
        sections.push(make('h3', '', tr('Emojis du serveur', 'Server emojis')), grid)
      }
      if (matchedUnicode.length) {
        const grid = make('div', 'emojigrid')
        grid.append(...matchedUnicode.map((entry, idx) => unicodeEmojiButton(entry, !matchedCustom.length && idx === 0)))
        sections.push(make('h3', '', t.emojiResults), grid)
      }
      if (!sections.length) {
        sections.push(make('p', 'boardnote', t.emojiNone))
      }
      body.replaceChildren(...sections)
      body.scrollTop = 0
      return
    }
    if (emojiActiveCat !== null) {
      const cat = EMOJI_CATEGORIES[emojiActiveCat]
      if (cat) {
        const grid = make('div', 'emojigrid')
        grid.append(...cat.emojis.map((entry) => unicodeEmojiButton(entry)))
        sections.push(make('h3', '', t.emojiBoards[emojiActiveCat] ?? tr(cat.fr, cat.en)), grid)
      }
      body.replaceChildren(...sections)
      body.scrollTop = 0
      return
    }
    if (serverEmojis.length) {
      const grid = make('div', 'emojigrid')
      grid.append(...serverEmojis.map((ce) => customEmojiButton(ce)))
      sections.push(make('h3', '', tr('Emojis du serveur', 'Server emojis')), grid)
    }
    const recent = [...new Set([...emojiUsed.top(16), ...STARTING])].slice(0, 16).filter((e) => {
      const cn = customEmojiTokenName(e)
      return !cn || serverEmojis.some((ce) => ce.name === cn)
    })
    const smileys = EMOJI_CATEGORIES[0]
    if (recent.length) {
      const grid = make('div', 'emojigrid')
      for (const emoji of recent) {
        const cn = customEmojiTokenName(emoji)
        const ce = cn ? serverEmojis.find((one) => one.name === cn) : undefined
        const button = make('button', ce ? 'b emoji-custom-btn' : 'b')
        button.type = 'button'
        button.dataset.emoji = emoji
        if (ce) {
          button.title = emoji
          button.append(customEmojiImg(ce, 'picker-emoji'))
        } else {
          button.append(rooftopEmojiNode(emoji, 'picker-emoji'))
        }
        grid.append(button)
      }
      sections.push(make('h3', '', t.emojiRecent), grid)
    }
    if (smileys) {
      const grid = make('div', 'emojigrid')
      grid.append(...smileys.emojis.map((entry) => unicodeEmojiButton(entry)))
      sections.push(make('h3', '', t.emojiBoards[0] ?? tr(smileys.fr, smileys.en)), grid)
    }
    body.replaceChildren(...sections)
    body.scrollTop = 0
    return
  }
  body.dataset.shown = 'gif'
  // Nothing searched: the GIFs one sends most, then what is trending.
  mineShown = gifQuery.trim() ? [] : gifsUsed.top(12)
  const mine = mineShown.length ? [make('h3', '', t.gifRecent), gifGrid(mineShown, 'mygif')] : []
  if (!gifs.length) { body.replaceChildren(...mine, make('p', 'boardnote', gifState === 'loading' ? '…' : gifState === 'down' ? t.gifDown : t.gifNone)); return }
  body.replaceChildren(...mine, ...(mine.length ? [make('h3', '', t.gifTrending)] : []), gifGrid(gifs, 'gif'))
}
/** Fixed bottom category bar (`Recents` + 9 Unicode 16.0 category buttons). */
function paintEmojiCategoryDock(searching: boolean): void {
  const dock = document.getElementById('emojicats')
  if (!dock) return
  if (!dock.childElementCount) {
    const rec = make('button', 'b')
    rec.type = 'button'
    rec.dataset.emojiCat = 'rec'
    rec.title = t.emojiRecent
    rec.setAttribute('aria-label', t.emojiRecent)
    rec.innerHTML = icon('clock')
    dock.append(rec)
    EMOJI_CATEGORIES.forEach((cat, idx) => {
      const btn = make('button', 'b')
      btn.type = 'button'
      btn.dataset.emojiCat = String(idx)
      const label = t.emojiBoards[idx] ?? tr(cat.fr, cat.en)
      btn.title = label
      btn.setAttribute('aria-label', label)
      btn.append(rooftopEmojiNode(cat.icon, 'dock-emoji'))
      dock.append(btn)
    })
  }
  for (const btn of dock.querySelectorAll<HTMLElement>('[data-emoji-cat]')) {
    const key = btn.dataset.emojiCat
    const on = !searching && (key === 'rec' ? emojiActiveCat === null : emojiActiveCat === Number(key))
    btn.classList.toggle('on', on)
  }
}

/** Pick the top matching emoji when pressing Enter inside a non-empty emoji search query. */
function pickTopSearchEmoji(stay: boolean): void {
  if (boardStray()) return
  const q = emojiQuery.trim()
  if (!q) return
  const serverEmojis = online() && !boardView.where().friend ? net.emojis : []
  const customHit = serverEmojis.find((ce) => matchesCustomEmojiQuery(ce.name, q))
  const picked = customHit ? `:${customHit.name}:` : searchUnicodeEmojis(q)[0]?.glyph
  if (picked) {
    pickEmoji(picked, stay)
    $('#boardbody').dataset.shown = ''
  }
}

/** GIFs shown in the board, but sent from the list of one's own. */
let mineShown: Gif[] = []
/** Two columns, each GIF under the shorter one, as the boards people know lay them out. */
function gifGrid(list: Gif[], kind: 'gif' | 'mygif'): HTMLElement {
  const columns = [make('div'), make('div')]
  const tall = [0, 0]
  list.forEach((gif, i) => {
    const button = make('button', 'b b-quiet gifpick')
    button.type = 'button'
    button.dataset[kind] = String(i)
    button.title = gif.title
    button.setAttribute('aria-label', gif.title || 'GIF')
    const image = make('img')
    image.src = gif.preview
    image.alt = ''
    image.loading = 'lazy'
    const initRatio = gif.width > 0 && gif.height > 0 ? gif.width / gif.height : 1.6
    if (gif.width > 0 && gif.height > 0) {
      image.style.aspectRatio = `${gif.width} / ${gif.height}`
    } else {
      image.style.aspectRatio = '16 / 10'
    }
    image.addEventListener('load', () => {
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        image.style.aspectRatio = `${image.naturalWidth} / ${image.naturalHeight}`
      }
    }, { once: true })
    button.append(image)
    const shorter = tall[0]! <= tall[1]! ? 0 : 1
    columns[shorter]!.append(button)
    tall[shorter]! += 1 / initRatio
  })
  const grid = make('div', 'gifgrid')
  grid.append(...columns)
  return grid
}
function pickEmoji(emoji: string, stay: boolean): void {
  if (boardFor) {
    const targetId = boardFor
    const { lines, where } = boardView
    react(where(), targetId, emoji)
    closeBoard()
    closeMenu()
    lines.dispatchEvent(new CustomEvent('dismiss-linebar', { detail: targetId }))
    return
  }
  const input = boardView.say.field
  const start = input.selectionStart ?? input.value.length
  input.setRangeText(emoji, start, input.selectionEnd ?? start, 'end')
  refreshSay(boardView.say)
  keepEmoji(emoji)
  $('#boardbody').dataset.shown = ''
  // Shift keeps the board open for another.
  if (!stay) closeBoard()
  if (!thumb) input.focus()
}
let gifSendInFlight = false
let gifSendGuardTimer: ReturnType<typeof setTimeout> | null = null
function acquireGifSendGuard(): () => void {
  gifSendInFlight = true
  if (gifSendGuardTimer) clearTimeout(gifSendGuardTimer)
  gifSendGuardTimer = setTimeout(() => {
    gifSendGuardTimer = null
    gifSendInFlight = false
  }, 15_000)
  return () => {
    if (gifSendGuardTimer) {
      clearTimeout(gifSendGuardTimer)
      gifSendGuardTimer = null
    }
    gifSendInFlight = false
  }
}
function sendGif(gif: Gif): void {
  if (gifSendInFlight) return
  const view = boardView
  const where = view.where()
  const { friend, channel } = where
  const key = whereKey(where)
  const answered = replyIn(view.say)
  const reply = answered?.id
  const onErr = (): void => {
    showNoticeToast(
      friend
        ? tr('Envoi bloqué pour éviter une rétrogradation non chiffrée.', 'Send blocked to prevent an unencrypted downgrade.')
        : tr('Envoi dans le salon chiffré impossible.', 'Could not send to encrypted channel.'),
      'warn',
    )
  }
  const done = (ok: boolean): void => {
    if (!ok) {
      onErr()
      return
    }
    // Gone with the GIF, unless another message is being answered by now.
    if (answered && desk.reply(key) === answered) {
      desk.answer(key, null)
      const say = composerFor(key)
      if (say) paintReplyBar(say)
    }
    reportTelemetry('feat_gif', friend ? 'dm' : 'room')
    gifsUsed.use(gif)
    $('#boardbody').dataset.shown = ''
    if (whereKey(view.where()) === key) scrollToEnd(view)
  }
  const release = acquireGifSendGuard()
  closeBoard()
  if (friend) { void sendDmTextWithE2ee(friend, gifText(gif), reply).then(done).catch(onErr).finally(release) }
  else if (channel) { void sendChannelTextWithE2ee(channel, gifText(gif), reply, !!answered?.quiet).then(done).catch(onErr).finally(release) }
  else { release() }
}
/** For the conversation of its bar, where one goes on writing with the board open; or for the call. */
export function playHere(played: Played): void {
  if (boardStray()) return
  playIn(played, fromCall() ? null : boardView.where().friend)
  if (fromBar()) writeAgain(boardView)
}
$('#docksound').addEventListener('click', (ev) => { ev.stopPropagation(); toggleBoard('sound', $('#docksound')) })
boardBox.addEventListener('click', (event) => {
  if (boardStray()) return
  const target = event.target as Element
  const favBtn = target.closest<HTMLElement>('[data-sound-fav]')
  if (favBtn?.dataset.soundFav) {
    event.stopPropagation()
    toggleSoundboxFav(favBtn.dataset.soundFav)
    return
  }
  const ownMore = target.closest<HTMLElement>('[data-sound-more]')
  if (ownMore?.dataset.soundMore) {
    event.stopPropagation()
    const r = ownMore.getBoundingClientRect()
    soundMenu(ownMore.dataset.soundMore, r.left, r.bottom + 4, ownMore)
    return
  }
  const tab = target.closest<HTMLElement>('[data-board]')
  if (tab) {
    const searched = boardBox.contains(document.activeElement)
    openBoard(tab.dataset.board as 'gif' | 'emoji' | 'sound', 0, boardAnchor, boardView)
    if (searched && !thumb && boardMode === 'sound') $<HTMLInputElement>('#soundfind').focus()
    return
  }
  const starter = target.closest<HTMLElement>('[data-box]')?.dataset.box
  if (starter && isStarter(starter)) { playHere({ box: starter }); return }
  const own = target.closest<HTMLElement>('[data-own]')?.dataset.own
  const mineSound = own ? home.sounds.find((one) => one.file === own) : undefined
  if (mineSound) { playHere({ file: mineSound.file, name: mineSound.name }); return }
  if (target.closest('[data-addsound]')) { addSound(); return }
  const emojiCat = target.closest<HTMLElement>('[data-emoji-cat]')?.dataset.emojiCat
  if (emojiCat !== undefined) {
    emojiActiveCat = emojiCat === 'rec' ? null : Number(emojiCat)
    if (emojiQuery) {
      emojiQuery = ''
      $<HTMLInputElement>('#emojifind').value = ''
      $('#emojifindclear').hidden = true
    }
    paintBoard()
    return
  }
  const emoji = target.closest<HTMLElement>('[data-emoji]')?.dataset.emoji
  if (emoji) { pickEmoji(emoji, (event as MouseEvent).shiftKey); $('#boardbody').dataset.shown = ''; return }
  const index = target.closest<HTMLElement>('[data-gif]')?.dataset.gif
  const mineAt = target.closest<HTMLElement>('[data-mygif]')?.dataset.mygif
  const gif = index !== undefined ? gifs[Number(index)] : mineAt !== undefined ? mineShown[Number(mineAt)] : undefined
  if (gif) sendGif(gif)
})
$('#soundfind').addEventListener('input', () => paintBoard())
boardBox.addEventListener('contextmenu', (event) => {
  const own = (event.target as Element).closest<HTMLElement>('[data-own]')
  if (own?.dataset.own && soundMenu(own.dataset.own, event.clientX, event.clientY, own)) { event.preventDefault(); event.stopPropagation() }
})
$('#gifind').addEventListener('input', () => {
  gifQuery = $<HTMLInputElement>('#gifind').value
  clearTimeout(gifTimer)
  gifTimer = window.setTimeout(() => void loadGifs(), 250)
})
$('#gifind').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault()
    gifQuery = $<HTMLInputElement>('#gifind').value
    clearTimeout(gifTimer)
    void loadGifs()
  }
})
$('#emojifind').addEventListener('input', () => {
  emojiQuery = $<HTMLInputElement>('#emojifind').value
  $('#emojifindclear').hidden = !emojiQuery
  paintBoard()
})
$('#emojifind').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault()
    pickTopSearchEmoji(event.shiftKey)
  }
})
$('#emojifindclear').addEventListener('click', () => {
  emojiQuery = ''
  const input = $<HTMLInputElement>('#emojifind')
  input.value = ''
  $('#emojifindclear').hidden = true
  paintBoard()
  input.focus()
})
$('#boardbody').addEventListener('scroll', () => {
  const body = $('#boardbody')
  if (boardMode === 'gif' && gifMore && !gifNext && body.scrollHeight - body.scrollTop - body.clientHeight < 300) void loadGifs(true)
})
// A press anywhere else puts the board away.
document.addEventListener('pointerdown', (event) => {
  const view = boardView
  const written = fromBar()
  if (boardMode && !(event.target as Element).closest('#board, .say-gif, .say-emoji, .say-sound, #docksound, #docktools, .udock-sfx, #menu, [data-react-add]')) {
    closeBoard()
    // On nothing one can use, the press leaves the keyboard nowhere, or on some lines: it only put the board away.
    if (written) addEventListener('click', () => setTimeout(() => {
      const now = document.activeElement
      if ((now === document.body || now?.matches('.lines')) && view.say.field.checkVisibility() && getSelection()?.isCollapsed !== false && !menu.open && !boardMode) view.say.field.focus({ preventScroll: true })
    }), { once: true })
  }
}, true)
addEventListener('resize', () => { if (boardMode) placeBoard() })
