// Someone who comes from Discord, from the link a friend sends them to the habits they bring: straight into the voice
// room, their screen shared, ten photos pasted at once, a clip, a phone photo, a file the server refuses, a network
// that drops while a file goes, an answer that tags them, and the next day. Real calls and real uploads between two
// browsers. Throwaway server and accounts, Chromium without GPU (nobody sees it).
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { signIn } from './account-service.mjs'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const work = mkdtempSync(join(tmpdir(), 'rooftop-from-discord-'))
const clip = join(work, 'clip.webm')
execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15:duration=1', '-c:v', 'libvpx', '-y', clip])

/** Files pasted in the field, as Ctrl+V does: `photos` drawn here, the others given by name and bytes. */
const paste = (page, photos, others = []) => page.evaluate(async ({ photos, others }) => {
  const data = new DataTransfer()
  for (let i = 0; i < photos; i++) {
    const canvas = Object.assign(document.createElement('canvas'), { width: 400, height: 300 })
    const paint = canvas.getContext('2d')
    paint.fillStyle = `hsl(${Math.random() * 360} 70% 50%)`
    paint.fillRect(0, 0, 400, 300)
    paint.fillText(String(Math.random()), 20, 20)
    data.items.add(new File([await new Promise((done) => canvas.toBlob(done, 'image/png'))], `photo-${i + 1}.png`, { type: 'image/png' }))
  }
  for (const one of others) data.items.add(new File([Uint8Array.from(atob(one.bytes), (c) => c.charCodeAt(0))], one.name, { type: one.type }))
  document.querySelector('#sayinput').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
}, { photos, others })
const bytes = (data) => Buffer.from(data).toString('base64')
const waiting = (page) => page.evaluate(() => document.querySelectorAll('#tray .tile').length)
/** The message with these words, as `page` shows it: how many pictures really drawn, videos, files. */
const shown = (page, words) => page.evaluate((said) => {
  const line = [...document.querySelectorAll('#lines [data-message]')].find((one) => one.textContent.includes(said))
  if (!line) return null
  const pictures = [...line.querySelectorAll('img.pic')]
  pictures.forEach((one) => { one.loading = 'eager' })
  return { pictures: pictures.length, drawn: pictures.filter((one) => one.naturalWidth > 0).length, videos: line.querySelectorAll('video').length, text: line.textContent }
}, words)

