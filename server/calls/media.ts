import { callsStopped } from '../services/zenhook'
import type { Subprocess } from 'bun'
import { createHmac } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { cleanVoiceRegion, type VoiceRegion } from '../../shared/protocol'
import { nearestRegionId } from './geo'
import type { Store } from '../place/store'

/**
 * Calls: voices, cameras and screens go through a media server. Each
 * person sends once, to the server, which passes it on to the others in the room. Nobody learns
 * anybody's address, and a call holds many more people than browsers wired to each other could.
 *
 * The media server is LiveKit, a program of its own. Three ways to have one:
 *  - it comes inside the server file (Linux and Windows) and is started beside it;
 *  - it is found on the machine (`livekit-server` in the PATH, or ROOFTOP_MEDIA_BIN): macOS;
 *  - it runs elsewhere, for one or many servers: ROOFTOP_MEDIA_URL, ROOFTOP_MEDIA_KEY, ROOFTOP_MEDIA_SECRET.
 *
 * Started beside the server, its signalling stays on this machine (browsers reach it through
 * our own address, under /media) and its media ports must be reachable from outside:
 *
 *   ROOFTOP_MEDIA_UDP   7882, where voices and pictures travel
 *   ROOFTOP_MEDIA_TCP   7881, the way through for networks that block UDP
 *   ROOFTOP_MEDIA_IP    the address to tell browsers, when the one found by itself is wrong
 *   ROOFTOP_MEDIA       « off » for a server without calls
 */
/** Someone currently connected to a LiveKit room, as reported by RoomService/ListParticipants. */
export interface MediaParticipant {
  identity: string
  name: string
  /** Epoch seconds when this participant joined LiveKit. */
  joinedAt: number
  /** What the media server lets them send out now (R3, compared by the reconciler with what they should). */
  publish: { speak: boolean; stream: boolean }
  /** Regional SFU node where this participant was observed (set on multi-region servers). */
  region?: string
}

/** Live health and load snapshot of one configured LiveKit SFU voice node (safe for /admin: zero URLs or secrets). */
export interface VoiceNodeStatus {
  id: string
  label: string
  primary: boolean
  up: boolean
  latencyMs: number | null
  rooms: number
  participants: number
  publishers?: number
  cpuPct?: number | null
  cpuCores?: number | null
  ramUsedMb?: number | null
  ramTotalMb?: number | null
  ramPct?: number | null
  rxMbps?: number | null
  txMbps?: number | null
  maxMbps?: number | null
  bwPct?: number | null
  monthlyTb?: number | null
  bytesOutGb?: number | null
  checkedAt: number
}

/** Remote LiveKit SFU node configured via `ROOFTOP_MEDIA_REGIONS` or `MediaOptions.regions`. */
export interface MediaRegionConfig {
  /** Stable lowercase slug (e.g. 'ap-singapore', 'ap-tokyo', 'us-east'). */
  id: string
  /** Human-readable display label (e.g. 'Singapore', 'Tokyo', 'US East'). */
  label: string
  /** LiveKit server URL for RoomService Twirp API calls (`https://...` or `wss://...`). */
  url: string
  /** Public WebSocket URL handed to clients (defaults to `url` converted to `wss://`). */
  clientUrl?: string
  /** Optional Prometheus `/metrics` URL on this SFU for live CPU/RAM/bandwidth telemetry. */
  metricsUrl?: string
  /** Optional geographic latitude/longitude for Auto routing on custom region slugs. */
  lat?: number
  lon?: number
  /** Optional peak outbound capacity in Mbps (used for /admin#nodes meter + Zenhook saturation alerts). */
  maxMbps?: number
  /** Optional monthly egress quota in TB (used for /admin#nodes display + quota tracking). */
  monthlyTb?: number
  key: string
  secret: string
}

/** Optional routing hints when issuing a LiveKit join pass (`Auto` nearest-node selection). */
export interface MediaPassOptions {
  /** Trusted ISO-3166 alpha-2 country code of the joining caller (from reverse proxy). */
  country?: string
  /** True when starting a brand-new call in an empty room (picks fresh nearest healthy node for Auto). */
  fresh?: boolean
}

export interface Media {
  /**
   * This server has a media server: calls work. Just started, it may not answer yet for a few
   * seconds: a pass given meanwhile is good, and the browser knocks again until it is let in.
   */
  readonly on: boolean
  /** True when connected to an independent LiveKit process (ROOFTOP_MEDIA_URL) that survives server restarts. */
  readonly external: boolean
  /** What to say at start about calls. */
  readonly words: string
  /** Advertised selectable voice regions when 2+ regional LiveKit SFU nodes are configured (`[]` on single-region servers). */
  readonly regions?: readonly VoiceRegion[]
  /** What a browser needs to enter a call: where the media server is, and its pass for one room. */
  pass(member: { id: string; name: string }, room: string, speak?: boolean, stream?: boolean, region?: string, options?: MediaPassOptions): { url: string; token: string } | null
  /** Full namespaced LiveKit room identifier that `pass(..., room)` mints into the JWT `video.room` grant. */
  roomName?(room: string): string
  /** Currently pinned SFU node id for an active room (if any). */
  activeRegion?(room: string): string | undefined
  /** Clear an Auto room's pinned SFU node once the room becomes empty so the next call picks fresh. */
  release?(room: string): void
  /** Take someone out of a room: a pass alone would let them stay after they left or were removed. */
  remove(room: string, id: string, region?: string): void
  /** Let someone's voice out in a room, or hold it, where they are: a room moderated, its voice given or taken. */
  speak(room: string, id: string, on: boolean, stream?: boolean, region?: string): void
  /** Mute or unmute a participant's already-published microphone audio track(s) directly on LiveKit SFU. */
  muteAudio(room: string, id: string, muted: boolean, region?: string): void
  /** Close a room (its channel is gone). */
  close(room: string, region?: string): void
  /** Active rooms currently open on LiveKit (for authoritative presence reconciliation). */
  listRooms(): Promise<string[]>
  /** Active participants currently inside one LiveKit room. */
  listParticipants(room: string, region?: string): Promise<MediaParticipant[]>
  /** Whether it answers now, for what watches this server. */
  alive(): Promise<boolean>
  /** Live health, RTT latency, and active room/participant counts for every configured SFU node (cached 10 s unless `force` is true). */
  nodes?(force?: boolean): Promise<VoiceNodeStatus[]>
  /** Where a browser's signalling, come to us under /media, goes on to. */
  target(rest: string): string | null
  /** Planned shutdown has begun (e.g. reboot countdown): keep calls alive until stop(), never alert or respawn if the child exits. */
  prepareStop?(): void
  stop(): void
}

