// « Ajouter un serveur » on the desktop app: what a new account meets first, then what is behind the rail's « + ».
// One window: a voice room in one click, a server of one's own, an invitation or an address, the public servers.
import { startDesktop } from './desktop.mjs'
import { until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const r = await startDesktop()
const { desk } = r
try {
  // Nina has two public servers, one of them empty of anyone else.
  const nina = await r.person('Nina', undefined, { stay: true })
  for (const name of ['Atelier jeux', 'Guilde du Nord']) {
    await nina.page.click('#spacerail .sr-add')
    await nina.page.fill('#asm-name', name)
    await nina.page.locator('#addspacemodal .asm-opt').nth(1).click()
    await nina.page.click('#addspacemodal .asm-submit')
    await until(() => nina.page.evaluate((n) => window.__rooftop.net.info?.name === n, name), 10_000)
  }
  const shot = (name) => process.env.ROOFTOP_SHOTS && desk.shot(`${process.env.ROOFTOP_SHOTS}/${name}.png`)
  const has = async (id, ms = 4000) => !!(await desk.find({ id }, ms).catch(() => null))
  const place = (n) => n.element?.startsWith('add-space-place-') && n.label.includes('Atelier')
  const said = async () => (await desk.find({ id: 'add-space-error' }, 6000).catch(() => null))?.label ?? ''

  await desk.signIn('Bureau')
  check('a new account lands directly in the app with voice invite and Join/create server, no blocking modal', await has('messages-empty-quick-voice', 8000) && await has('messages-empty-add-server', 4000) && !(await has('add-space-modal', 400)))
  await wait(300)
  shot('desktop-home-first')
  await desk.click({ id: 'messages-empty-add-server' })
  check('clicking Join or create a server opens the modal with a close button', await has('add-space-modal', 5000) && await has('add-space-close', 3000) && !(await has('flc-skip', 300)))
  check('it lists the public servers', !!(await desk.find(place, 5000).catch(() => null)))
  await wait(300)
  shot('desktop-2')
  await desk.click({ id: 'add-space-submit' })
  check('a server without a name is refused, and said there', /nom|name/i.test(await said()), await said())
  await desk.click({ id: 'add-space-close' })
  check('close button dismisses it', await until(async () => !(await has('add-space-modal', 200)), 4000))

  await desk.click({ id: 'rail-add-space' })
  check('the « + » opens the same window, with a cross', await has('add-space-close') && !(await has('flc-skip', 300)))
  await wait(300)
  shot('desktop-1')
  await desk.click({ id: 'add-space-join' })
  check('« Rejoindre » without a link asks for one', /lien|link/i.test(await said()), await said())
  await desk.click(place)
  check('a public server is joined in one click', await until(async () => !(await has('add-space-modal', 200)) && !!(await desk.find((n) => n.element === 'space-srv-head' && n.label.includes('Atelier'), 400).catch(() => null)), 12_000))
  await desk.click({ id: 'rail-add-space' })
  await desk.click({ id: 'flc-quick-voice' })
  check('« Lancer un salon vocal » makes a server and enters its voice', await has('udock-leave', 15_000))
} finally { await r.close() }
console.log(failures.length ? `${failures.length} failed` : 'all good')
process.exit(failures.length ? 1 : 0)
