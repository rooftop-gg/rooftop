import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ServerWebSocket } from 'bun'
import { DESK_HOLD } from '../../shared/desk'
import type { HomeServer, PresenceStatus } from '../../shared/home'
import { openBlobStore } from '../files/blob'
import { openAgentObs } from './agent-obs'
import { openSchema } from './schema'
import type { CallMeta, HomeSession, Options, Seat } from './types'

/** An account whose last socket closes stays online this long (also carried across graceful restarts) so transient drops and deploys never spam friends with reconnect alerts. */
const PRESENCE_GRACE = 25_000

/** What home holds while it is open, kept in memory alone: who is connected, who is in a call, what is held for later. And how it speaks to them. */
export const openState = (options: Options) => {
  const given = { ...options, deskHold: options.deskHold ?? DESK_HOLD, version: options.version ?? '1' }
  const mainSlugClean = (given.mainSlug ?? '').trim().toLowerCase()
  const blob = given.blob ?? openBlobStore()
  const filesDir = join(given.folder, 'files')
  mkdirSync(filesDir, { recursive: true })
  const { db, homeFileSalt } = openSchema(given.folder)
  const sockets = new Map<string, Set<ServerWebSocket<HomeSession>>>()
  const graceMs = typeof given.presenceGraceMs === 'number' && Number.isFinite(given.presenceGraceMs)
    ? Math.max(0, Math.round(given.presenceGraceMs))
    : PRESENCE_GRACE
  /** Accounts whose last socket closed recently (or right before a graceful restart), held online until `until`. */
  const pendingOffline = new Map<string, { timer: ReturnType<typeof setTimeout>; until: number }>()
  /** Where someone says they are, and that they stepped away: gone with their last device. */
  const standing = new Map<string, { base?: string; room?: string; afk?: boolean }>()
  /** Explicit MSN presence chosen during this session (away or busy): gone with their last device. */
  const manualStatus = new Map<string, PresenceStatus>()
  const uploads = new Map<string, string>()
  const posted = new Map<string, { at: number; bytes: number }[]>()
  /** Recently revoked session IDs (kept 6 min, past the 5-min JWT pass lifetime) so kicking an agent takes effect immediately. */
  const revokedSids = new Map<string, number>()
  const revokedAll = new Map<string, { until: number; keep: Set<string> }>()
  const agentHits = new Map<string, number[]>()
  const mcpAnonHits = new Map<string, number[]>()
  const agentObs = openAgentObs(db)
  const tell = (ws: ServerWebSocket<HomeSession>, message: HomeServer): void => {
    // `bad` alone says nothing of what was refused: the kind of request goes with it, never what it held.
    const about = message.t === 'error' && message.code === 'bad' ? ws.data.asking : undefined
    ws.send(JSON.stringify(about ? { ...message, about } : message))
  }
  const tellAll = (account: string, message: HomeServer): void => { for (const ws of sockets.get(account) ?? []) tell(ws, message) }
  const roomPushAt = new Map<string, number>()
  /** Pushes held while one is at a computer, by account and key: a newer one of the same key takes the older's place. */
  const heldPushes = new Map<string, { timer: ReturnType<typeof setTimeout>; again: () => void }>()
  const calls = new Map<string, Map<string, Seat>>()
  const callMeta = new Map<string, CallMeta>()
  const ringing = new Map<string, { from: string; to: Set<string>; until: number; timer: ReturnType<typeof setTimeout> }>()
  return {
    given, mainSlugClean, blob, filesDir, db, homeFileSalt, sockets, graceMs, pendingOffline, standing, manualStatus, uploads, posted, revokedSids,
    revokedAll, agentHits, mcpAnonHits, agentObs, calls, callMeta, ringing, heldPushes, roomPushAt, tell, tellAll,
    /** Closed: nothing is held for later any more. */ shutDown: false,
  }
}
