// The app in a browser, the page served at /app/ by the account service, as rooftop.gg serves it: two real
// browsers (Chromium with its fake microphone, nobody sees them), a throwaway server, a real call between
// them. French on a wide screen, English at a phone's width. Nothing here reaches a real server.
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { createServer as netServer } from 'node:net'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { signIn, startAccounts } from './account-service.mjs'
import { brokenLabels, crookedIcons, doorClear, lowContrast, offCenter } from './geometry.mjs'

const root = new URL('..', import.meta.url).pathname
const shot = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'web')
mkdirSync(shot, { recursive: true })

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (fn, ms = 20_000) => { const end = Date.now() + ms; for (;;) { const value = await fn().catch(() => undefined); if (value) return value; if (Date.now() > end) return value; await wait(150) } }
const freePort = () => new Promise((resolve) => { const s = netServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })

const accounts = await startAccounts({ app: join(root, 'dist', 'web') })
const work = mkdtempSync(join(tmpdir(), 'rooftop-web-'))
const port = await freePort()
const mediaUdp = await freePort()
const mediaTcp = await freePort()
const home = join(work, 'server-home')
mkdirSync(home)
const server = spawn(process.env.ROOFTOP_SERVER ?? join(root, 'dist', 'rooftop-server'), [], {
  env: { PATH: process.env.PATH, HOME: home, HOST: '127.0.0.1', PORT: String(port), ROOFTOP_DATA: join(work, 'server'), ROOFTOP_ACCOUNT_KEY: accounts.key, ROOFTOP_PASSWORD: '', ROOFTOP_PLACES: 'localhost', ROOFTOP_MAIN: 'hub', ROOFTOP_APP_ORIGIN: accounts.url, ROOFTOP_MEDIA_UDP: String(mediaUdp), ROOFTOP_MEDIA_TCP: String(mediaTcp), ROOFTOP_MEDIA_NODE_IP: '127.0.0.1' },
  stdio: 'ignore',
})
const front = `http://new.localhost:${port}`
check('throwaway server answers', !!(await until(async () => (await (await fetch(`http://127.0.0.1:${port}/api/info`)).json()).app === 'rooftop')))

