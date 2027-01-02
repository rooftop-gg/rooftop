// A page over a room (Settings, Home), and back: on its last line when one was there, or on the line one was reading.
// WebKit scrolls the lines by itself when they are shown again, before the writing bar has its height: run it there too.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startRooftop({ serverEnv: { ROOFTOP_SAFETY_DISABLED: '1', ROOFTOP_REBOOT_COUNTDOWN_SEC: '0' } })
try {
  const ana = await r.person('Ana'), bob = await r.person('Bob', { width: 1440, height: 820 }), { page } = bob
  for (const one of [ana, bob]) await r.openChat(one, 'Lobby')
  const lobby = await ana.page.evaluate(() => window.__rooftop.net.channels.find((c) => c.kind === 'text' && c.name === 'Lobby').id)
  const say = (text) => ana.page.evaluate(([id, text]) => window.__rooftop.net.say(id, text), [lobby, text])
  const has = (text) => until(() => page.evaluate((text) => [...document.querySelectorAll('#lines .msgtext')].some((p) => p.textContent === text), text), 8000)
  for (let i = 1; i <= 44; i++) { await say(i % 3 ? `line ${i}` : `line ${i}\nand a second\nand a third`); if (i % 8 === 0) await wait(60) }
  await say('the last one'); await has('the last one'); await wait(400)

  /** How far the last line is, and the first line one can read, with its place. */
  const place = () => page.evaluate(() => {
    const box = document.querySelector('#lines'), top = box.getBoundingClientRect().top
    const first = [...box.querySelectorAll(':scope > p[data-message]')].find((p) => p.getBoundingClientRect().bottom > top + 4)
    return { under: Math.round(box.scrollHeight - box.scrollTop - box.clientHeight), first: Number(first?.dataset.message), at: Math.round((first?.getBoundingClientRect().top ?? 0) - top) }
  })
  const settled = async () => { await until(() => page.evaluate(() => document.querySelector('#lines').clientHeight > 0), 5000); await wait(350) }
  const settings = async () => { await page.click('#contactbook .udock-gear'); await until(() => page.isVisible('#settings'), 5000); await wait(120) }
  const leaveSettings = async () => { await page.click('#prefsclose'); await settled() }
  /** By hand, until the lines have stopped: each browser slides there at its own pace. */
  const wheel = async (dy) => {
    await page.hover('#lines'); await page.mouse.wheel(0, dy); await wait(200)
    for (let was = NaN, now = 0, i = 0; i < 20 && was !== now; i++) { was = now; await wait(150); now = await page.evaluate(() => document.querySelector('#lines').scrollTop) }
  }
  const atEnd = async (name) => { const p = await place(); check(name, p.under <= 2, JSON.stringify(p)) }

  await atEnd('the room opens on its last line')
  await settings(); await leaveSettings()
  await atEnd('Settings and back: still on the last line')
  await page.click('#spacerail .sr-home'); await until(() => page.isVisible('#homeview'), 5000); await wait(120)
  await page.click('#spacerail [data-space-slug="hub"]'); await settled()
  await atEnd('Home and back: still on the last line')

  // Bad timing: words come while the room is hidden, and one leaves and comes back without a pause.
  await settings(); await say('said meanwhile'); await until(() => page.evaluate((id) => window.__rooftop.net.log(id).messages.at(-1)?.text === 'said meanwhile', lobby), 8000)
  await leaveSettings(); await has('said meanwhile')
  await atEnd('words said meanwhile are on screen')
  for (let i = 0; i < 4; i++) { await page.click('#contactbook .udock-gear'); await page.click('#prefsclose') }
  await settled(); await atEnd('in and out four times in a row: still on the last line')

  // The reader's own scroll counts again as soon as the room is back.
  await wheel(-700)
  const up = await place()
  check('scrolled up by hand after coming back', up.under > 300, JSON.stringify(up))
  await settings(); await leaveSettings()
  const same = async (name) => { const p = await place(); check(name, p.first === up.first && Math.abs(p.at - up.at) <= 12, `${JSON.stringify(up)} -> ${JSON.stringify(p)}`) }
  await same('reading higher up, Settings and back: the same line is there')
  await settings(); await say('said while reading'); await wait(300); await leaveSettings()
  await same('and it stays there when words came meanwhile')
  // Firefox goes down one page at most for each turn of the wheel.
  for (let i = 0; i < 4; i++) await wheel(5000)
  await atEnd('down again by hand')
  await settings(); await leaveSettings(); await atEnd('and it is the last line that is kept from then on')

  // Rare: the window grows while the room is hidden.
  await settings(); await page.setViewportSize({ width: 1440, height: 1000 }); await wait(150); await leaveSettings()
  await atEnd('the window grew meanwhile: still on the last line')
  check('no error in the page', !bob.errors.length, bob.errors.join(' | ').slice(0, 200))
} finally { await r.close() }
if (failures.length) { console.log(`\n${failures.length} failed`); process.exit(1) }
console.log('\nback where you were')
process.exit(0)
