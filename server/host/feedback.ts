/**
 * Product feedback storage for Rooftop, and its viewer: only the team's back office shows it (`serveFeedback`).
 * Flat files under `${data}/feedback/${token}.json` (+ optional `.jpg`/`.png`), pruned at 180 days / 1000 items.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripImageMetadata } from '../../shared/image-meta'
import type { FeedbackSubmission } from '../admin/extension'
import { feedbackSent } from '../services/zenhook'
import type { Host } from './types'

export interface StoredFeedback {
  at: string
  name: string
  account?: string
  text: string
  view: string
  version: string
  size: string
  platform: string
  source?: string
  spoken?: boolean
  shot: string
  shots?: string[]
  video?: string
  diagnostics?: string
}

const MOST_TEXT = 4000
const MOST_DIAGNOSTICS = 32_000
const MOST_SHOT = 4_000_000
const MOST_SHOTS = 6
const MOST_VIDEO = 12_000_000
const PER_DAY = 30
const DAY_MS = 86_400_000
const KEPT_MS = 180 * DAY_MS
const MOST_KEPT = 1000
const TOKEN_RE = /^[0-9a-f]{32}$/
const SENT_ID_RE = /^[A-Za-z0-9_-]{16,64}$/

const rateByWho = new Map<string, number[]>()

function paced(who: string): boolean {
  const now = Date.now()
  const kept = (rateByWho.get(who) ?? []).filter((at) => now - at < DAY_MS)
  if (kept.length >= PER_DAY) { rateByWho.set(who, kept); return false }
  kept.push(now)
  rateByWho.set(who, kept)
  return true
}

function pictureOf(raw: unknown): { bytes: Uint8Array; ext: 'jpg' | 'png' } | null {
  if (typeof raw !== 'string' || !raw.startsWith('data:image/')) return null
  const comma = raw.indexOf(',')
  if (comma < 0) return null
  const b64 = raw.slice(comma + 1)
  if (!b64 || b64.length > Math.ceil(MOST_SHOT * 1.38)) return null
  const buf = Buffer.from(b64, 'base64')
  if (!buf.length || buf.length > MOST_SHOT) return null
  // Validate JPEG or PNG magic bytes and strip EXIF/metadata before saving
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { bytes: stripImageMetadata(buf, 'image/jpeg'), ext: 'jpg' }
  }
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { bytes: stripImageMetadata(buf, 'image/png'), ext: 'png' }
  }
  return null
}

function videoOf(raw: unknown): { bytes: Uint8Array; ext: 'mp4' | 'webm' | 'mov' } | null {
  if (typeof raw !== 'string' || !raw.startsWith('data:video/')) return null
  const comma = raw.indexOf(',')
  if (comma < 0) return null
  const head = raw.slice(0, comma).toLowerCase()
  if (!head.includes(';base64')) return null
  const b64 = raw.slice(comma + 1)
  if (!b64 || b64.length > Math.ceil(MOST_VIDEO * 1.38)) return null
  const buf = Buffer.from(b64, 'base64')
  if (!buf.length || buf.length > MOST_VIDEO) return null
  // Validate real container magic bytes (ISO-BMFF `ftyp` for MP4/MOV, EBML header for WebM).
  if (buf.length >= 12 && buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
    const ext = head.startsWith('data:video/quicktime') ? 'mov' : 'mp4'
    return { bytes: buf, ext }
  }
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { bytes: buf, ext: 'webm' }
  }
  return null
}

/** One feedback, named by its .json, with every picture and video it may have. */
function removeFeedback(dir: string, file: string): void {
  const stem = file.slice(0, -5)
  for (const ext of ['.json', '.jpg', '.png', '.mp4', '.webm', '.mov']) {
    try { unlinkSync(join(dir, stem + ext)) } catch { /* absent */ }
  }
  for (let i = 1; i < MOST_SHOTS; i += 1) {
    for (const ext of ['.jpg', '.png']) {
      try { unlinkSync(join(dir, `${stem}-${i}${ext}`)) } catch { /* absent */ }
    }
  }
}

/** Remove all stored feedback entries & screenshots belonging to a deleted account. */
export function forgetFeedback(dataDir: string, account: string): void {
  if (!account) return
  const dir = join(dataDir, 'feedback')
  try {
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.json')) continue
      try {
        const item = JSON.parse(readFileSync(join(dir, file), 'utf8')) as StoredFeedback
        if (item.account !== account) continue
        removeFeedback(dir, file)
      } catch { /* ignore unreadable feedback file */ }
    }
  } catch { /* feedback dir absent */ }
}

