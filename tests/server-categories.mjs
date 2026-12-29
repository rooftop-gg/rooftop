// A new server's first categories, in real browsers: « Salons texte » and « Salons vocaux » for who makes it in French,
// « Text channels » and « Voice channels » in English; an admin drags one above the other and everyone sees the new
// order, a member cannot drag. Throwaway server and accounts, Chromium without GPU.
import { startRooftop, until } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startRooftop()
try {
  const ayk = await r.person('Ayk')
  const kai = await r.person('Kai', undefined, { locale: 'en-US' })
  const bob = await r.person('Bob')
  const dan = await r.person('Dan')

  /** A server made from the « + » of the rail. */
  const make = async (one, name) => {
    await one.page.click('#spacerail .sr-add')
    await one.page.fill('#addspacemodal #asm-name', name)
    await one.page.locator('#addspacemodal .asm-opt', { hasText: /Public/ }).click()
    await one.page.click('#addspacemodal .asm-submit')
    await until(() => one.page.evaluate((n) => window.__rooftop.net.status === 'online' && window.__rooftop.net.info?.name === n, name), 15_000)
    return one.page.evaluate(() => window.__rooftop.net.base)
  }
  const shown = (one) => one.page.evaluate(() => [...document.querySelectorAll('#contactbook .cb-cat[data-cb-cat] .cb-cat-toggle')].map((one) => one.textContent.trim()))
  const kept = (one) => one.page.evaluate(() => [...window.__rooftop.net.categories].sort((a, b) => a.position - b.position).map((one) => one.name))

  const fr = await make(ayk, 'Taverne')
  check('in French: « Salons texte » then « Salons vocaux »', !!(await until(async () => JSON.stringify(await shown(ayk)) === JSON.stringify(['Salons texte', 'Salons vocaux']))), JSON.stringify(await shown(ayk)))
  check('the server keeps them so', JSON.stringify(await kept(ayk)) === JSON.stringify(['Salons texte', 'Salons vocaux']), JSON.stringify(await kept(ayk)))
  await make(kai, 'Tavern')
  check('in English: « Text channels » then « Voice channels »', !!(await until(async () => JSON.stringify(await shown(kai)) === JSON.stringify(['Text channels', 'Voice channels']))), JSON.stringify(await shown(kai)))
  check('the server keeps them so', JSON.stringify(await kept(kai)) === JSON.stringify(['Text channels', 'Voice channels']), JSON.stringify(await kept(kai)))

  // Bob admin of Taverne, Dan a member.
  for (const one of [bob, dan]) {
    await one.page.evaluate((b) => window.__rooftop.openSpace(b), fr)
    await until(() => one.page.evaluate((b) => window.__rooftop.net.status === 'online' && window.__rooftop.net.base.replace(/\/$/, '') === b.replace(/\/$/, '') && !!window.__rooftop.net.me, fr), 15_000)
  }
  const bobId = await bob.page.evaluate(() => window.__rooftop.net.me)
  await ayk.page.evaluate((m) => window.__rooftop.net.send({ t: 'role', op: 'assign', member: m, roleIds: ['admin'] }), bobId)
  check('Bob is admin', !!(await until(() => bob.page.evaluate((m) => window.__rooftop.net.members.get(m)?.roleIds?.includes('admin'), bobId))))
  check('Dan sees the same two', !!(await until(async () => JSON.stringify(await shown(dan)) === JSON.stringify(['Salons texte', 'Salons vocaux']))))
  check('Dan cannot drag them', !(await dan.page.evaluate(() => [...document.querySelectorAll('#contactbook .cb-cat[data-cb-cat]')].some((one) => one.draggable))))

  // Bob drags « Salons vocaux » above « Salons texte ».
  const voice = bob.page.locator('#contactbook .cb-cat[data-cb-cat]', { hasText: 'Salons vocaux' })
  const text = bob.page.locator('#contactbook .cb-cat[data-cb-cat]', { hasText: 'Salons texte' })
  await until(() => voice.evaluate((one) => one.draggable))
  await voice.dragTo(text, { targetPosition: { x: 20, y: 2 } })
  const flipped = JSON.stringify(['Salons vocaux', 'Salons texte'])
  check('the admin\'s list shows the new order', !!(await until(async () => JSON.stringify(await shown(bob)) === flipped)), JSON.stringify(await shown(bob)))
  check('Ayk and Dan see it too', !!(await until(async () => JSON.stringify(await shown(ayk)) === flipped && JSON.stringify(await shown(dan)) === flipped)), `${JSON.stringify(await shown(ayk))} ${JSON.stringify(await shown(dan))}`)
  check('the server keeps the new order', JSON.stringify(await kept(dan)) === flipped, JSON.stringify(await kept(dan)))

  const loopback = /loopback/
  const errors = [ayk, kai, bob, dan].flatMap((one) => one.errors.filter((e) => !loopback.test(e)).map((e) => `${one.name}: ${e}`))
  check('no page error', !errors.length, errors.join(' | '))
} catch (error) {
  check('ran to the end', false, error.stack)
} finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED` : '\nall ok')
process.exit(failures.length ? 1 : 0)
