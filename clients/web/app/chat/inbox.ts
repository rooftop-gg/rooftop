/** Bookmarks, the inbox, links and tabs. */
import { spaceSlug, spaceBase } from '../../../../shared/spaces'
import { glyphButton, textButton } from '../../buttons'
import { filesIn } from '../../runtime/pictures'
import { typesHere } from '../../runtime/paste-anywhere'
import { type Message, replySnippet, inviteInLink } from '../../../../shared/protocol'
import { htmlToMarkdown } from '../../../../shared/format'
import { sameBase } from '../../../../shared/faces'
import { baseKey } from '../../spaces'
import { isInviteHref, isRooftopOwnedInviteHref, normalizeInviteHref } from '../door-link'
import { type BookmarkItem, parseBookmarks, toggleBookmark, removeBookmark } from '../../../../shared/bookmarks'
import { lang } from '../../words'
import { win } from '../../scene'
import { $, addresses, kept, make, net, rooftop } from '../core'
import { shell } from '../shell'
import {
  accountState, askJoin, conversationsState, discoverPanel, dismissNew, friendNamed, friendOfLink, goToRoom, home, iconButton, lootPanel,
  hiddenLine, inVoiceHere, inviteScope, isSpaceMuted, jumpToDm, marksOn, messagePingsMe, online, openDm, openEventsModal, openMessage, openRoomChat, openSpace, paint, placeNames, readLink,
  readServer, readTags, roomNotifyOf, roomPeopleState, rooms, screensState, serverMark, servers, setPrefs,
  settingsControlsState, showNoticeToast, stage, streamPopouts, tagCount, textOf, mainView, talkViews, viewAt, whereKey, thumb, touchedView, tr,
  wantRoutePush,
} from '../index'
import type { TalkView } from './talk-view'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const inboxState = {} as {
  tab: Tab
  reading: boolean
  settingsFrom: Tab
}

// ---- Personal Bookmarks & Unified Inbox ----
const BOOKMARKS_KEY = 'rooftop.bookmarks'
function loadBookmarks(): BookmarkItem[] {
  try {
    const raw = kept.get(BOOKMARKS_KEY)
    return raw ? parseBookmarks(JSON.parse(raw)) : []
  } catch {
    return []
  }
}
export let bookmarks: BookmarkItem[] = loadBookmarks()
function saveBookmarks(): void {
  try {
    kept.set(BOOKMARKS_KEY, JSON.stringify(bookmarks))
  } catch { /* ignore quota */ }
}
export function clearBookmarksOnLogout(): void {
  bookmarks = []
  try { kept.drop(BOOKMARKS_KEY) } catch { /* ignore */ }
}
export function toggleMessageBookmark(item: BookmarkItem): void {
  const res = toggleBookmark(bookmarks, item)
  bookmarks = res.items
  saveBookmarks()
  showNoticeToast(res.added ? tr('Enregistré dans les favoris', 'Saved to bookmarks') : tr('Retiré des favoris', 'Removed from bookmarks'))
  if (inboxOpen) paintInboxPopover()
}

export function markServerAllRead(): void {
  if (!online()) return
  net.markAllRead()
  const activeSlug = spaceSlug(addresses.front, net.base)
  const activeEntry = activeSlug ? home.spaces.find((s) => s.slug.toLowerCase() === activeSlug.toLowerCase()) : undefined
  if (activeEntry) { activeEntry.unread = undefined; activeEntry.mentions = undefined }
  for (const one of rooms()) {
    const cid = textOf(one).channel?.id
    if (cid) readTags(cid)
  }
  dismissNew()
  paint()
  if (inboxOpen) paintInboxPopover()
  showNoticeToast(tr('Tous les salons marqués comme lus', 'All channels marked as read'))
}

type InboxTab = 'unread' | 'mentions' | 'bookmarks'
export let inboxOpen = false
let inboxTab: InboxTab = 'unread'
let recentMentions: { base: string; member: string; q: string; hits: Message[] } | undefined

