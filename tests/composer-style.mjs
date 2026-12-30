import assert from 'node:assert/strict'
import { startRooftop } from './harness.mjs'

const r = await startRooftop()
try {
  const { page, errors } = await r.person('DraftStyle', { width: 1440, height: 900 })
  page.setDefaultTimeout(5000)
  await page.click('.sr-btn[data-space-slug="hub"]')
  await page.click('#contactbook .cb-room.text-only .cb-room-go:has-text("Lobby")')
  const say = page.locator('#say')
  const field = page.locator('#sayinput')
  const layer = page.locator('#say .draft-style-layer')
  const frameOpen = page.locator('#say .composer-frame-open')
  const frameClose = page.locator('#say .composer-frame-close')

  const sayBefore = await say.boundingBox()
  await field.fill('Hello')
  await field.press('Control+b')
  assert.equal(await field.evaluate(e => getComputedStyle(e).fontWeight), '700')
  await field.press('Control+i')
  assert.equal(await field.evaluate(e => getComputedStyle(e).fontStyle), 'italic')

  // Enable Gradient + Guillemets frame from the Aa menu.
  await page.click('#say .say-plus')
  await page.click('#menu [data-plus="style"]')
  await page.locator('.stylepop-chips button', { hasText: /Dégradé|Gradient/ }).click()
  await page.locator('.stylepop-chips button', { hasText: '« abc »' }).click()
  await field.click()
  await field.press('End')
  await page.keyboard.type(' world')

  // Never show a separate preview bar above the composer, and never push messages up on single-line typing.
  assert.equal(await page.locator('#say .draft-style-preview').count(), 0)
  const sayAfter = await say.boundingBox()
  assert.ok(Math.abs(sayAfter.height - sayBefore.height) <= 1.5, JSON.stringify({ sayBefore, sayAfter }))

  // Multicolor gradient renders directly inside the writing zone aligned pixel-for-pixel with #sayinput.
  assert.equal(await layer.isVisible(), true)
  assert.equal(await layer.textContent(), 'Hello world')
  assert.ok(await layer.evaluate(e => new Set([...e.querySelectorAll('span[style]')].map(n => n.style.color)).size > 1))
  assert.equal(await field.inputValue(), 'Hello world')

  // Inline frames render flush on the same row inside .say-field without vertical jump.
  assert.equal(await frameOpen.isVisible(), true)
  assert.equal(await frameOpen.textContent(), '«')
  assert.equal(await frameClose.isVisible(), true)
  assert.equal(await frameClose.textContent(), '»')

  for (const width of [1440, 360]) {
    await page.evaluate(() => document.documentElement.style.setProperty('--font-scale', '1.5'))
    await page.setViewportSize({ width, height: 800 })
    await page.waitForTimeout(200)
    const l = await layer.boundingBox()
    const f = await field.boundingBox()
    const o = await frameOpen.boundingBox()
    const c = await frameClose.boundingBox()
    assert.ok(
      Math.abs(l.x - f.x) <= 1.5
      && Math.abs(l.y - f.y) <= 1.5
      && Math.abs(l.height - f.height) <= 1.5
      && l.x >= 0
      && l.x + l.width <= width,
      JSON.stringify({ width, l, f }),
    )
    assert.ok(
      o.x + o.width <= f.x + 2
      && c.x >= f.x + f.width - 2
      && Math.abs(o.y - f.y) <= 16
      && c.x + c.width <= width,
      JSON.stringify({ width, o, f, c }),
    )
  }

  // Clearing the field hides the multicolor layer cleanly so the placeholder stays sharp.
  await field.fill('')
  assert.equal(await layer.isVisible(), false)
  assert.equal(await field.evaluate(e => e.classList.contains('has-style-layer')), false)
  assert.deepEqual(errors, [])
  console.log('Inline draft styling, live gradient, frames, mobile layout and reset passed')
} finally { await r.close() }
