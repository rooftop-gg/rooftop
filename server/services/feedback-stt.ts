/**
 * Real-time voice feedback STT proxy and voice command parser for Rooftop.
 * Proxies short WAV/WebM/OGG speech chunks to an optional external STT bridge (ROOFTOP_STT_URL)
 * or falls back to ROOFTOP_TRANSCRIBE_URL / GROQ_API_KEY / OPENAI_API_KEY.
 */

/** The Whisper service to ask, by which key is set: the address of Groq has an `/openai` in it, the one of OpenAI has not. */
export function resolveWhisperStt(env: Record<string, string | undefined> = process.env): { url: string; key: string; model: string; provider: string } | null {
  const customUrl = env.ROOFTOP_TRANSCRIBE_URL?.trim()
  const customModel = env.ROOFTOP_TRANSCRIBE_MODEL?.trim()
  if (customUrl) return { url: customUrl, key: env.ROOFTOP_TRANSCRIBE_KEY?.trim() ?? '', model: customModel || 'whisper-1', provider: 'custom' }
  const groqKey = env.GROQ_API_KEY?.trim()
  if (groqKey) return { url: 'https://api.groq.com/openai/v1/audio/transcriptions', key: groqKey, model: customModel || 'whisper-large-v3-turbo', provider: 'groq' }
  const openaiKey = env.OPENAI_API_KEY?.trim()
  if (openaiKey) return { url: 'https://api.openai.com/v1/audio/transcriptions', key: openaiKey, model: customModel || 'whisper-1', provider: 'openai' }
  return null
}

export type FeedbackVoiceVerb = 'words' | 'send' | 'cancel'

const MAX_CHUNK_BYTES = 4 * 1024 * 1024
const WINDOW_MS = 15 * 60_000
const MAX_CHUNKS_PER_WINDOW = 240
/** The module asks for the words so far at most every 300 ms: speaking without a stop stays under this. */
const MAX_LIVE_PER_WINDOW = 3000

const MAX_RATE_KEYS = 5000
const rateMap = new Map<string, number[]>()

/** Reset in-memory STT rate buckets (tests only). */
export function resetFeedbackSttRateForTests(): void {
  rateMap.clear()
}

export function allowChunk(who: string, most: number, now = Date.now()): boolean {
  const existing = rateMap.get(who)
  if (existing) {
    const recent = existing.filter((t) => now - t < WINDOW_MS)
    if (recent.length >= most) {
      rateMap.set(who, recent)
      return false
    }
    recent.push(now)
    rateMap.set(who, recent)
    return true
  }
  if (rateMap.size >= MAX_RATE_KEYS) {
    for (const [k, stamps] of rateMap) {
      const alive = stamps.filter((t) => now - t < WINDOW_MS)
      if (alive.length === 0) rateMap.delete(k)
      else rateMap.set(k, alive)
    }
    // Fail closed if 5,000 active buckets are all live: never wipe throttled callers.
    if (rateMap.size >= MAX_RATE_KEYS) return false
  }
  rateMap.set(who, [now])
  return true
}

