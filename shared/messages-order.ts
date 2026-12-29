import { personStatus, type Person } from './home'

/**
 * The order of the Messages list, the same in every app: friends in voice, then online (online,
 * away, busy), then offline in grey; by name inside each. An unread conversation keeps its place.
 */
export function messagesGroup(p: Pick<Person, 'online' | 'where'>): 0 | 1 | 2 {
  return p.online && p.where?.room ? 0 : p.online ? 1 : 2
}

export function messagesOrder<P extends Pick<Person, 'name' | 'online' | 'afk' | 'status' | 'where'>>(people: P[], lang?: string): P[] {
  const status = (p: P): number => ({ online: 0, away: 1, busy: 2, invisible: 3, offline: 3 })[personStatus(p)]
  return [...people].sort((a, b) =>
    messagesGroup(a) - messagesGroup(b) || status(a) - status(b) || a.name.localeCompare(b.name, lang, { sensitivity: 'base' }))
}

/**
 * default "Récents" order: unread first (newest first), then conversations by latest
 * message timestamp descending, falling back to presence order for friends without local history.
 */
export function messagesRecentOrder<P extends Pick<Person, 'id' | 'name' | 'online' | 'afk' | 'status' | 'where' | 'unread'>>(
  people: P[],
  lastAtOf: (id: string) => number,
  lang?: string,
): P[] {
  const status = (p: P): number => ({ online: 0, away: 1, busy: 2, invisible: 3, offline: 3 })[personStatus(p)]
  return [...people].sort((a, b) => {
    const aUnread = a.unread > 0 ? 1 : 0
    const bUnread = b.unread > 0 ? 1 : 0
    if (aUnread !== bUnread) return bUnread - aUnread
    const aAt = lastAtOf(a.id)
    const bAt = lastAtOf(b.id)
    if (aAt !== bAt) return bAt - aAt
    return messagesGroup(a) - messagesGroup(b) || status(a) - status(b) || a.name.localeCompare(b.name, lang, { sensitivity: 'base' })
  })
}
