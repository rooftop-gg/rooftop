// Mobile Feedback visibility, dialog bounds, and strict horizontal overflow lock across iOS/phone viewports.
// Run: node tests/mobile-feedback-ios.mjs
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { startRooftop, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shot = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'mobile-feedback-ios')
mkdirSync(shot, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}

const overflowOf = (page) => page.evaluate(() => {
  const out = []
  if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`doc ${document.documentElement.scrollWidth}>${innerWidth}`)
  if (document.body.scrollWidth > innerWidth + 1) out.push(`body ${document.body.scrollWidth}>${innerWidth}`)
  for (const sel of ['#win', '.ui', '.bar', '#homeview', '#homeview .hv-feed', '.col', '#friends', '#settings', '#settings .secnav', '#settings .secs', '#talk', '#talk .lines']) {
    const el = document.querySelector(sel)
    if (!el || !el.checkVisibility({ checkVisibilityCSS: true })) continue
    if (el.scrollWidth > el.clientWidth + 1) out.push(`${sel} ${el.scrollWidth}>${el.clientWidth}`)
    const prev = el.scrollLeft
    el.scrollLeft = 40
    if (el.scrollLeft > 0) {
      out.push(`${sel} scrollLeft=${el.scrollLeft}`)
      el.scrollLeft = prev
    }
    const r = el.getBoundingClientRect()
    if (r.left < -1 || r.right > innerWidth + 1) out.push(`${sel} box ${Math.round(r.left)}..${Math.round(r.right)}`)
  }
  const settings = document.querySelector('#settings')
  if (settings && settings.checkVisibility({ checkVisibilityCSS: true })) {
    for (const el of settings.querySelectorAll('.sbox, .srow, .seg, .snd-row-actions')) {
      if (!el.checkVisibility({ checkVisibilityCSS: true })) continue
      if (el.scrollWidth > el.clientWidth + 2) out.push(`settings.${String(el.className || '').split(/\s+/)[0]} ${el.scrollWidth}>${el.clientWidth}`)
      const r = el.getBoundingClientRect()
      if (r.left < -1.5 || r.right > innerWidth + 1.5) out.push(`settings.${String(el.className || '').split(/\s+/)[0]} box ${Math.round(r.left)}..${Math.round(r.right)}`)
    }
  }
  return out
})

