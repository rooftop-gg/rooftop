// Playwright E2E guardrails for:
// 1. Multi-page jump-to-message accuracy & viewport centering (channel reply + DM reply, with stability check).
// 2. Multi-row message reactions unclipped under messages (Desktop 1440px, 1.25x font scale, Mobile 390x844).
// 3. Reaction hover bar / context menu / emoji board reliably dismissing after reacting (Desktop & Mobile).
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startRooftop, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shots = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'chat-jump-reactions')
mkdirSync(shots, { recursive: true })

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(`${name}: ${detail}`)
}

const openDm = async (who, other) => {
  if (!(await who.page.isVisible('#contactbook .cb-friend-go').catch(() => false))) {
    await who.page.click('#spacerail .sr-dm')
    await until(() => who.page.isVisible('#contactbook .cb-friend-go'), 8000)
  }
  await who.page.locator('#contactbook .cb-friend-go', { hasText: other.name }).first().click()
  await until(() => who.page.isVisible('#sayinput'), 8000)
}

const measureLineInViewport = (page, id) => page.evaluate((msgId) => {
  const box = document.querySelector('#lines')
  const line = box?.querySelector(`p[data-message="${msgId}"]`)
  if (!box || !line) return { found: false }
  const b = box.getBoundingClientRect()
  const r = line.getBoundingClientRect()
  const visibleTop = Math.max(r.top, b.top)
  const visibleBottom = Math.min(r.bottom, b.bottom)
  const visibleH = Math.max(0, visibleBottom - visibleTop)
  const targetMid = r.top + r.height / 2
  const boxMid = b.top + b.height / 2
  const centerDelta = Math.abs(targetMid - boxMid)
  const settled = r.height <= b.height
    ? (r.top >= b.top - 2 && r.bottom <= b.bottom + 2 && centerDelta <= Math.max(b.height * 0.25, 48))
    : (visibleH >= b.height * 0.6)
  return {
    found: true,
    settled,
    top: Math.round(r.top - b.top),
    bottom: Math.round(r.bottom - b.top),
    lineH: Math.round(r.height),
    boxH: Math.round(b.height),
    centerDelta: Math.round(centerDelta),
    scrollTop: Math.round(box.scrollTop),
    scrollHeight: Math.round(box.scrollHeight),
  }
}, id)

const measureReactionsContainment = (page, msgId) => page.evaluate((id) => {
  const box = document.querySelector('#lines')
  const line = box?.querySelector(`p[data-message="${id}"]`)
  if (!box || !line) return { ok: false, reason: 'missing-line' }
  const b = box.getBoundingClientRect()
  const p = line.getBoundingClientRect()
  const pills = [...line.querySelectorAll('.reacts .react')]
  if (!pills.length) return { ok: false, reason: 'no-pills' }
  const bad = []
  const rowTops = new Set()
  for (const pill of pills) {
    const r = pill.getBoundingClientRect()
    rowTops.add(Math.round(r.top / 4) * 4)
    const issue = []
    if (r.height < 25.5) issue.push(`h=${r.height.toFixed(1)}`)
    if (r.top < p.top - 1.5) issue.push(`top-clip=${(p.top - r.top).toFixed(1)}`)
    if (r.bottom > p.bottom + 1.5) issue.push(`bottom-clip=${(r.bottom - p.bottom).toFixed(1)}`)
    if (r.left < p.left - 1.5) issue.push(`left-clip=${(p.left - r.left).toFixed(1)}`)
    if (r.right > p.right + 1.5) issue.push(`right-clip=${(r.right - p.right).toFixed(1)}`)
    if (r.bottom > b.bottom + 2) issue.push(`viewport-bottom-clip=${(r.bottom - b.bottom).toFixed(1)}`)
    if (issue.length) bad.push({ emoji: pill.dataset.react, issue })
  }
  const overflowX = document.documentElement.scrollWidth > window.innerWidth + 1
  return {
    ok: bad.length === 0 && !overflowX,
    count: pills.length,
    rows: rowTops.size,
    overflowX,
    pBottom: Math.round(p.bottom),
    boxBottom: Math.round(b.bottom),
    bad,
  }
}, msgId)

