import assert from 'node:assert/strict'
import { startRooftop, wait } from './harness.mjs'

const r = await startRooftop()
try {
  const a = await r.person('SwipeA', { width: 390, height: 844 }, { hasTouch: true, isMobile: true })
  const b = await r.person('SwipeB')
  await r.befriend(a, b)
  const { page } = a
  page.setDefaultTimeout(5000)
  const client = await page.context().newCDPSession(page)
  const swipe = async (selector, dx, dy = 0) => {
    const box = await page.locator(selector).boundingBox()
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    for (let i = 0; i <= 6; i++) {
      await client.send('Input.dispatchTouchEvent', {
        type: i === 0 ? 'touchStart' : 'touchMove',
        touchPoints: [{ x: x + dx * i / 6, y: y + dy * i / 6 }],
      })
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await wait(180)
  }
  await page.click('#mobtab-home')
  await swipe('#mobiletabs', 120)
  await page.waitForSelector('#mobtab-home.on')
  await swipe('#mobiletabs', -120)
  await page.waitForSelector('#mobtab-servers.on')
  await swipe('#mobiletabs', -120)
  await page.waitForSelector('#mobtab-msgs.on')
  await page.locator(':visible:text-is("SwipeB")').first().click()
  await page.waitForSelector('#sayinput')
  await swipe('#lines', 100, 100)
  assert.ok(await page.isVisible('#sayinput'))
  await swipe('#lines', 115)
  await page.waitForSelector('#mobtab-msgs.on')
  await swipe('#mobiletabs', 120)
  await page.waitForSelector('#mobtab-servers.on')
  await r.openChat(a, 'Lobby')
  await swipe('#lines', 115)
  await page.waitForSelector('#mobtab-servers.on')
  assert.equal(await page.isVisible('#sayinput'), false)
  assert.deepEqual(a.errors, [])
  console.log('Mobile tabs, list boundaries, DM back, room back and diagonal scrolling passed')
} finally { await r.close() }
