import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { join } from 'node:path'
import { start } from '../host/start'
import { folder } from './testkit'

const FRONT = 'new.guild.test'
const SITE = 'https://guild.test'
const HOUR = 3600_000
const sha = (b: Buffer | string): Buffer => createHash('sha256').update(b).digest()
const uint32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }

function encodeCoseP256(publicKey: KeyObject): Buffer {
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string }
  const x = Buffer.from(jwk.x, 'base64url')
  const y = Buffer.from(jwk.y, 'base64url')
  return Buffer.concat([
    Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, x.length]),
    x,
    Buffer.from([0x22, 0x58, y.length]),
    y,
  ])
}

/** A device that holds one passkey. It says whether it checked a finger, or only felt a touch. */
function device() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const id = Buffer.from(crypto.getRandomValues(new Uint8Array(16)))
  const client = (type: string, challenge: string, origin: string): Buffer => Buffer.from(JSON.stringify({ type, challenge, origin }))
  return {
    id: id.toString('base64url'),
    make: (o: { challenge: string; rpId: string }) => ({
      id: id.toString('base64url'), clientDataJSON: client('webauthn.create', o.challenge, SITE).toString('base64url'),
      authenticatorData: Buffer.concat([sha(o.rpId), Buffer.from([0x45]), uint32(0), Buffer.alloc(16), Buffer.from([0, id.length]), id, encodeCoseP256(publicKey)]).toString('base64url'),
      publicKey: (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64url'),
    }),
    answer: (o: { challenge: string; rpId: string }, { checked = true, origin = SITE } = {}) => {
      const data = Buffer.concat([sha(o.rpId), Buffer.from([checked ? 0x05 : 0x01]), uint32(0)]), said = client('webauthn.get', o.challenge, origin)
      return { id: id.toString('base64url'), authenticatorData: data.toString('base64url'), clientDataJSON: said.toString('base64url'), signature: sign('sha256', Buffer.concat([data, sha(said)]), privateKey).toString('base64url') }
    },
  }
}

interface Prove { challenge: string; rpId: string; ids: string[] }
interface Said { error?: string; prove?: Prove; token?: string; code?: string; pollToken?: string; scopes?: string[]; status?: string; player?: string; entries?: { action: string; agent: string; target_name: string | null }[]; [more: string]: unknown }

async function house() {
  const data = folder(), mails: string[] = []
  let seq = 0
  const srv = start({
    port: 0,
    data,
    media: false,
    quiet: true,
    places: 'guild.test',
    main: 'hub',
    appOrigin: SITE,
    adminExtension: () => ({
      agentRouteAllowed: (path) => /^\/api\/admin\/(?:feedbacks|cards)(?:\/|$)/.test(path),
      isGrave: (method, path) => method === 'POST' && path === '/api/admin/feedbacks/purge',
      route: (asked, path) => {
        if (path === '/api/admin/cards' && asked.request.method === 'POST') return asked.json({ item: { id: `t_${++seq}` } }, 201)
        if (/^\/api\/admin\/cards\/[^/]+\/claim$/.test(path) && asked.request.method === 'POST') return asked.json({ ok: true })
        if (/^\/api\/admin\/cards\/[^/]+$/.test(path) && asked.request.method === 'DELETE') return asked.json({ ok: true })
        if (path === '/api/admin/feedbacks/purge' && asked.request.method === 'POST') return asked.json({ ok: true })
        return null
      },
    }),
    mail: async (_to, subject, text) => { mails.push(`${subject} ${text}`) },
    accountService: { checkMx: async () => true },
  })
  const ask = async (path: string, { method = 'POST', body, cookie = '', bearer }: { method?: string; body?: unknown; cookie?: string; bearer?: string } = {}) => {
    const res = await fetch(`http://127.0.0.1:${srv.port}${path}`, { method, headers: { host: FRONT, origin: SITE, 'content-type': 'application/json', cookie, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }) })
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '', data: await res.json().catch(() => ({})) as Said }
  }
  const codeFor = async (email: string): Promise<string> => {
    // The wait between two codes is not what is tested here.
    file((db) => db.run('UPDATE account_otps SET sent_at = 0'))
    file((db) => db.run('DELETE FROM account_rate_hits'))
    expect((await ask('/account/auth/email-otp/send-verification-otp', { body: { email, type: 'sign-in' } })).status).toBe(200)
    return /\b(\d{3})[\s-]?(\d{3})\b/.exec(mails.at(-1)!)!.slice(1).join('')
  }
  const file = (work: (db: Database) => void): void => { const db = new Database(join(data, 'accounts.db')); try { work(db) } finally { db.close() } }
  const signIn = async (email: string, name: string): Promise<{ cookie: string; account: string }> => {
    const { cookie } = await ask('/account/auth/sign-in/email-otp', { body: { email, otp: await codeFor(email) } })
    await ask('/account', { cookie, body: { name } })
    return { cookie, account: (await ask('/account', { method: 'GET', cookie })).data.player! }
  }
  const pass = async (cookie: string, bearer?: string): Promise<string> => (await ask('/account/token', { cookie, bearer, body: { aud: FRONT } })).data.token!
  const enter = async (cookie: string, passkey?: unknown) => ask('/api/admin/session', { cookie, body: { pass: await pass(cookie), passkey } })
  /** Hours went by since anyone proved anything. */
  const later = (): void => {
    file((db) => db.run('UPDATE account_sessions SET proved_at = proved_at - ?', [HOUR]))
    const db = new Database(join(data, 'admin.db')); try { db.run('UPDATE admin_sessions SET proved_at = proved_at - ?', [HOUR]) } finally { db.close() }
  }
  const pair = async (cookie: string, scopes: string[]) => {
    const asked = (await ask('/account/agents/pair', { body: { label: 'Claude', scopes } })).data
    const said = await ask('/account/agents/pair/approve', { cookie, body: { code: asked.code, scopes } })
    return { said, token: said.status === 200 ? (await ask('/account/agents/pair/poll', { body: { pollToken: asked.pollToken } })).data.token! : '' }
  }
  const owner = await signIn('alex@example.com', 'Alexo')
  srv.admin.setRole('system', owner.account, 'owner')
  return { srv, ask, codeFor, file, signIn, pass, enter, later, pair, owner }
}

