// The desktop's recordings and clips, in a real call: a recorded call and a video clip both land in the library, to play,
// send, download or delete, with nothing between; the ambiances are chosen in Appearance.
// Needs dist/rooftop-server, dist/web and a built rooftop-native, as tests/desktop-e2e.mjs.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startDesktop } from './desktop.mjs'
import { until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shots = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'desktop-clips')
mkdirSync(shots, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startDesktop()
const { desk } = r
const shot = async (name) => { await wait(500); desk.shot?.(join(shots, `${name}.png`)) }
const rows = async () => (await desk.nodes()).filter((n) => n.element.startsWith('cl-play-'))
try {
  await desk.signIn('Mia')
  await desk.click({ id: 'flc-skip' }, 5000).catch(() => undefined)
  const theo = await r.person('Theo')
  await desk.click({ id: 'rail-space-hub' })
  await until(() => theo.page.evaluate(() => window.__rooftop.net.status === 'online'))
  await theo.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Raid du jeudi', kind: 'voice', ephemeral: false }))
  const raid = await desk.until((s) => s.channels.find((c) => c.name === 'Raid du jeudi' && c.kind === 'voice'))
  await desk.click({ id: `room-row-${raid?.id}` })
  check('in a call', !!(await desk.until((s) => s.voice === raid?.id)))

  const tools = (n) => n.label.startsWith('Outils audio')
  await desk.click(tools)
  await desk.click({ id: 'dt-rec-start' })
  await wait(4000)
  await desk.click(tools)
  check('the recording pauses and stops from the tools, with no bookmark to add', !!(await desk.find({ id: 'dt-rec-stop' }, 8000)) && !!(await desk.find({ id: 'dt-rec-pause' })) && !(await desk.nodes()).some((n) => n.element === 'dt-rec-mark'))
  await desk.click({ id: 'dt-rec-stop' })
  check('the recorded call opens in the library', !!(await until(async () => (await rows()).length === 1, 15_000)), (await desk.nodes()).map((n) => n.label).filter(Boolean).join(' · ').slice(-600))
  await desk.click({ id: 'clips-close' })

  // A made-up film, as a screen share would leave it: cut, kept, and in the same library.
  check('« Faire un clip » opens', (await desk.ask({ op: 'clip', seconds: 30 })).ok === true && !!(await desk.find({ id: 'clip-save' }, 10_000)))
  await wait(1500)
  await shot('make-a-clip')
  await desk.click({ id: 'clip-save' })
  await wait(1500)
  await desk.key('Escape')
  await desk.ask({ op: 'clips' })
  check('the clip is in the library, beside the recorded call', !!(await until(async () => (await rows()).length === 2, 10_000)))
  await shot('library')
  await desk.click((n) => n.element.startsWith('cl-del-'))
  check('deleting asks first', !!(await desk.find('Confirmer ?', 4000)) && (await rows()).length === 2)
  await desk.click('Confirmer ?')
  check('then the row leaves', !!(await until(async () => (await rows()).length === 1, 5000)))
  await desk.click({ id: 'clips-close' })

  await desk.click({ id: 'udock-settings' })
  await desk.click((n) => n.role === 'tab' && n.label.startsWith('Apparence') || n.role === 'Tab' && n.label.startsWith('Apparence'))
  await wait(800)
  await desk.ask({ op: 'wheel', x: 720, y: 500, by: -230 })
  await shot('appearance')
} finally {
  await r.close()
}
console.log(failures.length ? `\n${failures.length} FAIL: ${failures.join(' · ')}` : '\nall ok')
process.exit(failures.length ? 1 : 0)
