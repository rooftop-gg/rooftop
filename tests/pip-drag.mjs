import { chromium } from 'playwright'
import { build } from 'esbuild'
import assert from 'node:assert/strict'

const root = new URL('..', import.meta.url).pathname
const { outputFiles } = await build({ entryPoints: [root + 'clients/web/app/voice/pip-drag.ts'], bundle: true, write: false, format: 'iife', globalName: 'Pip' })
const browser = await chromium.launch({ args: ['--disable-gpu'] })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  await page.addStyleTag({ path: root + 'clients/web/app/voice/screens.css' })
  await page.addScriptTag({ content: outputFiles[0].text })
  const mount = () => page.evaluate(() => {
    document.body.innerHTML = '<div class="inapp-pip above-composer"><button>Mute</button></div>'
    window.returns = 0
    Pip.enablePipDrag(document.querySelector('.inapp-pip'), () => window.returns++)
  })
  await mount()
  const pip = page.locator('.inapp-pip')
  await pip.hover()
  await page.mouse.down()
  await page.mouse.move(650, 310)
  await page.mouse.up()
  const dropped = await pip.boundingBox()
  assert.equal(dropped.x, 520)
  assert.equal(dropped.y, 237)
  assert.equal(await page.evaluate(() => window.returns), 0)
  await mount()
  assert.deepEqual(await pip.boundingBox(), dropped)
  await page.setViewportSize({ width: 360, height: 280 })
  const small = await pip.boundingBox()
  assert.ok(small.x >= 8 && small.y >= 8 && small.x + small.width <= 352 && small.y + small.height <= 272)
  await page.click('button')
  assert.equal(await page.evaluate(() => window.returns), 0)
  await pip.click()
  assert.equal(await page.evaluate(() => window.returns), 1)
  console.log('Free PiP drop, remount, viewport bounds, controls and return passed')
} finally { await browser.close() }
