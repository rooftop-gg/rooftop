// Real Playwright E2E check for cross-platform Rooftop DA Unicode emoji sprites across
// Desktop (1440x900) and Mobile (390x844): verifies all 9 category + 5 skin-tone WebP sprite sheets
// load cleanly, inline messages, real Fitzpatrick skin tones, UTS #51 text-presentation preservation,
// jumbo emojis, emoji picker grid + Apple 9-category dock, and alt copy-paste preservation.
import { join } from 'node:path'
import { startRooftop, until, wait } from './harness.mjs'

const shotsDir = process.env.EMOJI_SHOTS_DIR || ''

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

let rt = null
try {
  rt = await startRooftop()
  const ayk = await rt.person('Ayk', { width: 1440, height: 900 })
  await rt.openChat(ayk)

  // 1. Send mixed message with single, ZWJ, ISO flag, keycap, all 5 Fitzpatrick tones, multi-tone couple, and prose symbols
  await ayk.page.fill('#sayinput', 'GG boss 🔥❤️‍🔥 🇫🇷 1️⃣ 👍🏻 👍🏼 👍🏽 👍🏾 👍🏿 👩🏽‍💻 🦖 👩🏻‍🤝‍👨🏿 123 #test ▶ ♥ ✔ ⚠ © 2026')
  await ayk.page.keyboard.press('Enter')
  await until(() => ayk.page.evaluate(() => document.querySelectorAll('#lines img.rt-emoji').length >= 11), 5000)

  const inlineState = await ayk.page.evaluate(() => {
    const line = [...document.querySelectorAll('#lines p[data-message]')].at(-1)
    const imgs = [...(line?.querySelectorAll('img.rt-emoji') ?? [])]
    return {
      alts: imgs.map((i) => i.getAttribute('alt')),
      classes: imgs.map((i) => i.className),
      text: line?.querySelector('.msgtext')?.textContent ?? '',
      allBgBound: imgs.every((i) => {
        const bg = getComputedStyle(i).backgroundImage
        return bg.includes('cat-') || bg.includes('skin-') || bg.includes('often')
      }),
    }
  })
  check(
    'Inline message renders 11 Rooftop DA sprites (distinct skin-0..4 sheets) & preserves prose symbols + multi-tone couple',
    JSON.stringify(inlineState.alts) === JSON.stringify(['🔥', '❤️‍🔥', '🇫🇷', '1️⃣', '👍🏻', '👍🏼', '👍🏽', '👍🏾', '👍🏿', '👩🏽‍💻', '🦖'])
      && inlineState.classes[4]?.includes('rt-sk-0')
      && inlineState.classes[5]?.includes('rt-sk-1')
      && inlineState.classes[6]?.includes('rt-sk-2')
      && inlineState.classes[7]?.includes('rt-sk-3')
      && inlineState.classes[8]?.includes('rt-sk-4')
      && inlineState.classes[9]?.includes('rt-sk-2')
      && inlineState.text.includes('👩🏻‍🤝‍👨🏿')
      && inlineState.text.includes('123 #test ▶ ♥ ✔ ⚠ © 2026')
      && inlineState.allBgBound,
    JSON.stringify(inlineState),
  )

  // 2. Send jumbo emoji-only message
  await ayk.page.fill('#sayinput', '😂🔥👑')
  await ayk.page.keyboard.press('Enter')
  await until(() => ayk.page.evaluate(() => document.querySelectorAll('#lines .jumbo img.rt-emoji.jumbo-emoji').length === 3), 5000)
  const jumboAlts = await ayk.page.evaluate(() =>
    [...document.querySelectorAll('#lines .jumbo img.rt-emoji.jumbo-emoji')].map((i) => i.getAttribute('alt')),
  )
  check('Jumbo message renders 3 large Rooftop DA sprites', JSON.stringify(jumboAlts) === JSON.stringify(['😂', '🔥', '👑']), JSON.stringify(jumboAlts))

  // 3. Verify all 9 category + 5 Fitzpatrick skin-tone WebP sprite sheets actually fetch & decode in Chromium
  const sheetsCheck = await ayk.page.evaluate(async () => {
    const vars = [
      ...Array.from({ length: 9 }, (_, i) => `--rt-es-${i}`),
      ...Array.from({ length: 5 }, (_, i) => `--rt-sk-${i}`),
    ]
    const out = []
    for (const v of vars) {
      const raw = document.documentElement.style.getPropertyValue(v)
      const m = raw.match(/url\("([^"]+)"\)/)
      if (!m) { out.push({ v, ok: false, reason: 'missing var' }); continue }
      const img = new Image()
      const ok = await new Promise((resolve) => {
        img.onload = () => resolve(img.naturalWidth >= 1000 && img.naturalHeight >= 80)
        img.onerror = () => resolve(false)
        img.src = m[1]
      })
      out.push({ v, ok, w: img.naturalWidth, h: img.naturalHeight })
    }
    return out
  })
  check('All 14 WebP emoji sprite sheets (9 cat + 5 skin) fetch and decode cleanly', sheetsCheck.every((s) => s.ok), JSON.stringify(sheetsCheck))

  // 4. Open emoji picker and verify grid + Apple 9-category dock use Rooftop DA sprites
  await ayk.page.click('#say .say-emoji')
  await ayk.page.waitForSelector('#board:not([hidden]) .emojigrid img.rt-emoji.picker-emoji', { timeout: 5000 })
  const boardCheck = await ayk.page.evaluate(() => ({
    pickerImgs: document.querySelectorAll('#board .emojigrid img.rt-emoji.picker-emoji').length,
    dockImgs: document.querySelectorAll('#emojicats img.rt-emoji.dock-emoji').length,
  }))
  check(
    'Emoji picker grid and Apple 9-category dock render Rooftop DA sprites',
    boardCheck.pickerImgs >= 100 && boardCheck.dockImgs === 9,
    JSON.stringify(boardCheck),
  )

  // 4b. Verify real user clicks on category dock & picker emoji sprite insert the exact Unicode emoji
  await ayk.page.click('#emojicats [data-emoji-cat="1"]')
  await until(() => ayk.page.evaluate(() => document.querySelector('#board .emojigrid [data-emoji="👋"]') !== null), 3000)
  await ayk.page.click('#board .emojigrid [data-emoji="👋"]')
  const pickedVal = await ayk.page.inputValue('#sayinput')
  check('Clicking dock category & picker sprite inserts exact Unicode emoji into composer', pickedVal.includes('👋'), JSON.stringify(pickedVal))
  await ayk.page.fill('#sayinput', '')
  await ayk.page.click('#say .say-emoji')

  if (shotsDir) {
    await wait(300)
    await ayk.page.screenshot({ path: join(shotsDir, 'emoji-desktop-dark.png') })
  }

  // 5. Mobile viewport (390x844) verification
  const mob = await rt.person('Mob', { width: 390, height: 844 })
  await rt.openChat(mob)
  await until(() => mob.page.evaluate(() => document.querySelectorAll('#lines img.rt-emoji').length >= 12), 5000)
  const mobCount = await mob.page.evaluate(() => document.querySelectorAll('#lines img.rt-emoji').length)
  check('Mobile (390x844) renders all Rooftop DA sprites cleanly', mobCount >= 12, `count=${mobCount}`)
  if (shotsDir) {
    await wait(300)
    await mob.page.screenshot({ path: join(shotsDir, 'emoji-mobile-dark.png') })
  }

  console.log(`\nemoji-sprites E2E: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exitCode = 1
} finally {
  await rt?.close()
}
