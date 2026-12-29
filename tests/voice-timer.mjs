// End-to-end live voice channel & DM call timer verification across desktop (1440x900) and mobile (390x844).
// Verifies server-synced voiceStartedAt / startedAt, live 1s ticking, zero clipping, clean reset when empty,
// and captures optional screenshots when VOICE_TIMER_SHOTS_DIR is set.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startRooftop, until, wait } from './harness.mjs'

const TIMER_RE = /^(\d+:)?\d{2}:\d{2}$/
const toSec = (txt) => {
  const parts = String(txt ?? '').trim().split(':').map(Number)
  if (parts.some((n) => !Number.isFinite(n))) return -1
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  return -1
}

const shotsDir = process.env.VOICE_TIMER_SHOTS_DIR || ''
if (shotsDir) mkdirSync(shotsDir, { recursive: true })

const rooftop = await startRooftop()
let failed = false
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
  if (!ok) failed = true
}

try {
  const ana = await rooftop.person('Ana', { width: 1440, height: 900 })
  const bob = await rooftop.person('Bob', { width: 390, height: 844 })
  await rooftop.befriend(ana, bob)

  // Open hub server on desktop (Ana)
  await ana.page.click('#spacerail [data-space-slug="hub"]', { timeout: 5000 })
  await until(() => ana.page.isVisible('#contactbook .cb-room'))

  // Empty voice rooms show NO timer
  const emptyTimers = await ana.page.locator('#contactbook .cb-room-timer:visible').count()
  check('empty voice rooms hide timer', emptyTimers === 0, `found=${emptyTimers}`)

  // Ana joins voice room
  await rooftop.talk(ana)
  await until(() => ana.page.isVisible('.udock-timer'))
  // A server opens on its text room: the header with the timer is the voice room's.
  await ana.page.click('#contactbook .cb-room.live .cb-room-go')
  await until(() => ana.page.isVisible('#roomtimer'))

  const dockT0 = (await ana.page.locator('.udock-timer').first().textContent())?.trim() ?? ''
  const sideT0 = (await ana.page.locator('#contactbook .cb-room-timer').first().textContent())?.trim() ?? ''
  const headT0 = (await ana.page.locator('#roomtimer').textContent())?.trim() ?? ''
  check('desktop voice dock timer formats cleanly', TIMER_RE.test(dockT0), dockT0)
  check('sidebar voice channel timer formats cleanly', TIMER_RE.test(sideT0), sideT0)
  check('room header timer formats cleanly', TIMER_RE.test(headT0), headT0)

  // Wait 2.4s and confirm live 1s ticking without rebuilding the dock
  await wait(2400)
  const dockT1 = (await ana.page.locator('.udock-timer').first().textContent())?.trim() ?? ''
  const sideT1 = (await ana.page.locator('#contactbook .cb-room-timer').first().textContent())?.trim() ?? ''
  const headT1 = (await ana.page.locator('#roomtimer').textContent())?.trim() ?? ''
  check('voice dock timer ticks forward', toSec(dockT1) >= toSec(dockT0) + 2, `${dockT0} -> ${dockT1}`)
  check('sidebar timer ticks forward', toSec(sideT1) >= toSec(sideT0) + 2, `${sideT0} -> ${sideT1}`)
  check('room header timer ticks forward', toSec(headT1) >= toSec(headT0) + 2, `${headT0} -> ${headT1}`)

  // Regression guard: opening Settings hides all timer hosts, closing Settings must resume 1s ticking
  await ana.page.click('.udock-gear')
  await wait(1500)
  await ana.page.keyboard.press('Escape')
  await until(() => ana.page.isVisible('.udock-timer'))
  const dockAfterHide0 = (await ana.page.locator('.udock-timer').first().textContent())?.trim() ?? ''
  await wait(2200)
  const dockAfterHide1 = (await ana.page.locator('.udock-timer').first().textContent())?.trim() ?? ''
  check('timer resumes ticking cleanly after hiding/reopening Settings', toSec(dockAfterHide1) >= toSec(dockAfterHide0) + 2, `${dockAfterHide0} -> ${dockAfterHide1}`)

  // Layout containment: timer in dock & sidebar must never clip or overflow its container
  const geom = await ana.page.evaluate(() => {
    const dock = document.querySelector('.udock-voice')?.getBoundingClientRect()
    const dTimer = document.querySelector('.udock-timer')?.getBoundingClientRect()
    const row = document.querySelector('#contactbook .cb-room.live')?.getBoundingClientRect()
    const sTimer = document.querySelector('#contactbook .cb-room.live .cb-room-timer')?.getBoundingClientRect()
    return {
      dockOk: Boolean(dock && dTimer && dTimer.width >= 24 && dTimer.right <= dock.right + 1 && dTimer.left >= dock.left - 1),
      rowOk: Boolean(row && sTimer && sTimer.width >= 24 && sTimer.right <= row.right + 1 && sTimer.left >= row.left - 1),
    }
  })
  check('voice dock timer fits inside voice card without clipping', geom.dockOk)
  check('sidebar voice channel timer fits inside room row without clipping', geom.rowOk)

  if (shotsDir) await ana.page.screenshot({ path: join(shotsDir, 'desktop-voice-room.png') })

  // Connection info popover also shows live timer
  await ana.page.click('.udock-conn-btn')
  await until(() => ana.page.isVisible('.conninfo-pop .ci-timer'))
  const ciT = (await ana.page.locator('.conninfo-pop .ci-timer').textContent())?.trim() ?? ''
  check('connection info popover displays live timer', TIMER_RE.test(ciT) && toSec(ciT) >= 2, ciT)
  if (shotsDir) await ana.page.screenshot({ path: join(shotsDir, 'desktop-conninfo.png') })
  await ana.page.keyboard.press('Escape')

  // Mobile user (Bob) sees Ana's synced server timer before joining, then joins mid-session
  await bob.page.click('#mobtab-servers')
  await until(() => bob.page.isVisible('#people .room:not(.text-only) .rtimer'))
  if (shotsDir) await bob.page.screenshot({ path: join(shotsDir, 'mobile-servers-list.png') })
  const mobRoomT = (await bob.page.locator('#people .room:not(.text-only) .rtimer').first().textContent())?.trim() ?? ''
  check('mobile room list shows server-synced timer before joining', TIMER_RE.test(mobRoomT) && toSec(mobRoomT) >= 2, mobRoomT)

  await rooftop.talk(bob)
  await until(() => bob.page.isVisible('#roomtimer'))
  const bobHeadT = (await bob.page.locator('#roomtimer').textContent())?.trim() ?? ''
  check('mid-session joiner inherits original room timer (not reset to 00:00)', toSec(bobHeadT) >= 2, bobHeadT)

  // Mobile switches away to Messages -> live voice banner shows timer cleanly
  if (await bob.page.isVisible('#roomback')) await bob.page.click('#roomback')
  await bob.page.click('#mobtab-msgs')
  await until(() => bob.page.isVisible('#voicebanner .vb-timer'))
  const vbT = (await bob.page.locator('#voicebanner .vb-timer').textContent())?.trim() ?? ''
  check('mobile voice banner shows live timer', TIMER_RE.test(vbT) && toSec(vbT) >= 2, vbT)
  if (shotsDir) await bob.page.screenshot({ path: join(shotsDir, 'mobile-voice-banner.png') })

  // Both leave voice -> empty room timer clears completely
  await ana.page.evaluate(() => window.__rooftop.voice.leave())
  await bob.page.evaluate(() => window.__rooftop.voice.leave())
  const cleared = await until(
    () => ana.page.evaluate(() => document.querySelectorAll('#contactbook .cb-room-timer, .udock-timer').length === 0),
    6000,
  )
  check('timers clear cleanly once everyone leaves voice', !!cleared)

  // DM call between Ana and Bob via the real Appeler button shows live timer in callstrip, DM row, and voice dock
  await ana.page.click('#spacerail .sr-dm')
  await until(() => ana.page.isVisible(`#contactbook [data-friend="${bob.id}"]`))
  await ana.page.click(`#contactbook [data-friend="${bob.id}"]`)
  await ana.page.click('#call')
  await until(async () => (await ana.page.isVisible('#callstrip .callstrip-timer')) && (await ana.page.isVisible('.udock-timer')))
  const dmT0 = (await ana.page.locator('#callstrip .callstrip-timer').textContent())?.trim() ?? ''
  const dmRowT0 = (await ana.page.locator(`#contactbook [data-friend="${bob.id}"] .cb-call-timer`).textContent())?.trim() ?? ''
  const dmDockT0 = (await ana.page.locator('.udock-timer').first().textContent())?.trim() ?? ''
  check('DM call strip displays live timer', TIMER_RE.test(dmT0), dmT0)
  check('DM sidebar row displays live call timer', TIMER_RE.test(dmRowT0), dmRowT0)
  check('DM voice dock displays live call timer', TIMER_RE.test(dmDockT0), dmDockT0)
  await wait(2200)
  const dmT1 = (await ana.page.locator('#callstrip .callstrip-timer').textContent())?.trim() ?? ''
  check('DM call strip timer ticks forward', toSec(dmT1) >= toSec(dmT0) + 1, `${dmT0} -> ${dmT1}`)
  if (shotsDir) await ana.page.screenshot({ path: join(shotsDir, 'desktop-dm-call.png') })

  await ana.page.click('.udock-leave')
  const zeroLeaked = await until(
    () => ana.page.evaluate(() => document.querySelectorAll('[data-vtimer-since]').length === 0),
    6000,
  )
  const leaked = !zeroLeaked
    ? await ana.page.evaluate(() => [...document.querySelectorAll('[data-vtimer-since]')].map((e) => `${e.tagName}.${e.className}#${e.id} parent=${e.parentElement?.className}#${e.parentElement?.id} hidden=${e.hidden}`))
    : []
  check('zero leaked timer nodes remain after DM call ends', !!zeroLeaked, leaked.join(', '))

  check('no page errors on desktop', ana.errors.length === 0, ana.errors.slice(0, 3).join(' | '))
  check('no page errors on mobile', bob.errors.length === 0, bob.errors.slice(0, 3).join(' | '))
} catch (error) {
  failed = true
  console.error(error)
} finally {
  await rooftop.close()
}
process.exit(failed ? 1 : 0)
