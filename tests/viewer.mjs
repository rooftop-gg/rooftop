// A file seen large: a picture, a video, a PDF and a text open in the same window. The mouse, the keys and the fingers do
// there what they do in any viewer, and never close it by surprise. `SHOTS=<folder>` keeps its four faces.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import sharp from 'sharp'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail !== '' ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const root = new URL('..', import.meta.url).pathname
const work = mkdtempSync(join(tmpdir(), 'rooftop-viewer-'))
const clip = join(work, 'toit-sous-la-pluie.webm')
execFileSync('ffmpeg', ['-loglevel', 'error', '-loop', '1', '-i', join(root, 'clients/web/public/assets/ambiances/pluie.webp'), '-f', 'lavfi', '-i', 'sine=frequency=220', '-t', '12', '-r', '12', '-vf', 'scale=960:540', '-c:v', 'libvpx', '-b:v', '400k', '-c:a', 'libopus', clip])
const picture = await sharp(join(root, 'clients/web/public/assets/ambiances/crepuscule.webp')).jpeg({ quality: 88 }).toBuffer()
const small = await sharp(join(root, 'clients/web/public/assets/ambiances/pluie.webp')).resize(1200).png().toBuffer()
const TEXT = '# Soirée jeux, vendredi\n\nRendez-vous à 21 h dans le salon vocal « Lobby ».\n\n## Programme\n- 21 h 00 : tout le monde arrive, test des micros\n- 21 h 15 : première partie, équipes au hasard\n- 22 h 30 : pause\n- 22 h 45 : revanche, on garde les équipes\n\n## À préparer\n- un casque, pour éviter l\'écho\n- la dernière version de Rooftop\n'

