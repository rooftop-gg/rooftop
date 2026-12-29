// Folders of servers in the rail, in a real browser: dragging still orders the servers, a server on another makes a
// folder, the folder's menu and settings, what it shows closed, kept over a reload and on the account's other devices, flat on a narrow window. Throwaway
// server and accounts, Chromium without GPU. ROOFTOP_SHOTS=<folder> keeps pictures of it.
import { signIn } from './account-service.mjs'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const r = await startRooftop()
try {
  const ayk = await r.person('Ayk')
  const bob = await r.person('Bob')
  await r.befriend(ayk, bob)
  const { page } = ayk
  const base = {}
  for (const name of ['Alpha', 'Bravo', 'Charlie', 'Delta']) {
    await page.click('#spacerail .sr-add')
    await page.fill('#addspacemodal #asm-name', name)
    await page.locator('#addspacemodal .asm-opt', { hasText: /Public/ }).click()
    await page.click('#addspacemodal .asm-submit')
    await until(() => page.evaluate((n) => window.__rooftop.net.status === 'online' && window.__rooftop.net.info?.name === n, name), 15_000)
    base[name] = await page.evaluate(() => window.__rooftop.net.base)
  }
  const slug = Object.fromEntries(Object.entries(base).map(([name, url]) => [name, new URL(url).hostname.split('.')[0]]))
  const nameOf = { hub: 'hub', ...Object.fromEntries(Object.entries(slug).map(([name, one]) => [one, name[0]])) }
  /** The rail as « hub [A B] C »: « [2] » is a closed folder with two icons. */
  const rail = async () => (await page.evaluate(() => {
    const slugs = (el) => [...el.querySelectorAll('[data-space-slug]')].map((one) => one.dataset.spaceSlug)
    return [...document.querySelectorAll('#spacerail > :is(.sr-folder, .sr-item:has([data-space-slug]))')].map((one) =>
      !one.matches('.sr-folder') ? slugs(one)[0] : one.matches('.open') ? slugs(one) : one.querySelectorAll('.sr-mini').length)
  })).map((one) => (Array.isArray(one) ? `[${one.map((s) => nameOf[s]).join(' ')}]` : typeof one === 'number' ? `[${one}]` : nameOf[one])).join(' ')
  const is = async (name, want) => check(name, !!(await until(async () => (await rail()) === want, 4000)), await rail())
  const server = (name) => page.locator(`#spacerail [data-space-slug="${slug[name]}"]`)
  const folder = page.locator('#spacerail [data-space-folder]')
  const drop = (from, to, y) => from.dragTo(to, { targetPosition: { x: 20, y } })
  const shot = async (name, clip = { x: 0, y: 40, width: 420, height: 560 }) => {
    if (process.env.ROOFTOP_SHOTS) await page.screenshot({ path: `${process.env.ROOFTOP_SHOTS}/web-${name}.png`, clip })
  }
  const pick = async (label) => { await page.locator('#menu button', { hasText: label }).first().click() }
  /** Held over a tile, not dropped. */
  const hold = async (from, to, y) => {
    // A column drawn again as the last drag ends has no box for an instant.
    const box = (one) => until(() => one.boundingBox())
    const [a, b] = [await box(from), await box(to)]
    await page.mouse.move(a.x + 20, a.y + 20)
    await page.mouse.down()
    await page.mouse.move(b.x + 20, b.y + y, { steps: 8 })
    await page.mouse.move(b.x + 21, b.y + y)
  }

  // Order without folders, as before them.
  await until(async () => (await rail()).split(' ').length === 5)
  await drop(server('Delta'), page.locator('#spacerail [data-space-slug]').first(), 3)
  check('dropped at the top of a server: above it', (await rail()).startsWith('D '), await rail())
  for (const name of ['Alpha', 'Bravo', 'Charlie', 'Delta']) await drop(server(name), page.locator('#spacerail .sr-add'), 20)
  await is('dropped on the « + »: at the end', 'hub A B C D')

  await hold(server('Charlie'), server('Alpha'), 30)
  check('held lower on a server: said to go with it', await server('Alpha').evaluate((one) => one.classList.contains('drop-into')))
  await shot('drag-into')
  await page.mouse.move(20, 700)
  await page.mouse.up()
  await hold(server('Charlie'), server('Alpha'), 5)
  check('held at its top: a line above', await server('Alpha').evaluate((one) => one.classList.contains('drop-before')))
  await shot('drag-line')
  await page.mouse.move(600, 700)
  await page.mouse.up()
  await is('let go elsewhere: nothing moved', 'hub A B C D')

  const nameField = page.locator('#menu .menu-form-in')
  const writing = () => until(() => nameField.evaluate((one) => one === document.activeElement), 4000)
  const onFolder = () => until(() => folder.evaluate((one) => one === document.activeElement), 2000)
  const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem('rooftop.spaceFolders') ?? '[]'))
  const at = () => page.evaluate(() => JSON.parse(localStorage.getItem('rooftop.spaceSync')).at)
  await drop(server('Charlie'), server('Alpha'), 30)
  await is('a server on another: a closed folder there', 'hub [2] B D')
  check('its settings open at once, the name ready to write', !!(await writing()))
  check('the field shows what it is called without a name', (await nameField.getAttribute('placeholder')) === 'Alpha, Charlie', await nameField.getAttribute('placeholder'))
  await wait(250)
  await shot('folder-new')
  // The account says the new folder back, 500 ms later, while the name is being written.
  await page.keyboard.type('Je')
  const before = await at()
  check('the account answers meanwhile', !!(await until(async () => (await at()) > before, 6000)))
  await page.keyboard.type('ux')
  check('what is being written stays', (await nameField.inputValue()) === 'Jeux', await nameField.inputValue())
  await page.keyboard.press('Enter')
  check('Enter names that folder', (await kept())[0]?.name === 'Jeux' && !(await nameField.isVisible()), JSON.stringify(await kept()))
  check('and the focus goes to it', !!(await onFolder()))
  await folder.click({ button: 'right' })
  await pick('Dégrouper les serveurs')
  await is('undone', 'hub A C B D')
  check('undoing asks nothing', !(await nameField.isVisible()))

  await drop(server('Charlie'), server('Alpha'), 30)
  await writing()
  await page.keyboard.type('Rien')
  await page.keyboard.press('Escape')
  check('Escape: the folder stays, without a name', (await kept())[0]?.name === '' && !(await nameField.isVisible()), JSON.stringify(await kept()))
  check('and the focus goes to it too', !!(await onFolder()))
  await drop(server('Bravo'), folder, 30)
  await is('a server on a closed folder goes in it', 'hub [3] D')
  await wait(400)
  check('and no name is asked', !(await nameField.isVisible()))
  check('without a name, its tooltip is its servers', (await folder.getAttribute('title')) === 'Alpha, Charlie, Bravo', await folder.getAttribute('title'))
  await folder.click()
  await is('a click opens it in place', 'hub [A C B] D')
  check('and says so', (await folder.getAttribute('aria-expanded')) === 'true')
  await drop(server('Bravo'), server('Alpha'), 5)
  await is('dragged within it: in order', 'hub [B A C] D')
  await drop(server('Alpha'), server('Delta'), 5)
  await is('dragged out of it', 'hub [B C] A D')
  await folder.focus()
  await page.keyboard.press('ArrowLeft')
  await is('the left arrow closes it', 'hub [2] A D')
  await page.keyboard.press('ArrowRight')
  await is('the right arrow opens it, still in focus', 'hub [B C] A D')

  // Its settings: nothing before « Enregistrer ».
  await folder.click({ button: 'right' })
  await wait(250)
  await shot('folder-menu')
  await pick('Réglages du dossier')
  await page.fill('#menu .menu-form-in', 'Jeux')
  await page.click('#menu .sr-color[title="Jade"]')
  await wait(250)
  await shot('folder-settings')
  check('nothing is changed before it is saved', (await folder.getAttribute('title')) === 'Bravo, Charlie')
  await page.click('#menu .menu-form-go')
  check('named', (await folder.getAttribute('title')) === 'Jeux')
  await shot('folder-open')

  // From a server's menu.
  await server('Delta').click({ button: 'right' })
  await pick('Mettre en dossier')
  await wait(250)
  await shot('server-menu', { x: 0, y: 40, width: 620, height: 640 })
  await page.locator('.menu-flyout button', { hasText: 'Jeux' }).click()
  await is('« Mettre en dossier »', 'hub [B C D] A')
  await folder.click({ button: 'right' })
  await pick('Placer en premier')
  await is('« Placer en premier »', '[B C D] hub A')

  // Closed, it shows what its servers show: Bob in voice in Bravo, mentions in Charlie.
  await bob.page.evaluate((to) => window.__rooftop.openSpace(to), base.Bravo)
  await until(() => bob.page.evaluate((to) => window.__rooftop.net.status === 'online' && window.__rooftop.net.base.replace(/\/$/, '') === to.replace(/\/$/, ''), base.Bravo), 15_000)
  await r.talk(bob)
  await page.click('#spacerail [data-space-slug="hub"]')
  await until(() => page.evaluate(() => window.__rooftop.net.info?.name === 'Rooftop'))
  await folder.click()
  const mentioned = () => page.evaluate((one) => { window.__rooftop.home.spaces.find((s) => s.slug === one).mentions = 3; for (let i = 0; i < 2; i++) document.querySelector('#spacerail [data-space-folder]').click() }, slug.Charlie)
  // Read at once: a list of servers sent again has not these mentions.
  const shows = await until(async () => {
    await mentioned()
    const one = await folder.evaluate((el) => ({ title: el.title, badge: el.querySelector('.sr-badge')?.textContent, voice: el.querySelectorAll('.sr-voice-badge.is-live').length }))
    return one.title.includes('en vocal') && one.title.includes('mentions') && one
  }, 15_000)
  check('its tooltip: its name, a line for each server with something, the rest', shows?.title === 'Jeux\nBravo · 1 en vocal\nCharlie · 3 mentions\nDelta', JSON.stringify(shows))
  check('its mentions, and others in voice', shows?.badge === '3' && shows.voice === 1)
  await page.mouse.move(700, 700)
  await wait(250)
  await shot('folder-closed')

  await page.goto(`${r.accounts.url}/app/?e2e=1`)
  await is('kept over a reload', '[3] hub A')
  check('with its name', (await folder.getAttribute('title')).startsWith('Jeux'))
  await page.setViewportSize({ width: 420, height: 800 })
  await page.click('#mobtab-servers')
  await is('on a narrow window: no folder, the same order', 'B C D hub A')
  await page.setViewportSize({ width: 1440, height: 900 })
  await is('wide again: the folder is back', '[3] hub A')

  // An app from before folders reads the same order.
  check('the order alone is whole', JSON.stringify(await page.evaluate(() => JSON.parse(localStorage.getItem('rooftop.spaceOrder')))) === JSON.stringify([slug.Bravo, slug.Charlie, slug.Delta, 'hub', slug.Alpha]))

  // A change while the list of servers is not all there loses nothing.
  await page.evaluate((one) => { const list = window.__rooftop.home.spaces; list.splice(0, list.length, list.find((s) => s.slug === one)); document.querySelector('#spacerail [data-space-folder]').click() }, slug.Alpha)
  await is('one server of the list so far', 'hub A')
  await drop(server('Alpha'), page.locator('#spacerail [data-space-slug="hub"]'), 3)
  await is('moved then, and the list back: the folder is whole', '[B C D] A hub')
  await folder.click()
  await drop(server('Alpha'), page.locator('#spacerail .sr-add'), 20)
  await is('as before', '[3] hub A')

  // The same column on the account's other devices.
  const context = await r.browser.newContext({ locale: 'fr-FR', viewport: { width: 1280, height: 800 } })
  await context.addInitScript((address) => { window.rooftopConfig = { front: address } }, r.front)
  await context.route('https://zenhook.dev/**', (route) => route.abort())
  const second = await context.newPage()
  const thrown = []
  second.on('pageerror', (e) => thrown.push(`second device: ${e.message}`))
  await second.goto(`${r.accounts.url}/app/?e2e=1`)
  await signIn(second, 'ayk@example.com')
  const elsewhere = () => second.evaluate(() => [...document.querySelectorAll('#spacerail :is([data-space-folder], [data-space-slug])')].map((e) => e.dataset.spaceSlug ?? `${e.title.split('\n')[0]}`).join(' '))
  const wants = async (name, want) => check(name, !!(await until(async () => (await elsewhere()) === want, 6000)), await elsewhere())
  await wants('a second device has the folder', `Jeux hub ${slug.Alpha}`)
  await second.locator('#spacerail [data-space-folder]').click()
  check('open or closed is each device\'s own', await wait(900).then(rail) === '[3] hub A', await rail())
  await second.locator('#spacerail [data-space-folder]').click()
  await second.goto('about:blank')
  await folder.click({ button: 'right' })
  await pick('Placer en dernier')
  await is('moved here', 'hub A [3]')
  await wait(900)
  await second.goto(`${r.accounts.url}/app/?e2e=1`)
  await wants('back later: the account\'s', `hub ${slug.Alpha} Jeux`)
  await second.locator('#spacerail [data-space-folder]').dragTo(second.locator('#spacerail [data-space-slug="hub"]'), { targetPosition: { x: 20, y: 3 } })
  await is('dragged there, moved here', '[3] hub A')

  // A folder made on another device, its name asked there alone, and undone here while it is written there.
  const there = second.locator('#menu .menu-form-in')
  await second.locator(`#spacerail [data-space-slug="${slug.Alpha}"]`).click({ button: 'right' })
  await second.locator('#menu button', { hasText: 'Mettre en dossier' }).first().click()
  await second.locator('.menu-flyout button', { hasText: 'Nouveau dossier' }).click()
  check('« Nouveau dossier » asks its name', !!(await until(() => there.evaluate((one) => one === document.activeElement), 4000)))
  await is('made there, it comes here', '[3] hub [1]')
  await wait(400)
  check('and nothing is asked here', !(await nameField.isVisible()))
  await folder.nth(1).click({ button: 'right' })
  await pick('Dégrouper les serveurs')
  await is('undone here', '[3] hub A')
  check('its settings close there', !!(await until(async () => !(await there.isVisible()), 6000)))
  await second.waitForTimeout(700)
  await is('and it does not come back', '[3] hub A')
  // An app that knows no folders sends the order alone.
  await second.evaluate((order) => window.__rooftop.home.setSpaceOrder(order), [slug.Alpha, slug.Bravo, 'hub', slug.Charlie, slug.Delta])
  await is('an order without folders keeps them', 'A [3] hub')
  await folder.click({ button: 'right' })
  await pick('Placer en premier')
  await is('first again', '[3] A hub')

  await folder.click({ button: 'right' })
  await pick('Dégrouper les serveurs')
  await is('ungrouped: its servers in its place', 'B C D A hub')
  await wants('there too', `${slug.Bravo} ${slug.Charlie} ${slug.Delta} ${slug.Alpha} hub`)

  const errors = [ayk, bob].flatMap((one) => one.errors.filter((e) => !/loopback/.test(e)).map((e) => `${one.name}: ${e}`)).concat(thrown)
  check('no page error', !errors.length, errors.join(' | '))
} catch (error) {
  check('ran to the end', false, error.stack)
} finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED` : '\nall ok')
process.exit(failures.length ? 1 : 0)
