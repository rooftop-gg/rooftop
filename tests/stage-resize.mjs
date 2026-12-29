// E2E verification for individual video tile resizing in group calls:
// real Chromium browsers + real Rooftop/LiveKit server with 1 shared screen + 2 enlarged cameras,
// vertical & horizontal splitter drag, double-click reset, keyboard resize, Make Big compatibility,
// narrow viewport stacking, and PNG screenshot capture for visual inspection.
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { createServer as netServer } from 'node:net'
import { mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { signIn, startAccounts } from './account-service.mjs'

const root = new URL('..', import.meta.url).pathname
const scratch = process.env.ROOFTOP_TMP ?? join(root, 'dist', 'tmp')
mkdirSync(scratch, { recursive: true })

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (fn, ms = 20_000) => {
  const end = Date.now() + ms
  for (;;) {
    const value = await fn().catch(() => undefined)
    if (value) return value
    if (Date.now() > end) return value
    await wait(150)
  }
}
const freePort = () => new Promise((resolve) => {
  const s = netServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
})

const accounts = await startAccounts({ app: join(root, 'dist', 'web') })
const work = mkdtempSync(join(scratch, 'rooftop-stage-resize-'))
const port = await freePort()
const mediaUdp = await freePort()
const mediaTcp = await freePort()
const home = join(work, 'server-home')
mkdirSync(home)
const server = spawn(process.env.ROOFTOP_SERVER ?? join(root, 'dist', 'rooftop-server'), [], {
  env: {
    PATH: process.env.PATH,
    HOME: home,
    HOST: '127.0.0.1',
    PORT: String(port),
    ROOFTOP_DATA: join(work, 'server'),
    ROOFTOP_ACCOUNT_KEY: accounts.key,
    ROOFTOP_PASSWORD: '',
    ROOFTOP_PLACES: 'localhost',
    ROOFTOP_MAIN: 'hub',
    ROOFTOP_APP_ORIGIN: accounts.url,
    ROOFTOP_MEDIA_UDP: String(mediaUdp),
    ROOFTOP_MEDIA_TCP: String(mediaTcp),
    ROOFTOP_MEDIA_IP: '127.0.0.1',
  },
  stdio: ['ignore', openSync(join(work, 'server.log'), 'w'), openSync(join(work, 'server.log'), 'a')],
})
const front = `http://new.localhost:${port}`
check('throwaway server answers', !!(await until(async () => (await (await fetch(`http://127.0.0.1:${port}/api/info`)).json()).app === 'rooftop')))

const browser = await chromium.launch({
  args: [
    '--disable-gpu',
    '--use-gl=disabled',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
})
const noise = /livekit|could not createOffer|Failed to load resource|WebSocket connection|net::ERR/i

async function visitor(locale) {
  const context = await browser.newContext({ locale, viewport: { width: 1440, height: 900 }, permissions: ['microphone', 'camera'] })
  await context.addInitScript((address) => { window.rooftopConfig = { front: address } }, front)
  await context.addInitScript(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 1280, height: 720 })
      const paint = canvas.getContext('2d')
      let frame = 0
      setInterval(() => {
        frame += 1
        paint.fillStyle = '#1d2744'
        paint.fillRect(0, 0, 1280, 720)
        paint.fillStyle = '#38bdf8'
        paint.fillRect((frame * 8) % 1160, 260, 120, 120)
        paint.fillStyle = '#ffffff'
        paint.font = 'bold 48px sans-serif'
        paint.fillText('SHARED SCREEN', 420, 160)
      }, 33)
      return canvas.captureStream(30)
    }
  })
  await context.route('https://zenhook.dev/**', (route) => route.abort())
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error' && !noise.test(message.text())) errors.push(message.text()) })
  await page.goto(`${accounts.url}/app/?e2e=1`)
  return { context, page, errors }
}

const tileRects = (page) => page.evaluate(() => {
  const box = document.querySelector('#screenview')
  const br = box?.getBoundingClientRect()
  return {
    resizable: !!box?.classList.contains('stage-resizable'),
    hasBig: !!box?.classList.contains('has-big'),
    box: br ? { x: br.x, y: br.y, w: br.width, h: br.height } : null,
    tiles: [...document.querySelectorAll('#screenview .tile')].map((el) => {
      const r = el.getBoundingClientRect()
      return { kind: el.dataset.kind, id: el.dataset.id, x: r.x, y: r.y, w: r.width, h: r.height }
    }),
    vSplits: [...document.querySelectorAll('#screenview .stage-split-v')].map((el) => {
      const r = el.getBoundingClientRect()
      return { label: el.getAttribute('aria-label'), x: r.x, y: r.y, w: r.width, h: r.height }
    }),
    hSplits: [...document.querySelectorAll('#screenview .stage-split-h')].map((el) => {
      const r = el.getBoundingClientRect()
      return { label: el.getAttribute('aria-label'), x: r.x, y: r.y, w: r.width, h: r.height }
    }),
  }
})

