#!/usr/bin/env node
/**
 * The account a host checks its server with (tools/upload-smoke.mjs): made the first time, given a new token each other
 * time. It signs in with the code sent to its address, keeps one private server, and leaves an agent token that may only
 * manage that server, for a year at most. The tokens it gave before are revoked once the new one is written.
 *
 *   node tools/smoke-account.mjs --email ops+synthetic@example.com --out smoke.env [--name Synthetic] [--site https://rooftop.gg]
 *
 * The code is read from the keyboard, or a pipe. --out (mode 600) receives ROOFTOP_SMOKE_TOKEN, ROOFTOP_SMOKE_SERVER,
 * ROOFTOP_SMOKE_ACCOUNT and ROOFTOP_SMOKE_EXPIRES: the token is never printed. Then, on the server, once:
 *   rooftop internal add ACCOUNT upload check
 */
import { renameSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'

const LABEL = 'upload check'
/** What the server gives an agent token (AGENT_SESSION_TTL). */
const DAYS = 365
const { values: args } = parseArgs({ options: { email: { type: 'string' }, out: { type: 'string' }, name: { type: 'string', default: 'Synthetic' }, site: { type: 'string', default: 'https://rooftop.gg' } } })
if (!args.email || !args.out) { console.error('usage: node tools/smoke-account.mjs --email ADDRESS --out FILE [--name NAME] [--site URL]'); process.exit(2) }
const site = args.site.replace(/\/$/, '')
const front = (() => { const url = new URL(site); url.hostname = `new.${url.hostname}`; return url.origin })()

const call = async (what, url, { method = 'POST', body, headers } = {}) => {
  const answer = await fetch(url, { method, headers: { origin: site, 'content-type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30_000) })
  const said = await answer.json().catch(() => ({}))
  if (!answer.ok) throw new Error(`${what}: HTTP ${answer.status} ${said.error ?? said.code ?? ''}`)
  return said
}
const account = (what, path, options = {}) => call(what, `${site}/account${path}`, options)

await account('send the code', '/auth/email-otp/send-verification-otp', { body: { email: args.email, type: 'sign-in' } })
const keyboard = createInterface({ input: process.stdin, output: process.stderr })
const typed = await Promise.race([keyboard.question(`The code sent to ${args.email}: `), new Promise((done) => keyboard.once('close', () => done('')))])
keyboard.close()
const otp = typed.replace(/\D/g, '')
if (!otp) { console.error('\nno code was given'); process.exit(2) }
const { token: session } = await account('sign in', '/auth/sign-in/email-otp', { body: { email: args.email, otp } })
const mine = { headers: { cookie: `rooftop.session_token=${session}` } }
try {
  let me = await account('account', '', { ...mine, method: 'GET' })
  if (!me.name) { await account('name', '', { ...mine, body: { name: args.name } }); me = await account('account', '', { ...mine, method: 'GET' }) }
  const before = (await account('devices', '/devices', { ...mine, method: 'GET' })).devices.filter((one) => one.kind === 'agent' && one.label === LABEL)
  const made = await account('token', '/agents', { ...mine, body: { label: LABEL, scopes: ['servers'] } })
  const pass = (await account('pass', '/token', { headers: { authorization: `Bearer ${made.token}` }, body: { aud: new URL(front).hostname } })).token
  const agent = { headers: { authorization: `Bearer ${pass}` } }
  const { servers } = await call('servers', `${front}/api/agent/servers`, { ...agent, method: 'GET' })
  // It belongs to the server everyone shares too: only one it leads will do.
  const slug = servers.find((one) => one.isOwner)?.slug ?? (await call('server', `${front}/api/agent/servers`, { ...agent, body: { name: 'Upload check', access: 'private' } })).server.slug
  const expires = new Date(made.createdAt + DAYS * 86_400_000).toISOString().slice(0, 10)
  const next = `${args.out}.new`
  writeFileSync(next, `# ${me.name}, the account that checks uploads after a deploy. A new token: tools/smoke-account.mjs\nROOFTOP_SMOKE_TOKEN=${made.token}\nROOFTOP_SMOKE_SERVER=${slug}\nROOFTOP_SMOKE_ACCOUNT=${me.player}\nROOFTOP_SMOKE_EXPIRES=${expires}\n`, { mode: 0o600 })
  renameSync(next, args.out)
  for (const old of before) await account('revoke', '/devices/revoke', { ...mine, body: { id: old.id } })
  console.log(`account ${me.player} (${me.name}), server ${slug}, token until ${expires}, ${before.length} older revoked, kept in ${args.out}`)
} finally { await account('sign out', '/signout', { ...mine, body: {} }).catch(() => {}) }
