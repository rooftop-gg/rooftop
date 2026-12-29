// Someone who talks in a voice room tells the server so (`voice_activity`), at most every 20 s: the server moves members
// it hears nothing from to the AFK room, and a speaker must never be one of them. Chromium's fake microphone beeps, which
// the AI noise filter removes on purpose: the filter is off here, so the page talks as soon as it is in the call.
// A throwaway server, nobody's account.
import { startRooftop, until, wait } from './harness.mjs'

const rooftop = await startRooftop()
let failed = false
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failed = true }
try {
  const ana = await rooftop.person('Ana')
  await ana.page.evaluate(() => {
    window.__rooftop.voice.setSettings({ noise: 'off' })
    window.__sent = []
    const send = WebSocket.prototype.send
    WebSocket.prototype.send = function (data) {
      try { const t = JSON.parse(String(data)).t; if (t === 'voice_activity') window.__sent.push(Date.now()) } catch {}
      return send.call(this, data)
    }
  })
  await rooftop.talk(ana)
  const first = await until(() => ana.page.evaluate(() => window.__sent.length > 0), 10_000)
  check('a speaker tells the server it talks', !!first)
  await wait(8_000)
  const count = await ana.page.evaluate(() => window.__sent.length)
  check('it says so at most once per 20 s', count === 1, `${count} in about 8 s`)
  check('no page error', ana.errors.length === 0, ana.errors.slice(0, 3).join(' | '))
} catch (error) {
  failed = true
  console.error(error)
} finally {
  await rooftop.close()
}
process.exit(failed ? 1 : 0)
