import { appError, CRASH_WHERE_TAGS, serverError } from '../../services/zenhook'
import type { Host, Hosted } from '../types'
import { readBoundedText } from './body'
import { signedInTo } from './signed-in'

const SAFE_WHERE_RE = /^[a-z0-9_.-]{1,40}$/i
const SAFE_SYSTEM_RE = /^[a-z0-9_.-]{1,32}$/i
const SAFE_VERSION_RE = /^[a-z0-9_.-]{1,24}$/i
const SAFE_DEVICE_RE = /^[a-z0-9_.-]{8,64}$/i
const PLACE_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const CAPACITOR_ORIGINS = new Set(['https://localhost', 'capacitor://localhost'])
const REPORT_RATE_WINDOW_MS = 600_000
const REPORT_RATE_MAX_PER_IP = 10
const REPORT_RATE_MAX_KEYS = 4000

/**
 * Validate browser `Origin` for `/api/report`:
 * - Empty `Origin` (native Rust desktop client / non-browser) is allowed.
 * - Browser requests must originate from `allowedOrigins`, Capacitor shells, or `https://<slug>.<domain>`.
 */
export function isAllowedReportOrigin(
  origin: string,
  allowedOrigins: ReadonlySet<string>,
  domain: string,
): boolean {
  if (!origin) return true
  if (allowedOrigins.has(origin) || CAPACITOR_ORIGINS.has(origin)) return true
  if (!domain) return false
  try {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'https:' || parsed.port) return false
    const host = parsed.hostname.toLowerCase()
    const base = domain.toLowerCase()
    if (host === base) return true
    if (!host.endsWith(`.${base}`)) return false
    const sub = host.slice(0, -(base.length + 1))
    return PLACE_LABEL_RE.test(sub)
  } catch {
    return false
  }
}

export interface ParsedScreenErrorReport {
  where: string
  message: string
  version: string
  system: string
  device?: string
}

export function parseScreenErrorReport(raw: string): ParsedScreenErrorReport | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const rec = parsed as Record<string, unknown>
  if (typeof rec.where !== 'string' || typeof rec.message !== 'string') return null
  const where = rec.where.trim()
  if (!SAFE_WHERE_RE.test(where)) return null
  const message = rec.message.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 400)
  if (message.length < 4) return null
  const rawVersion = typeof rec.version === 'string' ? rec.version.trim() : ''
  const version = SAFE_VERSION_RE.test(rawVersion) ? rawVersion : ''
  const rawSystem = typeof rec.system === 'string' ? rec.system.trim() : ''
  const system = SAFE_SYSTEM_RE.test(rawSystem) ? rawSystem : 'unknown'
  const rawDevice = typeof rec.device === 'string' ? rec.device.trim() : ''
  const device = SAFE_DEVICE_RE.test(rawDevice) ? rawDevice : undefined
  return {
    where,
    message,
    version,
    system,
    ...(device ? { device } : {}),
  }
}

/** Collapse IPv6 clients to their /64 prefix so one host rotating interface IDs cannot fill the rate map. */
export function reportRateKey(ip: string): string {
  const clean = ip.trim().toLowerCase()
  if (!clean) return 'unknown'
  if (clean.startsWith('::ffff:')) return clean.slice(7)
  if (!clean.includes(':')) return clean
  const [head, tail = ''] = clean.split('::')
  const left = head ? head.split(':').filter(Boolean) : []
  const right = tail ? tail.split(':').filter(Boolean) : []
  const fill = clean.includes('::') ? Math.max(0, 8 - left.length - right.length) : 0
  const full = [...left, ...Array(fill).fill('0'), ...right].slice(0, 4)
  return full.map((part) => part.padStart(4, '0')).join(':') + '::/64'
}

function normalizeReportSystemForSteps(system: string): string {
  const s = system.trim().toLowerCase()
  if (s.startsWith('rust-windows') || s === 'win32' || s === 'native-win32') return 'native-win32'
  if (s.startsWith('rust-macos') || s.startsWith('rust-darwin') || s === 'darwin' || s === 'native-darwin') return 'native-darwin'
  if (s.startsWith('rust-linux') || s === 'linux' || s === 'native-linux') return 'native-linux'
  if (s.startsWith('ios')) return 'ios'
  if (s.startsWith('android')) return 'android'
  if (s === 'web') return 'web'
  return 'other'
}

