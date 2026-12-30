// A message with files, from the tap to the server (docs/sending.md), on the web app against a real server whose
// antivirus stops and comes back. In French then in English, each state photographed.
//   npm run build:web && npm run build:server && node tests/upload-states.mjs [--only=fr|en] [--out=folder]
//     [--part=main,dock,room,tabs] [--engine=chromium|firefox|webkit]   the photographs are Chromium's
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { engine } from './calls.mjs'
import { fakeClamd } from './clamd-fake.mjs'
import { startRooftop, until, wait } from './harness.mjs'
import { PERM, SYSTEM_ROLE_IDS } from '../shared/roles.ts'

const root = new URL('..', import.meta.url).pathname
const flag = (name) => process.argv.find((one) => one.startsWith(`--${name}=`))?.split('=')[1]
const out = flag('out') ?? join(root, 'dist', 'shots', 'upload-states')
mkdirSync(out, { recursive: true })
const parts = (flag('part') ?? 'main,dock,room,tabs').split(',')
const named = flag('engine') ?? 'chromium'
const chromium = named === 'chromium'
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

/** A picture that looks like one, and weighs like one: the same bytes twice would be kept once. */
const picture = async (hue, width = 1200, height = 800) => {
  const noise = await sharp({ create: { width, height, channels: 3, background: '#000', noise: { type: 'gaussian', mean: 128, sigma: 18 } } }).png().toBuffer()
  const scene = Buffer.from(`<svg width="${width}" height="${height}"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="hsl(${hue},60%,30%)"/><stop offset=".6" stop-color="hsl(${hue + 40},75%,62%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="${width * 0.68}" cy="${height * 0.42}" r="90" fill="#ffe9b8"/><path d="M0 ${height} V560 L260 380 L470 560 L700 330 L980 590 L1200 450 V${height} Z" fill="hsl(${hue},45%,16%)"/></svg>`)
  return sharp(scene).composite([{ input: noise, blend: 'soft-light' }]).jpeg({ quality: 95 }).toBuffer()
}
const EICAR = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}', '$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('')

const words = {
  fr: { sending: 'Envoi…', ours: 'Souci de notre côté, ça partira tout seul', offline: 'En attente de connexion', failed: 'Pas envoyé', retry: 'Réessayer', refused: 'Ce fichier contient un virus', sent: 'Envoyé' },
  en: { sending: 'Sending…', ours: 'Problem on our side, it will send by itself', offline: 'Waiting for connection', failed: 'Not sent', retry: 'Retry', refused: 'This file contains a virus', sent: 'Sent' },
}
const clamd = await fakeClamd()
const r = await startRooftop({ serverEnv: { ROOFTOP_CLAMD: clamd.address } })
const other = chromium ? undefined : await engine(named)
if (other) console.log(`${named} ${other.version()}`)
/** Someone in the browser asked for. */
const person = (name, opts = {}) => r.person(name, undefined, { ...opts, ...(other ? { browser: other, permissions: [] } : {}) })
const text = (page, what) => page.textContent(what).catch(() => '').then((said) => said ?? '')
const pending = '#lines > p.pending'
const state = `${pending} .sendstate`

/** What a screen reader is given to say. */
const listen = (context) => context.addInitScript(() => {
  window.said = []
  new MutationObserver((all) => { for (const one of all) for (const node of one.addedNodes) if (node.parentElement?.id === 'sendsaid') window.said.push(node.textContent) }).observe(document, { childList: true, subtree: true })
})

