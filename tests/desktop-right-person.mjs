// On the desktop app, what one writes reaches the person of the bar one wrote in, and nobody else: a small window beside
// Messages, the first line of a message pressed, Enter in the search of the settings, a file. Two friends in a browser look
// at what they get. The mouse and the keyboard are real ones (xdotool), on the app's own virtual screen (tests/desktop.mjs).
// Needs dist/rooftop-server, dist/web and a built rooftop-native: npm run test:desktop builds them.
//   node tests/desktop-right-person.mjs [--out=folder]
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startDesktop } from './desktop.mjs'
import { until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const out = process.argv.find((one) => one.startsWith('--out='))?.slice(6) ?? join(root, 'dist', 'shots', 'right-person')
mkdirSync(out, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startDesktop({ desktopArgs: ['--lang', 'fr'] })
const { desk } = r
try {
  await desk.signIn('Bureau')
  await desk.click({ id: 'flc-skip' }, 5000).catch(() => undefined)
  const [nina, yan] = [await r.person('Nina', undefined, { stay: true }), await r.person('Yan', undefined, { stay: true })]
  const me = (await desk.state()).home_me
  for (const one of [nina, yan]) {
    await one.page.evaluate(() => window.__rooftop.home.add('Bureau'))
    await desk.click({ id: 'rail-dm' })
    await desk.click((n) => n.element?.startsWith('acc-'))
    await until(() => one.page.evaluate((id) => window.__rooftop.home.friends.has(id), me))
  }
  check('Nina and Yan are friends of the desktop', (await desk.state()).friends.length >= 2)

  /** The app's window on its screen, to turn a place of the app into one of the mouse. */
  const xdo = (...args) => execFileSync('xdotool', args, { env: { PATH: process.env.PATH, DISPLAY: desk.display }, encoding: 'utf8' })
  const windows = xdo('search', '--onlyvisible', '--name', '.').trim().split('\n').map((id) => Object.fromEntries(xdo('getwindowgeometry', '--shell', id).trim().split('\n').map((l) => l.split('=')).map(([k, v]) => [k, Number(v)])))
  const { X: left, Y: top } = windows.toSorted((a, b) => b.WIDTH - a.WIDTH)[0]
  const press = async (match, at = ({ x, y, width, height }) => [x + width / 2, y + height / 2]) => {
    const node = await desk.find(match)
    if (!node?.bounds) throw new Error(`nothing to press for ${JSON.stringify(match)}`)
    const [x, y] = at(node.bounds)
    xdo('mousemove', String(Math.round(left + x)), String(Math.round(top + y)), 'click', '1')
    await wait(300)
    return node
  }
  /** What someone in a browser has got from the desktop. */
  const got = (one) => one.page.evaluate((id) => window.__rooftop.home.talk(id).notes.filter((n) => n.from === id).map(({ text, files }) => ({ text, files: (files ?? []).map((f) => f.name) })), me)
  const has = (one, text, ms = 8000) => until(async () => (await got(one)).some((n) => n.text === text), ms)
  const never = async (one, text) => !(await got(one)).some((n) => n.text.includes(text))
  const says = (one, text) => one.page.evaluate(([to, words]) => window.__rooftop.home.say(to, words), [me, text])
  const bubbleOf = (name) => (n) => n.label === `Bulle de ${name}`
  const windowOf = (name) => (n) => n.label === `Conversation avec ${name}`
  const inWindow = async (name, id) => {
    const { x, y, width, height } = (await desk.find(windowOf(name))).bounds
    return (n) => n.element === id && n.bounds && n.bounds.x >= x - 1 && n.bounds.y >= y - 1 && n.bounds.x + n.bounds.width <= x + width + 1 && n.bounds.y + n.bounds.height <= y + height + 1
  }
  const shot = async (name) => { await wait(300); desk.shot(join(out, `${name}.png`)) }

  // 1. Yan is on screen in Messages, Nina in a small window: words typed there go to her.
  await desk.click((n) => n.element?.startsWith('cb-f-') && n.label.includes('Yan'))
  await desk.until((s) => s.view === 'dm')
  await says(nina, 'coucou de Nina')
  await press(bubbleOf('Nina'))
  check('her window is open over the conversation with Yan', !!(await desk.find(windowOf('Nina'))) && (await desk.state()).view === 'dm')
  await press(await inWindow('Nina', 'say-composer-box'))
  desk.type('pour Nina, dans sa bulle')
  await shot('1-bulle')
  desk.key('Return')
  check('typed in the window of Nina while Messages shows Yan: Nina has it', !!(await has(nina, 'pour Nina, dans sa bulle')))
  await wait(500)
  check('and Yan has nothing', await never(yan, 'pour Nina'), JSON.stringify(await got(yan)))

  // Messages again, by a press in its own bar.
  await press((n) => n.element === 'say-composer-box' && n.bounds?.width > 400)
  desk.type('pour Yan, dans Messages')
  desk.key('Return')
  check('typed in Messages, her window still open: Yan has it', !!(await has(yan, 'pour Yan, dans Messages')) && await never(nina, 'pour Yan'))

  // 2. A file put in her window.
  const file = join(mkdtempSync(join(tmpdir(), 'rooftop-right-')), 'pour-nina.txt')
  writeFileSync(file, 'un fichier pour Nina')
  await press(await inWindow('Nina', 'say-composer-box'))
  // The path cut, then pasted: a file, as in tests/desktop-upload-states.mjs.
  desk.type(file); desk.key('ctrl+a'); desk.key('ctrl+x'); await wait(300); desk.key('ctrl+v')
  // Its card, once the file is read, opened: it is her window's.
  const card = await inWindow('Nina', 'staged-edit')
  await until(() => desk.find(card), 10_000)
  await press(card)
  await shot('2-fichier')
  await press(await inWindow('Nina', 'say-composer-box'))
  desk.key('Return')
  check('a file put in her window: Nina has it', !!(await until(async () => (await got(nina)).some((n) => n.files.includes('pour-nina.txt')), 10_000)), JSON.stringify((await got(nina)).at(-1)))
  check('and Yan does not', !(await got(yan)).some((n) => n.files.length))

  // 3. The first line of a message, pressed: one answers the one who wrote it.
  await press((n) => n.element?.startsWith('dm-dock-close-'))
  await desk.cardsGone()
  await says(nina, 'tu réponds ?')
  const tip = await press({ id: 'dm-dock-tip' }, ({ x, y, height }) => [x + 30, y + height / 2])
  check('the first line of her message is shown', tip.label === 'Aperçu du message de Nina', tip.label)
  check('pressed, it opens her window', !!(await desk.find(windowOf('Nina'))))
  desk.type('oui, pour Nina seule')
  await shot('3-apercu')
  desk.key('Return')
  check('the answer typed at once goes to Nina', !!(await has(nina, 'oui, pour Nina seule')))
  check('and not to Yan, in Messages behind', await never(yan, 'Nina seule'))

  // 4. A draft waits in her window; Enter in the search of the settings sends nothing.
  desk.type('brouillon pour Nina')
  const counts = async () => [(await got(nina)).length, (await got(yan)).length].join()
  const before = await counts()
  await press({ id: 'udock-settings' })
  await desk.until((s) => s.view === 'settings')
  // The field has no node in the screen reader's tree: the mouse goes to where it is drawn, over the first title.
  const found = async () => (await desk.nodes()).map((n) => n.label).join('|')
  const all = await found()
  xdo('mousemove', String(left + 700), String(top + 74), 'click', '1')
  await wait(300)
  desk.type('micro')
  await wait(500)
  check('the words typed are in the search: the page shows what it found', (await found()) !== all)
  await shot('4-recherche-parametres')
  desk.key('Return')
  await wait(1500)
  await shot('4-apres-entree')
  check('Enter in the search of the settings: nothing left', (await counts()) === before, `${before} then ${await counts()}`)
  desk.key('Escape'); desk.key('Escape')
  await desk.until((s) => s.view !== 'settings', 5000)
  await shot('5-brouillon-garde')
  await press(await inWindow('Nina', 'say-composer-box'))
  desk.key('Return')
  check('the draft had stayed whole in her window: it goes to her, by Enter in her bar', !!(await has(nina, 'brouillon pour Nina')), JSON.stringify((await got(nina)).at(-1)))
  check('Yan has had one message in all', (await got(yan)).length === 1, JSON.stringify(await got(yan)))
  check('no error in the pages', !nina.errors.length && !yan.errors.length, [...nina.errors, ...yan.errors].join(' | '))
} catch (error) {
  desk.shot(join(out, 'stopped.png'))
  check('the story goes to its end', false, String(error?.stack ?? error))
} finally { await r.close() }
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed')
process.exit(failures.length ? 1 : 0)