const plain = (text: string): string => text.toLowerCase().replace(/[’‘`]/g, "'").trim()
const bare = (text: string): string => plain(text).replace(/[^\p{L}\p{N}' -]/gu, ' ').replace(/\s+/g, ' ').trim()

const SEND_WORDS = new Set([
  'envoie',
  'envoie le',
  'envoie-le',
  'envoie la',
  'envoie-la',
  'envoyer',
  'vas-y',
  'vas y',
  "c'est bon",
  "c'est tout",
  "c'est tout envoie",
  'tu peux envoyer',
  'send',
  'send it',
  "that's all",
  "that's it",
  'go ahead',
])

const CANCEL_WORDS = new Set([
  'annule',
  'annuler',
  'laisse tomber',
  'oublie',
  'oublie ça',
  'non rien',
  'rien',
  'cancel',
  'never mind',
  'nevermind',
  'forget it',
])

export function parseFeedbackVerb(text: string): FeedbackVoiceVerb {
  const w = bare(text)
  if (!w) return 'words'
  if (SEND_WORDS.has(w)) return 'send'
  if (CANCEL_WORDS.has(w)) return 'cancel'
  return 'words'
}

export async function transcribeFeedbackChunk(
  audio: Uint8Array,
  kind: string,
  lang: string,
): Promise<{ text: string; engine: string } | { error: 'unconfigured' | 'failed'; detail?: string }> {
  const normLang = /^[a-z]{2}/.exec(lang.toLowerCase())?.[0] ?? 'fr'
  const sttUrl = process.env.ROOFTOP_STT_URL?.trim()
  const sttKey = (process.env.ROOFTOP_STT_KEY || process.env.ROOFTOP_TRANSCRIBE_KEY || '').trim()

  if (sttUrl) {
    try {
      const target = new URL(sttUrl)
      target.searchParams.set('lang', normLang)
      target.searchParams.set('kind', kind || 'wav')
      const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' }
      if (sttKey) headers.Authorization = `Bearer ${sttKey}`
      const res = await fetch(target.toString(), {
        method: 'POST',
        headers,
        body: Buffer.from(audio),
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) return { error: 'failed', detail: `${res.status}` }
      const data = (await res.json().catch(() => ({}))) as { text?: unknown; engine?: unknown }
      return {
        text: typeof data.text === 'string' ? data.text.trim() : '',
        engine: typeof data.engine === 'string' ? data.engine : 'external-stt',
      }
    } catch (err) {
      return { error: 'failed', detail: err instanceof Error ? err.message : String(err) }
    }
  }

  const target = resolveWhisperStt()
  if (!target) return { error: 'unconfigured' }
  const { url, key } = target
  const model =
    process.env.ROOFTOP_TRANSCRIBE_MODEL?.trim() ||
    (url.includes('groq.com') ? 'whisper-large-v3-turbo' : 'whisper-1')

  const form = new FormData()
  const ext = /^[a-z0-9]{2,6}$/i.test(kind) ? kind.toLowerCase() : 'wav'
  form.append('file', new Blob([Buffer.from(audio)], { type: `audio/${ext}` }), `chunk.${ext}`)
  form.append('model', model)
  form.append('language', normLang)
  form.append('response_format', 'json')

  const headers: Record<string, string> = {}
  if (key) headers.Authorization = `Bearer ${key}`
  try {
    const res = await fetch(url, { method: 'POST', headers, body: form, signal: AbortSignal.timeout(15_000) })
    if (!res.ok) return { error: 'failed', detail: `${res.status}` }
    const data = (await res.json().catch(() => ({}))) as { text?: unknown }
    return { text: typeof data.text === 'string' ? data.text.trim() : '', engine: 'whisper' }
  } catch (err) {
    return { error: 'failed', detail: err instanceof Error ? err.message : String(err) }
  }
}

export async function handleFeedbackStt(request: Request, who: string, streams = false): Promise<Response> {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Cache-Control': 'no-store',
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return Response.json({ error: 'method' }, { status: 405, headers: cors })
  if (!allowChunk(streams ? `live:${who}` : who, streams ? MAX_LIVE_PER_WINDOW : MAX_CHUNKS_PER_WINDOW)) return Response.json({ error: 'slow' }, { status: 429, headers: cors })

  const url = new URL(request.url)
  let lang = (url.searchParams.get('lang') || 'fr').slice(0, 12)
  let kind = (url.searchParams.get('kind') || '').slice(0, 12)
  const isFinal = url.searchParams.get('final') !== '0'
  const allowCommands = !streams && url.searchParams.get('commands') !== '0'
  const ctype = request.headers.get('content-type') || ''

  let audio: Uint8Array
  if (ctype.includes('multipart/form-data')) {
    let form: Awaited<ReturnType<Request['formData']>>
    try {
      form = await request.formData()
    } catch {
      return Response.json({ error: 'bad_form' }, { status: 400, headers: cors })
    }
    const file = form.get('file') ?? form.get('audio')
    if (!(file instanceof Blob) || file.size === 0) return Response.json({ error: 'empty' }, { status: 400, headers: cors })
    if (file.size > MAX_CHUNK_BYTES) return Response.json({ error: 'too_large' }, { status: 413, headers: cors })
    if (typeof form.get('lang') === 'string') lang = String(form.get('lang')).slice(0, 12)
    if (!kind) {
      const name = (file as File).name || ''
      kind = name.split('.').pop()?.toLowerCase() || (file.type.includes('wav') ? 'wav' : 'webm')
    }
    audio = new Uint8Array(await file.arrayBuffer())
  } else {
    const buf = await request.arrayBuffer().catch(() => null)
    if (!buf || buf.byteLength === 0) return Response.json({ error: 'empty' }, { status: 400, headers: cors })
    if (buf.byteLength > MAX_CHUNK_BYTES) return Response.json({ error: 'too_large' }, { status: 413, headers: cors })
    if (!kind) kind = ctype.includes('wav') ? 'wav' : ctype.includes('ogg') ? 'ogg' : 'webm'
    audio = new Uint8Array(buf)
  }

  const out = await transcribeFeedbackChunk(audio, kind, lang)
  if ('error' in out) {
    return Response.json(
      { error: out.error, ...(out.detail ? { detail: out.detail } : {}) },
      { status: out.error === 'unconfigured' ? 503 : 502, headers: cors },
    )
  }

  const verb: FeedbackVoiceVerb = isFinal && allowCommands ? parseFeedbackVerb(out.text) : 'words'
  return Response.json(
    { ok: true, text: verb === 'words' ? out.text : '', rawText: out.text, verb, engine: out.engine },
    { headers: cors },
  )
}
