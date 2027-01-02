import { hostname } from 'node:os'
import { createHash } from 'node:crypto'
import { isIPv6 } from 'node:net'

/**
 * A line to whoever runs the server when something they would want to know happens: posted to
 * a Zenhook channel (zenhook.dev), which rings a phone or a desk. Without ZENHOOK_URL nothing
 * is sent, and a send that fails never breaks what it tells about.
 */
interface Line {
  /** The same words for the same kind of event: Zenhook groups by them. What changes goes below. */
  title: string
  emoji: string
  level: 'info' | 'success' | 'warning' | 'error'
  message: string
  fields?: Record<string, string>
  linkUrl?: string
  linkText?: string
  source?: string
  collapseKey?: string
}

function prettyPlatform(system: string): string {
  const s = String(system ?? '').trim().toLowerCase()
  if (!s) return 'App'
  if (s.includes('ios') || s.includes('iphone') || s.includes('ipad')) return 'iOS'
  if (s.includes('android')) return 'Android'
  if (s.includes('windows') || s.includes('win32')) return 'Windows'
  if (s.includes('macos') || s.includes('darwin')) return 'macOS'
  if (s.includes('linux')) return 'Linux'
  if (s.includes('web') || s.includes('browser') || s.includes('chrome') || s.includes('safari') || s.includes('firefox')) return 'Web'
  return system
}

const LIVE_ZENHOOK_RE = /^https?:\/\/(?:[^/]+\.)?zenhook\.dev\b/i
const adminLinkUrl = (): string | undefined => {
  const extHost = (process.env.ROOFTOP_ADMIN_EXTENSION_HOST ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  if (extHost) return `https://${extHost}`
  const base = (process.env.ROOFTOP_URL ?? '').trim().replace(/\/+$/, '')
  return base ? `${base}/admin` : undefined
}
const nodesLinkUrl = (): string | undefined => {
  const base = adminLinkUrl()
  return base ? `${base}/#nodes` : undefined
}
const isTestEnv = (): boolean => process.env.NODE_ENV === 'test' || process.env.BUN_ENV === 'test'

async function send(line: Line, url = process.env.ZENHOOK_URL): Promise<boolean> {
  if (!url) return false
  if (isTestEnv() && LIVE_ZENHOOK_RE.test(url)) return false
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        source: 'rooftop-server',
        ...line,
        fields: line.fields ? Object.entries(line.fields).map(([label, value]) => ({ label, value })) : undefined,
      }),
      signal: AbortSignal.timeout(5000),
    })
    return res.ok
  } catch {
    /* an alert that can break what it watches is worse than none */
    return false
  }
}

/** Someone created a place on a server that hosts them. */
export const placeCreated = (called: string, address: string, count: number, most: number): void => {
  void send({ title: 'Rooftop · Place created', emoji: '💠', level: 'success', message: called, fields: { Product: 'Rooftop', Address: address, Places: `${count} of ${most}` }, linkUrl: address, linkText: 'Open' })
}

const CAPACITY_THRESHOLDS = [80, 90, 95, 100] as const
const CAPACITY_COOLDOWN_MS = 12 * 3_600_000
const capacityAlertAt = new Map<string, number>()

/**
 * Pure threshold classifier for hosted place capacity: returns the highest crossed band
 * (`80`, `90`, `95`, or `100`) or `null` when below 80% or when `most <= 0`.
 */
export const placesCapacityBand = (count: number, most: number): 80 | 90 | 95 | 100 | null => {
  if (!Number.isFinite(most) || most <= 0 || !Number.isFinite(count) || count < 0) return null
  const pct = (count * 100) / most
  let band: 80 | 90 | 95 | 100 | null = null
  for (const t of CAPACITY_THRESHOLDS) if (pct >= t) band = t
  return band
}

/**
 * Deduplicated capacity alert whenever a hosted node crosses 80% / 90% / 95% / 100% of `ROOFTOP_PLACES_MOST`.
 * Returns the crossed threshold band when an alert was dispatched, or `null` when below threshold or in cooldown.
 */
export const placesCapacityWarning = (
  hostDomain: string,
  count: number,
  most: number,
  opts?: { url?: string; now?: number },
): 80 | 90 | 95 | 100 | null => {
  const band = placesCapacityBand(count, most)
  if (!band) return null
  const hostKey = (hostDomain || 'host').trim().toLowerCase()
  const key = `${hostKey}:${band}`
  const now = opts?.now ?? Date.now()
  if (now - (capacityAlertAt.get(key) ?? 0) < CAPACITY_COOLDOWN_MS) return null
  if (capacityAlertAt.size > 200) capacityAlertAt.clear()
  capacityAlertAt.set(key, now)
  const pct = Math.min(100, Math.round((count * 100) / most))
  const critical = band >= 95
  void send(
    {
      title: critical ? 'Rooftop · Server capacity critical' : 'Rooftop · Server capacity warning',
      emoji: critical ? '🚨' : '⚠️',
      level: critical ? 'error' : 'warning',
      collapseKey: `places-cap:${hostKey}`,
      message: `${hostKey} is at ${count}/${most} places (${pct}%). Raise ROOFTOP_PLACES_MOST or add a regional host before creations block.`,
      fields: {
        Product: 'Rooftop',
        Host: hostKey,
        Places: `${count} of ${most} (${pct}%)`,
        Threshold: `${band}%`,
      },
      linkUrl: adminLinkUrl(),
      linkText: 'Admin',
    },
    opts?.url ?? (process.env.ZENHOOK_ERRORS_URL || process.env.ZENHOOK_URL),
  )
  return band
}

/** Test hook to reset in-memory capacity alert deduplication state. */
export const _resetPlacesCapacityAlerts = (): void => { capacityAlertAt.clear() }

/** A second person came into a place: it is a group's now, which is what it was created for. */
export const friendJoined = (called: string, address: string, withOne: number, created: number): void => {
  void send({ title: 'Rooftop · Friend joined', emoji: '🤝', level: 'success', message: called, fields: { Product: 'Rooftop', Address: address, 'Places with a friend': `${withOne} of ${created}` }, linkUrl: address, linkText: 'Open' })
}

/** Two people were in a call together in a place, for the first time. */
export const firstCall = (called: string, address: string, withOne: number, created: number): void => {
  void send({ title: 'Rooftop · First call', emoji: '🎧', level: 'success', message: called, fields: { Product: 'Rooftop', Address: address, 'Places with a call': `${withOne} of ${created}` }, linkUrl: address, linkText: 'Open' })
}

/**
 * Trust & safety report: routes to the safety/errors channel without exposing reporter/target
 * pseudonyms or raw abusive text on phone lock screens or third-party push relays.
 * Low-trust reports (brand-new account <24h, profile-only with no message/media) are still
 * stored in reports.db for store compliance, but downgraded from immediate `error` alerts.
 */
