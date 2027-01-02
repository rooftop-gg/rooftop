// A throwaway Rooftop for the home of faces (tests/home.mjs): the account service serving the page, a server,
// Chromium without GPU, and people signed in who are friends with each other. Nothing reaches a real server.
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { connect as netConnect, createServer as netServer } from 'node:net'
import { createServer as httpServer, request as httpRequest } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { signIn, startAccounts } from './account-service.mjs'

const root = new URL('..', import.meta.url).pathname
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const until = async (fn, ms = 20_000) => { const end = Date.now() + ms; for (;;) { const value = await fn().catch(() => undefined); if (value) return value; if (Date.now() > end) return value; await wait(150) } }
/** The cards of what just came, and the first line over a bubble, are gone from the screen. */
export const cardsGone = (page) => until(() => page.evaluate(() => ![...document.querySelectorAll('#toaststack > *, #dmdock .dmd-tip')].some((one) => one.checkVisibility())), 20_000)
/** Never one the system lends to outgoing lines (32768 and up): a server that restarts would find it taken by one of them. */
export const freePort = async () => {
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 12_000)
    if (await new Promise((resolve) => { const s = netServer().once('error', () => resolve(false)).listen(port, () => s.close(() => resolve(true))) })) return port
  }
}

/**
 * Ports asked by name are held by one test at a time: another one's call would answer in our place, and nobody would hear
 * anybody. We wait for our turn, then give up with 75: not run, which is not failed.
 */
export async function turn(ports, ms = 240_000) {
  const free = (port) => new Promise((resolve) => { const s = netServer().once('error', () => resolve(false)).listen(Number(port), () => s.close(() => resolve(true))) })
  const all = async () => { for (const port of ports.filter(Boolean)) if (!await free(port)) return false; return true }
  if (await all()) return
  console.log(`ports ${ports.filter(Boolean).join(', ')}: another test holds one, waiting for our turn`)
  if (!await until(all, ms)) { console.log('NOT RUN: no turn came'); process.exit(75) }
}

