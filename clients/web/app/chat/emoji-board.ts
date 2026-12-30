/** The emoji and GIF board. */
import { type CustomEmoji, type Gif, gifIn, customEmojiTokenName, gifText } from '../../../../shared/protocol'
import { QUICK, EMOJI_CATEGORIES, type EmojiEntry, matchesCustomEmojiQuery, searchUnicodeEmojis } from '../../runtime/emoji'
import { rooftopEmojiNode } from '../../runtime/emoji-sprites'
import { frecent } from '../../runtime/frecency'
import { isStarter } from '../../../../shared/soundbox'
import { lang, t } from '../../words'
import { win, clamp } from '../../scene'
import { $, addresses, kept, make, net } from '../core'
import '../shell'
import {
  activeDraftTranslateScope, addSound, closeComposerDrawer, conversation, customEmojiImg, draftTranslateLangs, home, online,
  openDraftTranslateMenu, openStyleMenu, paintControls, playIn, replyingTo, replyQuiet,
  reportTelemetry, requestTranslateDraft, scrollToEnd, searchState, sendChannelTextWithE2ee, sendDmTextWithE2ee, setReply, showNoticeToast, sizeSayInput, soundBoard,
  soundboxState, soundMenu, syncSendButton, textTarget, thumb, toggleSoundboxFav, tr,
  closeMenu,
} from '../index'

// ---- emoji and GIFs: a board for the text being written or for a reaction under a line, a bar of three
// emoji over the line under the mouse, and the emoji people put under a message

