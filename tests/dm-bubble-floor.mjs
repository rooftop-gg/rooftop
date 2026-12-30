// The small windows stand above the bar one writes in, whatever its height, and never over it
// (clients/web/app/chat/dm-dock.ts, barFloor). Chromium without GPU, nothing real reached.
// Build first: node tools/build-web.mjs web && bun tools/build-server.ts
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startRooftop, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shots = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'dm-bubble-floor')
mkdirSync(shots, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startRooftop()
try {
  const ada = await r.person('Ada', { width: 1440, height: 900 })
  const ben = await r.person('Ben', { width: 900, height: 700 })
  const cyd = await r.person('Cyd', { width: 900, height: 700 })
  for (const one of [ben, cyd]) {
    await r.befriend(one, ada)
    await one.page.evaluate((id) => window.__rooftop.home.say(id, 'bonjour'), ada.id)
  }
  const { page } = ada
  await page.click('#dmdock .dmd-bubble[title="Cyd"]')
  await page.click('#dmdock .dmd-win[aria-label="Cyd"] .dmd-grow')
  await page.waitForSelector('#talk.dm-bubbles')
  await page.click('#dmdock .dmd-bubble[title="Ben"]')
  await page.waitForSelector('#dmdock .dmd-win[aria-label="Ben"]')
  await wait(400)
  /** How far each thing of the dock is over the bar, in pixels: 0 when it is clear of it. */
  const over = () => page.evaluate(() => {
    const bar = document.querySelector('#say').getBoundingClientRect()
    return [...document.querySelectorAll('#dmdock .dmd-win, #dmdock .dmd-bubble')].map((one) => {
      const at = one.getBoundingClientRect()
      const across = at.right > bar.left && at.left < bar.right
      return across ? Math.max(0, Math.round(at.bottom - bar.top)) : 0
    })
  })
  const clear = async (name) => { const by = await until(async () => { const got = await over(); return got.every((one) => !one) ? got : null }, 3000) ?? await over(); check(name, by.length > 0 && by.every((one) => !one), JSON.stringify(by)) }
  for (const [width, height] of [[1440, 900], [1280, 800], [1024, 700]]) {
    await page.setViewportSize({ width, height })
    await wait(300)
    await clear(`${width} px: nothing of the dock over the bar of Messages`)
    await page.screenshot({ path: join(shots, `${width}.png`) })
  }
  // Two windows on a wide screen, the panel beside the conversation open and closed.
  const dana = await r.person('Dana', { width: 900, height: 700 })
  await r.befriend(dana, ada)
  await dana.page.evaluate((id) => window.__rooftop.home.say(id, 'bonjour'), ada.id)
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.click('#dmdock .dmd-bubble[title="Dana"]')
  for (const width of [1680, 1920, 2200, 2560]) {
    await page.setViewportSize({ width, height: 1000 })
    await until(() => page.evaluate(() => document.querySelectorAll('#dmdock .dmd-win').length === 2), 3000)
    for (const shown of [true, false, true]) {
      if ((await page.isVisible('#dminfo')) !== shown) await page.click('#dminfobtn')
      await wait(400)
      check(`${width} px: two windows, the panel ${shown ? 'open' : 'closed'}`, (await page.locator('#dmdock .dmd-win').count()) === 2 && (await page.isVisible('#dminfo')) === shown)
      await clear(`${width} px, two windows, the panel ${shown ? 'open' : 'closed'}: nothing over the bar`)
      await page.screenshot({ path: join(shots, `${width}-${shown ? 'panneau' : 'seul'}.png`) })
    }
  }
  await page.click('#dmdock .dmd-win[aria-label="Dana"] .dmd-close, #dmdock .dmd-win[aria-label="Dana"] [aria-label*="Ferm"]').catch(() => undefined)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.fill('#sayinput', 'une ligne\nune autre\nune autre\nune autre\nune autre')
  await wait(300)
  await clear('the bar grown by its words: still above it')
  await page.fill('#sayinput', '')
  // Without a bar on screen, at the bottom again.
  await wait(300)
  const low = await page.evaluate(() => {
    document.querySelector('#say').hidden = true
    return new Promise((done) => setTimeout(() => done(innerHeight - document.querySelector('#dmdock').getBoundingClientRect().bottom), 200))
  })
  check('no bar: the dock stands at the bottom', low === 42, String(low))
  // Talking in a voice room, in a narrower window: above the buttons of the call.
  await page.setViewportSize({ width: 1024, height: 700 })
  await page.click('#spacerail [data-space-slug="hub"]')
  await r.talk(ada)
  await page.locator('#contactbook .cb-cat ~ .cb-cat + .cb-room .cb-room-go').first().click()
  await wait(800)
  if (!(await page.isVisible('#dmdock .dmd-win'))) await page.click('#dmdock .dmd-bubble[title="Ben"]')
  await wait(500)
  const call = await page.evaluate(() => { const [dock, open] = ['#win .controls', '#dmdock .dmd-win'].map((one) => document.querySelector(one).getBoundingClientRect()); return { dock: [dock.left, dock.right, dock.top], open: [open.left, open.right, open.bottom], clear: open.left >= dock.right || open.bottom <= dock.top } })
  check('a voice room: the dock leaves the buttons of the call free', call.clear, JSON.stringify(call))
  await page.screenshot({ path: join(shots, 'voice.png') })
} finally {
  await r.close()
}
if (failures.length) { console.error(`\n${failures.length} failed: ${failures.join(', ')}`); process.exit(1) }
console.log('\nall good')