/** What an app tells of itself: an error on a screen, a feature used, a call that sounded wrong. */
export const telemetryAnswers = (
  host: Host,
  hosted: Hosted,
  reportSink: (...args: Parameters<typeof appError>) => boolean | void = appError,
) => {
  const { steps, audioIncidents, allowedOrigins } = host
  const signedIn = signedInTo(host, hosted)
  const telemetryRate = new Map<string, { at: number; count: number; inFlight: number }>()
  const anonTelemetryRate = new Map<string, { at: number; count: number }>()
  const reportRate = new Map<string, { at: number; count: number }>()
  const crashReportRate = new Map<string, { at: number; count: number }>()

  function takeRateSlot(map: Map<string, { at: number; count: number }>, ip: string, now: number): boolean {
    const key = reportRateKey(ip)
    const bucket = map.get(key)
    if (!bucket) {
      if (map.size >= REPORT_RATE_MAX_KEYS) {
        for (const [k, v] of map) {
          if (now - v.at > REPORT_RATE_WINDOW_MS) map.delete(k)
        }
      }
      if (map.size >= REPORT_RATE_MAX_KEYS) return false
      map.set(key, { at: now, count: 1 })
      return true
    }
    if (now - bucket.at > REPORT_RATE_WINDOW_MS) {
      bucket.at = now
      bucket.count = 1
      return true
    }
    if (bucket.count >= REPORT_RATE_MAX_PER_IP) return false
    bucket.count += 1
    return true
  }

  async function screenError(request: Request, clientIp = ''): Promise<Response> {
    const reqOrigin = request.headers.get('origin')?.trim() ?? ''
    if (!isAllowedReportOrigin(reqOrigin, allowedOrigins, hosted.domain)) {
      return new Response(null, { status: 403, headers: { 'Cache-Control': 'no-store' } })
    }
    const headers: Record<string, string> = { 'Cache-Control': 'no-store' }
    if (reqOrigin) {
      headers['Access-Control-Allow-Origin'] = reqOrigin
      headers['Vary'] = 'Origin'
    }
    const text = await readBoundedText(request, 4096, 2000).catch(() => null)
    if (text && text.length < 4000) {
      const report = parseScreenErrorReport(text)
      if (report) {
        const isCrash = CRASH_WHERE_TAGS.has(report.where)
        const now = Date.now()
        if (!takeRateSlot(isCrash ? crashReportRate : reportRate, clientIp, now)) {
          return new Response(null, { status: 204, headers })
        }
        if (isCrash) {
          steps?.telemetry('app_crash', normalizeReportSystemForSteps(report.system), report.where, now)
        }
        let recorded: import('../../admin/extension').AdminIncidentResult | null | undefined
        try {
          recorded = host.admin?.extension?.recordIncident?.({ ...report, clientIp, now })
        } catch (err) {
          void serverError('incidents.record', err)
        }
        reportSink(
          report,
          recorded
            ? {
                fingerprint: recorded.fingerprint,
                stream: recorded.stream,
                status: recorded.status,
                liveVersion: recorded.liveVersion,
                uniqueDevices: recorded.uniqueDevices,
                occurrences: recorded.occurrences,
                regressed: recorded.needsRegressionAlert,
                resolvedVersion: recorded.resolvedVersion || undefined,
                onDelivered:
                  recorded.needsRegressionAlert && recorded.normalizedVersion
                    ? () => {
                        try {
                          host.admin?.extension?.markRegressionNotified?.(recorded!.fingerprint, recorded!.normalizedVersion)
                        } catch (err) {
                          void serverError('incidents.notify', err)
                        }
                      }
                    : undefined,
              }
            : undefined,
        )
      }
    }
    return new Response(null, { status: 204, headers })
  }
  async function telemetry(request: Request, clientIp = ''): Promise<Response> {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Max-Age': '86400' } })
    }
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: cors })
    const claim = await signedIn(request)
    const now = Date.now()
    if (!claim) {
      // Pre-auth invite link opens (`ux_invite_funnel:opened`) come from visitors before sign-up.
      // Strictly gate by Origin allowlist + per-IP /64 rate cap; refuse every other event with 403 auth.
      const reqOrigin = request.headers.get('origin')?.trim() ?? ''
      if (!isAllowedReportOrigin(reqOrigin, allowedOrigins, hosted.domain)) {
        return Response.json({ error: 'auth' }, { status: 403, headers: { 'Cache-Control': 'no-store' } })
      }
      const raw = await readBoundedText(request, 1024, 2000).catch(() => null)
      if (!raw) return Response.json({ error: 'auth' }, { status: 403, headers: cors })
      try {
        const ev = JSON.parse(raw) as Record<string, unknown>
        if (ev.event === 'ux_invite_funnel' && ev.detail === 'opened') {
          const anonHeaders: Record<string, string> = { 'Cache-Control': 'no-store' }
          if (reqOrigin) {
            anonHeaders['Access-Control-Allow-Origin'] = reqOrigin
            anonHeaders['Vary'] = 'Origin'
          }
          if (takeRateSlot(anonTelemetryRate, clientIp, now)) {
            steps?.telemetry(
              'ux_invite_funnel',
              typeof ev.system === 'string' ? ev.system : 'other',
              'opened',
              now,
            )
          }
          return new Response(null, { status: 204, headers: anonHeaders })
        }
      } catch { /* fall through to auth refusal */ }
      return Response.json({ error: 'auth' }, { status: 403, headers: cors })
    }
    let bucket = telemetryRate.get(claim.account)
    if (!bucket) {
      if (telemetryRate.size >= 4000) {
        for (const [k, v] of telemetryRate) {
          if (now - v.at > 600_000 && v.inFlight <= 0) telemetryRate.delete(k)
        }
      }
      if (telemetryRate.size >= 4000) {
        return new Response(null, { status: 204, headers: cors })
      }
      bucket = { at: now, count: 1, inFlight: 0 }
      telemetryRate.set(claim.account, bucket)
    } else if (bucket.inFlight >= 2) {
      return new Response(null, { status: 204, headers: cors })
    } else if (now - bucket.at > 600_000) {
      // Reset window in place so active inFlight counters from prior readers are never orphaned.
      bucket.at = now
      bucket.count = 1
    } else if (bucket.count >= 30) {
      return new Response(null, { status: 204, headers: cors })
    } else {
      bucket.count += 1
    }
    bucket.inFlight += 1
    let text: string | null = null
    try {
      text = await readBoundedText(request, 1024, 2000).catch(() => null)
    } finally {
      bucket.inFlight = Math.max(0, bucket.inFlight - 1)
    }
    if (text && text.length > 0) {
      try {
        const ev = JSON.parse(text) as Record<string, unknown>
        const eventName = typeof ev.event === 'string' ? ev.event : ''
        if (eventName === 'ux_invite_funnel' && host.internal?.has(claim.account)) {
          return new Response(null, { status: 204, headers: cors })
        }
        steps?.telemetry(
          eventName,
          typeof ev.system === 'string' ? ev.system : 'other',
          typeof ev.detail === 'string' ? ev.detail : '',
          now,
        )
      } catch { /* ignore malformed telemetry */ }
    }
    return new Response(null, { status: 204, headers: cors })
  }
  async function audioIncident(request: Request): Promise<Response> {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Cache-Control': 'no-store',
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    if (request.method !== 'POST') return Response.json({ error: 'method' }, { status: 405, headers: cors })
    const claim = await signedIn(request)
    if (!claim) {
      return Response.json({ error: 'auth' }, { status: 403, headers: cors })
    }
    const maxBytes = 40 * 1024
    const declaredLen = Number(request.headers.get('content-length') ?? 0)
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      return Response.json({ error: 'too_large' }, { status: 413, headers: cors })
    }
    const raw = await readBoundedText(request, maxBytes, 5000).catch(() => null)
    if (raw === null) return Response.json({ error: 'too_large' }, { status: 413, headers: cors })
    let body: Record<string, unknown>
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return Response.json({ error: 'bad_json' }, { status: 400, headers: cors })
      }
      body = parsed as Record<string, unknown>
    } catch {
      return Response.json({ error: 'bad_json' }, { status: 400, headers: cors })
    }
    const kind = typeof body.kind === 'string' ? body.kind.trim() : ''
    if (!kind) return Response.json({ error: 'bad_kind' }, { status: 400, headers: cors })
    const result = audioIncidents.recordAndForward({
      account: claim.account,
      authorName: claim.name || claim.account,
      kind,
      detail: typeof body.detail === 'string' ? body.detail : '',
      platform: typeof body.platform === 'string' ? body.platform : '',
      version: typeof body.version === 'string' ? body.version : '',
      view: typeof body.view === 'string' ? body.view : '',
      diagnostics: typeof body.diagnostics === 'string' ? body.diagnostics : '',
    })
    return Response.json({ ok: true, id: result.id, forwarded: result.forwarded, deduped: result.deduped }, { status: 200, headers: cors })
  }

  return { screenError, telemetry, audioIncident }
}
