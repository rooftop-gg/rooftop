import { readdirSync } from 'node:fs'
import type { Host } from './types'

/** How the machine holds and who is here now, for whoever measures. */
export const openNumbers = (host: Host) => {
  const { root, hosted, home } = host
  /**
   * How the machine holds, for whoever measures before opening to everyone: spaces open and kept, files open,
   * memory, how late the program runs (the worst of the last minute), and who is here and in voice.
   */
  let lagMs = 0
  let lagAt = performance.now()
  const lagging = setInterval(() => {
    const now = performance.now()
    lagMs = Math.max(lagMs * 0.9, now - lagAt - 500)
    lagAt = now
  }, 500)
  lagging.unref()
  function liveNumbers() {
    let online = 0
    let voice = 0
    for (const live of host.spaces.openPlaces()) { const here = live.people(); online += here.online; voice += here.voice }
    let files: number | null = null
    try { files = readdirSync('/proc/self/fd').length } catch { /* not Linux */ }
    const memory = process.memoryUsage()
    return { spacesOpen: hosted?.each().length ?? 0, spacesKept: hosted?.count() ?? 0, files, rssMb: Math.round(memory.rss / 1048576), heapMb: Math.round(memory.heapUsed / 1048576), lagMs: Math.round(lagMs), online, voice }
  }
  function liveSnapshot() {
    type Status = 'online' | 'away' | 'busy' | 'invisible'
    interface SnapPlaceUser { id: string; name: string; guest: boolean; status: Status; voice?: string; screen?: boolean; cam?: boolean; kind?: string; os?: string; version?: string }
    interface SnapUser { id: string; name: string; guest: boolean; status: Status; kind?: string; os?: string; version?: string; voice?: { place: string; placeName: string; channel: string; screen?: boolean; cam?: boolean }; places: { slug: string; name: string }[] }
    interface SnapPlace { slug: string; name: string; access: 'public' | 'private'; open: boolean; online: number; voice: number; rooms: number; users: SnapPlaceUser[] }
    const homeOnline = new Map((home?.livePresence() ?? []).map((u) => [u.account, u]))
    const usersMap = new Map<string, SnapUser>()
    for (const hu of homeOnline.values()) {
      usersMap.set(hu.account, {
        id: hu.account,
        name: hu.name,
        guest: false,
        status: hu.status,
        ...(hu.kind ? { kind: hu.kind } : {}),
        ...(hu.os ? { os: hu.os } : {}),
        ...(hu.version ? { version: hu.version } : {}),
        places: [],
      })
    }
    const places: SnapPlace[] = []
    for (const live of host.spaces.openPlaces()) {
      if (live === root && !host.spaces.rootShown()) continue
      const info = live.info()
      const members = live.presence()
      if (members.length === 0 && !info.open) continue
      const placeName = info.name || live.slug
      const placeUsers: SnapPlaceUser[] = []
      for (const m of members) {
        const key = m.account ?? `guest:${live.slug}:${m.id}`
        const hu = m.account ? homeOnline.get(m.account) : undefined
        const status: Status = hu?.status ?? 'online'
        const displayName = hu?.name ?? m.name
        placeUsers.push({
          id: key,
          name: displayName,
          guest: m.guest,
          status,
          ...(m.voice ? { voice: m.voice } : {}),
          ...(m.screen ? { screen: true } : {}),
          ...(m.cam ? { cam: true } : {}),
          ...(hu?.kind ? { kind: hu.kind } : {}),
          ...(hu?.os ? { os: hu.os } : {}),
          ...(hu?.version ? { version: hu.version } : {}),
        })
        let entry = usersMap.get(key)
        if (!entry) {
          entry = {
            id: key,
            name: displayName,
            guest: m.guest,
            status,
            ...(hu?.kind ? { kind: hu.kind } : {}),
            ...(hu?.os ? { os: hu.os } : {}),
            ...(hu?.version ? { version: hu.version } : {}),
            places: [],
          }
          usersMap.set(key, entry)
        }
        if (!entry.places.some((p) => p.slug === live.slug)) {
          entry.places.push({ slug: live.slug, name: placeName })
        }
        if (m.voice) {
          entry.voice = {
            place: live.slug,
            placeName,
            channel: m.voice,
            ...(m.screen ? { screen: true } : {}),
            ...(m.cam ? { cam: true } : {}),
          }
        }
      }
      placeUsers.sort((a, b) => (a.voice ? 0 : 1) - (b.voice ? 0 : 1) || (a.guest ? 1 : 0) - (b.guest ? 1 : 0) || a.name.localeCompare(b.name))
      places.push({
        slug: live.slug,
        name: placeName,
        access: info.access === 'private' ? 'private' : 'public',
        open: Boolean(info.open),
        online: placeUsers.length,
        voice: placeUsers.filter((u) => Boolean(u.voice)).length,
        rooms: info.rooms ?? 0,
        users: placeUsers,
      })
    }
    places.sort((a, b) => b.voice - a.voice || b.online - a.online || a.name.localeCompare(b.name))
    const users = [...usersMap.values()].sort((a, b) => (a.voice ? 0 : 1) - (b.voice ? 0 : 1) || (a.guest ? 1 : 0) - (b.guest ? 1 : 0) || a.name.localeCompare(b.name))
    return {
      at: Date.now(),
      totals: {
        users: users.length,
        connections: places.reduce((sum, p) => sum + p.online, 0),
        voice: users.filter((u) => Boolean(u.voice)).length,
        streaming: users.filter((u) => Boolean(u.voice?.screen)).length,
        placesOpen: places.filter((p) => p.online > 0).length,
      },
      places,
      users,
    }
  }

  return { lagging, lagMs, lagAt, liveNumbers, liveSnapshot }
}

/** Who is here now: names and rooms, never an email nor an address. */
export type LiveSnapshot = ReturnType<ReturnType<typeof openNumbers>['liveSnapshot']>
