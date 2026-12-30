import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { roomHash } from '../counts/usage'
import { IDENTIFIED_MEMBER_SQL } from '../place/store/members'
import { hasForbiddenIdentityText } from '../services/safety'

/**
 * A host of places. Beside its own, a server lets people create theirs: someone gives a name,
 * and a place exists at its own address under the host's domain (night-shift.chat.example.com),
 * with whoever created it as its admin. One listener, one media server and one mail serve them
 * all; each place keeps its own folder, so one can be backed up, moved or removed alone. A
 * removed place leaves its empty folder and a mark: its address is never given to someone else,
 * or the friends who still have it on their list would walk into a stranger's server.
 *
 *   ROOFTOP_PLACES        the domain: a place is <name>.<domain>, and new.<domain> is where one
 *                        is created. Every such address must lead here (a wildcard DNS record)
 *   ROOFTOP_PLACES_MOST       how many places at most (50), all accounts together
 *   ROOFTOP_PLACES_PER_USER   how many active owned places per account (5; 0 disables the per-account cap)
 *   ROOFTOP_MAIN          the place everyone shares, at <name>.<domain>: the app's Communities half is its rooms
 *   ROOFTOP_MAIN_FOLDER   where it is kept, when it began as a place of its own under another name (the name by default);
 *                        that other address leads to it too, so the links already sent still work
 */
/** Public: in the directory, an account comes in with one click. Private: only by its link. Nothing else (10 Dec.). */
export type PlaceAccess = 'public' | 'private'

export interface PlaceMeta {
  access?: PlaceAccess
  tags?: string[]
  /** The account that creates it, and leads it. */
  owner?: string
  /** Optional owner display name: when set (e.g. AI agent server creation), admits the owner member row immediately so space_members and agent APIs see them right away. */
  ownerName?: string
  /** The language its creator uses: its first categories and channels are named in it. */
  lang?: 'fr' | 'en'
}

/** What was « on a link » (`link`) is private: it always did the same. */
export const cleanPlaceAccess = (raw: unknown): PlaceAccess =>
  raw === 'link' || raw === 'private' ? 'private' : 'public'

/**
 * What the index keeps of a place, so the directory and the loops over places never open its base: read from
 * the place while it is open, written to the index when it closes.
 */
export interface PlaceCard {
  called: string
  access: PlaceAccess
  tags: string[]
  about: string
  /** The account of whoever leads it (its Propriétaire), when it has one. */
  owner: string | null
  members: number
  rooms: number
  /** A password at its door: never listed. */
  locked: boolean
  /** The place everyone shares. */
  shared: boolean
  /** Optional custom icon file id from the place's settings. */
  icon?: string
  /** Optional custom banner file id from the place's settings. */
  banner?: string
}

/** An account in a place, as the index keeps it: left or banned too, for what must reach every trace of it. */
export interface PlaceMember {
  account: string
  name: string
  admin: boolean
  mod: boolean
  left: boolean
  joined: number
}

/** A place as the index lists it: its folder, its name in its address, its card, and the place itself when it is open now. */
export interface Listed<T> {
  folder: string
  name: string
  created: number
  card: PlaceCard
  live: T | null
}