function refreshMentions(): void {
  recentMentions = undefined
  if (inboxTab !== 'mentions' || !online() || !net.me || isSpaceMuted(spaceSlug(addresses.front, net.base))) return
  const name = net.members.get(net.me)?.name.trim()
  if (!name || /["“”«»]/.test(name)) return
  const q = `mentions:"${name}"`
  recentMentions = { base: net.base, member: net.me, q, hits: [] }
  net.search(q, undefined, 'newest')
}

net.on((message) => {
  if (!inboxOpen || inboxTab !== 'mentions' || !recentMentions || recentMentions.base !== net.base || recentMentions.member !== net.me) return
  if (message.t === 'edited') {
    const index = recentMentions.hits.findIndex((m) => m.channel === message.channel && m.id === message.message.id)
    if (index >= 0) recentMentions.hits[index] = message.message
  } else if (message.t === 'found' && !message.before && message.sort !== 'oldest' && recentMentions.q === message.q) {
    recentMentions.hits = message.messages
  } else return
  paintInboxPopover()
})

const inboxBtn = make('button', 'b b-quiet b-icon topnav-inbox')
inboxBtn.id = 'topinbox'
inboxBtn.type = 'button'
inboxBtn.hidden = true
const inboxBadge = make('span', 'inbox-badge')
inboxBadge.hidden = true
const inboxPop = make('div', 'inboxpop')
inboxPop.hidden = true
document.body.append(inboxPop)

function ensureInboxButtonMounted(): void {
  if (inboxBtn.isConnected) return
  document.querySelector<HTMLElement>('.bar-right')?.append(inboxBtn)
}

function otherSpaceMentions(): Array<{ slug: string; name: string; url: string; mentions: number }> {
  const activeSlug = online() ? spaceSlug(addresses.front, net.base) : ''
  const out: Array<{ slug: string; name: string; url: string; mentions: number }> = []
  const seen = new Set<string>()
  for (const s of home.spaces) {
    if (s.slug === activeSlug || seen.has(s.slug) || isSpaceMuted(s.slug)) continue
    seen.add(s.slug)
    const m = s.mentions ?? 0
    if (m <= 0) continue
    const url = spaceBase(addresses.front, s.slug)
    if (url) out.push({ slug: s.slug, name: s.name || s.slug, url, mentions: m })
  }
  return out
}

function countInboxUnread(): { unread: number; mentions: number } {
  let unread = 0
  let mentions = 0
  if (online() && !isSpaceMuted(spaceSlug(addresses.front, net.base))) {
    for (const r of rooms()) {
      if (roomNotifyOf(r.id) === 'muted') continue
      const cid = textOf(r).channel?.id
      if (!cid) continue
      const u = serverMark(cid)?.unread ?? 0
      const m = tagCount(cid)
      if (u > 0) unread += u
      if (m > 0) mentions += m
    }
  }
  for (const sp of otherSpaceMentions()) mentions += sp.mentions
  for (const f of home.friends.values()) {
    if (f.unread > 0) unread += f.unread
  }
  for (const g of home.groups.values()) {
    if (g.unread > 0) unread += g.unread
  }
  unread += home.asks.size
  return { unread, mentions }
}

export function paintInboxButton(): void {
  ensureInboxButtonMounted()
  const show = accountState.inside && !win.classList.contains('login')
  inboxBtn.hidden = !show
  if (!show) {
    if (inboxOpen) closeInbox()
    return
  }
  const { unread, mentions } = countInboxUnread()
  const showBadges = marksOn()
  const badgeUnread = showBadges ? unread : 0
  const badgeMentions = showBadges ? mentions : 0
  const total = badgeMentions > 0 ? badgeMentions : badgeUnread
  if (!inboxBtn.querySelector('svg')) {
    iconButton(inboxBtn, 'bell', tr('Boîte de réception', 'Inbox'))
    inboxBtn.append(inboxBadge)
  }
  inboxBtn.classList.toggle('on', inboxOpen)
  inboxBtn.classList.toggle('has-mentions', badgeMentions > 0)
  inboxBadge.hidden = total === 0
  inboxBadge.textContent = total > 99 ? '99+' : String(total)
  if (inboxOpen) paintInboxPopover()
}

export function closeInbox(): void {
  if (!inboxOpen) return
  inboxOpen = false
  recentMentions = undefined
  inboxPop.hidden = true
  delete inboxPop.dataset.tab
  inboxBtn.classList.remove('on')
}

function openInbox(): void {
  const { unread, mentions } = countInboxUnread()
  if (mentions > 0 && unread === 0) inboxTab = 'mentions'
  else if (unread > 0 && mentions === 0 && inboxTab === 'mentions') inboxTab = 'unread'
  else if (inboxTab === 'bookmarks' && (unread > 0 || mentions > 0)) inboxTab = mentions > 0 ? 'mentions' : 'unread'
  inboxOpen = true
  refreshMentions()
  inboxBtn.classList.add('on')
  const rect = inboxBtn.getBoundingClientRect()
  const hasRect = rect.width > 0 && rect.height > 0
  inboxPop.style.top = `${Math.round(hasRect ? rect.bottom + 8 : 60)}px`
  inboxPop.style.right = `${Math.max(12, Math.round(hasRect ? window.innerWidth - rect.right : 12))}px`
  inboxPop.hidden = false
  paintInboxPopover()
}

function paintInboxPopover(): void {
  const { unread: tabUnread, mentions: tabMentions } = countInboxUnread()
  const head = make('div', 'inboxpop-head')
  const tabs = make('div', 'inboxpop-tabs')
  const defs: Array<{ id: InboxTab; label: string; count: number; mention?: boolean }> = [
    { id: 'unread', label: tr('Non lus', 'Unread'), count: tabUnread },
    { id: 'mentions', label: tr('Mentions', 'Mentions'), count: tabMentions, mention: true },
    { id: 'bookmarks', label: tr('Favoris', 'Bookmarks'), count: 0 },
  ]
  for (const def of defs) {
    const b = make('button', `inboxpop-tab${inboxTab === def.id ? ' on' : ''}`, def.label)
    b.type = 'button'
    if (def.count > 0) {
      b.append(make('span', `inboxpop-tab-cnt${def.mention ? ' mention' : ''}`, def.count > 99 ? '99+' : String(def.count)))
    }
    b.addEventListener('click', () => { inboxTab = def.id; refreshMentions(); paintInboxPopover() })
    tabs.append(b)
  }
  head.append(tabs)
  if (inboxTab === 'unread' && online()) {
    const markAll = textButton('b b-quiet b-sm inboxpop-markall', tr('Tout marquer lu', 'Mark all read'), () => markServerAllRead())
    head.append(markAll)
  }

  const body = make('div', 'inboxpop-body')
  if (inboxTab === 'unread') {
    const rows: HTMLElement[] = []
    if (online() && !isSpaceMuted(spaceSlug(addresses.front, net.base))) {
      for (const r of rooms()) {
        if (roomNotifyOf(r.id) === 'muted') continue
        const cid = textOf(r).channel?.id
        const u = cid ? (serverMark(cid)?.unread ?? 0) : 0
        if (u <= 0) continue
        const row = make('button', 'inboxpop-row')
        row.type = 'button'
        row.append(
          make('span', 'inboxpop-row-title', `# ${r.name}`),
          make('span', 'inboxpop-row-badge', u > 99 ? '99+' : String(u)),
        )
        row.addEventListener('click', () => {
          closeInbox()
          openRoomChat(net.base, r.id)
          paint()
        })
        rows.push(row)
      }
    }
    for (const f of home.friends.values()) {
      if (f.unread <= 0) continue
      const row = make('button', 'inboxpop-row')
      row.type = 'button'
      row.append(
        make('span', 'inboxpop-row-title', `@ ${f.name}`),
        make('span', 'inboxpop-row-badge', f.unread > 99 ? '99+' : String(f.unread)),
      )
      row.addEventListener('click', () => { closeInbox(); openDm(f.id) })
      rows.push(row)
    }
    for (const g of home.groups.values()) {
      if (g.unread <= 0) continue
      const row = make('button', 'inboxpop-row')
      row.type = 'button'
      row.append(
        make('span', 'inboxpop-row-title', g.name || tr('Groupe', 'Group')),
        make('span', 'inboxpop-row-badge', g.unread > 99 ? '99+' : String(g.unread)),
      )
      row.addEventListener('click', () => { closeInbox(); openDm(g.id) })
      rows.push(row)
    }
    for (const ask of home.asks.values()) {
      const row = make('button', 'inboxpop-row')
      row.type = 'button'
      row.append(
        make('span', 'inboxpop-row-title', ask.name),
        make('span', 'inboxpop-row-badge', tr("Demande d'ami", 'Friend request')),
      )
      row.addEventListener('click', () => { closeInbox(); shell.closeHome(); if (inboxState.tab !== 'friends') setTab('friends'); paint() })
      rows.push(row)
    }
    if (rows.length) body.append(...rows)
    else body.append(make('div', 'inboxpop-empty', tr('Aucun message non lu', 'All caught up!')))
  } else if (inboxTab === 'mentions') {
    const rows: HTMLElement[] = []
    if (online() && !isSpaceMuted(spaceSlug(addresses.front, net.base))) {
      const hits = recentMentions?.base === net.base && recentMentions.member === net.me ? recentMentions.hits : []
      const names = placeNames()
      const recent = new Map<number, { msg: Message; room: string; name: string }>()
      for (const r of rooms()) {
        if (roomNotifyOf(r.id) === 'muted') continue
        const cid = textOf(r).channel?.id
        if (!cid) continue
        const m = tagCount(cid)
        const lines = new Map(hits.filter((msg) => msg.channel === cid).map((msg) => [msg.id, msg]))
        for (const msg of net.log(cid).messages) lines.set(msg.id, msg)
        let found = false
        for (const msg of lines.values()) {
          if ((!msg.text.includes('@') && !msg.reply) || msg.wizz || msg.sound || msg.event || hiddenLine(msg) || !messagePingsMe(msg, cid, names)) continue
          recent.set(msg.id, { msg, room: r.id, name: r.name })
          found = true
        }
        if (!found && m > 0) {
          const row = make('button', 'inboxpop-row')
          row.type = 'button'
          row.append(
            make('span', 'inboxpop-row-title', `# ${r.name}`),
            make('span', 'inboxpop-row-badge mention', `@ ${m > 99 ? '99+' : m}`),
          )
          row.addEventListener('click', () => { closeInbox(); openRoomChat(net.base, r.id); paint() })
          rows.push(row)
        }
      }
      const ordered = [...recent.values()].sort((a, b) => b.msg.at - a.msg.at || b.msg.id - a.msg.id)
      for (const { msg, room, name } of ordered.slice(0, 50)) {
        const row = make('button', 'inboxpop-row inboxpop-preview')
        row.type = 'button'
        const top = make('div', 'inboxpop-row-top')
        top.append(make('b', '', msg.persona?.name || msg.name), make('small', '', `# ${name}`))
        row.append(top, make('div', 'inboxpop-row-snip', replySnippet(msg.text, msg.files) || msg.text))
        row.addEventListener('click', () => { closeInbox(); openMessage(room, msg.id) })
        body.append(row)
      }
    }
    for (const sp of otherSpaceMentions()) {
      const row = make('button', 'inboxpop-row')
      row.type = 'button'
      row.append(
        make('span', 'inboxpop-row-title', sp.name),
        make('span', 'inboxpop-row-badge mention', `@ ${sp.mentions > 99 ? '99+' : sp.mentions}`),
      )
      row.addEventListener('click', () => { closeInbox(); openSpace(sp.url) })
      rows.push(row)
    }
    if (rows.length) body.append(...rows)
    else if (!body.childElementCount) body.append(make('div', 'inboxpop-empty', tr('Aucune mention récente', 'No recent mentions')))
  } else {
    if (!bookmarks.length) {
      body.append(make('div', 'inboxpop-empty', thumb
        ? tr('Aucun favori enregistré. Appui long sur un message → Enregistrer dans les favoris.', 'No bookmarks yet. Long-press a message → Save bookmark.')
        : tr('Aucun favori enregistré. Clic droit sur un message → Enregistrer dans les favoris.', 'No bookmarks yet. Right-click a message → Save bookmark.')))
    } else {
      for (const bm of bookmarks) {
        const wrap = make('div', 'inboxpop-bm')
        const go = make('button', 'inboxpop-row inboxpop-preview')
        go.type = 'button'
        const top = make('div', 'inboxpop-row-top')
        top.append(make('b', '', bm.author), make('small', '', bm.isDm ? bm.channelName : `# ${bm.channelName}`))
        go.append(top, make('div', 'inboxpop-row-snip', bm.text || tr('Pièce jointe', 'Attachment')))
        go.addEventListener('click', () => {
          closeInbox()
          if (bm.isDm) {
            jumpToDm(bm.channelId, bm.msgId)
          } else if (online() && (!bm.spaceBase || sameBase(net.base, bm.spaceBase))) {
            openMessage(bm.channelId, bm.msgId)
          } else if (bm.spaceBase) {
            openRoomChat(bm.spaceBase, bm.channelId, bm.msgId)
          }
        })
        const del = glyphButton('b b-quiet b-icon b-sm inboxpop-bm-del', 'x', tr('Retirer des favoris', 'Remove bookmark'), (ev) => {
          ev.stopPropagation()
          bookmarks = removeBookmark(bookmarks, bm.spaceBase, bm.channelId, bm.msgId)
          saveBookmarks()
          paintInboxPopover()
        })
        wrap.append(go, del)
        body.append(wrap)
      }
    }
  }
  const scroll = inboxPop.dataset.tab === inboxTab ? inboxPop.querySelector('.inboxpop-body')?.scrollTop ?? 0 : 0
  inboxPop.dataset.tab = inboxTab
  inboxPop.replaceChildren(head, body)
  body.scrollTop = scroll
}

inboxBtn.addEventListener('click', (ev) => {
  ev.stopPropagation()
  if (inboxOpen) closeInbox()
  else openInbox()
})
document.addEventListener('pointerdown', (ev) => {
  if (inboxOpen && !inboxPop.contains(ev.target as Node) && !inboxBtn.contains(ev.target as Node)) closeInbox()
})
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && inboxOpen) { ev.preventDefault(); closeInbox() }
})
/** Pasted in a field: files wait above it, formatted words become Markdown. */
export function pasteIn(view: TalkView, event: ClipboardEvent): void {
  const input = view.say.field
  const data = event.clipboardData
  const files = filesIn(data)
  if (files.length) { event.preventDefault(); stage(view.where(), files); return }
  const html = data?.getData('text/html')
  if (html) {
    const md = htmlToMarkdown(html)
    if (md) {
      event.preventDefault()
      const start = input.selectionStart ?? input.value.length
      const end = input.selectionEnd ?? start
      input.setRangeText(md, start, end, 'end')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return
    }
  }
  const plain = data?.getData('text/plain')
  if (plain && /[\r\n]+$/.test(plain)) {
    event.preventDefault()
    const clean = plain.replace(/\r\n?/g, '\n').replace(/\n+$/, '')
    const start = input.selectionStart ?? input.value.length
    const end = input.selectionEnd ?? start
    input.setRangeText(clean, start, end, 'end')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
}
// Files dragged over the conversation (or anywhere on the window while chatting): it lights up and stages them on drop.
const carriesFiles = (event: DragEvent): boolean => {
  const types = [...(event.dataTransfer?.types ?? [])]
  return types.includes('Files') || (event.dataTransfer?.files?.length ?? 0) > 0
}
const canDropChat = (): boolean => !!whereKey(mainView.where()) && !settingsControlsState.prefs && !win.classList.contains('login') && $('#say').checkVisibility()
/** The conversation files dropped or pasted there go to: the bubble under them, else what Messages or the room shows. */
const dropView = (at: EventTarget | null): TalkView | null => {
  const over = at instanceof Element ? viewAt(at) : undefined
  return over && !over.main ? over : canDropChat() ? mainView : null
}
// A picture pasted with the focus elsewhere than a field (a line clicked, the page): to the conversation last touched.
document.addEventListener('paste', (event) => {
  if (event.defaultPrevented || typesHere(event.target instanceof HTMLElement ? event.target : null)) return
  const touched = touchedView()
  const view = touched.main || settingsControlsState.prefs ? dropView(event.target) : touched
  const files = filesIn(event.clipboardData)
  if (!view || !files.length) return
  event.preventDefault()
  stage(view.where(), files)
})
let dragDepth = 0
const lightDrop = (on: TalkView | null): void => { for (const view of talkViews) view.box.classList.toggle('dropping', view === on) }
const clearDrop = (): void => { dragDepth = 0; lightDrop(null) }
window.addEventListener('dragenter', (event) => {
  if (!carriesFiles(event)) return
  event.preventDefault()
  dragDepth += 1
  lightDrop(dropView(event.target))
})
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1)
  if (!dragDepth) lightDrop(null)
})
window.addEventListener('dragover', (event) => {
  if (!carriesFiles(event)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = dropView(event.target) ? 'copy' : 'none'
})
window.addEventListener('dragend', clearDrop)
window.addEventListener('drop', (event) => {
  if (!carriesFiles(event)) return
  event.preventDefault()
  clearDrop()
  const view = dropView(event.target)
  if (view) stage(view.where(), filesIn(event.dataTransfer), { spoiler: event.shiftKey })
})

/** The community rules, on the site, in the language of the app. */
export function rulesAddress(): string { return `${addresses.site}/rules?lang=${lang}` }

/** Someone pressed a link in the text. An invitation stays in the app, the rest goes to the browser. */
export async function followLink(href: string): Promise<void> {
  const normalized = normalizeInviteHref(href)
  if (!normalized) return
  // A link to a message of this place: its room's text, on that line.
  const toMessage = inviteInLink(normalized, inviteScope())
  if (toMessage?.eventId && online() && (!readLink(normalized)?.base || baseKey(readLink(normalized)!.base) === baseKey(net.base))) {
    if (settingsControlsState.prefs) setPrefs(false)
    shell.closeHome()
    if (inboxState.tab !== 'community') setTab('community')
    openEventsModal({ focusEventId: toMessage.eventId })
    return
  }
  if (toMessage?.messageId && toMessage.roomId && online() && readLink(normalized)?.base === net.base && rooms().some((one) => one.id === toMessage.roomId)) {
    openMessage(toMessage.roomId, toMessage.messageId)
    return
  }
  const friendPseudo = friendOfLink(normalized)
  if (friendPseudo) {
    const knownFriend = friendNamed(friendPseudo)
    if (knownFriend) { openDm(knownFriend.id); return }
    await askJoin(normalized)
    return
  }
  const invitation = isInviteHref(normalized)
  // A friend's invitation into a room: a server one is on already is entered at once, in that room.
  const hash = (() => { try { return new URLSearchParams(new URL(normalized.replace(/^rooftop:/i, 'https:')).hash.slice(1)) } catch { return new URLSearchParams() } })()
  const room = hash.get('r') ?? ''
  // A room on a key: its key goes along, or a server one is on already never opens it.
  const roomKey = hash.get('rk') ?? ''
  const roomOptions = (invite?: string) => ({ fromInvite: true, ...(roomKey ? { roomKey } : {}), ...(invite ? { invite } : {}) })
  const parsed = invitation ? readLink(normalized) : null
  const knownServer = !!parsed && (servers().some((one) => baseKey(one.base) === baseKey(parsed.base)) || (online() && baseKey(net.base) === baseKey(parsed.base)))
  if (parsed && room && knownServer) {
    if (settingsControlsState.prefs) setPrefs(false)
    shell.closeHome()
    roomPeopleState.browseHall = false
    if (online() && baseKey(net.base) === baseKey(parsed.base) && inVoiceHere(room)) {
      if (inboxState.tab !== 'community') setTab('community')
      else paint()
      return
    }
    if (inboxState.tab !== 'community') setTab('community')
    goToRoom(parsed.base, room, roomOptions(parsed.invite))
    return
  }
  const server = invitation ? await readServer(normalized) : null
  if (server && room && servers().some((one) => baseKey(one.base) === baseKey(server.base))) {
    if (settingsControlsState.prefs) setPrefs(false)
    shell.closeHome()
    roomPeopleState.browseHall = false
    if (inboxState.tab !== 'community') setTab('community')
    goToRoom(server.base, room, roomOptions(server.invite))
    return
  }
  if (invitation && server) {
    await askJoin(normalized)
    return
  }
  if (isRooftopOwnedInviteHref(normalized, addresses.site, addresses.front)) {
    // Never bounce a Rooftop invite link back to external Safari (which loops Universal Links on iOS).
    showNoticeToast(tr("Lien d'invitation invalide ou serveur introuvable.", 'Invalid invite link or server not found.'), 'warn')
    return
  }
  void rooftop.open(href)
}

/**
 * The whole app is one switch, Friends or Communities: the friends and what they wrote, or the servers and their rooms.
 * The settings open from one's own name.
 */
export type Tab = 'community' | 'friends' | 'settings'
inboxState.tab = 'community'
inboxState.settingsFrom = 'community'
/** A tab, from the bar of the big window or the foot of the small one. The call goes on whatever is shown. */
export function setTab(next: Tab): void {
  wantRoutePush()
  discoverPanel.close()
  lootPanel.close()
  screensState.watching = screensState.watching.filter((one) => streamPopouts.has(one))
  if (settingsControlsState.prefs && next !== 'settings') setPrefs(false)
  // Opened before the tab changes, so closing the settings knows where to go back to.
  if (next === 'settings' && !settingsControlsState.prefs) setPrefs(true)
  // What a friend writes counts as unread while the friends are not on screen; the conversation is read again on coming back.
  if (inboxState.tab === 'friends' && next !== 'friends') home.close()
  if (next === 'friends' && inboxState.tab !== 'friends') {
    // The small window comes back to the list; the big one to the conversation it showed.
    if (win.classList.contains('compact')) conversationsState.dmWith = null
    if (conversationsState.dmWith) home.open(conversationsState.dmWith)
  }
  inboxState.tab = next
  paint()
}

inboxState.reading = false
