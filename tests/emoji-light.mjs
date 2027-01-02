// What emoji download (clients/web/runtime/emoji-sprites.ts): a 👍 under a line, or the tabs of the board, take the small
// sheet and not a megabyte each; a rarer emoji still takes its own, also when one goes away while it comes.
// Build first: node tools/build-web.mjs web && bun tools/build-server.ts
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const r = await startRooftop({ serverEnv: { ROOFTOP_SAFETY_DISABLED: '1' } })
const arrive = async (name, viewport) => {
  const asked = []
  const one = await r.person(name, viewport, { context: (context) => context.on('request', (q) => { const m = /\/emojis\/([\w-]+)\.webp/.exec(q.url()); if (m) asked.push(m[1]) }) })
  return { ...one, asked, sheets: () => [...new Set(asked)].sort().join(' ') }
}
const say = async ({ page }, text) => {
  await page.fill('#sayinput', text)
  await page.keyboard.press('Enter')
  return until(() => page.evaluate((text) => { const { net } = window.__rooftop; return net.channels.flatMap((c) => net.log(c.id).messages).findLast((m) => m.text === text)?.id }, text), 8000)
}
const drawn = ({ page }) => page.evaluate(() => [...document.querySelectorAll('#lines img.rt-emoji')].map((one) => one.alt).join(' '))
try {
  const ana = await arrive('Ana')
  await r.openChat(ana)
  const line = await say(ana, '🔥😂❤️')
  await ana.page.evaluate((id) => window.__rooftop.net.react(id, '👍'), line)
  check('the line and its reaction are drawn', !!(await until(async () => (await drawn(ana)) === '🔥 😂 ❤️ 👍', 5000)), await drawn(ana))
  await wait(500)
  check('a server and a room with usual emoji: the small sheet alone', ana.sheets() === 'often', ana.sheets())

  const open = async ({ page }) => { await page.click('#say .say-emoji'); await page.waitForSelector('#board:not([hidden]) .emojigrid img', { timeout: 5000 }); await wait(500) }
  await open(ana)
  check('the board opened: the small sheet and its smileys, nothing of the other tabs', ana.sheets() === 'cat-0 often', ana.sheets())
  const faces = await ana.page.evaluate(() => [...document.querySelectorAll('#emojicats img, #board .emojigrid img')].filter((one) => !/often|cat-|skin-/.test(getComputedStyle(one).backgroundImage)).length)
  check('every emoji of the board has its picture', faces === 0, String(faces))

  // Bad timing: a tab pressed, and another, then the board put away before the first sheet is there.
  await ana.context.route(/\/emojis\/cat-[45]\.webp/, async (route) => { await wait(900); await route.continue().catch(() => {}) })
  await ana.page.click('#emojicats [data-emoji-cat="4"]')
  await ana.page.click('#emojicats [data-emoji-cat="5"]')
  await ana.page.click('#say .say-emoji')
  await wait(1200)
  await open(ana)
  await ana.page.click('#emojicats [data-emoji-cat="5"]')
  await wait(1200)
  const tab = await ana.page.evaluate(() => { const all = [...document.querySelectorAll('#board .emojigrid img')]; return { n: all.length, own: all.filter((one) => /cat-5/.test(getComputedStyle(one).backgroundImage)).length, small: all.filter((one) => /often/.test(getComputedStyle(one).backgroundImage)).length } })
  check('a tab left and opened again draws its own sheet', ana.sheets().includes('cat-5') && tab.own > 0 && tab.own + tab.small === tab.n, JSON.stringify(tab))
  await ana.page.click('#say .say-emoji')

  // Rare: a skin tone keeps its colour, never the yellow of the small sheet.
  await say(ana, '👍🏿🦖')
  await until(async () => (await drawn(ana)).includes('👍🏿'), 5000)
  const toned = await ana.page.evaluate(() => getComputedStyle([...document.querySelectorAll('#lines img.rt-emoji')].find((one) => one.alt === '👍🏿')).backgroundImage)
  check('a skin tone comes from its own sheet', toned.includes('skin-4'), toned)

  const phone = await arrive('Ben', { width: 390, height: 844 })
  await r.openChat(phone)
  await open(phone)
  check('on a phone too, no other tab is fetched (cat-2: the animal in the room)', !/cat-[135678]/.test(phone.sheets()), phone.sheets())
  check('no error on the page', !ana.errors.length && !phone.errors.length, [...ana.errors, ...phone.errors].slice(0, 2).join(' | '))
} catch (error) { check('the test went to its end', false, String(error.stack).slice(0, 400)) } finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED` : '\nall good')
process.exit(failures.length ? 1 : 0)
