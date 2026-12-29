// Verifies agent pairing UI stability in real Chromium against the built web app (`dist/web`):
// 1. Opening `/app/settings/agent?pair=RT-TEST` pins `.ag-pair-card` at the TOP of Account (scrollTop === 0, before Devices).
// 2. When delayed `/account/devices` loads 12 devices (expanding the page by >400px), the Approve button stays at the exact
//    same Y coordinate (<= 1px delta) and keeps the exact same DOM node (no full-page reload / click cancellation).
// 3. Transient HTTP 429 (`busy`) on Approve keeps the form interactive instead of falsely showing "expired or already used".
// 4. Approving succeeds and removes `.ag-pair-card`.
// 5. Plain `/app/settings/agent` (without `?pair=`) opens the Agents drawer and stays anchored when delayed devices load above it.
// Run: node tools/build-web.mjs web && node tests/agent-pairing-ui.mjs
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const appDir = join(root, 'dist', 'web')
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.woff2': 'font/woff2' }

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

let approveAttempts = 0
let devicesGate = null
let devicesCalls = 0
const holdDevices = () => {
  let release
  const promise = new Promise((r) => { release = r })
  devicesGate = promise
  return () => release()
}
const fakeDevices = Array.from({ length: 12 }, (_, i) => ({
  id: `dev-${i + 1}`,
  label: i === 0 ? 'Navigateur actuel' : `Appareil ${i + 1}`,
  kind: i % 3 === 0 ? 'web' : i % 3 === 1 ? 'android' : 'desktop',
  os: i % 3 === 1 ? 'Android' : 'Linux',
  browser: i % 3 === 0 ? 'Chrome' : '',
  version: '2996',
  location: 'Paris, FR',
  createdAt: Date.now() - (i + 1) * 3600_000,
  lastSeenAt: Date.now() - i * 60_000,
  current: i === 0,
}))

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const path = url.pathname
  const json = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  if (path === '/account' && req.method === 'GET') {
    return json(200, {
      signedIn: true,
      player: 'a-test-user',
      name: 'Capponuts',
      email: 'cappo@example.com',
      lang: 'fr',
      servers: [],
      sessionId: 'dev-1',
      fresh: true,
    })
  }
  if (path === '/account/devices' && req.method === 'GET') {
    devicesCalls += 1
    if (devicesGate) await devicesGate
    return json(200, { devices: fakeDevices })
  }
  if (path === '/account/agents/pair' && req.method === 'GET') {
    await wait(120)
    const code = url.searchParams.get('code')
    if (code === 'RT-TEST') {
      return json(200, { code: 'RT-TEST', label: 'Board CLI', scopes: ['read', 'draft', 'send', 'team'], status: 'pending', expiresAt: Date.now() + 600_000 })
    }
    return json(404, { error: 'not_found' })
  }
  if (path === '/account/agents/pair/approve' && req.method === 'POST') {
    approveAttempts += 1
    if (approveAttempts === 1) return json(429, { error: 'busy' })
    return json(200, { ok: true, id: 'agent-1', label: 'Board CLI', scopes: ['read', 'draft', 'send', 'team'] })
  }
  if (path === '/account/token' && req.method === 'POST') {
    return json(503, { error: 'down' })
  }
  // SPA routes under /app/*
  if (path === '/app' || path.startsWith('/app/')) {
    const rel = path === '/app' ? '/app/index.html' : path
    const direct = normalize(join(appDir, rel))
    if (direct.startsWith(appDir) && existsSync(direct) && !direct.endsWith('/')) {
      const ext = extname(direct)
      if (ext) {
        res.writeHead(200, { 'content-type': types[ext] ?? 'application/octet-stream' })
        return res.end(readFileSync(direct))
      }
    }
    const html = readFileSync(join(appDir, 'app', 'index.html'), 'utf8').replace('<head>', '<head><base href="/app/">')
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(html)
  }
  res.writeHead(404)
  res.end('not found')
})

await new Promise((r) => server.listen(0, '127.0.0.1', r))
const origin = `http://127.0.0.1:${server.address().port}`

