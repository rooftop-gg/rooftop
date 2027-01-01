import { isRoomNotifyMode, notifyNow, SNOOZE_MAX, SPACE_LAYOUT_MAX, spaceNotifyKey, type RoomNotifyMode, type RoomPref, type SpaceLayout } from '../../shared/home'
import { SPACE_FOLDER_NAME_MAX, spaceRail, spaceRailSlugs, type SpaceFolder } from '../../shared/space-folders'
import { applyCustomSpaceOrder, orderSpaces, RECENT_DAYS, RECENT_MAX, spaceBase, spaceSlug, type SpaceEntry } from '../../shared/spaces'
import { SPACE_SLUG_RE } from '../host/place-hosts'
import type { Home } from './types'

const FOLDER_ID_MAX = 64
/** Half an emoji left alone goes: the desktop app could not read the whole message it is in. */
const wellFormed = (text: string): string => text.replace(/\p{Cs}/gu, '')

/** The servers on someone's list, what is unread there, and how each room tells them. */
export const openSpaces = (home: Home) => {
  const { mainSlugClean, db, sockets, tellAll } = home
  const { address, places } = home.given

  type RoomPrefRow = { room: string; pinned: number; notify: string; until: number | null; back: string | null; notify_explicit: number; followed: number; hidden: number; last_visited: number; visits: number }
  const ROOM_PREF_COLS = 'room, pinned, notify, until, back, notify_explicit, followed, hidden, last_visited, visits'
  /** A row as it says now: a cut for a while that is over is the room back to what it was. */
  const prefOfRow = (r: RoomPrefRow, fallbackOverride?: RoomNotifyMode): RoomPref => {
    const fallback = fallbackOverride ?? places.defaultRoomNotify?.(r.room) ?? 'all'
    const explicit = r.notify_explicit === 1
    const rawNotify = isRoomNotifyMode(r.notify) ? r.notify : fallback
    const rawBack = isRoomNotifyMode(r.back) ? r.back : fallback
    const notify: RoomNotifyMode = !explicit && rawNotify === 'all' ? fallback : rawNotify
    const back: RoomNotifyMode = !explicit && rawBack === 'all' ? fallback : rawBack
    const extras: Pick<RoomPref, 'followed' | 'hidden' | 'lastVisited' | 'visits'> = {
      ...(r.followed === 1 ? { followed: true } : {}),
      ...(r.hidden === 1 ? { hidden: true } : {}),
      ...(r.last_visited > 0 ? { lastVisited: r.last_visited } : {}),
      ...(r.visits > 0 ? { visits: r.visits } : {}),
    }
    if (!r.until || Date.now() >= r.until) return { room: r.room, pinned: r.pinned === 1, notify: notifyNow({ notify, until: r.until ?? undefined, back }), ...extras }
    return { room: r.room, pinned: r.pinned === 1, notify, until: r.until, back, ...extras }
  }
  const cleanSpaceOrder = (raw: unknown): string[] => {
    if (!Array.isArray(raw)) return []
    const out: string[] = []
    const seen = new Set<string>()
    for (const item of raw) {
      if (typeof item !== 'string') continue
      const slug = item.trim().toLowerCase()
      if (!SPACE_SLUG_RE.test(slug) || seen.has(slug)) continue
      seen.add(slug)
      out.push(slug)
      if (out.length >= SPACE_LAYOUT_MAX) break
    }
    return out
  }
  /** Folders as a device sent them, without what is not one: a server is in one folder, and a folder holds some. */
  const cleanSpaceFolders = (raw: unknown[]): SpaceFolder[] => {
    const out: SpaceFolder[] = []
    const ids = new Set<string>()
    const placed = new Set<string>()
    for (const one of raw as (Partial<Record<keyof SpaceFolder, unknown>> | null)[]) {
      if (out.length >= SPACE_LAYOUT_MAX) break
      if (!one || typeof one.id !== 'string' || !one.id || one.id.length > FOLDER_ID_MAX || wellFormed(one.id) !== one.id || ids.has(one.id)) continue
      const slugs = cleanSpaceOrder(one.slugs).filter((slug) => !placed.has(slug)).slice(0, SPACE_LAYOUT_MAX - placed.size)
      if (!slugs.length) continue
      ids.add(one.id)
      for (const slug of slugs) placed.add(slug)
      out.push({
        id: one.id,
        name: typeof one.name === 'string' ? [...wellFormed(one.name).trim()].slice(0, SPACE_FOLDER_NAME_MAX).join('').trim() : '',
        color: typeof one.color === 'string' && /^#[0-9a-f]{6}$/i.test(one.color) ? one.color : '',
        slugs,
      })
    }
    return out
  }
  const spaceFoldersOf = (account: string): { folders: SpaceFolder[]; at: number } => {
    const found = db.query('SELECT folders, at FROM space_folders WHERE account = ?').get(account) as { folders: string; at: number } | null
    return found ? { folders: JSON.parse(found.folders) as SpaceFolder[], at: found.at } : { folders: [], at: 0 }
  }
  const savedOrderOf = (account: string): string[] => {
    const row = db.query('SELECT space_order FROM people WHERE account = ?').get(account) as { space_order: string | null } | null
    if (!row?.space_order) return []
    try { return cleanSpaceOrder(JSON.parse(row.space_order)) } catch { return [] }
  }
  /** The saved order as the column shows it: a folder's servers together, whatever an app that knows no folders did with them. */
  const spaceOrderOf = (account: string, folders = spaceFoldersOf(account).folders): string[] => {
    const saved = savedOrderOf(account)
    return folders.length ? spaceRailSlugs(spaceRail(saved, saved, folders)) : saved
  }
  const spaceLayoutOf = (account: string): SpaceLayout => {
    const { folders, at } = spaceFoldersOf(account)
    const order = spaceOrderOf(account, folders)
    return { order, folders: folders.map((folder) => ({ ...folder, slugs: applyCustomSpaceOrder(folder.slugs, order) })), at }
  }
  /** One's spaces, as every device shows them: names and access read again from the index, gone ones dropped, user's custom rail order applied. */
  const spacesOf = (account: string, now = Date.now()): SpaceEntry[] => {
    const rows = db.query('SELECT slug, kind, talked, added, unread, mentions FROM spaces WHERE account = ?').all(account) as { slug: string; kind: string; talked: number; added: number; unread: number; mentions: number }[]
    const out: SpaceEntry[] = []
    for (const row of rows) {
      const card = places.card?.(row.slug)
      if (!card) continue
      const unread = Math.max(0, Number(row.unread) || 0)
      const mentions = Math.max(0, Number(row.mentions) || 0)
      out.push({ slug: row.slug, name: card.name, kind: row.kind === 'recent' ? 'recent' : 'mine', talked: row.talked, added: row.added, access: card.access, ...(card.owner === account ? { owner: true as const } : {}), ...(card.icon ? { icon: card.icon } : {}), ...(card.banner ? { banner: card.banner } : {}), ...(unread > 0 ? { unread } : {}), ...(mentions > 0 ? { mentions } : {}) })
    }
    const { mine, recent } = orderSpaces(out, now)
    const canonical = [...mine, ...recent]
    const saved = savedOrderOf(account)
    const { folders } = spaceFoldersOf(account)
    if (!saved.length && !folders.length) return canonical
    const bySlug = new Map(canonical.map((sp) => [sp.slug, sp]))
    const orderedSlugs = spaceRailSlugs(spaceRail(canonical.map((sp) => sp.slug), saved, folders))
    return orderedSlugs.flatMap((slug) => { const sp = bySlug.get(slug); return sp ? [sp] : [] })
  }
  const frontOrigin = address.includes('://') ? address : `https://${address}`
  const slugOfBase = (raw: string): string => {
    const clean = raw.trim().slice(0, 200)
    if (!clean) return ''
    const target = clean.includes('://') ? clean : `https://${clean}`
    const slug = spaceSlug(frontOrigin, target).toLowerCase()
    return SPACE_SLUG_RE.test(slug) ? slug : ''
  }
  const bumpSpaceUnread = (account: string, base: string, isMention: boolean): { slug: string; unread: number; mentions: number } | null => {
    const slug = slugOfBase(base)
    if (!slug) return null
    const row = db.query(
      'UPDATE spaces SET unread = MIN(unread + 1, 999), mentions = MIN(mentions + ?, 999) WHERE account = ? AND slug = ? RETURNING unread, mentions',
    ).get(isMention ? 1 : 0, account, slug) as { unread: number; mentions: number } | null
    return row ? { slug, unread: row.unread, mentions: row.mentions } : null
  }
  const bumpSpacesUnreadBatch = (accounts: readonly string[], base: string, binaryOnly = false): { slug: string; rows: { account: string; unread: number; mentions: number }[] } => {
    const slug = slugOfBase(base)
    if (!slug || !accounts.length) return { slug: '', rows: [] }
    const rows: { account: string; unread: number; mentions: number }[] = []
    db.transaction(() => {
      for (let i = 0; i < accounts.length; i += 400) {
        const chunk = accounts.slice(i, i + 400)
        const placeholders = chunk.map(() => '?').join(',')
        // For 'mentions'-only accounts, latch unread 0 -> 1 once so bursts never trigger repeated DB writes or WS pushes.
        const sql = binaryOnly
          ? `UPDATE spaces SET unread = 1 WHERE slug = ? AND unread = 0 AND account IN (${placeholders}) RETURNING account, unread, mentions`
          : `UPDATE spaces SET unread = MIN(unread + 1, 999) WHERE slug = ? AND account IN (${placeholders}) RETURNING account, unread, mentions`
        const updated = db.query(sql).all(slug, ...chunk) as { account: string; unread: number; mentions: number }[]
        for (const item of updated) rows.push(item)
      }
    })()
    return { slug, rows }
  }
  const spaceRead = (account: string, slug: string): void => {
    const clean = slug.trim().toLowerCase()
    if (!clean) return
    if (db.query('UPDATE spaces SET unread = 0, mentions = 0 WHERE account = ? AND slug = ? AND (unread > 0 OR mentions > 0)').run(account, clean).changes) {
      tellSpaces(account)
      const base = spaceBase(frontOrigin, clean).replace(/\/+$/, '')
      if (base) home.push.clearOnPhones(account, [`space:${base}`])
    }
  }
  /** Channels (or an entire space) read to zero unread on any device: dismiss stale notifications on parked phones. */
  const roomsCleared = (account: string, base: string, channels: readonly string[], allSpace = false): void => {
    const cleanBase = base.trim().replace(/\/+$/, '')
    if (!cleanBase) return
    if (allSpace) {
      home.push.clearOnPhones(account, [`space:${cleanBase}`])
      return
    }
    const keys: string[] = []
    for (const ch of channels) {
      const cleanCh = ch.trim()
      if (!cleanCh) continue
      keys.push(`room:${cleanCh}:${cleanBase}`, `tag:${cleanCh}:${cleanBase}`)
    }
    if (keys.length) home.push.clearOnPhones(account, keys)
  }
  /** A room read to its end on a phone: in hand, what waited to ring for it no longer does. */
  const roomReadOnPhone = (account: string, slug: string, room: string): void => {
    if (![...(sockets.get(account) ?? [])].some((ws) => ws.data.looking && home.push.isPhone(ws.data))) return
    home.push.dropHeld(account, (key) => {
      const [, channel, base] = /^(?:room|tag):([^:]+):(?:\d+:)?(.+)$/.exec(key) ?? []
      return channel === room && slugOfBase(base!) === slug.toLowerCase()
    })
  }
  const spaceSyncUnread = (account: string, slug: string, reads: readonly { channel: string; roomId?: string; unread: number; tagged: number }[], defaultNotify: RoomNotifyMode = 'all'): void => {
    const clean = slug.trim().toLowerCase()
    if (!clean) return
    let unread = 0
    let hasMentionsUnread = false
    let mentions = 0
    for (const r of reads) {
      if (r.unread <= 0 && r.tagged <= 0) continue
      const chMode = roomNotifyOf(account, r.channel, defaultNotify)
      const mode = r.roomId && r.roomId !== r.channel ? roomNotifyOf(account, r.roomId, chMode) : chMode
      if (mode === 'muted') continue
      // Match `roomMessage`: 'mentions' channels latch binary 0 -> 1 on the rail instead of summing backlog counts.
      if (mode === 'all') unread += r.unread
      else if (r.unread > 0) hasMentionsUnread = true
      mentions += r.tagged
    }
    const clampedUnread = Math.min(999, Math.max(0, hasMentionsUnread ? Math.max(unread, 1) : unread))
    const clampedMentions = Math.min(999, Math.max(0, mentions))
    if (db.query('UPDATE spaces SET unread = ?, mentions = ? WHERE account = ? AND slug = ? AND (unread != ? OR mentions != ?)').run(clampedUnread, clampedMentions, account, clean, clampedUnread, clampedMentions).changes) {
      tellSpaces(account)
    }
  }
  const hasLeftMain = (account: string): boolean =>
    !!mainSlugClean && !!db.query('SELECT 1 FROM hub_left WHERE account = ? LIMIT 1').get(account)
  const markMainLeft = (account: string, now = Date.now()): boolean =>
    !!mainSlugClean && db.query('INSERT OR IGNORE INTO hub_left (account, at) VALUES (?, ?)').run(account, now).changes > 0
  const clearMainLeft = (account: string): boolean =>
    !!mainSlugClean && db.query('DELETE FROM hub_left WHERE account = ?').run(account).changes > 0
  const tellSpaces = (account: string): void => {
    const order = spaceOrderOf(account)
    tellAll(account, { t: 'spaces', list: spacesOf(account), ...(order.length ? { spaceOrder: order } : {}), ...(hasLeftMain(account) ? { hubLeft: true as const } : {}) })
  }
  const keepSpaceOrder = (account: string, order: string[]): void => {
    db.query('UPDATE people SET space_order = ? WHERE account = ?').run(order.length ? JSON.stringify(order) : null, account)
  }
  /** Both words for it, so apps with and without folders show the same column. */
  const tellSpaceLayout = (account: string): void => {
    tellSpaces(account)
    tellAll(account, { t: 'space_layout', ...spaceLayoutOf(account) })
  }
  /** From an app that knows no folders: they stay. `at` moves only once folders were saved: 0 still means « never ». */
  const setSpaceOrder = (account: string, raw: unknown): string[] => {
    const next = cleanSpaceOrder(raw)
    db.transaction(() => {
      keepSpaceOrder(account, next)
      db.query('UPDATE space_folders SET at = MAX(?, at + 1) WHERE account = ?').run(Date.now(), account)
    })()
    tellSpaceLayout(account)
    return next
  }
  /** Kept even without a folder: « no folder any more » is a choice, not « never saved ». */
  const setSpaceLayout = (account: string, raw: { order?: unknown; folders?: unknown }): void => {
    if (!Array.isArray(raw.order) || !Array.isArray(raw.folders)) return
    const folders = cleanSpaceFolders(raw.folders)
    db.transaction(() => {
      keepSpaceOrder(account, cleanSpaceOrder(raw.order))
      // Always later than the one before, even when two come in the same millisecond or the clock went back.
      db.query(`INSERT INTO space_folders (account, folders, at) VALUES (?, ?, ?)
        ON CONFLICT (account) DO UPDATE SET folders = excluded.folders, at = MAX(excluded.at, at + 1)`).run(account, JSON.stringify(folders), Date.now())
    })()
    tellSpaceLayout(account)
  }
  /** A space on one's list as one's own: created, or come in by a friend's link. */
  const spaceAdded = (account: string, slug: string, now = Date.now()): void => {
    const clean = slug.trim().toLowerCase()
    if (!clean) return
    if (mainSlugClean && clean === mainSlugClean) clearMainLeft(account)
    db.query(`INSERT INTO spaces (account, slug, kind, talked, added) VALUES (?, ?, 'mine', 0, ?)
      ON CONFLICT (account, slug) DO UPDATE SET kind = 'mine'`).run(account, clean, now)
    tellSpaces(account)
  }
  /** Record a space one is in once, as one's own (a Récent becomes so), without pushing `spaces` on every reconnect. */
  const spaceEnsure = (account: string, slug: string, unread = 0, mentions = 0): void => {
    const clean = slug.trim().toLowerCase()
    if (!clean) return
    const written = db.query(`INSERT INTO spaces (account, slug, kind, talked, added, unread, mentions) VALUES (?, ?, 'mine', 0, ?, ?, ?)
      ON CONFLICT (account, slug) DO UPDATE SET kind = 'mine' WHERE kind = 'recent'`).run(account, clean, Date.now(), unread, mentions).changes > 0
    const cleared = mainSlugClean && clean === mainSlugClean ? clearMainLeft(account) : false
    if (written || cleared) tellSpaces(account)
  }
  /**
   * A server about to notify someone is on their list: that is where it is left from. Nothing is written when it already
   * is, nor for the shared hub once left, nor for a barred account. `unread` and `mentions` are what a line made now begins with.
   */
  const spaceNotifies = (account: string, base: string, unread: number, mentions: number): void => {
    const slug = slugOfBase(base)
    if (!slug || home.given.barred?.(account) || (slug === mainSlugClean && hasLeftMain(account))) return
    const row = db.query('SELECT kind FROM spaces WHERE account = ? AND slug = ?').get(account, slug) as { kind: string } | null
    if (row?.kind !== 'mine' && places.card?.(slug)) spaceEnsure(account, slug, unread, mentions)
  }
  /**
   * Talked in a space's voice: it comes first. A public one not on the list goes to Récents (five, thirty days); a
   * private one, where one only comes by a link, is one's own.
   */
  const spaceTalked = (account: string, slug: string, now = Date.now()): void => {
    const clean = slug.trim().toLowerCase()
    const card = places.card?.(clean)
    if (!card) return
    if (mainSlugClean && clean === mainSlugClean) clearMainLeft(account)
    db.query(`INSERT INTO spaces (account, slug, kind, talked, added) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (account, slug) DO UPDATE SET talked = excluded.talked`).run(account, clean, card.access === 'public' ? 'recent' : 'mine', now, now)
    // Récents beyond five, or silent for thirty days, leave.
    const keep = db.query(`SELECT slug FROM spaces WHERE account = ? AND kind = 'recent' AND talked >= ? ORDER BY talked DESC LIMIT ?`).all(account, now - RECENT_DAYS * 24 * 3600 * 1000, RECENT_MAX) as { slug: string }[]
    db.query(`DELETE FROM spaces WHERE account = ? AND kind = 'recent' AND slug NOT IN (${keep.map(() => '?').join(',') || "''"})`).run(account, ...keep.map((one) => one.slug))
    tellSpaces(account)
  }
  /** Off the list: left, or dropped from Récents. Leaving the shared hub also marks `hub_left` so devices stop auto-showing it. */
  const spaceDropped = (account: string, slug: string): void => {
    const clean = slug.trim().toLowerCase()
    if (!clean) return
    // What still waited to ring for it would put it back.
    home.push.dropHeld(account, (key) => {
      // An event with no text room to tell it in has an empty one: `tag::0:<base>`.
      const base = /^(?:room|tag):[^:]*:(?:\d+:)?(.+)$/.exec(key)?.[1]
      return !!base && slugOfBase(base) === clean
    })
    const deleted = db.query('DELETE FROM spaces WHERE account = ? AND slug = ?').run(account, clean).changes > 0
    const marked = mainSlugClean && clean === mainSlugClean ? markMainLeft(account) : false
    if (deleted || marked) tellSpaces(account)
  }
  /** A space deleted: off everyone's list. */
  const spaceGone = (slug: string): void => {
    const had = db.query('SELECT account FROM spaces WHERE slug = ?').all(slug) as { account: string }[]
    db.query('DELETE FROM spaces WHERE slug = ?').run(slug)
    for (const { account } of had) tellSpaces(account)
  }
  /** A space's card (name, icon, access) changed: push the updated list to connected members who keep it. */
  const spaceChanged = (slug: string): void => {
    const clean = slug.trim().toLowerCase()
    if (!clean) return
    const had = db.query('SELECT account FROM spaces WHERE slug = ?').all(clean) as { account: string }[]
    for (const { account } of had) {
      if (sockets.get(account)?.size) tellSpaces(account)
    }
  }
  const roomPrefsOf = (account: string): RoomPref[] =>
    (db.query(`SELECT ${ROOM_PREF_COLS} FROM room_prefs WHERE account = ? ORDER BY at`).all(account) as RoomPrefRow[]).map((r) => prefOfRow(r))
  const setRoomPref = (account: string, room: string, patch: { pinned?: boolean; notify?: RoomNotifyMode; until?: number; followed?: boolean; hidden?: boolean; visited?: true }): RoomPref | null => {
    const clean = room.trim().slice(0, 64)
    if (!clean) return null
    const found = db.query(`SELECT ${ROOM_PREF_COLS} FROM room_prefs WHERE account = ? AND room = ?`).get(account, clean) as RoomPrefRow | null
    const existing = found ? prefOfRow(found) : null
    let pinned = patch.pinned !== undefined ? !!patch.pinned : !!existing?.pinned
    let followed = patch.followed !== undefined ? !!patch.followed : !!existing?.followed
    let hidden = patch.hidden !== undefined ? !!patch.hidden : !!existing?.hidden
    if (patch.pinned === true) {
      followed = true
      hidden = false
    }
    if (patch.followed === true) {
      hidden = false
    }
    if (patch.hidden === true) {
      followed = false
      pinned = false
    }
    const now = Date.now()
    const lastVisited = patch.visited === true ? now : (existing?.lastVisited ?? 0)
    const visits = patch.visited === true ? (existing?.visits ?? 0) + 1 : (existing?.visits ?? 0)
    const newMode = patch.notify && isRoomNotifyMode(patch.notify) ? patch.notify : undefined
    // A mode chosen for a while: back to the one it replaces when the time is up. Chosen for good: no time.
    const timed = newMode && typeof patch.until === 'number' && Number.isSafeInteger(patch.until) && patch.until > now && patch.until <= now + SNOOZE_MAX
    const fallback: RoomNotifyMode = places.defaultRoomNotify?.(clean) ?? 'all'
    const notify: RoomNotifyMode = newMode ?? existing?.notify ?? fallback
    const until = timed ? patch.until! : newMode ? undefined : existing?.until
    const back: RoomNotifyMode | undefined = timed ? (existing?.until ? existing.back : existing?.notify) ?? fallback : newMode ? undefined : existing?.back
    const explicit = newMode !== undefined || found?.notify_explicit === 1 ? 1 : 0
    if (!pinned && !followed && !hidden && lastVisited === 0 && visits === 0 && notify === fallback && !until) {
      db.query('DELETE FROM room_prefs WHERE account = ? AND room = ?').run(account, clean)
    } else {
      db.query(`INSERT INTO room_prefs (account, room, pinned, notify, at, until, back, notify_explicit, followed, hidden, last_visited, visits) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (account, room) DO UPDATE SET pinned = excluded.pinned, notify = excluded.notify, at = excluded.at, until = excluded.until, back = excluded.back, notify_explicit = excluded.notify_explicit, followed = excluded.followed, hidden = excluded.hidden, last_visited = excluded.last_visited, visits = excluded.visits`)
        .run(account, clean, pinned ? 1 : 0, notify, now, until ?? null, until ? back ?? fallback : null, explicit, followed ? 1 : 0, hidden ? 1 : 0, lastVisited, visits)
    }
    return {
      room: clean,
      pinned,
      notify,
      ...(until ? { until, back: back ?? fallback } : {}),
      ...(followed ? { followed: true } : {}),
      ...(hidden ? { hidden: true } : {}),
      ...(lastVisited > 0 ? { lastVisited } : {}),
      ...(visits > 0 ? { visits } : {}),
    }
  }
  const roomNotifyOf = (account: string, roomId: string, fallback: RoomNotifyMode = 'all'): RoomNotifyMode => {
    const found = db.query(`SELECT ${ROOM_PREF_COLS} FROM room_prefs WHERE account = ? AND room = ?`).get(account, roomId) as RoomPrefRow | null
    return found ? prefOfRow(found, fallback).notify : fallback
  }
  const isSpaceMuted = (account: string, slugOrBase: string): boolean => {
    const slug = slugOrBase.includes('://') ? slugOfBase(slugOrBase) : slugOrBase.trim().toLowerCase()
    const key = spaceNotifyKey(slug)
    return !!key && roomNotifyOf(account, key, 'all') === 'muted'
  }

  return {
    spacesOf, spaceOrderOf, spaceLayoutOf, setSpaceOrder, setSpaceLayout, hasLeftMain, frontOrigin, bumpSpaceUnread, bumpSpacesUnreadBatch, spaceRead, roomReadOnPhone, roomsCleared, spaceSyncUnread, spaceAdded, spaceEnsure, spaceNotifies, spaceTalked,
    spaceDropped, spaceGone, spaceChanged, roomPrefsOf, setRoomPref, roomNotifyOf, isSpaceMuted,
  }
}
