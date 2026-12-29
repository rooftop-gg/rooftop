/**
 * GIFs found on KLIPY (klipy.com) for the app's GIF board: the key stays on this server, the app asks it what fits a
 * word or what is popular and gets only what it shows. An answer is kept ten minutes, so a word many people type asks
 * KLIPY once, and one address asks at most a search a second.
 */
import type { Gif } from '../../shared/protocol'

const KEPT = 10 * 60_000
const MOST_KEPT = 2000
const PER_MINUTE = 60
const PER_PAGE = 24

interface KlipyFile { url: string; width: number; height: number }
interface KlipyGif { slug?: string; title?: string; type?: string; file?: Record<string, Record<string, KlipyFile | undefined> | undefined> }

/** The same GIF in what a message shows (md) and what the board shows (sm), as animated WebP, else as GIF. */
function gifOf(item: KlipyGif): Gif | null {
  const pick = (size: string): KlipyFile | undefined => item.file?.[size]?.webp ?? item.file?.[size]?.gif
  const shown = pick('md') ?? pick('sm')
  const small = pick('sm') ?? shown
  if (item.type && item.type !== 'gif') return null
  if (!shown?.url || !small?.url || !(shown.width > 0) || !(shown.height > 0)) return null
  return { url: shown.url, preview: small.url, width: shown.width, height: shown.height, title: String(item.title ?? '').slice(0, 100) }
}

export function openGifs({ key = process.env.ROOFTOP_KLIPY_KEY ?? '', api = process.env.ROOFTOP_KLIPY_API ?? 'https://api.klipy.com', failed }: { key?: string; api?: string; failed?: (why: string) => void } = {}) {
  const kept = new Map<string, { at: number; body: string }>()
  const asked = new Map<string, number[]>()
  const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
  const answer = (status: number, body: string): Response => new Response(body, { status, headers })
  const none = JSON.stringify({ gifs: [], more: false })

  return {
    /** `?q=` a word, none for what is popular; `page`, `lang`, and `who`: an id the app keeps, never the account. */
    async find(url: URL, from: string): Promise<Response> {
      if (!key) return answer(503, none)
      const now = Date.now()
      const recent = (asked.get(from) ?? []).filter((at) => now - at < 60_000)
      if (recent.length >= PER_MINUTE) return answer(429, none)
      asked.set(from, [...recent, now])
      if (asked.size > 10_000) for (const [one, times] of asked) if (times.every((at) => now - at >= 60_000)) asked.delete(one)
      const q = (url.searchParams.get('q') ?? '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 80)
      const page = Math.min(20, Math.max(1, Math.floor(Number(url.searchParams.get('page')) || 1)))
      const locale = url.searchParams.get('lang') === 'fr' ? 'fr' : 'us'
      const who = (url.searchParams.get('who') ?? '').replace(/[^\w-]/g, '').slice(0, 64) || 'rooftop'
      const id = `${q}|${page}|${locale}`
      const known = kept.get(id)
      if (known && now - known.at < KEPT) return answer(200, known.body)
      const query = new URLSearchParams({ page: String(page), per_page: String(PER_PAGE), customer_id: who, locale, content_filter: 'medium', format_filter: 'webp,gif' })
      if (q) query.set('q', q)
      try {
        const got = await fetch(`${api}/api/v1/${key}/gifs/${q ? 'search' : 'trending'}?${query}`, { signal: AbortSignal.timeout(8000) })
        if (!got.ok) { failed?.(`KLIPY answered ${got.status}`); return answer(502, none) }
        const read = await got.json() as { data?: { data?: KlipyGif[]; has_next?: boolean } }
        const body = JSON.stringify({ gifs: (read.data?.data ?? []).flatMap((item) => gifOf(item) ?? []), more: !!read.data?.has_next })
        if (kept.size >= MOST_KEPT) kept.delete(kept.keys().next().value!)
        kept.set(id, { at: now, body })
        return answer(200, body)
      } catch (error) {
        failed?.(`KLIPY did not answer: ${error instanceof Error ? error.message : String(error)}`)
        return answer(502, none)
      }
    },
  }
}
