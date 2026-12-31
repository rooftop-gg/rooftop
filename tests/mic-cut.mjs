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
    /** What the next openings do instead, in order: 'dead' (gone while it opens), 'slow', 'busy' (held by another app),
     * 'hang' (no answer before `__answer`). */
    window.__next = []
    window.__openings = 0
    window.__reports = []
    window.__rooftop.voice.onError((where, error) => window.__reports.push(`${where} ${error.message}`))
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (asked) => {
      if (window.__noMic) throw new DOMException('Requested device not found', 'NotFoundError')
      const how = asked.audio?.deviceId ? undefined : window.__next.shift()
      if (!asked.audio?.deviceId) window.__openings += 1
      if (how === 'busy') throw new DOMException('Could not start audio source', 'NotReadableError')
      const stream = await open(asked)
      if (how === 'slow') await new Promise((done) => setTimeout(done, 600))
      if (how === 'hang') { window.__late = stream.getAudioTracks()[0]; await new Promise((done) => { window.__answer = done }) }
      if (how === 'dead') for (const track of stream.getTracks()) track.stop()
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

  const reports = (one) => one.page.evaluate(() => window.__reports.filter((said) => said.includes('mic_track_ended')))
  const said = await until(async () => { const all = await reports(last); return all.length ? all : null }, 5000) ?? []
  check('a microphone not taken again is reported once, with why', said.length === 1 && /^voice_web mic_track_ended: not taken again more: why=NotFound tries=2 after=\d+ms mics=\d+ allowed=\w+ hidden=no$/.test(said[0]), JSON.stringify(said))
  const spared = (await Promise.all([ai, plain, behind].map(reports))).flat()
  check('one taken again is not', !spared.length, JSON.stringify(spared))

  await last.page.evaluate(() => { window.__noMic = false })
  await last.page.locator('[data-feature="dock.mic"]').filter({ visible: true }).first().click({ timeout: 5000 })
  check('plugged in again, a press on the mic is enough', !!(await back(last)), JSON.stringify(await state(last)))

  const openings = (one) => one.page.evaluate(() => window.__openings)
  const next = (one, ...hows) => one.page.evaluate((hows) => { window.__next = hows }, hows)
  const alone = (one) => one.page.evaluate(() => window.__mics.filter((track) => track.readyState === 'live').length === 1)
  /** The microphone of the system becomes another one; `same`: the list moved, and it is still the same one. */
  const plugged = (one, same = false) => one.page.evaluate((same) => {
    window.__list ??= navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices)
    if (!same) window.__moves = (window.__moves ?? 0) + 1
    const moves = window.__moves ?? 0
    navigator.mediaDevices.enumerateDevices = async () => (await window.__list()).map((one) => ({ deviceId: one.deviceId, groupId: moves ? `${one.groupId}-${moves}` : one.groupId, kind: one.kind, label: one.label }))
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
  }, same)
  // Past the 15 s within which a second loss waits longer.
  await wait(15_000)
  await Promise.all([
    // Two openings cross: whichever of the two fails, one is left.
    (async () => {
      const before = await openings(plain)
      await next(plain, 'slow', 'busy')
      await cut(plain)
      await until(async () => await openings(plain) === before + 1, 3000)
      await plain.page.evaluate(() => window.__rooftop.voice.setSettings({ echo: !window.__rooftop.voice.settings.echo }).catch(() => undefined))
      check('a setting changed while it is taken again, and that opening is refused', await openings(plain) === before + 2)
      await wait(1000)
      check('it is taken again all the same', !!(await back(plain)) && await openings(plain) === before + 3, JSON.stringify(await state(plain)))
    })(),
    // Behind a game, held by another app, then another one is plugged in.
    (async () => {
      const before = await openings(behind)
      const told = (await reports(behind)).length
      await next(behind, 'busy', 'busy')
      await cut(behind)
      await until(async () => await openings(behind) === before + 2, 5000)
      for (let i = 0; i < 3; i += 1) { await wait(300); await plugged(behind, true) }
      await wait(300)
      check('behind a game, refused twice: reported once, whatever moves after', (await reports(behind)).length === told + 1 && !(await state(behind)).alive, JSON.stringify(await reports(behind)))
      await plugged(behind)
      check('another microphone plugged in: taken at once', !!(await back(behind)), JSON.stringify(await state(behind)))
    })(),
    // The browser never answers.
    (async () => {
      await next(ai, 'hang')
      await cut(ai)
      check('an opening without an answer gives way to another', !!(await until(async () => { const s = await state(ai); return s.said && s.talks }, 27_000)), JSON.stringify(await state(ai)))
      await ai.page.evaluate(() => window.__answer())
      check('and answered too late, it is closed', !!(await until(() => ai.page.evaluate(() => window.__late.readyState === 'ended'), 5000)) && (await state(ai)).said && await alone(ai))
    })(),
    // The system goes to another microphone while the old one is being opened.
    (async () => {
      const before = await openings(last)
      await next(last, 'slow')
      await cut(last)
      await until(async () => await openings(last) === before + 1, 3000)
      await plugged(last)
      await wait(1200)
      check('the system changes microphone meanwhile: the new one is opened, and only it', !!(await back(last)) && await openings(last) === before + 2 && await alone(last), JSON.stringify(await state(last)))
    })(),
  ])
  check('and the others hear them', !!(await until(() => behind.page.evaluate((id) => window.__rooftop.voice.speaking(id), plain.placeId), 10_000)))

  await Promise.all([
    (async () => {
      await wait(15_000)
      await next(last, 'hang')
      await cut(last)
      await wait(600)
      await plugged(last)
      check('no answer, and another microphone plugged in: taken at once', !!(await until(async () => { const s = await state(last); return s.said && s.talks }, 3000)), JSON.stringify(await state(last)))
      // Deafened: nothing is opened until they hear again.
      await last.page.evaluate(() => window.__rooftop.voice.deafen(true))
      const closed = await openings(last)
      await cut(last)
      await plugged(last)
      await wait(1500)
      check('deafened: not opened again', await openings(last) === closed && !(await state(last)).said, JSON.stringify(await state(last)))
    })(),
    // The browser answers none of them, for longer than the 15 s.
    (async () => {
      await wait(13_000)
      const told = (await reports(behind)).length
      await behind.page.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, value: false }))
      await next(behind, 'hang', 'hang')
      await cut(behind)
      check('never an answer: the app shows it', !!(await until(async () => { const s = await state(behind); return !s.said && s.muted && !s.talks }, 50_000)), JSON.stringify(await state(behind)))
      const said = await until(async () => { const all = (await reports(behind)).slice(told); return all.length ? all : null }, 5000) ?? []
      check('and it is reported once', said.length === 1 && /why=Timeout tries=2 after=4\d{4}ms/.test(said[0]), JSON.stringify(said))
    })(),
  ])
  // Gone while it was being opened: it had not reached the call yet, and nobody opened another one.
  for (const [one, how] of [[ai, 'with the AI suppression'], [plain, 'without it']]) {
    const before = await one.page.evaluate(() => { window.__next = ['dead']; return window.__mics.length })
    await one.page.evaluate(() => window.__rooftop.voice.setSettings({ gain: !window.__rooftop.voice.settings.gain }))
    check(`gone while it opens, taken again (${how})`, !!(await back(one)) && (await one.page.evaluate(() => window.__mics.length)) >= before + 2, JSON.stringify(await state(one)))
  }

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