const photograph = async (page, name) => { if (!chromium) return; await page.mouse.move(700, 5); await wait(250); await page.screenshot({ path: join(out, `web-${name}.png`) }) }
const sendOn = async (page, files, say = '') => {
  await page.click('#say .say-plus')
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#menu [data-plus="file"]')])
  await chooser.setFiles(files.map(([name, mimeType, buffer]) => ({ name, mimeType, buffer })))
  await page.waitForSelector('#tray .tile')
  if (say) await page.fill('#sayinput', say)
  await page.focus('#sayinput')
  await page.keyboard.press('Enter')
}
const has = (who, say) => until(async () => (await who.page.locator('#lines > p[data-message]', { hasText: say }).locator('.pic, .filecard, .mediacard').count()) > 0, 30_000)
const times = (who, say) => who.page.locator('#lines > p[data-message]', { hasText: say }).count()
/** What the page keeps on the device, as the disk has it. */
const onDisk = (page) => page.evaluate(async () => {
  const db = await new Promise((done, fail) => { const q = indexedDB.open('rooftop-sending-v1'); q.onsuccess = () => done(q.result); q.onerror = fail })
  if (!db.objectStoreNames.contains('messages')) { db.close(); return { messages: 0, files: 0, clear: '' } }
  const get = (store) => new Promise((done) => { const q = db.transaction(store).objectStore(store).getAll(); q.onsuccess = () => done(q.result) })
  const [messages, files, keys] = await Promise.all(['messages', 'files', 'keys'].map(get))
  db.close()
  const clear = [...messages, ...files].map((one) => new TextDecoder('latin1').decode(one.data)).join('')
  return { messages: messages.length, files: files.length, clear, out: keys[0]?.extractable }
})
const openDm = async (who, other) => {
  await who.page.click('#spacerail .sr-dm')
  await who.page.locator('#contactbook .cb-friend-go', { hasText: other.name }).first().click()
  await until(() => who.page.isVisible('#sayinput'))
}
/** The server answers nothing to an encrypted file: its antivirus cannot read one. */
const noSealed = (page) => page.route(/encrypted=1/, (route) => route.fulfill({ status: 503, json: { error: 'server busy, retry shortly' }, headers: { 'access-control-allow-origin': '*' } }))

