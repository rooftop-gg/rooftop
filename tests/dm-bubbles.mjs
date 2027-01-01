// Private messages in bubbles (clients/web/app/chat/dm-dock.ts): a bubble per conversation in place of the message card,
// a pile that stays inside the window and scrolls, two small windows at most on a computer, a closed window keeps its
// bubble; on a phone the panel from the bottom, its faces, swiped down to close. Chromium without GPU, nothing
// real reached. Build first: node tools/build-web.mjs web && bun tools/build-server.ts
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startRooftop, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shots = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'dm-bubbles')
mkdirSync(shots, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const dock = (page) => page.evaluate(() => {
  const pile = document.querySelector('#dmdock .dmd-pile')
  const box = pile?.getBoundingClientRect()
  return {
    bubbles: [...document.querySelectorAll('#dmdock .dmd-bubble')].map((one) => one.title),
    open: [...document.querySelectorAll('#dmdock .dmd-win')].filter((one) => one.checkVisibility()).map((one) => one.getAttribute('aria-label')),
    pile: box ? { top: Math.round(box.top), bottom: Math.round(box.bottom), scroll: pile.scrollTop, scrollHeight: pile.scrollHeight, height: pile.clientHeight } : null,
    sheet: !!document.querySelector('#dmdock .dmd-sheet')?.checkVisibility(),
    faces: [...document.querySelectorAll('#dmdock .dmd-pick:not(.dmd-all) .dmd-pick-name')].map((one) => one.textContent),
    cards: document.querySelectorAll('.toast-card.msg-toast').length,
    height: innerHeight,
  }
})

const r = await startRooftop()
try {
  const ada = await r.person('Ada', { width: 1280, height: 800 })
  const names = ['Ben', 'Cyd', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal', 'Ivy']
  const friends = []
  for (const name of names) {
    const one = await r.person(name, { width: 800, height: 600 })
    await r.befriend(one, ada)
    friends.push(one)
  }
  // A short window: eight bubbles do not fit in it.
  await ada.page.setViewportSize({ width: 1280, height: 420 })
  for (const one of friends) {
    await one.page.evaluate((id) => window.__rooftop.home.say(id, "salut, c'est moi"), ada.id)
    await wait(150)
  }
  let seen = await until(async () => { const d = await dock(ada.page); return d.bubbles.length === names.length ? d : null }, 10_000)
  seen ??= await dock(ada.page)
  check('a bubble for each friend who wrote', seen.bubbles.length === names.length, JSON.stringify(seen.bubbles))
  check('no message card besides the bubble', seen.cards === 0, String(seen.cards))
  check('too many bubbles: the pile stays inside the window', !!seen.pile && seen.pile.top >= 0 && seen.pile.bottom <= seen.height, JSON.stringify(seen.pile))
  check('too many bubbles: the pile scrolls', !!seen.pile && seen.pile.scrollHeight > seen.pile.height, JSON.stringify(seen.pile))
  check('the pile starts at its newest bubble, at the bottom', !!seen.pile && seen.pile.scroll >= seen.pile.scrollHeight - seen.pile.height - 2, JSON.stringify(seen.pile))
  const pileBox = await ada.page.locator('#dmdock .dmd-pile').boundingBox()
  await ada.page.mouse.move(pileBox.x + pileBox.width / 2, pileBox.y + pileBox.height / 2)
  await ada.page.mouse.wheel(0, -400)
  await wait(400)
  const scrolled = await dock(ada.page)
  check('the wheel scrolls the pile up', scrolled.pile.scroll < seen.pile.scroll, `${seen.pile.scroll} → ${scrolled.pile.scroll}`)
  await ada.page.screenshot({ path: join(shots, '01-pile-scrolls.png') })

  // A computer: two windows at most, the oldest folds back into its bubble.
  await ada.page.setViewportSize({ width: 1280, height: 800 })
  await wait(400)
  for (const name of ['Ben', 'Cyd', 'Dee']) { await ada.page.click(`#dmdock .dmd-bubble[title="${name}"]`); await wait(300) }
  const two = await dock(ada.page)
  check('two windows at most: the third opened folds the oldest', JSON.stringify(two.open) === '["Cyd","Dee"]', JSON.stringify(two.open))
  check('the folded one keeps its bubble', two.bubbles.includes('Ben'), JSON.stringify(two.bubbles))
  const above = await ada.page.evaluate(() => {
    const box = document.querySelector('#dmdock .dmd-win')?.getBoundingClientRect()
    const dock = document.querySelector('#dmdock')?.getBoundingClientRect()
    if (!box || !dock || box.top - dock.top < 20) return null
    return !document.elementFromPoint(box.left + box.width / 2, dock.top + 5)?.closest('#dmdock')
  })
  check('the empty height above the windows leaves the page clickable', above === true, String(above))
  // Written in a window, read by the friend.
  await ada.page.fill('#dmdock .dmd-win[aria-label="Dee"] .say-input', 'oui je viens')
  await ada.page.press('#dmdock .dmd-win[aria-label="Dee"] .say-input', 'Enter')
  const dee = friends[2]
  check('a line written in the window reaches the friend', !!(await until(() => dee.page.evaluate((id) => window.__rooftop.home.talk(id).notes.some((n) => n.text === 'oui je viens'), ada.id), 8000)))
  check('the window shows the friend\'s line', !!(await until(() => ada.page.evaluate(() => [...document.querySelectorAll('#dmdock .dmd-win[aria-label="Dee"] .lines > p[data-message]')].some((l) => /c'est moi/.test(l.textContent ?? '')) || null), 5000)))
  // Iso check: 1-on-1 bubble uses the exact same `.dm-bubbles .lines > p.dm-mine / p.dm-theirs > .bub` component and `--dm-mine-bg` surface as Messages.
  // Receipt by the peer may precede the sender replacing the pending row with its acknowledged message.
  await ada.page.locator('#dmdock .dmd-win[aria-label="Dee"] p.dm-mine[data-message]').first().waitFor({ state: 'attached' })
  const iso = await ada.page.evaluate(() => {
    const lines = document.querySelector('#dmdock .dmd-win[aria-label="Dee"] .lines')
    const mine = lines?.querySelector('p.dm-mine[data-message]')
    const theirs = lines?.querySelector('p.dm-theirs[data-message]')
    if (!lines || !mine || !theirs) return null
    const probe = document.createElement('div')
    probe.style.background = 'var(--dm-mine-bg)'
    document.body.append(probe)
    const refBg = getComputedStyle(probe).backgroundColor
    probe.remove()
    const mineBg = getComputedStyle(mine.querySelector(':scope > .bub')).backgroundColor
    const theirsPadL = parseFloat(getComputedStyle(theirs).paddingLeft)
    const openTheirs = lines.querySelector('p.dm-theirs.opens[data-message]')
    const openFace = openTheirs?.querySelector(':scope > .face')
    const faceOutside = openTheirs && openFace
      ? openFace.getBoundingClientRect().right <= openTheirs.getBoundingClientRect().left + 1
      : false
    return {
      hasDmBubbles: !!lines.closest('.dm-bubbles'),
      mineBgMatches: mineBg === refBg,
      theirsPadL,
      faceOutside,
      noLegacyDmdLine: !lines.querySelector('.dmd-line, .dmd-msg'),
    }
  })
  check('bubble messages are iso with Messages component and styles', !!iso && iso.hasDmBubbles && iso.mineBgMatches && iso.theirsPadL <= 15 && iso.faceOutside && iso.noLegacyDmdLine, JSON.stringify(iso))
  // Hover actions + reply inside the bubble work without leaving the current view.
  await ada.page.locator('#dmdock .dmd-win[aria-label="Dee"] .lines > p.dm-theirs[data-message]').first().hover()
  await ada.page.locator('#dmdock .dmd-win[aria-label="Dee"] .linebar [data-reply]').click()
  check('reply bar opens inside the bubble without leaving the view', await ada.page.locator('#dmdock .dmd-win[aria-label="Dee"] .replybar').isVisible())
  await ada.page.fill('#dmdock .dmd-win[aria-label="Dee"] .say-input', 'reponse dans la bulle')
  await ada.page.press('#dmdock .dmd-win[aria-label="Dee"] .say-input', 'Enter')
  check('replied message shows canonical replyref inside the bubble', !!(await until(() => ada.page.evaluate(() => !!document.querySelector('#dmdock .dmd-win[aria-label="Dee"] .lines > p.dm-mine .replyref')), 5000)))
  // Scrolled up in an open window, what comes is not read; scrolled back down, it is.
  const deeLines = '#dmdock .dmd-win[aria-label="Dee"] .lines'
  for (let i = 0; i < 25; i++) { await dee.page.evaluate((id) => window.__rooftop.home.say(id, 'une ligne de plus'), ada.id); await wait(40) }
  await until(() => ada.page.evaluate((sel) => (document.querySelector(sel)?.children.length ?? 0) > 20 || null, deeLines), 8000)
  await wait(500)
  await ada.page.evaluate((sel) => { document.querySelector(sel).scrollTop = 0 }, deeLines)
  await wait(300)
  await dee.page.evaluate((id) => window.__rooftop.home.say(id, 'pas encore vu'), ada.id)
  await until(() => ada.page.evaluate((sel) => [...document.querySelector(sel).children].some((l) => /pas encore vu/.test(l.textContent ?? '')) || null, deeLines), 5000)
  await wait(1200)
  const unreadUp = await ada.page.evaluate((id) => window.__rooftop.home.friends.get(id)?.unread ?? 0, dee.id)
  check('scrolled up in a window, a new line stays unread', unreadUp > 0, String(unreadUp))
  await ada.page.evaluate((sel) => { const l = document.querySelector(sel); l.scrollTop = l.scrollHeight }, deeLines)
  check('scrolled back down, it is read', !!(await until(() => ada.page.evaluate((id) => (window.__rooftop.home.friends.get(id)?.unread ?? 0) === 0 || null, dee.id), 5000)))
  await ada.page.screenshot({ path: join(shots, '02-two-windows.png') })
  await ada.page.click('#dmdock .dmd-win[aria-label="Cyd"] .dmd-close')
  await wait(300)
  const closed = await dock(ada.page)
  check('closing a window keeps its bubble nearest the corner', closed.bubbles.at(-1) === 'Cyd' && JSON.stringify(closed.open) === '["Dee"]', JSON.stringify(closed))
  await ada.page.click('#dmdock .dmd-win[aria-label="Dee"] .dmd-fold')
  await wait(300)
  const folded = await dock(ada.page)
  check('folding a window keeps its bubble', folded.bubbles.includes('Dee') && folded.open.length === 0, JSON.stringify(folded))

  // The cross on a bubble's corner takes a press only once it is seen: under the mouse, or by the keyboard.
  const corner = async (page, name) => { const at = await page.locator(`#dmdock .dmd-bubble[title="${name}"]`).boundingBox(); return { x: at.x + 10, y: at.y + 10 } }
  const under = (page, at) => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.className ?? '', at)
  await ada.page.mouse.move(400, 300)
  const eveCorner = await corner(ada.page, 'Eve')
  check('the cross that is not seen takes no press', /dmd-bubble/.test(await under(ada.page, eveCorner)), await under(ada.page, eveCorner))
  await ada.page.mouse.move(eveCorner.x, eveCorner.y)
  check('under the mouse, the cross is there to press', /dmd-x/.test(await under(ada.page, eveCorner)), await under(ada.page, eveCorner))
  await ada.page.mouse.move(400, 300)

  // Someone changes state while the keyboard is on their bubble: it stays there, the dot and the words follow.
  const eve = friends[3]
  const eveBubble = () => ada.page.evaluate(() => { const one = document.querySelector('#dmdock .dmd-bubble[title="Eve"]'); return { said: one.getAttribute('aria-label'), dot: one.querySelector('.presence i')?.className ?? '', held: document.activeElement === one, live: one.closest('[aria-live]')?.getAttribute('aria-live') } })
  await ada.page.focus('#dmdock .dmd-bubble[title="Eve"]')
  const evePresent = await eveBubble()
  check('a bubble says the state of its friend', evePresent.said === 'Eve, En ligne', JSON.stringify(evePresent))
  check('the pile is not read again at each change', evePresent.live === 'off', JSON.stringify(evePresent))
  await eve.page.evaluate(() => window.__rooftop.home.setStatus('busy', false))
  const eveBusy = await until(async () => { const one = await eveBubble(); return /busy/.test(one.dot) ? one : null }, 5000) ?? await eveBubble()
  check('a friend becomes busy: the dot follows, and so do the words', /busy/.test(eveBusy.dot) && eveBusy.said === 'Eve, Occupé', JSON.stringify(eveBusy))
  check('the keyboard stays on the bubble', eveBusy.held, JSON.stringify(eveBusy))

  // A tablet has no mouse: a finger on the corner of a bubble opens it.
  const joe = await r.person('Joe', { width: 1180, height: 820 }, { hasTouch: true, isMobile: true, stay: true })
  await r.befriend(joe, friends[0])
  await friends[0].page.evaluate((id) => window.__rooftop.home.say(id, 'tu viens ?'), joe.id)
  await joe.page.waitForSelector('#dmdock .dmd-bubble[title="Ben"]', { timeout: 10_000 })
  const benCorner = await corner(joe.page, 'Ben')
  await joe.page.touchscreen.tap(benCorner.x, benCorner.y)
  await wait(500)
  const tapped = await dock(joe.page)
  check('a tablet: the corner of a bubble opens it', tapped.bubbles.includes('Ben') && (tapped.open.length === 1 || tapped.sheet), JSON.stringify(tapped))
  check('a tablet has no hidden cross', await joe.page.evaluate(() => [...document.querySelectorAll('#dmdock .dmd-x')].every((one) => !one.checkVisibility())))

  // A phone: the panel from the bottom, the faces on top, swiped down to close.
  await ada.page.setViewportSize({ width: 390, height: 844 })
  await until(() => ada.page.evaluate(() => document.querySelector('#win').classList.contains('compact')), 5000)
  await wait(400)
  await ada.page.click('#dmdock .dmd-bubble[title="Eve"]')
  await wait(400)
  const panel = await dock(ada.page)
  check('a phone: the bubble opens the panel', panel.sheet, JSON.stringify(panel))
  check('the panel pins the active face ahead of recents', JSON.stringify(panel.faces) === JSON.stringify(['Eve', ...folded.bubbles.filter(id => id !== 'Eve').reverse()]), JSON.stringify(panel.faces))
  await ada.page.click('#dmdock .dmd-pick:has(.dmd-pick-name:text-is("Fay"))')
  await wait(400)
  check('a face goes to its conversation', await ada.page.evaluate(() => !!document.querySelector('#dmdock .dmd-win[aria-label="Fay"]')?.checkVisibility()))
  check('the selected face stays visible even with many conversations', (await dock(ada.page)).faces[0] === 'Fay')
  await ada.page.screenshot({ path: join(shots, '03-phone-panel.png') })
  const top = await ada.page.locator('#dmdock .dmd-top').boundingBox()
  await ada.page.mouse.move(top.x + top.width / 2, top.y + 4)
  await ada.page.mouse.down()
  await ada.page.mouse.move(top.x + top.width / 2, top.y + 200, { steps: 4 })
  // Someone's state changes under the finger: the panel is still held.
  await eve.page.evaluate(() => window.__rooftop.home.setStatus('away', false))
  await until(() => ada.page.evaluate((id) => window.__rooftop.home.friends.get(id)?.status === 'away' || null, eve.id), 5000)
  await wait(200)
  await ada.page.mouse.move(top.x + top.width / 2, top.y + 400, { steps: 4 })
  await ada.page.mouse.up()
  await wait(400)
  const swiped = await dock(ada.page)
  check('swiping down keeps a recent shortcut', !swiped.sheet && swiped.bubbles.at(-1) === 'Fay', JSON.stringify(swiped))
  await ada.page.click('#dmdock .dmd-bubble[title="Fay"]')
  await ada.page.click('#dmdock .dmd-dismiss')
  check('a recent shortcut can be removed explicitly', !(await dock(ada.page)).bubbles.includes('Fay'))
  // Someone blocked, in a group we share: no bubble, no first line; a friend in it still makes one.
  const [ben, cyd] = friends
  // Made by Ben, so that Ada's app does not open it.
  await r.befriend(ben, cyd)
  await ben.page.evaluate(([a, c]) => window.__rooftop.home.group(a, [c]), [ada.id, cyd.id])
  const gid = await until(() => ada.page.evaluate(() => [...window.__rooftop.home.groups.keys()][0] || null), 8000)
  await until(() => cyd.page.evaluate((g) => window.__rooftop.home.groups.has(g) || null, gid), 8000)
  await until(() => ben.page.evaluate((g) => window.__rooftop.home.groups.has(g) || null, gid), 8000)
  await ada.page.evaluate((c) => window.__rooftop.home.block(c, true), cyd.id)
  await until(() => ada.page.evaluate((c) => window.__rooftop.home.blocked.has(c) || null, cyd.id), 5000)
  const beforeGroup = (await dock(ada.page)).bubbles.length
  await cyd.page.evaluate((g) => window.__rooftop.home.say(g, 'un mot du bloqué'), gid)
  const cydArrived = await until(() => ada.page.evaluate((g) => window.__rooftop.home.talk(g).notes.some((n) => n.text === 'un mot du bloqué') || null, gid), 5000)
  await wait(800)
  const afterBlocked = await dock(ada.page)
  const tipBlocked = await ada.page.evaluate(() => document.querySelector('#dmdock .dmd-tip')?.textContent ?? '')
  check('the blocked one\'s line reaches the group (the case to guard)', !!cydArrived)
  check('someone blocked in a shared group makes no bubble and no first line', afterBlocked.bubbles.length === beforeGroup && !/bloqué/.test(tipBlocked), `${beforeGroup} → ${JSON.stringify(afterBlocked)} | ${tipBlocked}`)
  await ben.page.evaluate((g) => window.__rooftop.home.say(g, 'moi je compte'), gid)
  check('a friend in the same group still makes its bubble', !!(await until(async () => (await dock(ada.page)).bubbles.length === beforeGroup + 1 || null, 5000)))
  // Two of its people, as in the list on the left: one alone would be that friend's bubble.
  const twoFaces = (within) => ada.page.evaluate((sel) => [...document.querySelectorAll(`#dmdock ${sel} .grp-av-sub .face, #dmdock ${sel} .grp-av-sub img`)].length >= 2, within)
  check('a phone: a group\'s bubble has two faces', await twoFaces('.dmd-bubble'))
  // Reported from the group: about who wrote it, not about the group, which the server does not know as someone.
  await ada.page.setViewportSize({ width: 1280, height: 800 })
  await until(() => ada.page.evaluate(() => !document.querySelector('#win').classList.contains('compact') || null), 5000)
  check('a computer: its bubble too', await twoFaces('.dmd-bubble'))
  await ada.page.click('#dmdock .dmd-bubble >> nth=-1')
  await ada.page.waitForSelector('#dmdock .dmd-win .dmd-head')
  check('and the head of its window', await twoFaces('.dmd-head'))
  await ada.page.click('#dmdock .dmd-win .dmd-grow')
  // A short answer to a long line: its buttons stand beside its bubble, and leave the name and the words answered readable.
  await ben.page.evaluate(([g, id]) => window.__rooftop.home.say(g, 'oui', undefined, id), [gid, await ada.page.evaluate((g) => window.__rooftop.home.talk(g).notes.at(-1).id, gid)])
  const short = ada.page.locator('#lines > p[data-message]:has(.replyref)').last()
  await short.locator('.bub').hover()
  await ada.page.waitForSelector('#lines .linebar', { state: 'visible' })
  const aside = await short.evaluate((one) => {
    const [bar, quote, bubble] = [document.querySelector('#lines .linebar'), one.querySelector('.replyref'), one.querySelector('.bub')].map((it) => it.getBoundingClientRect())
    return { clear: bar.top >= quote.bottom || bar.left >= quote.right, gap: Math.round(bar.left - bubble.right) }
  })
  check('the buttons of a short answer do not cover what it answers', aside.clear && Math.abs(aside.gap - 6) <= 1, JSON.stringify(aside))
  const line = ada.page.locator('#lines > p[data-message]', { hasText: 'moi je compte' }).last()
  await line.click({ button: 'right' })
  await ada.page.click('#menu [data-act="report"]')
  await ada.page.click('[data-why="spam"]')
  const answer = await until(() => ada.page.evaluate(() => document.querySelector('.thanks')?.textContent || null), 5000)
  check('a message of a group is reported about its author', /^(Merci|Thank)/.test(answer ?? ''), String(answer))
  for (const one of r.people) check(`${one.name}: no page error`, !one.errors.length, one.errors.join(' | '))
} finally {
  await r.close()
}
if (failures.length) { console.log(`\n${failures.length} failed`); process.exit(1) }
console.log('\nall ok')
