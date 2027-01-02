// End-to-end visual + audio + notification check for:
// 1. Audible chat sounds inside the active room on open Hub (`open: true`, default `@mentions` mode)
// 2. Bulletproof `@mention` alerts: clickable in-app toast (even when focused), `@N` Home card badge, click-to-jump
// 3. `@` UX: avatars + badges + `@here`/`@everyone` autocomplete, inline violet/gold pills,
//    warm amber `.mentions-me` row + 2px left bar, and click-on-pill member profile.
import { mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { startRooftop, until } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}
const shotDir = process.env.MENTIONS_SHOT_DIR || ''
if (shotDir) mkdirSync(shotDir, { recursive: true })

// Patch AudioContext.prototype.createBufferSource so we deterministically observe real sound cues.
async function instrumentAudio(page) {
  await page.evaluate(() => {
    window.__soundHits = 0
    const AC = window.AudioContext || window.webkitAudioContext
    if (!AC || AC.prototype.__rooftopPatched) return
    const origBuf = AC.prototype.createBufferSource
    AC.prototype.createBufferSource = function (...args) {
      window.__soundHits = (window.__soundHits || 0) + 1
      return origBuf.apply(this, args)
    }
    AC.prototype.__rooftopPatched = true
  })
}

const r = await startRooftop()
try {
  const ada = await r.person('Ada')
  const ben = await r.person('Ben')
  const zoe = await r.person('Zoe')
  await r.befriend(ada, ben)
  await r.befriend(ada, zoe)
  for (const one of [ada, ben, zoe]) {
    await one.page.setViewportSize({ width: 1360, height: 860 })
    await instrumentAudio(one.page)
  }

  const room = 'Donjon'
  await ada.page.evaluate((name) => window.__rooftop.net.send({ t: 'channel', op: 'create', name, kind: 'voice', ephemeral: false }), room)
  await ada.page.evaluate((name) => window.__rooftop.net.send({ t: 'channel', op: 'create', name, kind: 'text' }), room)
  await until(() => ada.page.evaluate((name) => window.__rooftop.net.channels.some((c) => c.kind === 'voice' && c.name === name) && window.__rooftop.net.channels.some((c) => c.kind === 'text' && c.name === name), room))

  // Ada and Ben join Donjon voice and open standalone #Donjon text; Zoe stays on Home to verify off-room @mention toast + Home @1 badge.
  await r.talk(ada, room)
  await r.talk(ben, room)
  await until(() => ben.page.evaluate(() => document.querySelectorAll('.stage-seat').length >= 2), 8000)

  for (const one of [ada, ben]) await r.openChat(one, room)

  // Unlock Web Audio via user gesture on Ben and Zoe, enable active-chat sound, and reset hit counters.
  for (const one of [ben, zoe]) {
    await one.page.mouse.click(12, 12)
    await one.page.evaluate(() => {
      localStorage.setItem('rooftop.sounds', '1')
      localStorage.setItem('rooftop.soundActiveChat', '1')
      window.__soundHits = 0
    })
  }

  // 1. Ordinary chat message in active room on open Hub MUST play chat sound for Ben!
  await ada.page.fill('#sayinput', 'Salut le vocal, on lance la game ?')
  await ada.page.press('#sayinput', 'Enter')
  const benHeardChat = await until(
    () => ben.page.evaluate(() => (window.__soundHits || 0) > 0 && document.body.innerText.includes('on lance la game')),
    8000,
  )
  const benHitsAfterChat = await ben.page.evaluate(() => window.__soundHits || 0)
  check('ordinary chat message in active room plays chat sound on open Hub', !!benHeardChat && benHitsAfterChat > 0, `hits=${benHitsAfterChat}`)

  // Meanwhile Zoe (away on Home, not in Donjon) must NOT hear an ordinary non-tagging Hub message.
  const zoeHitsOrdinary = await zoe.page.evaluate(() => window.__soundHits || 0)
  check('bystander on Home stays quiet for ordinary Hub messages in other rooms', zoeHitsOrdinary === 0, `zoeHits=${zoeHitsOrdinary}`)

  // 2. @ autocomplete (#tagbox): header, avatars, En vocal badge, @here & @everyone.
  await ada.page.focus('#sayinput')
  await ada.page.fill('#sayinput', 'yo @')
  await ada.page.dispatchEvent('#sayinput', 'input')
  const tagboxState = await until(async () => {
    const info = await ada.page.evaluate(() => {
      const box = document.querySelector('#tagbox')
      if (!box || box.hidden) return null
      const head = box.querySelector('.tagbox-head')?.textContent?.trim() ?? ''
      const rows = [...box.querySelectorAll('.tagbox-item')].map((el) => ({
        name: el.querySelector('.tagbox-copy b')?.textContent?.trim() ?? '',
        desc: el.querySelector('.tagbox-copy small')?.textContent?.trim() ?? '',
        badge: el.querySelector('.tagbox-badge')?.textContent?.trim() ?? '',
        hasAva: !!el.querySelector('.tagbox-ava-wrap'),
        isSpecial: el.classList.contains('special'),
      }))
      return { head, rows }
    })
    return info && info.rows.length >= 3 ? info : null
  }, 6000)
  check(
    'autocomplete popup shows header, avatars, En vocal badge, and @here/@everyone',
    !!tagboxState
      && /Tab/i.test(tagboxState.head)
      && tagboxState.rows.some((x) => x.name === 'Ben' && x.hasAva && /vocal|voice/i.test(x.badge))
      && tagboxState.rows.some((x) => x.name === '@here' && x.isSpecial && x.desc.length > 5)
      && tagboxState.rows.some((x) => x.name === '@everyone' && x.isSpecial && x.desc.length > 5),
    JSON.stringify(tagboxState),
  )
  if (shotDir) await ada.page.screenshot({ path: `${shotDir}/01-tagbox-dark.png` })

  // 3. Send rich message tagging Ben, Zoe, and @here -> verify pills, amber row, and clickable @pill!
  await ada.page.fill('#sayinput', 'yo @Ben regarde avec @Zoe et @here on y va !')
  await ada.page.press('#sayinput', 'Enter')

  const benRich = await until(async () => {
    const info = await ben.page.evaluate(() => {
      const row = document.querySelector('#lines p.mentions-me')
      if (!row) return null
      const pills = [...row.querySelectorAll('.at')].map((el) => ({
        text: el.textContent,
        you: el.classList.contains('you'),
        broad: el.classList.contains('broad'),
        mentionName: el.dataset.mentionName ?? '',
        bg: getComputedStyle(el).backgroundColor,
      }))
      const rowStyle = getComputedStyle(row)
      return {
        pills,
        boxShadow: rowStyle.boxShadow,
        rowBg: rowStyle.backgroundColor,
      }
    })
    return info && info.pills.length === 3 ? info : null
  }, 8000)
  check(
    'Discord pills render (@Ben gold, @Zoe indigo, @here gold) + warm amber row with 2px left bar',
    !!benRich
      && benRich.pills[0].text === '@Ben' && benRich.pills[0].you && !benRich.pills[0].broad
      && benRich.pills[1].text === '@Zoe' && !benRich.pills[1].you && benRich.pills[1].mentionName === 'Zoe'
      && benRich.pills[2].text === '@here' && benRich.pills[2].you && benRich.pills[2].broad
      && benRich.pills[0].bg !== 'rgba(0, 0, 0, 0)'
      && benRich.pills[1].bg !== 'rgba(0, 0, 0, 0)'
      && /2px 0px 0px 0px inset/i.test(benRich.boxShadow),
    JSON.stringify(benRich),
  )
  await ben.page.waitForTimeout(350)
  if (shotDir) await ben.page.screenshot({ path: `${shotDir}/02-mentions-chat-dark.png` })



  // A personal mention opens the profile directly, a collective mention has no profile.
  await ben.page.click('#lines p.mentions-me .at[data-mention-name="Zoe"]')
  const profileOpened = await until(() => ben.page.evaluate(() =>
    document.querySelector('.pcard[role="dialog"]')?.textContent.includes('Zoe')
  ), 4000)
  check('clicking @Zoe opens her profile directly', !!profileOpened)
  await ben.page.keyboard.press('Escape')
  await ben.page.click('#lines p.mentions-me .at.broad')
  check('a collective mention opens no profile', !(await ben.page.isVisible('.pcard')))

  // Light theme visual verification too!
  if (shotDir) {
    await ben.page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
    await ben.page.waitForTimeout(150)
    await ben.page.screenshot({ path: `${shotDir}/03-mentions-chat-light.png` })
    await ben.page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  }

  // 4. Zoe (on Home, window focused, no OS Notification permission) MUST receive:
  // - clickable `.toast-card.msg-toast.is-mention`
  //    - sound cue (`__soundHits > 0`)
  //    - unread mention badge (`1`) on the server rail (voice room cards on Home never carry text mentions)
  const zoeAlert = await until(async () => {
    const info = await zoe.page.evaluate(() => {
      const toast = document.querySelector('.toast-card.msg-toast.is-mention')
      const railBadge = document.querySelector('#spacerail .sr-badge')?.textContent?.trim() ?? ''
      return toast ? {
        sender: toast.querySelector('.msg-toast-head b')?.textContent?.trim() ?? '',
        room: toast.querySelector('.msg-toast-head small')?.textContent?.trim() ?? '',
        body: toast.querySelector('.msg-toast-body')?.textContent?.trim() ?? '',
        hasAt: !!toast.querySelector('.msg-toast-at'),
        railBadge,
        hits: window.__soundHits || 0,
      } : null
    })
    return info
  }, 8000)
  check(
    'tagged user on Home receives sound, clickable @mention toast, and unread mention badge on server rail',
    !!zoeAlert
      && zoeAlert.sender === 'Ada'
      && /Donjon/.test(zoeAlert.room)
      && zoeAlert.hasAt
      && zoeAlert.hits > 0
      && zoeAlert.railBadge === '1',
    JSON.stringify(zoeAlert),
  )
  if (shotDir) await zoe.page.screenshot({ path: `${shotDir}/04-mention-toast-home-dark.png` })

  // Clicking the mention toast jumps Zoe directly into Donjon's chat!
  await zoe.page.click('.toast-card.msg-toast.is-mention')
  // The line must show in the room chat itself, not only in the toast fading out.
  const zoeJumped = await until(() => zoe.page.evaluate(() => {
    const line = [...document.querySelectorAll('#lines > p')].find((p) => p.textContent.includes('yo @Ben regarde avec @Zoe'))
    const box = line?.getBoundingClientRect()
    return !!line && line.checkVisibility() && box.width > 0 && box.height > 0 && !document.querySelector('.toast-card.msg-toast.is-mention')
  }), 6000)
  check('clicking the @mention toast opens the tagged room chat directly', !!zoeJumped)
  if (shotDir) await zoe.page.screenshot({ path: `${shotDir}/05-mention-jump-dark.png` })

  // 6. A writing style must never frame whole blocks of lines in colour with a thick bar. On real rendered
  // lines: a line that does not ping me has no background, shadow or border; the one that pings me must
  // have a 2 px bar and a faint tint, on it alone.
  await ada.page.evaluate(() => window.__rooftop.home.saveProfile({ id: 'default', color: '#F7419B', style: { font: 'msn', mode: 'gradient', color2: '#8B5CF6', italic: true, frame: 'stars' } }))
  await ada.page.waitForTimeout(1500)
  for (const words of ['une ligne avec mon style', 'et une autre juste dessous']) {
    await ada.page.fill('#sayinput', words)
    await ada.page.press('#sayinput', 'Enter')
    await ada.page.waitForTimeout(400)
  }
  await ben.page.mouse.move(1, 1)
  const rowLooks = await until(async () => {
    const rows = await ben.page.evaluate(() => [...document.querySelectorAll('#lines > p[data-message]')].map((p) => {
      const cs = getComputedStyle(p)
      const alpha = /rgba?\(([^)]*)\)/.exec(cs.backgroundColor)?.[1].split(',').map(Number)
      return {
        text: p.querySelector('.msgtext')?.textContent ?? '',
        pingsMe: p.classList.contains('mentions-me'),
        styled: !!p.querySelector('[class*="cs-"]'),
        bgAlpha: !alpha ? 0 : alpha.length > 3 ? alpha[3] : 1,
        shadow: cs.boxShadow,
        borders: [cs.borderLeftWidth, cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.outlineStyle === 'none' ? '0px' : cs.outlineWidth],
      }
    }))
    return rows.filter((r) => r.styled && !r.pingsMe).length >= 2 ? rows : null
  }, 15000)
  const plainRows = rowLooks?.filter((r) => !r.pingsMe) ?? []
  const pingRows = rowLooks?.filter((r) => r.pingsMe) ?? []
  check(
    'no frame on any line that does not ping me, styled or grouped; a 2 px bar and a faint tint on the one that does',
    plainRows.length >= 2
      && plainRows.every((r) => r.bgAlpha === 0 && r.shadow === 'none' && r.borders.every((w) => w === '0px'))
      && pingRows.length === 1
      && /^rgb\(245, 158, 11\) 2px 0px 0px 0px inset$/.test(pingRows[0].shadow)
      && pingRows[0].bgAlpha > 0 && pingRows[0].bgAlpha <= 0.1
      && pingRows[0].borders.every((w) => w === '0px'),
    JSON.stringify(rowLooks),
  )

  // 7. The room changes its tint, with no new line: the colour of the words already there follows. Seen in Onyx:
  // on Obsidian, softened by 43068054, the theme's own surfaces already ask for lighter words than any tint does.
  const adaWords = () => ben.page.evaluate(() => {
    const line = [...document.querySelectorAll('#lines > p[data-message]')].find((p) => p.querySelector('.msgtext')?.textContent?.includes('une ligne avec mon style'))
    const word = [...(line?.querySelectorAll('.msgtext span') ?? [])].find((el) => el.style.color)
    return word ? getComputedStyle(word).color : ''
  })
  const inObsidian = await adaWords()
  await ben.page.click('#contactbook .udock-gear')
  await ben.page.click('#settings .secnav [role="tab"][data-sec="prefs"]')
  await ben.page.click('#settings .theme-swatch[data-theme-choice="onyx"]')
  await ben.page.keyboard.press('Escape')
  // The lines are drawn again in Onyx first: what changes after that comes from the tint alone.
  const wordsBefore = await until(async () => {
    const now = await adaWords()
    return now && now !== inObsidian ? now : null
  }, 8000)
  const roomId = await ada.page.evaluate((name) => window.__rooftop.net.channels.find((c) => c.kind === 'text' && c.name === name)?.id, room)
  await ada.page.evaluate((id) => window.__rooftop.net.send({ t: 'roomcfg', channel: id, bg: '#102019' }), roomId)
  const wordsAfter = await until(async () => {
    const now = await adaWords()
    return now && now !== wordsBefore ? now : null
  }, 8000)
  check('a new room tint recolours the words already there', !!wordsBefore && !!wordsAfter, `${wordsBefore} -> ${wordsAfter}`)

  // 8. A line kept from before, its persona still with the removed message background (bg), straight
  // in the place's database: read back from the history by someone who comes in later, styled and unframed.
  const dbs = readdirSync(join(r.work, 'server'), { recursive: true }).filter((f) => String(f).endsWith('.db')).map((f) => join(r.work, 'server', String(f)))
  let stamped = 0
  for (const file of dbs) {
    const db = new DatabaseSync(file)
    try {
      const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages'").get()
      if (has) stamped += Number(db.prepare("UPDATE messages SET persona = json_set(persona, '$.bg', '#1B160D') WHERE text = 'une ligne avec mon style' AND persona IS NOT NULL").run().changes)
    } finally {
      db.close()
    }
  }
  // Someone who comes in later reads it from the history.
  const cleo = await r.person('Cleo')
  await cleo.page.setViewportSize({ width: 1360, height: 860 })
  await r.openChat(cleo, room)
  const oldLine = await until(() => cleo.page.evaluate(() => {
    const p = [...document.querySelectorAll('#lines > p[data-message]')].find((one) => one.querySelector('.msgtext')?.textContent?.includes('une ligne avec mon style'))
    if (!p) return null
    const cs = getComputedStyle(p)
    return { styled: !!p.querySelector('[class*="cs-"]'), bg: cs.backgroundColor, shadow: cs.boxShadow, border: cs.borderLeftWidth }
  }), 10000)
  check(
    'an old line with a message background reads back from the history, styled and unframed',
    stamped === 1 && !!oldLine && oldLine.styled && /rgba\(0, 0, 0, 0\)|transparent/.test(oldLine.bg) && oldLine.shadow === 'none' && oldLine.border === '0px',
    `stamped=${stamped} ${JSON.stringify(oldLine)}`,
  )

  // 9. Inline message edit supports @mention, #channel, and :emoji: autocomplete (Escape/Enter/click) without closing edit early.
  await ada.page.fill('#sayinput', 'message a editer pour tagger')
  await ada.page.press('#sayinput', 'Enter')
  await until(() => ada.page.evaluate(() => document.body.innerText.includes('message a editer pour tagger')), 6000)
  await ada.page.focus('#sayinput')
  await ada.page.press('#sayinput', 'ArrowUp')
  await until(() => ada.page.isVisible('#lines textarea.editfield'), 5000)
  await ada.page.focus('#lines textarea.editfield')
  await ada.page.keyboard.type(' @Be')
  const editTagOpen = await until(() => ada.page.evaluate(() => {
    const box = document.querySelector('#tagbox')
    const field = document.querySelector('#lines textarea.editfield')
    if (!box || box.hidden || !field) return null
    const br = box.getBoundingClientRect()
    const fr = field.getBoundingClientRect()
    const hasBen = [...box.querySelectorAll('.tagbox-item b')].some((b) => b.textContent?.trim() === 'Ben')
    const noOverlap = br.bottom <= fr.top + 4 || br.top >= fr.bottom - 4
    return hasBen ? { noOverlap, br: { top: br.top, bottom: br.bottom }, fr: { top: fr.top, bottom: fr.bottom } } : null
  }), 5000)
  check('web inline edit opens @mention autocomplete popup without overlapping edit field', !!editTagOpen && editTagOpen.noOverlap, JSON.stringify(editTagOpen))
  // First Escape closes only #tagbox and keeps textarea.editfield open.
  await ada.page.keyboard.press('Escape')
  const escKeptEdit = await until(() => ada.page.evaluate(() => {
    const box = document.querySelector('#tagbox')
    return (!box || box.hidden) && !!document.querySelector('#lines textarea.editfield')
  }), 4000)
  check('web inline edit: first Escape dismisses #tagbox without cancelling edit', !!escKeptEdit)
  // Re-open with Backspace + 'e' and accept with Enter -> completes @Ben without saving edit!
  await ada.page.keyboard.press('Backspace')
  await ada.page.keyboard.type('e')
  await until(() => ada.page.evaluate(() => {
    const box = document.querySelector('#tagbox')
    return box && !box.hidden
  }), 4000)
  await ada.page.keyboard.press('Enter')
  const enterCompleted = await until(() => ada.page.evaluate(() => {
    const f = document.querySelector('#lines textarea.editfield')
    const box = document.querySelector('#tagbox')
    return f && f.value.includes('@Ben ') && (!box || box.hidden)
  }), 4000)
  check('web inline edit: Enter completes @Ben without prematurely saving', !!enterCompleted)
  // Also test mouse click on @Zoe + :fire: inside inline edit!
  await ada.page.keyboard.type('@Zo')
  await until(() => ada.page.evaluate(() => {
    const box = document.querySelector('#tagbox')
    return box && !box.hidden && [...box.querySelectorAll('.tagbox-item b')].some((b) => b.textContent?.trim() === 'Zoe')
  }), 4000)
  await ada.page.locator('#tagbox .tagbox-item', { hasText: 'Zoe' }).dispatchEvent('mousedown')
  const clickCompleted = await until(() => ada.page.evaluate(() => {
    const f = document.querySelector('#lines textarea.editfield')
    return f && f.value.includes('@Zoe ')
  }), 4000)
  check('web inline edit: clicking #tagbox row inserts @Zoe and keeps edit active', !!clickCompleted)
  await ada.page.keyboard.type(':fir')
  await until(() => ada.page.evaluate(() => {
    const box = document.querySelector('#tagbox')
    return box && !box.hidden && box.textContent?.includes(':fire:')
  }), 4000)
  await ada.page.keyboard.press('Tab')
  await until(() => ada.page.evaluate(() => document.querySelector('#lines textarea.editfield')?.value.includes('🔥')), 4000)
  // Now press Enter with popup closed -> saves edit and updates the message for Ben!
  await ada.page.keyboard.press('Enter')
  const webEditSaved = await until(() => ben.page.evaluate(() => {
    // The emoji is a picture: its `alt` is what it stands for.
    const line = [...document.querySelectorAll('#lines .msgtext')].find((one) => one.textContent.includes('message a editer pour tagger @Ben @Zoe'))
    return line?.querySelector('img.rt-emoji')?.alt === '🔥'
  }), 8000)
  check('web inline edit saves with @Ben @Zoe 🔥 and delivers to peer', !!webEditSaved)

  for (const one of r.people) check(`${one.name}: no page error`, !one.errors.length, one.errors.join(' | '))
} catch (err) {
  console.error(err)
  failures.push(err instanceof Error ? err.message : String(err))
} finally {
  await r.close()
}

if (failures.length) {
  console.error(`\nFAILED (${failures.length}): ${failures.join(', ')}`)
  process.exit(1)
}
console.log('\nALL MENTIONS & SOUNDS CHECKS PASSED')