test('a stolen session opens nothing of the back office, a passkey or a code from the mail does', async () => {
  const { srv, ask, codeFor, enter, later, pass, pair, owner: { cookie } } = await house()
  try {
    later()
    const stolen = await enter(cookie)
    expect([stolen.status, stolen.cookie, stolen.data.prove?.ids, stolen.data.prove?.rpId]).toEqual([403, '', [], 'guild.test'])
    // Nor by the pass itself, which was enough before.
    for (const path of ['overview', 'users', 'feedbacks']) expect((await ask(`/api/admin/${path}`, { method: 'GET', bearer: await pass(cookie) })).status).toBe(401)
    expect((await ask('/account/admin/directory', { method: 'GET', cookie })).status).toBe(403)
    expect((await pair(cookie, ['read', 'team'])).said).toMatchObject({ status: 403, data: { error: 'prove' } })
    expect((await pair(cookie, ['read'])).said.status).toBe(200)

    // A stale/stolen session cannot register a passkey at all until the real owner re-authenticates.
    const thiefOpts = await ask('/account/passkeys/register/options', { cookie })
    expect(thiefOpts.status).toBe(403)
    expect(thiefOpts.data.error).toBe('stale')

    expect((await ask('/account/reauth', { cookie, body: { otp: '000000' } })).status).toBe(400)
    expect((await ask('/account/reauth', { body: { otp: await codeFor('alex@example.com') } })).status).toBe(401)
    expect((await ask('/account/reauth', { cookie, body: { otp: await codeFor('alex@example.com') } })).status).toBe(200)
    const mine = device()
    const mineOpts = await ask('/account/passkeys/register/options', { cookie })
    expect(mineOpts.status).toBe(200)
    // Supplying a client publicKey that mismatches the COSE_Key inside authenticatorData is rejected.
    const decoy = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const spoofed = {
      ...mine.make(mineOpts.data as unknown as Prove),
      publicKey: (decoy.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64url'),
    }
    expect((await ask('/account/passkeys/register/verify', { cookie, body: spoofed })).status).toBe(400)
    const mineOpts2 = await ask('/account/passkeys/register/options', { cookie })
    expect((await ask('/account/passkeys/register/verify', { cookie, body: mine.make(mineOpts2.data as unknown as Prove) })).status).toBe(200)
    expect((await enter(cookie)).status).toBe(200)

    later()
    const asked = async (): Promise<Prove> => (await enter(cookie)).data.prove!
    expect((await asked()).ids).toEqual([mine.id])
    expect((await enter(cookie, mine.answer(await asked(), { checked: false }))).status).toBe(403)
    expect((await enter(cookie, mine.answer(await asked(), { origin: 'https://guild.test.evil.example' }))).status).toBe(403)
    const good = mine.answer(await asked())
    expect((await enter(cookie, good)).status).toBe(200)
    expect((await enter(cookie, good)).status).toBe(403)
  } finally { await srv.stop() }
}, 20_000)

test('what cannot be undone asks again, and a session closed elsewhere closes the page at once', async () => {
  const { srv, ask, codeFor, enter, later, signIn, owner: { cookie } } = await house()
  try {
    const player = await signIn('bob@example.com', 'Bobby')
    const page = (await enter(cookie)).cookie
    const role = () => ask(`/api/admin/users/${player.account}/role`, { cookie: page, body: { role: 'team' } })
    expect((await role()).status).toBe(200)
    later()
    expect((await ask('/api/admin/overview', { method: 'GET', cookie: page })).status).toBe(200)
    for (const [method, path] of [['POST', `users/${player.account}/ban`], ['POST', `users/${player.account}/role`], ['POST', `users/${player.account}/place-role`], ['DELETE', `users/${player.account}`], ['DELETE', 'audit'], ['DELETE', 'audit/1'], ['POST', 'settings'], ['POST', 'feedbacks/purge']] as const) {
      const refused = await ask(`/api/admin/${path}`, { method, cookie: page, body: { on: true } })
      expect([path, refused.status, typeof refused.data.prove?.challenge]).toEqual([path, 403, 'string'])
    }
    expect((await ask('/api/admin/proof', { cookie: page })).status).toBe(403)
    await ask('/account/reauth', { cookie, body: { otp: await codeFor('alex@example.com') } })
    expect((await ask('/api/admin/proof', { cookie: page })).status).toBe(200)
    expect((await role()).status).toBe(200)

    const line = await fetch(`http://127.0.0.1:${srv.port}/api/admin/stream`, { headers: { host: FRONT, cookie: page } })
    const reader = line.body!.getReader()
    await reader.read()
    // Closed from another device.
    const other = await signIn('alex@example.com', 'Alexo')
    expect((await ask('/account/devices/revoke-others', { cookie: other.cookie })).status).toBe(200)
    expect((await ask('/api/admin/overview', { method: 'GET', cookie: page })).status).toBe(401)
    const end = await Promise.race([(async () => { while (!(await reader.read()).done); return 'cut' })(), Bun.sleep(3000).then(() => 'still open')])
    expect(end).toBe('cut')
  } finally { await srv.stop() }
}, 20_000)

test('an agent keeps the team access for 30 days, a player never gets it, and the log says when it acted', async () => {
  const { srv, ask, enter, file, pass, pair, signIn, owner: { cookie } } = await house()
  try {
    const player = await signIn('bob@example.com', 'Bobby')
    expect((await pair(player.cookie, ['read', 'team'])).said.data.scopes).toEqual(['read'])
    expect((await ask('/account/agents', { cookie: player.cookie, body: { scopes: ['read', 'team'] } })).data.scopes).toEqual(['read'])

    const { token } = await pair(cookie, ['read', 'team'])
    const days: number[] = []
    file((db) => { for (const r of db.query("SELECT scopes, (expires_at - created_at) / 86400000 AS days FROM account_sessions WHERE kind = 'agent' ORDER BY days").all() as { days: number }[]) days.push(r.days) })
    expect(days).toEqual([30, 365, 365])

    const bearer = await pass('', token)
    expect((await ask('/api/admin/overview', { method: 'GET', bearer })).status).toBe(401)
    const card = (await ask('/api/admin/cards', { bearer, body: { title: 'Micro', platforms: ['windows'] } })).data as unknown as { item: { id: string } }
    expect((await ask(`/api/admin/cards/${card.item.id}/claim`, { bearer })).status).toBe(200)
    expect((await ask(`/api/admin/cards/${card.item.id}`, { method: 'DELETE', bearer })).status).toBe(200)
    const page = (await enter(cookie)).cookie
    await ask('/api/admin/cards', { cookie: page, body: { title: 'Fait main', platforms: ['web'] } })
    const { entries } = (await ask('/api/admin/audit', { method: 'GET', cookie: page })).data
    expect(entries!.filter((e) => e.action.startsWith('card.')).map((e) => [e.action, e.agent]).reverse()).toEqual([['card.add', 'Claude'], ['card.claim', 'Claude'], ['card.delete', 'Claude']])
  } finally { await srv.stop() }
}, 20_000)

test('an agent connected before the 30 days rule falls under it when the server starts', async () => {
  const { openAccountDb } = await import('../account/schema')
  const path = join(folder(), 'accounts.db')
  const db = openAccountDb(path)
  const add = db.query("INSERT INTO account_sessions (token, id, user_id, kind, scopes, created_at, expires_at) VALUES (?, ?, 'a', 'agent', ?, 1000, ?)")
  const year = Date.now() + 365 * 24 * HOUR
  // Made now, so that the start's sweep of what expired leaves them.
  add.run('sha256:t', 't', 'read,team', year); add.run('sha256:r', 'r', 'read,draft', year)
  db.run('UPDATE account_sessions SET created_at = ?', [Date.now()])
  db.close()
  const again = openAccountDb(path)
  const kept = again.query('SELECT id, ROUND((expires_at - created_at) / 86400000.0) AS days FROM account_sessions ORDER BY id').all()
  again.close()
  expect(kept).toEqual([{ id: 'r', days: 365 }, { id: 't', days: 30 }])
})
