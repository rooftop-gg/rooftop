// Ignoring or blocking someone whose words are on screen hides them at once, not at the next message, and brings them
// back as fast. While they are hidden, nothing new in the room means nothing drawn again.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startRooftop({ serverEnv: { ROOFTOP_SAFETY_DISABLED: '1' } })
try {
  const ana = await r.person('Ana'), bob = await r.person('Bob'), { page } = ana
  await r.openChat(ana); await r.openChat(bob)
  const write = (one, text) => one.page.evaluate((text) => { const { net } = window.__rooftop; net.say(net.channels.find((c) => c.kind === 'text').id, text) }, text)
  const say = async (one, text) => { await write(one, text); await until(() => page.evaluate((text) => { const { net } = window.__rooftop; return net.log(net.channels.find((c) => c.kind === 'text').id).messages.some((m) => m.text === text) }, text), 5000); await wait(200) }
  /** The lines as they are read: « ~ » for a quiet line. */
  const read = () => page.evaluate(() => [...document.querySelectorAll('#lines > p')].map((p) => (p.classList.contains('blockedline') ? '~' : /(bob|ana)\d/.exec(p.textContent)?.[0] ?? p.className)).join(' '))
  const reads = async (name, words, ms = 1500) => { await until(async () => (await read()) === words, ms); const now = await read(); check(name, now === words, now) }

  await say(bob, 'bob1'); await say(ana, 'ana1')
  for (const n of [2, 3, 4]) await say(bob, `bob${n}`)
  await say(ana, 'ana2')
  const all = 'bob1 ana1 bob2 bob3 bob4 ana2'
  await reads('everything is read at first', all)

  const bobHere = await page.evaluate(() => [...window.__rooftop.net.members.values()].find((m) => m.name === 'Bob').id)
  const menu = async (name) => {
    await page.locator(`:is(.p, .mp-row)[data-id="${bobHere}"]:visible`).first().click({ button: 'right', timeout: 5000 })
    await page.locator('#menu button', { hasText: name }).first().click({ timeout: 5000 })
  }
  await menu(/^(Ignorer|Ignore)$/)
  await reads('ignored: out of sight at once, several in a row as one quiet line', '~ ana1 ~ ana2')

  await say(ana, 'ana3')
  await reads('the others are still read', '~ ana1 ~ ana2 ana3')

  // Someone writes, then stops: the page is painted again, the lines have nothing new.
  await page.evaluate(() => {
    window.__put = 0
    new MutationObserver((all) => { for (const one of all) window.__put += one.addedNodes.length }).observe(document.querySelector('#lines'), { childList: true })
  })
  await bob.page.evaluate(() => { const { net } = window.__rooftop; net.writing(net.channels.find((c) => c.kind === 'text').id) })
  const wrote = await until(() => page.evaluate(() => { const { net } = window.__rooftop; return net.typing(net.channels.find((c) => c.kind === 'text').id).length > 0 }), 5000)
  await wait(400)
  const put = await page.evaluate(() => window.__put)
  check('someone writes: no line is put in the page again', !!wrote && put === 0, `${put} put in`)

  await menu(/(Ne plus ignorer|Stop ignoring)/)
  await reads('no longer ignored: back at once', `${all} ana3`)

  // Bad timing: ignored while their words are still coming.
  await Promise.all([write(bob, 'bob5'), menu(/^(Ignorer|Ignore)$/), write(bob, 'bob6')])
  await until(() => page.evaluate(() => { const { net } = window.__rooftop; return net.log(net.channels.find((c) => c.kind === 'text').id).messages.some((m) => m.text === 'bob6') }), 5000)
  await reads('ignored while they write: the late words are hidden too, in one quiet line', '~ ana1 ~ ana2 ana3 ~')
  await menu(/(Ne plus ignorer|Stop ignoring)/)
  await reads('and all of it comes back', `${all} ana3 bob5 bob6`)

  // Blocked: the server says so, and the lines follow without waiting for a message.
  const block = async (on) => {
    await page.evaluate(([id, on]) => window.__rooftop.home.block(id, on), [bob.id, on])
    await until(() => page.evaluate(([id, on]) => window.__rooftop.home.blocked.has(id) === on, [bob.id, on]), 5000)
  }
  await block(true)
  await reads('blocked: out of sight at once', '~ ana1 ~ ana2 ana3 ~')

  // A rare case: ignored on top of blocked, then only one of the two taken back.
  await menu(/^(Ignorer|Ignore)$/); await wait(200)
  await block(false); await wait(300)
  await reads('blocked and ignored, then only ignored: still hidden', '~ ana1 ~ ana2 ana3 ~')
  await menu(/(Ne plus ignorer|Stop ignoring)/)
  await reads('neither: everything is read again', `${all} ana3 bob5 bob6`)

  // Reading higher up in a long conversation: lines go above and below, the one being read stays where it is.
  await page.evaluate((bob) => {
    const { net } = window.__rooftop, channel = net.channels.find((c) => c.kind === 'text').id, last = net.log(channel).messages.at(-1), who = [bob, net.me, bob, 'someone']
    net.log(channel).messages = Array.from({ length: 160 }, (_, i) => ({ id: last.id - 160 + i, channel, author: who[i % 4], name: 'Someone', text: `Line ${i}`, at: last.at - (160 - i) * 1000 }))
    net.say(channel, 'ana4')
  }, bobHere)
  await until(() => page.evaluate(() => /ana4/.test(document.querySelector('#lines > p:last-child')?.textContent ?? '')), 5000); await wait(500)
  await page.evaluate(() => { const box = document.querySelector('#lines'); box.dispatchEvent(new WheelEvent('wheel', { deltaY: -10, bubbles: true })); box.scrollTop = (box.scrollHeight - box.clientHeight) / 2 })
  await wait(500)
  /** The first line on screen that is not Bob's: the one that must not move. */
  const first = () => page.evaluate((bob) => {
    const box = document.querySelector('#lines'), { net } = window.__rooftop, edge = box.getBoundingClientRect().top
    const theirs = new Set(net.log(net.channels.find((c) => c.kind === 'text').id).messages.filter((m) => m.author === bob).map((m) => String(m.id)))
    return [...box.querySelectorAll(':scope > p[data-message]')].find((p) => !theirs.has(p.dataset.message) && p.getBoundingClientRect().bottom > edge).dataset.message
  }, bobHere)
  const place = (id) => page.evaluate((id) => Math.round(document.querySelector(`#lines > p[data-message="${id}"]`).getBoundingClientRect().top), id)
  const quiet = () => page.evaluate(() => document.querySelectorAll('#lines > .blockedline').length)
  let line = await first(), was = await place(line)
  await menu(/^(Ignorer|Ignore)$/); await until(async () => (await quiet()) > 0, 1500); await wait(200)
  check('reading higher up: the line being read does not move', (await quiet()) > 0 && Math.abs(await place(line) - was) <= 2, `${was} -> ${await place(line)}, ${await quiet()} quiet lines`)
  line = await first(); was = await place(line)
  await menu(/(Ne plus ignorer|Stop ignoring)/); await until(async () => (await quiet()) === 0, 1500); await wait(200)
  check('nor when they are read again', (await quiet()) === 0 && Math.abs(await place(line) - was) <= 2, `${was} -> ${await place(line)}`)
  check('no error on the page', ana.errors.length === 0, ana.errors.slice(0, 2).join(' | '))
} finally { await r.close() }
console.log(failures.length ? `\n${failures.length} failed: ${failures.join(', ')}` : '\nall good')
process.exit(failures.length ? 1 : 0)
