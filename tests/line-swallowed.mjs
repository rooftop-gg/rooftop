// The line is cut, and the network swallows the next request for three seconds: taken, never answered, never refused
// (Wi-Fi left for 4G, a tunnel, a proxy). The page comes back by itself, and what was written meanwhile arrives once
// (`opensInTime`, clients/web/runtime/comeback.ts). Chromium without GPU, nothing real reached.
// Build first: node tools/build-web.mjs web && bun tools/build-server.ts
import { connect, createServer } from 'node:net'
import { freePort, startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

/** What stands between the page and the server: it can take a line and say nothing. */
const [inner, outer] = [await freePort(), await freePort()]
let mute = false
let swallowed = 0
const lines = new Set()
const between = createServer((from) => {
  from.on('error', () => undefined)
  from.once('data', (first) => {
    if (/upgrade: websocket/i.test(first.toString('latin1'))) { lines.add(from); if (mute) { swallowed += 1; return } }
    const to = connect(inner, '127.0.0.1')
    to.on('error', () => from.destroy())
    to.on('close', () => from.destroy())
    from.on('close', () => to.destroy())
    to.write(first)
    from.pipe(to)
    to.pipe(from)
  })
})
await new Promise((done) => between.listen(outer, '127.0.0.1', done))
const r = await startRooftop({ port: inner, front: `http://new.localhost:${outer}`, serverEnv: { ROOFTOP_REBOOT_COUNTDOWN_SEC: '0' } })
try {
  const ada = await r.person('Ada')
  await r.openChat(ada)
  const back = () => ada.page.evaluate(() => window.__rooftop.net.status === 'online' && !!window.__rooftop.home.me)

  mute = true
  for (const line of lines) line.destroy()
  lines.clear()
  check('the line is cut, and the next request swallowed', !!(await until(async () => swallowed > 0 && !(await back()), 10_000)))
  await ada.page.fill('#sayinput', 'written meanwhile')
  await ada.page.keyboard.press('Enter')
  await wait(3000)
  mute = false
  const healed = Date.now()
  const came = await until(back, 45_000)
  check('the page is back by itself', !!came, 'still waiting after 45 s')
  if (came) console.log(`     ${((Date.now() - healed) / 1000).toFixed(1)} s after the network`)
  const times = () => ada.page.locator('#lines > p[data-message]', { hasText: 'written meanwhile' }).count()
  await until(async () => (await times()) > 0, 8000)
  await wait(700)
  check('what was written meanwhile is sent, once', (await times()) === 1, String(await times()))
} finally {
  for (const line of lines) line.destroy()
  between.close()
  await r.close()
}
if (failures.length) { console.log(`\n${failures.length} failed: ${failures.join(', ')}`); process.exit(1) }
console.log('\nall good')
