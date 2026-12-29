// What the first screen does without comes after it: the sounds and the notes of every version (clients/web/app/start.ts).
// Here they are held back, lost or late, and nothing is missed: a sound plays, or is dropped when it would say something wrong.
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { CHANGES, RELEASES, linesFor } from '../shared/notes.ts'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const app = new URL('../dist/web/app/', import.meta.url)
const entry = readFileSync(new URL(/src="\.?\/?(assets\/index-[^"]+\.js)"/.exec(readFileSync(new URL('index.html', app), 'utf8'))[1], app), 'utf8')
const weight = `${Math.round(gzipSync(entry).length / 1000)} KB compressed`
check('no sound is carried in what opens the app', !entry.includes('data:audio'), weight)
const oldest = /"([^"]{40,})"/g, notes = readFileSync(new URL('../shared/notes.ts', import.meta.url), 'utf8')
const said = [...notes.slice(-4000).matchAll(oldest)].map((one) => one[1]).at(-1)
check('nor the notes of old versions', !!said && !entry.includes(said), said)

// The list has one block a day since c5f7d5b9, for the days that changed something on the web.
const DAYS = new Set(RELEASES.filter((one) => CHANGES.some((change) => linesFor(one, 'fr', change, 'web').length)).map((one) => one.date)).size

/** Every sound really started, by its length. */
const listen = () => {
  window.heard = []
  const start = AudioBufferSourceNode.prototype.start
  // The soundbox plays through an element, which follows the output chosen for calls.
  const play = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function () { if (this instanceof HTMLAudioElement && this.src.startsWith('blob:')) window.heard.push('soundbox'); return play.call(this) }
  AudioBufferSourceNode.prototype.start = function (...args) { if (this.buffer?.duration > 0.02) window.heard.push(Number(this.buffer.duration.toFixed(2))); return start.apply(this, args) }
}
// The neutral pack is the default one since 74bd281f, and the notes come with their translations since c35177ac.
const LATER = /assets\/(neutral-files|starters|notes-lang|notes)-[^/]+\.js/
const heard = (one) => one.page.evaluate(() => window.heard.length)
const mic = (one) => one.page.locator('[data-feature="dock.mic"]').filter({ visible: true }).first().click({ timeout: 5000 })
const viewport = { width: 1280, height: 800 }

const r = await startRooftop()
/** Someone whose later parts wait for `free()`. */
async function held(name) {
  let free
  const gate = new Promise((done) => { free = done })
  const asked = new Set()
  const one = await r.person(name, viewport, { context: async (context) => {
    await context.addInitScript(listen)
    await context.route(LATER, async (route) => { asked.add(LATER.exec(route.request().url())[1]); await gate; await route.continue() })
  } })
  return { ...one, free, asked }
}
try {
  const ana = await held('Ana')
  check('signed in and at home without them', true)
  check('they are asked by themselves once the app is open', !!(await until(() => ana.asked.size === 4 ? Promise.resolve(true) : Promise.resolve(false), 5000)), [...ana.asked].join(' '))

  await ana.page.click('#sbnews')
  check('« Nouveautés » opened too soon says it is loading', /Chargement/.test(await ana.page.textContent('#notes')))
  await r.talk(ana)
  await ana.page.keyboard.press('Escape')
  await mic(ana)
  await wait(2600)
  check('muted: no sound yet', (await heard(ana)) === 0)
  await ana.page.click('#sbnews')
  ana.free()
  check('the list comes by itself in the open window', !!(await until(() => ana.page.evaluate(() => document.querySelectorAll('#notes .release').length).then((shown) => shown === DAYS), 5000)))
  await wait(600)
  await ana.page.click('#notesclose')
  check('a sound more than two seconds late is dropped', (await heard(ana)) === 0, JSON.stringify(await ana.page.evaluate(() => window.heard)))
  await mic(ana)
  check('the next one plays', !!(await until(async () => (await heard(ana)) === 1, 3000)))
  const lengths = await ana.page.evaluate(() => window.__rooftop.allSounds())
  check('every sound is there and can be read', lengths.length === 27 && lengths.every((one) => one > 0.02), lengths.map((one) => one.toFixed(2)).join(' '))

  // The soundbox before its file, and a sound a little early.
  const bob = await held('Bob')
  await r.talk(bob)
  await wait(2200)
  await bob.page.click('#contactbook .udock-qbtn[title="Outils"]')
  await bob.page.click('#menu [data-act="tools-soundbox"]')
  await bob.page.click('#board.sound [data-box="airhorn"]')
  await wait(400)
  check('a soundbox sound waits for its file', (await heard(bob)) === 0)
  bob.free()
  check('and plays when it comes', !!(await until(async () => (await heard(bob)) === 1, 4000)), JSON.stringify(await bob.page.evaluate(() => window.heard)))

  const cleo = await held('Cleo')
  await r.talk(cleo)
  await wait(2200)
  await cleo.page.keyboard.press('Escape')
  await mic(cleo)
  await wait(300)
  cleo.free()
  check('a sound asked just before its file plays', !!(await until(async () => (await heard(cleo)) === 1, 3000)), JSON.stringify(await cleo.page.evaluate(() => window.heard)))

  // The network drops them once: the next need asks again.
  const lost = new Set()
  const dan = await r.person('Dan', viewport, { context: async (context) => {
    await context.addInitScript(listen)
    await context.addInitScript(() => { if (!localStorage.getItem('rooftop.seenVersion')) localStorage.setItem('rooftop.seenVersion', '2400') })
    await context.route(LATER, (route) => { const which = LATER.exec(route.request().url())[1]; if (lost.has(which)) return route.continue(); lost.add(which); return route.abort() })
  } })
  check('all four were lost once', !!(await until(() => Promise.resolve(lost.size === 4), 5000)), [...lost].join(' '))
  check('after an update, « Nouveautés » says there is something new', !!(await until(() => dan.page.evaluate(() => !!document.querySelector('#sbnews .sb-udot') || !document.querySelector('#whatsnew').hidden), 5000)))
  await dan.page.click('#sbnews')
  check('the list lost once comes when asked', !!(await until(() => dan.page.evaluate(() => document.querySelectorAll('#notes .release').length).then((shown) => shown === DAYS), 5000)))
  await dan.page.click('#notesclose')
  await r.talk(dan)
  await mic(dan)
  check('the sounds lost once play when needed', !!(await until(async () => (await heard(dan)) > 0, 5000)))
  const errors = [ana, bob, cleo, dan].flatMap((one) => one.errors)
  check('no page error', !errors.length, errors.join(' | '))
} catch (error) { check('ran to the end', false, error.stack) } finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