const browser = await chromium.launch({ args: ['--disable-gpu', '--use-gl=disabled', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
const noise = /livekit|could not createOffer|Failed to load resource|WebSocket connection|net::ERR/i
async function visitor(locale, viewport, phone = false) {
  const context = await browser.newContext({ locale, viewport, hasTouch: phone, isMobile: phone, permissions: ['microphone', 'clipboard-read', 'clipboard-write'] })
  await context.addInitScript((address) => { window.rooftopConfig = { front: address } }, front)
  // The phone is an older Android WebView (a Play review device, 0.9.6) or iOS 15: no at(), no Object.hasOwn, no
  // AbortSignal.timeout. clients/web/polyfills.ts brings them back.
  if (phone) await context.addInitScript(() => {
    for (const kind of [Array, String, Object.getPrototypeOf(Int8Array)]) delete kind.prototype.at
    delete Object.hasOwn
    delete AbortSignal.timeout
  })
  // The visit counter of the real page stays out of a test.
  await context.route('https://zenhook.dev/**', (route) => route.abort())
  const page = await context.newPage()
  const errors = []
  const seen = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') seen.push(message.text()); if (message.type() === 'error' && !noise.test(message.text())) errors.push(message.text()) })
  await page.goto(`${accounts.url}/app/`)
  return { context, page, errors, seen }
}
const voiceOf = (page) => page.evaluate(() => window.__rooftop.voice.channel)
/** A new account is asked once how it starts (join, create, self-host): it skips, as most do. */
async function skipFirstLaunch(page) {
  await until(() => page.evaluate(() => !!window.__rooftop.home.me))
  if (await until(() => page.isVisible('#flc-skip'), 3000)) await page.click('#flc-skip')
}

try {
  // ---- one address, the same account as on the site
  const anna = await visitor('fr-FR', { width: 1440, height: 900 })
  const shown = (selector) => anna.page.isVisible(selector)
  check('the page is the browser version', await anna.page.evaluate(() => window.rooftop.platform === 'web' && document.documentElement.classList.contains('fluid')))
  check('no window buttons in a tab', !(await shown('#min')) && !(await shown('#quit')) && !(await shown('#max')))
  check('in French for a French browser', (await anna.page.textContent('#door')).includes('code'))
  await anna.page.screenshot({ path: join(shot, 'fr-sign-in.png') })
  for (const [width, height] of [[1440, 900], [1100, 700], [340, 600]]) {
    await anna.page.setViewportSize({ width, height })
    await wait(300)
    const clear = await doorClear(anna.page)
    check(`the sign-in form clears the language row at ${width}x${height}`, clear >= 8, `${clear} px`)
    await anna.page.screenshot({ path: join(shot, `fr-sign-in-${width}x${height}.png`) })
  }
  await anna.page.setViewportSize({ width: 1440, height: 900 })
  await signIn(anna.page, 'mika@example.com', 'Mika')
  check('signed in with the code, on the site\'s own address', !!(await until(async () => (await anna.page.textContent('#me')).includes('Mika'))))
  check('a place to talk and nothing else: no games, no tools', await anna.page.evaluate(() => !document.querySelector('[data-tab=games], [data-tab=tools], .games')))
  await skipFirstLaunch(anna.page)
  // ---- one place: Rooftop's, joined at once without voice. Messages comes first since fbb41b81; Rooftop's icon in the
  // rail (801c1895, 1c8a6261) opens its Lobby, the rooms in the column beside it.
  check('straight into Rooftop\'s place, without voice, Messages first', !!(await until(async () => (await anna.page.evaluate(() => window.__rooftop.net.status === 'online' && !window.__rooftop.voice.channel)) && await shown('#contactbook') && await shown('#spacerail .sr-dm.on'))))
  await anna.page.click('.sr-btn[title="Rooftop"]')
  check('its icon in the rail opens its Lobby, still without voice', !!(await until(async () => !(await voiceOf(anna.page)) && ((await anna.page.textContent('#talklabel')) ?? '').includes('Lobby'))))
  // The house and Messages left the top bar for the rail (801c1895), Espaces became the places under them (e727ed96, 1c8a6261).
  check('wide: the rail holds the house, Messages and the places (no « Inviter des potes »), the column the rooms', await anna.page.evaluate(() => document.querySelector('#win').classList.contains('extended') && !document.querySelector('#contactbook').hidden && !document.querySelector('#barlogo')) && await shown('.sr-btn.sr-home') && await shown('.sr-btn.sr-dm') && await shown('.sr-btn[title="Rooftop"]') && !(await anna.page.$('#topinvite')) && !(await shown('#navseg')) && !(await shown('#friends')))
  check('the rooms are listed in the column', !!(await until(() => anna.page.isVisible('#contactbook .cb-room.on:has-text("Lobby")'))))
  await anna.page.screenshot({ path: join(shot, 'fr-lobby-cold.png') })
  // A server opens on its text room, as the desktop app; the voice Lobby is looked at from the home's button, without joining.
  const lookAtLobby = () => anna.page.evaluate(() => window.__rooftop.openSpace(window.__rooftop.net.base, true))
  check('the server opened on its text room', await anna.page.evaluate(() => document.querySelector('#contactbook .cb-room.on')?.classList.contains('text-only')))
  await lookAtLobby()
  await until(() => anna.page.isVisible('.lobby-guide-toggle'), 5000)
  // The Lobby's guide hides at a press and stays hidden (its « Masquer » button must sit clear of the room header).
  check('the Lobby guide\'s « Masquer » is not under the room\'s head', await anna.page.evaluate(() => { const hide = document.querySelector('.lobby-guide-toggle'), box = hide?.getBoundingClientRect(); return !!box && hide.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)) }))
  await anna.page.click('.lobby-guide-toggle', { timeout: 5000 }).catch(() => {})
  check('« Masquer » folds the guide, and it is kept', !!(await until(() => anna.page.isVisible('.lobby-guide-pill'), 3000)) && !(await anna.page.isVisible('.lobby-guide-grid')) && (await anna.page.evaluate(() => localStorage.getItem('rooftop.lobby.guide.collapsed'))) === '1')
  await anna.page.click('.lobby-guide-pill', { timeout: 5000 }).catch(() => {})
  check('and its pill brings it back', !!(await until(() => anna.page.isVisible('.lobby-guide-grid'), 3000)))
  // A text channel has no stage (the wide room CSS must never leave the Lobby stage over text messages).
  await anna.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'annonces', kind: 'text' }))
  const textRoom = await until(() => anna.page.evaluate(() => document.querySelector('#contactbook .cb-room.text-only .cb-room-go')?.textContent?.trim() ?? ''), 5000)
  check('Rooftop has a text channel', !!textRoom)
  await anna.page.click('#contactbook .cb-room.text-only .cb-room-go:has-text("annonces")', { timeout: 5000 }).catch(() => {})
  check('a text channel shows no room stage', !!(await until(() => anna.page.evaluate((name) => (document.querySelector('#talklabel')?.textContent ?? '').includes(name) && getComputedStyle(document.querySelector('#roomstage')).display === 'none', 'annonces'), 5000)))
  await anna.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'delete', id: window.__rooftop.net.channels.find((c) => c.name === 'annonces')?.id }))
  // Back in the voice Lobby after a text room, its guide is there again.
  await anna.page.click('#spacerail .sr-home')
  await lookAtLobby()
  check('back in the Lobby, its guide is drawn again', !!(await until(() => anna.page.isVisible('.roomstage .lobby-guide-card'), 5000)))
  // What's new opened from the Lobby, the window narrowed and widened again, then closed: the guide and the voice button come back.
  await anna.page.click('#sbnews')
  await until(() => anna.page.isVisible('#notes'), 5000)
  await anna.page.setViewportSize({ width: 900, height: 900 })
  await until(() => anna.page.evaluate(() => document.querySelector('#win').classList.contains('compact')), 5000)
  await anna.page.setViewportSize({ width: 1440, height: 900 })
  await until(() => anna.page.evaluate(() => document.querySelector('#win').classList.contains('extended')), 5000)
  await anna.page.click('#notesclose', { timeout: 5000 }).catch(() => {})
  check('What\'s new closed after a resize gives the Lobby back its guide and its voice button', !!(await until(async () => await anna.page.isVisible('.roomstage .lobby-guide-card') && await anna.page.isVisible('.roomstage .stage-voice'), 5000)))
  // The guide's 74 px, the desktop app's, clear the room's head only: not under the invite banner (already below the head), not in the 56 px bar of a watched screen.
  const guideTop = () => anna.page.evaluate(() => getComputedStyle(document.querySelector('#roomstage')).paddingTop)
  check('the guide starts 74 px down, under the room\'s head', (await guideTop()) === '74px', await guideTop())
  check('under the invite banner, no 72 px gap', await anna.page.evaluate(() => { const banner = document.querySelector('#invitebanner'); banner.hidden = false; const top = getComputedStyle(document.querySelector('#roomstage')).paddingTop; banner.hidden = true; return top !== '72px' }))
  check('watching a screen, the bar keeps its own padding', await anna.page.evaluate(() => { const box = document.querySelector('#win'); box.classList.add('watching'); const top = getComputedStyle(document.querySelector('#roomstage')).paddingTop; box.classList.remove('watching'); return top === '0px' }))
  // The room's head shows no empty button: a friend's invite (#dminvite), hidden, was still drawn there.
  const emptyButtons = (page = anna.page) => page.evaluate(() => Array.from(document.querySelectorAll('.talkhead button'), (b) => b).filter((b) => b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden' && !b.textContent.trim() && !b.querySelector('svg, img')).map((b) => b.id || b.className))
  check('no empty button in the room\'s head', !(await emptyButtons()).length, (await emptyButtons()).join(', '))
  await anna.page.click('.roomstage .stage-voice')
  const made = await until(() => anna.page.evaluate(() => window.__rooftop.net.status === 'online' && !!window.__rooftop.net.info?.name))
  check('a room of Rooftop\'s, entered from the page', !!made, made ? '' : `${await anna.page.textContent('#door')} ${anna.seen.join(' | ')}`)
  check('in the room she pressed', !!(await until(() => voiceOf(anna.page))))
  check('she is on it', (await anna.page.evaluate(() => window.__rooftop.net.info?.name)) === 'Rooftop' && await anna.page.isVisible('#roomstage'))
  // Voice channels are strictly separated from text channels: full stage, zero embedded chat or fold button, direct Wizz in voice dock.
  check('first launch uses open mic, a solo stage with zero embedded text chat, and direct Wizz in voice dock', !(await anna.page.$('.keyrow')) && await anna.page.isVisible('.solo-copy') && await anna.page.evaluate(() => document.querySelector('#win').classList.contains('chat-closed') && !document.querySelector('#textfold')) && !(await anna.page.isVisible('#sayinput')) && await anna.page.isVisible('#contactbook .udock-wizz'))
  // The way out left the stage for one red button (94a174f4): the voice card's at the column's foot (785018e0).
  check('and the way out in the voice card at the column\'s foot', await anna.page.isVisible('#contactbook .udock-leave') && (await anna.page.getAttribute('#contactbook .udock-leave', 'title')) === 'Quitter le vocal')
  await anna.page.screenshot({ path: join(shot, 'fr-room.png') })
  check('no tab at a panel\'s edge any more', !(await anna.page.$('.foldtab')))
  check('no bar over the room: the stage starts level with the column, under the top bar', await anna.page.evaluate(() => Math.abs(document.querySelector('#roomstage').getBoundingClientRect().top - document.querySelector('#contactbook').getBoundingClientRect().top) <= 2))
  check('the room\'s name on the stage, green in its voice, « 1 en vocal » under it, « Inviter » at its right', await anna.page.evaluate(() => {
    const [stage, label, count, invite] = ['#roomstage', '#talklabel', '#roomcount', '#roominvite'].map((one) => document.querySelector(one).getBoundingClientRect())
    const live = document.querySelector('#talklabel').classList.contains('live')
    return live && label.top >= stage.top && label.bottom < stage.top + 60 && count.top >= label.bottom - 2 && invite.right <= stage.right && invite.left > label.right
  }) && ((await anna.page.textContent('#roomcount')) ?? '') === '1 en vocal' && !(await anna.page.$('#roomstate')))
  // The bar's search finds a friend or a room since a4429c28; the words of the messages are its « dans les messages » line.
  check('the bar\'s search, in its middle, says where it looks', await anna.page.evaluate(() => { const box = document.querySelector('#topsearch').getBoundingClientRect(); return Math.abs(box.left + box.width / 2 - innerWidth / 2) < 4 }) && ((await anna.page.textContent('#topsearch')) ?? '').includes('Rechercher un ami ou un salon'))
  await anna.page.click('#topsearch')
  check('it opens the search of friends and rooms, under it', await anna.page.evaluate(() => { const pop = document.querySelector('.searchpop.switchpop'); return !!pop && !pop.hidden && pop.getBoundingClientRect().top > document.querySelector('#topsearch').getBoundingClientRect().bottom - 1 && document.activeElement === pop.querySelector('.searchfield') }))
  await anna.page.keyboard.press('Escape')
  // The green card is the voice card at the column's foot (785018e0): « Lobby · Rooftop » and one red way out, no cross.
  check('the green card « Lobby · Rooftop » has no cross (Quitter le vocal leaves)', ((await anna.page.textContent('#contactbook .udock-return').catch(() => '')) ?? '') === 'Lobby · Rooftop' && await anna.page.isVisible('#contactbook .udock-leave') && !(await anna.page.$('#contactbook .udock-vtop button:not(.udock-conn-btn, .udock-return, .udock-leave)')))
  await anna.page.click('#contactbook .udock-qbtn[title="Outils"]')
  await anna.page.click('#menu [data-act="tools-soundbox"]')
  check('dock Soundbox opens from Tools menu in voice bar', await anna.page.isVisible('#board.sound'))
  check('dock Soundbox shows the 8 Rooftop starters without retired legacy clips', (await anna.page.$$('#board.sound [data-box]')).length === 8 && await anna.page.isVisible('#board.sound [data-box="airhorn"]') && await anna.page.isVisible('#board.sound [data-box="levelup"]') && !(await anna.page.$('#board.sound [data-box="retired_clip"]')))
  await wait(160)
  await anna.page.screenshot({ path: join(shot, 'fr-soundbox.png') })
  await anna.page.keyboard.press('Escape')
  // Her name, changed: a right-click on her own face on stage, or the profile first in the settings.
  const annaMe = await anna.page.evaluate(() => window.__rooftop.net.me)
  await anna.page.click(`.stage-seat[data-id="${annaMe}"]`, { button: 'right' })
  check('a right-click on her own face offers to change her name', !!(await until(async () => ((await anna.page.textContent('#menu').catch(() => '')) ?? '').includes('Changer de pseudo'), 3000)))
  await anna.page.keyboard.press('Escape')
  // The dock's gear opens Audio & Vidéo since 785018e0; her card beside it leads to « Profil et réglages ».
  await anna.page.click('#contactbook .udock-profile')
  await anna.page.click('#menu.statusmenu .status-settings')
  check('and her profile, first in the settings, has it beside her photo', !!(await until(() => anna.page.isVisible('#settings button:has-text("Modifier")') || anna.page.isVisible('#settings button:has-text("Changer de pseudo")'), 3000)))
  await wait(220)
  await anna.page.screenshot({ path: join(shot, 'fr-profile.png') })
  const profileLabels = await brokenLabels(anna.page)
  check('every button label of the settings is whole, on one line', !profileLabels.length, profileLabels.join(', '))
  await anna.page.keyboard.press('Escape')
  await until(() => anna.page.isHidden('#settings'), 3000)

  // MSN status popover from her card at the column's foot (785018e0): Away, personal message, Busy, and back Online.
  const openStatus = () => anna.page.click('#contactbook .udock-profile')
  await openStatus()
  await anna.page.waitForSelector('#menu.statusmenu')
  await wait(160)
  await anna.page.screenshot({ path: join(shot, 'fr-status-popover.png') })
  const popContrast = await lowContrast(anna.page)
  check('MSN status popover passes WCAG 2.2 AA contrast', !popContrast.length, popContrast.join(' ; '))
  check('the status popover opens with the cursor in the message, not in its emoji', await anna.page.evaluate(() => document.activeElement?.className) === 'mood-in')
  await anna.page.keyboard.press('Escape')
  check('a field pressed as the popover opens keeps the cursor', await anna.page.evaluate(async () => {
    document.querySelector('#contactbook .udock-profile').click()
    const expiry = document.querySelector('#menu.statusmenu .mood-expiry')
    expiry.focus()
    for (let i = 0; i < 3; i++) await new Promise((done) => requestAnimationFrame(done))
    return document.activeElement === expiry
  }))
  await anna.page.click('#menu.statusmenu .status-opt[data-status=away]')
  check('status dot updates to amber Away', !!(await until(() => anna.page.isVisible('#contactbook .udock-profile .cb-ava[data-status=away]'), 3000)))
  await openStatus()
  await anna.page.waitForSelector('#menu.statusmenu .mood-in')
  await anna.page.fill('#menu.statusmenu .mood-in', 'De retour dans 5 min')
  await anna.page.press('#menu.statusmenu .mood-in', 'Enter')
  check('personal message updates in profile card', !!(await until(async () => ((await anna.page.textContent('#contactbook .udock-profile .udock-sub')) ?? '').includes('De retour dans 5 min'), 3000)))
  if (await anna.page.isVisible('#menu')) await anna.page.keyboard.press('Escape')
  await openStatus()
  await anna.page.waitForSelector('#menu.statusmenu .mood-clear')
  await anna.page.click('#menu.statusmenu .mood-clear')
  await anna.page.click('#menu.statusmenu .status-opt[data-status=online]')
  check('status returns to Online', !!(await until(() => anna.page.isVisible('#contactbook .udock-profile .cb-ava[data-status=online]'), 3000)))

  // ---- the link, then someone at a phone's width in English
  const labels = await brokenLabels(anna.page)
  check('every button label is whole, on one line', !labels.length, labels.join(', '))
  // The chevrons beside a dock button are tall on purpose (geometry.mjs says it of .dock-chev): the voice card's are .udock-schev (785018e0).
  // The voice card's four tools are one row of equal actions filling the card, as in the desktop app (render_user_dock): not lone icons.
  // Its mic, headphones and gear are narrower than tall since 28120f03, to leave room for the name.
  // Under the stage, the same: 32 px for the mic and the headphones beside their chevrons, 36 px to leave (held by iso.mjs).
  const crooked = (await crookedIcons(anna.page)).filter((one) => !/udock-(schev|qbtn|smain|gear)|^(mic|head) 32\.0x34\.0|^leave 36\.0x34\.0/.test(one))
  check('icon buttons are square, their icon in the middle', !crooked.length, crooked.join(' ; '))
  // The room's writing is two rows on purpose since 9f56f3e8 (the words over its buttons): its row is not one middle line.
  const off = (await offCenter(anna.page)).filter((one) => !one.startsWith('#say:'))
  check('icons and labels sit on their center lines', !off.length, off.join(' ; '))
  const contrastRoom = await lowContrast(anna.page)
  check('C1 live room passes WCAG 2.2 AA contrast', !contrastRoom.length, contrastRoom.join(' ; '))
  // No friend yet: « Invite » copies the room's link at once.
  await anna.page.click('#roominvite')
  const link = await until(() => anna.page.evaluate(() => navigator.clipboard.readText()))
  check('Invite copies the one link', (link ?? '').startsWith(`${accounts.url}/i/`), String(link))
  const ben = await visitor('en-US', { width: 390, height: 844 }, true)
  // Its words since d319579f: « Enter your email », a 6-digit code sent, no password.
  check('in English for an English browser', (await ben.page.textContent('#door')).includes('Enter your email'))
  await wait(1500)
  await ben.page.screenshot({ path: join(shot, 'en-phone-sign-in.png') })
  check('on a phone the sign-in form clears the language row', (await doorClear(ben.page)) >= 8, `${await doorClear(ben.page)} px`)
  await signIn(ben.page, 'kai@example.com', 'Kai')
  await until(() => ben.page.evaluate(() => window.__rooftop.net.status === 'online'))
  await skipFirstLaunch(ben.page)
  await ben.page.click('#mobtab-home')
  await ben.page.screenshot({ path: join(shot, 'en-phone-nobody.png') })
  check('at this width, the column', await ben.page.evaluate(() => document.querySelector('#win').classList.contains('compact')))
  // The home is the one column at this width (e727ed96; no .col on the home since a235f29a).
  const col = await ben.page.evaluate(() => { const box = document.querySelector('#homeview').getBoundingClientRect(); return { left: box.left, right: innerWidth - box.right } })
  check('centred in the page', Math.abs(col.left - col.right) < 2, JSON.stringify(col))
  // The Hall's list of rooms is the home's since e727ed96: a room's line names who is in it, with its Join.
  const benLobby = '#homeview .hv-cu-row:has-text("Lobby")'
  check('Rooftop\'s rooms say who is in each, before he is in', !!(await until(async () => ((await ben.page.textContent(benLobby).catch(() => '')) ?? '').includes('Mika'), 10_000)), await ben.page.textContent('#homeview'))
  // The Servers tab shows the place's rooms beside the rail, and stays there: the next drawing reopened the home.
  await ben.page.click('#mobtab-servers')
  check('the Servers tab shows the place\'s rooms, not the home', !!(await until(() => ben.page.evaluate(() => document.querySelector('#homeview').hidden && document.querySelector('.mob-srv-head .mob-srv-name')?.textContent === 'Rooftop'), 3000)))
  await wait(600)
  check('and the home does not come back over them', await ben.page.evaluate(() => document.querySelector('#homeview').hidden && !document.querySelector('#win').classList.contains('home-open')))
  await ben.page.click('#mobtab-home')
  check('the Home tab brings the home back', !!(await until(() => ben.page.isVisible(benLobby), 3000)))
  // From the home, through the Profile tab: closing Settings painted before the Servers flag was set, and the home came back (Astra).
  await ben.page.click('#mobtab-prof')
  await until(() => ben.page.evaluate(() => !document.querySelector('#settings').hidden), 3000)
  await ben.page.click('#mobtab-servers')
  check('Profile then Servers shows the place\'s rooms at the first press', !!(await until(() => ben.page.evaluate(() => document.querySelector('#homeview').hidden && document.querySelector('.mob-srv-head .mob-srv-name')?.textContent === 'Rooftop'), 3000)))
  await ben.page.click('#mobtab-home')
  await until(() => ben.page.isVisible(benLobby), 3000)
  await ben.page.click(`${benLobby} .hv-cu-join`)
  check('a press brings him in', !!(await until(() => ben.page.evaluate(() => window.__rooftop.net.status === 'online'))))
  check('into her room', !!(await until(async () => (await voiceOf(ben.page)) === await voiceOf(anna.page))))
  check('no page scrolls sideways', await ben.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

  // ---- the same link pressed by someone with nothing: the page, the app first, then the account or no account
  const cleo = await browser.newContext({ locale: 'fr-FR', viewport: { width: 1280, height: 800 } })
  await cleo.addInitScript((address) => { window.rooftopConfig = { front: address } }, front)
  await cleo.route('https://zenhook.dev/**', (route) => route.abort())
  const pressed = await cleo.newPage()
  // The page knocks at the app first (rooftop://), and some Chromium builds hold the load event on that knock: the door is what counts.
  await pressed.goto(link, { waitUntil: 'domcontentloaded' })
  await pressed.waitForSelector('#door .act.first')
  await wait(600)
  await pressed.screenshot({ path: join(shot, 'fr-link.png') })
  const door = await pressed.textContent('#door')
  check('it names the server and offers the app first', door.includes('Rejoindre') && (await pressed.textContent('#door .act.first')).includes('appli'), door)
  check('and asks nothing else before', !(await pressed.$('#door input')))
  check('no anonymous guest entry is offered on the invite door', !(await pressed.$('#door [data-act=guest]')))
  await pressed.click('#door .act:not(.first)')
  await signIn(pressed, 'lumi@example.com', 'Lumi')
  check('with the account she goes straight in, nothing asked twice', !!(await until(() => pressed.evaluate(() => window.__rooftop.net.status === 'online'))))
  check('the key leaves the address', !(await pressed.evaluate(() => location.hash)) && (await pressed.evaluate(() => location.pathname)).startsWith('/app/'))
  await cleo.close()
  await ben.page.screenshot({ path: join(shot, 'en-phone-room.png') })
  check('first launch defaults to open mic with no Push-to-Talk setup wall', !(await ben.page.$('.keyrow')) && !(await anna.page.$('.keyrow')) && (await anna.page.evaluate(() => window.__rooftop.voice.settings.mode)) === 'voice')
  // Explicitly switch both to Push-to-Talk to verify PTT on phone (hold mic) and desktop (key bind) still works end-to-end.
  // The test browser's mic is a beep, which the AI noise filter removes on purpose: the filter is off here, the sound goes out.
  await ben.page.evaluate(() => window.__rooftop.voice.setSettings({ mode: 'ptt', noise: 'off' }))
  await anna.page.evaluate(() => window.__rooftop.voice.setSettings({ mode: 'ptt', noise: 'off' }))
  await until(() => ben.page.evaluate(() => (document.querySelector('#mic')?.textContent ?? '').includes('Hold to talk')), 5000)
  check('on a touch screen in PTT mode no key to pick: the mic is held', !(await ben.page.$('.keyrow')) && (await ben.page.textContent('#mic')).includes('Hold to talk'))
  check('on the phone too, no empty button in the room\'s head', !(await emptyButtons(ben.page)).length, (await emptyButtons(ben.page)).join(', '))
  const benId = await ben.page.evaluate(() => window.__rooftop.net.me)
  await ben.page.dispatchEvent('#mic', 'pointerdown', { isPrimary: true, pointerId: 1, pointerType: 'touch' })
  check('his thumb down: it goes out', !!(await until(() => ben.page.evaluate(() => window.__rooftop.voice.transmitting), 5000)))
  check('she hears him', !!(await until(() => anna.page.evaluate((id) => window.__rooftop.voice.speaking(id), benId), 15_000)))
  await ben.page.dispatchEvent('#mic', 'pointerup', { isPrimary: true, pointerId: 1, pointerType: 'touch' })
  check('his thumb up: silence', !!(await until(() => ben.page.evaluate(() => !window.__rooftop.voice.transmitting), 3000)))

  // ---- a real call: her key in the page, his ears in another browser
  const annaId = await anna.page.evaluate(() => window.__rooftop.net.me)
  await anna.page.click('.keyrow .act', { timeout: 30_000 })
  await anna.page.keyboard.press('v')
  await anna.page.waitForSelector('.keyrow', { state: 'detached' })
  // A click on the empty stage, under the faces.
  await anna.page.mouse.click(700, 760)
  await until(() => ben.page.evaluate((id) => !window.__rooftop.voice.speaking(id), annaId), 4000)
  check('nothing goes out before the key', !(await until(() => ben.page.evaluate((id) => window.__rooftop.voice.speaking(id), annaId), 1500)))
  await anna.page.keyboard.down('v')
  check('she holds her key: it goes out', !!(await until(() => anna.page.evaluate(() => window.__rooftop.voice.transmitting), 5000)))
  check('he hears her, in another browser', !!(await until(() => ben.page.evaluate((id) => window.__rooftop.voice.speaking(id), annaId), 15_000)))
  const received = await ben.page.evaluate(async () => Object.values(await window.__rooftop.voice.stats()).map((peer) => peer.audio))
  check('and sound really arrives', received.some((packets) => packets > 0), JSON.stringify(received))
  await anna.page.keyboard.up('v')
  check('she lets go: silence', !!(await until(() => anna.page.evaluate(() => !window.__rooftop.voice.transmitting), 3000)))
  await ben.page.evaluate(() => window.__rooftop.voice.setSettings({ mode: 'voice' }))
  await anna.page.evaluate(() => window.__rooftop.voice.setSettings({ mode: 'voice' }))

  // ---- one way back, the arrow's and the browser's
  const call = await voiceOf(ben.page)
  // On a phone the settings are the Profile tab (94a174f4: one single Profile button).
  await ben.page.click('#mobtab-prof')
  await ben.page.waitForSelector('#settings:not([hidden])')
  await ben.page.screenshot({ path: join(shot, 'en-phone-settings.png') })
  await ben.page.goBack()
  check('the browser\'s back closes settings', !!(await until(() => ben.page.isHidden('#settings'))))
  // In a room of Rooftop's in compact mode: live room view shows stage + topic + chat with zero horizontal overflow, and back returns to /list while keeping the call.
  check('his call goes on, live room in compact mode with zero horizontal overflow', (await voiceOf(ben.page)) === call && await ben.page.isVisible('#leave') && await ben.page.isVisible('#roomstage') && await ben.page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth && document.querySelector('.rooms').scrollWidth <= document.querySelector('.rooms').clientWidth))
  // The arrow goes back to the server's rooms; the home, one tab away, shows the room his call is in.
  await ben.page.click('#roomback')
  await ben.page.click('#mobtab-home')
  check('back to Hall keeps the call and shows live room cards with zero overflow', (await voiceOf(ben.page)) === call && !!(await until(() => ben.page.isVisible('#homeview .hv-cu-row .hv-cu-join:has-text("Return")'), 3000)) && await ben.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('#homeview').scrollWidth <= document.querySelector('#homeview').clientWidth))
  await wait(220)
  await ben.page.screenshot({ path: join(shot, 'en-phone-list.png') })

  // ---- the next visit: known, straight back in the place
  await anna.page.goto(`${accounts.url}/app/`)
  check('she comes back signed in', !!(await until(async () => (await anna.page.textContent('#me')).includes('Mika'))))
  check('straight back in Rooftop\'s place', !!(await until(() => anna.page.evaluate(() => window.__rooftop.net.status === 'online'))))
  if (!(await until(() => voiceOf(anna.page), 8000))) {
    await anna.page.click('.sr-btn[title^="Rooftop"]')
    await anna.page.click('.roomstage .stage-voice')
  }
  check('and in voice again', !!(await until(() => voiceOf(anna.page))))

  // ---- a hosted place's own /join redirects browsers to the unified modern app at /i/<slug>
  const placeHost = new URL(await anna.page.evaluate(() => window.__rooftop.net.base)).host
  const placeSlug = placeHost.split('.')[0]
  const joinRedir = await fetch(`http://${placeHost}/join?lang=fr`, { redirect: 'manual' })
  check('hosted /join redirects 302 to the unified app /i/<slug>', joinRedir.status === 302 && joinRedir.headers.get('location') === `${accounts.url}/i/${placeSlug}?lang=fr`, `${joinRedir.status} ${joinRedir.headers.get('location')}`)
  // ---- a page on another address may not create a server
  const stranger = await anna.context.newPage()
  await stranger.goto(`http://127.0.0.1:${port}/`)
  const refused = await stranger.evaluate(async (address) => { try { await fetch(`${address}/api/places`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x' }) }); return false } catch { return true } }, front)
  check('another page cannot create a server', refused)
  await stranger.close()

  // A browser's notifications: its own permission first, at a press, with a friend to hear from.
  const tellers = await Promise.all(['Nyx', 'Ivy'].map(async (name) => {
    const context = await browser.newContext({ locale: 'fr-FR', viewport: { width: 640, height: 800 } })
    await context.addInitScript((address) => {
      window.rooftopConfig = { front: address }
      window.told = []
      window.Notification = class {
        static permission = 'default'
        static requestPermission = async () => (window.Notification.permission = 'granted')
        constructor(title, options) { window.told.push({ title, ...options }); window.lastTold = this }
        close() { this.closed = true }
      }
    }, front)
    await context.route('https://zenhook.dev/**', (route) => route.abort())
    const page = await context.newPage()
    await page.goto(`${accounts.url}/app/`)
    await signIn(page, `${name.toLowerCase()}@example.com`, name)
    await until(() => page.evaluate(() => window.__rooftop.net.status === 'online'))
    await skipFirstLaunch(page)
    // At this width Messages is the bottom tab (e727ed96).
    await page.click('#mobtab-msgs')
    await page.waitForSelector('#friends')
    return page
  }))
  const [dora, elia] = tellers
  check('no friend yet: the browser is not asked anything', !(await dora.$('.notifyask')))
  await dora.evaluate(() => window.__rooftop.home.add('Ivy'))
  await elia.waitForSelector('.knownrow.ask')
  await elia.click('.knownrow.ask .act.first')
  await dora.waitForSelector('.knownrow.friend')
  check('with a friend: the page offers it, the browser has asked nothing yet', !!(await until(() => dora.$('.notifyask'))) && (await dora.evaluate(() => window.Notification.permission)) === 'default')
  await dora.screenshot({ path: join(shot, 'web-notify-ask.png') })
  await dora.click('.notifyask .act.first')
  check('at the press the browser asks, and the offer is gone', !!(await until(async () => (await dora.evaluate(() => window.Notification.permission)) === 'granted' && !(await dora.$('.notifyask')))))
  const doraId = await elia.evaluate(() => [...window.__rooftop.home.friends.values()][0].id)
  await dora.evaluate(() => { document.hasFocus = () => false })
  await elia.evaluate((to) => window.__rooftop.home.say(to, 'coucou'), doraId)
  check('away from the tab, the browser says who and what', !!(await until(() => dora.evaluate(() => window.told.at(-1)?.title === 'Ivy' && window.told.at(-1)?.body === 'coucou'))))
  await dora.evaluate(() => window.lastTold.onclick())
  check('a click opens the conversation', !!(await until(() => dora.evaluate(() => document.querySelector('#win').classList.contains('dm')))))
  await Promise.all(tellers.map((page) => page.context().close()))

  const contrastList = await lowContrast(anna.page)
  check('C1 the rooms column and the live room pass WCAG 2.2 AA contrast', !contrastList.length, contrastList.join(' ; '))
  await anna.page.screenshot({ path: join(shot, 'fr-room-live.png') })
  await anna.page.click('#contactbook .udock-leave')
  check('Leaving voice: still in the room\'s text, no call controls', !!(await until(async () => anna.page.evaluate(() => {
    const noControls = ['#micgroup', '#headgroup', '#mic', '#micmore', '#head', '#headmore', '#docktools', '#leave'].every((sel) => getComputedStyle(document.querySelector(sel)).display === 'none')
    return noControls && !window.__rooftop.voice.channel && window.__rooftop.net.status === 'online' && !!document.querySelector('.roomstage .stage-voice:not(.leave)')
  }))))
  // Zero-friction room open: the column's « + » of its voice rooms (1c8a6261), Enter with an empty name -> opens "Salon de Mika" and enters immediately.
  await anna.page.click('#contactbook .cb-cat-plus[title="Créer un salon vocal"]')
  await anna.page.waitForSelector('.openroom input.openroom-name')
  await anna.page.screenshot({ path: join(shot, 'fr-open-room.png') })
  await anna.page.keyboard.press('Enter')
  check('one-click open room creates default name and enters voice', !!(await until(async () => {
    const label = (await anna.page.textContent('#talklabel').catch(() => '')) ?? ''
    return label.includes('Salon de Mika') && !!(await voiceOf(anna.page))
  }, 10_000)))
  await anna.page.screenshot({ path: join(shot, 'fr-room-created.png') })
  // Looking at a standalone text channel while in voice: emerald L-frame strip names the active voice channel and returns in 1 click.
  await anna.page.click('#contactbook .cb-room.text-only .cb-room-go:has-text("Lobby")')
  check('standalone text channel open while in voice shows emerald return strip inside L-frame', !!(await until(async () => ((await anna.page.textContent('#talklabel')) ?? '').includes('Lobby'))) && await anna.page.isVisible('#voicebanner') && await anna.page.isVisible('#sayinput'))
  await anna.page.screenshot({ path: join(shot, 'fr-messages-live.png') })
  await anna.page.click('#vb-return')
  check('the « In voice » bar returns straight to the active room', !!(await until(async () => (await anna.page.isVisible('#roomstage')) && ((await anna.page.textContent('#talklabel')) ?? '').includes('Salon de Mika'))))
  // Status bar: What's new button opens the centered floating modal over the live room, and clicking backdrop dismisses it.
  await anna.page.click('#sbnews')
  check('status bar What\'s new opens floating modal over live workspace', !!(await until(async () => (await anna.page.isVisible('#notes .notes-card')) && (await anna.page.isVisible('#roomstage')))))
  await anna.page.waitForTimeout(220)
  await anna.page.screenshot({ path: join(shot, 'fr-statusbar-notes.png') })
  await anna.page.mouse.click(20, 120)
  check('clicking outside the modal closes What\'s new', !!(await until(() => anna.page.isHidden('#notes'))))
  check('no error on any page', !anna.errors.length && !ben.errors.length, [...anna.errors, ...ben.errors].slice(0, 4).join(' | '))
} finally {
  await browser.close().catch(() => undefined)
  server.kill()
  accounts.close()
  rmSync(work, { recursive: true, force: true })
}

console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
