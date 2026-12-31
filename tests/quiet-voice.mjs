// A quiet voice that everyone hears is shown speaking: a voice cleaned of the noise behind it often arrives under
// -35 dBFS, where the media server does not count it by default. The ring stayed off on every app, for as long as the
// person talked. Ana's microphone gives a voice at -44 dBFS, then nothing; Ben is on the web, and what the media server
// says of who speaks, the only thing the phones go by, is read on Ben's line. With the desktop app built, it is in the
// call too. A throwaway server, nobody's account.
import { SignalResponse } from '@livekit/protocol'
import { existsSync } from 'node:fs'
import { startDesktop } from './desktop.mjs'
import { startRooftop, until, wait } from './harness.mjs'

const native = process.env.ROOFTOP_NATIVE_BIN
const rooftop = native && existsSync(native) ? await startDesktop() : await startRooftop()
const { desk } = rooftop
let failed = false
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failed = true }
/**
 * Her microphone: a low voice of 200 Hz and its overtones, that `window.__voice` turns on and off. All those that were
 * opened, for the app opens another one by itself after some silence.
 */
const quietMic = (context) => context.addInitScript(() => {
  const opened = []
  let level = 0
  // The four overtones together are at -3.1 dBFS.
  window.__voice = (on) => { level = on ? 10 ** (-40.9 / 20) : 0; for (const one of opened) one.gain.value = level }
  navigator.mediaDevices.getUserMedia = async () => {
    const audio = new AudioContext({ sampleRate: 48_000 })
    await audio.resume()
    const [gain, out] = [audio.createGain(), audio.createMediaStreamDestination()]
    for (const [hz, part] of [[200, 0.6], [400, 0.5], [800, 0.45], [1600, 0.4]]) {
      const [tone, share] = [audio.createOscillator(), audio.createGain()]
      tone.frequency.value = hz
      share.gain.value = part
      tone.connect(share).connect(gain)
      tone.start()
    }
    gain.connect(out)
    gain.gain.value = level
    opened.push(gain)
    return out.stream
  }
})
try {
  if (desk) {
    await desk.signIn('Bureau')
    await desk.click({ id: 'flc-skip' }, 5000).catch(() => undefined)
  }
  const ana = await rooftop.person('Ana', undefined, { context: quietMic })
  const ben = await rooftop.person('Ben')
  let counted = new Set()
  ben.page.on('websocket', (socket) => socket.on('framereceived', ({ payload }) => {
    if (typeof payload === 'string') return
    try {
      const { message } = SignalResponse.fromBinary(payload)
      if (message?.case === 'speakersChanged') for (const one of message.value.speakers) (one.active ? counted.add(one.sid) : counted.delete(one.sid))
    } catch { /* another line than the media server's */ }
  }))
  await ana.page.evaluate(() => window.__rooftop.voice.setSettings({ noise: 'off', gain: false, autoSensitivity: false, gate: -60 }))
  await ben.page.evaluate(() => window.__rooftop.voice.setSettings({ mode: 'ptt' }))
  await rooftop.talk(ana)
  await rooftop.talk(ben)
  const anaId = await ana.page.evaluate(() => window.__rooftop.net.me)
  const lit = () => ben.page.evaluate((id) => window.__rooftop.voice.speaking(id), anaId)
  const room = await ana.page.evaluate(() => window.__rooftop.voice.channel)
  if (desk) {
    await desk.click({ id: 'rail-space-hub' })
    await desk.until((s) => s.channels.some((c) => c.id === room))
    await desk.click({ id: `room-row-${room}` })
    check('the desktop is in the call', !!(await desk.until((s) => s.voice === room && s.voice_e2ee?.status === 'active', 15_000)))
  }
  const onDesk = async () => (await desk.state()).speaking.includes(anaId)
  await wait(3_000)
  check('silence lights nobody', !(await lit()) && counted.size === 0 && !(desk && await onDesk()))
  const start = Date.now()
  await ana.page.evaluate(() => window.__voice(true))
  check('a quiet voice is lit on the web', !!(await until(lit, 5_000)), `${Date.now() - start} ms`)
  check('the media server counts it too, for the phones', !!(await until(async () => counted.size > 0, 5_000)), `${Date.now() - start} ms`)
  if (desk) check('and lit on the desktop', !!(await until(onDesk, 5_000)), `${Date.now() - start} ms`)
  await ana.page.evaluate(() => window.__voice(false))
  check('and goes off when it stops', !!(await until(async () => !(await lit()) && counted.size === 0 && !(desk && await onDesk()), 5_000)))
  check('no page error', [ana, ben].every((one) => one.errors.length === 0), [...ana.errors, ...ben.errors].slice(0, 3).join(' | '))
} catch (error) {
  failed = true
  console.error(error)
} finally {
  await rooftop.close()
}
process.exit(failed ? 1 : 0)