const r = await startRooftop()
try {
  const maya = await r.person('Maya')
  await r.talk(maya)
  await maya.page.locator('#contactbook .cb-room.live .cb-room-go').first().click()
  await maya.page.click('#roominvite')
  const link = await until(() => maya.page.evaluate(() => navigator.clipboard.readText()))
  check('Maya copies one link to paste on Discord', /\/i\//.test(link ?? ''), String(link))

  // ---- the link, pressed by someone who has nothing
  const context = await maya.context.browser().newContext({ locale: 'fr-FR', viewport: { width: 1440, height: 900 }, permissions: ['microphone', 'clipboard-read', 'clipboard-write'] })
  const front = await maya.page.evaluate(() => window.rooftopConfig.front)
  await context.addInitScript((address) => { window.rooftopConfig = { front: address } }, front)
  await context.addInitScript(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 1280, height: 720 })
      const paint = canvas.getContext('2d')
      let frame = 0
      setInterval(() => { frame += 1; paint.fillStyle = `hsl(${frame % 360} 60% 40%)`; paint.fillRect(0, 0, 1280, 720) }, 33)
      return canvas.captureStream(30)
    }
  })
  await context.route('https://zenhook.dev/**', (route) => route.abort())
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const theo = { page }
  await page.goto(link, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#door .act.first')
  check('the page says where the link leads before asking anything', (await page.textContent('#door')).includes('Rejoindre') && !(await page.$('#door input')))
  await page.click('#door .act:not(.first)')
  await signIn(page, 'theo@example.com', 'Theo')
  check('an address, a code, a name: in the server', !!(await until(() => page.evaluate(() => window.__rooftop.net.status === 'online'))))
  // Whatever greets a newcomer closes as they would close it.
  await wait(800)
  if (process.env.ROOFTOP_SHOTS) await page.screenshot({ path: join(process.env.ROOFTOP_SHOTS, 'from-discord-first.png') })
  await page.keyboard.press('Escape')

  // ---- the voice room, then the screen
  await wait(500)
  if (process.env.ROOFTOP_SHOTS) await page.screenshot({ path: join(process.env.ROOFTOP_SHOTS, 'from-discord-room.png') })
  const mayaRoom = await maya.page.evaluate(() => window.__rooftop.voice.channel)
  check('their friend is on screen, not in the call before they choose to', (await page.isVisible('.roomstage .stage-seat, #roomstage .stage-seat')) && !(await page.evaluate(() => window.__rooftop.voice.channel)))
  await page.locator('#roomstage button', { hasText: 'Rejoindre' }).filter({ visible: true }).first().click({ timeout: 8000 })
  check('in the voice room with Maya', !!(await until(() => page.evaluate((id) => window.__rooftop.voice.channel === id, mayaRoom))))
  const hears = (one) => until(() => one.page.evaluate(async () => Object.values(await window.__rooftop.voice.stats()).some((peer) => peer.audio > 0)), 20_000)
  check('each hears the other', !!(await hears(maya)) && !!(await hears(theo)))
  const theoId = await page.evaluate(() => window.__rooftop.net.me)
  await page.locator('[data-feature="dock.screen_share"]:visible').first().click()
  check('the screen goes out in one click', !!(await until(() => page.evaluate(() => window.__rooftop.voice.sharing))))
  await until(() => maya.page.evaluate((id) => { const see = document.querySelector(`[data-watch="${id}"]`); see?.click(); return !!see }, theoId))
  check('and Maya sees it move', !!(await until(() => maya.page.evaluate((id) => (window.__rooftop.voice.screens.get(id)?.currentTime ?? 0) > 0.5, theoId))))

  // ---- photos and files, as they did there
  await r.openChat(maya)
  await r.openChat(theo)
  await paste(page, 10)
  check('ten photos wait above the field', !!(await until(async () => (await waiting(page)) === 10, 5000)), String(await waiting(page)))
  await page.fill('#sayinput', 'nos vacances')
  await page.keyboard.press('Enter')
  const album = await until(async () => { const one = await shown(maya.page, 'nos vacances'); return one?.drawn === 10 && one }, 30_000)
  check('Maya gets one message with the ten photos', !!album, JSON.stringify(await shown(maya.page, 'nos vacances')))

  const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic\0\0\0\0mif1heic'), Buffer.alloc(400, 7)])
  await paste(page, 0, [{ name: 'clip.webm', type: 'video/webm', bytes: bytes(readFileSync(clip)) }, { name: 'IMG_0042.HEIC', type: 'image/heic', bytes: bytes(heic) }])
  await until(async () => (await waiting(page)) === 2, 8000)
  await page.fill('#sayinput', 'le clip et la photo')
  await page.keyboard.press('Enter')
  // Refused on the message itself (docs/sending.md): nothing leaves before they take that file off.
  const refused = (name) => page.locator(`#lines > p.pending [data-drop-file][aria-label$="${name}"]`)
  check('a phone photo this browser cannot read says so on the message, and is not sent with its place', !!(await until(async () => (await refused('IMG_0042.HEIC').count()) === 1 && (await page.inputValue('#sayinput')) === '', 10_000)) && !(await shown(maya.page, 'le clip et la photo')))
  await refused('IMG_0042.HEIC').click()
  const mixed = await until(() => shown(maya.page, 'le clip et la photo'), 20_000)
  check('the clip goes and is a video', mixed?.videos === 1 && !mixed.text.includes('IMG_0042'), JSON.stringify(mixed))

  // One file the server refuses among good ones: the others and the words wait on the message.
  await paste(page, 2, [{ name: 'notes.txt', type: 'text/plain', bytes: bytes([0, 1, 2, 3, 0, 255, 254]) }])
  await until(async () => (await waiting(page)) === 3, 5000)
  await page.fill('#sayinput', 'trois fichiers')
  await page.keyboard.press('Enter')
  check('one refused file: said on the message, the two others and the words wait with it', !!(await until(async () => (await refused('notes.txt').count()) === 1, 15_000)) && !(await shown(maya.page, 'trois fichiers')))
  await refused('notes.txt').click()
  check('taken off, the two others leave', !!(await until(async () => (await shown(maya.page, 'trois fichiers'))?.drawn === 2, 15_000)))

  // They become friends, from the profile either opens.
  const [theoHome, mayaHome] = [await page.evaluate(() => window.__rooftop.home.me), maya.id]
  await page.evaluate(() => window.__rooftop.home.add('Maya'))
  await until(() => maya.page.evaluate((id) => window.__rooftop.home.asks.has(id), theoHome))
  await maya.page.evaluate((id) => window.__rooftop.home.accept(id), theoHome)
  check('friends in one ask', !!(await until(() => page.evaluate((id) => window.__rooftop.home.friends.has(id), mayaHome))))

  // The network drops while a file goes, and they are elsewhere by then.
  let fail
  const failing = new Promise((done) => { fail = done })
  await page.route('**/api/files**', async (route) => { await failing; await route.abort() })
  await paste(page, 1)
  await until(async () => (await waiting(page)) === 1, 5000)
  await page.fill('#sayinput', 'phrase importante')
  await page.keyboard.press('Enter')
  await wait(300)
  await page.click('#spacerail .sr-dm')
  if (process.env.ROOFTOP_SHOTS) { await wait(600); await page.screenshot({ path: join(process.env.ROOFTOP_SHOTS, 'from-discord-messages.png') }) }
  await page.getByText('Maya', { exact: true }).filter({ visible: true }).first().click({ timeout: 8000 })
  await until(async () => (await page.inputValue('#sayinput')) === '', 3000)
  fail()
  await wait(1500)
  const elsewhere = await page.inputValue('#sayinput')
  await page.unroute('**/api/files**')
  await page.click('#spacerail [data-space-slug="hub"]')
  await r.openChat(theo)
  const gone = await until(async () => (await shown(maya.page, 'phrase importante'))?.drawn === 1, 30_000)
  check('the message leaves by itself where it was written, and nothing shows in the conversation opened meanwhile', elsewhere === '' && !!gone, JSON.stringify({ elsewhere, gone }))

  // ---- a tag, and the next day
  await maya.page.fill('#sayinput', '@Theo bienvenue ici')
  await maya.page.keyboard.press('Escape')
  await maya.page.press('#sayinput', 'Enter')
  check('a tag reaches them', !!(await until(async () => (await shown(page, 'bienvenue ici')))))
  check('the call held all along', await page.evaluate((id) => window.__rooftop.voice.channel === id, mayaRoom))
  await page.goto(`${new URL(link).origin}/app/`)
  check('back the next day: known, nothing asked again', !!(await until(() => page.evaluate(() => window.__rooftop.net.status === 'online' && !document.querySelector('#door input')))))
  check('no error in the pages', !errors.length && !maya.errors.filter((one) => !/file|upload/i.test(one)).length, [...errors, ...maya.errors].join(' | '))
  await context.close()
} catch (error) { check('ran to the end', false, error.stack) } finally { await r.close(); rmSync(work, { recursive: true, force: true }) }
console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
