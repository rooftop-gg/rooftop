import {
  cleanRadioGenre, cleanRadioTitle, cleanWatchTitle, findRadioPreset, parseRadioStreamUrl, parseWatchTarget, WATCH_PRESETS, WATCH_QUEUE_MAX,
  watchPositionMs, type RadioState, type WatchClientOp, type WatchQueueItem, type WatchState,
} from '../../../shared/protocol'
import { leads } from '../../../shared/roles'
import type { Handlers, Place } from '../types'

/** The video a message names, with the title and the live mark it will have; null when it names none. */
const chosenVideo = (message: Extract<WatchClientOp, { op: 'start' | 'queue_add' }>) => {
  const target = parseWatchTarget(message.videoId, message.provider, message.kind)
  if (!target) return null
  const isTwitch = target.provider === 'twitch'
  const preset = !isTwitch ? WATCH_PRESETS.find((p) => p.videoId === target.videoId) : undefined
  const live = isTwitch
    ? target.kind === 'live'
    : (message.live !== undefined ? Boolean(message.live) : Boolean(preset?.live))
  const title = cleanWatchTitle(message.title ?? target.defaultTitle, target.videoId, target.provider, target.kind)
  return { target, isTwitch, preset, live, title, named: Boolean(message.title) }
}
type ChosenVideo = NonNullable<ReturnType<typeof chosenVideo>>

