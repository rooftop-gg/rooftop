/** Message search and the quick switcher. */
import { type Channel, type Message } from '../../../../shared/protocol'
import {
  type SearchSort, searchHits, searchAutocompleteContext, foldWord, formatFilterValue, applySearchSuggestion,
  parseSearch,
} from '../../../../shared/search'
import { icon } from '../../icons'
import { glyphButton, iconTextButton, plainGlyphButton, textButton } from '../../buttons'
import { adjacentChannelId } from '../../../../shared/bookmarks'
import { lang, locale, t } from '../../words'
import { clamp, win } from '../../scene'
import { $, make, net } from '../core'
import { shell } from '../shell'
import {
  accountState, closeInbox, closeMenu, closePins, conversation, decryptChannelMessageForUi, discoverPanel, dmDockShows, face, goToFriend, home,
  inboxState, lootPanel, markServerAllRead, navigationState, notesOpen, jumpToNote, noteAsMessage, online, openDm, openMessage, openRoomChat, paint, presenceOf, requestJoinRoom,
  resolveAvatarUrl, roomIsNew, roomMembers, rooms, searchLocalE2ee, setTab, settingsControlsState, shownRoomId, tagCount, textOf, tr, typing,
} from '../index'
import type { Editing } from './talk-view'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const searchState = {} as {
  readRoom: string | null
  manualUnreadChannel: string | null
  newSince: number | null | undefined
  newBanner: { count: number; tagged: number } | null
  jumpTo: { channel: string; id: number } | null
  atTheEnd: boolean
  unreadBelow: number
  holdingEnd: boolean
  holdFrame: number
  lastLine: number
  shownChannel: string | null
  paintedAway: boolean
  editing: Editing | null
  lastMutualsAskedId: string | null
  lineAsked: { at: number; where: 'room' | 'dm' } | null
  /** A conversation's note asked for (a pin, a search result): followed until painted. */
  dmJump: { with: string; id: number } | null
}

// ---- the room's text: kept for those who were away, and no badge, counter or mention about it

searchState.shownChannel = null
searchState.lastLine = 0
searchState.editing = null
/** An edit or a delete just asked, and where: the refusal that follows is about it, said in words. */
searchState.lineAsked = null
/** A room whose text is being read from elsewhere: nobody hears you walk in to read it. */
searchState.readRoom = null
export const linesBox = $('#lines')
export const withOwnText = (): Channel[] => rooms().filter((room) => textOf(room).own)

/** A line says its time; its day is the label above it, the whole date its tooltip. */
export const stamp = (at: number): string => new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
/** The label over a day's lines: today, yesterday, or the day itself. */
export function dayName(at: number): string {
  const when = new Date(at), today = new Date()
  if (when.toDateString() === today.toDateString()) return t.today
  if (when.toDateString() === new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).toDateString()) return t.yesterday
  return when.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', ...(when.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) })
}
/** Lines of one person that follow within this time are one block, under one face and one name. */
export const BLOCK = 7 * 60_000
/** Reading the newest lines, you stay on them when a picture arrives or the box changes size. */
export const JUMP_BOTTOM_PX = 120
searchState.atTheEnd = true
searchState.holdingEnd = false
searchState.holdFrame = 0
searchState.unreadBelow = 0
/** The last message read before this text came on screen (null: nothing was new; undefined: not known yet). */

/** Channel explicitly marked as unread by the user: pause auto-markRead while still on screen. */
searchState.manualUnreadChannel = null
/** What was new then, said over the lines until Escape: how many, and how many tag you. */
searchState.newBanner = null
/**
 * The search of the place's texts: a field, the filters as chips to add, the results the latest first with the words
 * lit up; one opens its room's text on that line.
 */
export const searchPop = make('div', 'searchpop msgsearch')
searchPop.hidden = true
searchPop.setAttribute('role', 'dialog')
document.body.append(searchPop)
export const searchField = make('input', 'searchfield') as HTMLInputElement
searchField.type = 'search'
searchField.autocomplete = 'off'
searchField.spellcheck = false
// The highlighted row is told to a screen reader while the focus stays in the field.
searchField.setAttribute('role', 'combobox')
searchField.setAttribute('aria-autocomplete', 'list')
const searchClear = plainGlyphButton('b b-quiet b-icon searchclear', 'x', '', () => {
  searchField.value = ''
  askSearch(true)
  paintSearch()
  searchField.focus()
})
const searchClose = plainGlyphButton('b b-quiet b-icon searchclose', 'x', '', () => closeSearch(true))
const searchWell = make('div', 'searchwell')
searchWell.innerHTML = icon('search')
searchWell.append(searchField, searchClear)
const searchTop = make('div', 'searchtop')
searchTop.append(searchWell, searchClose)
const searchScopes = make('div', 'searchscopes')
const searchChips = make('div', 'searchchips')
const searchSuggest = make('div', 'searchsuggest')
searchSuggest.id = 'searchsuggest'
searchSuggest.setAttribute('role', 'listbox')
searchSuggest.hidden = true
const searchBar = make('div', 'searchbar')
searchBar.hidden = true
const searchList = make('div', 'searchlist')
searchList.id = 'searchlist'
searchList.setAttribute('role', 'listbox')
searchPop.append(searchTop, searchScopes, searchChips, searchSuggest, searchBar, searchList)
type WebSearchScope = 'current' | 'all_dms' | 'everywhere'
let searchAsked = ''
let searchDmTarget: string | null = null
let searchPlace = ''
/** The button it is under, and what was on screen when it opened. */
let searchAnchor: HTMLElement | null = null
/** The friend whose small window it was asked in, null for what is behind. */
let searchFriend: string | null = null
let searchFrom = ''
/** The highlighted row, among the suggestions or else the results: the arrows move it, Enter takes it. */
let searchSel = 0
let searchScope: WebSearchScope = 'current'
let searchSort: SearchSort = 'newest'
interface WebSearchOrigin {
  kind: 'dm' | 'group' | 'channel'
  chatName: string
  serverName?: string
  serverUrl?: string
  parentChannelId?: string
  targetChannel: string
}
let searchOrigins = new Map<string, WebSearchOrigin>()
let searchFound: { messages: Message[]; more: boolean; words: string[]; serverCursorId?: number } = { messages: [], more: false, words: [] }
let searchTimer = 0
searchState.dmJump = null
searchState.lastMutualsAskedId = null

