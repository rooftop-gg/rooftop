// End-to-end Playwright test of the hub's moderation (« le propriétaire et les modos gardent le contrôle », 20 Dec. 2026):
// - OwnerAyk (first on the hub) runs it and names ModCharly a mod of the hub.
// - MemberDan sees no « + » to make a room, and the hub refuses him one.
// - In the room OwnerAyk gives MemberDan, Dan never kicks ModCharly, while Charly kicks Dan.
// - ModCharly bans MemberEve from the hub.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
  if (!ok) failures.push(`${name}: ${detail}`)
}

const r = await startRooftop()
try {
  const owner = await r.person('OwnerAyk')
  const mod = await r.person('ModCharly')
  const member = await r.person('MemberDan')
  const eve = await r.person('MemberEve')
  const all = [owner, mod, member, eve]

  // 1. Everyone on the hub, in its list of rooms.
  for (const who of all) {
    await who.page.click('#spacerail [data-space-slug="hub"]')
    await until(() => who.page.evaluate(() => { const net = window.__rooftop.net; return net.status === 'online' && !!net.info?.open && !!net.me }), 15_000)
  }
  const ids = Object.fromEntries(await Promise.all(all.map(async (who) => [who.name, await who.page.evaluate(() => window.__rooftop.net.me)])))
  check('All 4 on the hub', Object.values(ids).every(Boolean), JSON.stringify(ids))
  const ownerRuns = await owner.page.evaluate(() => !!window.__rooftop.net.members.get(window.__rooftop.net.me)?.admin)
  check('OwnerAyk runs the hub', ownerRuns)

  // 2. OwnerAyk names ModCharly a mod of the hub.
  await owner.page.evaluate((id) => window.__rooftop.net.send({ t: 'moderate', op: 'mod', member: id }), ids.ModCharly)
  const named = await until(() => mod.page.evaluate((id) => !!window.__rooftop.net.members.get(id)?.mod, ids.ModCharly), 8000)
  check('ModCharly is a mod of the hub', !!named)

  // 3. The « + » that makes a room: the owner sees it, the member does not.
  const plus = '#contactbook .cb-cat-plus:not(.cb-cat-more)'
  const ownerPlus = await until(() => owner.page.isVisible(plus), 5000)
  check('OwnerAyk sees the « + » to make a room', !!ownerPlus)
  await wait(500)
  check('MemberDan sees no « + » to make a room', (await member.page.locator(plus).count()) === 0)

  // 4. The hub refuses MemberDan a room even asked directly.
  await member.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Squat', kind: 'voice', ephemeral: false }))
  await wait(1500)
  const squat = await owner.page.evaluate(() => window.__rooftop.net.channels.some((c) => c.name === 'Squat'))
  check('The hub refuses MemberDan a room', !squat)

  // 5. OwnerAyk makes « DanRoom » and gives it to MemberDan.
  await owner.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'DanRoom', kind: 'voice', ephemeral: false }))
  const roomId = await until(() => owner.page.evaluate(() => window.__rooftop.net.channels.find((c) => c.kind === 'voice' && c.name === 'DanRoom')?.id), 8000)
  await owner.page.evaluate(({ room, dan }) => window.__rooftop.net.send({ t: 'room', op: 'transfer', channel: room, member: dan }), { room: roomId, dan: ids.MemberDan })
  const given = await until(() => member.page.evaluate(({ room, dan }) => window.__rooftop.net.channels.find((c) => c.id === room)?.owner === dan, { room: roomId, dan: ids.MemberDan }), 8000)
  check('MemberDan owns DanRoom', !!given)

  // 6. Dan and Charly in DanRoom's call: Dan never kicks Charly, Charly kicks Dan.
  await r.talk(member, 'DanRoom')
  await r.talk(mod, 'DanRoom')
  await member.page.evaluate(({ room, charly }) => window.__rooftop.net.send({ t: 'room', op: 'kick', channel: room, member: charly }), { room: roomId, charly: ids.ModCharly })
  await wait(1500)
  check('MemberDan cannot kick ModCharly from his own room', await mod.page.evaluate((room) => window.__rooftop.voice.channel === room, roomId))
  await mod.page.evaluate(({ room, dan }) => window.__rooftop.net.send({ t: 'room', op: 'kick', channel: room, member: dan }), { room: roomId, dan: ids.MemberDan })
  const kicked = await until(() => member.page.evaluate((room) => window.__rooftop.voice.channel !== room, roomId), 8000)
  check('ModCharly kicks MemberDan from the room Dan owns', !!kicked)

  // 7. ModCharly bans MemberEve from the hub.
  await mod.page.evaluate((id) => window.__rooftop.net.send({ t: 'moderate', op: 'ban', member: id }), ids.MemberEve)
  const banned = await until(() => owner.page.evaluate((id) => !!window.__rooftop.net.members.get(id)?.banned, ids.MemberEve), 8000)
  check('ModCharly bans MemberEve from the hub', !!banned)

  const errors = [owner, mod].flatMap((p) => p.errors.map((e) => `${p.name}: ${e}`))
  check('Zero uncaught JS/console errors for the owner and the mod', errors.length === 0, errors.join(' ; '))
} finally {
  await r.close()
}

if (failures.length) {
  console.error(`\nFAILED (${failures.length}):\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('\nALL HUB MODERATION E2E CHECKS PASSED.')
