import { createHash, timingSafeEqual } from 'node:crypto'
import { readForgetProof, readPass } from '../../../shared/account'
import { LINE_HEADER } from '../../gate/gate'
import { isTrustedProxyIp, trustedClientCountry, trustedClientIp } from '../../place/request'
import type { Listener } from '../../place/types'
import { forgetFeedback } from '../feedback'
import type { Host, Hosted } from '../types'
import { SlidingWindowLimiter } from '../ws-guard'
import { readBoundedText } from './body'
import { catchupAnswers } from './catchup'

/**
 * Shared HTTP & WebSocket handler for Home endpoints (`/api/home`, `/api/home/files`,
 * `/home/files/*`, `/api/kt/*`, `/api/agent/*`, `/api/forget`, `/api/home/catchup`).
 * Mounted identically on multi-place front hosts (`new.<domain>`) AND standalone self-hosted
 * servers so every self-hosted instance supports friends, DMs, group DMs, 1:1 calls, and agents.
 */
export const openHomeHttp = (host: Host, hosted: Hosted | null) => {
  const { dataDir, accountKey, usage, audioIncidents, home, admin, rootAddress } = host
  const hostedCatchup = hosted ? catchupAnswers(host, hosted).catchup : null
  const ktSthLimit = new SlidingWindowLimiter(60, 60_000)
  const ktConsLimit = new SlidingWindowLimiter(30, 60_000)
  const pinnedHost = (() => {
    if (hosted) return hosted.front
    if (!rootAddress) return ''
    try { return new URL(rootAddress.includes('://') ? rootAddress : `https://${rootAddress}`).hostname.toLowerCase() } catch { return '' }
  })()

  const ktOriginOf = (request: Request, url: URL, bun: Listener): string => {
    const peer = bun.requestIP(request)?.address ?? ''
    const trustedProxy = isTrustedProxyIp(peer)
    const rawProto = ((trustedProxy ? request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() : '') || url.protocol.replace(/:$/, '')).toLowerCase()
    const proto = rawProto === 'https' ? 'https' : 'http'
    const hostPort = hosted?.front ? (url.port ? `${hosted.front}:${url.port}` : hosted.front) : url.host
    return hostPort ? `${proto}://${hostPort}` : url.origin
  }

  /**
   * Returns `{ handled: true, response }` when this route belongs to Home (response may be
   * `undefined` on successful WebSocket upgrade), or `{ handled: false }` otherwise.
   */
  return async (request: Request, url: URL, bun: Listener): Promise<{ handled: true; response: Response | undefined } | { handled: false }> => {
    const { pathname } = url
    if (pathname === '/api/forget' && request.method === 'POST') {
      const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
      const bodyText = await readBoundedText(request, 4096)
      if (bodyText === null) return { handled: true, response: new Response(null, { status: 413, headers }) }
      let accountId = ''
      const authHeader = request.headers.get('authorization') ?? ''
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
      const s2sSecret = (host.placeHostSecret ?? '').trim()
      if (bearer && s2sSecret) {
        const a = createHash('sha256').update(bearer).digest()
        const b = createHash('sha256').update(s2sSecret).digest()
        if (timingSafeEqual(a, b)) {
          try {
            const parsed = JSON.parse(bodyText) as { account?: unknown }
            if (typeof parsed.account === 'string' && parsed.account.trim()) accountId = parsed.account.trim()
          } catch { /* fall through */ }
        }
      }
      if (!accountId) {
        const aud = pinnedHost || url.hostname.toLowerCase()
        const raw = bodyText.slice(0, 2001)
        const proof = await readForgetProof(raw, accountKey, aud)
        if (proof) {
          accountId = proof.account
        } else {
          const claim = await readPass(raw, accountKey, aud, Date.now(), { expectAct: 'forget' })
          if (claim && !claim.agent && claim.act === 'forget') accountId = claim.account
        }
      }
      if (!accountId) return { handled: true, response: new Response(null, { status: 403, headers }) }
      for (const live of host.spaces.placesWith(accountId)) live.forgetAccount(accountId)
      home?.forget(accountId)
      admin?.forgetAccount(accountId)
      usage?.forget(accountId)
      forgetFeedback(dataDir, accountId)
      audioIncidents.forget(accountId)
      return { handled: true, response: new Response(null, { status: 204, headers }) }
    }
    if (!home) return { handled: false }
    if (pathname.startsWith('/api/agent/')) {
      return { handled: true, response: await home.agent(request, url, trustedClientIp(request, bun)) }
    }
    if (pathname === '/api/home') {
      const ip = trustedClientIp(request, bun)
      const country = trustedClientCountry(request, bun)
      const ua = request.headers.get('user-agent')?.slice(0, 200) ?? ''
      const peer = bun.requestIP(request)?.address ?? ''
      const trustedProxy = isTrustedProxyIp(peer)
      const rawProto = (
        (trustedProxy ? request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() : '')
        || url.protocol.replace(/:$/, '')
      ).toLowerCase()
      const proto = rawProto === 'https' ? 'https' : 'http'
      const origin = url.host ? `${proto}://${url.host}` : url.origin
      const sess = home.session()
      const line = request.headers.get(LINE_HEADER)
      if (line) sess.line = line
      if (ip) sess.ip = ip
      if (country) sess.country = country
      if (ua) sess.ua = ua
      if (origin) sess.origin = origin
      if (!pinnedHost) sess.audience = url.hostname.toLowerCase()
      const upgraded = bun.upgrade(request, { data: sess })
      return { handled: true, response: upgraded ? undefined : new Response('WebSocket expected', { status: 426 }) }
    }
    if (pathname === '/api/home/files') {
      return { handled: true, response: await home.upload(request, url) }
    }
    if (pathname.startsWith('/home/files/') && (request.method === 'GET' || request.method === 'HEAD')) {
      return { handled: true, response: await home.file(pathname.slice(12), request) }
    }
    if (pathname === '/api/kt/sth' && request.method === 'GET') {
      const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
      const ip = trustedClientIp(request, bun) || 'unknown'
      if (!ktSthLimit.allow(ip)) return { handled: true, response: Response.json({ error: 'slow' }, { status: 429, headers: { ...headers, 'Retry-After': '30' } }) }
      return { handled: true, response: Response.json(home.ktSth(ktOriginOf(request, url, bun)), { headers }) }
    }
    if (pathname === '/api/kt/consistency' && request.method === 'GET') {
      const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
      const ip = trustedClientIp(request, bun) || 'unknown'
      if (!ktConsLimit.allow(ip)) return { handled: true, response: Response.json({ error: 'slow' }, { status: 429, headers: { ...headers, 'Retry-After': '30' } }) }
      const from = Number(url.searchParams.get('from') ?? '')
      const toParam = url.searchParams.get('to')
      const to = toParam !== null && toParam !== '' ? Number(toParam) : undefined
      const res = home.ktConsistency(from, to, ktOriginOf(request, url, bun))
      if (!res) return { handled: true, response: Response.json({ error: 'invalid_range' }, { status: 400, headers }) }
      return { handled: true, response: Response.json(res, { headers }) }
    }
    if (hostedCatchup && pathname === '/api/home/catchup') {
      return { handled: true, response: await hostedCatchup(home, request, url) }
    }
    return { handled: false }
  }
}