export interface MediaOptions {
  data: string
  store: Store
  /** The media server carried inside the server file, gzipped, when it is. */
  carried?: string
  /** No media server at all (tests of everything else). */
  off?: boolean
  /** Suppress non-fatal stderr warnings (used in unit tests). */
  quiet?: boolean
  /** Hook invoked if the managed media child exits unexpectedly (defaults to Zenhook callsStopped). */
  onUnexpectedStop?: (said: string) => void
  /** Optional primary region identity/label (overrides `ROOFTOP_MEDIA_REGION` / `ROOFTOP_MEDIA_REGION_LABEL`). */
  primaryRegion?: { id?: string; label?: string; lat?: number; lon?: number }
  /** Optional additional remote LiveKit SFU nodes (overrides `ROOFTOP_MEDIA_REGIONS`). */
  regions?: readonly MediaRegionConfig[]
  /** Interval for background SFU health probes when 2+ nodes are configured (default 30_000 ms; 0 disables timer). */
  probeEveryMs?: number
}

const text = (data: string | Uint8Array): string => Buffer.from(data).toString('base64url')
const random = (bytes: number): string => text(crypto.getRandomValues(new Uint8Array(bytes)))

/**
 * What someone may send out in a call, in their pass and live when it changes: their voice where they may speak, their
 * screen and camera only where « Partager l'écran » is ticked for them. No list of sources means every source.
 */
export const publishGrant = (speak: boolean, stream: boolean): { canPublish: boolean; canPublishData: boolean; canPublishSources?: string[] } =>
  ({ canPublish: speak, canPublishData: speak, ...(speak && !stream ? { canPublishSources: ['microphone'] } : {}) })

/** The same, as the media server's own API takes it to change someone already in a call (its sources by their enum name). */
export const livePermission = (speak: boolean, stream: boolean): Record<string, unknown> => {
  const { canPublishSources, ...rest } = publishGrant(speak, stream)
  return { canSubscribe: true, ...rest, ...(canPublishSources ? { canPublishSources: canPublishSources.map((s) => s.toUpperCase()) } : {}) }
}

/** A pass the media server believes: signed with the secret it shares with us (a JWT, HS256). */
function sign(key: string, secret: string, claims: Record<string, unknown>, seconds: number): string {
  const now = Math.floor(Date.now() / 1000)
  const head = text(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const body = text(JSON.stringify({ iss: key, nbf: now - 10, exp: now + seconds, ...claims }))
  return `${head}.${body}.${createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')}`
}

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const probe = createServer()
  probe.once('error', reject)
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)) })
})

/** The media server's program on this machine: carried, named, or found. */
function program(options: MediaOptions): string | null {
  const name = process.platform === 'win32' ? 'livekit-server.exe' : 'livekit-server'
  if (process.env.ROOFTOP_MEDIA_BIN) return existsSync(process.env.ROOFTOP_MEDIA_BIN) ? process.env.ROOFTOP_MEDIA_BIN : null
  if (options.carried) {
    // Taken out of the server file once, and again when the server file brings another one.
    const packed = readFileSync(options.carried)
    const out = join(options.data, 'bin', name)
    const mark = `${out}.size`
    if (!existsSync(out) || !existsSync(mark) || readFileSync(mark, 'utf8') !== String(packed.length)) {
      mkdirSync(join(options.data, 'bin'), { recursive: true })
      writeFileSync(out, Bun.gunzipSync(packed))
      chmodSync(out, 0o755)
      writeFileSync(mark, String(packed.length))
    }
    return out
  }
  // From source: what `bun tools/media.ts` fetched for this machine.
  const fetched = join(import.meta.dir, '../../node_modules/.cache/rooftop-media', `${process.platform}-${process.arch}`, name)
  if (existsSync(fetched)) return fetched
  return Bun.which('livekit-server')
}

interface MediaNode {
  id: string
  label: string
  lat?: number
  lon?: number
  maxMbps?: number
  monthlyTb?: number
  httpBase: () => string
  metricsUrl?: () => string | null
  clientUrl: () => string
  key: () => string
  secret: () => string
}

export interface LiveKitPrometheusSample {
  cpuPct: number | null
  cpuSeconds: number | null
  cpuCores: number | null
  ramUsedMb: number | null
  ramTotalMb: number | null
  ramPct: number | null
  bytesIn: number | null
  bytesOut: number | null
}