export const reported = (
  report: { id: number; why: string; byName: string; aboutName: string; place: string; text: string; files: string[] },
  opts?: { lowTrust?: boolean; lowTrustReason?: string; burstReporters?: number },
): void => {
  const where = report.place || 'hub'
  const media = report.files.length ? ` (${report.files.length} file(s))` : ''
  const lowTrust = opts?.lowTrust === true
  const trustLabel = opts?.lowTrustReason ?? 'New account (<24h), profile-only (no message/media)'
  const burst = typeof opts?.burstReporters === 'number' && opts.burstReporters >= 2 ? opts.burstReporters : 0
  const level: Line['level'] = lowTrust
    ? (report.why === 'child' ? 'warning' : 'info')
    : (report.why === 'child' ? 'error' : 'warning')
  const trustSuffix = lowTrust ? ` [${trustLabel}]` : ''
  const burstSuffix = burst ? ` [${burst} reporters in 10m]` : ''
  void send(
    {
      title: burst ? 'Rooftop · Target report burst' : lowTrust ? 'Rooftop · Low-trust report' : 'Rooftop · User report',
      emoji: burst ? '🚨' : lowTrust ? '⚠️' : '🚩',
      level,
      message: `[${report.why}] Report #${report.id} filed in ${where}${media}${trustSuffix}${burstSuffix}. Open admin to review.`,
      fields: {
        Product: 'Rooftop',
        Category: report.why,
        'Report ID': String(report.id),
        Where: where,
        ...(lowTrust ? { Trust: trustLabel } : {}),
        ...(burst ? { Burst: `${burst} distinct reporters on same target in 10 min` } : {}),
        Act: `rooftop reports ${report.id} remove | bar | close | abuse`,
      },
      linkUrl: adminLinkUrl(),
      linkText: 'Review',
    },
    process.env.ZENHOOK_SAFETY_URL || process.env.ZENHOOK_ERRORS_URL || process.env.ZENHOOK_URL,
  )
}

const safetyAlertAt = new Map<string, number>()

/**
 * Automated Auto-Guard safety containment alert (privacy-safe: metadata only, zero raw abusive text
 * or account PII on lock screens, deduped 10 min per place/category/action).
 */
export const safetyAction = (info: { place: string; category: string; action: string; source: 'local' | 'llm' | 'raid' }): void => {
  const key = `${info.place}|${info.category}|${info.action}`
  const now = Date.now()
  if (now - (safetyAlertAt.get(key) ?? 0) < 600_000) return
  if (safetyAlertAt.size > 300) safetyAlertAt.clear()
  safetyAlertAt.set(key, now)
  const where = info.place || 'hub'
  void send(
    {
      title: 'Rooftop · Auto-Guard',
      emoji: info.source === 'raid' ? '🚨' : '🛡️',
      level: info.category === 'self_harm' || info.category === 'raid_shield' ? 'error' : 'warning',
      message: `[${info.category}] ${info.action} (${info.source}) in ${where}. Open admin to review.`,
      fields: {
        Product: 'Rooftop',
        Category: info.category,
        Action: info.action,
        Source: info.source,
        Where: where,
      },
      linkUrl: adminLinkUrl(),
      linkText: 'Admin',
    },
    process.env.ZENHOOK_SAFETY_URL || process.env.ZENHOOK_ERRORS_URL || process.env.ZENHOOK_URL,
  )
}

/** Deterministic daily digest for the previous UTC day: always sent once a day, warning on zero-activity anomalies. */
export const dayNumbers = (
  day: string,
  message: string,
  numbers: Record<string, number | string>,
  level: 'info' | 'warning' = 'info',
): void => {
  void send({
    title: 'Rooftop · Daily digest',
    emoji: level === 'warning' ? '⚠️' : '📈',
    level,
    message,
    fields: {
      Product: 'Rooftop',
      'Day (UTC)': day,
      ...Object.fromEntries(Object.entries(numbers).map(([step, count]) => [step[0]!.toUpperCase() + step.slice(1), String(count)])),
    },
    linkUrl: adminLinkUrl(),
    linkText: 'Admin',
  })
}

export interface DesktopClientAlert {
  kind: 'migrated_to_rust' | 'first_rust' | 'still_electron' | 'back_to_electron'
  name: string
  engine: 'rust' | 'electron'
  os: string
  version: string
  prevEngine?: string
  prevVersion?: string
  rust: number
  electron: number
  total: number
  pct: number
  remainingElectron: string[]
}

// ---- what broke, in its own channel: once an hour for each kind of break, so a loop of errors is one line and not a flood

const saidAt = new Map<string, number>()
function fresh(what: string): boolean {
  const now = Date.now()
  if (now - (saidAt.get(what) ?? 0) < 3_600_000) return false
  if (saidAt.size > 500) saidAt.clear()
  saidAt.set(what, now)
  return true
}
const plain = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 400)

export const serverError = async (where: string, error: unknown): Promise<void> => {
  const detail = plain(error)
  if (fresh(`server ${where} ${detail}`)) {
    await send(
      { title: 'Rooftop · Server error', emoji: '🔴', level: 'error', message: `${where}: ${detail}`.slice(0, 400), fields: { Product: 'Rooftop', Where: where }, linkUrl: adminLinkUrl(), linkText: 'Admin' },
      process.env.ZENHOOK_ERRORS_URL,
    )
  }
}

/** How long ago, in the largest unit that says something. */
const lasted = (since: number): string => {
  const minutes = Math.round((Date.now() - since) / 60_000)
  return minutes < 1 ? 'under a minute' : minutes < 120 ? `${minutes} min` : `${Math.round(minutes / 60)} h`
}

/**
 * The antivirus cannot be reached, so every upload is refused. Its title and the one of its return end in « outage » and
 * « back online » on the same words: that pair is how an alert reader knows one closes the other. Said when it starts,
 * then once an hour while it lasts (files/scan-watch.ts).
 */
export const uploadsBlocked = async (info: { node: string; endpoint: string; failure: string; since: number; refused: number; todo: string }): Promise<void> => {
  await send(
    {
      title: 'Rooftop · File uploads outage',
      emoji: '🔴',
      level: 'error',
      message: `Uploads blocked: antivirus unreachable. ${info.todo}`.slice(0, 600),
      fields: {
        Product: 'Rooftop',
        Node: info.node,
        Endpoint: `ROOFTOP_CLAMD=${info.endpoint}`,
        Failure: info.failure.slice(0, 200),
        Since: `${new Date(info.since).toISOString().slice(0, 16).replace('T', ' ')} UTC (${lasted(info.since)})`,
        'Uploads refused': info.refused ? String(info.refused) : '0, found before any upload',
      },
    },
    process.env.ZENHOOK_ERRORS_URL,
  )
}

