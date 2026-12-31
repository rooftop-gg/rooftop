// End-to-end Playwright test for Open-Core Chat Translation across Desktop & Mobile.
// Runs against a local mock OpenAI-compatible endpoint (zero external network calls).
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
  if (!ok) failures.push(`${name}: ${detail}`)
}

const shotDir = process.env.ROOFTOP_TR_SHOT_DIR || ''
if (shotDir) mkdirSync(shotDir, { recursive: true })

// 1. Local mock OpenAI-compatible translation endpoint (simulates Ollama / OpenRouter / llama.cpp)
let upstreamCalls = 0
const mockServer = createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  upstreamCalls += 1
  const sys = String(body.messages?.[0]?.content || '')
  const userContent = String(body.messages?.[1]?.content || '')
  const nl = userContent.indexOf('\n')
  const userText = nl >= 0 ? userContent.slice(nl + 1) : userContent
  const targetMatch = sys.match(/idiomatic\s+([A-Za-z]+)/)
  const targetName = targetMatch ? targetMatch[1] : 'French'
  let out
  if (userText.includes('Hola parcero')) {
    out = targetName === 'Spanish'
      ? userText
      : 'Salut mon pote ! *vérifie la carte* (( hrp )) @Ayk on y va !'
  } else {
    out = `[${targetName}] ${userText}`
  }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({
    choices: [{ message: { content: out } }],
    usage: { prompt_tokens: 42, completion_tokens: 18 },
  }))
})

await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve))
const mockPort = mockServer.address().port
const mockUrl = `http://127.0.0.1:${mockPort}/v1/chat/completions`

// Part A: Configured server -> full translation flow on Desktop + Mobile
const r = await startRooftop({
  serverEnv: {
    ROOFTOP_TRANSLATE_URL: mockUrl,
    ROOFTOP_TRANSLATE_MODEL: 'gemma-test',
  },
})

