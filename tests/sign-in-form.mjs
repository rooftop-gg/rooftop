// The sign-in form stays under the finger, and keeps what is typed in it.
// The button used to move when it was pressed (the chat's keyboard rule stretched the page), and the form was built
// again, empty, when the server answered while someone was typing.
import { chromium, firefox, webkit } from 'playwright'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const engines = { chromium, firefox, webkit }
const wanted = (process.env.ENGINES ?? 'chromium').split(',')

const r = await startRooftop()
try {
  for (const engine of wanted) {
    const browser = await engines[engine].launch()
    const door = async (viewport, hasTouch) => {
      const context = await browser.newContext({ viewport, hasTouch, locale: 'en-US' })
      await context.addInitScript((address) => { window.rooftopConfig = { front: address } }, r.front)
      await context.route('**/*', (route) => { const { hostname } = new URL(route.request().url()); return hostname === '127.0.0.1' || hostname.endsWith('localhost') ? route.continue() : route.abort() })
      const page = await context.newPage()
      await page.goto(`${r.accounts.url}/app/?e2e=1`)
      await page.waitForSelector('#door [data-act=code]')
      await wait(1200)
      return { page, context }
    }
    // An iPhone's keyboard covers the page: only the part one sees gets shorter.
    for (const [width, height, keyboard] of [[844, 390, 200], [390, 844, 336]]) {
      const { page, context } = await door({ width, height }, true)
      await page.click('#door-email')
      await page.evaluate((left) => {
        Object.defineProperty(window.visualViewport, 'height', { get: () => left, configurable: true })
        window.visualViewport.dispatchEvent(new Event('resize'))
      }, height - keyboard)
      await wait(400)
      const seen = await page.evaluate(() => ['#door-email', '#door [data-act=code]'].map((one) => { const { top, bottom } = document.querySelector(one).getBoundingClientRect(); return [Math.round(top), Math.round(bottom)] }))
      check(`${engine} ${width}x${height}: the field and the button show above the keyboard`, seen.every(([top, bottom]) => top >= 0 && bottom <= height - keyboard), `${JSON.stringify(seen)}, keyboard at ${height - keyboard}`)
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/keyboard-${engine}-${width}.png` })
      await context.close()
    }
    for (const [width, height, hasTouch] of [[844, 390, true], [640, 360, true], [390, 844, true], [360, 640, true], [1280, 720, false]]) {
      const { page, context } = await door({ width, height }, hasTouch)
      await page.click('#door-email')
      await page.keyboard.type('ana@example.com')
      const top = () => page.evaluate(() => document.querySelector('#door [data-act=code]').getBoundingClientRect())
      await page.locator('#door [data-act=code]').scrollIntoViewIfNeeded()
      const before = await top()
      await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2)
      await page.mouse.down()
      await wait(200)
      const held = await top()
      await page.mouse.up()
      const sent = await until(() => page.isVisible('#door input[inputmode=numeric]'), 4000)
      check(`${engine} ${width}x${height}: the button stays where it is pressed`, Math.abs(held.y - before.y) < 1, `${(held.y - before.y).toFixed(1)} px`)
      check(`${engine} ${width}x${height}: and the code is asked`, !!sent)
      await context.close()
    }
    const { page, context } = await door({ width: 1280, height: 720 }, false)
    await page.click('#door-email')
    await page.keyboard.type('ana@exam')
    await page.evaluate(() => { document.querySelector('#door form').dataset.old = '1' })
    // A narrower window builds the form again, as the server's first answer does.
    await page.setViewportSize({ width: 600, height: 720 })
    check(`${engine}: the form was built again`, !!(await until(() => page.evaluate(() => !document.querySelector('#door form').dataset.old), 4000)))
    await page.keyboard.type('ple.com')
    check(`${engine}: what was typed is still there, and typing goes on`, (await page.inputValue('#door-email')) === 'ana@example.com', await page.inputValue('#door-email'))
    await context.close()
    await browser.close()
  }
} finally { await r.close() }
if (failures.length) { console.error(`\n${failures.length} failed`); process.exit(1) }
console.log('\nall good')
