// Cross-platform Web & Mobile layout + regression guardrail E2E suite (Playwright, headless Chromium).
// Enforces geometric invariants (zero overlap, zero horizontal overflow), Web <-> Native voice-dock parity,
// What's new modal across every screen & Escape precedence, private rooms visibility, real 2-client chat,
// and mobile viewport containment (390x844 & 360x740). Runs strictly against a local throwaway server.
import { startRooftop, until, wait } from './harness.mjs'
import { headerClustered, textContained } from './geometry.mjs'

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
  if (!ok) failures.push(`${name}: ${detail}`)
}

const intersects = (a, b) =>
  !!a && !!b && a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1

const noHorizontalOverflow = (page) => page.evaluate(() => ({
  sw: document.documentElement.scrollWidth,
  iw: window.innerWidth,
  ok: document.documentElement.scrollWidth <= window.innerWidth + 1,
}))

const inspectNotes = (page) => page.evaluate(() => {
  const notes = document.querySelector('#notes')
  const card = document.querySelector('#notes .notes-card')
  const status = document.querySelector('#status')
  const nr = notes?.getBoundingClientRect()
  const cr = card?.getBoundingClientRect()
  const sr = status?.getBoundingClientRect()
  const cs = notes ? getComputedStyle(notes) : null
  return {
    hidden: notes?.hidden,
    display: cs?.display,
    zIndex: Number(cs?.zIndex || 0),
    homeOpen: document.querySelector('#win')?.classList.contains('home-open'),
    notesRect: nr ? { l: Math.round(nr.left), r: Math.round(nr.right), t: Math.round(nr.top), b: Math.round(nr.bottom), w: Math.round(nr.width), h: Math.round(nr.height) } : null,
    cardRect: cr ? { l: Math.round(cr.left), r: Math.round(cr.right), t: Math.round(cr.top), b: Math.round(cr.bottom), w: Math.round(cr.width), h: Math.round(cr.height) } : null,
    statusRect: sr ? { t: Math.round(sr.top), b: Math.round(sr.bottom), h: Math.round(sr.height) } : null,
    hasRelease: (card?.textContent || '').includes('Rooftop '),
    vw: window.innerWidth,
    vh: window.innerHeight,
  }
})

