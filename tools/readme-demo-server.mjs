#!/usr/bin/env node
/**
 * Reproducible throwaway Rooftop demo server for SOTA README screenshots.
 *
 * Boots two standalone servers locally (`Night Squad` with real LiveKit voice/video + `Home Lab`),
 * creates four realistic demo accounts (`Alex`, `Maya`, `Sam`, `Kai`), seeds English channels,
 * messages, and reactions, puts Maya/Sam/Kai in the `Raid night` voice room with a live 16:9
 * stream from Maya, writes an isolated desktop `state.json`, and prints a JSON summary line
 * starting with `READY ` so any OS capture runner (Windows, macOS, Ubuntu, iOS, Android) can
 * connect cleanly to `127.0.0.1` without touching real accounts or rooftop.gg.
 *
 * Usage:
 *   node tools/readme-demo-server.mjs [--port1=14301] [--port2=14302] [--media-tcp=17881]
 *                                     [--media-udp=17882] [--media-ip=127.0.0.1]
 *                                     [--state-out=/tmp/rooftop-demo-state.json]
 *                                     [--stream-image=path/to/image]
 */
import { chromium } from 'playwright'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

function argVal(name, fallback) {
  const prefix = `--${name}=`
  const found = process.argv.slice(2).find((a) => a.startsWith(prefix))
  return found ? found.slice(prefix.length) : fallback
}

const PORT1 = Number(argVal('port1', '14301'))
const PORT2 = Number(argVal('port2', '14302'))
const MEDIA_TCP = Number(argVal('media-tcp', '17881'))
const MEDIA_UDP = Number(argVal('media-udp', '17882'))
const MEDIA_IP = argVal('media-ip', '127.0.0.1')
const STATE_OUT = argVal('state-out', join(tmpdir(), 'rooftop-readme-demo-state.json'))
const STREAM_IMG = argVal('stream-image', join(ROOT, 'clients/android/app/src/main/assets/rooftop/ambiances/nuit.webp'))

const workDir = mkdtempSync(join(tmpdir(), 'rooftop-readme-demo-'))
const procs = []
let browser = null

function cleanup() {
  for (const p of procs) {
    try { p.kill('SIGTERM') } catch { /* ignore */ }
  }
  browser?.close().catch(() => {})
  rmSync(workDir, { recursive: true, force: true })
}
process.on('SIGINT', () => { cleanup(); process.exit(0) })
process.on('SIGTERM', () => { cleanup(); process.exit(0) })

function imageDataUrl(filePath) {
  const ext = extname(filePath).toLowerCase()
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
  return `data:${mime};base64,${readFileSync(filePath).toString('base64')}`
}

async function startServer(port, label, withMedia) {
  const dataDir = join(workDir, `data-${port}`)
  mkdirSync(dataDir, { recursive: true })
  let logs = ''
  const env = {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(port),
    ROOFTOP_DATA: dataDir,
    ROOFTOP_URL: `http://127.0.0.1:${port}`,
    ROOFTOP_LANG: 'en',
    ROOFTOP_AUTH_METHODS: 'password',
    ROOFTOP_METRICS_MODE: 'off',
    ...(withMedia
      ? { ROOFTOP_MEDIA_TCP: String(MEDIA_TCP), ROOFTOP_MEDIA_UDP: String(MEDIA_UDP), ROOFTOP_MEDIA_IP: MEDIA_IP }
      : { ROOFTOP_MEDIA: 'off' }),
  }
  const proc = spawn('bun', ['server/main.ts'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
  procs.push(proc)
  proc.stdout.on('data', (d) => { logs += d.toString() })
  proc.stderr.on('data', (d) => { logs += d.toString() })
  let adminKey = ''
  for (let i = 0; i < 80; i++) {
    const m = logs.match(/#(?:owner|admin)=([A-Za-z0-9_-]+)/)
    if (m) adminKey = m[1]
    const ok = await fetch(`http://127.0.0.1:${port}/api/info`).then((r) => r.ok, () => false)
    if (ok && adminKey) break
    await wait(250)
  }
  if (!adminKey) throw new Error(`Server ${label} on :${port} did not print #owner key.\n${logs}`)
  return { proc, adminKey }
}

async function createUser(port, email, name) {
  const base = `http://127.0.0.1:${port}`
  const headers = { 'content-type': 'application/json', origin: base }
  const su = await fetch(`${base}/account/auth/password/sign-up`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ email, password: 'DemoPassword#2026' }),
  })
  if (!su.ok) throw new Error(`sign-up ${email} failed: ${su.status} ${await su.text()}`)
  const cookie = /rooftop\.session_token=([^;]+)/.exec(su.headers.get('set-cookie') ?? '')?.[1]
  if (!cookie) throw new Error(`no session cookie for ${email}`)
  const authHeaders = { ...headers, cookie: `rooftop.session_token=${cookie}` }
  const rn = await fetch(`${base}/account`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ name }),
  })
  if (!rn.ok) throw new Error(`set name ${name} failed: ${rn.status} ${await rn.text()}`)
  return { email, name, cookie, cookieHeader: `rooftop.session_token=${cookie}` }
}

