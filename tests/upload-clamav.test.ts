// Uploads through a real ClamAV, on the path production takes: a clamd of its own in a container, and the server started
// with ROOFTOP_CLAMD=127.0.0.1:<port>. Without that variable the server skips the antivirus, so no other test sees this
// path: on 24 December 2026 clamd ran without listening where the server looked, and every upload was refused.
//   npm run test:clamav      needs Docker; the first run downloads the image
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { scanWithClamd } from '../server/files/scan'
import { DOT, person, post } from '../server/tests/e2e/kit'

/** ClamAV 1.4.7 with its signatures of 13 December 2026: the same bytes at each run, nothing fetched when it starts. */
const IMAGE = 'clamav/clamav:1.4@sha256:e52e6f2993b54546561fc1f574e5ceba98c05f1b09fc74471f54297cabb3f89b'
const ROOT = resolve(import.meta.dir, '..')
/** In two halves, so that no antivirus stops at this file. */
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$' + 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'
/** Known to this clamd alone. The server finds EICAR by itself, before it asks: only this one proves that clamd's word counts. */
const MARK = 'rooftop-known-to-clamd-alone'

setDefaultTimeout(300_000)

const work = mkdtempSync(join(tmpdir(), 'rooftop-clamav-'))
const container = `rooftop-clamav-${process.pid}`
let clamd = ''
let port = 0
let server: ChildProcess | null = null
let userPass = ''
/** An account with a fixed code: no mail leaves this test. Its token is made by the tool a host uses. */
const REVIEW = { REVIEW_EMAIL: 'review@rooftop.test', REVIEW_CODE: '424242' }

const docker = (...args: string[]): string => {
  const done = spawnSync('docker', args, { encoding: 'utf8' })
  if (done.status !== 0) throw new Error(`docker ${args[0]}: ${done.error?.message ?? done.stderr.trim()}`)
  return done.stdout.trim()
}
const until = async (what: string, ready: () => Promise<boolean>, ms: number): Promise<void> => {
  const end = Date.now() + ms
  while (!(await ready().catch(() => false))) {
    if (Date.now() > end) throw new Error(`${what}: not ready after ${ms / 1000} s`)
    await Bun.sleep(250)
  }
}
const freePort = (): Promise<number> => new Promise((done, failed) => {
  const one = createServer().once('error', failed).listen(0, '127.0.0.1', () => {
    const { port: free } = one.address() as { port: number }
    one.close(() => done(free))
  })
})

/** A file sent by someone connected, and what they are told. */
async function send(bytes: Uint8Array | string, query: string): Promise<{ status: number; error?: string; code?: string; id?: string }> {
  const ada = await person(port, 'Ada', { account: userPass })
  const { upload } = await ada.next('welcome')
  const said = await post(port, upload!, bytes, query)
  const body = (await said.json()) as { error?: string; code?: string; id?: string }
  ada.socket.close()
  return { status: said.status, ...body }
}

/** One of the host's own tools, run as a host runs it. */
async function tool(file: string, args: string[], env: Record<string, string> = {}, typed = ''): Promise<{ status: number | null; said: string }> {
  const run = spawn('node', [file, ...args], { cwd: ROOT, env: { PATH: process.env.PATH, ...env } })
  run.stdin.end(typed)
  let said = ''
  for (const part of [run.stdout, run.stderr]) part.on('data', (text) => { said += text })
  return { status: await new Promise<number | null>((done) => run.on('close', done)), said }
}
const kept = join(work, 'smoke.env')
const smokeEnv = (): Record<string, string> => Object.fromEntries(readFileSync(kept, 'utf8').split('\n').filter((line) => /^\w+=/.test(line)).map((line) => line.split(/=(.*)/s).slice(0, 2) as [string, string]))

/** The check a host runs after a deploy, on this server: how it ended, what it said, the alert it sent. */
async function smoke(over: Record<string, string> = {}): Promise<{ status: number | null; said: string; alert: { title: string; message: string } | null }> {
  let alert = null
  const zenhook = Bun.serve({ port: 0, fetch: async (request) => { alert = await request.json(); return new Response('ok') } })
  const ran = await tool('tools/upload-smoke.mjs', ['--after', 'deploy', '--node', 'node1', '--json'], { ...smokeEnv(), ROOFTOP_SMOKE_SITE: `http://localhost:${port}`, ZENHOOK_URL: `http://localhost:${zenhook.port}`, ...over })
  await zenhook.stop(true)
  return { ...ran, alert }
}

