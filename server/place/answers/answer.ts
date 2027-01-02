import { LINE_HEADER } from '../../gate/gate'
import { base64url } from '../keys'
import { isTrustedProxyIp, trustedClientCountry, trustedClientIp } from '../request'
import type { Listener, Live, Place, Session } from '../types'
import { calendarAnswers } from './calendar'
import { catchupAnswers } from './catchup'
import { directoryAnswers } from './directory'
import { watchAnswers } from './watch'
import { webhookAnswers } from './webhooks'

/** A request for this place: its socket, its files, what it says of itself, and for any other address the app's page. */
export const openAnswer = (place: Place) => {
  const { file } = place
  const { webhook } = webhookAnswers(place)
  const { who } = directoryAnswers(place)
  const { catchup } = catchupAnswers(place)
  const { calendar } = calendarAnswers(place)
  const { streamPreview } = watchAnswers(place)

  return async (live: Live, request: Request, bun: Listener): Promise<Response | undefined> => {
    const url = new URL(request.url)
    const { pathname } = url
    if (pathname === '/ws') {
      const ip = trustedClientIp(request, bun)
      const country = trustedClientCountry(request, bun)
      const peer = bun.requestIP(request)?.address ?? ''
      const rawProto = ((isTrustedProxyIp(peer) ? request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() : '') || url.protocol.replace(/:$/, '')).toLowerCase()
      const proto = rawProto === 'https' ? 'https' : 'http'
      const host = url.host
      const origin = host ? `${proto}://${host}` : url.origin
      const line = request.headers.get(LINE_HEADER)
      const session: Session = { at: live, ...(line ? { line } : {}), nonce: base64url(crypto.getRandomValues(new Uint8Array(24))), id: null, sid: null, ...(ip ? { ip } : {}), ...(country ? { country } : {}), origin, metricUA: (request.headers.get('user-agent') ?? '').slice(0, 300), phone: /^Rooftop(?:Android|IOS)\//.test(request.headers.get('user-agent') ?? ''), key: null, rp: place.door.rpOf(url.hostname), enrol: '', upload: base64url(crypto.getRandomValues(new Uint8Array(24))), mails: 0, pass: '', tokens: 20, stamp: performance.now() }
      return bun.upgrade(request, { data: session }) ? undefined : new Response('WebSocket expected', { status: 426 })
    }
    // Incoming Discord- & GitHub-compatible webhooks (cryptographically token-authenticated, strictly rate-limited).
    if (pathname.startsWith('/api/webhooks/')) return webhook(request, url, pathname, bun)
    // Any client may ask a server what it is before knocking (a phone app, another origin).
    if (pathname === '/api/files') return place.files.upload(request, url)
    if (pathname.startsWith('/files/') && (request.method === 'GET' || request.method === 'HEAD')) return place.files.picture(pathname.slice(7), request)
    // Who is here and in which room, names and nothing else, for someone who belongs here: their
    // account's pass says so. And the link they may send, as anyone in is given it.
    if ((pathname === '/api/who' || pathname === '/api/leave') && request.method === 'POST') return who(request, url, pathname)
    if (pathname === '/api/home/catchup') return catchup(request, url)
    if (pathname.startsWith('/api/stream-preview/')) return streamPreview(request, pathname)
    if (pathname.startsWith('/api/calendar/') || (pathname.startsWith('/api/events/') && pathname.endsWith('/calendar.ics'))) return calendar(request, url, pathname)
    if (pathname === '/api/info') return Response.json({ ...place.page.info(), rp: place.door.rpOf(url.hostname) }, { headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } })
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Not found', { status: 404 })
    if (pathname === '/invite.jpg') return place.page.invitation(request)
    // The app's page, whatever the address: it reads the path itself.
    if (!pathname.includes('.') || pathname === '/index.html') return (await place.page.page(request)) ?? new Response('The client is not built yet: run `bun run build`.', { status: 404 })
    return (await file(pathname)) ?? new Response('Not found', { status: 404 })
  }
}
