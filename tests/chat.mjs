// The text of a room and of a conversation in the browser: two real
// browsers, a throwaway server and account service, nothing that reaches a real one. Chromium without the GPU.
// Needs dist/rooftop-server and dist/web: npm run build:server && npm run build:web.
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { createServer as netServer } from 'node:net'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { signIn, startAccounts } from './account-service.mjs'

const root = new URL('..', import.meta.url).pathname
const shot = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'chat')
mkdirSync(shot, { recursive: true })

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (fn, ms = 20_000) => { const end = Date.now() + ms; for (;;) { const value = await fn().catch(() => undefined); if (value) return value; if (Date.now() > end) return value; await wait(150) } }
const freePort = () => new Promise((resolve) => { const s = netServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
/** Only some parts, by name: ROOFTOP_CHAT=send,drafts. */
const only = (process.env.ROOFTOP_CHAT ?? '').split(',').filter(Boolean)
const part = (name) => !only.length || only.includes(name)

const accounts = await startAccounts({ app: join(root, 'dist', 'web') })
const work = mkdtempSync(join(tmpdir(), 'rooftop-chat-'))
const port = await freePort()
const home = join(work, 'server-home')
mkdirSync(home)
const server = spawn(process.env.ROOFTOP_SERVER ?? join(root, 'dist', 'rooftop-server'), [], {
  // Without the guard of public rooms (server/services/safety.test.ts tests it): Ben writes faster than it lets anyone, and would be paused.
  env: { ROOFTOP_SAFETY_DISABLED: '1', PATH: process.env.PATH, HOME: home, HOST: '127.0.0.1', PORT: String(port), ROOFTOP_DATA: join(work, 'server'), ROOFTOP_ACCOUNT_KEY: accounts.key, ROOFTOP_PASSWORD: '', ROOFTOP_PLACES: 'localhost', ROOFTOP_MAIN: 'hub', ROOFTOP_APP_ORIGIN: accounts.url, ROOFTOP_MEDIA_UDP: String(await freePort()), ROOFTOP_MEDIA_TCP: String(await freePort()), ROOFTOP_MEDIA_NODE_IP: '127.0.0.1' },
  stdio: 'ignore',
})
const front = `http://new.localhost:${port}`
check('throwaway server answers', !!(await until(async () => (await (await fetch(`http://127.0.0.1:${port}/api/info`)).json()).app === 'rooftop')))

const browser = await chromium.launch({ args: ['--disable-gpu', '--use-gl=disabled', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
const noise = /livekit|could not createOffer|Failed to load resource|WebSocket connection|net::ERR/i
// The page as the other e2e open it: a new account gets no first-launch choice, the text is what is tested here.
const app = `${accounts.url}/app/?e2e=1`
/** Someone in a browser. `cut()` drops their connections and keeps them down until `mend()`, as a train in a tunnel. */
async function visitor(locale, viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ locale, viewport, permissions: ['clipboard-read', 'clipboard-write'] })
  await context.addInitScript((address) => { window.rooftopConfig = { front: address } }, front)
  await context.route('https://zenhook.dev/**', (route) => route.abort())
  let down = false
  const live = new Set()
  await context.routeWebSocket(/\/(ws|home)(\?.*)?$/, (ws) => {
    if (down) { ws.close(); return }
    const to = ws.connectToServer()
    const pair = { ws, to }
    live.add(pair)
    ws.onClose(() => { live.delete(pair); to.close() })
    to.onClose(() => { live.delete(pair); ws.close() })
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error' && !noise.test(message.text())) errors.push(message.text()) })
  await page.goto(app)
  return {
    context, page, errors,
    cut: async () => { down = true; for (const { ws, to } of [...live]) { await ws.close().catch(() => undefined); await to.close().catch(() => undefined) } },
    mend: () => { down = false },
  }
}
const lineTexts = (page) => page.$$eval('#lines > p:not(.pending) .msgtext', (all) => all.map((one) => one.textContent ?? ''))
/** One lands on the home: Rooftop's place is opened from the rail at the left, then standalone #Lobby text channel. */
const inPlace = async (page) => {
  await page.click('.sr-btn[data-space-slug="hub"]')
  await page.waitForSelector(roomText('Lobby'), { timeout: 5000 })
  await page.click(roomText('Lobby'))
  await page.waitForSelector('#sayinput', { state: 'visible', timeout: 5000 })
}
/** A standalone text channel row in the sidebar. */
const roomText = (name) => `#contactbook .cb-room.text-only .cb-room-go:has-text("${name}")`

try {
  const anna = await visitor('fr-FR')
  await signIn(anna.page, 'mika@example.com', 'Mika')
  await until(() => anna.page.evaluate(() => window.__rooftop.net.status === 'online'))
  await inPlace(anna.page)
  check('Anna is in, Lobby open', !!(await until(async () => (await anna.page.evaluate(() => window.__rooftop.net.status === 'online')) && ((await anna.page.textContent('#talklabel')) ?? '').includes('Lobby') && await anna.page.isVisible('#sayinput'))))
  const ben = await visitor('en-US')
  await signIn(ben.page, 'kai@example.com', 'Kai')
  await until(() => ben.page.evaluate(() => window.__rooftop.net.status === 'online'))
  await inPlace(ben.page)
  check('Ben is in, Lobby open', !!(await until(async () => (await ben.page.evaluate(() => window.__rooftop.net.status === 'online')) && ((await ben.page.textContent('#talklabel')) ?? '').includes('Lobby') && await ben.page.isVisible('#sayinput'))))

  if (part('send')) {
    // ---- C2: a message written while the connection is down waits greyed, and goes once when it comes back.
    await anna.page.fill('#sayinput', 'bonjour tout le monde')
    await anna.page.keyboard.press('Enter')
    check('a message goes out', !!(await until(async () => (await lineTexts(ben.page)).includes('bonjour tout le monde'))))
    await anna.cut()
    await until(() => anna.page.evaluate(() => window.__rooftop.net.status !== 'online'), 5000)
    await anna.page.fill('#sayinput', "j'arrive dans 5 min")
    await anna.page.keyboard.press('Enter')
    check('cut off: the line waits greyed, « Envoi… »', !!(await until(async () => ((await anna.page.textContent('#lines > p.pending .sendstate').catch(() => '')) ?? '').includes('Envoi'), 3000)))
    check('the field is empty, the words are not lost', (await anna.page.inputValue('#sayinput')) === '' && (await anna.page.textContent('#lines > p.pending .msgtext')) === "j'arrive dans 5 min")
    check('it says no time yet: that is the server\'s to say', (await anna.page.$$('#lines > p.pending time')).length === 0)
    await anna.page.screenshot({ path: join(shot, 'fr-pending.png') })
    anna.mend()
    check('back online, it is written once', !!(await until(async () => (await lineTexts(ben.page)).filter((one) => one === "j'arrive dans 5 min").length === 1 && !(await anna.page.$('#lines > p.pending')), 30_000)))
    await wait(800)
    // Refused by the server (here, no words at all): « Pas envoyé. », Réessayer and Supprimer.
    await anna.page.evaluate(() => { const net = window.__rooftop.net; net.say(net.channels.find((one) => one.kind === 'text' && one.name === 'Lobby')?.id ?? [...net.channels].find((one) => one.kind === 'text').id, '') })
    check('a refused send says so, with Retry', !!(await until(() => anna.page.isVisible('#lines > p.pending.failed [data-retry]'), 5000)))
    await anna.page.click('#lines > p.pending.failed [data-drop-send]')
    check('and Delete lets it go', !!(await until(async () => !(await anna.page.$('#lines > p.pending')), 3000)))
    check('and only once, on both sides', (await lineTexts(ben.page)).filter((one) => one === "j'arrive dans 5 min").length === 1 && (await lineTexts(anna.page)).filter((one) => one === "j'arrive dans 5 min").length === 1)
  }
  // Friends, for what is said between two people.
  const annaId = await anna.page.evaluate(() => window.__rooftop.home.me)
  const benId = await ben.page.evaluate(() => window.__rooftop.home.me)
  await anna.page.evaluate(() => window.__rooftop.home.add('Kai'))
  await until(() => ben.page.evaluate(() => window.__rooftop.home.asks.size > 0), 5000)
  await ben.page.evaluate((id) => window.__rooftop.home.accept(id), annaId)
  check('Anna and Ben are friends', !!(await until(() => anna.page.evaluate((id) => window.__rooftop.home.friends.has(id), benId), 5000)))
  // Messages is the bubble under the house in the rail.
  const openDm = async (who, name) => {
    await who.page.click('.sr-btn.sr-dm')
    await who.page.click(`#contactbook .cb-f-name:has-text("${name}")`)
    await until(async () => ((await who.page.textContent('#talklabel')) ?? '').includes(name), 5000)
  }
  // The rooms of the space again: the place in the rail, then Lobby's text.
  const backToRooms = async (who) => { await inPlace(who.page); await who.page.click(roomText('Lobby')) }

  if (part('send')) {
    // ---- C3: the same in a conversation.
    await openDm(anna, 'Kai')
    await openDm(ben, 'Mika')
    await anna.cut()
    await wait(300)
    await anna.page.fill('#sayinput', 'tu viens ce soir ?')
    await anna.page.keyboard.press('Enter')
    check('cut off in a conversation: the line waits, « Envoi… »', !!(await until(async () => ((await anna.page.textContent('#lines > p.pending .sendstate').catch(() => '')) ?? '').includes('Envoi'), 3000)))
    anna.mend()
    check('back online, it reaches him once', !!(await until(async () => (await lineTexts(ben.page)).filter((one) => one === 'tu viens ce soir ?').length === 1 && !(await anna.page.$('#lines > p.pending')), 30_000)))
    await wait(800)
    check('and only once', (await lineTexts(ben.page)).filter((one) => one === 'tu viens ce soir ?').length === 1 && (await lineTexts(anna.page)).filter((one) => one === 'tu viens ce soir ?').length === 1)
    await backToRooms(anna)
    await backToRooms(ben)
  }
  if (part('drafts')) {
    // ---- C5: one draft per room and per conversation.
    await anna.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Raid du jeudi', kind: 'voice', ephemeral: false }))
    await until(() => anna.page.evaluate(() => window.__rooftop.net.channels.some((one) => one.name === 'Raid du jeudi')), 5000)
    await anna.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Raid du jeudi', kind: 'text' }))
    check('a second room, Raid du jeudi', !!(await until(() => anna.page.isVisible('#contactbook .cb-room-go:has-text("Raid du jeudi")'), 5000)))
    await anna.page.click(roomText('Lobby'))
    await until(async () => ((await anna.page.textContent('#talklabel')) ?? '').includes('Lobby'), 5000)
    await anna.page.fill('#sayinput', 'qui est chaud pour un donjon ?')
    await anna.page.click(roomText('Raid du jeudi'))
    check('another room: its field is empty', !!(await until(async () => ((await anna.page.textContent('#talklabel')) ?? '').includes('Raid') && (await anna.page.inputValue('#sayinput')) === '', 5000)))
    await anna.page.fill('#sayinput', 'compo mardi')
    await openDm(anna, 'Kai')
    check('a conversation: empty too', (await anna.page.inputValue('#sayinput')) === '')
    await backToRooms(anna)
    check('back in Lobby: the words are there', !!(await until(async () => ((await anna.page.textContent('#talklabel')) ?? '').includes('Lobby') && (await anna.page.inputValue('#sayinput')) === 'qui est chaud pour un donjon ?', 5000)))
    // The test's account service serves /app/ alone: the page is opened again there, as after a restart.
    await anna.page.goto(app)
    await until(() => anna.page.evaluate(() => window.__rooftop.net.status === 'online'), 15_000)
    await inPlace(anna.page)
    await anna.page.click(roomText('Raid du jeudi'))
    check('and Raid\'s, after a reload', !!(await until(async () => (await anna.page.inputValue('#sayinput')) === 'compo mardi', 8000)))
    await anna.page.focus('#sayinput')
    await anna.page.keyboard.press('Enter')
    await backToRooms(anna)
    await anna.page.click(roomText('Raid du jeudi'))
    check('sent: Raid\'s draft is gone', !!(await until(async () => ((await anna.page.textContent('#talklabel')) ?? '').includes('Raid') && (await anna.page.inputValue('#sayinput')) === '', 5000)))
    await backToRooms(anna)
  }
  if (part('long')) {
    // ---- C6: words over the limit are counted, never cut; they can go whole as a text file.
    const recap = 'Récap du raid. '.repeat(369) + 'Fin.'
    await anna.page.fill('#sayinput', recap)
    check('the field keeps every word', (await anna.page.inputValue('#sayinput')).length === recap.length, String(recap.length))
    check('« 5 539 / 4 000 » and « Envoyer en fichier texte »', !!(await until(async () => /5\s?539 \/ 4\s?000/.test((await anna.page.textContent('#say .saylong > span')) ?? '') && (await anna.page.textContent('#say .saylong > button')) === 'Envoyer en fichier texte', 3000)), await anna.page.textContent('#say .saylong > span'))
    await anna.page.screenshot({ path: join(shot, 'fr-too-long.png') })
    await anna.page.focus('#sayinput')
    await anna.page.keyboard.press('Enter')
    await wait(500)
    check('Enter sends nothing and keeps it all', (await anna.page.inputValue('#sayinput')).length === recap.length && !(await anna.page.$('#lines > p.pending')))
    await anna.page.click('#say .saylong > button')
    check('as a text file: it reaches Ben as a file', !!(await until(() => ben.page.isVisible('#lines .filecard:has-text("message.txt")'), 15_000)))
    check('the field is empty, the count gone', (await anna.page.inputValue('#sayinput')) === '' && await anna.page.isHidden('#say .saylong'))
  }
  if (part('reads')) {
    // ---- C8: the dot, the @ and the « New » line come from the server: read on one device, read on the other.
    const phone = await anna.context.newPage()
    await phone.goto(app)
    await until(() => phone.evaluate(() => window.__rooftop.net.status === 'online'), 15_000)
    await inPlace(phone)
    // Anna looks at Raid du jeudi on both; Ben writes in Lobby, one line tags her.
    const raid = '#contactbook .cb-room-go:has-text("Raid du jeudi")'
    if (!(await anna.page.$(raid))) {
      await anna.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Raid du jeudi', kind: 'voice', ephemeral: false }))
      await until(() => anna.page.evaluate(() => window.__rooftop.net.channels.some((one) => one.name === 'Raid du jeudi')), 5000)
      await anna.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Raid du jeudi', kind: 'text' }))
    }
    await anna.page.click(roomText('Raid du jeudi'))
    await phone.click(roomText('Raid du jeudi'))
    for (const line of ['premier', 'deuxième', '@Mika tu viens ?']) {
      await ben.page.fill('#sayinput', line)
      await ben.page.keyboard.press('Enter')
    }
    const lobbyRow = '#contactbook .cb-room.text-only .cb-room-go:has-text("Lobby")'
    check('the computer: Lobby has a dot and an @', !!(await until(async () => !!(await anna.page.$(`${lobbyRow} .cb-room-dot`)) && ((await anna.page.textContent(lobbyRow)) ?? '').includes('1'), 8000)), await anna.page.innerHTML(lobbyRow))
    check('the phone too', !!(await until(async () => !!(await phone.$(`${lobbyRow} .cb-room-dot`)), 8000)))
    await anna.page.click(roomText('Lobby'))
    check('opened: « Nouveau » over the first new line', !!(await until(async () => (await anna.page.evaluate(() => { const mark = document.querySelector('#lines .newsince'); return mark?.textContent === 'NOUVEAU' && mark.nextElementSibling?.querySelector('.msgtext')?.textContent === 'premier' })), 8000)))
    await anna.page.screenshot({ path: join(shot, 'fr-new-since.png') })
    check('read on the computer: the phone\'s dot goes too', !!(await until(async () => !(await phone.$(`${lobbyRow} .cb-room-dot`)), 8000)))
    await phone.close()
    // Come while she looks at another window: the same line over the first of them, as on the desktop app.
    await anna.page.click(roomText('Raid du jeudi'))
    await wait(300)
    await backToRooms(anna)
    await anna.page.evaluate(() => { document.hasFocus = () => false; dispatchEvent(new Event('blur')) })
    for (const line of ['quatrième', 'cinquième']) { await ben.page.fill('#sayinput', line); await ben.page.keyboard.press('Enter') }
    const over = () => anna.page.evaluate(() => document.querySelector('#lines .newsince')?.nextElementSibling?.querySelector('.msgtext')?.textContent ?? '')
    check('come while one looks elsewhere: « Nouveau » over the first', !!(await until(async () => (await lineTexts(anna.page)).includes('cinquième') && (await over()) === 'quatrième', 5000)), await over())
    check('and no banner while she is away', !(await anna.page.isVisible('.newbar')))
    await anna.page.evaluate(() => { delete document.hasFocus; dispatchEvent(new Event('focus')) })
    check('back: the banner counts the two', !!(await until(async () => /^2 nouveaux depuis/.test((await anna.page.textContent('.newbar-go').catch(() => '')) ?? ''), 5000)), await anna.page.textContent('.newbar').catch(() => ''))
  }
  if (part('catchup')) {
    // ---- C10: 40 lines while Anna is elsewhere; she comes back where she stopped, with « 40 nouveaux depuis … ».
    const raid = '#contactbook .cb-room-go:has-text("Raid du jeudi")'
    if (!(await anna.page.$(raid))) {
      await anna.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Raid du jeudi', kind: 'voice', ephemeral: false }))
      await until(() => anna.page.evaluate(() => window.__rooftop.net.channels.some((one) => one.name === 'Raid du jeudi')), 5000)
      await anna.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Raid du jeudi', kind: 'text' }))
    }
    await anna.page.click(roomText('Lobby'))
    await anna.page.fill('#sayinput', 'je reviens après')
    await anna.page.keyboard.press('Enter')
    await until(async () => (await lineTexts(ben.page)).includes('je reviens après'), 8000)
    await anna.page.click(roomText('Raid du jeudi'))
    const lobby = await ben.page.evaluate(() => window.__rooftop.net.channels.find((one) => one.kind === 'text' && one.name === 'Lobby')?.id)
    // Not faster than the server lets one write.
    for (let i = 1; i <= 40; i++) {
      await ben.page.evaluate(([channel, text]) => window.__rooftop.net.say(channel, text), [lobby, i === 30 ? `ligne ${i} @Mika regarde` : `ligne ${i}`])
      await wait(150)
    }
    await until(async () => (await lineTexts(ben.page)).includes('ligne 40'), 10_000)
    await wait(500)
    await anna.page.click(roomText('Lobby'))
    const banner = await until(async () => ((await anna.page.textContent('.newbar-go').catch(() => '')) ?? '').match(/^40 nouveaux depuis \d\d:\d\d$/) ? true : null, 8000)
    check('the banner: « 40 nouveaux depuis 18:02 »', !!banner, await anna.page.textContent('.newbar').catch(() => ''))
    check('and « @ 1 »', ((await anna.page.textContent('.newbar-at').catch(() => '')) ?? '') === '@ 1')
    const atFirst = await anna.page.evaluate(() => {
      const box = document.querySelector('#lines'), mark = box.querySelector('.newsince')
      const top = mark.getBoundingClientRect().top - box.getBoundingClientRect().top
      return top >= 0 && top < box.clientHeight / 2
    })
    check('opened at the first new line, not at the bottom', atFirst)
    await anna.page.screenshot({ path: join(shot, 'fr-catch-up.png') })
    await anna.page.keyboard.press('Escape')
    check('Escape: read, the banner and the line go', !!(await until(async () => !(await anna.page.isVisible('.newbar')) && !(await anna.page.$('#lines .newsince')), 3000)))
  }
  if (part('markread')) {
    // ---- C11: right click on a room: read it without opening it; or the whole place.
    const lobbyRow = '#contactbook .cb-room.text-only .cb-room-go:has-text("Lobby")'
    const raidRow = '#contactbook .cb-room-go:has-text("Raid du jeudi")'
    if (!(await anna.page.$(raidRow))) {
      await anna.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Raid du jeudi', kind: 'voice', ephemeral: false }))
      await until(() => anna.page.evaluate(() => window.__rooftop.net.channels.some((one) => one.name === 'Raid du jeudi')), 5000)
      await anna.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Raid du jeudi', kind: 'text' }))
      await until(async () => !!(await anna.page.$(raidRow)), 5000)
    }
    await anna.page.click(roomText('Raid du jeudi'))
    const ids = await ben.page.evaluate(() => Object.fromEntries(window.__rooftop.net.channels.filter((one) => one.kind === 'text').map((one) => [one.name, one.id])))
    for (const [channel, text] of [[ids['Lobby'], 'un'], [ids['Lobby'], '@Mika deux']]) { await ben.page.evaluate(([c, x]) => window.__rooftop.net.say(c, x), [channel, text]); await wait(150) }
    await until(async () => !!(await anna.page.$(`${lobbyRow} .cb-room-dot.tagged`)), 8000)
    await anna.page.click(lobbyRow, { button: 'right' })
    await anna.page.click('#menu button:has-text("Marquer comme lu")')
    check('« Marquer comme lu »: Lobby\'s dot and @ go, without opening it', !!(await until(async () => !(await anna.page.$(`${lobbyRow} .cb-room-dot`)), 5000)) && ((await anna.page.textContent('#talklabel')) ?? '').includes('Raid'))
    await anna.page.click(roomText('Lobby'))
    // Rooftop's place is open: its rooms light for a tag only (mentions by default), so the line in Raid tags her.
    for (const [channel, text] of [[ids['Raid du jeudi'], '@Mika trois'], [ids['Lobby'], 'quatre']]) { await ben.page.evaluate(([c, x]) => window.__rooftop.net.say(c, x), [channel, text]); await wait(150) }
    // The menu is drawn when it opens: Raid's dot first, so there is something to mark.
    await until(async () => !!(await anna.page.$(`${raidRow} .cb-room-dot`)), 8000)
    await anna.page.click(raidRow, { button: 'right' })
    await anna.page.click('#menu button:has-text("Tout marquer comme lu")')
    check('« Tout marquer comme lu »: no dot left', !!(await until(async () => !(await anna.page.$('#contactbook .cb-room-dot')), 5000)))

  }
  if (part('format')) {
    // ---- C12: the signs of the chat, drawn; a link stays written as it is. # to ### are titles now (), #### is not.
    await anna.page.click(roomText('Lobby'))
    await ben.page.click(roomText('Lobby')).catch(() => undefined)
    await anna.page.fill('#sayinput', '**gras** _ital_ ~~barré~~ `code` ||secret|| https://exemple.fr/a_b_c\n> cité\n```\nbloc **brut**\n```\n#### pas un titre')
    await anna.page.keyboard.press('Enter')
    const shape = await until(() => ben.page.evaluate(() => {
      const body = [...document.querySelectorAll('#lines > p .msgtext')].find((one) => one.querySelector('strong'))
      if (!body) return null
      return {
        bold: body.querySelector('strong')?.textContent, em: body.querySelector('em')?.textContent, s: body.querySelector('s')?.textContent,
        code: body.querySelector('.mdcode')?.textContent, spoiler: body.querySelector('.spoiler')?.textContent,
        link: body.querySelector('a')?.textContent ?? body.textContent.includes('https://exemple.fr/a_b_c'),
        quote: body.querySelector('.mdquote')?.textContent, pre: body.querySelector('.mdpre .mdpre-code')?.textContent, title: body.textContent.includes('#### pas un titre'),
      }
    }), 8000)
    check('drawn: bold, italic, struck, code, spoiler, quote, block', !!shape && shape.bold === 'gras' && shape.em === 'ital' && shape.s === 'barré' && shape.code === 'code' && shape.spoiler === 'secret' && shape.quote === 'cité' && shape.pre === 'bloc **brut**', shape)
    check('the link written as it is, no #### title', !!shape && !!shape.link && shape.title, shape)
    const hidden = await ben.page.evaluate(() => getComputedStyle(document.querySelector('#lines .spoiler')).color)
    await ben.page.click('#lines .spoiler')
    await wait(400)
    const shown = await ben.page.evaluate(() => getComputedStyle(document.querySelector('#lines .spoiler')).color)
    check('the spoiler hides until clicked', hidden !== shown, [hidden, shown])
    await ben.page.screenshot({ path: join(shot, 'fr-format.png') })
  }
  if (part('mentions')) {
    // ---- C14: « @Nou » offers Nouveau1, who reads the room but never wrote there nor is anyone's friend.
    const nou = await visitor('fr-FR')
    await signIn(nou.page, 'nouveau1@example.com', 'Nouveau1')
    // He lands on the home: he opens the place, its Lobby on screen, read (Rooftop's place offers who came in a room).
    await until(() => nou.page.evaluate(() => window.__rooftop.net.status === 'online'))
    await inPlace(nou.page)
    const nouId = await nou.page.evaluate(() => window.__rooftop.net.me)
    await until(() => anna.page.evaluate((id) => [...window.__rooftop.net.members.values()].some((one) => one.name === 'Nouveau1') && !!window.__rooftop.net.channels.find((one) => one.kind === 'voice' && one.name === 'Lobby')?.visitors?.includes(id), nouId), 10_000)
    await nou.context.close()
    await anna.page.click(roomText('Lobby'))
    await anna.page.fill('#sayinput', '')
    await anna.page.type('#sayinput', '@Nou')
    check('« @Nou » offers Nouveau1', !!(await until(async () => ((await anna.page.textContent('#tagbox').catch(() => '')) ?? '').includes('Nouveau1'), 4000)), await anna.page.textContent('#tagbox').catch(() => ''))
    await anna.page.keyboard.press('Escape')
    await anna.page.fill('#sayinput', '@Nouveau1 salut')
    await anna.page.keyboard.press('Enter')
    await anna.page.locator('#lines .at[data-mention-name]').filter({ hasText: '@Nouveau1' }).last().click()
    check('a mention opens the member profile directly', await until(async () => (await anna.page.textContent('.pcard', { timeout: 500 }))?.includes('Nouveau1'), 4000))
    await anna.page.keyboard.press('Escape')
    await anna.page.fill('#sayinput', '')
    for (const text of ['@Mika first ping', '@Mika second ping', 'later message']) {
      await ben.page.fill('#sayinput', text)
      await ben.page.keyboard.press('Enter')
      await until(async () => (await lineTexts(anna.page)).includes(text), 4000)
    }
    await anna.page.evaluate(() => {
      const net = window.__rooftop.net
      const channel = net.channels.find((ch) => ch.kind === 'text' && ch.name === 'Lobby').id
      net.send({ t: 'say', channel, text: 'a reply', reply: net.log(channel).messages.find((m) => m.text.includes('first ping')).id })
    })
    await until(async () => (await lineTexts(anna.page)).includes('a reply'), 4000)
    // Evict the first mention from this browser's log. Only the server can return it now.
    await anna.page.evaluate(() => {
      const net = window.__rooftop.net
      const log = net.log(net.channels.find((ch) => ch.kind === 'text' && ch.name === 'Lobby').id)
      log.messages = log.messages.filter((m) => !m.text.includes('first ping'))
    })
    await anna.page.click('#topinbox')
    await anna.page.locator('.inboxpop-tab').filter({ hasText: 'Mentions' }).click()
    const mentions = anna.page.locator('.inboxpop-row-snip').filter({ hasText: '@Mika' })
    await mentions.nth(1).waitFor({ timeout: 5000 })
    await anna.page.locator('.inboxpop').screenshot({ path: join(shot, 'recent-mentions.png') })
    check('mention snippets are inside the popover and do not overlap', await mentions.evaluateAll((items) => {
      const box = document.querySelector('.inboxpop-body').getBoundingClientRect()
      const [a, b] = items.map((el) => el.getBoundingClientRect())
      return a && b && a.height > 0 && a.top >= box.top && a.bottom <= b.top && b.bottom <= box.bottom
    }))
    const snippets = await mentions.allTextContents()
    // The parts before this one tagged her too: recent mentions stay listed once read (322fe9f1), so theirs follow.
    const before = [['markread', '@Mika trois'], ['markread', '@Mika deux'], ['catchup', 'ligne 30 @Mika regarde'], ['reads', '@Mika tu viens ?']].filter(([name]) => part(name)).map(([, text]) => text)
    check('read mentions keep their snippets, newest first and only once', snippets.join('|') === ['@Mika second ping', '@Mika first ping', ...before].join('|'), snippets.join('|'))
    const editPing = (before) => ben.page.evaluate((before) => {
      const net = window.__rooftop.net
      const log = net.log(net.channels.find((ch) => ch.kind === 'text' && ch.name === 'Lobby').id)
      net.send({ t: 'edit', message: log.messages.find((m) => m.text.includes(before)).id, text: `@Mika ${before} corrected` })
    }, before)
    await editPing('second ping')
    check('a live edit updates the other browser without reloading', await until(async () => (await lineTexts(anna.page)).includes('@Mika second ping corrected'), 4000))
    await editPing('first ping')
    check('a live edit updates mentions outside the loaded history', await until(async () => (await mentions.allTextContents()).includes('@Mika first ping corrected'), 4000))
    check('a live edit updates a quote of an unloaded message', await until(() => anna.page.locator('#lines .replyref-text').filter({ hasText: 'first ping corrected' }).isVisible(), 4000))
    /** The line lit is the one asked for, and it is in view: not under another page, nor scrolled away. */
    const litInView = (text) => until(() => anna.page.evaluate((text) => {
      const line = [...document.querySelectorAll('#lines .reply-flash')].find((one) => one.textContent.includes(text))
      const r = line?.getBoundingClientRect(), b = document.querySelector('#lines').getBoundingClientRect()
      return !!r && r.height > 0 && r.top >= b.top && r.bottom <= b.bottom && line.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    }, text), 1500)
    await mentions.filter({ hasText: 'first ping' }).click()
    check('a mention jumps to the exact line', await litInView('first ping'))
    // Behind Home, the settings or the crates, the last text read still holds its lines: it opens all the same.
    for (const [name, opener] of [['Home', '.sr-btn.sr-home'], ['the crates', '#spacerail .sr-loot']]) {
      await until(async () => !(await anna.page.$('#lines .reply-flash')), 4000)
      await anna.page.click(opener)
      await until(async () => !(await anna.page.isVisible('#lines')), 4000)
      await anna.page.click('#topinbox')
      await anna.page.locator('.inboxpop-tab').filter({ hasText: 'Mentions' }).click()
      await mentions.filter({ hasText: 'first ping' }).click()
      check(`from ${name}, a mention of the text read last opens it on the line`, await litInView('first ping'))
    }
  }
  if (part('a11y')) {
    // ---- C15: spelling checked as one types, the thread announced to screen readers.
    const attrs = await anna.page.evaluate(() => ({ spell: document.querySelector('#sayinput').spellcheck, role: document.querySelector('#lines').getAttribute('role'), label: document.querySelector('#lines').getAttribute('aria-label') }))
    check('spellcheck on, the thread is a log with a name', attrs.spell === true && attrs.role === 'log' && attrs.label === 'Messages du salon', attrs)
  }
  if (part('repaint')) {
    // ---- C17: a reaction or a new line changes its own line; the others stay the same elements.
    await anna.page.click(roomText('Lobby'))
    await ben.page.click(roomText('Lobby')).catch(() => undefined)
    for (const text of ['premier', 'deuxième', 'troisième']) { await ben.page.fill('#sayinput', text); await ben.page.keyboard.press('Enter'); await wait(200) }
    await until(async () => (await lineTexts(anna.page)).includes('troisième'), 8000)
    await anna.page.evaluate(() => { for (const line of document.querySelectorAll('#lines > p[data-message]')) line.__kept = true })
    const target = await anna.page.evaluate(() => Number([...document.querySelectorAll('#lines > p[data-message]')].find((one) => one.querySelector('.msgtext')?.textContent === 'deuxième').dataset.message))
    await ben.page.evaluate((id) => window.__rooftop.net.send({ t: 'react', message: id, emoji: '👍' }), target)
    await until(() => anna.page.evaluate((id) => !!document.querySelector(`#lines > p[data-message="${id}"] .reacts`), target), 8000)
    const kept = await anna.page.evaluate((id) => [...document.querySelectorAll('#lines > p[data-message]')].map((one) => [one.dataset.message === String(id), !!one.__kept]), target)
    check('a reaction: only its line is drawn again', kept.every(([changed, same]) => changed ? !same : same), JSON.stringify(kept.slice(-4)))
    await ben.page.fill('#sayinput', 'quatrième')
    await ben.page.keyboard.press('Enter')
    await until(async () => (await lineTexts(anna.page)).includes('quatrième'), 8000)
    const after = await anna.page.evaluate(() => [...document.querySelectorAll('#lines > p[data-message]')].filter((one) => one.__kept).length)
    check('a new line: the others stay', after >= kept.length - 1, `${after}/${kept.length}`)
  }
  if (part('keys')) {
    // ---- C20: the thread by keyboard.
    await anna.page.click(roomText('Lobby'))
    await anna.page.fill('#sayinput', 'à moi')
    await anna.page.keyboard.press('Enter')
    await until(async () => (await lineTexts(anna.page)).includes('à moi'), 8000)
    await anna.page.focus('#lines')
    await anna.page.keyboard.press('ArrowUp')
    const last = await anna.page.evaluate(() => document.activeElement?.querySelector('.msgtext')?.textContent)
    check('↑ in the thread reaches the last line', last === 'à moi', last)
    await anna.page.keyboard.press('ArrowUp')
    const before = await anna.page.evaluate(() => document.activeElement?.dataset.message)
    await anna.page.keyboard.press('r')
    check('R answers it', !!(await until(() => anna.page.isVisible('#replybar'), 3000)) && (await anna.page.evaluate(() => document.activeElement?.id)) === 'sayinput', before)
    await anna.page.keyboard.press('Escape')
    await anna.page.focus('#lines')
    await anna.page.keyboard.press('ArrowUp')
    await anna.page.keyboard.press('e')
    check('E rewrites one\'s own', !!(await until(() => anna.page.isVisible('#lines .editfield'), 3000)))
    await anna.page.keyboard.press('Escape')
    await anna.page.focus('#lines')
    await anna.page.keyboard.press('ArrowUp')
    await anna.page.keyboard.press('Escape')
    check('Escape: back to writing', (await anna.page.evaluate(() => document.activeElement?.id)) === 'sayinput')
  }
  if (part('link')) {
    // ---- C22: « Copier le lien du message »; the link opens the room's text on the line, « Aller au présent » goes back.
    await anna.page.click(roomText('Lobby'))
    const lobby = await ben.page.evaluate(() => window.__rooftop.net.channels.find((one) => one.kind === 'text' && one.name === 'Lobby').id)
    await ben.page.evaluate((channel) => window.__rooftop.net.say(channel, 'la ligne à retrouver'), lobby)
    await until(async () => (await lineTexts(anna.page)).includes('la ligne à retrouver'), 8000)
    const target = await anna.page.evaluate(() => Number([...document.querySelectorAll('#lines > p[data-message]')].find((one) => one.querySelector('.msgtext')?.textContent === 'la ligne à retrouver').dataset.message))
    // Then 140 more lines (more than a page around it and the next): the target is no longer in the latest page.
    for (let i = 1; i <= 140; i++) { await ben.page.evaluate(([channel, text]) => window.__rooftop.net.say(channel, text), [lobby, `après ${i}`]); await wait(110) }
    await until(async () => (await lineTexts(anna.page)).includes('après 140'), 15_000)
    // The latest page only, as on another device: ask it fresh.
    await anna.page.goto(app)
    await until(() => anna.page.evaluate(() => window.__rooftop.net.status === 'online'), 15_000)
    await inPlace(anna.page)
    await anna.page.click(roomText('Lobby'))
    await until(async () => (await lineTexts(anna.page)).includes('après 140'), 8000)
    check('the target is not in the latest page', !(await lineTexts(anna.page)).includes('la ligne à retrouver'))
    await anna.page.click('#lines > p[data-message]:last-of-type', { button: 'right' })
    await anna.page.click('#menu button:has-text("Copier le lien du message")')
    const copied = await anna.page.evaluate(() => navigator.clipboard.readText())
    check('« Copier le lien du message » copies a link to the line', /#.*r=.*&m=\d+$/.test(copied), copied)
    const link = copied.replace(/m=\d+$/, `m=${target}`)
    await anna.page.fill('#sayinput', `regarde ${link}`)
    await anna.page.keyboard.press('Enter')
    await until(async () => !!(await anna.page.$(`#lines a.msglink[data-href="${link}"]`)), 8000)
    check('the link stays written as it is, no invitation card', !(await anna.page.$('#lines .invitecard')))
    await anna.page.evaluate(() => {
      const box = document.querySelector('#lines'); window.__scrolls = []
      const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
      Object.defineProperty(box, 'scrollTop', { get() { return desc.get.call(this) }, set(v) { window.__scrolls.push([v, new Error().stack.split('\n').slice(2, 5).join(' | ')]); desc.set.call(this, v) } })
      const sto = box.scrollTo.bind(box); box.scrollTo = (...a) => { window.__scrolls.push(['scrollTo', new Error().stack.split('\n').slice(2, 4).join(' | ')]); sto(...a) }
    })
    await anna.page.click(`#lines a.msglink[data-href="${link}"]`)
    const there = await until(() => anna.page.evaluate((id) => { const box = document.querySelector('#lines'), line = box.querySelector(`p[data-message="${id}"]`); if (!line) return false; const r = line.getBoundingClientRect(), b = box.getBoundingClientRect(); return r.top >= b.top && r.bottom <= b.bottom }, target), 8000)
    console.log(JSON.stringify(await anna.page.evaluate(() => window.__scrolls), null, 1).slice(0, 3000))
    check('the link opens the room on that line', !!there, await anna.page.evaluate((id) => { const box = document.querySelector('#lines'), line = box.querySelector(`p[data-message="${id}"]`); return JSON.stringify({ has: !!line, n: box.children.length, top: line?.getBoundingClientRect().top, boxTop: box.getBoundingClientRect().top, h: box.clientHeight, st: box.scrollTop, sh: box.scrollHeight }) }, target))
    await anna.page.screenshot({ path: join(shot, 'fr-message-link.png') })
    check('« Aller au présent » is offered', !!(await until(async () => ((await anna.page.textContent('.jump-bottom').catch(() => '')) ?? '').includes('Aller au présent'), 4000)), await anna.page.evaluate(() => { const ch = window.__rooftop.net.channels.find((one) => one.kind === 'text' && one.name === 'Lobby').id; const l = window.__rooftop.net.log(ch); return JSON.stringify({ newer: l.newer, asking: l.asking, n: l.messages.length, first: l.messages[0]?.text, last: l.messages.at(-1)?.text, btn: document.querySelector('.jump-bottom')?.textContent, wrap: document.querySelector('.jump-bottom-wrap:not(.new-wrap)')?.hidden }) }))
    await anna.page.click('.jump-bottom')
    check('and goes back to the latest line', !!(await until(async () => (await lineTexts(anna.page)).includes('après 140') && (await anna.page.isHidden('.jump-bottom-wrap:not(.new-wrap)')), 8000)), await anna.page.evaluate(() => { const ch = window.__rooftop.net.channels.find((one) => one.kind === 'text' && one.name === 'Lobby').id; const l = window.__rooftop.net.log(ch); const b = document.querySelector('#lines'); return JSON.stringify({ newer: l.newer, asking: l.asking, n: l.messages.length, last: l.messages.at(-1)?.text, btn: document.querySelector('.jump-bottom')?.textContent, wrap: document.querySelector('.jump-bottom-wrap:not(.new-wrap)')?.hidden, d: b.scrollHeight - b.scrollTop - b.clientHeight }) }))
  }
  if (part('search')) {
    // ---- C24: the magnifier, the chips, the words lit up, a result opens its line.
    await anna.page.click(roomText('Lobby'))
    const lobby = await ben.page.evaluate(() => window.__rooftop.net.channels.find((one) => one.kind === 'text' && one.name === 'Lobby').id)
    await ben.page.evaluate((channel) => window.__rooftop.net.say(channel, 'Ma pierre de foyer est prête'), lobby)
    await wait(150)
    await anna.page.evaluate((channel) => window.__rooftop.net.say(channel, 'le gutter et la pierre de foyer'), lobby)
    for (let i = 1; i <= 60; i++) { await ben.page.evaluate(([channel, text]) => window.__rooftop.net.say(channel, text), [lobby, `bruit ${i}`]); await wait(110) }
    await until(async () => (await lineTexts(anna.page)).includes('bruit 60'), 15_000)
    const benName = await ben.page.evaluate(() => window.__rooftop.net.members.get(window.__rooftop.net.me)?.name)
    // Since C29 (5c33a94c) the bar's magnifier finds rooms and friends first; its last row searches the messages.
    await anna.page.click('#topsearch')
    await anna.page.fill('.switchpop .searchfield', 'pierre')
    await anna.page.click('.switchpop .switchrow:has-text("dans les messages")')
    const pop = '.searchpop:not(.switchpop)'
    check('the magnifier opens the search', !!(await until(() => anna.page.isVisible(`${pop} .searchfield`), 3000)))
    check('its filters in French', ((await anna.page.textContent(`${pop} .searchchips`)) ?? '').includes('dans:'))
    await anna.page.fill(`${pop} .searchfield`, '"pierre de foyer" ')
    await anna.page.click(`${pop} .searchchip:has-text("de:")`)
    await anna.page.keyboard.type(benName)
    await until(async () => (await anna.page.$$(`${pop} .searchrow`)).length === 1, 5000)
    const row = await anna.page.textContent(`${pop} .searchrow`)
    check('« "pierre de foyer" de:Ben » finds Ben\'s line only', row.includes('Ma pierre de foyer est prête') && row.includes(benName), row)
    check('the words are lit up', (await anna.page.textContent(`${pop} .searchrow mark`)) === 'pierre de foyer')
    await anna.page.fill(`${pop} .searchfield`, 'gut')
    check('prefix match: unquoted « gut » finds « gutter »', !!(await until(async () => ((await anna.page.textContent(`${pop} .searchlist`)) ?? '').includes('gutter'), 5000)))
    await anna.page.fill(`${pop} .searchfield`, '"gut"')
    check('quoted exact word: « "gut" » does not bring « gutter »', !!(await until(async () => ((await anna.page.textContent(`${pop} .searchlist`)) ?? '').includes('Rien trouvé'), 5000)))
    check('scope toggle offers Everywhere (Partout)', ((await anna.page.textContent(`${pop} .searchscopes`)) ?? '').includes('Partout'))
    await anna.page.fill(`${pop} .searchfield`, `"pierre de foyer" de:${benName}`)
    await until(async () => (await anna.page.$$(`${pop} .searchrow`)).length === 1, 5000)
    await anna.page.screenshot({ path: join(shot, 'fr-search.png') })
    await anna.page.click(`${pop} .searchrow`)
    const there = await until(() => anna.page.evaluate(() => { const box = document.querySelector('#lines'); const line = [...box.querySelectorAll('p[data-message]')].find((one) => one.querySelector('.msgtext')?.textContent === 'Ma pierre de foyer est prête'); if (!line) return false; const r = line.getBoundingClientRect(), b = box.getBoundingClientRect(); return r.top >= b.top && r.bottom <= b.bottom }), 8000)
    check('a result opens its room on that line', !!there, await anna.page.evaluate(() => { const box = document.querySelector('#lines'); const line = [...box.querySelectorAll('p[data-message]')].find((one) => one.querySelector('.msgtext')?.textContent?.includes('pierre de foyer est')); return JSON.stringify({ has: !!line, txt: line?.querySelector('.msgtext')?.textContent, top: line?.getBoundingClientRect().top, bt: box.getBoundingClientRect().top, st: box.scrollTop, sh: box.scrollHeight, n: box.children.length }) }))
    check('and the search closes', await anna.page.isHidden(pop))
    // The magnifier of the room's head, as on the desktop app: the search under it, Ctrl+F and a second press as well.
    const under = () => anna.page.evaluate((s) => { const a = document.querySelector('#roomsearch').getBoundingClientRect(), b = document.querySelector(s).getBoundingClientRect(); return Math.abs(b.right - a.right) < 1.5 && b.top > a.bottom && b.top - a.bottom < 10 }, pop)
    const asked = await anna.page.inputValue(`${pop} .searchfield`)
    await anna.page.click('#roomsearch')
    check('the room\'s magnifier opens the search under it, on what was searched', await anna.page.isVisible(pop) && await under() && asked !== '' && (await anna.page.inputValue(`${pop} .searchfield`)) === asked)
    check('it says that it is open', (await anna.page.getAttribute('#roomsearch', 'aria-expanded')) === 'true')
    await anna.page.click('#roomsearch')
    check('pressed again, it closes', await anna.page.isHidden(pop) && (await anna.page.getAttribute('#roomsearch', 'aria-expanded')) === 'false')
    await anna.page.keyboard.press('Control+f')
    check('Ctrl+F opens it there too', await anna.page.isVisible(pop) && await under())
    await anna.page.keyboard.press('Control+f')
    check('and closes it', await anna.page.isHidden(pop))
    const focused = () => anna.page.evaluate(() => document.activeElement?.id)
    await anna.page.keyboard.press('Control+f')
    await anna.page.keyboard.press('Escape')
    check('Escape closes it and gives the focus back to the magnifier', await anna.page.isHidden(pop) && (await focused()) === 'roomsearch', await focused())
    // As on the desktop app: the arrows move the highlight, the focus stays in the field, Enter takes it.
    await anna.page.click('#roomsearch')
    await anna.page.click(`${pop} .searchclear`)
    const chosen = () => anna.page.$$eval(`${pop} .searchsuggest [aria-selected="true"] .searchsuggest-lbl`, (all) => all.map((one) => one.textContent).join())
    const first = await chosen()
    await anna.page.keyboard.press('ArrowDown')
    const second = await chosen()
    await anna.page.keyboard.press('Enter')
    check('the first suggestion is highlighted, the arrow goes to the next, Enter takes it', first === 'de:' && second === 'dans:' && (await anna.page.inputValue(`${pop} .searchfield`)) === 'dans:', `${first} ${second}`)
    await anna.page.fill(`${pop} .searchfield`, 'gutter')
    await until(async () => (await anna.page.$$(`${pop} .searchrow`)).length === 1, 5000)
    await anna.page.click(`${pop} .searchclose`)
    check('its cross closes it', await anna.page.isHidden(pop))
    // The same search in a narrow window: no filter of the room added, none left behind; the panel whole in the window.
    for (const [width, height] of [[390, 844], [320, 568]]) {
      await anna.page.setViewportSize({ width, height })
      await until(() => anna.page.evaluate(() => document.querySelector('#win').classList.contains('compact')), 3000)
      await anna.page.click('#roomsearch')
      check(`in a window of ${width} px, the magnifier searches the same words`, (await anna.page.inputValue(`${pop} .searchfield`)) === 'gutter')
      const frame = await anna.page.evaluate((s) => { const { left, top, right, bottom } = document.querySelector(s).getBoundingClientRect(); return { left, top, right: innerWidth - right, bottom: innerHeight - bottom } }, pop)
      check('and its panel stays 8 px inside', Object.values(frame).every((gap) => gap >= 8), JSON.stringify(frame))
      await anna.page.keyboard.press('Escape')
    }
    await anna.page.setViewportSize({ width: 1440, height: 900 })
    await until(() => anna.page.evaluate(() => document.querySelector('#win').classList.contains('extended')), 3000)
    await anna.page.click('#roomsearch')
    check('wide again, still the same words', (await anna.page.inputValue(`${pop} .searchfield`)) === 'gutter')
    // Elsewhere by the keyboard alone: the next room, then the one before.
    const roomOpen = () => anna.page.evaluate(() => document.querySelector('#contactbook .cb-room.on')?.dataset.room ?? document.querySelector('#contactbook .cb-room.on')?.outerHTML)
    const before = await roomOpen()
    await anna.page.keyboard.press('Alt+ArrowDown')
    check('another room by the keyboard closes the search', !!(await until(async () => (await roomOpen()) !== before && await anna.page.isHidden(pop), 3000)))
    // Ctrl+F is the browser's own wherever the room is not what one sees.
    await anna.page.evaluate(() => { window.__taken = []; window.addEventListener('keydown', (event) => { if (event.key === 'f') window.__taken.push(event.defaultPrevented) }) })
    const leftAlone = async () => { await anna.page.keyboard.press('Control+f'); return await anna.page.isHidden(pop) && (await anna.page.evaluate(() => window.__taken.pop())) === false }
    await anna.page.click(roomText('Lobby'))
    await anna.page.click('#spacerail .sr-home')
    await anna.page.waitForSelector('#homeview', { state: 'visible' })
    check('on the Home, Ctrl+F is left to the browser', await leftAlone())
    await anna.page.click('#spacerail .sr-discover')
    await anna.page.waitForSelector('#discoverpanel', { state: 'visible' })
    check('on Discover too', await leftAlone())
    await anna.page.click('.sr-btn[data-space-slug="hub"]')
    await anna.page.click(roomText('Lobby'))
    await anna.page.click('#spacerail .sr-add')
    await anna.page.waitForSelector('#addspacemodal .asm-close', { state: 'visible' })
    await wait(300)
    check('and under a window', await leftAlone())
    await anna.page.click('#addspacemodal .asm-close')
    await anna.page.waitForSelector('#addspacemodal .asm-close', { state: 'hidden' })
    await anna.page.keyboard.press('Control+f')
    check('back in the room, it searches again', await anna.page.isVisible(pop) && (await anna.page.evaluate(() => window.__taken.pop())) === true)
    await anna.page.click('#topsearch')
    check('the quick switcher takes its place', await anna.page.isHidden(pop))
    await anna.page.keyboard.press('Escape')
  }
  if (part('pins')) {
    // ---- C27: the pin of the room's head opens the panel of its pins, « Aller » leads to the message.
    await anna.page.click(roomText('Lobby'))
    const lobbyText = await anna.page.evaluate(() => window.__rooftop.net.channels.find((one) => one.kind === 'text' && one.name === 'Lobby').id)
    const pinIds = []
    for (const text of ['épingle un', 'épingle deux', 'épingle trois']) {
      await anna.page.evaluate(([channel, said]) => window.__rooftop.net.say(channel, said), [lobbyText, text])
      await until(async () => (await lineTexts(anna.page)).includes(text), 8000)
      pinIds.push(await anna.page.evaluate((said) => Number([...document.querySelectorAll('#lines > p[data-message]')].find((one) => one.querySelector('.msgtext')?.textContent === said).dataset.message), text))
      await wait(150)
    }
    for (let i = 1; i <= 55; i++) { await ben.page.evaluate(([channel, text]) => window.__rooftop.net.say(channel, text), [lobbyText, `encore ${i}`]); await wait(110) }
    for (const id of pinIds) { await anna.page.evaluate(([channel, pin]) => window.__rooftop.net.send({ t: 'roomcfg', channel, pin }), [lobbyText, id]); await wait(150) }
    // Each pin is written in the text, with a link to the panel.
    const pinLines = await until(async () => (await anna.page.$$('#lines > p.sysline-pin')).length === 3, 8000)
    check('« Anna a épinglé un message dans ce salon. Voir tous les messages épinglés. »', !!pinLines)
    // The pin of the room's head opens the panel under it: the latest pinned first.
    await anna.page.click('#roompins')
    await until(() => anna.page.isVisible('.pinspop .pinsrow'), 5000)
    const rows = await anna.page.$$eval('.pinspop .pinsrow-text', (all) => all.map((one) => one.textContent))
    check('the panel: all three, the latest pinned first', rows.length === 3 && rows[0].includes('trois') && rows[2].includes('un'), JSON.stringify(rows))
    await anna.page.screenshot({ path: join(shot, 'fr-pins.png') })
    await anna.page.hover('.pinspop .pinsrow:last-child')
    await anna.page.click('.pinspop .pinsrow:last-child .pinsrow-go')
    const there = await until(() => anna.page.evaluate(() => { const box = document.querySelector('#lines'); const line = [...box.querySelectorAll('p[data-message]')].find((one) => one.querySelector('.msgtext')?.textContent === 'épingle un'); if (!line) return false; const r = line.getBoundingClientRect(), b = box.getBoundingClientRect(); return r.top >= b.top && r.bottom <= b.bottom }), 8000)
    check('« Aller » leads to the message, and the panel closes', !!there && await anna.page.isHidden('.pinspop'))
    // ---- The same in a conversation: Ben pins, both read the line, and its pin of the head opens the panel.
    await openDm(anna, 'Kai')
    await openDm(ben, 'Mika')
    await anna.page.fill('#sayinput', 'rdv 21h au portail')
    await anna.page.keyboard.press('Enter')
    await until(async () => (await lineTexts(ben.page)).includes('rdv 21h au portail'), 8000)
    // Read on screen: the note itself is encrypted, its words are not in what the server sent.
    const noteId = await ben.page.evaluate(() => Number([...document.querySelectorAll('#lines > p[data-message]')].find((one) => one.querySelector('.msgtext')?.textContent === 'rdv 21h au portail')?.dataset.message))
    await ben.page.evaluate(([id, note]) => window.__rooftop.home.pinDm(id, note, true), [annaId, noteId])
    const dmLine = await until(async () => ((await anna.page.textContent('#lines > p.sysline-pin').catch(() => '')) ?? ''), 8000)
    check('« Kai a épinglé un message dans cette conversation. » in the conversation', dmLine.includes('épinglé un message dans cette conversation'), dmLine)
    await anna.page.click('#dmpinsbtn')
    const dmRows = await until(async () => { const rows = await anna.page.$$eval('.pinspop .pinsrow-text', (all) => all.map((one) => one.textContent)); return rows.length ? rows : null }, 5000)
    check('the pin of the conversation opens its panel', dmRows?.length === 1 && dmRows[0] === 'rdv 21h au portail', JSON.stringify(dmRows))
    await anna.page.screenshot({ path: join(shot, 'fr-dm-pins.png') })
    // Its author edits it by the arrow key: the panel of the other, open, follows.
    await ben.page.click('#dmpinsbtn')
    await until(() => ben.page.isVisible('.pinspop .pinsrow'), 5000)
    await anna.page.keyboard.press('Escape')
    await anna.page.evaluate(() => document.querySelector('#sayinput').focus())
    await anna.page.keyboard.press('ArrowUp')
    await until(() => anna.page.isVisible('#lines .editfield, #lines textarea'), 5000)
    await anna.page.keyboard.press('Control+A')
    await anna.page.keyboard.type('rdv 22h au portail')
    await anna.page.keyboard.press('Enter')
    const followed = await until(async () => (await ben.page.$$eval('.pinspop .pinsrow-text', (all) => all.map((one) => one.textContent))).join() === 'rdv 22h au portail', 8000)
    check('an open panel follows an edit', !!followed, JSON.stringify(await ben.page.$$eval('.pinspop .pinsrow-text', (all) => all.map((one) => one.textContent))))
    await ben.page.keyboard.press('Escape')
    await anna.page.click('#dmpinsbtn')
    await until(() => anna.page.isVisible('.pinspop .pinsrow'), 5000)
    await anna.page.hover('.pinspop .pinsrow')
    await anna.page.click('.pinspop .pinsrow-off')
    check('« Désépingler » takes it off for both', !!(await until(() => ben.page.evaluate(([id]) => window.__rooftop.home.pinnedNotes(id).length === 0, [annaId]), 5000)))
    await backToRooms(anna)
    await backToRooms(ben)
  }
  if (part('copytext')) {
    // ---- C28: « Copier le texte » copies the words as they were typed, next to « Copier le lien du message ».
    await anna.page.click(roomText('Lobby'))
    const typed = '**gras** et ||secret|| `code`'
    await anna.page.fill('#sayinput', typed)
    await anna.page.keyboard.press('Enter')
    await until(() => anna.page.evaluate(() => !!document.querySelector('#lines > p[data-message]:last-of-type .spoiler')), 8000)
    await anna.page.click('#lines > p[data-message]:last-of-type .msgtext', { button: 'right' })
    const items = await anna.page.$$eval('#menu button', (all) => all.map((one) => one.textContent.trim()))
    const at = items.findIndex((one) => one.includes('Copier le texte'))
    check('« Copier le texte », then « Copier le lien du message »', at >= 0 && items[at + 1]?.includes('Copier le lien du message'), JSON.stringify(items))
    await anna.page.click('#menu button:has-text("Copier le texte")')
    const copied = await anna.page.evaluate(() => navigator.clipboard.readText())
    check('the words as they were typed', copied === typed, copied)
  }
  if (part('switch')) {
    // ---- C29: Ctrl+K: a room, a friend, or the words searched.
    await anna.page.click(roomText('Lobby'))
    const friendName = await ben.page.evaluate(() => window.__rooftop.net.members.get(window.__rooftop.net.me)?.name)
    await anna.page.keyboard.press('Control+k')
    check('Ctrl+K opens the switcher', await anna.page.isVisible('.switchpop .searchfield'))
    await anna.page.keyboard.type(friendName.slice(0, 2))
    const rows = await anna.page.$$eval('.switchpop .switchrow', (all) => all.map((one) => one.textContent))
    check('a friend, and the words to search', rows.some((one) => one.startsWith(friendName)) && rows.some((one) => one.includes('dans les messages')), JSON.stringify(rows))
    await anna.page.keyboard.press('Enter')
    check('Enter goes to the friend', !!(await until(() => anna.page.evaluate((name) => (document.querySelector('#talklabel')?.textContent ?? '').includes(name), friendName), 5000)))
    await anna.page.keyboard.press('Control+k')
    await anna.page.keyboard.type('lob')
    await anna.page.keyboard.press('ArrowDown')
    await anna.page.keyboard.press('Enter')
    check('↓ Enter goes to the room', !!(await until(async () => ((await anna.page.textContent('#talklabel')) ?? '').includes('Lobby'), 5000)))
    await anna.page.keyboard.press('Control+k')
    await anna.page.keyboard.type('foyer')
    await anna.page.click('.switchpop .switchrow:has-text("dans les messages")')
    check('or the words searched in the messages', !!(await until(async () => (await anna.page.isVisible('.searchpop:not(.switchpop)')) && (await anna.page.inputValue('.searchpop:not(.switchpop) .searchfield')) === 'foyer', 5000)))
    await anna.page.keyboard.press('Escape')
  }
  if (part('replyping')) {
    // ---- C30: a reply tells the one it answers, as a tag does; « @ prévenir » turned off, it does not (the server keeps which).
    await anna.page.click(roomText('Lobby'))
    await ben.page.click(roomText('Lobby')).catch(() => undefined)
    await anna.page.fill('#sayinput', 'on joue ce soir ?')
    await anna.page.keyboard.press('Enter')
    await until(async () => (await lineTexts(ben.page)).includes('on joue ce soir ?'), 8000)
    const asked = await ben.page.evaluate(() => Number([...document.querySelectorAll('#lines > p[data-message]')].find((one) => one.querySelector('.msgtext')?.textContent === 'on joue ce soir ?').dataset.message))
    const answer = async (text, quiet) => {
      await ben.page.click(`#lines > p[data-message="${asked}"]`, { button: 'right' })
      await ben.page.click('#menu button:has-text("Reply")')
      await until(() => ben.page.isVisible('#replybar .replybar-ping'), 3000)
      if (quiet) await ben.page.click('#replybar .replybar-ping')
      await ben.page.fill('#sayinput', text)
      await ben.page.keyboard.press('Enter')
      await until(async () => (await lineTexts(anna.page)).includes(text), 8000)
    }
    await answer('ça me va', false)
    // A line that tags you is lit; one that does not tag you stays an ordinary line.
    const lit = (text) => anna.page.evaluate((said) => [...document.querySelectorAll('#lines > p[data-message]')].find((one) => one.querySelector('.msgtext')?.textContent === said)?.classList.contains('mentions-me') ?? false, text)
    const plain = (text) => anna.page.evaluate((said) => { const line = [...document.querySelectorAll('#lines > p[data-message]')].find((one) => one.querySelector('.msgtext')?.textContent === said); if (!line) return 'no line'; const look = getComputedStyle(line); const ok = !line.classList.contains('tagged') && look.borderLeftStyle === 'none' && (look.backgroundColor === 'rgba(0, 0, 0, 0)' || look.backgroundColor === 'transparent'); return ok || `${line.className} | border ${look.borderLeftStyle} | bg ${look.backgroundColor}` }, text)
    check('a reply to her tags her: the line is lit as a mention', await lit('ça me va'))
    await answer('moi aussi', true)
    check('« @ prévenir » off: an ordinary line too', (await plain('moi aussi')) === true, await plain('moi aussi'))
    const sent = await ben.page.evaluate(() => { const ch = window.__rooftop.net.channels.find((one) => one.kind === 'text' && one.name === 'Lobby').id; return window.__rooftop.net.log(ch).messages.filter((one) => one.reply).map((one) => [one.text, !!one.quiet]) })
    check('the server keeps which reply is quiet', JSON.stringify(sent.slice(-2)) === JSON.stringify([['ça me va', false], ['moi aussi', true]]), JSON.stringify(sent))
    await ben.page.click(`#lines > p[data-message="${asked}"]`, { button: 'right' })
    await ben.page.click('#menu button:has-text("Reply")')
    check('the reply bar says « @ notify Mika »', ((await ben.page.textContent('#replybar .replybar-ping').catch(() => '')) ?? '').includes('@ notify Mika'))
    await ben.page.screenshot({ path: join(shot, 'en-reply-ping.png') })
    await ben.page.keyboard.press('Escape')
  }
  if (part('cut')) {
    // ---- C31: a room cut for 15 min, 1 h, 8 h or until tomorrow 8 h, back by itself to what it was.
    await ben.page.click(roomText('Lobby')).catch(() => undefined)
    // The row's ⋯ opens a menu since 3b4bae97, its « Room settings » the room's window; the chat button beside it shares the class.
    const roomSettings = async () => {
      await ben.page.hover('#contactbook .cb-room.on')
      await ben.page.click('#contactbook .cb-room.on .cb-room-more:is([aria-label="Manage room"], [aria-label="Gérer le salon"])')
      await ben.page.locator('#menu .menu-item', { hasText: /Room settings|Réglages du salon/ }).click()
    }
    await roomSettings()
    await until(() => ben.page.isVisible('#roommodal .rm-cut'), 5000)
    const labels = await ben.page.$$eval('#roommodal .rm-cut-btn', (all) => all.map((one) => one.textContent))
    check('four lengths offered', JSON.stringify(labels) === JSON.stringify(['15 min', '1 hour', '8 hours', 'Until tomorrow 8 AM']), JSON.stringify(labels))
    const lobby = await ben.page.evaluate(() => window.__rooftop.net.channels.find((one) => one.kind === 'text' && one.name === 'Lobby').id)
    // What it was before: the shared hub's rooms hear only @mentions by default since 1219 (dfc752f1).
    const was = (await ben.page.textContent('#roommodal .rm-seg .on')) ?? ''
    const wasMode = { 'All messages': 'all', '@mentions only': 'mentions', Muted: 'muted' }[was]
    await ben.page.click('#roommodal .rm-cut-btn[data-cut="1h"]')
    const cut = await until(() => ben.page.evaluate((room) => { const pref = window.__rooftop.home.roomPrefs.get(room); return pref?.until ? pref : null }, lobby), 5000)
    check('« 1 hour »: muted for an hour, then back to what it was', !!wasMode && wasMode !== 'muted' && cut?.notify === 'muted' && Math.abs(cut.until - Date.now() - 3600_000) < 60_000 && cut.back === wasMode, JSON.stringify({ was, cut }))
    check('the window says until when', ((await ben.page.textContent('#roommodal .rm-cut-until').catch(() => '')) ?? '').startsWith('Muted until'))
    check('« Muted » is the room\'s mode now', ((await ben.page.textContent('#roommodal .rm-seg .on').catch(() => '')) ?? '') === 'Muted')
    await ben.page.screenshot({ path: join(shot, 'en-room-cut.png') })
    // A short one, to see it come back by itself.
    await ben.page.evaluate((room) => window.__rooftop.home.setRoomPref(room, { notify: 'muted', until: Date.now() + 1500 }), lobby)
    await ben.page.keyboard.press('Escape')
    await roomSettings()
    const back = await until(() => ben.page.evaluate((label) => document.querySelector('#roommodal .rm-seg .on')?.textContent === label && !document.querySelector('#roommodal .rm-cut-until'), was), 6000)
    check('the time up, the room is back to what it was by itself', !!back, was)
    await ben.page.keyboard.press('Escape')
  }
  if (part('desk')) {
    // ---- C33: the page says whether one is at the computer: in sight and in focus, « active »; out of sight, it does not know.
    await ben.page.bringToFront()
    await ben.page.click('#sayinput')
    const active = await until(() => ben.page.evaluate(() => window.__rooftop.home.deskTold?.state === 'active' && Date.now() - window.__rooftop.home.deskTold.since < 20_000), 20_000)
    check('a page in sight and in focus says « active »', !!active, await ben.page.evaluate(() => JSON.stringify([window.__rooftop.home.deskTold, document.hasFocus(), document.visibilityState])))
    await ben.page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')) })
    const unknown = await until(() => ben.page.evaluate(() => window.__rooftop.home.deskTold?.state === 'unknown'), 5000)
    check('out of sight: « unknown », the phone rings', !!unknown)
    await ben.page.evaluate(() => { delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')) })
  }
  check('no error on any page', !anna.errors.length && !ben.errors.length, [...anna.errors, ...ben.errors].slice(0, 4).join(' | '))
} finally {
  await browser.close().catch(() => undefined)
  server.kill()
  accounts.close()
  rmSync(work, { recursive: true, force: true })
}

console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