function prune(dir: string): void {
  try {
    const now = Date.now()
    const entries = readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        const p = join(dir, f)
        try { return { file: f, mtime: statSync(p).mtimeMs } } catch { return null }
      })
      .filter((x): x is { file: string; mtime: number } => Boolean(x))
      .sort((a, b) => a.mtime - b.mtime)

    let kept = entries.length
    for (const item of entries) {
      if (now - item.mtime > KEPT_MS || kept > MOST_KEPT) {
        removeFeedback(dir, item.file)
        kept -= 1
      }
    }
  } catch { /* ignore */ }
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

/** A feedback just kept: where it is read, and what it says. */
interface SavedFeedback { token: string; url: string; shotUrls: string[]; item: StoredFeedback }

/** Keeps a feedback, its files being there already, then says so. */
function keepFeedback(token: string, item: StoredFeedback, opts: { dataDir: string; publicBase: string; email?: string; onSaved?: (info: SavedFeedback) => void }): string {
  const dir = join(opts.dataDir, 'feedback')
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, `${token}.json.new`)
  writeFileSync(tmp, JSON.stringify(item, null, 2), 'utf8')
  renameSync(tmp, join(dir, `${token}.json`))
  prune(dir)

  const base = opts.publicBase.replace(/\/$/, '')
  const url = `${base}/feedback/${token}`
  opts.onSaved?.({ token, url, shotUrls: (item.shots ?? []).map((f) => `${base}/feedback/${f}`), item })
  void notifyFeedbackEmail({ item, url, replyTo: opts.email })
  return url
}

/** A feedback just kept, told to the back office and to the operator's alerts. */
export function announceFeedback(host: Pick<Host, 'admin'>, saved: SavedFeedback): void {
  const { item, url } = saved
  host.admin?.extension?.onFeedback?.(toOffice(saved))
  // Kept in an external desk, it is announced from there, with its page.
  if (!host.admin?.extension?.hasExternalFeedbackDesk?.()) feedbackSent({ name: item.name, text: item.text, url, view: item.view, version: item.version, platform: item.platform })
}

/** Why someone deleted their account, among the feedbacks: nothing says who, so forgetting the account leaves it. */
export function keepGoodbye(
  host: Pick<Host, 'admin' | 'dataDir'>,
  goodbye: string | { text: string; version?: string; platform?: string; diagnostics?: string },
  publicBase: string,
): void {
  const payload = typeof goodbye === 'string' ? { text: goodbye } : goodbye
  const item: StoredFeedback = {
    at: new Date().toISOString(),
    name: 'Goodbye',
    text: payload.text,
    view: 'goodbye',
    version: payload.version ?? '',
    size: '',
    platform: payload.platform ?? '',
    shot: '',
    ...(payload.diagnostics ? { diagnostics: payload.diagnostics.slice(0, MOST_DIAGNOSTICS) } : {}),
  }
  keepFeedback(randomBytes(16).toString('hex'), item, { dataDir: host.dataDir, publicBase, onSaved: (saved) => announceFeedback(host, saved) })
}