const r = await startRooftop({ serverEnv: { ROOFTOP_SAFETY_DISABLED: '1' } })
try {
  const ada = await r.person('Ada', { width: 1440, height: 820 })
  const ben = await r.person('Ben', { width: 1440, height: 820 })
  const mika = await r.person('Mika', { width: 390, height: 844, hasTouch: true })
  await r.befriend(ada, ben)
  await wait(250)

  // =========================================================================
  // 1. CHANNEL MULTI-PAGE REPLY JUMP + VIEWPORT CENTERING GUARDRAIL
  // =========================================================================
  await r.openChat(ada, 'Lobby')
  await r.openChat(ben, 'Lobby')
  const lobbyId = await ben.page.evaluate(() => window.__rooftop.net.channels.find((c) => c.kind === 'text' && c.name === 'Lobby')?.id)
  check('Lobby channel found', !!lobbyId, String(lobbyId))

  // Seed 20 messages BEFORE the target so around-slice has real scroll room above & below.
  for (let i = 1; i <= 20; i++) {
    await ben.page.evaluate(([ch, txt]) => window.__rooftop.net.say(ch, txt), [lobbyId, `Avant cible canal ${i}`])
    await wait(110)
  }
  await ben.page.evaluate(([ch]) => {
    window.__rooftop.net.say(ch, 'Cible canal ligne 1\nCible canal ligne 2\nCible canal ligne 3')
  }, [lobbyId])
  const chTargetId = await until(() => ada.page.evaluate(() => {
    const p = [...document.querySelectorAll('#lines > p[data-message]')].find((el) => (el.querySelector('.msgtext')?.textContent ?? '').includes('Cible canal ligne 1'))
    return p ? Number(p.dataset.message) : null
  }), 10_000)
  check('channel target message received', !!chTargetId && chTargetId >= 20, String(chTargetId))

  // Seed 60 variable-height messages AFTER target so chTargetId falls off the 50-message latest page.
  for (let i = 1; i <= 60; i++) {
    const body = i % 5 === 0 ? `Message canal ${i}\nDeuxième ligne pour tester les hauteurs variables\nTroisième ligne` : `Message canal ${i}`
    await ben.page.evaluate(([ch, txt]) => window.__rooftop.net.say(ch, txt), [lobbyId, body])
    await wait(110)
  }
  await ben.page.evaluate(([ch, rep]) => window.__rooftop.net.say(ch, 'Voici la réponse vers la cible ancienne', undefined, rep), [lobbyId, chTargetId])
  await until(() => ada.page.evaluate(() => [...document.querySelectorAll('#lines > p[data-message]')].some((el) => (el.textContent ?? '').includes('Voici la réponse vers la cible ancienne'))), 15_000)

  // Reload Ada fresh so only the latest 50-message page is loaded (target NOT in DOM).
  await ada.page.goto(`${r.accounts.url}/app/?e2e=1`)
  await until(() => ada.page.evaluate(() => window.__rooftop.net.status === 'online' && !!window.__rooftop.home.me), 15_000)
  await r.openChat(ada, 'Lobby')
  await until(() => ada.page.evaluate(() => [...document.querySelectorAll('#lines > p[data-message]')].some((el) => (el.textContent ?? '').includes('Voici la réponse vers la cible ancienne'))), 10_000)
  const targetBeforeJump = await ada.page.evaluate((id) => !!document.querySelector(`#lines > p[data-message="${id}"]`), chTargetId)
  check('channel target is off the latest page before jump', !targetBeforeJump)

  // Click the reply quote on the latest message.
  await ada.page.locator('#lines > p[data-message]:last-of-type .replyref').click()
  const chSettled = await until(async () => {
    const m = await measureLineInViewport(ada.page, chTargetId)
    return m.found && m.settled ? m : null
  }, 10_000)
  check('channel reply jump loads around page and centers target in viewport', !!chSettled, JSON.stringify(chSettled ?? await measureLineInViewport(ada.page, chTargetId)))

  // Guardrail: must stay centered after settle window (no snap back to bottom or drift).
  await wait(700)
  const chAfterWait = await measureLineInViewport(ada.page, chTargetId)
  check('channel jump stays centered after 700ms (no drift / no snap back)', chAfterWait.found && chAfterWait.settled, JSON.stringify(chAfterWait))
  await ada.page.screenshot({ path: join(shots, '01-channel-jump-centered.png') })

  const jumpBtnVisible = await until(() => ada.page.evaluate(() => {
    const btn = document.querySelector('.jump-bottom-wrap:not(.new-wrap):not([hidden]) .jump-bottom')
    return btn ? btn.textContent?.trim() : null
  }), 5000)
  check('channel jump-to-present button shown', !!jumpBtnVisible, String(jumpBtnVisible))
  await ada.page.click('.jump-bottom-wrap:not(.new-wrap) .jump-bottom')
  const backAtLatestCh = await until(() => ada.page.evaluate(() => [...document.querySelectorAll('#lines > p[data-message]')].some((el) => (el.textContent ?? '').includes('Voici la réponse vers la cible ancienne'))), 10_000)
  check('channel jump-to-present returns to latest message', !!backAtLatestCh)

  // =========================================================================
  // 2. DM MULTI-PAGE REPLY JUMP + VIEWPORT CENTERING GUARDRAIL
  // =========================================================================
  // Seed 20 DM notes BEFORE target so around-slice has real scroll room above & below.
  for (let i = 1; i <= 20; i++) {
    await ben.page.evaluate(([to, t]) => window.__rooftop.home.say(to, t), [ada.id, `Avant cible DM ${i}`])
    await wait(35)
  }
  await ben.page.evaluate((to) => window.__rooftop.home.say(to, 'Cible DM ligne 1\nCible DM ligne 2'), ada.id)
  const dmTargetId = await until(() => ben.page.evaluate((to) => {
    const n = window.__rooftop.home.talk(to).notes.find((one) => one.text.includes('Cible DM ligne 1'))
    return n?.id ?? null
  }, ada.id), 10_000)
  check('DM target note created', !!dmTargetId && dmTargetId >= 20, String(dmTargetId))

  // Seed 58 DM notes AFTER target (paced to stay inside Home's 10/s token bucket).
  for (let i = 1; i <= 58; i++) {
    const txt = i % 6 === 0 ? `Note DM ${i}\nDeuxième ligne DM` : `Note DM ${i}`
    await ben.page.evaluate(([to, t]) => window.__rooftop.home.say(to, t), [ada.id, txt])
    await wait(115)
  }
  await ben.page.evaluate(([to, rep]) => window.__rooftop.home.say(to, 'Réponse DM vers la cible ancienne', undefined, rep), [ada.id, dmTargetId])
  await until(() => ben.page.evaluate((to) => window.__rooftop.home.talk(to).notes.some((n) => n.text.includes('Réponse DM vers la cible ancienne')), ada.id), 15_000)

  // Reload Ada fresh, open Ben's DM, verify dmTarget is not on latest page, then click its reply quote.
  await ada.page.goto(`${r.accounts.url}/app/?e2e=1`)
  await until(() => ada.page.evaluate(() => window.__rooftop.net.status === 'online' && !!window.__rooftop.home.me), 15_000)
  await openDm(ada, ben)
  await until(() => ada.page.evaluate(() => [...document.querySelectorAll('#lines > p[data-message]')].some((el) => (el.textContent ?? '').includes('Réponse DM vers la cible ancienne'))), 10_000)
  const dmTargetBefore = await ada.page.evaluate((id) => !!document.querySelector(`#lines > p[data-message="${id}"]`), dmTargetId)
  check('DM target note is off the latest page before jump', !dmTargetBefore)

  await ada.page.locator('#lines > p[data-message]:last-of-type .replyref').click()
  const dmSettled = await until(async () => {
    const m = await measureLineInViewport(ada.page, dmTargetId)
    return m.found && m.settled ? m : null
  }, 10_000)
  check('DM reply jump loads around page and centers target in viewport', !!dmSettled, JSON.stringify(dmSettled ?? await measureLineInViewport(ada.page, dmTargetId)))

  await wait(700)
  const dmAfterWait = await measureLineInViewport(ada.page, dmTargetId)
  check('DM jump stays centered after 700ms (no drift / no snap back)', dmAfterWait.found && dmAfterWait.settled, JSON.stringify(dmAfterWait))
  await ada.page.screenshot({ path: join(shots, '02-dm-jump-centered.png') })

  const dmJumpBtn = await until(() => ada.page.evaluate(() => {
    const btn = document.querySelector('.jump-bottom-wrap:not(.new-wrap):not([hidden]) .jump-bottom')
    return btn ? btn.textContent?.trim() : null
  }), 5000)
  check('DM jump-to-present button shown', !!dmJumpBtn, String(dmJumpBtn))
  await ada.page.click('.jump-bottom-wrap:not(.new-wrap) .jump-bottom')
  const backAtLatestDm = await until(() => ada.page.evaluate(() => [...document.querySelectorAll('#lines > p[data-message]')].some((el) => (el.textContent ?? '').includes('Réponse DM vers la cible ancienne'))), 10_000)
  check('DM jump-to-present returns to latest note', !!backAtLatestDm)

  // =========================================================================
  // 3. MULTI-ROW REACTIONS UNCLIPPED (DESKTOP 1440, 1.25X SCALE, MOBILE 390)
  // =========================================================================
  await r.openChat(ada, 'Lobby')
  await r.openChat(mika, 'Lobby')
  await ben.page.evaluate(([ch]) => window.__rooftop.net.say(ch, 'Message final avec 12 réactions pour vérifier la coupe'), [lobbyId])
  const lastMsgId = await until(() => ada.page.evaluate(() => {
    const p = [...document.querySelectorAll('#lines > p[data-message]')].find((el) => (el.querySelector('.msgtext')?.textContent ?? '').includes('Message final avec 12 réactions'))
    return p ? Number(p.dataset.message) : null
  }), 10_000)
  check('last message for reaction wrap test received', !!lastMsgId, String(lastMsgId))

  const emojis = ['👍', '❤️', '😂', '🔥', '🎉', '🚀', '👀', '💯', '🙌', '⚡', '🎯', '🧠']
  for (const e of emojis) {
    await ben.page.evaluate(([id, emoji]) => window.__rooftop.net.send({ t: 'react', message: id, emoji }), [lastMsgId, e])
    await wait(30)
  }
  await until(() => ada.page.evaluate((id) => document.querySelectorAll(`#lines > p[data-message="${id}"] .reacts .react[data-react]`).length === 12, lastMsgId), 10_000)
  await until(() => mika.page.evaluate((id) => document.querySelectorAll(`#lines > p[data-message="${id}"] .reacts .react[data-react]`).length === 12, lastMsgId), 10_000)

  // Scroll both Desktop and Mobile to bottom and verify zero clipping.
  await ada.page.evaluate(() => { const b = document.querySelector('#lines'); if (b) b.scrollTop = b.scrollHeight })
  await wait(200)
  const deskReact1 = await measureReactionsContainment(ada.page, lastMsgId)
  check('Desktop 1440 (1.0x): 12 reactions unclipped inside message & viewport', deskReact1.ok, JSON.stringify(deskReact1))
  await ada.page.screenshot({ path: join(shots, '03-desktop-reactions-1440.png') })

  await ada.page.evaluate(() => {
    document.documentElement.style.setProperty('--font-scale', '1.25')
    const b = document.querySelector('#lines')
    if (b) b.scrollTop = b.scrollHeight
  })
  await wait(250)
  const deskReact125 = await measureReactionsContainment(ada.page, lastMsgId)
  check('Desktop 1440 (1.25x font-scale): 12 reactions unclipped', deskReact125.ok, JSON.stringify(deskReact125))
  await ada.page.screenshot({ path: join(shots, '04-desktop-reactions-scale125.png') })
  await ada.page.evaluate(() => document.documentElement.style.removeProperty('--font-scale'))

  await mika.page.evaluate(() => { const b = document.querySelector('#lines'); if (b) b.scrollTop = b.scrollHeight })
  await wait(250)
  const mobReact = await measureReactionsContainment(mika.page, lastMsgId)
  check('Mobile 390x844: 12 multi-row reactions unclipped & zero overflow', mobReact.ok && mobReact.rows >= 2, JSON.stringify(mobReact))
  await mika.page.screenshot({ path: join(shots, '05-mobile-reactions-390.png') })

  // =========================================================================
  // 4. REACTION MENU / HOVER BAR / EMOJI BOARD DISMISSAL AFTER REACTING
  // =========================================================================
  // Desktop quick-react on hover bar (.linebar)
  const targetLineSel = `#lines > p[data-message="${lastMsgId}"]`
  await ada.page.locator(targetLineSel).hover()
  await until(() => ada.page.evaluate(() => !document.querySelector('.linebar')?.hidden), 5000)
  await ada.page.locator('.linebar [data-quick]').first().click()
  await wait(150)
  const afterQuickDesk = await ada.page.evaluate(() => {
    const gone = (sel) => { const el = document.querySelector(sel); return !el || el.hidden || !el.checkVisibility() }
    return { barHidden: gone('.linebar'), boardHidden: gone('#board') }
  })
  check('Desktop hover quick-react dismisses .linebar and #board', afterQuickDesk.barHidden && afterQuickDesk.boardHidden, JSON.stringify(afterQuickDesk))

  // Moving pointer to another message and back restores hover bar cleanly (dismiss guard never sticks).
  await ada.page.locator('#lines > p[data-message]').nth(-3).hover()
  await until(() => ada.page.evaluate(() => { const el = document.querySelector('.linebar'); return !!el && !el.hidden && el.checkVisibility() }), 5000)
  // Desktop full emoji picker (#board) from hover bar (+)
  await ada.page.locator(targetLineSel).hover()
  await until(() => ada.page.evaluate(() => { const el = document.querySelector('.linebar'); return !!el && !el.hidden && el.checkVisibility() }), 5000)
  await ada.page.locator('.linebar [data-react-add]').click()
  await until(() => ada.page.evaluate(() => !document.querySelector('#board')?.hidden && document.querySelectorAll('#boardbody [data-emoji]').length > 0), 5000)
  await ada.page.locator('#boardbody [data-emoji]').first().click()
  await wait(150)
  const afterBoardDesk = await ada.page.evaluate(() => {
    const gone = (sel) => { const el = document.querySelector(sel); return !el || el.hidden || !el.checkVisibility() }
    return { barHidden: gone('.linebar'), boardHidden: gone('#board'), menuHidden: gone('#menu') }
  })
  check('Desktop emoji board pick dismisses #board, .linebar, and #menu', afterBoardDesk.barHidden && afterBoardDesk.boardHidden && afterBoardDesk.menuHidden, JSON.stringify(afterBoardDesk))

  // Mobile context menu (#menu) quick-react dismiss
  await mika.page.locator(targetLineSel).click({ button: 'right' })
  await until(() => mika.page.evaluate(() => !document.querySelector('#menu')?.hidden && document.querySelectorAll('#menu .menu-emoji:not(.menu-emoji-more)').length > 0), 5000)
  await mika.page.locator('#menu .menu-emoji:not(.menu-emoji-more)').first().click()
  await wait(150)
  const afterMobQuick = await mika.page.evaluate(() => ({
    menuHidden: Boolean(document.querySelector('#menu')?.hidden),
    boardHidden: Boolean(document.querySelector('#board')?.hidden),
  }))
  check('Mobile menu quick-react dismisses #menu immediately', afterMobQuick.menuHidden && afterMobQuick.boardHidden, JSON.stringify(afterMobQuick))

  // Mobile context menu -> "+" -> emoji board pick dismiss
  await mika.page.locator(targetLineSel).click({ button: 'right' })
  await until(() => mika.page.evaluate(() => !document.querySelector('#menu')?.hidden && !!document.querySelector('#menu .menu-emoji-more')), 5000)
  await mika.page.locator('#menu .menu-emoji-more').click()
  await until(() => mika.page.evaluate(() => !document.querySelector('#board')?.hidden && document.querySelectorAll('#boardbody [data-emoji]').length > 0), 5000)
  await mika.page.locator('#boardbody [data-emoji]').first().click()
  await wait(150)
  const afterMobBoard = await mika.page.evaluate(() => ({
    menuHidden: Boolean(document.querySelector('#menu')?.hidden),
    boardHidden: Boolean(document.querySelector('#board')?.hidden),
  }))
  check('Mobile emoji board pick dismisses #board and #menu immediately', afterMobBoard.menuHidden && afterMobBoard.boardHidden, JSON.stringify(afterMobBoard))

  const allErrors = [...ada.errors, ...ben.errors, ...mika.errors]
  check('zero browser console/page errors', allErrors.length === 0, JSON.stringify(allErrors))
} finally {
  await r.close()
}

if (failures.length) {
  console.error(`\nFAILED (${failures.length}):\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('\nALL chat-jump-reactions E2E guardrails passed!')