// The emoji and GIFs one uses most come first: how often, and how lately.
const emojiUsed = frecent<string>(kept, 'rooftop.emoji.used', (emoji) => emoji, 48, (item): item is string => typeof item === 'string' && item.length <= 16)
// The list kept before (the last sixteen, newest first) is where the ranking starts.
try { const before: unknown = JSON.parse(kept.get('rooftop.emoji') || '[]'); if (Array.isArray(before)) emojiUsed.seed(before.filter((one): one is string => typeof one === 'string')) } catch { /* nothing kept */ }
const keepEmoji = (emoji: string): void => emojiUsed.use(emoji)
/** The emoji offered first: one's most used, and the usual six until there are enough of them. */
export const quickEmoji = (count: number): string[] => [...new Set([...emojiUsed.top(count), ...QUICK])].slice(0, count)
const gifsUsed = frecent<Gif>(kept, 'rooftop.gifs.used', (gif) => gif.url, 48, (item): item is Gif => !!item && typeof item === 'object' && typeof (item as Gif).url === 'string' && !!gifIn((item as Gif).url) && typeof (item as Gif).preview === 'string')
/** An emoji under a line of what is on screen, or taken back when it was already mine. */
export function react(id: number, emoji: string, dmId?: string): void {
  const friend = dmId ?? conversation()
  if (friend) home.react(friend, id, emoji)
  else if (searchState.shownChannel) net.react(id, emoji)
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
export interface BoardTarget {
  input?: HTMLTextAreaElement
  dmId: string
}
let boardTarget: BoardTarget | null = null
export function openBoard(
  mode: 'gif' | 'emoji' | 'sound',
  forLine = 0,
  anchor: Element | null = null,
  target: BoardTarget | null = null,
): void {
  closeComposerDrawer()
  if (mode !== 'sound') soundboxState.boardNote = ''
  if (mode === 'emoji' && boardMode !== 'emoji') {
    emojiQuery = ''
    emojiActiveCat = null
    $<HTMLInputElement>('#emojifind').value = ''
    $('#emojifindclear').hidden = true
  }
  boardMode = mode
  boardFor = forLine
  boardAnchor = anchor
  boardTarget = target
  if ((thumb || win.classList.contains('compact')) && !forLine) {
    const sayIn = document.getElementById('sayinput') as HTMLTextAreaElement | null
    if (document.activeElement === sayIn) sayIn?.blur()
  }
  boardBox.hidden = false
  paintBoard()
  placeBoard()
  paintControls()
  if (mode === 'gif') { if (!gifs.length || gifState === 'down') void loadGifs(); if (!thumb) $<HTMLInputElement>('#gifind').focus() }
  if (mode === 'emoji' && !thumb) $<HTMLInputElement>('#emojifind').focus()
}
export function closeBoardIfTargeting(dmId?: string): void {
  if (!boardTarget) return
  if (dmId === undefined || boardTarget.dmId === dmId) closeBoard()
}
export function closeBoard(): void {
  // Drawn again at the next opening: what one uses most may have changed meanwhile.
  $('#boardbody').dataset.shown = ''
  boardMode = null
  boardFor = 0
  boardTarget = null
  boardBox.hidden = true
  boardBox.classList.remove('sheet')
  boardBox.style.bottom = ''
  soundboxState.boardNote = ''
  // A search is for now: the board opens again on one's own GIFs and what is trending.
  if (gifQuery) { gifQuery = ''; $<HTMLInputElement>('#gifind').value = ''; gifs = []; clearTimeout(gifTimer) }
  if (emojiQuery) { emojiQuery = ''; $<HTMLInputElement>('#emojifind').value = ''; $('#emojifindclear').hidden = true }
  emojiActiveCat = null
  paintControls()
}
/** Over what opened it, anchored to the trigger button (works even when room chat is collapsed!). */
export function placeBoard(): void {
  const isSheet = thumb || win.classList.contains('compact')
  boardBox.classList.toggle('sheet', isSheet)
  if (isSheet) {
    boardBox.style.left = ''
    boardBox.style.top = ''
    boardBox.style.bottom = 'var(--kb-inset, 0px)'
    return
  }
  boardBox.style.bottom = ''
  const sayRect = $('#say').getBoundingClientRect()
  const anchorRect = (boardAnchor ?? $('#say')).getBoundingClientRect()
  const useAnchor = !!boardFor || !!boardTarget || sayRect.width < 10 || boardAnchor === $('#docktools') || boardAnchor === $('#docksound') || !!boardAnchor?.classList.contains('udock-sfx')
  const at = useAnchor ? anchorRect : sayRect
  const { offsetWidth: width, offsetHeight: height } = boardBox
  const left = useAnchor && anchorRect.left + width + 8 <= innerWidth
    ? clamp(anchorRect.left - 16, 8, innerWidth - width - 8)
    : clamp((useAnchor ? anchorRect.right : sayRect.right) - width, 8, innerWidth - width - 8)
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
  const button = make('button', top ? 'b b-quiet emoji-custom-btn emoji-top-hit' : 'b b-quiet emoji-custom-btn')
  button.type = 'button'
  button.dataset.emoji = token
  button.title = token
  button.append(customEmojiImg(ce, 'picker-emoji'))
  return button
}
function unicodeEmojiButton(entry: EmojiEntry, top = false): HTMLButtonElement {
  const button = make('button', top ? 'b b-quiet emoji-top-hit' : 'b b-quiet')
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
    if (tab.dataset.board === 'sound') tab.hidden = !!boardTarget
  }
  const body = $('#boardbody')
  if (boardMode === 'sound') { soundBoard(body); return }
  if (boardMode === 'emoji') {
    const serverEmojis = online() && !conversation() && !boardTarget ? net.emojis : []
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
    const recent = emojiUsed.top(16).filter((e) => {
      const cn = customEmojiTokenName(e)
      return !cn || serverEmojis.some((ce) => ce.name === cn)
    })
    const smileys = EMOJI_CATEGORIES[0]
    if (recent.length) {
      const grid = make('div', 'emojigrid')
      for (const emoji of recent) {
        const cn = customEmojiTokenName(emoji)
        const ce = cn ? serverEmojis.find((one) => one.name === cn) : undefined
        const button = make('button', ce ? 'b b-quiet emoji-custom-btn' : 'b b-quiet')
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
    const rec = make('button', 'b b-quiet')
    rec.type = 'button'
    rec.dataset.emojiCat = 'rec'
    rec.title = t.emojiRecent
    rec.setAttribute('aria-label', t.emojiRecent)
    rec.append(rooftopEmojiNode('🕒', 'dock-emoji'))
    dock.append(rec)
    EMOJI_CATEGORIES.forEach((cat, idx) => {
      const btn = make('button', 'b b-quiet')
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
  const q = emojiQuery.trim()
  if (!q) return
  const serverEmojis = online() && !conversation() ? net.emojis : []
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
    react(targetId, emoji, boardTarget?.dmId)
    closeBoard()
    closeMenu()
    document.getElementById('lines')?.dispatchEvent(new CustomEvent('dismiss-linebar', { detail: targetId }))
    const actsBar = document.querySelector<HTMLElement>('.linebar')
    if (actsBar) actsBar.hidden = true
    return
  }
  const mainInput = $<HTMLTextAreaElement>('#sayinput')
  if (boardTarget && !boardTarget.input?.isConnected) { closeBoard(); return }
  const input = boardTarget?.input ?? mainInput
  const start = input.selectionStart ?? input.value.length
  input.setRangeText(emoji, start, input.selectionEnd ?? start, 'end')
  if (input === mainInput) {
    sizeSayInput()
    syncSendButton()
  } else {
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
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
  if (boardTarget) {
    if (!boardTarget.input?.isConnected) { closeBoard(); return }
    const dmId = boardTarget.dmId
    const release = acquireGifSendGuard()
    closeBoard()
    void sendDmTextWithE2ee(dmId, gifText(gif))
      .then((ok) => {
        if (!ok) {
          showNoticeToast(tr('Envoi bloqué pour éviter une rétrogradation non chiffrée.', 'Send blocked to prevent an unencrypted downgrade.'), 'warn')
          return
        }
        reportTelemetry('feat_gif', 'dm')
        gifsUsed.use(gif)
        $('#boardbody').dataset.shown = ''
      })
      .catch(() => {
        showNoticeToast(tr('Envoi bloqué pour éviter une rétrogradation non chiffrée.', 'Send blocked to prevent an unencrypted downgrade.'), 'warn')
      })
      .finally(release)
    return
  }
  const friend = conversation()
  const reply = replyingTo && replyingTo.target === textTarget() ? replyingTo.id : undefined
  const quiet = replyQuiet()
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
    if (reply && replyingTo?.id === reply) setReply(null)
    reportTelemetry('feat_gif', friend ? 'dm' : 'room')
    gifsUsed.use(gif)
    $('#boardbody').dataset.shown = ''
    scrollToEnd()
  }
  const release = acquireGifSendGuard()
  closeBoard()
  if (friend) { void sendDmTextWithE2ee(friend, gifText(gif), reply).then(done).catch(onErr).finally(release) }
  else if (searchState.shownChannel) { void sendChannelTextWithE2ee(searchState.shownChannel, gifText(gif), reply, quiet).then(done).catch(onErr).finally(release) }
  else { release() }
}
$('#stylebutton')?.addEventListener('click', (event) => { event.stopPropagation(); closeBoard(); openStyleMenu() })
{
  const trBtn = document.getElementById('translatebutton')
  if (trBtn) {
    let trLongTimer: ReturnType<typeof setTimeout> | null = null
    let trLongFired = false
    const clearTrLong = (): void => {
      if (trLongTimer) { clearTimeout(trLongTimer); trLongTimer = null }
    }
    trBtn.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      if (event.pointerType === 'mouse' && !thumb) return
      trLongFired = false
      clearTrLong()
      trLongTimer = setTimeout(() => {
        trLongTimer = null
        trLongFired = true
        closeBoard()
        openDraftTranslateMenu(trBtn)
      }, 450)
    })
    for (const evName of ['pointerup', 'pointercancel', 'pointerleave'] as const) {
      trBtn.addEventListener(evName, clearTrLong)
    }
    trBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      if (trLongFired) { trLongFired = false; return }
      closeBoard()
      const btn = event.currentTarget as HTMLElement
      const scope = activeDraftTranslateScope()
      const cur = scope ? draftTranslateLangs.get(scope) : undefined
      if (cur && $<HTMLTextAreaElement>('#sayinput').value.trim()) void requestTranslateDraft()
      else openDraftTranslateMenu(btn)
    })
    trBtn.addEventListener('contextmenu', (event) => {
      event.preventDefault()
      event.stopPropagation()
      clearTrLong()
      closeBoard()
      openDraftTranslateMenu(event.currentTarget as HTMLElement)
    })
  }
}
$('#gifbutton').addEventListener('click', () => { if (boardMode === 'gif' && !boardFor) closeBoard(); else openBoard('gif', 0, $('#gifbutton')) })
$('#emojibutton').addEventListener('click', () => { if (boardMode === 'emoji' && !boardFor) closeBoard(); else openBoard('emoji', 0, $('#emojibutton')) })
$('#soundbutton').addEventListener('click', () => { if (boardMode === 'sound' && !boardFor) closeBoard(); else openBoard('sound', 0, $('#soundbutton')) })
$('#docksound').addEventListener('click', (ev) => { ev.stopPropagation(); if (boardMode === 'sound' && !boardFor) closeBoard(); else openBoard('sound', 0, $('#docksound')) })
boardBox.addEventListener('click', (event) => {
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
  if (tab) { openBoard(tab.dataset.board as 'gif' | 'emoji' | 'sound', 0, boardAnchor, boardTarget); return }
  const starter = target.closest<HTMLElement>('[data-box]')?.dataset.box
  if (starter && isStarter(starter)) { playIn({ box: starter }); return }
  const own = target.closest<HTMLElement>('[data-own]')?.dataset.own
  const mineSound = own ? home.sounds.find((one) => one.file === own) : undefined
  if (mineSound) { playIn({ file: mineSound.file, name: mineSound.name }); return }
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
  if (boardMode && !(event.target as Element).closest('#board, #gifbutton, #emojibutton, #soundbutton, #docksound, #docktools, .udock-sfx, .dmd-emoji, #menu, [data-react-add]')) closeBoard()
}, true)
addEventListener('resize', () => { if (boardMode) placeBoard() })
