/** How the back office answers: its headers, who may ask from another address, and what was sent. */
import { readBoundedJson } from '../../host/front/body'

export const SEC_HEADERS: Record<string, string> = {
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
}
function configuredCorsOrigins(extra?: Iterable<string>): Set<string> {
  const out = new Set<string>(['capacitor://localhost', 'https://localhost'])
  const addOrigin = (raw: string | undefined): void => {
    const val = (raw ?? '').trim()
    if (!val) return
    try {
      const parsed = new URL(val.includes('://') ? val : `https://${val}`)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') out.add(parsed.origin)
    } catch { /* ignore invalid origin */ }
  }
  if (extra) for (const item of extra) addOrigin(item)
  addOrigin(process.env.ROOFTOP_APP_ORIGIN)
  const domain = (process.env.ROOFTOP_PLACES ?? '').trim().toLowerCase()
  if (domain) {
    addOrigin(`https://${domain}`)
    addOrigin(`https://new.${domain}`)
    addOrigin(`https://hub.${domain}`)
    const main = (process.env.ROOFTOP_MAIN ?? '').trim().toLowerCase()
    if (main) addOrigin(`https://${main}.${domain}`)
  }
  return out
}

const isAllowedOriginValue = (origin: string, url: URL, extra?: Iterable<string>): boolean => {
  if (!origin) return false
  if (origin === url.origin || configuredCorsOrigins(extra).has(origin)) {
    return true
  }
  const isLocalHost = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname.endsWith('.localhost')
  if (isLocalHost && /^http:\/\/(?:127\.0\.0\.1|(?:[a-z0-9-]+\.)*localhost)(?::\d+)?$/.test(origin)) {
    return true
  }
  return false
}
const allowedCorsOrigin = (request: Request, url: URL, extra?: Iterable<string>): string | null => {
  const origin = request.headers.get('origin')
  if (!origin) return null
  return isAllowedOriginValue(origin, url, extra) ? origin : null
}
export const sameOrigin = (request: Request, url: URL, extra?: Iterable<string>): boolean => {
  const fetchSite = (request.headers.get('sec-fetch-site') ?? '').trim().toLowerCase()
  if (fetchSite === 'cross-site') return false
  const origin = request.headers.get('origin')
  if (origin) return isAllowedOriginValue(origin, url, extra)
  const referer = request.headers.get('referer')?.trim()
  if (referer) {
    try {
      const refOrigin = new URL(referer).origin
      return refOrigin !== 'null' && isAllowedOriginValue(refOrigin, url, extra)
    } catch {
      return false
    }
  }
  return true
}
export const corsHeadersFor = (request: Request, url: URL, extra?: Iterable<string>): Record<string, string> => {
  const allowed = allowedCorsOrigin(request, url, extra)
  if (!allowed) return {}
  return {
    'access-control-allow-origin': allowed,
    vary: 'Origin',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-max-age': '600',
  }
}
export const rawJson = (data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...SEC_HEADERS, ...extraHeaders },
  })

export async function readBody(request: Request): Promise<Record<string, unknown>> {
  const parsed = await readBoundedJson(request, 65_536)
  if (!parsed.ok) return {}
  return parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)
    ? (parsed.value as Record<string, unknown>)
    : {}
}

/** One request from someone in the team: what they ask, and how to answer them. */
export interface Asked {
  request: Request
  url: URL
  actor: string
  json: (data: unknown, status?: number) => Response
}
