import assert from 'node:assert/strict'
import { startRooftop } from './harness.mjs'

const r = await startRooftop()
try {
  const { page } = await r.person('CopyTester')
  page.setDefaultTimeout(8000)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.click('.sr-btn[data-space-slug="hub"]')
  await page.click('#contactbook .cb-room.text-only .cb-room-go:has-text("Lobby")')
  for (const text of ['abcdef', 'second', 'ghijkl']) {
    await page.fill('#sayinput', text)
    await page.keyboard.press('Enter')
    await page.locator('#lines > p[data-message] .msgtext', { hasText: text }).first().waitFor()
  }
  await page.locator('#lines').focus()
  const copy = async (last) => {
    await page.evaluate((last) => {
      const bodies = document.querySelectorAll('#lines > p[data-message] .msgtext')
      getSelection().setBaseAndExtent(bodies[last].firstChild, 4, bodies[0].firstChild, 2)
    }, last)
    await page.keyboard.press('Control+c')
    return page.evaluate(() => navigator.clipboard.readText())
  }
  assert.equal(await copy(0), 'cd')
  const transcript = await copy(2)
  assert.match(transcript, /^\[\d\d:\d\d\] CopyTester: cdef\n\[\d\d:\d\d\] CopyTester: second\n\[\d\d:\d\d\] CopyTester: ghij$/)
  console.log('Single selection and grouped transcript copied correctly')
} finally { await r.close() }
