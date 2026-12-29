#!/usr/bin/env node
/**
 * One real picture sent to a server that runs, over the public address, through the antivirus and the storage, read back,
 * then taken away. For whoever hosts Rooftop, after each deploy or switchover: a server may answer /api/info and still
 * refuse every upload.
 *
 *   node tools/upload-smoke.mjs [--after deploy] [--node NAME] [--json]
 *
 *   ROOFTOP_SMOKE_TOKEN    an agent token of an account of yours, scope `servers` and nothing else (tools/smoke-account.mjs
 *                          makes the account, its private server and the token, and gives a new one before it expires)
 *   ROOFTOP_SMOKE_SERVER   the short name of that server; the first one it leads when missing
 *   ROOFTOP_SMOKE_EXPIRES  when the token ends (YYYY-MM-DD): said 30 days before
 *   ROOFTOP_SMOKE_SITE     https://rooftop.gg, where the token is exchanged for a pass of five minutes
 *   ZENHOOK_URL            told when it fails; leave it out when what runs this tells it itself
 *
 * The picture goes in as an emoji of that server, the way an agent adds one: the same scan and the same storage as a file
 * in a conversation, without a conversation that could be read. Say the account is yours with `rooftop internal add`.
 *
 * Exits 0 when the picture went through and is gone again, 1 when uploads are broken, 2 when it could not get as far as
 * the upload (token, server). --node is a label: the public address decides which machine answers. --json prints one line
 * at the end: { ok, broken, step, said }.
 */
import { createHash, randomBytes } from 'node:crypto'
import { parseArgs } from 'node:util'
import { crc32, deflateSync } from 'node:zlib'

const NAME = 'upload_check'
const TRIES = 3
const { values: args } = parseArgs({ options: { after: { type: 'string', default: '' }, node: { type: 'string', default: '' }, json: { type: 'boolean', default: false } } })
const env = process.env
const site = (env.ROOFTOP_SMOKE_SITE || 'https://rooftop.gg').replace(/\/$/, '')
const at = (name) => { const url = new URL(site); url.hostname = `${name}.${url.hostname}`; return url.origin }
const front = at('new')
const pause = (ms) => new Promise((done) => setTimeout(done, ms))

/** Where it stopped, and what was answered there. `broken`: the upload itself, not the way to it. */
class Stop extends Error {
  constructor(step, said, broken = false) { super(`${step}: ${said}`); Object.assign(this, { step, said, broken }) }
}
const ask = async (step, url, init = {}, broken = false) => {
  let answer
  try { answer = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }) } catch (error) { throw new Stop(step, error.cause?.code ?? error.message, broken) }
  if (answer.ok) return answer
  // Its status and its code, never a page of HTML.
  const body = await answer.json().catch(() => ({}))
  const said = [`HTTP ${answer.status}`, body.code ?? body.error].filter(Boolean).join(', ')
  throw new Stop(step, step === 'token' && answer.status === 401 ? `${said}: expired or revoked, tools/smoke-account.mjs gives a new one` : said, broken)
}

