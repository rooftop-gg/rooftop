// The bar one writes in, the same on every screen (clients/web/app/chat/bar.ts): its buttons and their order in Messages,
// a group, a bubble, a room's text, a private call and a phone; one line or two by its own
// width; the three buttons of one board; « + »; the chips; Enter sends. Chromium without GPU, nothing real reached.
// Pictures go to dist/shots/bar. Build first: node tools/build-web.mjs web && bun tools/build-server.ts
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { cardsGone, startRooftop, until, wait } from './harness.mjs'

const shots = process.env.ROOFTOP_SHOTS ?? join(new URL('..', import.meta.url).pathname, 'dist', 'shots', 'bar')
mkdirSync(shots, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const same = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got))

/** In reading order: the « + », the words, then the buttons. */
const TALK = ['plus', 'field', 'gif', 'emoji', 'sound', 'wizz', 'mic']
const ROOM = TALK.filter((one) => one !== 'wizz')
const pixel = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64')

const r = await startRooftop({ serverEnv: { ROOFTOP_KLIPY_KEY: 'test-only', ROOFTOP_TRANSLATE_URL: 'http://127.0.0.1:9/v1/chat/completions', ROOFTOP_TRANSLATE_MODEL: 'test' } })
try {
  /** Whether the server says it has GIFs. */
  const context = (gifs) => async (one) => {
    await one.route('**/api/info*', async (route) => { const got = await route.fetch(); await route.fulfill({ response: got, json: { ...await got.json(), gifs } }) })
    await one.route('**/api/gifs*', (route) => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { gifs: [{ url: 'https://static.klipy.com/ii/a/400.gif', preview: 'https://static.klipy.com/ii/a/200.gif', width: 40, height: 20, title: 'Oui' }], more: false } }))
    await one.route('https://static.klipy.com/**', (route) => route.fulfill({ contentType: 'image/gif', body: pixel }))
  }
  const ada = await r.person('Ada', { width: 1440, height: 900 }, { context: context(true) })
  const ben = await r.person('Ben', { width: 1000, height: 700 }, { context: context(false) })
  const phone = await r.person('Cyd', { width: 390, height: 844 }, { context: context(true), hasTouch: true, isMobile: true })
  await r.befriend(ben, ada)
  await r.befriend(ben, phone)
  const { page } = ada
  for (const one of [ada, ben, phone]) one.page.setDefaultTimeout(10_000)
  const says = (from, to, words) => from.page.evaluate(([id, text]) => window.__rooftop.home.say(id, text), [to, words])
  const shot = async (name, on = page) => { if (on === page) { await page.mouse.move(400, 500); await wait(300) } return on.screenshot({ path: join(shots, `site-${name}.png`) }) }
  /** The bar as it is drawn: its width, what it shows in reading order (line by line), and on how many lines. */
  const bar = (at, on = page) => on.evaluate((sel) => {
    const form = document.querySelector(sel)
    const seen = [...form.querySelectorAll('.say-row > *')].filter((one) => one.checkVisibility()).map((one) => ({ name: /say-(\w+)/.exec(one.className)[1], box: one.getBoundingClientRect() }))
    const line = ({ box }) => Math.round((box.y + box.height / 2) / 20)
    const order = seen.toSorted((a, b) => a.box.x - b.box.x)
    const field = seen.find((one) => one.name === 'field')
    return { width: Math.round(form.getBoundingClientRect().width), names: order.map((one) => one.name), above: seen.some((one) => line(one) > line(field)), sizes: Object.fromEntries(seen.map(({ name, box }) => [name, `${Math.round(box.width)}x${Math.round(box.height)}`])), title: seen.every(({ name }) => name === 'field' || name === 'chips' || form.querySelector(`.say-${name}`).title) }
  }, at)
  /** On two lines the field, as wide as the bar, starts with « + »: the order is the same, said without it. */
  const without = (all) => all.filter((one) => one !== 'field')
  const drawn = async (name, at, want, wide) => {
    const got = await bar(at)
    same(`${name}: ${want.join(', ')}`, without(got.names), without(want))
    check(`${name}: ${wide ? 'on one line' : 'the words over their buttons'}, by its own ${got.width} px`, got.width >= 560 === wide && got.above === !wide, JSON.stringify(got))
    same(`${name}: the size of its buttons`, [got.sizes.plus, got.sizes.emoji, got.sizes.mic], wide ? ['34x34', '34x34', '30x30'] : ['30x30', '30x30', '30x30'])
    check(`${name}: every button says what it does`, got.title)
    check(`${name}: no Send button, Enter sends`, !(await page.isVisible(`${at} .say-send`)))
  }

  // ---- the same bar on every screen
  await says(ben, ada.id, 'Tu passes ce soir ?')
  await page.waitForSelector('#dmdock .dmd-bubble[title="Ben"]')
  await page.click('#dmdock .dmd-bubble[title="Ben"]')
  const small = '#dmdock .dmd-win[aria-label="Ben"]'
  const inBubble = `${small} .say`
  await page.waitForSelector(`${small} .lines > p[data-message]`)
  await says(ada, ben.id, 'Oui, vers 21 h')
  await page.waitForSelector(`${small} .lines > p:has-text("Oui, vers 21 h")`)
  await cardsGone(page)
  await drawn('a bubble', inBubble, TALK, false)
  await shot('bulle')
  await r.openChat(ada)
  await drawn('a room\'s text', '#say', without(ROOM).filter((one) => one !== 'sound'), true)
  await page.click('#say .say-emoji')
  check('a room\'s text, talking nowhere: no sound to play, neither button nor tab', await page.isHidden('#board [data-board="sound"]') && await page.isHidden('#say .say-sound'))
  await page.keyboard.press('Escape')
  await page.fill('#sayinput', 'Salut tout le monde')
  await page.press('#sayinput', 'Enter')
  await wait(500)
  await page.click(`${small} .dmd-fold`)
  await shot('serveur')
  const talk = async (name) => { await page.click('#spacerail .sr-dm'); await page.locator('#contactbook .cb-friend-go', { hasText: name }).first().click(); await wait(400) }
  await talk('Ben')
  await drawn('Messages', '#say', TALK, true)
  await shot('messages')
  await page.setViewportSize({ width: 900, height: 900 })
  await wait(500)
  const tight = await bar('#say')
  await drawn('Messages in a narrower window', '#say', TALK, tight.width >= 560)
  await page.setViewportSize({ width: 1440, height: 900 })

  // ---- three buttons, one board
  const board = () => page.evaluate(() => { const one = document.querySelector('#board'); return one.hidden ? null : one.querySelector('[data-board].on')?.dataset.board })
  const lit = (at) => page.evaluate((sel) => [...document.querySelectorAll(`${sel} .say-row > .b[aria-expanded="true"]`)].map((one) => /say-(\w+)/.exec(one.className)[1]).join(), at)
  for (const [where, at] of [['Messages', '#say'], ['a bubble', inBubble]]) {
    if (at === inBubble) { await r.openChat(ada); await says(ben, ada.id, 'Et demain ?'); await page.click('#dmdock .dmd-bubble[title="Ben"]') }
    const places = []
    for (const mode of ['gif', 'emoji', 'sound']) {
      await page.click(`${at} .say-${mode}`)
      await wait(250)
      const back = await page.locator(`${at} .say-${mode}`).evaluate((one) => getComputedStyle(one).backgroundColor)
      check(`${where}: ${mode} opens the board on its tab, and is marked`, back !== 'rgba(0, 0, 0, 0)' && (await board()) === mode && (await lit(at)) === mode, `${await board()} ${await lit(at)}`)
      const box = await page.locator('#board').boundingBox()
      places.push(`${Math.round(box.x + box.width)} ${Math.round(box.y + box.height)}`)
      check(`${where}: ${mode}, over the bar and inside the window`, box.x >= 0 && box.y >= 0 && box.x + box.width <= 1440 && box.y + box.height <= (await page.locator(at).boundingBox()).y + 1, JSON.stringify(box))
      if (mode === 'emoji' && at === '#say') await shot('panneau')
    }
    check(`${where}: the three open it at the same place`, new Set(places).size === 1, places.join(' | '))
    await page.click('#board [data-board="emoji"]')
    check(`${where}: a tab pressed marks its button`, (await lit(at)) === 'emoji', await lit(at))
    await page.click(`${at} .say-emoji`)
    check(`${where}: the button of the open tab closes it, and one writes`, (await board()) === null && (await lit(at)) === '' && await page.evaluate((sel) => document.activeElement === document.querySelector(`${sel} textarea`), at))
  }

  // ---- « + », then what it turns on
  const items = () => page.locator('#menu [data-plus]').evaluateAll((all) => all.map((one) => one.dataset.plus))
  await talk('Ben')
  await page.click('#say .say-plus')
  same('« + »: a file, the writing style, the answer translated', await items(), ['file', 'style', 'translate'])
  check('« + » is marked while its menu is open', (await page.getAttribute('#say .say-plus', 'aria-expanded')) === 'true')
  await wait(300)
  await shot('plus-ouvert')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Escape')
  check('Escape puts it away', !(await page.isVisible('#menu')) && (await page.getAttribute('#say .say-plus', 'aria-expanded')) === 'false')
  await page.click('#say .say-plus')
  await page.click('#menu [data-plus="style"]')
  await page.locator('.stylepop-chips button', { hasText: /Dégradé/ }).click()
  check('a style on: the chip « Aa »', (await page.textContent('#say .say-chip-style .say-chip-go')) === 'Aa')
  await page.keyboard.press('Escape')
  await page.click('#say .say-plus')
  await page.click('#menu [data-plus="translate"]')
  await page.fill('.trlang-search', 'English')
  await page.press('.trlang-search', 'Enter')
  check('a language on: the chip « EN »', !!(await until(async () => (await page.textContent('#say .say-chip-lang .say-chip-go')) === 'EN', 3000)))
  await page.fill('#sayinput', 'on y va ?')
  await wait(400)
  await drawn('Messages with its chips', '#say', ['plus', 'field', 'chips', ...without(TALK).slice(1)], true)
  await shot('pastilles')
  await page.fill('#sayinput', '')
  await page.click('#say .say-chip-style .say-chip-go')
  check('the chip « Aa » sets the style', await page.isVisible('.stylepop-chips'))
  await page.keyboard.press('Escape')
  await page.click('#say .say-chip-lang', { button: 'right' })
  check('a right click on « EN » changes the language', await page.isVisible('.trlang-search'))
  await page.keyboard.press('Escape')
  await r.openChat(ada)
  check('the style is everywhere, the language in its conversation', await page.isVisible('#say .say-chip-style') && !(await page.isVisible('#say .say-chip-lang')))
  await says(ben, ada.id, 'Alors ?')
  if (!(await page.isVisible(small))) await page.click('#dmdock .dmd-bubble[title="Ben"]')
  await wait(300)
  const over = await page.evaluate((sel) => { const [chips, field] = ['.say-chips', '.say-field'].map((one) => document.querySelector(`${sel} ${one}`).getBoundingClientRect()); return chips.bottom <= field.top }, inBubble)
  check('in a bubble, the chips over the words', over)
  await page.screenshot({ path: join(shots, 'bulle-pastilles.png') })
  await page.click(`${inBubble} .say-chip-lang .say-chip-x`)
  await page.click(`${inBubble} .say-chip-style .say-chip-x`)
  check('their crosses take them off, here and in Messages', !(await page.isVisible('.say-chip')))

  // ---- Enter sends a file alone
  for (const [where, at] of [['a bubble', small], ['Messages', '#talk']]) {
    if (at === '#talk') await talk('Ben')
    const bin = `${at} .say`
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click(`${bin} .say-plus`).then(() => page.click('#menu [data-plus="file"]'))])
    await chooser.setFiles({ name: `${at.length}.txt`, mimeType: 'text/plain', buffer: Buffer.from(`un mot ${at}`) })
    await page.waitForSelector(`${at} .tray .tile`)
    await page.click(`${bin} textarea`)
    await page.keyboard.press('Enter')
    check(`${where}: Enter sends a file without a word`, !!(await until(() => ben.page.evaluate(([id, name]) => window.__rooftop.home.talk(id).notes.some((n) => n.files?.some((f) => f.name === name)), [ada.id, `${at.length}.txt`]), 15_000)))
  }

  // ---- a server without GIFs: neither the button nor the tab, and no hole
  await ben.page.click('#spacerail .sr-dm')
  await ben.page.locator('#contactbook .cb-friend-go', { hasText: 'Ada' }).first().click()
  await wait(300)
  const bare = await bar('#say', ben.page)
  same('no GIF on the server: no button', without(bare.names), without(TALK).filter((one) => one !== 'gif'))
  await ben.page.click('#say .say-emoji')
  check('no GIF on the server: no tab', await ben.page.isHidden('#board [data-board="gif"]') && await ben.page.isVisible('#board [data-board="sound"]'))
  await ben.page.keyboard.press('Escape')

  // ---- a group, a private call, a room's text while one talks
  await r.befriend(ada, phone)
  await ben.page.evaluate(([a, c]) => window.__rooftop.home.group(a, [c], 'Trio'), [ada.id, phone.id])
  await until(() => page.evaluate(() => window.__rooftop.home.groups.size > 0), 8000)
  await talk('Trio')
  await drawn('a group', '#say', TALK, true)
  await talk('Ben')
  await page.click('#call')
  await until(() => page.evaluate(() => document.querySelector('#win').classList.contains('call-stage')), 10_000)
  await cardsGone(page)
  await drawn('a private call', '#say', TALK, false)
  await shot('appel')
  await page.evaluate(() => document.querySelector('#leave').click())
  await r.talk(ada)
  await r.openChat(ada)
  await drawn('a room\'s text, talking in its server: the sounds too', '#say', ROOM, true)
  await page.locator('#contactbook .cb-cat ~ .cb-cat + .cb-room .cb-room-go').first().click()
  await wait(500)
  check('a voice room shows no text, so no bar', await page.isHidden('#say'))
  await page.evaluate(() => document.querySelector('#leave').click())

  // ---- a phone: one line, the emojis in the field, Send once something is written
  const { page: tel } = phone
  await says(ben, phone.id, 'Tu passes ce soir ?')
  await tel.click('#mobtab-msgs')
  await tel.locator('#friends .knownrow.friend', { hasText: 'Ben' }).first().click()
  await tel.waitForSelector('#sayinput', { state: 'visible' })
  await cardsGone(tel)
  const idle = await bar('#say', tel)
  same('a phone: « + », the words with the emojis, the wizz, the voice message', idle.names, ['plus', 'field', 'emoji', 'wizz', 'mic'])
  check('a phone: on one line', !idle.above, JSON.stringify(idle))
  await shot('telephone', tel)
  await tel.click('#say .say-emoji')
  check('a phone: the GIFs and the sounds are the tabs beside the emojis', await tel.isVisible('#board [data-board="gif"]') && await tel.isVisible('#board [data-board="sound"]'))
  await wait(400)
  await tel.screenshot({ path: join(shots, 'telephone-panneau.png') })
  await tel.click('#say .say-emoji').catch(() => tel.keyboard.press('Escape'))
  await tel.fill('#sayinput', 'une ligne')
  await tel.press('#sayinput', 'Enter')
  await tel.keyboard.type('puis une autre')
  await wait(300)
  same('a phone, with words: Send in place of the wizz and the voice message', (await bar('#say', tel)).names, ['plus', 'field', 'emoji', 'send'])
  await tel.screenshot({ path: join(shots, 'telephone-ecrit.png') })
  check('a phone: Enter starts a new line', (await tel.inputValue('#sayinput')) === 'une ligne\npuis une autre')
  await tel.click('#say .say-send')
  check('a phone: Send sends', !!(await until(() => ben.page.evaluate((id) => window.__rooftop.home.talk(id).notes.some((n) => n.text.includes('puis une autre')), phone.id), 8000)))
  for (const one of r.people) check(`${one.name}: no page error`, !one.errors.length, one.errors.join(' | '))
} finally {
  await r.close()
}
if (failures.length) { console.log(`\n${failures.length} failed`); process.exit(1) }
console.log('\nall ok')
