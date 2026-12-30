import { DEFAULT_DM_PRIVACY, DM_REQUEST_MIN_AGE_MS, DM_REQUESTS_PER_DAY, isDmPrivacy, isFriendPrivacy, isGroupId, SUPPORT_BOT_ID, type DmPrivacy, type DmRequest, type FriendPrivacy, type HomeError, type HomeServer } from '../../shared/home'
import { DAY, pair } from './keys'
import type { Home } from './types'

/** Who may write to whom, and the requests of those who are not friends yet. */
export const openRights = (home: Home) => {
  const { db, tellAll } = home
  const { hiddenFrom } = home.given

  const dmPrivacyOf = (account: string): DmPrivacy => {
    const raw = home.people.row(account)?.dm_privacy
    return isDmPrivacy(raw) ? raw : DEFAULT_DM_PRIVACY
  }
  const friendPrivacyOf = (account: string): FriendPrivacy => {
    const raw = home.people.row(account)?.friend_privacy
    return isFriendPrivacy(raw) ? raw : 'everyone'
  }
  const dmAccepted = (a: string, b: string): boolean =>
    !!db.query("SELECT 1 FROM dm_requests WHERE ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)) AND status = 'accepted' LIMIT 1").get(a, b, b, a)
  const hasPendingRequest = (from: string, to: string): boolean =>
    !!db.query("SELECT 1 FROM dm_requests WHERE from_id = ? AND to_id = ? AND status = 'pending' LIMIT 1").get(from, to)
  const isRequestIgnored = (from: string, to: string): boolean =>
    !!db.query("SELECT 1 FROM dm_requests WHERE from_id = ? AND to_id = ? AND status = 'ignored' LIMIT 1").get(from, to)
  const mayDm = (a: string, b: string): boolean => home.friends.friends(a, b) || dmAccepted(a, b)
  const maySendDmRequest = (from: string, to: string): boolean => {
    if (!from || !to || from === to || to === SUPPORT_BOT_ID || isGroupId(to)) return false
    if (!home.people.row(to)) return false
    if (home.friends.blocked(to, from) || home.friends.blocked(from, to)) return false
    const mode = dmPrivacyOf(to)
    if (mode === 'everyone') return true
    if (mode === 'servers') return home.friends.sharesServer(from, to)
    if (mode === 'private_servers') return home.friends.sharesPrivateServer(from, to)
    return false
  }
  /** Anti-spam gate on cold DM message requests before acceptance (48 h age, 1 msg max, 5 new requests/24 h). */
  const dmRequestGate = (from: string, to: string, now = Date.now()): HomeError | null => {
    const minAgeMs = home.given.dmRequestMinAgeMs ?? DM_REQUEST_MIN_AGE_MS
    if (minAgeMs > 0) {
      const createdAt = home.given.accountCreatedAt?.(from) ?? home.people.row(from)?.created_at ?? 0
      if (createdAt > 0 && now - createdAt < minAgeMs) return 'request_too_new'
    }
    // Identical refusal for pending AND silently ignored requests so senders can neither flood nor probe ignore state.
    if (hasPendingRequest(from, to) || isRequestIgnored(from, to)) return 'request_pending'
    const sentToday = (db.query('SELECT COUNT(*) AS n FROM dm_requests WHERE from_id = ? AND at >= ?').get(from, now - DAY) as { n: number } | null)?.n ?? 0
    if (sentToday >= DM_REQUESTS_PER_DAY) return 'slow'
    return null
  }
  const dmRequestsOf = (account: string): DmRequest[] => {
    const rows = db.query("SELECT from_id, at FROM dm_requests WHERE to_id = ? AND status = 'pending' ORDER BY at DESC").all(account) as { from_id: string; at: number }[]
    const out: DmRequest[] = []
    for (const r of rows) {
      if (home.friends.blocked(account, r.from_id) || isHidden(r.from_id, account) || home.friends.friends(account, r.from_id)) continue
      const sender = home.people.row(r.from_id)
      if (!sender) continue
      const [one, two] = pair(account, r.from_id)
      const last = db.query('SELECT text, files, at FROM notes WHERE one = ? AND other = ? AND author = ? ORDER BY id DESC LIMIT 1').get(one, two, r.from_id) as { text: string; files: string | null; at: number } | null
      const preview = last ? (last.text || (last.files ? '📎' : '')).slice(0, 120) : ''
      out.push({
        from: r.from_id,
        name: sender.name,
        ...(sender.avatar ? { avatar: sender.avatar } : {}),
        preview,
        at: last?.at ?? r.at,
        unread: home.notes.unread(account, r.from_id),
      })
    }
    return out
  }
  const historyLimit = (me: string, peer: string): number => {
    if (peer === SUPPORT_BOT_ID || isGroupId(peer) || home.friends.blocked(me, peer) || home.friends.blocked(peer, me) || isHidden(peer, me)) return 0
    const row = db.query('SELECT last_id FROM dm_history WHERE one = ? AND other = ?').get(...pair(me, peer)) as { last_id: number } | null
    return row?.last_id ?? 0
  }
  const historyOf = (me: string): DmRequest[] => {
    const rows = db.query('SELECT CASE WHEN one = ?1 THEN other ELSE one END AS peer FROM dm_history WHERE one = ?1 OR other = ?1 ORDER BY last_id DESC').all(me) as { peer: string }[]
    const out: DmRequest[] = []
    for (const { peer } of rows) {
      if (!historyLimit(me, peer) || hasPendingRequest(peer, me) || mayDm(me, peer)) continue
      const person = home.people.row(peer)
      if (person) out.push({ from: peer, name: person.name, ...(person.avatar ? { avatar: person.avatar } : {}), mode: 'history', unread: 0, preview: '', at: 0 })
    }
    return out
  }
  const tellDmRequests = (account: string): void => {
    tellAll(account, { t: 'dm_requests', requests: dmRequestsOf(account), dmHistory: historyOf(account) })
  }
  /** Whether I may read a conversation. */
  const mayRead = (me: string, other: string): boolean =>
    isGroupId(other)
      ? home.groups.inGroup(other, me)
      : other === SUPPORT_BOT_ID
        ? me !== SUPPORT_BOT_ID
        : mayDm(me, other) || hasPendingRequest(other, me) || hasPendingRequest(me, other)
  const isHidden = (author: string, viewer: string): boolean => author !== viewer && !!hiddenFrom?.(author, viewer)
  /** Who else a conversation reaches; null when I may not write in it. */
  const othersIn = (me: string, other: string): string[] | null =>
    isGroupId(other)
      ? (home.groups.inGroup(other, me) ? home.groups.membersOf(other).filter((one) => one !== me && !isHidden(me, one)) : null)
      : other === SUPPORT_BOT_ID
        ? (me !== SUPPORT_BOT_ID ? [SUPPORT_BOT_ID] : null)
        : mayDm(me, other) && !home.friends.blocked(other, me)
          ? (isHidden(me, other) ? [] : [other])
          : null
  /** Everyone of a conversation told, each by the id they know it by: the group's, or the other one's account. */
  const tellIn = (me: string, other: string, message: (known: string, viewer: string) => HomeServer): void => {
    if (isGroupId(other)) {
      for (const one of home.groups.membersOf(other)) if (one === me || !isHidden(me, one)) tellAll(one, message(other, one))
    } else {
      tellAll(me, message(other, me))
      if (!isHidden(me, other)) tellAll(other, message(me, other))
    }
  }

  return {
    dmPrivacyOf, friendPrivacyOf, hasPendingRequest, isRequestIgnored, mayDm, maySendDmRequest, dmRequestGate, dmRequestsOf, historyLimit, historyOf, tellDmRequests, mayRead, isHidden,
    othersIn, tellIn,
  }
}