interface SearchSuggestionItem { label: string; hint?: string; insert: string }
/** Text with the found words lit up (prefix + filename/camelCase aware). */
function litUp(text: string, words: readonly string[]): (string | HTMLElement)[] {
  const out: (string | HTMLElement)[] = []
  let at = 0
  for (const hit of searchHits(text, words, { prefix: true })) {
    out.push(text.slice(at, hit.start), make('mark', '', text.slice(hit.start, hit.end)))
    at = hit.end
  }
  out.push(text.slice(at))
  return out
}
const searchRows = (): HTMLButtonElement[] => [...(searchSuggest.hidden ? searchList : searchSuggest).querySelectorAll<HTMLButtonElement>('[role="option"]')]
function paintSearchSel(): void {
  const rows = searchRows()
  const at = Math.min(searchSel, rows.length - 1)
  for (const row of searchList.querySelectorAll('[role="option"]')) { row.removeAttribute('id'); row.setAttribute('aria-selected', 'false') }
  rows.forEach((row, i) => { row.id = `searchrow-${i}`; row.setAttribute('aria-selected', String(i === at)) })
  searchField.setAttribute('aria-controls', searchSuggest.hidden ? searchList.id : searchSuggest.id)
  searchField.setAttribute('aria-expanded', String(rows.length > 0))
  if (rows[at]) searchField.setAttribute('aria-activedescendant', rows[at].id)
  else searchField.removeAttribute('aria-activedescendant')
}
function paintSearchSuggest(): void {
  fillSearchSuggest()
  searchClear.hidden = !searchField.value
  paintSearchSel()
}
function fillSearchSuggest(): void {
  const value = searchField.value
  const cursor = searchField.selectionStart ?? value.length
  const ctx = searchAutocompleteContext(value, cursor)
  if (!ctx) {
    searchSuggest.hidden = true
    searchSuggest.replaceChildren()
    searchChips.hidden = false
    return
  }
  const items: SearchSuggestionItem[] = []
  let heading = ''
  if (ctx.kind === 'empty') {
    heading = tr('FILTRES RAPIDES', 'QUICK FILTERS')
    // The filters are typed in French or in English, whatever the language: only what they mean is translated.
    const quick: SearchSuggestionItem[] = ([
      ['de:', 'from:', tr('Messages d’un membre', 'Messages from a member')],
      ['dans:', 'in:', tr('Messages d’un salon', 'Messages in a channel')],
      ['mentions:', 'mentions:', tr('Messages qui mentionnent @membre', 'Messages mentioning @member')],
      ['avec:image', 'has:image', tr('Contient une image', 'Contains an image')],
      ['avec:vidéo', 'has:video', tr('Contient une vidéo', 'Contains a video')],
      ['avec:fichier', 'has:file', tr('Contient un fichier', 'Contains a file')],
      ['épinglé:oui', 'pinned:true', tr('Messages épinglés', 'Pinned messages')],
    ] as const).filter(([, english]) => !(searchDmTarget && english === 'in:')).map(([french, english, hint]) => {
      const label = lang === 'fr' ? french : english // lang-ok: a filter as it is typed
      return { label, hint, insert: label }
    })
    items.push(...quick)
  } else if (ctx.kind === 'member') {
    heading = tr('MEMBRES', 'MEMBERS')
    const needle = foldWord(ctx.query)
    const seen = new Set<string>()
    const candidates = [...net.members.values()]
      .filter((m) => m.id !== 'bot' && !m.banned && m.name.trim())
      .filter((m) => {
        const key = foldWord(m.name.trim())
        if (seen.has(key)) return false
        seen.add(key)
        return !needle || key.includes(needle)
      })
      .sort((a, b) => {
        const af = foldWord(a.name.trim())
        const bf = foldWord(b.name.trim())
        const ap = needle && af.startsWith(needle) ? 0 : 1
        const bp = needle && bf.startsWith(needle) ? 0 : 1
        return ap - bp || af.localeCompare(bf)
      })
      .slice(0, 8)
    for (const m of candidates) {
      items.push({ label: `@${m.name}`, insert: `${ctx.key}:${formatFilterValue(m.name)}` })
    }
  } else if (ctx.kind === 'channel') {
    heading = tr('SALONS', 'CHANNELS')
    const needle = foldWord(ctx.query)
    const seen = new Set<string>()
    const names: string[] = []
    for (const r of rooms()) {
      const n = r.name.trim()
      if (!n) continue
      const k = foldWord(n)
      if (!seen.has(k)) { seen.add(k); names.push(n) }
    }
    for (const c of net.channels) {
      if (c.kind !== 'text') continue
      const n = c.name.trim()
      if (!n) continue
      const k = foldWord(n)
      if (!seen.has(k)) { seen.add(k); names.push(n) }
    }
    const candidates = names
      .filter((n) => !needle || foldWord(n).includes(needle))
      .sort((a, b) => {
        const af = foldWord(a)
        const bf = foldWord(b)
        const ap = needle && af.startsWith(needle) ? 0 : 1
        const bp = needle && bf.startsWith(needle) ? 0 : 1
        return ap - bp || af.localeCompare(bf)
      })
      .slice(0, 8)
    for (const n of candidates) {
      items.push({ label: `# ${n}`, insert: `${ctx.key}:${formatFilterValue(n)}` })
    }
  } else if (ctx.kind === 'has') {
    heading = tr('CONTENU', 'CONTAINS')
    const frKey = ctx.key.toLowerCase() === 'avec'
    const opts = frKey
      ? [
        { val: 'image', hint: 'Image ou photo' },
        { val: 'vidéo', hint: 'Fichier vidéo' },
        { val: 'audio', hint: 'Audio ou note vocale' },
        { val: 'fichier', hint: 'Pièce jointe' },
        { val: 'lien', hint: 'Lien URL' },
        { val: 'embed', hint: 'Carte intégrée' },
      ]
      : [
        { val: 'image', hint: 'Image or photo' },
        { val: 'video', hint: 'Video attachment' },
        { val: 'audio', hint: 'Audio or voice note' },
        { val: 'file', hint: 'Any attachment' },
        { val: 'link', hint: 'URL link' },
        { val: 'embed', hint: 'Rich embed' },
      ]
    const needle = foldWord(ctx.query)
    for (const o of opts) {
      if (!needle || foldWord(o.val).includes(needle)) {
        items.push({ label: `${ctx.key}:${o.val}`, hint: o.hint, insert: `${ctx.key}:${o.val}` })
      }
    }
  } else if (ctx.kind === 'pinned') {
    heading = tr('ÉPINGLÉS', 'PINNED')
    const frKey = ctx.key.toLowerCase() !== 'pinned'
    const opts = frKey
      ? [{ val: 'oui', hint: 'Messages épinglés uniquement' }, { val: 'non', hint: 'Messages non épinglés' }]
      : [{ val: 'true', hint: 'Pinned messages only' }, { val: 'false', hint: 'Unpinned messages' }]
    const needle = foldWord(ctx.query)
    for (const o of opts) {
      if (!needle || foldWord(o.val).includes(needle)) {
        items.push({ label: `${ctx.key}:${o.val}`, hint: o.hint, insert: `${ctx.key}:${o.val}` })
      }
    }
  }
  if (!items.length) {
    searchSuggest.hidden = true
    searchSuggest.replaceChildren()
    searchChips.hidden = false
    return
  }
  searchChips.hidden = ctx.kind === 'empty'
  const nodes: HTMLElement[] = [make('div', 'searchsuggest-head', heading)]
  for (const item of items) {
    const btn = make('button', 'searchsuggest-item') as HTMLButtonElement
    btn.type = 'button'
    btn.setAttribute('role', 'option')
    btn.append(make('span', 'searchsuggest-lbl', item.label))
    if (item.hint) btn.append(make('span', 'searchsuggest-hint', item.hint))
    btn.addEventListener('pointerdown', (e) => e.preventDefault())
    btn.addEventListener('click', () => {
      const applied = applySearchSuggestion(searchField.value, ctx.replaceStart, ctx.replaceEnd, item.insert)
      searchField.value = applied.value
      searchField.focus()
      searchField.setSelectionRange(applied.cursor, applied.cursor)
      searchSel = 0
      paintSearchSuggest()
      if (!item.insert.endsWith(':')) askSearch(true)
    })
    nodes.push(btn)
  }
  searchSuggest.replaceChildren(...nodes)
  searchSuggest.hidden = false
}
function nothingFound(): HTMLElement {
  const node = make('p', 'searchnone')
  node.innerHTML = icon('search')
  node.append(t.searchNone)
  return node
}
function paintSearch(): void {
  searchField.placeholder = t.searchHint
  searchPop.setAttribute('aria-label', t.searchMessages)
  for (const [button, says] of [[searchClear, tr('Effacer la recherche', 'Clear search')], [searchClose, tr('Fermer', 'Close')]] as const) {
    button.title = says
    button.setAttribute('aria-label', says)
  }
  // Scope toggle pills: Current (DM or Server) | All DMs | Everywhere
  const makeScopeBtn = (mode: WebSearchScope, glyph: string, label: string): HTMLButtonElement => {
    const b = iconTextButton(`searchscope-btn${searchScope === mode ? ' active' : ''}`, glyph, label, () => {
      if (searchScope === mode) return
      searchScope = mode
      searchSel = 0
      searchAsked = ''
      searchOrigins = new Map()
      searchFound = { messages: [], more: false, words: [] }
      paintSearch()
      if (searchField.value.trim()) askSearch(true)
      searchField.focus()
    })
    b.setAttribute('aria-pressed', String(searchScope === mode))
    return b
  }
  const scopeButtons: HTMLButtonElement[] = []
  if (searchDmTarget) {
    const dmTitle = home.friends.get(searchDmTarget)?.name ?? home.groups.get(searchDmTarget)?.name ?? ''
    scopeButtons.push(
      makeScopeBtn('current', 'message-square', `@ ${dmTitle || tr('Ce MP', 'This DM')}`),
      makeScopeBtn('all_dms', 'users', tr('Tous les MPs', 'All DMs')),
      makeScopeBtn('everywhere', 'globe', tr('Partout', 'Everywhere')),
    )
  } else if (online()) {
    const serverName = net.info?.name?.trim() || 'Rooftop'
    scopeButtons.push(
      makeScopeBtn('current', 'hash', serverName),
      makeScopeBtn('everywhere', 'globe', tr('Partout', 'Everywhere')),
    )
  } else {
    scopeButtons.push(
      makeScopeBtn('everywhere', 'globe', tr('Partout', 'Everywhere')),
      makeScopeBtn('all_dms', 'users', tr('Tous les MPs', 'All DMs')),
    )
  }
  searchScopes.replaceChildren(...scopeButtons)

  // A conversation has no channels to choose from.
  const noChannels = searchScope === 'all_dms' || (searchScope === 'current' && !!searchDmTarget)
  const chipsSig = `${lang}|${noChannels ? 1 : 0}`
  if (searchChips.dataset.shown !== chipsSig) {
    searchChips.dataset.shown = chipsSig
    searchChips.replaceChildren(...t.searchFilters.filter((filter) => !(noChannels && ['dans:', 'in:'].includes(filter))).map((filter) => {
      const chip = textButton('searchchip', filter, () => {
        const value = searchField.value
        const sep = value && !value.endsWith(' ') ? ' ' : ''
        const tail = filter.endsWith(':') ? '' : ' '
        searchField.value = `${value}${sep}${filter}${tail}`
        searchField.focus()
        searchField.setSelectionRange(searchField.value.length, searchField.value.length)
        searchSel = 0
        paintSearchSuggest()
        if (!filter.endsWith(':')) askSearch(true)
      })
      return chip
    }))
  }
  paintSearchSuggest()
  // Sort toggle header when a search query is active.
  searchBar.hidden = !searchAsked
  if (searchAsked) {
    const countLabel = searchFound.messages.length
      ? `${searchFound.messages.length}${searchFound.more ? '+' : ''} ${tr(searchFound.messages.length > 1 ? 'résultats' : 'résultat', searchFound.messages.length > 1 ? 'results' : 'result')}`
      : tr('Résultats', 'Results')
    const sortGroup = make('div', 'searchsort')
    sortGroup.setAttribute('role', 'group')
    const makeSortBtn = (mode: SearchSort, label: string): HTMLButtonElement => {
      const b = make('button', `searchsort-btn${searchSort === mode ? ' active' : ''}`, label) as HTMLButtonElement
      b.type = 'button'
      b.setAttribute('aria-pressed', String(searchSort === mode))
      b.addEventListener('click', () => {
        if (searchSort === mode) return
        searchSort = mode
        searchSel = 0
        searchFound = { messages: [], more: false, words: [] }
        searchOrigins = new Map()
        paintSearch()
        if (searchAsked) {
          if (searchScope === 'everywhere' || searchScope === 'all_dms') {
            home.searchAll(searchAsked, { scope: searchScope === 'all_dms' ? 'dms' : 'all', sort: searchSort, limit: 50 })
          } else if (searchDmTarget) {
            home.searchDm(searchDmTarget, searchAsked, { sort: searchSort, limit: 50 })
          } else {
            net.search(searchAsked, undefined, searchSort)
          }
        }
      })
      return b
    }
    sortGroup.append(makeSortBtn('newest', t.searchSortNewest), makeSortBtn('oldest', t.searchSortOldest))
    searchBar.replaceChildren(make('span', 'searchbar-count', countLabel), sortGroup)
  }
  const rows: HTMLElement[] = searchFound.messages.map((found) => {
    const origin = searchOrigins.get(`${found.channel}:${found.id}`)
    const isDmResult = origin ? (origin.kind === 'dm' || origin.kind === 'group') : (searchScope === 'current' && !!searchDmTarget)
    const targetCh = origin?.parentChannelId ?? origin?.targetChannel ?? found.channel
    const room = isDmResult ? undefined : rooms().find((one) => textOf(one).channel?.id === targetCh || one.id === targetCh)
    const where = origin
      ? (isDmResult
        ? `@ ${origin.chatName}`
        : (origin.serverName ? `${origin.serverName} · # ${origin.chatName}` : `# ${origin.chatName}`))
      : isDmResult
        ? `@ ${home.friends.get(searchDmTarget!)?.name ?? home.groups.get(searchDmTarget!)?.name ?? ''}`
        : `# ${room?.name ?? net.channels.find((one) => one.id === found.channel)?.name ?? ''}`
    const row = make('button', 'searchrow') as HTMLButtonElement
    row.type = 'button'
    row.setAttribute('role', 'option')
    row.dataset.channel = found.channel
    row.dataset.message = String(found.id)
    const head = make('span', 'searchhead')
    head.append(make('b', '', found.name), make('span', '', where), make('time', '', `${dayName(found.at)} ${stamp(found.at)}`))
    row.append(head)
    const fileNames = (found.files ?? []).map((f) => f.name?.trim() ?? '').filter(Boolean)
    if (found.text) {
      const body = make('span', 'searchtext')
      body.append(...litUp(found.text, searchFound.words))
      row.append(body)
    } else if (!fileNames.length && found.embeds?.length) {
      const embedTitle = found.embeds[0]?.title || found.embeds[0]?.description || ''
      if (embedTitle) {
        const body = make('span', 'searchtext')
        body.append(...litUp(embedTitle, searchFound.words))
        row.append(body)
      }
    }
    if (fileNames.length) {
      const filesWrap = make('span', 'searchfiles')
      for (const fname of fileNames.slice(0, 3)) {
        const pill = make('span', 'searchfile-pill')
        pill.innerHTML = icon('paperclip')
        pill.append(...litUp(fname, searchFound.words))
        filesWrap.append(pill)
      }
      row.append(filesWrap)
    }
    row.addEventListener('click', () => {
      if (isDmResult) {
        const dmId = origin?.targetChannel ?? searchDmTarget
        if (!dmId) return
        closeSearch()
        jumpToNote(dmId, found.id)
        return
      }
      if (origin?.serverUrl && (!online() || origin.serverUrl.replace(/\/$/, '') !== net.base.replace(/\/$/, ''))) {
        closeSearch()
        openRoomChat(origin.serverUrl, targetCh, found.id)
        return
      }
      if (!room) return
      closeSearch()
      openMessage(room.id, found.id)
    })
    return row
  })
  if (searchAsked && !searchFound.messages.length) rows.push(nothingFound())
  if (searchFound.more && searchScope === 'current' && !searchDmTarget && searchFound.serverCursorId !== undefined) {
    const more = textButton('b b-quiet b-sm searchmore', t.searchMore, () => net.search(searchAsked, searchFound.serverCursorId, searchSort))
    rows.push(more)
  }
  searchList.replaceChildren(...rows)
  paintSearchSel()
}
function mergeLocalE2eeHits(serverMessages: Message[], words: string[]): { messages: Message[]; words: string[] } {
  const dmTarget = searchScope === 'current' ? searchDmTarget : null
  const local = searchLocalE2ee({ dmTarget, rawQuery: searchAsked, sort: searchSort })
  if (!local.messages.length) return { messages: serverMessages, words }
  const byKey = new Map<string, Message>()
  for (const m of serverMessages) byKey.set(`${m.channel}:${m.id}`, m)
  for (const m of local.messages) {
    const k = `${m.channel}:${m.id}`
    const prev = byKey.get(k)
    // Prefer decrypted local E2EE hit over any undecrypted/blank server E2EE row.
    if (!prev || prev.e2ee) byKey.set(k, m)
  }
  const merged = [...byKey.values()].sort((a, b) =>
    searchSort === 'oldest' ? (a.at - b.at || a.id - b.id) : (b.at - a.at || b.id - a.id),
  )
  return { messages: merged, words: words.length ? words : local.words }
}

