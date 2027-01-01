// Far down the members of a big server, someone changing builds the rows around the view again, not all those scrolled past;
// nothing moves under the eyes, and going back up finds everyone.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const MANY = 1200

const r = await startRooftop()
try {
  const ana = await r.person('Ana', { width: 1440, height: 900 })
  await r.openChat(ana)
  const { page } = ana
  if (!(await page.isVisible('#memberspanel'))) await page.click('#membersbtn')
  await page.waitForSelector('#memberspanel .mp-row')
  /** Changes the members, then has the whole window painted. */
  const paint = (change) => page.evaluate(async ([change, many]) => {
    const { net } = window.__rooftop
    const me = net.members.get(net.me)
    if (change === 'many') for (let i = 0; i < many; i++) net.members.set(`many${i}`, { ...me, id: `many${i}`, name: `Member ${String(i).padStart(4, '0')}`, admin: false, online: i < 300, voice: undefined, roleIds: [] })
    else net.members.get(change).mood = `hello ${Math.random()}`
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  }, [change, MANY])
  const rows = () => page.evaluate(() => document.querySelectorAll('#memberspanel .mp-row').length)
  /** Who is in the middle of the list, and where exactly. */
  const shown = () => page.evaluate(() => {
    const box = document.querySelector('#memberspanel').getBoundingClientRect()
    const row = document.elementFromPoint(box.x + 40, box.y + 400)?.closest('.mp-row')
    return row ? `${row.dataset.id} at ${row.getBoundingClientRect().top.toFixed(1)}` : ''
  })
  const scrollTo = (top) => page.evaluate((top) => { const list = document.querySelector('#memberspanel'); list.scrollTop = top < 0 ? list.scrollHeight : top }, top)

  await paint('many')
  await scrollTo(-1)
  check('the end of the list is reached', !!(await until(() => page.isVisible(`#memberspanel [data-id="many${MANY - 1}"]`), 15000)))
  await scrollTo(-1); await wait(300)
  const end = await shown()
  await paint('many0'); await wait(300)
  check('at the end, a change builds the rows around it, not the whole server', (await rows()) <= 220, `${await rows()} rows`)
  check('and nothing moves', !!end && (await shown()) === end, `${end}, then ${await shown()}`)

  await scrollTo(40000); await wait(500)
  const middle = await shown()
  check('a jump back up shows people, not a hole', !!middle, middle)
  await paint('many1'); await wait(300)
  check('a change there moves nothing either', (await shown()) === middle, `${middle}, then ${await shown()}`)

  // Up by half a window at a time, as a wheel does: no hole on the way, and everyone is met.
  const met = await page.evaluate(async () => {
    const list = document.querySelector('#memberspanel'), ids = new Set(); let holes = 0
    while (list.scrollTop > 0) {
      const box = list.getBoundingClientRect()
      if (!document.elementFromPoint(box.x + 40, box.y + 400)?.closest('.mp-row, .mp-sec')) holes++
      if (document.elementFromPoint(box.x + 40, box.y + 400)?.closest('.mp-rest')) holes++
      for (const row of list.querySelectorAll('.mp-row')) ids.add(row.dataset.id)
      list.scrollTop -= 450
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 20)))
    }
    await new Promise((done) => setTimeout(done, 300))
    for (const row of list.querySelectorAll('.mp-row')) ids.add(row.dataset.id)
    return { holes, first: !!list.querySelector('[data-id="many0"]'), met: [...ids].filter((id) => id.startsWith('many') && Number(id.slice(4)) < 800).length }
  })
  check('going up shows no hole', met.holes === 0, `${met.holes} holes`)
  check('and everyone above is there', met.first && met.met === 800, `${met.met} people`)

  await scrollTo(-1); await until(() => page.isVisible(`#memberspanel [data-id="many${MANY - 1}"]`), 15000)
  await paint('many2'); await scrollTo(0); await wait(400)
  check('a jump to the top shows the first ones', await page.isVisible('#memberspanel [data-id="many0"]'))
  check('no error in the page', ana.errors.length === 0, ana.errors.join(' | '))
} finally { await r.close() }
if (failures.length) { console.error(`\n${failures.length} failed`); process.exit(1) }
console.log('\nall good')
