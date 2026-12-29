// E2E verification for Rooftop Ambiances across Desktop (1440x900) and Mobile (390x844):
// built-in 1-click presets (Nuit, Crépuscule, Pluie, Matin light), chosen in Settings -> Appearance,
// Intensity curve, curated accents, bright custom image auto-contrast + IndexedDB reload persistence,
// and strict UI containment on desktop and phone.
import { writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { startRooftop, until, wait } from './harness.mjs'

const shotsDir = process.env.AMBIANCE_SHOTS_DIR || ''

let passed = 0
let failed = 0
function check(label, ok, detail = '') {
  if (ok) {
    passed++
    console.log(`  ok  ${label}`)
  } else {
    failed++
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

/** Build a tiny valid solid-color RGBA PNG buffer without external deps (for testing custom upload auto-contrast). */
function makeSolidPng(width, height, r, g, b) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    crcTable[n] = c >>> 0
  }
  const crc32 = (buf) => {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const tag = Buffer.from(type, 'ascii')
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0)
    return Buffer.concat([len, tag, data, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  const row = Buffer.alloc(1 + width * 4)
  for (let x = 0; x < width; x++) {
    row[1 + x * 4] = r
    row[1 + x * 4 + 1] = g
    row[1 + x * 4 + 2] = b
    row[1 + x * 4 + 3] = 255
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const brightPngPath = join(tmpdir(), `rooftop-bright-test-${process.pid}.png`)
let rt = null
try {
  writeFileSync(brightPngPath, makeSolidPng(120, 80, 252, 252, 252))
  rt = await startRooftop()
  const ayk = await rt.person('Ayk', { width: 1440, height: 900 })
  await rt.openChat(ayk)
  await ayk.page.fill('#sayinput', 'Test ambiances en direct')
  await ayk.page.keyboard.press('Enter')
  await wait(400)

  // 1. Status bar stays sacred (no Ambiances button in #status); open ambiances from Settings -> Appearance
  const sbHasAmbiance = await ayk.page.evaluate(() => !!document.getElementById('sbambiance'))
  check('Status bar stays clean without Ambiances button', !sbHasAmbiance)

  await ayk.page.click('#contactbook .udock-gear')
  await ayk.page.waitForSelector('#settings:not([hidden])', { timeout: 5000 })
  await ayk.page.click('#settings .secnav [role="tab"][data-sec="prefs"]')
  await ayk.page.waitForSelector('#amb-settings-slot [data-ambiance-tile="nuit"]', { timeout: 5000 })
  // 2. One-click built-in presets switch palette + backdrop + light/dark mode + real decoded image pixels
  const expectPreset = async (id, palette, mode) => {
    await ayk.page.click(`#amb-settings-slot [data-ambiance-tile="${id}"]`)
    await until(() => ayk.page.evaluate((want) => {
      const el = document.querySelector('#ambiancebg img.amb-img')
      return el && el.complete && el.naturalWidth >= 1000 && el.src.includes(`${want}.webp`)
    }, id), 5000)
    const state = await ayk.page.evaluate(() => {
      const el = document.querySelector('#ambiancebg img.amb-img')
      return {
        amb: document.documentElement.dataset.ambiance ?? '',
        pal: document.documentElement.dataset.palette ?? '',
        theme: document.documentElement.dataset.theme ?? '',
        bgDisplay: getComputedStyle(document.getElementById('ambiancebg')).display,
        img: document.documentElement.style.getPropertyValue('--amb-img'),
        naturalWidth: el?.naturalWidth ?? 0,
        talkBg: getComputedStyle(document.querySelector('#talk')).backgroundColor,
      }
    })
    check(
      `Preset "${id}" binds palette=${palette} mode=${mode} with loaded wallpaper (${state.naturalWidth}px)`,
      state.amb === id
        && state.pal === palette
        && state.theme === mode
        && state.bgDisplay === 'block'
        && state.img.includes(`${id}.webp`)
        && state.naturalWidth >= 1000
        && state.talkBg === 'rgba(0, 0, 0, 0)',
      JSON.stringify(state),
    )
  }
  await expectPreset('nuit', 'obsidian', 'dark')
  // Every setting is on the page, and nowhere else.
  const onPage = await ayk.page.evaluate(() => {
    const slot = document.getElementById('amb-settings-slot')
    return {
      tiles: [...slot.querySelectorAll('[data-ambiance-tile]')].map((el) => el.dataset.ambianceTile),
      accents: slot.querySelectorAll('[data-ambiance-accent]').length,
      range: slot.querySelectorAll('.amb-range').length,
      panels: document.querySelectorAll('.amb-panel').length,
      drawer: !!document.getElementById('ambiancedrawer'),
    }
  })
  check('Appearance holds every ambiance setting, with no floating panel', onPage.tiles.join() === 'none,nuit,crepuscule,pluie,matin,custom' && onPage.accents > 3 && onPage.range === 1 && onPage.panels === 1 && !onPage.drawer, JSON.stringify(onPage))
  if (shotsDir) await ayk.page.screenshot({ path: join(shotsDir, 'live-nuit.png') })

  // 2b. Verify full-page backdrop coverage across Home, Messages (DM), Games, and Loot
  const pagesTransparent = await ayk.page.evaluate(() => {
    const pickBg = (sel) => {
      const el = document.querySelector(sel)
      return el ? getComputedStyle(el).backgroundColor : 'missing'
    }
    return {
      talk: pickBg('#talk'),
      home: pickBg('#homeview'),
      loot: pickBg('#lootpanel'),
    }
  })
  check(
    'Full-page backdrop stays uncovered across chat, home, and loot views',
    Object.values(pagesTransparent).every((bg) => bg === 'rgba(0, 0, 0, 0)'),
    JSON.stringify(pagesTransparent),
  )

  await expectPreset('crepuscule', 'hinoki', 'dark')
  await expectPreset('pluie', 'ruri', 'dark')
  await expectPreset('matin', 'paper', 'light')
  if (shotsDir) await ayk.page.screenshot({ path: join(shotsDir, 'live-matin.png') })

  // 3. Intensity slider updates veil live + curated accent updates --accent
  await ayk.page.click('#amb-settings-slot [data-ambiance-tile="nuit"]')
  await wait(100)
  const veilBefore = await ayk.page.evaluate(() => Number(document.documentElement.style.getPropertyValue('--amb-top-veil')))
  await ayk.page.locator('#amb-settings-slot .amb-range').evaluate((el) => {
    el.value = '100'
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const veilAfter = await ayk.page.evaluate(() => Number(document.documentElement.style.getPropertyValue('--amb-top-veil')))
  check('Intensity slider updates backdrop veil live', veilAfter < veilBefore, `${veilBefore} -> ${veilAfter}`)

  await ayk.page.click('#amb-settings-slot [data-ambiance-accent="amber"]')
  await wait(80)
  const accentVal = await ayk.page.evaluate(() => document.documentElement.style.getPropertyValue('--accent').trim().toLowerCase())
  check('Curated accent overrides --accent cleanly', accentVal === '#c7925b', accentVal)

  // 4. The settings stay in their card
  const desktopContain = await ayk.page.evaluate(() => {
    const box = document.getElementById('amb-settings-slot').getBoundingClientRect()
    let overflow = 0
    for (const el of document.querySelectorAll('#amb-settings-slot button, #amb-settings-slot input')) {
      const r = el.getBoundingClientRect()
      if (r.right > box.right + 1.5 || r.left < box.left - 1.5) overflow++
    }
    return { overflow, docOverflow: document.documentElement.scrollWidth > window.innerWidth }
  })
  check('Desktop Appearance card passes strict UI containment', desktopContain.overflow === 0 && !desktopContain.docOverflow, JSON.stringify(desktopContain))

  // 5. Upload pure-white custom PNG in dark mode -> auto-contrast floor + reload persistence via IndexedDB
  await ayk.page.evaluate(() => {
    // Wire input via the same custom tile click pathway (override click to avoid native OS picker blocking headless)
    const inp = document.getElementById('ambiancefile')
    inp.click = () => {}
  })
  await ayk.page.click('#amb-settings-slot [data-ambiance-tile="custom"]')
  await ayk.page.setInputFiles('#ambiancefile', brightPngPath)
  await until(() => ayk.page.evaluate(() => document.documentElement.dataset.ambiance === 'custom' && document.documentElement.style.getPropertyValue('--amb-img').includes('blob:')), 8000)
  const customState = await ayk.page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem('rooftop.ambiance') || '{}')
    return {
      amb: document.documentElement.dataset.ambiance ?? '',
      botVeil: Number(document.documentElement.style.getPropertyValue('--amb-bot-veil')),
      luma: raw.customLuma,
      img: document.documentElement.style.getPropertyValue('--amb-img'),
    }
  })
  check(
    'Bright custom image auto-measures luminance and enforces dark-mode contrast veil (>= 0.85)',
    customState.amb === 'custom' && customState.luma > 0.9 && customState.botVeil >= 0.85 && customState.img.includes('blob:'),
    JSON.stringify(customState),
  )

  // Reload the app root in the same browser context and confirm IndexedDB rehydrates the custom wallpaper
  await ayk.page.goto(`${rt.accounts.url}/app/?e2e=1`)
  await until(() => ayk.page.evaluate(() => window.__rooftop?.net?.status === 'online' && document.documentElement.dataset.ambiance === 'custom'), 10_000)
  const afterReload = await ayk.page.evaluate(() => ({
    amb: document.documentElement.dataset.ambiance ?? '',
    img: document.documentElement.style.getPropertyValue('--amb-img'),
  }))
  check('Custom wallpaper hydrates from IndexedDB across reload', afterReload.amb === 'custom' && afterReload.img.includes('blob:'), JSON.stringify(afterReload))

  // 5b. Open Settings -> Appearance, pick Matin then switch palette manually to Obsidian -> dark auto-contrast veil
  await ayk.page.click('#contactbook .udock-gear')
  await ayk.page.waitForSelector('#settings:not([hidden])', { timeout: 5000 })
  await ayk.page.click('#settings .secnav [role="tab"][data-sec="prefs"]')
  await ayk.page.waitForSelector('#amb-settings-slot [data-ambiance-tile="matin"]', { timeout: 5000 })
  await ayk.page.click('#amb-settings-slot [data-ambiance-tile="matin"]')
  await until(() => ayk.page.evaluate(() => document.documentElement.dataset.ambiance === 'matin' && document.documentElement.dataset.theme === 'light'), 5000)
  await ayk.page.click('#settings .theme-swatch[data-theme-choice="obsidian"]')
  await until(() => ayk.page.evaluate(() => document.documentElement.dataset.palette === 'obsidian'), 5000)
  const mismatch = await ayk.page.evaluate(() => ({
    amb: document.documentElement.dataset.ambiance ?? '',
    theme: document.documentElement.dataset.theme ?? '',
    tint: document.documentElement.style.getPropertyValue('--amb-tint-rgb').trim(),
    botVeil: Number(document.documentElement.style.getPropertyValue('--amb-bot-veil')),
  }))
  check(
    'Light preset manually paired with dark palette keeps dark veil (>= 0.80) for WCAG readability',
    mismatch.amb === 'matin' && mismatch.theme === 'dark' && mismatch.tint === '11, 10, 20' && mismatch.botVeil >= 0.80,
    JSON.stringify(mismatch),
  )

  // 6. Reset back to Aucune cleanly removes ambiance attribute
  await ayk.page.click('#amb-settings-slot [data-ambiance-tile="none"]')
  await until(() => ayk.page.evaluate(() => !document.documentElement.dataset.ambiance), 5000)
  const resetState = await ayk.page.evaluate(() => ({
    amb: document.documentElement.dataset.ambiance ?? '',
    bgDisplay: getComputedStyle(document.getElementById('ambiancebg')).display,
  }))
  check('Reset to "Aucune" cleanly disables backdrop', resetState.amb === '' && resetState.bgDisplay === 'none', JSON.stringify(resetState))

  // 7. Mobile (390x844): open Settings -> Appearance, pick Matin (light), verify UI containment
  const mob = await rt.person('AykMob', { width: 390, height: 844 })
  await mob.page.click('#mobtab-prof')
  await wait(300)
  await mob.page.click('#settings .secnav [role="tab"][data-sec="prefs"]')
  await wait(300)
  await mob.page.click('#amb-settings-slot [data-ambiance-tile="matin"]')
  await wait(250)
  if (shotsDir) await mob.page.screenshot({ path: join(shotsDir, 'live-mobile-matin.png') })
  const mobCheck = await mob.page.evaluate(() => {
    const slot = document.getElementById('amb-settings-slot')
    const box = slot?.getBoundingClientRect()
    let overflow = 0
    if (slot && box) {
      for (const el of slot.querySelectorAll('button, input')) {
        const r = el.getBoundingClientRect()
        if (r.right > box.right + 1.5) overflow++
      }
    }
    return {
      amb: document.documentElement.dataset.ambiance ?? '',
      theme: document.documentElement.dataset.theme ?? '',
      overflow,
      docOverflow: document.documentElement.scrollWidth > window.innerWidth,
    }
  })
  check(
    'Mobile (390x844) Appearance card applies Matin light mode with zero overflow',
    mobCheck.amb === 'matin' && mobCheck.theme === 'light' && mobCheck.overflow === 0 && !mobCheck.docOverflow,
    JSON.stringify(mobCheck),
  )

  check('Zero uncaught page errors', ayk.errors.length === 0 && mob.errors.length === 0, JSON.stringify({ ayk: ayk.errors, mob: mob.errors }))
} finally {
  if (rt) await rt.close()
  try { unlinkSync(brightPngPath) } catch {}
}

console.log(`\nambiances E2E: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
