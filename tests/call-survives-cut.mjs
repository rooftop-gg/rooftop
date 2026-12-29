// Khaled's report (2321), on the web: « every now and then it disconnects ». A short loss of the network (Wi-Fi that
// changes, a laptop lid) leaves the connection to the server silent without closing it. The app saw it after its ping
// went unanswered, then waited for the browser's close, which on a dead link takes a minute or more: the server's
// grace ran out and the call was cut. Here a proxy loses the network for Khaled only, the way a laptop does; the call
// must stay, its connection come back on its own, and the room be joined again if the server let the place go.
// Throwaway server and accounts, Chromium without GPU.
import { createServer, request } from 'node:http'
import { connect } from 'node:net'
import { chromium } from 'playwright'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

/** Between Chromium and the servers. `cut()`: the connections open now go silent for good (no close, no reset), new
 * ones fail; `serverSees` closes them on the server's side, as a server that noticed. `restore()`: new ones work. */
async function startCutProxy() {
  let down = false
  const tunnels = new Set()
  const proxy = createServer((req, res) => {
    if (down) { req.socket.destroy(); return }
    const url = new URL(req.url)
    const out = request({ host: '127.0.0.1', port: url.port || 80, method: req.method, path: url.pathname + url.search, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers)
      answer.pipe(res)
    })
    out.on('error', () => res.destroy())
    req.pipe(out)
  })
  proxy.on('connect', (req, client, head) => {
    if (down) { client.destroy(); return }
    const upstream = connect(Number(req.url.split(':').pop()), '127.0.0.1', () => client.write('HTTP/1.1 200 Connection Established\r\n\r\n'))
    if (head?.length) upstream.write(head)
    const tunnel = { dead: false, upstream }
    tunnels.add(tunnel)
    client.on('data', (d) => { if (!tunnel.dead) upstream.write(d) })
    upstream.on('data', (d) => { if (!tunnel.dead) client.write(d) })
    const end = () => { tunnels.delete(tunnel); if (!tunnel.dead) { client.destroy(); upstream.destroy() } }
    for (const one of [client, upstream]) { one.on('error', end); one.on('close', end) }
  })
  await new Promise((done) => proxy.listen(0, '127.0.0.1', done))
  const through = { on: false }
  // The browser contexts made while `through.on` go through it, loopback included.
  const launch = chromium.launch.bind(chromium)
  chromium.launch = async (options = {}) => {
    const browser = await launch(options)
    const newContext = browser.newContext.bind(browser)
    browser.newContext = (given = {}) => newContext(through.on ? { ...given, proxy: { server: `http://127.0.0.1:${proxy.address().port}`, bypass: '<-loopback>' } } : given)
    return browser
  }
  return {
    through,
    cut({ serverSees = false } = {}) {
      down = true
      for (const one of tunnels) { one.dead = true; if (serverSees) one.upstream.destroy() }
    },
    restore() { down = false },
    close() { proxy.close() },
  }
}

