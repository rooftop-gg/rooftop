/**
 * Test helper: mint a real ES256 account pass via a running standalone server's own `/account` API
 * (Argon2id sign-up + pseudo + `/account/token`). Exercises the exact zero-guest production path.
 */
const pairPassCache = new WeakMap<CryptoKeyPair, Map<string, string>>()
let seq = 0

export async function mintLocalPass(
  port: number,
  name: string,
  opts: { host?: string; pair?: CryptoKeyPair; fetchFn?: typeof fetch } = {},
): Promise<string | undefined> {
  const host = opts.host ?? 'localhost'
  const aud = host.split(':')[0] || 'localhost'
  const cacheKey = aud
  if (opts.pair) {
    const existing = pairPassCache.get(opts.pair)?.get(cacheKey)
    if (existing) return existing
  }
  const doFetch = opts.fetchFn ?? fetch
  const base = `http://localhost:${port}`
  const origin = opts.host ? `http://${opts.host}` : base
  const id = `${++seq}-${crypto.randomUUID().slice(0, 8)}`
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    origin,
    'x-forwarded-for': `203.0.113.${(seq % 200) + 1}`,
    ...(opts.host ? { host: opts.host } : {}),
  }
  const email = `u${id}@test.local`
  const signUp = await doFetch(`${base}/account/auth/password/sign-up`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ email, password: 'TestPassword#2026' }),
  }).catch(() => null)
  if (!signUp || !signUp.ok) return undefined
  const cookie = /rooftop\.session_token=([^;]+)/.exec(signUp.headers.get('set-cookie') ?? '')?.[1]
  if (!cookie) return undefined
  const authHeaders = { ...headers, cookie: `rooftop.session_token=${cookie}` }

  const trimmed = name.trim()
  let handleSet = false
  if (trimmed.length >= 3 && trimmed.length <= 16) {
    const r = await doFetch(`${base}/account`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: trimmed }),
    }).catch(() => null)
    handleSet = Boolean(r?.ok)
  }
  if (!handleSet) {
    const fallback = `usr_${id.slice(0, 10).replace(/[^a-z0-9_]/gi, '')}`
    await doFetch(`${base}/account`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: fallback }),
    }).catch(() => null)
  }
  const tokRes = await doFetch(`${base}/account/token`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ aud }),
  }).catch(() => null)
  if (!tokRes || !tokRes.ok) return undefined
  const { token } = (await tokRes.json()) as { token?: string }
  if (!token) return undefined
  if (opts.pair) {
    let bySrv = pairPassCache.get(opts.pair)
    if (!bySrv) {
      bySrv = new Map()
      pairPassCache.set(opts.pair, bySrv)
    }
    bySrv.set(cacheKey, token)
  }
  return token
}
