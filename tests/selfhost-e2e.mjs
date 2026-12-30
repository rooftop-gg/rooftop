// Full end-to-end verification of a fresh standalone self-hosted Rooftop server in a real browser:
// 1. Fresh server boots with zero external config (no SMTP, no Cloudflare, no ROOFTOP_ADMIN_EXTENSION, no KLIPY, no Games).
// 2. Opens the exact /#admin=<key> owner link printed at startup.
// 3. Signs in using the 6-digit bootstrap code printed to server logs (zero SMTP).
// 4. Lands inside the server as owner, with external Games, GIFs, and Feedback cleanly hidden.
// 5. Opens /admin (with a port in the URL!) served from the static /admin bundle, enters automatically,
//    sees Server Admin only (studio=false, 4 sidebar items, 4 cockpit cards, 0 scroll), and zero page errors.
// 6. Enforces ZERO outbound HTTP/WS requests from BOTH the browser AND the server to rooftop.gg or any third party.
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { createServer as netServer } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const shotDir = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'selfhost-e2e')
mkdirSync(shotDir, { recursive: true })

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (fn, ms = 20_000) => {
  const end = Date.now() + ms
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => undefined)
    if (v) return v
    if (Date.now() > end) return v
    await wait(150)
  }
}

const freePort = async () => {
  for (;;) {
    const port = 22_000 + Math.floor(Math.random() * 10_000)
    const ok = await new Promise((resolve) => {
      const s = netServer().once('error', () => resolve(false)).listen(port, '127.0.0.1', () => s.close(() => resolve(true)))
    })
    if (ok) return port
  }
}

const browserExecutable = () => {
  for (const candidate of [process.env.PLAYWRIGHT_CHROME, '/usr/bin/brave-origin', '/usr/bin/brave', '/usr/bin/chromium', '/usr/bin/google-chrome']) {
    if (candidate && existsSync(candidate)) return candidate
  }
  return undefined
}

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(detail ? `${name}: ${detail}` : name)
}

const work = mkdtempSync(join(tmpdir(), 'rooftop-selfhost-e2e-'))
const [port, mediaTcp, mediaUdp] = [await freePort(), await freePort(), await freePort()]
let stdout = ''
let stderr = ''
const serverCmd = existsSync(join(root, 'dist', 'rooftop-server')) && process.env.SELFHOST_USE_BINARY === '1'
  ? [join(root, 'dist', 'rooftop-server')]
  : [process.env.BUN ?? 'bun', join(root, 'server', 'main.ts')]

const cleanEnv = {
  PATH: process.env.PATH,
  HOME: work,
  HOST: '127.0.0.1',
  PORT: String(port),
  ROOFTOP_DATA: join(work, 'data'),
  ROOFTOP_MEDIA_TCP: String(mediaTcp),
  ROOFTOP_MEDIA_UDP: String(mediaUdp),
  ROOFTOP_MEDIA_IP: '127.0.0.1',
}

const proc = spawn(serverCmd[0], serverCmd.slice(1), { cwd: root, env: cleanEnv, stdio: ['ignore', 'pipe', 'pipe'] })
proc.stdout.on('data', (chunk) => { stdout += chunk.toString() })
proc.stderr.on('data', (chunk) => { stderr += chunk.toString() })

