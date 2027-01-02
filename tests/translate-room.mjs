// A room translated as a whole asks for its last 20 messages, not for its whole history, and its answers are drawn
// together: it used to ask again inside each drawing, and a long room froze the page for seconds.
import { startRooftop, until, wait } from './harness.mjs'

const LIMIT = 20
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

// The translation is offered, and every answer comes from here: nothing is asked outside.
const r = await startRooftop({ serverEnv: { ROOFTOP_SAFETY_DISABLED: '1', ROOFTOP_TRANSLATE_URL: 'http://127.0.0.1:9/v1', ROOFTOP_TRANSLATE_MODEL: 'none' } })
try {
  const ana = await r.person('Ana', { width: 1440, height: 900 }, {
    context: (c) => c.addInitScript(() => { window.__ws = []; const W = window.WebSocket; window.WebSocket = class extends W { constructor(...a) { super(...a); window.__ws.push(this) } } }),
  })
  const { page } = ana
  await r.openChat(ana)
  let asked = [], holding = [], hold = false, refuse = false
  await page.route('**/api/translate', async (route) => {
    const { text } = JSON.parse(route.request().postData())
    asked.push(Number(/\d+/.exec(text)[0]))
    if (hold) await new Promise((go) => holding.push(go))
    else await wait(40 * (asked.length % LIMIT))
    await route.fulfill(refuse
      ? { status: 502, contentType: 'application/json', body: '{"error":"upstream"}' }
      : { status: 200, contentType: 'application/json', body: JSON.stringify({ text: `Translated ${text}`, targetLang: 'en', cached: false }) })
  })
  const release = () => { hold = false; for (const go of holding.splice(0)) go() }

  // Words come as the server sends them.
  await page.evaluate(async () => {
    const { net } = window.__rooftop
    const bob = { ...net.members.get(net.me), id: 'bob', name: 'Bob', admin: false }
    window.__say = (m) => window.__line.onmessage(new MessageEvent('message', { data: JSON.stringify(m) }))
    for (const one of window.__ws.filter((w) => w.readyState === 1 && typeof w.onmessage === 'function')) {
      window.__line = one
      window.__say({ t: 'member', member: bob })
      await new Promise((done) => setTimeout(done, 60))
      if (net.members.has('bob')) break
    }
    const channel = net.channels.find((c) => c.kind === 'text').id
    window.__said = (id, more = '') => ({ id, channel, author: 'bob', name: 'Bob', text: `Hola amigos, frase ${id}${more}`, at: 1798700000000 + id * 1000 })
    window.__history = (from, size) => window.__say({ t: 'history', channel, more: false, messages: Array.from({ length: size }, (_, i) => window.__said(from + i)) })
    window.__comes = (id) => window.__say({ t: 'message', message: window.__said(id) })
    window.__edited = (id, more) => window.__say({ t: 'edited', channel, message: { ...window.__said(id, more), edited: Date.now() } })
    document.querySelector('#lines').addEventListener('painted', () => { window.__drawn += 1 })
  })
  const FIRST = 1001, SIZE = 300, LAST = FIRST + SIZE - 1
  await page.evaluate(([from, size]) => window.__history(from, size), [FIRST, SIZE])
  await until(() => page.evaluate((n) => document.querySelectorAll('#lines > p').length >= n, SIZE), 8000)
  await wait(500)
  const toggle = () => page.evaluate(() => { window.__drawn = 0; document.querySelector('#roomtranslate').click(); return window.__drawn })
  const shown = () => page.evaluate(() => [...document.querySelectorAll('#lines > p')].filter((p) => p.querySelector('.msg-tr-box')).map((p) => Number(p.dataset.message)))
  /** Until nothing more is asked or drawn. */
  const settled = async () => { let was = ''; await until(async () => { const now = `${asked.length} ${await page.evaluate(() => window.__drawn)}`; const same = now === was; was = now; await wait(450); return same }, 9000) }

  const drawnByThePress = await toggle()
  check('the press draws the lines once or twice, not once for each message', drawnByThePress <= 2, `${drawnByThePress} drawings`)
  await settled()
  const drawn = await page.evaluate(() => window.__drawn)
  check('the last 20 messages are asked for, not the whole history', asked.length === LIMIT && Math.min(...asked) === LAST - LIMIT + 1, `${asked.length} asked, the oldest ${Math.min(...asked)} of ${FIRST} to ${LAST}`)
  check('and all 20 are shown translated', (await shown()).length === LIMIT, `${(await shown()).length} shown`)
  check('their answers are drawn together', drawn <= LIMIT, `${drawn} drawings for ${asked.length} answers`)

  asked = []
  await page.evaluate((id) => window.__comes(id), LAST + 1)
  await settled()
  check('a message that comes is translated, alone', asked.join() === String(LAST + 1) && (await shown()).includes(LAST + 1), `asked ${asked.join()}`)

  // Bad timing: others come, one is rewritten and the translation is stopped and started, all while answers are on their way.
  asked = []
  hold = true
  for (let i = 2; i <= 4; i++) await page.evaluate((id) => window.__comes(id), LAST + i)
  await until(async () => asked.length >= 3, 3000)
  await toggle(); await toggle()
  await page.evaluate((id) => window.__edited(id, ' corregida'), LAST + 3)
  await wait(300)
  release()
  await settled()
  const count = (id) => asked.filter((one) => one === id).length
  check('stopped and started while waiting: nothing is asked twice, nothing older', count(LAST + 2) === 1 && count(LAST + 4) === 1 && Math.min(...asked) > LAST, `asked ${asked.join()}`)
  const rewritten = await page.evaluate((id) => document.querySelector(`#lines > p[data-message="${id}"] .msg-tr-box`)?.textContent ?? '', LAST + 3)
  check('rewritten while waiting: its new words are the ones translated', rewritten.includes('corregida'), rewritten.slice(0, 80))

  // An older one, by hand.
  asked = []
  const old = LAST - 60
  await page.evaluate((id) => document.querySelector(`#lines > p[data-message="${id}"]`).scrollIntoView({ block: 'center' }), old)
  await wait(300)
  await page.hover(`#lines > p[data-message="${old}"] .msgtext`)
  await page.locator('[data-translate-line]:visible').first().click({ timeout: 5000 })
  await until(async () => (await shown()).includes(old), 3000)
  check('an older message is still translated by hand', asked.join() === String(old) && (await shown()).includes(old), `asked ${asked.join()}`)

  // Rare case: the translator is down.
  asked = []; refuse = true
  await page.evaluate((id) => window.__comes(id), LAST + 5)
  await settled()
  await page.evaluate((id) => window.__comes(id), LAST + 6)
  await settled()
  check('the translator is down: each message is asked for once, and nothing older', asked.join() === `${LAST + 5},${LAST + 6}`, `asked ${asked.slice(0, 30).join()}`)
  // The browser writes each refused request in its console: that one is ours.
  const errors = ana.errors.filter((one) => !/502/.test(one))
  check('no error on the page', errors.length === 0, errors.slice(0, 2).join(' | '))
} catch (error) {
  check('the test goes to its end', false, error.stack)
} finally { await r.close() }
console.log(failures.length ? `\n${failures.length} failed` : '\nall good')
process.exit(failures.length ? 1 : 0)
