// The GIFs are offered where they can be found: the front says it, else the server one is on, else there is no button.
// The board open on them when they go follows, on a computer and on a phone. No GIF is asked of anybody.
// Needs dist/rooftop-server and dist/web: npm run build:server && npm run build:web.
import { startRooftop, until } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const phone = { width: 390, height: 844 }

for (const has of [true, false]) {
  const r = await startRooftop(has ? { serverEnv: { ROOFTOP_KLIPY_KEY: 'gifs', ROOFTOP_KLIPY_API: 'http://127.0.0.1:9' } } : {})
  const said = has ? 'has GIFs' : 'has none'
  /** The page opened again while the front says nothing: only the server one is on is left to say it. */
  let silent = false
  const servers = []
  const context = async (one) => {
    await one.route((url) => url.pathname === '/api/info', (route) => silent ? route.abort() : route.fallback())
    await one.routeWebSocket(/\/ws(\?.*)?$/, (ws) => { ws.connectToServer(); servers.push(ws) })
  }
  const open = async (one) => {
    await one.page.goto(`${r.accounts.url}/app/?e2e=1`)
    await until(() => one.page.evaluate(() => window.__rooftop.net.status === 'online'), 20_000)
    if (await one.page.isVisible('#mobtab-servers')) await one.page.click('#mobtab-servers')
    await one.page.click('#spacerail [data-space-slug="hub"]')
    await r.openChat(one, 'Lobby')
  }
  /** The server says it anew, as when its owner takes the service away. */
  const withdraw = (one) => one.page.evaluate(() => window.__rooftop.net.info).then((info) => { for (const ws of servers) ws.send(JSON.stringify({ t: 'info', info: { ...info, gifs: false } })) })
  const button = '#say .say-gif'
  try {
    const wide = await r.person('Lea', { width: 1200, height: 780 }, { stay: true, context })
    await r.openChat(wide, 'Lobby')
    check(`the front ${said}: the button says so`, (await wide.page.isVisible(button)) === has)
    silent = true
    await open(wide)
    check(`the front is silent, the server ${said}: the button says so`, (await wide.page.isVisible(button)) === has)
    if (has) {
      await wide.page.click(button)
      check('the board opens on the GIFs', await wide.page.isVisible('#board.gif'))
      await withdraw(wide)
      check('no more GIFs: the open board goes to the emoji', !!(await until(() => wide.page.isVisible('#board.emoji [data-emoji]'), 3000)) && await wide.page.isHidden('#board [data-board="gif"]'))
      check('and the button goes', await wide.page.isHidden(button))
    }
    silent = false
    const small = await r.person('Tom', phone, { stay: true, hasTouch: true, isMobile: true, context })
    await r.openChat(small, 'Lobby')
    // A phone has no button of theirs: they are a tab beside the emojis.
    const tab = '#board [data-board="gif"]'
    await small.page.click('#say .say-emoji')
    check(`on a phone, the panel ${has ? 'has' : 'has no'} tab for them`, await small.page.isVisible('#board.emoji') && (await small.page.isVisible(tab)) === has)
    if (has) {
      silent = true
      await open(small)
      await small.page.click('#say .say-emoji')
      check('the front silent, the panel still offers them', await small.page.isVisible(tab))
      await small.page.click(tab)
      check('it opens on the GIFs', await small.page.isVisible('#board.gif'))
      await withdraw(small)
      check('no more GIFs: the open panel goes to the emoji, and stays', !!(await until(() => small.page.isVisible('#board.emoji [data-emoji]'), 3000)) && await small.page.isHidden(tab))
    }
    check('no error in the pages', !wide.errors.length && !small.errors.length, [...wide.errors, ...small.errors].join(' | '))
  } finally { await r.close() }
}
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed')
process.exit(failures.length ? 1 : 0)