async function story(lang) {
  const t = words[lang]
  const [ana, ben] = [await person(lang === 'fr' ? 'Anouk' : 'Alice', { locale: lang === 'fr' ? 'fr-FR' : 'en-US', context: listen }), await person(lang === 'fr' ? 'Bruno' : 'Brian')]
  const page = ana.page
  await page.setViewportSize({ width: 1180, height: 760 })
  const shot = (name) => photograph(page, `${name}-${lang}`)
  const send = (files, say) => sendOn(page, files, say)
  const open = async () => { if (!(await until(() => page.isVisible('#sayinput'), 3000))) { await page.click('#spacerail [data-space-slug="hub"]'); await r.openChat(ana) } await until(() => page.isVisible('#sayinput')) }
  await open()
  await r.openChat(ben)

  // ---- on its way
  // Slow enough to see it leave. The others cannot be slowed: the file is held at the door.
  const cdp = chromium ? await ana.context.newCDPSession(page) : null
  const slow = (up) => cdp?.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: up })
  let letGo = () => undefined
  if (cdp) await slow(90_000)
  else { const held = new Promise((go) => { letGo = go }); await page.route(/\/files\?/, async (route) => { await held; await route.continue() }) }
  const first = lang === 'fr' ? 'la vue depuis le toit' : 'the view from the roof'
  await send([['roof.jpg', 'image/jpeg', await picture(200)]], first)
  check(`${lang}: the message is there at once, its picture too, and the field is free`, !!(await until(() => page.isVisible(`${pending} .pic`), 1500)) && (await page.inputValue('#sayinput')) === '' && !(await page.isVisible('#tray .tile')))
  check(`${lang}: sending, with its percentage`, !!(await until(async () => { const said = await text(page, state); return said.startsWith(t.sending) && (!chromium || /[1-9]\d %/.test(said)) }, 20_000)), await text(page, state))
  await shot('sending')
  await slow(-1)
  letGo()
  check(`${lang}: it arrives`, !!(await has(ben, first)) && !!(await until(async () => !(await page.$(pending)))))

  // ---- our antivirus is away
  await clamd.stop()
  const second = lang === 'fr' ? 'et de nuit' : 'and at night'
  await send([['night.jpg', 'image/jpeg', await picture(250)], ['plan.txt', 'text/plain', Buffer.from(`plan ${lang} ${Date.now()}`)]], second)
  await wait(7500)
  check(`${lang}: nothing is said of the first tries`, (await text(page, state)).startsWith(t.sending))
  check(`${lang}: past 10 s, ours, and it will leave by itself`, !!(await until(async () => (await text(page, state)) === t.ours, 15_000)), await text(page, state))
  check(`${lang}: no toast`, !(await page.locator('#toaststack > *').count()))
  await shot('retrying')
  const after = lang === 'fr' ? 'tu me diras' : 'tell me what you think'
  await page.fill('#sayinput', after)
  await page.keyboard.press('Enter')
  check(`${lang}: words written after it are not held`, !!(await until(async () => (await times(ben, after)) === 1, 5000)))
  const disk = await onDisk(page)
  check(`${lang}: kept on the device with its files, encrypted, the key never given out`, disk.messages === 1 && disk.files === 2 && !disk.out && !disk.clear.includes(second) && !disk.clear.includes('plan ') && !disk.clear.includes('JFIF'), JSON.stringify({ ...disk, clear: disk.clear.length }))
  await page.goto(`${r.accounts.url}/app/?e2e=1`)
  await until(() => page.evaluate(() => window.__rooftop?.net.status === 'online'))
  await open()
  check(`${lang}: a reload loses nothing`, !!(await until(async () => (await page.locator(`${pending} .pic`).count()) === 1 && (await page.locator(`${pending} .filecard`).count()) === 1, 15_000)))
  await until(async () => (await text(page, state)) === t.ours, 20_000)
  await clamd.start()
  check(`${lang}: the antivirus back, it leaves by itself`, !!(await has(ben, second)) && !!(await until(async () => !(await page.$(pending)), 5000)))
  await until(() => page.evaluate(() => [...document.querySelectorAll('#lines .pic')].every((one) => one.complete && one.naturalWidth)))
  await shot('sent-after-recovery')
  check(`${lang}: written once`, (await times(ben, second)) === 1 && (await times(ana, second)) === 1)
  const said = await page.evaluate(() => window.said)
  check(`${lang}: said aloud once each, waiting then sent`, said.filter((one) => one.includes(t.ours)).length === 1 && said.filter((one) => one.endsWith(t.sent)).length === 1, JSON.stringify(said))

  // ---- it lasts
  await clamd.stop()
  const third = lang === 'fr' ? 'le barbecue' : 'the barbecue'
  await send([['bbq.jpg', 'image/jpeg', await picture(20)]], third)
  check(`${lang}: past 60 s, not sent, with retry`, !!(await until(async () => { const now = await text(page, state); return now.includes(t.failed) && now.includes(t.retry) }, 75_000)), await text(page, state))
  await shot('failed')
  check(`${lang}: the picture itself is the button, and says what it does`, (await page.getAttribute(`${pending} .sending-tap`, 'aria-label')) === `bbq.jpg. ${t.failed}. ${t.retry}`)
  await clamd.start()
  await page.click(`${pending} .sending-tap`).catch(() => undefined)
  check(`${lang}: one tap sends it`, !!(await until(async () => (await times(ben, third)) === 1, 6000)))

  // ---- no connection
  const fourth = lang === 'fr' ? 'dans le train' : 'on the train'
  const train = async () => send([['train.jpg', 'image/jpeg', await picture(140)]], fourth)
  if (named === 'webkit') {
    // Playwright's WebKit cut from the network reads no file of its own page either: it is cut once the picture is read.
    let cut = () => undefined
    const asked = new Promise((yes) => { void page.route(/\/files\?/, (route) => { cut = () => route.abort(); yes() }, { times: 1 }) })
    await train()
    await asked
    await ana.context.setOffline(true)
    await cut()
  } else {
    await ana.context.setOffline(true)
    await train()
  }
  check(`${lang}: offline is said, and is nobody's fault`, !!(await until(async () => (await text(page, state)) === t.offline, 15_000)), await text(page, state))
  await shot('offline')
  await ana.context.setOffline(false)
  check(`${lang}: back online, it leaves by itself, once`, !!(await until(async () => (await times(ben, fourth)) === 1 && !(await page.$(pending)), 45_000)))

  // ---- a file refused for what it is
  const fifth = lang === 'fr' ? 'les deux fichiers' : 'both files'
  await send([['sunset.jpg', 'image/jpeg', await picture(330)], ['setup.txt', 'text/plain', Buffer.from(EICAR)]], fifth)
  check(`${lang}: the file says why it is refused, on itself`, !!(await until(async () => (await text(page, `${pending} .sending-why`)).includes(t.refused), 15_000)))
  await wait(3000)
  check(`${lang}: nothing left, and it is not asked again`, (await times(ben, fifth)) === 0 && (await page.locator(`${pending} .sending-why`).count()) === 1)
  await shot('refused')
  await page.click(`${pending} .sending-why [data-drop-file]`)
  check(`${lang}: taken off, the rest leaves`, !!(await has(ben, fifth)) && !(await page.$(pending)))

  // ---- between friends, encrypted: the same, and nothing in clear
  await r.befriend(ana, ben)
  await openDm(ana, ben)
  await openDm(ben, ana)
  await send([['dm.jpg', 'image/jpeg', await picture(80)]], 'dm')
  check(`${lang}: a picture to a friend`, !!(await has(ben, 'dm')))
  if (!(await page.isVisible('#dminfo [data-dm-e2ee-toggle]'))) await page.click('#dminfobtn').catch(() => undefined)
  await page.locator('#dminfo [data-dm-e2ee-toggle]').first().click()
  await until(() => ben.page.evaluate((id) => window.__rooftop.home.isDmE2eeEnabled(id), ana.id))
  // Encrypted bytes are not read by the antivirus: here the server itself does not answer.
  await noSealed(page)
  await send([['secret.jpg', 'image/jpeg', await picture(300)]], 'top secret')
  check(`${lang}: encrypted, it waits the same way`, !!(await until(async () => (await text(page, state)) === t.ours, 40_000)), await text(page, state))
  await page.unroute(/encrypted=1/)
  check(`${lang}: and arrives, encrypted`, !!(await until(() => ben.page.evaluate((id) => window.__rooftop.home.talk?.(id)?.notes.some((one) => one.e2ee && one.files?.length), ana.id), 45_000)) && !!(await until(async () => !(await page.$(pending)), 10_000)))

  // ---- signing out erases what waits
  await clamd.stop()
  await r.openChat(ana)
  await send([['last.jpg', 'image/jpeg', await picture(10)]], 'last')
  await wait(1500)
  const kept = () => page.evaluate(async () => (await indexedDB.databases()).some((one) => one.name === 'rooftop-sending-v1'))
  const before = await kept()
  await page.locator('[aria-label="Réglages"]:visible, [aria-label="Settings"]:visible').first().click()
  const leave = page.locator('#settings .settings-logout').first()
  await leave.evaluate((one) => one.click())
  await leave.evaluate((one) => one.click())
  // The page opens again by itself once all is erased, on an address this small site does not serve: back to the app to look.
  await until(async () => await page.evaluate(() => !window.__rooftop?.home.me), 15_000)
  await wait(1000)
  await page.goto(`${r.accounts.url}/app/?e2e=1`)
  check(`${lang}: signing out erases what waits, and its key`, before && !!(await until(async () => (await page.isVisible('#door')) && !(await kept()), 15_000)))
}