beforeAll(async () => {
  writeFileSync(join(work, 'rooftop.ndb'), `Rooftop.Test.Mark:0:*:${Buffer.from(MARK).toString('hex')}\n`, { mode: 0o644 })
  docker('create', '--rm', '--name', container, '-p', '127.0.0.1::3310', '-e', 'CLAMAV_NO_FRESHCLAMD=true', IMAGE)
  docker('cp', join(work, 'rooftop.ndb'), `${container}:/var/lib/clamav/rooftop.ndb`)
  docker('start', container)
  clamd = docker('port', container, '3310/tcp').split('\n')[0]!
  await until('clamd', async () => (await scanWithClamd(DOT, clamd, 5000)).ok, 180_000)
  port = await freePort()
  const env = {
    PATH: process.env.PATH, HOME: work, HOST: '127.0.0.1', PORT: String(port), ROOFTOP_DATA: join(work, 'data'), ROOFTOP_CLAMD: clamd,
    ROOFTOP_MEDIA_URL: 'wss://media.example.com', ROOFTOP_MEDIA_KEY: 'testkey', ROOFTOP_MEDIA_SECRET: 'a secret shared with the media server',
    ROOFTOP_ACCOUNTS: '1', ROOFTOP_PLACES: 'localhost', ...REVIEW,
  }
  server = spawn('bun', ['server/main.ts'], {
    cwd: ROOT,
    // Nothing of this shell reaches it: no alert address, no storage, no key.
    env,
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  await until('the server', async () => (await fetch(`http://localhost:${port}/api/info`)).ok, 60_000)
  // Sign into the subprocess server's real /account service using the test review credentials to mint a valid pass.
  const origin = `http://localhost:${port}`
  const signInRes = await fetch(`${origin}/account/auth/sign-in/email-otp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ email: REVIEW.REVIEW_EMAIL, otp: REVIEW.REVIEW_CODE }),
  })
  if (!signInRes.ok) throw new Error(`clamav test review sign-in failed: ${signInRes.status}`)
  const cookie = (signInRes.headers.get('set-cookie') ?? '').split(';')[0]!
  await fetch(`${origin}/account`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie },
    body: JSON.stringify({ name: 'Ada' }),
  })
  const tokRes = await fetch(`${origin}/account/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie },
    body: JSON.stringify({ aud: 'localhost' }),
  })
  if (!tokRes.ok) throw new Error(`clamav test token mint failed: ${tokRes.status}`)
  userPass = ((await tokRes.json()) as { token: string }).token
})

afterAll(() => {
  server?.kill('SIGKILL')
  spawnSync('docker', ['rm', '-f', container])
  rmSync(work, { recursive: true, force: true })
})

test('a clean picture goes through, and is served', async () => {
  const sent = await send(DOT, '?w=1&h=1')
  expect(sent.status).toBe(200)
  expect(sent.id).toMatch(/^[a-f0-9]{32}$/)
  expect((await fetch(`http://localhost:${port}/files/${sent.id}`)).status).toBe(200)
})

test('an infected file is refused, by the server itself and by clamd', async () => {
  expect(await send(EICAR, '?name=eicar.txt')).toMatchObject({ status: 422, code: 'malware' })
  expect(await scanWithClamd(Buffer.from(EICAR), clamd)).toMatchObject({ ok: false, code: 'malware' })
  expect(await send(`a note: ${MARK}\n`, '?name=note.txt')).toMatchObject({ status: 422, code: 'malware' })
})

test('the check after a deploy sends a picture and leaves nothing behind', async () => {
  const made = () => tool('tools/smoke-account.mjs', ['--email', REVIEW.REVIEW_EMAIL, '--out', kept, '--site', `http://localhost:${port}`], {}, `${REVIEW.REVIEW_CODE}\n`)
  const first = await made()
  expect([first.status, first.said]).toEqual([0, expect.stringContaining('0 older revoked')])
  const token = smokeEnv().ROOFTOP_SMOKE_TOKEN!
  expect(first.said).not.toContain(token)
  expect(statSync(kept).mode & 0o777).toBe(0o600)

  const files = join(work, 'data', 'places', smokeEnv().ROOFTOP_SMOKE_SERVER!, 'files')
  const ran = await smoke()
  expect(ran.said).toContain('upload check: ok after deploy on node1')
  expect(ran.said.trim().split('\n').at(-1)).toBe('{"ok":true,"broken":false,"step":"","said":""}')
  expect([ran.status, ran.alert]).toEqual([0, null])
  expect(existsSync(files) ? readdirSync(files) : []).toEqual([])

  // A new token takes the place of the old one, on the same account and the same server.
  const { ROOFTOP_SMOKE_SERVER: slug, ROOFTOP_SMOKE_ACCOUNT: account } = smokeEnv()
  const second = await made()
  expect([second.status, second.said]).toEqual([0, expect.stringContaining('1 older revoked')])
  expect(smokeEnv()).toMatchObject({ ROOFTOP_SMOKE_SERVER: slug, ROOFTOP_SMOKE_ACCOUNT: account })
  expect((await smoke()).status).toBe(0)
  // The old one: not a word against the uploads, only that nobody could look.
  const old = await smoke({ ROOFTOP_SMOKE_TOKEN: token })
  expect([old.status, old.alert?.title]).toEqual([2, 'Uploads not checked after deploy on node1'])
  expect(old.alert!.message).toContain('expired or revoked')
})

test('with clamd stopped, nothing goes through, and the check after a deploy says so', async () => {
  docker('stop', '-t', '5', container)
  expect(await send(DOT, '?w=1&h=1')).toMatchObject({ status: 503, error: 'antivirus unavailable', code: 'scan_unavailable' })
  const ran = await smoke()
  expect(ran.status).toBe(1)
  expect(ran.alert).toMatchObject({ title: 'Uploads broken after deploy on node1' })
  expect(ran.alert!.message).toMatch(/Step: upload\nAnswer: HTTP 503, antivirus_unavailable/)
})
