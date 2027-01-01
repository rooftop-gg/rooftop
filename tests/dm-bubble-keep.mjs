// What one was doing in a small window (clients/web/app/chat/dm-dock.ts) goes to that conversation or to no one: a voice
// message, a file in a group, a line being rewritten, a draft being translated; its « + » offers the rest of Messages, and
// signing out leaves nothing for the next account. Chromium without GPU, its made-up microphone, nothing real reached.
// Build first: node tools/build-web.mjs web && bun tools/build-server.ts
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { signIn } from './account-service.mjs'
import { startRooftop, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shots = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'dm-bubble-keep')
mkdirSync(shots, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const note = (name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(`${name} ${Date.now()}`) })

// A translator on this machine, slow enough to do something else meanwhile.
let translateMs = 0
const translator = createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  const said = String(JSON.parse(body).messages?.[1]?.content ?? '')
  await wait(translateMs)
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ choices: [{ message: { content: `[traduit] ${said.slice(said.indexOf('\n') + 1)}` } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }))
})
await new Promise((done) => translator.listen(0, '127.0.0.1', done))

const r = await startRooftop({ serverEnv: { ROOFTOP_TRANSLATE_URL: `http://127.0.0.1:${translator.address().port}/v1/chat/completions`, ROOFTOP_TRANSLATE_MODEL: 'test' } })
try {
  const ada = await r.person('Ada', { width: 1400, height: 860 })
  const ben = await r.person('Ben', { width: 900, height: 700 })
  const cyd = await r.person('Cyd', { width: 900, height: 700 })
  const dee = await r.person('Dee', { width: 900, height: 700 })
  for (const one of [ben, cyd, dee]) await r.befriend(one, ada)
  const { page } = ada
  page.setDefaultTimeout(10_000)
  const box = (name) => `#dmdock .dmd-win[aria-label="${name}"]`
  const say = (name) => `${box(name)} .say-input`
  const bubble = (name) => `#dmdock .dmd-bubble[title="${name}"]`
  const notes = (who, id) => who.page.evaluate((one) => window.__rooftop.home.talk(one).notes.map((n) => ({ id: n.id, from: n.from, text: n.text, files: (n.files ?? []).map((f) => f.name ?? '') })), id)
  /** How many voice messages a friend has got from Ada. */
  const voices = async (who) => (await notes(who, ada.id)).filter((n) => n.from === ada.id && n.files.some((f) => /\.(webm|ogg|m4a)$/.test(f))).length
  const plus = async (name, what) => { await page.click(`${box(name)} .say-plus`); if (what) await page.click(`#menu [data-plus="${what}"]`) }
  const recording = (sel) => page.locator(`${sel} .voicerec-bar`).isVisible()
  /** Starts one there, and lets it hear something. */
  const record = async (name) => { await page.click(`${box(name)} .say-mic`); await until(() => recording(box(name)), 5000); await wait(900) }
  const canceled = () => until(() => page.locator('.notice-toast:not(.out)', { hasText: 'Message vocal annulé' }).count(), 4000)
  const forget = async () => { await page.evaluate(() => document.querySelectorAll('.notice-toast').forEach((one) => one.remove())); await wait(100) }
  const open = async (name) => { if (!(await page.isVisible(box(name)))) await page.click(bubble(name)); await page.waitForSelector(say(name)) }

  for (const one of [ben, cyd, dee]) { await one.page.evaluate((id) => window.__rooftop.home.say(id, 'bonjour'), ada.id); await page.waitForSelector(bubble(one.name)) }
  await r.openChat(ada)
  await open('Ben')
  await open('Cyd')

  // ---- « + »: what Messages has and the narrow bar does not
  check('the bar: « + », the field, translate, the emojis, the sounds, the wizz, the voice message', (await page.locator(`${box('Ben')} .say-row > .b:visible`).evaluateAll((all) => all.map((one) => one.className.match(/say-\w+/)[0]).join())) === 'say-plus,say-translate,say-emoji,say-sound,say-wizz,say-mic')
  check('a phone\'s keyboard is told what Enter does', !!(await page.getAttribute(say('Ben'), 'enterkeyhint')))
  await plus('Ben')
  check('« + » : a file, the style, the answer translated', (await page.locator('#menu [data-plus]').evaluateAll((all) => all.map((one) => one.dataset.plus).join())) === 'file,style,translate')
  const card = await page.locator('#menu').boundingBox()
  check('its menu is inside the window', card.x >= 0 && card.y >= 0 && card.x + card.width <= 1400 && card.y + card.height <= 860, JSON.stringify(card))
  await page.screenshot({ path: join(shots, '01-plus.png') })
  await page.click(`${box('Ben')} .say-plus`)
  check('pressed again, « + » puts it away', !(await page.isVisible('#menu')))
  await page.click(`${box('Ben')} .say-sound`)
  await page.locator('#boardbody [data-box]').first().click()
  check('a sound goes to the conversation it was opened from', !!(await until(() => ben.page.evaluate((id) => window.__rooftop.home.talk(id).notes.some((n) => n.sound), ada.id), 8000)) && !(await cyd.page.evaluate((id) => window.__rooftop.home.talk(id).notes.some((n) => n.sound), ada.id)))
  await page.keyboard.press('Escape')
  await page.click(`${box('Cyd')} .say-wizz`)
  check('a wizz too', !!(await until(() => cyd.page.evaluate((id) => window.__rooftop.home.talk(id).notes.some((n) => n.wizz), ada.id), 8000)) && !(await ben.page.evaluate((id) => window.__rooftop.home.talk(id).notes.some((n) => n.wizz), ada.id)))
  await page.fill(say('Ben'), 'en gras')
  check('Enter sends: no button for it', (await page.locator('.say-send:visible').count()) === 0)
  await page.press(say('Ben'), 'Control+b')
  const weight = (sel) => page.locator(sel).evaluate((one) => getComputedStyle(one).fontWeight)
  check('Ctrl+B is seen in the field, there and in Messages', (await weight(say('Ben'))) === '700' && (await weight('#sayinput')) === '700')
  await page.press(say('Ben'), 'Control+b')
  await plus('Ben', 'style')
  await page.locator('.stylev2-rhythm button', { hasText: /Dégradé|Gradient/ }).click()
  await page.locator('.stylev2-tab', { hasText: /Signes|Signs/ }).click()
  await page.locator('.stylev2-sign-in').first().fill('«')
  await page.screenshot({ path: join(shots, '02-style.png') })
  const worn = await page.evaluate((sel) => { const foot = document.querySelector(sel); const [layer, field] = [foot.querySelector('.draft-style-layer'), foot.querySelector('.say-input')].map((one) => one.getBoundingClientRect()); return { words: foot.querySelector('.draft-style-layer').textContent, sign: foot.querySelector('.composer-frame-open').textContent, off: Math.max(Math.abs(layer.x - field.x), Math.abs(layer.y - field.y), Math.abs(layer.width - field.width)) } }, `${box('Ben')} .say`)
  check('colours and signs too, over the words typed', worn.words === 'en gras' && worn.sign === '«' && worn.off <= 1.5, JSON.stringify(worn))
  await page.locator('.stylepop-head button', { hasText: 'Pause' }).click()
  await page.keyboard.press('Escape')
  await page.fill(say('Ben'), '')

  // ---- a voice message goes to the one it was started for
  await record('Ben')
  await page.screenshot({ path: join(shots, '03-recording.png') })
  check('meanwhile, the microphone of the others is off and says why', await page.isDisabled(`${box('Cyd')} .say-mic`) && /Enregistrement/.test(await page.getAttribute(`${box('Cyd')} .say-mic`, 'title')) && await page.isDisabled('#say .say-mic') && /Enregistrement/.test(await page.getAttribute('#say .say-mic', 'title')))
  check('writing elsewhere does not stop it', await recording(box('Ben')))
  await page.locator(`${box('Ben')} .voicerec-bar button`).last().click()
  check('a voice message started in a window reaches that friend', !!(await until(async () => (await voices(ben)) === 1, 20_000)))
  check('and nobody else', (await voices(cyd)) === 0 && (await voices(dee)) === 0)
  check('the microphones are back', await page.isEnabled('#say .say-mic') && !(await recording(box('Ben'))))

  // ---- left, it is cancelled, said, and received by no one
  const left = async (name, how) => {
    await forget()
    await how()
    check(`${name}: cancelled, and said`, !!(await canceled()))
    await wait(700)
    check(`${name}: nothing is being recorded`, (await page.locator('.voicerec-bar:visible').count()) === 0 && await page.isEnabled('#say .say-mic'))
  }
  await record('Ben')
  await left('folded', () => page.click(`${box('Ben')} .dmd-fold`))
  await open('Ben')
  await record('Ben')
  await left('pushed out by a third window', async () => { await page.click(bubble('Dee')); await page.waitForSelector(say('Dee')); if (await page.isVisible(box('Ben'))) await page.click(bubble('Cyd')) })
  await page.click(`${box('Dee')} .dmd-fold`)
  await open('Cyd')
  await open('Ben')
  await record('Cyd')
  await left('the window made too small for two', () => page.setViewportSize({ width: 390, height: 844 }))
  await page.setViewportSize({ width: 1400, height: 860 })
  await until(() => page.evaluate(() => !document.querySelector('#win').classList.contains('compact')), 5000)
  await open('Cyd')
  await record('Cyd')
  await left('closed', () => page.click(`${box('Cyd')} .dmd-close`))
  await open('Ben')
  await record('Ben')
  await left('opened in Messages', () => page.click(`${box('Ben')} .dmd-grow`))
  await page.waitForSelector('#talk.dm-bubbles')
  const main = async () => { await page.click('#say .say-mic'); await until(() => page.isVisible('#say .voicerec-bar'), 5000); await wait(900) }
  await main()
  await left('another conversation in Messages', () => page.locator('#contactbook .cb-friend-go', { hasText: 'Cyd' }).first().click())
  await main()
  await left('from Messages to a room', () => r.openChat(ada))
  await main()
  await left('from a room to Messages', async () => { await dee.page.evaluate((id) => window.__rooftop.home.say(id, 'tu viens ?'), ada.id); await open('Dee'); await page.click(`${box('Dee')} .dmd-grow`) })
  await wait(1500)
  check('of all those, nobody received anything', (await voices(ben)) === 1 && (await voices(cyd)) === 0 && (await voices(dee)) === 0)
  check('nor any room', await page.evaluate(() => window.__rooftop.net.channels.every((c) => window.__rooftop.net.log(c.id).messages.every((m) => !m.files?.length))))
  // Stopped by its own button, then left at once: it was sent.
  await main()
  await page.locator('#say .voicerec-bar button').last().click()
  await page.locator('#contactbook .cb-friend-go', { hasText: 'Cyd' }).first().click()
  check('sent then left at once: it still reaches the one it was for', !!(await until(async () => (await voices(dee)) === 1, 20_000)) && (await voices(cyd)) === 0)

  // ---- a line being rewritten, through a fold and into Messages
  await r.openChat(ada)
  for (const one of [ben, cyd]) await one.page.evaluate((id) => window.__rooftop.home.say(id, 'encore moi'), ada.id)
  await open('Ben')
  await open('Cyd')
  await page.fill(say('Ben'), 'faute de frape')
  await page.press(say('Ben'), 'Enter')
  await until(async () => (await notes(ben, ada.id)).some((n) => n.text === 'faute de frape'), 8000)
  await wait(400)
  await page.press(say('Ben'), 'ArrowUp')
  await page.fill(`${box('Ben')} .editfield`, 'faute de fra')
  await page.click(`${box('Ben')} .dmd-fold`)
  check('folded, nothing was changed at the friend\'s', (await notes(ben, ada.id)).at(-1).text === 'faute de frape')
  await open('Ben')
  check('opened again, the line is being rewritten where it was left', (await page.inputValue(`${box('Ben')} .editfield`)) === 'faute de fra' && (await page.locator(`${box('Cyd')} .editfield`).count()) === 0)
  await page.click(`${box('Ben')} .dmd-grow`)
  await page.waitForSelector('#lines .editfield')
  check('made big, it still is', (await page.inputValue('#lines .editfield')) === 'faute de fra')
  await page.fill('#lines .editfield', 'faute de frappe')
  await page.press('#lines .editfield', 'Enter')
  check('and it is changed once, for that friend', !!(await until(async () => (await notes(ben, ada.id)).at(-1).text === 'faute de frappe', 8000)))

  // ---- a draft being translated, through a fold
  await r.openChat(ada)
  await open('Cyd')
  await page.fill(say('Cyd'), 'à traduire')
  translateMs = 2500
  await plus('Cyd', 'translate')
  await page.locator('#menu .trlang-item', { hasText: 'Español' }).click()
  await page.click(`${box('Cyd')} .dmd-fold`)
  await wait(3500)
  await open('Cyd')
  check('folded while it was translated: the translation is there', (await page.inputValue(say('Cyd'))) === '[traduit] à traduire', await page.inputValue(say('Cyd')))
  await page.fill(say('Cyd'), 'deuxième essai')
  await page.click(`${box('Cyd')} .say-chip-lang .say-chip-go`)
  await page.click(`${box('Cyd')} .dmd-grow`)
  await page.waitForSelector('#talk.dm-bubbles')
  check('made big meanwhile, too', !!(await until(async () => (await page.inputValue('#sayinput')) === '[traduit] deuxième essai', 6000)), await page.inputValue('#sayinput'))
  await page.fill('#sayinput', '')

  // ---- suggestions open in Messages stay when a window goes
  await ben.page.evaluate((id) => window.__rooftop.home.say(id, 'et moi'), ada.id)
  await open('Ben')
  await page.click('#sayinput')
  await page.keyboard.type(':smil')
  await page.waitForSelector('#say .tagbox:not([hidden])')
  await page.evaluate((sel) => document.querySelector(sel).click(), `${box('Ben')} .dmd-fold`)
  await wait(300)
  check('a window folded leaves the suggestions of Messages open', await page.isVisible('#say .tagbox'))
  await page.keyboard.press('Escape')
  await page.fill('#sayinput', '')

  // ---- a file in a group's window
  await r.befriend(ben, cyd)
  await ben.page.evaluate(([a, c]) => window.__rooftop.home.group(a, [c], 'Trio'), [ada.id, cyd.id])
  const gid = await until(() => page.evaluate(() => [...window.__rooftop.home.groups.keys()][0] ?? null), 8000)
  for (const one of [ben, cyd]) await until(() => one.page.evaluate((id) => window.__rooftop.home.groups.has(id), gid), 8000)
  await r.openChat(ada)
  await ben.page.evaluate((id) => window.__rooftop.home.say(id, 'le groupe'), gid)
  await page.waitForSelector(`#dmdock .dmd-bubble[data-id="${gid}"]`)
  await page.click(`#dmdock .dmd-bubble[data-id="${gid}"]`)
  const group = `#dmdock .dmd-win[data-id="${gid}"]`
  await page.waitForSelector(`${group} .say-input`)
  const attach = async (win, file) => { const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click(`${win} .say-plus`).then(() => page.click('#menu [data-plus="file"]'))]); await chooser.setFiles(file); await page.waitForSelector(`${win} .tray .tile`) }
  await attach(group, note('plan.txt'))
  await page.fill(`${group} .say-input`, 'le plan')
  await page.press(`${group} .say-input`, 'Enter')
  const got = async (who) => (await notes(who, gid)).some((n) => n.text === 'le plan' && n.files.length === 1)
  check('a file put in a group\'s window reaches everyone in it', !!(await until(async () => (await got(ben)) && (await got(cyd)), 15_000)))
  check('and no private conversation', !(await notes(ben, ada.id)).some((n) => n.files.includes('plan.txt')) && !(await notes(cyd, ada.id)).some((n) => n.files.includes('plan.txt')))

  // ---- two windows whose lines have the same number
  const same = 7_000_001
  await page.click(`${group} .dmd-close`)
  for (const name of ['Ben', 'Cyd']) { if (!(await page.locator(bubble(name)).count())) { const who = name === 'Ben' ? ben : cyd; await who.page.evaluate((id) => window.__rooftop.home.say(id, 'là'), ada.id); await page.waitForSelector(bubble(name)) } await open(name) }
  // The server numbers them all in a row: two alike are made here, on this screen, as another server may number them.
  await page.evaluate(([ids, id]) => {
    for (const [i, one] of ids.entries()) window.__rooftop.home.talk(one).notes.push({ id, from: one, to: window.__rooftop.home.me, text: `jumelle ${i}`, at: Date.now() })
    dispatchEvent(new Event('resize'))
  }, [[ben.id, cyd.id], same])
  await until(async () => (await page.locator(`#dmdock .lines > p[data-message="${same}"]`).count()) === 2, 5000)
  const twin = (name) => page.locator(`${box(name)} .lines > p[data-message="${same}"]`)
  check('two windows show a line with the same number', (await twin('Ben').count()) === 1 && (await twin('Cyd').count()) === 1)
  await twin('Cyd').hover()
  await page.locator(`${box('Cyd')} .linebar [data-reply]`).click()
  check('answered in one, only that one answers', /jumelle 1/.test(await page.textContent(`${box('Cyd')} .replybar`)) && !(await page.isVisible(`${box('Ben')} .replybar`)))
  await page.screenshot({ path: join(shots, '04-same-number.png') })

  // ---- a phone: the same bar and the same « + » in the panel; another face on top is another conversation
  await page.setViewportSize({ width: 390, height: 844 })
  await until(() => page.evaluate(() => document.querySelector('#win').classList.contains('compact')), 5000)
  await wait(400)
  if (!(await page.isVisible('#dmdock .dmd-sheet'))) await page.click(bubble('Ben'))
  await page.locator('#dmdock .dmd-pick:has(.dmd-pick-name:text-is("Ben"))').click()
  await page.waitForSelector(say('Ben'))
  await plus('Ben')
  await wait(300)
  check('a phone: « + » offers the same', (await page.locator('#menu [data-plus]:visible').evaluateAll((all) => all.map((one) => one.dataset.plus).join())) === 'file,style,translate')
  await page.screenshot({ path: join(shots, '05-phone-plus.png') })
  await page.keyboard.press('Escape')
  await page.click(`${box('Ben')} .say-mic`)
  check('a phone: it records in the panel', !!(await until(() => recording(box('Ben')), 5000)))
  await wait(900)
  await page.screenshot({ path: join(shots, '06-phone-recording.png') })
  await left('a phone, another face', () => page.locator('#dmdock .dmd-pick:has(.dmd-pick-name:text-is("Cyd"))').click())
  await page.setViewportSize({ width: 1400, height: 860 })
  await until(() => page.evaluate(() => !document.querySelector('#win').classList.contains('compact')), 5000)
  await wait(300)
  await open('Ben')

  // ---- signed out in the middle of it all, then someone else at the same computer
  await page.fill(say('Ben'), 'mot de Ada pour Ben')
  await attach(box('Ben'), note('secret-de-ada.txt'))
  await page.locator('#contactbook .cb-room.text-only .cb-room-go').first().click()
  await page.fill('#sayinput', 'mot de Ada au salon')
  await forget()
  await record('Ben')
  const before = { ben: await voices(ben), cyd: await voices(cyd) }
  // What is on this computer just before the page opens again, and whether the voice message said something.
  await page.locator('[aria-label="Réglages"]:visible').first().click()
  const leave = page.locator('#settings .settings-logout').first()
  await leave.evaluate((one) => one.click())
  await leave.evaluate((one) => one.click())
  const said = until(() => page.locator('.notice-toast', { hasText: 'Message vocal annulé' }).count(), 1500)
  await until(() => page.evaluate(() => !window.__rooftop?.home.me), 15_000)
  check('signed out: the voice message goes without a word', !(await said))
  await wait(1000)
  await page.goto(`${r.accounts.url}/app/?e2e=1`)
  await page.waitForSelector('#door input')
  const keptWords = await page.evaluate(() => Object.entries(localStorage).filter(([, v]) => /mot de Ada|secret-de-ada/.test(v)).map(([k]) => k))
  check('signed out: no word of hers stays on this computer', !keptWords.length, keptWords.join())
  await signIn(page, 'zoe@example.com', 'Zoe')
  await until(() => page.evaluate(() => window.__rooftop.net.status === 'online' && !!window.__rooftop.home.me), 20_000)
  const zoe = { name: 'Zoe', page, id: await page.evaluate(() => window.__rooftop.home.me) }
  check('another account signs in', zoe.id !== ada.id)
  await r.befriend(ben, zoe)
  await ben.page.evaluate((id) => window.__rooftop.home.say(id, 'salut Zoe'), zoe.id)
  await page.waitForSelector(bubble('Ben'), { timeout: 10_000 })
  check('its dock has its own conversations only', (await page.locator('#dmdock .dmd-bubble').count()) === 1)
  await open('Ben')
  check('with the same friend, its window is empty: no word, file or answer', (await page.inputValue(say('Ben'))) === '' && (await page.locator(`${box('Ben')} .tray .tile`).count()) === 0 && !(await page.isVisible(`${box('Ben')} .replybar`)) && !(await recording(box('Ben'))))
  check('nothing left for anyone', (await voices(ben)) === before.ben && (await voices(cyd)) === before.cyd && !(await notes(ben, ada.id)).some((n) => /mot de Ada/.test(n.text)))
  for (const one of r.people) check(`${one.name}: no page error`, !one.errors.length, one.errors.join(' | '))
} finally {
  await r.close()
  translator.close()
}
if (failures.length) { console.log(`\n${failures.length} failed`); process.exit(1) }
console.log('\nall ok')
