// Khaled's report (2321): in a call on one server, a text room of another server opened, and the call was cut. Reading
// a room is not talking in it (Lire != Parler): by the rail, a link in the chat, the other way round, a private call, a
// phone, the call goes on where it is. Throwaway server and accounts, Chromium without GPU.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startRooftop()
try {
  const owner = await r.person('Khaled')
  owner.page.setDefaultTimeout(9000)
  await owner.context.route(/rooftop\.gg/, (route) => route.abort())
  // Server B, Guilde, with a text room « annonces ».
  await owner.page.click('#spacerail .sr-add')
  await owner.page.fill('#addspacemodal #asm-name', 'Guilde')
  await owner.page.locator('#addspacemodal .asm-opt', { hasText: /Public/ }).click()
  await owner.page.click('#addspacemodal .asm-submit')
  await until(() => owner.page.evaluate(() => window.__rooftop.net.status === 'online' && window.__rooftop.net.info?.name === 'Guilde'), 15_000)
  const guilde = await owner.page.evaluate(() => window.__rooftop.net.base)
  await owner.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'annonces', kind: 'text' }))
  const textId = await until(() => owner.page.evaluate(() => window.__rooftop.net.channels.find((c) => c.kind === 'text' && c.name === 'annonces')?.id))
  check('Guilde has its text room « annonces »', !!textId)
  const guildeSlug = new URL(guilde).hostname.split('.')[0]

  /** Every way out of a call, written down with where it came from. */
  const watchLeaves = (one) => one.page.evaluate(() => {
    const v = window.__rooftop.voice
    window.__leaves = []
    if (!v.__leaveWrapped) {
      const leave = v.leave.bind(v)
      v.leave = (...args) => { window.__leaves.push(new Error('voice.leave').stack); return leave(...args) }
      v.__leaveWrapped = true
    }
  })
  /** Back on Rooftop's server, in its first voice room. */
  const inCallOnHub = async (one) => {
    if (await one.page.isVisible('#mobtab-servers').catch(() => false)) await one.page.click('#mobtab-servers')
    await one.page.click('#spacerail [data-space-slug="hub"]')
    await until(() => one.page.evaluate(() => window.__rooftop.net.status === 'online' && window.__rooftop.net.info?.name !== 'Guilde'), 15_000)
    const already = await one.page.evaluate(() => { const r = window.__rooftop; return !!r.voice.channel && r.voiceNet.current === r.net.current })
    if (!already) await r.talk(one)
    await until(() => one.page.evaluate(() => { const r = window.__rooftop; return !!r.voice.channel && r.voiceNet.current === r.net.current }), 10_000)
    await watchLeaves(one)
    return one.page.evaluate(() => window.__rooftop.voice.channel)
  }
  /** On Guilde now, reading « annonces », and the call still where it was. */
  const callKept = async (one, how, call) => {
    const there = await until(() => one.page.evaluate((id) => {
      const r = window.__rooftop
      return r.net.info?.name === 'Guilde' && r.net.status === 'online' && r.net.channels.some((c) => c.id === id)
    }, textId), 15_000)
    await wait(1500)
    const state = await one.page.evaluate(() => ({ call: window.__rooftop.voice.channel, away: window.__rooftop.voiceNet.current !== window.__rooftop.net.current, leaves: window.__leaves }))
    check(`${how}: on Guilde`, !!there)
    check(`${how}: the call goes on`, state.call === call && state.away && state.leaves.length === 0, state.leaves[0]?.split('\n').slice(1, 6).join(' | ') ?? `call ${state.call}`)
  }

  // ---- 1. The servers' rail, then the room in the column.
  let call = await inCallOnHub(owner)
  await owner.page.click(`#spacerail [data-space-slug="${guildeSlug}"]`)
  await owner.page.locator('#contactbook .cb-room.text-only .cb-room-go', { hasText: 'annonces' }).click()
  await callKept(owner, 'rail then room', call)

  // ---- 2. A link to the room, said in a chat of Rooftop's server.
  call = await inCallOnHub(owner)
  const link = `${r.front}/i/${guildeSlug}#r=${encodeURIComponent(textId)}`
  await r.openChat(owner)
  await owner.page.fill('#sayinput', link)
  await owner.page.keyboard.press('Enter')
  await owner.page.locator(`#lines .invitecard-go[data-href*="${textId}"]`).last().click()
  await callKept(owner, 'link in the chat', call)

  // ---- 3. The other way round: in a call on Guilde (its voice room clicked), a text room of Rooftop's server.
  await owner.page.evaluate(() => window.__rooftop.voice.leave())
  await owner.page.click(`#spacerail [data-space-slug="${guildeSlug}"]`)
  await until(() => owner.page.evaluate(() => window.__rooftop.net.info?.name === 'Guilde' && window.__rooftop.net.status === 'online'))
  await owner.page.locator('#contactbook .cb-room:not(.text-only) .cb-room-go').first().click()
  await until(() => owner.page.evaluate(() => { const r = window.__rooftop; return !!r.voice.channel && r.voiceNet.current === r.net.current && r.net.info?.name === 'Guilde' }), 10_000)
  await watchLeaves(owner)
  call = await owner.page.evaluate(() => window.__rooftop.voice.channel)
  await owner.page.click('#spacerail [data-space-slug="hub"]')
  await until(() => owner.page.evaluate(() => window.__rooftop.net.info?.name !== 'Guilde' && window.__rooftop.net.status === 'online'))
  await owner.page.locator('#contactbook .cb-room.text-only .cb-room-go').first().click()
  await wait(1500)
  {
    const state = await owner.page.evaluate(() => ({ call: window.__rooftop.voice.channel, away: window.__rooftop.voiceNet.current !== window.__rooftop.net.current, leaves: window.__leaves }))
    check('call on Guilde, a room of Rooftop: the call goes on', state.call === call && state.away && state.leaves.length === 0, state.leaves[0]?.split('\n').slice(1, 6).join(' | ') ?? `call ${state.call}`)
  }
  await owner.page.evaluate(() => window.__rooftop.voice.leave())

  // ---- 4. A private call with a friend, then a text room of Guilde.
  const lina = await r.person('Lina')
  await r.befriend(owner, lina)
  await owner.page.click('#spacerail .sr-dm')
  await owner.page.click(`#contactbook [data-friend="${lina.id}"]`)
  await owner.page.click('#call')
  await until(() => owner.page.evaluate(() => !!window.__rooftop.voice.call), 8000)
  await watchLeaves(owner)
  const dm = await owner.page.evaluate(() => window.__rooftop.voice.call)
  await owner.page.click(`#spacerail [data-space-slug="${guildeSlug}"]`)
  await owner.page.locator('#contactbook .cb-room.text-only .cb-room-go', { hasText: 'annonces' }).click()
  await wait(1500)
  {
    const state = await owner.page.evaluate(() => ({ call: window.__rooftop.voice.call, leaves: window.__leaves }))
    check('private call, then a room of Guilde: the call goes on', state.call === dm && state.leaves.length === 0, state.leaves[0]?.split('\n').slice(1, 6).join(' | ') ?? `call ${state.call}`)
  }
  await owner.page.evaluate(() => window.__rooftop.voice.leave())

  // ---- 5. On a phone, 390 px: Servers, Guilde, the room.
  const phone = owner
  await phone.page.setViewportSize({ width: 390, height: 844 })
  await phone.page.goto(`${r.accounts.url}/app/?e2e=1`)
  await until(() => phone.page.evaluate(() => window.__rooftop?.net.status === 'online' && !!window.__rooftop.home.me), 15_000)
  call = await inCallOnHub(phone)
  if (await phone.page.isVisible('#roomback')) await phone.page.click('#roomback')
  if (await phone.page.isVisible('#mobtab-servers')) await phone.page.click('#mobtab-servers')
  await phone.page.click(`#spacerail [data-space-slug="${guildeSlug}"]`)
  await phone.page.locator('.rooms .room.text-only', { hasText: 'annonces' }).click()
  await callKept(phone, 'phone: Servers then room', call)

  check('no error in the pages', owner.errors.length === 0 && lina.errors.length === 0, [...owner.errors, ...lina.errors].slice(0, 3).join(' | '))
} finally { await r.close() }
if (failures.length) { console.log(`\n${failures.length} failed`); process.exit(1) }
console.log('\nThe call goes on, whichever way a text room of another server is opened')
