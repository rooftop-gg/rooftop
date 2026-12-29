// Two real local sessions. Removing a friend must not turn a conversation into a message request.
import assert from 'node:assert/strict'
import { startRooftop, until } from './harness.mjs'

const r = await startRooftop()
try {
  const ada = await r.person('Ada', { width: 1280, height: 800 })
  const mat = await r.person('Mat', { width: 1280, height: 800 })
  await r.befriend(ada, mat)
  await ada.page.evaluate(id => window.__rooftop.home.say(id, 'archive-123'), mat.id)
  assert.ok(await until(() => mat.page.evaluate(id => window.__rooftop.home.friends.get(id)?.unread, ada.id)))
  await mat.page.evaluate(id => window.__rooftop.home.remove(id), ada.id)
  for (const { page } of [ada, mat]) {
    assert.ok(await until(() => page.evaluate(() => window.__rooftop.home.dmRequests.some(r => r.mode === 'history'))))
    await page.click('#spacerail .sr-dm', { timeout: 5000 })
    await page.locator('.cb-dm-req:visible button, button.dm-req-row:visible').first().click({ timeout: 5000 })
    await page.locator('#readonlybar').waitFor({ state: 'visible', timeout: 5000 })
    assert.ok(await page.locator('#talklabel').innerText())
    assert.equal(await page.isVisible('#sayinput'), false)
    await page.getByText('archive-123', { exact: true }).first().waitFor({ timeout: 5000 })
    assert.equal(await page.locator('.dm-req-bar-acts').count(), 0)
  }
  await mat.page.evaluate(() => window.__rooftop.home.setPrivacy({ dmPrivacy: 'servers' }))
  await ada.page.evaluate(() => window.__rooftop.home.startDm('Mat'))
  await ada.page.locator('#sayinput').waitFor({ state: 'visible', timeout: 5000 })
  await ada.page.fill('#sayinput', 'new-request-123')
  await ada.page.press('#sayinput', 'Enter')
  await mat.page.locator('.dm-req-bar-acts').waitFor({ state: 'visible', timeout: 5000 })
  assert.equal(await mat.page.isVisible('#sayinput'), false)
  for (const one of r.people) assert.deepEqual(one.errors, [])
  console.log('DM history and shared-server request passed')
} finally {
  await r.close()
}
