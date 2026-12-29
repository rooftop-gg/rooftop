import { SYSTEM_ROLE_IDS } from '../../../shared/roles'
import { trustedForwardedProto } from '../../place/request'
import { handleFeedbackStt } from '../../services/feedback-stt'
import { feedbackSent } from '../../services/zenhook'
import { handleFeedbackPost, toOffice } from '../feedback'
import type { Host, Hosted } from '../types'
import { readBoundedJson } from './body'
import { signedInTo } from './signed-in'

/** How the module names where a feedback stands. A backlog item stays « open » for the player so nothing undecided is promised as planned. */
const MODULE_STATUS = { open: 'open', backlog: 'open', todo: 'todo', in_progress: 'doing', done: 'done', wontfix: 'declined' } as const
const REPLIES_A_DAY = 60
const replies = new Map<string, { day: number; n: number }>()
const MAX_REPLY_KEYS = 5000
function paceReply(account: string): boolean {
  const day = Math.floor(Date.now() / 86_400_000)
  const now = replies.get(account)
  if (now?.day === day) return ++now.n <= REPLIES_A_DAY
  if (replies.size >= MAX_REPLY_KEYS) {
    for (const [k, v] of replies) {
      if (v.day !== day) replies.delete(k)
    }
    if (replies.size >= MAX_REPLY_KEYS) return false
  }
  replies.set(account, { day, n: 1 })
  return true
}

/** What turns speech into text and text into another language, and the feedback people send. Each asks for an account. */
export const wordAnswers = (host: Host, hosted: Hosted | null) => {
  const { dataDir, rootAddress, translator } = host
  const signedIn = signedInTo(host, hosted)
  async function spokenFeedback(request: Request, url?: URL): Promise<Response> {
    if (request.method === 'OPTIONS') return handleFeedbackStt(request, '')
    const claim = await signedIn(request, url)
    if (!claim) return Response.json({ error: 'auth' }, { status: 403, headers: { 'Access-Control-Allow-Origin': '*' } })
    return handleFeedbackStt(request, claim.account, url?.pathname === '/api/f/stt')
  }
  async function feedback(request: Request, url: URL): Promise<Response> {
    if (request.method === 'OPTIONS') return handleFeedbackPost(request, { dataDir, who: '', name: '', publicBase: '' })
    const claim = await signedIn(request, url)
    if (!claim) return Response.json({ error: 'auth' }, { status: 403, headers: { 'Access-Control-Allow-Origin': '*' } })
    const proto = trustedForwardedProto(request) || url.protocol.replace(':', '')
    const publicBase = rootAddress || (hosted ? `${proto}://${hosted.front}${url.port ? `:${url.port}` : ''}` : `${proto}://${url.host}`)
    return handleFeedbackPost(request, {
      dataDir,
      who: claim.account,
      name: claim.name || claim.account,
      email: claim.email,
      publicBase,
      onSaved: (saved) => {
        const { item, url: fbUrl } = saved
        host.admin?.extension?.onFeedback?.(toOffice(saved))
        // Kept in an external desk, it is announced from there, with its page.
        if (!host.admin?.extension?.hasExternalFeedbackDesk?.()) feedbackSent({ name: item.name, text: item.text, url: fbUrl, view: item.view, version: item.version, platform: item.platform })
      },
    })
  }
  /** The four calls of the feedback module every app carries. Its author is the account, never a secret of the device. */
  async function feedbackModule(request: Request, url: URL): Promise<Response> {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Cache-Control': 'no-store' }
    const no = (error: string, status: number) => Response.json({ error }, { status, headers })
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    if (request.method !== 'POST') return no('method', 405)
    const claim = await signedIn(request)
    if (!claim) return no('auth', 403)
    if (url.pathname === '/api/f/stt') return handleFeedbackStt(request, claim.account, true)
    const { admin } = host
    const ext = admin?.extension
    if (!admin) return no('unavailable', 503)
    if (url.pathname === '/api/f') {
      const sent = await feedback(request, url)
      if (sent.ok) ext?.onFeedbackCountAnswers?.(claim.account)
      return sent
    }
    const read = await readBoundedJson(request, 32_768)
    if (!read.ok || !read.value || typeof read.value !== 'object' || Array.isArray(read.value)) return no('invalid', 400)
    const b = read.value as Record<string, unknown>
    if (url.pathname === '/api/f/mine') {
      const { unread, items } = ext?.getAccountFeedbacks?.(claim.account, b.seen === true) ?? { unread: 0, items: [] }
      return Response.json({
        unread,
        items: items.map((f) => ({
          id: f.id, text: f.text, status: MODULE_STATUS[f.status], createdAt: new Date(f.created).toISOString(),
          messages: f.messages.map((m) => ({ fromTeam: m.direction === 'out', author: m.author_name, text: m.text, at: new Date(m.created).toISOString() })),
        })),
      }, { headers })
    }
    if (url.pathname !== '/api/f/reply') return no('unknown', 404)
    const text = typeof b.text === 'string' ? b.text.trim() : ''
    if (!text || text.length > 4000 || typeof b.id !== 'string') return no('invalid', 400)
    if (!paceReply(claim.account)) return no('slow', 429)
    const f = ext?.answerAccountFeedback?.(claim.account, claim.name || claim.account, b.id, text)
    if (!f) return no('unknown', 404)
    if (!ext?.hasExternalFeedbackDesk?.()) feedbackSent({ name: claim.name || claim.account, text, url: f.viewer_url, view: f.view, version: f.version, platform: f.platform })
    return Response.json({ ok: true }, { status: 201, headers })
  }
  function isElevatedTranslator(account: string): boolean {
    if (!account) return false
    if (host.accounts.isStaff(account) || host.accounts.isPlatformOwner(account)) return true
    for (const live of host.spaces.placesWith(account)) {
      const m = live.store.memberOfAccount(account)
      if (!m || m.left || m.banned) continue
      if (m.admin || m.mod) return true
      const rids = live.store.memberRoles(m.id)
      if (
        rids.includes(SYSTEM_ROLE_IDS.OWNER)
        || rids.includes(SYSTEM_ROLE_IDS.ADMIN)
        || rids.includes(SYSTEM_ROLE_IDS.MOD)
      ) {
        return true
      }
    }
    return false
  }
  async function translate(request: Request, url?: URL): Promise<Response> {
    if (request.method === 'OPTIONS') return translator.handle(request, '')
    const claim = await signedIn(request, url)
    if (!claim) return Response.json({ error: 'auth' }, { status: 403, headers: { 'Access-Control-Allow-Origin': '*' } })
    return translator.handle(request, claim.account, { elevated: isElevatedTranslator(claim.account) })
  }

  return { spokenFeedback, feedback, feedbackModule, translate }
}
