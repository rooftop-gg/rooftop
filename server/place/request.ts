/** What a request says of whoever sent it: their address, their language, the address they typed. */
import type { Server } from 'bun'
import type { HomeSession } from '../home/types'
import type { Lang } from './card'
import type { Pipe, Session } from './types'

const normalizePeerIp = (raw: string): string => {
  const trimmed = raw.trim().toLowerCase()
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed
}

/** True only when the TCP peer is a real local/private reverse proxy (never empty/unknown peer). */
export const isTrustedProxyIp = (peerIp: string): boolean => {
  const clean = normalizePeerIp(peerIp)
  if (!clean) return false
  if (clean === '127.0.0.1' || clean === '::1') return true
  const configured = (process.env.ROOFTOP_TRUSTED_PROXIES ?? '').trim()
  if (configured) {
    for (const rawEntry of configured.split(',')) {
      const entry = normalizePeerIp(rawEntry)
      if (!entry) continue
      if (entry === clean) return true
      if (entry.endsWith('.') && clean.startsWith(entry)) return true
    }
    return false
  }
  return (
    clean.startsWith('10.')
    || clean.startsWith('192.168.')
    || /^172\.(1[6-9]|2\d|3[01])\./.test(clean)
  )
}

const requestPeerIps = new WeakMap<Request, string>()

/** Record the authoritative TCP peer IP from `Bun.serve` for downstream proxy-header trust checks. */
export const recordPeerIp = (request: Request, peerIp: string): void => {
  if (peerIp) requestPeerIps.set(request, peerIp)
}

export const recordedPeerIp = (request: Request): string => requestPeerIps.get(request) ?? ''

/** Return the reverse proxy's `X-Forwarded-Proto` (`http` or `https`) ONLY when the TCP peer is trusted. */
export const trustedForwardedProto = (request: Request, peerIp?: string): 'http' | 'https' | '' => {
  const peer = peerIp ?? recordedPeerIp(request)
  if (!isTrustedProxyIp(peer)) return ''
  const scheme = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  return scheme === 'https' || scheme === 'http' ? scheme : ''
}

const resolveTrustedClientIp = (request: Request, peerIp: string, fallback = ''): string => {
  if (isTrustedProxyIp(peerIp)) {
    // Prefer X-Forwarded-For set by the local reverse proxy (e.g. Caddy/nginx) over CF-Connecting-IP
    // so self-hosted servers behind non-Cloudflare proxies cannot be spoofed via a forged CF-Connecting-IP header.
    const xff = request.headers.get('x-forwarded-for')
    if (xff) {
      const hops = xff.split(',').map((h) => h.trim()).filter(Boolean)
      // Walk from right to left to find the client hop just outside any internal proxy chain.
      for (let i = hops.length - 1; i >= 0; i -= 1) {
        if (!isTrustedProxyIp(hops[i]!)) return hops[i]!
      }
      if (hops[0]) return hops[0]
    }
    const cf = request.headers.get('cf-connecting-ip')?.trim()
    if (cf) return cf
  }
  return peerIp || fallback
}

export const trustedClientIp = (request: Request, bun: Server<Session | Pipe | HomeSession>, fallback = ''): string =>
  resolveTrustedClientIp(request, bun.requestIP(request)?.address ?? '', fallback)

/** Resolve the authoritative client IP using the peer IP recorded on ingress by `recordPeerIp`. */
export const trustedRecordedClientIp = (request: Request, fallback = ''): string =>
  resolveTrustedClientIp(request, recordedPeerIp(request), fallback)

/**
 * Trusted ISO-3166 alpha-2 country code from the reverse proxy (Cloudflare `CF-IPCountry` or
 * self-hosted `X-Country-Code`), strictly ignored on direct untrusted connections to prevent spoofing.
 */
export const trustedClientCountry = (request: Request, bun: Server<Session | Pipe | HomeSession>): string => {
  const peerIp = bun.requestIP(request)?.address ?? ''
  if (!isTrustedProxyIp(peerIp)) return ''
  const raw = (request.headers.get('cf-ipcountry') || request.headers.get('x-country-code') || '').trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(raw) || raw === 'XX' || raw === 'T1') return ''
  return raw
}

/** The language of what a person reads from a request: the link's, then their browser's. */
export function langOf(request: Request): Lang {
  const asked = new URL(request.url).searchParams.get('lang')
  if (asked === 'fr' || asked === 'en') return asked
  return request.headers.get('accept-language')?.toLowerCase().startsWith('fr') ? 'fr' : 'en'
}

/** The address a request came to, as the person typed it: a trusted proxy in front says whether it was https. */
export const originOf = (request: Request, peerIp?: string): string => {
  const url = new URL(request.url)
  const scheme = trustedForwardedProto(request, peerIp)
  return `${scheme || url.protocol.slice(0, -1)}://${url.host}`
}