const proxy = await startCutProxy()
const r = await startRooftop({ apart: true })
try {
  proxy.through.on = true
  const khaled = await r.person('Khaled')
  proxy.through.on = false
  const lina = await r.person('Lina')
  await r.talk(lina)

  /** Into the call afresh, watched: every way out written down, and the connection the call goes through. */
  const intoCall = async () => {
    await khaled.page.evaluate(() => { const r = window.__rooftop; if (r.voice.channel) r.voice.leave() })
    await r.talk(khaled)
    const room = await khaled.page.evaluate(() => window.__rooftop.voice.channel)
    const me = await khaled.page.evaluate(() => window.__rooftop.voiceNet.me)
    await khaled.page.evaluate(() => {
      const v = window.__rooftop.voice
      window.__leaves = []
      if (!v.__leaveWrapped) {
        const leave = v.leave.bind(v)
        v.leave = (...args) => { window.__leaves.push(new Error('voice.leave').stack); return leave(...args) }
        v.__leaveWrapped = true
      }
    })
    const seen = await until(() => lina.page.evaluate(([id, room]) => window.__rooftop.voiceNet.members.get(id)?.voice?.channel === room, [me, room]), 8000)
    check('in the call, seen there by Lina', !!seen)
    // The heartbeat knows the server answers pings (its first one goes 2 s after the welcome).
    await wait(3000)
    return { room, me }
  }
  /** Khaled back: still in the same room, and what he does there reaches the others again: the mute he switched once the
   * network came back is seen by Lina, with him present (not « reconnecting »). */
  const back = ({ room, me }, muted) => Promise.all([
    khaled.page.evaluate((room) => { const r = window.__rooftop; return r.voiceNet.status === 'online' && r.voice.channel === room && window.__leaves.length === 0 }, room),
    lina.page.evaluate(([id, room, muted]) => { const m = window.__rooftop.voiceNet.members.get(id); return m?.voice?.channel === room && !m.voice.reconnecting && m.voice.muted === muted }, [me, room, muted]),
  ]).then(([mine, seen]) => mine && seen)
  const mute = (muted) => khaled.page.evaluate((muted) => window.__rooftop.voice.mute(muted), muted)
  const state = (room) => khaled.page.evaluate((room) => ({ status: window.__rooftop.voiceNet.status, call: window.__rooftop.voice.channel === room, leaves: window.__leaves.length }), room)

  // ---- 1. 15 s without network, the server sees nothing: back on its own, the call where it was.
  let call = await intoCall()
  let t0 = Date.now()
  proxy.cut()
  await wait(15_000)
  proxy.restore()
  await mute(true)
  let ok = await until(() => back(call, true), 55_000 - (Date.now() - t0))
  check('a 15 s cut: back in the call on its own, within 55 s of the cut', !!ok, `${Math.round((Date.now() - t0) / 1000)} s, ${JSON.stringify(await state(call.room))}`)


  // ---- 2. 25 s without network, the server saw the connection go: its 20 s grace lets the place go, the app takes it again.
  call = await intoCall()
  t0 = Date.now()
  proxy.cut({ serverSees: true })
  const freed = await until(() => lina.page.evaluate((id) => !window.__rooftop.voiceNet.members.get(id)?.voice, call.me), 24_000)
  check('the server let the place go after its grace', !!freed)
  await wait(Math.max(0, 25_000 - (Date.now() - t0)))
  proxy.restore()
  await mute(true)
  ok = await until(() => back(call, true), 60_000 - (Date.now() - t0))
  check('a 25 s cut the server saw: the same room joined again on its own, within 60 s of the cut', !!ok, `${Math.round((Date.now() - t0) / 1000)} s, ${JSON.stringify(await state(call.room))}`)

  // ---- 3. The sound's server is away for 6 s (it restarts) as someone comes in: asked for again now and then, not in a
  // burst the server refuses, and in as soon as it is back.
  await lina.page.evaluate(() => window.__rooftop.voice.leave())
  await lina.page.evaluate(() => {
    window.__heard = []
    window.__rooftop.net.on((message) => { if (message.t === 'media' || message.t === 'error') window.__heard.push(message.code ?? message.t) })
  })
  const soundBack = r.restartMedia({ down: 6000 })
  await wait(200)
  await lina.page.evaluate((room) => { void window.__rooftop.voice.join(room) }, call.room)
  await soundBack
  const heard = await lina.page.evaluate(() => window.__heard)
  t0 = Date.now()
  const entered = await until(() => lina.page.evaluate(() => window.__rooftop.voice.mediaState === 'connected'), 20_000)
  check('the sound asked for a few times, not in a burst', heard.length >= 2 && heard.length <= 6, heard.join(' ').slice(0, 120))
  check('its server back, the call has its sound', !!entered, `${Math.round((Date.now() - t0) / 1000)} s`)

  // The media library's own words about the cut (its logs carry the room's id) are the cut itself.
  const errors = [...khaled.errors, ...lina.errors].filter((one) => !/roomID: RM_/.test(one))
  check('no error in the pages', errors.length === 0, errors.slice(0, 3).join(' | '))
} finally { await r.close(); proxy.close() }
if (failures.length) { console.log(`\n${failures.length} failed`); process.exit(1) }
console.log('\nA short cut never takes the web out of its call')