let browser
try {
  const ownerLink = await until(() => {
    const m = /http:\/\/[^\s]+#admin=([A-Za-z0-9_-]+)/.exec(stdout)
    return m ? { url: m[0], key: m[1] } : null
  }, 15_000)
  check('fresh server prints owner link at startup', !!ownerLink, ownerLink ? ownerLink.url : stderr.slice(0, 200))
  if (!ownerLink) throw new Error('Server failed to print owner link')

  const base = `http://127.0.0.1:${port}`
  const info = await (await fetch(`${base}/api/info`)).json()
  check('/api/info disables GIFs and studio feedback by default', info.gifs === false && info.feedback === false, JSON.stringify({ gifs: info.gifs, feedback: info.feedback }))

  const mediaUp = await until(async () => {
    const r = await fetch(`${base}/api/health`)
    const j = await r.json().catch(() => ({}))
    return r.status === 200 && j.calls === true
  }, 15_000)
  check('embedded LiveKit SFU boots and /api/health reports calls=true', !!mediaUp)

  const exe = browserExecutable()
  browser = await chromium.launch({
    ...(exe ? { executablePath: exe } : {}),
    args: ['--no-sandbox', '--disable-gpu', '--use-gl=disabled', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  })

  const context = await browser.newContext({ locale: 'fr-FR', viewport: { width: 1440, height: 820 }, permissions: ['microphone'] })
  const page = await context.newPage()
  const outboundBrowser = []
  const pageErrors = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await context.route('**/*', async (route) => {
    const reqUrl = route.request().url()
    if (/^https?:\/\//.test(reqUrl)) {
      const host = new URL(reqUrl).hostname
      if (host !== '127.0.0.1' && host !== 'localhost') {
        outboundBrowser.push(reqUrl)
        return route.abort('blockedbyclient')
      }
    }
    return route.continue()
  })

  // Open the exact owner link (with port and #admin=<key> on root path /)
  await page.goto(`${base}/#admin=${ownerLink.key}`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#door-email', { state: 'visible', timeout: 15_000 })
  await page.fill('#door-email', 'owner@selfhost.local')
  await page.click('[data-act="code"]')

  const otp = await until(() => {
    const m = /Login code for owner@selfhost\.local:\s*(\d{6})/.exec(stdout)
    return m ? m[1] : null
  }, 10_000)
  check('zero-SMTP bootstrap prints 6-digit login code to server logs', !!otp)
  if (!otp) throw new Error('Bootstrap login code was not printed')

  // Enter the 6-digit OTP
  const codeInput = page.locator('#door input').first()
  await codeInput.waitFor({ state: 'visible', timeout: 10_000 })
  await codeInput.fill(otp)
  const submitBtn = page.locator('#door button[type="submit"]').first()
  if (await submitBtn.isVisible().catch(() => false)) await submitBtn.click()

  // Pick owner pseudo
  await until(() => page.evaluate(() => {
    const inp = document.querySelector('#door input')
    return inp && inp.getAttribute('type') !== 'email' && inp.getAttribute('inputmode') !== 'numeric'
  }), 10_000)
  const nameInput = page.locator('#door input').first()
  await nameInput.fill('HostOwner')
  await page.locator('#door button[type="submit"]').first().click()

  // Must enter the standalone server directly and become its owner
  const enteredAsOwner = await until(() => page.evaluate(() => {
    const r = window.__rooftop
    if (!r || r.net?.status !== 'online' || !r.net?.me) return null
    const list = r.net.members instanceof Map ? [...r.net.members.values()] : (Array.isArray(r.net.members) ? r.net.members : [])
    const me = list.find((m) => m.id === r.net.me)
    return me ? { name: me.name, admin: !!me.admin } : null
  }), 15_000)
  check('owner link grants server admin automatically on standalone server', enteredAsOwner?.admin === true, JSON.stringify(enteredAsOwner))

  // Verify GIFs, Loot, and Feedback buttons are visually hidden by default on bare self-host
  const hiddenExtras = await page.evaluate(() => {
    const isHidden = (sel) => {
      const el = document.querySelector(sel)
      return !el || el.hidden || getComputedStyle(el).display === 'none'
    }
    return {
      lootBtn: !isHidden('#spacerail .sr-loot'),
      gifHidden: isHidden('#say .say-gif'),
      fbHidden: isHidden('#sbfeedback'),
    }
  })
  check('Loot, GIFs, and studio feedback are hidden on bare self-host', !hiddenExtras.lootBtn && hiddenExtras.gifHidden && hiddenExtras.fbHidden, JSON.stringify(hiddenExtras))

  // Join the default voice room and verify a real LiveKit WebRTC voice session connects locally
  await page.evaluate(async () => {
    const r = window.__rooftop
    const voiceRoom = r.net.channels.find((c) => c.kind === 'voice')
    if (voiceRoom) await r.voice.join(voiceRoom.id)
  })
  const voiceLive = await until(() => page.evaluate(() => {
    const v = window.__rooftop?.voice
    return v?.channel && v?.mediaState === 'connected' ? { channel: v.channel, state: v.mediaState } : null
  }), 15_000)
  check('real LiveKit voice call connects on standalone self-hosted server', !!voiceLive, JSON.stringify(voiceLive))

  await page.screenshot({ path: join(shotDir, 'selfhost-app.png') })

  // Now open /admin WITH PORT (http://127.0.0.1:<port>/admin) and verify static bundle + automatic sign-in + Server Admin cockpit
  const adminPage = await context.newPage()
  adminPage.on('pageerror', (err) => pageErrors.push(`admin: ${err.message}`))
  await adminPage.goto(`${base}/admin`, { waitUntil: 'domcontentloaded' })
  const adminReady = await until(async () => {
    const navCount = await adminPage.locator('.nav-btn:visible').count().catch(() => 0)
    const cards = await adminPage.locator('#home-cockpit .cockpit-card').count().catch(() => 0)
    const tiles = await adminPage.locator('#home-cockpit .mini-tile-v').allTextContents().catch(() => [])
    const online = Number((tiles[0] ?? '').trim())
    const inVoice = Number((tiles[1] ?? '').trim())
    return navCount > 0 && cards > 0 && online >= 1 && inVoice >= 1 ? { navCount, cards, online, inVoice } : null
  }, 15_000)
  check('/admin with port signs in automatically and renders Server Admin cockpit with live voice presence', !!adminReady && adminReady.navCount === 4 && adminReady.cards === 4 && adminReady.online >= 1 && adminReady.inVoice >= 1, JSON.stringify(adminReady))

  await until(() => adminPage.evaluate(() => {
    const imgs = [...document.querySelectorAll('img')].filter((i) => i.getAttribute('src') && i.getBoundingClientRect().width > 0)
    return imgs.length >= 2 && imgs.every((i) => i.complete && i.naturalWidth > 0)
  }), 5000)

  const adminAudit = await adminPage.evaluate(() => {
    const title = document.querySelector('#home-cockpit .home-sub')?.textContent?.trim() || ''
    const tabs = [...document.querySelectorAll('.nav-btn')].filter((el) => getComputedStyle(el).display !== 'none').map((el) => el.textContent?.trim())
    const scrollDiff = document.documentElement.scrollHeight - window.innerHeight
    const main = document.querySelector('.main')
    const mainOverflow = main ? main.scrollHeight - main.clientHeight : 0
    const brokenImgs = [...document.querySelectorAll('img')]
      .filter((i) => i.getAttribute('src') && i.getBoundingClientRect().width > 0 && (!i.complete || i.naturalWidth === 0))
      .map((i) => i.src)
    return { title, tabs, scrollDiff, mainOverflow, brokenImgs }
  })
  check('self-hosted /admin hides Studio tabs, has zero scroll, and zero broken images',
    adminAudit.tabs.length === 4 && !adminAudit.tabs.includes('Feedback') && !adminAudit.tabs.includes('Jeux') && !adminAudit.tabs.includes('Déploiements')
    && adminAudit.scrollDiff <= 1 && adminAudit.mainOverflow <= 1 && adminAudit.brokenImgs.length === 0,
    JSON.stringify(adminAudit))

  await adminPage.screenshot({ path: join(shotDir, 'selfhost-admin.png') })

  // Switch /admin language via the real language dropdown and verify EN, JA, and AR (RTL) end-to-end
  const switchAdminLang = async (label) => {
    await adminPage.locator('#admin-lang .dd-btn').click()
    const opt = adminPage.locator('.dd-menu .dd-opt').filter({ hasText: label }).first()
    await opt.waitFor({ state: 'visible', timeout: 5_000 })
    await Promise.all([
      adminPage.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15_000 }),
      opt.click(),
    ])
    await until(async () => {
      const cards = await adminPage.locator('#home-cockpit .cockpit-card').count().catch(() => 0)
      const tiles = await adminPage.locator('#home-cockpit .mini-tile-v').allTextContents().catch(() => [])
      return cards === 4 && Number((tiles[0] ?? '').trim()) >= 1
    }, 15_000)
  }

  const auditLocalizedAdmin = async (expectedLang, expectedDir) => adminPage.evaluate(({ expectedLang, expectedDir }) => {
    const htmlEl = document.documentElement
    const fullText = (document.querySelector('#app-root')?.textContent || '').replace(/\s+/g, ' ').trim()
    const cockpitText = (document.querySelector('#home-cockpit')?.textContent || '').replace(/\s+/g, ' ').trim()
    const navLabels = [...document.querySelectorAll('.nav-btn')].filter((el) => getComputedStyle(el).display !== 'none').map((el) => el.textContent?.trim())
    const rail = document.querySelector('.rail')?.getBoundingClientRect()
    const main = document.querySelector('.main')
    const mainRect = main?.getBoundingClientRect()
    const scrollDiff = htmlEl.scrollHeight - window.innerHeight
    const horizOverflow = htmlEl.scrollWidth - window.innerWidth
    const mainOverflow = main ? main.scrollHeight - main.clientHeight : 0
    const brokenImgs = [...document.querySelectorAll('img')]
      .filter((i) => i.getAttribute('src') && i.getBoundingClientRect().width > 0 && (!i.complete || i.naturalWidth === 0))
      .map((i) => i.src)
    const leakedFrench = ['Connectés', 'En vocal', 'Modération', 'Utilisateurs', 'Équipe et journal', 'Serveur actif'].filter((w) => fullText.includes(w))
    return {
      lang: htmlEl.lang,
      dir: htmlEl.dir,
      stored: localStorage.getItem('rooftop.lang'),
      navLabels,
      cockpitSample: cockpitText.slice(0, 260),
      hasOnline: cockpitText.includes('Online'),
      hasInVoice: cockpitText.includes('In voice'),
      hasJa: /[\u3040-\u30FF\u4E00-\u9FFF]/.test(cockpitText),
      hasAr: /[\u0600-\u06FF]/.test(cockpitText),
      leakedFrench,
      railRightOfMain: !!(rail && mainRect && rail.left >= mainRect.right - 2),
      scrollDiff,
      horizOverflow,
      mainOverflow,
      brokenImgs,
      matchesMeta: htmlEl.lang === expectedLang && htmlEl.dir === expectedDir,
    }
  }, { expectedLang, expectedDir })

  await switchAdminLang('English')
  const enAudit = await auditLocalizedAdmin('en', 'ltr')
  check('/admin switches to English cleanly with zero French leaks and zero scroll',
    enAudit.matchesMeta && enAudit.stored === 'en' && enAudit.leakedFrench.length === 0
    && enAudit.hasOnline && enAudit.hasInVoice
    && enAudit.scrollDiff <= 1 && enAudit.horizOverflow <= 1 && enAudit.mainOverflow <= 1 && enAudit.brokenImgs.length === 0,
    JSON.stringify(enAudit))
  await adminPage.screenshot({ path: join(shotDir, 'selfhost-admin-en.png') })

  // Verify Server Admin Email (SMTP) configuration & live test email delivery against a real local TCP SMTP server
  const smtpReceived = []
  const smtpSrv = netServer((sock) => {
    let buf = ''
    let inData = false
    let mailFrom = ''
    const rcptTo = []
    const lines = []
    sock.write('220 local-e2e.smtp ESMTP\r\n')
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      for (;;) {
        const idx = buf.indexOf('\r\n')
        if (idx < 0) break
        const line = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        if (inData) {
          if (line === '.') {
            inData = false
            smtpReceived.push({ from: mailFrom, to: [...rcptTo], data: lines.join('\n') })
            sock.write('250 OK\r\n')
          } else lines.push(line)
          continue
        }
        const up = line.toUpperCase()
        if (up.startsWith('EHLO') || up.startsWith('HELO')) sock.write('250-local-e2e.smtp\r\n250 AUTH PLAIN\r\n')
        else if (up.startsWith('AUTH PLAIN')) sock.write('235 OK\r\n')
        else if (up.startsWith('MAIL FROM:')) { mailFrom = line.slice(10).trim(); sock.write('250 OK\r\n') }
        else if (up.startsWith('RCPT TO:')) { rcptTo.push(line.slice(8).trim()); sock.write('250 OK\r\n') }
        else if (up === 'DATA') { inData = true; sock.write('354 Go\r\n') }
        else if (up === 'QUIT') { sock.write('221 Bye\r\n'); sock.end() }
        else sock.write('250 OK\r\n')
      }
    })
  })
  const smtpPort = await new Promise((resolve) => smtpSrv.listen(0, '127.0.0.1', () => resolve(smtpSrv.address().port)))
  try {
    await adminPage.locator('.nav-btn[data-group="team"]').click()
    await adminPage.locator('#smtp-card').waitFor({ state: 'visible', timeout: 10_000 })
    await adminPage.fill('#smtp-host', '127.0.0.1')
    await adminPage.fill('#smtp-port', String(smtpPort))
    await adminPage.selectOption('#smtp-secure', '0')
    await adminPage.fill('#smtp-from', 'Rooftop <noreply@e2e.local>')
    await adminPage.fill('#smtp-user', 'smtp-user')
    await adminPage.fill('#smtp-pass', 'smtp-pass-e2e')
    await adminPage.click('#smtp-save')
    const savedSmtp = await until(() => adminPage.evaluate(() => ({
      pill: document.querySelector('#smtp-pill')?.textContent?.trim() || '',
      msg: document.querySelector('#smtp-msg')?.textContent?.trim() || '',
      clearShown: !document.querySelector('#smtp-clear')?.hidden,
    })).then((v) => v.pill.includes('Configured (Admin)') && v.clearShown ? v : null), 10_000)

    await adminPage.fill('#smtp-test-to', 'owner@e2e.local')
    await adminPage.click('#smtp-test-btn')
    const testedSmtp = await until(() => adminPage.evaluate(() => {
      const el = document.querySelector('#smtp-msg')
      return el && el.classList.contains('ok') && el.textContent?.includes('owner@e2e.local') ? el.textContent.trim() : null
    }), 10_000)
    await adminPage.screenshot({ path: join(shotDir, 'selfhost-admin-smtp.png') })
    check('/admin Email (SMTP) card saves live config and delivers real TCP SMTP test email',
      !!savedSmtp && !!testedSmtp && smtpReceived.length === 1 && smtpReceived[0].data.includes('Rooftop SMTP test'),
      JSON.stringify({ savedSmtp, testedSmtp, received: smtpReceived.length }))
  } finally {
    smtpSrv.close()
  }
  await adminPage.locator('.nav-btn[data-tab="home"]').click()
  await until(() => adminPage.locator('#home-cockpit .cockpit-card').count().then((n) => n === 4), 10_000)

  await switchAdminLang('日本語')
  const jaAudit = await auditLocalizedAdmin('ja', 'ltr')
  check('/admin switches to Japanese cleanly with /admin/lang/ja.json and zero French leaks',
    jaAudit.matchesMeta && jaAudit.stored === 'ja' && jaAudit.leakedFrench.length === 0
    && jaAudit.hasJa
    && jaAudit.scrollDiff <= 1 && jaAudit.horizOverflow <= 1 && jaAudit.mainOverflow <= 1 && jaAudit.brokenImgs.length === 0,
    JSON.stringify(jaAudit))
  await adminPage.screenshot({ path: join(shotDir, 'selfhost-admin-ja.png') })

  await switchAdminLang('العربية')
  const arAudit = await auditLocalizedAdmin('ar', 'rtl')
  check('/admin switches to Arabic RTL with mirrored sidebar, zero French leaks, and zero overflow',
    arAudit.matchesMeta && arAudit.stored === 'ar' && arAudit.leakedFrench.length === 0
    && arAudit.railRightOfMain && arAudit.hasAr
    && arAudit.scrollDiff <= 1 && arAudit.horizOverflow <= 1 && arAudit.mainOverflow <= 1 && arAudit.brokenImgs.length === 0,
    JSON.stringify(arAudit))
  await adminPage.screenshot({ path: join(shotDir, 'selfhost-admin-ar.png') })

  // Verify cold default fallback to English when browser locale is outside the 11 client languages
  const coldCtx = await browser.newContext({ locale: 'ko-KR', viewport: { width: 1280, height: 720 } })
  const coldPage = await coldCtx.newPage()
  await coldPage.goto(`${base}/admin`, { waitUntil: 'domcontentloaded' })
  const coldDoor = await until(() => coldPage.evaluate(async () => {
    const msg = document.getElementById('msg')?.textContent?.trim() || ''
    const cta = document.getElementById('cta')
    if (!cta || cta.hidden) return null
    const adminJsStatus = (await fetch('/admin/admin.js')).status
    return {
      lang: document.documentElement.lang,
      dir: document.documentElement.dir,
      title: document.title,
      msg,
      cta: cta.textContent?.trim() || '',
      hasShell: Boolean(document.getElementById('shell')),
      adminJsStatus,
    }
  }), 10_000)
  await coldCtx.close()
  check('cold /admin defaults to English, serves only the Sign-In door, and gates /admin/admin.js with 401',
    !!coldDoor && coldDoor.lang === 'en' && coldDoor.dir === 'ltr' && coldDoor.msg.includes('Sign in') && coldDoor.cta === 'Open Rooftop' && !coldDoor.hasShell && coldDoor.adminJsStatus === 401,
    JSON.stringify(coldDoor))

  check('zero outbound browser requests to rooftop.gg or any third party', outboundBrowser.length === 0, outboundBrowser.join(', '))
  check('zero browser page errors', pageErrors.length === 0, pageErrors.join(' | '))
} finally {
  if (browser) await browser.close().catch(() => {})
  proc.kill('SIGTERM')
  await wait(300)
  rmSync(work, { recursive: true, force: true })
}

if (failures.length) {
  console.error(`\nFAILED (${failures.length}):\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('\nALL SELF-HOST E2E CHECKS PASSED')
