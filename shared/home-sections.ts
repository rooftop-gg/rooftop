/**
 * Pure, DOM-free Home section partitioning & Hero spotlight selection.
 * Shared with Rust (`clients/desktop/src/ui/home_view.rs`) via golden vectors in `shared/fixtures/home-sections.json`.
 */

export interface HomeSectionRoom {
  id: string
  name: string
  topic?: string
  members: { name: string; avatar?: string }[]
  hasStream: boolean
  inThisRoom: boolean
  pinned?: boolean
}

/** Home room cards represent live/open voice rooms only (matching Rust `home_view::discover_rooms`). */
export function filterDiscoverableVoiceRooms<T extends { kind: string }>(
  channels: readonly T[],
  isAfk: (channel: T) => boolean,
): T[] {
  return channels.filter((c) => c.kind === 'voice' && !isAfk(c))
}

/**
 * Pick the single #1 Hero live room ONLY when YOU or YOUR FRIENDS are inside (never spotlights strangers!).
 * Equal scores break deterministically to the first matching room (matching Rust `home_view::split_hero_and_discover`).
 */
export function splitHeroAndDiscover<T extends HomeSectionRoom>(
  rooms: T[],
  friendNames: Set<string>,
): { hero: T | null; rest: T[] } {
  let bestIdx = -1
  let bestScore = -1
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i]!
    const friendsIn = r.members.filter((m) => friendNames.has(m.name.toLowerCase())).length
    if (!r.inThisRoom && friendsIn === 0) continue
    const score =
      (r.inThisRoom ? 10_000_000 : 0)
      + friendsIn * 100_000
      + (r.hasStream ? 10_000 : 0)
      + r.members.length
    if (score > bestScore) {
      bestScore = score
      bestIdx = i
    }
  }
  if (bestIdx < 0) return { hero: null, rest: rooms }
  return {
    hero: rooms[bestIdx]!,
    rest: rooms.filter((_, idx) => idx !== bestIdx),
  }
}