function askSearch(immediate = false): void {
  clearTimeout(searchTimer)
  const run = () => {
    const q = searchField.value.trim()
    if (q === searchAsked) return
    searchAsked = q
    if (!q) { searchOrigins = new Map(); searchFound = { messages: [], more: false, words: [] }; paintSearch(); return }
    const dmTarget = searchScope === 'current' ? searchDmTarget : null
    const local = searchLocalE2ee({ dmTarget, rawQuery: q, sort: searchSort })
    searchOrigins = new Map()
    searchFound = { messages: local.messages, more: false, words: local.words }
    paintSearch()
    if (searchScope === 'everywhere' || searchScope === 'all_dms') {
      home.searchAll(q, { scope: searchScope === 'all_dms' ? 'dms' : 'all', sort: searchSort, limit: 50 })
    } else if (searchDmTarget) {
      home.searchDm(searchDmTarget, q, { sort: searchSort, limit: 50 })
    } else {
      net.search(q, undefined, searchSort)
    }
  }
  if (immediate) run()
  else searchTimer = window.setTimeout(run, 250)
}
/** What is on screen: a page, a server's room, a conversation. */
const shownPlace = (): string => [
  searchFriend && dmDockShows(searchFriend), conversation(), net.base, shownRoomId(), inboxState.tab, shell.isHomeOpen(), discoverPanel.isOpen(), lootPanel.isOpen(), !!settingsControlsState.prefs, notesOpen,
].join('|')
/** Under its button, inside its border as on the desktop app; without one on screen, at the top of the window. Always whole in it. */
function placeSearch(): void {
  const box = searchAnchor?.isConnected && searchAnchor.offsetParent ? searchAnchor.getBoundingClientRect() : null
  const [wide, high] = [window.innerWidth, window.visualViewport?.height ?? window.innerHeight]
  const width = Math.min(440, wide - 24)
  const left = !box ? (wide - width) / 2 : searchAnchor!.id === 'topsearch' ? box.left + (box.width - width) / 2 : box.right - 1 - width
  const top = Math.floor(clamp(box ? box.bottom + 5 : 72, 46, Math.max(46, high - 180)))
  searchPop.style.width = `${width}px`
  searchPop.style.left = `${clamp(left, 12, wide - width - 12)}px`
  searchPop.style.top = `${top}px`
  searchPop.style.maxHeight = `${Math.floor(clamp(high - top - 16, 160, 560))}px`
}
/** `friend` when it is asked from a small window: its conversation is searched, not the one of Messages behind it. */
export function openSearch(anchor: HTMLElement | null, q?: string, friend: string | null = null): void {
  closeSwitch()
  closePins()
  closeMenu()
  closeInbox()
  const activeDm = friend ?? conversation()
  const nextDmTarget = activeDm && anchor?.id !== 'topsearch' ? activeDm : null
  const nextPlace = nextDmTarget ? `dm:${nextDmTarget}` : `space:${net.base}`
  // What was searched elsewhere stays there.
  if (nextPlace !== searchPlace) {
    searchPlace = nextPlace
    searchDmTarget = nextDmTarget
    if (q === undefined) searchField.value = ''
    searchScope = (nextDmTarget || online()) ? 'current' : 'everywhere'
    searchAsked = ''
    searchOrigins = new Map()
    searchFound = { messages: [], more: false, words: [] }
  }
  searchAnchor = anchor
  searchFriend = friend
  searchFrom = shownPlace()
  searchSel = 0
  searchPop.hidden = false
  searchAnchor?.setAttribute('aria-expanded', 'true')
  if (q !== undefined) searchField.value = q
  askSearch(true)
  paintSearch()
  placeSearch()
  searchField.focus()
  if (q === undefined) searchField.select()
}
/** `back`: the focus returns to the button it was under, for whoever uses the keyboard. */
export function closeSearch(back = false): void {
  if (searchPop.hidden) return
  const from = searchAnchor
  clearTimeout(searchTimer)
  searchPop.hidden = true
  searchAnchor = null
  from?.setAttribute('aria-expanded', 'false')
  if (back && from?.checkVisibility()) from.focus()
}
/** The magnifier of what is open, a room or a conversation, pressed or asked by Ctrl+F: the same search at every width.
 * `friend`: asked in their small window, which has no magnifier. */
