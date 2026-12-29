import assert from 'node:assert/strict'
import { startRooftop } from './harness.mjs'

const r = await startRooftop()
try {
  const { page } = await r.person('BannerOwner', { width: 1440, height: 900 })
  page.setDefaultTimeout(8000)
  await page.click('#spacerail .sr-add')
  await page.fill('#addspacemodal #asm-name', 'Banner HQ')
  await page.click('#addspacemodal .asm-submit')
  await page.waitForFunction(() => window.__rooftop.net.info?.name === 'Banner HQ')
  await page.click('#contactbook .cb-srv-head')
  await page.locator('.menu button', { hasText: /Paramètres du serveur|Server settings/i }).click()
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 600
    const ctx = canvas.getContext('2d')
    for (const [i, color] of ['red', 'green', 'blue'].entries()) {
      ctx.fillStyle = color
      ctx.fillRect(0, i * 200, 600, 200)
    }
    return canvas.toDataURL().split(',')[1]
  })
  const picker = page.waitForEvent('filechooser')
  await page.click('.ssm-banner-tile')
  await (await picker).setFiles({ name: 'stripes.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  const stage = page.locator('.ssm-crop-stage')
  await stage.waitFor()
  const box = await stage.boundingBox()
  assert.equal(await page.locator('[role=dialog]:visible').count(), 1, 'framing is a step of the window, not a second one')
  assert.equal(box.width / box.height, 3)
  await stage.hover()
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + box.height, { steps: 6 })
  await page.mouse.up()
  await page.click('.ssm-crop-foot .b-main')
  const tile = page.locator('.ssm-banner-img')
  await tile.waitFor()
  const src = await tile.getAttribute('src')
  await page.getByRole('button', { name: /Reposition/ }).click()
  await stage.waitFor()
  const center = await page.locator('.ssm-crop-stage img').evaluate(async img => {
    await img.decode()
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.drawImage(img, 0, 0, 1, 1)
    return [img.naturalWidth, img.naturalHeight, ...ctx.getImageData(0, 0, 1, 1).data]
  })
  assert.deepEqual(center.slice(0, 2), [1200, 400])
  assert.ok(center[2] > 245 && center[3] < 10 && center[4] < 10, 'top red stripe survives image compression')
  await page.keyboard.press('Escape')
  await tile.waitFor()
  assert.equal(await tile.getAttribute('src'), src)
  console.log('Banner drag, upload, reopen and cancel passed')
} finally { await r.close() }
