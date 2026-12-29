// Someone's card: hearing them only when in a call together, and blocking them from the card, friend or not, kept by the
// server: no words, no voice, the same on every device, until they are unblocked.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail !== '' ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const r = await startRooftop()
try {
  const [mia, theo] = await Promise.all(['Mia', 'Theo'].map((name) => r.person(name, { width: 1200, height: 750 })))
  const { page } = mia
  page.setDefaultTimeout(10_000)
  const shot = async (name) => { if (process.env.SHOTS) { await wait(400); await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) } }
  const card = page.locator('.pcard')
  const button = (words) => card.locator('button', { hasText: words })
  const heard = () => page.evaluate(() => {
    const { voice, voiceNet, net } = window.__rooftop
    const them = [...(voiceNet ?? net).members.values()].find((m) => m.accountHandle === 'Theo')
    return !!voice.heardVoice(them.id)
  })
  const open = async () => {
    await page.keyboard.press('Escape')
    await page.locator('#contactbook .cb-room-person', { hasText: 'Theo' }).first().click()
    await card.waitFor()
  }

  // Strangers in the same room: the volume is there, and only then.
  await r.talk(mia)
  await until(() => page.locator('#contactbook .cb-room-person').first().isVisible())
  await r.talk(theo)
  await until(() => page.locator('#contactbook .cb-room-person', { hasText: 'Theo' }).first().isVisible())
  check('their voice is heard', !!(await until(heard, 15_000)))
  await open()
  check('in voice together, the card says so and holds the volume', /En vocal avec toi|In voice with you/.test(await card.locator('.pcard-state').textContent()) && await card.locator('.pcard-sound').isVisible())
  const volume = () => page.evaluate(() => { const { voice, net } = window.__rooftop; return voice.listenTo([...net.members.values()].find((m) => m.accountHandle === 'Theo').id) })
  await card.locator('.pcard-range').fill('140')
  check('the volume is taken', (await volume()).volume === 1.4 && /140/.test(await card.locator('.pcard-sound-val').textContent()))
  await shot('2')
  await card.locator('.pcard-sound-val').click()
  check('and comes back to 100 %', (await volume()).volume === 1)
  await card.locator('.pcard-range').fill('140')

  // Blocked from the card, without being a friend.
  await button(/^(Bloquer|Block)$/).click()
  check('blocking is asked in the card, and says what it changes', await card.locator('.pcard-ask').isVisible() && (await page.locator('[role=dialog]:visible').count()) === 1)
  check('nobody is blocked yet', await heard())
  await page.keyboard.press('Escape')
  check('Escape only takes the question back', await card.isVisible() && !(await card.locator('.pcard-ask').isVisible()))
  await button(/^(Bloquer|Block)$/).click()
  await card.locator('.pcard-ask .b-danger').click()
  check('the card says they are blocked', !!(await until(() => card.locator('.pcard-state.blocked').isVisible(), 5000)))
  check('the server keeps it', !!(await until(() => page.evaluate((id) => window.__rooftop.home.blocked.has(id), theo.id), 5000)))
  check('their voice is not played any more', !!(await until(async () => !(await heard()), 5000)))
  check('the volume and the mute chosen for them are left alone', (await volume()).volume === 1.4 && !(await volume()).muted)
  check('a blocked person has no volume and is not written to', !(await card.locator('.pcard-sound').isVisible()) && (await card.locator('.pcard-act').count()) === 1)

  // Another device of the same account knows, and unblocks: heard again here.
  await page.goto(`${r.accounts.url}/app/?e2e=1`)
  await until(() => page.evaluate(() => window.__rooftop?.net.status === 'online'), 10_000)
  await page.locator('#spacerail [data-space-slug="hub"]').click()
  check('after a reload they are still blocked', !!(await until(() => page.evaluate((id) => window.__rooftop?.home?.blocked.has(id), theo.id), 15_000)))
  await r.talk(mia)
  await until(() => page.evaluate(() => [...window.__rooftop.voice.livePeers].length > 0), 15_000)
  await wait(1500)
  check('and still not heard', !(await heard()))
  await open()
  await button(/^(Débloquer|Unblock)$/).click()
  check('unblocked, they are heard again', !!(await until(heard, 8000)))
  check('and the card offers to be friends', !!(await until(() => button(/Ajouter en ami|Add as a friend/).isVisible(), 3000)))
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.__rooftop.voice.leave())
  await until(() => page.evaluate(() => !window.__rooftop.voice.channel))
  await open()
  check('out of the call, no volume', !(await card.locator('.pcard-sound').isVisible()))

  // A friend: write, call; blocked, the friendship ends.
  await page.keyboard.press('Escape')
  await r.befriend(mia, theo)
  await open()
  check('a friend is written to and called', await button(/^(Écrire|Write)$/).isVisible() && await button(/^(Appeler|Call)$/).isVisible())
  await shot('1')
  await button(/Retirer des amis|Remove friend/).click()
  check('leaving a friend is asked in the card', await card.locator('.pcard-ask').isVisible())
  await card.locator('.pcard-ask .b-soft').click()
  await button(/Signaler|Report/).click()
  check('the reasons to report open over the card', await page.locator('#menu [data-why]').first().isVisible() && await card.isVisible())
  await page.keyboard.press('Escape')
  await button(/^(Bloquer|Block)$/).click()
  check('a friend is told the friendship ends', /amis|friends/.test(await card.locator('.pcard-ask p').textContent()))
  await shot('3')
  await card.locator('.pcard-ask .b-danger').click()
  await until(() => card.locator('.pcard-state.blocked').isVisible(), 5000)
  await shot('4')
  check('the friendship is over on both sides', !!(await until(async () => !(await page.evaluate((id) => window.__rooftop.home.friends.has(id), theo.id)) && !(await theo.page.evaluate((id) => window.__rooftop.home.friends.has(id), mia.id)), 5000)))
  check('no error on the pages', !mia.errors.length && !theo.errors.length, [...mia.errors, ...theo.errors].join(' | '))
} finally { await r.close() }
if (failures.length) { console.error(`\n${failures.length} failed`); process.exit(1) }
console.log('\nall good')
