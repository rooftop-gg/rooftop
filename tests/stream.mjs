// A shared screen in two real browsers over a real call (Chromium, nobody sees them, no GPU): what the browser is
// asked for the sound, the layers that go out for the size and frame rate chosen, and what a viewer may pick of
// them. The screen is a canvas that moves (getDisplayMedia replaced: a headless browser has nothing to show).
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { createServer as netServer } from 'node:net'
import { mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { signIn, startAccounts } from './account-service.mjs'

const root = new URL('..', import.meta.url).pathname
const scratch = process.env.ROOFTOP_TMP ?? join(root, 'dist', 'tmp')
mkdirSync(scratch, { recursive: true })

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (fn, ms = 20_000) => { const end = Date.now() + ms; for (;;) { const value = await fn().catch(() => undefined); if (value) return value; if (Date.now() > end) return value; await wait(150) } }
const freePort = () => new Promise((resolve) => { const s = netServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })

const accounts = await startAccounts({ app: join(root, 'dist', 'web') })
const work = mkdtempSync(join(scratch, 'rooftop-stream-'))
const port = await freePort()
const mediaUdp = await freePort()
const mediaTcp = await freePort()
const home = join(work, 'server-home')
mkdirSync(home)
const server = spawn(process.env.ROOFTOP_SERVER ?? join(root, 'dist', 'rooftop-server'), [], {
  env: { PATH: process.env.PATH, HOME: home, HOST: '127.0.0.1', PORT: String(port), ROOFTOP_DATA: join(work, 'server'), ROOFTOP_ACCOUNT_KEY: accounts.key, ROOFTOP_PASSWORD: '', ROOFTOP_PLACES: 'localhost', ROOFTOP_MAIN: 'hub', ROOFTOP_APP_ORIGIN: accounts.url, ROOFTOP_MEDIA_UDP: String(mediaUdp), ROOFTOP_MEDIA_TCP: String(mediaTcp), ROOFTOP_MEDIA_IP: '127.0.0.1' },
  // What the server and its media server say, shown when something fails.
  stdio: ['ignore', openSync(join(work, 'server.log'), 'w'), openSync(join(work, 'server.log'), 'a')],
})
const front = `http://new.localhost:${port}`
check('throwaway server answers', !!(await until(async () => (await (await fetch(`http://127.0.0.1:${port}/api/info`)).json()).app === 'rooftop')))

const browser = await chromium.launch({ args: ['--disable-gpu', '--use-gl=disabled', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
const noise = /livekit|could not createOffer|Failed to load resource|WebSocket connection|net::ERR/i
async function visitor(locale) {
  const context = await browser.newContext({ locale, viewport: { width: 1440, height: 900 }, permissions: ['microphone', 'camera'] })
  await context.addInitScript((address) => { window.rooftopConfig = { front: address } }, front)
  // The screen: a moving canvas (1920 × 1080 by default, configurable via window.__displaySize for 4K 120 fps E2E),
  // with a tone for its sound. What the page asks is kept to be read.
  await context.addInitScript(() => {
    window.__displayAsked = []
    window.__displaySize = { w: 1920, h: 1080, fps: 60 }
    navigator.mediaDevices.getDisplayMedia = async (options) => {
      window.__displayAsked.push(JSON.parse(JSON.stringify(options ?? {})))
      const { w, h, fps } = window.__displaySize ?? { w: 1920, h: 1080, fps: 60 }
      const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h })
      const paint = canvas.getContext('2d')
      let frame = 0
      const draw = () => { frame += 1; paint.fillStyle = `hsl(${frame % 360} 60% 40%)`; paint.fillRect(0, 0, w, h); paint.fillStyle = '#fff'; paint.fillRect((frame * 24) % Math.max(100, w - 80), Math.round(h / 2), 60, 60) }
      draw()
      const timer = setInterval(draw, Math.max(8, Math.round(1000 / Math.min(fps || 60, 60))))
      const stream = canvas.captureStream(fps || 60)
      const videoTrack = stream.getVideoTracks()[0]
      if (videoTrack) {
        const origStop = videoTrack.stop.bind(videoTrack)
        videoTrack.stop = () => { clearInterval(timer); origStop() }
      }
      const audio = new AudioContext()
      const tone = audio.createOscillator()
      const out = audio.createMediaStreamDestination()
      tone.connect(out)
      tone.start()
      stream.addTrack(out.stream.getAudioTracks()[0])
      return stream
    }
  })
  // A video encoder in the graphics chip, as on most computers (a headless browser has none): the same choices here as there.
  await context.addInitScript(() => {
    const ask = navigator.mediaCapabilities.encodingInfo.bind(navigator.mediaCapabilities)
    navigator.mediaCapabilities.encodingInfo = async (config) => ({ ...(await ask(config)), supported: true, smooth: true, powerEfficient: config.video?.contentType === 'video/h264' })
  })
  await context.route('https://zenhook.dev/**', (route) => route.abort())
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error' && !noise.test(message.text())) errors.push(message.text()) })
  // No first-launch choice, as in the other suites.
  await page.goto(`${accounts.url}/app/?e2e=1`)
  return { context, page, errors }
}
const menuText = (page) => page.evaluate(() => [...document.querySelectorAll('#menu .menu-note, #menu .menu-sec, #menu [role="menuitemradio"], #menu [role="menuitem"]')].map((one) => `${one.getAttribute('aria-checked') === 'true' ? '* ' : ''}${one.textContent.trim()}`))

try {
  const lea = await visitor('fr-FR')
  const alex = await visitor('fr-FR')
  await signIn(lea.page, 'lea@example.com', 'Lea')
  await signIn(alex.page, 'alex@example.com', 'Alex')
  check('both signed in', !!(await until(async () => (await lea.page.textContent('#me'))?.includes('Lea') && (await alex.page.textContent('#me'))?.includes('Alex'))))

  // Léa goes into the place's voice room, Alex joins it (rooms opened by their buttons are tested in web.mjs).
  const room = await until(() => lea.page.evaluate(() => window.__rooftop.net.channels?.find((one) => one.kind === 'voice' && !/afk/i.test(one.name))?.id))
  await lea.page.evaluate((id) => window.__rooftop.voice.join(id), room)
  check('Léa is in the room', !!(await until(() => lea.page.evaluate(() => !!window.__rooftop.voice.channel))))
  await until(() => alex.page.evaluate((id) => window.__rooftop.net.channels?.some?.((one) => one.id === id) ?? true, room))
  await alex.page.evaluate((id) => window.__rooftop.voice.join(id), room)
  check('Alex joins over the media server', !!(await until(() => alex.page.evaluate(() => !!window.__rooftop.voice.channel))))

  // One click on « Partager »: the browser's chooser, asked for the sound of what is shown, never Rooftop's voices.
  await lea.page.locator('[data-feature="dock.screen_share"]:visible').first().click()
  check('the screen goes out', !!(await until(() => lea.page.evaluate(() => window.__rooftop.voice.sharing))))
  const asked = await lea.page.evaluate(() => window.__displayAsked[0])
  check('no share panel before the browser\'s chooser', !(await lea.page.$('#sharepanel')))
  check('the browser is asked for the sound, without Rooftop\'s own', asked?.systemAudio === 'include' && asked?.windowAudio === 'window' && asked?.audio?.restrictOwnAudio === true && asked?.audio?.echoCancellation === false, JSON.stringify(asked))

  // Nothing chosen: 1080p60 in three layers, announced as such.
  const sent = await until(() => lea.page.evaluate(() => window.__rooftop.voice.sentLayers.map((one) => `${one.height}p${one.fps}`).join(',')))
  check('1080p60 goes out with 360p30 and 720p60 under it', sent === '360p30,720p60,1080p60', sent)
  const leaId = await lea.page.evaluate(() => window.__rooftop.net.me)
  const heard = await until(() => alex.page.evaluate((id) => window.__rooftop.net.members.get(id)?.voice?.layers, leaId))
  check('Alex learns the layers through the server', heard === '360p30,720p60,1080p60', heard)

  // Alex watches and opens the quality of Léa's screen: Auto and the three layers, under what Léa sends at most.
  await alex.page.evaluate((id) => document.querySelector(`[data-watch="${id}"]`)?.click(), leaId)
  const button = alex.page.locator(`[data-quality="${leaId}"]`).first()
  check('Léa\'s screen shows on Alex\'s side', !!(await until(() => button.isVisible())))
  await button.click()
  const offered = await until(async () => { const rows = await menuText(alex.page); return rows.length > 2 ? rows : undefined })
  check('the viewer is told what Léa sends at most', offered?.some((row) => row.includes('Lea envoie au plus 1080p60')), JSON.stringify(offered))
  const picks = offered?.filter((row) => /^(\* )?(Auto|\d+p\d+)/.test(row)).map((row) => row.replace(/^\* /, '').split(',')[0])
  check('only what is sent can be picked', JSON.stringify(picks) === JSON.stringify(['Auto', '1080p60', '720p60', '360p30']), JSON.stringify(picks))
  await alex.page.locator('#menu', { hasText: '360p30' }).getByText('360p30', { exact: true }).click()
  check('Alex holds 360p30', (await alex.page.evaluate((id) => window.__rooftop.voice.screenView(id), leaId)) === 360)

  // « Recommandé »: measured on the call (the connection's upload estimate), marked on a size and a frame rate.
  const upload = await until(() => lea.page.evaluate(() => window.__rooftop.voice.measureUpload()))
  check('the call measures the upload', upload > 0, `${upload} kb/s`)
  await lea.page.keyboard.press('Escape')
  await lea.page.locator(`[data-quality="${leaId}"]`).first().click()
  const own = await until(async () => { const rows = await menuText(lea.page); return rows.some((row) => row.includes('Recommandé')) ? rows : undefined })
  check('« Recommandé » marks a size and a frame rate', (own ?? []).filter((row) => row.includes('Recommandé')).length === 2, JSON.stringify(own))
  check('while sharing, what goes out stays picked', JSON.stringify((own ?? []).filter((row) => row.startsWith('* ')).map((row) => row.replace(/ · Recommandé$/, ''))) === JSON.stringify(['* 1080p', '* 60 images/s · mouvement fluide']), JSON.stringify(own))
  check('30 and 60 say what they keep', (own ?? []).some((row) => row.startsWith('30 images/s · texte net')), JSON.stringify(own))
  check('4K is hidden on a 1080p source while 120 fps stays opt-in', !(own ?? []).some((row) => /^(\* )?4K/.test(row)) && (own ?? []).some((row) => row.startsWith('120 images/s · jeu ultra fluide') && !row.includes('Recommandé')), JSON.stringify(own))
  await lea.page.keyboard.press('Escape')
  // The upload measured on loopback starts low: under what 1080p60 needs, a word on her tile, nothing changes by itself.
  const fit = await lea.page.evaluate(() => window.__rooftop.voice.screenRecommended())
  if (fit.size < 1080 || fit.fps < 60) check('a note says the connection holds a tighter setting better', !!(await until(() => lea.page.evaluate((want) => document.querySelector('.tile-tighter')?.textContent === `Ta connexion tient mieux ${want}`, `${fit.size}p${fit.fps}`))), JSON.stringify(fit))

  // Léa picks 720p while sharing: the layers already sent take it in place, Alex keeps the same picture playing.
  await alex.page.evaluate((id) => { const video = window.__rooftop.voice.screens.get(id); if (video) video.dataset.kept = '1' }, leaId)
  const scalesBefore = JSON.stringify((await lea.page.evaluate(() => window.__rooftop.voice.screenSent()))?.sizes)
  await lea.page.evaluate(() => window.__rooftop.voice.setSettings({ screenSize: 720 }))
  const smaller = await until(() => lea.page.evaluate(() => { const v = window.__rooftop.voice.sentLayers.map((one) => `${one.height}p${one.fps}`).join(','); return v === '360p30,720p60' ? v : '' }))
  check('720p goes out with 360p30 under it', smaller === '360p30,720p60', smaller)
  const sentNow = await until(() => lea.page.evaluate(async (before) => { const sent = await window.__rooftop.voice.screenSent(); return sent && sent.height > 0 && sent.height <= 720 && JSON.stringify(sent.sizes) !== before ? sent : null }, scalesBefore))
  check('the layers sent are scaled again, the top at 720p at most', !!sentNow, `${scalesBefore} → ${JSON.stringify(sentNow?.sizes)}`)
  check('Léa\'s screen is not sent again: Alex keeps the same picture', await alex.page.evaluate((id) => window.__rooftop.voice.screens.get(id)?.dataset.kept === '1', leaId))
  const playing = await alex.page.evaluate(async (id) => { const video = window.__rooftop.voice.screens.get(id); const at = video?.currentTime ?? 0; await new Promise((r) => setTimeout(r, 800)); return !!video && video.currentTime > at }, leaId)
  check('and it keeps playing', playing)
  check('Alex learns the new layers', (await until(() => alex.page.evaluate((id) => window.__rooftop.net.members.get(id)?.voice?.layers === '360p30,720p60', leaId))) === true)
  await alex.page.keyboard.press('Escape')
  await button.click()
  const again = await until(async () => { const rows = await menuText(alex.page); return rows.some((row) => row.includes('720p60')) ? rows : undefined })
  const picksAgain = again?.filter((row) => /^(\* )?(Auto|\d+p\d+)/.test(row)).map((row) => row.replace(/^\* /, '').split(',')[0])
  check('the viewer\'s menu offers what is sent now', JSON.stringify(picksAgain) === JSON.stringify(['Auto', '720p60', '360p30']), JSON.stringify(picksAgain))

  // Léa picks 30 images/s while sharing: the letters are kept sharp first, in place; 60 keeps the frames first.
  const keeps = (want) => until(() => lea.page.evaluate(async (w) => { const sent = await window.__rooftop.voice.screenSent(); return sent?.keeps === w ? w : '' }, want))
  await lea.page.evaluate(() => window.__rooftop.voice.setSettings({ screenFps: 30 }))
  check('30 images/s picked: sharpness kept first', (await keeps('maintain-resolution')) === 'maintain-resolution')
  await lea.page.evaluate(() => window.__rooftop.voice.setSettings({ screenFps: 60 }))
  check('60 images/s picked: frames kept first', (await keeps('maintain-framerate')) === 'maintain-framerate')
  check('Léa\'s screen is still not sent again', await alex.page.evaluate((id) => window.__rooftop.voice.screens.get(id)?.dataset.kept === '1', leaId))

  // Alex shares too: two streams on each side. One click on a stream puts it big, the others small under it.
  await alex.page.keyboard.press('Escape')
  await alex.page.locator('[data-feature="dock.screen_share"]:visible').first().click()
  check('Alex shares too', !!(await until(() => alex.page.evaluate(() => window.__rooftop.voice.sharing))))
  const alexId = await alex.page.evaluate(() => window.__rooftop.net.me)
  const tileOf = (page, id) => page.locator(`#screenview .tile[data-id="${id}"]`)
  check('Alex sees his preview and Léa\'s stream', !!(await until(() => alex.page.evaluate(() => document.querySelectorAll('#screenview .tile:not(.live-card)').length === 2))))
  const state = (page, id) => page.evaluate((one) => {
    const box = document.querySelector('#screenview')
    const tile = box?.querySelector(`.tile[data-id="${one}"]`)
    return { big: !!tile?.classList.contains('big'), grid: !box?.classList.contains('has-big'), button: tile?.querySelector('.putbig')?.hidden ? '' : tile?.querySelector('.putbig')?.textContent ?? '', folded: document.querySelector('#win')?.classList.contains('rooms-folded') ?? false, chat: document.querySelector('#win')?.classList.contains('chat-open') ?? false }
  }, id)
  check('no « Mettre en grand » on one\'s own preview', (await state(alex.page, alexId)).button === '')
  const before = await state(alex.page, leaId)
  check('« Mettre en grand » on someone else\'s stream', before.button === 'Mettre en grand' && before.grid, JSON.stringify(before))
  await tileOf(alex.page, leaId).click()
  const bigNow = await until(async () => { const s = await state(alex.page, leaId); return s.big ? s : undefined })
  check('one click puts the stream big', !!bigNow?.big && !bigNow.grid, JSON.stringify(bigNow))
  check('the button says « Revenir à la grille »', bigNow?.button === 'Revenir à la grille', JSON.stringify(bigNow))
  check('nothing folds: the columns stay as they were', bigNow?.folded === before.folded && bigNow?.chat === before.chat, JSON.stringify({ before, bigNow }))
  if (process.env.ROOFTOP_SHOTS) await alex.page.screenshot({ path: join(process.env.ROOFTOP_SHOTS, 'stream-grand-1.png') })
  await tileOf(alex.page, leaId).click()
  check('a new click goes back to the grid', !!(await until(async () => (await state(alex.page, leaId)).grid)))
  await alex.page.locator(`[data-big="${leaId}"]`).click()
  check('the button puts it big', !!(await until(async () => (await state(alex.page, leaId)).big)))
  await alex.page.keyboard.press('Escape')
  check('Escape goes back to the grid', !!(await until(async () => (await state(alex.page, leaId)).grid)))
  // A double click: the browser's full screen, not big. A voice room has no text of its own since voice and text are
  // apart (70d3c52a): nothing is written over the picture, the faces of who is in the voice show top right.
  await tileOf(alex.page, leaId).dblclick()
  const whole = await until(() => alex.page.evaluate((id) => document.fullscreenElement?.dataset?.id === id, leaId))
  await wait(400)
  check('a double click puts it in full screen, not big', !!whole && (await state(alex.page, leaId)).grid)
  const over = (page) => page.evaluate(() => {
    const tile = document.fullscreenElement ?? document.querySelector('.tile-mobile-fs')
    return {
      dots: [...(tile?.querySelectorAll('.fs-dots .fs-dot') ?? [])].map((one) => { const r = one.getBoundingClientRect(); return { x: r.x, y: r.y } }),
      column: !!tile?.querySelector('.fs-people, .fs-seat'), w: innerWidth, h: innerHeight,
    }
  })
  const shown = await until(async () => { const o = await over(alex.page); return o.dots.length === 2 ? o : undefined })
  check('the faces of who is in the voice top right, no column of people', !!shown && shown.dots.every((one) => one.x > shown.w * 2 / 3 && one.y < 100) && !shown.column, JSON.stringify(await over(alex.page)))
  if (process.env.ROOFTOP_SHOTS) await alex.page.screenshot({ path: join(process.env.ROOFTOP_SHOTS, 'stream-plein-ecran.png') })
  // The same on a phone, in the full screen iOS gets (the page's own, the browser's is not there).
  await alex.page.evaluate(() => document.exitFullscreen().catch(() => undefined))
  await wait(300)
  await alex.page.setViewportSize({ width: 390, height: 844 })
  await alex.page.evaluate((id) => { document.querySelector(`#screenview .tile[data-id="${id}"]`)?.classList.add('tile-mobile-fs'); document.querySelector('#win')?.classList.add('mobile-tile-fs') }, leaId)
  const phone = await until(async () => { const o = await over(alex.page); return o.dots.length === 2 ? o : undefined })
  check('on a phone, the faces down the right side', !!phone && phone.dots.every((one) => one.x > phone.w / 2), JSON.stringify(await over(alex.page)))
  if (process.env.ROOFTOP_SHOTS) await alex.page.screenshot({ path: join(process.env.ROOFTOP_SHOTS, 'stream-telephone.png') })
  // The tiles made again (a stream comes or goes, its picture restarts): the one in full screen stays so, the tabs
  // never stay away behind a tile no longer there.
  await alex.page.evaluate(() => document.querySelector('#screenview .tile.tile-mobile-fs video')?.remove())
  await lea.page.evaluate(() => window.__rooftop.voice.setSettings({ screenSize: 1080 }))
  const remade = await until(() => alex.page.evaluate(() => {
    const tile = document.querySelector('#screenview .tile.tile-mobile-fs')
    return !!tile?.querySelector('video') && tile.isConnected && document.querySelector('#win').classList.contains('mobile-tile-fs')
  }))
  check('made again, the tile in full screen stays so', !!remade, await alex.page.evaluate(() => `${document.querySelector('#win').className} | ${[...document.querySelectorAll('#screenview .tile')].map((one) => one.className).join(', ')}`))
  // The same when Léa's camera is the one in full screen beside her stream: both tiles bear her id, the camera stays.
  const pinned = async () => { await lea.page.evaluate(() => window.__rooftop.voice.setCamera(true)); return until(() => alex.page.evaluate((id) => {
    const cam = document.querySelector(`#screenview .tile[data-kind="cam"][data-id="${id}"]`)
    if (cam?.querySelector('video')) return true
    const seen = document.querySelector('.cam-pin-btn')
    if (!cam) seen?.click()
    return false
  }, leaId)) }
  check('Léa\'s camera is put big beside her stream', !!(await pinned()))
  await alex.page.evaluate(() => {
    for (const tile of document.querySelectorAll('#screenview .tile')) tile.classList.toggle('tile-mobile-fs', tile.dataset.kind === 'cam')
    document.querySelector('#win').classList.add('mobile-tile-fs')
    document.querySelector('#screenview .tile[data-kind="cam"]').dataset.old = '1'
    document.querySelector('#screenview .tile[data-kind="screen"] video')?.remove()
  })
  await lea.page.evaluate(() => window.__rooftop.voice.setSettings({ screenSize: 720 }))
  const camRemade = await until(() => alex.page.evaluate(() => {
    const tiles = [...document.querySelectorAll('#screenview .tile')]
    return tiles.some((one) => one.dataset.old) ? undefined : tiles.filter((one) => one.classList.contains('tile-mobile-fs')).map((one) => one.dataset.kind).join(',')
  }))
  check('made again, the camera in full screen stays so, not the stream of the same person', camRemade === 'cam', camRemade)
  await alex.page.keyboard.press('Escape')
  await alex.page.setViewportSize({ width: 1440, height: 900 })
  await alex.page.evaluate(() => document.exitFullscreen().catch(() => undefined))
  if (process.env.ROOFTOP_SHOTS) {
    await lea.page.locator(`[data-quality="${leaId}"]`).first().click()
    await until(async () => (await menuText(lea.page)).some((row) => row.includes('texte net')))
    await lea.page.screenshot({ path: join(process.env.ROOFTOP_SHOTS, 'stream-grand-2.png') })
    await lea.page.keyboard.press('Escape')
  }

  // 4K 120 fps E2E over the real server and LiveKit SFU: share a 3840 × 2160 source from default settings (3-layer
  // simulcast), switch live from the UI menu to 4K + 120 fps (24 Mbps), verify real RTCRtpSender encodings,
  // server layer relay, and Alex receiving the stream.
  await alex.page.evaluate(() => window.__rooftop.voice.unshare())
  await lea.page.evaluate(async () => {
    window.__rooftop.voice.unshare()
    await window.__rooftop.voice.setSettings({ screenSize: 1080, screenFps: 60 })
    window.__displaySize = { w: 3840, h: 2160, fps: 120 }
  })
  await until(() => lea.page.evaluate(() => !window.__rooftop.voice.sharing))
  await lea.page.locator('[data-feature="dock.screen_share"]:visible').first().click()
  check('4K source starts sharing', !!(await until(() => lea.page.evaluate(() => window.__rooftop.voice.sharing))))
  await lea.page.locator(`button[data-quality="${leaId}"]`).first().click()
  const menu4k = await until(async () => { const rows = await menuText(lea.page); return rows.some((row) => /^(\* )?4K/.test(row)) ? rows : undefined })
  check('4K and 120 fps are offered on a 4K source, with 120 fps opt-in', !!(menu4k?.some((row) => /^(\* )?4K/.test(row)) && menu4k?.some((row) => row.startsWith('120 images/s · jeu ultra fluide') && !row.includes('Recommandé'))), JSON.stringify(menu4k))
  if (process.env.ROOFTOP_SHOTS) await lea.page.screenshot({ path: join(process.env.ROOFTOP_SHOTS, 'stream-4k120-menu.png') })
  await lea.page.locator('#menu [role="menuitemradio"]', { hasText: /^4K/ }).first().click()
  await lea.page.locator(`button[data-quality="${leaId}"]`).first().click()
  await lea.page.locator('#menu [role="menuitemradio"]', { hasText: /^120 images\/s/ }).first().click()
  const sent4k = await until(() => lea.page.evaluate(() => {
    const v = window.__rooftop.voice.sentLayers.map((one) => `${one.height}p${one.fps}`).join(',')
    return v === '360p30,720p60,2160p120' ? v : ''
  }))
  check('4K 120 fps goes out as 360p30,720p60,2160p120', sent4k === '360p30,720p60,2160p120', sent4k)
  const sender4k = await until(() => lea.page.evaluate(async () => {
    const s = await window.__rooftop.voice.screenSent()
    return s && s.most === 120 && s.maxBitrate === 24_000_000 ? s : null
  }))
  check('real RTCRtpSender carries 24 Mbps, 120 fps, unscaled top layer and maintain-framerate', !!sender4k && sender4k.keeps === 'maintain-framerate' && sender4k.sizes.at(-1) === 1, JSON.stringify(sender4k))
  const heard4k = await until(() => alex.page.evaluate((id) => {
    const v = window.__rooftop.net.members.get(id)?.voice?.layers
    return v === '360p30,720p60,2160p120' ? v : ''
  }, leaId))
  check('server relays 360p30,720p60,2160p120 to Alex', heard4k === '360p30,720p60,2160p120', heard4k)
  await alex.page.evaluate((id) => {
    if (!document.querySelector(`button[data-quality="${id}"]`)) document.querySelector(`[data-watch="${id}"]`)?.click()
  }, leaId)
  const alexBtn4k = alex.page.locator(`button[data-quality="${leaId}"]`).first()
  check('Alex watches the 4K 120 fps tile', !!(await until(() => alexBtn4k.isVisible())))
  await alexBtn4k.click()
  const viewer4k = await until(async () => { const rows = await menuText(alex.page); return rows.some((row) => row.includes('2160p120')) ? rows : undefined })
  const picks4k = viewer4k?.filter((row) => /^(\* )?(Auto|\d+p\d+)/.test(row)).map((row) => row.replace(/^\* /, '').split(',')[0])
  check('Alex menu shows Lea sends at most 2160p120 and lists 2160p120,720p60,360p30', !!(viewer4k?.some((row) => row.includes('Lea envoie au plus 2160p120')) && JSON.stringify(picks4k) === JSON.stringify(['Auto', '2160p120', '720p60', '360p30'])), JSON.stringify({ viewer4k, picks4k }))
  if (process.env.ROOFTOP_SHOTS) await alex.page.screenshot({ path: join(process.env.ROOFTOP_SHOTS, 'stream-4k120-viewer.png') })
  await alex.page.locator('#menu', { hasText: '2160p120' }).getByText('2160p120', { exact: true }).click()
  check('Alex holds 2160p120', (await alex.page.evaluate((id) => window.__rooftop.voice.screenView(id), leaId)) === 2160)
  const playing4k = await until(() => alex.page.evaluate(async (id) => {
    const video = window.__rooftop.voice.screens.get(id)
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return false
    const at = video.currentTime
    await new Promise((r) => setTimeout(r, 700))
    return video.currentTime > at ? { w: video.videoWidth, h: video.videoHeight, dt: Math.round((video.currentTime - at) * 1000) } : false
  }, leaId))
  check('4K 120 fps stream decodes and advances live over LiveKit SFU', !!playing4k, JSON.stringify(playing4k))

  check('no page error', !lea.errors.length && !alex.errors.length, [...lea.errors, ...alex.errors].join(' | '))
} catch (error) {
  check('ran to the end', false, error.stack)
} finally {
  await browser.close()
  server.kill()
  if (failures.length) console.log(readFileSync(join(work, 'server.log'), 'utf8').split('\n').filter((line) => !/could not validate external IP/.test(line)).slice(-25).join('\n'))
  accounts.close()
  rmSync(work, { recursive: true, force: true })
}
console.log(failures.length ? `\n${failures.length} FAILED` : '\nall ok')
process.exit(failures.length ? 1 : 0)
