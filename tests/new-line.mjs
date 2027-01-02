// Back in a room already opened, « New » stands over the first new line one can read, whatever came first after where
// one had stopped: words, a pin, someone ignored. And the room opens there, not at the bottom.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startRooftop({ serverEnv: { ROOFTOP_SAFETY_DISABLED: '1', ROOFTOP_REBOOT_COUNTDOWN_SEC: '0' } })
try {
  // Ana has the server, so she may pin. Bob is the one who goes away and comes back.
  const ana = await r.person('Ana'), bob = await r.person('Bob'), cleo = await r.person('Cleo'), { page } = bob
  await ana.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Aside', kind: 'text' }))
  await until(() => page.evaluate(() => window.__rooftop.net.channels.some((c) => c.kind === 'text' && c.name === 'Aside')), 8000)
  const lobby = await page.evaluate(() => window.__rooftop.net.channels.find((c) => c.kind === 'text' && c.name === 'Lobby').id)
  for (const one of [ana, bob, cleo]) await r.openChat(one, 'Lobby')
  const log = () => page.evaluate((id) => window.__rooftop.net.log(id).messages.map((m) => ({ id: m.id, text: m.text, pin: m.event?.kind === 'pin' })), lobby)
  /** Written by one of them, and here for Bob. Not faster than the server lets one write. */
  const say = async (one, text) => {
    await one.page.evaluate(([id, text]) => window.__rooftop.net.say(id, text), [lobby, text])
    const here = await until(async () => (await log()).find((m) => m.text === text), 8000)
    if (!here) check(`« ${text} » arrives`, false)
    await wait(160); return here?.id
  }
  const pin = async (id) => {
    const had = (await log()).filter((m) => m.pin).length
    await ana.page.evaluate(([channel, id]) => window.__rooftop.net.send({ t: 'roomcfg', channel, pin: id }), [lobby, id])
    if (!await until(async () => (await log()).filter((m) => m.pin).length > had, 5000)) check('the pin is written in the room', false)
  }
  /** What stands right under « New »: a message's words, « pin », « ~ » for a quiet line, or nothing at all. */
  const under = () => page.evaluate(() => {
    const marks = document.querySelectorAll('#lines > .newsince'), next = marks[0]?.nextElementSibling
    if (marks.length !== 1) return marks.length ? 'several' : 'nothing'
    return next.classList.contains('blockedline') ? '~' : next.classList.contains('sysline') ? 'pin' : next.querySelector('.msgtext')?.textContent ?? next.className
  })
  const reads = async (name, words) => { await until(async () => (await under()) === words, 3000); const now = await under(); check(name, now === words, now) }
  const away = async () => { await r.openChat(bob, 'Aside'); await wait(400) }
  const shown = (text) => until(() => page.evaluate((text) => [...document.querySelectorAll('#lines .msgtext')].some((p) => p.textContent === text), text), 8000)
  const back = async (last) => { await r.openChat(bob, 'Lobby'); if (last) await shown(last); await wait(300) }
  const cleoHere = await page.evaluate(() => [...window.__rooftop.net.members.values()].find((m) => m.name === 'Cleo').id)
  const ignore = async (on) => {
    await page.locator(`:is(.p, .mp-row)[data-id="${cleoHere}"]:visible`).first().click({ button: 'right', timeout: 5000 })
    await page.locator('#menu button', { hasText: on ? /^(Ignorer|Ignore)$/ : /(Ne plus ignorer|Stop ignoring)/ }).first().click({ timeout: 5000 })
  }

  const first = await say(ana, 'hello')
  await away(); await say(cleo, 'plain 1'); await say(ana, 'plain 2'); await back('plain 2')
  await reads('back in a room already opened: over the first new words', 'plain 1')
  const banner = await page.evaluate(() => document.querySelector('.newbar-go')?.textContent ?? 'none')
  check('and the banner counts them', /^2 /.test(banner), banner)
  await away(); await back()
  await reads('back again with nothing new: the old line is gone', 'nothing')
  check('and so is the banner', !(await page.isVisible('.newbar')))

  // Read on another device meanwhile.
  await away(); const seen = await say(cleo, 'read elsewhere')
  await page.evaluate(([id, upTo]) => window.__rooftop.net.markRead(id, upTo), [lobby, seen])
  await back('read elsewhere'); await reads('read on another device meanwhile: no line', 'nothing')

  // Someone pins a message, then people talk: more than one screen of it.
  await away(); await pin(first)
  for (let i = 1; i <= 40; i++) await say(i % 2 ? ana : cleo, `talk ${i}`)
  await back('talk 40')
  await reads('a pin first: over the pin', 'pin')
  const top = await page.evaluate(() => { const box = document.querySelector('#lines'), mark = box.querySelector('.newsince'); return mark ? Math.round(mark.getBoundingClientRect().top - box.getBoundingClientRect().top) : null })
  check('and the room opens there, not at the bottom', top !== null && top >= 0 && top < 300, `${top}px from the top`)

  // Left while reading higher up, and people went on: back to the line one was reading.
  const reading = () => page.evaluate(() => { const box = document.querySelector('#lines'), edge = box.getBoundingClientRect().top; return [...box.querySelectorAll(':scope > p[data-message]')].find((p) => p.getBoundingClientRect().bottom > edge + 4)?.dataset.message })
  await page.evaluate(() => { const box = document.querySelector('#lines'); box.dispatchEvent(new WheelEvent('wheel', { deltaY: 10, bubbles: true })); box.scrollTop = (box.scrollHeight - box.clientHeight) / 2 })
  await wait(500); let was = await reading()
  await say(cleo, 'under them'); await shown('under them'); await wait(200)
  check('reading higher up, someone writes: the line being read does not move', was !== undefined && await reading() === was, `${was} -> ${await reading()}`)
  was = await reading(); await away(); await say(ana, 'meanwhile'); await back('meanwhile')
  check('left while reading higher up: back to the same line', was !== undefined && await reading() === was, `${was} -> ${await reading()}`)
  await page.evaluate(() => { const box = document.querySelector('#lines'); box.dispatchEvent(new WheelEvent('wheel', { deltaY: 10, bubbles: true })); box.scrollTop = box.scrollHeight }); await wait(500)

  // Someone ignored wrote first: « New » is over the first words one can read.
  await ignore(true)
  await away(); await say(cleo, 'hidden 1'); await say(cleo, 'hidden 2'); await say(ana, 'seen 1'); await say(cleo, 'hidden 3'); await back('seen 1')
  await reads('someone ignored first: over the next one who is not', 'seen 1')
  // Bad timing: no longer ignored, then ignored again, while « New » is on screen. It follows, and never doubles.
  await ignore(false); await reads('no longer ignored: over their first words', 'hidden 1')
  await ignore(true); await reads('ignored again: back where it was', 'seen 1')

  // A rare case: nothing new that can be read.
  await away(); await say(cleo, 'hidden 4'); await back()
  await reads('only someone ignored: no line for what is not shown', 'nothing')
  await ignore(false)

  // One's own message marked as unread: as on the desktop app, over the next one from someone else.
  await away(); await back(); const own = await say(bob, 'mine'); await say(ana, 'after mine'); await shown('after mine')
  await page.locator(`#lines > p[data-message="${own}"] .msgtext`).click({ button: 'right' })
  await page.locator('#menu button', { hasText: /(non lu|unread)/i }).first().click({ timeout: 5000 })
  await reads('one\'s own message marked as unread: over the next one', 'after mine')
  check('no error on the page', bob.errors.length === 0, bob.errors.slice(0, 2).join(' | '))
} finally { await r.close() }
console.log(failures.length ? `\n${failures.length} failed: ${failures.join(', ')}` : '\nall good')
process.exit(failures.length ? 1 : 0)
