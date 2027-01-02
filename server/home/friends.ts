import type { ServerWebSocket } from 'bun'
import { DEFAULT_DM_PRIVACY, isGroupId, pseudoIn, SUPPORT_BOT_ID, type HomeError, type MutualFriend, type MutualServer, type Person } from '../../shared/home'
import { cleanName } from '../../shared/protocol'
import { spaceBase } from '../../shared/spaces'
import { wordsFor } from '../services/push'
import { DAY, isSupportName, key, pair, standIn } from './keys'
import type { Home, HomeSession, Link } from './types'

const ASKS_A_DAY = 40

/** Friends: asking, saying yes, leaving, blocking, and who two people both know. */
export const openFriends = (home: Home) => {
  const { db, tell, tellAll } = home
  const { places, accountNamed, onFriends, onTelemetry } = home.given

  const link = (one: string, other: string): Link | null => db.query('SELECT * FROM links WHERE one = ? AND other = ?').get(...pair(one, other)) as Link | null
  const linksOf = (account: string): Link[] => db.query('SELECT * FROM links WHERE one = ?1 OR other = ?1').all(account) as Link[]
  const blocked = (who: string, whom: string): boolean => !!db.query('SELECT 1 FROM blocks WHERE who = ? AND whom = ?').get(who, whom)
  const friends = (one: string, other: string): boolean => { const found = link(one, other); return !!found && !found.asked_by }
  const otherOf = (found: Link, account: string): string => (found.one === account ? found.other : found.one)
  const sharesServer = (a: string, b: string): boolean => {
    if (!a || !b || a === b) return false
    if (places.sharesServer?.(a, b)) return true
    return !!db.query('SELECT 1 FROM spaces s1 JOIN spaces s2 ON s1.slug = s2.slug WHERE s1.account = ? AND s2.account = ? LIMIT 1').get(a, b)
  }
  const sharesPrivateServer = (a: string, b: string): boolean => {
    if (!a || !b || a === b) return false
    return Boolean(places.sharesPrivateServer?.(a, b))
  }
  /** Accounts blocked by `me`, with basic display info so clients can render a Blocked list with 1-click Unblock. */
  const blockedOf = (me: string): Person[] => {
    const rows = db.query('SELECT whom FROM blocks WHERE who = ? ORDER BY rowid DESC').all(me) as { whom: string }[]
    const out: Person[] = []
    for (const r of rows) {
      const person = home.people.seenBy(r.whom, me, false)
      if (person) out.push({ ...person, online: false, unread: 0 })
    }
    return out
  }
  /** One's friend list: accepted friendships, accepted message-request DM peers, plus Support Rooftop ONLY if they have exchanged at least one note. */
  const friendsOf = (me: string): Person[] => {
    const list = linksOf(me).filter((found) => !found.asked_by).flatMap((found) => {
      const person = home.people.seenBy(otherOf(found, me), me, true)
      return person ? [person] : []
    })
    const seenIds = new Set(list.map((p) => p.id))
    const acceptedPeers = db.query("SELECT CASE WHEN from_id = ?1 THEN to_id ELSE from_id END AS peer FROM dm_requests WHERE (from_id = ?1 OR to_id = ?1) AND status = 'accepted'").all(me) as { peer: string }[]
    for (const { peer } of acceptedPeers) {
      if (seenIds.has(peer) || blocked(me, peer) || blocked(peer, me)) continue
      const person = home.people.seenBy(peer, me, false)
      if (person) {
        seenIds.add(peer)
        list.push(person)
      }
    }
    if (home.support.hasSupportNotes(me) && !seenIds.has(SUPPORT_BOT_ID)) {
      list.push(home.support.supportPerson(me))
    }
    return list
  }
  const asksToday = new Map<string, number[]>()
  /** One more request or look at the account service today, if today has room for it. */
  function spend(me: string): boolean {
    const now = Date.now()
    const recent = (asksToday.get(me) ?? []).filter((at) => now - at < DAY)
    if (recent.length >= ASKS_A_DAY) return false
    asksToday.set(me, [...recent, now])
    return true
  }
  /** A real account that has not opened the app yet: known by its handle until it does. */
  function expect(name: string): ReturnType<typeof home.people.byName> {
    db.query('INSERT OR IGNORE INTO people (account, name, name_key, seen, dm_privacy) VALUES (?, ?, ?, 0, ?)').run(standIn(name), name, key(name), DEFAULT_DM_PRIVACY)
    return home.people.byName(name)
  }
  /** Nobody asks or blocks them any more: an account that never came is no longer kept here. */
  function forget(account: string): void {
    if (!account.startsWith('pseudo:') || linksOf(account).length || db.query('SELECT 1 FROM blocks WHERE whom = ?').get(account)) return
    db.query('DELETE FROM people WHERE account = ?').run(account)
  }
  async function add(ws: ServerWebSocket<HomeSession>, me: string, typed: string): Promise<void> {
    const fail = (code: HomeError): void => tell(ws, { t: 'error', code })
    const name = cleanName(pseudoIn(typed))
    if (!name || isSupportName(name)) return fail('nobody')
    let target = home.people.byName(name)
    const looked = !target
    if (!target) {
      // Not seen here yet is not nobody: the account service knows every pseudo, and the person hears of this at their next opening.
      if (!spend(me)) return fail('slow')
      let real: string | null
      try { real = await accountNamed(name) } catch { return fail('unsure') }
      if (!real || isSupportName(real)) return fail('nobody')
      target = home.people.byName(real)
      if (!target) {
        target = expect(real)
      }
      if (!target) return fail('unsure')
    }
    if (target.account === SUPPORT_BOT_ID) return fail('nobody')
    if (target.account === me) return fail('self')
    const now = Date.now()
    const found = link(me, target.account)
    if (found && !found.asked_by) return
    // They asked first: this is the yes.
    if (found?.asked_by === target.account) return accept(me, target.account)
    if (found) return
    const fPriv = home.rights.friendPrivacyOf(target.account)
    if (fPriv === 'nobody' || (fPriv === 'servers' && !sharesServer(me, target.account))) {
      return fail('forbidden')
    }
    if (!looked && !spend(me)) return fail('slow')
    const [one, other] = pair(me, target.account)
    db.query('INSERT INTO links (one, other, asked_by, at) VALUES (?, ?, ?, ?)').run(one, other, me, now)
    const mine = home.people.seenBy(target.account, me, false)
    if (mine) tellAll(me, { t: 'person', as: 'asked', person: mine })
    // Someone who blocked you, is isolated from you, or if you are shadowbanned: they see nothing; to you it looks pending.
    const theirs = blocked(target.account, me) || home.rights.isHidden(me, target.account) ? null : home.people.seenBy(me, target.account, false)
    if (theirs) {
      tellAll(target.account, { t: 'person', as: 'ask', person: theirs })
      home.push.reach(target.account, `ask:${me}`, theirs.name, (device) => wordsFor(device.lang).asks)
    }
  }
  function accept(me: string, other: string): void {
    const found = link(me, other)
    if (found?.asked_by !== other) return
    db.query('UPDATE links SET asked_by = NULL, at = ? WHERE one = ? AND other = ?').run(Date.now(), found.one, found.other)
    const restored = db.query('DELETE FROM dm_history WHERE one = ? AND other = ?').run(found.one, found.other).changes
    const cleanedReqs = db.query('DELETE FROM dm_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)').run(me, other, other, me).changes
    if (restored || cleanedReqs) {
      home.rights.tellDmRequests(me)
      home.rights.tellDmRequests(other)
    }
    const forMe = home.people.seenBy(other, me, true)
    const forThem = home.people.seenBy(me, other, true)
    if (forMe) tellAll(me, { t: 'person', as: 'friend', person: forMe })
    if (forThem) {
      tellAll(other, { t: 'person', as: 'friend', person: forThem })
      home.push.reach(other, `friend:${me}`, forThem.name, (device) => wordsFor(device.lang).accepted)
    }
    const count = (query: string): number => (db.query(query).get() as { n: number }).n
    onFriends?.(count('SELECT COUNT(*) AS n FROM links WHERE asked_by IS NULL'), count('SELECT COUNT(*) AS n FROM notes'))
  }
  function remove(me: string, other: string, keepHistory = true): void {
    const found = link(me, other)
    if (!found) return
    db.query('DELETE FROM links WHERE one = ? AND other = ?').run(found.one, found.other)
    tellAll(me, { t: 'gone', id: other })
    tellAll(other, { t: 'gone', id: me })
    if (keepHistory && !found.asked_by && !blocked(me, other) && !blocked(other, me)) {
      const archived = db.query('INSERT OR REPLACE INTO dm_history (one, other, last_id) SELECT one, other, id FROM notes WHERE one = ? AND other = ? ORDER BY id DESC LIMIT 1').run(found.one, found.other).changes
      if (archived) {
        home.rights.tellDmRequests(me)
        home.rights.tellDmRequests(other)
      }
    }
    forget(other)
  }
  /** Compute mutual friends and mutual servers between `me` and `person` (account ID or `name:<handle>` for shared-server members). */
  function sendMutuals(ws: ServerWebSocket<HomeSession>, me: string, person: string): void {
    const raw = person.trim()
    let target = raw
    if (raw.startsWith('name:')) {
      const lookup = raw.slice(5).trim()
      const found = lookup ? home.people.byName(lookup) : null
      if (!found || found.account === me || (!sharesServer(me, found.account) && !link(me, found.account))) {
        return tell(ws, { t: 'mutuals', person: raw, friends: [], servers: [] })
      }
      target = found.account
    }
    if (!target || target === me || target === SUPPORT_BOT_ID || isGroupId(target) || blocked(target, me) || blocked(me, target) || home.rights.isHidden(target, me)) {
      return tell(ws, { t: 'mutuals', person: raw, friends: [], servers: [] })
    }
    const myFriends = new Set<string>()
    for (const l of linksOf(me)) {
      if (l.asked_by) continue
      const o = otherOf(l, me)
      if (o !== target) myFriends.add(o)
    }
    const mutualFriends: MutualFriend[] = []
    for (const l of linksOf(target)) {
      if (l.asked_by) continue
      const o = otherOf(l, target)
      if (!myFriends.has(o) || blocked(me, o) || blocked(o, me) || home.rights.isHidden(o, me)) continue
      const r = home.people.row(o)
      if (!r) continue
      mutualFriends.push({ id: o, name: r.name, ...(r.avatar ? { avatar: r.avatar } : {}) })
    }
    mutualFriends.sort((a, b) => a.name.localeCompare(b.name))

    const sharedSlugs = db
      .query('SELECT s1.slug FROM spaces s1 INNER JOIN spaces s2 ON s1.slug = s2.slug WHERE s1.account = ? AND s2.account = ?')
      .all(me, target) as { slug: string }[]
    const mutualServers: MutualServer[] = []
    for (const { slug } of sharedSlugs) {
      const card = places.card?.(slug)
      if (!card) continue
      mutualServers.push({
        address: spaceBase(home.spaces.frontOrigin, slug) || slug,
        name: card.name,
        ...(card.icon ? { icon: card.icon } : {}),
      })
    }
    mutualServers.sort((a, b) => a.name.localeCompare(b.name))
    // A regional place has no copy of Home's profile database. A verified handle
    // has passed the shared-space/link and blocking checks above.
    const profileBanner = raw.startsWith('name:') ? home.people.row(target)?.profile_banner : undefined
    tell(ws, { t: 'mutuals', person: raw, friends: mutualFriends, servers: mutualServers, ...(profileBanner ? { profileBanner } : {}) })
  }

  /**
   * Whom a block is about: an account id, or `name:<handle>` for someone met on a server, friend or not. The handle is
   * the one the server verified, so it leads to one account. Null: nobody has it, or too many were looked up today.
   */
  async function blockTarget(ws: ServerWebSocket<HomeSession>, me: string, id: string, on: boolean, nonce?: string): Promise<string | null> {
    const fail = (code: HomeError): null => { tell(ws, { t: 'error', code, ...(nonce ? { nonce } : {}) }); return null }
    if (!id.startsWith('name:')) return !on || home.people.row(id) ? id : fail('nobody')
    const name = cleanName(pseudoIn(id.slice(5)))
    if (!name || isSupportName(name)) return fail('nobody')
    const known = home.people.byName(name)
    // Someone met on a server is always blocked at once; a handle from nowhere costs a look, as a friend request does.
    if (known) return !on || sharesServer(me, known.account) || link(me, known.account) || blocked(me, known.account) || spend(me) ? known.account : fail('slow')
    if (!on) return fail('nobody')
    if (!spend(me)) return fail('slow')
    let real: string | null
    try { real = await accountNamed(name) } catch { return fail('unsure') }
    if (!real || isSupportName(real)) return fail('nobody')
    return (home.people.byName(real) ?? expect(real))?.account ?? fail('unsure')
  }
  /** Blocked or not any more, by someone's id or verified handle. Said twice, it changes nothing. */
  async function setBlock(ws: ServerWebSocket<HomeSession>, me: string, id: string, on: boolean, nonce?: string): Promise<void> {
    if (!id || id === me) return
    const other = await blockTarget(ws, me, id, on, nonce)
    if (!other || other === me || other === SUPPORT_BOT_ID) return
    // Gone while the handle was looked up.
    if (ws.data.account !== me) return
    if (on) {
      if (!blocked(me, other)) onTelemetry?.('safety_guard', 'person_blocked')
      return block(me, other)
    }
    if (db.query('DELETE FROM blocks WHERE who = ? AND whom = ?').run(me, other).changes) onTelemetry?.('safety_guard', 'person_unblocked')
    forget(other)
    tellAll(me, { t: 'blocked', blocked: blockedOf(me) })
  }

  /** Blocked: no friendship, no request either way, and every device of theirs knows it. */
  function block(me: string, other: string): void {
    db.query('INSERT OR IGNORE INTO blocks (who, whom) VALUES (?, ?)').run(me, other)
    const archived = db.query('DELETE FROM dm_history WHERE one = ? AND other = ?').run(...pair(me, other)).changes
    const dropped = db.query('DELETE FROM dm_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)').run(me, other, other, me).changes
    remove(me, other)
    if (dropped || archived) {
      tellAll(me, { t: 'gone', id: other })
      tellAll(other, { t: 'gone', id: me })
      home.rights.tellDmRequests(me)
      home.rights.tellDmRequests(other)
    }
    tellAll(me, { t: 'blocked', blocked: blockedOf(me) })
  }

  return { link, linksOf, blocked, friends, otherOf, sharesServer, sharesPrivateServer, blockedOf, friendsOf, add, accept, remove, block, setBlock, sendMutuals }
}

/** And what the rest of the server asks of it. */
export const friendshipsOf = (home: Home) => {
  return {
    isBlockedEither: (a: string, b: string): boolean => home.friends.blocked(a, b) || home.friends.blocked(b, a),
  }
}
