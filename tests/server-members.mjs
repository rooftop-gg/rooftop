// End-to-end: Paramètres du serveur › Membres: rename someone, go to their roles, hand the server over, all in one window.
import { startRooftop } from './harness.mjs'

const r = await startRooftop()
let failures = 0
const check = (label, ok, why = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` ${why}`}`); if (!ok) failures++ }
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((d) => setTimeout(d, 80)) } return false }
try {
  const owner = await r.person('Olga', { width: 1440, height: 900 })
  const page = owner.page
  page.setDefaultTimeout(8000)
  await page.click('#spacerail .sr-add')
  await page.fill('#addspacemodal #asm-name', 'Members HQ')
  await page.locator('#addspacemodal .asm-opt', { hasText: /Public/ }).click()
  await page.click('#addspacemodal .asm-submit')
  await page.waitForFunction(() => window.__rooftop.net.info?.name === 'Members HQ')
  const base = await page.evaluate(() => window.__rooftop.net.base)
  const nina = await r.person('Nina', { width: 1100, height: 800 })
  await nina.page.evaluate((b) => window.__rooftop.openSpace(b), base)
  check('Nina is on the server', await until(() => page.evaluate(() => [...window.__rooftop.net.members.values()].some((m) => m.name === 'Nina'))))

  const ninaId = await nina.page.evaluate(() => window.__rooftop.net.me)
  await page.click('#contactbook .cb-srv-head')
  await page.locator('.menu button', { hasText: /Paramètres du serveur|Server settings/i }).click()
  const tabs = await page.locator('.ssm-tab').evaluateAll((all) => all.map((b) => b.dataset.tab))
  check('the owner has the six tabs, in the desktop\'s order', tabs.join() === 'overview,roles,voice_emojis,members,audit,danger', tabs.join())
  await page.click('#ssm-tab-members')
  await page.fill('.sm-search', 'nin')
  check('the search leaves the one looked for', await until(async () => (await page.locator('.sm-row').count()) === 1))
  await page.locator('.sm-line', { hasText: 'Nina' }).click()
  await page.locator('.sm-edit input').first().fill('Nina B')
  // Someone's change elsewhere draws the list again: what is being typed stays.
  await nina.page.evaluate(() => window.__rooftop.net.send({ t: 'set_mood', member: window.__rooftop.net.me, mood: 'hop' }))
  await page.waitForTimeout(400)
  check('what is typed holds its cursor', await page.evaluate(() => document.activeElement?.closest('.sm-edit') !== null))
  await page.locator('.sm-edit input').first().fill('Nina B')
  await page.locator('.sm-edit input').first().press('Enter')
  check('the new name is the server\'s', await until(() => page.evaluate(() => [...window.__rooftop.net.members.values()].some((m) => m.name === 'Nina B'))))

  await page.locator('.sm-line', { hasText: 'Nina B' }).click()
  await page.locator('.sm-acts button', { hasText: /^(Rôles|Roles)$/ }).click()
  check('« Rôles » opens the roles on that person, in the same window', await until(async () => (await page.inputValue('.rl-search').catch(() => '')) === 'Nina B')
    && (await page.locator('[role=dialog]:visible').count()) === 1)

  await page.click('#ssm-tab-members')
  if (!(await page.isVisible('.sm-edit'))) await page.locator('.sm-line', { hasText: 'Nina B' }).click()
  await page.click('.sm-give')
  check('handing the server over asks first', await page.isVisible('.sm-edit .ssm-ro-note') && await page.evaluate(() => [...window.__rooftop.net.members.values()].find((m) => m.name === 'Olga').admin === true))
  await page.click('.sm-give.sure')
  check('then Nina owns it', await until(() => page.evaluate((id) => [...window.__rooftop.net.members.values()].find((m) => m.id === id)?.admin === true, ninaId)))
  check('« Zone de danger » goes with the rights', await until(async () => !(await page.isVisible('#ssm-tab-danger'))))
} finally { await r.close() }
if (failures) { console.error(`${failures} failure(s)`); process.exit(1) }
console.log('Server members passed')
