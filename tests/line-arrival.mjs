// A line that comes slides in, then is done: no animation is held on it. Held, each one costs the browser at every
// picture it draws, and a conversation left open freezes the page more with each message.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startRooftop({ serverEnv: { ROOFTOP_SAFETY_DISABLED: '1' } })
try {
  const ana = await r.person('Ana', { width: 1440, height: 900 }), { page } = ana
  await r.openChat(ana)
  const say = (text) => page.evaluate((text) => { const { net } = window.__rooftop; net.say(net.channels.find((c) => c.kind === 'text').id, text) }, text)
  const count = () => page.evaluate(() => document.querySelectorAll('#lines > p').length)
  const held = () => page.evaluate(() => document.querySelector('#lines').getAnimations({ subtree: true }).map((a) => a.animationName))
  await page.evaluate(() => { window.__slid = 0; document.querySelector('#lines').addEventListener('animationstart', (e) => { if (e.animationName === 'line') window.__slid++ }) })

  await say('the first'); await until(async () => (await count()) >= 1)
  await wait(500)
  const before = await count()
  await say('the second'); await until(async () => (await count()) > before)
  check('a line that comes still slides in', !!(await until(() => page.evaluate(() => window.__slid > 0), 3000)))
  await wait(600)
  check('once there, nothing is held on it', (await held()).length === 0, (await held()).join(' '))

  // Bad timing: each one comes while the one before is still sliding in.
  const from = await count()
  for (let i = 0; i < 8; i++) { await say(`quick ${i}`); await wait(60) }
  await until(async () => (await count()) >= from + 8)
  await wait(600)
  check('eight lines on each other\'s heels: nothing is held either', (await held()).length === 0, (await held()).join(' '))
  const look = await page.evaluate(() => [...document.querySelectorAll('#lines > p')].map((p) => { const s = getComputedStyle(p); return `${s.opacity} ${s.transform}` }))
  check('every line stands in its place, fully seen', look.every((one) => one === '1 none'), [...new Set(look)].join(', '))

  // A rare case: a line answered to flashes, then goes back to what it was; and a picture that has just loaded.
  await page.evaluate(() => {
    const line = document.querySelector('#lines > p:last-child'), picture = document.createElement('img')
    picture.className = 'pic pic-ready'; line.append(picture)
    line.classList.add('reply-flash'); setTimeout(() => line.classList.remove('reply-flash'), 100)
  })
  await wait(900)
  check('a line that flashed, and a picture that appeared: nothing is held', (await held()).length === 0, (await held()).join(' '))
  check('no error on the page', ana.errors.length === 0, ana.errors.slice(0, 2).join(' | '))
} finally { await r.close() }
console.log(failures.length ? `\n${failures.length} failed: ${failures.join(', ')}` : '\nall good')
process.exit(failures.length ? 1 : 0)
