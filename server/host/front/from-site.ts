import { createHmac } from 'node:crypto'
import { same } from '../../place/keys'
import type { Host } from '../types'
import { readBoundedJson } from './body'

/** Whether a request comes from the site itself: it signs what it asks for with the secret they share. Null when none is set. */
export function askedBySite(host: Host, request: Request, what: string): boolean | null {
  const acct = host.options.accountService
  const secret = ((typeof acct === 'object' ? acct.proxySecret : undefined) ?? process.env.ROOFTOP_ACCOUNT_PROXY_SECRET ?? '').trim()
  if (!secret) return null
  return same((request.headers.get('x-rooftop-internal-auth') ?? '').trim(), createHmac('sha256', secret).update(what).digest('hex'))
}

/** A feedback written on the site, already linked to its account when the site found one. */
export async function siteFeedback(host: Host, request: Request): Promise<Response> {
  const headers = { 'Cache-Control': 'no-store' }
  const no = (error: string, status: number) => Response.json({ error }, { status, headers })
  const known = askedBySite(host, request, 'rooftop-internal-feedback-v1')
  if (known === null || !host.admin?.extension?.onFeedback) return no('unavailable', 503)
  if (!known) return no('unauthorized', 401)
  if (request.method !== 'POST') return no('method', 405)
  const read = await readBoundedJson(request, 65_536)
  if (!read.ok || !read.value || typeof read.value !== 'object' || Array.isArray(read.value)) return no('invalid', 400)
  const b = read.value as Record<string, unknown>
  const text = (key: string): string => (typeof b[key] === 'string' ? b[key] : '')
  if (!/^site-[a-zA-Z0-9-]{8,80}$/.test(text('id'))) return no('invalid', 400)
  const id = host.admin.extension.onFeedback({
    id: `rooftop:${text('id')}`, source: 'site', authorName: text('authorName'), author: text('author'), text: text('text'), view: text('view'),
    platform: text('platform'), viewerUrl: text('viewerUrl'), diagnostics: text('diagnostics'), at: Number(b.at) || Date.now(),
  })
  return id ? Response.json({ id }, { status: 201, headers }) : no('invalid', 400)
}