/** Watching a video or listening to a radio together in a room. */
export const watchMessages = (place: Place) => {
  const { given, store, watchSessions, watchLastAutoNext, radioSessions, fail } = place
  return {
    watch({ ws, id, me }, message) {
      const room = store.channel(message.channel)
      if (!room || room.kind !== 'voice' || place.voice.isAfk(room)) return fail(ws, 'bad')
      if (!place.rights.enters(room, me)) return fail(ws, 'forbidden')
      const current = watchSessions.get(room.id)
      const myAccount = store.accountOfMember(id)
      const isStaff = !!(given.open && myAccount && given.isStaff?.(myAccount))
      const isLeader = leads(room, me) || isStaff
      // Open control by default for all signed-in members (leaders can still toggle hostOnly lock on via policy).
      // Carry over an active locked Radio session's hostOnly flag when a leader switches features.
      const hostOnly = current ? Boolean(current.hostOnly) : Boolean(radioSessions.get(room.id)?.hostOnly)
      if (message.op === 'policy') {
        if (!isLeader || !current) return fail(ws, current ? 'forbidden' : 'bad')
        current.hostOnly = Boolean(message.hostOnly)
        place.watch.broadcastWatch(room.id)
        return
      }
      if (hostOnly && !isLeader) return fail(ws, 'forbidden')
      if (!isLeader && given.open && !me.player) return fail(ws, 'forbidden')
      const now = Date.now()
      // Nothing plays yet, or another video takes its place: the queue stays.
      const startWatch = ({ target, isTwitch, preset, live, title, named }: ChosenVideo): void => {
        const next: WatchState = {
          videoId: target.videoId,
          ...(isTwitch ? { provider: 'twitch' as const, ...(target.kind ? { kind: target.kind } : {}) } : {}),
          title,
          playing: true,
          atMs: 0,
          updatedAt: now,
          ...(live ? { live: true } : {}),
          by: me.name,
          hostOnly,
          queue: current?.queue ?? [],
        }
        if (radioSessions.delete(room.id)) place.watch.broadcastRadio(room.id)
        watchSessions.set(room.id, next)
        watchLastAutoNext.delete(room.id)
        given.onTelemetry?.('feat_watch_start', isTwitch ? 'twitch' : 'youtube')
        place.watch.broadcastWatch(room.id)
        if (!isTwitch && !named && !preset) place.watch.hydrateWatchTitle(room.id, target.videoId)
      }
      switch (message.op) {
        case 'start': {
          if (radioSessions.get(room.id)?.hostOnly && !isLeader) return fail(ws, 'forbidden')
          const chosen = chosenVideo(message)
          if (!chosen) return fail(ws, 'bad')
          startWatch(chosen)
          return
        }
        case 'play':
        case 'pause': {
          if (!current || (current.provider === 'twitch' && current.kind !== 'vod')) return fail(ws, 'bad')
          const atMs = typeof message.atMs === 'number' && Number.isFinite(message.atMs) && message.atMs >= 0
            ? Math.floor(message.atMs)
            : watchPositionMs(current, now)
          current.atMs = current.live ? 0 : atMs
          current.playing = message.op === 'play'
          current.updatedAt = now
          current.by = me.name
          place.watch.broadcastWatch(room.id)
          return
        }
        case 'seek': {
          if (!current || current.live || (current.provider === 'twitch' && current.kind !== 'vod')) return fail(ws, 'bad')
          if (typeof message.atMs !== 'number' || !Number.isFinite(message.atMs) || message.atMs < 0) return fail(ws, 'bad')
          current.atMs = Math.floor(message.atMs)
          current.updatedAt = now
          current.by = me.name
          place.watch.broadcastWatch(room.id)
          return
        }
        case 'queue_add': {
          const chosen = chosenVideo(message)
          if (!chosen) return fail(ws, 'bad')
          const { target, isTwitch, preset, live, title } = chosen
          if (!current) {
            if (radioSessions.get(room.id)?.hostOnly && !isLeader) return fail(ws, 'forbidden')
            startWatch(chosen)
            return
          }
          if (current.queue.length >= WATCH_QUEUE_MAX) return fail(ws, 'bad')
          const item: WatchQueueItem = {
            id: crypto.randomUUID().slice(0, 8),
            videoId: target.videoId,
            ...(isTwitch ? { provider: 'twitch' as const, ...(target.kind ? { kind: target.kind } : {}) } : {}),
            title,
            addedBy: me.name,
            ...(live ? { live: true } : {}),
          }
          current.queue = [...current.queue, item]
          place.watch.broadcastWatch(room.id)
          if (!isTwitch && !message.title && !preset) place.watch.hydrateWatchTitle(room.id, target.videoId, item.id)
          return
        }
        case 'queue_remove': {
          if (!current || typeof message.itemId !== 'string') return fail(ws, 'bad')
          const nextQ = current.queue.filter((item) => item.id !== message.itemId)
          if (nextQ.length === current.queue.length) return
          current.queue = nextQ
          place.watch.broadcastWatch(room.id)
          return
        }
        case 'next': {
          if (!current) return
          const expectedVid = typeof message.videoId === 'string' && message.videoId ? message.videoId : null
          if (expectedVid) {
            if (current.videoId !== expectedVid) return
            const prevAuto = watchLastAutoNext.get(room.id)
            if (prevAuto && prevAuto.videoId === expectedVid && now - prevAuto.at < 2500) return
            watchLastAutoNext.set(room.id, { videoId: expectedVid, at: now })
          } else {
            watchLastAutoNext.delete(room.id)
          }
          const [head, ...rest] = current.queue
          if (!head) {
            watchSessions.delete(room.id)
            place.watch.broadcastWatch(room.id)
            return
          }
          const next: WatchState = {
            videoId: head.videoId,
            ...(head.provider ? { provider: head.provider } : {}),
            ...(head.kind ? { kind: head.kind } : {}),
            title: head.title,
            playing: true,
            atMs: 0,
            updatedAt: now,
            ...(head.live ? { live: true } : {}),
            by: me.name,
            hostOnly: current.hostOnly,
            queue: rest,
          }
          watchSessions.set(room.id, next)
          place.watch.broadcastWatch(room.id)
          return
        }
        case 'stop': {
          if (!current) return
          place.watch.cancelHydration(room.id)
          watchSessions.delete(room.id)
          watchLastAutoNext.delete(room.id)
          place.watch.broadcastWatch(room.id)
          return
        }
        default:
          return fail(ws, 'bad')
      }
    },
    radio({ ws, id, me }, message) {
      const room = store.channel(message.channel)
      if (!room || room.kind !== 'voice' || place.voice.isAfk(room)) return fail(ws, 'bad')
      if (!place.rights.enters(room, me)) return fail(ws, 'forbidden')
      const current = radioSessions.get(room.id)
      const myAccount = store.accountOfMember(id)
      const isStaff = !!(given.open && myAccount && given.isStaff?.(myAccount))
      const isLeader = leads(room, me) || isStaff
      // Open control by default for all signed-in members (leaders can still toggle hostOnly lock on via policy).
      // Carry over an active locked Watch session's hostOnly flag when a leader switches features.
      const hostOnly = current ? Boolean(current.hostOnly) : Boolean(watchSessions.get(room.id)?.hostOnly)
      if (message.op === 'policy') {
        if (!isLeader || !current) return fail(ws, current ? 'forbidden' : 'bad')
        current.hostOnly = Boolean(message.hostOnly)
        place.watch.broadcastRadio(room.id)
        return
      }
      if (hostOnly && !isLeader) return fail(ws, 'forbidden')
      if (!isLeader && given.open && !me.player) return fail(ws, 'forbidden')
      switch (message.op) {
        case 'start': {
          if (watchSessions.get(room.id)?.hostOnly && !isLeader) return fail(ws, 'forbidden')
          const url = parseRadioStreamUrl(message.url)
          if (!url) return fail(ws, 'bad')
          const preset = (typeof message.presetId === 'string' ? findRadioPreset(message.presetId) : undefined) ?? findRadioPreset(url)
          const resolvedPresetId = preset && preset.url === url ? preset.id : undefined
          const title = cleanRadioTitle(message.title, url, resolvedPresetId)
          const genre = cleanRadioGenre(message.genre, resolvedPresetId, url)
          const gone = watchSessions.get(room.id)
          if (gone) place.watch.cancelHydration(room.id)
          if (watchSessions.delete(room.id)) {
            watchLastAutoNext.delete(room.id)
            place.watch.broadcastWatch(room.id)
          }
          const next: RadioState = {
            url,
            ...(resolvedPresetId ? { presetId: resolvedPresetId } : {}),
            title,
            ...(genre ? { genre } : {}),
            by: me.name,
            hostOnly,
            startedAt: Date.now(),
          }
          radioSessions.set(room.id, next)
          given.onTelemetry?.('feat_radio_start', resolvedPresetId === 'rooftop' ? 'rooftop' : resolvedPresetId ? 'preset' : 'stream')
          place.watch.broadcastRadio(room.id)
          return
        }
        case 'stop': {
          if (!current) return
          radioSessions.delete(room.id)
          place.watch.broadcastRadio(room.id)
          return
        }
        default:
          return fail(ws, 'bad')
      }
    },
  } satisfies Partial<Handlers>
}
