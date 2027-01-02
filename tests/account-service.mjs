// The account service of rooftop.gg, for tests: the same addresses, answers and rules, a fixed code,
// no mail, passwords kept as typed. Each test holds its own, with its own signing key, and nothing reaches the real one.
import { createServer } from 'node:http'
import { createHash, randomUUID, webcrypto } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import './localhost.mjs'

export const CODE = '123456'
const PSEUDO = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{2,15}$/u
const RESERVED = new Set(['admin', 'rooftop', 'support'])
const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.woff2': 'font/woff2' }

/** With `app`, the folder holding `app/`: the page is served here at /app/, on the service's own address, as the site serves it. */
export async function startAccounts({ app, port = 0, passSeconds = 300 } = {}) {
  const keys = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const { kty, crv, x, y } = await webcrypto.subtle.exportKey('jwk', keys.publicKey)
  const people = new Map()
  const sessions = new Map()
  /** Wrong codes given for an address since its last mail: five, then it takes another mail. */
  const tries = new Map()
  /** The sessions opened more than a few minutes ago. */
  const old = new Set()
  let site = ''
  let count = 0
  const boards = new Map()
  let agent = ''
  /** The question of a deletion: `{ mail }` as the hosted service asks it; none, a private or an older server. */
  let goodbye
  /** The next deletion is refused, as when the service fails. */
  let refusing = false
  const deletions = []

  const person = (email) => {
    if (!people.has(email)) people.set(email, { id: `a-${++count}`, email, name: null, lang: null, servers: [], password: null })
    return people.get(email)
  }
  const sign = async (claims) => {
    const head = `${part({ alg: 'ES256', typ: 'JWT' })}.${part(claims)}`
    const signature = await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(head))
    return `${head}.${Buffer.from(signature).toString('base64url')}`
  }
  const sidOf = (token) => createHash('sha256').update(`sid:${token}`).digest('hex').slice(0, 16)
  const metaOf = (request) => {
    try {
      const raw = request.headers['x-rooftop-device']
      if (raw) {
        const p = JSON.parse(String(raw))
        return { kind: p.kind || 'desktop', os: p.os || '', browser: p.browser || '', version: String(p.version || '') }
      }
    } catch { /* ignore */ }
    return { kind: 'desktop', os: '', browser: '', version: '' }
  }
  const tokenOf = (request) => /(?:^|;\s*)rooftop\.session_token=([^;]+)/.exec(request.headers.cookie ?? '')?.[1]
  const entryOf = (request) => sessions.get(tokenOf(request))
  const signedIn = (request) => entryOf(request)?.person
  const fresh = (token) => !old.has(token)
  const seen = ({ id, name, email, lang, servers, password }, token) => ({ signedIn: true, player: id, name, email, lang, servers, sessionId: sidOf(token), hasPassword: !!password, fresh: fresh(token), ...(goodbye ? { goodbye } : {}) })
  const opened = (one, request, answer) => {
    const token = randomUUID()
    const now = Date.now()
    const sid = sidOf(token)
    sessions.set(token, { person: one, id: sid, label: '', ...metaOf(request), createdAt: now, lastSeenAt: now })
    return answer(200, { token, sessionId: sid }, { 'set-cookie': `rooftop.session_token=${token}; Max-Age=7776000; Path=/; HttpOnly; SameSite=Lax` })
  }

  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    const body = (() => { try { return JSON.parse(text) } catch { return {} } })()
    const answer = (status, value, headers = {}) => { response.writeHead(status, { 'content-type': 'application/json', ...headers }); response.end(JSON.stringify(value)) }
    const path = new URL(request.url, site).pathname
    if (path === '/account' && request.method === 'GET') agent = request.headers['user-agent'] ?? ''
    // The one link: the page, told where its files are, as worker/app.ts does on the site.
    if (app && request.method === 'GET' && path.startsWith('/i/')) {
      response.writeHead(200, { 'content-type': 'text/html' })
      return response.end(readFileSync(join(app, 'app', 'index.html'), 'utf8').replace('<head>', '<head><base href="/app/">'))
    }
    if (app && request.method === 'GET' && (path === '/app' || path.startsWith('/app/'))) {
      if (path === '/app') { response.writeHead(307, { location: '/app/' }); return response.end() }
      const file = normalize(join(app, path.endsWith('/') ? `${path}index.html` : path))
      if (!file.startsWith(app) || !existsSync(file)) { response.writeHead(404); return response.end() }
      response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' })
      return response.end(readFileSync(file))
    }
    // A phone reaches this same service as localhost: its calls say so.
    if (request.method === 'POST' && request.headers.origin !== site && request.headers.origin !== site.replace('127.0.0.1', 'localhost')) return answer(403, { error: 'another origin' })
    const who = signedIn(request)

    if (path === '/account/auth/email-otp/send-verification-otp') {
      if (body.email === 'busy@example.com') return answer(429, {})
      tries.delete(body.email)
      return answer(200, { success: true })
    }
    if (path === '/account/auth/sign-in/email-otp') {
      if (body.otp !== CODE) {
        const left = 4 - (tries.get(body.email) ?? 0)
        tries.set(body.email, 5 - left)
        return left > 0 ? answer(400, { code: 'INVALID_OTP', error: 'wrong', attemptsLeft: left }) : answer(429, { code: 'INVALID_OTP', error: 'max_attempts', attemptsLeft: 0 })
      }
      return opened(person(body.email), request, answer)
    }
    if (path === '/account/auth/sign-in/email') {
      if (body.email === 'busy@example.com') return answer(429, {})
      const one = people.get(body.email)
      return one?.password && one.password === body.password ? opened(one, request, answer) : answer(401, { code: 'INVALID_EMAIL_OR_PASSWORD' })
    }
    if (path === '/account/password') {
      if (!who) return answer(401, { error: 'signed out' })
      if (!fresh(tokenOf(request))) return answer(403, { error: 'stale' })
      if (typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 128) return answer(400, { error: 'length' })
      who.password = body.password
      for (const [token, one] of sessions) if (one.person === who && token !== tokenOf(request)) sessions.delete(token)
      return answer(200, { hasPassword: true })
    }
    if (path === '/account/signout') {
      const tok = tokenOf(request)
      if (tok) sessions.delete(tok)
      return answer(200, { signedIn: false }, { 'set-cookie': 'rooftop.session_token=; Path=/; Max-Age=0' })
    }
    if (path === '/account/delete') {
      if (!who) return answer(401, { error: 'signed out' })
      if (!fresh(tokenOf(request))) return answer(403, { error: 'stale' })
      if (refusing) { refusing = false; return answer(500, { error: 'down' }) }
      deletions.push(body)
      for (const [token, one] of sessions) if (one.person === who) sessions.delete(token)
      people.delete(who.email)
      // As the real one (server/account/service.ts): a signed receipt, which the page takes to a front desk that is not in this same program.
      const forgetToken = await sign({ sub: who.id, act: 'account-deleted', aud: 'new.localhost', exp: Math.floor(Date.now() / 1000) + 60 })
      return answer(200, { signedIn: false, deleted: true, forgetToken }, { 'set-cookie': 'rooftop.session_token=; Path=/; Max-Age=0' })
    }
    if (path === '/account/token') {
      if (!who) return answer(401, { error: 'signed out' })
      if (!who.name) return answer(409, { error: 'no name yet' })
      const tok = tokenOf(request)
      return answer(200, { token: await sign({ sub: who.id, name: who.name, sid: sidOf(tok), aud: String(body.aud).toLowerCase(), exp: Math.floor(Date.now() / 1000) + passSeconds }) })
    }
    if (path === '/account/devices' && request.method === 'GET') {
      if (!who) return answer(401, { error: 'signed out' })
      const cur = tokenOf(request)
      const devices = [...sessions.entries()]
        .filter(([, one]) => one.person === who)
        .map(([tok, one]) => ({ id: one.id, label: one.label, kind: one.kind, os: one.os, ...(one.browser ? { browser: one.browser } : {}), ...(one.version ? { version: one.version } : {}), createdAt: one.createdAt, lastSeenAt: one.lastSeenAt, current: tok === cur }))
        .sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeenAt - a.lastSeenAt)
      return answer(200, { devices })
    }
    if (path === '/account/devices/rename' && request.method === 'POST') {
      if (!who) return answer(401, { error: 'signed out' })
      const hit = [...sessions.values()].find((one) => one.person === who && one.id === body.id)
      if (!hit) return answer(404, { error: 'not found' })
      hit.label = String(body.label ?? '').trim().slice(0, 32)
      return answer(200, { id: hit.id, label: hit.label })
    }
    if (path === '/account/devices/revoke' && request.method === 'POST') {
      if (!who) return answer(401, { error: 'signed out' })
      const cur = tokenOf(request)
      if (body.id === sidOf(cur)) return answer(400, { error: 'self' })
      for (const [tok, one] of sessions) if (one.person === who && one.id === body.id) { sessions.delete(tok); return answer(200, { revoked: [one.id] }) }
      return answer(200, { revoked: [] })
    }
    if (path === '/account/devices/revoke-others' && request.method === 'POST') {
      if (!who) return answer(401, { error: 'signed out' })
      const cur = tokenOf(request)
      const revoked = []
      for (const [tok, one] of sessions) if (one.person === who && tok !== cur) { revoked.push(one.id); sessions.delete(tok) }
      return answer(200, { revoked })
    }
    if (path === '/account' && request.method === 'GET') return answer(200, who ? seen(who, tokenOf(request)) : { signedIn: false })
    if (path === '/account') {
      if (!who) return answer(401, { error: 'signed out' })
      if (body.lang === 'fr' || body.lang === 'en') who.lang = body.lang
      if (body.servers !== undefined) who.servers = body.servers
      if (body.name !== undefined) {
        if (!PSEUDO.test(body.name)) return answer(400, { error: 'chars' })
        if (RESERVED.has(body.name.toLowerCase())) return answer(400, { error: 'reserved' })
        if ([...people.values()].some((one) => one !== who && one.name?.toLowerCase() === body.name.toLowerCase())) return answer(409, { error: 'taken' })
        who.name = body.name
      }
      return answer(200, { signedIn: true, player: who.id, name: who.name, moved: 0, lang: who.lang })
    }
    // A pseudo as its owner spells it, as rating/worker/account.ts answers it on the site: how a friend is found.
    const named = /^\/account\/named\/(.+)$/.exec(path)
    if (named && request.method === 'GET') {
      const name = decodeURIComponent(named[1])
      const known = [...people.values()].find((one) => one.name?.toLowerCase() === name.toLowerCase())
      return known ? answer(200, { name: known.name }) : answer(404, { error: 'no such player' })
    }
    // What a player did on the boards: a page anyone may read, the same shape as the site's.
    const ladder = /^\/ladder\/player\/(.+)$/.exec(path)
    if (ladder && request.method === 'GET') {
      const name = decodeURIComponent(ladder[1])
      const known = [...people.values()].find((one) => one.name?.toLowerCase() === name.toLowerCase())
      if (!known) return answer(404, { error: 'no such player' })
      return answer(200, { season: 1, name: known.name, ...(boards.get(known.name) ?? { modes: [], runs: [] }) })
    }
    answer(404, {})
  })
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  site = `http://127.0.0.1:${server.address().port}`
  return {
    url: site,
    key: JSON.stringify({ kty, crv, x, y }),
    /** The password someone chose, as typed. */
    passwordOf: (email) => people.get(email)?.password,
    /** Whether an address has an account here. */
    known: (email) => people.has(email),
    agent: () => agent,
    askWhy: (given) => { goodbye = given },
    refuseOnce: () => { refusing = true },
    /** What each deletion said. */
    deletions,
    /** A session left open since long before now. */
    age: (email) => { for (const [token, one] of sessions) if (one.person?.email === email) old.add(token) },
    /** The servers an account knows. */
    serversOf: (email) => people.get(email)?.servers,
    /** Someone who already has this pseudo. */
    taken: (email, name) => { person(email).name = name },
    /** What someone did on the boards. */
    played: (name, modes, runs = []) => { boards.set(name, { modes, runs }) },
    /** Everybody gone: a new round of the same names. */
    clear: () => { people.clear(); sessions.clear() },
    close: () => { server.closeAllConnections(); server.close() },
  }
}

/** The account's door, as a person goes through it: the address, the code, the pseudo if this is someone new. `codeOf`: where a real service's code is read. */
export async function signIn(page, email, pseudo, codeOf = () => CODE) {
  await page.waitForSelector('#door input')
  await page.fill('#door input', email)
  await page.click('#door [data-act=code]')
  await page.waitForSelector('#door input[inputmode=numeric]')
  // The sixth digit sends it.
  await page.fill('#door input', await codeOf(email))
  if (pseudo) {
    await page.waitForSelector('#door input:not([inputmode])')
    await page.fill('#door input', pseudo)
    await page.keyboard.press('Enter')
  }
}
