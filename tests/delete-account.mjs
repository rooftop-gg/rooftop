// Deleting one's account from the app, as a person does it: settings, a new code when the session is old, the words that say
// what goes, the press. Then nothing is left: not the account, not the place's member, not what she wrote, not her friend.
// The page in a real browser and a throwaway server, twice: with the server's own accounts, as on rooftop.gg, then with the
// accounts in another program (the test account service). Nothing here reaches a real server.
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { createServer as netServer } from 'node:net'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { CODE, signIn, startAccounts } from './account-service.mjs'

const root = new URL('..', import.meta.url).pathname
const shot = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'delete-account')
mkdirSync(shot, { recursive: true })

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (fn, ms = 20_000) => { const end = Date.now() + ms; for (;;) { const value = await fn().catch(() => undefined); if (value) return value; if (Date.now() > end) return value; await wait(150) } }
const freePort = () => new Promise((resolve) => { const s = netServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })

/**
 * The server's own account service, as on rooftop.gg: one program holds the accounts, the friends and the places. The site
 * serves the page and passes /account/* on, as in production; the codes are read where the server prints them, without mail.
 */
async function builtIn(work, port) {
  const origin = `http://127.0.0.1:${port}`
  const files = await startAccounts({ app: join(root, 'dist', 'web') })
  const site = createServer((request, response) => {
    const to = request.url.startsWith('/account') ? origin : files.url
    const passed = httpRequest(`${to}${request.url}`, { method: request.method, headers: { ...request.headers, host: new URL(to).host } }, (answer) => { response.writeHead(answer.statusCode, answer.headers); answer.pipe(response) })
    passed.on('error', () => { response.writeHead(502); response.end() })
    request.pipe(passed)
  })
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve))
  let printed = ''
  const spent = new Set()
  const read = (query, ...values) => { const db = new DatabaseSync(join(work, 'server', 'accounts.db')); try { return db.prepare(query).all(...values) } finally { db.close() } }
  const write = (query, ...values) => { const db = new DatabaseSync(join(work, 'server', 'accounts.db')); try { db.exec('PRAGMA busy_timeout = 5000'); db.prepare(query).run(...values) } finally { db.close() } }
  return {
    url: `http://127.0.0.1:${site.address().port}`,
    env: { ROOFTOP_ACCOUNTS: '1', ROOFTOP_MAIL_LOG: '1' },
    hear: (words) => { printed += words },
    codeOf: async (email) => {
      const code = await until(async () => [...printed.matchAll(/Login code for (\S+): (\d{6})/g)].filter(([line, to]) => to === email && !spent.has(line)).at(-1))
      if (!code) throw new Error(`no code for ${email}`)
      spent.add(code[0])
      return code[2]
    },
    known: (email) => read('SELECT 1 FROM account_users WHERE email = ?', email).length > 0,
    /** An hour goes by: the session is old, and another code may be asked for. */
    age: (email) => {
      write('UPDATE account_sessions SET created_at = created_at - 3600000 WHERE user_id = (SELECT id FROM account_users WHERE email = ?)', email)
      write('UPDATE account_otps SET sent_at = sent_at - 3600000')
      write('UPDATE account_rate_hits SET at = at - 3600000')
    },
    close: () => { site.closeAllConnections(); site.close(); files.close() },
  }
}

/** Accounts kept by another program: the server knows its key alone, and hears of a deletion by the receipt the page brings. */
async function apart() {
  const accounts = await startAccounts({ app: join(root, 'dist', 'web') })
  return { ...accounts, env: { ROOFTOP_ACCOUNT_KEY: accounts.key }, codeOf: () => CODE, hear: () => undefined }
}

const noise = /livekit|could not createOffer|Failed to load resource|WebSocket connection|net::ERR/i

