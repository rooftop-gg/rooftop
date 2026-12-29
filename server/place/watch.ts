import {
  cleanWatchTitle, WATCH_PRESETS,
  type WatchState,
} from '../../shared/protocol'
import type { Place } from './types'

export interface WatchOptions {
  /** Test hook overriding YouTube oEmbed title lookup. */
  fetchTitle?: (videoId: string) => Promise<string | null>
}

const WATCH_HYDRATE_MAX_INFLIGHT = 6
const WATCH_HYDRATE_MAX_WAITERS = 32
const WATCH_TITLE_TTL_MS = 3_600_000
const WATCH_TITLE_CACHE_MAX = 512

/** What a room watches or listens to together, and the small pictures of who shares a screen. */
export const openWatch = (place: Place, opts?: WatchOptions) => {
  const { watchSessions, radioSessions } = place

  /** Ephemeral in-memory live screen-share hover thumbnails (`channelId:memberId` -> JPEG <= 96 KB, 45 s TTL). */
  const STREAM_PREVIEW_MAX_BYTES = 96 * 1024
  const STREAM_PREVIEW_TTL_MS = 45_000
  const STREAM_PREVIEW_MAX_ENTRIES = 200
  const streamPreviews = new Map<string, { bytes: Uint8Array; updatedAt: number }>()
  const clearStreamPreview = (channelId: string, memberId: string): void => {
    streamPreviews.delete(`${channelId}:${memberId}`)
  }
  const broadcastWatch = (channelId: string, bumpTouched = true): void => {
    place.persistWatchSessions(bumpTouched ? { touchedChannelId: channelId } : undefined)
    place.rooms.toWhoMay(channelId, { t: 'watch', channel: channelId, watch: watchSessions.get(channelId) ?? null })
  }
  const broadcastRadio = (channelId: string, bumpTouched = true): void => {
    place.persistRadioSessions(bumpTouched ? { touchedChannelId: channelId } : undefined)
    place.rooms.toWhoMay(channelId, { t: 'radio', channel: channelId, radio: radioSessions.get(channelId) ?? null })
  }
  const mediaSweepTimer = setInterval(() => {
    if (place.shutDown) return
    const { watchChanged, radioChanged } = place.sweepPersistedMedia()
    for (const ch of watchChanged) broadcastWatch(ch, false)
    for (const ch of radioChanged) broadcastRadio(ch, false)
  }, 30_000)
  mediaSweepTimer.unref?.()
  const stopSweep = (): void => {
    clearInterval(mediaSweepTimer)
    while (fetchWaiters.length) fetchWaiters.shift()!()
  }

  /** Bounded in-memory cache of resolved YouTube oEmbed titles and global concurrency semaphore. */
  const ytTitleCache = new Map<string, { title: string; at: number }>()
  const ytTitleInFlight = new Map<string, Promise<string | null>>()
  let activeFetches = 0
  const fetchWaiters: (() => void)[] = []
  let nextHydrateGen = 0
  const hydrateGenByRoom = new Map<string, number>()

  const acquireFetchSlot = (): Promise<boolean> => {
    if (place.shutDown) return Promise.resolve(false)
    if (activeFetches < WATCH_HYDRATE_MAX_INFLIGHT) {
      activeFetches++
      return Promise.resolve(true)
    }
    if (fetchWaiters.length >= WATCH_HYDRATE_MAX_WAITERS) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      fetchWaiters.push(() => {
        if (place.shutDown) {
          resolve(false)
          return
        }
        activeFetches++
        resolve(true)
      })
    })
  }

  const releaseFetchSlot = (): void => {
    activeFetches = Math.max(0, activeFetches - 1)
    const next = fetchWaiters.shift()
    if (next) next()
  }

  const cancelHydration = (channelId: string): void => {
    const nextGen = ++nextHydrateGen
    hydrateGenByRoom.set(channelId, nextGen)
  }

  const cachedWatchTitle = (videoId: string): string | null => {
    const cached = ytTitleCache.get(videoId)
    if (!cached) return null
    if (Date.now() - cached.at >= WATCH_TITLE_TTL_MS) {
      ytTitleCache.delete(videoId)
      return null
    }
    return cached.title
  }

  const resolveWatchTitle = (videoId: string): Promise<string | null> => {
    if (WATCH_PRESETS.some((p) => p.videoId === videoId)) return Promise.resolve(null)
    if (!opts?.fetchTitle && process.env.NODE_ENV === 'test') return Promise.resolve(null)
    const cached = cachedWatchTitle(videoId)
    if (cached !== null) return Promise.resolve(cached)
    const pending = ytTitleInFlight.get(videoId)
    if (pending) return pending
    const task = acquireFetchSlot()
      .then((acquired) => {
        if (!acquired) return null
        return Promise.resolve()
          .then(() => (opts?.fetchTitle
            ? opts.fetchTitle(videoId)
            : fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`, { signal: AbortSignal.timeout(2500) })
                .then((res) => (res.ok ? res.json() as Promise<{ title?: unknown }> : null))
                .then((data) => (data && typeof data.title === 'string' ? data.title : null))))
          .then((raw) => {
            if (!raw) return null
            const resolved = cleanWatchTitle(raw, videoId)
            if (ytTitleCache.size >= WATCH_TITLE_CACHE_MAX) {
              const oldest = ytTitleCache.keys().next().value
              if (oldest) ytTitleCache.delete(oldest)
            }
            ytTitleCache.set(videoId, { title: resolved, at: Date.now() })
            return resolved
          })
          .catch(() => null)
          .finally(() => { releaseFetchSlot() })
      })
      .finally(() => { ytTitleInFlight.delete(videoId) })
    ytTitleInFlight.set(videoId, task)
    return task
  }

  const applyResolvedTitle = (cur: WatchState, videoId: string, resolved: string, itemId?: string): boolean => {
    if (!itemId) {
      if (cur.videoId === videoId && cur.title !== resolved) {
        cur.title = resolved
        return true
      }
      return false
    }
    const item = cur.queue.find((q) => q.id === itemId && q.videoId === videoId)
    if (item && item.title !== resolved) {
      item.title = resolved
      return true
    }
    return false
  }

  const hydrateWatchTitle = (channelId: string, videoId: string, itemId?: string): Promise<void> => {
    const gen = hydrateGenByRoom.get(channelId) ?? 0
    return resolveWatchTitle(videoId).then((resolved) => {
      if (!resolved || place.shutDown || (hydrateGenByRoom.get(channelId) ?? 0) !== gen) return
      const cur = watchSessions.get(channelId)
      if (!cur) return
      if (applyResolvedTitle(cur, videoId, resolved, itemId)) broadcastWatch(channelId)
    })
  }

  return {
    STREAM_PREVIEW_MAX_BYTES, STREAM_PREVIEW_TTL_MS, STREAM_PREVIEW_MAX_ENTRIES, streamPreviews, clearStreamPreview,
    broadcastWatch, broadcastRadio, hydrateWatchTitle, cancelHydration, stopSweep,
  }
}
