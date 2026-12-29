import type { Host } from './types'

/** Keeps the media server honest: whoever is in a call there and in no voice channel here is put out. */
export const openReconciler = (host: Host) => {
  const { options, media, root, hosted, home } = host
  /**
   * Authoritative LiveKit <-> voice-state reconciler: anyone present in a LiveKit room who is no longer
   * tracked in `voices` or `home.calls` (e.g. a cached JWT auto-reconnected after a drop) is evicted.
   */
  const ghostSeen = new Map<string, number>()
  let reconciling = false
  async function reconcileMedia(): Promise<void> {
    if (!media.on || reconciling) return
    reconciling = true
    try {
      const regions = media.regions ?? []
      const regionIds = new Set(regions.map((r) => r.id))
      const hostPrefix = host.mediaNamespace ? `h:${host.mediaNamespace}:` : ''
      const lkRooms = await media.listRooms()
      const seenNow = new Set<string>()
      const nowSec = Math.floor(Date.now() / 1000)
      for (const lkRoom of lkRooms) {
        // Multi-host shared SFU isolation: regional hosts prefix their LiveKit rooms with `h:<ns>:`
        // so primary and regional hosts sharing media relays never evict each other's active calls.
        let localRoom = lkRoom
        if (hostPrefix) {
          if (!lkRoom.startsWith(hostPrefix)) continue
          localRoom = lkRoom.slice(hostPrefix.length)
        } else if (lkRoom.startsWith('h:')) {
          continue
        }
        const participants = await media.listParticipants(lkRoom)
        for (const one of participants) {
          let allowedIn = false
          // What they should send out there (R3): the place's word, compared below with what the media server applies.
          let should: { speak: boolean; stream: boolean } | null = null
          let configuredRegion = ''
          if (localRoom.startsWith('call:')) {
            allowedIn = home?.inCallRoom(localRoom, one.identity) ?? false
          } else if (hosted && localRoom.includes('.')) {
            const dot = localRoom.indexOf('.')
            const folderName = localRoom.slice(0, dot)
            const channelId = localRoom.slice(dot + 1)
            const live = hosted.openByFolder(folderName)
            allowedIn = live?.inVoice(channelId, one.identity) ?? false
            should = live?.publishIn(channelId, one.identity) ?? null
            configuredRegion = live?.roomRegion?.(channelId) ?? ''
          } else {
            allowedIn = root.inVoice(localRoom, one.identity)
            should = root.publishIn(localRoom, one.identity)
            configuredRegion = root.roomRegion?.(localRoom) ?? ''
          }
          // On multi-region servers, a participant lingering on a stale SFU node after a live region switch is evicted from that stale node.
          // Honor the room's active pinned SFU (Auto geo-routing or health-aware failover) before falling back to explicit room config.
          if (allowedIn && regions.length > 1 && one.region) {
            const active = media.activeRegion?.(lkRoom)
            const expectedRegion = active || (configuredRegion && regionIds.has(configuredRegion) ? configuredRegion : '')
            if (expectedRegion && one.region !== expectedRegion) allowedIn = false
          }
          const key = `${one.region ?? ''}:${lkRoom}:${one.identity}`
          if (allowedIn) {
            ghostSeen.delete(key)
            if (should && (should.speak !== one.publish.speak || (should.speak && should.stream !== one.publish.stream))) media.speak(lkRoom, one.identity, should.speak, should.stream, one.region)
            continue
          }
          seenNow.add(key)
          const ageSec = one.joinedAt > 0 ? nowSec - one.joinedAt : 999
          if (ageSec >= 5 || ghostSeen.has(key)) {
            ghostSeen.delete(key)
            if (!options.quiet) console.warn(`[rooftop] evicting ghost participant ${one.name || one.identity} (${one.identity}) from ${lkRoom}${one.region ? ` (${one.region})` : ''}`)
            media.remove(lkRoom, one.identity, one.region)
          } else {
            ghostSeen.set(key, Date.now())
          }
        }
      }
      for (const key of [...ghostSeen.keys()]) if (!seenNow.has(key)) ghostSeen.delete(key)
    } catch { /* media server unreachable */ } finally {
      reconciling = false
    }
  }
  const reconcileMs = options.reconcileEvery ?? 20_000
  const reconciler = media.on && reconcileMs > 0 ? setInterval(() => void reconcileMedia(), reconcileMs) : null
  reconciler?.unref()

  return { reconcileMedia, reconciler }
}
