// A room's banner, in real browsers: set from the room's settings, it shows over the room's text, for who set it and
// for who comes in, on a phone too. Throwaway server and accounts, Chromium without GPU.
import assert from 'node:assert/strict'
import { startRooftop, until } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startRooftop()
try {
  const ayk = await r.person('Ayk')
  const dan = await r.person('Dan')
  await ayk.page.click('#spacerail .sr-add')
  await ayk.page.fill('#addspacemodal #asm-name', 'Arène')
  await ayk.page.locator('#addspacemodal .asm-opt', { hasText: /Public/ }).click()
  await ayk.page.click('#addspacemodal .asm-submit')
  await until(() => ayk.page.evaluate(() => window.__rooftop.net.status === 'online' && window.__rooftop.net.info?.name === 'Arène'), 15_000)
  const base = await ayk.page.evaluate(() => window.__rooftop.net.base)
  await dan.page.evaluate((b) => window.__rooftop.openSpace(b), base)
  await until(() => dan.page.evaluate((b) => window.__rooftop.net.status === 'online' && window.__rooftop.net.base.replace(/\/$/, '') === b.replace(/\/$/, '') && !!window.__rooftop.net.me, base), 15_000)

  await ayk.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Tournoi', kind: 'text' }))
  const room = await until(() => ayk.page.evaluate(() => window.__rooftop.net.channels.find((one) => one.kind === 'text' && one.name === 'Tournoi')?.id))
  await until(() => ayk.page.isVisible('#contactbook .cb-room.text-only .cb-room-go:has-text("Tournoi")'))

  await ayk.page.locator('#contactbook .cb-room-go', { hasText: 'Tournoi' }).first().click({ button: 'right' })
  await ayk.page.locator('.menu button', { hasText: /Réglages du salon|Room settings/ }).click()
  await ayk.page.waitForSelector('#roommodal .rm-card')
  const { page } = ayk
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 160
    canvas.height = 320
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'red'
    ctx.fillRect(0, 0, 160, 320)
    ctx.fillStyle = 'blue'
    ctx.fillRect(0, 150, 160, 20)
    const net = window.__rooftop.net
    const upload = net.upload.bind(net)
    window.uploads = 0
    net.upload = (...args) => { window.uploads++; return upload(...args) }
    return canvas.toDataURL().split(',')[1]
  })
  const choose = async () => {
    const file = page.waitForEvent('filechooser')
    await page.locator('#roommodal button', { hasText: /Ajouter une bannière|Add banner/ }).click()
    await (await file).setFiles({ name: 'portrait.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') })
    await page.waitForSelector('.room-banner-preview img')
  }
  await choose()
  const widths = await page.locator('.room-banner-preview img').evaluateAll(async images => Promise.all(images.map(async image => {
    await image.decode()
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.drawImage(image, 0, 0)
    return [image.naturalWidth, image.naturalHeight, ctx.getImageData(5, 5, 1, 1).data[2], image.width]
  })))
  assert.deepEqual(widths.map(a => a.slice(0, 3)), [[1600, 200, 255], [1600, 200, 255]])
  assert.ok(widths[0][3] > widths[1][3])
  await page.click('.room-banner-preview .b-soft')
  await page.waitForSelector('.room-banner-preview', { state: 'detached' })
  assert.equal(await page.evaluate(() => window.uploads), 0)
  await choose()
  await page.click('.room-banner-preview .b-main')
  const banner = await until(() => dan.page.evaluate((id) => window.__rooftop.net.channels.find((one) => one.id === id)?.banner, room))
  assert.equal(await page.evaluate(() => window.uploads), 1)
  check('the banner is set, and the room carries it', !!banner, String(banner))
  check('the settings show it', !!(await until(() => ayk.page.isVisible('#roommodal .rm-banner-img'))))
  await ayk.page.keyboard.press('Escape')

  /** The banner's picture on screen, anywhere but in the room's settings. */
  const shows = (one) => one.page.evaluate((id) => [...document.querySelectorAll('img')].some((img) => img.src.includes(id) && !img.closest('#roommodal') && img.checkVisibility() && img.getBoundingClientRect().width > 100)
    || [...document.querySelectorAll('*')].some((el) => !el.closest('#roommodal') && getComputedStyle(el).backgroundImage.includes(id) && el.checkVisibility()), banner)

  const textRow = '#contactbook .cb-room.text-only .cb-room-go:has-text("Tournoi")'
  const where = (one) => one.page.evaluate((id) => [...document.querySelectorAll('img')].filter((img) => img.src.includes(id)).map((img) => `${img.className} in ${img.parentElement?.className} visible=${img.checkVisibility()} w=${Math.round(img.getBoundingClientRect().width)}`).join(' ; ') || 'nowhere', banner)
  await dan.page.click(textRow)
  check('Dan sees the banner over the text channel', !!(await until(() => shows(dan), 8000)), await where(dan))
  await ayk.page.click(textRow)
  check('Ayk sees the banner over the text channel', !!(await until(() => shows(ayk), 8000)), await where(ayk))
  const ratio = () => dan.page.locator('.room-banner-img').evaluate(el => {
    const rect = el.getBoundingClientRect()
    return Math.abs(rect.height - Math.min(88, rect.width / 8)) <= 1.1
  })
  check('same crop on desktop', await ratio())
  for (const width of [2560, 3440]) {
    await dan.page.setViewportSize({ width, height: 940 })
    check('banner height capped at ' + width, await ratio())
  }
  // On a phone, the room's chat.
  await dan.page.setViewportSize({ width: 390, height: 844 })
  check('on a phone too', !!(await until(() => dan.page.evaluate((id) => [...document.querySelectorAll('img.room-banner-img')].some((img) => img.src.includes(id) && img.checkVisibility() && img.getBoundingClientRect().width > 100), banner), 8000)), await where(dan))
  check('same crop on mobile', await ratio())
} catch (error) {
  check('ran to the end', false, error.stack)
} finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED` : '\nall ok')
process.exit(failures.length ? 1 : 0)
