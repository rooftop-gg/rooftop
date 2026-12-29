import { readPass } from '../../../shared/account'
import type { Host, Hosted } from '../types'

/** Who a request is from, by the account pass it carries: null without one, for a program's pass, and for someone turned away. */
export const signedInTo = (host: Host, hosted: Hosted | null) => {
  const pinnedHost = (() => {
    if (hosted) return hosted.front
    if (!host.rootAddress) return ''
    try { return new URL(host.rootAddress.includes('://') ? host.rootAddress : `https://${host.rootAddress}`).hostname.toLowerCase() } catch { return '' }
  })()
  return async (request: Request, url?: URL) => {
    const auth = request.headers.get('authorization') ?? ''
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    if (!token) return null
    const aud = pinnedHost || (url ? url.hostname.toLowerCase() : (() => { try { return new URL(request.url).hostname.toLowerCase() } catch { return '' } })())
    if (!aud) return null
    const claim = await readPass(token, host.accountKey, aud)
    if (!claim || claim.agent || host.accounts.barred(claim.account) || host.accounts.isSidRevoked(claim.account, claim.sid)) return null
    return claim
  }
}
