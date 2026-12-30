// The network cut while one writes to a friend, in a small window and in Messages (docs/sending.md): what is sent meanwhile
// shows at once, leaves once when the connection is back, to that friend, and never under another account; one's own lines
// stay one's own, and what cannot wait says so (clients/web/app/chat/file-outbox.ts, dm-dock.ts, edit-lines.ts).
// Chromium without GPU, its made-up microphone, nothing real reached.
// Build first: node tools/build-web.mjs web && bun tools/build-server.ts
import { signIn } from './account-service.mjs'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startRooftop()
try {
  const context = (one) => one.addInitScript(() => {
    const Line = window.WebSocket
    window.lines = new Set()
    window.cut = false
    window.WebSocket = class extends Line {
      constructor(url, ...rest) { super(window.cut ? 'ws://127.0.0.1:9' : url, ...rest); window.lines.add(this) }
    }
  })
  const ben = await r.person('Ben', { width: 900, height: 700 })
  const ada = await r.person('Ada', { width: 1440, height: 900 }, { context })
  const cyd = await r.person('Cyd', { width: 900, height: 700 })
  for (const one of [ben, cyd]) { await r.befriend(one, ada); await one.page.evaluate((id) => window.__rooftop.home.open(id), ada.id) }
  const { page } = ada
  page.setDefaultTimeout(8000)
  const box = '#dmdock .dmd-win[aria-label="Ben"]'
  const field = `${box} .say-input`
  const cut = async () => { await page.evaluate(() => { window.cut = true; for (const one of window.lines) one.close() }); await until(() => page.evaluate(() => !window.__rooftop.home.connected), 5000) }
  const back = async () => { await page.evaluate(() => { window.cut = false; dispatchEvent(new Event('online')) }); check('the connection is back', !!(await until(() => page.evaluate(() => window.__rooftop.home.connected), 30_000))) }
  /** What this person got from someone: its words, or the names of its files. */
  const got = (who, from = ada.id) => who.page.evaluate(([id, me]) => window.__rooftop.home.talk(id).notes.filter((one) => one.from !== me).map((one) => [one.text, ...(one.files ?? []).map((file) => file.name)].filter(Boolean).join(' ')), [from, who.id])
  const times = async (who, words, from) => (await got(who, from)).filter((one) => one.includes(words)).length
  /** It came, and a moment later it is still there once. */
  const once = async (who, words) => { await until(async () => (await times(who, words)) > 0, 30_000); await wait(1500); return (await times(who, words)) === 1 }
  const paste = (sel, name) => page.evaluate(([at, file]) => {
    const data = new DataTransfer()
    data.items.add(new File([`dans ${file}`], file, { type: 'text/plain' }))
    document.querySelector(at).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, [sel, name])
  /** The line of a view with these words: whose side it is on, whether it waits, what it says. */
  const line = (view, words) => page.evaluate(([sel, said]) => { const one = [...document.querySelectorAll(`${sel} > p`)].findLast((p) => p.textContent.includes(said)); return one ? { mine: one.classList.contains('dm-mine'), waits: one.classList.contains('pending'), said: one.innerText.replace(/\s+/g, ' ') } : null }, [view, words])
  const toast = (words) => until(() => page.locator('.notice-toast:not(.out)', { hasText: words }).count(), 3000)
  const talk = async (name) => { await page.click('#spacerail .sr-dm'); await page.locator('#contactbook .cb-friend-go', { hasText: name }).first().click(); await page.waitForFunction((who) => document.querySelector('#talkhead, .talkhead')?.textContent.includes(who), name) }

  await talk('Cyd')
  await ben.page.evaluate((id) => window.__rooftop.home.say(id, 'coucou'), ada.id)
  await page.click('#dmdock .dmd-bubble[title="Ben"]')
  await page.waitForSelector(`${box} .lines > p[data-message]`)

  // ---- words, a file and a voice message sent during a cut, in a small window and in Messages
  for (const [where, at, lines, who, other] of [['a small window', field, `${box} .lines`, ben, cyd], ['Messages', '#sayinput', '#lines', cyd, ben]]) {
    const tag = who.name
    await page.fill(at, `avant ${tag}`)
    await page.press(at, 'Enter')
    await until(async () => (await line(lines, `avant ${tag}`))?.waits === false, 8000)
    await page.fill(at, `brouillon ${tag}`)
    await cut()
    await wait(500)
    check(`${where}: the draft goes through the cut`, (await page.inputValue(at)) === `brouillon ${tag}`)
    check(`${where}: what I wrote before stays mine`, (await line(lines, `avant ${tag}`))?.mine === true, JSON.stringify(await line(lines, `avant ${tag}`)))
    await page.press(at, 'Enter')
    const words = await until(async () => { const one = await line(lines, `brouillon ${tag}`); return one?.waits ? one : null }, 2000)
    check(`${where}: words sent show at once, « Envoi… »`, !!words && words.mine && words.said.includes('Envoi…') && (await page.inputValue(at)) === '', JSON.stringify(words))
    await paste(at, `plan-${tag}.txt`)
    await page.press(at, 'Enter')
    check(`${where}: so does a file`, !!(await until(async () => (await line(lines, `plan-${tag}.txt`))?.waits, 2000)))
    const form = page.locator(at).locator('xpath=ancestor::form')
    await form.locator('.say-mic').click()
    await form.locator('.voicerec-bar').waitFor({ state: 'visible' })
    await wait(900)
    await form.locator('.voicerec-bar button').last().click()
    await wait(500)
    await back()
    check(`${where}: the words reach that friend, once`, await once(who, `brouillon ${tag}`), JSON.stringify(await got(who)))
    check(`${where}: the file too, once`, await once(who, `plan-${tag}.txt`), JSON.stringify(await got(who)))
    check(`${where}: the voice message too, once`, await once(who, '.webm'), JSON.stringify(await got(who)))
    check(`${where}: and nobody else`, !(await got(other)).some((one) => one.includes(tag)))
    check(`${where}: nothing waits any more`, !!(await until(async () => (await page.locator(`${lines} > p.pending`).count()) === 0, 5000)))
  }

  // ---- a line being rewritten, the network cut, then Escape
  for (const [where, at, view] of [['a small window', field, box], ['Messages', '#sayinput', '#talk']]) {
    const lines = `${view} .lines`
    const words = where === 'Messages' ? 'avant Cyd' : 'avant Ben'
    await page.click(at)
    await page.fill(at, 'à relire')
    await page.keyboard.press('Enter')
    await until(async () => (await line(lines, 'à relire'))?.waits === false, 8000)
    await page.keyboard.press('ArrowUp')
    await page.waitForSelector(`${view} .editfield`)
    await cut()
    await page.fill(`${view} .editfield`, 'à relire encore')
    await page.press(`${view} .editfield`, 'Enter')
    check(`${where}: changed during a cut, the words stay in the field and it is said`, !!(await toast('Hors-ligne')) && (await page.inputValue(`${view} .editfield`).catch(() => null)) === 'à relire encore')
    if (await page.isVisible(`${view} .editfield`)) await page.press(`${view} .editfield`, 'Escape')
    await wait(300)
    const seen = [await line(lines, 'à relire'), await line(lines, words)]
    check(`${where}: let go with Escape, my lines are still mine`, (await page.locator(`${view} .editfield`).count()) === 0 && seen.every((one) => one?.mine), JSON.stringify(seen))
    await back()
    await until(() => page.evaluate((id) => window.__rooftop.home.talkSynced(id), where === 'Messages' ? cyd.id : ben.id), 8000)
  }

  // ---- what does not wait says so
  await cut()
  await page.evaluate(() => document.querySelectorAll('.notice-toast').forEach((one) => one.remove()))
  await page.click(`${box} .say-wizz`)
  check('a wizz during a cut: it is said', !!(await toast('Hors-ligne')))
  await page.evaluate(() => document.querySelectorAll('.notice-toast').forEach((one) => one.remove()))
  await page.click(`${box} .say-sound`)
  await page.locator('#board [data-box]').first().click()
  check('a sound too', !!(await toast('Hors-ligne')))
  await page.keyboard.press('Escape')
  await back()

  // ---- an encrypted conversation: what was readable stays so through a cut, and a file sent meanwhile leaves sealed
  await talk('Ben')
  if (!(await page.isVisible('#dminfo [data-dm-e2ee-toggle]'))) await page.click('#dminfobtn')
  await page.locator('#dminfo [data-dm-e2ee-toggle]').first().click()
  await until(() => ben.page.evaluate((id) => window.__rooftop.home.isDmE2eeEnabled(id), ada.id), 10_000)
  await page.fill('#sayinput', 'mots scellés')
  await page.press('#sayinput', 'Enter')
  await until(async () => (await line('#lines', 'mots scellés'))?.waits === false, 15_000)
  await talk('Cyd')
  await talk('Ben')
  await cut()
  await page.fill('#sayinput', 'mots en clair')
  await page.press('#sayinput', 'Enter')
  check('encrypted: words cannot be sealed during a cut, they come back to the bar and it is said', !!(await toast('Envoi bloqué')) && (await page.inputValue('#sayinput')) === 'mots en clair' && !(await page.evaluate((id) => window.__rooftop.home.pending(id).length, ben.id)), await page.inputValue('#sayinput'))
  await page.fill('#sayinput', '')
  await paste('#sayinput', 'scelle.txt')
  await page.press('#sayinput', 'Enter')
  await wait(600)
  check('encrypted: what was readable stays so during a cut', (await line('#lines', 'mots scellés'))?.mine === true, await page.locator('#lines').innerText())
  await back()
  const sealed = await until(() => ben.page.evaluate((id) => { const mine = window.__rooftop.home.talk(id).notes.filter((one) => one.from === id && one.e2ee && one.files?.length); return mine.length === 1 && !JSON.stringify(mine).includes('scelle.txt') }, ada.id), 45_000)
  check('encrypted: a file sent during a cut leaves once, sealed', !!sealed)
  await talk('Cyd')

  // ---- sent during a cut, then the page opened again: it was kept on this computer
  await cut()
  await paste('#sayinput', 'garde.txt')
  await page.press('#sayinput', 'Enter')
  await until(async () => (await line('#lines', 'garde.txt'))?.waits, 2000)
  await wait(1000)
  await page.goto(`${r.accounts.url}/app/?e2e=1`)
  await until(() => page.evaluate(() => !!window.__rooftop?.home.me), 20_000)
  check('sent during a cut, then opened again: it reaches that friend, once', await once(cyd, 'garde.txt'), JSON.stringify(await got(cyd)))

  // ---- sent during a cut, then signed out: it never leaves under the next account
  await talk('Cyd')
  await cut()
  await paste('#sayinput', 'secret-de-ada.txt')
  await page.press('#sayinput', 'Enter')
  await until(async () => (await line('#lines', 'secret-de-ada.txt'))?.waits, 2000)
  await wait(1000)
  await page.locator('[aria-label="Réglages"]:visible').first().click()
  const leave = page.locator('#settings .settings-logout').first()
  await leave.evaluate((one) => one.click())
  await leave.evaluate((one) => one.click())
  await wait(2500)
  await page.goto(`${r.accounts.url}/app/?e2e=1`)
  await page.waitForSelector('#door input')
  await signIn(page, 'zoe@example.com', 'Zoe')
  await until(() => page.evaluate(() => window.__rooftop.net.status === 'online' && !!window.__rooftop.home.me), 20_000)
  const zoe = { name: 'Zoe', page, id: await page.evaluate(() => window.__rooftop.home.me) }
  await r.befriend(cyd, zoe)
  await cyd.page.evaluate((id) => window.__rooftop.home.open(id), zoe.id)
  await wait(4000)
  check('signed out, then another account here: it goes to nobody', zoe.id !== ada.id && !(await times(cyd, 'secret-de-ada')) && !(await got(cyd, zoe.id)).length, JSON.stringify(await got(cyd, zoe.id)))
  for (const one of r.people) check(`${one.name}: no page error`, !one.errors.length, one.errors.join(' | '))
} finally {
  await r.close()
}
if (failures.length) { console.log(`\n${failures.length} failed: ${failures.join(', ')}`); process.exit(1) }
console.log('\nall good')