/** A real PNG, 8 x 8, its pixels drawn at random: the same bytes twice would be kept once, and never reach the storage. */
function picture() {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    size.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const header = Buffer.from([0, 0, 0, 8, 0, 0, 0, 8, 8, 2, 0, 0, 0])
  const rows = Buffer.concat(Array.from({ length: 8 }, () => Buffer.concat([Buffer.from([0]), randomBytes(24)])))
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

async function once() {
  if (!env.ROOFTOP_SMOKE_TOKEN) throw new Stop('token', 'ROOFTOP_SMOKE_TOKEN is not set')
  const pass = (await (await ask('token', `${site}/account/token`, {
    method: 'POST', headers: { authorization: `Bearer ${env.ROOFTOP_SMOKE_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ aud: new URL(front).hostname }),
  })).json()).token
  const agent = (step, path, init = {}, broken = false) => ask(step, `${front}/api/agent/servers${path}`, { ...init, headers: { authorization: `Bearer ${pass}`, ...init.headers } }, broken)
  const slug = env.ROOFTOP_SMOKE_SERVER || (await (await agent('server', '')).json()).servers.find((one) => one.isOwner)?.slug
  if (!slug) throw new Stop('server', 'the account leads no server')
  const emojis = `/${encodeURIComponent(slug)}/emojis`
  // One left by a run that was cut goes first.
  for (const old of (await (await agent('server', emojis)).json()).emojis) if (old.name.startsWith(NAME)) await agent('server', `${emojis}/${old.id}`, { method: 'DELETE' })

  const bytes = picture()
  const { emoji } = await (await agent('upload', `${emojis}?name=${NAME}_${randomBytes(3).toString('hex')}&w=8&h=8`, { method: 'POST', body: bytes, headers: { 'content-type': 'image/png' } }, true)).json()
  const file = `${at(slug)}/files/${emoji.fileId}`
  let there = true
  const away = async () => { await agent('delete', `${emojis}/${emoji.id}`, { method: 'DELETE' }); there = false }
  try {
    const back = await ask('read back', file, {}, true)
    const digest = (data) => createHash('sha256').update(data).digest('hex')
    if (digest(Buffer.from(await back.arrayBuffer())) !== digest(bytes)) throw new Stop('read back', 'not the picture that was sent', true)
    await away()
    // Asked under another address, so that no cache on the way answers for the server.
    const after = await fetch(`${file}?gone=${Date.now()}`, { signal: AbortSignal.timeout(30_000) }).catch((error) => { throw new Stop('delete', error.message) })
    if (after.status !== 404) throw new Stop('delete', `the picture is still there (HTTP ${after.status})`)
    return { slug, id: emoji.fileId }
  } finally { if (there) await away().catch(() => {}) }
}

const where = `${args.after ? ` after ${args.after}` : ''}${args.node ? ` on ${args.node}` : ''}`
const ended = (code, result) => { if (args.json) console.log(JSON.stringify(result)); process.exitCode = code }
const left = env.ROOFTOP_SMOKE_EXPIRES ? Math.floor((Date.parse(env.ROOFTOP_SMOKE_EXPIRES) - Date.now()) / 86_400_000) : Infinity
if (left < 30) console.error(`upload check: its token ends in ${Math.max(0, left)} days, tools/smoke-account.mjs gives a new one`)

let failed
for (let n = 1; n <= TRIES; n += 1) {
  try {
    const { slug, id } = await once()
    console.log(`upload check: ok${where} (server ${slug}, file ${id} sent, read back, deleted${n > 1 ? `, try ${n}` : ''})`)
    ended(0, { ok: true, broken: false, step: '', said: '' })
    failed = null
    break
  } catch (error) {
    failed = error instanceof Stop ? error : new Stop('script', error.message)
    console.error(`upload check: try ${n} of ${TRIES}${where}, ${failed.message}`)
    // A server that just restarted may still turn people away.
    if (n < TRIES) await pause(5000)
  }
}
if (failed) {
  const title = failed.broken ? `Uploads broken${where}` : `Uploads not checked${where}`
  const message = [`Node: ${args.node || 'unknown'}`, `Step: ${failed.step}`, `Answer: ${failed.said}`, failed.broken ? 'People cannot send pictures or files.' : 'The check stopped before the upload: uploads may work or not.'].join('\n')
  console.error(`${title}\n${message}`)
  if (env.ZENHOOK_URL) {
    await fetch(env.ZENHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, message, emoji: failed.broken ? '🚨' : '⚠️', level: failed.broken ? 'error' : 'warning', source: 'upload-smoke' }), signal: AbortSignal.timeout(10_000) })
      .then((said) => { if (!said.ok) console.error(`the alert was refused: HTTP ${said.status}`) }, (error) => console.error(`the alert did not leave: ${error.message}`))
  }
  ended(failed.broken ? 1 : 2, { ok: false, broken: failed.broken, step: failed.step, said: failed.said })
}
