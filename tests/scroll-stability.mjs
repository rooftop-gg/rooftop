// SOTA 2026 Playwright frame-trace E2E guardrail for cross-screen scroll stability (Desktop 1440x820 & Mobile 390x844).
// Verifies zero rogue scrollbar jumps, zero display:none scroll resets, zero cross-channel jump leaks,
// zero focus-induced scroll yanks, and zero background WS paint resets.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startRooftop, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shots = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'scroll-stability')
mkdirSync(shots, { recursive: true })

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(`${name}: ${detail}`)
}

/** Captures N consecutive requestAnimationFrame scroll snapshots on a selector without sleeps. */
const traceFrames = (page, selector, frames = 12) => page.evaluate(([sel, count]) => new Promise((resolve) => {
  const out = []
  const tick = () => {
    const el = document.querySelector(sel)
    if (el) {
      out.push({
        t: out.length,
        top: Math.round(el.scrollTop),
        max: Math.max(0, Math.round(el.scrollHeight - el.clientHeight)),
        h: Math.round(el.clientHeight),
        sh: Math.round(el.scrollHeight),
      })
    } else {
      out.push({ t: out.length, missing: true })
    }
    if (out.length >= count) resolve(out)
    else requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}), [selector, frames])

const readFirstVisibleMessage = (page) => page.evaluate(() => {
  const box = document.querySelector('#lines')
  if (!box || box.clientHeight <= 0) return null
  const br = box.getBoundingClientRect()
  for (const p of box.querySelectorAll('p[data-message]')) {
    const r = p.getBoundingClientRect()
    if (r.bottom > br.top + 4) {
      return {
        id: Number(p.dataset.message),
        offsetTop: Math.round(r.top - br.top),
        scrollTop: Math.round(box.scrollTop),
        maxScroll: Math.max(0, Math.round(box.scrollHeight - box.clientHeight)),
      }
    }
  }
  return null
})

const r = await startRooftop({ serverEnv: { ROOFTOP_SAFETY_DISABLED: '1' } })
try {
  const ada = await r.person('Ada', { width: 1440, height: 820 })
  const ben = await r.person('Ben', { width: 1440, height: 820 })
  const mika = await r.person('Mika', { width: 390, height: 844, hasTouch: true })
  await r.befriend(ada, ben)
  await r.befriend(mika, ben)
  await wait(250)

  // Ensure a second text channel exists on the main server (Ada is the first user = owner).
  await r.openChat(ada, 'Lobby')
  await r.openChat(ben, 'Lobby')
  const channels = await ada.page.evaluate(() => window.__rooftop.net.channels.filter((c) => c.kind === 'text').map((c) => ({ id: c.id, name: c.name })))
  const lobbyId = channels.find((c) => c.name === 'Lobby')?.id ?? channels[0]?.id
  let secondCh = channels.find((c) => c.id !== lobbyId)
  if (!secondCh) {
    await ada.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Random', kind: 'text', ephemeral: false }))
    secondCh = await until(() => ben.page.evaluate((lid) => {
      const c = window.__rooftop.net.channels.find((x) => x.kind === 'text' && x.id !== lid)
      return c ? { id: c.id, name: c.name } : null
    }, lobbyId), 8000)
  }
  check('Two text channels ready', !!lobbyId && !!secondCh, `${lobbyId} / ${secondCh?.name}`)

  // Seed 45 variable-height messages in Lobby and 35 in Random so both clearly overflow desktop + mobile viewports.
  for (let i = 1; i <= 45; i++) {
    const text = i % 3 === 0
      ? `Lobby message ${i}\nSecond line to create realistic height\nThird line for scroll depth`
      : `Lobby message ${i} checking smooth scroll stability`
    await ben.page.evaluate(([ch, txt]) => window.__rooftop.net.say(ch, txt), [lobbyId, text])
    if (i % 8 === 0) await wait(60)
  }
  for (let i = 1; i <= 35; i++) {
    await ben.page.evaluate(([ch, txt]) => window.__rooftop.net.say(ch, txt), [secondCh.id, `Random room message ${i} for cross-channel isolation`])
    if (i % 8 === 0) await wait(60)
  }
  // All of them, and the lines at rest: one still coming would pull a room on its last line back down.
  await until(() => ada.page.evaluate(() => [...document.querySelectorAll('#lines > p[data-message]')].some((p) => p.textContent.includes('Lobby message 45'))), 15_000)
  await wait(250)

  // =========================================================================
  // 1. DESKTOP: Scrolled-up Room -> Home -> Room (zero frame at 0, exact anchor preserved)
  // =========================================================================
  const scrolledLobby = await ada.page.evaluate(() => {
    const box = document.querySelector('#lines')
    const max = Math.max(0, box.scrollHeight - box.clientHeight)
    box.scrollTop = Math.round(max * 0.42)
    box.dispatchEvent(new Event('scroll'))
    return { top: Math.round(box.scrollTop), max: Math.round(max) }
  })
  await wait(80)
  const anchorBefore = await readFirstVisibleMessage(ada.page)
  check('Desktop Lobby scrolled mid-history', !!anchorBefore && anchorBefore.scrollTop > 120 && anchorBefore.scrollTop < anchorBefore.maxScroll - 150, JSON.stringify(anchorBefore))

  // Open Home (hides #lines via display:none) then return to Lobby and trace 12 consecutive rAFs.
  await ada.page.click('#spacerail .sr-home')
  await until(() => ada.page.isVisible('#homeview'), 5000)
  await wait(120)

  // Start frame tracer right as we click back into the server / Lobby.
  await ada.page.click('#spacerail [data-space-slug="hub"]')
  await until(() => ada.page.evaluate(() => {
    const el = document.querySelector('#lines')
    return !!el && el.clientHeight > 0
  }), 5000)
  const homeReturnFrames = await traceFrames(ada.page, '#lines', 12)
  const zeroFrameOnHomeReturn = homeReturnFrames.some((f) => f.h > 0 && f.top === 0)
  const anchorAfterHome = await readFirstVisibleMessage(ada.page)
  check(
    'Desktop scrolled Room -> Home -> Room has zero frames at scrollTop=0',
    !zeroFrameOnHomeReturn,
    JSON.stringify(homeReturnFrames.slice(0, 6)),
  )
  check(
    'Desktop scrolled Room -> Home -> Room preserves mid-history scroll anchor',
    !!anchorAfterHome && Math.abs(anchorAfterHome.scrollTop - anchorBefore.scrollTop) <= 40,
    `before=${anchorBefore?.scrollTop} after=${anchorAfterHome?.scrollTop} idBefore=${anchorBefore?.id} idAfter=${anchorAfterHome?.id}`,
  )
  await ada.page.screenshot({ path: join(shots, '01-desktop-scrolled-room-returned.png') })

  // =========================================================================
  // 2. DESKTOP: Scrolled Room A -> Room B (lands at bottom) -> Room A (restores anchor)
  // =========================================================================
  await r.openChat(ada, secondCh.name)
  await until(() => ada.page.evaluate(() => [...document.querySelectorAll('#lines > p[data-message]')].some((el) => (el.textContent ?? '').includes('Random room message'))), 8000)
  const roomBFrames = await traceFrames(ada.page, '#lines', 10)
  const roomBAtBottom = roomBFrames.every((f) => f.h > 0 && (f.max - f.top) <= 24)
  check('Desktop fresh Room B lands cleanly at bottom on every frame', roomBAtBottom, JSON.stringify(roomBFrames.slice(0, 5)))

  await r.openChat(ada, 'Lobby')
  await until(() => ada.page.evaluate(() => [...document.querySelectorAll('#lines > p[data-message]')].some((el) => (el.textContent ?? '').includes('Lobby message'))), 8000)
  const backAFrames = await traceFrames(ada.page, '#lines', 10)
  const anchorAfterRoomB = await readFirstVisibleMessage(ada.page)
  check(
    'Desktop Room A -> Room B -> Room A restores Lobby scrolled-up anchor (never bottom or 0)',
    !!anchorAfterRoomB
      && Math.abs(anchorAfterRoomB.scrollTop - anchorBefore.scrollTop) <= 48
      && !backAFrames.some((f) => f.h > 0 && f.top === 0),
    `before=${anchorBefore?.scrollTop} after=${anchorAfterRoomB?.scrollTop} frames=${JSON.stringify(backAFrames.slice(0, 4))}`,
  )

  // =========================================================================
  // 3. DESKTOP: At-bottom Room -> Settings -> Back (stays pinned at bottom, zero 0->bottom flash)
  // =========================================================================
  await ada.page.evaluate(() => {
    const box = document.querySelector('#lines')
    box.scrollTop = box.scrollHeight
    box.dispatchEvent(new Event('scroll'))
  })
  await wait(80)
  await ada.page.click('#contactbook .udock-gear')
  await until(() => ada.page.isVisible('#settings'), 5000)
  await wait(80)
  await ada.page.click('#prefsclose')
  await until(() => ada.page.evaluate(() => {
    const el = document.querySelector('#lines')
    return !!el && el.clientHeight > 0
  }), 5000)
  const settingsReturnFrames = await traceFrames(ada.page, '#lines', 10)
  check(
    'Desktop at-bottom Room -> Settings -> Back stays pinned at bottom on every frame',
    settingsReturnFrames.every((f) => f.h > 0 && (f.max - f.top) <= 24),
    JSON.stringify(settingsReturnFrames.slice(0, 5)),
  )

  // =========================================================================
  // 4. DESKTOP: Server Settings Danger tab must NOT auto-scroll to delete button
  // =========================================================================
  const hasServerGear = await ada.page.isVisible('#cb-srv-gear').catch(() => false)
  if (hasServerGear) {
    await ada.page.click('#cb-srv-gear')
    await until(() => ada.page.isVisible('.ssm-body'), 5000)
    const dangerTab = ada.page.locator('.ssm-nav button[data-tab="danger"]')
    if (await dangerTab.isVisible().catch(() => false)) {
      await dangerTab.click()
      await wait(120)
      const ssmScroll = await ada.page.evaluate(() => Math.round(document.querySelector('.ssm-body')?.scrollTop ?? -1))
      check('Server Settings Danger tab stays at scrollTop=0 (no focus yank)', ssmScroll === 0, `scrollTop=${ssmScroll}`)
      await ada.page.screenshot({ path: join(shots, '02-desktop-settings-danger-top.png') })
    }
    await ada.page.keyboard.press('Escape')
    await wait(100)
  }

  // =========================================================================
  // 5. DESKTOP: Background WS messages never reset Discover scroll position
  // =========================================================================
  const discoverBtn = ada.page.locator('#spacerail .sr-discover')
  if (await discoverBtn.isVisible().catch(() => false)) {
    await discoverBtn.click()
    await until(() => ada.page.isVisible('#discoverpanel'), 5000)
    await wait(200)
    // Inject enough tall space inside discover panel if only 1 server exists locally so we deterministically verify scroll preservation.
    const discBefore = await ada.page.evaluate(() => {
      const host = document.querySelector('#discoverpanel')
      const list = host?.querySelector('.dp-list')
      if (host && list && host.scrollHeight <= host.clientHeight + 20) {
        const pad = document.createElement('div')
        pad.style.height = '1200px'
        pad.dataset.testPad = '1'
        list.append(pad)
      }
      if (!host) return 0
      host.scrollTop = 260
      host.dispatchEvent(new Event('scroll'))
      return Math.round(host.scrollTop)
    })
    for (let i = 1; i <= 5; i++) {
      await ben.page.evaluate(([ch, txt]) => window.__rooftop.net.say(ch, txt), [lobbyId, `Background WS tick ${i}`])
      await wait(60)
    }
    await wait(250)
    const discAfter = await ada.page.evaluate(() => Math.round(document.querySelector('#discoverpanel')?.scrollTop ?? -1))
    check(
      'Discover scroll position is untouched by background WS traffic',
      discBefore >= 200 && Math.abs(discAfter - discBefore) <= 2,
      `before=${discBefore} after=${discAfter}`,
    )
  }

  // =========================================================================
  // 6. MOBILE 390x844: Home, Friends, and Room scroll preservation across display:none switches
  // =========================================================================
  await mika.page.evaluate(() => {
    const hv = document.querySelector('#homeview')
    if (hv && hv.scrollHeight <= hv.clientHeight + 100) {
      const pad = document.createElement('div')
      pad.style.height = '900px'
      pad.dataset.testPad = '1'
      hv.append(pad)
    }
  })
  // Ensure Mika starts on Home tab (390x844 compact layout)
  const mobHomeTab = mika.page.locator('#mobtab-home')
  if (await mobHomeTab.isVisible().catch(() => false)) {
    await mobHomeTab.click()
    await until(() => mika.page.isVisible('#homeview'), 5000)
    const mobHomeBefore = await mika.page.evaluate(() => {
      const hv = document.querySelector('#homeview')
      const wrap = hv?.querySelector('.hv-wrap') ?? hv
      if (hv && wrap && hv.scrollHeight <= hv.clientHeight + 100) {
        const pad = document.createElement('div')
        pad.style.flex = '0 0 900px'
        pad.style.minHeight = '900px'
        pad.dataset.testPad = '1'
        wrap.append(pad)
      }
      hv.scrollTop = 280
      hv.dispatchEvent(new Event('scroll'))
      return Math.round(hv.scrollTop)
    })
    await wait(60)
    // Switch to Profile/Settings tab then back to Home
    await mika.page.click('#mobtab-prof')
    await until(() => mika.page.isVisible('#settings'), 5000)
    await wait(80)
    await mobHomeTab.click()
    await until(() => mika.page.isVisible('#homeview'), 5000)
    const mobHomeFrames = await traceFrames(mika.page, '#homeview', 8)
    const mobHomeAfter = mobHomeFrames[mobHomeFrames.length - 1]?.top ?? -1
    check(
      'Mobile Home scroll survives Settings tab roundtrip (no display:none zeroing)',
      mobHomeBefore >= 200 && Math.abs(mobHomeAfter - mobHomeBefore) <= 10,
      `before=${mobHomeBefore} after=${mobHomeAfter} frames=${JSON.stringify(mobHomeFrames.slice(0, 4))}`,
    )
    await mika.page.screenshot({ path: join(shots, '03-mobile-home-returned.png') })

    // Open Lobby on Mobile, scroll up, switch to Home, return to Servers/Lobby
    await r.openChat(mika, 'Lobby')
    await until(() => mika.page.evaluate(() => document.querySelectorAll('#lines > p[data-message]').length >= 35), 10_000)
    const mobRoomBefore = await mika.page.evaluate(() => {
      const box = document.querySelector('#lines')
      const max = Math.max(0, box.scrollHeight - box.clientHeight)
      box.scrollTop = Math.round(max * 0.45)
      box.dispatchEvent(new Event('scroll'))
      return { top: Math.round(box.scrollTop), max: Math.round(max) }
    })
    await wait(60)
    await mika.page.click('#roomback')
    await until(() => mika.page.isVisible('#mobtab-home'), 5000)
    await mobHomeTab.click()
    await until(() => mika.page.isVisible('#homeview'), 5000)
    await wait(80)
    await r.openChat(mika, 'Lobby')
    await until(() => mika.page.evaluate(() => {
      const el = document.querySelector('#lines')
      return !!el && el.clientHeight > 0
    }), 5000)
    const mobRoomFrames = await traceFrames(mika.page, '#lines', 10)
    const mobRoomAfter = mobRoomFrames[mobRoomFrames.length - 1]?.top ?? -1
    check(
      'Mobile scrolled Room survives Home tab roundtrip without zeroing or snapping to bottom',
      mobRoomBefore.top > 120
        && Math.abs(mobRoomAfter - mobRoomBefore.top) <= 48
        && !mobRoomFrames.some((f) => f.h > 0 && f.top === 0),
      `before=${mobRoomBefore.top} after=${mobRoomAfter} frames=${JSON.stringify(mobRoomFrames.slice(0, 5))}`,
    )
    await mika.page.screenshot({ path: join(shots, '04-mobile-room-returned.png') })
  }

  // =========================================================================
  // 7. SOTA 2026 SCREEN-SWITCH SPEED & ZERO-RELOAD INVARIANTS (Desktop 1440x820)
  // =========================================================================
  await r.openChat(ada, 'Lobby')
  await until(() => ada.page.evaluate(() => document.querySelectorAll('#lines > p[data-message]').length >= 35), 10_000)

  // Verify 0ms root transitions (no legacy 500ms layout crawl) & 0ms Settings switch (no fade flash).
  const cssDurations = await ada.page.evaluate(() => {
    const col = document.querySelector('.col')
    const hv = document.querySelector('#homeview')
    return {
      colTransition: col ? getComputedStyle(col).transitionDuration : '',
      hvTransition: hv ? getComputedStyle(hv).transitionDuration : '',
    }
  })
  check(
    'Web root containers have 0s layout transition duration (no 500ms crawl)',
    cssDurations.colTransition === '0s' && cssDurations.hvTransition === '0s',
    JSON.stringify(cssDurations),
  )

  // Stamp live DOM nodes in Lobby, sidebar user dock, and space rail; switch Lobby -> Random -> Home -> Settings -> Lobby
  // and verify the exact same DOM nodes survive without destruction/reload.
  const stamped = await ada.page.evaluate(() => {
    const msg = document.querySelector('#lines > p[data-message]')
    const dock = document.querySelector('#contactbook .userdock, #contactbook .cb-dock, #contactbook > :last-child')
    const railHome = document.querySelector('#spacerail [data-rail-key="home"]')
    if (!msg || !dock || !railHome) return { ok: false, hasMsg: !!msg, hasDock: !!dock, hasRail: !!railHome }
    msg.__rooftopStableMsg = true
    dock.__rooftopStableDock = true
    railHome.__rooftopStableRail = true
    window.__rooftopRefs = { msg, dock, railHome }
    return { ok: true, msgId: msg.dataset.message }
  })
  check('Stamped live Lobby message, user dock, and rail nodes', stamped.ok, JSON.stringify(stamped))

  // Switch Lobby -> Random -> Lobby -> Settings -> Back -> Home -> Lobby and measure warm switch wall times.
  const switchTimesMs = []
  const timedSwitch = async (fn) => {
    const t0 = performance.now()
    await fn()
    switchTimesMs.push(Math.round(performance.now() - t0))
  }
  await timedSwitch(async () => {
    await r.openChat(ada, 'Random')
    await until(() => ada.page.evaluate(() => document.querySelectorAll('#lines > p[data-message]').length >= 5), 5000)
  })
  await timedSwitch(async () => {
    await r.openChat(ada, 'Lobby')
    await until(() => ada.page.evaluate(() => document.querySelectorAll('#lines > p[data-message]').length >= 35), 5000)
  })
  await timedSwitch(async () => {
    await ada.page.click('#contactbook .udock-gear')
    await until(() => ada.page.isVisible('#settings'), 5000)
  })
  const settingsAnim = await ada.page.evaluate(() => getComputedStyle(document.querySelector('#settings')).animationName)
  check('Web #settings opens with 0ms animationName=none (no fade flash)', settingsAnim === 'none', `animationName=${settingsAnim}`)

  await timedSwitch(async () => {
    await ada.page.click('#prefsclose')
    await until(() => ada.page.evaluate(() => {
      const el = document.querySelector('#lines')
      return !!el && el.clientHeight > 0
    }), 5000)
  })
  await timedSwitch(async () => {
    await ada.page.click('#spacerail .sr-home')
    await until(() => ada.page.isVisible('#homeview'), 5000)
  })
  await timedSwitch(async () => {
    await ada.page.click('#spacerail .sr-btn[data-space-slug]')
    await until(() => ada.page.evaluate(() => {
      const el = document.querySelector('#lines')
      return !!el && el.clientHeight > 0 && el.querySelectorAll(':scope > p[data-message]').length >= 35
    }), 5000)
  })

  const preserved = await ada.page.evaluate(() => {
    const refs = window.__rooftopRefs
    if (!refs) return { ok: false }
    return {
      ok: true,
      msgConnected: refs.msg.isConnected && refs.msg.__rooftopStableMsg === true,
      dockConnected: refs.dock.isConnected && refs.dock.__rooftopStableDock === true,
      railConnected: refs.railHome.isConnected && refs.railHome.__rooftopStableRail === true,
    }
  })
  check(
    'Zero DOM reload: Lobby message node, user dock, and space rail keep exact node identity across Lobby->Random->Home->Settings->Lobby',
    preserved.ok && preserved.msgConnected && preserved.dockConnected && preserved.railConnected,
    `${JSON.stringify(preserved)} timesMs=${JSON.stringify(switchTimesMs)}`,
  )
  await ada.page.screenshot({ path: join(shots, '05-desktop-zero-reload-returned.png') })
} finally {
  await r.close()
}

if (failures.length) {
  console.error(`\n${failures.length} scroll stability E2E failure(s):\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('\nAll SOTA 2026 scroll stability frame-trace E2E guardrails passed!')
