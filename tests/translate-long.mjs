// A message too long to translate says so, as on desktop: its first 1,000 characters used to be translated alone, and
// shown as if they were the whole message. Two people, the real server and its limits, and a model that answers here.
import { createServer } from 'node:http'
import { startRooftop, until, wait } from './harness.mjs'

const MAX = 1000
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

let asked = [], holding = []
let hold = false
const model = createServer(async (req, res) => {
  const chunks = []
  for await (const one of req) chunks.push(one)
  const said = JSON.parse(Buffer.concat(chunks).toString('utf8')).messages[1].content
  const text = said.slice(said.indexOf('\n') + 1)
  asked.push(text)
  if (hold) await new Promise((go) => holding.push(go))
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ choices: [{ message: { content: `[tr] ${text}` } }] }))
})
await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve))

/** `size` characters exactly, whose last word says whether the end was read. */
const words = (name, size) => `${name} ${'hola amigos '.repeat(400)}`.slice(0, size - 4) + ' FIN'

const r = await startRooftop({ serverEnv: { ROOFTOP_TRANSLATE_URL: `http://127.0.0.1:${model.address().port}/v1/chat/completions`, ROOFTOP_TRANSLATE_MODEL: 'test', ROOFTOP_REBOOT_COUNTDOWN_SEC: '0' } })
try {
  const ana = await r.person('Ana', { width: 1440, height: 900 }), bob = await r.person('Bob', { width: 1440, height: 900 })
  await r.openChat(ana)
  const { page } = ana
  const says = async (text) => {
    await bob.page.evaluate((words) => { const { net } = window.__rooftop; net.say(net.channels.find((c) => c.kind === 'text').id, words) }, text)
    return until(() => page.evaluate((words) => { const { net } = window.__rooftop; return net.log(net.channels.find((c) => c.kind === 'text').id).messages.find((m) => m.id > 0 && m.text === words)?.id }, text))
  }
  const line = (id) => `#lines > p[data-message="${id}"]`
  const press = async (id) => {
    await page.locator(line(id)).scrollIntoViewIfNeeded()
    await page.hover(`${line(id)} .msgtext`)
    await page.locator('[data-translate-line]:visible').first().click({ timeout: 5000 })
  }
  const shown = (id) => page.evaluate((at) => document.querySelector(`${at} .msg-tr-box`)?.textContent ?? '', line(id))
  const notices = () => page.evaluate(() => [...document.querySelectorAll('#toaststack .notice-toast:not(.out) .notice-toast-text')].map((one) => one.textContent).filter((one) => one.includes('trop long')).length)
  const noticesGone = () => until(async () => (await notices()) === 0, 8000)

  const long = await says(words('largo', 2400))
  await press(long)
  await wait(900)
  check('too long: the reader is told', (await notices()) === 1, `${await notices()} notices`)
  check('too long: its beginning is not shown as its translation', (await shown(long)) === '', `${(await shown(long)).length} characters shown`)
  check('too long: nothing is asked of the model', asked.length === 0, `${asked.map((one) => one.length).join()} characters asked`)
  await press(long); await press(long)
  await wait(300)
  check('pressed again: told once, not three times', (await notices()) === 1, `${await notices()} notices`)
  await noticesGone()

  // The limit itself.
  asked = []
  const last = await says(words('justo', MAX)), over = await says(words('sobra', MAX + 1))
  await press(last)
  await until(async () => (await shown(last)).includes('FIN'), 4000)
  check('1,000 characters are translated to the last word', (await shown(last)).includes('FIN') && asked[0]?.length === MAX, `${asked[0]?.length} asked`)
  await press(over)
  await wait(700)
  check('one more is too many', (await notices()) === 1 && (await shown(over)) === '' && asked.length === 1)
  await noticesGone()

  // Bad timing: made longer by its author while its translation is on its way.
  asked = []; hold = true
  const grows = await says('hola amigos, esto crece')
  await press(grows)
  await until(async () => asked.length === 1, 4000)
  const grown = words('crecido', 1800)
  await bob.page.evaluate(([id, text]) => { window.__rooftop.net.send({ t: 'edit', message: id, text }) }, [grows, grown])
  await until(() => page.evaluate((at) => document.querySelector(`${at} .msgtext`)?.textContent.includes('crecido'), line(grows)), 4000)
  hold = false
  for (const go of holding.splice(0)) go()
  await wait(900)
  check('made longer while it was translated: the old answer is not shown', (await shown(grows)) === '', (await shown(grows)).slice(0, 60))
  await press(grows)
  await wait(700)
  check('and its new words are too long', (await notices()) === 1 && (await shown(grows)) === '' && asked.length === 1)

  // The whole room translated, by itself: what is too long keeps its language, and its line says why.
  await noticesGone()
  asked = []
  const note = (id) => page.evaluate((at) => document.querySelector(`${at} .msg-tr-note`)?.textContent ?? '', line(id))
  const told = async (id) => (await note(id)).includes('trop long')
  const own = await page.evaluate((text) => { const { net } = window.__rooftop; net.say(net.channels.find((c) => c.kind === 'text').id, text); return text }, words('mio', 1500))
  const ownId = await until(() => page.evaluate((text) => { const { net } = window.__rooftop; return net.log(net.channels.find((c) => c.kind === 'text').id).messages.find((m) => m.id > 0 && m.text === text)?.id }, own))
  check('before the room is translated, no line says anything', !(await told(long)) && !(await told(over)))
  await page.click('#roomtranslate')
  await until(() => told(long), 4000)
  check('room translated: each message too long says so under its words', (await told(long)) && (await told(over)) && (await told(grows)), [await note(long), await note(over), await note(grows)].join(' | '))
  check('not under 1,000 characters, nor under one\'s own words', !(await told(last)) && !(await told(ownId)), [await note(last), await note(ownId)].join(' | '))
  check('no notice over the page, and nothing too long is asked', (await notices()) === 0 && asked.every((one) => one.length <= MAX), `${await notices()} notices, asked ${asked.map((one) => one.length).join()}`)
  const comes = await says(words('llega', 1200))
  await until(() => told(comes), 4000)
  check('one that comes while the room is translated says so too', await told(comes))

  // Bad timing: made longer while the room waits for its translation, then short again.
  asked = []; hold = true
  const edit = (id, text) => bob.page.evaluate(([message, words]) => { window.__rooftop.net.send({ t: 'edit', message, text: words }) }, [id, text])
  const moves = await says('hola amigos, esto cambia')
  await until(async () => asked.length === 1, 4000)
  await edit(moves, words('larguisimo', 1700))
  hold = false
  for (const go of holding.splice(0)) go()
  await until(() => told(moves), 4000)
  check('made longer while it was translated: its line says so, without the old answer', (await told(moves)) && (await shown(moves)) === '', `${await note(moves)} ${(await shown(moves)).slice(0, 40)}`)
  await edit(moves, 'hola amigos, corto otra vez')
  await until(async () => (await shown(moves)).includes('corto'), 4000)
  check('made short again: translated, and no longer said too long', (await shown(moves)).includes('corto') && !(await told(moves)), await note(moves))
  await page.click('#roomtranslate')
  await until(async () => !(await told(long)), 4000)
  check('room no longer translated: the lines say nothing more', !(await told(long)) && !(await told(comes)))

  // Rare case: a beginning kept by an earlier version of the page.
  await page.evaluate(([id, text, small, smallText]) => {
    const channel = window.__rooftop.net.channels.find((c) => c.kind === 'text').id
    const entry = (sourceText, said) => ({ sourceText, text: said, targetLang: 'fr', showOriginal: false })
    localStorage.setItem('rooftop.translatedMsgs', JSON.stringify([
      [`room:${channel}:${id}:fr`, entry(text, 'MITAD')], [`room:${channel}:${small}:fr`, entry(smallText, 'ENTERO')],
    ]))
  }, [long, words('largo', 2400), last, words('justo', MAX)])
  await page.goto(`${r.accounts.url}/app/?e2e=1`)
  await until(() => page.evaluate(() => window.__rooftop.net.status === 'online' && !!window.__rooftop.home.me))
  await r.openChat(ana)
  await until(() => page.evaluate((at) => !!document.querySelector(at), line(long)), 15_000)
  await until(async () => (await shown(last)) !== '', 4000)
  check('a beginning kept from before is forgotten, a whole one is kept', (await shown(long)) === '' && (await shown(last)).includes('ENTERO'), `long: "${(await shown(long)).slice(0, 30)}", whole: "${(await shown(last)).slice(0, 30)}"`)
  check('no error on the page', ana.errors.length === 0, ana.errors.slice(0, 2).join(' | '))
} catch (error) {
  check('the test goes to its end', false, error.stack)
} finally { await r.close(); model.close(); model.closeAllConnections() }
console.log(failures.length ? `\n${failures.length} failed` : '\nall good')
process.exit(failures.length ? 1 : 0)
