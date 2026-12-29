import { createHash, randomBytes } from 'node:crypto'
import { readPass } from '../../shared/account'
import type { Office } from './types'

const OPEN = 12 * 3600_000
/** How long after proving who they are someone may do what cannot be undone. */
const RECENT = 15 * 60_000

export interface OpenPage { account: string; sid: string; proved_at: number | null; expires_at: number }
/** Someone of the team, and the name of the agent when one asks for them. */
export interface Caller { account: string; agent?: string }

const keyOf = (token: string): string => createHash('sha256').update(token).digest('hex')
const tokenOf = (request: Request): string | null => /(?:^|;\s*)rt_admin=([A-Za-z0-9_-]{43})(?:;|$)/.exec(request.headers.get('cookie') ?? '')?.[1] ?? null

/** What asks again who is there: it cannot be undone, or it gives or takes power. */
export const isGrave = (method: string, path: string, extGrave?: (method: string, path: string) => boolean): boolean =>
  (method === 'POST' && (
    /^\/api\/admin\/users\/[^/]+\/(?:ban|shadowban|role|place-role)$/.test(path)
    || path === '/api/admin/isolations'
    || path === '/api/admin/settings'
    || path === '/api/admin/smtp'
    || path === '/api/admin/smtp/test'
    || path === '/api/admin/auth-methods'
  ))
  || (method === 'DELETE' && (
    /^\/api\/admin\/(?:users\/[^/]+|audit(?:\/\d+)?)$/.test(path)
    || path === '/api/admin/isolations'
    || path === '/api/admin/smtp'
    || path === '/api/admin/auth-methods'
  ))
  || Boolean(extGrave?.(method, path))

/** Who is asking: an agent's pass, or the cookie the page was given for twelve hours. */
export const openDoor = (office: Office) => {
  const { db, hooks } = office

  /** The page is open for that session: its cookie means nothing once the session is closed, wherever it was closed from. */
  function open(account: string, sid: string, provedAt: number | null): string {
    const now = Date.now()
    const token = randomBytes(32).toString('base64url')
    db.query('DELETE FROM admin_sessions WHERE expires_at < ?').run(now)
    db.query('INSERT INTO admin_sessions (key, account, sid, proved_at, expires_at) VALUES (?, ?, ?, ?, ?)').run(keyOf(token), account, sid, provedAt, now + OPEN)
    return token
  }

  function pageOf(request: Request): OpenPage | null {
    const token = tokenOf(request)
    if (!token) return null
    const key = keyOf(token)
    const row = db.query('SELECT account, sid, proved_at, expires_at FROM admin_sessions WHERE key = ?').get(key) as OpenPage | null
    if (!row) return null
    if (row.expires_at > Date.now() && !hooks.isSidRevoked?.(row.account, row.sid) && (!hooks.proof || hooks.proof.alive(row.account, row.sid))) return row
    db.query('DELETE FROM admin_sessions WHERE key = ?').run(key)
    return null
  }

  function renew(request: Request, provedAt: number): void {
    const token = tokenOf(request)
    if (token) db.query('UPDATE admin_sessions SET proved_at = ? WHERE key = ?').run(provedAt, keyOf(token))
  }

  /** Proved minutes ago. A server without its own accounts has nothing to ask with. */
  const recent = (page: OpenPage | null): boolean => !hooks.proof || (page?.proved_at ?? 0) > Date.now() - RECENT

  /** Whether this browser has the page open for that account. */
  function isOpen(request: Request, account: string, lately = false): boolean {
    const page = pageOf(request)
    return page?.account === account && (!lately || recent(page))
  }

  /** An agent only gets in where the team works on feedbacks and cards, and only when its owner allowed it. */
  async function authenticate(request: Request, path: string): Promise<Caller | { scope: 'team' } | null> {
    const auth = request.headers.get('authorization') ?? ''
    const bearer = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim()
    const aud = hooks.address || new URL(request.url).hostname
    if (bearer && hooks.accountKey && aud) {
      const claim = await readPass(bearer, hooks.accountKey, aud).catch(() => null)
      if (claim?.agent) {
        if (hooks.isSidRevoked?.(claim.account, claim.sid) || !office.extension?.agentRouteAllowed?.(path)) return null
        return claim.scopes?.includes('team') ? { account: claim.account, agent: (claim.sid && hooks.proof?.labelOf(claim.account, claim.sid)) || 'Agent' } : { scope: 'team' }
      }
      // Where proof is asked, a session's pass alone opens nothing: it goes through the page's door first.
      if (claim && !hooks.proof && !hooks.isSidRevoked?.(claim.account, claim.sid)) {
        if (claim.email || claim.createdAt) office.profiles.recordProfile(claim.account, { email: claim.email, createdAt: claim.createdAt })
        return { account: claim.account }
      }
    }
    const page = pageOf(request)
    return page ? { account: page.account } : null
  }

  return { open, pageOf, renew, recent, isOpen, authenticate }
}
