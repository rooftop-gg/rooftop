// The team's page, /admin, in a real browser: the one place where accounts, reports, isolations, the journal and the sound
// are looked after, from any app. Who is not in the team sees none of it.
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { startRooftop, until } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shot = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'admin-page')
mkdirSync(shot, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}

const r = await startRooftop({ serverEnv: { ROOFTOP_OWNER_PSEUDOS: 'ayk' } })
try {
  const [ayk, patrick, spammer] = [await r.person('Ayk'), await r.person('Patrick'), await r.person('Spammer')]
  /** /admin opened by someone: in production the account service answers on the same address, here it is on its own. */
  const openAdmin = async (one, hash = '') => {
    const page = await one.page.context().newPage()
    page.errors = []
    page.on('pageerror', (error) => page.errors.push(error.message))
    await page.route('**/account/token', async (route) => {
      const { aud } = route.request().postDataJSON()
      const body = await one.page.evaluate(async (aud) => (await fetch('/account/token', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ aud }) })).text(), aud)
      await route.fulfill({ contentType: 'application/json', body })
    })
    await page.goto(`${r.front}/admin${hash}`)
    return page
  }
  const GROUPS = { users: 'moderation', reports: 'moderation', isolations: 'moderation', audio: 'infrastructure', live: 'metrics', nodes: 'infrastructure', roles: 'team', audit: 'team' }
  const tab = async (page, name) => {
    const group = GROUPS[name]
    if (page.viewportSize()?.width <= 960) await page.click('#menu-open')
    if (group) {
      await page.locator(`.nav-btn[data-group="${group}"]`).click()
      await page.locator(`.subtabs [data-tab="${name}"]`).click()
      return
    }
    await page.locator(`.nav-btn[data-tab="${name}"]`).click()
  }
  const idOf = (one) => one.page.evaluate(() => window.__rooftop.home.me)
  const [patrickId, spammerId] = [await idOf(patrick), await idOf(spammer)]

  const refused = await openAdmin(patrick)
  check('someone outside the team is refused and receives zero admin shell or scripts',
    !!(await until(async () => (await refused.textContent('#msg').catch(() => '')).includes('refuse')))
    && !(await refused.$('.nav-btn'))
    && !(await refused.$('#shell'))
    && (await refused.evaluate(async () => (await fetch('/admin/admin.js')).status)) === 401)

  const page = await openAdmin(ayk, `#user=${encodeURIComponent(spammerId)}`)
  check("the apps' link opens someone's file", !!(await until(async () => (await page.textContent('#im-title').catch(() => '')).includes('Spammer') && await page.isVisible('#inspect-modal'))))
  await page.screenshot({ path: join(shot, 'file.png') })

  // ---- the file: a sanction, a role in a server
  await page.click('#im-acts .btn-warn')
  await page.click('#sm-durations [data-h="24"]')
  await page.fill('#sm-reason', 'Essai')
  await page.click('#sm-save')
  const shadowed = () => page.locator('#users-body tr', { hasText: 'Spammer' }).locator('.pill-shadow').isVisible()
  check('hidden from the others for a day, from the file', !!(await until(shadowed)))
  // Clicking username directly in Users table opens the SOTA dossier with shadowban reason banner
  await page.locator('#users-body tr', { hasText: 'Spammer' }).locator('[data-profile]').nth(1).click()
  check('clicking a username in Users opens the dossier with shadowban reason', !!(await until(async () => (await page.isVisible('#inspect-modal')) && (await page.textContent('#im-body').catch(() => '')).includes('Essai'))))
  await page.screenshot({ path: join(shot, 'dossier-desktop.png') })
  await page.click('#im-x')
  await page.locator('#users-body tr', { hasText: 'Spammer' }).getByRole('button', { name: 'Ne plus masquer' }).click()
  check('and shown again', !!(await until(async () => !(await shadowed()))))
  // Clicking own profile in sidebar footer opens own dossier
  await page.click('#me-slot [data-profile]')
  check('clicking own profile in sidebar opens own dossier', !!(await until(async () => (await page.isVisible('#inspect-modal')) && (await page.textContent('#im-title').catch(() => '')).includes('Ayk'))))
  await page.keyboard.press('Escape')
  check('Escape closes the dossier', !!(await until(async () => !(await page.isVisible('#inspect-modal')))))
  const roleIn = async () => page.evaluate(async (id) => (await (await fetch(`/api/admin/users/${encodeURIComponent(id)}`)).json()).user.places[0]?.role, patrickId)
  await page.evaluate((id) => { location.hash = `user=${encodeURIComponent(id)}` }, patrickId)
  await page.locator('#im-body [data-place]').first().selectOption('mod')
  check('a role given in a server', !!(await until(async () => (await roleIn()) === 'mod')))
  await page.click('#im-close')

  // ---- isolations & in-dossier drilldown with Back history
  await tab(page, 'isolations')
  await page.selectOption('#iso-a', patrickId)
  await page.selectOption('#iso-b', spammerId)
  await page.fill('#iso-reason', 'Conflit test')
  await page.click('#iso-add')
  await until(async () => (await page.locator('#iso-body [data-profile]').count()) >= 3)
  await page.locator('#iso-body [data-profile]').first().click()
  check('clicking an isolated user opens dossier with active isolations', !!(await until(async () => (await page.isVisible('#inspect-modal')) && (await page.locator('#im-body .im-row-btn[data-profile-push="1"]').count()) >= 1)))
  const firstTitle = await page.textContent('#im-title')
  await page.locator('#im-body .im-row-btn[data-profile-push="1"]').first().click()
  check('drilling into an isolated partner pushes history and shows Back button', !!(await until(async () => {
    const title = (await page.textContent('#im-title').catch(() => '')).trim()
    return (await page.isVisible('#im-back')) && title && title !== firstTitle && !title.includes('Chargement')
  })))
  check('focus stays inside the dossier modal after drilldown', await page.evaluate(() => Boolean(document.activeElement?.closest('#inspect-modal'))))
  await page.click('#im-back')
  check('Back button returns to previous profile', !!(await until(async () => (await page.textContent('#im-title')) === firstTitle && !(await page.isVisible('#im-back')))))
  await page.click('#im-close')

  // Deep link #user=<id> works even when a Users filter would hide that user
  await tab(page, 'users')
  await page.click('.chip[data-filter="banned"]')
  await page.evaluate((id) => { location.hash = `user=${encodeURIComponent(id)}` }, patrickId)
  check('deep link opens target profile even when an active filter hides it', !!(await until(async () => (await page.isVisible('#inspect-modal')) && (await page.textContent('#im-title')).includes('Patrick'))))
  await page.click('#im-x')
  await page.click('.chip[data-filter="all"]')

  // ---- the reports
  await patrick.page.evaluate((name) => {
    const { net } = window.__rooftop
    const about = [...net.members.values()].find((m) => m.name === name)
    net.send({ t: 'report', why: 'child', member: about.id, detail: 'Des liens partout <b>' })
  }, 'Spammer')
  await until(async () => (await page.evaluate(async () => (await (await fetch('/api/admin/reports')).json()).openCount)) === 1)
  await tab(page, 'reports')
  const report = page.locator('#reports-list [data-report]')
  check('a report is read, as it was written', !!(await until(async () => (await report.count()) === 1 && (await report.textContent()).includes('Des liens partout <b>'))))
  await page.screenshot({ path: join(shot, 'reports.png') })
  await report.locator('[data-act="bar"]').click()
  check('a ban asks to be sure', (await report.locator('[data-act="bar"]').textContent()).includes('Confirmer') && (await report.count()) === 1)
  await report.locator('[data-act="close"]').click()
  check('closed, it leaves the open ones', !!(await until(async () => (await report.count()) === 0)))
  await page.click('#reports-all')
  check('and stays among all of them', (await report.count()) === 1 && (await report.textContent()).includes('Clos'))

  // ---- live tab clickable profiles
  await tab(page, 'live')
  check('online members in Live tab are clickable profile triggers', !!(await until(async () => (await page.locator('#live-now [data-profile]').count()) >= 1)))
  await page.locator('#live-now [data-profile]').first().click()
  check('clicking a live online member opens dossier with live status badge', !!(await until(async () => (await page.isVisible('#inspect-modal')) && (await page.locator('#im-body .im-live-bar').count()) === 1)))
  await page.click('#im-x')

  // ---- the sound
  await tab(page, 'audio')
  check('the sound of the last seven days', !!(await until(async () => (await page.locator('#audio-cards .kpi').count()) === 4)))
  await page.screenshot({ path: join(shot, 'audio.png') })

  // ---- taking an account away
  await tab(page, 'users')
  await page.evaluate((id) => { location.hash = `user=${encodeURIComponent(id)}` }, spammerId)
  await page.waitForSelector('#im-delete')
  await page.fill('#im-delete-name', 'Spam')
  check('an account goes only once its name is typed', await page.isDisabled('#im-delete'))
  await page.fill('#im-delete-name', 'spammer')
  await page.click('#im-delete')
  check('then it is gone', !!(await until(async () => !(await page.isVisible('#inspect-modal')) && !(await page.locator('#users-body tr', { hasText: 'Spammer' }).count()))))

  // ---- the journal
  await tab(page, 'audit')
  const rows = page.locator('#audit-body [data-entry]')
  await until(async () => (await rows.count()) >= 4)
  // Audit log actor is clickable too
  await page.locator('#audit-body td:nth-child(2) [data-profile]').first().click()
  check('clicking an actor in audit log opens their dossier', !!(await until(async () => (await page.isVisible('#inspect-modal')) && (await page.textContent('#im-title')).includes('Ayk'))))
  await page.click('#im-x')
  const before = await rows.count()
  await page.fill('#audit-q', 'report.close')
  check('the journal is searched', (await rows.count()) === 1)
  await page.screenshot({ path: join(shot, 'journal.png') })
  await rows.first().click()
  await rows.first().click()
  await until(async () => (await rows.count()) === 0)
  await page.fill('#audit-q', '')
  check('one line is erased', (await rows.count()) === before - 1, `${before} -> ${await rows.count()}`)
  await page.click('#audit-clear')
  await page.click('#audit-clear')
  check('then all of them', !!(await until(async () => (await rows.count()) === 0)))

  // ---- how the apps lead there: from Settings, and from someone's menu
  await ayk.page.evaluate(() => { window.opened = []; window.open = (url) => { window.opened.push(String(url)); return null } })
  await ayk.page.locator('.udock .udock-gear').locator('visible=true').first().click()
  await ayk.page.click('#settings-admin-btn')
  check('Settings opens it', (await ayk.page.evaluate(() => window.opened.at(-1) ?? '')).endsWith('/admin'))
  await patrick.page.locator('.udock .udock-gear').locator('visible=true').first().click()
  await patrick.page.waitForSelector('#settings')
  check('nothing leads there for the others', !(await patrick.page.$('#settings-admin-btn')))

  // ---- a phone
  await page.setViewportSize({ width: 390, height: 844 })
  for (const name of ['users', 'reports', 'audio', 'audit']) {
    await tab(page, name)
    check(`on a phone, nothing scrolls sideways: ${name}`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  await tab(page, 'users')
  await page.locator('#users-body [data-profile]').first().click()
  check('mobile dossier fits with zero horizontal overflow', !!(await until(() => page.isVisible('#inspect-modal .info-grid:not([aria-hidden="true"])'))) && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.screenshot({ path: join(shot, 'dossier-mobile.png') })
  await page.click('#im-x')
  await tab(page, 'reports')
  await page.screenshot({ path: join(shot, 'phone.png') })
  check('no error in the page', !page.errors.length, page.errors.join(' | '))
} finally {
  await r.close()
}
if (failures.length) {
  console.error(`\n${failures.length} FAILED:\n${failures.join('\n')}`)
  process.exit(1)
}
console.log('\nall passed')