// The whole browser, which reads PDFs, where it is installed: the light one the tests use does not.
const whole = await chromium.launch({ channel: 'chromium', args: ['--disable-gpu', '--autoplay-policy=no-user-gesture-required'] }).catch(() => null)
const r = await startRooftop()
try {
  const [desk, phone] = await Promise.all([
    r.person('Mia', { width: 1200, height: 750 }, whole ? { browser: whole } : {}),
    r.person('Lou', { width: 390, height: 844 }, { hasTouch: true, isMobile: true, context: (c) => c.addInitScript(() => {
      window.shared = []
      navigator.canShare = () => true
      navigator.share = async (what) => { window.shared.push({ name: what.files[0].name, type: what.files[0].type, size: what.files[0].size, url: what.url ?? null }) }
    }) }),
  ])
  const { page } = desk
  page.setDefaultTimeout(8000); phone.page.setDefaultTimeout(8000)
  const pdf = await (async () => {
    const maker = await desk.context.newPage()
    await maker.setContent(`<h1 style="font:700 34px sans-serif">Soirée jeux</h1><p>Vendredi, 21 h, salon « Lobby »</p><img style="width:100%" src="data:image/jpeg;base64,${picture.toString('base64')}"><p style="break-before:page">Programme</p>`)
    const bytes = await maker.pdf({ format: 'A4' }); await maker.close(); return bytes
  })()
  await Promise.all([r.openChat(desk), r.openChat(phone)])
  const send = async (files) => {
    const before = await page.locator('.lines p[data-message]').count()
    await page.evaluate(async (list) => {
      const move = new DataTransfer()
      for (const one of list) move.items.add(new File([Uint8Array.from(atob(one.bytes), (c) => c.charCodeAt(0))], one.name, { type: one.type }))
      document.querySelector('#sayinput').dispatchEvent(new ClipboardEvent('paste', { clipboardData: move, bubbles: true, cancelable: true }))
    }, files.map((one) => ({ ...one, bytes: Buffer.from(one.bytes).toString('base64') })))
    await wait(600)
    await page.focus('#sayinput'); await page.keyboard.press('Enter')
    check(`sent: ${files.map((one) => one.name).join(', ')}`, await until(async () => (await page.locator('.lines p[data-message]').count()) > before, 15_000))
  }
  await send([{ name: 'toit-crepuscule.jpg', type: 'image/jpeg', bytes: picture }, { name: 'toit-pluie.png', type: 'image/png', bytes: small }, { name: 'toit-sous-la-pluie.webm', type: 'video/webm', bytes: readFileSync(clip) }])
  await send([{ name: 'seule.png', type: 'image/png', bytes: small }])
  await send([{ name: 'soiree-jeux.pdf', type: 'application/pdf', bytes: pdf }])
  await send([{ name: 'soiree-jeux.md', type: 'text/markdown', bytes: Buffer.from(TEXT) }])

  const at = async (p) => p.evaluate(() => {
    const image = document.querySelector('#viewerimg')?.getBoundingClientRect(), video = document.querySelector('.viewerslide:not([inert]) video')
    return { open: !document.querySelector('#viewer').hidden, name: document.querySelector('#viewername').textContent, says: document.querySelector('#viewersays').textContent, zoom: document.querySelector('.viewerzoom').textContent, bare: document.querySelector('#viewer').classList.contains('bare'), image: image && { x: image.x, y: image.y, width: image.width, height: image.height }, playing: video ? !video.paused : null, time: video?.currentTime ?? 0 }
  })
  const shot = async (p, name) => { if (process.env.SHOTS) { await wait(400); await p.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) } }
  const is = (p, says, fn) => until(async () => fn(await at(p)), 4000).then(async (ok) => check(says, !!ok, ok ? '' : JSON.stringify(await at(p))))

  // ---- the mouse and the keys
  const desktop = async () => {
  const first = page.locator('.lines .pic').first()
  await first.click()
  await is(page, 'a picture says its name, its size and its place in the message', (v) => v.open && v.name === 'toit-crepuscule.jpg' && / · 1 sur 3$/.test(v.says) && /[KM]o/.test(v.says) && v.zoom === '100 %')
  await shot(page, 'web-1')
  const rest = (await at(page)).image
  const px = rest.x + rest.width * 0.7, py = rest.y + rest.height * 0.3
  await page.mouse.click(px, py)
  await wait(350)
  await is(page, 'a click on the picture does not close', (v) => v.open && v.zoom === '100 %')
  await page.mouse.dblclick(px, py)
  await is(page, 'a double click zooms in 2,5 times', (v) => v.zoom === '250 %')
  await wait(250)
  const zoomed = (await at(page)).image
  check('around the pointer', Math.abs((px - zoomed.x) / zoomed.width - 0.7) < 0.01 && Math.abs((py - zoomed.y) / zoomed.height - 0.3) < 0.01)
  await page.mouse.move(600, 380); await page.mouse.down(); await page.mouse.move(5, 5, { steps: 8 })
  await page.mouse.up()
  await is(page, 'a drag moves it, and letting go over the dark does not close', (v) => v.open && v.zoom === '250 %' && v.image.x < zoomed.x)
  await page.mouse.move(600, 380); await page.mouse.down(); await page.mouse.move(-3000, 380, { steps: 5 }); await page.mouse.up()
  await is(page, 'its edge stops at the edge of the window', (v) => Math.abs(v.image.x + v.image.width - 1200) < 1.5)
  await page.keyboard.press('ArrowRight')
  await is(page, 'zoomed, an arrow does not change picture', (v) => v.name === 'toit-crepuscule.jpg')
  await page.keyboard.press('0')
  await is(page, '0 fits it again', (v) => v.zoom === '100 %')
  await page.keyboard.press('+')
  await is(page, '+ zooms', (v) => v.zoom === '125 %')
  await page.keyboard.press('-')
  await page.mouse.move(400, 300); await page.mouse.wheel(0, -120)
  await is(page, 'the wheel zooms', (v) => Number.parseInt(v.zoom, 10) > 115)
  await page.click('.viewerzoom')
  await is(page, 'the percentage puts it back', (v) => v.zoom === '100 %')
  await page.click('#viewercopy')
  check('the picture itself is copied', await until(() => page.evaluate(async () => (await navigator.clipboard.read())[0].types.includes('image/png')), 4000))
  const saving = page.waitForEvent('download')
  await page.click('#viewersave')
  check('it is saved under its name', (await saving).suggestedFilename() === 'toit-crepuscule.jpg')
  await page.keyboard.press('ArrowRight')
  await is(page, 'the right arrow shows the next one', (v) => v.name === 'toit-pluie.png' && / · 2 sur 3$/.test(v.says))
  await page.click('#viewerafter')
  await is(page, 'the video of the message follows, and plays', (v) => v.name === 'toit-sous-la-pluie.webm' && v.playing === true)
  await page.keyboard.press('Space')
  await is(page, 'Space pauses it, and does not close', (v) => v.open && v.playing === false)
  await shot(page, 'web-2')
  await page.keyboard.press('Space')
  await is(page, 'Space plays it again', (v) => v.open && v.playing === true)
  await page.keyboard.press('ArrowRight')
  await is(page, 'past the last one, nothing moves', (v) => v.name === 'toit-sous-la-pluie.webm')
  await page.keyboard.press('ArrowLeft')
  await is(page, 'the left arrow goes back', (v) => v.name === 'toit-pluie.png')
  await page.keyboard.press('Escape')
  await is(page, 'Escape closes', (v) => !v.open)
  // From the conversation's own player, the key that used to close.
  await page.locator('.mediacard.video .mediaexpand').click()
  await is(page, 'the video opens large and plays', (v) => v.open && v.playing === true && v.time > 0)
  await page.keyboard.press('Space')
  await is(page, 'Space just after opening pauses, and never closes', (v) => v.open && v.playing === false)
  await page.keyboard.press('Escape')
  check('closed, the conversation keeps the time', await until(() => page.evaluate(() => document.querySelector('.mediacard video').currentTime > 0), 3000))
  await page.locator('.lines .pic').nth(2).click()
  await is(page, 'a picture alone says no number, and has no arrow', (v) => v.name === 'seule.png' && !/sur/.test(v.says))
  check('no arrow', !(await page.isVisible('#viewerafter')) && !(await page.isVisible('#viewerbefore')))
  await page.mouse.click(20, 600)
  await is(page, 'a click on the dark closes', (v) => !v.open)
  await page.locator('.lines .filecard').first().click()
  check('a PDF is read in the window, or says it cannot be', await until(() => page.evaluate(() => !!document.querySelector('.viewerpage, .viewerstate') && document.querySelector('.viewerstate')?.textContent !== '…'), 5000), await page.evaluate(() => document.querySelector('.viewerpage') ? 'read' : document.querySelector('.viewerstate').textContent))
  await shot(page, 'web-3')
  await page.keyboard.press('Escape')
  await page.locator('.lines .filecard').nth(1).click()
  check('a text is read in the window', await until(() => page.evaluate(() => document.querySelector('.viewertext')?.textContent.includes('21 h 15')), 5000))
  check('code keeps its columns: a letter is as wide as another', await page.evaluate(() => /monospace$/.test(getComputedStyle(document.querySelector('.viewertext')).fontFamily)))
  await page.click('#viewercopy')
  check('all of it is copied', await until(() => page.evaluate(async () => (await navigator.clipboard.readText()).includes('Rooftop')), 3000))
  await shot(page, 'web-4')
  await page.keyboard.press('Escape')
  await is(page, 'Escape closes a document', (v) => !v.open)
  // Deciphered here, a file has a `blob:` address: the page must be allowed to read it.
  check('a deciphered file can be read by the page', await page.evaluate(async () => (await (await fetch(URL.createObjectURL(new Blob(['ok'])))).text()) === 'ok'))

  }
  // ---- the fingers
  const thumb = async () => {
  const p = phone.page, touch = await phone.context.newCDPSession(p)
  const fingers = (type, points, at) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })), ...(at ? { timestamp: at } : {}) })
  // The speed of a hand is said with each event: a busy machine does not slow it down.
  const drag = async (from, to, ms = 160, steps = 8) => {
    const start = Date.now() / 1000, when = (i) => start + (ms * i) / steps / 1000
    await fingers('touchStart', [from], start)
    for (let i = 1; i <= steps; i++) { await wait(ms / steps); await fingers('touchMove', [[from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps]], when(i)) }
    await fingers('touchEnd', [], when(steps) + 0.004)
  }
  const tap = async (x, y, at) => { await fingers('touchStart', [[x, y]], at); await fingers('touchEnd', [], at && at + 0.03) }
  const twice = async (x, y) => { const start = Date.now() / 1000; await tap(x, y, start); await tap(x, y, start + 0.12) }
  const open = async () => { await p.locator('.lines .pic').first().scrollIntoViewIfNeeded(); await p.locator('.lines .pic').first().tap({ timeout: 3000 }); await is(p, 'phone: the picture opens', (v) => v.open && v.name === 'toit-crepuscule.jpg'); await wait(350) }
  await open()
  await tap(195, 420)
  await is(p, 'phone: a tap puts the bars away, and does not close', (v) => v.open && v.bare)
  await wait(350); await tap(195, 420)
  await is(p, 'phone: another brings them back', (v) => v.open && !v.bare)
  await wait(350)
  await drag([300, 420], [120, 430])
  await is(p, 'phone: a swipe shows the next one', (v) => v.name === 'toit-pluie.png')
  await wait(300); await drag([120, 420], [300, 430])
  await is(p, 'phone: a swipe the other way comes back', (v) => v.name === 'toit-crepuscule.jpg')
  await wait(300); await drag([195, 420], [195, 470], 700)
  await wait(300)
  await is(p, 'phone: a short drag down springs back', (v) => v.open && Math.abs(v.image.y + v.image.height / 2 - 422) < 2)
  await twice(195, 420)
  await is(p, 'phone: a double tap zooms in 2,5 times', (v) => v.zoom === '250 %' && !v.bare)
  await wait(300)
  await drag([300, 420], [60, 420]); await drag([195, 300], [195, 620], 90)
  await is(p, 'phone: zoomed, a finger moves the picture: it neither turns nor closes', (v) => v.open && v.name === 'toit-crepuscule.jpg' && v.zoom === '250 %')
  // The second tap is read late, as on a slow phone: the bars moved in between, and come back.
  await wait(350); { const start = Date.now() / 1000; await tap(195, 420, start); await wait(320); await tap(195, 420, start + 0.12) }
  await is(p, 'phone: a double tap comes back, bars as they were', (v) => v.zoom === '100 %' && !v.bare)
  await wait(300)
  await fingers('touchStart', [[170, 420], [220, 420]]); for (let i = 1; i <= 6; i++) { await wait(20); await fingers('touchMove', [[170 - i * 12, 420], [220 + i * 12, 420]]) } await fingers('touchEnd', [])
  await is(p, 'phone: two fingers zoom', (v) => Number.parseInt(v.zoom, 10) > 200 && v.open)
  await p.click('#viewershare')
  check('phone: Share gives the file itself, with its name', await until(() => p.evaluate((size) => { const [one] = window.shared; return one?.name === 'toit-crepuscule.jpg' && one.type === 'image/jpeg' && one.size > size && one.url === null }, 1000), 4000), JSON.stringify(await p.evaluate(() => window.shared)))
  await shot(p, 'phone-zoomed')
  await p.click('#viewerclose')
  await is(p, 'phone: the cross closes', (v) => !v.open)
  await open(); await shot(p, 'phone-picture')
  await drag([195, 380], [200, 620], 200)
  await is(p, 'phone: a long drag down closes', (v) => !v.open)
  await open()
  await drag([195, 380], [195, 490], 40, 4)
  await is(p, 'phone: a flick closes', (v) => !v.open)
  await open()
  await p.evaluate(() => history.back())
  await is(p, 'phone: the back gesture closes the picture, not the conversation', (v) => !v.open)
  check('phone: the conversation is still there', await p.isVisible('#sayinput'))
  await p.locator('.lines .filecard').nth(1).tap()
  await until(() => p.evaluate(() => !!document.querySelector('.viewertext')), 4000)
  await drag([195, 300], [195, 600], 120)
  await is(p, 'phone: dragging a text scrolls it, and does not close', (v) => v.open)
  await shot(p, 'phone-text')
  }
  await Promise.all([desktop(), thumb()].map((story) => story.catch((error) => check('the story runs to its end', false, error.stack.slice(0, 400)))))
  for (const one of [desk, phone]) check(`${one.name}: no error in the page`, one.errors.length === 0, one.errors.join(' | '))
} catch (error) { check('the story runs to its end', false, error.stack) }
finally { rmSync(work, { recursive: true, force: true }); await whole?.close(); await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED` : '\nall good')
process.exit(failures.length ? 1 : 0)