/** The antivirus answers again: uploads go through. */
export const uploadsBack = async (info: { node: string; endpoint: string; since: number; refused: number }): Promise<void> => {
  await send(
    {
      title: 'Rooftop · File uploads back online',
      emoji: '🟢',
      level: 'success',
      message: 'Uploads back: antivirus reachable.',
      fields: { Product: 'Rooftop', Node: info.node, Endpoint: `ROOFTOP_CLAMD=${info.endpoint}`, 'Down for': lasted(info.since), 'Uploads refused': String(info.refused) },
    },
    process.env.ZENHOOK_ERRORS_URL,
  )
}

/** The media server fell: nobody can talk until it is back, and it is being started again. */
export const callsStopped = (said: string): void => {
  if (fresh('calls')) {
    void send(
      { title: 'Rooftop · Calls stopped', emoji: '🔇', level: 'error', message: said.slice(-400) || 'The media server stopped by itself.', fields: { Product: 'Rooftop' }, linkUrl: adminLinkUrl(), linkText: 'Admin' },
      process.env.ZENHOOK_ERRORS_URL,
    )
  }
}

/** What `host/cut-watch.ts` watches, and how it is said. « outage » and « back online » on the same words: one closes the other. */
export type Incident = 'server' | 'connections' | 'frozen' | 'calls' | 'messages' | 'doorkeeper'
const INCIDENTS: Record<Incident, { title: string; emoji: string; level: 'error' | 'warning'; cost: (count: number) => string }> = {
  server: { title: 'Rooftop · Server', emoji: '🔴', level: 'error', cost: () => 'The server stopped without being asked, and started again' },
  connections: { title: 'Rooftop · Connections', emoji: '✂️', level: 'error', cost: (count) => `${count} connections were cut` },
  frozen: { title: 'Rooftop · Frozen connections', emoji: '🧊', level: 'error', cost: (count) => `${count} ${count === 1 ? 'app looks' : 'apps look'} connected and receive nothing` },
  calls: { title: 'Rooftop · Calls', emoji: '🔇', level: 'error', cost: (count) => `${count} people lost their call, with their app still connected` },
  messages: { title: 'Rooftop · Messages', emoji: '✉️', level: 'warning', cost: (count) => `${count} people had messages refused for coming too fast` },
  doorkeeper: { title: 'Rooftop · Doorkeeper', emoji: '🚪', level: 'warning', cost: () => 'Nobody is cut yet, but the next update would cut everyone' },
}
const cutUrl = (): string | undefined => process.env.ZENHOOK_ERRORS_URL || process.env.ZENHOOK_URL

export const incidentSaid = (kind: Incident, info: { since: number; count: number; cause: string }): void => {
  const { title, emoji, level, cost } = INCIDENTS[kind]
  void send({ title: `${title} outage`, emoji, level, collapseKey: `cut:${kind}:${hostname()}`, message: `${cost(info.count)}. ${info.cause}`, fields: { Product: 'Rooftop', Host: hostname(), Cause: info.cause, Since: `${new Date(info.since).toISOString().slice(0, 16).replace('T', ' ')} UTC` }, linkUrl: nodesLinkUrl(), linkText: 'Nodes' }, cutUrl())
}
export const incidentOver = (kind: Incident, info: { since: number; last: number; count: number }): void => {
  const { title, cost } = INCIDENTS[kind]
  const minutes = Math.round((info.last - info.since) / 60_000)
  void send({ title: `${title} back online`, emoji: '🟢', level: 'success', collapseKey: `cut:${kind}:${hostname()}`, message: kind === 'server' || kind === 'doorkeeper' ? 'Over, nothing more for two minutes.' : `Over, nothing more for two minutes. In all: ${cost(info.count)}.`, fields: { Product: 'Rooftop', Host: hostname(), Lasted: minutes < 1 ? 'under a minute' : `${minutes} min` } }, cutUrl())
}

/** A phone could not be reached, for another reason than the app having left it. */
export const pushFailed = (platform: string, why: string): void => {
  if (fresh(`push ${platform} ${why}`)) {
    void send(
      { title: 'Rooftop · Push failed', emoji: '📵', level: 'error', message: `${platform}: ${why}`.slice(0, 300), fields: { Product: 'Rooftop', System: platform } },
      process.env.ZENHOOK_ERRORS_URL,
    )
  }
}

