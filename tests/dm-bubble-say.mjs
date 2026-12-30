// A conversation in a small window does what Messages does (clients/web/app/chat/dm-dock.ts, talk-view.ts): files,
// replies, changes, reactions, deletes, the picture in full, suggestions. And above all: two windows and the
// conversation on screen never mix what is being written: a file goes to the one it was put in front of.
// Chromium without GPU, nothing real reached. Build first: node tools/build-web.mjs web && bun tools/build-server.ts
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { startRooftop, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shots = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'dm-bubble-say')
mkdirSync(shots, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const picture = (hue) => sharp({ create: { width: 900, height: 600, channels: 3, background: `hsl(${hue},55%,45%)` } }).jpeg().toBuffer()
const note = (name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(`${name} ${Date.now()}`) })

const r = await startRooftop()
try {
  const ada = await r.person('Ada', { width: 1400, height: 860 })
  const ben = await r.person('Ben', { width: 900, height: 700 })
  const cyd = await r.person('Cyd', { width: 900, height: 700 })
  for (const one of [ben, cyd]) await r.befriend(one, ada)
  const { page } = ada
  const box = (one) => `#dmdock .dmd-win[aria-label="${one.name}"]`
  /** What two people said to each other, as `who` holds it. */
  const talk = (who, other) => who.page.evaluate((id) => window.__rooftop.home.talk(id).notes.map(({ id: n, text, files, reply, reactions, reacts, edited, editedAt }) => ({ id: n, text, files: files?.length ?? 0, reply: !!reply, reacts: JSON.stringify(reactions ?? reacts ?? null), edited: !!(edited ?? editedAt) })), other.id)
  const said = (who, other, text) => until(async () => (await talk(who, other)).find((one) => one.text === text), 15_000)
  const writes = (one, text) => one.page.evaluate(([id, words]) => window.__rooftop.home.say(id, words), [ada.id, text])
  const attach = async (bar, files) => {
    await page.click(`${bar} .say-plus`)
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#menu [data-plus="file"]')])
    await chooser.setFiles(files)
  }
  const tiles = (sel) => page.locator(`${sel} .tray .tile`).count()
  const lineOf = (one, text) => page.locator(`${box(one)} .lines > p[data-message]`, { hasText: text }).last()
  /** A button of the bar over a line, as the mouse finds it. */
  const press = async (one, text, sel) => {
    await lineOf(one, text).hover()
    await page.locator(`${box(one)} .linebar ${sel}`).click({ timeout: 5000 })
  }
  const say = (one) => `${box(one)} .say-input`

  await writes(ben, 'bonjour de Ben')
  await writes(cyd, 'bonjour de Cyd')
  await page.click('#dmdock .dmd-bubble[title="Ben"]')
  await page.click('#dmdock .dmd-bubble[title="Cyd"]')
  // A room's text in the main view, Ben and Cyd in small windows beside it.
  await r.openChat(ada)
  await page.waitForSelector(`${box(ben)} .lines > p[data-message]`)
  await page.waitForSelector(`${box(cyd)} .lines > p[data-message]`)

  // ---- files: put in Ben's window, they go to Ben and to nobody else
  await attach(`${box(ben)} .say`, [note('pour-ben.txt'), { name: 'lac.jpg', mimeType: 'image/jpeg', buffer: await picture(200) }])
  await until(async () => (await tiles(box(ben))) === 2)
  check('two files wait in the window they were put in', (await tiles(box(ben))) === 2)
  check('and nowhere else', (await tiles(box(cyd))) === 0 && (await tiles('#talk')) === 0 && (await page.locator('#tray .tile').count()) === 0)
  await page.fill(say(ben), 'brouillon pour Ben')
  await page.fill(say(cyd), 'brouillon pour Cyd')
  check('each window has its own draft', (await page.inputValue(say(ben))) === 'brouillon pour Ben' && (await page.inputValue('#sayinput')) === '')
  await page.press(say(cyd), 'Enter')
  const toCyd = await said(cyd, ada, 'brouillon pour Cyd')
  check('sent from Cyd\'s window: the words alone, no file of Ben\'s', toCyd?.files === 0, JSON.stringify(toCyd))
  check('Ben\'s files still wait', (await tiles(box(ben))) === 2)
  await page.screenshot({ path: join(shots, '01-files-wait.png') })
  await page.locator(`${box(ben)} .tray .tile`).filter({ hasText: 'pour-ben' }).locator('button').last().click()
  check('a file is taken off before it leaves', !!(await until(async () => (await tiles(box(ben))) === 1)))
  await attach(`${box(ben)} .say`, [note('encore.txt')])
  await until(async () => (await tiles(box(ben))) === 2)
  await page.press(say(ben), 'Enter')
  const toBen = await said(ben, ada, 'brouillon pour Ben')
  check('the files go to Ben with their words', toBen?.files === 2, JSON.stringify(toBen))
  check('nothing of it at Cyd\'s', !(await talk(cyd, ada)).some((one) => one.files))
  check('the window is empty again', (await tiles(box(ben))) === 0 && (await page.inputValue(say(ben))) === '')
  // Pasted, then dropped, on Cyd's window.
  await page.focus(say(cyd))
  await page.evaluate((sel) => {
    const data = new DataTransfer()
    data.items.add(new File(['colle'], 'colle.txt', { type: 'text/plain' }))
    document.querySelector(sel).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, say(cyd))
  check('pasted in a window, a file waits there', !!(await until(async () => (await tiles(box(cyd))) === 1, 5000)) && (await tiles(box(ben))) === 0)
  await page.evaluate((sel) => {
    const data = new DataTransfer()
    data.items.add(new File(['depose'], 'depose.txt', { type: 'text/plain' }))
    const at = document.querySelector(sel)
    for (const type of ['dragenter', 'dragover', 'drop']) at.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }))
  }, `${box(cyd)} .lines`)
  check('dropped on a window, a file waits there', !!(await until(async () => (await tiles(box(cyd))) === 2, 5000)) && (await tiles(box(ben))) === 0 && (await page.locator('#tray .tile').count()) === 0)
  check('nothing stays lit after the drop', (await page.locator('.dropping').count()) === 0)

  // ---- its card pressed, « + Ajouter », Shift held: each for this window, with a room open behind
  const tray = `${box(cyd)} .tray`
  await page.locator(`${tray} .tile`).filter({ hasText: 'colle' }).click()
  await page.locator('.att-edit-field input').first().fill('renomme.txt')
  await page.locator('.att-edit-field input').nth(1).fill('un mot colle')
  await page.screenshot({ path: join(shots, '01b-edit.png') })
  await page.click('.att-edit-foot .b-main')
  check('a card changed from a window: its name and its description', /renomme/.test(await page.textContent(tray)) && await page.isVisible(`${tray} .tile-alt-tag`))
  check('and the keyboard goes back to that window', await page.evaluate((sel) => document.activeElement === document.querySelector(sel), say(cyd)))
  const [more] = await Promise.all([page.waitForEvent('filechooser'), page.click(`${tray} [data-add-more]`)])
  await more.setFiles([note('en-plus.txt')])
  check('« + » of the cards adds one there', !!(await until(async () => (await tiles(box(cyd))) === 3, 5000)) && (await tiles(box(ben))) === 0 && (await page.locator('#tray .tile').count()) === 0)
  await page.evaluate((sel) => {
    const data = new DataTransfer()
    data.items.add(new File(['cache'], 'cache.txt', { type: 'text/plain' }))
    document.querySelector(sel).dispatchEvent(new DragEvent('drop', { dataTransfer: data, shiftKey: true, bubbles: true, cancelable: true }))
  }, `${box(cyd)} .lines`)
  check('dropped with Shift, hidden, there alone', !!(await until(async () => (await page.locator(`${tray} .tile.is-spoiler`).count()) === 1, 5000)) && (await tiles(box(ben))) === 0)
  await page.screenshot({ path: join(shots, '01c-cards.png') })
  await page.fill(say(cyd), 'les quatre')
  await page.press(say(cyd), 'Enter')
  check('they go to Cyd, and to nobody else', (await said(cyd, ada, 'les quatre'))?.files === 4 && !(await talk(ben, ada)).some((one) => one.text === 'les quatre') && (await tiles(box(cyd))) === 0)
  await attach(`${box(cyd)} .say`, [note('un.txt'), note('deux.txt')])
  await until(async () => (await tiles(box(cyd))) === 2)

  // ---- folded then opened again; made big in Messages
  await page.fill(say(cyd), 'à finir')
  await press(cyd, 'bonjour de Cyd', '[data-reply]')
  check('a reply shows over its field, there only', await page.isVisible(`${box(cyd)} .replybar`) && !(await page.isVisible(`${box(ben)} .replybar`)) && !(await page.isVisible('#replybar')))
  await page.screenshot({ path: join(shots, '02-file-and-reply.png') })
  await page.click(`${box(cyd)} .dmd-fold`)
  await page.click('#dmdock .dmd-bubble[title="Cyd"]')
  check('folded then opened: draft, reply and files are there', (await page.inputValue(say(cyd))) === 'à finir' && (await tiles(box(cyd))) === 2 && await page.isVisible(`${box(cyd)} .replybar`))
  await page.click(`${box(cyd)} .dmd-grow`)
  await page.waitForSelector('#talk.dm-bubbles')
  await until(async () => (await page.inputValue('#sayinput')) === 'à finir', 5000)
  check('made big: draft, reply and files came along', (await page.inputValue('#sayinput')) === 'à finir' && (await page.locator('#tray .tile').count()) === 2 && await page.isVisible('#replybar'))
  check('and its small window is gone', (await page.locator(box(cyd)).count()) === 0)
  await page.screenshot({ path: join(shots, '03-made-big.png') })
  await page.press('#sayinput', 'Enter')
  const big = await said(cyd, ada, 'à finir')
  check('sent from Messages: the files and the reply', big?.files === 2 && big.reply, JSON.stringify(big))

  // ---- a line: reply, change, react, delete, with Cyd in the main view and Ben small
  await press(ben, 'bonjour de Ben', '[data-reply]')
  await page.fill(say(ben), 'ma réponse')
  await page.press(say(ben), 'Enter')
  check('a reply sent from the window', (await said(ben, ada, 'ma réponse'))?.reply === true)
  await press(ben, 'ma réponse', '[data-edit-line]')
  await page.waitForSelector(`${box(ben)} .editfield`)
  check('the field to change it opens in its window only', (await page.locator('#lines .editfield').count()) === 0)
  await page.fill(`${box(ben)} .editfield`, 'ma réponse corrigée')
  await page.press(`${box(ben)} .editfield`, 'Enter')
  check('changed, at the friend\'s too', !!(await said(ben, ada, 'ma réponse corrigée')))
  const before = JSON.stringify(await talk(ada, cyd))
  await lineOf(ben, 'bonjour de Ben').hover()
  await wait(200)
  const bar = await page.locator(`${box(ben)} .linebar`).boundingBox()
  const under = await lineOf(ben, 'bonjour de Ben').locator('.bub').boundingBox()
  check('the bar is at the line it is about', !!bar && Math.abs(bar.y + bar.height / 2 - under.y) < 30, JSON.stringify([bar, under]))
  await page.screenshot({ path: join(shots, '08-bar.png') })
  await page.locator(`${box(ben)} .linebar [data-quick]`).first().click()
  check('a reaction from the window', !!(await until(() => page.locator(`${box(ben)} .lines .react:not(.add)`).count(), 8000)))
  check('nothing moved in the other conversation, same numbers or not', JSON.stringify(await talk(ada, cyd)) === before && (await page.locator('#lines .react:not(.add)').count()) === 0)
  await lineOf(ben, 'ma réponse corrigée').click({ button: 'right' })
  check('the menu of a line opens', !!(await until(() => page.isVisible('#menu [data-act], #menu button'), 3000)))
  await page.screenshot({ path: join(shots, '04-menu.png') })
  await page.keyboard.press('Escape')
  await lineOf(ben, 'ma réponse corrigée').click({ button: 'right' })
  await page.locator('#menu button', { hasText: 'Supprimer' }).click()
  await page.locator('#menu button', { hasText: 'Supprimer' }).click()
  check('deleted, at the friend\'s too', !!(await until(async () => !(await talk(ben, ada)).some((one) => /corrigée/.test(one.text)), 8000)))
  await page.locator(`${box(ben)} .lines .pic`).first().click()
  check('a press opens the picture in full', !!(await until(() => page.isVisible('#viewerimg'), 5000)))
  await page.keyboard.press('Escape')
  await until(async () => !(await page.isVisible('#viewerimg')), 3000)

  // ---- an encrypted conversation: what leaves its window is sealed as in Messages
  await page.locator('#contactbook .cb-friend-go', { hasText: 'Ben' }).first().click()
  await until(async () => (await page.textContent('#talklabel')).includes('Ben'), 5000)
  if (!(await page.isVisible('#dminfo [data-dm-e2ee-toggle]'))) await page.click('#dminfobtn')
  await page.locator('#dminfo [data-dm-e2ee-toggle]').first().click()
  await until(() => ben.page.evaluate((id) => window.__rooftop.home.isDmE2eeEnabled(id), ada.id))
  await page.locator('#contactbook .cb-friend-go', { hasText: 'Cyd' }).first().click()
  await writes(ben, 'maintenant scellé')
  await page.click('#dmdock .dmd-bubble[title="Ben"]')
  await page.waitForSelector(say(ben))
  await page.fill(say(ben), 'mots scellés')
  await page.press(say(ben), 'Enter')
  await until(async () => (await page.inputValue(say(ben))) === '')
  await attach(`${box(ben)} .say`, [{ name: 'secret.jpg', mimeType: 'image/jpeg', buffer: await picture(120) }])
  await until(async () => (await tiles(box(ben))) === 1)
  await page.fill(say(ben), 'photo scellée')
  await page.press(say(ben), 'Enter')
  /** What the server keeps of Ada's lines: a sealed one says nothing in its own words. */
  const sealed = await until(async () => {
    const last = await ben.page.evaluate((id) => window.__rooftop.home.talk(id).notes.filter((n) => n.from === id).slice(-2).map((n) => ({ sealed: !!n.e2ee, text: n.text, files: n.files?.length ?? 0 })), ada.id)
    return last.length === 2 && last[1].files === 1 && last.every((one) => one.sealed) ? last : null
  }, 15_000)
  check('encrypted: words and picture leave the window sealed', !!sealed, JSON.stringify(sealed ?? await talk(ben, ada)))
  check('encrypted: the picture shows in the window', !!(await until(() => page.evaluate((sel) => { const pic = [...document.querySelectorAll(`${sel} .lines .dm-mine .pic`)].at(-1); return !!pic?.complete && pic.naturalWidth > 100 && /scellée/.test(pic.closest('p').textContent) }, box(ben)), 15_000)))

  // ---- the board, the suggestions
  await page.click(`${box(ben)} .say-emoji`)
  await until(() => page.isVisible('.board'), 3000)
  await wait(400)
  await page.screenshot({ path: join(shots, '05-board.png') })
  const board = await page.locator('.board').first().boundingBox()
  check('the emoji board fits on screen', !!board && board.x >= 0 && board.y >= 0 && board.x + board.width <= 1400 && board.y + board.height <= 860, JSON.stringify(board))
  await page.keyboard.press('Escape')
  await page.click(say(ben))
  await page.keyboard.type(':smil')
  check('typed « : », emojis are suggested in the window', !!(await until(() => page.isVisible(`${box(ben)} .tagbox`), 5000)))
  await wait(200)
  await page.screenshot({ path: join(shots, '06-suggestions.png') })
  await page.keyboard.press('Enter')
  const typed = await page.inputValue(say(ben))
  check('taken there, not in the main field', !typed.includes(':smil') && typed.length > 0 && (await page.inputValue('#sayinput')) === '', typed)

  // ---- a phone: the same, in the panel from the bottom
  await page.fill(say(ben), '')
  await page.setViewportSize({ width: 390, height: 844 })
  await until(() => page.evaluate(() => document.querySelector('#win').classList.contains('compact')), 5000)
  await wait(500)
  if (!(await page.isVisible('#dmdock .dmd-sheet'))) await page.click('#dmdock .dmd-bubble[title="Ben"]')
  await page.waitForSelector(`.dmd-sheet .dmd-win[aria-label="Ben"]`)
  await attach(`${box(ben)} .say`, [{ name: 'soir.jpg', mimeType: 'image/jpeg', buffer: await picture(20) }])
  await until(async () => (await tiles(box(ben))) === 1)
  await page.fill(say(ben), 'depuis le téléphone')
  await wait(300)
  await page.screenshot({ path: join(shots, '07-phone.png') })
  const over = await page.evaluate((sel) => { const one = document.querySelector(sel); return one.scrollWidth - one.clientWidth }, `${box(ben)} .lines`)
  check('a phone: nothing passes the edge', over <= 0, String(over))
  await page.press(say(ben), 'Enter')
  check('a phone: the file leaves with its words', !!(await until(() => page.locator(`${box(ben)} .lines > p[data-message]:not(.pending):has(.pic)`, { hasText: 'depuis le téléphone' }).count(), 15_000)) && (await talk(ben, ada)).at(-1)?.files === 1)
  for (const one of r.people) check(`${one.name}: no page error`, !one.errors.length, one.errors.join(' | '))
} finally {
  await r.close()
}
if (failures.length) { console.log(`\n${failures.length} failed`); process.exit(1) }
console.log('\nall ok')