export async function handleFeedbackPost(
  request: Request,
  opts: {
    dataDir: string
    who: string
    name: string
    email?: string
    publicBase: string
    onSaved?: (info: SavedFeedback) => void
  },
): Promise<Response> {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Cache-Control': 'no-store',
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return Response.json({ error: 'method' }, { status: 405, headers: cors })
  if (!paced(opts.who)) return Response.json({ error: 'slow' }, { status: 429, headers: cors })

  const maxBodyBytes = MOST_SHOTS * Math.ceil(MOST_SHOT * 1.4) + Math.ceil(MOST_VIDEO * 1.4) + 128_000
  const declaredLen = Number(request.headers.get('content-length') ?? 0)
  if (Number.isFinite(declaredLen) && declaredLen > maxBodyBytes) {
    return Response.json({ error: 'too_large' }, { status: 413, headers: cors })
  }

  let body: Record<string, unknown>
  try {
    const raw = await request.text()
    if (Buffer.byteLength(raw, 'utf8') > maxBodyBytes) {
      return Response.json({ error: 'too_large' }, { status: 413, headers: cors })
    }
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return Response.json({ error: 'bad_json' }, { status: 400, headers: cors })
    }
    body = parsed as Record<string, unknown>
  } catch {
    return Response.json({ error: 'bad_json' }, { status: 400, headers: cors })
  }

  const text = typeof body.text === 'string' ? body.text.trim().slice(0, MOST_TEXT) : ''
  const rawShots: unknown[] = []
  if (Array.isArray(body.shots)) {
    for (const s of body.shots) {
      if (rawShots.length >= MOST_SHOTS) break
      rawShots.push(s)
    }
  }
  if (!rawShots.length && body.shot !== undefined) {
    rawShots.push(body.shot)
  }
  const pics = rawShots
    .map((s) => pictureOf(s))
    .filter((p): p is { bytes: Uint8Array; ext: 'jpg' | 'png' } => Boolean(p))
  const vid = body.video !== undefined ? videoOf(body.video) : null
  if (!text && !pics.length && !vid) return Response.json({ error: 'empty' }, { status: 400, headers: cors })

  const dir = join(opts.dataDir, 'feedback')
  mkdirSync(dir, { recursive: true })

  // Sent again after an answer that never came back, it carries the same id: filed once.
  const again = typeof body.id === 'string' && SENT_ID_RE.test(body.id) ? body.id : ''
  const token = again ? createHash('sha256').update(`${opts.who}\0${again}`).digest('hex').slice(0, 32) : randomBytes(16).toString('hex')
  if (again && existsSync(join(dir, `${token}.json`))) {
    return Response.json({ ok: true, id: token, pictures: pics.length }, { status: 200, headers: cors })
  }
  const shotFiles: string[] = []
  for (let i = 0; i < pics.length; i += 1) {
    const p = pics[i]!
    const fname = i === 0 ? `${token}.${p.ext}` : `${token}-${i}.${p.ext}`
    writeFileSync(join(dir, fname), p.bytes)
    shotFiles.push(fname)
  }
  const shotFile = shotFiles[0] ?? ''
  let videoFile = ''
  if (vid) {
    videoFile = `${token}.${vid.ext}`
    writeFileSync(join(dir, videoFile), vid.bytes)
  }

  const diagRaw = typeof body.diagnostics === 'string' ? body.diagnostics.slice(0, MOST_DIAGNOSTICS)
    : typeof body.logs === 'string' ? body.logs.slice(-MOST_DIAGNOSTICS) : undefined
  const viewStr = String(body.view ?? '').slice(0, 80)
  const sourceStr =
    typeof body.source === 'string' && body.source.trim()
      ? body.source.trim().slice(0, 32)
      : viewStr === 'native-gpui'
        ? 'native'
        : 'web'
  const spoken = body.spoken === true
  const item: StoredFeedback = {
    at: new Date().toISOString(),
    name: opts.name || opts.who || 'User',
    ...(opts.who ? { account: opts.who } : {}),
    text,
    view: viewStr,
    version: String(body.version ?? '').slice(0, 40),
    size: String(body.size ?? '').slice(0, 40),
    platform: String(body.platform ?? '').slice(0, 40),
    source: sourceStr,
    ...(spoken ? { spoken: true } : {}),
    shot: shotFile,
    ...(shotFiles.length ? { shots: shotFiles } : {}),
    ...(videoFile ? { video: videoFile } : {}),
    ...(diagRaw ? { diagnostics: diagRaw } : {}),
  }

  const url = keepFeedback(token, item, opts)
  return Response.json({ ok: true, id: token, url, pictures: pics.length }, { status: 201, headers: cors })
}

/** A saved feedback, as the back office keeps it. */
export function toOffice(info: SavedFeedback): FeedbackSubmission {
  const { token, url, shotUrls, item } = info
  return {
    id: `rooftop:${token}`, source: item.source, authorName: item.name, author: item.account, text: item.text, view: item.view, version: item.version,
    platform: item.platform, size: item.size, viewerUrl: url, shotUrl: shotUrls[0], diagnostics: item.diagnostics, spoken: item.spoken, at: Date.parse(item.at) || Date.now(),
  }
}