export function toggleSearch(friend: string | null = null): void {
  if (searchPop.hidden && friend) openSearch(null, undefined, friend)
  else if (searchPop.hidden) openSearch($(conversation() ? '#dmsearchbtn' : '#roomsearch'))
  else closeSearch(true)
}
/** Whether a room or a conversation is what one sees: no page (Home, Discover, Games) and no window over its name. */
export function chatInFront(): boolean {
  if (!searchPop.hidden) return true
  if (!conversation() && !win.classList.contains('inroom')) return false
  const name = $('#talklabel')
  const { left, top, width, height } = name.getBoundingClientRect()
  return name.contains(document.elementFromPoint(left + width / 2, top + height / 2))
}
/** Kept in step with what is on screen: closed once one is elsewhere, however one went there. */
export function syncSearch(): void {
  if (searchPop.hidden) return
  if (searchFrom !== shownPlace()) closeSearch()
  else placeSearch()
}
for (const view of [window, window.visualViewport]) view?.addEventListener('resize', syncSearch)
home.onDmSearchResults(({ with: target, q, results }) => {
  if (searchScope !== 'current' || searchDmTarget !== target || q !== searchAsked) return
  const parsed = parseSearch(q)
  const merged = mergeLocalE2eeHits(results.map(noteAsMessage(target)), parsed.words)
  searchOrigins = new Map()
  searchFound = {
    messages: merged.messages,
    more: false,
    words: merged.words,
  }
  paintSearch()
})
home.onSearchAllResults(({ q, scope, sort, words, results }) => {
  const expectedScope = searchScope === 'all_dms' ? 'dms' : searchScope === 'everywhere' ? 'all' : null
  if (expectedScope !== scope || q !== searchAsked || sort !== searchSort) return
  const nextOrigins = new Map<string, WebSearchOrigin>()
  const serverMessages: Message[] = results.map((hit) => {
    const isDm = hit.kind === 'dm' || hit.kind === 'group'
    const channelKey = isDm
      ? `dm:${hit.with}`
      : (hit.serverSlug ? `space:${hit.serverSlug}:${hit.with}` : hit.with)
    nextOrigins.set(`${channelKey}:${hit.id}`, {
      kind: hit.kind,
      chatName: hit.chatName,
      serverName: hit.serverName,
      serverUrl: hit.serverUrl,
      parentChannelId: hit.parentChannelId,
      targetChannel: hit.with,
    })
    return {
      id: hit.id,
      channel: channelKey,
      author: hit.from,
      name: hit.name,
      text: hit.text,
      at: hit.at,
      ...(hit.files?.length ? { files: hit.files } : {}),
      ...(hit.embeds?.length ? { embeds: hit.embeds } : {}),
    }
  })
  const merged = mergeLocalE2eeHits(serverMessages, words)
  searchOrigins = nextOrigins
  searchFound = {
    messages: merged.messages,
    more: false,
    words: merged.words,
  }
  paintSearch()
})
/** Persistent centered command bar across every signed-in desktop screen (0px shift between views). */
export function paintTopSearch(): void {
  const field = $('#topsearch')
  field.hidden = !accountState.inside || win.classList.contains('login')
  if (field.hidden) return
  const keys = /Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'
  const label = tr('Rechercher un ami ou un salon…', 'Search friends or rooms…')
  const sig = `${lang}|${label}|${keys}`
  if (field.dataset.shown === sig) return
  field.dataset.shown = sig
  field.innerHTML = `${icon('search')}<span class="ts-words"></span><kbd></kbd>`
  field.querySelector('.ts-words')!.textContent = label
  field.querySelector('kbd')!.textContent = keys
  field.title = label
  field.setAttribute('aria-label', label)
}
searchField.addEventListener('input', () => { searchSel = 0; paintSearchSuggest(); askSearch() })
searchField.addEventListener('click', paintSearchSuggest)
searchField.addEventListener('keyup', (e) => {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') paintSearchSuggest()
})
searchPop.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
  const rows = searchRows()
  const row = rows[Math.min(searchSel, rows.length - 1)]
  const typing = event.target === searchField
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeSearch(true) }
  else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && rows.length) {
    event.preventDefault()
    searchSel = (Math.min(searchSel, rows.length - 1) + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
    paintSearchSel()
    rows[searchSel]!.scrollIntoView({ block: 'nearest' })
    searchField.focus()
  } else if (event.key === 'Tab' && typing && !event.shiftKey && !searchSuggest.hidden && row) { event.preventDefault(); row.click() }
  else if (event.key === 'Enter' && typing) {
    event.preventDefault()
    // A suggestion is taken; words not asked yet are; else the highlighted result opens.
    if (searchSuggest.hidden && searchField.value.trim() !== searchAsked) askSearch(true)
    else row?.click()
  }
})
document.addEventListener('pointerdown', (event) => {
  if (!searchPop.hidden && !searchPop.contains(event.target as Node) && !(event.target as Element).closest?.('#roomsearch, #dmsearchbtn')) closeSearch()
})
net.on((message) => {
  if (message.t === 'edited' && searchScope === 'current' && !conversation()) {
    const index = searchFound.messages.findIndex((m) => m.channel === message.channel && m.id === message.message.id)
    if (index < 0) return
    searchFound.messages[index] = message.message.e2ee ? decryptChannelMessageForUi(message.message) : message.message
    if (!searchPop.hidden) paintSearch()
    return
  }
  if (message.t !== 'found' || searchScope !== 'current' || message.q !== searchAsked || (message.sort ?? 'newest') !== searchSort) return
  const nextServerCursor = message.messages.at(-1)?.id ?? searchFound.serverCursorId
  const decryptedPage = message.messages.map((m) => (m.e2ee ? decryptChannelMessageForUi(m) : m))
  if (message.before) {
    const byKey = new Map<string, Message>()
    for (const m of searchFound.messages) byKey.set(`${m.channel}:${m.id}`, m)
    for (const m of decryptedPage) {
      const k = `${m.channel}:${m.id}`
      if (!byKey.has(k)) byKey.set(k, m)
    }
    const combined = [...byKey.values()].sort((a, b) =>
      searchSort === 'oldest' ? (a.at - b.at || a.id - b.id) : (b.at - a.at || b.id - a.id),
    )
    searchFound = {
      messages: combined,
      more: message.more,
      words: message.words,
      ...(nextServerCursor !== undefined ? { serverCursorId: nextServerCursor } : {}),
    }
  } else {
    const merged = mergeLocalE2eeHits(decryptedPage, message.words)
    searchFound = {
      messages: merged.messages,
      more: message.more,
      words: merged.words,
      ...(nextServerCursor !== undefined ? { serverCursorId: nextServerCursor } : {}),
    }
  }
  if (!searchPop.hidden) paintSearch()
})
/**
 * Ctrl+K: go anywhere in a few keys: a room of this place, a friend, or the words searched in the messages.
 */
