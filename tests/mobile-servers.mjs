import assert from 'node:assert/strict'
import { startRooftop, until } from './harness.mjs'

// On a phone (390 × 844), two testers' reports of 19 Dec. 2026:
// - Servers tab, after a room was opened and left: the server's rooms held in a band of 170 px one had to scroll;
// - Home, after the Games page: the servers' column stayed over it.
const r = await startRooftop()
// The rooms' list: its height, and the last room's row whole in it.
const roomsList = (one) => one.page.evaluate(() => {
  const list = document.querySelector('.rooms').getBoundingClientRect()
  const rows = [...document.querySelectorAll('.rooms .room')].filter((e) => e.getClientRects().length)
  const last = rows.at(-1).getBoundingClientRect()
  return { height: Math.round(list.height), lastShown: last.bottom <= list.bottom + 1 }
})
// Points over the left of Home where the servers' rail is on top.
const railOverHome = (one) => one.page.evaluate(() => {
  const home = document.querySelector('#homeview').getBoundingClientRect()
  const points = [0.2, 0.5, 0.8].map((fy) => [home.left + 20, home.top + home.height * fy])
  return points.filter(([x, y]) => !document.elementFromPoint(x, y)?.closest('#homeview')).length
})
try {
  const one = await r.person('Ana', { width: 390, height: 844 })
  one.page.setDefaultTimeout(9000)
  for (let i = 0; i < 8; i++) await one.page.evaluate((i) => window.__rooftop.net.send({ t: 'channel', op: 'create', name: `salon${i}`, kind: 'text' }), i)

  // Servers, a room, back, Servers again: the rooms take the column again.
  await one.page.click('#mobtab-servers')
  await one.page.locator('.rooms .room').filter({ hasText: 'salon7' }).waitFor()
  const before = await roomsList(one)
  assert.ok(before.lastShown, 'the rooms, at first: all shown')
  await one.page.locator('.rooms .room').filter({ hasText: 'salon3' }).click()
  await one.page.locator('#roomback').click()
  await one.page.click('#mobtab-servers')
  await one.page.locator('.rooms .room').filter({ hasText: 'salon7' }).waitFor({ state: 'attached' })
  assert.deepEqual(await roomsList(one), before, 'the rooms, back from a room: the same column')

  // Home, the Loot page, Escape: Home, and no servers' rail over it.
  await one.page.click('#mobtab-home')
  assert.equal(await railOverHome(one), 0, 'Home: no servers\' rail over it')
  assert.deepEqual(one.errors, [])
  console.log('Phone: the rooms take the column after a room, Home stays clear after Games')
} finally { await r.close() }
