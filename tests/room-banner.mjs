// A room's banner, in real browsers: set from the room's settings, it shows over the room's text, for who set it and
// for who comes in, on a phone too. Throwaway server and accounts, Chromium without GPU.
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

  // A wide picture, made in the page, picked from « Ajouter une bannière ».
  const png = Buffer.from(await ayk.page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1200, height: 400 })
    const paint = canvas.getContext('2d')
    paint.fillStyle = '#1e40af'; paint.fillRect(0, 0, 1200, 400); paint.fillStyle = '#facc15'; paint.fillRect(100, 100, 1000, 200)
    return canvas.toDataURL('image/png').split(',')[1]
  }), 'base64')
  await ayk.page.locator('#contactbook .cb-room-go', { hasText: 'Tournoi' }).first().click({ button: 'right' })
  await ayk.page.locator('.menu button', { hasText: /Réglages du salon|Room settings/ }).click()
  await ayk.page.waitForSelector('#roommodal .rm-card')
  const chooser = ayk.page.waitForEvent('filechooser')
  await ayk.page.locator('#roommodal button', { hasText: 'Ajouter une bannière' }).click()
  await (await chooser).setFiles({ name: 'banniere.png', mimeType: 'image/png', buffer: png })
  const banner = await until(() => dan.page.evaluate((id) => window.__rooftop.net.channels.find((one) => one.id === id)?.banner, room))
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
  // On a phone, the room's chat.
  await dan.page.setViewportSize({ width: 390, height: 844 })
  check('on a phone too', !!(await until(() => dan.page.evaluate((id) => [...document.querySelectorAll('img.room-banner-img')].some((img) => img.src.includes(id) && img.checkVisibility() && img.getBoundingClientRect().width > 100), banner), 8000)), await where(dan))
} catch (error) {
  check('ran to the end', false, error.stack)
} finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED` : '\nall ok')
process.exit(failures.length ? 1 : 0)