const TRANSIENT_CLIENT_NETWORK = /\b(?:net::)?ERR_(?:NETWORK_CHANGED|INTERNET_DISCONNECTED|CONNECTION_CLOSED|CONNECTION_RESET|CONNECTION_TIMED_OUT|CONNECTION_REFUSED|TIMED_OUT|NAME_NOT_RESOLVED|ADDRESS_UNREACHABLE|ABORTED)\b/
const TRANSIENT_IOS_NETWORK = /\b(?:NSURLErrorDomain\((?:-999|-1001|-1003|-1004|-1005|-1006|-1009|-1018|-1020)\)|NSURLErrorDomain\s+Code=(?:-999|-1001|-1003|-1004|-1005|-1006|-1009|-1020)|NSPOSIXErrorDomain\((?:50|51|53|54|57|60|61|64|65)\))\b|internet connection appears to be offline|network connection was lost|the request timed out|remote notifications are not supported in the simulator/i
const TRANSIENT_RUST_WS_NETWORK = /\b(?:timeout home ws|timeout connexion|ping timeout|timed out|failed to lookup address|no such host|temporary failure in name resolution|network is unreachable|host is unreachable|connection reset|connection aborted|broken pipe|tls handshake eof|unexpected eof|connection closed before message completed|os error (?:11001|10051|10054|10060|10065))\b/i
/** An upload refused because the antivirus is away: the server says it once itself, not each phone. */
const UNCHECKED_UPLOAD = /antivirus[ _]unavailable|scan_unavailable/i
const NON_FAULT_AUDIO_MIC = /^mic_open_failed:\s*(?:$|missing|denied|busy|audio_service|failed to get audio client:.*(?:0x80070424|0x88890010|-2147023836|-2004287472|service does not exist|n'?existe pas en tant que service|service sp\S*\s*cifi))/i
const NON_FAULT_AUDIO_OUTPUT = /no audio output device|the requested audio device is not available|(?:0x80070424|0x88890010|0x88890004|0x8889000A|-2147023836|-2004287472|-2004287484|-2004287478|\bAUDCLNT_E_DEVICE_INVALIDATED|\bAUDCLNT_E_DEVICE_IN_USE)\b/i
const IDLE_NON_FAULT_AUDIO_OUTPUT = /\bin_call=false\b.*(?:\bdefault_config\b|\bnot available\b|\bdisconnected\b|\bno longer valid\b)/i
const LEGACY_IDLE_STALL_AUDIO_OUTPUT = /\b(?:output_stream_error|output_flapping)\b.*\bin_call=false\b.*\bstalled:/i
const LEGACY_NON_FAULT_AUDIO_OUTPUT = /The stream configuration is no longer valid|\bdefault_config\b/i
const LEGACY_NON_FAULT_UPDATER_FINALIZE = /^download:\s*finalize update artifact$/i
const SUSTAINED_AUDIO_OUTPUT_FAULT = /\b(?:flapping|stalled|xrun_burst)\b|\bin_call=true\b/i
const NON_FAULT_LIVEKIT_PERMISSION = /\bNOT_ALLOWED\b|no permission to publish/i
const LIVEKIT_PERMISSION_SOURCES = new Set(['livekit_media', 'stream_publish', 'voice_web', 'stream_web'])
const clientMajorVersion = (version: string): number | null => {
  const m = /^\s*v?(\d+)/i.exec(version)
  return m ? Number(m[1]) : null
}

export type IncidentStream = 'user_fault' | 'tech_anomaly' | 'normal_event'

export interface IncidentAlertMeta {
  fingerprint?: string
  stream?: IncidentStream
  status?: 'open' | 'resolved' | 'regressed'
  liveVersion?: string
  uniqueDevices?: number
  occurrences?: number
  regressed?: boolean
  resolvedVersion?: string
  onDelivered?: () => void
}

const scrubIpv6 = (text: string): string =>
  text.replace(/(?<![A-Za-z0-9_])[0-9a-fA-F:.]*:[0-9a-fA-F:.]*:[0-9a-fA-F:.]*(?![A-Za-z0-9_])/g, (match) => {
    let body = match
    let suffix = ''
    while ((body.endsWith(':') && !isIPv6(body)) || body.endsWith('.')) {
      suffix = body.slice(-1) + suffix
      body = body.slice(0, -1)
    }
    if (body === '::') return match
    if (!/\d/.test(body) && /^[^:]+::[^:]+$/.test(body)) return match
    if (isIPv6(body)) return `<ip>${suffix}`
    const colon = body.indexOf(':')
    if (colon > 0 && body[colon + 1] !== ':') {
      const rest = body.slice(colon + 1)
      if (rest !== '::' && (/\d/.test(rest) || !/^[^:]+::[^:]+$/.test(rest)) && isIPv6(rest)) {
        return `${body.slice(0, colon + 1)}<ip>${suffix}`
      }
    }
    return match
  })

/** Shared server-side scrubber stripping emails, IPv4/IPv6 (via RFC isIPv6), bearer/JWT/JSON/KV secrets, URL queries/fragments, and OS home paths. */
export const scrubSensitiveText = (raw: string, maxLen = 400): string =>
  scrubIpv6(
    raw
      .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, '$1')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer <redacted>')
      .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '<jwt>')
      .replace(/"(token|secret|password|passwd|apikey|api_key|auth|authorization|cookie|session|key)"\s*:\s*"[^"]*"/gi, '"$1":"<redacted>"')
      .replace(/\b(token|secret|password|passwd|apikey|api_key|auth|authorization|cookie|session)\s*[:=]\s*[^\s,;'"&}]+/gi, '$1=<redacted>')
      .replace(/\bkey\s*[:=]\s*(?!(?:Ok|New|KeyRatcheted|MissingKey|DecryptionFailed|EncryptionFailed|InternalError|unknown)(?=[\s,;'"&}]|$))[^\s,;'"&}]+/gi, 'key=<redacted>')
      .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '<email>'),
  )
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<ip>')
    // Windows paths (case-insensitive, supports spaces in username when followed by `\`): `c:\users\Bob Smith\AppData` -> `~\AppData`
    .replace(/[A-Za-z]:\\users\\[^\\:\r\n]+(?=\\)/gi, '~')
    .replace(/[A-Za-z]:\\users\\[^\s\\:\r\n]+/gi, '~')
    // macOS `/Users/<Name With Space>/Library|Desktop|...` without eating trailing space-separated error text before `/tmp/...`
    .replace(/\/Users\/[^/:\r\n]+(?=\/(?:Library|Desktop|Documents|Downloads|Applications|Pictures|Music|Movies|Public|\.)\b)/g, '~')
    // Unix `/home/<user>` or `/Users/<user>` (stops at whitespace/colon/slash so `/Users/bob failed A /tmp/x` -> `~ failed A /tmp/x`)
    .replace(/(?:\/home\/|\/Users\/)[^\s/\\:\r\n]+/g, '~')
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)

const osFamilyOf = (system = ''): string => {
  const s = system.trim().toLowerCase()
  if (s.includes('win')) return 'windows'
  if (s.includes('mac') || s.includes('darwin')) return 'macos'
  if (s.includes('linux')) return 'linux'
  if (s.startsWith('ios')) return 'ios'
  if (s.startsWith('android')) return 'android'
  if (s === 'web') return 'web'
  return ''
}

/** Normalize volatile timing/counter numbers in `appError` dedup keys so repeated stalls collapse to 1/hour. */
export const appErrorDedupKey = (where: string, message: string): string => {
  const normalized = message
    .replace(/\b\d+ms\b/g, '<N>ms')
    .replace(/\b\d+\/\d+s\b/g, '<N>/<M>s')
    .replace(/\bfor \d+s\b/g, 'for <N>s')
    .replace(/\bres=\d+x\d+\b/gi, 'res=<WxH>')
    .replace(/\b(pss|rss)=\d+MB\b/gi, '$1=<N>MB')
    // One alert per cause: what follows it (sizes, rekeys, place in the code) changes with each call.
    .replace(/ more: .*$/, '')
    .replace(/^(mls_handshake_timeout: last=\w+|mls_(?:unreadable|back_unanswered|commit_refused|op_error_exhausted|scope_mismatch)\b).*$/, '$1')
  return `app ${where} ${normalized}`
}

/**
 * Stable 16-char hex family fingerprint for an error report so repeated occurrences across
 * varying timings, pointer addresses, crash context flags (`view=`, `in_call=`, `in_stream=`,
 * `watching=`, `prev_v=`), and panic indices collapse into one family without merging distinct
 * OS crash signals, Windows exception codes, or OS audio error codes.
 */
export const incidentFingerprint = (where: string, message: string, system = ''): string => {
  const cleanWhere = where.trim().toLowerCase()
  const masked = maskedKeyReport(message.trim()) ?? 'normal:new_device'
  const scrubbed = scrubSensitiveText(masked, 400)
  const isCrash = CRASH_WHERE_TAGS.has(cleanWhere)
  const osPrefix = isCrash ? osFamilyOf(system) : ''
  // Preserve exception codes (`exc=0xC0000005`) and OS error codes (`OS Error -2004287478`) before masking addresses.
  let canonical = appErrorDedupKey(cleanWhere, scrubbed)
    .replace(/\bexc=(0x[0-9a-f]+)\b/gi, 'EXC_CODE_$1')
    .replace(/\bOS Error (-?\d+)\b/gi, 'OS_ERR_$1')
    .replace(/\b(?:view|screen|route)=[^\s,;)]+/gi, '')
  if (isCrash) {
    canonical = canonical.replace(/\b(?:in_call|in_stream|watching|prev_v|uptime_s|pid)=[^\s,;)]+/gi, '')
  }
  canonical = canonical
    .replace(/\bthe len is \d+ but the index is \d+\b/gi, 'the len is <N> but the index is <N>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\b0x[0-9a-f]{5,}\b/gi, '<addr>')
    .replace(/:\d+:\d+/g, ':<L>:<C>')
    .replace(/\b\d{6,}\b/g, '<N>')
    .replace(/\bEXC_CODE_(0x[0-9a-f]+)\b/gi, 'exc=$1')
    .replace(/\bOS_ERR_(-?\d+)\b/gi, 'OS Error $1')
    .replace(/\s+/g, ' ')
    .trim()
  const material = osPrefix ? `${osPrefix}|${canonical}` : canonical
  return createHash('sha256').update(material).digest('hex').slice(0, 16)
}

const IDLE_AUDIO_ANOMALY = /\bin_call=false\b.*(?:\bstalled\b|\bflapping\b|\bxrun_burst\b)/i
const STREAM_RELAUNCH_REPAIRED = /^repaired\b/i
const NON_CRASH_UPDATER_ANOMALY = /\b(?:download stalled|download failed|check_update|latest-[a-z0-9._-]+\.yml)\b/i
const UPDATER_INTEGRITY_FAULT = /\b(?:post_quit_install_failed|signature\s+(?:mismatch|invalid|failed|error|verify)|invalid\s+signature|checksum\s+(?:mismatch|failed|invalid)|sha(?:256|512)\s+mismatch|hash\s+mismatch|tamper|corrupt(?:ed)?\s+(?:archive|update|download|installer)|manifest\s+(?:parse|corrupt|invalid|signature))\b/i

/**
 * Separate every incoming error report into one of 3 streams:
 * - `normal_event`: expected environment/security notice (new device in KT, offline network, mic denied, suppressed idle output)
 * - `tech_anomaly`: real technical telemetry worth counting in the ledger without paging or blocking releases (e.g. idle `in_call=false` audio stall burst)
 * - `user_fault`: user-impacting crash, in-call audio/voice failure, video freeze, updater integrity fault, real crypto/MLS failure, runtime JS/UI error
 */
export const classifyErrorStream = (where: string, message: string, version = ''): IncidentStream => {
  const trimmed = message.trim()
  const said = maskedKeyReport(trimmed)
  if (said === null) return 'normal_event'
  if (said.length < 4) return 'normal_event'
  // Always classify crash tags BEFORE transient-network filters so a panic mentioning network text is never dropped.
  if (CRASH_WHERE_TAGS.has(where)) return 'user_fault'
  if (TRANSIENT_CLIENT_NETWORK.test(said) || TRANSIENT_IOS_NETWORK.test(said)) return 'normal_event'
  if (
    (where === 'home_ws' || where === 'net_ws' || where === 'place_ws' || where === 'home_pass' || where === 'livekit_connect' || (where === 'updater' && !UPDATER_INTEGRITY_FAULT.test(said))) &&
    TRANSIENT_RUST_WS_NETWORK.test(said)
  ) {
    return 'normal_event'
  }
  if (where === 'updater' && LEGACY_NON_FAULT_UPDATER_FINALIZE.test(said)) {
    const major = clientMajorVersion(version)
    if (major !== null && major < 1322) return 'normal_event'
  }
  if (where === 'audio_mic' && NON_FAULT_AUDIO_MIC.test(said)) return 'normal_event'
  if (where === 'audio_output' && isSuppressedAudioOutputAlert(said, version)) return 'normal_event'
  if (LIVEKIT_PERMISSION_SOURCES.has(where) && NON_FAULT_LIVEKIT_PERMISSION.test(said)) return 'normal_event'

  if ((where === 'audio_output' || where === 'audio_mic') && IDLE_AUDIO_ANOMALY.test(said)) return 'tech_anomaly'
  if (where === 'stream_rx_relaunch' && STREAM_RELAUNCH_REPAIRED.test(said)) return 'tech_anomaly'
  if ((where === 'home_ws' || where === 'net_ws' || where === 'place_ws') && WS_CLOSED_BEFORE_WELCOME.test(said)) return 'tech_anomaly'
  if (where === 'updater' && NON_CRASH_UPDATER_ANOMALY.test(said) && !UPDATER_INTEGRITY_FAULT.test(said)) return 'tech_anomaly'
  return 'user_fault'
}

/**
 * Shared suppression predicate for idle/non-fault audio output device disconnects (e.g. HDMI monitor sleep).
 * Never suppresses in-call (`in_call=true`) or current-version sustained (`flapping`/`stalled`/`xrun_burst`) faults.
 */
export const isSuppressedAudioOutputAlert = (message: string, version = ''): boolean => {
  const major = clientMajorVersion(version)
  // Pre-2556 builds lacked OS sleep/wake detection and spammed idle `stalled:` alerts on macOS wake.
  if (major !== null && major < 2556 && LEGACY_IDLE_STALL_AUDIO_OUTPUT.test(message)) return true
  if (SUSTAINED_AUDIO_OUTPUT_FAULT.test(message)) return false
  if (NON_FAULT_AUDIO_OUTPUT.test(message) || IDLE_NON_FAULT_AUDIO_OUTPUT.test(message)) return true
  if ((major === null || major < 1304) && LEGACY_NON_FAULT_AUDIO_OUTPUT.test(message)) return true
  return false
}
const WS_CLOSED_BEFORE_WELCOME = /\bclosed before welcome\b/i
const WS_HANDSHAKE_WINDOW_MS = 600_000
const WS_HANDSHAKE_THRESHOLD = 3
let wsClosedBeforeWelcomeHits: number[] = []

const E2EE_NOTICE = /^(?:(e2ee_kt_alert|place_kt_alert|kt_alert)|(e2ee_home_blocked|e2ee_place_blocked|home_blocked|place_blocked)):\s*(.*)$/
/**
 * What a phone says of its encryption keys, down to a fixed code: the versions already installed put device and account
 * ids in it. Null when it is no fault (someone signed in on another device).
 */
export const maskedKeyReport = (message: string): string | null => {
  const [, alert, blocked, said = ''] = E2EE_NOTICE.exec(message) ?? []
  if (!alert && !blocked) return message
  if (/^[a-z_]{1,40}$/.test(said)) return said === 'new_device' ? null : message
  if (alert) {
    if (/^(?:new device detected|nouvel appareil détecté)/i.test(said)) return null
    return `${alert}: ${/\bE2EE \(/.test(said) ? 'proof_refused' : 'mismatch'}`
  }
  if (/key transparency|\bMLS key\b/i.test(said)) return `${blocked}: kt_check_failed`
  if (/revoked device|sync E2EE devices/i.test(said)) return `${blocked}: device_sync_failed`
  if (/aucun appareil|startup key/i.test(said)) return `${blocked}: recipient_no_device`
  return `${blocked}: ${/^E2EE \(/.test(said) ? 'server_refused' : 'mls_failed'}`
}

/** Confirmed crash tags that block a release on 1 distinct device/network. */
export const CONFIRMED_CRASH_WHERE_TAGS = new Set([
  'panic',
  'native_crash',
  'ios_crash',
  'ios_exception',
  'ios_foom',
  'android_crash',
  'android_native_crash',
  'android_oom',
  'web_worker_error',
])

/** Inferred unclean-exit / hang tags (power cut, force-kill, ANR) requiring multiple distinct networks to block a release. */
export const INFERRED_CRASH_WHERE_TAGS = new Set([
  'dirty_exit',
  'ios_hang',
  'android_anr',
])

/** All crash & fatal-exit `where` tags that get a dedicated hourly alert budget, never starved by non-crash noise. */
export const CRASH_WHERE_TAGS = new Set([
  ...CONFIRMED_CRASH_WHERE_TAGS,
  ...INFERRED_CRASH_WHERE_TAGS,
])

let appErrorsThisHour = { from: 0, count: 0 }
let crashErrorsThisHour = { from: 0, count: 0 }
const APP_ERRORS_HOURLY_CAP = 30
const CRASH_ERRORS_HOURLY_CAP = 60

/** Reset hourly counters in unit tests so budget-isolation tests stay deterministic. */
export const resetAppErrorBudgetsForTest = (): void => {
  appErrorsThisHour = { from: 0, count: 0 }
  crashErrorsThisHour = { from: 0, count: 0 }
}

/**
 * An error on someone's screen: its words, the version and the system, scrubbed of secrets/PII.
 * Returns true when an alert was accepted for dispatch (false when filtered, deduped, or capped).
 * Non-blocking `tech_anomaly` and `normal_event` streams are recorded in the incident ledger without paging `#errors`.
 */
export const appError = (
  report: { where: string; message: string; version: string; system: string },
  meta?: IncidentAlertMeta,
): boolean => {
  const now = Date.now()
  if (now - appErrorsThisHour.from > 3_600_000) appErrorsThisHour = { from: now, count: 0 }
  if (now - crashErrorsThisHour.from > 3_600_000) crashErrorsThisHour = { from: now, count: 0 }
  const said = maskedKeyReport(report.message.trim())
  if (said === null) return false
  const message = scrubSensitiveText(said, 400)
  if (message.length < 4) return false
  const isCrash = CRASH_WHERE_TAGS.has(report.where)
  let escalatedWsDrop = false
  if (!isCrash) {
    if (TRANSIENT_CLIENT_NETWORK.test(message) || TRANSIENT_IOS_NETWORK.test(message) || UNCHECKED_UPLOAD.test(message)) return false
    if ((report.where === 'home_ws' || report.where === 'net_ws' || report.where === 'place_ws' || report.where === 'home_pass' || report.where === 'livekit_connect' || (report.where === 'updater' && !UPDATER_INTEGRITY_FAULT.test(message))) && TRANSIENT_RUST_WS_NETWORK.test(message)) return false
    if ((report.where === 'home_ws' || report.where === 'net_ws' || report.where === 'place_ws') && WS_CLOSED_BEFORE_WELCOME.test(message)) {
      wsClosedBeforeWelcomeHits = wsClosedBeforeWelcomeHits.filter((t) => now - t < WS_HANDSHAKE_WINDOW_MS).slice(-(WS_HANDSHAKE_THRESHOLD - 1))
      wsClosedBeforeWelcomeHits.push(now)
      if (wsClosedBeforeWelcomeHits.length < WS_HANDSHAKE_THRESHOLD) return false
      escalatedWsDrop = true
    }
    if (report.where === 'updater' && LEGACY_NON_FAULT_UPDATER_FINALIZE.test(message)) {
      const major = clientMajorVersion(report.version)
      if (major !== null && major < 1322) return false
    }
    if (report.where === 'audio_mic' && NON_FAULT_AUDIO_MIC.test(message)) return false
    if (report.where === 'audio_output' && isSuppressedAudioOutputAlert(message, report.version)) return false
    if (LIVEKIT_PERMISSION_SOURCES.has(report.where) && NON_FAULT_LIVEKIT_PERMISSION.test(message)) return false
  }
  const isRegression = meta?.regressed === true
  const fp = meta?.fingerprint || incidentFingerprint(report.where, message, report.system)
  const classified = classifyErrorStream(report.where, message, report.version)
  const stream = escalatedWsDrop ? 'user_fault' : classified
  // Keep `#errors` strictly for user-impacting faults (never page on `normal_event` or non-blocking `tech_anomaly` bursts).
  if (!isRegression && !isCrash && stream !== 'user_fault') return false
  // Already resolved in a newer build (not a regression): recorded in the ledger, never re-pages `#errors`.
  if (!isRegression && meta?.status === 'resolved') return false
  // Outdated build (strictly older than the live public version for this platform): recorded in the ledger,
  // never pages `#errors` so active alerts reflect only what still breaks on live or pre-release builds.
  const reportedMajor = clientMajorVersion(report.version)
  const liveMajor = meta?.liveVersion ? clientMajorVersion(meta.liveVersion) : null
  if (!isRegression && reportedMajor !== null && liveMajor !== null && reportedMajor < liveMajor) return false
  const budget = isCrash || isRegression ? crashErrorsThisHour : appErrorsThisHour
  const cap = isCrash || isRegression ? CRASH_ERRORS_HOURLY_CAP : APP_ERRORS_HOURLY_CAP
  const dedupKey = isRegression ? `reg ${fp} ${report.version}` : appErrorDedupKey(report.where, message)
  if (budget.count >= cap || !fresh(dedupKey)) return false
  budget.count += 1
  const plat = prettyPlatform(report.system)
  const verShort = reportedMajor !== null ? `v${reportedMajor}` : report.version
  const devPart = typeof meta?.uniqueDevices === 'number' && meta.uniqueDevices > 0
    ? ` · ${meta.uniqueDevices} ${meta.uniqueDevices === 1 ? 'appareil' : 'appareils'}`
    : ''
  const impactLabel = isRegression
    ? `Régression prod · ${plat} ${verShort}${devPart}`
    : reportedMajor !== null && liveMajor !== null && reportedMajor > liveMajor
      ? `Pré-version · ${plat} ${verShort}${devPart}`
      : `Prod live · ${plat} ${verShort}${devPart}`
  const fields: Record<string, string> = {
    Impact: impactLabel,
    Product: 'Rooftop',
    Platform: plat,
    Where: report.where,
    Version: report.version,
    System: report.system,
    Fingerprint: fp,
    Stream: stream,
  }
  if (meta?.liveVersion) fields.Live = meta.liveVersion
  if (isRegression) {
    fields.Status = meta?.resolvedVersion ? `regressed (fixed in ${meta.resolvedVersion})` : 'regressed'
  } else if (reportedMajor !== null && liveMajor !== null) {
    fields.Status = reportedMajor > liveMajor ? 'pre-release' : 'live'
  } else if (meta?.status) {
    fields.Status = meta.status
  }
  if (typeof meta?.uniqueDevices === 'number' && meta.uniqueDevices > 0) fields.Devices = String(meta.uniqueDevices)
  if (typeof meta?.occurrences === 'number' && meta.occurrences > 1) fields.Occurrences = String(meta.occurrences)
  if (meta?.resolvedVersion) fields.ResolvedIn = meta.resolvedVersion
  void send(
    {
      title: isRegression ? 'Rooftop · Regression' : 'Rooftop · App error',
      emoji: isRegression ? '🚨' : '🔴',
      level: 'error',
      collapseKey: `err:${fp}`,
      message,
      fields,
      linkUrl: adminLinkUrl(),
      linkText: 'Admin',
    },
    process.env.ZENHOOK_ERRORS_URL,
  ).then((delivered) => {
    if (delivered) {
      meta?.onDelivered?.()
    } else if (isRegression) {
      // Failed webhook delivery (5xx/network error) must not consume the 1h regression dedup slot so the next report retries.
      saidAt.delete(dedupKey)
    }
  })
  return true
}

/** Confirmation posted to `#errors` when an incident family is marked resolved in a build. */
export const incidentResolved = (info: {
  fingerprint: string
  where: string
  platform: string
  resolvedVersion: string
  note?: string
  occurrences?: number
  uniqueDevices?: number
}): void => {
  const note = info.note ? scrubSensitiveText(info.note, 200) : ''
  const platform = info.platform || 'unknown'
  const message = `Fixed in v${info.resolvedVersion}: ${info.where} (${platform})${note ? ` · ${note}` : ''}`.slice(0, 400)
  const fields: Record<string, string> = {
    Impact: `Corrigé en v${info.resolvedVersion} · ${prettyPlatform(platform)}`,
    Product: 'Rooftop',
    Where: info.where,
    Platform: platform,
    'Resolved in': info.resolvedVersion,
    Fingerprint: info.fingerprint,
    Status: 'resolved',
  }
  if (typeof info.uniqueDevices === 'number' && info.uniqueDevices > 0) fields.Devices = String(info.uniqueDevices)
  if (typeof info.occurrences === 'number' && info.occurrences > 1) fields.Occurrences = String(info.occurrences)
  void send(
    {
      title: 'Rooftop · App error resolved',
      emoji: '✅',
      level: 'success',
      collapseKey: `err:${info.fingerprint}`,
      message,
      fields,
      linkUrl: adminLinkUrl(),
      linkText: 'Admin',
    },
    process.env.ZENHOOK_ERRORS_URL,
  )
}

/** Product feedback sent from Rooftop (with optional screenshot link). */
export const feedbackSent = (info: { name: string; text: string; url: string; view?: string; version?: string; platform?: string }): void => {
  const fields: Record<string, string> = { Product: 'Rooftop', From: info.name }
  if (info.view) fields.View = info.view
  if (info.version) fields.Version = info.version
  if (info.platform) fields.Platform = info.platform
  void send(
    { title: 'Rooftop · Feedback', emoji: '💬', level: 'info', message: (info.text || '(screenshot only)').slice(0, 400), fields, linkUrl: info.url, linkText: 'Open' },
    process.env.ZENHOOK_FEEDBACK_URL || process.env.ZENHOOK_URL,
  )
}

export interface NodeAlertMediaSample {
  id: string
  label: string
  up: boolean
  rooms: number
  participants: number
  publishers?: number
  cpuPct?: number | null
  ramPct?: number | null
  txMbps?: number | null
  maxMbps?: number | null
  bwPct?: number | null
}

export interface NodeAlertHostSample {
  id: string
  label: string
  up: boolean
  cpuPct: number | null
  ramPct: number | null
  diskPct: number | null
  lagMs: number | null
  voice: number
  streaming: number
}

export interface InfraAlertEvent {
  key: string
  kind: 'warning' | 'critical' | 'recovered'
  title: string
  message: string
}

/**
 * Stateful, sustained-threshold infrastructure watcher for media relays (LiveKit SFUs) and
 * application hosts. Prevents alert spam via a 2-sample sustain window, 30-minute repeat
 * cooldown per severity band, immediate escalation from warning -> critical, and automatic
 * green recovery notifications sharing the same Zenhook `collapseKey`.
 */
export function createInfraAlertWatcher(opts?: { url?: string; sustainSamples?: number; cooldownMs?: number }) {
  const sustain = Math.max(1, opts?.sustainSamples ?? 2)
  const cooldownMs = opts?.cooldownMs ?? 30 * 60_000
  type State = {
    streak: number
    active: 'warning' | 'critical' | null
    lastSentAt: number
  }
  const states = new Map<string, State>()
  const stateOf = (key: string): State => {
    let s = states.get(key)
    if (!s) {
      if (states.size > 400) states.clear()
      s = { streak: 0, active: null, lastSentAt: 0 }
      states.set(key, s)
    }
    return s
  }

  const evalMetric = (
    events: InfraAlertEvent[],
    cfg: {
      key: string
      node: string
      metricLabel: string
      value: number | null | undefined
      warnAt: number
      critAt: number
      recoverBelow: number
      formatValue: (v: number) => string
      detail: string
      now: number
    },
  ): void => {
    const val = cfg.value
    if (typeof val !== 'number' || !Number.isFinite(val)) return
    const st = stateOf(cfg.key)
    const band: 'critical' | 'warning' | null = val >= cfg.critAt ? 'critical' : val >= cfg.warnAt ? 'warning' : null
    const hookUrl = opts?.url ?? (process.env.ZENHOOK_ERRORS_URL || process.env.ZENHOOK_URL)

    if (band) {
      st.streak += 1
      if (st.streak < sustain) return
      const escalated = band === 'critical' && st.active === 'warning'
      const freshSend = st.active === null
      const cooledDown = cfg.now - st.lastSentAt >= cooldownMs
      if (!freshSend && !escalated && !cooledDown) return
      st.active = band
      st.lastSentAt = cfg.now
      const critical = band === 'critical'
      const title = critical
        ? `Rooftop · ${cfg.node} ${cfg.metricLabel} critical`
        : `Rooftop · ${cfg.node} ${cfg.metricLabel} high`
      const message = `${cfg.node}: ${cfg.metricLabel} at ${cfg.formatValue(val)}. ${cfg.detail}`.slice(0, 450)
      events.push({ key: cfg.key, kind: band, title, message })
      void send(
        {
          title,
          emoji: critical ? '🚨' : '⚠️',
          level: critical ? 'error' : 'warning',
          collapseKey: cfg.key,
          message,
          fields: {
            Product: 'Rooftop',
            Node: cfg.node,
            Metric: `${cfg.metricLabel}: ${cfg.formatValue(val)}`,
            Context: cfg.detail.slice(0, 180),
          },
          linkUrl: nodesLinkUrl(),
          linkText: 'Nodes',
        },
        hookUrl,
      )
      return
    }

    st.streak = 0
    if (st.active && val < cfg.recoverBelow) {
      st.active = null
      st.lastSentAt = cfg.now
      const title = `Rooftop · ${cfg.node} ${cfg.metricLabel} recovered`
      const message = `${cfg.node}: ${cfg.metricLabel} back to ${cfg.formatValue(val)}.`
      events.push({ key: cfg.key, kind: 'recovered', title, message })
      void send(
        {
          title,
          emoji: '🟢',
          level: 'success',
          collapseKey: cfg.key,
          message,
          fields: {
            Product: 'Rooftop',
            Node: cfg.node,
            Metric: `${cfg.metricLabel}: ${cfg.formatValue(val)}`,
          },
          linkUrl: nodesLinkUrl(),
          linkText: 'Nodes',
        },
        hookUrl,
      )
    }
  }

  const evalUp = (
    events: InfraAlertEvent[],
    cfg: { key: string; node: string; up: boolean; kindLabel: string; now: number },
  ): void => {
    const st = stateOf(cfg.key)
    const hookUrl = opts?.url ?? (process.env.ZENHOOK_ERRORS_URL || process.env.ZENHOOK_URL)
    if (!cfg.up) {
      st.streak += 1
      if (st.streak < sustain) return
      if (st.active === 'critical' && cfg.now - st.lastSentAt < cooldownMs) return
      st.active = 'critical'
      st.lastSentAt = cfg.now
      const title = `Rooftop · ${cfg.node} ${cfg.kindLabel} outage`
      const message = `${cfg.node} (${cfg.kindLabel}) is unreachable from the control plane.`
      events.push({ key: cfg.key, kind: 'critical', title, message })
      void send(
        {
          title,
          emoji: '🚨',
          level: 'error',
          collapseKey: cfg.key,
          message,
          fields: { Product: 'Rooftop', Node: cfg.node, Kind: cfg.kindLabel },
          linkUrl: nodesLinkUrl(),
          linkText: 'Nodes',
        },
        hookUrl,
      )
      return
    }
    st.streak = 0
    if (st.active) {
      st.active = null
      st.lastSentAt = cfg.now
      const title = `Rooftop · ${cfg.node} ${cfg.kindLabel} back online`
      const message = `${cfg.node} (${cfg.kindLabel}) answers again.`
      events.push({ key: cfg.key, kind: 'recovered', title, message })
      void send(
        {
          title,
          emoji: '🟢',
          level: 'success',
          collapseKey: cfg.key,
          message,
          fields: { Product: 'Rooftop', Node: cfg.node, Kind: cfg.kindLabel },
          linkUrl: nodesLinkUrl(),
          linkText: 'Nodes',
        },
        hookUrl,
      )
    }
  }

  return {
    evaluate(input: { media?: readonly NodeAlertMediaSample[]; hosts?: readonly NodeAlertHostSample[]; now?: number }): InfraAlertEvent[] {
      const now = input.now ?? Date.now()
      const events: InfraAlertEvent[] = []
      for (const m of input.media ?? []) {
        const nodeName = `${m.label} (${m.id})`
        evalUp(events, { key: `media-down:${m.id}`, node: nodeName, up: m.up, kindLabel: 'media relay', now })
        if (!m.up) continue
        const ctx = `${m.rooms} room(s) · ${m.participants} voice · ${m.publishers ?? 0} stream(s)`
        evalMetric(events, {
          key: `media-cpu:${m.id}`,
          node: nodeName,
          metricLabel: 'SFU CPU',
          value: m.cpuPct,
          warnAt: 75,
          critAt: 90,
          recoverBelow: 60,
          formatValue: (v) => `${Math.round(v)}%`,
          detail: `${ctx}. Consider scaling relay vCPU.`,
          now,
        })
        evalMetric(events, {
          key: `media-ram:${m.id}`,
          node: nodeName,
          metricLabel: 'SFU RAM',
          value: m.ramPct,
          warnAt: 80,
          critAt: 92,
          recoverBelow: 70,
          formatValue: (v) => `${Math.round(v)}%`,
          detail: ctx,
          now,
        })
        const bwPct = m.bwPct ?? (m.txMbps != null && m.maxMbps ? Math.min(100, (m.txMbps / m.maxMbps) * 100) : null)
        if (bwPct != null && m.maxMbps) {
          evalMetric(events, {
            key: `media-bw:${m.id}`,
            node: nodeName,
            metricLabel: 'bandwidth',
            value: bwPct,
            warnAt: 75,
            critAt: 90,
            recoverBelow: 60,
            formatValue: (v) => `${Math.round(v)}% (${(m.txMbps ?? 0).toFixed(1)}/${m.maxMbps} Mbps)`,
            detail: `${ctx}. High-bitrate streams approaching relay NIC limit.`,
            now,
          })
        }
      }
      for (const h of input.hosts ?? []) {
        const nodeName = `${h.label} (${h.id})`
        evalUp(events, { key: `host-down:${h.id}`, node: nodeName, up: h.up, kindLabel: 'host', now })
        if (!h.up) continue
        const ctx = `${h.voice} voice · ${h.streaming} streaming`
        evalMetric(events, {
          key: `host-cpu:${h.id}`,
          node: nodeName,
          metricLabel: 'CPU',
          value: h.cpuPct,
          warnAt: 80,
          critAt: 92,
          recoverBelow: 65,
          formatValue: (v) => `${Math.round(v)}%`,
          detail: ctx,
          now,
        })
        evalMetric(events, {
          key: `host-ram:${h.id}`,
          node: nodeName,
          metricLabel: 'RAM',
          value: h.ramPct,
          warnAt: 82,
          critAt: 92,
          recoverBelow: 70,
          formatValue: (v) => `${Math.round(v)}%`,
          detail: ctx,
          now,
        })
        evalMetric(events, {
          key: `host-disk:${h.id}`,
          node: nodeName,
          metricLabel: 'disk',
          value: h.diskPct,
          warnAt: 82,
          critAt: 92,
          recoverBelow: 75,
          formatValue: (v) => `${Math.round(v)}%`,
          detail: 'Free space shrinking on data volume.',
          now,
        })
        evalMetric(events, {
          key: `host-lag:${h.id}`,
          node: nodeName,
          metricLabel: 'event-loop lag',
          value: h.lagMs,
          warnAt: 120,
          critAt: 250,
          recoverBelow: 60,
          formatValue: (v) => `${Math.round(v)} ms`,
          detail: ctx,
          now,
        })
      }
      return events
    },
    reset(): void {
      states.clear()
    },
  }
}