/** Parse standard LiveKit Prometheus `/metrics` exposition text (both LiveKit 1.13+ `livekit_packet_bytes`/`process_cpu_seconds_total` and legacy `livekit_node_*`/`livekit_bytes_total`) for CPU, memory, and cumulative RTC bytes. */
export function parseLiveKitPrometheus(raw: string): LiveKitPrometheusSample | null {
  if (!raw || !raw.includes('\n')) return null
  let cpuLoad: number | null = null
  let cpuSeconds: number | null = null
  let cpuCores: number | null = null
  let goProcs: number | null = null
  let rssBytes: number | null = null
  let memUsed: number | null = null
  let memTotal: number | null = null
  let pktIn = 0
  let pktOut = 0
  let sawPktIn = false
  let sawPktOut = false
  let legacyIn = 0
  let legacyOut = 0
  let sawLegacyIn = false
  let sawLegacyOut = false
  let netIn: number | null = null
  let netOut: number | null = null
  let matchedAny = false

  for (const line of raw.split('\n')) {
    if (!line || line.startsWith('#')) continue
    const space = line.lastIndexOf(' ')
    if (space <= 0) continue
    const val = Number(line.slice(space + 1).trim())
    if (!Number.isFinite(val)) continue
    const metric = line.slice(0, space).trim()
    if (metric.startsWith('livekit_node_cpu_load')) {
      cpuLoad = val
      matchedAny = true
    } else if (metric === 'process_cpu_seconds_total') {
      cpuSeconds = val
      matchedAny = true
    } else if (metric.startsWith('livekit_node_num_cpus')) {
      cpuCores = Math.round(val)
      matchedAny = true
    } else if (metric === 'go_sched_gomaxprocs_threads') {
      goProcs = Math.round(val)
      matchedAny = true
    } else if (metric === 'process_resident_memory_bytes') {
      rssBytes = val
      matchedAny = true
    } else if (metric.startsWith('livekit_node_memory_used')) {
      memUsed = val
      matchedAny = true
    } else if (metric.startsWith('livekit_node_memory_total')) {
      memTotal = val
      matchedAny = true
    } else if (metric.startsWith('livekit_packet_bytes')) {
      if (metric.includes('direction="incoming"')) { pktIn += val; sawPktIn = true; matchedAny = true }
      else if (metric.includes('direction="outgoing"')) { pktOut += val; sawPktOut = true; matchedAny = true }
    } else if (metric.startsWith('livekit_bytes_total')) {
      if (metric.includes('direction="in"') || metric.includes('type="in"')) { legacyIn += val; sawLegacyIn = true; matchedAny = true }
      else if (metric.includes('direction="out"') || metric.includes('type="out"')) { legacyOut += val; sawLegacyOut = true; matchedAny = true }
    } else if (metric === 'process_network_receive_bytes_total') {
      netIn = val
      matchedAny = true
    } else if (metric === 'process_network_transmit_bytes_total') {
      netOut = val
      matchedAny = true
    }
  }
  if (!matchedAny) return null
  const cores = cpuCores ?? goProcs
  // LiveKit reports `livekit_node_cpu_load` in 0..1 (normalized) or >1 (load average across cores); normalize cleanly to 0..100%.
  let cpuPct: number | null = null
  if (cpuLoad !== null) {
    const ratio = cpuLoad <= 1.05 ? cpuLoad : (cores && cores > 0 ? cpuLoad / cores : cpuLoad)
    cpuPct = Math.max(0, Math.min(100, Math.round(ratio * 1000) / 10))
  }
  const usedBytes = memUsed ?? rssBytes
  const ramUsedMb = usedBytes !== null ? Math.round(usedBytes / 1048576) : null
  const ramTotalMb = memTotal !== null && memTotal > 0 ? Math.round(memTotal / 1048576) : null
  const ramPct = usedBytes !== null && memTotal !== null && memTotal > 0
    ? Math.max(0, Math.min(100, Math.round((usedBytes / memTotal) * 1000) / 10))
    : null
  const bytesIn = sawPktIn ? pktIn : (sawLegacyIn ? legacyIn : netIn)
  const bytesOut = sawPktOut ? pktOut : (sawLegacyOut ? legacyOut : netOut)
  return {
    cpuPct,
    cpuSeconds,
    cpuCores: cores,
    ramUsedMb,
    ramTotalMb,
    ramPct,
    bytesIn,
    bytesOut,
  }
}

/** Parse `ROOFTOP_MEDIA_REGIONS` JSON array (or programmatic configs) fail-safely without crashing startup. */
export function parseMediaRegions(
  raw: string | readonly MediaRegionConfig[] | undefined,
  primaryId: string,
  quiet?: boolean,
): MediaRegionConfig[] {
  let items: unknown[] = []
  if (Array.isArray(raw)) {
    items = raw
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed)) items = parsed
      else if (!quiet) console.warn('[rooftop] ROOFTOP_MEDIA_REGIONS must be a JSON array; ignoring extra regions.')
    } catch {
      if (!quiet) console.warn('[rooftop] ROOFTOP_MEDIA_REGIONS contains invalid JSON; ignoring extra regions.')
      return []
    }
  }
  const out: MediaRegionConfig[] = []
  const seen = new Set<string>([primaryId])
  for (const one of items) {
    if (!one || typeof one !== 'object') continue
    const rec = one as Record<string, unknown>
    const id = cleanVoiceRegion(rec.id)
    const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, 40) : ''
    const url = typeof rec.url === 'string' ? rec.url.trim().replace(/\/$/, '') : ''
    const clientUrl = typeof rec.clientUrl === 'string' && rec.clientUrl.trim() ? rec.clientUrl.trim().replace(/\/$/, '') : undefined
    const metricsUrl = typeof rec.metricsUrl === 'string' && /^https?:\/\/.+/i.test(rec.metricsUrl.trim()) ? rec.metricsUrl.trim() : undefined
    const key = typeof rec.key === 'string' ? rec.key.trim() : ''
    const secret = typeof rec.secret === 'string' ? rec.secret.trim() : ''
    const lat = typeof rec.lat === 'number' && Number.isFinite(rec.lat) && rec.lat >= -90 && rec.lat <= 90 ? rec.lat : undefined
    const lon = typeof rec.lon === 'number' && Number.isFinite(rec.lon) && rec.lon >= -180 && rec.lon <= 180 ? rec.lon : undefined
    const maxMbps = typeof rec.maxMbps === 'number' && Number.isFinite(rec.maxMbps) && rec.maxMbps > 0 ? rec.maxMbps : undefined
    const monthlyTb = typeof rec.monthlyTb === 'number' && Number.isFinite(rec.monthlyTb) && rec.monthlyTb > 0 ? rec.monthlyTb : undefined
    if (!id || seen.has(id) || !/^(?:https?|wss?):\/\/.+/i.test(url) || !key || !secret) {
      if (!quiet) console.warn(`[rooftop] skipping invalid ROOFTOP_MEDIA_REGIONS entry (${String(rec.id ?? '?')}).`)
      continue
    }
    seen.add(id)
    out.push({ id, label: label || id, url, ...(clientUrl ? { clientUrl } : {}), ...(metricsUrl ? { metricsUrl } : {}), ...(lat !== undefined && lon !== undefined ? { lat, lon } : {}), ...(maxMbps !== undefined ? { maxMbps } : {}), ...(monthlyTb !== undefined ? { monthlyTb } : {}), key, secret })
  }
  return out
}

