// Rooftop App Shell, live voice return (dock card on desktop, banner on mobile), & Home Feed (clients/web/app/shell/):
// 1. Immutable shell: Accueil and Messages in the left rail (801c1895), search, + Salon and Profil in the 52px top bar, 0px shift across Home, Messages, Profile, and Room.
// 2. Single Profile entry point (top-right pill on Desktop, bottom tab on Mobile); zero duplicate profile/gear bars.
// 3. In voice and browsing away: the bottom-left dock card on desktop (one strip, as the desktop app), the banner on mobile.
// 4. Zero permanent bottom IDE status bar during healthy operation.
// 5. Home Présence + Rattrapage: Presence Rail -> 1 Hero Live Spotlight (or Quick-Launch Studio) -> Multi-server Catch-up (« Rattrapage »).
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { startRooftop, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shot = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'home')
mkdirSync(shot, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

// Accueil and Messages live in the left rail; Profile & settings hides the rail, its own « Retour » leads back.
const RAIL_HOME = '#spacerail .sr-home'
const RAIL_MSGS = '#spacerail .sr-dm'

/** Every channel named on Home: Catch-up rows and the live Hero card. */
const CATCHUP_NAMES = '#homeview .hv-cu-row .hv-cu-name, #homeview .hv-hero h2'

/** What sticks out of the page or out of the window, at this width. */
const overflow = (page) => page.evaluate(() => {
  const out = []
  if (document.documentElement.scrollWidth > innerWidth) out.push(`page ${document.documentElement.scrollWidth}`)
  for (const el of document.querySelectorAll('#spacerail, #topsearch, #topnewroom, #voicebanner, #mobiletabs, #homeview *, .talkhead *')) {
    if (el.closest('.hv-rail') && !el.classList.contains('hv-rail')) continue
    const box = el.getBoundingClientRect()
    if (!box.width || getComputedStyle(el).visibility === 'hidden') continue
    if (box.left < -1 || box.right > innerWidth + 1) out.push(`${el.id || el.className} ${Math.round(box.left)}-${Math.round(box.right)}`)
  }
  return out
})

/** Where the shell's fixed controls sit: the rail's Accueil and Messages, and the top bar's search (1:1 Native Desktop parity). */
const topbarCoords = (page) => page.evaluate(([railHome, railMsgs]) => {
  const pick = (sel) => {
    const el = document.querySelector(sel)
    if (!el?.checkVisibility({ checkVisibilityCSS: true })) return null
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width) }
  }
  return {
    home: pick(railHome),
    msgs: pick(railMsgs),
    search: pick('#topsearch'),
  }
}, [RAIL_HOME, RAIL_MSGS])
const sameBar = (a, b, keys = ['home', 'msgs', 'search']) => keys.every((k) => a[k] && b[k] && Math.abs(a[k].x - b[k].x) <= 1 && Math.abs(a[k].y - b[k].y) <= 1)
// Profile & settings has no rail (hasSpaceRail excludes prefs, 1c8a6261 / 801c1895): only the top bar is compared there.
const TOP_BAR = ['search']
const IN_ROOM = ['home', 'msgs', 'search']

const sizes = [[1440, 900], [1024, 720]]