/** The pictures kept of a feedback, in order, by its id in the back office. */
export function feedbackPictures(dataDir: string, id: string): Uint8Array[] {
  const token = id.replace(/^rooftop:/, '')
  if (!TOKEN_RE.test(token)) return []
  const dir = join(dataDir, 'feedback')
  try {
    const item = JSON.parse(readFileSync(join(dir, `${token}.json`), 'utf8')) as StoredFeedback
    return (item.shots?.length ? item.shots : [item.shot]).filter((f) => FEEDBACK_NAME_RE.test(f)).flatMap((f) => { try { return [readFileSync(join(dir, f))] } catch { return [] } })
  } catch { return [] }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

async function notifyFeedbackEmail(info: { item: StoredFeedback; url: string; replyTo?: string }): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim()
  const configuredTo = process.env.FEEDBACK_MAIL_TO?.trim()
  if (!configuredTo || configuredTo.toLowerCase() === 'off') return
  const to = configuredTo
  const from = (process.env.ROOFTOP_MAIL_FROM || process.env.MAIL_FROM || '').trim()
  if (!apiKey || !from) return
  const { item, url } = info
  const rawReply = (info.replyTo ?? '').replace(/[\r\n]+/g, '').trim()
  const replyTo = EMAIL_RE.test(rawReply) ? rawReply : ''
  const subject = `Rooftop feedback: ${item.name}${item.version ? ` (v${item.version})` : ''}`
  const shotCount = item.shots?.length ?? (item.shot ? 1 : 0)
  const lines = [
    `De : ${item.name}`,
    ...(replyTo ? [`Email : ${replyTo}`] : []),
    ...(item.view ? [`Vue : ${item.view}`] : []),
    ...(item.version ? [`Version : ${item.version}`] : []),
    ...(item.platform ? [`Plateforme : ${item.platform}`] : []),
    ...(item.size ? [`Taille : ${item.size}`] : []),
    ...(shotCount > 0 ? [`Captures : ${shotCount}`] : []),
    ...(item.video ? ['Vidéo jointe : oui'] : []),
    `Lien : ${url}`,
    '',
    item.text || '(capture seule)',
  ]
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [to],
        ...(replyTo ? { reply_to: replyTo } : {}),
        subject,
        text: lines.join('\n'),
      }),
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) console.warn(`[feedback] Resend email alert failed: HTTP ${res.status}`)
  } catch { /* best-effort email alert */ }
}

/** Where the back office serves a feedback and its pictures, to who may read feedbacks. */
export const FEEDBACK_FILES = '/api/admin/feedbacks/file/'
const FEEDBACK_NAME_RE = /^[0-9a-f]{32}(?:(?:-[1-9]\d?)?\.(?:jpg|png)|\.(?:mp4|webm|mov))?$/

/** The address written in alerts and mails: it shows nothing by itself, it leads to the back office, which asks who is there. */
export function feedbackLink(url: URL, appOrigin = ''): Response | null {
  if (!url.pathname.startsWith('/feedback/')) return null
  const name = url.pathname.slice('/feedback/'.length)
  const headers = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' }
  if (!FEEDBACK_NAME_RE.test(name)) return new Response('Not found', { status: 404, headers })
  return new Response(null, { status: 302, headers: { ...headers, Location: `${appOrigin.replace(/\/$/, '')}${FEEDBACK_FILES}${name}` } })
}

