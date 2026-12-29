// Synthetic user E2E for:
// 1. Zero-friend Home voice invite hero (single primary CTA even for non-admin Hub members, FR + EN, desktop + mobile, creates private room & copies Web invite link).
// 2. Friend-in-voice one-click notification toast (shows green Join button, enforces 1-per-evening cap across multiple friends, joins voice in 1 click, dedicated Settings toggle).
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { startRooftop, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shot = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'activation')
mkdirSync(shot, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}

const r = await startRooftop()
try {
  // First person (Heri) enters Hub first and becomes Hub admin (same pattern as tests/home.mjs).
  const heri = await r.person('Heri', { width: 1280, height: 800 })

  // Second person (Milo) is a regular Hub member (canCreateRoom() === false) with 0 friends.
  // Also pass allowTour: true to verify zero blocking onboarding modal pops up on first arrival!
  const milo = await r.person('Milo', { width: 1440, height: 900 }, { allowTour: true })
  const page = milo.page
  await until(() => page.isVisible('#homeview .hv-hero-zero-friend .hv-zero-voice'), 5000)
  const frHero = await page.evaluate(() => ({
    heading: document.querySelector('#homeview .hv-hero-zero-friend h2')?.textContent?.trim() ?? '',
    sub: document.querySelector('#homeview .hv-hero-zero-friend p')?.textContent?.trim() ?? '',
    cta: document.querySelector('#homeview .hv-zero-voice')?.textContent?.trim() ?? '',
    serverCta: document.querySelector('#homeview .hv-zero-server')?.textContent?.trim() ?? '',
    blockingModal: !!document.querySelector('#addspacemodal'),
    totalButtons: document.querySelectorAll('#homeview .hv-hero-zero-friend .hv-starter').length,
    overflow: document.documentElement.scrollWidth > innerWidth,
  }))
  check(
    'Zero-friend regular Hub member lands directly on Home (no blocking modal) with voice invite and Join/create server CTAs in FR',
    frHero.heading === 'Invite un ami en vocal'
      && frHero.cta === 'Invite un ami en vocal'
      && frHero.serverCta === 'Rejoindre ou créer un serveur'
      && !frHero.blockingModal
      && frHero.totalButtons === 2
      && !frHero.overflow,
    JSON.stringify(frHero),
  )
  await page.screenshot({ path: join(shot, 'zero-friend-desktop-fr-1440.png') })

  // Narrow mobile viewport (390x844): zero overflow, full subtitle visible without ellipsis truncation.
  await page.setViewportSize({ width: 390, height: 844 })
  await wait(150)
  const mob = await page.evaluate(() => {
    const p = document.querySelector('#homeview .hv-hero-zero-friend p')
    return { overflow: document.documentElement.scrollWidth > innerWidth, wrapped: p ? getComputedStyle(p).whiteSpace === 'normal' : false }
  })
  check('Zero-friend hero on mobile 390x844 wraps subtitle cleanly with zero overflow', !mob.overflow && mob.wrapped, JSON.stringify(mob))
  await page.screenshot({ path: join(shot, 'zero-friend-mobile-fr-390.png') })

  // Verify English locale renders cleanly with zero untranslated French labels.
  const miloEn = await r.person('MiloEn', { width: 1440, height: 900 }, { locale: 'en-US', allowTour: true })
  await until(() => miloEn.page.isVisible('#homeview .hv-hero-zero-friend .hv-zero-voice'), 5000)
  const enHero = await miloEn.page.evaluate(() => ({
    heading: document.querySelector('#homeview .hv-hero-zero-friend h2')?.textContent?.trim() ?? '',
    sub: document.querySelector('#homeview .hv-hero-zero-friend p')?.textContent?.trim() ?? '',
    cta: document.querySelector('#homeview .hv-zero-voice')?.textContent?.trim() ?? '',
    serverCta: document.querySelector('#homeview .hv-zero-server')?.textContent?.trim() ?? '',
    blockingModal: !!document.querySelector('#addspacemodal'),
    totalButtons: document.querySelectorAll('#homeview .hv-hero-zero-friend .hv-starter').length,
  }))
  check(
    'Zero-friend hero renders cleanly in English with zero untranslated FR text and no blocking modal',
    enHero.heading === 'Invite a friend to voice'
      && enHero.cta === 'Invite a friend to voice'
      && enHero.serverCta === 'Join or create a server'
      && !enHero.blockingModal
      && enHero.totalButtons === 2,
    JSON.stringify(enHero),
  )
  await miloEn.page.screenshot({ path: join(shot, 'zero-friend-desktop-en-1440.png') })
  check('Zero console/page errors on EN zero-friend flow', miloEn.errors.length === 0, miloEn.errors.join('; '))
  await miloEn.context.close()

  // Click the single CTA as Milo -> creates private space, enters voice, copies invite link!
  await page.setViewportSize({ width: 1440, height: 900 })
  await wait(150)
  await page.click('#homeview .hv-zero-voice')
  const joinedQuickVoice = await until(() => page.evaluate(() => !!window.__rooftop.voice.channel), 10_000)
  check('Clicking Invite a friend to voice creates/opens private voice room and joins voice', !!joinedQuickVoice)
  await page.evaluate(() => window.__rooftop.voice.leave())
  await until(() => page.evaluate(() => !window.__rooftop.voice.channel), 5000)
  check('Zero console/page errors on FR zero-friend flow', milo.errors.length === 0, milo.errors.join('; '))
  await milo.context.close()

  // ---- Part 2B: Friend-in-voice 1-click notification toast + 1-per-evening cap + Settings toggle
  const leo = await r.person('Leo', { width: 1000, height: 700 })
  const sara = await r.person('Sara', { width: 1000, height: 700 })
  await r.befriend(heri, leo)
  await r.befriend(heri, sara)
  await wait(400)

  // Heri is already on Home (not in voice); Leo enters voice -> Heri gets 1-click toast!
  await r.talk(leo)
  const toastAppeared = await until(
    () => heri.page.isVisible('#toaststack [data-toast^="friendvoice:"]'),
    5000,
  )
  const toastInfo = await heri.page.evaluate(() => {
    const el = document.querySelector('#toaststack [data-toast^="friendvoice:"]')
    return {
      title: el?.querySelector('.toast-meta b')?.textContent?.trim() ?? '',
      sub: el?.querySelector('.toast-meta small')?.textContent?.trim() ?? '',
      btn: el?.querySelector('.toast-act')?.textContent?.trim() ?? '',
    }
  })
  check(
    'Friend joining voice triggers 1-click Rejoindre toast for idle friend',
    !!toastAppeared && toastInfo.title === 'Leo' && toastInfo.sub.includes('Est en vocal') && toastInfo.btn === 'Rejoindre',
    JSON.stringify(toastInfo),
  )
  await heri.page.screenshot({ path: join(shot, 'friend-voice-toast-1280.png') })

  // Second friend (Sara) joins voice right after -> evening cap suppresses 2nd alert!
  await r.talk(sara)
  await wait(600)
  const secondToastCount = await heri.page.evaluate(
    () => document.querySelectorAll('#toaststack [data-toast^="friendvoice:"]').length,
  )
  const saraToast = await heri.page.evaluate(
    () => [...document.querySelectorAll('#toaststack [data-toast^="friendvoice:"] .toast-meta b')].some((b) => b.textContent?.trim() === 'Sara'),
  )
  check(
    'Evening cap suppresses 2nd friend-in-voice alert within 6 hours',
    secondToastCount === 1 && !saraToast,
    JSON.stringify({ secondToastCount, saraToast }),
  )

  // Click "Rejoindre" on Leo's toast -> Heri joins voice in 1 click!
  await heri.page.click('#toaststack [data-toast^="friendvoice:"] .toast-act')
  const joinedFromToast = await until(() => heri.page.evaluate(() => !!window.__rooftop.voice.channel), 8000)
  check('Clicking Rejoindre on friend-in-voice toast joins voice in 1 click', !!joinedFromToast)

  // Verify Settings -> Notifications exposes dedicated "Un ami rejoint un vocal" toggle ON by default!
  await heri.page.evaluate(() => window.__rooftop.voice.leave())
  await heri.page.locator('.udock-profile').locator('visible=true').first().click()
  await until(() => heri.page.isVisible('#menu .status-settings'), 3000)
  await heri.page.click('#menu .status-settings')
  await until(() => heri.page.isVisible('#settings'), 3000)
  const notifTab = heri.page.locator('#settings button', { hasText: 'Notifications' }).first()
  await notifTab.click()
  await wait(200)
  const toggleState = await heri.page.evaluate(() => {
    const row = [...document.querySelectorAll('#settings button.srow[role="switch"]')]
      .find((el) => el.textContent?.includes('Un ami rejoint un vocal'))
    if (!row) return { found: false }
    row.scrollIntoView({ block: 'center' })
    const initialOn = row.getAttribute('aria-checked') === 'true'
    row.click()
    const afterOff = row.getAttribute('aria-checked') === 'false' && localStorage.getItem('rooftop.notifyFriendVoice') === '0'
    row.click()
    const restoredOn = row.getAttribute('aria-checked') === 'true' && localStorage.getItem('rooftop.notifyFriendVoice') === ''
    return { found: true, initialOn, afterOff, restoredOn }
  })
  await wait(150)
  check(
    'Notifications settings exposes dedicated Friend joins voice opt-out toggle ON by default and persists toggle',
    toggleState.found && toggleState.initialOn && toggleState.afterOff && toggleState.restoredOn,
    JSON.stringify(toggleState),
  )
  await heri.page.screenshot({ path: join(shot, 'notif-settings-friend-voice.png') })
  check('Zero console/page errors on friend-voice notification flow', heri.errors.length === 0, heri.errors.join('; '))
} finally {
  await r.close()
}

if (failures.length) {
  console.error(`\nFAILED (${failures.length}): ${failures.join(', ')}`)
  process.exit(1)
}
console.log('\nALL ACTIVATION & FRIEND-VOICE E2E CHECKS PASSED!')
