// Role-based visibility, history and voice across four real browser sessions.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startRooftop()
try {
  const owner = await r.person('Ayk')
  const officer = await r.person('Bob')
  const member = await r.person('Dan')
  const eve = await r.person('Eve')
  // Everything the server sends each of them, to be searched for what they must never get.
  const frames = new Map()
  for (const one of [owner, officer, member, eve]) {
    frames.set(one, [])
    one.page.on('websocket', (ws) => ws.on('framereceived', (f) => frames.get(one).push(String(f.payload))))
    await one.context.route(/rooftop\.gg/, (route) => route.abort())
  }
  const got = (one, words) => frames.get(one).some((f) => f.includes(words))

  // A server of Ayk's, the others in it.
  await owner.page.click('#spacerail .sr-add')
  await owner.page.fill('#addspacemodal #asm-name', 'Guilde')
  await owner.page.locator('#addspacemodal .asm-opt', { hasText: /Public/ }).click()
  await owner.page.click('#addspacemodal .asm-submit')
  await until(() => owner.page.evaluate(() => window.__rooftop.net.status === 'online' && window.__rooftop.net.info?.name === 'Guilde'), 15_000)
  const base = await owner.page.evaluate(() => window.__rooftop.net.base)
  for (const one of [officer, member, eve]) {
    await one.page.evaluate((b) => window.__rooftop.openSpace(b), base)
    await until(() => one.page.evaluate((b) => window.__rooftop.net.status === 'online' && window.__rooftop.net.base.replace(/\/$/, '') === b.replace(/\/$/, '') && !!window.__rooftop.net.me, base), 15_000)
  }
  const ids = {}
  for (const one of [owner, officer, member, eve]) ids[one.name] = await one.page.evaluate(() => window.__rooftop.net.me)
  check('four people in Guilde', Object.values(ids).every(Boolean), JSON.stringify(ids))

  // A role « Officier », Bob's.
  await owner.page.evaluate(() => window.__rooftop.net.send({ t: 'role', op: 'create', name: 'Officier' }))
  const officerRole = await until(() => owner.page.evaluate(() => window.__rooftop.net.roles.find((one) => one.name === 'Officier')?.id))
  await owner.page.evaluate(([m, role]) => window.__rooftop.net.send({ t: 'role', op: 'assign', member: m, roleIds: [role] }), [ids.Bob, officerRole])
  check('Bob is Officier', !!(await until(() => officer.page.evaluate(([m, role]) => window.__rooftop.net.members.get(m)?.roleIds?.includes(role), [ids.Bob, officerRole]))))

  const roomId = (page, name) => page.evaluate((n) => window.__rooftop.net.channels.find((one) => one.kind === 'voice' && one.name === n)?.id ?? '', name)
  const textId = (page, name) => page.evaluate((n) => window.__rooftop.net.channels.find((one) => one.kind === 'text' && one.name === n)?.id ?? '', name)
  const listed = (page, name) => page.evaluate((n) => [...document.querySelectorAll('#contactbook .cb-room-go')].some((one) => one.textContent.includes(n)), name)
  const knows = (page, id) => page.evaluate((i) => window.__rooftop.net.channels.some((one) => one.id === i), id)
  /** The channel's settings, from its line in the column, at who comes in. */
  const accessTab = async (name, isText = false) => {
    const sel = isText ? '#contactbook .cb-room.text-only .cb-room-go' : '#contactbook .cb-room:not(.text-only) .cb-room-go'
    await owner.page.locator(sel, { hasText: name }).first().click({ button: 'right' })
    await owner.page.locator('.menu button', { hasText: /Réglages du salon|Room settings/ }).click()
    await owner.page.waitForSelector('#roommodal .rm-card')
    await owner.page.waitForSelector('#roommodal .ac-who')
  }

  // ---- « Rôles choisis »: QG voice and QG text, for the Officiers.
  await owner.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'QG', kind: 'voice', ephemeral: false }))
  await owner.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'QG', kind: 'text' }))
  await until(() => listed(owner.page, 'QG'))
  const qg = await until(() => roomId(owner.page, 'QG'))
  const qgText = await until(() => textId(owner.page, 'QG'))
  check('QG is there for everyone at first', !!(await until(() => listed(member.page, 'QG'))) && !!(await until(() => listed(officer.page, 'QG'))))
  for (const [cid, isText] of [[qg, false], [qgText, true]]) {
    await accessTab('QG', isText)
    await owner.page.locator('#roommodal .ac-who-b', { hasText: 'Rôles choisis' }).click()
    await until(() => owner.page.evaluate((id) => window.__rooftop.net.channels.find((one) => one.id === id)?.access === 'roles', cid))
    const seeBox = owner.page.locator('#roommodal .ac-box[aria-label="Officier · Voir"]')
    await seeBox.waitFor()
    if ((await seeBox.getAttribute('aria-pressed')) !== 'true') await seeBox.click()
    check(`« Voir » ticked for Officier (${isText ? 'text' : 'voice'})`, !!(await until(async () => (await owner.page.locator('#roommodal .ac-box[aria-label="Officier · Voir"]').getAttribute('aria-pressed')) === 'true')))
    await owner.page.keyboard.press('Escape')
  }
  await until(() => knows(member.page, qg).then((k) => !k))
  await until(() => knows(member.page, qgText).then((k) => !k))
  const memberFrom = frames.get(member).length

  check('the Officier still sees QG', !!(await until(() => listed(officer.page, 'QG'))))
  check('Dan no longer sees QG, in the column nor in his list of rooms', !!(await until(async () => !(await listed(member.page, 'QG')) && !(await knows(member.page, qg)) && !(await knows(member.page, qgText)))))

  // Ayk and Bob talk in QG voice and write in standalone QG text.
  await r.talk(owner, 'QG')
  await r.talk(officer, 'QG')
  check('Bob comes into QG\'s voice', (await officer.page.evaluate(() => window.__rooftop.voice.channel)) === qg)
  await owner.page.evaluate((id) => window.__rooftop.net.say(id, 'rendez-vous au pont nord'), qgText)
  await officer.page.click('#contactbook .cb-room.text-only .cb-room-go:has-text("QG")')
  check('Bob reads QG\'s text', !!(await until(() => officer.page.evaluate(() => [...document.querySelectorAll('#lines .msgtext')].some((one) => one.textContent.includes('rendez-vous au pont nord'))))), await officer.page.evaluate(() => `${document.querySelector('#talklabel')?.textContent} | ${[...document.querySelectorAll('#lines .msgtext')].map((one) => one.textContent).join(' / ')}`))

  // Dan, kept out: asking its text or its voice gets him nothing, and nothing tells him who is in.
  await member.page.evaluate((id) => window.__rooftop.net.send({ t: 'history', channel: id }), qgText)
  await member.page.evaluate((id) => window.__rooftop.net.say(id, 'je force la porte'), qgText)
  await member.page.evaluate((id) => window.__rooftop.voice.join(id).catch(() => undefined), qg)
  await wait(2500)
  check('refused, Dan is in no call', (await member.page.evaluate(() => window.__rooftop.voice.channel)) === null)
  check('Dan is not let into QG\'s voice: refused, nobody sees him there', frames.get(member).slice(memberFrom).some((f) => f.includes('private_room')) && !(await owner.page.evaluate(([m, id]) => window.__rooftop.net.members.get(m)?.voice?.channel === id, [ids.Dan, qg])) && !frames.get(member).slice(memberFrom).some((f) => f.includes('"t":"media"')), frames.get(member).slice(memberFrom).map((f) => f.slice(0, 80)).join(' || '))
  check('no line of QG ever reaches Dan', !got(member, 'rendez-vous au pont nord'))
  check('what Dan writes there is refused', !(await owner.page.evaluate(() => [...document.querySelectorAll('#lines .msgtext')].some((one) => one.textContent.includes('je force la porte')))) && !got(officer, 'je force la porte'))
  check('Dan is not told who is in QG', !frames.get(member).slice(memberFrom).some((f) => f.includes(qg)) && !(await member.page.evaluate(([a, b]) => [a, b].some((m) => !!window.__rooftop.net.members.get(m)?.voice), [ids.Ayk, ids.Bob])), String(frames.get(member).slice(memberFrom).find((f) => f.includes(qg))?.slice(0, 300) ?? ''))
  check('Dan\'s screen shows nobody in QG', !(await member.page.evaluate(() => document.body.innerText.includes('QG'))))
  await owner.page.evaluate(() => window.__rooftop.voice.leave?.())
  await officer.page.evaluate(() => window.__rooftop.voice.leave?.())

  // Back to ordinary permissions, including for members without a custom role.
  for (const [cid, isText] of [[qg, false], [qgText, true]]) {
    await accessTab('QG', isText)
    check('only whole server and selected roles are available', await owner.page.locator('#roommodal .ac-who-b').count() === 2)
    await owner.page.locator('#roommodal .ac-who-b', { hasText: 'Tout le serveur' }).click()
    check('ordinary permissions restore access', !!(await until(() => knows(eve.page, cid))))
    await owner.page.keyboard.press('Escape')
  }
  check('no personal key list', !await eve.page.locator('#contactbook .cb-keyring').count())

  const loopback = /loopback|ERR_FAILED/
  const errors = [owner, officer, member, eve].flatMap((one) => one.errors.filter((e) => !loopback.test(e)).map((e) => `${one.name}: ${e}`))
  check('no page error', !errors.length, errors.join(' | '))
} catch (error) {
  check('ran to the end', false, error.stack)
} finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED` : '\nall ok')
process.exit(failures.length ? 1 : 0)
