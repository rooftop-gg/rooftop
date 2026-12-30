import assert from 'node:assert/strict'
import { startRooftop } from './harness.mjs'

const r = await startRooftop()
try {
  const a = await r.person('MobileReview', { width: 390, height: 844 }, { hasTouch: true, isMobile: true })
  const { page } = a
  page.setDefaultTimeout(5000)
  await page.evaluate(() => {
    const { home } = window.__rooftop
    home.friends.clear()
    for (const [name, unread] of [['Read', 0], ['Unread', 3]]) {
      const id = 'g:' + name
      home.groups.set(id, { id, name, unread, people: [{ id: home.me, name: 'MobileReview' }] })
    }
    home.drop('fixture-refresh') // invalidate the cached list after seeding the groups
  })
  await page.click('#mobtab-msgs')
  await page.locator('#friends .mob-msg-sort button').last().click()
  const rows = page.locator('#friends .group-dm-row')
  assert.deepEqual(await rows.evaluateAll(all => all.map(row => row.dataset.id)), ['g:Unread', 'g:Read'])
  assert.equal(await rows.first().locator('.count').innerText(), '3')
  await page.click('#mobtab-home')
  await page.click('#mobtab-msgs')
  assert.equal(await rows.count(), 2)
  await page.click('#mobtab-servers')
  await r.openChat(a, 'Lobby')
  await page.fill('#sayinput', 'hello')
  await page.click('#say .say-send')
  const line = page.locator('#lines > p[data-message]').last()
  await line.waitFor()
  assert.equal(await line.evaluate(el => getComputedStyle(el).touchAction), 'auto')
  const blocked = await line.evaluate(el => {
    const touch = (x, y) => new Touch({ identifier: 1, target: el, clientX: x, clientY: y })
    el.dispatchEvent(new TouchEvent('touchstart', { touches: [touch(250, 220)], bubbles: true }))
    const moved = new TouchEvent('touchmove', { touches: [touch(180, 236)], bubbles: true, cancelable: true })
    el.dispatchEvent(moved)
    el.dispatchEvent(new TouchEvent('touchcancel', { bubbles: true }))
    return moved.defaultPrevented
  })
  assert.ok(blocked)
  assert.deepEqual(a.errors, [])
  const owner = await r.person('VoiceOwner', { width: 1440, height: 900 })
  const p = owner.page
  p.setDefaultTimeout(9000)
  await p.click('#spacerail .sr-add')
  await p.fill('#addspacemodal #asm-name', 'Voice HQ')
  await p.click('#addspacemodal .asm-submit')
  await p.waitForFunction(() => window.__rooftop.net.info?.name === 'Voice HQ')
  await p.evaluate(() => {
    const { net } = window.__rooftop
    net.categories.splice(0)
    net.channels.splice(0, net.channels.length, ...net.channels.filter(c => c.kind === 'voice'))
    if (!net.channels.length) throw Error('Expected a voice channel')
  })
  await p.setViewportSize({ width: 390, height: 844 })
  await p.click('#mobtab-servers')
  await p.locator('.mob-cat-acts .mob-cat-btn:visible').last().click()
  await p.locator('.openroom-name').waitFor()
  assert.deepEqual(owner.errors, [])
  console.log('Mobile groups without friends, unread priority and reply swipe passed')
} finally { await r.close() }