export async function startRooftop(opts = {}) {
  // Any test can be run behind the doorkeeper: ROOFTOP_TEST_GATE=1.
  if (process.env.ROOFTOP_TEST_GATE === '1') opts = { gate: true, ...opts }
  await turn([opts.sitePort, opts.port, opts.apart?.tcp])
  const accounts = await startAccounts({ app: join(root, 'dist', 'web'), port: opts.sitePort ?? 0, passSeconds: opts.passSeconds })
  const work = mkdtempSync(join(tmpdir(), 'rooftop-test-'))
  const [port, mediaUdp, mediaTcp] = [opts.port ?? await freePort(), await freePort(), await freePort()]
  const home = join(work, 'server-home')
  mkdirSync(home)
  // `apart`: the media server is a program of its own, as in production, so that either one may stop without the other.
  // `{ ip, tcp }`: for a phone, which is not this machine; it then speaks to it through the server's own door, as
  // everyone does on a server hosted elsewhere than rooftop.gg: `{ door: true }` for the same on this machine.
  const media = opts.apart ? await mediaApart(work, mediaUdp, opts.apart.tcp ?? mediaTcp, opts.apart.ip, opts.apart.door) : null
  // `gate`: as in production, a front that waits for the server and a doorkeeper that holds the connections while it is replaced.
  const [inner, gatePort] = opts.gate ? [await freePort(), await freePort()] : [port, null]
  const gate = opts.gate ? spawn(process.env.ROOFTOP_SERVER ?? join(root, 'dist', 'rooftop-server'), ['gate'], { env: { PATH: process.env.PATH, HOME: home, PORT: String(gatePort), ROOFTOP_GATE_SERVER: `http://127.0.0.1:${inner}` }, stdio: 'inherit' }) : null
  const web = opts.gate ? await frontOf(port, inner, gatePort) : null
  const startServer = () => spawn(process.env.ROOFTOP_SERVER ?? join(root, 'dist', 'rooftop-server'), [], {
    env: { PATH: process.env.PATH, HOME: home, HOST: '127.0.0.1', PORT: String(inner), ROOFTOP_DATA: join(work, 'server'), ROOFTOP_ACCOUNT_KEY: accounts.key, ROOFTOP_PASSWORD: '', ROOFTOP_PLACES: 'localhost', ROOFTOP_MAIN: 'hub', ROOFTOP_APP_ORIGIN: accounts.url, ROOFTOP_MEDIA_UDP: String(mediaUdp), ROOFTOP_MEDIA_TCP: String(mediaTcp), ROOFTOP_MEDIA_NODE_IP: '127.0.0.1', ...(opts.gate ? { ROOFTOP_GATE: `http://127.0.0.1:${gatePort}` } : {}), ...(media?.env ?? {}), ...(opts.serverEnv ?? {}) },
    stdio: 'ignore',
  })
  let server = startServer()
  const answers = () => until(async () => (await (await fetch(`http://127.0.0.1:${port}/api/info`)).json()).app === 'rooftop')
  const front = opts.front ?? `http://new.localhost:${port}`
  await answers()
  // No GPU here: the machine's cards are kept for the day.
  const browser = await chromium.launch({ args: ['--disable-gpu', '--use-gl=disabled', ...(opts.realSound ? [] : ['--use-fake-device-for-media-stream']), '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  const noise = /livekit|could not createOffer|Failed to load resource|WebSocket connection|net::ERR/i
  const people = []
  async function person(name, viewport = { width: 1440, height: 900 }, opts = {}) {
    const context = await (opts.browser ?? browser).newContext({
      locale: opts.locale ?? 'fr-FR',
      viewport,
      ...(opts.hasTouch ? { hasTouch: true } : {}),
      ...(opts.isMobile ? { isMobile: true } : {}),
      permissions: opts.permissions ?? ['microphone', 'clipboard-read', 'clipboard-write'],
    })
    await context.addInitScript((address) => { window.rooftopConfig = { front: address } }, front)
    await context.route('https://zenhook.dev/**', (route) => route.abort())
    await opts.context?.(context)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => { if (message.type() === 'error' && !noise.test(message.text())) errors.push(message.text()) })
    const query = opts.allowTour ? '' : '?e2e=1'
    await page.goto(`${accounts.url}/app/${query}`)
    await signIn(page, `${name.toLowerCase()}@example.com`, name)
    await until(() => page.evaluate(() => window.__rooftop.net.status === 'online' && !!window.__rooftop.home.me))
    // The web arrives on Messages (fbb41b81); the tests tell their story from Home, with Rooftop's server behind it.
    if (!opts.stay) {
      const phone = await page.isVisible('#mobtab-home')
      if (phone) await page.click('#mobtab-servers')
      await page.click('#spacerail [data-space-slug="hub"]', { timeout: 5000 })
      await page.click(phone ? '#mobtab-home' : '#spacerail .sr-home')
      await page.waitForSelector('#homeview', { state: 'visible', timeout: 5000 })
    }
    const one = { name, page, context, errors, id: await page.evaluate(() => window.__rooftop.home.me) }
    people.push(one)
    return one
  }
  /** Two people become friends: one asks, the other accepts. */
  async function befriend(a, b) {
    await a.page.evaluate((name) => window.__rooftop.home.add(name), b.name)
    await until(() => b.page.evaluate((id) => window.__rooftop.home.asks.has(id), a.id))
    await b.page.evaluate((id) => window.__rooftop.home.accept(id), a.id)
    await until(() => a.page.evaluate((id) => window.__rooftop.home.friends.has(id), b.id))
  }
  /** Into the voice of a room of the place one is in: the first one, or the one named. */
  async function talk(one, room) {
    await one.page.evaluate(async (name) => {
      const r = window.__rooftop
      const voiceRooms = () => r.net.channels.filter((c) => c.kind === 'voice')
      for (let i = 0; i < 100 && !voiceRooms().length; i++) await new Promise((done) => setTimeout(done, 100))
      const target = voiceRooms().find((c) => !name || c.name === name) ?? voiceRooms()[0]
      await r.voice.join(target.id)
    }, room)
    await until(() => one.page.evaluate(() => !!window.__rooftop.voice.channel))
  }
  /** Open a standalone text channel (defaulting to the first visible text channel such as #Lobby) and wait for #sayinput. */
  async function openChat(one, name) {
    const isNarrow = await one.page.evaluate(() => window.innerWidth < 760)
    if (isNarrow) {
      const sel = name ? `.rooms .room.text-only:has-text("${name}")` : '.rooms .room.text-only'
      const hasList = await one.page.isVisible(sel).catch(() => false)
      if (!hasList) {
        if (!(await one.page.isVisible('#mobtab-servers').catch(() => false))
          && await one.page.isVisible('#roomback').catch(() => false)) {
          await one.page.click('#roomback')
          await until(() => one.page.isVisible('#mobtab-servers'), 5000)
        }
        if (await one.page.isVisible('#mobtab-servers').catch(() => false)) {
          await one.page.click('#mobtab-servers')
          await until(() => one.page.isVisible(sel), 5000)
        }
      }
      await one.page.locator(sel).first().click()
      await one.page.waitForSelector('#sayinput', { state: 'visible', timeout: 6000 })
      return
    }
    if (!(await one.page.isVisible('#contactbook .cb-room.text-only .cb-room-go').catch(() => false))) {
      if (await one.page.isVisible('.sr-btn[data-space-slug="hub"]').catch(() => false)) {
        await one.page.click('.sr-btn[data-space-slug="hub"]')
      }
      await until(() => one.page.isVisible('#contactbook .cb-room.text-only .cb-room-go'), 5000)
    }
    const sel = name
      ? `#contactbook .cb-room.text-only .cb-room-go:has-text("${name}")`
      : '#contactbook .cb-room.text-only .cb-room-go'
    await one.page.locator(sel).first().click()
    await one.page.waitForSelector('#sayinput', { state: 'visible', timeout: 6000 })
  }
  /** The server stops as it does for an update, and starts again `down` ms later (2 s in production). */
  async function restartServer({ down = 2000, signal = 'SIGTERM' } = {}) {
    const gone = new Promise((resolve) => server.once('exit', resolve))
    server.kill(signal)
    await gone
    await wait(down)
    server = startServer()
    await answers()
  }
  async function close() {
    await browser.close().catch(() => undefined)
    server.kill()
    gate?.kill()
    web?.close()
    media?.stop()
    accounts.close()
    rmSync(work, { recursive: true, force: true })
  }
  return { gatePort, accounts, front, port, browser, person, befriend, talk, openChat, close, people, work, restartServer, mediaPort: media?.port, restartMedia: media?.restart }
}

/** What stands before the server in production: the two sockets go to the doorkeeper, the rest waits for the server when it is away. */
async function frontOf(port, inner, gatePort) {
  const web = httpServer(async (request, response) => {
    const body = []
    for await (const part of request) body.push(part)
    const end = Date.now() + 8000
    const go = () => {
      const up = httpRequest({ host: '127.0.0.1', port: inner, method: request.method, path: request.url, headers: request.headers }, (answer) => { response.writeHead(answer.statusCode, answer.headers); answer.pipe(response) })
      up.on('error', (error) => { if (error.code === 'ECONNREFUSED' && Date.now() < end) setTimeout(go, 100); else response.destroy() })
      up.end(Buffer.concat(body))
    }
    go()
  })
  web.on('upgrade', (request, socket, head) => {
    const mine = /^\/(ws|api\/home)(\?|$)/.test(request.url)
    const up = netConnect(mine ? gatePort : inner, '127.0.0.1', () => {
      up.write(`${request.method} ${request.url} HTTP/1.1\r\n${request.rawHeaders.reduce((all, one, i) => all + one + (i % 2 ? '\r\n' : ': '), '')}\r\n`)
      up.write(head)
      socket.pipe(up).pipe(socket)
    })
    for (const [one, other] of [[up, socket], [socket, up]]) { one.on('error', () => other.destroy()); one.on('close', () => other.destroy()) }
  })
  await new Promise((done) => web.listen(port, '127.0.0.1', done))
  return web
}

/** The media server beside the server, with production's settings and its own life. */
async function mediaApart(work, udp, tcp, ip, door = !!ip) {
  const [key, secret, port] = ['testkey', 'a secret long enough for the media server', await freePort()]
  const config = join(work, 'media.yaml')
  writeFileSync(config, `port: ${port}
bind_addresses: ['127.0.0.1']
rtc: { udp_port: ${udp}, tcp_port: ${tcp}, node_ip: ${ip ?? '127.0.0.1'}, use_external_ip: false${ip ? '' : ', enable_loopback_candidate: true'}, congestion_control: { enabled: true, allow_pause: false } }
audio: { active_red_encoding: true }
video: { dynacast_pause_delay: 3s }
keys: { ${key}: ${secret} }
logging: { level: error }
room: { empty_timeout: 30, departure_timeout: 10, enable_remote_unmute: true }
`)
  const bin = process.env.ROOFTOP_MEDIA_BIN ?? join(root, 'node_modules', '.cache', 'rooftop-media', `${process.platform}-${process.arch}`, 'livekit-server')
  const start = () => spawn(bin, ['--config', config], { stdio: 'ignore' })
  const answers = () => until(async () => (await fetch(`http://127.0.0.1:${port}/`)).ok)
  let child = start()
  // Its port taken by another run, it dies at once: said here, or the test waits for ever for it to stop.
  if (!await answers()) { child.kill('SIGKILL'); throw new Error(`the media server does not start: is port ${tcp} taken?`) }
  return {
    port,
    // The browsers reach it without passing through the server, as production's front door sends them.
    env: { ...(door ? {} : { ROOFTOP_MEDIA_CLIENT_URL: `ws://127.0.0.1:${port}` }), ROOFTOP_MEDIA_URL: `http://127.0.0.1:${port}`, ROOFTOP_MEDIA_KEY: key, ROOFTOP_MEDIA_SECRET: secret },
    /** It dies at once, its rooms with it, and starts again `down` ms later (1 s in production). */
    async restart({ down = 1000 } = {}) {
      // Already dead, it says so no more.
      if (child.exitCode === null && child.signalCode === null) {
        const gone = new Promise((resolve) => child.once('exit', resolve))
        child.kill('SIGKILL')
        await gone
      }
      await wait(down)
      // As in production, where it is started again until it stays up.
      for (let tries = 0; tries < 10; tries += 1) {
        child = start()
        if (await Promise.race([answers(), new Promise((resolve) => child.once('exit', () => resolve(false)))])) return
        child.kill('SIGKILL')
        await wait(1000)
      }
      throw new Error('the media server does not start again')
    },
    stop: () => child.kill('SIGKILL'),
  }
}
