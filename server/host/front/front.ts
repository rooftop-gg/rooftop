import { timingSafeEqual } from 'node:crypto'
import { PROTOCOL, type FrontInfo } from '../../../shared/protocol'
import { toPublicAuthMethods } from '../../services/auth-methods'
import { trustedClientIp } from '../../place/request'
import type { Listener } from '../../place/types'
import { feedbackLink } from '../feedback'
import type { Host, Hosted } from '../types'
import { siteFeedback } from './from-site'
import { openHomeHttp } from './home-http'
import { verifyHostSecret } from '../place-hosts'
import { placesAnswers } from './places'
import { telemetryAnswers } from './telemetry'
import { wordAnswers } from './words'

/** The front desk of a host of places: the app asks it for a place. Nobody reads it: a browser goes on to the site. */
export const openFront = (host: Host, hosted: Hosted) => {
  const { appOrigin, numbersKey, steps, gifs, previews, translator, home } = host
  const { screenError, telemetry, audioIncident } = telemetryAnswers(host, hosted)
  const { spokenFeedback, feedback, feedbackModule, translate } = wordAnswers(host, hosted)
  const { places, internalPlaces } = placesAnswers(host, hosted)
  const homeHttp = openHomeHttp(host, hosted)

  return async (request: Request, url: URL, bun: Listener): Promise<Response> => {
    if (url.pathname === '/api/info') {
      const extFeedback = Boolean(host.admin?.extension?.onFeedback)
      const gifsOn = Boolean(process.env.ROOFTOP_KLIPY_KEY?.trim())
      const feedbackOn = extFeedback || Boolean(process.env.FEEDBACK_MAIL_TO?.trim() || process.env.ZENHOOK_FEEDBACK_URL?.trim() || process.env.ZENHOOK_FEEDBACK_SERVER_KEY?.trim())
      const auth = host.accountService?.authMethods() ?? toPublicAuthMethods(host.authMethodsService.current(), Boolean(host.mailService.getMailer() || (process.env.RESEND_API_KEY ?? '').trim() || process.env.ROOFTOP_MAIL_LOG === '1'))
      const uploadMaxBytes = host.uploadLimitService.maxBytes()
      const hostRegions = host.placeHosts && host.placeHosts.regions.length > 1 ? [...host.placeHosts.regions] : null
      return Response.json({ app: 'rooftop', protocol: PROTOCOL, places: hosted.domain, ...(hosted.main ? { main: host.spaces.placeAddress(request, url, hosted.main) } : {}), ...(translator.enabled() ? { translate: true } : {}), gifs: gifsOn, feedback: feedbackOn, auth, uploadMaxBytes, ...(hostRegions ? { hostRegions } : {}) } satisfies FrontInfo, { headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } })
    }
    // An error on someone's screen, for the errors channel. Plain text, so no browser asks first.
    if (url.pathname === '/api/report' && request.method === 'POST') return screenError(request, trustedClientIp(request, bun))
    // Authenticated mic/audio UX telemetry (plus origin-checked pre-auth invite link opens):
    // stores ONLY anonymous daily aggregates in steps.db.
    if (url.pathname === '/api/telemetry') return telemetry(request, trustedClientIp(request, bun))
    if (url.pathname === '/api/audio-incident') return audioIncident(request)
    if (url.pathname === '/api/f' || url.pathname.startsWith('/api/f/')) return feedbackModule(request, url)
    if (url.pathname === '/api/feedback/stt') return spokenFeedback(request)
    if (url.pathname === '/api/feedback/site') return siteFeedback(host, request)
    if (url.pathname === '/api/feedback') return feedback(request, url)
    if (url.pathname.startsWith('/feedback/')) {
      const fbBase = host.extensionHost ? `https://${host.extensionHost}` : appOrigin
      const fbRes = feedbackLink(url, fbBase)
      if (fbRes) return fbRes
    }
    if (url.pathname === '/api/translate') return translate(request)
    const homeRes = await homeHttp(request, url, bun)
    if (homeRes.handled) return homeRes.response as Response
    if (url.pathname === '/api/gifs' && request.method === 'GET') return gifs.find(url, trustedClientIp(request, bun))
    if (url.pathname === '/api/preview' && request.method === 'GET') return previews.handle(url, trustedClientIp(request, bun))
    if (url.pathname === '/guest' || url.pathname === '/guest/') {
      if (request.method === 'GET' || request.method === 'HEAD') {
        return new Response(null, { status: 302, headers: { Location: `${appOrigin.replace(/\/$/, '')}/app/`, 'Cache-Control': 'no-store' } })
      }
      return new Response('Gone', { status: 410, headers: { 'Cache-Control': 'no-store' } })
    }
    if (url.pathname === '/api/guest-rooms') {
      return Response.json({ error: 'gone' }, { status: 410, headers: { 'Cache-Control': 'no-store' } })
    }
    if (url.pathname === '/api/places') return places(request, url, bun)
    if (url.pathname === '/api/internal/places' || url.pathname.startsWith('/api/internal/places/')) {
      return internalPlaces(request, url)
    }
    if (url.pathname === '/api/internal/node-stats' && request.method === 'GET') {
      const secret = host.placeHostSecret
      const auth = request.headers.get('authorization') ?? ''
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
      if (!secret || !verifyHostSecret(token, secret)) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
      return Response.json({ host: host.nodeMetrics.localNode() }, { headers: { 'Cache-Control': 'no-store' } })
    }
    // How far people got, for a program that shows the host's key: the weekly reading, with nobody on the machine.
    if (url.pathname === '/api/numbers') {
      const shown = Buffer.from(request.headers.get('authorization') ?? '')
      const wanted = Buffer.from(`Bearer ${numbersKey}`)
      if (!numbersKey || !steps || shown.length !== wanted.length || !timingSafeEqual(shown, wanted)) return new Response('Not found', { status: 404 })
      return Response.json({ ...steps.report(host.spaces.ours), ...(home ? { engagement: home.numbers(), desktopFleet: home.desktopFleet(), agentObs: home.agentObs(30) } : {}), live: host.numbers.liveNumbers() }, { headers: { 'Cache-Control': 'no-store' } })
    }
    if (url.pathname.startsWith('/api/')) {
      return Response.json({ error: 'not_found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
    }
    return Response.redirect(`https://${hosted.domain}/`, 301)
  }
}