/** The small window of a friend: what waits shows there as in the conversation, and is pressed there too. */
async function dock(lang) {
  const t = words[lang]
  const [ana, ben] = [await person(lang === 'fr' ? 'Clara' : 'Carol', { locale: lang === 'fr' ? 'fr-FR' : 'en-US' }), await person(lang === 'fr' ? 'David' : 'Derek')]
  const { page } = ana
  await page.setViewportSize({ width: 1180, height: 760 })
  await r.befriend(ana, ben)
  const inDock = '#dmdock .dmd-win'
  const says = () => text(page, `${inDock} .sendstate`)
  const left = () => page.evaluate(() => { const box = document.querySelector('#dmdock .dmd-win .lines'); return Math.round(box.scrollHeight - box.scrollTop - box.clientHeight) })
  /** Elsewhere, then the friend writes: their bubble, pressed. */
  const aside = async (say) => {
    await r.openChat(ana)
    await ben.page.evaluate(([id, words]) => window.__rooftop.home.say(id, words), [ana.id, say])
    await page.click('#dmdock .dmd-bubble', { timeout: 10_000 })
    await page.waitForSelector(inDock)
  }
  await clamd.stop()
  await openDm(ana, ben)
  await openDm(ben, ana)
  await sendOn(page, [['lake.jpg', 'image/jpeg', await picture(190)], ['map.txt', 'text/plain', Buffer.from(`map ${lang} ${Date.now()}`)]], 'lake')
  await aside('hey')
  check(`dock ${lang}: the picture, the file and the words wait in the small window`, !!(await until(async () => (await page.locator(`${inDock} .sending-file .pic`).count()) === 1 && (await page.locator(`${inDock} .sending-file .filecard`).count()) === 1 && (await page.locator(`${inDock} .lines p.pending`, { hasText: 'lake' }).count()) === 1, 5000)))
  check(`dock ${lang}: with the same words`, !!(await until(async () => (await says()) === t.ours, 20_000)), await says())
  const fits = await page.evaluate(() => { const box = document.querySelector('#dmdock .dmd-win .lines'); const pic = document.querySelector('#dmdock .pic').getBoundingClientRect(); return { over: box.scrollWidth - box.clientWidth, wide: Math.round(pic.width), high: Math.round(pic.height) } })
  check(`dock ${lang}: nothing passes its edge`, fits.over <= 0 && fits.wide > 80 && fits.high > 50, JSON.stringify(fits))
  await photograph(page, `dock-retrying-${lang}`)
  check(`dock ${lang}: not sent after 60 s`, !!(await until(async () => (await says()).includes(t.failed), 75_000)), await says())
  await photograph(page, `dock-failed-${lang}`)
  await clamd.start()
  await page.locator(`${inDock} .sending-tap`).first().click()
  check(`dock ${lang}: one tap there sends it, once`, !!(await has(ben, 'lake')) && (await times(ben, 'lake')) === 1 && !!(await until(async () => !(await page.$(`${inDock} .sendstate`)), 5000)))
  const sent = `${inDock} .lines p[data-message]:not(.pending)`
  check(`dock ${lang}: once sent, its picture and its file are still there`, !!(await until(() => page.evaluate((sel) => { const pic = document.querySelector(`${sel} .pic`); return !!pic?.complete && pic.naturalWidth > 100 && !pic.src.startsWith('blob:') && !!document.querySelector(`${sel} .filecard`) }, sent), 10_000)))
  await wait(500)
  check(`dock ${lang}: and the window is on its last line`, (await left()) < 5, `${await left()} px left`)
  await photograph(page, `dock-sent-${lang}`)
  await page.click(`${sent} .pic`)
  check(`dock ${lang}: a press opens the picture`, !!(await until(() => page.isVisible('#viewerimg'), 3000)))
  await page.keyboard.press('Escape')
  await until(async () => !(await page.isVisible('#viewerimg')), 3000)
  // Received: a picture alone, in the window of the one it is sent to.
  await r.openChat(ben)
  await openDm(ana, ben)
  await sendOn(page, [['alone.jpg', 'image/jpeg', await picture(90)]])
  await ben.page.click('#dmdock .dmd-bubble', { timeout: 10_000 })
  check(`dock ${lang}: a picture received shows there, at the bottom`, !!(await until(() => ben.page.evaluate(() => { const box = document.querySelector('#dmdock .dmd-win .lines'); const pic = [...box.querySelectorAll('.lines .dm-theirs .pic')].at(-1); return !!pic?.complete && pic.naturalWidth > 100 && box.scrollHeight - box.scrollTop - box.clientHeight < 5 }), 10_000)))
  await openDm(ben, ana)
  await sendOn(page, [['pier.jpg', 'image/jpeg', await picture(30)], ['setup.txt', 'text/plain', Buffer.from(EICAR)]], 'pier')
  await until(() => page.isVisible(`${pending} .sending-why`))
  await aside('again')
  check(`dock ${lang}: a refused file says why there`, (await text(page, `${inDock} .sending-why`)).includes(t.refused))
  const low = await left()
  check(`dock ${lang}: opened on its last line`, low < 5, `${low} px left`)
  await photograph(page, `dock-refused-${lang}`)
  await page.click(`${inDock} .sending-why [data-drop-file]`)
  check(`dock ${lang}: taken off there, the rest leaves`, !!(await has(ben, 'pier')))
  if (lang !== 'en') return
  // Encrypted: opened on the device, in the small window too.
  await openDm(ana, ben)
  if (!(await page.isVisible('#dminfo [data-dm-e2ee-toggle]'))) await page.click('#dminfobtn').catch(() => undefined)
  await page.locator('#dminfo [data-dm-e2ee-toggle]').first().click()
  await until(() => ben.page.evaluate((id) => window.__rooftop.home.isDmE2eeEnabled(id), ana.id))
  await sendOn(page, [['sealed.jpg', 'image/jpeg', await picture(300)]], 'sealed one')
  await has(ben, 'sealed one')
  await aside('seen')
  check('dock en: an encrypted picture is opened there', !!(await until(() => page.evaluate(() => { const pic = [...document.querySelectorAll('#dmdock .lines .dm-mine .pic')].at(-1); return !!pic?.complete && pic.naturalWidth > 100 }), 15_000)))
}

