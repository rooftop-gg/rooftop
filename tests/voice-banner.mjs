// End-to-end verification of the emerald voice return banner across Desktop (1440x900),
// Desktop Settings, Mobile portrait with simulated iOS/Android top safe-area (59px),
// and Mobile landscape with simulated Dynamic Island side cutouts (59px left/right).
import { startRooftop, until, wait } from './harness.mjs'

const rooftop = await startRooftop()
let failed = false
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
  if (!ok) failed = true
}

try {
  const desk = await rooftop.person('Alexandre', { width: 1440, height: 900 })
  const mob = await rooftop.person('Nicolas', { width: 390, height: 844 })
  await rooftop.befriend(desk, mob)

  // Extended layout uses a 42px top bar, compact layout keeps 52px.
  // Desktop: enter hub server and join voice via real UI click
  await desk.page.click('#spacerail [data-space-slug="hub"]', { timeout: 5000 })
  await until(() => desk.page.isVisible('#contactbook .cb-room'))
  await desk.page.locator('#contactbook .cb-room:not(.text-only) .cb-room-go').first().click({ timeout: 5000 })
  await until(() => desk.page.isVisible('.udock-voice'))
  await until(() => desk.page.evaluate(() => window.__rooftop.voice.mediaState === 'connected'), 5000)

  // While staring at the active voice stage itself, the return banner stays hidden
  check('desktop voice stage hides return banner', !(await desk.page.isVisible('#voicebanner')))

  // Switch to a text channel while staying in voice
  await desk.page.locator('#contactbook .cb-room.text-only .cb-room-go').first().click({ timeout: 5000 })
  await until(() => desk.page.isVisible('#voicebanner') && desk.page.isVisible('#sayinput'))
  await until(() => desk.page.evaluate(() => Math.round(document.querySelector('#contactbook')?.getBoundingClientRect().top ?? 0) === 77), 3000)

  const gDesk = await desk.page.evaluate(() => {
    const r = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { left: Math.round(b.left), top: Math.round(b.top), right: Math.round(b.right), bottom: Math.round(b.bottom), h: Math.round(b.height) }
    }
    return {
      banner: r('#voicebanner'),
      rail: r('#spacerail'),
      sidebar: r('#contactbook'),
      talk: r('.talk'),
      members: r('#memberspanel'),
      micHidden: document.querySelector('#vb-mic')?.hidden,
      headHidden: document.querySelector('#vb-head')?.hidden,
      leaveHidden: document.querySelector('#vb-leave')?.hidden,
    }
  })
  check(
    'desktop text channel seats 36px emerald strip inside L-frame right of 60px server rail',
    gDesk.banner?.left === 60 && gDesk.banner?.top === 40 && gDesk.banner?.h === 37 && gDesk.banner?.right === 1440,
    JSON.stringify(gDesk.banner),
  )
  check(
    'desktop sidebar, chat, and members sit flush below banner with zero overlap',
    gDesk.sidebar?.top === 77 && gDesk.talk?.top === 77 && gDesk.members?.top === 77 && gDesk.rail?.top === 40,
    JSON.stringify({ rail: gDesk.rail?.top, sidebar: gDesk.sidebar?.top, talk: gDesk.talk?.top, members: gDesk.members?.top }),
  )
  check(
    'desktop text channel hides duplicate mic/head/leave while bottom-left user dock is visible',
    gDesk.micHidden === true && gDesk.headHidden === true && gDesk.leaveHidden === true,
  )

  // Wide tablet (e.g. iPad Pro with 24px OS status bar): banner AND sidebar/chat/members/rail all shift cleanly by --safe-top
  await desk.page.addStyleTag({ content: ':root { --safe-area-inset-top: 24px; }' })
  await until(() => desk.page.evaluate(() => Math.round(document.querySelector('#contactbook')?.getBoundingClientRect().top ?? 0) === 101), 3000)
  const gTablet = await desk.page.evaluate(() => {
    const r = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { left: Math.round(b.left), top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height) }
    }
    return { banner: r('#voicebanner'), rail: r('#spacerail'), sidebar: r('#contactbook'), talk: r('.talk'), members: r('#memberspanel') }
  })
  check(
    'wide tablet with 24px OS safe-area shifts banner, rail, sidebar, chat, and members with zero overlap',
    gTablet.banner?.top === 64 && gTablet.banner?.bottom === 101 && gTablet.rail?.top === 64
      && gTablet.sidebar?.top === 101 && gTablet.talk?.top === 101 && gTablet.members?.top === 101,
    JSON.stringify(gTablet),
  )
  await desk.page.addStyleTag({ content: ':root { --safe-area-inset-top: 0px; }' })
  await until(() => desk.page.evaluate(() => Math.round(document.querySelector('#contactbook')?.getBoundingClientRect().top ?? 0) === 77), 3000)

  // Open Settings while staying in voice: rail + dock hide -> full-width banner reveals mic/head/leave
  await desk.page.click('.udock-gear', { timeout: 5000 })
  await wait(350)
  const gSet = await desk.page.evaluate(() => {
    const r = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { left: Math.round(b.left), top: Math.round(b.top), right: Math.round(b.right), bottom: Math.round(b.bottom), h: Math.round(b.height) }
    }
    return {
      banner: r('#voicebanner'),
      settings: r('#settings'),
      micHidden: document.querySelector('#vb-mic')?.hidden,
      headHidden: document.querySelector('#vb-head')?.hidden,
      leaveHidden: document.querySelector('#vb-leave')?.hidden,
    }
  })
  check(
    'desktop Settings spans banner full width flush above settings sheet and reveals quick controls',
    gSet.banner?.left === 0 && gSet.banner?.right === 1440 && gSet.banner?.top === 40 && gSet.banner?.h === 36
      && gSet.settings?.top === 76 && gSet.micHidden === false && gSet.headHidden === false && gSet.leaveHidden === false,
    JSON.stringify(gSet),
  )

  // Clicking Return jumps back to the active voice room and hides the banner
  await desk.page.click('#vb-return')
  await until(async () => !(await desk.page.isVisible('#voicebanner')), 5000)
  check('clicking Return from Settings brings user back to active voice stage and hides banner', !(await desk.page.isVisible('#voicebanner')))

  // Mobile portrait with simulated iOS Dynamic Island / Android edge-to-edge 59px top safe-area inset
  await mob.page.addStyleTag({ content: ':root { --safe-area-inset-top: 59px; --safe-area-inset-left: 0px; --safe-area-inset-right: 0px; }' })
  await mob.page.click('#mobtab-servers', { timeout: 5000 })
  await until(() => mob.page.isVisible('.rooms .room:not(.text-only)'))
  await mob.page.locator('.rooms .room:not(.text-only)').first().click({ timeout: 5000 })
  await until(() => mob.page.evaluate(() => !!window.__rooftop.voice.channel))

  // Go to Home on mobile -> bar covers 0..111, banner starts cleanly below at 111
  await mob.page.click('#roomback', { timeout: 3000 }).catch(() => {})
  await mob.page.click('#mobtab-home', { timeout: 5000 })
  await until(() => mob.page.isVisible('#voicebanner'))
  await wait(250)
  const gMobHome = await mob.page.evaluate(() => {
    const r = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { left: Math.round(b.left), top: Math.round(b.top), right: Math.round(b.right), bottom: Math.round(b.bottom), h: Math.round(b.height) }
    }
    return {
      bar: r('.bar'),
      banner: r('#voicebanner'),
      home: r('#homeview'),
      micHidden: document.querySelector('#vb-mic')?.hidden,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    }
  })
  check(
    'mobile Home clears 59px OS status bar + top bar with zero overlap and shows quick audio controls',
    gMobHome.bar?.bottom === 111 && gMobHome.banner?.top === 111 && gMobHome.home?.top >= gMobHome.banner?.bottom
      && gMobHome.micHidden === false && !gMobHome.overflowX,
    JSON.stringify(gMobHome),
  )

  // Go to text channel on mobile -> .bar hides, banner extends behind translucent status bar while inner controls stay >= 59px
  await mob.page.click('#mobtab-servers', { timeout: 5000 })
  await until(() => mob.page.isVisible('.rooms .room.text-only'))
  await mob.page.locator('.rooms .room.text-only').first().click({ timeout: 5000 })
  await until(() => mob.page.isVisible('#sayinput'))
  await wait(250)
  const gMobText = await mob.page.evaluate(() => {
    const r = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { left: Math.round(b.left), top: Math.round(b.top), right: Math.round(b.right), bottom: Math.round(b.bottom), h: Math.round(b.height) }
    }
    const mic = document.querySelector('#vb-mic')
    return {
      banner: r('#voicebanner'),
      vbLeft: r('#voicebanner .vb-left'),
      vbReturn: r('#vb-return'),
      col: r('.col'),
      micVisible: mic ? getComputedStyle(mic).display !== 'none' : false,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    }
  })
  check(
    'mobile text channel clears 59px top safe-area for interactive banner content and places chat below banner',
    gMobText.banner?.top === 0 && gMobText.banner?.h === 99 && gMobText.vbLeft?.top >= 59 && gMobText.vbReturn?.top >= 59
      && gMobText.col?.top === 99 && gMobText.micVisible === false && !gMobText.overflowX,
    JSON.stringify(gMobText),
  )

  // Mobile landscape (844x390) with 59px left/right Dynamic Island side cutouts
  await mob.page.setViewportSize({ width: 844, height: 390 })
  await mob.page.addStyleTag({ content: ':root { --safe-area-inset-top: 0px; --safe-area-inset-left: 59px; --safe-area-inset-right: 59px; }' })
  await wait(300)
  const gMobLand = await mob.page.evaluate(() => {
    const r = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { left: Math.round(b.left), top: Math.round(b.top), right: Math.round(b.right), bottom: Math.round(b.bottom), h: Math.round(b.height) }
    }
    return {
      banner: r('#voicebanner'),
      vbRail: r('#voicebanner .vb-rail'),
      vbReturn: r('#vb-return'),
      col: r('.col'),
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    }
  })
  check(
    'mobile landscape clears 59px left/right cutouts and keeps chat below banner',
    gMobLand.vbRail?.left >= 59 && gMobLand.vbReturn?.right <= 844 - 59
      && gMobLand.col?.top >= gMobLand.banner?.bottom && !gMobLand.overflowX,
    JSON.stringify(gMobLand),
  )

  check('zero unexpected page errors on desktop and mobile', desk.errors.length === 0 && mob.errors.length === 0, JSON.stringify({ desk: desk.errors, mob: mob.errors }))
} finally {
  await rooftop.close()
}

if (failed) process.exit(1)