try {
  // Server info & auth guardrail checks
  const frontInfo = await (await fetch(`${r.front}/api/info`)).json()
  const hubInfo = await (await fetch(`http://127.0.0.1:${r.port}/api/info`)).json()
  check('Front & Hub /api/info advertise translate: true when configured', frontInfo.translate === true && hubInfo.translate === true, JSON.stringify({ front: frontInfo.translate, hub: hubInfo.translate }))

  const unauthRes = await fetch(`${r.front}/api/translate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Hola', target: 'fr' }),
  })
  check('Unauthenticated POST /api/translate is rejected with 403', unauthRes.status === 403, `status=${unauthRes.status}`)

  const ayk = await r.person('Ayk', { width: 1440, height: 860 })
  const mateo = await r.person('Mateo', { width: 1440, height: 860 })
  await r.talk(ayk)
  await r.talk(mateo)
  await wait(300)
  await r.openChat(ayk)

  // Mateo enables MSN Plus! expressive writing style and sends a Spanish message with *action* + (( hrp )) + @mention
  const sent = await mateo.page.evaluate(() => {
    const net = window.__rooftop.net
    const textCh = net.channels.find((c) => c.kind === 'text')
    if (!textCh) return false
    net.say(textCh.id, 'Hola parcero! *revisa el mapa* (( hrp )) @Ayk vamos!', undefined, undefined, false, {
      id: 'default',
      name: 'Mateo',
      color: '#EC4899',
      style: { font: 'msn', mode: 'gradient', color2: '#8B5CF6', italic: true, frame: 'stars' },
    })
    return true
  })
  check('Mateo sends expressive MSN Plus! message in Spanish', sent === true)

  await until(() => ayk.page.evaluate(() => (document.querySelector('#lines')?.textContent || '').includes('Hola parcero!')))

  const btnState = await ayk.page.evaluate(() => {
    const btn = document.querySelector('#roomtranslate')
    if (!btn) return { found: false }
    const rect = btn.getBoundingClientRect()
    return {
      found: true,
      hidden: btn.hidden,
      visible: rect.width >= 24 && rect.height >= 24,
      on: btn.classList.contains('on'),
      sw: document.documentElement.scrollWidth,
      iw: window.innerWidth,
    }
  })
  check('Desktop Room: #roomtranslate header toggle is visible with zero horizontal overflow', btnState.found && !btnState.hidden && btnState.visible && !btnState.on && btnState.sw <= btnState.iw + 1, JSON.stringify(btnState))

  // Click #roomtranslate -> the translation shows under the original (6a4be416), which keeps its MSN Plus! frame + *action* + (( hrp ))
  await ayk.page.click('#roomtranslate')
  await until(() => ayk.page.evaluate(() => (document.querySelector('#lines')?.textContent || '').includes('Salut mon pote')))
  await wait(150)

  const translatedBubble = await ayk.page.evaluate(() => {
    const lines = [...document.querySelectorAll('#lines > p')]
    const line = lines.find((el) => (el.textContent || '').includes('Salut mon pote'))
    if (!line) return { found: false }
    const textEl = line.querySelector('.msgtext')
    const noteEl = line.querySelector('.msg-tr-note')
    const toggleEl = line.querySelector('.msg-tr-toggle')
    return {
      found: true,
      headerOn: document.querySelector('#roomtranslate')?.classList.contains('on') || false,
      text: textEl?.textContent || '',
      translated: line.querySelector('.msg-tr-box')?.textContent || '',
      hasMsnFrame: (textEl?.textContent || '').includes('✦'),
      hasHrp: !!line.querySelector('.rp-hrp, .hrp, .msg-rp-hrp') || (textEl?.textContent || '').includes('(( hrp ))'),
      noteText: noteEl?.textContent || '',
      toggleText: toggleEl?.textContent || '',
    }
  })
  check(
    'Desktop Room: the translation shows under the original, which keeps its expressive writing style + discreet toggle',
    translatedBubble.found &&
      translatedBubble.headerOn &&
      translatedBubble.hasMsnFrame &&
      translatedBubble.text.includes('Hola parcero!') &&
      translatedBubble.translated.includes('Salut mon pote') &&
      translatedBubble.noteText.includes('Traduit') &&
      translatedBubble.toggleText === 'Masquer',
    JSON.stringify(translatedBubble),
  )

  if (shotDir) {
    await ayk.page.screenshot({ path: join(shotDir, 'translate-desktop.png') })
  }

  const callsAfterFirst = upstreamCalls
  check('Single upstream LLM call used for Mateo message', callsAfterFirst === 1, `calls=${callsAfterFirst}`)

  // « Masquer » -> the original alone, and the link reads « Afficher la traduction »
  await ayk.page.click('#lines .msg-tr-toggle')
  await wait(120)
  const originalState = await ayk.page.evaluate(() => {
    const line = [...document.querySelectorAll('#lines > p')].find((el) => (el.textContent || '').includes('Hola parcero!'))
    return {
      found: !!line,
      toggleText: line?.querySelector('.msg-tr-toggle')?.textContent || '',
      translated: !!line?.querySelector('.msg-tr-box'),
    }
  })
  check('« Masquer » leaves the original alone', originalState.found && !originalState.translated && originalState.toggleText.includes('Afficher la traduction'), JSON.stringify(originalState))

  // Toggle back to translation -> served from client cache (ZERO extra upstream calls)
  await ayk.page.click('#lines .msg-tr-toggle')
  await wait(120)
  const backToTranslated = await ayk.page.evaluate(() => (document.querySelector('#lines')?.textContent || '').includes('Salut mon pote'))
  check('Toggling back to translation uses cache with zero extra upstream calls', backToTranslated && upstreamCalls === callsAfterFirst, `calls=${upstreamCalls}`)

  // Settings -> Apparence has #set-translate-enabled toggle and #set-translate-lang dropdown: 18 languages since Hindi (e02292fe)
  await ayk.page.evaluate(() => document.querySelector('#gear')?.click())
  await until(() => ayk.page.isVisible('#settings'))
  await ayk.page.locator('#settings .secnav button').filter({ hasText: /Apparence|Appearance/i }).first().click()
  await wait(150)
  const setTr = await ayk.page.evaluate(() => {
    const sw = document.querySelector('#set-translate-enabled')
    const sel = document.querySelector('#set-translate-lang')
    return {
      swExists: !!sw,
      swChecked: sw?.getAttribute('aria-checked'),
      exists: !!sel,
      optionCount: sel ? sel.querySelectorAll('option').length : 0,
      value: sel ? sel.value : null,
    }
  })
  check('Settings > Apparence exposes #set-translate-enabled (ON) and #set-translate-lang with Auto + 18 languages', setTr.swExists && setTr.swChecked === 'true' && setTr.exists && setTr.optionCount === 19 && setTr.value === '', JSON.stringify(setTr))

  // Turning #set-translate-enabled OFF hides #set-translate-lang, and back in the room hides #roomtranslate and restores originals
  await ayk.page.click('#set-translate-enabled')
  await wait(120)
  const settingsOff = await ayk.page.evaluate(() => ({
    swChecked: document.querySelector('#set-translate-enabled')?.getAttribute('aria-checked'),
    langRowGone: !document.querySelector('#set-translate-lang'),
  }))
  await ayk.page.keyboard.press('Escape')
  await wait(150)
  const hiddenTr = await ayk.page.evaluate(() => ({
    roomBtnHidden: document.querySelector('#roomtranslate')?.hidden === true,
    restoredOriginal: (document.querySelector('#lines')?.textContent || '').includes('Hola parcero!'),
    noteGone: !document.querySelector('#lines .msg-tr-note'),
  }))
  check('Disabling #set-translate-enabled collapses language picker, hides globe in room, and restores originals', settingsOff.swChecked === 'false' && settingsOff.langRowGone && hiddenTr.roomBtnHidden && hiddenTr.restoredOriginal && hiddenTr.noteGone, JSON.stringify({ ...settingsOff, ...hiddenTr }))

  // Re-open Settings, re-enable #set-translate-enabled -> restores language picker, and back in the room restores #roomtranslate
  await ayk.page.evaluate(() => document.querySelector('#gear')?.click())
  await until(() => ayk.page.isVisible('#settings'))
  await ayk.page.locator('#settings .secnav button').filter({ hasText: /Apparence|Appearance/i }).first().click()
  await wait(120)
  await ayk.page.click('#set-translate-enabled')
  await wait(120)
  const settingsOn = await ayk.page.evaluate(() => ({
    swChecked: document.querySelector('#set-translate-enabled')?.getAttribute('aria-checked'),
    langRowBack: !!document.querySelector('#set-translate-lang'),
  }))
  await ayk.page.keyboard.press('Escape')
  await wait(150)
  const restoredTr = await ayk.page.evaluate(() => ({
    roomBtnVisible: document.querySelector('#roomtranslate')?.hidden === false,
  }))
  check('Re-enabling #set-translate-enabled restores language picker and room globe toggle', settingsOn.swChecked === 'true' && settingsOn.langRowBack && restoredTr.roomBtnVisible, JSON.stringify({ ...settingsOn, ...restoredTr }))

  // Close settings and verify Mobile 390x844 viewport room header + translated bubble containment
  await ayk.page.keyboard.press('Escape')
  await wait(120)
  const mob = await r.person('MobileReader', { width: 390, height: 844 })
  await r.openChat(mob, 'Lobby')
  await until(() => mob.page.evaluate(() => (document.querySelector('#lines')?.textContent || '').includes('Hola parcero!')))
  await mob.page.click('#roomtranslate')
  await until(() => mob.page.evaluate(() => (document.querySelector('#lines')?.textContent || '').includes('Salut mon pote')))
  await mob.page.waitForSelector('#lines', { state: 'visible', timeout: 6000 })
  await wait(150)

  const mobState = await mob.page.evaluate(() => {
    const btn = document.querySelector('#roomtranslate')
    const rBtn = btn?.getBoundingClientRect()
    return {
      sw: document.documentElement.scrollWidth,
      iw: window.innerWidth,
      btnVisible: !!rBtn && rBtn.width >= 24 && rBtn.right <= window.innerWidth + 1,
      hasTranslated: (document.querySelector('#lines')?.textContent || '').includes('Salut mon pote'),
    }
  })
  check('Mobile 390x844: #roomtranslate & translated expressive bubble fit with zero horizontal overflow', mobState.sw <= mobState.iw + 1 && mobState.btnVisible && mobState.hasTranslated, JSON.stringify(mobState))
  // Because server SQLite cache already holds Mateo's message -> fr translation, MobileReader gets an instant cache hit!
  check('Second user in same room hits persistent SQLite server cache (zero extra upstream calls)', upstreamCalls === callsAfterFirst, `calls=${upstreamCalls}`)

  if (shotDir) {
    await mob.page.screenshot({ path: join(shotDir, 'translate-mobile.png') })
  }

  // One's own words before they are sent: they go to the server in clear, so never from an encrypted conversation.
  const refused = 'Traduction serveur désactivée sur les messages chiffrés de bout en bout.'
  const asked = []
  ayk.page.on('request', (req) => { if (req.method() === 'POST' && req.url().endsWith('/api/translate')) asked.push(req.postData() ?? '') })
  const said = () => ayk.page.evaluate((words) => document.body.innerText.includes(words), refused)
  const toastGone = () => until(async () => !(await said()), 15_000)
  const write = (words) => ayk.page.fill('#sayinput', words)
  const written = () => ayk.page.inputValue('#sayinput')
  const pickSpanish = async () => {
    if (await ayk.page.isVisible('#say .say-chip-lang')) await ayk.page.click('#say .say-chip-lang', { button: 'right' })
    else {
      check('Direct composer .say-translate button is visible without opening +', await ayk.page.isVisible('#say .say-translate'))
      await ayk.page.click('#say .say-translate')
    }
    await ayk.page.fill('.trlang-search', 'Espa')
    await ayk.page.press('.trlang-search', 'Enter')
  }
  /** In the conversation on screen: in clear it is translated, encrypted nothing leaves by any way. */
  const draftsStay = async (where, encrypt) => {
    asked.length = 0
    await write('mot en clair')
    await pickSpanish()
    await until(async () => (await written()) === '[Spanish] mot en clair', 8000)
    check(`${where}, in clear: the draft is translated as before`, asked.length === 1 && (await written()) === '[Spanish] mot en clair', `asked=${asked.length} written=${await written()}`)
    // Encrypted while the pass is on its way.
    await write('mot secret')
    await ayk.page.route('**/account/token', async (route) => { await encrypt(); await route.continue() })
    await ayk.page.evaluate(() => { const now = Date.now; window.__now = now; Date.now = () => now() + 3_600_000 })
    await ayk.page.click('#say .say-chip-lang .say-chip-go')
    await until(said, 8000)
    await ayk.page.evaluate(() => { Date.now = window.__now })
    await ayk.page.unroute('**/account/token')
    await wait(500)
    check(`${where}, encrypted meanwhile: nothing leaves, and it says why`, asked.length === 1 && await said() && (await written()) === 'mot secret', `asked=${asked.length} written=${await written()}`)
    await toastGone()
    await ayk.page.click('#say .say-chip-lang .say-chip-go')
    await until(said, 3000)
    check(`${where}, encrypted, the language kept: nothing leaves, and it says why`, asked.length === 1 && await said(), `asked=${asked.length}`)
    await toastGone()
    await ayk.page.click('#say .say-chip-lang', { button: 'right' })
    await until(said, 3000)
    check(`${where}, encrypted: the languages do not open, and it says why`, asked.length === 1 && await said() && !(await ayk.page.isVisible('.trlang-search')), `asked=${asked.length}`)
    await toastGone()
    await write('')
  }
  await r.befriend(ayk, mateo)
  await ayk.page.click('#spacerail .sr-dm')
  await ayk.page.locator('#contactbook .cb-friend-go', { hasText: 'Mateo' }).first().click({ timeout: 10_000 })
  await ayk.page.waitForSelector('#sayinput', { state: 'visible', timeout: 8000 })
  await draftsStay('Private conversation', async () => {
    await mateo.page.evaluate((id) => window.__rooftop.home.setDmE2ee(id, true), ayk.id)
    await until(() => ayk.page.evaluate((id) => window.__rooftop.home.isDmE2eeEnabled(id), mateo.id))
  })
  await ayk.page.click('#spacerail .sr-add')
  await ayk.page.fill('#addspacemodal #asm-name', 'Vault')
  await ayk.page.click('#addspacemodal .asm-submit')
  await until(() => ayk.page.evaluate(() => window.__rooftop.net.status === 'online' && window.__rooftop.net.info?.name === 'Vault'))
  await ayk.page.evaluate(() => window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'sealed', kind: 'text', closed: true, encrypted: true }))
  await ayk.page.locator('#contactbook .cb-room.text-only .cb-room-go', { hasText: 'sealed' }).first().click()
  await ayk.page.waitForSelector('#sayinput', { state: 'visible' })
  asked.length = 0
  await write('mot secret')
  await ayk.page.click('#say .say-plus')
  await ayk.page.click('#menu [data-plus="translate"]')
  if (await ayk.page.isVisible('.trlang-search')) { await ayk.page.fill('.trlang-search', 'Espa'); await ayk.page.press('.trlang-search', 'Enter') }
  await until(said, 3000)
  check('Encrypted room: nothing leaves, and it says why', asked.length === 0 && await said() && (await written()) === 'mot secret', `asked=${asked.length} written=${await written()}`)

  check('Zero page/console errors during translation flow', ayk.errors.length === 0 && mob.errors.length === 0, JSON.stringify({ ayk: ayk.errors, mob: mob.errors }))
} finally {
  await r.close()
  mockServer.close()
}

// Part B: Unconfigured self-hosted server -> translate: false & #roomtranslate cleanly hidden
const rOff = await startRooftop({ serverEnv: { OPENROUTER_API_KEY: '', ROOFTOP_TRANSLATE_KEY: '', ROOFTOP_TRANSLATE_URL: '' } })
try {
  const offInfo = await (await fetch(`${rOff.front}/api/info`)).json()
  check('Unconfigured self-hosted server omits/disables translate flag', !offInfo.translate, JSON.stringify(offInfo.translate))
  const guest = await rOff.person('SelfHost', { width: 1280, height: 800 })
  await rOff.talk(guest)
  await wait(200)
  const hiddenBtn = await guest.page.evaluate(() => ({
    room: document.querySelector('#roomtranslate')?.hidden === true,
    composer: document.querySelector('#say .say-translate')?.hidden === true,
  }))
  check('Unconfigured self-hosted server hides #roomtranslate and composer .say-translate cleanly', hiddenBtn.room && hiddenBtn.composer, JSON.stringify(hiddenBtn))
} finally {
  await rOff.close()
}

if (failures.length) {
  console.error(`\n${failures.length} translation E2E check(s) failed:\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('\nAll chat translation E2E checks passed.')
