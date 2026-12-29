// A microphone cut in the middle of a call (unplugged, taken by the system): the call takes one again by itself, and when
// there is none left the app says so. With the AI suppression the track sent is the cleaned sound, which never ends: the
// app believed the microphone alive, and the person talked to nobody. Real browsers, a real call, a made-up microphone.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startRooftop()
const state = (one) => one.page.evaluate(() => {
  const { voice } = window.__rooftop
  return { alive: window.__mics.some((track) => track.readyState === 'live'), said: voice.hasLiveMic, muted: voice.muted, talks: voice.transmitting, cleaned: !window.__mics.includes(voice.recordingSources().localMic) }
})
/** Someone in the call, their microphone kept at hand; the gate open, so that a made-up beep always passes. */
async function talker(name, noise) {
  const one = await r.person(name, { width: 1280, height: 800 })
  await one.page.evaluate((noise) => {
    window.__mics = []
    window.__noMic = false
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (asked) => {
      if (window.__noMic) throw new DOMException('Requested device not found', 'NotFoundError')
      const stream = await open(asked)
      // The call's own: the app also tries the other microphones by name for a moment when it hears nothing.
      if (!asked.audio?.deviceId) window.__mics.push(...stream.getAudioTracks())
      return stream
    }
    return window.__rooftop.voice.setSettings({ noise, autoSensitivity: false, gate: -100 })
  }, noise)
  await r.talk(one)
  await until(async () => (await one.page.evaluate(() => window.__rooftop.voice.mediaLive)) && (await state(one)).talks)
  return one
}
/** What the browser does when the microphone goes: every capture ends, and says so. */
const cut = (one, { none = false, hidden = false } = {}) => one.page.evaluate(({ none, hidden }) => {
  window.__noMic = none
  if (hidden) Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  for (const track of window.__mics.filter((track) => track.readyState === 'live')) { track.stop(); track.dispatchEvent(new Event('ended')) }
}, { none, hidden })
const seenMuted = (by, one) => by.page.evaluate((id) => window.__rooftop.net.members.get(id)?.voice?.muted, one.placeId)

try {
  const ai = await talker('Ana', 'ai')
  const plain = await talker('Bob', 'browser')
  const behind = await talker('Cleo', 'ai')
  const last = await talker('Dan', 'ai')
  for (const one of [ai, plain, behind, last]) one.placeId = await one.page.evaluate(() => window.__rooftop.net.me)
  check('the AI suppression runs for three of them', (await state(ai)).cleaned && (await state(behind)).cleaned && (await state(last)).cleaned && !(await state(plain)).cleaned)

  await Promise.all([cut(ai), cut(plain), cut(behind, { hidden: true }), cut(last, { none: true })])
  const back = (one) => until(async () => { const s = await state(one); return s.alive && s.said && !s.muted && s.talks ? s : null }, 8000)
  await Promise.all([
    (async () => check('with the AI suppression, the microphone is taken again', !!(await back(ai)), JSON.stringify(await state(ai))))(),
    (async () => check('without it too, and nobody is left muted', !!(await back(plain)), JSON.stringify(await state(plain))))(),
    (async () => check('behind a game too', !!(await back(behind)), JSON.stringify(await state(behind))))(),
    (async () => check('no microphone left: the app shows it', !!(await until(async () => { const s = await state(last); return !s.said && s.muted && !s.talks }, 8000)), JSON.stringify(await state(last))))(),
  ])
  check('the others hear who was cut', !!(await until(() => ai.page.evaluate((id) => window.__rooftop.voice.speaking(id), plain.placeId), 10_000)))
  check('and see who is back unmuted', (await until(async () => (await seenMuted(ai, behind)) === false && (await seenMuted(ai, plain)) === false, 5000)) === true)
  check('and who is not, muted', (await until(async () => (await seenMuted(ai, last)) === true, 5000)) === true)

  await last.page.evaluate(() => { window.__noMic = false })
  await last.page.locator('[data-feature="dock.mic"]').filter({ visible: true }).first().click({ timeout: 5000 })
  check('plugged in again, a press on the mic is enough', !!(await back(last)), JSON.stringify(await state(last)))

  // What the person chose stays theirs: muted before the cut, muted after it.
  await ai.page.evaluate(() => window.__rooftop.voice.mute(true))
  await wait(1700)
  await cut(ai)
  check('muted before the cut, still muted after', !!(await until(async () => { const s = await state(ai); return s.alive && s.said && s.muted && !s.talks }, 8000)), JSON.stringify(await state(ai)))
  const errors = [ai, plain, behind, last].flatMap((one) => one.errors)
  check('no page error', !errors.length, errors.join(' | '))
} catch (error) { check('ran to the end', false, error.stack) } finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