async function story(kind) {
  const said = (name, ok, detail) => check(`${kind}: ${name}`, ok, detail)
  const work = mkdtempSync(join(tmpdir(), 'rooftop-delete-'))
  const port = await freePort()
  const home = join(work, 'server-home')
  mkdirSync(home)
  const accounts = kind === 'built-in accounts' ? await builtIn(work, port) : await apart()
  const server = spawn(process.env.ROOFTOP_SERVER ?? join(root, 'dist', 'rooftop-server'), [], {
    env: { PATH: process.env.PATH, HOME: home, HOST: '127.0.0.1', PORT: String(port), ROOFTOP_DATA: join(work, 'server'), ROOFTOP_PASSWORD: '', ROOFTOP_PLACES: 'localhost', ROOFTOP_MAIN: 'hub', ROOFTOP_APP_ORIGIN: accounts.url, ROOFTOP_MEDIA_UDP: String(await freePort()), ROOFTOP_MEDIA_TCP: String(await freePort()), ROOFTOP_MEDIA_NODE_IP: '127.0.0.1', ...accounts.env },
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  server.stdout.on('data', (words) => accounts.hear(String(words)))
  const front = `http://new.localhost:${port}`
  const browser = await chromium.launch({ args: ['--disable-gpu', '--use-gl=disabled', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  async function visitor(locale) {
    const context = await browser.newContext({ locale, viewport: { width: 1440, height: 900 }, permissions: ['microphone'] })
    await context.addInitScript((address) => { window.rooftopConfig = { front: address } }, front)
    await context.route('https://zenhook.dev/**', (route) => route.abort())
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => { if (message.type() === 'error' && !noise.test(message.text())) errors.push(message.text()) })
    // No first-launch choice, as in the other suites.
    await page.goto(`${accounts.url}/app/?e2e=1`)
    return { page, errors }
  }

  try {
    said('throwaway server answers', !!(await until(async () => (await (await fetch(`http://127.0.0.1:${port}/api/info`)).json()).app === 'rooftop')))
    const lea = await visitor('fr-FR')
    await signIn(lea.page, 'lea@example.com', 'Lea', accounts.codeOf)
    // Into #Lobby, then into voice.
    await until(() => lea.page.evaluate(() => window.__rooftop?.net?.status === 'online'))
    await lea.page.evaluate(() => window.__rooftop.openSpace(window.__rooftop.net.base, true))
    const joinVoice = lea.page.locator('.roomstage .stage-voice:not(.leave)')
    await joinVoice.waitFor()
    await joinVoice.click()
    said('her server is made', !!(await until(() => lea.page.evaluate(() => window.__rooftop.net.status === 'online' && !!window.__rooftop.net.info?.name && !!window.__rooftop.voice.channel))))
    const base = await lea.page.evaluate(() => window.__rooftop.net.base)
    await lea.page.evaluate(() => { const room = window.__rooftop.net.channels.find((one) => one.kind === 'text'); window.__rooftop.net.send({ t: 'say', channel: room.id, text: 'mine' }) })
    const info = () => lea.page.evaluate((at) => fetch(`${at}/api/info`).then((answer) => answer.json()), base)
    said('she is its member', (await until(async () => (await info()).members === 1)) === true)

    const max = await visitor('en-US')
    await signIn(max.page, 'max@example.com', 'Max', accounts.codeOf)
    await until(() => max.page.evaluate(() => !!window.__rooftop.home.version))
    await max.page.evaluate(() => window.__rooftop.home.add('Lea'))
    await until(() => lea.page.evaluate(() => window.__rooftop.home.asks.size === 1))
    await lea.page.evaluate(() => window.__rooftop.home.accept([...window.__rooftop.home.asks.keys()][0]))
    said('they are friends', !!(await until(() => max.page.evaluate(() => window.__rooftop.home.friends.size === 1))))

    // Signing in lands in the place, so Max is its other member: he stays, she goes.
    const leaInPlace = () => max.page.evaluate(() => [...window.__rooftop.net.members.values()].some((one) => one.name === 'Lea'))
    const sheWasThere = !!(await until(leaInPlace))

    // Her session is from long ago: the app asks for a new code before anything.
    accounts.age('lea@example.com')
    await lea.page.click('.udock .udock-gear')
    await lea.page.click('#settings .secnav [data-sec=account]')
    await lea.page.click('#settings button:has-text("Supprimer mon compte")')
    said('an old session gets a code first', !!(await until(() => lea.page.isVisible('#door input[inputmode=numeric]'))))
    await lea.page.fill('#door input', await accounts.codeOf('lea@example.com'))
    said('then the words that say what goes', !!(await until(async () => (await lea.page.textContent('#door')).includes('effacé, pour de bon'))))
    await lea.page.screenshot({ path: join(shot, `fr-delete-${kind.replaceAll(' ', '-')}.png`) })
    // The page's receipt is held on its way: a server with its own accounts forgets her without it (the phone and desktop
    // apps never bring one), a server whose accounts are elsewhere forgets her because of it.
    let bring
    const held = new Promise((resolve) => { bring = resolve })
    let receipt = 0
    await lea.page.route('**/api/forget', async (route) => { await held; const answer = await route.fetch(); receipt = answer.status(); await route.fulfill({ response: answer }) })
    const friendGone = () => max.page.evaluate(() => window.__rooftop.home.friends.size === 0)
    const placeEmpty = async () => (await info()).members === 1 && !(await leaInPlace())
    const receiptAsked = lea.page.waitForRequest('**/api/forget', { timeout: 20_000 }).then(() => true, () => false)
    await lea.page.click('#door button:has-text("Supprimer pour de bon")')
    said('the page brings a receipt to the front desk', await receiptAsked)
    said('the account is gone', !accounts.known('lea@example.com'))
    if (kind === 'accounts apart') { said('nobody forgets her before it arrives', !(await friendGone()) && sheWasThere && await leaInPlace()); bring() }
    said('her friend sees her go', !!(await until(friendGone)))
    said('the place keeps no member of her', sheWasThere && (await until(placeEmpty)) === true)
    bring()
    said('the front desk takes the receipt', !!(await until(async () => receipt === 204)), String(receipt))
    said('the page starts again at the door', !!(await until(async () => (await lea.page.textContent('#door')).includes('Entre ton e-mail'))))
    said('signing in again is someone new', await (async () => {
      await signIn(lea.page, 'lea@example.com', 'Lea2', accounts.codeOf)
      return !!(await until(async () => ((await lea.page.textContent('.udock .udock-name')) ?? '').includes('Lea2')))
    })())
    said('no error on either page', !lea.errors.length && !max.errors.length, [...lea.errors, ...max.errors].slice(0, 4).join(' | '))
  } finally {
    await browser.close().catch(() => undefined)
    server.kill()
    accounts.close()
    rmSync(work, { recursive: true, force: true })
  }
}

await story('built-in accounts')
await story('accounts apart')

console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
