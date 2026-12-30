// What a small window does as Messages does it: its pins, the language of its answers, Escape, the GIFs, what is read
// (clients/web/app/chat/dm-dock.ts, pins-panel.ts, translate.ts, keys.ts). Chromium without GPU, nothing real reached:
// the translation and the GIFs are answered here. Build first: node tools/build-web.mjs web && bun tools/build-server.ts
import { createServer } from 'node:http'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const translator = createServer(async (req, res) => {
  const chunks = []
  for await (const one of req) chunks.push(one)
  const said = String(JSON.parse(Buffer.concat(chunks).toString('utf8')).messages?.[1]?.content ?? '')
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ choices: [{ message: { content: `[ES] ${said.slice(said.indexOf('\n') + 1)}` } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }))
})
await new Promise((done) => translator.listen(0, '127.0.0.1', done))
const pixel = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64')

const r = await startRooftop({ serverEnv: { ROOFTOP_KLIPY_KEY: 'test-only', ROOFTOP_TRANSLATE_URL: `http://127.0.0.1:${translator.address().port}/v1/chat/completions`, ROOFTOP_TRANSLATE_MODEL: 'test' } })
try {
  /** Whether the server says it has GIFs. */
  let gifs = true
  const context = async (one) => {
    await one.route('**/api/info*', async (route) => { const got = await route.fetch(); await route.fulfill({ response: got, json: { ...await got.json(), gifs } }) })
    await one.route('**/api/gifs*', (route) => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { gifs: [{ url: 'https://static.klipy.com/ii/a/400.gif', preview: 'https://static.klipy.com/ii/a/200.gif', width: 40, height: 20, title: 'Oui' }], more: false } }))
    await one.route('https://static.klipy.com/**', (route) => route.fulfill({ contentType: 'image/gif', body: pixel }))
  }
  const ada = await r.person('Ada', { width: 1440, height: 900 }, { context })
  const ben = await r.person('Ben', { width: 900, height: 700 })
  await r.befriend(ben, ada)
  const { page } = ada
  const box = '#dmdock .dmd-win[aria-label="Ben"]'
  const field = `${box} form textarea`
  const plus = `${box} .say-plus`
  const notes = (who, other) => who.page.evaluate((id) => window.__rooftop.home.talk(id).notes.map(({ id: n, text, reply, pinned }) => ({ id: n, text, reply: !!reply, pinned: !!pinned })), other.id)
  const writes = async (text) => {
    await ben.page.evaluate(([to, words]) => window.__rooftop.home.say(to, words), [ada.id, text])
    return until(async () => (await notes(ada, ben)).find((one) => one.text === text))
  }
  const first = await writes('à épingler')
  for (let n = 1; n <= 25; n += 1) await writes(`ligne ${n}`)
  await page.click('#dmdock .dmd-bubble[title="Ben"]')
  await page.waitForSelector(`${box} .lines > p[data-message]`)

  // ---- its pins: the line « … a épinglé un message » opens them all, from the small window
  await ben.page.evaluate(([who, id]) => window.__rooftop.home.pinDm(who, id, true), [ada.id, first.id])
  const allPins = page.locator(`${box} .lines .sysline-pin .sysline-link:not(.sysline-go)`).last()
  await allPins.click({ timeout: 8000 })
  await wait(900)
  check('« Voir tous les messages épinglés » opens them and they stay', await page.isVisible('.pinspop') && (await page.locator('.pinspop .pinsrow').count()) === 1)
  const pins = await page.locator('.pinspop').boundingBox()
  check('whole in the window', pins && pins.y >= 0 && pins.y + pins.height <= 900 && pins.x + pins.width <= 1440, JSON.stringify(pins))
  await page.click('.pinspop .pinsrow-go')
  await wait(900)
  check('« Aller » shows the message in the small window, without going to Messages', await page.isVisible(field) && await page.evaluate((sel) => {
    const lines = document.querySelector(sel)
    const at = [...lines.querySelectorAll('p[data-message]')].find((one) => one.textContent.includes('à épingler'))?.getBoundingClientRect()
    const all = lines.getBoundingClientRect()
    return !!at && at.top >= all.top - 2 && at.bottom <= all.bottom + 2
  }, `${box} .lines`))

  // ---- « Traduire ma réponse »: the language is kept for the conversation, one click is enough after that
  const translate = async () => { await page.click(plus); await page.click('[data-plus="translate"]') }
  await page.fill(field, 'bonjour')
  await translate()
  await page.fill('.trlang-search', 'Espa')
  await page.press('.trlang-search', 'Enter')
  check('the first time, a language is chosen', !!(await until(async () => (await page.inputValue(field)) === '[ES] bonjour', 8000)))
  await page.fill(field, 'merci')
  await translate()
  check('then one click translates, without choosing again', !!(await until(async () => (await page.inputValue(field)) === '[ES] merci', 8000)) && !(await page.isVisible('.trlang-search')))
  await page.click(`${box} .dmd-fold`)
  await page.click('#dmdock .dmd-bubble[title="Ben"]')
  await page.fill(field, 'encore')
  await translate()
  check('folded and opened again, it is still known', !!(await until(async () => (await page.inputValue(field)) === '[ES] encore', 8000)))
  await page.fill(field, '')

  // ---- Escape: what is open first, then the reply or the change, then the window when nothing is written
  const line = page.locator(`${box} .lines > p[data-message]`, { hasText: 'ligne 25' }).last()
  await page.fill(field, 'commencé')
  await line.hover()
  await page.locator(`${box} .linebar [data-reply]`).click()
  await page.click(plus)
  await page.keyboard.press('Escape')
  check('Escape closes the menu first', !(await page.isVisible('[data-plus]')) && await page.isVisible(`${box} .replybar`))
  await page.focus(field)
  await page.keyboard.press('Escape')
  check('then the reply', !(await page.isVisible(`${box} .replybar`)) && await page.isVisible(field))
  await page.keyboard.press('Escape')
  check('with words in its field, it stays open', await page.isVisible(field) && (await page.inputValue(field)) === 'commencé')
  await page.fill(field, '')
  await page.keyboard.press('Escape')
  check('with nothing written, it folds', !!(await until(async () => !(await page.isVisible(box)), 3000)) && await page.isVisible('#dmdock .dmd-bubble[title="Ben"]'))
  await page.click('#dmdock .dmd-bubble[title="Ben"]')
  await page.waitForSelector(field)
  await line.hover()
  await page.locator(`${box} .linebar [data-reply]`).click()
  await page.locator(`${box} .lines`).click({ position: { x: 5, y: 150 } })
  await page.evaluate(() => document.activeElement?.blur())
  await page.keyboard.press('Escape')
  check('with the keyboard nowhere, the window last touched: its reply first', await page.isVisible(field) && !(await page.isVisible(`${box} .replybar`)))

  // ---- the GIFs: offered where the server has them
  const offersGif = async (on) => {
    await on.click(`${box} .say-emoji`)
    await on.waitForSelector('#board')
    const seen = [await on.isVisible(`${box} .say-gif`), await on.isVisible('#board [data-board="gif"]')]
    await on.keyboard.press('Escape')
    return seen[0] === seen[1] ? seen[0] : null
  }
  const openGifs = () => page.click(`${box} .say-gif`)
  check('a server with GIFs offers them', await offersGif(page))

  // ---- a GIF chosen while answering goes with the answer
  await line.hover()
  await page.locator(`${box} .linebar [data-reply]`).click()
  await openGifs()
  await page.locator('.gifgrid button').first().click({ timeout: 8000 })
  const gif = await until(async () => (await notes(ben, ada)).find((one) => one.text.includes('klipy')), 8000)
  check('the GIF carries the reply, and the reply is done', gif?.reply === true && !(await page.isVisible(`${box} .replybar`)), JSON.stringify(gif))

  // ---- a message is read once seen at the bottom, not because its window is open
  const unread = () => page.evaluate((id) => window.__rooftop.home.friends.get(id)?.unread ?? 0, ben.id)
  // The GIF just sent has brought the window to its end: only then does one go up, as a hand would.
  await page.waitForSelector(`${box} .lines > p.pending`, { state: 'detached' })
  await wait(500)
  await page.hover(`${box} .lines`)
  await page.mouse.wheel(0, -4000)
  await wait(500)
  await writes('pas encore vu')
  await wait(900)
  check('scrolled up, what comes stays unread', (await unread()) > 0, String(await unread()))
  await page.evaluate((sel) => { const one = document.querySelector(sel); one.scrollTop = one.scrollHeight }, `${box} .lines`)
  check('seen at the bottom, it is read', !!(await until(async () => (await unread()) === 0, 5000)), String(await unread()))

  // Someone else, on a server without them.
  gifs = false
  const cyd = await r.person('Cyd', { width: 1440, height: 900 }, { context })
  await r.befriend(ben, cyd)
  await ben.page.evaluate((to) => window.__rooftop.home.say(to, 'bonjour Cyd'), cyd.id)
  await cyd.page.click('#dmdock .dmd-bubble[title="Ben"]')
  await cyd.page.waitForSelector(field)
  check('a server without GIFs offers none', !(await offersGif(cyd.page)))
  for (const one of r.people) check(`${one.name}: no page error`, !one.errors.length, one.errors.join(' | '))
} finally {
  await r.close()
  translator.close()
}
if (failures.length) { console.error(`\n${failures.length} failed: ${failures.join(', ')}`); process.exit(1) }
console.log('\nall good')
