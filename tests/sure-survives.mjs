// "Sure?" stays when the settings are drawn again between the two clicks: a friend's news was enough to take it away,
// and one could click for good without ever signing out. Usage: node tests/sure-survives.mjs
import { startRooftop, until, wait } from './harness.mjs'

const r = await startRooftop()
let failed = 0
const check = (label, ok, more = '') => { if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok || !more ? '' : `  (${more})`}`) }
try {
  const ada = await r.person('Ada', { width: 1440, height: 900 })
  const ben = await r.person('Ben', { width: 900, height: 700 })
  await r.befriend(ben, ada)
  const { page } = ada
  await r.openChat(ada)
  await page.locator('[aria-label="Réglages"]:visible, [aria-label="Settings"]:visible').first().click()
  await page.click('#settings .secnav [data-sec="account"], #settings .secnav [role="tab"]:last-child')
  const leave = page.locator('#settings .settings-logout').first()
  await leave.waitFor({ state: 'visible' })
  const sure = () => leave.evaluate((one) => one.classList.contains('sure'))
  /** The button is marked, and a friend's mood makes the page draw another in its place. */
  const redrawn = async (mood) => {
    await leave.evaluate((one) => { one.dataset.old = '1' })
    await ben.page.evaluate((words) => window.__rooftop.home.setMood(words), mood)
    return !!(await until(() => leave.evaluate((one) => !one.dataset.old), 10_000))
  }

  await leave.click()
  check('one click asks', await sure())
  check('a friend changes mood: the page is drawn again', await redrawn('one'))
  check('and it still asks', await sure())

  // Rare: the question is about one thing. The other buttons that ask do not take it for theirs.
  const others = await page.evaluate(() => [...document.querySelectorAll('#settings .sure')].filter((one) => !one.matches('.settings-logout')).length)
  check('no other button asks in its place', others === 0, String(others))

  // Bad timing: left alone, then drawn again. An old question is not carried over.
  await wait(10_500)
  await redrawn('two')
  check('drawn again long after, it starts over', !(await sure()))

  // And cut off, where the page is drawn again at each try.
  await leave.click()
  await page.evaluate(() => { const Real = WebSocket; window.WebSocket = class extends Real { constructor(_url, ...rest) { super('ws://127.0.0.1:9', ...rest) } } })
  await redrawn('three')
  await leave.click()
  check('the second click signs out', !!(await until(() => page.evaluate(() => !localStorage.getItem('rooftop.identity')), 10_000)))
} catch (error) { failed += 1; console.log('FAIL', error.stack) } finally { await r.close() }
console.log(failed ? `\n${failed} FAILED` : '\nall good')
process.exit(failed ? 1 : 0)
