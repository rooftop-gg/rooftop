// A long conversation on screen: one more line has the browser work out a few elements, not every line already there.
// And what the page shows with no conversation open stays right, however fast one comes and goes.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const MANY = 600

const r = await startRooftop({ serverEnv: { ROOFTOP_SAFETY_DISABLED: '1' } })
try {
  const ana = await r.person('Ana', { width: 1440, height: 900 })
  const theo = await r.person('Theo', { width: 1440, height: 900 })
  await r.befriend(ana, theo)
  const { page } = ana
  await r.openChat(ana)

  await page.evaluate(async (many) => {
    const { net } = window.__rooftop, channel = net.channels.find((c) => c.kind === 'text').id
    window.__channel = channel
    net.log(channel).messages = Array.from({ length: many }, (_, i) => ({ id: i + 1, channel, author: `someone${i % 7}`, name: `Someone ${i % 7}`, text: `Line ${i}`, at: 1798700000000 + i * 1000 }))
    net.say(channel, 'the first of mine')
  }, MANY)
  await until(() => page.evaluate((many) => document.querySelectorAll('#lines > p').length > many, MANY))
  await wait(600)

  /** How many elements the browser works out again while `change` happens. */
  const cdp = await page.context().newCDPSession(page)
  const workedOut = async (change) => {
    let count = 0
    const add = ({ value }) => { for (const e of value) if (e.name === 'UpdateLayoutTree') count += e.args?.elementCount ?? 0 }
    cdp.on('Tracing.dataCollected', add)
    await cdp.send('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReportEvents' })
    await change(); await wait(400)
    const over = new Promise((done) => cdp.once('Tracing.tracingComplete', done))
    await cdp.send('Tracing.end'); await over
    cdp.off('Tracing.dataCollected', add)
    return count
  }
  const all = await page.evaluate(() => document.querySelectorAll('#lines *').length)
  // Nothing else on the page: one line put under the others, as paintThread does.
  const one = await workedOut(() => page.evaluate(() => { const box = document.querySelector('#lines'); box.append(box.lastElementChild.cloneNode(true)) }))
  check('one more line does not have all the others worked out again', one > 0 && one < all / 4, `${one} elements, ${all} in the lines`)

  /** What fills the place of a conversation: its own screen, or the conversation. Never both, never none. */
  const shown = () => page.evaluate(() => {
    const up = (q) => document.querySelector(q).checkVisibility()
    return `${up('#dmnone') ? 'nothing open' : ''}${up('#say') && up('.talkhead') ? 'a conversation' : ''}`
  })
  const paintOnce = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  await page.click('#spacerail .sr-dm')
  await until(async () => (await shown()) !== '')
  check('with no conversation open, its own screen alone', !!(await until(async () => (await shown()) === 'nothing open', 5000)), await shown())
  await page.locator('#dmnone .dn-tabs button[data-filter=all]').click()
  await page.locator('#dmnone .dn-list').getByText('Theo', { exact: true }).first().click()
  check('a conversation opened: it takes the whole place', !!(await until(async () => (await shown()) === 'a conversation', 5000)), await shown())

  // Bad timing: closed while a line comes from the other side.
  await theo.page.evaluate((id) => window.__rooftop.home.say(id, 'are you there?'), ana.id)
  await page.goBack()
  await paintOnce(); await wait(500)
  check('closed while a line comes: its own screen alone', (await shown()) === 'nothing open', await shown())

  // A rare case: the window made small while nothing is open, then wide again.
  await page.setViewportSize({ width: 390, height: 844 }); await wait(500)
  check('made small: the screen of a wide window is gone', !(await page.isVisible('#dmnone')))
  await page.setViewportSize({ width: 1440, height: 900 }); await wait(500)
  check('wide again: one screen, not two', ['nothing open', 'a conversation'].includes(await shown()), await shown())

  check('no page error', ana.errors.length === 0, ana.errors.slice(0, 3).join(' | '))
} catch (e) { failures.push('run'); console.log('FAIL', e.stack) } finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED` : '\nall good')
process.exit(failures.length ? 1 : 0)
