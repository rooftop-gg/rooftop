// Microphones plugged in and unplugged for real during a call, the AI suppression on as it is by default: not a made-up
// event as in mic-cut.mjs, but the system's own (a sound system apart, see sound-system.mjs). Linux with PipeWire only.
import { startRooftop, until } from './harness.mjs'
import { startSoundSystem } from './sound-system.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const sound = await startSoundSystem()
if (!sound) { console.log('skipped: needs Linux with PipeWire'); process.exit(0) }
const unplugHeadset = sound.plug('Headset')
const unplugWebcam = sound.plug('Webcam')
const r = await startRooftop({ realSound: true })
try {
  const ana = await r.person('Ana', { width: 1280, height: 800 })
  const bob = await r.person('Bob', { width: 1280, height: 800 })
  const anaId = await ana.page.evaluate(() => window.__rooftop.net.me)
  const state = () => ana.page.evaluate(() => { const { voice } = window.__rooftop; return { mic: voice.micLabel, alive: voice.hasLiveMic, muted: voice.muted, talks: voice.transmitting, noise: voice.settings.noise, trouble: voice.noiseTrouble } })
  const heard = () => bob.page.evaluate((id) => window.__rooftop.voice.speaking(id), anaId)
  const seenMuted = () => bob.page.evaluate((id) => window.__rooftop.net.members.get(id)?.voice?.muted, anaId)
  /** Silence for two seconds in a row: between two syllables one is not « no longer heard ». */
  const silent = () => until(async () => { for (let i = 0; i < 10; i += 1) { if (await heard()) return false; await new Promise((done) => setTimeout(done, 200)) } return true }, 10_000)

  /** Chromium learns from the kernel that a real cable moved, then reads the list again: these microphones have no kernel
   * behind them, so the list is read for it. What follows (the capture ended, `devicechange`) is the browser's own. */
  const moved = () => ana.page.evaluate(() => navigator.mediaDevices.enumerateDevices().then(() => undefined))

  await ana.page.evaluate(() => { window.__reports = []; window.__rooftop.voice.onError((where, error) => window.__reports.push(`${where} ${error.message}`)) })
  await r.talk(ana)
  // Bob only listens: no microphone of his in the way.
  await bob.page.evaluate(() => { const { net, voice } = window.__rooftop; return voice.join(net.channels.find((one) => one.kind === 'voice').id, undefined, { listen: true }) })
  await until(() => ana.page.evaluate(() => window.__rooftop.voice.mediaLive))
  check('Ana talks through the AI suppression and Bob hears her', !!(await until(heard, 15_000)), JSON.stringify(await state()))
  const cleaned = await ana.page.evaluate(() => window.__rooftop.voice.recordingSources().localMic?.label)
  check('what she sends is the cleaned sound', cleaned === 'MediaStreamAudioDestinationNode', cleaned)

  unplugHeadset()
  await moved()
  await new Promise((done) => setTimeout(done, 2500))
  check('one microphone unplugged, another left: Bob still hears her', !!(await until(heard, 10_000)) && !(await state()).muted, JSON.stringify(await state()))

  unplugWebcam()
  await moved()
  check('the last one unplugged: the app shows her cut', !!(await until(async () => { const s = await state(); return !s.alive && s.muted && !s.talks }, 10_000)), JSON.stringify(await state()))
  check('Bob sees it too', (await until(async () => (await seenMuted()) === true, 5000)) === true)
  check('and no longer hears her', !!(await silent()))

  // Plugged in again: nothing to press.
  let unplug = sound.plug('Headset')
  await moved()
  check('plugged in again, Bob hears her, nothing pressed', !!(await until(heard, 15_000)) && !(await state()).muted, JSON.stringify(await state()))
  check('and sees her unmuted', (await until(async () => (await seenMuted()) === false, 5000)) === true)

  // A microphone chosen by its name, and muted by choice: what one chose stays.
  await ana.page.evaluate(async () => {
    const { voice } = window.__rooftop
    const headset = (await navigator.mediaDevices.enumerateDevices()).find((one) => one.kind === 'audioinput' && one.label === 'Headset')
    await voice.choose('input', headset.deviceId)
    voice.mute(true)
  })
  unplug()
  await moved()
  check('muted, its chosen microphone unplugged: gone', !!(await until(async () => !(await state()).alive, 10_000)), JSON.stringify(await state()))
  unplug = sound.plug('Headset')
  await moved()
  check('plugged in again: there, and still muted', !!(await until(async () => { const s = await state(); return s.alive && s.muted && !s.talks }, 15_000)) && !!(await silent()), JSON.stringify(await state()))
  await ana.page.locator('[data-feature="dock.mic"]').filter({ visible: true }).first().click({ timeout: 5000 })
  check('a press unmutes her: Bob hears her', !!(await until(heard, 10_000)), JSON.stringify(await state()))
  const reports = await ana.page.evaluate(() => window.__reports.filter((said) => said.includes('mic_track_ended')))
  check('microphones unplugged by hand are no error to report', !reports.length, reports.join(' | '))
  const errors = [...ana.errors, ...bob.errors]
  check('no page error', !errors.length, errors.join(' | '))
} catch (error) { check('ran to the end', false, error.stack) } finally { await r.close(); sound.close() }
console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
