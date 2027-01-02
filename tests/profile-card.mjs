// The profile changes where it is seen: its photo, the frame of a photo, its colour, its name, its message and its status
// are in the card itself, with no window over it.
import sharp from 'sharp'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail !== '' ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
// Red on the left, green in the middle, blue on the right: what the frame keeps shows in its colour.
const bands = await sharp({ create: { width: 900, height: 300, channels: 3, background: '#00ff00' } })
  .composite([['#ff0000', 0], ['#0000ff', 600]].map(([background, left]) => ({ input: { create: { width: 300, height: 300, channels: 3, background } }, left, top: 0 }))).png().toBuffer()
const photo = { name: 'bands.png', mimeType: 'image/png', buffer: bands }

const r = await startRooftop()
try {
  await Promise.all([['Mia', 1200, 750, {}], ['Lou', 360, 800, { hasTouch: true, isMobile: true }]].map(async ([who, width, height, options]) => {
    const at = `${width}x${height}`
    const { page } = await r.person(who, { width, height }, options)
    page.setDefaultTimeout(10_000)
    const shot = async (name) => { if (process.env.SHOTS) { await wait(350); await page.screenshot({ path: `${process.env.SHOTS}/${name}-${width}.png` }) } }
    const card = page.locator('#settings .prof-hero')
    const inCard = async () => (await page.locator('[role=dialog]:visible, .asm-back:visible').count()) === 0 && page.evaluate(() => { const c = document.querySelector('#settings .prof-hero'); return c.scrollWidth <= c.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth })
    await page.locator(width < 500 ? '#mobtab-prof' : '.udock-gear').locator('visible=true').first().click()
    if (width > 500) await page.click('#settings-tab-profile')
    await card.waitFor()
    check(`${at}: the status is in the card`, (await card.locator('.prof-presence [role=radio]').count()) === 4 && (await page.locator('#settings .sdot-busy').count()) === 1)
    await shot('1-card')

    // The status and the message.
    await card.locator('[role=radio]').nth(2).click()
    check(`${at}: the status is taken`, await until(async () => (await card.locator('[role=radio]').nth(2).getAttribute('aria-checked')) === 'true', 3000))
    await card.locator('[role=radio]').nth(0).click()
    await card.locator('.prof-mood-in').fill('En raid ce soir')
    await card.locator('.prof-mood-in').press('Enter')
    check(`${at}: the message is kept, and its button goes`, await until(async () => (await card.locator('.prof-mood-in').inputValue()) === 'En raid ce soir' && !(await card.locator('.prof-mood button').isVisible()), 4000))

    // The name.
    await card.locator('.prof-edit-btn').click()
    await shot('4-name')
    check(`${at}: the name says its rule`, /32/.test(await card.locator('.prof-hint').textContent()))
    await card.locator('.prof-name-in').fill('   ')
    await card.locator('.prof-name-in').press('Enter')
    check(`${at}: an empty name is refused under its field`, await card.locator('.prof-err').isVisible())
    await card.locator('.prof-name-in').fill('Capitaine')
    await card.locator('.prof-name-in').press('Enter')
    check(`${at}: the name changes, the @handle stays`, await until(async () => (await card.locator('.prof-name').textContent()) === 'Capitaine' && (await card.locator('.prof-handle').textContent()) === `@${who}`, 4000))

    // The photo and the colour.
    await card.locator('.prof-ava-btn').click()
    check(`${at}: the photo and the colour open in the card`, (await card.locator('.prof-panel').isVisible()) && await inCard())
    await card.locator('.prof-preset').nth(8).click()
    check(`${at}: a ready-made picture is taken`, await until(async () => (await card.locator('.prof-preset.on').count()) === 1 && (await card.locator('.prof-photo-out').isVisible()), 4000))
    await shot('2-photo')
    await card.locator('.prof-avatars-more').click()
    check(`${at}: the 32 pictures show`, (await card.locator('.prof-preset').count()) === 32)
    await card.locator('.prof-avatars-more').click()
    const banner = () => page.evaluate(() => document.querySelector('.prof-banner').style.getPropertyValue('--banner-mid'))
    const before = await banner()
    await card.locator('.prof-swatch').nth(0).click()
    check(`${at}: the colour shows on the banner`, await until(async () => (await card.locator('.prof-swatch').nth(0).getAttribute('aria-pressed')) === 'true' && (await banner()) !== before, 4000))

    // The frame.
    const pick = async (from) => { const chooser = page.waitForEvent('filechooser'); await from.click(); await (await chooser).setFiles(photo) }
    await pick(card.locator('.prof-panel-acts .b-main'))
    await card.locator('.prof-crop-stage').waitFor()
    check(`${at}: the frame is in the card`, await inCard())
    await card.locator('.prof-crop-row button').first().click()
    const seen = () => page.evaluate(() => document.querySelector('.prof-crop-img').style.transform)
    const middle = await seen()
    const box = await card.locator('.prof-crop-stage').boundingBox()
    await page.mouse.move(box.x + 120, box.y + 120)
    await page.mouse.down()
    await page.mouse.move(box.x + 900, box.y + 120, { steps: 6 })
    await page.mouse.up()
    check(`${at}: the picture follows the hand, and never leaves the frame`, (await seen()) !== middle && await page.evaluate(() => { const s = document.querySelector('.prof-crop-stage').getBoundingClientRect(), i = document.querySelector('.prof-crop-stage img').getBoundingClientRect(); return i.left <= s.left + 1 && i.right >= s.right - 1 }))
    await shot('3-crop')
    await pick(card.locator('.prof-crop-row button', { hasText: /Autre image|Other image/ }))
    await until(async () => (await seen()) !== '', 3000)
    check(`${at}: another picture starts in the middle`, await until(async () => (await seen()) === middle, 3000), await seen())
    const kept = await card.locator('.prof-ava').getAttribute('src')
    await card.locator('.prof-crop-row button', { hasText: /Annuler|Cancel/ }).click()
    check(`${at}: cancelled, the photo stays`, (await card.locator('.prof-ava').getAttribute('src')) === kept && (await card.locator('.prof-panel').isVisible()))
    await pick(card.locator('.prof-panel-acts .b-main'))
    await card.locator('.prof-crop-stage').press('ArrowRight')
    for (let i = 0; i < 40; i++) await card.locator('.prof-crop-stage').press('ArrowRight')
    await card.locator('.prof-crop-apply').click()
    const colour = () => page.evaluate(async () => {
      const img = new Image(); img.crossOrigin = 'anonymous'; img.src = document.querySelector('.prof-ava').src
      if (!(await img.decode().then(() => true, () => false))) return ''
      const c = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }), pen = c.getContext('2d')
      pen.drawImage(img, img.naturalWidth / 2, img.naturalHeight / 2, 1, 1, 0, 0, 1, 1)
      const [red, green, blue] = pen.getImageData(0, 0, 1, 1).data
      return red > 200 && green < 60 && blue < 60 ? 'red' : `${red},${green},${blue}`
    })
    check(`${at}: what was framed is the photo`, await until(async () => (await colour()) === 'red', 6000), await colour())
    await card.locator('.prof-photo-out').click()
    check(`${at}: removed, the default picture is back`, await until(async () => !(await card.locator('.prof-photo-out').isVisible()) && /avatars\/\d+/.test(await card.locator('.prof-ava').getAttribute('src')), 5000))
    const pickBanner = () => pick(card.locator('.prof-banner-pick'))
    await pickBanner()
    const frame = card.locator('.prof-crop-stage')
    await frame.waitFor()
    const rect = await frame.boundingBox()
    check(`${at}: a 3:1 banner frame`, rect.width === 3 * rect.height)
    await card.locator('.prof-crop-row button', { hasText: /Annuler|Cancel/ }).click()
    check(`${at}: cancelling leaves the colour`, await card.locator('.profile-cover').count() === 0)
    await pickBanner()
    await card.locator('.prof-crop-row button').nth(1).click()
    await frame.press('ArrowRight')
    await shot('4-banner-crop')
    const uploads = '**/api/home/files?**'
    let interrupted = false
    await page.route(uploads, route => { interrupted = true; return route.abort('internetdisconnected') })
    await card.locator('.prof-crop-apply').click()
    const warning = page.getByText(/Échec de l.envoi, réessaie|Upload failed, try again/).first()
    await warning.waitFor()
    check(`${at}: interrupted upload unlocks the crop`, interrupted && await card.locator('.prof-crop-row button:disabled').count() === 0)
    await page.unroute(uploads)
    await card.locator('.prof-crop-apply').click()
    const cover = card.locator('.prof-banner .profile-cover')
    await cover.waitFor()
    const saved = await cover.boundingBox()
    check(`${at}: the card keeps the exact crop`, Math.abs(saved.width / 3 - saved.height) < 1)
    check(`${at}: profile banner uploaded`, await cover.evaluate(async img => {
      await img.decode()
      return img.naturalWidth === 1200 && img.naturalHeight === 400
    }))
    if (process.env.SHOTS) await warning.waitFor({ state: 'hidden' })
    await shot('5-banner')
    await card.locator('.prof-banner-out').click()
    await cover.waitFor({ state: 'detached' })
    await card.locator('.prof-panel-done').click()
    check(`${at}: done, the status is back`, await card.locator('.prof-presence').isVisible())
  }))
} finally { await r.close() }
if (failures.length) { console.error(`\n${failures.length} failed`); process.exit(1) }
console.log('\nall good')
