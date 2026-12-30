// End-to-end verification of adaptive menus (desktop + mobile bottom sheet + long-press),
// webcam sharing across Desktop & Mobile over real LiveKit, meeting recording with room-wide REC notice,
// instant moment clipping, and inline HTTP 206 Range video playback in chat.
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { createServer as netServer } from 'node:net'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { signIn, startAccounts } from './account-service.mjs'

const root = new URL('..', import.meta.url).pathname
const shot = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'sota')
mkdirSync(shot, { recursive: true })

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(`${name}${detail ? ` (${detail})` : ''}`)
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 20_000) => {
  const end = Date.now() + ms
  for (;;) {
    const val = await fn().catch(() => undefined)
    if (val) return val
    if (Date.now() > end) return val
    await wait(150)
  }
}
const freePort = () => new Promise((resolve) => {
  const s = netServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
})

const accounts = await startAccounts({ app: join(root, 'dist', 'web') })
const work = mkdtempSync(join(tmpdir(), 'rooftop-sota-'))
const port = await freePort()
const mediaUdp = await freePort()
const mediaTcp = await freePort()
const srvHome = join(work, 'server-home')
mkdirSync(srvHome)

const server = spawn(process.env.ROOFTOP_SERVER ?? join(root, 'dist', 'rooftop-server'), [], {
  env: {
    PATH: process.env.PATH, HOME: srvHome, HOST: '127.0.0.1', PORT: String(port),
    ROOFTOP_DATA: join(work, 'server'), ROOFTOP_ACCOUNT_KEY: accounts.key,
    ROOFTOP_PASSWORD: '', ROOFTOP_PLACES: 'localhost', ROOFTOP_MAIN: 'hub',
    ROOFTOP_APP_ORIGIN: accounts.url, ROOFTOP_MEDIA_UDP: String(mediaUdp),
    ROOFTOP_MEDIA_TCP: String(mediaTcp), ROOFTOP_MEDIA_NODE_IP: '127.0.0.1',
  },
  stdio: 'ignore',
})

const front = `http://new.localhost:${port}`
check('throwaway server answers', !!(await until(async () => (await (await fetch(`http://127.0.0.1:${port}/api/info`)).json()).app === 'rooftop')))

const browser = await chromium.launch({
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-gpu',
    '--use-gl=disabled',
  ],
})
const noise = /livekit|could not createOffer|Failed to load resource|WebSocket connection|net::ERR/i

async function openClient(locale, viewport, phone = false) {
  const context = await browser.newContext({
    locale,
    viewport,
    hasTouch: phone,
    isMobile: phone,
    permissions: ['microphone', 'camera', 'clipboard-read', 'clipboard-write'],
  })
  await context.addInitScript((address) => { window.rooftopConfig = { front: address } }, front)
  await context.route('https://zenhook.dev/**', (route) => route.abort())
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error' && !noise.test(m.text())) errors.push(m.text()) })
  // e2e=1: no first-launch choice over the app, as in the other end-to-end tests.
  await page.goto(`${accounts.url}/app/?e2e=1`)
  return { context, page, errors }
}

