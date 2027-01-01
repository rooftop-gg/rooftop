// The small windows in real browsers: a room and a category made from one window (on a computer and on a narrow page),
// a group left or a member removed only after a yes, a friend list when nothing is open, a crate opened in its page,
// an image described beside its thumbnail. Throwaway server and accounts, Chromium without GPU.
// SMALL_SHOTS=<folder> also keeps a picture of each state.
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { startRooftop, until } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const folder = process.env.SMALL_SHOTS
const r = await startRooftop({ serverEnv: { FEEDBACK_MAIL_TO: 'feedback@example.test' } })
try {
  const [anna, theo, mia] = await Promise.all([r.person('Anna', { width: 1200, height: 750 }), r.person('Theo'), r.person('Mia')])
  const p = anna.page
  p.setDefaultTimeout(9000)
  const shot = async (n) => { if (folder) { await p.waitForTimeout(400); await p.screenshot({ path: `${folder}/web-${n}.png` }) } }

  // Without a friend: the two ways to begin, under words that say so.
  await p.click('.sr-btn.sr-dm')
  check('without a friend: a voice room to start, a friend to add', await p.isVisible('#dmnone .dn-voice') && await p.isVisible('#dmnone .dn-add'))
  await r.befriend(anna, theo)
  await r.befriend(anna, mia)
  check('with friends: their list, and the same two buttons under it', !!(await until(async () => await p.locator('#dmnone .dn-list', { hasText: 'Theo' }).isVisible() && await p.isVisible('#dmnone .dn-voice') && await p.isVisible('#dmnone .dn-add'))))
  await shot(5)

  // Her own server, where she makes rooms.
  await p.click('#spacerail .sr-add')
  await p.fill('#addspacemodal #asm-name', 'Guilde')
  await p.click('#addspacemodal .asm-submit')
  await p.waitForFunction(() => window.__rooftop.net.info?.name === 'Guilde' && window.__rooftop.net.channels.length > 0)
  const add = p.locator('#contactbook button[aria-label*="salon" i]:visible, #contactbook .cb-cat-add:visible').first()
  await add.click()
  await p.waitForSelector('.room-new .openroom')
  await p.click('.openroom-kind [data-kind="category"]')
  check('a category asks for a name alone', !(await p.isVisible('.openroom-topic')) && await p.locator('.openroom button[type="submit"]').isDisabled())
  await p.fill('.openroom-name', 'Soirées jeux')
  await shot(2)
  await p.click('.openroom button[type="submit"]')
  const category = await until(() => p.evaluate(() => window.__rooftop.net.categories.find((one) => one.name === 'Soirées jeux')?.id))
  check('the category is made', !!category)

  // A room given up leaves nothing for the next one.
  await add.click()
  await p.click('.openroom-kind [data-kind="text"]')
  await p.fill('.openroom-name', 'abandon')
  await p.fill('.openroom-topic', 'Sujet abandonné')
  await p.keyboard.press('Escape')
  check('Escape closes the window', !(await p.isVisible('.room-new')))
  await add.click()
  await p.click('.openroom-kind [data-kind="text"]')
  check('the next window is empty', (await p.inputValue('.openroom-name')) === '' && (await p.inputValue('.openroom-topic')) === '')
  await p.fill('.openroom-name', 'raid-du-samedi')
  await p.fill('.openroom-topic', 'On part à 21 h')
  await p.click(`.openroom-chip[data-category="${category}"]`)
  await shot(1)
  check('no visibility choice at creation', await p.locator('.openroom-closed').count() === 0)
  await p.click('.openroom button[type="submit"]')
  const made = await until(() => p.evaluate(() => { const c = window.__rooftop.net.channels.find((one) => one.name === 'raid-du-samedi'); return c?.topic ? { topic: c.topic, categoryId: c.categoryId, closed: !!c.closed } : null }))
  check('the room has its topic, its category, and uses standard access', made?.topic === 'On part à 21 h' && made.categoryId === category && !made.closed, JSON.stringify(made))

  // The same window on a narrow page: the category picked is kept.
  await p.setViewportSize({ width: 390, height: 844 })
  await p.click('#mobtab-servers')
  await p.locator('.mob-cat-acts .mob-cat-btn[aria-label*="Créer un salon"]:visible').first().click()
  await p.click('.openroom-kind [data-kind="voice"]')
  await p.fill('.openroom-name', 'Vocal du soir')
  await p.click(`.openroom-chip[data-category="${category}"]`)
  await p.click('.openroom button[type="submit"]')
  const narrow = await until(() => p.evaluate(() => window.__rooftop.net.channels.find((one) => one.name === 'Vocal du soir')?.categoryId))
  check('on a narrow page the category picked is kept', narrow === category, String(narrow))
  await p.setViewportSize({ width: 1200, height: 750 })

  // An image described beside its thumbnail, and hidden, before it leaves.
  await p.click('#contactbook .cb-room.text-only .cb-room-go:has-text("raid-du-samedi")')
  await p.waitForSelector('#sayinput', { state: 'visible' })
  await p.click('#say .say-plus')
  const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.click('#menu [data-plus="file"]')])
  const picture = await p.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 320
    const g = c.getContext('2d'); const sky = g.createLinearGradient(0, 0, 0, 320); sky.addColorStop(0, '#28306a'); sky.addColorStop(1, '#e58a5b')
    g.fillStyle = sky; g.fillRect(0, 0, 320, 320); g.fillStyle = '#ffe9b0'; g.beginPath(); g.arc(220, 110, 40, 0, 7); g.fill(); g.fillStyle = '#12131c'; g.fillRect(0, 230, 130, 90); g.fillRect(150, 200, 80, 120)
    return c.toDataURL('image/png').split(',')[1]
  })
  await chooser.setFiles({ name: 'toit.png', mimeType: 'image/png', buffer: Buffer.from(picture, 'base64') })
  await p.click('#tray [data-edit-file]')
  await p.locator('.att-edit-field input').nth(1).click()
  await p.keyboard.type('Un toit au coucher du soleil', { delay: 5 })
  await shot(8)
  await p.click('.att-edit-foot .b-main')
  check('described, its card says so', await p.isVisible('#tray .tile-alt-tag') && !(await p.isVisible('.att-edit-dlg')))
  await p.click('#tray [data-toggle-spoiler]')
  check('hidden, it keeps its description', await p.isVisible('#tray .tile-alt-tag') && await p.isVisible('#tray .tile-sp-tag'))
  await p.click('#sayinput')
  await p.keyboard.press('Enter')
  const sent = await until(() => p.evaluate(() => { const one = document.querySelector('#lines [data-message] img[alt="Un toit au coucher du soleil"]'); return one ? !!one.closest('[class*="spoiler" i], [class*="-sp" i]') || !!document.querySelector('#lines [class*="spoil" i]') : null }))
  check('it leaves with its description, as a spoiler', sent === true, String(sent))

  // The group: nobody leaves or is removed at the first press.
  await p.evaluate(([a, b]) => window.__rooftop.home.group(a, [b], 'Soirée jeux'), [theo.id, mia.id])
  const people = () => p.evaluate(() => [...window.__rooftop.home.groups.values()].find((one) => one.name === 'Soirée jeux')?.people.length ?? 0)
  await until(async () => (await people()) === 3)
  await p.click('.sr-btn.sr-dm')
  await p.locator('#contactbook').getByText('Soirée jeux').first().click()
  if (!(await p.isVisible('#dminfo .grp-members-list').catch(() => false))) await p.click('#dminfobtn')
  await p.waitForSelector('#dminfo .grp-members-list')
  // In a short panel, the people scroll but leaving must never need a scroll.
  await p.setViewportSize({ width: 1200, height: 480 })
  const leavePinned = (selector) => p.evaluate((selector) => {
    const body = document.querySelector('#dminfo .dminfo-body')
    const action = document.querySelector(selector)?.getBoundingClientRect()
    const panel = document.querySelector('#dminfo').getBoundingClientRect()
    return !!action && body.scrollHeight > body.clientHeight && action.top >= body.getBoundingClientRect().bottom - 1 &&
      action.bottom <= Math.min(panel.bottom, innerHeight) + 1
  }, selector)
  check('leave is visible without scrolling the member list', await leavePinned('#dminfo > .grp-leave-btn'))
  await theo.page.evaluate(() => { const { home } = window.__rooftop; const one = [...home.groups.values()].find((g) => g.name === 'Soirée jeux'); home.say?.(one.id, 'On joue à 21 h ?') })
  await p.click('#dminfo > .grp-leave-btn')
  await p.waitForSelector('#dminfo .dminfo-ask')
  await p.locator('#dminfo .dminfo-body').evaluate((body) => { body.scrollTop = body.scrollHeight })
  check('the confirmation stays visible while scrolling', await leavePinned('#dminfo > .dminfo-ask'))
  await p.setViewportSize({ width: 1200, height: 750 })
  await shot(4)
  check('leaving asks first', (await people()) === 3)
  await p.locator('#dminfo .dminfo-ask .b-soft').click()
  check('« Annuler » leaves everything as it was', !(await p.isVisible('#dminfo .dminfo-ask')) && (await people()) === 3)
  await p.locator('#dminfo .grp-member-row', { hasText: 'Mia' }).locator('button').last().click()
  check('removing someone asks first', (await p.textContent('#dminfo .dminfo-ask b'))?.includes('Mia') && (await people()) === 3)
  await p.click('#dminfo .dminfo-ask .ask-yes')
  check('after a yes, Mia is out', !!(await until(async () => (await people()) === 2)))
  await p.click('#dminfo > .grp-leave-btn')
  await p.click('#dminfo .dminfo-ask .ask-yes')
  check('after a yes, the group is left', !!(await until(async () => (await people()) === 0)))

  // No campaign runs any more: nothing to show to someone with nothing, a badge's owner keeps the way to it.
  check('without a badge or a crate: no button to them', !(await p.isVisible('#spacerail .sr-loot')))
  const desk = new DatabaseSync(join(r.work, 'server', 'admin.db'))
  desk.prepare('INSERT INTO account_badges (account, badge, earned_at, equipped) VALUES (?, ?, ?, 1)').run(anna.id, 'early26', Date.now())
  desk.close()
  await p.goto(`${r.accounts.url}/app/?e2e=1`)
  check('with a badge: the button to it is there', !!(await until(() => p.isVisible('#spacerail .sr-loot'))))
  await p.click('#spacerail .sr-loot')
  await p.waitForSelector('#lootpanel:not([hidden])', { timeout: 10_000 })
  check('the loot page opens cleanly', await p.isVisible('#lootpanel'))
  await shot(6)

  // Feedback: a screenshot, circled where it is.
  await p.click('.sr-btn.sr-dm')
  const page = (await p.screenshot()).toString('base64')
  await p.locator('#sbfeedback').first().click()
  await p.fill('.fb-text', "Le menu du serveur ne s'ouvre plus.")
  await p.evaluate((data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
    const held = new DataTransfer(); held.items.add(new File([bytes], 'capture.png', { type: 'image/png' }))
    document.querySelector('.fb-text').dispatchEvent(new ClipboardEvent('paste', { clipboardData: held, bubbles: true, cancelable: true }))
  }, page)
  const pic = await (await p.waitForSelector('.fb-stage-pic canvas')).boundingBox()
  const at = (n) => [pic.x + pic.width * (0.14 + 0.09 * Math.cos(n)), pic.y + pic.height * (0.24 + 0.13 * Math.sin(n))]
  await p.mouse.move(...at(0)); await p.mouse.down()
  for (let n = 0; n <= 6.4; n += 0.2) await p.mouse.move(...at(n))
  await p.mouse.up()
  await shot(7)
  check('a line can be taken back', await p.locator('.fb-stage button:enabled').count() >= 3)

  const errors = [anna, theo, mia].flatMap((one) => one.errors.filter((e) => !/loopback/.test(e)).map((e) => `${one.name}: ${e}`))
  check('no page error', !errors.length, errors.join(' | '))
} catch (error) {
  if (folder) await r.people.find((one) => one.name === 'Anna')?.page.screenshot({ path: `${folder}/web-fail.png` }).catch(() => {})
  check('ran to the end', false, error.stack)
} finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED` : '\nall ok')
process.exit(failures.length ? 1 : 0)
