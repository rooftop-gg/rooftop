// Moderation tools in real browsers: a mod types « /delete 5 » in a text channel and its
// last five messages go for everyone; a member typing it sends nothing and nothing goes; the log says it in one line,
// readable (time, author, action), in the room's settings and the server's, on a computer and a phone.
// Throwaway server and accounts, Chromium without GPU. ROOFTOP_SHOTS=<dir> keeps the screenshots.
import { mkdirSync } from 'node:fs'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const shots = process.env.ROOFTOP_SHOTS
if (shots) mkdirSync(shots, { recursive: true })
const shot = async (one, name, opts = {}) => { if (shots) await one.page.screenshot({ path: `${shots}/${name}`, ...opts }) }

const r = await startRooftop()
try {
  const owner = await r.person('Ayk')
  const mod = await r.person('Castella')
  const member = await r.person('Dan')
  const phone = await r.person('Eve', { width: 390, height: 844 })
  for (const one of [owner, mod, member, phone]) await one.context.route(/rooftop\.gg/, (route) => route.abort())

  // A server of Ayk's; Castella and Eve mods of it, Dan a member.
  await owner.page.click('#spacerail .sr-add')
  await owner.page.fill('#addspacemodal #asm-name', 'Guilde')
  await owner.page.locator('#addspacemodal .asm-opt', { hasText: /Public/ }).click()
  await owner.page.click('#addspacemodal .asm-submit')
  await until(() => owner.page.evaluate(() => window.__rooftop.net.status === 'online' && window.__rooftop.net.info?.name === 'Guilde'), 15_000)
  const base = await owner.page.evaluate(() => window.__rooftop.net.base)
  for (const one of [mod, member, phone]) {
    await one.page.evaluate((b) => window.__rooftop.openSpace(b), base)
    await until(() => one.page.evaluate((b) => window.__rooftop.net.status === 'online' && window.__rooftop.net.base.replace(/\/$/, '') === b.replace(/\/$/, '') && !!window.__rooftop.net.me, base), 15_000)
  }
  const ids = {}
  for (const one of [owner, mod, member, phone]) ids[one.name] = await one.page.evaluate(() => window.__rooftop.net.me)
  for (const one of [mod, phone]) {
    await owner.page.evaluate((m) => window.__rooftop.net.send({ t: 'moderate', op: 'mod', member: m }), ids[one.name])
    await until(() => one.page.evaluate((m) => !!window.__rooftop.net.members.get(m)?.mod, ids[one.name]))
  }
  check('Castella and Eve are mods', await owner.page.evaluate((m) => !!window.__rooftop.net.members.get(m)?.mod, ids.Castella))

  // Seven lines from Dan in the server's text.
  const text = await owner.page.evaluate(() => window.__rooftop.net.channels.find((one) => one.kind === 'text')?.id ?? '')
  const textName = await owner.page.evaluate((id) => window.__rooftop.net.channels.find((one) => one.id === id)?.name ?? '', text)
  for (let i = 1; i <= 7; i++) {
    await member.page.evaluate(([id, n]) => window.__rooftop.net.say(id, `spam ${n}`), [text, i])
    await wait(120)
  }
  const spam = (page) => page.evaluate((id) => window.__rooftop.net.log(id).messages.filter((one) => /^spam \d$/.test(one.text)).map((one) => one.text), text)
  for (const one of [owner, mod, member]) await one.page.evaluate((id) => window.__rooftop.net.send({ t: 'history', channel: id }), text)
  check('everyone sees the seven lines', !!(await until(async () => (await spam(owner.page)).length === 7 && (await spam(mod.page)).length === 7 && (await spam(member.page)).length === 7)))

  // Dan, a member: « /delete 5 » sends nothing, says why, and nothing goes.
  await r.openChat(member, textName)
  await member.page.fill('#sayinput', '/delete 5')
  await member.page.press('#sayinput', 'Enter')
  check('the member is told he cannot', !!(await until(() => member.page.locator('.notice-toast-text', { hasText: /ne peux pas effacer/ }).count(), 5000)))
  // Even sent by hand, the server refuses it.
  await member.page.evaluate((id) => window.__rooftop.net.send({ t: 'purge', channel: id, count: 5 }), text)
  await wait(1500)
  check('nothing went for the member', (await spam(owner.page)).length === 7, (await spam(owner.page)).join(','))
  check('« /delete 5 » was not written as a message', !(await owner.page.evaluate((id) => window.__rooftop.net.log(id).messages.some((one) => one.text.startsWith('/delete')), text)))

  // Castella, a mod: the last five go, for everyone, on the screen too.
  await r.openChat(mod, textName)
  await mod.page.fill('#sayinput', '/delete 5')
  await mod.page.press('#sayinput', 'Enter')
  const leftFor = async (one) => (await spam(one.page)).join(',')
  check('the five last went for Ayk', !!(await until(async () => (await leftFor(owner)) === 'spam 1,spam 2')), await leftFor(owner))
  check('the five last went for Dan', !!(await until(async () => (await leftFor(member)) === 'spam 1,spam 2')), await leftFor(member))
  check('Dan’s screen shows only spam 1 and 2', !!(await until(async () => {
    const shown = await member.page.locator('#lines > p[data-message]').allInnerTexts()
    return shown.some((one) => one.includes('spam 2')) && !shown.some((one) => /spam [3-7]/.test(one))
  })))
  await shot(member, 'outils-delete-site.png')

  // The log: one line, in the room's settings › Modération, readable.
  const openModeration = async (one) => {
    if (await one.page.isVisible('#roomsettings')) await one.page.click('#roomsettings')
    else {
      await one.page.locator('#contactbook .cb-room.text-only .cb-room-go', { hasText: textName }).first().click({ button: 'right' })
      await one.page.locator('.menu button', { hasText: /Réglages du salon|Room settings/ }).click()
    }
    await one.page.waitForSelector('#roommodal .rm-card')
    await one.page.locator('#roommodal .rm-log').click()
    return until(() => one.page.locator('#roommodal .audit-log-row').count(), 5000)
  }
  // A few more lines so the log has something to show besides it.
  for (let i = 0; i < 4; i++) {
    await member.page.evaluate(([id, n]) => window.__rooftop.net.say(id, `encore ${n}`), [text, i])
    await wait(100)
  }
  await mod.page.evaluate((id) => window.__rooftop.net.send({ t: 'purge', channel: id, count: 1 }), text)
  await mod.page.evaluate(([id, m]) => window.__rooftop.net.send({ t: 'room', op: 'pause', channel: id, member: m, minutes: 10, reason: 'flood' }), [text, ids.Dan])
  await wait(300)
  await mod.page.evaluate(([id, m]) => window.__rooftop.net.send({ t: 'room', op: 'unpause', channel: id, member: m }), [text, ids.Dan])
  await wait(800)
  check('the room’s log has its lines', (await openModeration(mod)) >= 2)
  const rows = await mod.page.locator('#roommodal .audit-log-row').allInnerTexts()
  check('one line « Castella a effacé 5 messages », with its time', rows.filter((one) => /Castella\s+a effacé 5 messages/.test(one)).length === 1 && rows.some((one) => /\d{1,2}:\d{2}/.test(one)), rows.join(' | '))
  const sizes = await mod.page.evaluate(() => {
    const row = document.querySelector('#roommodal .audit-log-row')
    const list = document.querySelector('#roommodal .audit-log-list')
    return { font: parseFloat(getComputedStyle(row).fontSize), rowH: row.getBoundingClientRect().height, maxH: parseFloat(getComputedStyle(list).maxHeight) }
  })
  check('its lines are readable and five fit at least', sizes.font >= 13 && sizes.maxH >= sizes.rowH * 5, JSON.stringify(sizes))
  await shot(mod, 'outils-journal-site.png')

  // On a phone, the same log, readable.
  await r.openChat(phone, textName)
  check('the phone shows the room’s log', (await openModeration(phone)) >= 2)
  const phoneRows = await phone.page.locator('#roommodal .audit-log-row').allInnerTexts()
  check('the phone reads « Castella a effacé 5 messages »', phoneRows.some((one) => /Castella\s+a effacé 5 messages/.test(one)), phoneRows.join(' | '))
  await shot(phone, 'outils-journal-phone.png')

  const errors = [owner, mod, member, phone].flatMap((one) => one.errors)
  check('no page error', !errors.length, errors.slice(0, 3).join(' | '))
} finally { await r.close() }
console.log(failures.length ? `\n${failures.length} failure(s): ${failures.join(', ')}` : '\nmod tools: all good')
process.exit(failures.length ? 1 : 0)
