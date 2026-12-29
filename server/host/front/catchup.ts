import type { RoomNotifyMode } from '../../../shared/home'
import { sortCatchupItems, type CatchupChannelItem, type CatchupServerSummary, type HomeCatchupResponse } from '../../../shared/home-catchup'
import type { Home, Host, Hosted } from '../types'
import { signedInTo } from './signed-in'

/** What someone missed on every server they are on, for the home. */
export const catchupAnswers = (host: Host, hosted: Hosted) => {
  const signedIn = signedInTo(host, hosted)
  async function catchup(home: Home, request: Request, url: URL): Promise<Response> {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
      'Cache-Control': 'no-store',
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    if (request.method !== 'GET') return Response.json({ error: 'method' }, { status: 405, headers: cors })
    const claim = await signedIn(request)
    if (!claim) {
      return Response.json({ error: 'auth' }, { status: 403, headers: cors })
    }
    const rawLimit = Number(url.searchParams.get('limit') ?? '40')
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(60, Math.floor(rawLimit))) : 40
    const serverFilter = (url.searchParams.get('server') ?? '').trim().toLowerCase()
    const spaces = home.spacesOf(claim.account).slice(0, 40)
    const seenSlugs = new Set<string>()
    const slugs: Array<{ slug: string; name?: string; icon?: string }> = []
    for (const sp of spaces) {
      if (seenSlugs.has(sp.slug)) continue
      seenSlugs.add(sp.slug)
      slugs.push({ slug: sp.slug, name: sp.name, ...(sp.icon ? { icon: sp.icon } : {}) })
    }
    if (hosted.main && !home.hasLeftMain(claim.account) && !seenSlugs.has(hosted.main)) {
      seenSlugs.add(hosted.main)
      slugs.push({ slug: hosted.main })
    }
    const allItems: CatchupChannelItem[] = []
    const servers: CatchupServerSummary[] = []
    const roomNotify = (roomId: string, fallback: RoomNotifyMode): RoomNotifyMode =>
      home.roomNotifyOf(claim.account, roomId, fallback)
    for (const entry of slugs) {
      const livePlace = hosted.at(`${entry.slug}.${hosted.domain}`)
      if (!livePlace) continue
      const rows = livePlace.catchupForAccount(claim.account, { slug: entry.slug, roomNotify })
      const placeInfo = livePlace.info()
      const unread = rows.reduce((s, r) => s + r.unread, 0)
      const mentions = rows.reduce((s, r) => s + r.mentions, 0)
      const liveCount = rows.reduce((s, r) => s + r.liveCount, 0)
      const memberRow = livePlace.store.memberOfAccount(claim.account)
      if (rows.length > 0 || (memberRow && !memberRow.banned && !memberRow.left)) {
        servers.push({
          slug: entry.slug,
          name: placeInfo.name || entry.name || entry.slug,
          ...((placeInfo.icon || entry.icon) ? { icon: (placeInfo.icon || entry.icon)! } : {}),
          unread,
          mentions,
          liveCount,
        })
      }
      allItems.push(...rows)
    }
    const filteredItems = serverFilter ? allItems.filter((r) => r.serverSlug.toLowerCase() === serverFilter) : allItems
    const items = sortCatchupItems(filteredItems).slice(0, limit)
    const totalUnread = servers.reduce((s, sv) => s + sv.unread, 0)
    const totalMentions = servers.reduce((s, sv) => s + sv.mentions, 0)
    const payload: HomeCatchupResponse = {
      items,
      servers,
      totalUnread,
      totalMentions,
      generatedAt: Date.now(),
    }
    return Response.json(payload, { headers: cors })
  }

  return { catchup }
}
