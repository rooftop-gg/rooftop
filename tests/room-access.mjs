// Who comes into a room, in real browsers: a room on « Rôles choisis » lets the role in and keeps the others out, a
// room « Sur clé » keeps out who has no key and lets in who got its link. Who is kept out sees neither its lines nor
// who is in it, not even in what the server sends them. Throwaway server and accounts, Chromium without GPU.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startRooftop()
try {
  const owner = await r.person('Ayk')
  const officer = await r.person('Bob')
  const member = await r.person('Dan')
  const keyed = await r.person('Eve')
  // Everything the server sends each of them, to be searched for what they must never get.
  const frames = new Map()
  for (const one of [owner, officer, member, keyed]) {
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
  for (const one of [officer, member, keyed]) {
    await one.page.evaluate((b) => window.__rooftop.openSpace(b), base)
    await until(() => one.page.evaluate((b) => window.__rooftop.net.status === 'online' && window.__rooftop.net.base.replace(/\/$/, '') === b.replace(/\/$/, '') && !!window.__rooftop.net.me, base), 15_000)
  }
  const ids = {}
  for (const one of [owner, officer, member, keyed]) ids[one.name] = await one.page.evaluate(() => window.__rooftop.net.me)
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

  // ---- « Sur clé »: Cave voice and Cave text. Eve has no role: without the key she is kept out, with its link she comes in.
  await owner.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Cave', kind: 'voice', ephemeral: false }))
  await owner.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Cave', kind: 'text' }))
  await until(() => listed(owner.page, 'Cave'))
  const cave = await until(() => roomId(owner.page, 'Cave'))
  const caveText = await until(() => textId(owner.page, 'Cave'))
  for (const [cid, isText] of [[cave, false], [caveText, true]]) {
    await accessTab('Cave', isText)
    await owner.page.locator('#roommodal .ac-who-b', { hasText: 'Sur clé' }).click()
    check(`Cave (${isText ? 'text' : 'voice'}) is on a key`, !!(await until(() => owner.page.evaluate((id) => { const c = window.__rooftop.net.channels.find((one) => one.id === id); return c?.access === 'key' && !!c.inviteCode }, cid))))
    await owner.page.keyboard.press('Escape')
  }
  check('Eve does not see Cave', !!(await until(async () => !(await listed(keyed.page, 'Cave')) && !(await knows(keyed.page, cave)))))
  check('Bob, Officier, does not see it either', !!(await until(async () => !(await listed(officer.page, 'Cave')) && !(await knows(officer.page, cave)))))
  await owner.page.evaluate((id) => window.__rooftop.net.say(id, 'le trésor est sous la dalle'), caveText)
  await keyed.page.evaluate((id) => window.__rooftop.net.send({ t: 'history', channel: id }), caveText)
  await keyed.page.evaluate((id) => window.__rooftop.voice.join(id).catch(() => undefined), cave)
  await wait(2000)
  check('without the key, Eve gets neither its lines nor its voice', !got(keyed, 'le trésor est sous la dalle') && !(await owner.page.evaluate(([m, id]) => window.__rooftop.net.members.get(m)?.voice?.channel === id, [ids.Eve, cave])))
  check('refused, Eve is in no call either', (await keyed.page.evaluate(() => window.__rooftop.voice.channel)) === null)
  // A wrong key opens nothing.
  await keyed.page.evaluate((id) => window.__rooftop.net.send({ t: 'room_unlock', channel: id, key: 'pas-la-bonne' }), cave)
  await wait(1500)
  check('a wrong key opens nothing', !(await knows(keyed.page, cave)) && !got(keyed, 'le trésor est sous la dalle'))

  // A direct gift admits a verified friend without sending a reusable invitation link.
  await r.befriend(owner, member)
  await accessTab('Cave', true)
  const gift = owner.page.locator('#roommodal .rl-chip', { hasText: /@Dan/i })
  await gift.click({ timeout: 5000 })
  const ring = member.page.locator('#contactbook .cb-keyring')
  await ring.locator('summary').click({ timeout: 5000 })
  check('A gifted key appears in the personal keyring', await ring.getByText('# Cave').isVisible())
  check('The key only opens the gifted text channel', await knows(member.page, caveText) && !await knows(member.page, cave))
  await owner.page.locator('#roommodal .rl-chip', { hasText: /Dan ×/i }).click({ timeout: 5000 })
  check('Revocation removes the keyring entry and the private channel', !!(await until(async () =>
    !await ring.count() && !await knows(member.page, caveText))))
  await owner.page.keyboard.press('Escape')

  // Ayk copies Cave (text)'s link and Cave (voice)'s link separately and sends them to Eve; each key unlocks only its own channel.
  const copyCaveLink = async (isText) => {
    const sel = isText ? '#contactbook .cb-room.text-only .cb-room-go' : '#contactbook .cb-room:not(.text-only) .cb-room-go'
    await owner.page.locator(sel, { hasText: 'Cave' }).first().click({ button: 'right' })
    await owner.page.locator('.menu button', { hasText: /Réglages du salon|Room settings/ }).click()
    await owner.page.waitForSelector('#roommodal .rm-copy-link')
    await owner.page.evaluate(() => navigator.clipboard.writeText(''))
    await owner.page.click('#roommodal .rm-copy-link')
    const url = await until(async () => { const text = await owner.page.evaluate(() => navigator.clipboard.readText()); return /[#&]rk=/.test(text) ? text : '' })
    await owner.page.keyboard.press('Escape')
    return url
  }
  const textLink = await copyCaveLink(true)
  const voiceLink = await copyCaveLink(false)
  check('Cave\'s text link carries its key', !!textLink, textLink)
  check('Cave\'s voice link carries its own key', !!voiceLink && voiceLink !== textLink, voiceLink)
  await r.befriend(owner, keyed)
  await owner.page.evaluate(([to, text]) => window.__rooftop.home.say(to, text), [keyed.id, textLink])
  await keyed.page.click('.sr-btn.sr-dm')
  await keyed.page.click('#contactbook .cb-f-name:has-text("Ayk")')
  const inviteButton = (href) => keyed.page.locator(`#lines a.invitecard-go[data-href="${href}"]`).last()
  await inviteButton(textLink).click({ timeout: 10_000 })
  check('with Cave text link, Eve sees Cave text and reads its lines', !!(await until(() => knows(keyed.page, caveText), 15_000)) && !!(await until(() => keyed.page.evaluate(() => [...document.querySelectorAll('#lines .msgtext')].some((one) => one.textContent.includes('le trésor est sous la dalle'))), 15_000)))
  check('Cave text key alone does not unlock Cave voice', !(await knows(keyed.page, cave)))
  await owner.page.evaluate(([to, text]) => window.__rooftop.home.say(to, text), [keyed.id, voiceLink])
  await keyed.page.click('.sr-btn.sr-dm')
  await keyed.page.click('#contactbook .cb-f-name:has-text("Ayk")')
  check('the unlocked text room stays clickable when the DM is reopened', !!(await until(() => inviteButton(textLink).isVisible(), 10_000)))
  await inviteButton(voiceLink).click({ timeout: 10_000 })
  check('with Cave voice link, Eve sees Cave voice', !!(await until(() => knows(keyed.page, cave), 15_000)))
  check('opening the invite alone does not turn the mic on', (await keyed.page.evaluate(() => window.__rooftop.voice.channel)) === null)
  const keys = keyed.page.locator('#contactbook .cb-keyring')
  if (!await keys.evaluate((element) => element.open)) await keys.locator('summary').click()
  await keys.locator('button', { hasText: /Rejoindre.*Cave/ }).click({ timeout: 5000 })
  check('the keyring joins the private call, confirmed by its owner', !!(await until(() => owner.page.evaluate(([m, id]) =>
    window.__rooftop.net.members.get(m)?.voice?.channel === id, [ids.Eve, cave]))))
  check('Bob still does not see Cave', !(await knows(officer.page, cave)) && !(await knows(officer.page, caveText)) && !got(officer, 'le trésor est sous la dalle'))

  const loopback = /loopback|ERR_FAILED/
  const errors = [owner, officer, member, keyed].flatMap((one) => one.errors.filter((e) => !loopback.test(e)).map((e) => `${one.name}: ${e}`))
  check('no page error', !errors.length, errors.join(' | '))
} catch (error) {
  check('ran to the end', false, error.stack)
} finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED` : '\nall ok')
process.exit(failures.length ? 1 : 0)