/** A room whose words the server cannot read. */
async function room() {
  const t = words.en
  const [ana, ben] = [await person('Erin', { locale: 'en-US' }), await person('Frank')]
  const { page } = ana
  await page.click('#spacerail .sr-add')
  await page.fill('#addspacemodal #asm-name', 'Vault')
  await page.locator('#addspacemodal .asm-opt', { hasText: /Public/ }).click()
  await page.click('#addspacemodal .asm-submit')
  await until(() => page.evaluate(() => window.__rooftop.net.status === 'online' && window.__rooftop.net.info?.name === 'Vault'), 15_000)
  const base = await page.evaluate(() => window.__rooftop.net.base)
  const enter = (who) => who.page.evaluate((b) => window.__rooftop.openSpace(b), base).then(() => until(() => who.page.evaluate((b) => window.__rooftop.net.status === 'online' && window.__rooftop.net.base.replace(/\/$/, '') === b.replace(/\/$/, '') && !!window.__rooftop.net.me, base), 15_000))
  await enter(ben)
  await page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'sealed', kind: 'text', closed: true, encrypted: true }))
  const id = await until(() => page.evaluate(() => window.__rooftop.net.channels.find((one) => one.name === 'sealed' && one.encrypted)?.id))
  // The « See » box of a role in the room's settings, as every app sends it.
  await page.evaluate(([channel, targetId, perm]) => window.__rooftop.net.send({ t: 'role', op: 'cell', channel, targetId, perm, on: true }), [id, SYSTEM_ROLE_IDS.MEMBER, PERM.VIEW_CHANNEL])
  await until(() => ben.page.evaluate((i) => window.__rooftop.net.channels.some((one) => one.id === i), id))
  const open = async (who) => { await who.page.locator('#contactbook .cb-room.text-only .cb-room-go', { hasText: 'sealed' }).first().click(); await who.page.waitForSelector('#sayinput', { state: 'visible' }) }
  await open(ana)
  await open(ben)
  await page.fill('#sayinput', 'hello')
  await page.press('#sayinput', 'Enter')
  check('room: its words are read by the other', !!(await until(async () => (await times(ben, 'hello')) === 1, 30_000)))
  await noSealed(page)
  await sendOn(page, [['vault.jpg', 'image/jpeg', await picture(280)], ['codes.txt', 'text/plain', Buffer.from('the codes of the vault')]], 'under the stairs')
  check('room: it waits, and says so', !!(await until(async () => (await text(page, state)) === t.ours, 45_000)), await text(page, state))
  const disk = await onDisk(page)
  check('room: nothing in clear on the disk', disk.messages === 1 && disk.files === 2 && !disk.out && !/under the stairs|the codes|vault\.jpg|codes\.txt|JFIF/.test(disk.clear), JSON.stringify({ ...disk, clear: disk.clear.length }))
  const elsewhere = await page.evaluate(() => [localStorage, sessionStorage].flatMap((one) => Object.entries(one)).filter(([, value]) => /under the stairs|the codes|vault\.jpg/.test(value)).map(([key]) => key))
  check('room: nor in what the page keeps beside', !elsewhere.length, elsewhere.join())
  await page.goto(`${r.accounts.url}/app/?e2e=1`)
  await until(() => page.evaluate(() => window.__rooftop?.net.status === 'online'))
  await enter(ana)
  await open(ana)
  check('room: a reload loses nothing', !!(await until(async () => (await page.locator(`${pending} .sending-file`).count()) === 2, 15_000)))
  await page.unroute(/encrypted=1/)
  check('room: the server back, it leaves by itself, once', !!(await has(ben, 'under the stairs')) && (await times(ben, 'under the stairs')) === 1 && !!(await until(async () => !(await page.$(pending)), 10_000)))
  check('room: the other sees the picture, opened there', !!(await until(() => ben.page.evaluate(() => { const pic = [...document.querySelectorAll('#lines .pic')].at(-1); return !!pic?.complete && pic.naturalWidth > 100 }), 15_000)))
  const seen = await ben.page.evaluate((i) => window.__rooftop.net.log(i).messages.at(-1), id)
  check('room: the server has only the sealed message', !!seen.e2ee && !JSON.stringify(seen).includes('under the stairs'))
  check('room: nothing of it stays on the disk', !!(await until(async () => { const left = await onDisk(page); return !left.messages && !left.files }, 5000)))
}

