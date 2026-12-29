import { sortCatchupItems, type CatchupServerSummary, type HomeCatchupResponse } from '../../../shared/home-catchup'
import type { Place } from '../types'

/** What whoever asks missed here, when this server is their only one. */
export const catchupAnswers = (place: Place) => {
  const { given, store, uploads } = place

  function catchup(request: Request, url: URL): Response {
    const CATCHUP_CORS = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization, content-type',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Max-Age': '86400',
      'Cache-Control': 'no-store',
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CATCHUP_CORS })
    if (request.method !== 'GET') return Response.json({ error: 'GET only' }, { status: 405, headers: CATCHUP_CORS })
    const callerId = uploads.get((request.headers.get('authorization') ?? '').replace(/^Bearer /, ''))
    const found = callerId ? store.member(callerId) : null
    if (!found) return Response.json({ error: 'not connected' }, { status: 401, headers: CATCHUP_CORS })
    if (found.banned || found.left) return Response.json({ error: 'banned' }, { status: 403, headers: CATCHUP_CORS })
    const rawLimit = Number(url.searchParams.get('limit') ?? '40')
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(60, Math.floor(rawLimit))) : 40
    const rawRows = place.catchup.catchupForMember(found)
    const items = sortCatchupItems(rawRows).slice(0, limit)
    const placeInfo = place.page.info()
    const slug = given.slug ?? 'hub'
    const unread = rawRows.reduce((s, it) => s + it.unread, 0)
    const mentions = rawRows.reduce((s, it) => s + it.mentions, 0)
    const liveCount = rawRows.reduce((s, it) => s + it.liveCount, 0)
    const servers: CatchupServerSummary[] = [{
      slug,
      name: placeInfo.name || slug,
      ...(placeInfo.icon ? { icon: placeInfo.icon } : {}),
      unread,
      mentions,
      liveCount,
    }]
    const payload: HomeCatchupResponse = {
      items,
      servers,
      totalUnread: unread,
      totalMentions: mentions,
      generatedAt: given.now ? given.now() : Date.now(),
    }
    return Response.json(payload, { headers: CATCHUP_CORS })
  }

  return { catchup }
}