export interface Hosting<T> {
  domain: string
  /** The address where a place is created. */
  front: string
  /** The name of the place everyone shares, when there is one. */
  main: string | null
  most: number
  mostPerAccount: number
  count(): number
  /** How many active non-shared hosted places this account currently owns (persisted via index + live open places). */
  ownedCount(account: string): number
  /** The place at an address, opened when it is first asked for. */
  at(host: string): T | null
  /** A new place under a name, for the Rooftop account that asked (`from`): it leads it. */
  create(called: string, from: string, addressOf: (name: string) => string, meta?: PlaceMeta): { address: string; admin: string } | { error: 'name' | 'full' | 'slow' } | { error: 'limit'; max: number }
  /** Everything of a place is deleted, and its address keeps saying so. */
  remove(name: string): void
  /** An address where a place was deleted. */
  gone(host: string): boolean
  /** The places open now: those someone came to since the server started. */
  each(): T[]
  /** One currently open place by its folder name (never opens from disk). */
  openByFolder(folder: string): T | null
  /** Closes the places nobody came to for a while (it runs by itself every minute): how many closed. */
  sweep(now?: number): number
  /** What a space is now, by the name in its address, without opening it: null when there is none. */
  cardOf(name: string): PlaceCard | null
  /** Persist an open place's updated card into the index without rewriting its member rows. */
  saveCard(name: string): void
  /** The places an account is in, from the index, opened, and every place open now: the others stay closed. */
  withAccount(account: string): T[]
  /** Folder slugs for every hosted space where this account has an active membership (from index + currently open spaces). */
  slugsWithAccount(account: string): string[]
  /** True when two accounts share at least one closed hosted space (open spaces are checked live). */
  shareClosedSpace(a: string, b: string): boolean
  shareClosedPrivateSpace(a: string, b: string): boolean
  /** The accounts of the places that are closed now, from the index (an open place is read from itself). */
  closedMembers(): (PlaceMember & { folder: string; space: string })[]
  /** Every place kept, from the index: nothing is opened. An open place's card is read from it, fresh. */
  listed(): Listed<T>[]
  /** Number of deleted (`gone`) places reserved under this host. */
  deletedCount(): number
  /** Record a room hash belonging to a hosted place folder (O(1) cached, persists in index.db). */
  indexRoom(folder: string, hash: string): void
  /** Map of `room_hash -> folder` across all hosted places (lazy one-time backfill, then < 1 ms). */
  roomFolders(): Map<string, string>
  stop(): void
}

export interface HostingOptions<T> {
  domain: string
  /** Where the places are kept: one folder each. */
  folder: string
  most: number
  /** Max active non-shared places owned by a single account (default 5; 0 disables per-account cap). */
  mostPerAccount?: number
  open: (name: string, folder: string) => T
  /** A place was just created under what its creator called it: the key that makes them its admin. */
  made: (place: T, called: string, meta?: PlaceMeta) => string
  shut: (place: T) => void
  /** What the index keeps of an open place. */
  card: (place: T) => PlaceCard
  /** The accounts in an open place, for the index. */
  members: (place: T) => PlaceMember[]
  /** Optional hashed room keys (`roomHash("place:<folder>/<channelId>")`) in an open place, for O(1) voice attribution. */
  rooms?: (place: T, folder: string) => string[]
  /** Nobody in a place, at its door or in voice: it may close. */
  idle: (place: T) => boolean
  /** Whether a place currently has occupied voice seats (eagerly reopened on graceful restart). */
  hasVoice?: (place: T) => boolean
  /** How long a place nobody comes to stays open (10 min). */
  idleMs?: number
  /** The place everyone shares: its name, and the folder it is kept in. Opened, and made the first time, on its first visit. */
  main?: { name: string; folder: string }
  /** Extra subdomain labels reserved for host services (e.g. a dedicated admin-extension hostname). */
  extraReserved?: Iterable<string>
}

/** Names that are not a place's to take: addresses a host may want for itself. */
const KEPT = new Set(['new', 'www', 'api', 'app', 'admin', 'mail', 'smtp', 'media', 'static', 'assets', 'cdn', 'status', 'help', 'support', 'docs', 'blog', 'dl', 'rooftop', 'join', 'login', 'id', 'ns1', 'ns2', 'ftp'])
const NAME = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/
/**
 * Persistent per-account owned server cap (default 5; freeing a deleted server reclaims its slot)
 * plus a 10/hour script brake so no single account can exhaust host capacity or spam create/delete.
 */
export const DEFAULT_PLACES_PER_ACCOUNT = 5
const AN_HOUR = 3600 * 1000
const PER_HOUR = 10

/** The name in an address, from what someone called their place: its letters and digits, the rest as hyphens. */
export const addressName = (called: string): string =>
  called.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '')

