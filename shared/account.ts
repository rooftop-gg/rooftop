/**
 * The Rooftop account, as a voice server sees it. The account lives on rooftop.gg. To come in, the
 * app asks it for a pass: who this is, for this server's address, for five minutes, signed. A
 * server checks the signature with the public half of the key below and never talks to the
 * account service, so a server holds nothing that opens another one, and an outage there stops
 * nobody who is known here already.
 */
export interface PublicKeyJwk { kty: string; crv: string; x: string; y: string }
export type AccountVerifyKey = PublicKeyJwk | readonly PublicKeyJwk[]
/** Legacy Cloudflare Worker signing key (`rooftop-account-1`), preserved on `ACCOUNT_KEY` for backward compatibility. */
export const ACCOUNT_KEY: PublicKeyJwk = { kty: 'EC', crv: 'P-256', x: '0jLB1stTAXIkPpP1KFGjX3a_vA3gonUpdmZELWzv37Y', y: 'rLCy0XcJFSQsi39io-CbhMCzWXaYH2cLKWKb8DfH3HE' }
export const ACCOUNT_KEY_LEGACY: PublicKeyJwk = ACCOUNT_KEY
/** Sovereign Rooftop VPS ES256 signing key (`rooftop-account-2`). */
export const ACCOUNT_KEY_V2: PublicKeyJwk = { kty: 'EC', crv: 'P-256', x: '8KX6YCRPG8gwCk0vxXhxpD16Nx5hv8fcLIhD0Ha9EAE', y: '5BqAKbQQDk1XtGu01OVm1hrNaiphdyHnQzb1W5pVYKk' }
/** Active verification keyring: accepts both `rooftop-account-2` (VPS) and `rooftop-account-1` (legacy Worker) during cutover. */
export const ACCOUNT_KEYS: readonly PublicKeyJwk[] = [ACCOUNT_KEY_V2, ACCOUNT_KEY]
export const AGENT_SCOPES = ['read', 'draft', 'send', 'servers', 'team'] as const
export type AgentScope = (typeof AGENT_SCOPES)[number]

const bytes = (part: string) => Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

const asKeyList = (key: AccountVerifyKey): readonly PublicKeyJwk[] => (Array.isArray(key) ? key : [key as PublicKeyJwk])

async function verifyEs256(data: Uint8Array<ArrayBuffer>, sig: Uint8Array<ArrayBuffer>, key: AccountVerifyKey): Promise<boolean> {
  for (const candidate of asKeyList(key)) {
    try {
      const verifier = await crypto.subtle.importKey('jwk', candidate, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
      if (await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifier, sig, data)) return true
    } catch { /* try next key */ }
  }
  return false
}

/** Who a pass says this is. Anything else (forged, for another server, too old, malformed) is no claim at all. */
export async function readPass(pass: unknown, key: AccountVerifyKey, address: string, now = Date.now(), opts?: { expectAct?: 'forget' }): Promise<{ account: string; name: string; exp: number; sid?: string; email?: string; createdAt?: number; agent?: true; scopes?: AgentScope[]; act?: 'forget' } | null> {
  if (typeof pass !== 'string' || pass.length > 2000) return null
  const [head, body, signature, more] = pass.split('.')
  if (!head || !body || !signature || more !== undefined) return null
  try {
    if (!await verifyEs256(new TextEncoder().encode(`${head}.${body}`), bytes(signature), key)) return null
    const claims = JSON.parse(new TextDecoder().decode(bytes(body))) as { sub?: unknown; name?: unknown; aud?: unknown; exp?: unknown; sid?: unknown; email?: unknown; cat?: unknown; agent?: unknown; scopes?: unknown; act?: unknown }
    if (typeof claims.sub !== 'string' || !claims.sub || typeof claims.name !== 'string' || !claims.name) return null
    if (typeof claims.exp !== 'number' || claims.exp * 1000 < now) return null
    if (claims.aud !== address.toLowerCase()) return null
    const sid = typeof claims.sid === 'string' && /^[a-f0-9]{16}$/i.test(claims.sid) ? claims.sid.toLowerCase() : undefined
    const email = typeof claims.email === 'string' && claims.email.includes('@') && claims.email.length <= 254 ? claims.email.trim().toLowerCase() : undefined
    const createdAt = typeof claims.cat === 'number' && Number.isFinite(claims.cat) && claims.cat > 0 ? Math.floor(claims.cat) : undefined
    const isAgent = claims.agent === true
    const act = claims.act === 'forget' ? 'forget' as const : undefined
    if (claims.act !== undefined && act === undefined) return null
    if (act !== opts?.expectAct) return null
    let scopes: AgentScope[] | undefined
    if (isAgent) {
      const set = new Set<string>(['read'])
      if (Array.isArray(claims.scopes)) {
        for (const item of claims.scopes) {
          if (typeof item === 'string' && (AGENT_SCOPES as readonly string[]).includes(item)) set.add(item)
        }
      }
      scopes = AGENT_SCOPES.filter((s) => set.has(s))
    }
    return {
      account: claims.sub,
      name: claims.name,
      exp: claims.exp,
      ...(sid ? { sid } : {}),
      ...(email ? { email } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(isAgent ? { agent: true as const, scopes } : {}),
      ...(act ? { act } : {}),
    }
  } catch { return null }
}

/** Verify a single-purpose ES256 deletion receipt minted exclusively after `POST /account/delete` commits. */
export async function readForgetProof(proof: unknown, key: AccountVerifyKey, address: string, now = Date.now()): Promise<{ account: string; exp: number } | null> {
  if (typeof proof !== 'string' || proof.length > 2000) return null
  const [head, body, signature, more] = proof.split('.')
  if (!head || !body || !signature || more !== undefined) return null
  try {
    if (!await verifyEs256(new TextEncoder().encode(`${head}.${body}`), bytes(signature), key)) return null
    const claims = JSON.parse(new TextDecoder().decode(bytes(body))) as { sub?: unknown; aud?: unknown; exp?: unknown; act?: unknown }
    if (claims.act !== 'account-deleted') return null
    if (typeof claims.sub !== 'string' || !claims.sub) return null
    if (typeof claims.exp !== 'number' || claims.exp * 1000 < now) return null
    if (claims.aud !== address.toLowerCase()) return null
    return { account: claims.sub, exp: claims.exp }
  } catch { return null }
}

/** Verify an ES256-signed JSON payload produced by the Rooftop account service (e.g. admin directory hydration). */
export async function verifySignedJson<T>(payload: unknown, sig: unknown, key: AccountVerifyKey, domainPrefix = ''): Promise<T | null> {
  if (typeof payload !== 'string' || !payload || payload.length > 2_500_000 || typeof sig !== 'string' || !sig) return null
  try {
    const ok = await verifyEs256(new TextEncoder().encode(`${domainPrefix}${payload}`), bytes(sig), key)
    if (!ok) return null
    return JSON.parse(payload) as T
  } catch { return null }
}