const r = await startRooftop()
try {
  const ayk = await r.person('Ayk', { width: 1440, height: 820 })
  const heri = await r.person('Heri', { width: 1440, height: 820 })
  const stranger = await r.person('Stranger', { width: 1440, height: 820 })
  await r.befriend(ayk, heri)
  await wait(250)

  // 1. Desktop Home: Native Desktop parity topbar (no Staff/Guide/+Room/Profile pills), crisp circular #homedock avatar, zero overflow.
  const homeOv = await noHorizontalOverflow(ayk.page)
  check('Desktop 1440 Home: zero horizontal overflow', homeOv.ok, JSON.stringify(homeOv))
  check('Desktop 1440 Home: presence rail & statusbar landmarks carry data-feature attributes, desktop chrome matches Native Desktop, #homedock avatar is circular', await ayk.page.evaluate(() => {
    const ids = ['statusbar.feedback', 'statusbar.whats_new', 'statusbar.version', 'home.presence_rail', 'home.hero']
    const bareTop = !document.querySelector('#topnav, #topguide, #topprofile, #topadmin')
      && !document.querySelector('#topnewroom')?.checkVisibility({ checkVisibilityCSS: true })
    const hdAva = document.querySelector('#homedock .udock-ava')
    const hdFace = document.querySelector('#homedock .udock-ava .face')
    const avaBox = hdAva?.getBoundingClientRect()
    const faceCs = hdFace ? getComputedStyle(hdFace) : null
    const hdAvaOk = !!avaBox && avaBox.width >= 28 && avaBox.width <= 36 && Math.abs(avaBox.width - avaBox.height) <= 1 && !!faceCs && (parseFloat(faceCs.borderRadius) >= Math.floor(avaBox.width / 2) - 1 || faceCs.borderRadius.includes('%'))
    return ids.every((id) => !!document.querySelector(`[data-feature="${id}"]`))
      && bareTop
      && hdAvaOk
  }))

  await ayk.page.click('#sbnews')
  await wait(160)
  const homeNotes = await inspectNotes(ayk.page)
  check(
    'Desktop Home: What’s new (#notes) opens visible, centered, above #status with zero overlap',
    homeNotes.homeOpen === true &&
      homeNotes.hidden === false &&
      homeNotes.display === 'flex' &&
      homeNotes.hasRelease &&
      !!homeNotes.cardRect &&
      homeNotes.cardRect.w >= 480 &&
      homeNotes.cardRect.h >= 320 &&
      homeNotes.notesRect.b <= homeNotes.statusRect.t + 1,
    JSON.stringify(homeNotes),
  )
  await ayk.page.keyboard.press('Escape')
  await wait(120)
  check('Desktop Home: Escape closes What’s new', (await inspectNotes(ayk.page)).hidden === true)

  // 2. Desktop Messages + Settings Escape precedence (Messages sits in the left rail since 801c1895)
  await ayk.page.click('#spacerail .sr-dm')
  await wait(200)
  await ayk.page.click('#sbnews')
  await wait(150)
  const msgNotes = await inspectNotes(ayk.page)
  check('Desktop Messages: What’s new opens cleanly', msgNotes.hidden === false && msgNotes.cardRect.w >= 480)
  await ayk.page.click('#notesclose')
  await wait(120)

  // Settings from the gear of the user dock at the bottom of the column (785018e0).
  await ayk.page.click('#contactbook .udock-gear')
  await until(() => ayk.page.isVisible('#settings'))
  await wait(150)
  await ayk.page.locator('#settings .secnav-util').filter({ hasText: /Quoi de neuf|What's new/i }).first().click()
  await wait(150)
  await ayk.page.keyboard.press('Escape')
  await wait(120)
  const escOrder = await ayk.page.evaluate(() => ({
    notesHidden: document.querySelector('#notes')?.hidden,
    settingsHidden: document.querySelector('#settings')?.hidden,
  }))
  check('Desktop Settings: Escape closes What’s new first while keeping Settings open', escOrder.notesHidden === true && escOrder.settingsHidden === false, JSON.stringify(escOrder))

  // Settings opened from Messages close on Messages; then Home opens its custom room form cleanly.
  await ayk.page.click('#prefsclose')
  check('Desktop Settings: « Retour » goes back to Messages, where they were opened', !!(await until(() => ayk.page.isVisible('#contactbook'), 3000)))
  await ayk.page.click('#spacerail .sr-home')
  await until(() => ayk.page.isVisible('#homeview .hv-hero-launch .hv-custom-room'))
  await ayk.page.click('#homeview .hv-hero-launch .hv-custom-room')
  await wait(250)
  check('Desktop Home -> Custom room keeps Home and quick-launch form open', await ayk.page.isVisible('#homeview') && await ayk.page.isVisible('#homeview .hv-launch'))

  // 3. Private Room creation + outsider invisibility + Voice Dock parity order + Invite Banner non-overlap
  await ayk.page.fill('#homeview .hv-launch input', 'Guardrail Secret')
  await ayk.page.click('#homeview .hv-launch-vis button:nth-child(2)') // Privé
  await ayk.page.click('#homeview .hv-launch button[type="submit"]')
  await until(() => ayk.page.evaluate(() => !!window.__rooftop.voice.channel))
  await wait(300)

  const privState = await ayk.page.evaluate(() => {
    const ch = window.__rooftop.net.channels.find((c) => c.name === 'Guardrail Secret')
    return { closed: !!ch?.closed, hasCode: !!ch?.inviteCode }
  })
  const outsiderSees = await stranger.page.evaluate(() => window.__rooftop.net.channels.some((c) => c.name === 'Guardrail Secret'))
  check('Private Hub room is created closed with invite code and hidden from outsiders', privState.closed && privState.hasCode && !outsiderSees, JSON.stringify({ privState, outsiderSees }))

  // The voice dock is the user dock at the bottom of the column on both apps (785018e0, clients/desktop/src/ui/sidebar/dock.rs render_user_dock):
  // leave at the top of the voice card, then share -> soundbox -> tools on one row, then mic -> head in the bar under it.
  const dock = await ayk.page.evaluate(() => {
    const r = (sel) => {
      const el = [...document.querySelectorAll(sel)].find((one) => one.checkVisibility({ checkVisibilityCSS: true }))
      if (!el) return null
      const b = el.getBoundingClientRect()
      return b.width > 0 ? { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom) } : null
    }
    return {
      mic: r('[data-feature="dock.mic"]'),
      head: r('[data-feature="dock.headphone"]'),
      share: r('[data-feature="dock.screen_share"]'),
      sound: r('[data-feature="dock.soundbox"]'),
      wizz: r('[data-feature="dock.wizz"]'),
      tools: r('[data-feature="dock.tools"]'),
      leave: r('[data-feature="dock.leave"]'),
    }
  })
  const dockOk = !!dock.mic && !!dock.head && !!dock.share && !!dock.sound && !!dock.wizz && !!dock.tools && !!dock.leave &&
    dock.leave.b <= dock.share.t + 1 &&
    dock.share.r <= dock.sound.l + 1 &&
    dock.sound.r <= dock.wizz.l + 1 &&
    dock.wizz.r <= dock.tools.l + 1 &&
    Math.abs(dock.share.t - dock.tools.t) <= 2 &&
    dock.tools.b <= dock.mic.t + 1 &&
    dock.mic.r <= dock.head.l + 1
  check('Desktop Room: Web voice dock matches Native parity order (leave, then share -> soundbox -> wizz -> tools, then mic -> head)', dockOk, JSON.stringify(dock))

  // Force #invitebanner visible and measure synchronously in the same layout frame (immune to background paint())
  const roomBoxes = await ayk.page.evaluate(() => {
    const ib = document.querySelector('#invitebanner')
    const prevHidden = ib?.hidden ?? true
    const prevHtml = ib?.innerHTML ?? ''
    if (ib) {
      ib.hidden = false
      ib.innerHTML = '<span class="ib-txt">Invitation active</span><div class="ib-acts"><button type="button" class="b b-main b-sm">Ajouter</button></div>'
      void ib.offsetHeight
    }
    const box = (sel) => {
      const b = document.querySelector(sel)?.getBoundingClientRect()
      return b ? { left: b.left, right: b.right, top: b.top, bottom: b.bottom } : null
    }
    const res = { head: box('.talkhead'), inv: box('#invitebanner'), stage: box('.roomstage') }
    if (ib) {
      ib.hidden = prevHidden
      ib.innerHTML = prevHtml
    }
    return res
  })
  check(
    'Desktop Room: #invitebanner sits cleanly below .talkhead with zero bounding-box intersection',
    !!roomBoxes.head && !!roomBoxes.inv && !intersects(roomBoxes.head, roomBoxes.inv) && roomBoxes.inv.top >= roomBoxes.head.bottom - 1,
    JSON.stringify(roomBoxes),
  )

  // 4. Browse Home while in voice: the 36px emerald L-frame voice strip sits cleanly above #homeview right of
  // the 60px server rail, .hv-rail must NOT be crushed, and nothing intersects the bottom-left dock voice card.
  await ayk.page.click('#spacerail .sr-home')
  await until(async () => await ayk.page.isVisible('#homedock .udock-voice') && await ayk.page.isVisible('#voicebanner') && await ayk.page.isVisible('#homeview'))
  await wait(250)
  const homeVoiceBoxes = await ayk.page.evaluate(() => {
    const box = (sel) => {
      const b = document.querySelector(sel)?.getBoundingClientRect()
      return b ? { left: b.left, right: b.right, top: b.top, bottom: b.bottom, h: Math.round(b.height) } : null
    }
    return {
      vb: box('#homedock .udock-voice'),
      banner: box('#voicebanner'),
      rail: box('#homeview .hv-rail'),
      home: box('#homeview'),
      status: box('#status'),
      dupMic: document.querySelector('#vb-mic')?.checkVisibility() ?? false,
    }
  })
  check(
    'Desktop Home in voice: emerald L-frame banner sits right of rail without duplicate mic, Presence Rail uncrushed (>= 72px) and clear of dock',
    !!homeVoiceBoxes.vb && !!homeVoiceBoxes.banner && !!homeVoiceBoxes.rail
      && Math.round(homeVoiceBoxes.banner.left) === 60 && homeVoiceBoxes.banner.h === 37
      && homeVoiceBoxes.home.top >= homeVoiceBoxes.banner.bottom - 1 && !homeVoiceBoxes.dupMic
      && homeVoiceBoxes.rail.h >= 72 && !intersects(homeVoiceBoxes.vb, homeVoiceBoxes.rail),
    JSON.stringify(homeVoiceBoxes),
  )

  // 5. Real 2-client Web <-> Web chat in standalone #Lobby text channel (verifies live WS roundtrip)
  await ayk.page.evaluate(() => window.__rooftop.voice.leave())
  await wait(200)
  for (const one of [ayk, heri]) {
    await r.openChat(one, 'Lobby')
    await until(async () => ((await one.page.textContent('#talklabel')) ?? '').includes('Lobby'), 5000)
  }
  await ayk.page.fill('#sayinput', 'Guardrail E2E ping 1267')
  await ayk.page.press('#sayinput', 'Enter')
  const heriSaw = await until(() => heri.page.evaluate(() => (document.querySelector('#lines')?.textContent || '').includes('Guardrail E2E ping 1267')), 8000)
  check('2-client Web <-> Web live room chat roundtrip delivers message', !!heriSaw)

  // 5b. Text-channel header clustering (no space-between spread), long unbroken line wrapping, and Games card text containment
  const headCheck = await headerClustered(ayk.page)
  check('Desktop 1440 text-channel .talkhead keeps title left and clusters action buttons right', headCheck.ok, JSON.stringify(headCheck))

  const longMsg = `why did you see how discord did name themeing and decide to do it to EVERY MESSAGE YOU SEND? ${'superlongtokenwithoutspaces'.repeat(4)}`
  await ayk.page.fill('#sayinput', longMsg)
  await ayk.page.press('#sayinput', 'Enter')
  await until(() => ayk.page.evaluate(() => (document.querySelector('#lines')?.textContent || '').includes('superlongtokenwithoutspaces')), 5000)
  await wait(120)
  const chatContain = await textContained(ayk.page, '#lines')
  check('Desktop text-channel chat wraps long messages with zero horizontal overflow or clipping', chatContain.ok, JSON.stringify(chatContain))

  // 5c. Official Rooftop hub: Hub admin cannot leave, while a regular member (Stranger) leaves cleanly, stays gone across reload, and rejoins in 1 click.
  await ayk.page.click('#spacerail .sr-btn[data-space-slug="hub"]', { button: 'right' })
  await until(() => ayk.page.isVisible('#menu'), 3000)
  const adminHasLeave = await ayk.page.locator('#menu button').filter({ hasText: /Quitter le serveur|Leave server/i }).count()
  check('Hub admin does not see Leave server on official Hub', adminHasLeave === 0)
  await ayk.page.keyboard.press('Escape')

  await stranger.page.click('#spacerail .sr-btn[data-space-slug="hub"]', { button: 'right' })
  const leaveHubItem = stranger.page.locator('#menu button').filter({ hasText: /Quitter le serveur|Leave server/i }).first()
  await until(() => leaveHubItem.isVisible().catch(() => false), 4000)
  // Danger menu items arm on click 1 ("Sûr ?") and execute on click 2.
  await leaveHubItem.click()
  const armedLeave = stranger.page.locator('#menu button.sure').first()
  await until(() => armedLeave.isVisible().catch(() => false), 2000)
  await armedLeave.click()
  const hubGone = await until(
    () => stranger.page.evaluate(() => !document.querySelector('#spacerail .sr-btn[data-space-slug="hub"]')),
    5000,
  )
  const noKickDoor = await stranger.page.evaluate(() => !document.querySelector('#door:not([hidden])'))
  check('Non-admin member leaves official Hub cleanly with no kick door', !!hubGone && noKickDoor)

  // Reloading after leaving Hub must keep Hub out of the rail and never auto-rejoin it.
  await stranger.page.goto(`${r.accounts.url}/app/?e2e=1`, { waitUntil: 'domcontentloaded' })
  await until(() => stranger.page.evaluate(() => Boolean(window.__rooftop?.home?.connected)), 8000)
  await wait(350)
  const hubStayedGone = await stranger.page.evaluate(() => (
    !document.querySelector('#spacerail .sr-btn[data-space-slug="hub"]')
    && window.__rooftop.home.hubLeft === true
  ))
  check('Reloading after leaving Hub keeps Hub hidden and hubLeft=true', hubStayedGone)

  // Discover offers a one-click return to the official server.
  await stranger.page.click('#spacerail .sr-discover')
  const rejoinHubBtn = stranger.page.locator('.dp-row[data-slug="hub"]').getByRole('button', { name: /^(Rejoindre|Join) : / })
  await until(() => rejoinHubBtn.isVisible().catch(() => false), 4000)
  await rejoinHubBtn.click()
  const hubBack = await until(
    () => stranger.page.evaluate(() => (
      Boolean(document.querySelector('#spacerail .sr-btn[data-space-slug="hub"]'))
      && window.__rooftop.net.status === 'online'
      && window.__rooftop.home.hubLeft === false
    )),
    8000,
  )
  check('1-click Rejoin official Rooftop server restores Hub in rail and reconnects', !!hubBack)

  // 6. Mobile iPhone viewport (390x844): What's new floats above #mobiletabs, zero overflow
  const mob = await r.person('MobileGuard', { width: 390, height: 844 })
  await wait(250)
  const mobHomeOv = await noHorizontalOverflow(mob.page)
  check('Mobile 390x844 Home: zero horizontal overflow', mobHomeOv.ok, JSON.stringify(mobHomeOv))

  await mob.page.click('#mobtab-prof')
  await until(() => mob.page.isVisible('#settings'))
  await wait(150)
  const mobWn = mob.page.locator('#settings .secnav-util').filter({ hasText: /Quoi de neuf|What's new/i }).first()
  await mobWn.scrollIntoViewIfNeeded()
  await mobWn.click()
  await wait(180)
  const mobNotes = await inspectNotes(mob.page)
  check(
    'Mobile 390x844: What’s new floats full-viewport above #mobiletabs (z >= 65) with zero clipping',
    mobNotes.hidden === false &&
      mobNotes.zIndex >= 65 &&
      mobNotes.notesRect.t === 0 &&
      mobNotes.notesRect.b >= 843 &&
      mobNotes.cardRect.l >= 0 &&
      mobNotes.cardRect.r <= 390 &&
      mobNotes.cardRect.t >= 0 &&
      mobNotes.cardRect.b <= 844,
    JSON.stringify(mobNotes),
  )
  await mob.page.click('#notesclose')
  await wait(120)
  check('Mobile 390x844: #notesclose dismisses modal', (await inspectNotes(mob.page)).hidden === true)

  // 6b. Mobile Settings strict zero-horizontal-scroll guardrail across 320px, 360px (Android), and 390px (iPhone)
  // Stress-tests with expressive style preset, expanded avatars, open <details>, and all 5 tabs (RP alts were removed in 74ebf1cd).
  await mob.page.click('#settings [data-profile-group=style] > summary')
  const msnPreset = mob.page.locator('#settings .prof-preset-chip').nth(2)
  if (await msnPreset.count()) { await msnPreset.click(); await wait(200) }
  await mob.page.click('#settings .prof-ava-btn')
  const moreAv = mob.page.locator('#settings .prof-avatars-more')
  if (await moreAv.count()) { await moreAv.click(); await wait(150) }
  await mob.page.evaluate(() => { for (const d of document.querySelectorAll('#settings details')) d.open = true })
  await wait(150)

  for (const vp of [{ width: 320, height: 740 }, { width: 360, height: 800 }, { width: 390, height: 844 }]) {
    await mob.page.setViewportSize(vp)
    await wait(180)
    const setAudit = await mob.page.evaluate(() => {
      const vw = window.innerWidth
      const scrolled = []
      const overflowing = []
      const lockTargets = [
        document.documentElement,
        document.body,
        document.querySelector('#win'),
        document.querySelector('.ui'),
        document.querySelector('.col'),
        document.querySelector('#settings'),
        document.querySelector('#settings .secs'),
        ...document.querySelectorAll('#settings .sbox'),
      ]
      for (const el of lockTargets) {
        if (!el) continue
        const cs = getComputedStyle(el)
        if (cs.display === 'none' || cs.visibility === 'hidden') continue
        const prev = el.scrollLeft
        el.scrollLeft = 40
        if (el.scrollLeft > 0) {
          scrolled.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${String(el.className || '').trim().split(/\s+/).slice(0, 2).join('.')}:${el.scrollLeft}`)
          el.scrollLeft = prev
        }
      }
      for (const el of document.querySelectorAll('#settings, #settings *')) {
        const cs = getComputedStyle(el)
        if (cs.display === 'none' || cs.visibility === 'hidden') continue
        const r = el.getBoundingClientRect()
        if (r.width === 0 && r.height === 0) continue
        const overVp = r.left < -1.5 || r.right > vw + 1.5
        const isEllipsized = cs.textOverflow === 'ellipsis' && cs.overflowX === 'hidden'
        const overSelf = !isEllipsized && el.scrollWidth > el.clientWidth + 2 && !el.classList.contains('prof-preset') && !el.classList.contains('dev-ico')
        if (overVp || overSelf) {
          const sec = el.closest('.sec')?.id || 'root'
          overflowing.push(`${sec}:${el.tagName.toLowerCase()}.${String(el.className || '').trim().split(/\s+/).slice(0, 2).join('.')}(${el.scrollWidth}>${el.clientWidth},r=${Math.round(r.right)})`)
        }
      }
      return {
        vw,
        docSw: document.documentElement.scrollWidth,
        scrolled,
        overflowing: overflowing.slice(0, 10),
        ok: document.documentElement.scrollWidth <= vw + 1 && scrolled.length === 0 && overflowing.length === 0,
      }
    })
    check(
      `Mobile ${vp.width}x${vp.height} Settings (expanded cards, all 5 tabs): zero horizontal scroll or overflow`,
      setAudit.ok,
      JSON.stringify(setAudit),
    )
  }

  // 6c. Mobile iOS WKWebView keyboard shrink + scroll guardrail (real touch/coarse-pointer context reproducing
  // iPhone 16 Pro Max 440x956 -> 440x541 and iPhone SE 375x667 -> 375x360 where height < width previously triggered landscape hide)
  const iosMob = await r.person('iOSGuard', { width: 440, height: 956 }, { hasTouch: true, isMobile: true })
  await wait(200)
  await r.openChat(iosMob, 'Lobby')
  await until(async () => ((await iosMob.page.textContent('#talklabel')) ?? '').includes('Lobby'), 5000)
  for (let i = 1; i <= 18; i += 1) {
    await ayk.page.evaluate((idx) => {
      const ch = window.__rooftop.net.channels.find((c) => c.name === 'Lobby')
      if (ch) window.__rooftop.net.say(ch.id, `iOS scroll history line #${idx} — verifying smooth scrolling above keyboard`)
    }, i)
  }
  await until(() => iosMob.page.evaluate(() => (document.querySelector('#lines')?.textContent || '').includes('history line #18')), 6000)
  await wait(120)

  // Focus composer & simulate iOS WKWebView shrinking window.innerHeight from 956 -> 541 (415px keyboard)
  await iosMob.page.click('#sayinput')
  await iosMob.page.setViewportSize({ width: 440, height: 541 })
  await wait(220)
  const iosProMaxKb = await iosMob.page.evaluate(() => {
    const winEl = document.querySelector('#win')
    const col = document.querySelector('.col')?.getBoundingClientRect()
    const lines = document.querySelector('#lines')
    const linesRect = lines?.getBoundingClientRect()
    const say = document.querySelector('#sayinput')?.getBoundingClientRect()
    const kbInset = getComputedStyle(document.documentElement).getPropertyValue('--kb-inset').trim()
    return {
      kbOpen: winEl?.classList.contains('kb-open'),
      kbInset,
      scrollY: window.scrollY,
      colH: col ? Math.round(col.height) : 0,
      linesH: linesRect ? Math.round(linesRect.height) : 0,
      linesScrollable: !!lines && lines.scrollHeight > lines.clientHeight + 20,
      sayTop: say ? Math.round(say.top) : -1,
      sayBot: say ? Math.round(say.bottom) : -1,
      sayVisible: !!say && say.height >= 32 && say.top >= 0 && say.bottom <= 542,
    }
  })
  check(
    'Mobile iPhone 16 Pro Max 440x541 (keyboard open): zero double-lift, composer visible inside viewport, chat scrollable',
    iosProMaxKb.kbOpen === true
      && (iosProMaxKb.kbInset === '0px' || iosProMaxKb.kbInset === '')
      && iosProMaxKb.scrollY === 0
      && iosProMaxKb.colH >= 440
      && iosProMaxKb.linesH >= 240
      && iosProMaxKb.linesScrollable === true
      && iosProMaxKb.sayVisible === true,
    JSON.stringify(iosProMaxKb),
  )

  // Verify user can scroll UP into history while keyboard is open and stays there (never yanked back to bottom)
  const iosScrollUp = await iosMob.page.evaluate(async () => {
    const lines = document.querySelector('#lines')
    if (!lines) return { ok: false }
    lines.dispatchEvent(new Event('wheel'))
    lines.scrollTop = 80
    lines.dispatchEvent(new Event('scroll'))
    await new Promise((res) => setTimeout(res, 180))
    return {
      scrollTop: Math.round(lines.scrollTop),
      maxScroll: Math.round(lines.scrollHeight - lines.clientHeight),
      ok: lines.scrollTop >= 60 && lines.scrollTop <= 110,
    }
  })
  check('Mobile iPhone 16 Pro Max 440x541 (keyboard open): scrolling up in #lines stays where reader scrolled', iosScrollUp.ok, JSON.stringify(iosScrollUp))

  // Simulate iPhone SE / compact portrait keyboard where innerHeight (360) < innerWidth (375) with pointer: coarse: must NOT hide chat as landscape!
  await iosMob.page.setViewportSize({ width: 375, height: 667 })
  await wait(120)
  await iosMob.page.click('#sayinput')
  await iosMob.page.setViewportSize({ width: 375, height: 360 })
  await wait(200)
  const iosSeKb = await iosMob.page.evaluate(() => {
    const lines = document.querySelector('#lines')?.getBoundingClientRect()
    const say = document.querySelector('#sayinput')?.getBoundingClientRect()
    return {
      linesH: lines ? Math.round(lines.height) : 0,
      sayH: say ? Math.round(say.height) : 0,
      sayBot: say ? Math.round(say.bottom) : -1,
      ok: !!lines && lines.height >= 120 && !!say && say.height >= 32 && say.top >= 0 && say.bottom <= 361,
    }
  })
  check('Mobile iPhone SE 375x360 (portrait keyboard, height < width): chat & composer stay visible (no false landscape hide)', iosSeKb.ok, JSON.stringify(iosSeKb))

  // Dismiss keyboard back to 440x956: outer scroll stays 0 and bottom tabs restore cleanly
  await iosMob.page.evaluate(() => { document.activeElement?.blur?.() })
  await iosMob.page.setViewportSize({ width: 440, height: 956 })
  await wait(180)
  const iosKbClosed = await iosMob.page.evaluate(() => {
    const tabs = document.querySelector('#mobiletabs')?.getBoundingClientRect()
    return {
      scrollY: window.scrollY,
      tabsVisible: !!tabs && tabs.height >= 50 && tabs.bottom <= 957,
      kbOpen: document.querySelector('#win')?.classList.contains('kb-open'),
    }
  })
  check('Mobile iPhone 16 Pro Max 440x956 (keyboard closed): scrollY=0 and #mobiletabs restored', iosKbClosed.scrollY === 0 && iosKbClosed.tabsVisible && !iosKbClosed.kbOpen, JSON.stringify(iosKbClosed))

  // 6d. Mobile Android/iOS message long-press -> Reply bottom sheet (regression for Android text-selection toolbar hijacking Reply)
  const msgSelectDisabled = await iosMob.page.evaluate(() => {
    const msg = document.querySelector('#lines > p[data-message] .msgtext')
    if (!msg) return { ok: false }
    const cs = getComputedStyle(msg)
    return { userSelect: cs.userSelect, ok: cs.userSelect === 'none' }
  })
  check('Mobile touch phone disables native text-selection on chat message rows (Copy lives in action sheet)', msgSelectDisabled.ok, JSON.stringify(msgSelectDisabled))

  const targetLine = iosMob.page.locator('#lines > p[data-message]').last()
  await targetLine.dispatchEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 180, clientY: 320 })
  await until(() => iosMob.page.isVisible('#menu.sheet .menu-item'), 4000)
  const replyMenuBtn = iosMob.page.locator('#menu.sheet .menu-item').filter({ hasText: /Répondre|Reply|Responder/i }).first()
  await replyMenuBtn.click()
  await until(() => iosMob.page.isVisible('#replybar'), 4000)
  await iosMob.page.fill('#sayinput', 'Mobile reply verified E2E')
  await iosMob.page.click('#sendbutton')
  const replyRendered = await until(() => iosMob.page.evaluate(() => {
    const last = [...document.querySelectorAll('#lines > p[data-message]')].pop()
    return Boolean(last && (last.textContent || '').includes('Mobile reply verified E2E') && last.querySelector('.replyref'))
  }), 6000)
  check('Mobile bottom-sheet Reply opens #replybar, focuses composer, and sends real linked reply (.replyref)', !!replyRendered)

  // Opening the inventory from a room must also work with transparent theme surfaces.
  await iosMob.page.locator('#sayinput').blur()
  await iosMob.page.click('#mobtab-prof')
  await iosMob.page.click('.prof-loot-card button')
  await iosMob.page.waitForSelector('#lootpanel')
  const inventory = await iosMob.page.evaluate(() => {
    const root = document.documentElement
    const saved = root.dataset.ambiance
    root.dataset.ambiance = 'custom'
    const panel = document.querySelector('#lootpanel')
    const lines = document.querySelector('#lines')
    const before = lines.scrollTop
    panel.scrollTop = 160
    const isolated = ['#lines', '.talkhead', '#sayinput'].every(selector =>
      getComputedStyle(document.querySelector(selector)).visibility === 'hidden')
    const aboveTabs = panel.getBoundingClientRect().bottom <= document.querySelector('#mobiletabs').getBoundingClientRect().top + 1
    const scrolled = panel.scrollTop > 0 && lines.scrollTop === before
    if (saved === undefined) delete root.dataset.ambiance
    else root.dataset.ambiance = saved
    return { isolated, aboveTabs, scrolled }
  })
  check('Mobile inventory scrolls independently above the tabs without showing the room',
    inventory.isolated && inventory.aboveTabs && inventory.scrolled, JSON.stringify(inventory))
  await iosMob.page.click('#mobtab-servers')
  check('Leaving the inventory restores server navigation', !await iosMob.page.isVisible('#lootpanel') &&
    await iosMob.page.isVisible('#spacerail'))

  // The directory stays usable after opening a DM and while requests change.
  const page = ayk.page
  await page.click('#spacerail .sr-dm')
  const directory = page.locator('#dmnone')
  const choose = (id) => directory.locator('button[data-filter="' + id + '"]').click({ timeout: 5000 })
  check('Friends directory opens on online friends', await directory.locator('button[data-filter=online][aria-pressed=true]').isVisible()
    && await directory.locator('[data-friend="' + heri.id + '"]').isVisible())
  await choose('all')
  await directory.locator('[data-friend="' + heri.id + '"] .go').click()
  await page.click('#contactbook .dn-back', { timeout: 5000 })
  await choose('pending')
  await stranger.page.evaluate(name => window.__rooftop.home.add(name), ayk.name)
  const request = directory.locator('[data-ask="' + stranger.id + '"]')
  check('Incoming request appears on the pending tab', await until(() => request.isVisible(), 5000))
  await page.evaluate(id => window.__rooftop.home.block(id, true), stranger.id)
  await choose('blocked')
  check('Blocked tab shows the blocked contact only', await until(() => directory.locator('[data-blocked="' + stranger.id + '"]').isVisible(), 5000)
    && await directory.locator('.knownrow').count() === 1)

  // Real touch events include a click after release. It must not change manual mute.
  await r.talk(iosMob)
  const phone = iosMob.page
  await phone.evaluate(() => window.__rooftop.voice.setSettings({ mode: 'voice', pushToMute: true }))
  const touch = await phone.context().newCDPSession(phone)
  const micRect = await phone.locator('#mic').boundingBox()
  const point = { x: micRect.x + micRect.width / 2, y: micRect.y + micRect.height / 2 }
  for (const muted of [false, true]) {
    await phone.evaluate(value => window.__rooftop.voice.mute(value), muted)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    const held = await phone.evaluate(() => window.__rooftop.voice.pushMuted && !window.__rooftop.voice.transmitting)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    check('Touch push-to-mute respects manual mute ' + muted, held &&
      await phone.evaluate(value => !window.__rooftop.voice.pushMuted && window.__rooftop.voice.muted === value, muted))
  }
  await touch.detach()

  // 7. Zero unexpected runtime page/console errors across all clients
  const allErrors = r.people.flatMap((p) => p.errors.map((e) => `${p.name}: ${e}`))
  check('Zero unexpected page/console errors across all browser clients', allErrors.length === 0, allErrors.join(' | '))

  if (failures.length) {
    console.error('\nGUARDRAIL FAILURES:\n - ' + failures.join('\n - '))
    process.exitCode = 1
  } else {
    console.log('\nALL CROSS-PLATFORM GUARDRAIL E2E CHECKS PASSED!')
  }
} finally {
  await r.close()
}
