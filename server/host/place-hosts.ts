/**
 * General-purpose multi-region place host router (`ROOFTOP_PLACE_HOSTS`).
 * Lets any Rooftop operator run multiple autonomous regional `rooftop-server` instances
 * (each owning its own SQLite text, files, video, and LiveKit voice locally) behind a shared
 * account identity and unified creation/directory front desk.
 */
import { timingSafeEqual } from 'node:crypto'
import { cleanVoiceRegion, type VoiceRegion } from '../../shared/protocol'
import { nearestRegionId } from '../calls/geo'
import type { HostNodeStatus } from './node-metrics'
import type { PlaceAccess } from './places'

export interface PlaceHostConfig {
  /** Stable lowercase region slug (e.g. 'ap-tokyo', 'us-east'). */
  id: string
  /** Display label (e.g. 'Tokyo', 'US East'). */
  label: string
  /** Domain served by this host (e.g. 'ap.rooftop.gg' -> places live at '<slug>.ap.rooftop.gg'). */
  domain: string
  /** Base URL of this host's front desk API (e.g. 'https://new.ap.rooftop.gg'). */
  apiUrl: string
  /** Shared secret authenticating server-to-server place creation & metadata lookup. */
  secret: string
  /** Optional explicit coordinates for Auto routing on custom region slugs. */
  lat?: number
  lon?: number
}

export interface PlaceHostEntry {
  id: string
  label: string
  domain: string
  local: boolean
  apiUrl?: string
  secret?: string
  lat?: number
  lon?: number
}

export interface RemotePlaceCreateInput {
  name: string
  access: PlaceAccess
  tags: string[]
  owner: string
  ownerName?: string
  lang: 'fr' | 'en'
}

export interface RemotePlaceCreated {
  address: string
  admin: string
  slug: string
  domain: string
}

export interface RemoteDirectoryEntry {
  slug: string
  name: string
  address: string
  icon?: string
  about: string
  online: number
  voice: number
  members: number
  rooms: number
  open: boolean
  invitation: boolean
  access: 'public'
  tags: string[]
  region: string
}

export interface RemotePlaceCard {
  name: string
  access: 'public' | 'private'
  owner: string | null
  icon?: string
  banner?: string
}

/** Strict slug validation supporting optional regional subdomain suffix (e.g. `my-clan` or `my-clan.ap`). */
export const SPACE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}(?:\.[a-z0-9][a-z0-9-]{0,30})?$/

const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

/** Constant-time bearer secret verification for `/api/internal/places` server-to-server calls. */
export function verifyHostSecret(presented: string, expected: string): boolean {
  if (!presented || !expected) return false
  const a = Buffer.from(presented)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/** Parse `ROOFTOP_PLACE_HOSTS` JSON array (or programmatic configs) fail-safely without crashing startup. */
export function parsePlaceHosts(
  raw: string | readonly PlaceHostConfig[] | undefined,
  primaryId: string,
  primaryDomain: string,
  quiet?: boolean,
): PlaceHostConfig[] {
  let items: unknown[] = []
  if (Array.isArray(raw)) {
    items = raw
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed)) items = parsed
      else if (!quiet) console.warn('[rooftop] ROOFTOP_PLACE_HOSTS must be a JSON array; ignoring remote place hosts.')
    } catch {
      if (!quiet) console.warn('[rooftop] ROOFTOP_PLACE_HOSTS contains invalid JSON; ignoring remote place hosts.')
      return []
    }
  }
  const out: PlaceHostConfig[] = []
  const seenIds = new Set<string>([primaryId])
  const seenDomains = new Set<string>([primaryDomain.toLowerCase()])
  for (const one of items) {
    if (!one || typeof one !== 'object') continue
    const rec = one as Record<string, unknown>
    const id = cleanVoiceRegion(rec.id)
    const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, 40) : ''
    const domain = typeof rec.domain === 'string' ? rec.domain.trim().toLowerCase().replace(/^\.+|\.+$/g, '') : ''
    const apiUrl = typeof rec.apiUrl === 'string' ? rec.apiUrl.trim().replace(/\/+$/, '') : ''
    const secret = typeof rec.secret === 'string' ? rec.secret.trim() : ''
    const lat = typeof rec.lat === 'number' && Number.isFinite(rec.lat) && rec.lat >= -90 && rec.lat <= 90 ? rec.lat : undefined
    const lon = typeof rec.lon === 'number' && Number.isFinite(rec.lon) && rec.lon >= -180 && rec.lon <= 180 ? rec.lon : undefined
    if (!id || seenIds.has(id) || !DOMAIN_RE.test(domain) || seenDomains.has(domain) || !/^https?:\/\/.+/i.test(apiUrl) || !secret) {
      if (!quiet) console.warn(`[rooftop] skipping invalid ROOFTOP_PLACE_HOSTS entry (${String(rec.id ?? '?')}).`)
      continue
    }
    seenIds.add(id)
    seenDomains.add(domain)
    out.push({
      id,
      label: label || id,
      domain,
      apiUrl,
      secret,
      ...(lat !== undefined && lon !== undefined ? { lat, lon } : {}),
    })
  }
  return out
}