async function dragBy(page, rect, dx, dy) {
  const cx = rect.x + rect.w / 2
  const cy = rect.y + rect.h / 2
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(cx + (dx * i) / 8, cy + (dy * i) / 8)
    await wait(20)
  }
  await page.mouse.up()
  await wait(80)
}

try {
  const lea = await visitor('fr-FR')
  const alex = await visitor('fr-FR')
  await signIn(lea.page, 'lea-resize@example.com', 'Lea')
  await signIn(alex.page, 'alex-resize@example.com', 'Alex')
  check('both signed in', !!(await until(async () => (await lea.page.textContent('#me'))?.includes('Lea') && (await alex.page.textContent('#me'))?.includes('Alex'))))

  const room = await until(() => lea.page.evaluate(() => window.__rooftop.net.channels?.find((one) => one.kind === 'voice' && !/afk/i.test(one.name))?.id))
  await lea.page.evaluate((id) => window.__rooftop.voice.join(id), room)
  check('Lea joined voice room', !!(await until(() => lea.page.evaluate(() => !!window.__rooftop.voice.channel))))
  await until(() => alex.page.evaluate((id) => window.__rooftop.net.channels?.some?.((one) => one.id === id) ?? true, room))
  await alex.page.evaluate((id) => window.__rooftop.voice.join(id), room)
  check('Alex joined voice room', !!(await until(() => alex.page.evaluate(() => !!window.__rooftop.voice.channel))))

  // Lea shares screen + both Lea and Alex enable cameras.
  await lea.page.locator('[data-feature="dock.screen_share"]:visible').first().click()
  check('Lea sharing screen', !!(await until(() => lea.page.evaluate(() => window.__rooftop.voice.sharing))))
  await lea.page.evaluate(() => window.__rooftop.voice.setCamera(true))
  await alex.page.evaluate(() => window.__rooftop.voice.setCamera(true))
  const leaId = await lea.page.evaluate(() => window.__rooftop.net.me)
  const alexId = await alex.page.evaluate(() => window.__rooftop.net.me)

  // Alex watches Lea's screen and enlarges both cameras into the stage grid (3 tiles total).
  await alex.page.evaluate((id) => document.querySelector(`[data-watch="${id}"]`)?.click(), leaId)
  const threeReady = await until(async () => {
    const count = await alex.page.evaluate(() => {
      const pins = [...document.querySelectorAll('.stage-seat.has-cam .cam-pin-btn:not(.on)')]
      for (const btn of pins) btn.click()
      return document.querySelectorAll('#screenview .tile').length
    })
    return count === 3
  })
  check('Alex sees 3 tiles (shared screen + 2 cameras)', !!threeReady, JSON.stringify(await tileRects(alex.page)))
  await wait(300)

  const before = await tileRects(alex.page)
  check('stage is resizable with 1 vertical + 1 horizontal splitter', before.resizable && before.vSplits.length === 1 && before.hSplits.length === 1, JSON.stringify(before))
  check('row 0 tiles start balanced in width', Math.abs(before.tiles[0].w - before.tiles[1].w) < 4, JSON.stringify(before.tiles))
  check('row 0 and row 1 start balanced in height', Math.abs(before.tiles[0].h - before.tiles[2].h) < 4, JSON.stringify(before.tiles))
  check('French aria labels on splitters', before.vSplits[0].label?.includes('Redimensionner') && before.hSplits[0].label?.includes('Redimensionner'), JSON.stringify([before.vSplits[0].label, before.hSplits[0].label]))

  // Mark live video DOM node to prove dragging never remounts or tears down video elements.
  await alex.page.evaluate(() => {
    const v = document.querySelector('#screenview .tile[data-kind="screen"] video')
    if (v) v.dataset.sameVideo = 'kept'
  })

  const shotDir = process.env.ROOFTOP_SHOTS
  if (shotDir) {
    mkdirSync(shotDir, { recursive: true })
    await alex.page.screenshot({ path: join(shotDir, 'stage-resize-before.png') })
  }

  // 1. Drag vertical splitter +180px right to make the shared screen noticeably larger than camera 1.
  await dragBy(alex.page, before.vSplits[0], 180, 0)
  const afterCol = await tileRects(alex.page)
  check('shared screen grew substantially wider than adjacent camera', afterCol.tiles[0].w > afterCol.tiles[1].w + 220 && !afterCol.hasBig, JSON.stringify(afterCol.tiles))
  check('no overlap between resized row 0 tiles', afterCol.tiles[0].x + afterCol.tiles[0].w <= afterCol.tiles[1].x + 1, JSON.stringify(afterCol.tiles))
  const videoKept = await alex.page.evaluate(() => document.querySelector('#screenview .tile[data-kind="screen"] video')?.dataset.sameVideo === 'kept')
  check('live video element stayed mounted during drag', videoKept)

  // 2. Drag horizontal splitter +80px down to make Row 0 taller than Row 1.
  await dragBy(alex.page, afterCol.hSplits[0], 0, 80)
  const afterRow = await tileRects(alex.page)
  check('row 0 grew taller than row 1', afterRow.tiles[0].h > afterRow.tiles[2].h + 100, JSON.stringify(afterRow.tiles))
  if (shotDir) await alex.page.screenshot({ path: join(shotDir, 'stage-resize-after.png') })

  // 3. Make Big hides splitters cleanly and returning restores custom sizes.
  await alex.page.locator(`[data-big="${leaId}"]`).click()
  const bigState = await until(async () => { const r = await tileRects(alex.page); return r.hasBig ? r : undefined })
  check('Make Big works cleanly with custom weights', !!bigState?.hasBig && !bigState.resizable)
  await alex.page.locator(`[data-big="${leaId}"]`).click()
  const restored = await until(async () => { const r = await tileRects(alex.page); return !r.hasBig && r.resizable ? r : undefined })
  check('exiting Make Big restores custom resized tile widths', !!restored && restored.tiles[0].w > restored.tiles[1].w + 200, JSON.stringify(restored?.tiles))

  // 4. Double-click vertical splitter resets all tiles back to equal proportions.
  const vNow = restored.vSplits[0]
  await alex.page.mouse.dblclick(vNow.x + vNow.w / 2, vNow.y + vNow.h / 2)
  await wait(100)
  const reset = await tileRects(alex.page)
  check('double-click resets column and row proportions', Math.abs(reset.tiles[0].w - reset.tiles[1].w) < 4 && Math.abs(reset.tiles[0].h - reset.tiles[2].h) < 4, JSON.stringify(reset.tiles))

  // 5. Keyboard resize (ArrowRight x2 -> wider, Home -> reset).
  await alex.page.locator('#screenview .stage-split-v').first().focus()
  await alex.page.keyboard.press('ArrowRight')
  await alex.page.keyboard.press('ArrowRight')
  await wait(60)
  const kbWide = await tileRects(alex.page)
  check('ArrowRight keyboard resize widens first tile', kbWide.tiles[0].w > kbWide.tiles[1].w + 100, JSON.stringify(kbWide.tiles))
  await alex.page.keyboard.press('Home')
  await wait(60)
  const kbReset = await tileRects(alex.page)
  check('Home key resets tile proportions', Math.abs(kbReset.tiles[0].w - kbReset.tiles[1].w) < 4, JSON.stringify(kbReset.tiles))

  // 6. Narrow viewport stacks into 1 column with 2 horizontal splitters.
  await alex.page.setViewportSize({ width: 540, height: 860 })
  const narrow = await until(async () => {
    const r = await tileRects(alex.page)
    return r.vSplits.length === 0 && r.hSplits.length === 2 ? r : undefined
  })
  check('narrow viewport stacks into 1 column with horizontal splitters', !!narrow, JSON.stringify(await tileRects(alex.page)))
  if (narrow) {
    await dragBy(alex.page, narrow.hSplits[0], 0, 70)
    const narrowAfter = await tileRects(alex.page)
    check('narrow stacked tiles resize vertically', narrowAfter.tiles[0].h > narrowAfter.tiles[1].h + 60, JSON.stringify(narrowAfter.tiles))
    if (shotDir) await alex.page.screenshot({ path: join(shotDir, 'stage-resize-narrow.png') })
  }

  // 7. Confirm Alex's own ID wasn't lost & zero runtime page errors.
  check('valid participant ids and zero page errors', !!leaId && !!alexId && !lea.errors.length && !alex.errors.length, [...lea.errors, ...alex.errors].join(' | '))
} catch (error) {
  check('ran to the end', false, error.stack)
} finally {
  await browser.close()
  server.kill()
  if (failures.length) {
    console.log(readFileSync(join(work, 'server.log'), 'utf8').split('\n').filter((line) => !/could not validate external IP/.test(line)).slice(-25).join('\n'))
  }
  accounts.close()
  rmSync(work, { recursive: true, force: true })
}
console.log(failures.length ? `\n${failures.length} FAILED` : '\nall ok')
process.exit(failures.length ? 1 : 0)
