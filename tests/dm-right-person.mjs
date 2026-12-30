// Nothing goes to anyone but the person of the screen one wrote or clicked on, and nothing leaves without a press of
// Enter in the bar (clients/web/app/keys.ts, chat/dm-dock.ts, chat/emoji-board.ts, chat/bar.ts).
// Chromium without GPU, nothing real reached. Build first: node tools/build-web.mjs web && bun tools/build-server.ts
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
/** The words asked to be translated. */
const asked = []
const pixel = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')

const r = await startRooftop({ serverEnv: { ROOFTOP_KLIPY_KEY: 'test-only' } })
try {
  const context = async (one) => {
    // Its lines to the servers, to cut them as a network does.
    await one.addInitScript(() => {
      const Line = window.WebSocket
      window.lines = new Set()
      window.cut = false
      window.WebSocket = class extends Line {
        constructor(url, ...rest) { super(window.cut ? 'ws://127.0.0.1:9' : url, ...rest); window.lines.add(this) }
      }
    })
    await one.route('**/api/info*', async (route) => { const got = await route.fetch(); await route.fulfill({ response: got, json: { ...await got.json(), gifs: true, translate: true } }) })
    await one.route('**/api/translate', (route) => { const { text } = route.request().postDataJSON(); asked.push(text); return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { text: `[traduit] ${text}` } }) })
    await one.route('**/api/gifs*', (route) => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { gifs: [{ url: 'https://static.klipy.com/ii/a/400.gif', preview: 'https://static.klipy.com/ii/a/200.gif', width: 40, height: 20, title: 'Oui' }], more: false } }))
    await one.route('https://static.klipy.com/**', (route) => route.fulfill({ contentType: 'image/gif', body: pixel }))
  }
  // The first one runs the server.
  const ben = await r.person('Ben', { width: 900, height: 700 })
  const ada = await r.person('Ada', { width: 1440, height: 900 }, { context })
  const cyd = await r.person('Cyd', { width: 900, height: 700 })
  for (const one of [ben, cyd]) await r.befriend(one, ada)
  const { page } = ada
  page.setDefaultTimeout(8000)
  const box = '#dmdock .dmd-win[aria-label="Ben"]'
  const field = `${box} form textarea`
  const says = async (who, text) => {
    await who.page.evaluate(([to, words]) => window.__rooftop.home.say(to, words), [ada.id, text])
    await until(() => page.evaluate(([id, words]) => window.__rooftop.home.friends.get(id)?.unread >= 0 && window.__rooftop.home.talk(id).notes.some((one) => one.text === words), [who.id, text]), 2000).catch(() => undefined)
  }
  /** What Ada sent to this person. */
  const got = (who) => who.page.evaluate(([id, me]) => window.__rooftop.home.talk(id).notes.filter((one) => one.from !== me).map((one) => one.text || (one.files?.length ? 'a file' : one.sound ? 'a sound' : '')), [ada.id, who.id])
  const nothing = async (who, words) => { await wait(900); return !(await got(who)).some((one) => one.includes(words)) }
  const inField = (sel) => page.evaluate((at) => document.activeElement === document.querySelector(at), sel)
  const talk = async (name) => { await page.click('#spacerail .sr-dm'); await page.locator('#contactbook .cb-friend-go', { hasText: name }).first().click(); await page.waitForFunction((who) => document.querySelector('#talk').checkVisibility() && document.querySelector('#talkhead, .talkhead')?.textContent.includes(who), name) }
  const unread = () => page.evaluate((id) => window.__rooftop.home.friends.get(id)?.unread ?? 0, ben.id)
  for (const one of [ben, cyd]) await one.page.evaluate((id) => window.__rooftop.home.open(id), ada.id)

  // ---- 2. a click on the first line of what just came, a room being shown
  await r.openChat(ada)
  await page.click('#sayinput')
  await says(ben, 'tu es là ?')
  await page.waitForSelector('#dmdock .dmd-tip')
  // In one go: what is typed right after the click must not wait for the next picture.
  const after = await page.evaluate((at) => { document.querySelector('#dmdock .dmd-tip').click(); return document.activeElement === document.querySelector(at) }, field)
  check('the first line pressed: the keyboard is in the window at once', after)
  await page.waitForSelector(field)
  await page.keyboard.type('oui')
  check('and what is typed goes there, not to the room', (await page.inputValue(field)) === 'oui' && (await page.inputValue('#sayinput')) === '', `${await page.inputValue(field)} | ${await page.inputValue('#sayinput')}`)
  await page.evaluate(() => document.activeElement.blur())
  await page.keyboard.type('!')
  check('with the keyboard nowhere either', (await page.inputValue(field)).includes('!') && (await page.inputValue('#sayinput')) === '')

  // ---- 6. a short conversation is read as soon as its window shows it
  check('a short conversation shown is read', !!(await until(async () => (await unread()) === 0, 4000).catch(() => false)))
  await says(ben, 'je suis en bas')
  check('and what comes in it', !!(await until(async () => (await unread()) === 0, 4000).catch(() => false)), String(await unread()))

  // ---- 1. a draft in a small window, then Enter in another field, and with the keyboard nowhere
  await page.fill(field, 'brouillon pour Ben')
  await page.click(`${box} .lines`, { position: { x: 5, y: 60 } })
  const elsewhere = async (name, sel) => {
    await page.waitForSelector(sel, { state: 'visible' })
    await page.click(sel)
    await page.keyboard.type('zz')
    await page.keyboard.press('Enter')
    check(`Enter in ${name}: the draft stays`, await nothing(ben, 'brouillon') && (await page.inputValue(field)) === 'brouillon pour Ben')
    await page.fill(sel, '')
  }
  await page.keyboard.press('Control+f')
  await elsewhere('the message search', '.searchpop .searchfield')
  await page.keyboard.press('Escape')
  await page.click('#spacerail .sr-dm')
  await elsewhere('the search of friends', '.friendfind input')
  await page.locator('.udock-gear:visible').first().click()
  await elsewhere('the search of the settings', '#settings-search-input')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await until(async () => !(await page.isVisible('#settings-search-input')), 4000)
  await page.click(`${box} .lines`, { position: { x: 5, y: 60 } })
  await page.evaluate(() => {
    document.activeElement?.blur()
    const data = new DataTransfer()
    data.items.add(new File(['x'], 'pour-ben.txt', { type: 'text/plain' }))
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await page.waitForSelector(`${box} .tray .tile`)
  await page.evaluate(() => document.activeElement?.blur())
  await page.keyboard.press('Enter')
  check('Enter with the keyboard nowhere sends nothing: it goes back to the bar', await nothing(ben, 'brouillon') && await inField(field))
  await page.click(`${box} .tray [data-unstage]`)
  await page.fill(field, '')

  // ---- 5. Escape
  await page.evaluate((sel) => { document.activeElement?.blur(); getSelection().selectAllChildren(document.querySelector(`${sel} .lines > p[data-message]`)) }, box)
  await page.keyboard.press('Escape')
  check('Escape with words selected lets them go, and folds nothing', await page.isVisible(field) && await page.evaluate(() => getSelection().isCollapsed))
  await page.focus('.friendfind input')
  await page.keyboard.press('Escape')
  check('Escape in another field folds nothing', await page.isVisible(field))

  // ---- 7. the board put away: one writes again where it was opened from
  for (const [name, bar, line] of [['a small window', `${box} .say`, field], ['Messages', '#say', '#sayinput']]) {
    if (bar === '#say') await talk('Cyd')
    for (const mode of ['gif', 'emoji', 'sound']) {
      await page.click(`${bar} .say-${mode}`)
      await page.waitForSelector('#board')
      await page.keyboard.press('Escape')
      check(`${name}: ${mode} closed with Escape, one writes again`, await inField(line))
    }
    await page.click(`${bar} .say-emoji`)
    // On the page itself: the board covers most of a small window.
    await page.mouse.click(700, 420)
    await wait(100)
    check(`${name}: closed with a press beside it, one writes again`, await page.isHidden('#board') && await inField(line))
    await page.click(`${bar} .say-emoji`)
    await page.locator('#board [data-emoji]').first().click()
    check(`${name}: an emoji chosen, one writes again`, await inField(line) && (await page.inputValue(line)) !== '')
    await page.fill(line, '')
    await page.click(`${bar} .say-gif`)
    await page.locator('.gifgrid button').first().click()
    check(`${name}: a GIF chosen, one writes again`, await inField(line))
    await wait(500)
    await page.click(`${bar} .say-sound`)
    await page.locator('#board [data-box]').first().click()
    check(`${name}: a sound chosen, one writes again`, await inField(line))
    await page.keyboard.press('Escape')
    await page.click(`${bar} .say-plus`)
    await page.keyboard.press('Escape')
    check(`${name}: « + » closed with Escape, one writes again`, await page.isHidden('#menu') && await inField(line))
    await page.click(`${bar} .say-plus`)
    await page.click('#menu [data-plus="style"]')
    await page.waitForSelector('#menu.stylemenu')
    await page.keyboard.press('Escape')
    check(`${name}: the writing style closed with Escape, one writes again`, await page.isHidden('#menu') && await inField(line))
  }
  await page.click(`${box} .say-emoji`)
  await page.click('#sayinput', { position: { x: 20, y: 10 } })
  await wait(100)
  check('closed with a press in another bar: that one keeps the keyboard', await inField('#sayinput'))

  // ---- 3. the board of Messages, then another conversation
  for (const mode of ['gif', 'emoji', 'sound']) {
    await talk('Cyd')
    await page.click(`#say .say-${mode}`)
    await page.waitForSelector('#board')
    const before = await got(ben)
    // As a link, a notification or the history would do it, without a press beside the board; its choice is pressed in the same breath.
    const left = await page.evaluate(() => {
      const row = [...document.querySelectorAll('#contactbook .cb-friend-go')].find((one) => one.textContent.includes('Ben'))
      const pick = document.querySelector('.gifgrid button, #board [data-emoji], #board [data-box]')
      row.click()
      pick?.click()
      return !!pick
    })
    await wait(900)
    check(`${mode}: the board closes with its conversation, and what it held goes nowhere`, left && await page.isHidden('#board') && (await got(ben)).length === before.length && (await page.inputValue('#sayinput')) === '', JSON.stringify([left, await page.isHidden('#board'), await page.inputValue('#sayinput'), (await got(ben)).slice(before.length)]))
  }
  await talk('Cyd')
  /** Another conversation in Messages, as a link or a notification opens it: nothing is pressed beside a menu, which would close it. */
  const taken = async (name) => {
    await page.evaluate((who) => [...document.querySelectorAll('#contactbook .cb-friend-go')].find((one) => one.textContent.includes(who)).dispatchEvent(new MouseEvent('click')), name)
    await page.waitForFunction((who) => document.querySelector('#talkhead, .talkhead')?.textContent.includes(who), name)
    await wait(200)
  }
  await page.click('#say .say-plus')
  await page.waitForSelector('#menu [data-plus]')
  await taken('Ben')
  check('« + » closes with its conversation', !(await page.isVisible('#menu [data-plus]')))

  // The languages opened for one conversation, another one on screen since: nothing written there is translated.
  await page.fill('#sayinput', 'pour Ben')
  await talk('Cyd')
  await page.fill('#sayinput', 'pour Cyd')
  await page.click('#say .say-plus')
  await page.click('#menu [data-plus="translate"]')
  await page.waitForSelector('#menu .trlang-search')
  await taken('Ben')
  if (await page.isVisible('#menu .trlang-search')) await page.locator('#menu .trlang-item').first().click()
  await wait(800)
  check('a language chosen for another conversation than the one on screen: its words stay', (await page.inputValue('#sayinput')) === 'pour Ben' && !asked.includes('pour Ben'), JSON.stringify([await page.inputValue('#sayinput'), asked]))
  await talk('Cyd')
  // Off the screen when the language was chosen: they stayed too, and go once asked for here.
  check('and so do those it was opened for', (await page.inputValue('#sayinput')) === 'pour Cyd' && !asked.length, JSON.stringify([await page.inputValue('#sayinput'), asked]))
  await page.click('#say .say-plus')
  await page.click('#menu [data-plus="translate"]')
  check('the language was kept for that conversation', !!(await until(async () => (await page.inputValue('#sayinput')) === '[traduit] pour Cyd', 4000)), await page.inputValue('#sayinput'))
  await page.fill('#sayinput', '')
  await talk('Ben')
  await page.fill('#sayinput', '')

  // ---- the board opened from the block of a call: its sounds only, nothing for the conversation kept behind
  await talk('Cyd')
  await r.talk(ada)
  for (const place of ['a room', 'the home']) {
    if (place === 'the home') { await talk('Cyd'); await page.click('#spacerail .sr-home') }
    await page.locator('#docksound:visible, .udock-sfx:visible').first().click()
    await page.waitForSelector('#board')
    const before = [await got(ben), await got(cyd)]
    const tabs = await page.locator('#board [data-board]:visible').evaluateAll((all) => all.map((one) => one.dataset.board).join())
    // Even asked for behind its back, the other two do not come.
    await page.evaluate(() => { document.querySelector('#board [data-board="gif"]').click(); document.querySelector('.gifgrid button')?.click() })
    await wait(700)
    await page.evaluate(() => { document.querySelector('.gifgrid button, #board [data-emoji]')?.click() })
    if (await page.isVisible('#board [data-box]')) await page.locator('#board [data-box]').first().click()
    await wait(900)
    const now = [await got(ben), await got(cyd)]
    check(`from a call, over ${place}: the soundbox only`, tabs === 'sound' && !(await page.locator('.gifgrid button, #board [data-emoji]').count()), tabs)
    check(`from a call, over ${place}: nothing leaves for a conversation`, JSON.stringify(now) === JSON.stringify(before) && (await page.inputValue('#sayinput')) === '', JSON.stringify([before, now, await page.inputValue('#sayinput')]))
    await page.keyboard.press('Escape')
  }
  // Its bar gone from the screen with the board still open: what is chosen goes nowhere.
  await talk('Cyd')
  await page.click('#say .say-gif')
  await page.waitForSelector('.gifgrid button')
  const kept = await got(cyd)
  await page.evaluate(() => { document.querySelector('#say').style.visibility = 'hidden'; document.querySelector('.gifgrid button').click() })
  await wait(900)
  check('the bar no longer on screen: a GIF chosen goes nowhere', JSON.stringify(await got(cyd)) === JSON.stringify(kept) && await page.isHidden('#board'))
  await page.evaluate(() => { document.querySelector('#say').style.visibility = '' })
  await page.evaluate(() => window.__rooftop.voice.leave())

  // ---- 4. the screen changes under one who writes in a small window
  await talk('Cyd')
  await says(ben, 'encore moi')
  if (!(await page.isVisible(field))) await page.click('#dmdock .dmd-bubble[title="Ben"]')
  await ben.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Autre salle', kind: 'voice', ephemeral: false }))
  await until(() => page.evaluate(() => window.__rooftop.net.channels.some((one) => one.name === 'Autre salle')))
  await r.talk(ada)
  await page.click(field)
  await page.keyboard.type('je suis ')
  const [self, from] = await page.evaluate(() => [window.__rooftop.net.me, window.__rooftop.voice.channel])
  const to = await ben.page.evaluate((member) => { const { net } = window.__rooftop; const room = net.channels.find((one) => one.name === 'Autre salle').id; net.send({ t: 'move', member, channel: room }); return room }, self)
  const moved = await until(() => page.evaluate((room) => window.__rooftop.voice.channel === room, to), 6000).catch(() => false)
  check('moved to another room', from !== to && !!moved, `${from} > ${to}`)
  await page.keyboard.type('là')
  check('moved to another room, one still writes in the small window', await inField(field) && (await page.inputValue(field)) === 'je suis là', await page.inputValue(field))
  await page.evaluate(() => window.__rooftop.voice.leave?.())
  await wait(500)
  check('out of the call, too', await inField(field))
  await wait(300)
  await page.keyboard.type(' !')
  check('and what is typed never reached another bar', (await page.inputValue(field)).endsWith('!') && (await page.inputValue('#sayinput')) === '', JSON.stringify([await page.inputValue(field), await page.inputValue('#sayinput')]))

  // ---- 6. gone up in a window, then the network comes back
  await page.fill(field, '')
  for (let n = 1; n <= 30; n += 1) await says(ben, `ligne ${n}`)
  await wait(500)
  await page.hover(`${box} .lines`)
  await page.mouse.wheel(0, -500)
  await wait(400)
  await page.focus(field)
  const far = () => page.evaluate((sel) => { const one = document.querySelector(`${sel} .lines`); return Math.round(one.scrollHeight - one.scrollTop - one.clientHeight) }, box)
  await page.evaluate(() => { window.cut = true; for (const one of window.lines) one.close() })
  await says(ben, 'pendant la coupure')
  await wait(300)
  await page.evaluate(() => { window.cut = false })
  await until(() => page.evaluate((id) => window.__rooftop.home.talkSynced(id) && window.__rooftop.home.talk(id).notes.some((one) => one.text === 'pendant la coupure'), ben.id), 20_000)
  await wait(900)
  check('gone up, then back on the network: what came stays unread', (await unread()) > 0 && (await far()) > 100, `${await unread()} unread, ${await far()} px`)
  check('and one still writes in the small window', await inField(field))
  await says(ben, 'et après')
  await wait(600)
  // The bar of the lines, dragged to its end.
  await page.evaluate((sel) => { const one = document.querySelector(`${sel} .lines`); one.scrollTop = one.scrollHeight }, box)
  check('dragged to the end, it is read', !!(await until(async () => (await unread()) === 0, 4000).catch(() => false)), String(await unread()))
  await page.hover(`${box} .lines`)
  await page.mouse.wheel(0, -900)
  await wait(500)
  await says(ben, 'du nouveau')
  await wait(700)
  check('gone up again: unread', (await unread()) > 0)
  await page.locator(`${box} .jump-bottom`).first().click()
  check('its button to the end: read', !!(await until(async () => (await unread()) === 0, 4000).catch(() => false)), String(await unread()))
  for (const one of r.people) check(`${one.name}: no page error`, !one.errors.length, one.errors.join(' | '))
} finally {
  await r.close()
}
if (failures.length) { console.log(`${failures.length} failed: ${failures.join(', ')}`); process.exit(1) }
console.log('all good')
