import { bannerColor } from '../../shared/banners'
import { cleanMood, cleanMoodEmoji, DEFAULT_DM_PRIVACY, SUPPORT_BOT_ID, type Person } from '../../shared/home'
import { DEFAULT_PROFILE_ID } from '../../shared/profiles'
import { key, pair, standIn } from './keys'
import type { Home } from './types'

/** In the table of people: a person, never one of our own bots or a name made for a machine. */
export const SOMEONE = `account NOT LIKE 'pseudo:%' AND account NOT IN ('bot:mod', '${SUPPORT_BOT_ID}')`

/** Who someone is: their name, their mood, what each viewer sees of them, and the day they were here. */
export const openPeople = (home: Home) => {
  const { db, standing, tellAll } = home
  const { places, onHandle } = home.given

  const utcDay = (ms = Date.now()): string => new Date(ms).toISOString().slice(0, 10)
  const touch = (account: string, at = Date.now()): void => {
    if (home.given.internal?.(account)) return
    db.query('INSERT OR IGNORE INTO activity_days (account, day) VALUES (?, ?)').run(account, utcDay(at))
  }
  interface Row { profile_banner: string | null; account: string; name: string; avatar: string | null; mood: string | null; mood_emoji: string | null; mood_until: number | null; status: string | null; color: string | null; bio: string | null; display_name: string | null; handle_exp: number | null; active_profile: string | null; onboarded_at: number; dm_privacy: string | null; friend_privacy: string | null; created_at: number }
  const ROW_COLS = 'account, profile_banner, name, avatar, mood, mood_emoji, mood_until, status, color, bio, display_name, handle_exp, active_profile, onboarded_at, dm_privacy, friend_privacy, created_at'
  /** The rows read ahead while `together` runs; null the rest of the time. */
  let ahead: Map<string, Row> | null = null
  let asked: ReadonlySet<string> = new Set()
  const row = (account: string): Row | null =>
    ahead && asked.has(account) ? ahead.get(account) ?? null : db.query(`SELECT ${ROW_COLS} FROM people WHERE account = ?`).get(account) as Row | null
  /**
   * Many people looked at in one go (a whole list of members): their rows are read in one query, then `look` finds them
   * here. Nothing outlives the call, and `look` only reads: it writes nobody, and waits for nothing.
   */
  const together = <T>(accounts: readonly string[], look: () => T): T => {
    if (ahead) return look()
    const rows = db.query(`SELECT ${ROW_COLS} FROM people WHERE account IN (SELECT value FROM json_each(?))`).all(JSON.stringify(accounts)) as Row[]
    asked = new Set(accounts)
    ahead = new Map(rows.map((one) => [one.account, one]))
    try { return look() } finally { ahead = null; asked = new Set() }
  }
  const byName = (name: string): Row | null => db.query(`SELECT ${ROW_COLS} FROM people WHERE name_key = ? ORDER BY seen DESC`).get(key(name)) as Row | null
  const activeMoodOf = (r: Pick<Row, 'mood' | 'mood_emoji' | 'mood_until'> | null, now = Date.now()): { mood: string; moodEmoji?: string; moodUntil?: number } => {
    if (!r) return { mood: '' }
    if (typeof r.mood_until === 'number' && r.mood_until > 0 && r.mood_until <= now) return { mood: '' }
    const mood = r.mood ?? ''
    const moodEmoji = r.mood_emoji ?? ''
    if (!mood && !moodEmoji) return { mood: '' }
    return {
      mood,
      ...(moodEmoji ? { moodEmoji } : {}),
      ...(typeof r.mood_until === 'number' && r.mood_until > now ? { moodUntil: r.mood_until } : {}),
    }
  }
  /**
   * A mood put on or taken off, by whoever says it and from wherever: kept in one place, so nothing saved later brings an
   * older one back. What is not said stays as it shows now, and what ended shows nothing. Says whether anything changed.
   */
  const wearMood = (account: string, said: { mood?: string; moodEmoji?: string | null; moodUntil?: number | null }): boolean => {
    if (said.mood === undefined && said.moodEmoji === undefined && said.moodUntil === undefined) return false
    const now = Date.now()
    const worn = activeMoodOf(row(account), now)
    const mood = said.mood !== undefined ? cleanMood(said.mood) : worn.mood
    const emoji = said.moodEmoji !== undefined
      ? (said.moodEmoji === null ? '' : cleanMoodEmoji(said.moodEmoji))
      : (said.mood !== undefined && !mood ? '' : worn.moodEmoji ?? '')
    let until = worn.moodUntil ?? null
    if (said.moodUntil !== undefined) until = typeof said.moodUntil === 'number' && Number.isSafeInteger(said.moodUntil) && said.moodUntil > now ? said.moodUntil : null
    if (!mood && !emoji) until = null
    if (mood === worn.mood && emoji === (worn.moodEmoji ?? '') && until === (worn.moodUntil ?? null)) return false
    db.query('UPDATE people SET mood = ?, mood_emoji = ?, mood_until = ? WHERE account = ?').run(mood || null, emoji || null, until, account)
    return true
  }
  /** Someone, as one person sees them: a room only on a server both belong to. Invisible users appear offline to friends. */
  const seenBy = (account: string, viewer: string, showState: boolean, includePreview = true): Person | null => {
    if (account === SUPPORT_BOT_ID) return home.support.supportPerson(viewer)
    if (account === 'bot:mod') return null
    const found = row(account)
    if (!found) return null
    const rawStatus = home.presence.isPresent(account) ? home.presence.effectiveStatus(account) : undefined
    const invisible = rawStatus === 'invisible' && account !== viewer
    const online = showState && home.presence.isPresent(account) && !invisible
    const status = online ? rawStatus : undefined
    const stands = online ? standing.get(account) : undefined
    const said = stands?.base && places.belongs(stands.base, viewer) && places.belongs(stands.base, account) ? places.describe(stands.base, stands.room, viewer) : null
    const activeMood = online ? activeMoodOf(found) : { mood: '' }
    const rooftopTeam = Boolean(home.given.isStaff?.(account))
    const early26 = Boolean(home.given.hasEarly26?.(account))
    const o4b = Boolean(home.given.hasO4bBadge?.(account))
    const werewolf = Boolean(home.given.hasWerewolfBadge?.(account))
    return {
      id: account,
      name: found.name,
      ...(found.avatar ? { avatar: found.avatar } : {}),
      ...(found.profile_banner ? { profileBanner: found.profile_banner } : {}),
      online,
      ...(rooftopTeam ? { rooftopTeam: true as const } : {}),
      ...(early26 ? { early26: true as const } : {}),
      ...(o4b ? { o4b: true as const } : {}),
      ...(werewolf ? { werewolf: true as const } : {}),
      ...(status ? { status } : {}),
      ...(status === 'away' ? { afk: true } : {}),
      ...(activeMood.mood ? { mood: activeMood.mood } : {}),
      ...(activeMood.moodEmoji ? { moodEmoji: activeMood.moodEmoji } : {}),
      ...(activeMood.moodUntil ? { moodUntil: activeMood.moodUntil } : {}),
      ...(found.display_name && found.display_name !== found.name ? { displayName: found.display_name } : {}),
      ...(found.color ? { color: bannerColor(found.color) } : {}),
      ...(said && stands?.base ? { where: { base: stands.base, ...said } } : {}),
      unread: home.notes.unread(viewer, account),
      ...(() => {
        if (!includePreview) {
          const at = home.notes.lastAt(viewer, account)
          return at > 0 ? { lastAt: at } : {}
        }
        const { lastAt, lastPreview } = home.notes.lastSummary(viewer, account)
        return { ...(lastAt > 0 ? { lastAt } : {}), ...(lastPreview ? { lastPreview } : {}) }
      })(),
    }
  }
  /** Someone comes for the first time: what was asked of their pseudo is now asked of them. */
  function adopt(account: string, name: string): void {
    const stand = standIn(name)
    // Whoever blocked their handle blocked them.
    const blockers = db.query('SELECT who FROM blocks WHERE whom = ? AND who <> ?').all(stand, account) as { who: string }[]
    for (const { who } of blockers) db.query('INSERT OR IGNORE INTO blocks (who, whom) VALUES (?, ?)').run(who, account)
    db.query('DELETE FROM blocks WHERE whom = ?').run(stand)
    for (const found of home.friends.linksOf(stand)) {
      const asker = home.friends.otherOf(found, stand)
      db.query('DELETE FROM links WHERE one = ? AND other = ?').run(found.one, found.other)
      tellAll(asker, { t: 'gone', id: stand })
      if (asker === account || home.friends.link(asker, account)) continue
      const [one, other] = pair(asker, account)
      db.query('INSERT INTO links (one, other, asked_by, at) VALUES (?, ?, ?, ?)').run(one, other, asker, found.at)
      const seen = seenBy(account, asker, false)
      if (seen) tellAll(asker, { t: 'person', as: 'asked', person: seen })
      // Already here under another name: they hear of it now, as of any request.
      const asks = home.friends.blocked(account, asker) || home.rights.isHidden(asker, account) ? null : seenBy(asker, account, false)
      if (asks) tellAll(account, { t: 'person', as: 'ask', person: asks })
    }
    db.query('DELETE FROM people WHERE account = ?').run(stand)
    for (const { who } of blockers) tellAll(who, { t: 'blocked', blocked: home.friends.blockedOf(who) })
  }
  /** What a phone shows of a conversation: the friend's name, or the group's with who wrote. */
  const shownName = (account: string): string => { const r = row(account); return r?.display_name || r?.name || '' }
  function applyAccountHandle(
    account: string,
    name: string,
    now: number,
    propagateNow: boolean,
    opts: { updateSeen?: boolean; passExp?: number; strictNewer?: boolean; isAgent?: boolean } = {},
  ): { renamed: boolean; prevName: string } {
    const { updateSeen = true, passExp, strictNewer = false, isAgent = false } = opts
    const prevRow = row(account)
    if (isAgent) {
      // Agent tokens carry a frozen handle snapshot and must never overwrite or revert a human account's handle.
      if (!prevRow) {
        db.query('INSERT OR IGNORE INTO people (account, name, name_key, seen, dm_privacy, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(account, name, key(name), now, DEFAULT_DM_PRIVACY, now)
      }
      return { renamed: false, prevName: prevRow?.name ?? '' }
    }
    const prevExp = prevRow?.handle_exp ?? 0
    const nextExp = typeof passExp === 'number' && Number.isFinite(passExp) ? passExp : 0
    if (prevRow && ((strictNewer && (prevExp <= 0 || nextExp <= prevExp)) || (!strictNewer && prevExp > 0 && nextExp > 0 && nextExp < prevExp))) {
      if (updateSeen) db.query('UPDATE people SET seen = ? WHERE account = ?').run(now, account)
      return { renamed: false, prevName: prevRow.name }
    }
    if (updateSeen) {
      db.query(
        'INSERT INTO people (account, name, name_key, seen, handle_exp, dm_privacy, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (account) DO UPDATE SET name = excluded.name, name_key = excluded.name_key, seen = excluded.seen, handle_exp = MAX(COALESCE(handle_exp, 0), excluded.handle_exp)',
      ).run(account, name, key(name), now, nextExp, DEFAULT_DM_PRIVACY, now)
    } else {
      db.query(
        'INSERT INTO people (account, name, name_key, seen, handle_exp, dm_privacy, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (account) DO UPDATE SET name = excluded.name, name_key = excluded.name_key, handle_exp = MAX(COALESCE(handle_exp, 0), excluded.handle_exp)',
      ).run(account, name, key(name), now, nextExp, DEFAULT_DM_PRIVACY, now)
    }
    const prevName = prevRow?.name ?? ''
    const renamed = Boolean(prevRow && prevName !== name)
    if (renamed) {
      db.query("UPDATE profiles SET name = ?, updated = ? WHERE account = ? AND id = ? AND (name = '' OR name = ?)").run(name, now, account, DEFAULT_PROFILE_ID, prevName)
      home.profiles.syncActiveToPeople(account)
      if (propagateNow) {
        adopt(account, name)
        home.presence.spread(account)
        home.presence.tellSelf(account)
        home.profiles.tellProfiles(account)
        for (const gid of home.groups.groupsOf(account)) home.groups.groupChanged(gid)
        onHandle?.(account, name, prevName, nextExp || undefined)
      }
    }
    return { renamed, prevName }
  }

  return { utcDay, touch, row, together, byName, activeMoodOf, wearMood, seenBy, shownName, applyAccountHandle, adopt }
}

/** And what the rest of the server asks of it. */
export const peopleOf = (home: Home) => {
  const { db, sockets, tellAll } = home
  const { onMood, inventoryOf } = home.given

  return {
    /** Many accounts looked at in one go: see `together` in `openPeople`. */
    peopleTogether: home.people.together,
    profileBannerOf(account: string): string | null | undefined {
      return home.people.row(account)?.profile_banner
    },
    /** Canonical avatar hash for an account known to home; undefined when the account has never opened home yet. */
    avatarOf(account: string): string | null | undefined {
      const found = home.people.row(account)
      return found ? found.avatar : undefined
    },
    /** Explicit custom profile display name for an account known to home; null/undefined when following @handle. */
    displayNameOf(account: string): string | null | undefined {
      const found = home.people.row(account)
      if (!found) return undefined
      return found.display_name || null
    },
    /** Personal status phrase for an account known to home; undefined when the account has never opened home yet. */
    moodOf(account: string): string | null | undefined {
      const found = home.people.row(account)
      if (!found) return undefined
      return home.people.activeMoodOf(found).mood || null
    },
    /** Update an account's personal status phrase (e.g. by a hub admin) and propagate live to friends and places. */
    setAccountMood(account: string, rawMood: string): boolean {
      if (!home.people.row(account)) return false
      if (home.people.wearMood(account, { mood: rawMood })) {
        home.presence.tellSelf(account)
        home.presence.spread(account)
        home.profiles.tellProfiles(account)
        onMood?.(account, cleanMood(rawMood))
      }
      return true
    },
    /** True when the account has signed in and has not been deleted/forgotten. */
    hasKnownAccount(account: string): boolean {
      return !!db.query('SELECT 1 FROM people WHERE account = ? LIMIT 1').get(account)
    },
    /** The accounts that go by a pseudo, read by it: stand-ins and system bots are no one. */
    peopleNamed: (name: string): string[] =>
      (db.query("SELECT account FROM people WHERE name_key = ? AND account NOT LIKE 'pseudo:%' AND account NOT IN ('bot:mod', ?)").all(key(name), SUPPORT_BOT_ID) as { account: string }[]).map((r) => r.account),
    personName: (account: string): string | null =>
      (db.query('SELECT name FROM people WHERE account = ? LIMIT 1').get(account) as { name: string } | null)?.name ?? null,
    listPeople: (): { account: string; name: string; avatar: string | null; seen: number }[] =>
      db.query(`SELECT account, name, avatar, seen FROM people WHERE ${SOMEONE} ORDER BY seen DESC`).all() as { account: string; name: string; avatar: string | null; seen: number }[],
    /** Push live platform staff status (`users.view`) to all connected sockets of an account and refresh verified team badges for peers. */
    syncStaff(account: string, staff: boolean): void {
      tellAll(account, { t: 'staff', staff })
      home.presence.spread(account)
      for (const found of home.friends.linksOf(account)) {
        if (!found.asked_by) continue
        const peer = home.friends.otherOf(found, account)
        if (!sockets.has(peer)) continue
        if (found.asked_by === account && (home.friends.blocked(peer, account) || home.rights.isHidden(account, peer))) continue
        const seen = home.people.seenBy(account, peer, false)
        if (seen) tellAll(peer, { t: 'person', as: found.asked_by === account ? 'ask' : 'asked', person: seen })
      }
      for (const gid of home.groups.groupsOf(account)) home.groups.groupChanged(gid)
    },
    /** Push fresh lootbox + owned-badges inventory to all live sockets of `account`. */
    syncInventory(account: string): void {
      if (!inventoryOf || !sockets.has(account)) return
      tellAll(account, { t: 'inventory', inventory: inventoryOf(account) })
    },
  }
}
