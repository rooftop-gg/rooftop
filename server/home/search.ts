import type { ServerWebSocket } from 'bun'
import { isGroupId, type GlobalSearchHit, type GlobalSearchScope, type Note } from '../../shared/home'
import { tagsIn } from '../../shared/mentions'
import { cleanFileMeta, gifIn, isImageType, type FileAttachmentMeta } from '../../shared/protocol'
import {
  buildSearchMeta, foldWord, matchesSearchWord, parseSearchTerms, searchAsks, type SearchHas, type SearchSort,
} from '../../shared/search'
import { spaceBase } from '../../shared/spaces'
import type { Home, HomeSession } from './types'

/** How long a search may hold the server before letting everyone else's messages through (ms). */
const SLICE_MS = 8

const VALID_HAS = new Set<SearchHas>(['file', 'image', 'video', 'audio', 'link', 'embed'])

/** Searching one's private messages, groups, and (when asked) every joined server. */
export const openSearch = (home: Home) => {
  const { db, tell } = home

  type RawNoteRow = Parameters<typeof home.notes.noteOf>[0]
  /** A message found, by its place only: it is read again when the answer leaves. */
  type Found = { target: string; id: number; at: number }
  type Breath = () => Promise<boolean> | null

  /** Searches take turns: one slice at a time for the whole server, however many people search. */
  let line: Promise<void> = Promise.resolve()
  const nextTurn = (): Promise<void> => {
    line = line.then(() => new Promise((resolve) => setImmediate(resolve)))
    return line
  }
  /**
   * What a search calls between two messages. Null while its slice lasts; then a promise of its next turn, false when
   * nobody waits for the answer any more.
   */
  const breathing = (wanted: () => boolean): Breath => {
    let until = performance.now() + SLICE_MS
    return () => performance.now() < until ? null : nextTurn().then(() => {
      until = performance.now() + SLICE_MS
      return wanted()
    })
  }

  /** The last search of each connection: typing on replaces the one before, which stops there. */
  const latest = new WeakMap<HomeSession, object>()
  const begin = (ws: ServerWebSocket<HomeSession>, me: string): { wanted: () => boolean; breathe: Breath } => {
    const mine = {}
    latest.set(ws.data, mine)
    const wanted = (): boolean => !home.shutDown && latest.get(ws.data) === mine && ws.readyState === 1 && ws.data.account === me
    return { wanted, breathe: breathing(wanted) }
  }

  /** Newest (or oldest) first, whatever the conversation. */
  const inOrder = (sort: SearchSort) => (a: { at: number; id: number }, b: { at: number; id: number }): number =>
    sort === 'oldest' ? (a.at - b.at || a.id - b.id) : (b.at - a.at || b.id - a.id)

  /**
   * The messages found, as they are now: what was taken back, hidden or left while the search ran is not in them.
   * In the order of `found`.
   */
  function readFound(me: string, found: readonly Found[]): { target: string; note: Note }[] {
    const ids = new Map<string, number[]>()
    for (const one of found) {
      const there = ids.get(one.target)
      if (there) there.push(one.id)
      else ids.set(one.target, [one.id])
    }
    const notes = new Map<number, Note>()
    for (const [target, wanted] of ids) {
      if (!home.rights.mayRead(me, target)) continue
      const [one, two] = home.notes.keyOf(me, target)
      const rows = (db.query(
        `SELECT ${home.notes.NOTE_COLS} FROM notes WHERE one = ? AND other = ? AND id IN (SELECT value FROM json_each(?))`,
      ).all(one, two, JSON.stringify(wanted)) as RawNoteRow[]).filter((raw) => !home.rights.isHidden(raw.author, me))
      for (const note of home.notes.hydrateNotes(one, two, rows)) notes.set(note.id, note)
    }
    return found.flatMap(({ target, id }) => {
      const note = notes.get(id)
      return note ? [{ target, note }] : []
    })
  }

  const resolveHas = (optHas: unknown, parsedHas?: SearchHas): SearchHas | undefined =>
    typeof optHas === 'string' && VALID_HAS.has(optHas as SearchHas) ? (optHas as SearchHas) : parsedHas

  const resolveSort = (raw: unknown): SearchSort => (raw === 'oldest' ? 'oldest' : 'newest')

  const resolveScope = (raw: unknown): GlobalSearchScope =>
    raw === 'dms' || raw === 'servers' ? raw : 'all'

  /** Collect every DM friend and group conversation `me` is authorized to read. */
  function readableDmTargets(me: string): { id: string; kind: 'dm' | 'group'; chatName: string }[] {
    const out: { id: string; kind: 'dm' | 'group'; chatName: string }[] = []
    const seen = new Set<string>()
    for (const link of home.friends.linksOf(me)) {
      if (link.asked_by) continue
      const fid = home.friends.otherOf(link, me)
      if (seen.has(fid) || !home.rights.mayRead(me, fid)) continue
      seen.add(fid)
      out.push({ id: fid, kind: 'dm', chatName: home.people.shownName(fid) || fid })
    }
    for (const gid of home.groups.groupsOf(me)) {
      if (seen.has(gid) || !home.rights.mayRead(me, gid)) continue
      seen.add(gid)
      const grp = home.groups.groupOf(gid, me)
      const title = grp?.name?.trim()
        || grp?.people.filter((p) => p.id !== me).map((p) => p.name).filter(Boolean).join(', ')
        || gid
      out.push({ id: gid, kind: 'group', chatName: title })
    }
    return out
  }

  /** Scan one DM or group conversation using the full shared search semantics (text + filenames + filters). */
  async function scanConversation(
    me: string,
    other: string,
    opts: {
      words: readonly string[]
      exact: readonly boolean[]
      fromRaw?: string
      mentionsRaw?: string
      hasRaw?: SearchHas
      pinnedFilter?: boolean
      since?: number
      until?: number
      sort: SearchSort
      limit: number
      maxBatches?: number
      authorMatches: (authorId: string) => boolean
    },
    breathe: Breath,
  ): Promise<Found[] | null> {
    const [one, two] = home.notes.keyOf(me, other)
    const asc = opts.sort === 'oldest'
    const sqlWhere: string[] = ['one = ?', 'other = ?', asc ? 'id > ?' : 'id < ?']
    const baseArgs: (string | number)[] = [one, two]
    if (opts.pinnedFilter === true) sqlWhere.push('pinned = 1')
    else if (opts.pinnedFilter === false) sqlWhere.push('pinned = 0')
    if (opts.hasRaw === 'file' || opts.hasRaw === 'video' || opts.hasRaw === 'audio') {
      sqlWhere.push("files IS NOT NULL AND files != '' AND files != '[]'")
    }
    if (opts.since !== undefined) {
      sqlWhere.push('at >= ?')
      baseArgs.push(opts.since)
    }
    if (opts.until !== undefined && Number.isFinite(opts.until)) {
      sqlWhere.push('at < ?')
      baseArgs.push(opts.until)
    }
    const batchSize = 500
    const batchStmt = db.query(
      `SELECT ${home.notes.NOTE_COLS} FROM notes WHERE ${sqlWhere.join(' AND ')} ORDER BY id ${asc ? 'ASC' : 'DESC'} LIMIT ${batchSize}`,
    )
    const mentionRaw = opts.mentionsRaw?.trim() ?? ''
    const mentionNeedle = mentionRaw ? foldWord(mentionRaw) : ''
    const maxBatches = opts.maxBatches ?? 40

    const matched: Found[] = []
    let cursor = asc ? 0 : Number.MAX_SAFE_INTEGER
    for (let batch = 0; batch < maxBatches; batch += 1) {
      const candidates = batchStmt.all(one, two, cursor, ...baseArgs.slice(2)) as RawNoteRow[]
      if (!candidates.length) break
      for (const raw of candidates) {
        const pause = breathe()
        if (pause && !(await pause)) return null
        cursor = raw.id
        if (home.rights.isHidden(raw.author, me)) continue
        if (!opts.authorMatches(raw.author)) continue
        // Server has zero plaintext for E2EE notes; clients merge local on-device decrypted search results.
        if (
          raw.e2ee
          && (opts.words.length > 0 || !!mentionNeedle || opts.hasRaw === 'link' || opts.hasRaw === 'image' || opts.hasRaw === 'video' || opts.hasRaw === 'audio' || opts.hasRaw === 'embed')
        ) {
          continue
        }
        if (mentionNeedle) {
          if (!raw.text.includes('@') || !tagsIn(raw.text, [mentionRaw]).some((tag) => foldWord(tag.name) === mentionNeedle)) {
            continue
          }
        }
        let resolvedFiles: { id: string; type: string; name?: string | null; alt?: string | null }[] | null = null
        const loadFiles = () => {
          if (resolvedFiles !== null) return resolvedFiles
          resolvedFiles = []
          if (!raw.files) return resolvedFiles
          let fmeta: Record<string, FileAttachmentMeta> = {}
          if (raw.file_meta) { try { fmeta = cleanFileMeta(JSON.parse(raw.file_meta)) } catch { /* ignore */ } }
          try {
            const ids = JSON.parse(raw.files) as string[]
            for (const fid of ids) {
              const f = home.files.fileRow(fid)
              if (!f) continue
              const m = fmeta[fid]
              resolvedFiles.push({ id: fid, type: f.type, name: m?.name || f.name, alt: m?.alt })
            }
          } catch { /* ignore */ }
          return resolvedFiles
        }

        if (opts.words.length) {
          const files = raw.files ? loadFiles() : []
          const meta = files.length ? buildSearchMeta(files, undefined) : ''
          const haystack = meta ? `${raw.text}\n${meta}` : raw.text
          if (!opts.words.every((w, idx) => matchesSearchWord(haystack, w, opts.exact[idx] === true))) continue
        }

        if (opts.hasRaw === 'link') {
          if (!/(?:https?:\/\/|www\.)\S+/i.test(raw.text)) continue
        } else if (opts.hasRaw === 'embed') {
          if (!/https?:\/\/\S+/i.test(raw.text)) continue
        } else if (opts.hasRaw === 'image') {
          const hasImg = !!gifIn(raw.text) || loadFiles().some((f) => isImageType(f.type))
          if (!hasImg) continue
        } else if (opts.hasRaw === 'video') {
          if (!loadFiles().some((f) => f.type.startsWith('video/'))) continue
        } else if (opts.hasRaw === 'audio') {
          if (!loadFiles().some((f) => f.type.startsWith('audio/'))) continue
        } else if (opts.hasRaw === 'file') {
          if (loadFiles().length === 0) continue
        }

        matched.push({ target: other, id: raw.id, at: raw.at })
        if (matched.length >= opts.limit) break
      }
      if (matched.length >= opts.limit || candidates.length < batchSize) break
    }
    return matched
  }

  function makeAuthorMatcher(fromRaw?: string): (authorId: string) => boolean {
    const fromNeedle = fromRaw ? foldWord(fromRaw) : ''
    const cache = new Map<string, { name: string; display: string }>()
    return (authorId: string): boolean => {
      if (!fromNeedle) return true
      if (authorId === fromRaw || foldWord(authorId) === fromNeedle) return true
      let cached = cache.get(authorId)
      if (!cached) {
        const r = home.people.row(authorId)
        cached = { name: foldWord(r?.name ?? ''), display: foldWord(r?.display_name ?? '') }
        cache.set(authorId, cached)
      }
      return cached.name === fromNeedle
        || cached.name.startsWith(fromNeedle)
        || (!!cached.display && (cached.display === fromNeedle || cached.display.startsWith(fromNeedle)))
    }
  }

  /** Full-text search inside a DM/group conversation (`other === '*'` searches all readable DMs and groups). */
  async function searchDm(
    ws: ServerWebSocket<HomeSession>,
    me: string,
    other: string,
    rawQ: string,
    opts: { from?: unknown; has?: unknown; pinned?: unknown; sort?: unknown; limit?: unknown },
  ): Promise<void> {
    const { wanted, breathe } = begin(ws, me)
    const allDms = other === '*'
    if (!allDms && !home.rights.mayRead(me, other)) return tell(ws, { t: 'error', code: 'friends' })
    const q = rawQ.trim().slice(0, 200)
    const { query: parsed, exact } = parseSearchTerms(q)
    const fromRaw = typeof opts.from === 'string' && opts.from.trim() ? opts.from.trim().replace(/^@/, '') : parsed.from
    const hasRaw = resolveHas(opts.has, parsed.has)
    const pinnedFilter = typeof opts.pinned === 'boolean' ? opts.pinned : parsed.pinned
    const sort = resolveSort(opts.sort)
    const limit = Math.max(1, Math.min(50, Math.round(Number(opts.limit) || 50)))

    if (
      !parsed.words.length
      && !fromRaw
      && !parsed.mentions
      && !hasRaw
      && pinnedFilter === undefined
      && parsed.since === undefined
      && parsed.until === undefined
    ) {
      return tell(ws, { t: 'dm_search_results', with: other, q, results: [] })
    }

    const authorMatches = makeAuthorMatcher(fromRaw)
    if (!allDms) {
      const found = await scanConversation(me, other, {
        words: parsed.words,
        exact,
        fromRaw,
        mentionsRaw: parsed.mentions,
        hasRaw,
        pinnedFilter,
        since: parsed.since,
        until: parsed.until,
        sort,
        limit,
        authorMatches,
      }, breathe)
      if (!found || !wanted()) return
      return tell(ws, { t: 'dm_search_results', with: other, q, results: readFound(me, found).map((one) => one.note) })
    }

    const targets = readableDmTargets(me)
    const perLimit = Math.min(limit, 25)
    const combined: Found[] = []
    for (const target of targets) {
      const found = await scanConversation(me, target.id, {
        words: parsed.words,
        exact,
        fromRaw,
        mentionsRaw: parsed.mentions,
        hasRaw,
        pinnedFilter,
        since: parsed.since,
        until: parsed.until,
        sort,
        limit: perLimit,
        maxBatches: 12,
        authorMatches,
      }, breathe)
      if (!found) return
      combined.push(...found)
    }
    if (!wanted()) return
    const results = readFound(me, combined.sort(inOrder(sort)).slice(0, limit)).map(({ target, note }) => ({ ...note, with: target }))
    tell(ws, { t: 'dm_search_results', with: '*', q, results })
  }

  /** Unified search across all readable DMs, groups, and servers for the connected user. */
  async function searchAll(
    ws: ServerWebSocket<HomeSession>,
    me: string,
    rawQ: string,
    opts: { scope?: unknown; sort?: unknown; limit?: unknown },
  ): Promise<void> {
    const { wanted, breathe } = begin(ws, me)
    const q = rawQ.trim().slice(0, 200)
    const scope = resolveScope(opts.scope)
    const sort = resolveSort(opts.sort)
    const limit = Math.max(1, Math.min(50, Math.round(Number(opts.limit) || 40)))
    const { query: parsed, exact } = parseSearchTerms(q)
    if (!searchAsks(parsed)) {
      return tell(ws, { t: 'search_all_results', q, scope, sort, words: [], results: [] })
    }

    const hits: GlobalSearchHit[] = []
    if (scope !== 'servers' && !parsed.in) {
      const authorMatches = makeAuthorMatcher(parsed.from)
      const perLimit = Math.min(limit, 20)
      const chats = new Map(readableDmTargets(me).map((target) => [target.id, target]))
      const all: Found[] = []
      for (const id of chats.keys()) {
        const found = await scanConversation(me, id, {
          words: parsed.words,
          exact,
          fromRaw: parsed.from,
          mentionsRaw: parsed.mentions,
          hasRaw: parsed.has,
          pinnedFilter: parsed.pinned,
          since: parsed.since,
          until: parsed.until,
          sort,
          limit: perLimit,
          maxBatches: 12,
          authorMatches,
        }, breathe)
        if (!found) return
        all.push(...found)
      }
      if (!wanted()) return
      for (const { target, note: n } of readFound(me, all.sort(inOrder(sort)).slice(0, limit))) {
        const chat = chats.get(target)!
        hits.push({
          kind: chat.kind,
          with: target,
          chatName: chat.chatName,
          id: n.id,
          from: n.from,
          name: n.persona?.name?.trim() || home.people.shownName(n.from) || n.from,
          text: n.text,
          at: n.at,
          ...(n.files?.length ? { files: n.files } : {}),
          ...(n.pinned ? { pinned: true } : {}),
        })
      }
    }

    if (scope !== 'dms' && home.given.places.agentSearchChannels) {
      const mySlugs = home.spaces.spacesOf(me).slice(0, 40).map((s) => s.slug)
      const spaceHits = home.given.places.agentSearchChannels(mySlugs, me, q, Math.min(limit, 25), sort)
      for (const h of spaceHits) {
        const serverUrl = spaceBase(home.spaces.frontOrigin, h.slug) || undefined
        hits.push({
          kind: 'channel',
          with: h.channelId,
          chatName: h.channelName,
          serverSlug: h.slug,
          serverName: h.serverName,
          ...(serverUrl ? { serverUrl } : {}),
          ...(h.parentChannelId ? { parentChannelId: h.parentChannelId } : {}),
          id: h.id,
          from: h.from,
          name: h.authorName,
          text: h.text,
          at: h.at,
          ...(h.files?.length ? { files: h.files } : {}),
          ...(h.embeds?.length ? { embeds: h.embeds } : {}),
        })
      }
    }

    hits.sort(inOrder(sort))
    tell(ws, { t: 'search_all_results', q, scope, sort, words: parsed.words, results: hits.slice(0, limit) })
  }

  /** Shared DM/group search helper for the authenticated AI agent HTTP `/search` endpoint. */
  async function searchDmsForAgent(me: string, rawQ: string, limit: number): Promise<Array<{
    with: string
    kind: 'dm' | 'group'
    chatName: string
    id: number
    from: string
    authorName: string
    text: string
    at: number
  }>> {
    const q = rawQ.trim().slice(0, 200)
    const { query: parsed, exact } = parseSearchTerms(q)
    if (!searchAsks(parsed) || parsed.in) return []
    const authorMatches = makeAuthorMatcher(parsed.from)
    const breathe = breathing(() => !home.shutDown)
    const out: Array<{ with: string; kind: 'dm' | 'group'; chatName: string; id: number; from: string; authorName: string; text: string; at: number }> = []
    for (const target of readableDmTargets(me)) {
      const found = await scanConversation(me, target.id, {
        words: parsed.words,
        exact,
        fromRaw: parsed.from,
        mentionsRaw: parsed.mentions,
        hasRaw: parsed.has,
        pinnedFilter: parsed.pinned,
        since: parsed.since,
        until: parsed.until,
        sort: 'newest',
        limit: Math.min(limit, 20),
        maxBatches: 12,
        authorMatches,
      }, breathe)
      if (!found) return []
      for (const { note: n } of readFound(me, found)) {
        const text = n.text || (n.files?.length ? n.files.map((f) => f.name ?? '').filter(Boolean).join(' ') : '')
        out.push({
          with: target.id,
          kind: isGroupId(target.id) ? 'group' : 'dm',
          chatName: target.chatName,
          id: n.id,
          from: n.from,
          authorName: n.persona?.name?.trim() || home.people.shownName(n.from) || n.from,
          text,
          at: n.at,
        })
      }
    }
    return out
  }

  return { searchDm, searchAll, searchDmsForAgent }
}
