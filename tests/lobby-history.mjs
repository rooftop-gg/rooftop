import assert from 'node:assert/strict'
import { startRooftop } from './harness.mjs'

const r = await startRooftop()
try {
  const { page } = await r.person('HistoryTester')
  page.setDefaultTimeout(5000)
  await page.click('.sr-btn[data-space-slug="hub"]')
  const lobby = page.locator('#contactbook .cb-room.text-only .cb-room-go:has-text("Lobby")')
  await lobby.click()
  await page.fill('#sayinput', 'Ada joined the room')
  await page.keyboard.press('Enter')
  await page.locator('#lines > p[data-message] .msgtext').first().waitFor()
  await page.evaluate(() => {
    const { net } = window.__rooftop
    const room = net.channels.find(c => c.kind === 'text' && c.name === 'Lobby')
    const log = net.log(room.id)
    const last = log.messages.at(-1)
    for (const [i, kind] of ['join', 'leave', 'kick'].entries()) {
      log.messages.push({ ...last, id: last.id + i + 1, event: { kind, target: 'Ada' } })
    }
  })
  await lobby.click()
  await page.waitForSelector('#lines .sysline-kick')
  assert.equal(await page.locator('#lines .sysline-join, #lines .sysline-leave').count(), 0)
  assert.equal(await page.locator('#lines .msgtext').first().innerText(), 'Ada joined the room')
  console.log('Lobby hides legacy arrivals and departures, preserving moderation and user text')
} finally { await r.close() }
