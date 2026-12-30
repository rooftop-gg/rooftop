import type { ServerWebSocket } from 'bun'
import { UPLOAD_POST_MAX } from '../../shared/protocol'
import { isAdminSpaPath, isRootAdminSpaPath } from '../../shared/routes'
import { wellKnownResponse } from '../../shared/well-known'
import { ROOFTOP_FAVICON_SVG } from '../../shared/brand-svg'
import type { HomeSession } from '../home/types'
import { langOf, recordPeerIp, trustedClientIp } from '../place/request'
import type { Pipe, Session } from '../place/types'
import { feedbackLink } from './feedback'
import { openFront } from './front/front'
import { openHomeHttp } from './front/home-http'
import { wordAnswers } from './front/words'
import { openHosting } from './hosting'
import type { Host } from './types'
import { WsConnectionGuard } from './ws-guard'

/** Attach baseline defense-in-depth HTTP headers without clobbering existing values or WebSocket upgrades. */
const withSecHeaders = (res: Response | undefined): Response | undefined => {
  if (!res || res.status === 101) return res
  const needNoSniff = !res.headers.has('x-content-type-options')
  const needReferrer = !res.headers.has('referrer-policy')
  const ct = (res.headers.get('content-type') ?? '').toLowerCase()
  const needFrame = ct.includes('text/html') && !res.headers.has('x-frame-options') && !res.headers.has('content-security-policy')
  if (!needNoSniff && !needReferrer && !needFrame) return res
  const headers = new Headers(res.headers)
  if (needNoSniff) headers.set('X-Content-Type-Options', 'nosniff')
  if (needReferrer) headers.set('Referrer-Policy', 'no-referrer')
  if (needFrame) headers.set('X-Frame-Options', 'DENY')
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

/**
 * The ways in to the media server's signalling. `/rtc/v1` opens one connection for both directions instead of two, and is
 * for iPhones: with two, the library may miss the address the sound comes from. Over UDP the server reaches the phone
 * anyway; where UDP is blocked, nothing does, and every entry timed out (2026-12-22, on a real iPhone).
 */
export const mediaSignalling = (path: string, agent: string | null): boolean =>
  path === '/rtc' || path === '/rtc/validate' || path === '/rtc/'
  || ((path === '/rtc/v1' || path === '/rtc/v1/validate') && /\b(LiveKitSwift|CFNetwork)\//.test(agent ?? ''))

/** The one port: a request goes to the place, the front desk or the back office its address names; a socket, to whoever opened it. */
export const listen = (host: Host, port: number) => {
  const { media, appOrigin, gifs, previews, root, hosted, home, admin, accountService } = host
  const front = hosted ? openFront(host, hosted) : null
  const standaloneHome = !hosted && home ? openHomeHttp(host, null) : null
  const standaloneWords = !hosted ? wordAnswers(host, null) : null
  const isStandaloneHost = !hosted && !host.options.adminExtension && !process.env.ROOFTOP_ADMIN_EXTENSION?.trim()
  const standaloneHosting = isStandaloneHost ? openHosting(host) : null
  const wsGuard = new WsConnectionGuard()
  const cert = process.env.ROOFTOP_TLS_CERT
  const key = process.env.ROOFTOP_TLS_KEY
  const openPipe = (ws: ServerWebSocket<Pipe>): void => {
    const up = ws.data.auth
      ? new WebSocket(ws.data.pipe, { headers: { authorization: ws.data.auth } })
      : new WebSocket(ws.data.pipe)
    up.binaryType = 'arraybuffer'
    ws.data.up = up
    up.onopen = () => { for (const early of ws.data.held.splice(0)) up.send(early) }
    up.onmessage = (event) => { ws.send(typeof event.data === 'string' ? event.data : new Uint8Array(event.data as ArrayBuffer)) }
    up.onclose = (event) => { try { ws.close(event.code === 1000 || event.code >= 3000 ? event.code : 1011, event.reason) } catch { /* already closed */ } }
    up.onerror = () => { try { ws.close(1011) } catch { /* already closed */ } }
  }
  const server = Bun.serve<Session | Pipe | HomeSession>({
    port,
    hostname: process.env.HOST ?? '0.0.0.0',
    maxRequestBodySize: UPLOAD_POST_MAX + 4096,
    idleTimeout: 120,
    ...(cert && key ? { tls: { cert: Bun.file(cert), key: Bun.file(key) } } : {}),
    async fetch(request, bun) {
      recordPeerIp(request, bun.requestIP(request)?.address ?? '')
      const isWsUpgrade = request.headers.get('upgrade')?.toLowerCase() === 'websocket'
      const wsIp = isWsUpgrade ? (trustedClientIp(request, bun) || 'unknown') : ''
      if (isWsUpgrade && !wsGuard.acquire(wsIp)) {
        return withSecHeaders(new Response('Too many connections', { status: 429, headers: { 'Retry-After': '10', 'Cache-Control': 'no-store' } }))
      }
      const dispatch = async (): Promise<Response | undefined> => {
      const url = new URL(request.url)
      const { pathname } = url
      // What Zenhook's monitor and local watchdogs read: not only that this answers, but that people can talk.
      if (pathname === '/api/health') {
        const calls = await media.alive()
        return Response.json({ calls }, { status: calls ? 200 : 503, headers: { 'cache-control': 'no-store' } })
      }
      if ((request.method === 'GET' || request.method === 'HEAD') && pathname.startsWith('/.well-known/')) {
        const wellKnown = wellKnownResponse(pathname, {
          APPLE_TEAM_ID: process.env.APPLE_TEAM_ID,
          ROOFTOP_APNS_TEAM_ID: process.env.ROOFTOP_APNS_TEAM_ID,
          ANDROID_SHA256_CERT: process.env.ANDROID_SHA256_CERT,
        })
        if (wellKnown) return wellKnown
      }
      // A browser's way to the media server passes here: its signalling only, never its API.
      if (pathname.startsWith('/media/')) {
        const rest = pathname.slice(6)
        const allowedRtc = mediaSignalling(rest, request.headers.get('user-agent'))
        const target = allowedRtc ? media.target(`${rest}${url.search}`) : null
        const open = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
        if (!target) return new Response('No calls here', { status: allowedRtc ? 503 : 404, headers: open })
        if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
          const auth = request.headers.get('authorization') ?? undefined
          const pipe: Pipe = { pipe: target, up: null, held: [], ...(auth ? { auth } : {}), ...(wsIp ? { ip: wsIp } : {}) }
          return bun.upgrade(request, { data: pipe }) ? undefined : new Response('WebSocket expected', { status: 426 })
        }
        const answer = await fetch(target.replace(/^ws/, 'http'), { headers: { authorization: request.headers.get('authorization') ?? '' }, signal: AbortSignal.timeout(8000) }).catch(() => null)
        // Just started, or starting again: the browser asks again in a moment.
        if (!answer) return new Response('The media server does not answer yet', { status: 503, headers: open })
        return new Response(answer.body, { status: answer.status, headers: { ...open, 'content-type': answer.headers.get('content-type') ?? 'text/plain' } })
      }
      if (pathname === '/favicon.svg' && (request.method === 'GET' || request.method === 'HEAD')) {
        return new Response(request.method === 'HEAD' ? null : ROOFTOP_FAVICON_SVG, {
          status: 200,
          headers: { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' },
        })
      }
      const extHost = host.extensionHost
      const isExtHost = Boolean(extHost && url.hostname.toLowerCase() === extHost)
      if (isExtHost) {
        const noIndex = { 'X-Robots-Tag': 'noindex, nofollow' }
        if ((request.method === 'GET' || request.method === 'HEAD') && pathname === '/robots.txt') {
          return new Response(request.method === 'HEAD' ? null : 'User-agent: *\nDisallow: /\n', {
            status: 200,
            headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600', ...noIndex },
          })
        }
        if ((request.method === 'GET' || request.method === 'HEAD') && (
          pathname.startsWith('/assets/fonts/')
          || pathname.startsWith('/assets/avatars/')
          || pathname.startsWith('/app/assets/fonts/')
          || pathname === '/favicon.ico'
        )) {
          const assetPath = pathname.startsWith('/app/assets/') ? pathname.slice(4) : pathname
          const hit = await host.file(assetPath)
          if (hit) {
            const headers = new Headers(hit.headers)
            headers.set('X-Robots-Tag', 'noindex, nofollow')
            return new Response(request.method === 'HEAD' ? null : hit.body, { status: hit.status, headers })
          }
          return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', ...noIndex } })
        }
        if (accountService && (pathname === '/account' || pathname.startsWith('/account/'))) {
          return accountService.handle(request, url, bun)
        }
        if ((request.method === 'GET' || request.method === 'HEAD') && (
          pathname === '/admin' || pathname === '/admin/' || pathname === '/admin/index.html' || isAdminSpaPath(pathname)
        )) {
          const target = pathname === '/admin' || pathname === '/admin/' || pathname === '/admin/index.html'
            ? '/'
            : `/${pathname.slice('/admin/'.length)}`
          return new Response(null, {
            status: 302,
            headers: { Location: `${target}${url.search}`, 'Cache-Control': 'no-store', ...noIndex },
          })
        }
        if (
          pathname.startsWith('/admin/')
          || pathname.startsWith('/api/admin/')
          || ((request.method === 'GET' || request.method === 'HEAD') && isRootAdminSpaPath(pathname))
        ) {
          const res = await admin.handle(request, url)
          if (res) {
            if (!res.headers.has('x-robots-tag')) {
              const headers = new Headers(res.headers)
              headers.set('X-Robots-Tag', 'noindex, nofollow')
              return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
            }
            return res
          }
        }
        return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', ...noIndex } })
      }
      if (isAdminSpaPath(pathname) && (request.method === 'GET' || request.method === 'HEAD') && appOrigin) {
        let appHost = ''
        try { appHost = new URL(appOrigin).hostname.toLowerCase() } catch { /* ignore */ }
        const reqHost = url.hostname.toLowerCase()
        const fwdHost = (request.headers.get('x-forwarded-host') ?? '').split(',')[0]!.trim().toLowerCase().replace(/:\d+$/, '')
        const isLocal = reqHost === '127.0.0.1' || reqHost === 'localhost'
        const isFront = hosted && reqHost === hosted.front
        if (appHost && !isLocal && !isFront && reqHost !== appHost && fwdHost !== appHost) {
          return new Response(null, {
            status: 302,
            headers: { Location: `${appOrigin.replace(/\/$/, '')}${pathname}${url.search}`, 'Cache-Control': 'no-store' },
          })
        }
      }
      if (pathname === '/api/server/hosting' || pathname.startsWith('/api/server/hosting/')) {
        if (!standaloneHosting) return Response.json({ error: 'not_found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
        const res = await standaloneHosting.handle(request, url)
        if (res) return res
      }
      if (isStandaloneHost && (
        pathname === '/admin' || pathname.startsWith('/admin/') || pathname.startsWith('/api/admin/') || isAdminSpaPath(pathname)
      )) {
        return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
      }
      if (pathname === '/admin' || pathname.startsWith('/admin/') || pathname.startsWith('/api/admin/')) {
        const res = await admin.handle(request, url)
        if (res) return res
      }
      if (accountService && (pathname === '/account' || pathname.startsWith('/account/'))) {
        const hostName = url.hostname.toLowerCase()
        let appHost = ''
        if (appOrigin) { try { appHost = new URL(appOrigin).hostname.toLowerCase() } catch { /* ignore */ } }
        if (!hosted || hostName === hosted.front || hostName === hosted.domain || (appHost && hostName === appHost)) {
          return accountService.handle(request, url, bun)
        }
      }
      if (hosted) {
        const name = url.hostname.toLowerCase()
        if (front && name === hosted.front) return front(request, url, bun)
        if (name.endsWith(`.${hosted.domain}`)) {
          const slug = name.slice(0, -(hosted.domain.length + 1))
          const isPageNav = (request.method === 'GET' || request.method === 'HEAD')
            && !request.headers.get('upgrade')
            && !pathname.startsWith('/api/')
            && !pathname.startsWith('/ws')
            && !pathname.startsWith('/files/')
            && pathname !== '/invite.jpg'
            && (!pathname.includes('.') || pathname === '/index.html')
          const place = hosted.at(name)
          if (place) {
            if (isPageNav) {
              return new Response(null, {
                status: 302,
                headers: {
                  Location: `${appOrigin.replace(/\/$/, '')}/i/${encodeURIComponent(slug)}${url.search}`,
                  'Cache-Control': 'no-store',
                  'Referrer-Policy': 'no-referrer',
                },
              })
            }
            return place.answer(request, bun)
          }
          // Said in a way the app can tell from an outage: this one leaves the list, for good.
          if (hosted.gone(name)) return new Response(langOf(request) === 'fr' ? 'Ce serveur a été supprimé.' : 'This server was deleted.', { status: 410, headers: { 'content-type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' } })
          if (/^g-[a-f0-9]{16}$/i.test(slug)) {
            return new Response(langOf(request) === 'fr' ? 'Les salons temporaires invités ne sont plus disponibles.' : 'Temporary guest rooms are no longer available.', {
              status: 410,
              headers: {
                'Content-Type': 'text/plain; charset=utf-8',
                'Access-Control-Allow-Origin': '*',
                'X-Robots-Tag': 'noindex, nofollow',
                'Referrer-Policy': 'no-referrer',
                'Cache-Control': 'no-store',
              },
            })
          }
          return new Response(langOf(request) === 'fr' ? 'Aucun serveur à cette adresse.' : 'No server at this address.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })
        }
      }
      if (!hosted) {
        if (standaloneHome) {
          const homeRes = await standaloneHome(request, url, bun)
          if (homeRes.handled) return homeRes.response
        }
        if (standaloneWords && (pathname === '/api/feedback/stt' || pathname === '/api/f/stt')) {
          return standaloneWords.spokenFeedback(request, url)
        }
        if (standaloneWords && pathname === '/api/feedback') {
          return standaloneWords.feedback(request, url)
        }
        if (pathname.startsWith('/feedback/')) {
          const fbRes = feedbackLink(url)
          if (fbRes) return fbRes
        }
        if (standaloneWords && pathname === '/api/translate') {
          return standaloneWords.translate(request, url)
        }
        if (pathname === '/api/gifs' && request.method === 'GET') {
          const ip = trustedClientIp(request, bun, 'local')
          return gifs.find(url, ip)
        }
        if (pathname === '/api/preview' && request.method === 'GET') {
          const ip = trustedClientIp(request, bun, 'local')
          return previews.handle(url, ip)
        }
      }
      return root.answer(request, bun)
      }
      try {
        const res = await dispatch()
        if (isWsUpgrade && res !== undefined) wsGuard.release(wsIp)
        return withSecHeaders(res)
      } catch (err) {
        if (isWsUpgrade) wsGuard.release(wsIp)
        throw err
      }
    },
    websocket: {
      maxPayloadLength: 1024 * 1024,
      idleTimeout: 120,
      perMessageDeflate: false,
      open(socket) {
        if ('home' in socket.data) return
        if ('pipe' in socket.data) return openPipe(socket as ServerWebSocket<Pipe>)
        socket.data.at.open(socket as ServerWebSocket<Session>)
      },
      message(socket, raw) {
        if ('home' in socket.data) return home?.message(socket as ServerWebSocket<HomeSession>, raw)
        if ('pipe' in socket.data) {
          const { up, held } = socket.data
          if (up?.readyState === WebSocket.OPEN) up.send(raw)
          else if (held.length < 64) held.push(raw)
          return
        }
        socket.data.at.message(socket as ServerWebSocket<Session>, raw)
      },
      close(socket) {
        wsGuard.release(socket.data.ip || 'unknown')
        if ('home' in socket.data) return home?.close(socket as ServerWebSocket<HomeSession>)
        if ('pipe' in socket.data) { socket.data.up?.close(); return }
        socket.data.at.close(socket as ServerWebSocket<Session>)
      },
    },
  })

  return { server, secure: Boolean(cert && key) }
}
