import type { Place } from '../types'

/** The small picture of a shared screen. */
export const watchAnswers = (place: Place) => {
  const { given, store, voices, uploads } = place

  async function streamPreview(request: Request, pathname: string): Promise<Response> {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization, content-type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Cache-Control': 'no-store',
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    const callerId = uploads.get((request.headers.get('authorization') ?? '').replace(/^Bearer /, ''))
    const caller = callerId ? store.member(callerId) : undefined
    if (!callerId || !caller) return new Response(null, { status: 401, headers: cors })
    const parts = pathname.slice('/api/stream-preview/'.length).split('/').filter(Boolean).map((p) => {
      try { return decodeURIComponent(p) } catch { return '' }
    })
    if (request.method === 'POST' && parts.length === 1) {
      const channelId = parts[0]!
      const seat = voices.get(callerId)
      if (!seat || seat.channel !== channelId || !seat.screen) return new Response(null, { status: 403, headers: cors })
      const ctype = (request.headers.get('content-type') ?? '').toLowerCase()
      if (!ctype.startsWith('image/jpeg')) return new Response(null, { status: 415, headers: cors })
      const buf = new Uint8Array(await request.arrayBuffer())
      if (buf.length < 32 || buf.length > place.watch.STREAM_PREVIEW_MAX_BYTES || buf[0] !== 0xff || buf[1] !== 0xd8) {
        return new Response(null, { status: 400, headers: cors })
      }
      const now = Date.now()
      if (place.watch.streamPreviews.size >= place.watch.STREAM_PREVIEW_MAX_ENTRIES) {
        for (const [k, v] of place.watch.streamPreviews) if (now - v.updatedAt > place.watch.STREAM_PREVIEW_TTL_MS) place.watch.streamPreviews.delete(k)
        if (place.watch.streamPreviews.size >= place.watch.STREAM_PREVIEW_MAX_ENTRIES) {
          const oldest = place.watch.streamPreviews.keys().next().value
          if (oldest) place.watch.streamPreviews.delete(oldest)
        }
      }
      place.watch.streamPreviews.set(`${channelId}:${callerId}`, { bytes: buf, updatedAt: now })
      return new Response(null, { status: 204, headers: cors })
    }
    if (request.method === 'GET' && parts.length === 2) {
      const [channelId, memberId] = parts as [string, string]
      const room = store.channel(channelId)
      if (!room || !place.rights.enters(room, caller)) return new Response(null, { status: 403, headers: cors })
      const seat = voices.get(memberId)
      const key = `${channelId}:${memberId}`
      const entry = place.watch.streamPreviews.get(key)
      if (!seat || seat.channel !== channelId || !seat.screen || !entry || Date.now() - entry.updatedAt > place.watch.STREAM_PREVIEW_TTL_MS) {
        place.watch.streamPreviews.delete(key)
        return new Response(null, { status: 404, headers: cors })
      }
      given.onTelemetry?.('feat_stream_preview', 'hover')
      return new Response(entry.bytes, { status: 200, headers: { ...cors, 'Content-Type': 'image/jpeg' } })
    }
    return new Response(null, { status: 404, headers: cors })
  }

  return { streamPreview }
}
