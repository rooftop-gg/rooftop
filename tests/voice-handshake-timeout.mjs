// A call whose encryption never gets ready ends by itself after its deadline: out of the room for the others too,
// not left there as someone who neither hears nor speaks.
import { startRooftop, until } from './harness.mjs'

const rooftop = await startRooftop()
let failed = false
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
  if (!ok) failed = true
}
try {
  const ana = await rooftop.person('Ana')
  await rooftop.talk(ana)
  const channel = await ana.page.evaluate(() => window.__rooftop.voice.channel)
  // Bob hears nothing of the key exchange: the server's `mls` messages are lost on the way.
  const bob = await rooftop.person('Bob', undefined, { context: (c) => c.routeWebSocket(/\/ws(\?.*)?$/, (ws) => {
    const server = ws.connectToServer()
    server.onMessage((message) => { if (!(typeof message === 'string' && message.includes('"t":"mls"'))) ws.send(message) })
  }) })
  const reports = []
  bob.page.on('request', (r) => { if (r.url().endsWith('/api/report')) reports.push(r.postData() ?? '') })
  const bobId = await bob.page.evaluate(() => window.__rooftop.net.me)
  const seenIn = () => ana.page.evaluate((id) => window.__rooftop.net.members.get(id)?.voice?.channel ?? null, bobId)
  const start = Date.now()
  await bob.page.evaluate((id) => { void window.__rooftop.voice.join(id) }, channel)
  check('in the room, seen there by Ana', !!(await until(async () => (await seenIn()) === channel, 10_000)))
  const over = await until(() => bob.page.evaluate(() => window.__rooftop.voice.channel === null), 45_000)
  check('the call ends by itself', !!over, `${Math.round((Date.now() - start) / 1000)} s`)
  check('the report says why', reports.some((r) => r.includes('mls_handshake_timeout: last=')), reports.join(' | ').slice(0, 250))
  check('Ana no longer sees Bob in the room', !!(await until(async () => (await seenIn()) === null, 5_000)))
} catch (error) {
  check('the test ran to its end', false, String(error?.stack ?? error))
} finally {
  await rooftop.close()
}
process.exit(failed ? 1 : 0)