export function hostPlaces<T>(given: HostingOptions<T>): Hosting<T> {
  const { domain, folder, most } = given
  const rawPerAccount = given.mostPerAccount
  const mostPerAccount = rawPerAccount !== undefined && Number.isFinite(rawPerAccount) && rawPerAccount >= 0
    ? Math.floor(rawPerAccount)
    : DEFAULT_PLACES_PER_ACCOUNT
  const front = `new.${domain}`
  const reserved = new Set<string>(KEPT)
  for (const label of given.extraReserved ?? []) {
    const clean = label.trim().toLowerCase()
    if (clean) reserved.add(clean)
  }
  mkdirSync(folder, { recursive: true })
  const kept = (name: string): boolean => existsSync(join(folder, name, 'rooftop.db'))
  const removed = (name: string): boolean => existsSync(join(folder, name, 'gone'))
  const open = new Map<string, T>()
  const asked = new Map<string, number[]>()
  let count = readdirSync(folder).filter(kept).length
  let goneCount = readdirSync(folder).filter(removed).length

  /**
   * The index of places, beside their folders: one row per place, kept up to date when a place closes. A place
   * open since (open_since) is read from itself; one the server stopped without closing is read again at start.
   */
  const index = new Database(join(folder, 'index.db'), { create: true })
  index.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;')
  index.exec(`
    CREATE TABLE IF NOT EXISTS spaces (folder TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL, card TEXT NOT NULL, open_since INTEGER);
    CREATE TABLE IF NOT EXISTS space_members (folder TEXT NOT NULL, account TEXT NOT NULL, name TEXT NOT NULL, admin INTEGER NOT NULL, mod INTEGER NOT NULL, gone INTEGER NOT NULL, joined INTEGER NOT NULL, PRIMARY KEY (folder, account));
    CREATE INDEX IF NOT EXISTS space_members_by_account ON space_members (account);
    CREATE TABLE IF NOT EXISTS space_rooms (room_hash TEXT PRIMARY KEY, folder TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS space_rooms_by_folder ON space_rooms (folder);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `)
  const forgetMembers = index.query('DELETE FROM space_members WHERE folder = ?')
  const addMember = index.query('INSERT OR REPLACE INTO space_members (folder, account, name, admin, mod, gone, joined) VALUES (?, ?, ?, ?, ?, ?, ?)')
  const addRoom = index.query('INSERT OR REPLACE INTO space_rooms (room_hash, folder) VALUES (?, ?)')
  const forgetRooms = index.query('DELETE FROM space_rooms WHERE folder = ?')
  const knownRooms = new Map<string, string>()
  for (const r of index.query('SELECT room_hash, folder FROM space_rooms').all() as { room_hash: string; folder: string }[]) {
    knownRooms.set(r.room_hash, r.folder)
  }
  let roomsBackfilled = Boolean(index.query("SELECT 1 FROM meta WHERE key = 'rooms_indexed_v1'").get())
  const indexRoom = (spaceFolder: string, hash: string): void => {
    if (!spaceFolder || !hash || knownRooms.get(hash) === spaceFolder) return
    knownRooms.set(hash, spaceFolder)
    addRoom.run(hash, spaceFolder)
  }
  const ensureRoomsIndexed = (): void => {
    if (roomsBackfilled) return
    const rows = index.query('SELECT folder FROM spaces').all() as { folder: string }[]
    index.transaction(() => {
      for (const { folder: spaceFolder } of rows) {
        const live = open.get(spaceFolder)
        if (live && given.rooms) {
          for (const hash of given.rooms(live, spaceFolder)) indexRoom(spaceFolder, hash)
          continue
        }
        const file = join(folder, spaceFolder, 'rooftop.db')
        if (!existsSync(file)) continue
        try {
          const its = new Database(file, { readonly: true })
          try {
            const chans = its.query('SELECT id FROM channels').all() as { id: string }[]
            for (const c of chans) indexRoom(spaceFolder, roomHash(`place:${spaceFolder}/${c.id}`))
          } finally { its.close() }
        } catch { /* ignore unreadable or transient db during one-time index backfill */ }
      }
      index.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('rooms_indexed_v1', '1')").run()
    })()
    roomsBackfilled = true
  }
  const rowOf = (name: string): { card: string; created: number; open_since: number | null } | null =>
    index.query('SELECT card, created, open_since FROM spaces WHERE folder = ?').get(name) as { card: string; created: number; open_since: number | null } | null
  const write = (name: string, place: T, stillOpen: boolean): void => {
    const created = rowOf(name)?.created ?? (() => { try { return Math.round(statSync(join(folder, name, 'rooftop.db')).birthtimeMs) || Date.now() } catch { return Date.now() } })()
    index.query(`INSERT INTO spaces (folder, name, created, card, open_since) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (folder) DO UPDATE SET name = excluded.name, card = excluded.card, open_since = excluded.open_since`)
      .run(name, addressOf(name), created, JSON.stringify(given.card(place)), stillOpen ? Date.now() : null)
    index.transaction(() => {
      forgetMembers.run(name)
      for (const one of given.members(place)) addMember.run(name, one.account, one.name, one.admin ? 1 : 0, one.mod ? 1 : 0, one.left ? 1 : 0, one.joined)
      if (given.rooms) for (const hash of given.rooms(place, name)) indexRoom(name, hash)
    })()
  }
  /** When each open place was last asked for: a place nobody asked for in idleMs, with nobody in, closes. */
  const used = new Map<string, number>()
  const idleMs = given.idleMs ?? 10 * 60_000
  const opened = (name: string, place: T): T => { open.set(name, place); used.set(name, Date.now()); write(name, place, true); return place }
  const closed = (name: string, place: T): void => { write(name, place, false); given.shut(place); open.delete(name); used.delete(name) }
  const sweep = (now = Date.now()): number => {
    let shut = 0
    for (const [name, place] of [...open]) {
      if (main?.folder === name || now - (used.get(name) ?? 0) < idleMs || !given.idle(place)) continue
      closed(name, place)
      shut += 1
    }
    return shut
  }
  const sweeping = setInterval(() => sweep(), Math.min(60_000, Math.max(1000, idleMs / 2)))
  sweeping.unref()

  const main = given.main && NAME.test(given.main.name) && NAME.test(given.main.folder) ? given.main : null
  /** The name in the address of the place kept in a folder. */
  const addressOf = (name: string): string => (main && name === main.folder ? main.name : name)
  /** The folder of the place an address leads to, when it is shaped like one: the one everyone shares under its own name. */
  const nameAt = (host: string): string | null => {
    if (!host.endsWith(`.${domain}`)) return null
    const name = host.slice(0, -(domain.length + 1))
    if (main && name === main.name) return main.folder
    return NAME.test(name) && !reserved.has(name) ? name : null
  }
  const taken = (name: string): boolean => kept(name) || removed(name) || name === main?.name
  /** A name nobody has: the one asked for, or the next one after it. */
  const free = (wanted: string): string => {
    // Keep the `g-<16 hex>` shape reserved so new slugs never collide with retired temporary guest room URLs.
    const base = NAME.test(wanted) && !reserved.has(wanted) && !/^g-[a-f0-9]{16}$/i.test(wanted) ? wanted : 'place'
    if (base !== 'place' && !taken(base)) return base
    for (let next = 2; next < 100; next += 1) {
      const name = `${base.slice(0, 26)}-${next}`
      if (!taken(name)) return name
    }
    return `${base.slice(0, 20)}-${crypto.randomUUID().slice(0, 8)}`
  }
  const voiceRestoreFolders = new Set<string>()
  const voiceRestoreRow = index.query("SELECT value FROM meta WHERE key = 'voice_restore_folders'").get() as { value: string } | null
  if (voiceRestoreRow?.value) {
    index.query("DELETE FROM meta WHERE key = 'voice_restore_folders'").run()
    try {
      const parsed = JSON.parse(voiceRestoreRow.value) as { at?: unknown; folders?: unknown[] }
      const elapsed = typeof parsed.at === 'number' && Number.isFinite(parsed.at) ? Math.max(0, Date.now() - parsed.at) : Infinity
      if (elapsed < 60_000 && Array.isArray(parsed.folders)) {
        for (const one of parsed.folders) if (typeof one === 'string' && NAME.test(one) && kept(one) && !removed(one)) voiceRestoreFolders.add(one)
      }
    } catch { /* ignore malformed restore metadata */ }
  }
  // At start: a place the index has never seen (made before it existed), or one left open when the server stopped,
  // is read once and closed again. A place deleted leaves the index.
  for (const name of readdirSync(folder)) {
    if (!NAME.test(name)) continue
    if (!kept(name)) { index.query('DELETE FROM spaces WHERE folder = ?').run(name); forgetMembers.run(name); continue }
    if (voiceRestoreFolders.has(name)) continue
    const row = rowOf(name)
    if (row && row.open_since === null) continue
    closed(name, given.open(name, join(folder, name)))
  }
  // Eagerly reopen places that had occupied voice rooms right before a graceful restart so
  // restored seats and timers are ready before clients reconnect or LiveKit reconciles.
  for (const name of voiceRestoreFolders) {
    if (!open.has(name)) opened(name, given.open(name, join(folder, name)))
  }
  // One-time index sync after retiring legacy unlinked guests: refresh cached `card.members`
  // for closed places so directory and HQ counts match the canonical identified-member predicate.
  if (!index.query("SELECT 1 FROM meta WHERE key = 'cards_members_v2'").get()) {
    const rows = index.query('SELECT folder, card FROM spaces').all() as { folder: string; card: string }[]
    index.transaction(() => {
      for (const row of rows) {
        if (open.has(row.folder) || !kept(row.folder)) continue
        const file = join(folder, row.folder, 'rooftop.db')
        try {
          const its = new Database(file, { readonly: true })
          try {
            const countRow = its.query(
              `SELECT COUNT(*) AS n FROM members WHERE "left" = 0 AND banned = 0 AND ${IDENTIFIED_MEMBER_SQL} AND id != 'bot:mod'`,
            ).get() as { n: number } | null
            if (!countRow) continue
            const card = JSON.parse(row.card) as PlaceCard
            if (card.members !== countRow.n) {
              card.members = countRow.n
              index.query('UPDATE spaces SET card = ? WHERE folder = ?').run(JSON.stringify(card), row.folder)
            }
          } finally { its.close() }
        } catch { /* ignore unreadable place db during one-time card count refresh */ }
      }
      index.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('cards_members_v2', '1')").run()
    })()
  }

  const countOwned = (account: string): number => {
    if (!account) return 0
    let owned = 0
    const rows = index.query('SELECT folder, card FROM spaces').all() as { folder: string; card: string }[]
    for (const row of rows) {
      if (!kept(row.folder)) continue
      const live = open.get(row.folder)
      const card = live ? given.card(live) : (() => { try { return JSON.parse(row.card) as PlaceCard } catch { return null } })()
      if (card && !card.shared && card.owner === account) owned += 1
    }
    return owned
  }

  return {
    domain,
    front,
    main: main?.name ?? null,
    most,
    mostPerAccount,
    count: () => count,
    ownedCount: countOwned,
    at(host) {
      const name = nameAt(host)
      if (!name) return null
      // The place everyone shares is there from its first visit: nobody creates it.
      const shared = main?.folder === name && !removed(name)
      if (!shared && !kept(name)) return null
      let place = open.get(name)
      used.set(name, Date.now())
      if (!place) {
        if (shared && !kept(name)) { mkdirSync(join(folder, name), { recursive: true }); count += 1 }
        place = opened(name, given.open(name, join(folder, name)))
      }
      return place
    },
    create(called, from, addressOf, meta) {
      if (!called || hasForbiddenIdentityText(called) || meta?.tags?.some((tg) => hasForbiddenIdentityText(tg))) return { error: 'name' }
      if (count >= most) return { error: 'full' }
      const owner = meta?.owner?.trim() ?? ''
      if (mostPerAccount > 0 && owner && countOwned(owner) >= mostPerAccount) {
        return { error: 'limit', max: mostPerAccount }
      }
      const now = Date.now()
      const recent = (asked.get(from) ?? []).filter((at) => now - at < AN_HOUR)
      if (recent.length >= PER_HOUR) return { error: 'slow' }
      const name = free(addressName(called))
      const where = join(folder, name)
      mkdirSync(where, { recursive: true })
      const place = given.open(name, where)
      open.set(name, place)
      used.set(name, now)
      const admin = given.made(place, called, meta)
      write(name, place, true)
      asked.set(from, [...recent, now])
      count += 1
      return { address: addressOf(name), admin }
    },
    remove(name) {
      if (!kept(name)) return
      const place = open.get(name)
      if (place) given.shut(place)
      open.delete(name)
      used.delete(name)
      index.query('DELETE FROM spaces WHERE folder = ?').run(name)
      forgetMembers.run(name)
      forgetRooms.run(name)
      for (const [hash, spaceFolder] of knownRooms) if (spaceFolder === name) knownRooms.delete(hash)
      const where = join(folder, name)
      rmSync(where, { recursive: true, force: true })
      mkdirSync(where, { recursive: true })
      writeFileSync(join(where, 'gone'), '')
      count -= 1
      goneCount += 1
    },
    gone(host) {
      const name = nameAt(host)
      return !!name && removed(name)
    },
    each: () => [...open.values()],
    openByFolder: (name) => open.get(name) ?? null,
    cardOf(wanted) {
      const name = main && wanted === main.name ? main.folder : wanted
      const live = open.get(name)
      if (live) return given.card(live)
      const row = NAME.test(name) ? rowOf(name) : null
      return row && kept(name) ? JSON.parse(row.card) as PlaceCard : null
    },
    saveCard(wanted) {
      const name = main && wanted === main.name ? main.folder : wanted
      const live = open.get(name)
      if (!live) return
      const updated = index.query('UPDATE spaces SET card = ? WHERE folder = ?').run(JSON.stringify(given.card(live)), name).changes
      if (!updated) write(name, live, true)
    },
    withAccount(account) {
      const theirs = index.query('SELECT folder FROM space_members WHERE account = ?').all(account) as { folder: string }[]
      for (const { folder: name } of theirs) {
        if (open.has(name) || !kept(name)) continue
        opened(name, given.open(name, join(folder, name)))
      }
      return [...open.values()]
    },
    slugsWithAccount(account) {
      const out = new Set<string>()
      const rows = index.query('SELECT folder FROM space_members WHERE account = ? AND gone = 0').all(account) as { folder: string }[]
      for (const r of rows) if (kept(r.folder)) out.add(r.folder)
      for (const [slug] of open) out.add(slug)
      return [...out]
    },
    shareClosedSpace(a, b) {
      const rows = index.query(
        'SELECT m1.folder FROM space_members m1 JOIN space_members m2 ON m1.folder = m2.folder WHERE m1.account = ? AND m2.account = ? AND m1.gone = 0 AND m2.gone = 0',
      ).all(a, b) as { folder: string }[]
      return rows.some((r) => !open.has(r.folder) && kept(r.folder))
    },
    shareClosedPrivateSpace(a, b) {
      const rows = index.query(
        'SELECT m1.folder, s.card FROM space_members m1 JOIN space_members m2 ON m1.folder = m2.folder JOIN spaces s ON s.folder = m1.folder WHERE m1.account = ? AND m2.account = ? AND m1.gone = 0 AND m2.gone = 0',
      ).all(a, b) as { folder: string; card: string }[]
      return rows.some((r) => {
        if (open.has(r.folder) || !kept(r.folder)) return false
        try {
          const card = JSON.parse(r.card) as PlaceCard
          return !card.shared && card.access !== 'public'
        } catch {
          return false
        }
      })
    },
    closedMembers() {
      const rows = index.query('SELECT m.folder, s.name AS space, m.account, m.name, m.admin, m.mod, m.gone, m.joined FROM space_members m JOIN spaces s ON s.folder = m.folder').all() as { folder: string; space: string; account: string; name: string; admin: number; mod: number; gone: number; joined: number }[]
      return rows.filter((row) => !open.has(row.folder)).map((row) => ({ folder: row.folder, space: row.space, account: row.account, name: row.name, admin: row.admin === 1, mod: row.mod === 1, left: row.gone === 1, joined: row.joined }))
    },
    listed() {
      const rows = index.query('SELECT folder, name, created, card FROM spaces').all() as { folder: string; name: string; created: number; card: string }[]
      return rows.map((row) => {
        const live = open.get(row.folder) ?? null
        return { folder: row.folder, name: row.name, created: row.created, card: live ? given.card(live) : JSON.parse(row.card) as PlaceCard, live }
      })
    },
    deletedCount: () => goneCount,
    indexRoom,
    roomFolders() {
      ensureRoomsIndexed()
      for (const [spaceFolder, live] of open) {
        if (given.rooms) for (const hash of given.rooms(live, spaceFolder)) indexRoom(spaceFolder, hash)
      }
      return new Map(knownRooms)
    },
    sweep,
    stop() {
      clearInterval(sweeping)
      const activeVoice = given.hasVoice
        ? [...open.entries()].filter(([, place]) => given.hasVoice!(place)).map(([name]) => name)
        : []
      if (activeVoice.length > 0) {
        index.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('voice_restore_folders', ?)").run(JSON.stringify({ at: Date.now(), folders: activeVoice }))
      } else {
        index.query("DELETE FROM meta WHERE key = 'voice_restore_folders'").run()
      }
      for (const [name, place] of [...open]) closed(name, place)
      // Release cached and any future uncached statements before returning from shutdown.
      index.close(true)
    },
  }
}
