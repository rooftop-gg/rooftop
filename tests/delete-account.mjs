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
    said('then the words that say what goes', !!(await until(async () => (await lea.page.textContent('dialog.bye')).includes('effacé, pour de bon'))))
    said('it asks why on the server that hosts places, alone', (await lea.page.locator('dialog.bye .rate-chip').count()) === (kind === 'accounts apart' ? 0 : 5))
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
    await lea.page.click('dialog.bye button:has-text("Supprimer pour de bon")')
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

const LANGS = ['fr', 'en', 'es', 'es-419', 'pt', 'pt-PT', 'de', 'ja', 'zh-CN', 'zh-TW', 'ar']

/** The window alone, with accounts that say whether to ask, and keep what each deletion said. */
async function theWindow() {
  const said = (name, ok, detail) => check(`the window: ${name}`, ok, detail)
  const accounts = await startAccounts({ app: join(root, 'dist', 'web') })
  const browser = await chromium.launch({ args: ['--disable-gpu', '--use-gl=disabled'] })
  const bye = 'dialog.bye'
  const seen = (page, name) => page.screenshot({ path: join(shot, `${name}.png`), animations: 'disabled' })
  const settings = async (page) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForSelector('.udock .udock-gear')
    if (!(await page.isVisible('#settings .secnav [data-sec=account]'))) await page.click('.udock .udock-gear')
    await page.click('#settings .secnav [data-sec=account]')
  }
  const ask = async (page) => { await page.locator('#settings-panel-account button.warn, #settings-panel-account button.danger').last().click(); await page.waitForSelector(`${bye}[open]`) }
  async function visitor(email, name) {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
    // No front desk here: whatever is asked of it goes nowhere.
    await context.addInitScript(() => { window.rooftopConfig = { front: 'http://new.localhost:9' } })
    await context.route('https://zenhook.dev/**', (route) => route.abort())
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(`${accounts.url}/app/?e2e=1`)
    await signIn(page, email, name)
    await settings(page)
    return { page, errors }
  }
  const chip = (page, words) => page.locator(`${bye} .rate-chip`, { hasText: words })
  const yes = `${bye} .b-danger`
  const atTheDoor = (page) => until(async () => (await page.locator('#door-email').count()) === 1 && !(await page.isVisible(bye)))
  try {
    accounts.askWhy({ mail: true })
    const ada = await visitor('ada@example.com', 'Ada')
    const { page } = ada
    await ask(page)
    said('it is named, and Cancel has the keys', await page.evaluate(() => { const one = document.querySelector('dialog.bye'); return document.getElementById(one.getAttribute('aria-labelledby')).textContent === 'Delete your account' && one.contains(document.activeElement) && document.activeElement.textContent === 'Cancel' }))
    said('empty, it says one email will come', (await page.textContent(bye)).includes("we'll send you one single email to ask why."))
    said('it can be deleted without an answer', await page.isEnabled(yes))
    await seen(page, 'computer-empty')
    await page.keyboard.press('Shift+Tab')
    for (let i = 0; i < 12; i += 1) await page.keyboard.press('Tab')
    said('the keys stay in the window', await page.evaluate(() => document.activeElement === document.body || !!document.activeElement.closest('dialog.bye')))
    await chip(page, 'Bugs').click()
    said('a reason ticked says so, and no email will come', (await chip(page, 'Bugs').getAttribute('aria-pressed')) === 'true' && (await page.textContent(`${bye} [aria-live=polite]`)) === "Thanks. We won't send you an email.")
    await chip(page, 'Bugs').click()
    said('unticked, the email is back', (await chip(page, 'Bugs').getAttribute('aria-pressed')) === 'false' && (await page.textContent(`${bye} [aria-live=polite]`)).startsWith("If you don't answer"))
    await page.fill(`${bye} textarea`, '   ')
    said('spaces are no answer', (await page.textContent(`${bye} [aria-live=polite]`)).startsWith("If you don't answer"))
    await page.keyboard.press('Escape')
    said('Escape is Cancel: the settings are still there, nothing was deleted', !!(await until(async () => !(await page.isVisible(bye)))) && await page.isVisible('#settings') && accounts.known('ada@example.com') && !accounts.deletions.length)

    await ask(page)
    await chip(page, 'Too complicated').click()
    await page.fill(`${bye} textarea`, ' I could not invite anyone. ')
    await seen(page, 'computer-answered')
    accounts.refuseOnce()
    await page.click(yes)
    said('refused, the window says so and keeps what was typed', !!(await until(async () => (await page.textContent(`${bye} [role=alert]`)).length > 0)) && await page.isEnabled(yes)
      && (await page.inputValue(`${bye} textarea`)) === ' I could not invite anyone. ' && (await chip(page, 'Too complicated').getAttribute('aria-pressed')) === 'true' && accounts.known('ada@example.com'))
    await seen(page, 'computer-refused')

    await page.context().setOffline(true)
    await page.click(yes)
    said('offline, it says that instead', !!(await until(async () => /internet/i.test(await page.textContent(`${bye} [role=alert]`)))) && await page.isEnabled(yes) && accounts.known('ada@example.com'))
    await page.context().setOffline(false)

    // The session grows old while the window is open.
    accounts.age('ada@example.com')
    await page.click(yes)
    await page.waitForSelector('#door input[inputmode=numeric]')
    said('an old session gives a code first', !(await page.isVisible(bye)))
    await page.fill('#door input', CODE)
    await page.waitForSelector(`${bye}[open]`)
    said('after the code, what was typed is still there', (await page.inputValue(`${bye} textarea`)) === ' I could not invite anyone. ' && (await chip(page, 'Too complicated').getAttribute('aria-pressed')) === 'true')
    await page.click(yes)
    await page.waitForSelector(`${bye} .rate-thanks`)
    said('done, it says so and thanks', (await page.textContent(bye)) === 'Your account is deleted. Thanks for your answer.')
    await seen(page, 'computer-done')
    said('the answer went with the deletion', JSON.stringify(accounts.deletions) === JSON.stringify([{ reasons: ['complicated'], why: 'I could not invite anyone.' }]), JSON.stringify(accounts.deletions))
    said('the page starts again at the door, without a word of another device', !!(await atTheDoor(page)) && !(await page.textContent('#door')).includes('another device'), await page.textContent('#door'))

    const bob = await visitor('bob@example.com', 'Bob')
    await ask(bob.page)
    await bob.page.click(yes)
    await bob.page.waitForSelector(`${bye} .rate-thanks`)
    said('no answer: deleted all the same, and nobody is thanked', (await bob.page.textContent(bye)) === 'Your account is deleted.' && JSON.stringify(accounts.deletions.at(-1)) === '{}')
    await atTheDoor(bob.page)

    // The service deletes, its answer is lost, then it does not answer for a moment.
    const eve = await visitor('eve@example.com', 'Eve')
    await ask(eve.page)
    await chip(eve.page, 'Bugs').click()
    const before = accounts.deletions.length
    let codes = 0
    let cut = false
    eve.page.on('request', (request) => { if (request.url().includes('send-verification-otp')) codes += 1 })
    await eve.page.route('**/account/delete', async (route) => { await route.fetch(); cut = true; await route.abort() })
    await eve.page.route('**/account', async (route) => { if (cut) { cut = false; await route.abort() } else await route.continue() })
    await eve.page.click(yes)
    said('its answer lost, the deletion is not said done yet', !!(await until(async () => (await eve.page.textContent(`${bye} [role=alert]`)).length > 0)))
    await eve.page.click(yes)
    said('pressed again, it is done: no code for an erased address, one answer alone', !!(await until(async () => (await eve.page.textContent(bye, { timeout: 500 })) === 'Your account is deleted. Thanks for your answer.', 6000)) && !codes && accounts.deletions.length === before + 1 && !accounts.known('eve@example.com'), `${codes} codes, ${accounts.deletions.length - before} deletions`)

    // In another tab, someone else signs in while the window is open.
    const fay = await visitor('fay@example.com', 'Fay')
    await ask(fay.page)
    await fay.page.fill(`${bye} textarea`, 'Written by Fay')
    const kept = accounts.deletions.length
    await fay.page.evaluate(async (code) => {
      const post = (path, body) => fetch(path, { method: 'POST', body: JSON.stringify(body) })
      await post('/account/auth/sign-in/email-otp', { email: 'gus@example.com', otp: code })
      await post('/account', { name: 'Gus' })
    }, CODE)
    await fay.page.evaluate(() => { window.before = true })
    await fay.page.click(yes)
    said('another account signed in meanwhile: the window closes and nothing is deleted', !!(await until(async () => !(await fay.page.isVisible(bye)), 6000)) && accounts.deletions.length === kept && accounts.known('fay@example.com') && accounts.known('gus@example.com'))
    said('and the page starts again, without what was typed', !!(await until(async () => await fay.page.evaluate(() => !window.before))))

    accounts.askWhy({ mail: false })
    const cleo = await visitor('cleo@example.com', 'Cleo')
    await ask(cleo.page)
    await chip(cleo.page, 'Bugs').click()
    said('where no email would go, none is spoken of', !/email/i.test((await cleo.page.textContent(`${bye} .rate-more`))) && (await cleo.page.locator(`${bye} .rate-chip`).count()) === 5)
    await cleo.page.click(`${bye} button:has-text("Cancel")`)
    accounts.askWhy(undefined)
    await ask(cleo.page)
    said('a private server asks nothing', (await cleo.page.locator(`${bye} :is(.rate-chip, textarea, label)`).count()) === 0 && await cleo.page.isEnabled(yes))
    await seen(cleo.page, 'computer-private')
    await cleo.page.click(yes)
    await cleo.page.waitForSelector(`${bye} .rate-thanks`)
    said('and sends no answer, whatever was ticked before', JSON.stringify(accounts.deletions.at(-1)) === '{}', JSON.stringify(accounts.deletions.at(-1)))
    await atTheDoor(cleo.page)

    accounts.askWhy({ mail: true })
    const dan = await visitor('dan@example.com', 'Dan')
    for (const lang of LANGS) {
      // The account's own French or English wins over the page's; the nine others are the page's.
      await dan.page.evaluate(async (next) => {
        localStorage.setItem('rooftop.lang', next)
        if (next === 'fr' || next === 'en') await fetch('/account', { method: 'POST', body: JSON.stringify({ lang: next }) })
      }, lang)
      await dan.page.goto(`${accounts.url}/app/?e2e=1`)
      await settings(dan.page)
      await ask(dan.page)
      await dan.page.setViewportSize({ width: 360, height: 740 })
      await dan.page.waitForTimeout(350)
      const fit = await dan.page.evaluate(() => {
        const card = document.querySelector('dialog.bye .rate-card')
        const box = card.getBoundingClientRect()
        const out = [...card.querySelectorAll('button, textarea, label, span, b')].filter((one) => one.offsetParent && (one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).display !== 'inline' || one.getBoundingClientRect().left < box.left || one.getBoundingClientRect().right > box.right + .5))
        return { bottom: Math.round(box.bottom) === innerHeight, wide: Math.round(box.width) === innerWidth, scroll: card.scrollWidth <= card.clientWidth, whole: card.scrollHeight <= card.clientHeight + 1, out: out.map((one) => one.textContent), rtl: getComputedStyle(card).direction, lang: document.documentElement.lang }
      })
      said(`${lang}: a sheet at the bottom of a phone, nothing cut`, fit.bottom && fit.wide && fit.scroll && fit.whole && !fit.out.length && fit.rtl === (lang === 'ar' ? 'rtl' : 'ltr') && fit.lang === ({ pt: 'pt-BR', es: 'es-ES' }[lang] ?? lang), JSON.stringify(fit))
      await seen(dan.page, `phone-${lang}-empty`)
      await dan.page.locator(`${bye} .rate-chip`).nth(1).click()
      await dan.page.fill(`${bye} textarea`, '…')
      await seen(dan.page, `phone-${lang}-answered`)
      await dan.page.locator(`${bye} .rate-act button`).first().click()
    }
    await dan.page.evaluate(() => { localStorage.setItem('rooftop.lang', 'en'); localStorage.setItem('rooftop.theme', 'paper') })
    await dan.page.goto(`${accounts.url}/app/?e2e=1`)
    await settings(dan.page)
    await ask(dan.page)
    await chip(dan.page, 'Bugs').click()
    await seen(dan.page, 'computer-light')
    await dan.page.setViewportSize({ width: 360, height: 740 })
    await seen(dan.page, 'phone-light')
    await dan.page.click(yes)
    await dan.page.waitForSelector(`${bye} .rate-thanks`)
    await seen(dan.page, 'phone-done')
    said('no error on any page', ![ada, bob, eve, fay, cleo, dan].some((one) => one.errors.length), [ada, bob, eve, fay, cleo, dan].flatMap((one) => one.errors).slice(0, 4).join(' | '))
  } finally {
    await browser.close().catch(() => undefined)
    accounts.close()
  }
}

await theWindow()
await story('built-in accounts')
await story('accounts apart')

console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
