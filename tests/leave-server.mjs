// Any server is left from its menu and from Discover, the shared Rooftop server included, on a computer and on a narrow page:
// an admin who does not own it and a plain member, after a yes; it goes, a reload does not bring it back, « Rejoindre » does.
// Its owner is not offered to. A public server joined from Discover is on one's list, and is left the same way.
// Throwaway server and accounts, Chromium without GPU. LEAVE_SHOTS=<folder> also keeps a picture of each state.
import { startRooftop, until } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const folder = process.env.LEAVE_SHOTS
const r = await startRooftop()
const shot = async (one, name) => { if (folder) { await one.page.waitForTimeout(400); await one.page.screenshot({ path: `${folder}/${name}.png` }) } }
const tile = (one, slug) => one.page.locator(`#spacerail [data-space-slug="${slug}"]`)
const row = (one, slug) => one.page.locator(`#discoverpanel .dp-row[data-slug="${slug}"]`)
const leaveItem = (one) => one.page.locator('#menu').getByText('Quitter le serveur', { exact: true })
const listed = (one) => one.page.evaluate(() => window.__rooftop.home.spaces.map((s) => s.slug))
const rail = async (one) => { if (!await one.page.locator('#spacerail').isVisible()) await one.page.click('#mobtab-servers') }
const openMenu = async (one, slug) => {
  await rail(one)
  await tile(one, slug).click({ button: 'right' })
  await one.page.locator('#menu').waitFor({ state: 'visible' })
}
const openDiscover = async (one) => {
  if (!await one.page.locator('#discoverpanel').isVisible()) { await rail(one); await one.page.click('#spacerail .sr-discover') }
  await row(one, 'hub').waitFor()
}
const leaveFromDiscover = async (one, slug) => { await row(one, slug).locator('.dp-more').click(); await leaveItem(one).click() }
/** What the window asks, then the answer. */
const answer = async (one, yes, picture = '') => {
  const asked = one.page.locator('.ask-first')
  await asked.waitFor({ state: 'visible' })
  const words = await asked.innerText()
  if (picture) await shot(one, picture)
  await asked.locator(yes ? '.ask-yes' : '.small-foot .b-soft').click()
  return words
}
const offers = async (one, slug) => (await row(one, slug).locator('.dp-act').innerText()).trim()
const gone = (one, slug) => until(async () => !(await listed(one)).includes(slug) && !await tile(one, slug).count(), 8000)
const back = (one, slug) => until(async () => (await listed(one)).includes(slug) && await one.page.evaluate((s) => window.__rooftop.net.status === 'online' && new URL(window.__rooftop.net.base).hostname.startsWith(`${s}.`), slug), 10_000)
const reload = async (one) => {
  await one.page.reload()
  await until(() => one.page.evaluate(() => !!window.__rooftop?.home.me))
  // Longer than the wait before the app opens the shared server by itself.
  await one.page.waitForTimeout(4000)
}