const browser = await chromium.launch({ args: ['--disable-gpu', '--use-gl=disabled'] })
try {
  // ---- Scenario 1: /app/settings/agent?pair=RT-TEST
  const release1 = holdDevices()
  const ctx = await browser.newContext({ locale: 'fr-FR', viewport: { width: 1280, height: 820 } })
  await ctx.addInitScript(() => { window.rooftopConfig = { front: 'http://127.0.0.1:1' } })
  await ctx.route('https://zenhook.dev/**', (route) => route.abort())
  const page = await ctx.newPage()
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))

  await page.goto(`${origin}/app/settings/agent?pair=RT-TEST`)
  await page.waitForSelector('#settings:not([hidden]) .ag-pair-card .ag-submit', { timeout: 10_000 })
  await wait(300) // Let entrance transition settle while /account/devices is still held open.

  const before = await page.evaluate(() => {
    const secs = document.querySelector('#settings .secs')
    const card = document.querySelector('#settings .ag-pair-card')
    const dev = document.querySelector('#settings .dev-card')
    const btn = document.querySelector('#settings .ag-pair-card .ag-submit')
    window.__approveBtnRef = btn
    return {
      scrollTop: secs?.scrollTop ?? -1,
      secsTop: secs?.getBoundingClientRect().top ?? -1,
      cardTop: card?.getBoundingClientRect().top ?? -1,
      cardHeight: card?.getBoundingClientRect().height ?? -1,
      devTop: dev?.getBoundingClientRect().top ?? -1,
      btnTop: btn?.getBoundingClientRect().top ?? -1,
      devRows: document.querySelectorAll('#settings .dev-card .dev-row').length,
      scrollHeight: secs?.scrollHeight ?? 0,
      fonts: document.fonts?.status ?? 'none',
    }
  })

  check('pairing card opens at top with scrollTop === 0', before.scrollTop === 0, `scrollTop=${before.scrollTop}`)
  check('pairing card is rendered above devices card', before.cardTop > 0 && before.cardTop < before.devTop, `cardTop=${before.cardTop}, devTop=${before.devTop}`)

  // Release /account/devices now and verify all 12 devices render below without shifting or recreating the Approve button.
  release1()
  await page.waitForFunction(() => document.querySelectorAll('#settings .dev-card .dev-row').length >= 12, { timeout: 5000 })
  await wait(100)

  const after = await page.evaluate(() => {
    const secs = document.querySelector('#settings .secs')
    const card = document.querySelector('#settings .ag-pair-card')
    const btn = document.querySelector('#settings .ag-pair-card .ag-submit')
    return {
      scrollTop: secs?.scrollTop ?? -1,
      secsTop: secs?.getBoundingClientRect().top ?? -1,
      cardTop: card?.getBoundingClientRect().top ?? -1,
      cardHeight: card?.getBoundingClientRect().height ?? -1,
      btnTop: btn?.getBoundingClientRect().top ?? -1,
      sameNode: btn === window.__approveBtnRef,
      devRows: document.querySelectorAll('#settings .dev-card .dev-row').length,
      scrollHeight: secs?.scrollHeight ?? 0,
      fonts: document.fonts?.status ?? 'none',
    }
  })

  check('delayed devices expanded page height below pairing card', after.devRows === 12 && after.scrollHeight > before.scrollHeight + 300, `rows=${after.devRows}, height ${before.scrollHeight}->${after.scrollHeight}`)
  check('scrollTop stayed 0 after devices loaded', after.scrollTop === 0, `scrollTop=${after.scrollTop}`)
  check('Approve button Y position moved by <= 1px', Math.abs(after.btnTop - before.btnTop) <= 1, `before=${before.btnTop}(cardTop=${before.cardTop},h=${before.cardHeight},secsTop=${before.secsTop},fonts=${before.fonts}), after=${after.btnTop}(cardTop=${after.cardTop},h=${after.cardHeight},secsTop=${after.secsTop},fonts=${after.fonts})`)
  check('Approve button DOM node was NOT destroyed/recreated', after.sameNode === true)

  // First click hits 429 { error: 'busy' } -> must NOT show "expiré ou déjà utilisé" and must keep Approve button clickable.
  await page.click('#settings .ag-pair-card .ag-submit')
  await wait(150)
  const after429 = await page.evaluate(() => ({
    errText: document.querySelector('#settings .ag-pair-card .ag-err')?.textContent ?? '',
    hasSubmit: Boolean(document.querySelector('#settings .ag-pair-card .ag-submit')),
  }))
  check('HTTP 429 on Approve does not falsely claim code expired', !after429.errText.includes('expir') && after429.hasSubmit, JSON.stringify(after429))

  // Second click succeeds and removes the pairing card cleanly.
  await page.click('#settings .ag-pair-card .ag-submit')
  await page.waitForFunction(() => !document.querySelector('#settings .ag-pair-card'), { timeout: 5000 })
  check('Approve succeeds and clears pairing card', true)
  check('no uncaught page errors in pairing flow', pageErrors.length === 0, pageErrors.join('; '))
  await ctx.close()

  // ---- Scenario 2: /app/settings/agent (without ?pair=) stays anchored when delayed devices load above drawer
  const release2 = holdDevices()
  const ctx2 = await browser.newContext({ locale: 'fr-FR', viewport: { width: 1280, height: 820 } })
  await ctx2.addInitScript(() => { window.rooftopConfig = { front: 'http://127.0.0.1:1' } })
  await ctx2.route('https://zenhook.dev/**', (route) => route.abort())
  const page2 = await ctx2.newPage()
  await page2.goto(`${origin}/app/settings/agent`)
  await page2.waitForSelector('#settings:not([hidden]) details[data-subsec="agent"][open]', { timeout: 10_000 })
  await wait(300)
  const drawerBefore = await page2.evaluate(() => {
    const secs = document.querySelector('#settings .secs')
    const drawer = document.querySelector('#settings details[data-subsec="agent"]')
    return {
      top: drawer.getBoundingClientRect().top - secs.getBoundingClientRect().top,
      scrollTop: secs.scrollTop,
    }
  })
  release2()
  await page2.waitForFunction(() => document.querySelectorAll('#settings .dev-card .dev-row').length >= 12, { timeout: 5000 })
  await wait(100)
  const drawerAfter = await page2.evaluate(() => {
    const secs = document.querySelector('#settings .secs')
    const drawer = document.querySelector('#settings details[data-subsec="agent"]')
    return {
      top: drawer.getBoundingClientRect().top - secs.getBoundingClientRect().top,
      scrollTop: secs.scrollTop,
    }
  })
  check('plain /app/settings/agent drawer stays anchored after delayed devices expand above it', Math.abs(drawerAfter.top - drawerBefore.top) <= 4 && drawerAfter.scrollTop > drawerBefore.scrollTop, `top ${drawerBefore.top}->${drawerAfter.top}, scrollTop ${drawerBefore.scrollTop}->${drawerAfter.scrollTop}`)
  await ctx2.close()
} finally {
  await browser.close()
  server.close()
}

if (failures.length) {
  console.error(`\nFAILED (${failures.length}): ${failures.join(', ')}`)
  process.exit(1)
}
console.log('\nALL AGENT PAIRING UI CHECKS PASSED')
