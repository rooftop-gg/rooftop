// People who call for as long as asked, on a real server, in real browsers, while everything goes wrong around them: the
// server is updated or crashes, the media server dies, someone loses their network, mutes, leaves, reloads their page.
// After each trouble, all those in the call must hear each other again by themselves.
//
//   node tests/call-soak.mjs [minutes] [seed] [words]     3 minutes by default; the same seed plays the same troubles again;
//                                                         with words, only the troubles they fit ("crashes|media")
import { mkdirSync, writeFileSync } from 'node:fs'
import { startRooftop, until, wait } from './harness.mjs'
import { allHear, caller, checks, elsewhere, engine, enter, incoming, listen, longestSilence, orders, placeId, wayIn } from './calls.mjs'

const [minutes = 3, seed = Date.now() % 100_000] = process.argv.slice(2, 4).map(Number)
const only = new RegExp(process.argv[4] ?? '')
const { check, finish, failures } = checks()
console.log(`${minutes} min, seed ${seed}`)
let state = seed >>> 0
const roll = () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const pick = (list) => list[Math.floor(roll() * list.length)]
const between = (a, b) => Math.round(a + roll() * (b - a))

const r = await startRooftop({ apart: true, ...elsewhere() })
const browsers = []
try {
  const people = []
  // Cleo is on Firefox, Dan on Safari's engine when a Mac lends it (ROOFTOP_WEBKIT, tests/calls.mjs), else on Chromium too.
  for (const [name, kind] of [['Ana'], ['Bob'], ['Cleo', 'firefox'], ['Dan', process.env.ROOFTOP_WEBKIT && 'webkit']]) {
    const browser = kind ? await engine(kind) : undefined
    if (browser) browsers.push(browser)
    people.push(await caller(r, name, { browser }))
  }
  for (const one of people) await enter(r, one)
  check('everyone hears everyone', (await allHear(people)).length === 0)
  const room = await people[0].page.evaluate(() => window.__rooftop.voice.channel)
  const inCall = new Set(people)
  const back = async (one) => { await enter(r, one); inCall.add(one) }

  /** Each trouble: what it is, and how long those in the call may take to hear each other again. */
  const troubles = {
    'the server is updated': [15_000, () => r.restartServer({ down: between(300, 3000) })],
    'the server crashes': [20_000, () => r.restartServer({ down: between(500, 9000), signal: 'SIGKILL' })],
    'the media server dies': [30_000, () => r.restartMedia({ down: between(300, 5000) })],
    'everything restarts': [45_000, () => Promise.all([r.restartMedia({ down: between(300, 5000) }), r.restartServer({ down: between(500, 6000), signal: 'SIGKILL' })])],
    'someone loses their network': [30_000, async () => { const one = pick([...inCall]); await one.context.setOffline(true); await wait(between(500, 12_000)); await one.context.setOffline(false) }],
    'someone mutes, then speaks again': [10_000, async () => { const one = pick([...inCall]); await one.page.evaluate(() => window.__rooftop.voice.mute(true)); await wait(between(300, 4000)); await one.page.evaluate(() => window.__rooftop.voice.mute(false)) }],
    'someone leaves and comes back': [20_000, async () => { const one = pick([...inCall]); inCall.delete(one); await one.page.evaluate(() => window.__rooftop.voice.leave()); await wait(between(0, 3000)); await back(one) }],
    'someone reloads their page': [30_000, async () => {
      const one = pick([...inCall])
      inCall.delete(one)
      await one.page.goto(`${r.accounts.url}/app/?e2e=1`)
      await until(() => one.page.evaluate(() => window.__rooftop?.net.status === 'online'))
      await one.page.click('#spacerail [data-space-slug="hub"]', { timeout: 5000 }).catch(() => undefined)
      if (await one.page.evaluate(() => window.__rooftop.voice.channel)) { one.placeId = await placeId(one); await listen(one); inCall.add(one) } else await back(one)
    }],
  }
  /** What each page heard and asked around a trouble that went wrong or took long, in a file. */
  const keep = async (said) => {
    const shots = new URL('../dist/shots/', import.meta.url).pathname
    mkdirSync(shots, { recursive: true })
    const told = `${shots}call-soak-${seed}-${played}.txt`
    writeFileSync(told, [...said, ...[...inCall].map((one) => `${one.name} is ${one.placeId}`), ...await orders([...inCall], began - 5000)].join('\n'))
    console.log(`     what each one lived: ${told}`)
  }
  let began = 0
  const end = Date.now() + minutes * 60_000
  let played = 0
  let worst = { ms: 0, what: '' }
  while (Date.now() < end && failures.length < 3) {
    // Often one trouble, sometimes a second one in the middle of the first.
    const names = [pick(Object.keys(troubles).filter((name) => only.test(name)))]
    if (roll() < 0.3) { const second = pick(Object.keys(troubles)); if (/^someone/.test(second) && !/^someone/.test(names[0])) names.push(second) }
    const what = names.join(' and ')
    began = Date.now()
    await Promise.all(names.map((name) => troubles[name][1]()))
    const from = Date.now()
    await wait(800) // The last words heard before are not a sign of life.
    const missing = await allHear([...inCall], names.reduce((ms, name) => ms + troubles[name][0], 0))
    const took = Date.now() - from - 2000
    if (took > worst.ms) worst = { ms: took, what }
    played += 1
    if (missing.length) {
      const got = await incoming([...inCall])
      const said = await Promise.all([...inCall].map((one) => one.page.evaluate((name) => { const { voiceNet, voice } = window.__rooftop; return `${name}: ${voiceNet.status} ${voice.channel ? 'in' : 'OUT'} ${voice.mediaState} ${voice.e2ee.status} ${voice.e2ee.verifiedMembers.length}` }, one.name).catch(() => `${one.name}: page gone`)))
      check(`${played}. ${what}`, false, `${missing.join(', ')}; ${said.join('; ')}`)
      await keep([`${what}: ${missing.join(', ')}`, ...got, ...await wayIn([...inCall])])
    } else {
      console.log(`ok   ${played}. ${what}  (${(took / 1000).toFixed(1)} s)`)
      if (took > 15_000) await keep([`${what}: ${(took / 1000).toFixed(1)} s`])
    }
    await wait(between(500, 4000))
  }
  check(`${played} troubles, everyone hears everyone after each`, !failures.length, `the longest ${(worst.ms / 1000).toFixed(1)} s, ${worst.what}`)
  check('nobody was moved to another room', (await Promise.all([...inCall].map((one) => one.page.evaluate(() => window.__rooftop.voice.channel)))).every((one) => one === room))
  // Left alone, a call is never silent.
  for (const one of inCall) for (const other of inCall) if (one !== other) await longestSilence(one, other.placeId)
  await wait(10_000)
  let gap = 0
  for (const one of inCall) for (const other of inCall) if (one !== other) gap = Math.max(gap, await longestSilence(one, other.placeId))
  check('left alone, the voices go on', gap < 1000, `longest silence ${gap} ms`)
} catch (error) { check('ran to the end', false, String(error?.stack ?? error)) } finally { for (const one of browsers) await one.close().catch(() => undefined); await r.close() }
finish()