export const switchPop = make('div', 'searchpop switchpop')
switchPop.hidden = true
switchPop.setAttribute('role', 'dialog')
document.body.append(switchPop)
const switchField = make('input', 'searchfield') as HTMLInputElement
switchField.type = 'search'
switchField.autocomplete = 'off'
switchField.spellcheck = false
const switchList = make('div', 'searchlist')
switchList.setAttribute('role', 'listbox')
switchPop.append(switchField, switchList)
function paintSwitch(): void {
  switchField.placeholder = tr("Rechercher un ami, quelqu'un en vocal ou un salon…", 'Search a friend, someone in voice, or a room…')
  switchPop.setAttribute('aria-label', switchField.placeholder)
  const q = foldWord(switchField.value.trim())
  const frag = document.createDocumentFragment()
  let count = 0
  const friendNames = new Set([...home.friends.values()].filter((f) => !f.official).map((f) => f.name.toLowerCase()))

  const section = (title: string): void => {
    frag.append(make('div', 'switchsec', title))
  }
  const addActionRow = (opts: {
    left: HTMLElement
    title: string
    sub?: string
    subLive?: boolean
    primary?: () => void
    joinBtn?: { label: string; solid?: boolean; onClick: () => void }
    secondaryBtn?: { iconName: string; title: string; onClick: () => void }
  }): void => {
    const wrap = make('div', 'searchrow switchrow')
    wrap.tabIndex = 0
    wrap.setAttribute('role', 'option')
    const meta = make('div', 'switchmeta')
    meta.append(make('span', 'switchname', opts.title))
    if (opts.sub) meta.append(make('span', `switchsub${opts.subLive ? ' live' : ''}`, opts.sub))
    wrap.append(opts.left, meta)
    const acts = make('div', 'switchacts')
    if (opts.joinBtn) {
      const jb = iconTextButton(`b b-sm switchjoin${opts.joinBtn.solid ? ' solid' : ''}`, 'audio-lines', opts.joinBtn.label, (e) => { e.stopPropagation(); closeSwitch(); opts.joinBtn!.onClick() })
      acts.append(jb)
    }
    if (opts.secondaryBtn) {
      const sb = glyphButton('b b-quiet b-icon b-sm switchsecbtn', opts.secondaryBtn.iconName, opts.secondaryBtn.title, (e) => { e.stopPropagation(); closeSwitch(); opts.secondaryBtn!.onClick() })
      acts.append(sb)
    }
    if (acts.childElementCount) wrap.append(acts)
    const run = () => { closeSwitch(); opts.primary?.() }
    wrap.addEventListener('click', run)
    wrap.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); run() }
    })
    frag.append(wrap)
    count++
  }

  // 1. Friends FIRST: in-voice friends at top with immediate green Rejoindre button!
  const matchedFriends = [...home.friends.values()]
    .filter((f) => !f.official && (!q || foldWord(f.name).includes(q) || (f.where?.room ? foldWord(f.where.room).includes(q) : false)))
    .sort((a, b) => {
      const av = a.online && a.where?.roomId ? 1 : 0
      const bv = b.online && b.where?.roomId ? 1 : 0
      return bv - av || Number(b.online) - Number(a.online) || a.name.localeCompare(b.name, lang)
    })
    .slice(0, q ? 8 : 6)
  if (matchedFriends.length) {
    section(tr('Amis', 'Friends'))
    for (const friend of matchedFriends) {
      const where = friend.online && friend.where?.roomId ? friend.where : null
      const sub = where
        ? `${tr('En vocal', 'In voice')} · ${where.room ?? where.server}`
        : friend.online
          ? tr('En ligne', 'Online')
          : tr('Hors ligne', 'Offline')
      addActionRow({
        left: presenceOf(friend, true),
        title: friend.name,
        sub,
        subLive: !!where,
        primary: () => (where ? goToFriend(where) : openDm(friend.id)),
        ...(where
          ? {
              joinBtn: { label: tr('Rejoindre', 'Join'), solid: true, onClick: () => goToFriend(where) },
              secondaryBtn: { iconName: 'message-square', title: tr('Envoyer un message', 'Send a message'), onClick: () => openDm(friend.id) },
            }
          : {
              secondaryBtn: { iconName: 'message-square', title: tr('Envoyer un message', 'Send a message'), onClick: () => openDm(friend.id) },
            }),
      })
    }
  }

  // 2. Anyone currently in voice on this server (when typing a query) so users can find & join ANY buddy in 1 click!
  if (q && online()) {
    const roomById = new Map(rooms().map((r) => [r.id, r]))
    const livePeople = [...net.members.values()]
      .filter((m) => m.id !== net.me && m.voice?.channel && roomById.has(m.voice.channel) && !friendNames.has(m.name.toLowerCase()) && foldWord(m.name).includes(q))
      .sort((a, b) => a.name.localeCompare(b.name, lang))
      .slice(0, 6)
    if (livePeople.length) {
      section(tr('En vocal maintenant', 'In voice right now'))
      for (const m of livePeople) {
        const rm = roomById.get(m.voice!.channel)!
        const joinIt = () => { requestJoinRoom(rm.id, { beforeJoin: () => { shell.closeHome(); if (inboxState.tab !== 'community') setTab('community') } }) }
        addActionRow({
          left: face(m.name, resolveAvatarUrl(m.avatar, 'server') ?? '', 'round'),
          title: m.name,
          sub: `${tr('dans', 'in')} ${rm.name}`,
          subLive: true,
          primary: joinIt,
          joinBtn: { label: tr('Rejoindre', 'Join'), solid: true, onClick: joinIt },
        })
      }
    }
  }

  // 3. Rooms: matched by name, topic, or tags; friends' rooms & busiest live rooms first + direct Rejoindre button!
  if (online()) {
    const matchedRooms = rooms()
      .filter((one) => !q || foldWord(one.name).includes(q) || (one.topic ? foldWord(one.topic).includes(q) : false) || (one.tag ? foldWord(one.tag).includes(q) : false) || (one.tags?.some((tg) => foldWord(tg).includes(q)) ?? false))
      .map((one) => {
        const mems = roomMembers(one.id)
        const friendsIn = mems.filter((m) => friendNames.has(m.name.toLowerCase())).length
        return { one, count: mems.length, friendsIn }
      })
      .sort((a, b) => Number(b.friendsIn > 0) - Number(a.friendsIn > 0) || b.friendsIn - a.friendsIn || b.count - a.count || a.one.name.localeCompare(b.one.name, lang))
      .slice(0, 8)
    if (matchedRooms.length) {
      section(tr('Salons', 'Rooms'))
      for (const { one, count: vc, friendsIn } of matchedRooms) {
        const icoWrap = make('span', `switchico${friendsIn ? ' live' : ''}`)
        icoWrap.innerHTML = icon('volume-2')
        const sub = friendsIn
          ? `${friendsIn} ${friendsIn === 1 ? tr('ami', 'friend') : tr('amis', 'friends')} · ${vc} ${tr('en vocal', 'in voice')}`
          : vc
            ? `${vc} ${tr('en vocal', 'in voice')}`
            : (one.topic || tr('Salon ouvert', 'Open room'))
        const joinIt = () => { requestJoinRoom(one.id, { beforeJoin: () => { shell.closeHome(); if (inboxState.tab !== 'community') setTab('community') } }) }
        addActionRow({
          left: icoWrap,
          title: one.name,
          sub,
          subLive: friendsIn > 0,
          primary: () => openRoomChat(net.base, one.id),
          joinBtn: { label: tr('Rejoindre', 'Join'), solid: false, onClick: joinIt },
        })
      }
    }
  }

  // 4. Message search fallback
  const words = switchField.value.trim()
  if (words && online()) {
    section(tr('Messages', 'Messages'))
    const icoWrap = make('span', 'switchico')
    icoWrap.innerHTML = icon('search')
    addActionRow({
      left: icoWrap,
      title: t.switchSearch(words),
      primary: () => openSearch($('#topsearch'), words),
    })
  }
  switchList.replaceChildren(frag)
  if (!count) switchList.append(make('p', 'searchnone', tr('Aucun ami ni salon trouvé', 'No friend or room found')))
}
export function openSwitch(): void {
  closeSearch()
  const width = Math.min(520, window.innerWidth - 16)
  switchPop.style.top = '64px'
  switchPop.style.right = `${Math.max(8, Math.round((window.innerWidth - width) / 2))}px`
  switchField.value = ''
  switchPop.hidden = false
  paintSwitch()
  switchField.focus()
}
export function closeSwitch(): void { switchPop.hidden = true }
switchField.addEventListener('input', paintSwitch)
switchField.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeSwitch() }
  else if (event.key === 'Enter') { event.preventDefault(); switchList.querySelector<HTMLButtonElement>('.switchrow')?.click() }
  else if (event.key === 'ArrowDown') { event.preventDefault(); switchList.querySelector<HTMLButtonElement>('.switchrow')?.focus() }
})
switchList.addEventListener('keydown', (event) => {
  const rows = [...switchList.querySelectorAll<HTMLButtonElement>('.switchrow')]
  const at = rows.indexOf(document.activeElement as HTMLButtonElement)
  if (event.key === 'ArrowDown' && at >= 0) { event.preventDefault(); rows[Math.min(rows.length - 1, at + 1)]?.focus() }
  else if (event.key === 'ArrowUp' && at >= 0) { event.preventDefault(); (at === 0 ? switchField : rows[at - 1]!).focus() }
  else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeSwitch() }
})
document.addEventListener('pointerdown', (event) => {
  if (!switchPop.hidden && !switchPop.contains(event.target as Node)) closeSwitch()
})
document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && (event.key ?? '').toLowerCase() === 'k') {
    event.preventDefault()
    if (switchPop.hidden) openSwitch()
    else closeSwitch()
    return
  }
  if (!accountState.inside || win.classList.contains('login')) return
  // Shift+Escape marks all channels in the current server as read
  if (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'Escape') {
    if (online() && !navigationState.door) {
      event.preventDefault()
      markServerAllRead()
    }
    return
  }
  // Alt+Shift+ArrowUp / Alt+Shift+ArrowDown switches to previous / next unread channel (skipped while typing).
  if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && !typing() && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    if (online() && !navigationState.door) {
      const cur = shownRoomId()
      const list = rooms().filter((r) => r.id === cur || roomIsNew(net.base, r.id) || tagCount(textOf(r).channel?.id) > 0)
      const nextId = adjacentChannelId(list.map((r) => r.id), cur, event.key === 'ArrowUp' ? -1 : 1)
      if (nextId) {
        event.preventDefault()
        openRoomChat(net.base, nextId)
        paint()
      }
    }
    return
  }
  // Alt+ArrowUp / Alt+ArrowDown switches to previous / next channel in the current server
  if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    if (online() && !navigationState.door) {
      const list = rooms()
      const nextId = adjacentChannelId(list.map((r) => r.id), shownRoomId(), event.key === 'ArrowUp' ? -1 : 1)
      if (nextId) {
        event.preventDefault()
        openRoomChat(net.base, nextId)
        paint()
      }
    }
  }
}, true)
/** The thread was last painted away from the present (a page around a message). */
searchState.paintedAway = false
/** A line to bring on screen once its page is here (a link to it, a result, a pin). */
searchState.jumpTo = null