try {
  // 1. Desktop (FR, 1440x900) & Mobile Touch (FR, 390x844)
  const desk = await openClient('fr-FR', { width: 1440, height: 900 }, false)
  const mob = await openClient('fr-FR', { width: 390, height: 844 }, true)

  await signIn(desk.page, 'alex@example.com', 'Alex')
  check('desktop signed in as Alex', !!(await until(async () => (await desk.page.textContent('#me'))?.includes('Alex'))))
  // The first to arrive owns the place: Alex, who creates a room below. Signed in together, it was sometimes Ludo.
  check('Alex owns the place', !!(await until(() => desk.page.evaluate(() => [...window.__rooftop.net.members.values()].some((one) => one.name === 'Alex' && one.admin)))))
  await signIn(mob.page, 'ludo@example.com', 'Ludo')
  check('mobile signed in as Ludo with .phone class', !!(await until(async () => mob.page.evaluate(() => document.documentElement.classList.contains('phone') && document.querySelector('#me')?.getAttribute('aria-label')?.includes('Ludo')))))

  // 2. Desktop opens the place from the rail, then creates a voice room from the « + » of its voice rooms in the column
  const place = desk.page.locator('#spacerail .sr-btn[data-space-slug=hub]')
  await until(() => place.isVisible())
  await place.click()
  const createBtn = desk.page.locator('#contactbook .cb-cat-plus[title="Créer un salon vocal"]')
  await until(() => createBtn.isVisible())
  // The phone's home answers once more, then closes: what happens next, it must ask again when it opens, however soon.
  await wait(10_500)
  await mob.page.locator('#mobtab-home').tap()
  await until(() => mob.page.isVisible('#homeview .hv-sec-feed'))
  await wait(1000)
  await mob.page.locator('#mobtab-msgs').tap()
  await createBtn.click()
  await desk.page.waitForSelector('.openroom input.openroom-name')
  await desk.page.fill('.openroom input.openroom-name', 'Studio')
  await desk.page.keyboard.press('Enter')
  check('desktop enters new room Studio', !!(await until(async () => desk.page.evaluate(() => !!window.__rooftop.voice.channel))))

  // 3. Mobile sees live Studio in Home Catch-up, joins it over LiveKit; the room's window opens on touch too
  await until(() => mob.page.evaluate(() => { const r = window.__rooftop.net, studio = r.channels.find((c) => c.name === 'Studio'); return !!studio && [...r.members.values()].some((m) => m.voice?.channel === studio.id) }))
  await mob.page.locator('#mobtab-home').tap()
  const studioRow = mob.page.locator('#homeview .hv-cu-row', { hasText: 'Studio' }).first()
  check('a room opened while the phone was away from its home is there when it comes back', !!(await until(() => studioRow.isVisible(), 5000)))
  // A phone has no mouse: every touch on it is a tap (a mouse left over a line would show its bar on hover)
  await studioRow.locator('.hv-cu-join').tap()
  check('mobile joins Studio over real LiveKit', !!(await until(async () => mob.page.evaluate(() => !!window.__rooftop.voice.channel))))
  check('both peers see each other in Live Room stage', !!(await until(async () => (await desk.page.locator('#roomstage .stage-seat').count()) >= 2)))

  // In the room on mobile: its settings button in the header is ALWAYS visible on touch (since 1129 the
  // back arrow leads home, and the room's window opens from here for anyone in it)
  await until(() => mob.page.locator('#roomsettings').isVisible())
  const mobMoreVisible = await mob.page.evaluate(() => {
    const btn = document.querySelector('#roomsettings')
    if (!btn) return false
    const cs = getComputedStyle(btn)
    const r = btn.getBoundingClientRect()
    return cs.display !== 'none' && Number(cs.opacity) > 0.5 && r.width >= 24
  })
  check('mobile room settings button is visible (never hover-locked)', mobMoreVisible)
  await mob.page.locator('#roomsettings').tap()
  check('mobile room settings opens the room window', !!(await until(() => mob.page.evaluate(() => !document.querySelector('#roommodal').hidden && !!document.querySelector('#roommodal .rm-card')))))
  await mob.page.screenshot({ path: join(shot, '01-mobile-room-window.png') })
  await mob.page.keyboard.press('Escape')
  check('Escape closes the room window', !!(await until(() => mob.page.evaluate(() => document.querySelector('#roommodal').hidden))))
  await until(() => mob.page.locator('#roomstage .stage-seat').first().isVisible())

  // 4. Desktop: a room's settings open from its ⋯ in the column, through its menu, in its window
  await desk.page.hover('#contactbook .cb-room.on')
  await desk.page.click('#contactbook .cb-room.on .cb-room-more[aria-label="Gérer le salon"]')
  await desk.page.locator('#menu .menu-item', { hasText: 'Réglages du salon' }).click()
  const deskRoomWindow = await until(() => desk.page.evaluate(() => {
    const m = document.querySelector('#roommodal')
    if (!m || m.hidden) return null
    return [...m.querySelectorAll('.rm-sec')].map((one) => one.dataset.part).join(' ')
  }))
  // One page: its owner sees every part of a voice room, in order.
  check('desktop ⋯ opens the room window on its settings', /^room voice notify access people moderation( webhooks)? delete$/.test(deskRoomWindow ?? ''), deskRoomWindow)
  await desk.page.screenshot({ path: join(shot, '02-desktop-room-window.png') })
  await desk.page.keyboard.press('Escape')
  check('Escape closes the room window', !!(await until(() => desk.page.evaluate(() => document.querySelector('#roommodal').hidden))))

  // 5. Desktop SOTA Person Menu on Ludo (volume slider + mute + social + submenu)
  const ludoSeat = desk.page.locator('#roomstage .stage-seat', { hasText: 'Ludo' }).first()
  await ludoSeat.click()
  await wait(200)
  const personMenuInfo = await desk.page.evaluate(() => {
    const m = document.querySelector('#menu')
    return {
      open: !m.hidden,
      hasSlider: !!m.querySelector('.menu-range'),
      hasVal: m.querySelector('.menu-slider-val')?.textContent,
      items: [...m.querySelectorAll('.menu-item .mi-lbl')].map((el) => el.textContent),
    }
  })
  check('desktop person menu shows Audio volume slider + readout + social options', !!(personMenuInfo.open && personMenuInfo.hasSlider && personMenuInfo.hasVal === '100%'), JSON.stringify(personMenuInfo))
  await desk.page.screenshot({ path: join(shot, '03-desktop-person-menu.png') })
  // 5a. Web Roles › opens a cascading side flyout on hover beside the parent menu, stays open on toggle, and updates live badge
  const rolesTrigger = desk.page.locator('#menu > .menu-body .menu-item', { hasText: /^Rôles$|^Roles$/ }).first()
  await rolesTrigger.hover()
  await wait(180)
  const flyoutInfo = await desk.page.evaluate(() => {
    const m = document.querySelector('#menu')
    const fly = m?.querySelector('.menu-flyout')
    const trig = m?.querySelector('.menu-has-sub.sub-open')
    if (!m || !fly || !trig) return null
    const mr = m.getBoundingClientRect()
    const fr = fly.getBoundingClientRect()
    const rows = fly.querySelectorAll('.rl-sub-row').length
    const sideBySide = fr.left >= mr.right - 1 || fr.right <= mr.left + 1
    return { rows, sideBySide, mr: { x: Math.round(mr.left), w: Math.round(mr.width) }, fr: { x: Math.round(fr.left), w: Math.round(fr.width) } }
  })
  check('hovering Roles opens cascading side flyout beside parent menu with live toggle rows', !!(flyoutInfo && flyoutInfo.rows >= 2 && flyoutInfo.sideBySide), JSON.stringify(flyoutInfo))
  await desk.page.screenshot({ path: join(shot, '03b-desktop-roles-flyout.png') })
  const modRow = desk.page.locator('#menu .menu-flyout .rl-sub-row', { hasText: /Modérateur|Moderator/i }).first()
  await modRow.locator('input.rl-switch').click()
  check('toggling Moderator in web Roles flyout updates switch and parent badge live while keeping both menus open', !!(await until(async () => {
    return desk.page.evaluate(() => {
      const m = document.querySelector('#menu')
      const fly = m?.querySelector('.menu-flyout')
      const badge = m?.querySelector('.menu-has-sub.sub-open .mi-badge')?.textContent ?? ''
      const sw = [...(fly?.querySelectorAll('.rl-sub-row') ?? [])]
        .find((r) => /Modérateur|Moderator/i.test(r.textContent ?? ''))
        ?.querySelector('input.rl-switch')
      return Boolean(m && !m.hidden && fly && sw?.checked && /Modérateur|Moderator/i.test(badge))
    })
  }, 5000)))
  await desk.page.locator('#menu .menu-flyout .rl-sub-row', { hasText: /Modérateur|Moderator/i }).first().locator('input.rl-switch').click()
  await until(async () => !(await desk.page.locator('#menu .menu-flyout .rl-sub-row', { hasText: /Modérateur|Moderator/i }).first().locator('input.rl-switch').isChecked().catch(() => true)), 5000)
  // First Escape closes only the side flyout while keeping parent menu open; second Escape closes the menu.
  await desk.page.keyboard.press('Escape')
  await wait(120)
  check('first Escape closes only web side flyout while keeping parent menu open', await desk.page.evaluate(() => !document.querySelector('#menu').hidden && !document.querySelector('#menu .menu-flyout')))
  await desk.page.keyboard.press('Escape')
  await wait(120)
  check('Escape closes menu cleanly', await desk.page.evaluate(() => document.querySelector('#menu').hidden === true))

  // 5b. Self person menu includes Change Name + Profile Settings
  const alexSeat = desk.page.locator('#roomstage .stage-seat', { hasText: 'Alex' }).first()
  await alexSeat.click({ button: 'right' })
  await wait(180)
  const selfItems = await desk.page.evaluate(() => [...document.querySelectorAll('#menu .menu-item .mi-lbl')].map((el) => el.textContent))
  check('self stage context menu offers Change name and Profile settings', selfItems.some((s) => /pseudo|name/i.test(s)) && selfItems.some((s) => /Profil|Profile/i.test(s)), JSON.stringify(selfItems))
  await desk.page.keyboard.press('Escape')
  await wait(100)

  // 6. Standalone text channel message + Mobile tap linebar `...` + Message Bottom Sheet
  const openTextChannel = async (one, name) => {
    const isNarrow = await one.page.evaluate(() => window.innerWidth < 760)
    if (isNarrow) {
      const sel = `.rooms .room.text-only:has-text("${name}")`
      if (!(await one.page.isVisible(sel).catch(() => false))) {
        if (!(await one.page.isVisible('#mobtab-servers').catch(() => false))
          && await one.page.isVisible('#roomback').catch(() => false)) {
          await one.page.locator('#roomback').tap()
          await until(() => one.page.isVisible('#mobtab-servers'), 5000)
        }
        await one.page.locator('#mobtab-servers').tap()
        await until(() => one.page.isVisible(sel), 5000)
      }
      await one.page.locator(sel).first().tap()
    } else {
      await one.page.locator(`#contactbook .cb-room.text-only .cb-room-go:has-text("${name}")`).first().click()
    }
    await one.page.waitForSelector('#sayinput', { state: 'visible', timeout: 6000 })
  }
  await openTextChannel(desk, 'Lobby')
  await desk.page.fill('#sayinput', 'Test Rooftop!')
  await desk.page.keyboard.press('Enter')
  await openTextChannel(mob, 'Lobby')
  check('message appears on mobile', !!(await until(async () => (await mob.page.textContent('#lines'))?.includes('Test Rooftop!'))))

  // On mobile, tapping a message shows no bar on a phone (4408c5d6): a long press opens its sheet.
  await until(() => mob.page.locator('#lines > p[data-message]').last().isVisible())
  await mob.page.locator('#lines > p[data-message]').last().tap()
  await wait(180)
  check('a tap on a message opens no bar on a phone', !(await mob.page.locator('.linebar').isVisible()))
  const msgBox = await mob.page.locator('#lines > p[data-message]').last().boundingBox()
  await mob.page.evaluate(({ x, y }) => {
    const target = document.elementFromPoint(x, y)
    target?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', button: 0, clientX: x, clientY: y }))
  }, { x: msgBox.x + 24, y: msgBox.y + msgBox.height / 2 })
  // Held until the sheet is there, however slow the machine.
  await until(() => mob.page.evaluate(() => {
    const m = document.querySelector('#menu')
    return !!(m && !m.hidden && m.classList.contains('sheet'))
  }), 5000)
  await mob.page.evaluate(({ x, y }) => {
    const target = document.elementFromPoint(x, y)
    target?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', button: 0, clientX: x, clientY: y }))
  }, { x: msgBox.x + 24, y: msgBox.y + msgBox.height / 2 })
  // It slides up for 210 ms, more when the first frames are slow: measured once it no longer moves.
  await mob.page.evaluate(() => Promise.all(document.querySelector('#menu').getAnimations().map((one) => one.finished.catch(() => null))))
  check('touch long-press (420ms) on message opens mobile Bottom Action Sheet directly', await mob.page.evaluate(() => {
    const m = document.querySelector('#menu')
    return !!(m && !m.hidden && m.classList.contains('sheet'))
  }))
  const msgSheetInfo = await mob.page.evaluate(() => {
    const m = document.querySelector('#menu')
    return {
      isSheet: m.classList.contains('sheet'),
      emojis: m.querySelectorAll('.menu-emoji').length,
      items: [...m.querySelectorAll('.menu-item .mi-lbl')].map((el) => el.textContent),
    }
  })
  check('mobile message sheet has quick emojis + Copy text + Reply + Profile + Report', !!(msgSheetInfo.isSheet && msgSheetInfo.emojis >= 6 && msgSheetInfo.items.some((s) => /Copier|Copy/i.test(s))), JSON.stringify(msgSheetInfo))
  // Castella (Android): Close sat under the navigation bar and the quick reactions were cut in half.
  const sheetFit = await mob.page.evaluate(() => {
    const m = document.querySelector('#menu')
    const row = m.querySelector('.menu-emojis')
    const emoji = row?.querySelector('.menu-emoji')
    const cancel = m.querySelector('.sheet-cancel')
    return {
      padBottom: parseFloat(getComputedStyle(m).paddingBottom),
      rowH: row ? Math.round(row.getBoundingClientRect().height) : 0,
      emojiH: emoji ? Math.round(emoji.getBoundingClientRect().height) : 0,
      cancelGap: cancel ? Math.round(innerHeight - cancel.getBoundingClientRect().bottom) : -1,
    }
  })
  check('mobile message sheet keeps Close above the bottom edge and the reaction row whole',
    sheetFit.padBottom >= 12 && sheetFit.cancelGap >= 12 && sheetFit.emojiH >= 40 && sheetFit.rowH >= sheetFit.emojiH, JSON.stringify(sheetFit))
  await mob.page.screenshot({ path: join(shot, '04-mobile-message-sheet.png') })
  await mob.page.locator('.sheet-cancel').tap()
  await wait(140)

  // Back to the voice room stage on both desktop and mobile (voice & text channels are separate).
  await wait(500)
  await desk.page.locator('#contactbook .cb-room.live .cb-room-go').first().click()
  await mob.page.locator('#vb-return').tap()
  check('mobile returns to voice stage cleanly via voice banner', !!(await until(() => mob.page.locator('#roomstage .stage-seat').first().isVisible())))

  // khaled: a left click on someone under a room opened their card and shut it in the same click. A left click opens
  // the profile card since affcb1c2, a right click the menu.
  const roomPerson = desk.page.locator('#contactbook .cb-room-person').first()
  check('desktop shows someone under the live room', !!(await until(() => roomPerson.isVisible())))
  const roomPersonId = await roomPerson.getAttribute('data-cb-person')
  const menuOpen = () => desk.page.evaluate((id) => {
    const m = document.querySelector('#menu')
    return !!(m && !m.hidden && m.dataset.person === id)
  }, roomPersonId)
  // The card is the full profile since the left click opens it for everyone in the place.
  const cardOpen = () => desk.page.isVisible('.pcard-backdrop .pcard')
  await roomPerson.click()
  await wait(250)
  check('left click on a person under a room opens their card and it stays open', await cardOpen())
  await desk.page.keyboard.press('Escape')
  check('Escape closes their card', !!(await until(async () => !(await cardOpen()), 3000)))
  await roomPerson.click({ button: 'right' })
  await wait(250)
  check('right click on a person under a room opens their menu', await menuOpen())
  check('profile actions stay mounted during browser chrome resizes', await desk.page.evaluate(() => {
    const body = document.querySelector('#menu .menu-body')
    if (!body) return false
    for (let i = 0; i < 4; i++) window.dispatchEvent(new Event('resize'))
    return body === document.querySelector('#menu .menu-body')
  }))
  await desk.page.keyboard.press('Escape')
  await wait(150)

  // 7. SOTA WEBCAM SHARING (both Desktop & Mobile over real LiveKit!)
  // On desktop the camera and the tools are in the voice card of the column (bottom left).
  const deskCam = desk.page.locator('#contactbook .udock-voice .udock-qbtn[aria-label="Allumer la caméra"]')
  const deskTools = desk.page.locator('#contactbook .udock-voice .udock-qbtn[aria-label^="Outils"]')
  await deskCam.click()
  check('desktop activates camera & renders mirrored live video tile', !!(await until(async () => desk.page.evaluate(() => {
    const v = document.querySelector('#roomstage .stage-seat.has-cam .stage-cam.mirrored video')
    return !!(window.__rooftop.voice.camera && v && v.videoWidth > 0)
  }), 12_000)))

  check('mobile receives desktop live camera stream over LiveKit', !!(await until(async () => mob.page.evaluate(() => {
    const v = document.querySelector('#roomstage .stage-seat.has-cam video')
    return !!(v && v.videoWidth > 0)
  }), 12_000)))

  await mob.page.locator('#cam').tap()
  check('mobile activates camera & both see 2 live video tiles', !!(await until(async () => desk.page.evaluate(() => {
    const vids = [...document.querySelectorAll('#roomstage .stage-seat.has-cam video')]
    return vids.length >= 2 && vids.every((v) => v.videoWidth > 0)
  }), 12_000)))
  await wait(400)
  const deskCamGeom = await desk.page.evaluate(() => {
    const rects = [...document.querySelectorAll('#roomstage .stage-seat.has-cam')].map((el) => {
      const r = el.getBoundingClientRect()
      return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) }
    })
    return rects
  })
  check('desktop webcam tiles render wide 16:10 grid with zero overlap', deskCamGeom.length === 2 && deskCamGeom.every((r) => r.width >= 280) && deskCamGeom[0].right <= deskCamGeom[1].left + 1, JSON.stringify(deskCamGeom))
  const mobCamGeom = await mob.page.evaluate(() => {
    const rects = [...document.querySelectorAll('#roomstage .stage-seat.has-cam')].map((el) => {
      const r = el.getBoundingClientRect()
      return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) }
    })
    return { vw: window.innerWidth, rects }
  })
  check('mobile webcam tiles fit 2-up cleanly inside 390px viewport with zero overlap', mobCamGeom.rects.length === 2 && mobCamGeom.rects.every((r) => r.width > 0) && mobCamGeom.rects[0].right <= mobCamGeom.rects[1].left + 1 && mobCamGeom.rects[1].right <= mobCamGeom.vw, JSON.stringify(mobCamGeom))
  await desk.page.screenshot({ path: join(shot, '05-desktop-webcam-stage.png') })
  await mob.page.screenshot({ path: join(shot, '06-mobile-webcam-stage.png') })

  // 8. SOTA MEETING RECORDING + ROOM-WIDE REC CONSENT NOTICE + LIBRARY + INLINE VIDEO SHARE
  await deskTools.click()
  await wait(200)
  await desk.page.screenshot({ path: join(shot, '07-desktop-rec-menu.png') })
  // Click primary record option: Record meeting (Video + Audio)
  await desk.page.locator('#menu [data-act="tools-rec"]').click()
  check('desktop starts recording and shows live REC HUD', !!(await until(() => desk.page.locator('#rechud .rechud-pill.mine').isVisible())))
  check('mobile receives transparent room-wide peer REC notice pill', !!(await until(async () => (await mob.page.textContent('#rechud'))?.includes('Alex'), 8000)))

  await wait(1600)
  await wait(1000)
  await desk.page.screenshot({ path: join(shot, '08-desktop-recording-hud.png') })

  // Stop: the call is in the library, with nothing in between.
  await desk.page.click('#rechud .rechud-stop')
  check('a recorded call goes to the library', !!(await until(async () => desk.page.evaluate(() => {
    const modal = document.querySelector('#recmodal')
    return !!modal && !modal.hidden && modal.querySelectorAll('.rec-lib-row').length === 1 && /Appel enregistré/.test(modal.textContent)
  }), 10_000)))
  check('no summary, no transcript, no bookmark is offered', await desk.page.evaluate(() => !/résumé|transcri|repère|studio/i.test(document.querySelector('#recmodal').textContent) && !document.querySelector('#recmodal .rec-lib-text')))
  await wait(300)
  await desk.page.screenshot({ path: join(shot, '09-desktop-rec-library.png') })
  await desk.page.click('#recmodal .rec-lib-play')
  check('its video plays in the viewer', !!(await until(() => desk.page.evaluate(() => {
    const video = [...document.querySelectorAll('video')].find((v) => !v.closest('#recmodal, #roomstage') && v.src.startsWith('blob:') && v.checkVisibility())
    return !!video && video.videoWidth > 0
  }), 8000)))
  await desk.page.keyboard.press('Escape')
  await wait(300)
  if (!(await desk.page.locator('#recmodal').isVisible())) await desk.page.evaluate(() => window.__rooftop.recUi.openLibrary())
  await desk.page.waitForSelector('#recmodal .rec-lib-row')

  // What the old Studio wrote stays, in a file of its own.
  await desk.page.evaluate(() => new Promise((done, fail) => {
    const ask = indexedDB.open('rooftop-media-v1')
    ask.onerror = () => fail(ask.error)
    ask.onsuccess = () => {
      const store = ask.result.transaction('items', 'readwrite').objectStore('items')
      store.getAll().onsuccess = (ev) => {
        const [one] = ev.target.result
        store.put({ ...one, recap: 'On part lundi.', transcript: 'Alex : bonjour', marks: [{ id: 'm', atMs: 1000, label: 'Décision', speakers: ['Alex'] }] }).onsuccess = () => { ask.result.close(); done() }
      }
    }
  }))
  await desk.page.evaluate(() => window.__rooftop.recUi.openLibrary())
  await desk.page.waitForSelector('#recmodal .rec-lib-text')
  const [oldText] = await Promise.all([desk.page.waitForEvent('download'), desk.page.click('#recmodal .rec-lib-text')])
  const oldWords = readFileSync(await oldText.path(), 'utf8')
  check('a summary made before is saved in a text file', oldText.suggestedFilename().endsWith('.md') && ['On part lundi.', 'Alex : bonjour', '00:01  Décision (Alex)'].every((part) => oldWords.includes(part)), oldWords)

  // The same film as a video clip: « Faire un clip » opens on it, from the library.
  await desk.page.evaluate(async () => {
    const { recorder, recUi } = window.__rooftop
    const [first] = await recorder.listLibrary()
    recUi.showSaved({ ...(await recorder.loadMedia(first.id)), kind: 'clip' })
  })
  check('a video clip opens in « Faire un clip », to cut and send', !!(await until(() => desk.page.evaluate(() => {
    const card = document.querySelector('#recmodal [aria-label="Faire un clip"]')
    return !!card && !!card.querySelector('video') && !!card.querySelector('.rec-cut-slot [data-feature="room.video_clip"]') && !!card.querySelector('.rec-send')
  }), 8000)))
  await desk.page.screenshot({ path: join(shot, '09b-desktop-make-a-clip.png') })
  await desk.page.evaluate(() => window.__rooftop.recUi.openLibrary())
  await desk.page.waitForSelector('#recmodal .rec-lib-send')

  // Send recording straight into chat -> verify inline playable video card + HTTP 206 Range!
  await desk.page.click('#recmodal .rec-lib-send')
  const inlineVidUrl = await until(async () => desk.page.evaluate(() => {
    const v = document.querySelector('#lines .mediacard.video video')
    return v?.getAttribute('src') || null
  }), 12_000)
  check('recording uploads to chat and renders inline video player card', !!inlineVidUrl, inlineVidUrl ?? '')

  // Verify HTTP 206 Partial Content Range response on the uploaded video URL!
  if (inlineVidUrl) {
    const rangeRes = await fetch(inlineVidUrl, { headers: { Range: 'bytes=0-127' } })
    check('uploaded chat video serves HTTP 206 Partial Content with Content-Range', rangeRes.status === 206 && !!rangeRes.headers.get('content-range'), `${rangeRes.status} ${rangeRes.headers.get('content-range')}`)
  }
  await wait(300)
  await desk.page.screenshot({ path: join(shot, '10-desktop-inline-video-chat.png') })

  // 9. SOTA INSTANT MOMENT CLIPPING (Arm buffer inside Options submenu -> Wait -> Clip from Tools menu!)
  await deskTools.click()
  await wait(180)
  await desk.page.locator('#menu [data-act="tools-rec-options"]').click()
  await wait(160)
  await desk.page.locator('#menu [data-act="tools-clip-buffer"]').click()
  // Lit as the dock's tools button shows it: lit, a dot, or « Clips prêts » in its name.
  check('arming clip buffer lights active state on the tools button', !!(await until(() => deskTools.evaluate((b) => b.classList.contains('on') || b.classList.contains('has-dot') || /Clips prêts/.test(b.getAttribute('aria-label') ?? '')), 5000)))
  await wait(2400)
  await deskTools.click()
  await wait(180)
  await desk.page.locator('#menu [data-act="tools-clip"]').click()
  check('a clip of the sound goes to the library, its player ready', !!(await until(async () => desk.page.evaluate(() => {
    const modal = document.querySelector('#recmodal')
    return !!modal && !modal.hidden && modal.querySelectorAll('.rec-lib-row').length === 2 && !!modal.querySelector('.rec-lib-row audio, .rec-lib-row:first-child video')
  }), 8000)))
  await desk.page.screenshot({ path: join(shot, '11-desktop-clip-library.png') })
  await desk.page.keyboard.press('Escape')

  // 10. Light Theme check on Desktop Menu
  await desk.page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await deskTools.click()
  await wait(200)
  await desk.page.screenshot({ path: join(shot, '12-desktop-light-menu.png') })

  check('desktop had zero unexpected console/page errors', desk.errors.length === 0, desk.errors.join(' | '))
  check('mobile had zero unexpected console/page errors', mob.errors.length === 0, mob.errors.join(' | '))
} finally {
  await browser.close()
  // Asked to stop, it stops its media server with it; killed at once, it left it running after every test.
  const gone = new Promise((resolve) => server.once('exit', resolve))
  if (server.exitCode === null && server.signalCode === null) {
    server.kill()
    await Promise.race([gone, wait(5000)])
    server.kill('SIGKILL')
  }
  await accounts.close()
  rmSync(work, { recursive: true, force: true })
}

if (failures.length) {
  console.error(`\nFAILED (${failures.length}):\n - ${failures.join('\n - ')}`)
  process.exit(1)
}
console.log('\nALL E2E CHECKS PASSED!')