export interface PlaceHostRouterOptions {
  primary: { id?: string; label?: string; domain: string; lat?: number; lon?: number }
  remotes?: string | readonly PlaceHostConfig[]
  quiet?: boolean
  /** Override directory fresh-cache TTL (defaults to 30 s; primarily for deterministic tests). */
  dirCacheMs?: number
}

export function openPlaceHostRouter(opts: PlaceHostRouterOptions) {
  const primaryId = cleanVoiceRegion(opts.primary.id) || 'default'
  const primaryLabel = (opts.primary.label ?? '').trim().slice(0, 40) || (primaryId === 'default' ? 'Default' : primaryId)
  const primaryDomain = opts.primary.domain.trim().toLowerCase()
  const primaryEntry: PlaceHostEntry = {
    id: primaryId,
    label: primaryLabel,
    domain: primaryDomain,
    local: true,
    ...(opts.primary.lat !== undefined && opts.primary.lon !== undefined ? { lat: opts.primary.lat, lon: opts.primary.lon } : {}),
  }
  const remoteConfigs = parsePlaceHosts(opts.remotes, primaryId, primaryDomain, opts.quiet)
  const remoteEntries: PlaceHostEntry[] = remoteConfigs.map((cfg) => ({
    id: cfg.id,
    label: cfg.label,
    domain: cfg.domain,
    local: false,
    apiUrl: cfg.apiUrl,
    secret: cfg.secret,
    ...(cfg.lat !== undefined && cfg.lon !== undefined ? { lat: cfg.lat, lon: cfg.lon } : {}),
  }))
  const allEntries: readonly PlaceHostEntry[] = [primaryEntry, ...remoteEntries]
  const byId = new Map<string, PlaceHostEntry>(allEntries.map((e) => [e.id, e]))
  const advertisedRegions: readonly VoiceRegion[] = remoteEntries.length > 0
    ? allEntries.map((e) => ({ id: e.id, label: e.label }))
    : []

  const DIR_CACHE_MS = opts.dirCacheMs ?? 30_000
  const DIR_MAX_STALE_MS = Math.max(5 * 60_000, DIR_CACHE_MS * 10)
  const dirCache = new Map<string, { at: number; items: RemoteDirectoryEntry[] }>()
  const inFlightDir = new Map<string, Promise<RemoteDirectoryEntry[]>>()
  const STATS_CACHE_MS = 10_000
  let statsCache: { at: number; items: HostNodeStatus[] } | null = null
  /** In-memory cache of remote place cards keyed by composite slug (`<localSlug>.<subDomain>`). */
  const cardCache = new Map<string, RemotePlaceCard>()

  /** Composite slug relative to `primaryDomain` (e.g. `my-clan` on `ap.rooftop.gg` -> `my-clan.ap`). */
  const compositeSlug = (localSlug: string, hostDomain: string): string => {
    const clean = localSlug.trim().toLowerCase()
    const dom = hostDomain.trim().toLowerCase()
    if (dom === primaryDomain) return clean
    const suffix = `.${primaryDomain}`
    if (dom.endsWith(suffix)) {
      const sub = dom.slice(0, -suffix.length)
      if (sub) return `${clean}.${sub}`
    }
    return clean
  }

  /** Pick target host: explicit region (null if invalid), or Auto nearest host by trusted ISO country. */
  const pickHost = (requestedRegion?: string, country?: string): PlaceHostEntry | null => {
    const raw = (requestedRegion ?? '').trim()
    if (raw) {
      const cleaned = cleanVoiceRegion(raw)
      return cleaned ? (byId.get(cleaned) ?? null) : null
    }
    if (allEntries.length <= 1) return primaryEntry
    const nearest = nearestRegionId(country, allEntries)
    return (nearest ? byId.get(nearest) : undefined) ?? primaryEntry
  }

  /** Provision a new place on a remote regional host via authenticated server-to-server HTTP. */
  const createRemote = async (
    target: PlaceHostEntry,
    input: RemotePlaceCreateInput,
  ): Promise<{ ok: true; created: RemotePlaceCreated; compositeSlug: string } | { ok: false; status: number; error: string; max?: number }> => {
    if (target.local || !target.apiUrl || !target.secret) {
      return { ok: false, status: 500, error: 'host_misconfigured' }
    }
    try {
      const res = await fetch(`${target.apiUrl}/api/internal/places`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${target.secret}`,
          'content-type': 'application/json',
          host: `new.${target.domain}`,
        },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(8000),
      })
      const body = await res.json().catch(() => ({})) as Record<string, unknown>
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          error: typeof body.error === 'string' ? body.error : 'unavailable',
          ...(typeof body.max === 'number' ? { max: body.max } : {}),
        }
      }
      const address = typeof body.address === 'string' ? body.address : ''
      const admin = typeof body.admin === 'string' ? body.admin : ''
      const slug = typeof body.slug === 'string' ? body.slug : ''
      const dom = typeof body.domain === 'string' ? body.domain : target.domain
      if (!address || !slug) return { ok: false, status: 502, error: 'bad_remote_response' }
      const fullSlug = compositeSlug(slug, dom)
      cardCache.set(fullSlug, { name: input.name, access: input.access, owner: input.owner })
      if (cardCache.size > 10_000) cardCache.clear()
      if (input.access === 'public') {
        const cached = dirCache.get(target.id)
        if (cached && !cached.items.some((e) => e.slug === fullSlug)) {
          cached.items = [
            ...cached.items,
            {
              slug: fullSlug,
              name: input.name,
              address,
              about: '',
              online: 0,
              voice: 0,
              members: 0,
              rooms: 1,
              open: false,
              invitation: false,
              access: 'public',
              tags: input.tags,
              region: target.id,
            },
          ]
        }
        void refreshRemoteDirectory(target)
      }
      return { ok: true, created: { address, admin, slug, domain: dom }, compositeSlug: fullSlug }
    } catch {
      return { ok: false, status: 503, error: 'remote_host_unreachable' }
    }
  }

  /** Refresh a single remote regional directory with single-flight deduplication (fail-safe on offline hosts). */
  const refreshRemoteDirectory = (remote: PlaceHostEntry): Promise<RemoteDirectoryEntry[]> => {
    const existing = inFlightDir.get(remote.id)
    if (existing) return existing
    const run = (async (): Promise<RemoteDirectoryEntry[]> => {
      if (!remote.apiUrl) return []
      const cached = dirCache.get(remote.id)
      try {
        const res = await fetch(`${remote.apiUrl}/api/places`, {
          headers: { host: `new.${remote.domain}` },
          signal: AbortSignal.timeout(3000),
        })
        if (!res.ok) return cached?.items ?? []
        const data = await res.json().catch(() => ({})) as { places?: Record<string, unknown>[] }
        const list: RemoteDirectoryEntry[] = []
        for (const p of Array.isArray(data.places) ? data.places : []) {
          const rawSlug = typeof p.slug === 'string' ? p.slug : ''
          const name = typeof p.name === 'string' ? p.name : ''
          const address = typeof p.address === 'string' ? p.address : ''
          if (!rawSlug || !name || !address) continue
          const fullSlug = compositeSlug(rawSlug, remote.domain)
          const icon = typeof p.icon === 'string' ? p.icon : undefined
          const banner = typeof p.banner === 'string' ? p.banner : undefined
          const entry: RemoteDirectoryEntry = {
            slug: fullSlug,
            name,
            address,
            ...(icon ? { icon } : {}),
            about: typeof p.about === 'string' ? p.about : '',
            online: Number(p.online) || 0,
            voice: Number(p.voice) || 0,
            members: Number(p.members) || 0,
            rooms: Number(p.rooms) || 0,
            open: Boolean(p.open),
            invitation: Boolean(p.invitation),
            access: 'public',
            tags: Array.isArray(p.tags) ? p.tags.map(String) : [],
            region: remote.id,
          }
          list.push(entry)
          cardCache.set(fullSlug, { name, access: 'public', owner: null, ...(icon ? { icon } : {}), ...(banner ? { banner } : {}) })
        }
        dirCache.set(remote.id, { at: Date.now(), items: list })
        return list
      } catch {
        return cached?.items ?? []
      } finally {
        inFlightDir.delete(remote.id)
      }
    })()
    inFlightDir.set(remote.id, run)
    return run
  }

  /**
   * Fetch public directory listings from every remote regional host using stale-while-revalidate:
   * - Fresh (< 30 s): returns cached items immediately.
   * - Stale (< 5 min): returns cached items immediately (< 1 ms) and refreshes asynchronously in the background.
   * - Cold or expired (>= 5 min): awaits a single-flight fetch (3 s timeout).
   */
  const remoteDirectory = async (opts?: { fresh?: boolean }): Promise<RemoteDirectoryEntry[]> => {
    if (remoteEntries.length === 0) return []
    const now = Date.now()
    const batches = await Promise.all(remoteEntries.map(async (remote): Promise<RemoteDirectoryEntry[]> => {
      const cached = dirCache.get(remote.id)
      if (!opts?.fresh && cached) {
        const age = now - cached.at
        if (age < DIR_CACHE_MS) return cached.items
        if (age < DIR_MAX_STALE_MS) {
          void refreshRemoteDirectory(remote)
          return cached.items
        }
      }
      return refreshRemoteDirectory(remote)
    }))
    return batches.flat()
  }

  // Pre-warm remote regional directories asynchronously on boot so the first /api/places request never blocks.
  if (remoteEntries.length > 0) {
    queueMicrotask(() => {
      for (const remote of remoteEntries) void refreshRemoteDirectory(remote)
    })
  }

  /** Fetch live CPU/RAM/disk/user telemetry from every configured remote regional place host (fail-safe when offline). */
  const remoteNodeStats = async (force = false): Promise<HostNodeStatus[]> => {
    if (remoteEntries.length === 0) return []
    const now = Date.now()
    if (!force && statsCache && now - statsCache.at < STATS_CACHE_MS) return statsCache.items
    const items = await Promise.all(remoteEntries.map(async (remote): Promise<HostNodeStatus> => {
      const t0 = Date.now()
      const down = (checkedAt: number): HostNodeStatus => ({
        id: remote.id,
        label: remote.label,
        domain: remote.domain,
        role: 'regional',
        local: false,
        up: false,
        latencyMs: null,
        cpuPct: null,
        cpuCores: 0,
        loadAvg: null,
        ramUsedMb: null,
        ramTotalMb: null,
        ramPct: null,
        diskUsedGb: null,
        diskTotalGb: null,
        diskPct: null,
        rssMb: null,
        heapMb: null,
        lagMs: null,
        files: null,
        uptimeSec: null,
        platform: '',
        arch: '',
        users: 0,
        voice: 0,
        streaming: 0,
        placesOpen: 0,
        placesTotal: 0,
        checkedAt,
        history: [],
      })
      if (!remote.apiUrl || !remote.secret) return down(Date.now())
      try {
        const res = await fetch(`${remote.apiUrl}/api/internal/node-stats`, {
          headers: { authorization: `Bearer ${remote.secret}`, host: `new.${remote.domain}` },
          signal: AbortSignal.timeout(2500),
        })
        const checkedAt = Date.now()
        if (!res.ok) return down(checkedAt)
        const data = await res.json().catch(() => null) as { host?: Partial<HostNodeStatus> } | null
        const h = data?.host
        if (!h || typeof h !== 'object') return down(checkedAt)
        return {
          ...down(checkedAt),
          ...h,
          id: remote.id,
          label: remote.label,
          domain: remote.domain,
          role: 'regional',
          local: false,
          up: true,
          latencyMs: Math.max(1, checkedAt - t0),
          checkedAt,
          history: Array.isArray(h.history) ? h.history.slice(-60) : [],
        }
      } catch {
        return down(Date.now())
      }
    }))
    statsCache = { at: Date.now(), items }
    return items
  }

  /** Lookup a cached card for a remote regional slug (`<localSlug>.<subDomain>`). */
  const cachedCard = (slug: string): RemotePlaceCard | null => cardCache.get(slug.toLowerCase()) ?? null

  /** Fetch and cache a remote place card via S2S `GET /api/internal/places/<localSlug>` when not yet in cache. */
  const fetchRemoteCard = async (slug: string): Promise<RemotePlaceCard | null> => {
    const clean = slug.trim().toLowerCase()
    const hit = cardCache.get(clean)
    if (hit) return hit
    const dot = clean.indexOf('.')
    if (dot <= 0) return null
    const localSlug = clean.slice(0, dot)
    const suffix = `${clean.slice(dot + 1)}.${primaryDomain}`
    const remote = remoteEntries.find((e) => e.domain === suffix)
    if (!remote?.apiUrl || !remote.secret) return null
    try {
      const res = await fetch(`${remote.apiUrl}/api/internal/places/${encodeURIComponent(localSlug)}`, {
        headers: { authorization: `Bearer ${remote.secret}`, host: `new.${remote.domain}` },
        signal: AbortSignal.timeout(3000),
      })
      if (!res.ok) return null
      const data = await res.json().catch(() => null) as Record<string, unknown> | null
      if (!data || typeof data.name !== 'string') return null
      const card: RemotePlaceCard = {
        name: data.name,
        access: data.access === 'public' ? 'public' : 'private',
        owner: typeof data.owner === 'string' ? data.owner : null,
        ...(typeof data.icon === 'string' && data.icon ? { icon: data.icon } : {}),
        ...(typeof data.banner === 'string' && data.banner ? { banner: data.banner } : {}),
      }
      cardCache.set(clean, card)
      if (cardCache.size > 10_000) cardCache.clear()
      return card
    } catch {
      return null
    }
  }

  return {
    primary: primaryEntry,
    remotes: remoteEntries,
    regions: advertisedRegions,
    pickHost,
    createRemote,
    remoteDirectory,
    remoteNodeStats,
    cachedCard,
    fetchRemoteCard,
    compositeSlug,
  }
}

export type PlaceHostRouter = ReturnType<typeof openPlaceHostRouter>