async function main() {
  if (!existsSync(STREAM_IMG)) throw new Error(`Missing stream image: ${STREAM_IMG}`)
  if (!existsSync(join(ROOT, 'dist/server-web/index.html'))) {
    execFileSync('node', ['tools/build-web.mjs', 'server'], { cwd: ROOT, stdio: 'inherit' })
  }
  const streamDataUrl = imageDataUrl(STREAM_IMG)

  const srv1 = await startServer(PORT1, 'Night Squad', true)
  const srv2 = await startServer(PORT2, 'Home Lab', false)

  const alex1 = await createUser(PORT1, 'alex@demo.local', 'Alex')
  const maya = await createUser(PORT1, 'maya@demo.local', 'Maya')
  const sam = await createUser(PORT1, 'sam@demo.local', 'Sam')
  const kai = await createUser(PORT1, 'kai@demo.local', 'Kai')
  const alex2 = await createUser(PORT2, 'alex@demo.local', 'Alex')

  browser = await chromium.launch({
    args: [
      '--disable-gpu',
      '--use-gl=disabled',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  })

  async function openWebPeer(port, user, { adminKey = '', avatar = 'preset:1', injectStreamCanvas = false } = {}) {
    const context = await browser.newContext({
      locale: 'en-US',
      viewport: { width: 1280, height: 800 },
      permissions: ['microphone'],
    })
    await context.addCookies([{
      name: 'rooftop.session_token',
      value: user.cookie,
      url: `http://127.0.0.1:${port}`,
      httpOnly: true,
    }])
    if (injectStreamCanvas) {
      await context.addInitScript((imgSrc) => {
        navigator.mediaDevices.getDisplayMedia = async () => {
          const canvas = document.createElement('canvas')
          canvas.width = 1920
          canvas.height = 1080
          const ctx = canvas.getContext('2d')
          const img = new Image()
          await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = imgSrc })
          let tick = 0
          const draw = () => {
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
            ctx.fillStyle = `rgba(255,255,255,${0.01 + (tick % 2) * 0.01})`
            ctx.fillRect(0, 0, 2, 2)
            tick++
          }
          draw()
          const timer = setInterval(draw, 33)
          const stream = canvas.captureStream(30)
          const track = stream.getVideoTracks()[0]
          const stop = track.stop.bind(track)
          track.stop = () => { clearInterval(timer); stop() }
          return stream
        }
      }, streamDataUrl)
    }
    const page = await context.newPage()
    const url = `http://127.0.0.1:${port}/?e2e=1${adminKey ? `#owner=${adminKey}` : ''}`
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => Boolean(window.__rooftop?.net?.me && window.__rooftop?.net?.channels?.length), { timeout: 25_000 })
    await page.evaluate((av) => { window.__rooftop.net.send({ t: 'profile', avatar: av }) }, avatar)
    await wait(300)
    return { context, page }
  }

  // Configure Home Lab
  const admin2 = await openWebPeer(PORT2, alex2, { adminKey: srv2.adminKey, avatar: 'preset:1' })
  await admin2.page.evaluate(() => { window.__rooftop.net.send({ t: 'server', name: 'Home Lab' }) })
  await wait(350)
  await admin2.context.close()

  // Configure Night Squad
  const admin1 = await openWebPeer(PORT1, alex1, { adminKey: srv1.adminKey, avatar: 'preset:1' })
  const roomIds = await admin1.page.evaluate(async () => {
    const net = window.__rooftop.net
    const waitMs = (ms) => new Promise((r) => setTimeout(r, ms))
    net.send({ t: 'server', name: 'Night Squad' })
    const textCh = net.channels.find((c) => c.kind === 'text')
    const voiceCh = net.channels.find((c) => c.kind === 'voice')
    if (textCh) net.send({ t: 'channel', op: 'rename', id: textCh.id, name: 'general' })
    if (voiceCh) net.send({ t: 'channel', op: 'rename', id: voiceCh.id, name: 'Raid night' })
    net.send({ t: 'channel', op: 'create', name: 'clips', kind: 'text', categoryId: textCh?.categoryId ?? null })
    net.send({ t: 'channel', op: 'create', name: 'self-host', kind: 'text', categoryId: textCh?.categoryId ?? null })
    net.send({ t: 'channel', op: 'create', name: 'Chill', kind: 'voice', categoryId: voiceCh?.categoryId ?? null })
    await waitMs(800)
    const generalId = net.channels.find((c) => c.kind === 'text' && c.name === 'general')?.id || textCh?.id
    const raidId = net.channels.find((c) => c.kind === 'voice' && c.name === 'Raid night')?.id || voiceCh?.id
    if (generalId) net.send({ t: 'say', channel: generalId, text: 'Self-hosted server is live on Docker Compose with local accounts and post-quantum E2EE voice.' })
    await waitMs(350)
    return { generalId, raidId }
  })

  // Bring Maya, Sam, Kai into Raid night voice
  const pMaya = await openWebPeer(PORT1, maya, { avatar: 'preset:4', injectStreamCanvas: true })
  const pSam = await openWebPeer(PORT1, sam, { avatar: 'preset:11' })
  const pKai = await openWebPeer(PORT1, kai, { avatar: 'preset:3' })

  for (const peer of [pMaya, pSam, pKai]) {
    await peer.page.evaluate(async (raidId) => {
      const r = window.__rooftop
      r.voice.setSettings({ noise: 'browser', autoSensitivity: false, gate: -100 })
      await r.voice.join(raidId)
    }, roomIds.raidId)
    await wait(900)
  }
  await pSam.page.evaluate(() => window.__rooftop.voice.mute(true))
  await wait(250)

  // Seed active English conversation + reactions
  await pSam.page.evaluate(({ generalId }) => {
    window.__rooftop.net.send({ t: 'say', channel: generalId, text: 'Native desktop client connects right away and local DeepFilterNet3 kills keyboard clicks.' })
  }, roomIds)
  await wait(300)
  await pMaya.page.evaluate(({ generalId }) => {
    window.__rooftop.net.send({ t: 'say', channel: generalId, text: 'Hopping in Raid night, spinning up the 1440p 60 fps stream in a sec.' })
  }, roomIds)
  await wait(300)
  await admin1.page.evaluate(({ generalId }) => {
    window.__rooftop.net.send({ t: 'say', channel: generalId, text: 'Joining now, zero cloud dependencies and 1 ms ping.' })
  }, roomIds)
  await wait(500)

  // Add realistic emoji reactions on recent messages
  const msgIds = await admin1.page.evaluate(() => [...document.querySelectorAll('[data-message]')].map((el) => Number(el.dataset.message)).filter(Boolean))
  if (msgIds.length >= 2) {
    const firstMsg = msgIds[0]
    const lastMsg = msgIds[msgIds.length - 1]
    for (const [peer, msg, emoji] of [[pMaya, firstMsg, '🔥'], [pSam, firstMsg, '🔥'], [pKai, firstMsg, '🚀'], [pMaya, lastMsg, '⚡'], [pKai, lastMsg, '⚡']]) {
      await peer.page.evaluate(([message, e]) => window.__rooftop.net.send({ t: 'react', message, emoji: e }), [msg, emoji])
    }
  }
  await wait(400)

  // Start Maya's live 16:9 screen share
  await pMaya.page.evaluate(async () => {
    await window.__rooftop.voice.share()
  })
  await wait(2500)

  // Close Alex's web context so desktop/mobile client connects cleanly as Alex
  await admin1.context.close()

  const stateJson = {
    lang: 'en',
    theme: 'obsidian',
    custom_servers: [
      {
        url: `http://127.0.0.1:${PORT1}`,
        name: 'Night Squad',
        account_cookie: alex1.cookieHeader,
        account_name: 'Alex',
        added_at_ms: Date.now() - 60000,
      },
      {
        url: `http://127.0.0.1:${PORT2}`,
        name: 'Home Lab',
        account_cookie: alex2.cookieHeader,
        account_name: 'Alex',
        added_at_ms: Date.now() - 30000,
      },
    ],
  }
  mkdirSync(dirname(STATE_OUT), { recursive: true })
  writeFileSync(STATE_OUT, JSON.stringify(stateJson, null, 2))

  console.log(`READY ${JSON.stringify({
    port1: PORT1,
    port2: PORT2,
    mediaTcp: MEDIA_TCP,
    mediaUdp: MEDIA_UDP,
    generalId: roomIds.generalId,
    raidId: roomIds.raidId,
    statePath: STATE_OUT,
    alexCookie: alex1.cookieHeader,
  })}`)

  // Keep server and live peers alive until killed
  await new Promise(() => {})
}

main().catch((err) => {
  console.error(err)
  cleanup()
  process.exit(1)
})
