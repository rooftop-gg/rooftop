// « Ajouter un serveur » & full-pane « Découvrir » (/list) on the web:
// 1. Focused `+` modal (quick voice, create, join/self-host, shortcut to `/list`).
// 2. Rail Discover button (`.sr-discover`) opening `#discoverpanel` full `/list` view.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { until, wait, startRooftop } from './harness.mjs'

const shots = process.env.ROOFTOP_SHOTS ?? join(new URL('..', import.meta.url).pathname, 'dist', 'shots', 'add-server')
mkdirSync(shots, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const r = await startRooftop(), view = { width: 1280, height: 800 }
const on = (page, name) => until(() => page.evaluate((n) => window.__rooftop.net.status === 'online' && window.__rooftop.net.info?.name === n, name), 12_000)
try {
  const nina = await r.person('Nina', view), n = nina.page
  for (const name of ['Guilde du Nord', 'Les Lève-tôt', 'Atelier jeux', 'Café du soir']) {
    await n.click('#spacerail .sr-add')
    await n.fill('#asm-name', name)
    await n.locator('#addspacemodal .asm-opt').nth(1).click()
    await n.click('#addspacemodal .asm-submit')
    check(`« ${name} » is made and opened`, !!(await on(n, name)))
  }

  // Rail Discover button sits above Loot (if present) and opens the full-pane `/list` directory
  check('rail shows Discover button (.sr-discover)', await n.isVisible('#spacerail .sr-discover'))
  const railOrderOk = await n.evaluate(() => {
    const btns = [...document.querySelectorAll('#spacerail .sr-btn')]
    const iDm = btns.findIndex((b) => b.classList.contains('sr-dm'))
    const iDisc = btns.findIndex((b) => b.classList.contains('sr-discover'))
    const iLoot = btns.findIndex((b) => b.classList.contains('sr-loot'))
    return iDm >= 0 && iDisc > iDm && (iLoot === -1 || iDisc < iLoot)
  })
  check('Discover sits right after Messages and above Crates in the rail', railOrderOk)

  await n.route('**/api/places*', async route => {
    const url = new URL(route.request().url())
    const host = url.host
    url.hostname = '127.0.0.1'
    const response = await route.fetch({ url: url.href, headers: { ...route.request().headers(), host } })
    const json = await response.json()
    const row = json.places?.find(item => item.name === 'Guilde du Nord')
    if (row) row.about = '[green:★ Été] [gold:GG] [accent:Avec nous] <img src=x> [css:red]'
    await route.fulfill({ response, json })
  })
  await n.click('#spacerail .sr-discover')
  check('full Discover /list view opens and lists all public servers', !!(await until(async () => await n.isVisible('#discoverpanel') && (await n.locator('#discoverpanel .dp-row').count()) >= 4, 6000)))
  const description = n.locator('.dp-row', { hasText: 'Guilde du Nord' }).locator('.dp-about')
  check('only named colours render, HTML stays text', await description.textContent() === '★ Été GG Avec nous <img src=x> [css:red]' &&
    await description.locator('.directory-accent,.directory-gold,.directory-green').count() === 3 && !await description.locator('img').count())
  check('Discover uses its translated name and Open for own servers', !await n.locator('#discoverpanel .dp-slash').count() && /Guilde du Nord[\s\S]*(Ouvrir|Open)/.test(await n.innerText('#discoverpanel .dp-list')))
  await n.fill('#dp-search', 'guilde')
  check('Discover search filters to matching server', !!(await until(async () => (await n.locator('#discoverpanel .dp-row').count()) === 1 && /Guilde du Nord/.test(await n.innerText('#discoverpanel .dp-list')), 5000)))
  await n.click('#discoverpanel .dp-search-clear')
  check('clearing search restores full list', !!(await until(async () => (await n.locator('#discoverpanel .dp-row').count()) >= 4, 5000)))
  await n.click('#discoverpanel .dp-sort[data-sort="voice"]')
  check('In voice filter shows empty voice notice when no server is in voice', !!(await until(async () => await n.isVisible('#discoverpanel .dp-empty'), 3000)))
  await n.click('#discoverpanel .dp-sort[data-sort="popular"]')
  check('Popular sort restores all public servers', !!(await until(async () => (await n.locator('#discoverpanel .dp-row').count()) >= 4, 3000)))
  await n.click('#discoverpanel .dp-sort[data-sort="active"]')
  await wait(250)
  await n.screenshot({ path: join(shots, 'web-discover-dark.png') })
  await n.keyboard.press('Escape')
  check('Escape closes Discover cleanly', !(await n.isVisible('#discoverpanel')))

  // Add Server modal is now focused on quick voice + create + join + /list shortcut
  await n.click('#spacerail .sr-add')
  check('Add Server modal shows /list shortcut instead of cramped inline list', await n.isVisible('#addspacemodal .asm-discover-btn') && (await n.locator('#addspacemodal .asm-row').count()) === 0)
  await n.click('#addspacemodal .asm-discover-btn')
  check('clicking /list shortcut closes modal and opens full Discover view', !(await n.isVisible('#addspacemodal')) && await n.isVisible('#discoverpanel'))
  await n.keyboard.press('Escape')

  const mia = await r.person('Mia', view, { allowTour: true, stay: true }), p = mia.page
  await until(() => p.isVisible('#dmnone .dn-voice'), 12_000)
  await wait(300)
  check('a new account lands directly in the app with no blocking modal', !(await p.isVisible('#addspacemodal')))
  check('the arrival screen offers 1-click voice and Join or create a server', await p.isVisible('#dmnone .dn-voice') && await p.isVisible('#dmnone .dn-server'))
  await p.screenshot({ path: join(shots, 'web-home-first.png') })
  await p.click('#dmnone .dn-server')
  check('clicking Join or create a server opens the focused Add Server modal cleanly', !!(await until(() => p.isVisible('#addspacemodal .asm-close'), 5000)) && !(await p.isVisible('#flc-skip')))
  await wait(250)
  await p.screenshot({ path: join(shots, 'web-add-modal.png') })
  await p.click('#addspacemodal', { position: { x: 5, y: 5 } })
  check('a click beside it closes it cleanly', !(await p.isVisible('#addspacemodal')))
  await p.goto(`${r.accounts.url}/app/`)
  await until(() => p.isVisible('#spacerail .sr-add'), 12_000)
  await wait(1200)
  check('reloading still shows no blocking modal', !(await p.isVisible('#addspacemodal')))

  await p.click('#spacerail .sr-add')
  for (const [typed, answer] of [['', /Colle|Paste/], ['mots en vrac', /invalide|Invalid/], ['https://nexiste.localhost:1', /Aucun serveur|No Rooftop/]]) {
    await p.fill('#asm-invite', typed)
    await p.click('.asm-join-btn')
    check(`« ${typed} » is refused under the field`, !!(await until(async () => answer.test((await p.locator('.asm-err:visible').allInnerTexts()).join()), 12_000)))
  }
  await p.click('#addspacemodal .asm-close')

  // Mia opens Discover from the rail and joins Atelier jeux in one click
  await p.click('#spacerail .sr-discover')
  check('Mia sees all 4 public servers with Join buttons in Discover /list', !!(await until(async () => (await p.locator('#discoverpanel .dp-row').count()) >= 4, 6000)))
  check('clear search button stays hidden while search input is empty', !(await p.isVisible('#discoverpanel .dp-search-clear')))
  await wait(250)
  await p.screenshot({ path: join(shots, 'web-discover-mia.png') })
  await p.evaluate(() => {
    document.documentElement.dataset.theme = 'light'
    document.documentElement.dataset.palette = 'paper'
  })
  await wait(200)
  await p.screenshot({ path: join(shots, 'web-discover-light.png') })
  await p.evaluate(() => {
    document.documentElement.dataset.theme = 'dark'
    document.documentElement.dataset.palette = 'obsidian'
  })
  await p.locator('#discoverpanel .dp-row', { hasText: 'Atelier' }).locator('button').click()
  check('a public server is joined in one click from Discover', !!(await on(p, 'Atelier jeux')) && !(await p.isVisible('#discoverpanel')))

  await p.click('#spacerail .sr-add')
  await p.click('#flc-quick-voice')
  check('« Lancer un salon vocal » makes a server and enters its voice', !!(await until(() => p.evaluate(() => !!window.__rooftop.voice.channel && /Mia/.test(window.__rooftop.net.info?.name)), 20_000)))
  check('its link is copied', !!(await until(async () => /\/i\//.test(await p.evaluate(() => navigator.clipboard.readText())), 5000)))

  // Narrow viewport checks for both Add Server modal and full Discover /list view
  await n.setViewportSize({ width: 390, height: 700 })
  await wait(400)
  await n.evaluate(() => document.querySelector('.sr-discover').click())
  await until(() => n.isVisible('#discoverpanel .dp-row'), 5000)
  await wait(300)
  const overflow = await n.evaluate(() => {
    const el = document.getElementById('discoverpanel')
    return el ? el.scrollWidth - el.clientWidth : 999
  })
  check('Discover /list fits a 390px narrow window with zero horizontal overflow', overflow <= 1, `overflow=${overflow}`)
  await n.screenshot({ path: join(shots, 'web-discover-narrow.png') })
  await n.keyboard.press('Escape')

  await n.evaluate(() => document.querySelector('.sr-add').click())
  await wait(500)
  const box = await n.locator('#addspacemodal .asm-card').boundingBox()
  check('Add Server modal fits a narrow window', box.x >= 0 && box.y >= 0 && box.x + box.width <= 390 && box.y + box.height <= 700, JSON.stringify(box))
  await n.screenshot({ path: join(shots, 'web-narrow.png') })
} finally { await r.close() }
console.log(failures.length ? `${failures.length} failed` : 'all good')
process.exit(failures.length ? 1 : 0)
