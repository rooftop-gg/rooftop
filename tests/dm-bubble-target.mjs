// Where the keyboard goes when no field has it: the conversation last touched, a small window as well as Messages
// (clients/web/app/keys.ts, chat/talk-view.ts). A word typed after a click in Ben's window never reaches Cyd, open behind.
// Chromium without GPU, nothing real reached. Build first: node tools/build-web.mjs web && bun tools/build-server.ts
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startRooftop()
try {
  const ada = await r.person('Ada', { width: 1440, height: 900 })
  const ben = await r.person('Ben', { width: 900, height: 700 })
  const cyd = await r.person('Cyd', { width: 900, height: 700 })
  for (const one of [ben, cyd]) await r.befriend(one, ada)
  const { page } = ada
  const box = `#dmdock .dmd-win[aria-label="Ben"]`
  const field = `${box} form textarea`
  const talk = (who, other) => who.page.evaluate((id) => window.__rooftop.home.talk(id).notes.map(({ text, files }) => ({ text, files: files?.length ?? 0 })), other.id)
  const writes = async (who, text) => {
    await who.page.evaluate(([to, words]) => window.__rooftop.home.say(to, words), [ada.id, text])
    await until(async () => (await talk(ada, who)).some((one) => one.text === text))
  }
  const blur = () => page.evaluate(() => document.activeElement?.blur())
  const paste = (name) => page.evaluate((file) => {
    const data = new DataTransfer()
    data.items.add(new File(['x'], file, { type: 'text/plain' }))
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, name)
  const tiles = (sel) => page.locator(`${sel} .tile`).count()

  for (let n = 1; n <= 30; n += 1) await writes(ben, n === 7 ? 'repère de Ben' : `ligne ${n} de Ben`)
  await writes(cyd, 'bonjour de Cyd')
  await page.click('#dmdock .dmd-bubble[title="Ben"]')
  await page.waitForSelector(`${box} .lines > p[data-message]`)
  // Cyd in Messages, Ben in a small window over it.
  await page.evaluate((id) => window.__rooftop.openDm?.(id), cyd.id)
  if (!(await page.locator('#talk.dm-bubbles').count())) await page.click('#dmdock .dmd-bubble[title="Cyd"]').then(() => page.click('#dmdock .dmd-win[aria-label="Cyd"] .dmd-grow'))
  await page.waitForSelector('#talk.dm-bubbles')
  check('Cyd is open in Messages, Ben small', await page.isVisible('#sayinput') && await page.isVisible(field))

  // ---- a click on a line of the small window, then the keyboard
  const click = async () => { await page.locator(`${box} .lines`).click({ position: { x: 5, y: 150 } }); await blur() }
  await click()
  await page.keyboard.type('pour Ben')
  check('typed after a click in the small window: written there', (await page.inputValue(field)) === 'pour Ben' && (await page.inputValue('#sayinput')) === '', `Ben "${await page.inputValue(field)}", Cyd "${await page.inputValue('#sayinput')}"`)
  await page.keyboard.press('Enter')
  check('and sent to Ben alone', !!(await until(async () => (await talk(ben, ada)).some((one) => one.text === 'pour Ben'), 6000)) && !(await talk(cyd, ada)).some((one) => one.text.includes('pour Ben')))

  await click()
  await paste('pour-ben.txt')
  check('pasted with the keyboard nowhere: it waits in the small window', !!(await until(async () => (await tiles(`${box} .tray`)) === 1, 4000)) && (await tiles('#tray')) === 0)
  await blur()
  await page.keyboard.press('Enter')
  await wait(600)
  check('Enter outside the bar sends nothing: the keyboard goes back to it', (await tiles(`${box} .tray`)) === 1 && await page.evaluate((sel) => document.activeElement === document.querySelector(sel), field))
  await page.keyboard.press('Enter')
  check('Enter then sends it, to Ben alone', !!(await until(async () => (await talk(ben, ada)).some((one) => one.files === 1), 8000)) && !(await talk(cyd, ada)).some((one) => one.files))

  // ---- a page of its lines, and its search
  const top = () => page.evaluate((sel) => document.querySelector(sel).scrollTop, `${box} .lines`)
  await wait(400)
  await click()
  const was = await top()
  const mainWas = await page.evaluate(() => document.querySelector('#lines').scrollTop)
  await page.keyboard.press('PageUp')
  await wait(500)
  check('Page Up turns a page of the small window', (await top()) < was - 100 && (await page.evaluate(() => document.querySelector('#lines').scrollTop)) === mainWas, `${was} to ${await top()}`)
  await page.keyboard.press('PageDown')
  await wait(500)
  check('Page Down comes back', (await top()) > was - 40)
  await page.keyboard.press('Control+f')
  await page.waitForSelector('.searchpop:not([hidden])')
  await page.keyboard.type('repère')
  await until(async () => (await page.locator('.searchrow').count()) > 0)
  check('Ctrl+F searches the small window\'s conversation', (await page.locator('.searchrow').first().innerText()).includes('repère de Ben'))
  await page.locator('.searchrow').first().click()
  await wait(700)
  check('its result is shown there, without leaving Messages', await page.isVisible('#talk.dm-bubbles') && await page.isVisible(field) && await page.evaluate((sel) => {
    const lines = document.querySelector(sel)
    const line = [...lines.querySelectorAll('p[data-message]')].find((one) => one.textContent.includes('repère de Ben'))
    const [a, b] = [line?.getBoundingClientRect(), lines.getBoundingClientRect()]
    return !!a && a.top >= b.top - 2 && a.bottom <= b.bottom + 2
  }, `${box} .lines`))
  // One search for the magnifier and for Ctrl+F: whose conversation it is follows what was touched last.
  await click()
  await page.keyboard.press('Control+f')
  check('Ctrl+F opens it again, on what was searched there', await page.isVisible('.searchpop.msgsearch') && (await page.inputValue('.msgsearch .searchfield')) === 'repère')
  await page.keyboard.press('Control+f')
  check('and closes it', await page.isHidden('.msgsearch') && await page.isVisible(field))
  await page.click('#dmsearchbtn')
  await page.keyboard.type('bonjour')
  check('the magnifier of Messages searches the conversation of Messages', !!(await until(async () => (await page.locator('.searchrow').allInnerTexts()).join().includes('bonjour de Cyd'), 6000)))
  await page.keyboard.press('Escape')
  await click()
  await page.keyboard.press('Control+f')
  await page.waitForSelector('.msgsearch', { state: 'visible' })
  // Read in the same breath: whether something else repaints the page just after must not matter.
  check('its small window folded, the search goes with it, at once', await page.evaluate((sel) => { document.querySelector(sel).click(); return document.querySelector('.msgsearch').hidden }, `${box} .dmd-fold`))
  await page.click('#dmdock .dmd-bubble[title="Ben"]')
  await page.waitForSelector(`${box} .lines > p[data-message]`)

  // ---- Messages again: touched, or the small window folded
  await page.locator('#lines').click({ position: { x: 5, y: 150 } })
  await blur()
  await page.keyboard.type('a')
  check('a click in Messages brings the keyboard back to it', (await page.inputValue('#sayinput')) === 'a' && (await page.inputValue(field)) === '')
  await page.fill('#sayinput', '')
  await click()
  await page.click(`${box} .dmd-fold`)
  await blur()
  await page.keyboard.type('b')
  check('the small window folded, Messages has the keyboard again', (await page.inputValue('#sayinput')) === 'b')
  check('no page error', !ada.errors?.length, ada.errors?.join(' | '))
} finally {
  await r.close()
}
if (failures.length) { console.error(`\n${failures.length} failed: ${failures.join(', ')}`); process.exit(1) }
console.log('\nall good')
