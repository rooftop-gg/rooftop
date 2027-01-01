import { createHash } from 'node:crypto'
import type { StoredFeedback } from '../host/feedback'
import { isSuppressedAudioOutputAlert } from '../services/zenhook'

const MAX_ENTRIES = 200
const RETENTION_MS = 14 * 86_400_000
const DEDUP_MS = 6 * 3_600_000
const CAP_WINDOW_MS = 3_600_000
const CAP_MAX = 20
const MAX_DIAGNOSTICS = 32_000
const AUDIO_OUTPUT_INCIDENT_KINDS = new Set(['output_open_failed', 'output_stream_error'])

export interface AudioIncidentEntry {
  id: string
  at: number
  kind: string
  detail: string
  platform: string
  version: string
  account: string
  authorName: string
  forwarded: boolean
}

export type PublicAudioIncident = Omit<AudioIncidentEntry, 'account'>

export interface AudioIncidentInput {
  account: string
  authorName: string
  kind: string
  detail?: string
  platform?: string
  version?: string
  view?: string
  diagnostics?: string
  now?: number
}

export interface AudioIncidentResult {
  id: string
  forwarded: boolean
  deduped: boolean
}

export type ForwardAudioFn = (info: {
  token: string
  url: string
  shotUrl: string
  shotUrls: string[]
  item: StoredFeedback
}) => Promise<void> | void

export interface AudioIncidentsOptions {
  forward?: ForwardAudioFn
}

export function openAudioIncidents(options: AudioIncidentsOptions = {}) {
  const forward = options.forward ?? (() => {})
  const entries: AudioIncidentEntry[] = []
  const dedupMap = new Map<string, number>()
  const forwardTimestamps: number[] = []

  const pruneEntries = (now: number): void => {
    const cutoff = now - RETENTION_MS
    let drop = 0
    while (drop < entries.length && entries[drop]!.at < cutoff) drop += 1
    if (drop > 0) entries.splice(0, drop)
    if (entries.length > MAX_ENTRIES) {
      entries.splice(0, entries.length - MAX_ENTRIES)
    }
  }

  const pruneCap = (now: number): void => {
    const cutoff = now - CAP_WINDOW_MS
    while (forwardTimestamps.length > 0 && forwardTimestamps[0]! <= cutoff) {
      forwardTimestamps.shift()
    }
  }

  const pruneDedup = (now: number): void => {
    if (dedupMap.size <= 1000) return
    const cutoff = now - DEDUP_MS
    for (const [k, at] of dedupMap) {
      if (at <= cutoff) dedupMap.delete(k)
    }
  }

  return {
    recordAndForward(input: AudioIncidentInput): AudioIncidentResult {
      const now = input.now ?? Date.now()
      const kind =
        input.kind
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, '')
          .slice(0, 40) || 'unknown'
      const detail = String(input.detail ?? '')
        .replace(/[\r\n]+/g, ' ')
        .trim()
        .slice(0, 240)
      const platform = String(input.platform ?? '').trim().slice(0, 40) || 'unknown'
      const version = String(input.version ?? '').trim().slice(0, 40) || 'unknown'
      const view = String(input.view ?? '').trim().slice(0, 80) || 'voice'
      const account = String(input.account ?? '').trim()
      const authorName = String(input.authorName ?? '').trim().slice(0, 80) || account || 'User'
      const diagnostics =
        typeof input.diagnostics === 'string' && input.diagnostics.length > 0
          ? input.diagnostics.slice(0, MAX_DIAGNOSTICS)
          : undefined

      const accountHash8 = createHash('sha256').update(account).digest('hex').slice(0, 8)
      const yyyymmdd = new Date(now).toISOString().slice(0, 10).replace(/-/g, '')
      const id = `auto-audio-${kind}-${accountHash8}-${yyyymmdd}`

      pruneDedup(now)
      const dedupKey = `${account}\0${kind}`
      const lastAt = dedupMap.get(dedupKey)
      const deduped = lastAt !== undefined && now - lastAt < DEDUP_MS
      const suppressed =
        AUDIO_OUTPUT_INCIDENT_KINDS.has(kind) &&
        isSuppressedAudioOutputAlert(`${kind} ${detail}`, version)

      pruneCap(now)
      let forwarded = false
      if (!suppressed && !deduped) {
        dedupMap.set(dedupKey, now)
        if (forwardTimestamps.length < CAP_MAX) {
          forwardTimestamps.push(now)
          forwarded = true
          const text = `[auto-audio] ${kind}: ${detail || 'no-detail'} (${platform} v${version})`
          const item: StoredFeedback = {
            at: new Date(now).toISOString(),
            name: authorName,
            ...(account ? { account } : {}),
            text,
            view,
            version,
            size: '',
            platform,
            source: 'auto_audio',
            shot: '',
            ...(diagnostics ? { diagnostics } : {}),
          }
          void Promise.resolve(
            forward({
              token: id,
              url: '',
              shotUrl: '',
              shotUrls: [],
              item,
            }),
          ).catch(() => {})
        }
      }

      entries.push({
        id,
        at: now,
        kind,
        detail,
        platform,
        version,
        account,
        authorName,
        forwarded,
      })
      pruneEntries(now)

      return { id, forwarded, deduped }
    },

    list(limit = 50, now = Date.now()): PublicAudioIncident[] {
      pruneEntries(now)
      const max = Math.max(0, Math.min(MAX_ENTRIES, Math.floor(limit)))
      if (max === 0) return []
      return entries
        .slice(-max)
        .reverse()
        .map(({ id, at, kind, detail, platform, version, authorName, forwarded }) => ({
          id,
          at,
          kind,
          detail,
          platform,
          version,
          authorName,
          forwarded,
        }))
    },

    /** Anonymous distinct audio incident kind codes recorded for an account (zero PII, detail, or handle). */
    kindsForAccount(account: string, now = Date.now()): string[] {
      if (!account) return []
      pruneEntries(now)
      const kinds = new Set<string>()
      for (const entry of entries) {
        if (entry.account === account && entry.kind) kinds.add(entry.kind)
      }
      return [...kinds]
    },

    forget(account: string): void {
      if (!account) return
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        if (entries[i]!.account === account) entries.splice(i, 1)
      }
      for (const key of dedupMap.keys()) {
        if (key.startsWith(`${account}\0`)) dedupMap.delete(key)
      }
    },
  }
}

