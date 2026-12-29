// The call encryption is a file of the build: gone from the server once the next release is out. A page that already
// has it still joins; a page without it is told at once to reload, out of the call for everyone, never left waiting.
import { startRooftop, until } from './harness.mjs'

const WASM = /rooftop_crypto_bg[^/]*\.wasm/
const rooftop = await startRooftop()
let failed = false
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
  if (!ok) failed = true
}
const live = (one) => until(() => one.page.evaluate(() => window.__rooftop.voice.e2ee.status === 'active' && window.__rooftop.voice.mediaState === 'connected'), 15_000)
const join = (one, channel) => one.page.evaluate((id) => { void window.__rooftop.voice.join(id) }, channel)

try {
  // Ana's page took the file ahead of any call; then a release removes it from the server.
  let taken = false
  const ana = await rooftop.person('Ana', undefined, { context: (c) => c.on('response', (r) => { if (WASM.test(r.url()) && r.ok()) taken = true }) })
  check('the page takes the call encryption ahead of any call', !!(await until(async () => taken, 10_000)))
  await ana.context.route(WASM, (route) => route.fulfill({ status: 404, body: '' }))
  await rooftop.talk(ana)
  check('a page that has it joins after the release', !!(await live(ana)))
  const channel = await ana.page.evaluate(() => window.__rooftop.voice.channel)

  // Bob's page never got it.
  let asked = 0
  const bob = await rooftop.person('Bob', undefined, { context: (c) => c.route(WASM, (route) => { asked += 1; return route.fulfill({ status: 404, body: '' }) }) })
  await until(async () => asked > 0, 10_000)
  const reports = []
  bob.page.on('request', (r) => { if (r.url().endsWith('/api/report')) reports.push(r.postData() ?? '') })
  const start = Date.now()
  await join(bob, channel)
  const notice = bob.page.locator('.notice-toast', { hasText: 'Recharge la page' })
  const seen = await notice.waitFor({ state: 'visible', timeout: 8_000 }).then(() => true, () => false)
  check('a page without it is told at once to reload', seen, `${Date.now() - start} ms`)
  check('the notice offers the reload', await notice.getByRole('button', { name: 'Recharger' }).count() === 1)
  check('its call is over', await bob.page.evaluate(() => window.__rooftop.voice.channel === null))
  const bobId = await bob.page.evaluate(() => window.__rooftop.net.me)
  const freed = await until(() => ana.page.evaluate((id) => !window.__rooftop.net.members.get(id)?.voice, bobId), 5_000)
  check('nobody sees it left in the room', !!freed)
  check('the report says why', reports.some((r) => r.includes('voice_crypto_unavailable: missing')), reports.join(' | ').slice(0, 200))

  // The network fails once: the call goes through, encrypted.
  await bob.context.unroute(WASM)
  let failures = 0
  await bob.context.route(WASM, (route) => { failures += 1; return failures === 1 ? route.abort() : route.continue() })
  await join(bob, channel)
  check('a passing network failure does not end the call', !!(await live(bob)) && failures === 2, `asked=${failures}`)
} catch (error) {
  check('the test ran to its end', false, String(error?.stack ?? error))
} finally {
  await rooftop.close()
}
process.exit(failed ? 1 : 0)
