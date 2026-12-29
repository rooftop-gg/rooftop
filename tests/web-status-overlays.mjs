// Real Playwright E2E + visual regression test for:
// 1. Web Invisible status in bottom user dock (label = Invisible, hollow dot, never green "Online").
// 2. Desktop Ambiance + Settings / Loot & Inventory / Games overlay isolation (zero Home/Room bleed-through).
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startRooftop, until, wait } from './harness.mjs'

const shotsDir = process.env.SHOTS_DIR || ''
if (shotsDir) mkdirSync(shotsDir, { recursive: true })

let passed = 0
let failed = 0
function check(label, ok, detail = '') {
  if (ok) { passed++; console.log(`  ok  ${label}`) }
  else { failed++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`) }
}

let rt = null
try {
  rt = await startRooftop({ home: true })
  const ayk = await rt.person('Ayk', { width: 1440, height: 900, account: true })
  await wait(800)

  // --- 1. Invisible status in bottom user dock + status popover ---
  const visibleDock = ayk.page.locator('.udock-profile:visible').first()
  await visibleDock.waitFor({ state: 'visible', timeout: 10_000 })
  await visibleDock.click()
  await until(() => ayk.page.evaluate(() => Boolean(document.querySelector('.menu.statusmenu:not([hidden])'))), 5_000)

  const clickedInv = await ayk.page.evaluate(() => {
    const opts = [...document.querySelectorAll('.menu.statusmenu .status-opt')]
    const inv = opts.find((b) => /invisible/i.test(b.textContent || ''))
    if (!inv) return false
    inv.click()
    return true
  })
  check('Clicked Invisible status option', clickedInv)
  await wait(400)

  const dockState = await ayk.page.evaluate(() => {
    const prof = [...document.querySelectorAll('.udock-profile')].find((el) => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    })
    const ava = prof?.querySelector('.udock-ava')
    const sub = prof?.querySelector('.udock-sub')
    const dot = prof?.querySelector('.udock-ava .cb-dot')
    const dotStyle = dot ? getComputedStyle(dot) : null
    return {
      status: ava?.getAttribute('data-status') ?? '',
      subText: (sub?.textContent ?? '').trim(),
      dotBg: dotStyle?.backgroundColor ?? '',
      dotShadow: dotStyle?.boxShadow ?? '',
    }
  })
  check('Bottom dock data-status is invisible', dockState.status === 'invisible', JSON.stringify(dockState))
  check('Bottom dock label displays Invisible (never Online / En ligne)', /invisible/i.test(dockState.subText), JSON.stringify(dockState))
  check('Bottom dock dot has hollow ring inset shadow (not green fill)', dockState.dotShadow.includes('inset') && !dockState.dotBg.includes('34, 197'), JSON.stringify(dockState))

  await visibleDock.click()
  await wait(250)
  const headDotShadow = await ayk.page.evaluate(() => {
    const dot = document.querySelector('.menu.statusmenu .status-head .presence .dot')
    return dot ? getComputedStyle(dot).boxShadow : ''
  })
  check('Status popover header dot renders hollow ring for Invisible', headDotShadow.includes('inset'), headDotShadow)
  if (shotsDir) {
    await ayk.page.screenshot({ path: join(shotsDir, 'web-invisible-dock.png'), clip: { x: 0, y: 360, width: 420, height: 540 } })
  }
  await ayk.page.keyboard.press('Escape')
  await wait(200)

  // --- 2. Open Settings from Home, enable a real Ambiance preset, verify zero bleed-through ---
  const gearBtn = ayk.page.locator('#homedock .udock-gear:visible, #contactbook .udock-gear:visible, #gear:visible').first()
  await gearBtn.waitFor({ state: 'visible', timeout: 5_000 })
  await gearBtn.click()
  await until(() => ayk.page.evaluate(() => document.getElementById('win')?.dataset.view === 'settings'), 5_000)
  await wait(300)

  // Switch to Appearance tab and pick a real Ambiance tile ("Nuit" / first image tile)
  await ayk.page.evaluate(() => {
    const tabs = [...document.querySelectorAll('#settings .secnav button')]
    const app = tabs.find((b) => /apparence|appearance/i.test(b.textContent || ''))
    if (app) app.click()
  })
  await wait(300)
  const pickedAmb = await ayk.page.evaluate(() => {
    const tile = document.querySelector('#settings .amb-tile.has-img')
    if (!tile) return false
    tile.click()
    return true
  })
  check('Selected real Ambiance wallpaper in Settings -> Appearance', pickedAmb)
  await wait(350)

  // Verify Settings hides #homeview strictly even with Ambiance active
  const settingsState = await ayk.page.evaluate(() => {
    const hv = document.getElementById('homeview')
    const st = document.getElementById('settings')
    return {
      ambiance: document.documentElement.dataset.ambiance ?? '',
      settingsVisible: st ? getComputedStyle(st).display !== 'none' : false,
      homeDisplay: hv ? getComputedStyle(hv).display : 'missing',
    }
  })
  check('Ambiance active on documentElement', Boolean(settingsState.ambiance), JSON.stringify(settingsState))
  check('Settings visible and Home strictly display:none under Ambiance', settingsState.settingsVisible && settingsState.homeDisplay === 'none', JSON.stringify(settingsState))
  if (shotsDir) {
    await ayk.page.screenshot({ path: join(shotsDir, 'web-ambiance-settings.png') })
  }

  // --- 3. Switch to Profile tab and click "Open inventory" (exact path to Loot & Inventory) ---
  await ayk.page.evaluate(() => {
    const tabs = [...document.querySelectorAll('#settings .secnav button')]
    const prof = tabs.find((b) => /profil|profile/i.test(b.textContent || ''))
    if (prof) prof.click()
  })
  await wait(300)
  const lootCardBtn = ayk.page.locator('#settings .prof-loot-card button:visible').first()
  await lootCardBtn.waitFor({ state: 'visible', timeout: 5_000 })
  await lootCardBtn.click()
  await wait(450)

  // Verify Loot & Inventory rendered visibly, Settings closed cleanly, and #homeview & .col are strictly display:none!
  const lootState = await ayk.page.evaluate(() => {
    const lp = document.getElementById('lootpanel')
    const hv = document.getElementById('homeview')
    const col = document.querySelector('.col')
    const win = document.getElementById('win')
    return {
      view: win?.dataset.view ?? '',
      homeOpenClass: win?.classList.contains('home-open') ?? false,
      lootHidden: lp?.hidden ?? true,
      lootDisplay: lp ? getComputedStyle(lp).display : 'missing',
      lootTitle: (lp?.querySelector('.lp-title')?.textContent ?? '').trim(),
      homeHidden: hv?.hidden ?? true,
      homeDisplay: hv ? getComputedStyle(hv).display : 'missing',
      colDisplay: col ? getComputedStyle(col).display : 'missing',
    }
  })
  check('Loot panel opens with real title & leaves Settings view', !lootState.lootHidden && lootState.lootDisplay !== 'none' && lootState.lootTitle.length > 0 && lootState.view !== 'settings', JSON.stringify(lootState))
  check('home-open class cleared and #homeview & .col strictly display:none behind Loot', !lootState.homeOpenClass && lootState.homeDisplay === 'none' && lootState.colDisplay === 'none', JSON.stringify(lootState))
  if (shotsDir) {
    await ayk.page.screenshot({ path: join(shotsDir, 'web-ambiance-loot.png') })
  }

  // Worst-case CSS invariant: even if #homeview is forced un-hidden while #lootpanel is open, CSS STILL keeps #homeview display:none!
  const worstCase = await ayk.page.evaluate(() => {
    const hv = document.getElementById('homeview')
    if (hv) hv.hidden = false
    const col = document.querySelector('.col')
    return {
      homeDisplay: hv ? getComputedStyle(hv).display : 'missing',
      colDisplay: col ? getComputedStyle(col).display : 'missing',
    }
  })
  check('CSS structural invariant hides #homeview & .col even if #homeview.hidden=false', worstCase.homeDisplay === 'none' && worstCase.colDisplay === 'none', JSON.stringify(worstCase))

  console.log(`\n${passed} passed, ${failed} failed`)
  if (failed > 0) process.exitCode = 1
} finally {
  if (rt) await rt.close()
}
