// Signing in is one screen that moves on: the logo holds still, the address given folds into one line with « Change »,
// a refusal is said under its field, and a new account may go back from the choice of its name.
import { chromium } from 'playwright'
import { CODE } from './account-service.mjs'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail !== '' ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const r = await startRooftop()
const browser = await chromium.launch()
try {
  await Promise.all([[1200, 750, 'fr-FR'], [390, 844, 'en-US'], [1024, 600, 'de-DE']].map(async ([width, height, locale]) => {
    const at = `${width}x${height}`
    const context = await browser.newContext({ viewport: { width, height }, locale, hasTouch: width < 500 })
    await context.addInitScript((address) => { window.rooftopConfig = { front: address } }, r.front)
    await context.route('**/*', (route) => { const { hostname } = new URL(route.request().url()); return hostname === '127.0.0.1' || hostname.endsWith('localhost') ? route.continue() : route.abort() })
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    await page.goto(`${r.accounts.url}/app/?e2e=1`)
    await page.waitForSelector('#door-email')
    await wait(900)
    const shot = async (name) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-${width}.png` }) }
    const logo = () => page.evaluate(() => { const { x, y } = document.querySelector('#door .door-hero-mark').getBoundingClientRect(); return `${x},${y}` })
    const fits = () => page.evaluate(() => { const col = document.querySelector('.col').getBoundingClientRect(), door = document.querySelector('#door'); return door.scrollWidth <= door.clientWidth && [...door.querySelectorAll('*')].every((e) => !e.checkVisibility() || e.getBoundingClientRect().bottom <= col.bottom + 1) && col.bottom <= document.querySelector('#loginlang > *').getBoundingClientRect().top })
    const [first, email] = [await logo(), `mia${width}@example.com`]
    check(`${at}: one logo`, (await page.locator('#door img').count()) === 1)
    check(`${at}: the first step fits`, await fits())
    await shot('1-mail')
    const remember = page.locator('.door-remember-cb')
    check(`${at}: remembering an address starts off`, !(await remember.isChecked()))
    await page.fill('#door-email', 'first@example.com')
    await remember.check()
    await page.fill('#door-email', 'other@example.com')
    check(`${at}: a different address needs its own opt-in`, !(await remember.isChecked()))
    await remember.check()
    await page.click('.door-email-clear')
    check(`${at}: clearing the address clears its opt-in`, !(await remember.isChecked()))
    await page.fill('#door-email', 'mia@')
    await page.keyboard.press('Enter')
    check(`${at}: a bad address is said under its field`, await until(() => page.evaluate(() => document.querySelector('.door-email-wrap').nextElementSibling?.id === 'door-note'), 3000))
    await page.fill('#door-email', email)
    await page.keyboard.press('Enter')
    await page.waitForSelector('#door-otp')
    check(`${at}: the logo holds still at the code`, (await logo()) === first, await logo())
    check(`${at}: the address given is on one line`, (await page.textContent('.door-given span')) === email)
    // Reloading the tab (mobile app-switch to mail app and back) keeps the user on the 6-digit code screen.
    await page.reload()
    await page.waitForSelector('#door-otp')
    check(`${at}: reload restores the pending code screen`, (await page.textContent('.door-given span')) === email)
    await page.keyboard.type('482')
    await shot('2-code')
    check(`${at}: three digits are not sent`, await page.isDisabled('#door form [type=submit]'))
    await page.keyboard.type('913')
    check(`${at}: a refused code is said under it, and stays in sight`, await until(() => page.evaluate(() => document.querySelector('.door-otp-wrap.is-invalid')?.nextElementSibling?.id === 'door-note' && document.querySelector('.door-otp-slots').textContent === '482913'), 4000))
    check(`${at}: the same code is not sent again`, await page.isDisabled('#door form [type=submit]'))
    for (const wrong of ['482914', '482915']) { await page.keyboard.type(wrong); await until(() => page.evaluate((code) => document.querySelector('.door-otp-wrap.is-invalid') && document.querySelector('.door-otp-slots').textContent === code, wrong), 4000) }
    check(`${at}: the last tries are counted`, /2/.test(await page.textContent('#door-note') ?? ''), await page.textContent('#door-note'))
    check(`${at}: the logo holds still at a refusal`, (await logo()) === first)
    check(`${at}: the refusal fits`, await fits())
    await shot('3-wrong')
    await page.keyboard.type('1')
    check(`${at}: the next digit starts a new code`, (await page.textContent('.door-otp-slots')) === '1' && !(await page.$('#door-note')))
    // Back to the address, still there, then on again.
    await page.click('.door-given button')
    check(`${at}: « Change » goes back to the address, still written`, (await page.inputValue('#door-email')) === email)
    await page.press('#door-email', 'Enter')
    await page.waitForSelector('#door-otp')
    check(`${at}: a new mail, an empty code`, (await page.textContent('.door-otp-slots')) === '')
    await page.keyboard.type(CODE)
    await page.waitForSelector('#door input:not([inputmode])')
    check(`${at}: the logo holds still at the name`, (await logo()) === first)
    check(`${at}: the name says its rule`, /3.*16/.test(await page.textContent('#door .tagline')))
    await page.fill('#door input', '')
    await page.locator('#door input').pressSequentially('a-name-of-more-than-16')
    check(`${at}: a name stops at 16`, (await page.inputValue('#door input')).length === 16)
    await page.fill('#door input', 'admin')
    await page.keyboard.press('Enter')
    check(`${at}: a refused name is said under its field`, await until(() => page.evaluate(() => document.querySelector('#door input').nextElementSibling?.id === 'door-note'), 3000))
    await page.fill('#door input', 'Mia')
    await shot('4-name')
    await page.click('.door-given button')
    check(`${at}: « Change » leaves an account without a name`, await until(() => page.isVisible('#door-email'), 8000))
    await context.close()
  }))
} finally { await browser.close(); await r.close() }
if (failures.length) { console.error(`\n${failures.length} failed`); process.exit(1) }
console.log('\nall good')
