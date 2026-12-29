// The desktop app end to end, against a browser: what testers saw break, on a throwaway server and account service.
// The app runs on its own virtual screen (Xvfb, lavapipe, no GPU), Chromium without GPU in front (tests/desktop.mjs).
// Needs dist/rooftop-server, dist/web and a built rooftop-native: npm run test:desktop builds them.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startDesktop } from './desktop.mjs'
import { until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shots = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'desktop')
mkdirSync(shots, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startDesktop()
const { desk } = r
try {
  await desk.signIn('Bureau')
  await desk.click({ id: 'flc-skip' }, 5000).catch(() => undefined)
  const nina = await r.person('Nina')
  check('the desktop app and the browser are in', !!(await desk.state()).me && !!nina.id)

  // 1. A line written on the desktop reaches the browser, and the other way round.
  await desk.click({ id: 'rail-space-hub' })
  const lobby = await desk.until((s) => s.channels.find((c) => c.kind === 'text' && c.name === 'Lobby'))
  check('the desktop sees the standalone Lobby text channel', !!lobby, JSON.stringify(lobby))
  await desk.click({ id: `room-row-${lobby?.id}` })
  await desk.click({ id: 'room-chat-input' })
  desk.type('salut depuis le bureau')
  desk.key('Return')
  // The browser reads the standalone Lobby text channel, from the server's list, as one would.
  await nina.page.click('#spacerail [data-space-slug]')
  await r.openChat(nina, 'Lobby')
  check('the browser reads the desktop line', !!(await until(async () => ((await nina.page.textContent('#lines')) ?? '').includes('salut depuis le bureau'))))
  await nina.page.fill('#sayinput', 'bien reçu sur le site')
  await nina.page.press('#sayinput', 'Enter')
  check('the desktop gets the browser line', !!(await desk.until((s) => s.lines.some((l) => l.text === 'bien reçu sur le site'))))
  check('the desktop draws it in its chat', !!(await desk.find((n) => n.label.includes('bien reçu sur le site'), 10_000)))

  // 2. A click on a voice room in the list opens the voice room's screen (testers, Dec. 2026).
  await nina.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Raid du jeudi', kind: 'voice', ephemeral: false }))
  const raid = await desk.until((s) => s.channels.find((c) => c.name === 'Raid du jeudi' && c.kind === 'voice'))
  check('the new voice room shows on the desktop', !!raid)
  await desk.click({ id: `room-row-${raid?.id}` })
  const opened = await desk.until((s) => s.view === 'room' && s.room === raid?.id && s.voice === raid?.id)
  check('a click on the voice room opens its screen, in voice', !!opened, JSON.stringify(await desk.state().then((s) => ({ view: s.view, room: s.room, voice: s.voice }))))
  desk.shot(join(shots, 'voice-room.png'))

  // 3. The room's banner is drawn on the room, not only above its chat (known bug, left red on purpose:
  // clients/desktop/src/ui/room/chat_column.rs draws it at the top of the chat column only).
  const BANNER = [255, 0, 170]
  await nina.page.evaluate(async ({ id, rgb }) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1200, height: 300 })
    const g = canvas.getContext('2d')
    g.fillStyle = `rgb(${rgb.join(',')})`
    g.fillRect(0, 0, 1200, 300)
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/png'))
    const sent = await window.__rooftop.net.upload(blob, 1200, 300)
    window.__rooftop.net.send({ t: 'roomcfg', channel: id, banner: sent.id })
  }, { id: raid?.id, rgb: BANNER })
  check('the desktop knows the room has a banner', !!(await desk.until((s) => s.channels.find((c) => c.id === raid?.id)?.banner)))
  const bannerPixels = () => {
    const px = desk.pixels()
    let n = 0
    for (let i = 0; i < px.length; i += 3) if (Math.abs(px[i] - BANNER[0]) < 12 && px[i + 1] < 12 && Math.abs(px[i + 2] - BANNER[2]) < 12) n++
    return n
  }
  // The same picture on a text room: the banner at the top of its chat, where the desktop draws it today.
  await nina.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'annonces', kind: 'text' }))
  const news = await desk.until((s) => s.channels.find((c) => c.name === 'annonces' && c.kind === 'text'))
  await nina.page.evaluate(async ({ id, rgb }) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1200, height: 300 })
    const g = canvas.getContext('2d')
    g.fillStyle = `rgb(${rgb.join(',')})`
    g.fillRect(0, 0, 1200, 300)
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/png'))
    const sent = await window.__rooftop.net.upload(blob, 1200, 300)
    window.__rooftop.net.send({ t: 'roomcfg', channel: id, banner: sent.id })
  }, { id: news?.id, rgb: BANNER })
  await desk.until((s) => s.channels.find((c) => c.id === news?.id)?.banner)
  await desk.click({ id: `room-row-${news?.id}` })
  check('a text room: its banner is drawn above its chat', !!(await until(async () => bannerPixels() > 5000, 15_000)), `${bannerPixels()} px`)
  desk.shot(join(shots, 'banner-text-room.png'))
  await desk.click({ id: `room-row-${raid?.id}` })
  await desk.until((s) => s.room === raid?.id)
  const chatShown = async () => !!(await desk.find({ id: 'room-chat-input' }, 1000))
  if (!(await chatShown())) await desk.click('Afficher le chat')
  check('with the chat shown, the banner is drawn', !!(await until(async () => bannerPixels() > 5000, 15_000)), `${bannerPixels()} px`)
  desk.shot(join(shots, 'banner-chat-shown.png'))
  await desk.click('Masquer le chat')
  await wait(800)
  check('with the chat hidden, the banner is still drawn on the room (known bug)', !!(await until(async () => bannerPixels() > 5000, 5000)), `${bannerPixels()} px`)
  desk.shot(join(shots, 'banner-chat-hidden.png'))

  // 4. After leaving a server, one is no longer seen in its voice room.
  await nina.page.click('#spacerail .sr-add')
  await until(() => nina.page.isVisible('#addspacemodal #asm-name'), 5000)
  await nina.page.fill('#addspacemodal #asm-name', 'Garage')
  await nina.page.locator('#addspacemodal .asm-opt', { hasText: /Public/ }).click()
  await nina.page.click('#addspacemodal .asm-submit')
  const garage = await until(() => nina.page.evaluate(() => { const net = window.__rooftop.net; return net.status === 'online' && net.info?.name === 'Garage' && net.base }), 15_000)
  check('the browser made the server Garage', !!garage, garage)
  // The desktop comes in by Nina's link, as a friend does: Garage is then one of its servers.
  const invite = await until(() => nina.page.evaluate(() => window.__rooftop.net.invite), 5000)
  await desk.ask({ op: 'link', url: `${String(garage).replace(/^https?:\/\//, 'rooftop://').replace(/\/$/, '')}/join${invite ? `#i=${encodeURIComponent(invite)}` : ''}` })
  const inGarage = await desk.until((s) => s.space?.replace(/\/$/, '') === String(garage).replace(/\/$/, '') && s.channels.some((c) => c.kind === 'voice') && s.connected === 'Online' && s, 30_000)
  check('the desktop opens Garage from its link', !!inGarage, JSON.stringify((await desk.state()).space))
  const slug = new URL(String(garage)).hostname.split('.')[0]
  const garageVoice = inGarage?.channels.find((c) => c.kind === 'voice')
  await desk.click({ id: `room-row-${garageVoice?.id}` })
  // In voice in the Lobby's server still: the app asks before changing calls.
  await desk.click({ id: 'switchvoice-confirm' }, 5000)
  check('the desktop is in voice in Garage', !!(await desk.until((s) => s.voice === garageVoice?.id)))
  const seenInVoice = () => nina.page.evaluate((id) => [...window.__rooftop.net.members.values()].some((m) => m.id === id && m.voice?.channel), inGarage?.me)
  check('the browser sees the desktop in voice in Garage', !!(await until(seenInVoice)))
  const listed = await desk.until((s) => s.spaces.find((sp) => sp.slug === slug && sp.kind === 'mine'), 15_000)
  check('Garage is one of the desktop servers', !!listed, JSON.stringify((await desk.state()).spaces))
  await desk.click({ id: 'space-srv-head' })
  const leave = await desk.click({ id: 'ms-leave' })
  check('its menu says « Quitter le serveur »', leave.label === 'Quitter le serveur', leave.label)
  check('the desktop left Garage', !!(await desk.until((s) => !s.voice && s.space?.replace(/\/$/, '') !== String(garage).replace(/\/$/, ''))), JSON.stringify(await desk.state().then((s) => ({ space: s.space, voice: s.voice }))))
  check('the browser no longer sees the desktop in voice in Garage', !!(await until(async () => !(await seenInVoice()), 10_000)))
  check('nor in the members of Garage', !!(await until(() => nina.page.evaluate((id) => !window.__rooftop.net.members.get(id)?.online, inGarage?.me), 10_000)))
  desk.shot(join(shots, 'garage-left.png'))

  // 5. A public server one only talked in is not one's own: its menu takes it off the list, as on the site, and never
  // says « Quitter le serveur » while one stays in its voice.
  await nina.page.click('#spacerail .sr-add')
  await until(() => nina.page.isVisible('#addspacemodal #asm-name'), 5000)
  await nina.page.fill('#addspacemodal #asm-name', 'Atelier')
  await nina.page.locator('#addspacemodal .asm-opt', { hasText: /Public/ }).click()
  await nina.page.click('#addspacemodal .asm-submit')
  const atelier = await until(() => nina.page.evaluate(() => { const net = window.__rooftop.net; return net.status === 'online' && net.info?.name === 'Atelier' && net.base }), 15_000)
  await desk.ask({ op: 'link', url: String(atelier).replace(/^https?:\/\//, 'rooftop://') })
  const inAtelier = await desk.until((s) => s.space?.replace(/\/$/, '') === String(atelier).replace(/\/$/, '') && s.connected === 'Online' && s.channels.find((c) => c.kind === 'voice'), 30_000)
  await desk.click({ id: `room-row-${inAtelier?.id}` })
  check('the desktop talks in Atelier', !!(await desk.until((s) => s.voice === inAtelier?.id)))
  const atelierSlug = new URL(String(atelier)).hostname.split('.')[0]
  check('Atelier is a recent server on the desktop', !!(await desk.until((s) => s.spaces.find((sp) => sp.slug === atelierSlug && sp.kind === 'recent'), 15_000)))
  await desk.click({ id: 'space-srv-head' })
  const drop = await desk.find({ id: 'ms-leave' })
  check('its menu says « Retirer de la liste », as on the site', drop?.label === 'Retirer de la liste', drop?.label)
  desk.key('Escape')
} catch (error) {
  check('the run went to its end', false, error.stack)
  console.log(desk.log().slice(-3000))
} finally {
  desk.shot(join(shots, 'last.png'))
  await r.close()
}
console.log(failures.length ? `\n${failures.length} FAIL: ${failures.join(' · ')}` : '\nall ok')
process.exit(failures.length ? 1 : 0)