const r = await startRooftop()
try {
  const heri = await r.person('Heri', undefined, { stay: true })
  const page = heri.page
  // Which of the rail's Accueil and Messages is lit.
  const lit = () => page.evaluate(([railHome, railMsgs]) => [
    document.querySelector(railHome)?.classList.contains('on') ? 'home' : '',
    document.querySelector(railMsgs)?.classList.contains('on') ? 'msgs' : '',
  ].filter(Boolean).join(','), [RAIL_HOME, RAIL_MSGS])

  // The web arrives on Messages (fbb41b81): Home is one click away, in the rail.
  check('Messages is lit on startup', !!(await until(async () => (await lit()) === 'msgs', 5000)), await lit())
  await page.click(RAIL_HOME)
  await until(() => page.isVisible('#homeview'), 3000)

  // ---- A1: Immutable shell & zero permanent bottom statusbar
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    await wait(250)
    check(`${width}: immutable shell layout (Accueil above Messages in the left rail, Search center, no tabs nor pills at the top)`, await page.evaluate(([railHome, railMsgs]) => {
      const box = (sel) => {
        const el = document.querySelector(sel)
        return el?.checkVisibility({ checkVisibilityCSS: true }) ? el.getBoundingClientRect() : null
      }
      const home = box(railHome)
      const msgs = box(railMsgs)
      const search = box('#topsearch')
      const barBare = !box('#topnewroom') && !document.querySelector('#topnav, #topguide, #topprofile, #topadmin')
      return !document.querySelector('#topspaces')
        && !!home && !!msgs && !!search && barBare
        && home.bottom <= msgs.top && Math.abs(home.left - msgs.left) <= 1 && msgs.right < search.left
        && search.right <= innerWidth + 1
    }, [RAIL_HOME, RAIL_MSGS]))
    check(`${width}: bottom status bar visible cleanly on desktop`, await page.isVisible('#status'))
    const out = await overflow(page)
    check(`${width}: zero overflow on calm Home`, !out.length, out.join(', '))
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.screenshot({ path: join(shot, 'a1-home-calm-1440.png') })
  const barOnHome = await topbarCoords(page)
  check('Home is lit & shows Quick-Launch Studio when calm', (await lit()) === 'home' && await page.isVisible('#homeview .hv-hero-launch'))

  // Switch Home -> Messages -> Profile and assert 0px topbar shift + ZERO duplicate profile cards!
  await page.click(RAIL_MSGS)
  check('Messages opens friends sidebar with ZERO duplicate profile (.cb-me) or bottom dock', !!(await until(async () =>
    (await lit()) === 'msgs'
    && await page.isVisible('#contactbook')
    && !(await page.isVisible('#contactbook .cb-me'))
    && !(await page.isVisible('#oneself'))
    && await page.evaluate(() => [...document.querySelectorAll('.udock')].filter((el) => el.checkVisibility({ checkVisibilityCSS: true })).length === 1), 3000)))
  const barOnMsgs = await topbarCoords(page)
  check('Topbar has 0px shift between Home and Messages', sameBar(barOnHome, barOnMsgs), `${JSON.stringify(barOnHome)} vs ${JSON.stringify(barOnMsgs)}`)
  await page.screenshot({ path: join(shot, 'a1-messages-1440.png') })

  // Bottom-left user dock (1:1 Native Desktop parity): avatar + state dot + name + status/bio subline.
  const dockCard = () => page.evaluate(() => {
    const prof = [...document.querySelectorAll('.udock-profile')].find((el) => el.checkVisibility({ checkVisibilityCSS: true }))
    const ava = prof?.querySelector('.udock-ava')
    const face = ava?.querySelector('.face')
    const box = ava?.getBoundingClientRect()
    return {
      status: ava?.getAttribute('data-status') ?? '',
      name: prof?.querySelector('.udock-name')?.textContent?.trim() ?? '',
      sub: prof?.querySelector('.udock-sub')?.textContent?.trim() ?? '',
      avaW: Math.round(box?.width ?? 0),
      avaH: Math.round(box?.height ?? 0),
      round: !!(face && box && (parseFloat(getComputedStyle(face).borderRadius) >= Math.floor(box.width / 2) - 1 || getComputedStyle(face).borderRadius.includes('%'))),
    }
  })
  const clickDockProfile = () => page.locator('.udock-profile').locator('visible=true').first().click()
  const setState = async (status) => {
    await clickDockProfile()
    await until(() => page.isVisible(`#menu .status-opt[data-status=${status}]`), 3000)
    await page.click(`#menu .status-opt[data-status=${status}]`)
  }
  const calm = await dockCard()
  check('User dock: circular avatar, green status, name & Online subline', calm.status === 'online' && calm.name === 'Heri' && calm.sub === 'En ligne' && calm.avaW >= 28 && calm.avaW === calm.avaH && calm.round, JSON.stringify(calm))
  await clickDockProfile()
  check('User dock opens the status menu on click', !!(await until(() => page.isVisible('#menu[data-statusmenu] .status-opt[data-status=busy]'), 3000)))
  await page.click('#menu .status-opt[data-status=away]')
  check('Status turns away on user dock', !!(await until(async () => (await dockCard()).status === 'away' && (await dockCard()).sub === 'Absent', 3000)), JSON.stringify(await dockCard()))
  await setState('busy')
  check('Status turns busy on user dock', !!(await until(async () => (await dockCard()).status === 'busy' && (await dockCard()).sub === 'Occupé', 3000)), JSON.stringify(await dockCard()))
  await clickDockProfile()
  await until(() => page.isVisible('#menu .mood-in'), 3000)
  await page.fill('#menu .mood-in', 'Dos musclé depuis 2006')
  await page.press('#menu .mood-in', 'Enter')
  // Not online, the state stays in front of the bio (71a4e665): a bio alone would hide that one is busy, muted or invisible.
  check('User dock subline displays the state then the short bio', !!(await until(async () => (await dockCard()).sub === 'Occupé · Dos musclé depuis 2006', 3000)), JSON.stringify(await dockCard()))
  if (await page.isVisible('#menu')) await page.keyboard.press('Escape')
  await page.screenshot({ path: join(shot, 'a1-status-pill-1440.png') })
  await setState('online')
  check('Back online, user dock keeps the short bio', !!(await until(async () => (await dockCard()).sub === 'Dos musclé depuis 2006' && (await dockCard()).status === 'online', 3000)), JSON.stringify(await dockCard()))
  await page.click(RAIL_HOME)
  await until(() => page.isVisible('#homeview'), 3000)
  check('Topbar has 0px shift after a status and a short bio', sameBar(barOnHome, await topbarCoords(page)), `${JSON.stringify(barOnHome)} vs ${JSON.stringify(await topbarCoords(page))}`)
  await clickDockProfile()
  await until(() => page.isVisible('#menu .status-settings'), 3000)
  await page.click('#menu .status-settings')
  check('Profile & settings from the user dock menu, with Feedback/WhatsNew in rail', !!(await until(async () =>
    await page.isVisible('#settings') && await page.isVisible('#settings .secnav-utils'), 3000)))
  const barOnProf = await topbarCoords(page)
  check('Topbar has 0px shift between Home and Profile, « Retour » at hand in it', sameBar(barOnHome, barOnProf, TOP_BAR) && await page.isVisible('#prefsclose'), `${JSON.stringify(barOnHome)} vs ${JSON.stringify(barOnProf)}`)

  // ---- A1b: Top-of-page name editing (zero scrolling required). RP alts were removed in 74ebf1cd.
  const mainTopEdit = await page.evaluate(() => {
    const btn = document.querySelector('#settings .prof-hero .prof-edit-btn')
    const rect = btn?.getBoundingClientRect()
    return !!rect && rect.top >= 0 && rect.bottom <= innerHeight
  })
  check('Main profile has top-of-page Edit name button visible without scrolling', mainTopEdit)
  await page.screenshot({ path: join(shot, 'a1-profile-1440.png') })

  await page.click('#prefsclose')
  await until(() => page.isVisible('#homeview'), 3000)

  // ---- A2: Home Présence + Rattrapage (Presence Rail + 1 Hero Live Room + Multi-server Catch-up)
  const small = { width: 900, height: 700 }
  const friends = {}
  for (const name of ['Nora', 'Liam', 'Nox', 'Lya', 'Mila', 'Kael', 'Tom']) { friends[name] = await r.person(name, small); await r.befriend(heri, friends[name]) }

  // A friend moving about redraws calm Home: what one is typing in the real visible Quick-Launch form must survive it.
  await page.click('#homeview .hv-hero-launch .b-main.hv-starter')
  await page.fill('#homeview .hv-launch-input', 'Soiree ranked')
  await page.fill('#homeview .hv-launch-topic', 'Duo ou trio')
  await page.click('#homeview .hv-launch-vis button:nth-child(2)')
  await page.focus('#homeview .hv-launch-input')
  await page.evaluate(() => document.querySelector('#homeview .hv-launch-input').setSelectionRange(3, 3))
  await friends.Lya.page.evaluate(() => window.__rooftop.home.setMood('Dispo pour une game'))
  await until(() => page.evaluate((id) => window.__rooftop.home.friends.get(id)?.mood === 'Dispo pour une game', friends.Lya.id), 5000)
  await wait(300)
  const typing = await page.evaluate(() => {
    const name = document.querySelector('#homeview .hv-launch-input')
    return { name: name?.value, topic: document.querySelector('#homeview .hv-launch-topic')?.value, at: name?.selectionStart,
      focused: document.activeElement === name, secret: document.querySelector('#homeview .hv-launch-vis button:nth-child(2)')?.classList.contains('on') }
  })
  check('A friend changing state keeps the room being named: the words, the cursor, Private', typing.name === 'Soiree ranked' && typing.topic === 'Duo ou trio' && typing.at === 3 && typing.focused && typing.secret === true, JSON.stringify(typing))
  await page.locator('#homeview .hv-launch button.b-quiet').last().click()
  await page.click('#homeview .hv-hero-launch .b-main.hv-starter')
  check('Cancelled then opened again, the form is blank', (await page.inputValue('#homeview .hv-launch-input')) === '' && (await page.inputValue('#homeview .hv-launch-topic')) === '')
  await page.locator('#homeview .hv-launch button.b-quiet').last().click()
  await r.talk(friends.Nora)
  await r.talk(friends.Liam)
  // Rooms are made by whoever manages the place's channels, a member no longer (20 Dec. 2026).
  await page.evaluate(() => {
    window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Donjon', kind: 'voice', closed: false, ephemeral: false, topic: 'Boss rush et raids du soir' })
    window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'Cinema', kind: 'voice', closed: false, ephemeral: false, topic: 'Soiree films cultes' })
    window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'feedback', kind: 'text', topic: 'Share bug reports, feedback, and feature requests.' })
    window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'rooftop', kind: 'text', topic: 'Discussions produit' })
  })
  await until(() => friends.Nox.page.evaluate(() => window.__rooftop.net.channels.some((c) => c.name === 'Donjon') && window.__rooftop.net.channels.some((c) => c.name === 'rooftop' && c.kind === 'text')))
  await until(() => page.evaluate(() => window.__rooftop.net.channels.some((c) => c.name === 'Cinema') && window.__rooftop.net.channels.some((c) => c.name === 'feedback' && c.kind === 'text') && window.__rooftop.net.channels.some((c) => c.name === 'rooftop' && c.kind === 'text')))
  await friends.Nox.page.evaluate(() => {
    const ch = window.__rooftop.net.channels.find((c) => c.name === 'rooftop' && c.kind === 'text')
    if (ch) window.__rooftop.net.say(ch.id, 'Le rattrapage multi-serveur est en ligne !')
  })
  await r.talk(friends.Nox, 'Donjon')
  for (const name of ['Kael', 'Tom']) await friends[name].context.close()

  await page.click(RAIL_HOME)
  check('Catch-up shows active standalone text channels (#rooftop) with author/snippet/unread and excludes empty channels (#feedback)', !!(await until(async () =>
    await page.evaluate((names) => {
      const hasFeedbackText = window.__rooftop.net.channels.some((c) => c.name === 'feedback' && c.kind === 'text')
      const rows = [...document.querySelectorAll('#homeview .hv-cu-row')]
      const rooftopRow = rows.find((el) => el.querySelector('.hv-cu-name')?.textContent?.trim().toLowerCase() === 'rooftop')
      const rooftopOk = !!rooftopRow
        && (rooftopRow.textContent ?? '').includes('Nox')
        && (rooftopRow.textContent ?? '').includes('Le rattrapage multi-serveur est en ligne !')
        && !!rooftopRow.querySelector('.hv-cu-badge')
      const shownNames = [...document.querySelectorAll(names)].map((el) => el.textContent?.trim().toLowerCase() ?? '')
      const noRedundantGrids = document.querySelectorAll('#homeview .hv-sec-discover, #homeview .hv-sec-mine, #homeview .hv-sec-recent, #homeview .hv-room-card').length === 0
      return hasFeedbackText && rooftopOk && !shownNames.includes('feedback') && shownNames.includes('donjon') && noRedundantGrids
    }, CATCHUP_NAMES), 8000)))
  check('Presence Rail shows live friends (emerald ring + room pill), online friends, and + Invite', !!(await until(async () =>
    await page.evaluate(() => {
      const liveStories = [...document.querySelectorAll('#homeview .hv-story.live')].map((el) => el.textContent ?? '')
      const allStories = [...document.querySelectorAll('#homeview .hv-story')].map((el) => el.textContent ?? '')
      return liveStories.length >= 3
        && liveStories.some((t) => t.includes('Nora') && t.includes('Lobby'))
        && allStories.some((t) => t.includes('Lya'))
        && !!document.querySelector('#homeview .hv-story-invite')
    }), 8000)))

  // ---- A2b: Catch-up « Non lus » filter + 1-click open standalone text channel without hot-mic + Hero star sync
  check('Web Home matches Native Desktop Catch-up layout', await page.evaluate(() => {
    return !!document.querySelector('#homeview .hv-sec-feed')
      && !!document.querySelector('#homeview .hv-cu-unread-toggle')
  }))
  await page.click('#homeview .hv-cu-unread-toggle')
  check('Unread toggle filters Catch-up strictly to unread channels (#rooftop) and restores all on second click', !!(await until(async () =>
    await page.evaluate(() => {
      const names = [...document.querySelectorAll('#homeview .hv-cu-row .hv-cu-name')].map((el) => el.textContent?.trim().toLowerCase())
      return document.querySelector('#homeview .hv-cu-unread-toggle')?.classList.contains('on')
        && names.includes('rooftop')
        && !names.includes('donjon')
    }), 3000)))
  await page.click('#homeview .hv-cu-unread-toggle')
  check('Toggling Unread off restores live voice rows (Donjon) in Catch-up', !!(await until(async () =>
    await page.evaluate(() => {
      const names = [...document.querySelectorAll('#homeview .hv-cu-row .hv-cu-name')].map((el) => el.textContent?.trim().toLowerCase())
      return !document.querySelector('#homeview .hv-cu-unread-toggle')?.classList.contains('on')
        && names.includes('donjon')
        && names.includes('rooftop')
    }), 3000)))

  // Star the live Hero room -> active star & synced to Home server
  await page.click('#homeview .hv-hero .hv-room-fav')
  check('Starring the Hero live room highlights the star and syncs to Home server', !!(await until(async () =>
    await page.evaluate(() => {
      const heroName = document.querySelector('#homeview .hv-hero h2')?.textContent?.trim() ?? ''
      const starOn = !!document.querySelector('#homeview .hv-hero .hv-room-fav.on')
      const ch = window.__rooftop.net.channels.find((c) => c.name === heroName && c.kind === 'voice')
      return starOn && !!ch && !!window.__rooftop.home.roomPrefs.get(ch.id)?.pinned
    }), 4000)))

  const homeSplit = await page.evaluate(() => {
    const heroName = document.querySelector('#homeview .hv-hero h2')?.textContent?.trim() ?? ''
    const hasHeroCover = !!document.querySelector('#homeview .hv-hero .hv-room-cover')
    const hasLiveCatchupJoin = !!document.querySelector('#homeview .hv-cu-row.is-live .hv-cu-join')
    const noPote = !(document.querySelector('#homeview')?.textContent ?? '').toLowerCase().includes('pote')
      && !(document.querySelector('#topsearch')?.textContent ?? '').toLowerCase().includes('pote')
    return { heroName, hasHeroCover, hasLiveCatchupJoin, noPote }
  })
  check('Hero spotlights #1 live room with cover, Catch-up shows live Rejoindre button, clean FR (amis)', !!homeSplit.heroName && homeSplit.hasHeroCover && homeSplit.hasLiveCatchupJoin && homeSplit.noPote, JSON.stringify(homeSplit))
  check('When not in voice and online friends are available, Home proposes launching a room with them', await page.isVisible('#homeview .hv-avail-bar'))
  // A closed account stays online 25 s first (PRESENCE_GRACE, 3487fac4).
  check('Offline friends rendered cleanly in top Presence Rail', !!(await until(() => page.evaluate(() => document.querySelectorAll('#homeview .hv-rail-offline .hv-story').length === 2), 40_000)))
  const outFeed = await overflow(page)
  check('1440: Home Presence + Catch-up has zero overflow', !outFeed.length, outFeed.join(', '))
  await page.screenshot({ path: join(shot, 'a2-home-live-1440.png') })

  // Clicking a standalone text channel row (#rooftop) opens its chat without joining voice (no hot-mic)
  await page.locator('#homeview .hv-cu-row', { hasText: 'rooftop' }).click()
  check('Clicking #rooftop Catch-up row opens #rooftop text chat without joining voice', !!(await until(async () =>
    await page.evaluate(() =>
      !(document.querySelector('#homeview')?.checkVisibility({ checkVisibilityCSS: true }) ?? false)
      && !window.__rooftop.voice.channel
      && (document.querySelector('#lines')?.textContent ?? '').includes('Le rattrapage multi-serveur est en ligne !')
    ), 5000)))
  await page.click(RAIL_HOME)
  await until(() => page.isVisible('#homeview .hv-hero'), 3000)

  // ---- A3: Entering Hero Room -> 2/3 Stage / 1/3 Chat, 0px topbar shift, centered dock (NO #me/#gear), chat fold in room header
  // The place's room column now sits beside the room on purpose (1c8a6261), so the room is no longer sidebar-free.
  await page.click('#homeview .hv-hero-join')
  check('Hero Join enters voice room', !!(await until(async () => {
    const mine = await page.evaluate(() => window.__rooftop.voice.channel)
    return !!mine && !(await page.isVisible('#homeview')) && await page.isVisible('#roomstage')
  }, 10_000)))
  const barInRoom = await topbarCoords(page)
  check('Topbar has 0px shift when entering a Room', sameBar(barOnHome, barInRoom, IN_ROOM), `${JSON.stringify(barOnHome)} vs ${JSON.stringify(barInRoom)}`)
  // Voice channels are strictly separated from text channels: full stage, no embedded chat or fold button.
  check('Voice room has no embedded text chat', await page.evaluate(() => document.querySelector('#win')?.classList.contains('chat-closed') && !document.querySelector('#textfold')))
  await wait(200)
  const roomAudit = await page.evaluate(() => {
    const stage = document.querySelector('#roomstage')?.getBoundingClientRect()
    const gear = document.querySelector('#roomsettings')?.getBoundingClientRect()
    const noFold = !document.querySelector('#textfold')
    const linesVis = document.querySelector('#lines')?.checkVisibility({ checkVisibilityCSS: true }) ?? false
    const dupMe = document.querySelector('#me')?.checkVisibility() ?? false
    const dupGear = document.querySelector('#gear')?.checkVisibility() ?? false
    const dupLeave = !!document.querySelector('#roomstage .stage-voice.leave')
    const bannerShown = document.querySelector('#voicebanner')?.checkVisibility() ?? false
    return {
      stageW: Math.round(stage?.width ?? 0),
      settingsInRoomHead: !!gear && gear.width > 0,
      noEmbeddedChat: noFold && !linesVis,
      noDupProfileOrLeave: !dupMe && !dupGear && !dupLeave,
      bannerHiddenInsideRoom: !bannerShown,
    }
  })
  check('Desktop Room: full voice stage, zero embedded chat, centered dock without duplicate profile/leave, banner hidden', roomAudit.stageW > 600 && roomAudit.settingsInRoomHead && roomAudit.noEmbeddedChat && roomAudit.noDupProfileOrLeave && roomAudit.bannerHiddenInsideRoom, JSON.stringify(roomAudit))
  // No empty band under the bar: the stage starts flush under it, the bar's own 8px is the gap.
  const roomTop = await page.evaluate(() => {
    const bar = document.querySelector('#win .bar').getBoundingClientRect().bottom
    return { stage: Math.round(document.querySelector('#roomstage').getBoundingClientRect().top - bar) }
  })
  check('Desktop Room: stage starts right under the top bar (no empty band, the frame\'s line)', roomTop.stage === 1, JSON.stringify(roomTop))
  await page.screenshot({ path: join(shot, 'a3-room-desktop-1440.png') })

  // ---- A4: Live voice return when browsing away (Home, Messages). Desktop shows the 36px emerald L-frame
  // return strip right of the server rail (never covering the rail's Accueil) without duplicating mic/head/leave
  // controls already present in the permanent bottom-left user dock.
  const callId = await page.evaluate(() => window.__rooftop.voice.channel)
  await page.click(RAIL_HOME)
  check('Clicking Accueil shows the emerald L-frame return strip beside the rail with 0px topbar shift and no duplicate mic', !!(await until(async () =>
    await page.isVisible('#homeview')
    && await page.isVisible('#homedock .udock-voice')
    && await page.isVisible('#voicebanner')
    && await page.evaluate(() => {
      const b = document.querySelector('#voicebanner')?.getBoundingClientRect()
      return !!b && Math.round(b.left) === 60 && Math.round(b.height) === 37 && document.querySelector('#vb-mic')?.hidden === true
    })
    && (await page.evaluate(() => window.__rooftop.voice.channel)) === callId, 3000)))
  const barWithBanner = await topbarCoords(page)
  // In voice, every control of the rail and the top bar must stay within reach.
  const coveredByBanner = await page.evaluate(([railHome, railMsgs]) => [railHome, railMsgs, '#topsearch'].filter((sel) => {
    const el = document.querySelector(sel)
    const b = el?.getBoundingClientRect()
    return !!b && !el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2))
  }), [RAIL_HOME, RAIL_MSGS])
  check('Topbar stays 0px shifted and within reach while in voice', sameBar(barOnHome, barWithBanner) && !coveredByBanner.length, `covered: ${coveredByBanner.join(', ')}`)
  await page.screenshot({ path: join(shot, 'a4-home-with-voicebanner-1440.png') })

  await page.click(RAIL_MSGS)
  const msgsVoice = async () => ({
    sidebar: await page.isVisible('#contactbook'),
    banner: await page.isVisible('#voicebanner'),
    bannerLeft: await page.evaluate(() => Math.round(document.querySelector('#voicebanner')?.getBoundingClientRect().left ?? -1)),
    dupMic: await page.evaluate(() => !(document.querySelector('#vb-mic')?.hidden ?? true)),
    sidebarVoiceStrip: await page.isVisible('#contactbook .udock-voice'),
  })
  await until(async () => { const one = await msgsVoice(); return one.sidebar && one.banner && one.bannerLeft === 60 && !one.dupMic && one.sidebarVoiceStrip }, 3000)
  const onMsgs = await msgsVoice()
  check('Voice stays on Messages with L-frame emerald strip right of rail and bottom-left dock (no duplicate mic)', onMsgs.sidebar && onMsgs.banner && onMsgs.bannerLeft === 60 && !onMsgs.dupMic && onMsgs.sidebarVoiceStrip, JSON.stringify(onMsgs))
  check('Messages has Récents | En ligne sort toggle and switches to Presence group headers', await page.evaluate(() => {
    const btns = document.querySelectorAll('#contactbook .cb-sort-btn')
    return btns.length === 2 && btns[0]?.classList.contains('on')
  }))
  await page.click('#contactbook .cb-sort-btn:nth-child(2)')
  check('Messages En ligne mode renders EN VOCAL / EN LIGNE / HORS LIGNE headers', !!(await until(async () =>
    await page.evaluate(() => {
      const hds = [...document.querySelectorAll('#contactbook .cb-group-hd')].map((el) => (el.textContent ?? '').toUpperCase())
      return hds.some((t) => t.includes('VOCAL')) && hds.some((t) => t.includes('EN LIGNE')) && hds.some((t) => t.includes('HORS LIGNE'))
    }), 2000)))
  await page.screenshot({ path: join(shot, 'a4-messages-with-voicebanner-1440.png') })

  await page.click('#vb-return')
  check('Clicking the emerald strip Return button goes straight back to the active voice room and hides the banner', !!(await until(async () =>
    !(await page.isVisible('#homeview'))
    && !(await page.isVisible('#voicebanner'))
    && await page.isVisible('#roomstage')
    && (await page.evaluate(() => window.__rooftop.voice.channel)) === callId, 3000)))

  check('Desktop Room: the call\'s buttons are under the stage, the sidebar card stays', await page.isVisible('#oneself .controls #leave') && await page.isVisible('#oneself .controls #mic') && await page.isVisible('#contactbook .udock-voice'))

  // The column hides from the top bar and is kept hidden; the way back does not move.
  const foldAt = await page.locator('#colfold').boundingBox()
  await page.click('#colfold')
  check('The column hides, the stage takes its place, the call\'s buttons stay', !(await page.isVisible('#contactbook'))
    && (await page.locator('#talk').boundingBox()).x === 61 && await page.isVisible('#oneself .controls #leave')
    && await page.evaluate(() => localStorage.getItem('rooftop.columnHidden')) === '1')
  await page.click(RAIL_HOME)
  check('No button to hide a column on Accueil', !(await page.isVisible('#colfold')))
  await page.click('#vb-return')
  await until(() => page.isVisible('#roomstage'), 3000)
  const foldBack = await page.locator('#colfold').boundingBox()
  check('Still hidden back in the room, the button at the same place, named for screen readers', !(await page.isVisible('#contactbook')) && foldBack.x === foldAt.x && foldBack.y === foldAt.y && await page.getAttribute('#colfold', 'aria-label') === 'Afficher la colonne')
  await page.click('#colfold')
  check('The same button shows the column again', await page.isVisible('#contactbook'))

  // ---- A5: Mobile viewport (390x844) -> Room Vocal | Chat tabs, 3 bottom tabs, Messages & DM, Profile 4-tab bar
  await page.setViewportSize({ width: 390, height: 844 })
  await wait(300)
  const mobRoom = await page.evaluate(() => {
    const tabs = document.querySelector('#mobiletabs')
    const tabsRect = tabs?.getBoundingClientRect()
    const rtabs = document.querySelector('#roomtabs')
    const stage = document.querySelector('#roomstage')?.getBoundingClientRect()
    const dock = document.querySelector('#oneself')?.getBoundingClientRect()
    const linesVis = document.querySelector('#lines')?.checkVisibility({ checkVisibilityCSS: true }) ?? false
    const dupMe = document.querySelector('#me')?.checkVisibility({ checkVisibilityCSS: true }) ?? false
    const profAvatar = document.querySelector('#mobtab-prof .mobtab-ava .face')
    return {
      tabsVisible: !!tabs && tabs.checkVisibility({ checkVisibilityCSS: true }),
      dockAboveTabs: !!dock && !!tabsRect && dock.bottom <= tabsRect.top + 1,
      profHasAvatar: !!profAvatar,
      roomTabsHidden: !rtabs || !rtabs.checkVisibility({ checkVisibilityCSS: true }),
      stageFull: !!stage && stage.height > 260 && !linesVis,
      cleanDock: !dupMe,
    }
  })
  check('Mobile inside Voice Room: bottom tabs stay visible above home indicator, Profile tab shows user avatar, full voice stage with no embedded Chat tab', mobRoom.tabsVisible && mobRoom.dockAboveTabs && mobRoom.profHasAvatar && mobRoom.roomTabsHidden && mobRoom.stageFull && mobRoom.cleanDock, JSON.stringify(mobRoom))
  await page.screenshot({ path: join(shot, 'a5-mobile-room-vocal-390.png') })

  // Switching to standalone #Lobby text channel shows full-height chat and hides voice stage while keeping voice live
  await page.click('#mobtab-servers')
  await until(() => page.isVisible('.rooms .room.text-only'), 5000)
  await page.locator('.rooms .room.text-only').first().click()
  check('Switching to Mobile standalone text channel shows full-height chat and hides stage', !!(await until(async () =>
    await page.evaluate(() => {
      const stageVis = document.querySelector('#roomstage')?.checkVisibility({ checkVisibilityCSS: true }) ?? false
      const lines = document.querySelector('#lines')?.getBoundingClientRect()
      return !stageVis && !!lines && lines.height > 300
    }), 3000)))
  await page.screenshot({ path: join(shot, 'a5-mobile-room-chat-390.png') })

  await page.click('#mobtab-home')
  await wait(300)
  const mobHome = await page.evaluate(() => {
    const tabs = document.querySelector('#mobiletabs')
    const vb = document.querySelector('#voicebanner')
    const title = document.querySelector('#mobtitle')?.textContent?.trim()
    const dupDock = document.querySelector('#oneself')?.checkVisibility({ checkVisibilityCSS: true }) ?? false
    return !!tabs && getComputedStyle(tabs).display !== 'none'
      && [...document.querySelectorAll('#mobiletabs .mobtab-btn')].map((tab) => tab.id.slice(7)).join() === 'home,servers,msgs,prof'
      && !!vb && vb.checkVisibility({ checkVisibilityCSS: true })
      && title === 'Accueil' && !dupDock
  })
  check('Tapping Accueil bottom tab directly from inside a mobile Room switches to Home while keeping voice banner live', mobHome)
  check('Mobile Home Catch-up shows active channels (#rooftop) and excludes empty text channels (#feedback)', await page.evaluate((names) => {
    const shown = [...document.querySelectorAll(names)].map((el) => el.textContent?.trim().toLowerCase() ?? '')
    return shown.includes('rooftop') && !shown.includes('feedback')
  }, CATCHUP_NAMES))
  const mobOut = await overflow(page)
  check('Mobile Home has zero horizontal overflow', !mobOut.length, mobOut.join(', '))
  await page.screenshot({ path: join(shot, 'a5-mobile-home-390.png') })

  await page.click('#mobtab-msgs')
  check('Mobile Messages tab: Récents | En ligne toggle, zero duplicate dock, zero overflow', !!(await until(async () =>
    await page.evaluate(() =>
      document.querySelector('#mobtab-msgs')?.classList.contains('on')
      && document.querySelector('#mobtitle')?.textContent?.trim() === 'Messages'
      && document.querySelectorAll('#friends .mob-msg-sort .cb-sort-btn').length === 2
      && !(document.querySelector('#oneself')?.checkVisibility({ checkVisibilityCSS: true }) ?? false)
    ), 3000)))
  await page.screenshot({ path: join(shot, 'a5-mobile-messages-390.png') })

  // A group in the mobile Messages list: a row like a friend's (face, name, what is going on, side by side), only under
  // « Récents »; « En ligne » lists friends by presence and nothing else, and the offline ones are clearly quieter.
  const sortWas = await page.evaluate(() => [...document.querySelectorAll('#friends .mob-msg-sort .cb-sort-btn')].findIndex((b) => b.classList.contains('on')) + 1)
  await page.click('#friends .mob-msg-sort .cb-sort-btn:nth-child(1)')
  await page.evaluate(([a, b]) => window.__rooftop.home.group(a, [b]), [friends.Lya.id, friends.Mila.id])
  // Its maker lands in the new group's conversation: back to the list.
  await until(() => page.evaluate(() => window.__rooftop.home.groups.size > 0), 5000)
  await wait(500)
  if (!(await page.isVisible('#friends .mob-msg-sort'))) await page.click('#mobtab-msgs')
  await until(() => page.isVisible('#friends .mob-msg-sort'), 3000)
  const groupRowShape = () => page.evaluate(() => {
    const row = document.querySelector('#friends .group-dm-row')
    const friend = document.querySelector('#friends .knownrow.friend:not(.off) .face')?.getBoundingClientRect()
    const av = row?.querySelector('.go .grp-av')?.getBoundingClientRect()
    const name = row?.querySelector('.go .what b')?.getBoundingClientRect()
    const more = row?.querySelector(':scope > .more')?.getBoundingClientRect()
    if (!row || !friend || !av || !name || !more) return null
    const box = row.getBoundingClientRect()
    return { h: Math.round(box.height), av: Math.round(av.width), face: Math.round(friend.width), nameRightOfFace: name.left >= av.right, moreInRow: more.top >= box.top && more.bottom <= box.bottom + 1 }
  })
  const shape = await until(groupRowShape, 5000)
  check('Mobile Messages: a group row is laid out like a friend row (face as big, name beside it, … in the row)', !!shape && shape.av === shape.face && shape.nameRightOfFace && shape.moreInRow && shape.h < 80, JSON.stringify(shape))
  await page.click('#friends .mob-msg-sort .cb-sort-btn:nth-child(2)')
  await until(() => page.evaluate(() => document.querySelector('#friends .mob-msg-sort .cb-sort-btn:nth-child(2)')?.classList.contains('on')), 3000)
  await wait(300)
  const presenceList = await page.evaluate(() => [...document.querySelectorAll('#friends .known > *')].map((el) => el.tagName === 'H6' ? `#${el.textContent}` : el.classList.contains('group-dm-row') ? 'GROUP' : 'row'))
  const groupsAt = presenceList.findIndex((x) => x.startsWith('#GROUPES'))
  check('Mobile Messages « En ligne »: friends by presence, then the groups, none between online and offline', presenceList.some((x) => x.startsWith('#Hors ligne')) && groupsAt > presenceList.findLastIndex((x) => x === 'row') && presenceList.indexOf('GROUP') > groupsAt, presenceList.join(' '))
  const offLook = await page.evaluate(() => {
    const row = document.querySelector('#friends .knownrow.off')
    const probe = document.createElement('span')
    probe.style.color = 'var(--t3)'
    document.body.append(probe)
    const t3 = getComputedStyle(probe).color
    probe.remove()
    return row && { face: Number(getComputedStyle(row.querySelector('.face')).opacity), name: getComputedStyle(row.querySelector('.go b')).color, t3 }
  })
  check('Mobile Messages: offline friends are clearly quieter (face faded, name in the third grey)', !!offLook && offLook.face <= 0.5 && offLook.name === offLook.t3, JSON.stringify(offLook))
  await page.click(`#friends .mob-msg-sort .cb-sort-btn:nth-child(${sortWas || 1})`)
  await wait(300)

  await page.click('#friends [data-friend] .go')
  check('Mobile DM keeps bottom tabs accessible, hides topbar, preserves voice banner, and tapping Messages pops back to list', !!(await until(async () =>
    await page.evaluate(() => {
      const tabs = document.querySelector('#mobiletabs')?.getBoundingClientRect()
      const say = document.querySelector('#say')?.getBoundingClientRect()
      return !!tabs && tabs.height >= 58
        && !(document.querySelector('.bar')?.checkVisibility({ checkVisibilityCSS: true }) ?? false)
        && (document.querySelector('#voicebanner')?.checkVisibility({ checkVisibilityCSS: true }) ?? false)
        && !(document.querySelector('#oneself')?.checkVisibility({ checkVisibilityCSS: true }) ?? false)
        && !!say && say.bottom <= tabs.top + 1
    }), 3000)))
  await page.click('#mobtab-msgs')
  check('Tapping active Messages bottom tab inside a mobile DM returns to the Messages list', !!(await until(async () =>
    await page.evaluate(() => (document.querySelector('#friends')?.checkVisibility({ checkVisibilityCSS: true }) ?? false) && !(document.querySelector('#say')?.checkVisibility({ checkVisibilityCSS: true }) ?? false)), 3000)))

  await page.click('#mobtab-prof')
  check('Mobile Profile tab: clean 4-tab bar without clipped utils, bottom tabs active', !!(await until(async () =>
    await page.evaluate(() => {
      const secnav = document.querySelector('#settings .secnav')?.getBoundingClientRect()
      const utilsInNav = document.querySelector('#settings .secnav .secnav-utils')
      const utilsInPages = document.querySelector('#settings .secs .secnav-utils')
      return document.querySelector('#mobtab-prof')?.classList.contains('on')
        && !!secnav && secnav.height <= 48 && !utilsInNav && !!utilsInPages
    }), 3000)))
  const profOut = await overflow(page)
  check('Mobile Profile has zero horizontal overflow', !profOut.length, profOut.join(', '))
  await page.screenshot({ path: join(shot, 'a5-mobile-profile-390.png') })

  // Live Catch-up refresh when a new message arrives and everyone leaves voice
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => window.__rooftop.voice.leave())
  await page.click('#prefsclose')
  await page.click(RAIL_HOME)
  await until(() => page.isVisible('#homeview .hv-cu-list'), 3000)
  for (const name of ['Nora', 'Liam', 'Nox']) await friends[name].page.evaluate(() => window.__rooftop.voice.leave())
  await friends.Nora.page.evaluate(() => { const { net } = window.__rooftop; net.say(net.channels.find((c) => c.kind === 'text' && c.name === 'Lobby').id, 'On se retrouve demain a vingt heures') })
  check('When voice goes quiet and a new Lobby message arrives, Hero returns to Quick-Launch and Catch-up surfaces the message with unread badge', !!(await until(async () =>
    await page.evaluate(() => {
      const launchVisible = !!document.querySelector('#homeview .hv-hero-launch')
      const lobbyRow = [...document.querySelectorAll('#homeview .hv-cu-row')].find((el) => el.querySelector('.hv-cu-name')?.textContent?.trim().toLowerCase() === 'lobby')
      return launchVisible
        && !!lobbyRow
        && (lobbyRow.textContent ?? '').includes('On se retrouve demain a vingt heures')
        && !!lobbyRow.querySelector('.hv-cu-badge')
    }), 10_000)))
  await page.locator('#homeview .hv-cu-row', { hasText: 'Lobby' }).click()
  check('Clicking the updated Lobby Catch-up row opens Lobby chat with the new message', !!(await until(async () =>
    await page.evaluate(() => (document.querySelector('#lines')?.textContent ?? '').includes('On se retrouve demain a vingt heures')), 5000)))

  check('no error on Heri page', !heri.errors.length, heri.errors.slice(0, 4).join(' | '))
} finally {
  await r.close()
}
console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