/** A kept feedback, or one of its files, by its name. The caller has checked who asks. */
export function serveFeedback(tail: string, dataDir: string, asJson = false): Response {
  const dir = join(dataDir, 'feedback')
  const baseHeaders = {
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  }

  const imgMatch = tail.match(/^([0-9a-f]{32})(?:-([1-9]\d?))?\.(jpg|png)$/)
  if (imgMatch) {
    const stem = imgMatch[2] ? `${imgMatch[1]}-${imgMatch[2]}` : imgMatch[1]
    const ext = imgMatch[3]!
    const file = join(dir, `${stem}.${ext}`)
    try {
      const bytes = readFileSync(file)
      return new Response(bytes, {
        headers: { ...baseHeaders, 'Content-Type': ext === 'png' ? 'image/png' : 'image/jpeg' },
      })
    } catch {
      return new Response('Not found', { status: 404, headers: baseHeaders })
    }
  }

  const vidMatch = tail.match(/^([0-9a-f]{32})\.(mp4|webm|mov)$/)
  if (vidMatch) {
    const ext = vidMatch[2]!
    const file = join(dir, `${vidMatch[1]}.${ext}`)
    try {
      const bytes = readFileSync(file)
      const mime = ext === 'webm' ? 'video/webm' : ext === 'mov' ? 'video/quicktime' : 'video/mp4'
      return new Response(bytes, {
        headers: { ...baseHeaders, 'Content-Type': mime },
      })
    } catch {
      return new Response('Not found', { status: 404, headers: baseHeaders })
    }
  }

  if (!TOKEN_RE.test(tail)) return new Response('Not found', { status: 404, headers: baseHeaders })
  let item: StoredFeedback
  try {
    item = JSON.parse(readFileSync(join(dir, `${tail}.json`), 'utf8')) as StoredFeedback
  } catch {
    return new Response('Not found', { status: 404, headers: baseHeaders })
  }

  if (asJson) {
    return Response.json(item, { headers: baseHeaders })
  }

  const allShots = item.shots?.length ? item.shots : (item.shot ? [item.shot] : [])
  const shotsHtml = allShots
    .map((f, idx) => `<figure style="margin:0 0 14px"><img src="${FEEDBACK_FILES}${esc(f)}" alt="Screenshot ${idx + 1}">${allShots.length > 1 ? `<figcaption style="color:#9C9CAE;font-size:12px;margin-top:6px">Capture ${idx + 1}${idx === 0 ? ' (contexte)' : ''}</figcaption>` : ''}</figure>`)
    .join('\n  ')
  const videoHtml = item.video
    ? `<figure style="margin:0 0 14px"><video controls playsinline preload="metadata" src="${FEEDBACK_FILES}${esc(item.video)}" style="max-width:100%;max-height:480px;border-radius:10px;border:1px solid rgba(255,255,255,.08);background:#000;display:block"></video><figcaption style="color:#9C9CAE;font-size:12px;margin-top:6px">Vidéo courte</figcaption></figure>`
    : ''

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<title>Rooftop Feedback · ${esc(item.name)}</title>
<style>
  body { margin: 0; padding: 32px 20px; background: #0A0A0C; color: #F4F4F7; font: 400 15px/1.55 system-ui, -apple-system, sans-serif; }
  main { max-width: 820px; margin: 0 auto; background: #131317; border: 1px solid rgba(255,255,255,.08); border-radius: 14px; padding: 24px; }
  h1 { margin: 0 0 8px; font-size: 18px; }
  .meta { color: #9C9CAE; font-size: 13px; margin-bottom: 18px; display: flex; flex-wrap: wrap; gap: 10px; }
  pre { white-space: pre-wrap; word-break: break-word; background: #0C0C10; padding: 14px 16px; border-radius: 10px; font: 400 14.5px/1.55 inherit; margin: 0 0 18px; }
  details { margin: 18px 0 0; }
  summary { cursor: pointer; color: #9C9CAE; font-size: 13px; font-weight: 600; margin-bottom: 8px; }
  pre.diag { font: 400 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; color: #C8C8D4; max-height: 420px; overflow: auto; }
  img { max-width: 100%; border-radius: 10px; border: 1px solid rgba(255,255,255,.08); display: block; }
</style>
</head>
<body>
<main>
  <h1>Feedback from ${esc(item.name)}${item.spoken ? ' <span style="font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(52,211,153,.16);color:#34d399;vertical-align:middle;margin-left:6px">VOCAL</span>' : ''}</h1>
  <div class="meta">
    <span>${esc(item.at)}</span>
    ${item.source ? `<span>Source: ${esc(item.source)}</span>` : ''}
    ${item.view ? `<span>View: ${esc(item.view)}</span>` : ''}
    ${item.version ? `<span>Version: ${esc(item.version)}</span>` : ''}
    ${item.platform ? `<span>Platform: ${esc(item.platform)}</span>` : ''}
    ${item.size ? `<span>Size: ${esc(item.size)}</span>` : ''}
  </div>
  ${item.text ? `<pre>${esc(item.text)}</pre>` : ''}
  ${videoHtml}
  ${shotsHtml}
  ${item.diagnostics ? `<details open><summary>Diagnostics / Logs <button type="button" style="margin-left:10px;padding:2px 8px;border-radius:6px;border:1px solid rgba(255,255,255,.18);background:transparent;color:#F4F4F7;cursor:pointer;font-size:11px" onclick="navigator.clipboard?.writeText(this.closest('details').querySelector('pre').textContent).then(()=>{this.textContent='Copied';setTimeout(()=>this.textContent='Copy',1500)})">Copy</button></summary><pre class="diag">${esc(item.diagnostics)}</pre></details>` : ''}
</main>
</body>
</html>`
  return new Response(html, { headers: { ...baseHeaders, 'Content-Type': 'text/html; charset=utf-8' } })
}