const r = await startRooftop()
try {
  // What a phone's browser has not, taken away before the page loads, which looks for it once: no phone lets a page be
  // pictured. Chrome on Android has neither function; Safari on iOS 27 shares a screen, but cannot prove it is this page.
  const without = (...names) => ({ context: (context) => context.addInitScript((gone) => { for (const name of gone) delete MediaDevices.prototype[name] }, names) })
  const alice = await r.person('Alice', { width: 390, height: 844 }, without('getDisplayMedia', 'setCaptureHandleConfig'))
  const bob = await r.person('Bob', { width: 1280, height: 800 })
  await r.befriend(alice, bob)
  await r.talk(bob, 'Lobby')

  const { page } = alice
  await page.evaluate(() => document.documentElement.classList.add('phone'))
  await wait(400)

  // 1. Mobile Home (390x844): Feedback visible in topbar, zero horizontal overflow
  const homeInfo = await until(async () => await page.evaluate(() => {
    const fb = document.querySelector('#mobfeedback')
    const box = fb?.getBoundingClientRect()
    const ok = !!fb && fb.checkVisibility({ checkVisibilityCSS: true }) && !!box && box.left >= 0 && box.right <= innerWidth + 1
    return ok ? { text: fb.textContent?.trim(), w: Math.round(box.width), right: Math.round(box.right) } : null
  }), 5000)
  check('390px Home: Feedback button visible in top header inside viewport', !!homeInfo, JSON.stringify(homeInfo))
  const homeOver = await overflowOf(page)
  check('390px Home: zero horizontal overflow on all navigation containers', homeOver.length === 0, homeOver.join(', '))
  const touchCheck = await page.evaluate(() => {
    const bodyTa = getComputedStyle(document.body).touchAction
    const homeTa = getComputedStyle(document.querySelector('#homeview')).touchAction
    const rail = document.querySelector('#homeview .hv-rail')
    const railTa = rail ? getComputedStyle(rail).touchAction : null
    const ok = bodyTa !== 'pan-y' && homeTa !== 'pan-y' && (!railTa || (railTa.includes('pan-x') && railTa.includes('pan-y')))
    return { ok, bodyTa, homeTa, railTa }
  })
  check('390px Home: presence rail permits both pan-x and pan-y without ancestor touch-action lock', touchCheck.ok, JSON.stringify(touchCheck))
  await page.screenshot({ path: join(shot, '01-mobile-home-390.png') })

  // 2. Tap #mobfeedback -> dialog opens inside viewport above bottom tabs, screen-capture hidden on phone
  await page.click('#mobfeedback')
  const dlgInfo = await until(async () => await page.evaluate(() => {
    const dlg = document.querySelector('#fbmodal')
    if (!dlg || !dlg.open) return null
    const r = dlg.getBoundingClientRect()
    const tabs = document.querySelector('#mobiletabs')?.getBoundingClientRect()
    const buttons = [...dlg.querySelectorAll('.fb-tools button')].filter((b) => !b.hidden).map((b) => b.textContent?.trim())
    return {
      left: Math.round(r.left),
      right: Math.round(r.right),
      bottom: Math.round(r.bottom),
      tabsTop: tabs ? Math.round(tabs.top) : null,
      buttons,
      fits: r.left >= 0 && r.right <= innerWidth + 1 && (!tabs || r.bottom <= tabs.top + 1),
    }
  }), 3000)
  check('390px Feedback dialog opens above bottom tabs with zero clipping and hides desktop screen-capture', !!dlgInfo?.fits && !dlgInfo.buttons.some((b) => /captur/i.test(b ?? '')), JSON.stringify(dlgInfo))
  await page.screenshot({ path: join(shot, '02-mobile-feedback-390.png') })
  await page.keyboard.press('Escape')
  await until(async () => await page.evaluate(() => !document.querySelector('#fbmodal')?.open), 2000)

  // 3. Mobile Messages (390x844) + DM: Feedback visible, zero horizontal overflow
  await page.click('#mobtab-msgs')
  await until(async () => await page.evaluate(() => document.querySelector('#mobtab-msgs')?.classList.contains('on')), 3000)
  await wait(250)
  const msgsFb = await page.evaluate(() => {
    const fb = document.querySelector('#mobfeedback')
    const box = fb?.getBoundingClientRect()
    return !!fb && fb.checkVisibility({ checkVisibilityCSS: true }) && !!box && box.left >= 0 && box.right <= innerWidth + 1
  })
  check('390px Messages: Feedback button visible in top header', msgsFb)
  const msgsOver = await overflowOf(page)
  check('390px Messages: zero horizontal overflow', msgsOver.length === 0, msgsOver.join(', '))
  await page.screenshot({ path: join(shot, '03-mobile-messages-390.png') })

  // 4. Mobile Profile / Settings (390x844): Feedback visible, zero horizontal overflow
  await page.click('#mobtab-prof')
  await until(async () => await page.evaluate(() => document.querySelector('#mobtab-prof')?.classList.contains('on')), 3000)
  await wait(250)
  const profFb = await page.evaluate(() => {
    const fb = document.querySelector('#mobfeedback')
    const box = fb?.getBoundingClientRect()
    return !!fb && fb.checkVisibility({ checkVisibilityCSS: true }) && !!box && box.left >= 0 && box.right <= innerWidth + 1
  })
  check('390px Profile: Feedback button visible in top header', profFb)
  const profOver = await overflowOf(page)
  check('390px Profile: zero horizontal overflow', profOver.length === 0, profOver.join(', '))
  await page.screenshot({ path: join(shot, '04-mobile-profile-390.png') })

  // 5. Ultra-compact 360x740 viewport check on Home + Messages (label collapses cleanly, zero overflow)
  await page.setViewportSize({ width: 360, height: 740 })
  await page.click('#mobtab-home')
  await wait(300)
  const over360Home = await overflowOf(page)
  const fb360 = await page.evaluate(() => {
    const fb = document.querySelector('#mobfeedback')
    const box = fb?.getBoundingClientRect()
    return !!fb && fb.checkVisibility({ checkVisibilityCSS: true }) && !!box && box.left >= 0 && box.right <= innerWidth + 1
  })
  check('360px Home: Feedback button visible and zero overflow', fb360 && over360Home.length === 0, over360Home.join(', '))
  await page.click('#mobtab-msgs')
  await wait(250)
  const over360Msgs = await overflowOf(page)
  check('360px Messages: zero horizontal overflow', over360Msgs.length === 0, over360Msgs.join(', '))
  await page.click('#mobtab-prof')
  await wait(250)
  const over360Prof = await overflowOf(page)
  check('360px Profile/Settings: zero horizontal overflow or drift', over360Prof.length === 0, over360Prof.join(', '))

  // 6. Mobile Room (Voice + standalone Text) at 390x844: enter active voice room via voice banner, zero horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 })
  await r.talk(alice, 'Lobby')
  await until(async () => await page.evaluate(() => document.querySelector('#voicebanner')?.checkVisibility({ checkVisibilityCSS: true }) ?? false), 5000)
  // The arrow: the middle of the banner is the connection pill, which opens its own sheet.
  await page.click('#vb-return')
  await until(async () => await page.evaluate(() => document.querySelector('#roomstage')?.checkVisibility({ checkVisibilityCSS: true }) ?? false), 5000)
  const overRoomVocal = await overflowOf(page)
  check('390px Room Vocal: zero horizontal overflow', overRoomVocal.length === 0, overRoomVocal.join(', '))
  await page.evaluate(() => { for (const b of document.querySelectorAll('#toaststack button')) b.click() })
  await r.openChat(alice, 'Lobby')
  await wait(250)
  const overRoomChat = await overflowOf(page)
  check('390px Standalone Text Channel: zero horizontal overflow', overRoomChat.length === 0, overRoomChat.join(', '))
  await page.screenshot({ path: join(shot, '05-mobile-room-chat-390.png') })

  // 7. The same button on the other browsers: hidden on an iPhone that shares its screen, there on a computer, where it works.
  const captureShown = async (who, opener) => {
    await who.page.click(opener)
    await until(() => who.page.evaluate(() => !!document.querySelector('#fbmodal')?.open), 3000)
    const names = await who.page.locator('#fbmodal .fb-tools button').filter({ visible: true }).allTextContents()
    return { there: names.length >= 2, capture: names.some((name) => /captur/i.test(name)), names }
  }
  const carl = await r.person('Carl', { width: 390, height: 844 }, without('setCaptureHandleConfig'))
  const onIphone = await captureShown(carl, '#mobfeedback')
  check('iOS 27 (screen sharing, no proof of the page): no screen-capture button', onIphone.there && !onIphone.capture, JSON.stringify(onIphone.names))
  // Only a server that sends feedback on shows the button at the bottom of a computer's screen: this one does not.
  await bob.page.evaluate(() => { const button = document.querySelector('#sbfeedback'); button.hidden = false; button.style.display = '' })
  const onDesk = await captureShown(bob, '#sbfeedback')
  check('on a computer the screen-capture button is there', onDesk.capture, JSON.stringify(onDesk.names))

  check('no runtime page errors', alice.errors.length === 0, alice.errors.slice(0, 4).join(' | '))
} finally {
  await r.close()
}

console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