/** Two tabs of the same account. */
async function tabs() {
  const [ana, ben] = [await person('Gina', { locale: 'en-US' }), await person('Harry')]
  const { page } = ana
  await r.openChat(ana)
  await r.openChat(ben)
  const second = { name: 'Gina 2', page: await ana.context.newPage() }
  second.page.on('pageerror', (error) => ana.errors.push(error.message))
  await second.page.goto(`${r.accounts.url}/app/?e2e=1`)
  await until(() => second.page.evaluate(() => window.__rooftop?.net.status === 'online' && !!window.__rooftop.home.me))
  if (!(await until(() => second.page.isVisible('#sayinput'), 3000))) await r.openChat(second)
  let posts = 0
  ana.context.on('request', (one) => { if (one.method() === 'POST' && /\/files\?/.test(one.url())) posts += 1 })
  await sendOn(page, [['one.jpg', 'image/jpeg', await picture(60)]], 'from two tabs')
  check('tabs: it arrives', !!(await has(ben, 'from two tabs')))
  check('tabs: both show it', !!(await has(ana, 'from two tabs')) && !!(await has(second, 'from two tabs')))
  await wait(2000)
  check('tabs: one tab sent it, once', posts === 1 && (await times(ben, 'from two tabs')) === 1 && (await times(second, 'from two tabs')) === 1, `${posts} uploads`)
  await clamd.stop()
  await sendOn(page, [['two.jpg', 'image/jpeg', await picture(110)]], 'the tab closes')
  await until(async () => (await onDisk(page)).messages === 1)
  await wait(3000)
  check('tabs: the other leaves it to the one that sends', !(await second.page.$(pending)))
  await page.close()
  check('tabs: that one closed, the other takes it at once', !!(await until(() => second.page.isVisible(`${pending} .sending-file .pic`), 5000)))
  await clamd.start()
  check('tabs: and sends it', !!(await has(ben, 'the tab closes')) && !!(await has(second, 'the tab closes')))
  await wait(2000)
  check('tabs: once', (await times(ben, 'the tab closes')) === 1 && (await times(second, 'the tab closes')) === 1 && !(await second.page.$(pending)))
  ana.page = second.page
}

try {
  const langs = (flag('only') ?? 'fr,en').split(',')
  if (parts.includes('main')) for (const lang of langs) { await story(lang); await clamd.start().catch(() => undefined) }
  if (parts.includes('dock')) for (const lang of langs) await dock(lang)
  if (parts.includes('room')) await room()
  if (parts.includes('tabs')) await tabs()
  for (const one of r.people) {
    // Firefox says so of a request cut with the connection.
    const errors = one.errors.filter((said) => !/Cross-Origin Request Blocked.*did not succeed/s.test(said))
    check(`${one.name}: no error in the page`, !errors.length, errors.join(' | ').slice(0, 400))
  }
} catch (error) {
  failures.push('the story stops')
  console.error(error)
  for (const one of r.people) await one.page.screenshot({ path: join(out, `stop-${one.name}.png`) }).catch(() => undefined)
} finally {
  await other?.close().catch(() => undefined)
  await r.close()
  await clamd.stop().catch(() => undefined)
}
writeFileSync(join(out, `result-${named}-${parts.join('-')}.txt`), failures.length ? failures.join('\n') : 'all passed')
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed')
process.exit(failures.length ? 1 : 0)
