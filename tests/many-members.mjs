// A server with thousands of members opens as fast as a small one: its list builds the rows one is about to see.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const MANY = 2000

const r = await startRooftop()
try {
  const ana = await r.person('Ana', { width: 1440, height: 900 }, { context: (c) => c.addInitScript(() => { window.__sockets = []; const W = window.WebSocket; window.WebSocket = class extends W { constructor(...a) { super(...a); window.__sockets.push(this) } } }) })
  await r.openChat(ana)
  const { page } = ana
  if (!(await page.isVisible('#memberspanel'))) await page.click('#membersbtn')
  await page.waitForSelector('#memberspanel .mp-row')
  const rows = () => page.evaluate(() => document.querySelectorAll('#memberspanel .mp-row').length)
  /** Changes the members, then has the window painted, and says how long that held the page. */
  const paint = (change) => page.evaluate(async ([change, many]) => {
    const { net } = window.__rooftop
    const me = net.members.get(net.me)
    if (change === 'many') for (let i = 0; i < many; i++) net.members.set(`many${i}`, { ...me, id: `many${i}`, name: `Member ${String(i).padStart(4, '0')}`, admin: false, online: false, voice: undefined, roleIds: [] })
    else net.members.get('many0').mood = 'hello'
    const list = document.querySelector('#memberspanel'), first = list.querySelector('.mp-row')
    const start = performance.now()
    // Servers put in another order in another tab: the whole window is painted.
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    while (first.isConnected && performance.now() - start < 15000) await new Promise((done) => requestAnimationFrame(done))
    list.getBoundingClientRect()
    return first.isConnected ? -1 : Math.round(performance.now() - start)
  }, [change, MANY])

  const took = await paint('many')
  check('the list was painted with everyone in its count', took >= 0 && /2000/.test(await page.textContent('#memberspanel .mp-sec:nth-of-type(2) .mp-cat')), `${took} ms`)
  check('only the rows about to be seen are built', (await rows()) <= 200, `${await rows()} rows`)
  const tall = await page.evaluate(() => document.querySelector('#memberspanel').scrollHeight)
  check('the scrollbar says how long the list is', tall > MANY * 44, `${tall} px`)

  await page.evaluate(() => { document.querySelector('#memberspanel').scrollTop = 3000 })
  await wait(400)
  const shown = () => page.evaluate(() => { const box = document.querySelector('#memberspanel').getBoundingClientRect(); return document.elementFromPoint(box.x + 40, box.y + 300)?.closest('.mp-row')?.dataset.id })
  const there = await shown()
  check('scrolling shows the next ones', !!there, there)
  const again = await paint('one')
  await wait(200)
  check('someone changing does not move the list', again >= 0 && (await shown()) === there, `${await shown()}, ${again} ms`)

  await page.evaluate(() => { const list = document.querySelector('#memberspanel'); list.scrollTop = list.scrollHeight })
  const last = `[data-id="many${MANY - 1}"]`
  check('a jump to the end reaches the last one', !!(await until(() => page.isVisible(`#memberspanel ${last}`), 15000)))
  check('everyone is there once', (await page.evaluate(() => new Set([...document.querySelectorAll('#memberspanel .mp-row')].map((one) => one.dataset.id)).size)) === (await rows()) && (await rows()) === MANY + 1, `${await rows()} rows`)
  // A server that restarts has everyone back within a second, each told by a message of its own.
  const back = await page.evaluate(async () => {
    const { net } = window.__rooftop, name = document.querySelector('#servername')
    let hub = null
    for (const w of window.__sockets.filter((w) => w.readyState === 1 && typeof w.onmessage === 'function')) {
      const before = net.members.size
      w.onmessage(new MessageEvent('message', { data: JSON.stringify({ t: 'member', member: { ...net.members.get('many0'), id: 'probe' } }) }))
      await new Promise((done) => setTimeout(done, 300))
      if (net.members.size > before) { hub = w; break }
    }
    if (!hub) return null
    // Each drawing of the window writes the class of the server's name once.
    let drawn = 0
    const seen = new MutationObserver((all) => { drawn += all.length })
    seen.observe(name, { attributes: true, attributeFilter: ['class'] })
    // The server does not wait for the page: a page that is late finds them in line.
    await Promise.all(Array.from({ length: 100 }, (_, i) => new Promise((done) => setTimeout(() => {
      hub.onmessage(new MessageEvent('message', { data: JSON.stringify({ t: 'member', member: { ...net.members.get(`many${i + 1}`), online: true } }) }))
      done()
    }, i * 10))))
    await new Promise((done) => setTimeout(done, 500))
    seen.disconnect()
    return { drawn, counts: [...document.querySelectorAll('#memberspanel .mp-cat')].map((one) => one.textContent).join(' ') }
  })
  check('a hundred people back at once are not a hundred drawings', !!back && back.drawn > 0 && back.drawn <= 40, `${back?.drawn} drawings`)
  check('and the last of them shows', !!back && /\b10[0-2]\b/.test(back.counts), back?.counts)
  check('no error in the page', ana.errors.length === 0, ana.errors.join(' | '))
} finally { await r.close() }
if (failures.length) { console.error(`\n${failures.length} failed`); process.exit(1) }
console.log('\nall good')