export function startMedia(options: MediaOptions): Media {
  const outside = process.env.ROOFTOP_MEDIA_URL?.replace(/\/$/, '')
  const outsideIsLoopback = Boolean(outside && /^(?:https?|wss?):\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(outside))
  const clientUrl = process.env.ROOFTOP_MEDIA_CLIENT_URL?.replace(/\/$/, '') || (outside && !outsideIsLoopback ? outside : '/media')
  let key = process.env.ROOFTOP_MEDIA_KEY ?? ''
  let secret = process.env.ROOFTOP_MEDIA_SECRET ?? ''
  let on = false
  let words = ''
  let port = 0
  let promPort = 0
  let child: Subprocess | null = null
  let stopped = false
  let draining = false
  const shutdown = new AbortController()
  const muteGen = new Map<string, number>()
  const prevPromBytes = new Map<string, { at: number; bytesIn: number | null; bytesOut: number | null; cpuSeconds: number | null }>()
  const primaryMetricsEnv = process.env.ROOFTOP_MEDIA_METRICS_URL?.trim() || ''
  const RETRY_DELAYS = [300, 1000, 2500] as const
  const JOIN_TTL_SECONDS = 15 * 60
  const COMING_EVERY_MS = 500
  /** How long after their pass someone may still be on their way into the call; the reconciler sweeps after that. */
  const ARRIVING_MS = 30_000
  /** Until when each pass given lets its holder in (`node:room:id`): what they may send out waits for them that long. */
  const passUntil = new Map<string, number>()
  /** Last known SFU node id for each LiveKit room name (so subsequent speak/mute/remove/close route automatically). */
  const roomNode = new Map<string, string>()
  /** Which regional SFU nodes most recently reported each LiveKit room in `listRooms()`. */
  const seenRoomNodes = new Map<string, string[]>()
  /** Short-lived cache for `nodes()` so admin live polling never spams regional SFUs. */
  const NODES_CACHE_MS = 10_000
  let nodesCache: { at: number; items: VoiceNodeStatus[] } | null = null
  let nodesInflight: Promise<VoiceNodeStatus[]> | null = null
  /** Live health verdict per SFU node id (fail-open until first failed probe; updated by background timer + `nodes()`). */
  const nodeUp = new Map<string, boolean>()
  let probeTimer: ReturnType<typeof setInterval> | null = null

  const httpBase = (): string => (outside ? outside.replace(/^ws/i, 'http') : port ? `http://127.0.0.1:${port}` : '')
  const primaryId = cleanVoiceRegion(options.primaryRegion?.id ?? process.env.ROOFTOP_MEDIA_REGION) || 'default'
  const primaryLabel = (options.primaryRegion?.label ?? process.env.ROOFTOP_MEDIA_REGION_LABEL ?? '').trim().slice(0, 40) || (primaryId === 'default' ? 'Default' : primaryId)
  const envPosNum = (v: string | undefined): number | undefined => {
    const n = Number(v)
    return Number.isFinite(n) && n > 0 ? n : undefined
  }
  const primaryMaxMbps = envPosNum(process.env.ROOFTOP_MEDIA_MAX_MBPS)
  const primaryMonthlyTb = envPosNum(process.env.ROOFTOP_MEDIA_MONTHLY_TB)
  const primaryNode: MediaNode = {
    id: primaryId,
    label: primaryLabel,
    ...(options.primaryRegion?.lat !== undefined ? { lat: options.primaryRegion.lat } : {}),
    ...(options.primaryRegion?.lon !== undefined ? { lon: options.primaryRegion.lon } : {}),
    ...(primaryMaxMbps !== undefined ? { maxMbps: primaryMaxMbps } : {}),
    ...(primaryMonthlyTb !== undefined ? { monthlyTb: primaryMonthlyTb } : {}),
    httpBase,
    metricsUrl: () => primaryMetricsEnv || (promPort ? `http://127.0.0.1:${promPort}/metrics` : (outside ? `${httpBase()}/metrics` : null)),
    clientUrl: () => clientUrl,
    key: () => key,
    secret: () => secret,
  }
  const extraConfigs = parseMediaRegions(options.regions ?? process.env.ROOFTOP_MEDIA_REGIONS, primaryId, options.quiet)
  const extraNodes: MediaNode[] = extraConfigs.map((cfg) => {
    const nodeHttp = cfg.url.replace(/^ws/i, 'http')
    const nodeClient = (cfg.clientUrl ?? cfg.url).replace(/^http/i, 'ws')
    const nodeMetrics = cfg.metricsUrl || `${nodeHttp}/metrics`
    return {
      id: cfg.id,
      label: cfg.label,
      ...(cfg.lat !== undefined ? { lat: cfg.lat } : {}),
      ...(cfg.lon !== undefined ? { lon: cfg.lon } : {}),
      ...(cfg.maxMbps !== undefined ? { maxMbps: cfg.maxMbps } : {}),
      ...(cfg.monthlyTb !== undefined ? { monthlyTb: cfg.monthlyTb } : {}),
      httpBase: () => nodeHttp,
      metricsUrl: () => nodeMetrics,
      clientUrl: () => nodeClient,
      key: () => cfg.key,
      secret: () => cfg.secret,
    }
  })
  const allNodes: readonly MediaNode[] = [primaryNode, ...extraNodes]
  const nodeById = new Map<string, MediaNode>(allNodes.map((n) => [n.id, n]))
  const advertisedRegions: readonly VoiceRegion[] = extraNodes.length > 0
    ? allNodes.map((n) => ({ id: n.id, label: n.label }))
    : []

  const isHealthy = (node: MediaNode): boolean => nodeUp.get(node.id) !== false
  const healthyNodes = (): readonly MediaNode[] => {
    const ok = allNodes.filter(isHealthy)
    return ok.length > 0 ? ok : allNodes
  }
  const nearestHealthy = (country?: string): MediaNode => {
    const pool = healthyNodes()
    const picked = country && pool.length > 1 ? nearestRegionId(country, pool) : null
    if (picked) {
      const hit = nodeById.get(picked)
      if (hit) return hit
    }
    return isHealthy(primaryNode) ? primaryNode : pool[0]!
  }

  /** Pick SFU node for control calls (`remove`/`speak`/`muteAudio`/`close`). */
  const nodeFor = (room: string, region?: string): MediaNode => {
    if (region) return nodeById.get(region) ?? primaryNode
    const known = roomNode.get(room)
    return known ? (nodeById.get(known) ?? primaryNode) : primaryNode
  }

  /** Pick SFU node when issuing a join pass: honors healthy explicit region, else Auto nearest-healthy with session pinning and automatic failover. */
  const pickPassNode = (room: string, region?: string, passOpts?: MediaPassOptions): MediaNode => {
    if (allNodes.length <= 1) return primaryNode
    if (region) {
      const wanted = nodeById.get(region)
      if (wanted && isHealthy(wanted)) return wanted
      // Explicit region is currently down or removed: fail over to nearest healthy relay.
      return nearestHealthy(passOpts?.country)
    }
    // Auto mode: preserve pinned healthy node for occupied calls so every participant lands on the same SFU.
    if (!passOpts?.fresh) {
      const pinnedId = roomNode.get(room)
      const pinned = pinnedId ? nodeById.get(pinnedId) : undefined
      if (pinned && isHealthy(pinned)) return pinned
    }
    return nearestHealthy(passOpts?.country)
  }

  const twirpOn = async (node: MediaNode, method: string, claims: Record<string, unknown>, body: Record<string, unknown>, timeoutMs = 5000): Promise<Response | null> => {
    const http = node.httpBase()
    const nodeKey = node.key()
    const nodeSecret = node.secret()
    if (!http || !nodeKey || !nodeSecret || stopped) return null
    const token = sign(nodeKey, nodeSecret, { video: claims }, 60)
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(timeoutMs)])
    return fetch(`${http}/twirp/livekit.RoomService/${method}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
  }

  /**
   * Ask the media server to do something to a room (its own API, as its admin), retrying transient failures. With
   * `current`, it gives up as soon as a newer ask about the same thing came: an old retry never undoes it.
   */
  const askNow = async (node: MediaNode, method: string, room: string, body: Record<string, unknown>, current?: () => boolean, coming?: () => boolean): Promise<void> => {
    for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt += 1) {
      if (stopped || (current && !current())) return
      try {
        const res = await twirpOn(node, method, { roomAdmin: true, roomCreate: true, room }, body)
        if (!res) return
        // 404: the room or participant is not there. With `coming`, someone given a pass who is still on their way in:
        // asked again until they are there or their pass ran out, the attempts left untouched.
        if (res.status === 404 && coming?.()) {
          attempt -= 1
          await new Promise<void>((resolve) => { const timer = setTimeout(resolve, COMING_EVERY_MS); timer.unref?.() })
          continue
        }
        if (res.ok || res.status === 404) return
        if (res.status < 500 && res.status !== 429) {
          if (!options.quiet) console.warn(`[rooftop] media ${method} failed (${res.status}) for ${room} (${node.id})`)
          return
        }
        if (attempt === RETRY_DELAYS.length) {
          if (!options.quiet) console.warn(`[rooftop] media ${method} exhausted retries (${res.status}) for ${room} (${node.id})`)
          return
        }
      } catch (error) {
        if (stopped) return
        if (attempt === RETRY_DELAYS.length) {
          if (!options.quiet) console.warn(`[rooftop] media ${method} failed for ${room} (${node.id}):`, error instanceof Error ? error.message : error)
          return
        }
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, RETRY_DELAYS[attempt]!)
        timer.unref?.()
      })
    }
  }
  const ask = (node: MediaNode, method: string, room: string, body: Record<string, unknown>): void => { void askNow(node, method, room, body) }
  /**
   * What someone may send out, one after the other and numbered (R3): each waits for the one before it, and one
   * overtaken by a newer one is dropped, so a slow « allow » can never land after the « deny » that followed it.
   */
  const permGen = new Map<string, number>()
  const permChain = new Map<string, Promise<void>>()
  const askPermission = (node: MediaNode, room: string, id: string, permission: Record<string, unknown>): void => {
    const pkey = `${node.id}:${room}:${id}`
    const gen = (permGen.get(pkey) ?? 0) + 1
    permGen.set(pkey, gen)
    const coming = (): boolean => (passUntil.get(pkey) ?? 0) > Date.now()
    const run = (permChain.get(pkey) ?? Promise.resolve()).then(() => askNow(node, 'UpdateParticipant', room, { room, identity: id, permission }, () => permGen.get(pkey) === gen, coming))
    permChain.set(pkey, run)
    void run.finally(() => {
      if (permChain.get(pkey) !== run) return
      permChain.delete(pkey)
      permGen.delete(pkey)
    })
  }

  const listParticipantsOn = async (node: MediaNode, room: string): Promise<MediaParticipant[]> => {
    try {
      const res = await twirpOn(node, 'ListParticipants', { roomAdmin: true, room }, { room }, 3000)
      if (!res?.ok) return []
      type Seen = { identity?: string; name?: string; joined_at?: string | number; permission?: { can_publish?: boolean; can_publish_sources?: (string | number)[] } }
      const data = await res.json() as { participants?: Seen[] }
      return (data.participants ?? [])
        .filter((p): p is Seen & { identity: string } => typeof p.identity === 'string' && p.identity.length > 0)
        .map((p) => {
          const speak = Boolean(p.permission?.can_publish)
          const sources = p.permission?.can_publish_sources ?? []
          // No list of sources is every source; a screen or a camera in it is « Partager l'écran ».
          const stream = speak && (sources.length === 0 || sources.some((one) => one === 'CAMERA' || one === 'SCREEN_SHARE' || one === 1 || one === 3))
          return {
            identity: p.identity,
            name: typeof p.name === 'string' ? p.name : '',
            joinedAt: Number(p.joined_at) || 0,
            publish: { speak, stream },
            ...(advertisedRegions.length > 1 ? { region: node.id } : {}),
          }
        })
    } catch { return [] }
  }

  const media: Media = {
    get on() { return on },
    get external() { return Boolean(outside) },
    get words() { return words },
    get regions() { return advertisedRegions },
    roomName(room) {
      return room
    },
    pass(member, room, speak = true, stream = true, region, passOpts) {
      if (!on) return null
      const node = pickPassNode(room, region, passOpts)
      const nodeKey = node.key()
      const nodeSecret = node.secret()
      if (!nodeKey || !nodeSecret) return null
      roomNode.set(room, node.id)
      if (roomNode.size > 10_000) roomNode.clear()
      // Short initial join token (15 min): LiveKit refreshes connected clients automatically, while stale disconnected tokens cannot linger for hours.
      const token = sign(nodeKey, nodeSecret, { sub: member.id, name: member.name, video: { room, roomJoin: true, canSubscribe: true, ...publishGrant(speak, stream) } }, JOIN_TTL_SECONDS)
      passUntil.set(`${node.id}:${room}:${member.id}`, Date.now() + JOIN_TTL_SECONDS * 1000)
      if (passUntil.size > 10_000) for (const [one, until] of passUntil) if (until <= Date.now()) passUntil.delete(one)
      return { url: node.clientUrl(), token }
    },
    activeRegion(room) {
      return roomNode.get(room)
    },
    release(room) {
      roomNode.delete(room)
    },
    remove(room, id, region) {
      const node = nodeFor(room, region)
      const pkey = `${node.id}:${room}:${id}`
      // Their pass is withdrawn; someone given it moments ago may still be on their way in: the media
      // server's 404 is asked again until they are there and put out, unless a new pass let them back in meanwhile.
      const arrivingUntil = (passUntil.get(pkey) ?? 0) - JOIN_TTL_SECONDS * 1000 + ARRIVING_MS
      passUntil.delete(pkey)
      void askNow(node, 'RemoveParticipant', room, { room, identity: id }, () => !passUntil.has(pkey), () => Date.now() < arrivingUntil)
    },
    speak(room, id, allow, stream = true, region) {
      const node = nodeFor(room, region)
      askPermission(node, room, id, livePermission(allow, stream))
      if (!allow) media.muteAudio(room, id, true, node.id)
    },
    muteAudio(room, id, muted, region) {
      if (!on || stopped) return
      const node = nodeFor(room, region)
      const mkey = `${node.id}:${room}:${id}`
      const gen = (muteGen.get(mkey) ?? 0) + 1
      muteGen.set(mkey, gen)
      if (muteGen.size > 10_000) muteGen.clear()
      void (async () => {
        try {
          const res = await twirpOn(node, 'GetParticipant', { roomAdmin: true, room }, { room, identity: id }, 3000)
          if (!res?.ok || muteGen.get(mkey) !== gen) return
          const data = await res.json() as { tracks?: { sid?: string; type?: string | number; source?: string | number; muted?: boolean }[] }
          if (muteGen.get(mkey) !== gen) return
          for (const track of data.tracks ?? []) {
            if (!track.sid) continue
            const isMicSource = track.source === 'MICROPHONE' || track.source === 2
            const isScreenAudio = track.source === 'SCREEN_SHARE_AUDIO' || track.source === 4
            const isAudioType = track.type === 'AUDIO' || track.type === 0
            if (!isMicSource && !(isAudioType && !isScreenAudio)) continue
            if (Boolean(track.muted) === muted) continue
            ask(node, 'MutePublishedTrack', room, { room, identity: id, track_sid: track.sid, muted })
          }
        } catch { /* participant already gone or media server unreachable */ }
      })()
    },
    close(room, region) {
      const node = nodeFor(room, region)
      if (region === undefined || roomNode.get(room) === node.id) roomNode.delete(room)
      ask(node, 'DeleteRoom', room, { room })
    },
    async listRooms() {
      if (!on || stopped) return []
      seenRoomNodes.clear()
      const perNode = await Promise.all(allNodes.map(async (node) => {
        try {
          const res = await twirpOn(node, 'ListRooms', { roomList: true }, {}, 3000)
          if (!res?.ok) return [] as { nodeId: string; name: string }[]
          const data = await res.json() as { rooms?: { name?: string }[] }
          return (data.rooms ?? [])
            .map((one) => one.name)
            .filter((name): name is string => typeof name === 'string' && name.length > 0)
            .map((name) => ({ nodeId: node.id, name }))
        } catch { return [] as { nodeId: string; name: string }[] }
      }))
      const unique: string[] = []
      for (const batch of perNode) {
        for (const { nodeId, name } of batch) {
          let owners = seenRoomNodes.get(name)
          if (!owners) { owners = []; seenRoomNodes.set(name, owners); unique.push(name) }
          if (!owners.includes(nodeId)) owners.push(nodeId)
        }
      }
      return unique
    },
    async listParticipants(room, region) {
      if (!on || stopped) return []
      if (region !== undefined) return listParticipantsOn(nodeFor(room, region), room)
      const owners = seenRoomNodes.get(room)
      const targets = owners?.length
        ? owners.map((id) => nodeById.get(id)).filter((n): n is MediaNode => Boolean(n))
        : [nodeFor(room)]
      const lists = await Promise.all(targets.map((node) => listParticipantsOn(node, room)))
      return lists.flat()
    },
    async alive() {
      const http = httpBase()
      if (!on || !http) return false
      try { return (await fetch(`${http}/`, { signal: AbortSignal.timeout(3000) })).ok } catch { return false }
    },
    async nodes(force = false) {
      if (!on || stopped) return []
      const now = Date.now()
      if (!force && nodesCache && now - nodesCache.at < NODES_CACHE_MS) return nodesCache.items
      if (!force && nodesInflight) return nodesInflight
      const job = Promise.all(allNodes.map(async (node): Promise<VoiceNodeStatus> => {
        const t0 = Date.now()
        try {
          const mUrl = node.metricsUrl?.() ?? null
          const [res, promRaw] = await Promise.all([
            twirpOn(node, 'ListRooms', { roomList: true }, {}, 2500),
            mUrl
              ? fetch(mUrl, { signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(1500)]) })
                  .then((r) => (r.ok ? r.text() : ''))
                  .catch(() => '')
              : Promise.resolve(''),
          ])
          const checkedAt = Date.now()
          if (!res?.ok) {
            return { id: node.id, label: node.label, primary: node.id === primaryNode.id, up: false, latencyMs: null, rooms: 0, participants: 0, publishers: 0, checkedAt }
          }
          const data = await res.json().catch(() => ({})) as { rooms?: { num_participants?: number | string; num_publishers?: number | string }[] }
          const list = Array.isArray(data.rooms) ? data.rooms : []
          const participants = list.reduce((acc, r) => acc + (Number(r?.num_participants) || 0), 0)
          const publishers = list.reduce((acc, r) => acc + (Number(r?.num_publishers) || 0), 0)
          const prom = promRaw ? parseLiveKitPrometheus(promRaw) : null
          let rxMbps: number | null = null
          let txMbps: number | null = null
          let cpuPct: number | null = prom?.cpuPct ?? null
          if (prom && (prom.bytesIn !== null || prom.bytesOut !== null || prom.cpuSeconds !== null)) {
            const prev = prevPromBytes.get(node.id)
            if (prev && checkedAt > prev.at) {
              const dtSec = (checkedAt - prev.at) / 1000
              if (dtSec >= 0.5) {
                if (prom.bytesIn !== null && prev.bytesIn !== null && prom.bytesIn >= prev.bytesIn) {
                  rxMbps = Math.round((((prom.bytesIn - prev.bytesIn) * 8) / (dtSec * 1_000_000)) * 100) / 100
                }
                if (prom.bytesOut !== null && prev.bytesOut !== null && prom.bytesOut >= prev.bytesOut) {
                  txMbps = Math.round((((prom.bytesOut - prev.bytesOut) * 8) / (dtSec * 1_000_000)) * 100) / 100
                }
                if (cpuPct === null && prom.cpuSeconds !== null && prev.cpuSeconds !== null && prom.cpuSeconds >= prev.cpuSeconds) {
                  const cores = Math.max(1, prom.cpuCores ?? 1)
                  cpuPct = Math.max(0, Math.min(100, Math.round((((prom.cpuSeconds - prev.cpuSeconds) / (dtSec * cores)) * 100) * 10) / 10))
                }
              }
            }
            prevPromBytes.set(node.id, { at: checkedAt, bytesIn: prom.bytesIn, bytesOut: prom.bytesOut, cpuSeconds: prom.cpuSeconds })
          }
          const bwPct = txMbps !== null && node.maxMbps
            ? Math.max(0, Math.min(100, Math.round((txMbps / node.maxMbps) * 1000) / 10))
            : null
          const bytesOutGb = prom?.bytesOut !== null && prom?.bytesOut !== undefined
            ? Math.round((prom.bytesOut / 1_073_741_824) * 10) / 10
            : null
          return {
            id: node.id,
            label: node.label,
            primary: node.id === primaryNode.id,
            up: true,
            latencyMs: Math.max(1, checkedAt - t0),
            rooms: list.length,
            participants,
            publishers,
            ...(node.maxMbps !== undefined ? { maxMbps: node.maxMbps } : {}),
            ...(node.monthlyTb !== undefined ? { monthlyTb: node.monthlyTb } : {}),
            ...(prom ? {
              cpuPct,
              cpuCores: prom.cpuCores,
              ramUsedMb: prom.ramUsedMb,
              ramTotalMb: prom.ramTotalMb,
              ramPct: prom.ramPct,
              rxMbps,
              txMbps,
              bwPct,
              bytesOutGb,
            } : {}),
            checkedAt,
          }
        } catch {
          return { id: node.id, label: node.label, primary: node.id === primaryNode.id, up: false, latencyMs: null, rooms: 0, participants: 0, publishers: 0, checkedAt: Date.now() }
        }
      })).then((items) => {
        for (const item of items) nodeUp.set(item.id, item.up)
        nodesCache = { at: Date.now(), items }
        nodesInflight = null
        return items
      }).catch(() => {
        nodesInflight = null
        return []
      })
      nodesInflight = job
      return job
    },
    target(rest) {
      if (!on) return null
      if (outside) return outsideIsLoopback ? `${outside.replace(/^http/i, 'ws')}${rest}` : null
      return `ws://127.0.0.1:${port}${rest}`
    },
    prepareStop() {
      draining = true
    },
    stop() {
      stopped = true
      draining = true
      if (probeTimer) { clearInterval(probeTimer); probeTimer = null }
      shutdown.abort()
      // At once: asked politely, it waits for its rooms to empty, and holds the ports meanwhile.
      child?.kill('SIGKILL')
      child = null
      on = false
    },
  }

  const startHealthProbes = (): void => {
    const every = options.probeEveryMs ?? 30_000
    if (allNodes.length <= 1 || every <= 0) return
    void media.nodes?.()
    probeTimer = setInterval(() => {
      void media.nodes?.(true)
    }, every)
    probeTimer.unref?.()
  }

  if (options.off || process.env.ROOFTOP_MEDIA === 'off') { words = 'Calls are off (ROOFTOP_MEDIA=off).'; return media }
  if (outside) {
    on = !!key && !!secret
    words = on ? `Calls go through ${outside}.` : 'Calls are off: ROOFTOP_MEDIA_URL needs ROOFTOP_MEDIA_KEY and ROOFTOP_MEDIA_SECRET.'
    if (on) startHealthProbes()
    return media
  }
  const bin = program(options)
  if (!bin) {
    words = process.platform === 'darwin'
      ? 'Calls are off: no media server on this Mac. Install one with « brew install livekit » and start again.'
      : 'Calls are off: no media server was found (livekit-server in the PATH, or ROOFTOP_MEDIA_BIN).'
    return media
  }

  // The secret we share with the media server is ours alone: made once, kept with the rest.
  key = options.store.setting('media_key') ?? ''
  secret = options.store.setting('media_secret') ?? ''
  if (!key || !secret) {
    key = `rooftop${random(6)}`
    secret = random(32)
    options.store.setSetting('media_key', key)
    options.store.setSetting('media_secret', secret)
  }
  const udp = Number(process.env.ROOFTOP_MEDIA_UDP ?? 7882)
  const tcp = Number(process.env.ROOFTOP_MEDIA_TCP ?? 7881)
  const ip = process.env.ROOFTOP_MEDIA_IP
  const config = join(options.data, 'media.yaml')
  const pidFile = join(options.data, 'media.pid')
  // The one we carry gives browsers both the address the outside sees and the local ones. One
  // found on the machine may be too old to (before 1.13.9 it gave the outside's alone, which
  // nobody at home reaches): then the local ones only, said at start.
  const [major = 0, minor = 0, patch = 0] = options.carried ? [1, 13, 11] : (/(\d+)\.(\d+)\.(\d+)/.exec(new TextDecoder().decode(Bun.spawnSync([bin, '--version']).stdout))?.slice(1).map(Number) ?? [])
  const both = major > 1 || (major === 1 && (minor > 13 || (minor === 13 && patch >= 9)))
  words = `Calls travel through UDP ${udp} and TCP ${tcp} of this machine: they must be reachable from outside.`
  if (!both && !ip) words += `\n  The media server found here (${major}.${minor}.${patch}) is older than 1.13.9: it gives this machine's local addresses only. For people outside, upgrade it or set ROOFTOP_MEDIA_IP.`
  on = true

  /** A media server we started and that outlived us (we were killed) still holds the ports. */
  const clearLeftover = (): void => {
    try {
      const pid = Number(readFileSync(pidFile, 'utf8'))
      // Only one we can tell is ours: Linux shows what a process was started with.
      if (pid > 1 && process.platform === 'linux' && readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(config)) process.kill(pid, 'SIGKILL')
    } catch { /* none */ }
    rmSync(pidFile, { force: true })
  }

  async function run(): Promise<void> {
    let quick = 0
    while (!stopped && !draining) {
      clearLeftover()
      port = await freePort()
      promPort = await freePort().catch(() => 0)
      // Stopped while the port was looked for: nothing to start, and the folder may already be gone.
      if (stopped || draining) return
      writeFileSync(config, [
        `port: ${port}`,
        ...(promPort ? ['prometheus:', `  port: ${promPort}`] : []),
        `bind_addresses: ['127.0.0.1']`,
        'rtc:',
        `  udp_port: ${udp}`,
        `  tcp_port: ${tcp}`,
        '  packet_buffer_size_video: 3000',
        '  packet_buffer_size_audio: 500',
        '  batch_io:',
        '    batch_size: 128',
        '    max_flush_interval: 2ms',
        '  congestion_control:',
        '    enabled: true',
        '    allow_pause: false',
        '  pli_throttle:',
        '    low_quality: 500ms',
        '    mid_quality: 1s',
        '    high_quality: 1s',
        // Told which address to give, it gives that one. Else it asks the outside what our address
        // is and gives both that and the local ones, so people at home and elsewhere all get in.
        ...(ip ? [`  node_ip: ${ip}`, '  use_external_ip: false', ...(ip.startsWith('127.') ? ['  enable_loopback_candidate: true'] : [])] : both && quick < 2 ? ['  use_external_ip: true', '  advertise_internal_ip: true'] : ['  use_external_ip: false']),
        'audio:',
        '  active_red_encoding: true',
        // Who the phones show speaking. By default a voice under -35 dBFS never is, though everyone hears it: one
        // cleaned of the noise behind it often is. Loud for 40 % of the 300 ms, or it is a click or a key, not a voice.
        '  active_level: 50',
        '  min_percentile: 40',
        '  update_interval: 300',
        'video:',
        '  dynacast_pause_delay: 3s',
        'keys:',
        `  ${key}: ${secret}`,
        'logging:',
        '  level: warn',
        'room:',
        '  empty_timeout: 30',
        '  departure_timeout: 10',
        '  enable_remote_unmute: true',
        '',
      ].join('\n'), { mode: 0o600 })
      const started = Date.now()
      const running = Bun.spawn([bin!, '--config', config], { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' })
      child = running
      writeFileSync(pidFile, String(running.pid))
      let said = ''
      void (async () => {
        let buf = ''
        const dec = new TextDecoder()
        for await (const chunk of running.stderr) {
          const text = dec.decode(chunk, { stream: true })
          said = (said + text).slice(-2000)
          buf += text
          let nl: number
          while ((nl = buf.indexOf('\n')) !== -1) {
            const line = buf.slice(0, nl).trim()
            buf = buf.slice(nl + 1)
            if (line) console.error(`[livekit] ${line}`)
          }
        }
      })().catch(() => undefined)
      await running.exited
      rmSync(pidFile, { force: true })
      if (stopped || draining) return
      // Gone by itself: said once, started again, less eagerly each time it dies young.
      quick = Date.now() - started < 10_000 ? quick + 1 : 0
      if (!options.quiet) console.error(`[rooftop] the media server stopped${said.trim() ? `:\n${said.trim().split('\n').slice(-3).join('\n')}` : '.'}`)
      ;(options.onUnexpectedStop ?? callsStopped)(said.trim())
      await Bun.sleep(Math.min(30_000, 1000 * 2 ** Math.min(quick, 5)))
    }
  }
  void run()
  // Whatever ends us ends it.
  process.on('exit', () => { child?.kill('SIGKILL') })
  return media
}
