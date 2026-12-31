// Someone's own server, started for real with no front desk: `/admin` is closed there, so neither Settings nor a person's menu may lead to it.
// Administration opens the server settings, and neither a member's menu nor a friend's offers an admin profile.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { freePort, until } from './harness.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const shot = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'self-hosted-admin')
mkdirSync(shot, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}

const work = mkdtempSync(join(tmpdir(), 'rooftop-self-hosted-admin-'))
const port = await freePort()
const base = `http://127.0.0.1:${port}`
let log = ''
const server = spawn(process.env.BUN ?? 'bun', [join(root, 'server', 'main.ts')], {
  cwd: root,
  env: {
    PATH: process.env.PATH, HOME: work, HOST: '127.0.0.1', PORT: String(port), ROOFTOP_DATA: join(work, 'data'),
    ROOFTOP_MEDIA_TCP: String(await freePort()), ROOFTOP_MEDIA_UDP: String(await freePort()), ROOFTOP_MEDIA_IP: '127.0.0.1',
  },
})
server.stdout.on('data', (chunk) => { log += chunk })
server.stderr.on('data', (chunk) => { log += chunk })

let browser
try {
  const ownerLink = await until(async () => /#owner=[A-Za-z0-9_-]+/.exec(log)?.[0])
  if (!ownerLink) throw new Error(`no owner link: ${log.slice(0, 400)}`)
  check('/admin is closed on a self-hosted server', (await fetch(`${base}/admin`)).status === 404)

  browser = await chromium.launch({ args: ['--disable-gpu', '--use-gl=disabled'] })
  const online = (page) => until(() => page.evaluate(() => window.__rooftop?.net?.status === 'online' && window.__rooftop.net.me && window.__rooftop.home.me), 15_000)
  /** A new account on this server, by email and password. */
  const enter = async (name, hash = '') => {
    const page = await (await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } })).newPage()
    page.setDefaultTimeout(10_000)
    await page.goto(`${base}/${hash}`)
    await page.waitForSelector('#door-email', { state: 'visible' })
    if (await page.locator('#door input[type="password"]').count() < 2) await page.click('[data-act="toggle-pw-mode"]')
    await until(async () => await page.locator('#door input[type="password"]').count() === 2, 5000)
    await page.fill('#door-email', `${name.toLowerCase()}@selfhost.test`)
    for (const field of await page.locator('#door input[type="password"]').all()) await field.fill('a-test-password')
    await page.click('[data-act="password-submit"]')
    const step = await until(() => page.evaluate(() => {
      if (window.__rooftop?.net?.me) return 'in'
      const field = document.querySelector('#door input')
      return field?.type === 'text' && field.id !== 'door-email' ? 'name' : null
    }))
    if (step === 'name') {
      await page.locator('#door input').first().fill(name)
      await page.locator('#door button[type="submit"]').first().click()
    }
    if (!await online(page)) throw new Error(`${name} did not get in`)
    return page
  }
  const owner = await enter('Olivia', ownerLink)
  const member = await enter('Bastien')
  // Who owns the server is told on arrival: the owner comes back, as on any later day.
  await owner.goto(`${base}/`)
  await owner.reload()
  await online(owner)
  check('the owner is one', await owner.evaluate(() => !!window.__rooftop.net.members.get(window.__rooftop.net.me)?.admin && window.__rooftop.home.staff))
  await owner.evaluate(() => { window.opened = []; window.open = (url) => { window.opened.push(String(url)); return null } })

  /** The menu on Bastien, from where he is shown. */
  const menuOf = async (row) => {
    await row.locator('visible=true').first().click({ button: 'right' })
    await owner.waitForSelector('.menu', { state: 'visible' })
    const words = await owner.locator('.menu').innerText()
    await owner.keyboard.press('Escape')
    await until(async () => !await owner.locator('.menu').count(), 3000)
    return words
  }
  const asMember = await menuOf(owner.getByText('Bastien', { exact: true }))
  check("a member's menu offers no admin profile", asMember.includes('Transfer') && !asMember.includes('Admin profile'), asMember.replaceAll('\n', ' | '))

  await owner.evaluate(() => window.__rooftop.home.add('Bastien'))
  const ownerId = await owner.evaluate(() => window.__rooftop.home.me)
  await until(() => member.evaluate((id) => window.__rooftop.home.asks.has(id), ownerId))
  await member.evaluate((id) => window.__rooftop.home.accept(id), ownerId)
  await until(() => owner.evaluate(() => window.__rooftop.home.friends.size === 1))
  await owner.click('#spacerail .sr-dm')
  const asFriend = await menuOf(owner.locator('[data-friend]'))
  check("a friend's menu offers no admin profile", asFriend.includes('Remove') && !asFriend.includes('Admin profile'), asFriend.replaceAll('\n', ' | '))

  await member.locator('.udock .udock-gear').locator('visible=true').first().click()
  await member.waitForSelector('#settings', { state: 'visible' })
  check('a member has no Administration', !await member.locator('#settings-admin-btn').count())

  await owner.locator('.udock .udock-gear').locator('visible=true').first().click()
  await owner.click('#settings-admin-btn')
  check('Administration opens the server settings, on Login & SMTP', !!await until(() => owner.locator('#servermodal').getByText('SMTP').first().isVisible(), 5000))
  check('nothing opened a page', await owner.evaluate(() => window.opened.length === 0))
  await owner.screenshot({ path: join(shot, 'administration.png') })
} catch (error) {
  failures.push(String(error))
  console.error(error)
  for (const context of browser?.contexts() ?? []) for (const page of context.pages()) await page.screenshot({ path: join(shot, `failed-${Date.now()}.png`) }).catch(() => undefined)
} finally {
  await browser?.close()
  // Asked to stop, not killed: it takes its media server along.
  const gone = new Promise((done) => server.once('exit', done))
  if (server.exitCode === null && server.kill('SIGINT')) await Promise.race([gone, new Promise((done) => setTimeout(done, 15_000))])
  if (server.exitCode === null && server.signalCode === null) { failures.push('the server did not stop'); server.kill('SIGKILL') }
  rmSync(work, { recursive: true, force: true })
}
if (failures.length) { console.error(`\n${failures.length} failed`); process.exit(1) }
console.log('\nself-hosted administration: all good')