try {
  const owner = await r.person('Olivia')
  const admin = await r.person('Ada')
  // Every socket of Ben's page is kept, so that the one to a server may be cut alone.
  const member = await r.person('Ben', undefined, { context: (context) => context.addInitScript(() => {
    const Real = window.WebSocket
    window.__sockets = []
    window.WebSocket = class extends Real {
      constructor(url, ...more) { super(window.__cut && String(url).includes('guilde.') ? 'ws://127.0.0.1:9/' : url, ...more); window.__sockets.push(this) }
    }
  }) })
  const phone = await r.person('Mia', { width: 390, height: 844 }, { hasTouch: true, isMobile: true })
  for (const one of r.people) one.page.setDefaultTimeout(9000)

  // Olivia came first: the shared server is hers.
  check('the first one in owns the shared server', await owner.page.evaluate(() => !!window.__rooftop.net.members.get(window.__rooftop.net.me)?.admin))
  await openMenu(owner, 'hub')
  check('its owner is not offered to leave it, in its menu', await leaveItem(owner).count() === 0)
  await owner.page.keyboard.press('Escape')
  await openDiscover(owner)
  check('nor in Discover', await offers(owner, 'hub') === 'Ouvrir' && await row(owner, 'hub').locator('.dp-more').count() === 0)

  // Ada is made an admin, which is not owning it.
  await owner.page.evaluate((name) => { const { net } = window.__rooftop; net.send({ t: 'role', op: 'assign', member: [...net.members.values()].find((m) => m.name === name).id, roleIds: ['admin'] }) }, 'Ada')
  check('Ada is an admin', !!await until(() => admin.page.evaluate(() => window.__rooftop.net.members.get(window.__rooftop.net.me)?.roleIds?.includes('admin')), 5000))
  await openMenu(admin, 'hub')
  check('an admin can leave it from its menu', await leaveItem(admin).isVisible())
  await shot(admin, 'menu-grand')
  await leaveItem(admin).click()
  const words = await answer(admin, false, 'confirmation-grand')
  check('it is asked first, with what is lost', ['Quitter Rooftop ?', 'Tu ne recevras plus ses notifications. Tu peux revenir quand tu veux.', 'Tu perdras ton rôle.'].every((one) => words.includes(one)), words)
  check('« Annuler » changes nothing', (await listed(admin)).includes('hub') && !await admin.page.locator('.ask-first').count())
  check('and the focus is back on the server', await admin.page.evaluate(() => document.activeElement?.closest('[data-space-slug]')?.dataset.spaceSlug === 'hub' && !!document.activeElement.closest('#spacerail')))
  await openMenu(admin, 'hub')
  await leaveItem(admin).click()
  await answer(admin, true)
  check('after a yes, it is gone', !!await gone(admin, 'hub'))
  await reload(admin)
  check('a reload does not bring it back', !(await listed(admin)).includes('hub') && !await tile(admin, 'hub').count() && await admin.page.evaluate(() => window.__rooftop.net.status !== 'online'))
  await openDiscover(admin)
  check('Discover offers to join it, not to leave it', await offers(admin, 'hub') === 'Rejoindre' && !await row(admin, 'hub').locator('.dp-more').count())
  await row(admin, 'hub').locator('.dp-act').click()
  check('« Rejoindre » brings it back', !!await back(admin, 'hub'))
  check('without the role', await admin.page.evaluate(() => { const me = window.__rooftop.net.members.get(window.__rooftop.net.me); return !!me && !me.mod && !me.roleIds?.includes('admin') }))

  // From Discover: one stays there, and the line says « Rejoindre » at once.
  for (const [one, size] of [[member, 'grand'], [phone, 'telephone']]) {
    await openDiscover(one)
    check(`${size}: nothing goes out of the page, nothing covers it`, await one.page.evaluate(() => {
      const panel = document.querySelector('#discoverpanel')
      const { left, top, height } = panel.querySelector('.dp-title').getBoundingClientRect()
      return panel.scrollWidth <= panel.clientWidth && panel.contains(document.elementFromPoint(left + 2, top + height / 2))
    }))
    await shot(one, `decouvrir-${size}`)
    await row(one, 'hub').locator('.dp-more').click()
    await leaveItem(one).waitFor({ state: 'visible' })
    await shot(one, `decouvrir-menu-${size}`)
    await leaveItem(one).click()
    check(`${size}: what it says is tied to the window`, await one.page.evaluate(() => { const it = document.querySelector('.ask-first'); return !!document.getElementById(it.getAttribute('aria-describedby'))?.textContent.includes('notifications') }))
    await answer(one, false)
    check(`${size}: « Annuler » gives the focus back to its « … »`, await one.page.evaluate(() => document.activeElement?.matches('#discoverpanel .dp-row[data-slug="hub"] .dp-more')))
    await leaveFromDiscover(one, 'hub')
    const asked = await answer(one, true, `decouvrir-confirmation-${size}`)
    check(`${size}: Discover asks first, no role to lose`, asked.includes('Quitter Rooftop ?') && !asked.includes('rôle'), asked)
    check(`${size}: it is gone`, !!await gone(one, 'hub'))
    check(`${size}: still in Discover, which offers to join it`, !!await until(async () => await one.page.locator('#discoverpanel').isVisible() && await offers(one, 'hub') === 'Rejoindre', 4000))
    await shot(one, `decouvrir-quitte-${size}`)
    await reload(one)
    check(`${size}: a reload does not bring it back`, !(await listed(one)).includes('hub'))
    await openDiscover(one)
    await row(one, 'hub').locator('.dp-act').click()
    check(`${size}: « Rejoindre » brings it back`, !!await back(one, 'hub'))
  }
  await openMenu(phone, 'hub')
  check('telephone: its menu has it too', await leaveItem(phone).isVisible())
  await shot(phone, 'menu-telephone')
  await leaveItem(phone).click()
  await answer(phone, true, 'confirmation-telephone')
  check('telephone: left from its menu', !!await gone(phone, 'hub'))

  // Someone else's public server, joined from Discover: on the list without a word said there, and left the same way.
  await owner.page.click('#spacerail .sr-add')
  await owner.page.fill('#addspacemodal #asm-name', 'Guilde')
  await owner.page.click('#addspacemodal .asm-submit')
  await owner.page.waitForFunction(() => window.__rooftop.net.info?.name === 'Guilde' && window.__rooftop.net.channels.length > 0)
  const access = async (kind) => {
    await owner.page.evaluate((to) => window.__rooftop.net.send({ t: 'server', access: to }), kind)
    await until(() => owner.page.evaluate((to) => window.__rooftop.net.info?.access === to, kind))
  }
  await access('public')
  await openDiscover(member)
  await member.page.click('#discoverpanel .dp-refresh')
  await row(member, 'guilde').locator('.dp-act').click()
  check('a public server joined from Discover is on the list', !!await back(member, 'guilde') && await tile(member, 'guilde').isVisible())
  await openDiscover(member)
  await leaveFromDiscover(member, 'guilde')
  check('and is left from Discover', (await answer(member, true)).includes('Quitter Guilde ?') && !!await gone(member, 'guilde'))
  await row(member, 'guilde').locator('.dp-act').click()
  await back(member, 'guilde')

  // Left from another device while this one's connection to it is down: it does not come back by itself. Held aside or on screen.
  const status = () => member.page.evaluate((s) => window.__rooftop.home.spaces.some((one) => one.slug === s), 'guilde')
  for (const where of ['aside', 'on screen']) {
    if (where === 'aside') { await tile(member, 'hub').click(); await back(member, 'hub') }
    else { await openDiscover(member); await row(member, 'guilde').locator('.dp-act').click(); await back(member, 'guilde') }
    await until(status)
    // Its connection to that server alone is cut, and may not come back before the list has said it is left.
    await member.page.evaluate(() => { window.__cut = true; for (const ws of window.__sockets) if (ws.url.includes('guilde.')) ws.close() })
    await member.page.evaluate(async () => {
      const base = window.rooftopConfig.front.replace('new.', 'guilde.')
      const { token } = await (await fetch('/account/token', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ aud: new URL(base).hostname }) })).json()
      const left = await fetch(`${base}/api/leave`, { method: 'POST', body: token })
      if (!left.ok) throw new Error(`leave: ${left.status}`)
    })
    await until(async () => !await status())
    await member.page.evaluate(() => { window.__cut = false })
    // Longer than the waits between two tries.
    await member.page.waitForTimeout(9000)
    check(`left from another device, ${where}: it does not come back`, !await status() && !await tile(member, 'guilde').count())
  }
  await openDiscover(member)
  await row(member, 'guilde').locator('.dp-act').click()
  await back(member, 'guilde')

  // Private from now on: coming back takes an invitation, and the window says so.
  await access('private')
  await until(() => member.page.evaluate(() => window.__rooftop.home.spaces.find((s) => s.slug === 'guilde')?.access === 'private'))
  await openMenu(member, 'guilde')
  await leaveItem(member).click()
  check('a private one says an invitation is needed', (await answer(member, true)).includes('Il faudra une invitation pour revenir.') && !!await gone(member, 'guilde'))

  const errors = r.people.flatMap((one) => one.errors.map((e) => `${one.name}: ${e}`))
  check('no page error', !errors.length, errors.join(' | '))
} catch (error) {
  if (folder) for (const one of r.people) await one.page.screenshot({ path: `${folder}/fail-${one.name}.png` }).catch(() => {})
  check('ran to the end', false, error.stack)
} finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED` : '\nall ok')
process.exit(failures.length ? 1 : 0)
