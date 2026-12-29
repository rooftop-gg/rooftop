// The feedback window of the web app, alone in a headless Chromium (nobody sees it, no server, no network):
// the keyboard stays in the feedback while it is open, whatever tries to put the chat composer in front,
// and every image that goes with it is seen before sending (thumbnail, enlarged, removed).
// Run: node tests/feedback-dialog.mjs
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const work = mkdtempSync(join(tmpdir(), 'rooftop-feedback-'))
const entry = join(work, 'entry.ts')
writeFileSync(entry, `import { createFeedbackUi } from ${JSON.stringify(join(root, 'clients/web', 'feedback.ts'))}\n(window as any).createFeedbackUi = createFeedbackUi\n`)
const built = spawnSync('bun', ['build', entry, '--target', 'browser', '--outfile', join(work, 'feedback.js')], { stdio: 'inherit' })
if (built.status !== 0) { console.log('FAIL bundle clients/web/feedback.ts'); process.exit(1) }
const bundle = readFileSync(join(work, 'feedback.js'), 'utf8')
// The app's styles as the page loads them: each stylesheet of clients/web/index.html, in its order.
const src = (file) => readFileSync(join(root, 'clients/web', file), 'utf8')
const css = [...src('index.html').matchAll(/<link rel="stylesheet" href="\.\/([^"]+\.css)">/g)].map(([, file]) => src(file)).join('\n')

const html = `<!doctype html><html class="sober"><head><meta charset="utf-8"><style>${css}</style></head><body>
  <form id="say"><textarea id="sayinput"></textarea></form>
  <dialog id="fbmodal" class="fb-dialog"></dialog></body></html>`
const srv = createServer((_, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html) })
await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
const port = srv.address().port

const browser = await chromium.launch({ args: ['--disable-gpu', '--use-gl=disabled', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
try {
  const context = await browser.newContext({ locale: 'fr-FR', viewport: { width: 1100, height: 760 }, permissions: ['microphone'] })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${port}/`)
  // A module, as the app is: its words wait for their language at the top (clients/web/words.ts), which a plain script refuses.
  await page.addScriptTag({ content: bundle, type: 'module' })
  await page.waitForFunction(() => typeof window.createFeedbackUi === 'function')
  await page.evaluate(() => {
    const w = window
    w.sent = []
    w.voiceEvents = []
    w.asked = []
    w.say = false
    w.inVoice = true
    w.fb = w.createFeedbackUi({
      dialogEl: document.querySelector('#fbmodal'),
      getContext: () => ({ view: 'rooms', version: 'test', size: '1x1', platform: 'web' }),
      submit: async (payload) => { w.sent.push(payload); return !w.fail },
      isInVoice: () => w.inVoice,
      onVoiceCapture: (active) => { w.voiceEvents.push(active); return w.inVoice },
      transcribe: async (wav, live) => {
        w.asked.push({ live, bytes: wav.byteLength })
        await new Promise((r) => setTimeout(r, 60))
        return Response.json({ text: w.say ? (live ? 'les mots' : 'Les mots dits.') : '' })
      },
      notify: () => {},
    })
    void w.fb.open()
  })
  await page.waitForSelector('#fbmodal[open] .fb-text')
  const active = () => page.evaluate(() => document.activeElement?.className || document.activeElement?.id || '')
  check('the feedback text has the keyboard as it opens (text-first default)', (await active()) === 'fb-text', await active())

  // Text-first invariant: opening feedback NEVER auto-starts voice, NEVER mutes/deafens the room,
  // and NEVER shows a red mic-off error banner.
  const initialVoice = await page.evaluate(() => ({
    voiceEvents: window.voiceEvents.slice(),
    pillClass: document.querySelector('.fb-mic-pill')?.className || '',
    pillLabel: document.querySelector('.fb-mic-label')?.textContent?.trim() || '',
    pillPressed: document.querySelector('.fb-mic-pill')?.getAttribute('aria-pressed'),
    warnHidden: document.querySelector('.fb-mic-warn')?.hidden,
    callBannerHidden: document.querySelector('.fb-call-banner')?.hidden,
    voiceHintHidden: document.querySelector('.fb-voice-hint')?.hidden,
    listeningHidden: document.querySelector('.fb-live')?.hidden,
  }))
  check(
    'text-first default leaves voice room untouched with calm Dictate button and no red warning',
    initialVoice.voiceEvents.length === 0
      && initialVoice.pillClass.includes('is-off')
      && !initialVoice.pillClass.includes('is-on')
      && !initialVoice.pillClass.includes('is-denied')
      && initialVoice.pillPressed === 'false'
      && initialVoice.warnHidden === true
      && initialVoice.callBannerHidden === true
      && initialVoice.voiceHintHidden === false
      && initialVoice.listeningHidden === true,
    JSON.stringify(initialVoice),
  )

  await page.keyboard.type('Tr')
  // After a call the app puts the chat composer in front (view change, repaint): it must not take the keys.
  await page.evaluate(() => document.querySelector('#sayinput').focus())
  await page.keyboard.type('ès')
  // A click on the composer behind the window does not take them either.
  await page.click('#sayinput', { force: true })
  await page.keyboard.type(' bien')
  const texts = await page.evaluate(() => ({ fb: document.querySelector('.fb-text').value, chat: document.querySelector('#sayinput').value }))
  check('every letter lands in the feedback', texts.fb === 'Très bien', JSON.stringify(texts.fb))
  check('nothing lands in the chat', texts.chat === '', JSON.stringify(texts.chat))

  // Opt-in dictation: clicking Dictate isolates the room and shows the amber banner;
  // clicking again stops dictation, restores the room immediately, and keeps typed text + focus.
  await page.click('.fb-mic-pill')
  await page.waitForSelector('.fb-mic-pill.is-on', { timeout: 5000 })
  const dictating = await page.evaluate(() => ({
    voiceEvents: window.voiceEvents.slice(),
    callBannerHidden: document.querySelector('.fb-call-banner')?.hidden,
    voiceHintHidden: document.querySelector('.fb-voice-hint')?.hidden,
    listeningHidden: document.querySelector('.fb-live')?.hidden,
    pillPressed: document.querySelector('.fb-mic-pill')?.getAttribute('aria-pressed'),
  }))
  check(
    'clicking Dictate isolates voice room and shows deafened banner',
    dictating.voiceEvents.length === 1
      && dictating.voiceEvents[0] === true
      && dictating.callBannerHidden === false
      && dictating.voiceHintHidden === true
      && dictating.listeningHidden === false
      && dictating.pillPressed === 'true',
    JSON.stringify(dictating),
  )

  await page.click('.fb-mic-pill')
  await page.waitForSelector('.fb-mic-pill.is-off', { timeout: 5000 })
  const stopped = await page.evaluate(() => ({
    voiceEvents: window.voiceEvents.slice(),
    callBannerHidden: document.querySelector('.fb-call-banner')?.hidden,
    voiceHintHidden: document.querySelector('.fb-voice-hint')?.hidden,
    warnHidden: document.querySelector('.fb-mic-warn')?.hidden,
    listeningHidden: document.querySelector('.fb-live')?.hidden,
    text: document.querySelector('.fb-text')?.value,
    active: document.activeElement?.className || '',
  }))
  check(
    'stopping dictation restores voice room immediately without red warning and preserves text + focus',
    stopped.voiceEvents.length === 2
      && stopped.voiceEvents[1] === false
      && stopped.callBannerHidden === true
      && stopped.voiceHintHidden === false
      && stopped.warnHidden === true
      && stopped.listeningHidden === true
      && stopped.text === 'Très bien'
      && stopped.active === 'fb-text',
    JSON.stringify(stopped),
  )

  // Two images pasted at once: both kept (a1c622f), both seen as thumbnails.
  await page.evaluate(async () => {
    const png = async (color) => {
      const c = document.createElement('canvas'); c.width = 320; c.height = 200
      const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, 320, 200)
      return await new Promise((resolve) => c.toBlob((b) => resolve(new File([b], `${color}.png`, { type: 'image/png' })), 'image/png'))
    }
    const data = new DataTransfer()
    data.items.add(await png('red'))
    data.items.add(await png('blue'))
    document.querySelector('.fb-text').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await page.waitForFunction(() => document.querySelectorAll('.fb-shot').length === 2, null, { timeout: 5000 }).catch(() => {})
  const thumbs = await page.$$eval('.fb-shot img', (imgs) => imgs.map((i) => ({ w: i.naturalWidth, shown: i.getBoundingClientRect().width > 0 })))
  check('two pasted images, two visible thumbnails', thumbs.length === 2 && thumbs.every((x) => x.w > 0 && x.shown), JSON.stringify(thumbs))
  check('the last picture is big, ready to be drawn on', await page.$eval('.fb-shot:last-child', (el) => el.classList.contains('is-zoomed')) && await page.$eval('.fb-stage', (el) => !el.hidden))

  await page.click('.fb-shot:nth-child(2) .fb-shot-open')
  const zoom = await page.$eval('.fb-stage', (el) => { const img = el.querySelector('img'); const r = el.getBoundingClientRect(); return { hidden: el.hidden, h: r.height, w: img.naturalWidth } })
  check('a click on a thumbnail shows it big', !zoom.hidden && zoom.h > 100 && zoom.w > 0, JSON.stringify(zoom))
  check('the clicked thumbnail is marked', await page.$eval('.fb-shot:nth-child(2)', (el) => el.classList.contains('is-zoomed')))

  await page.click('.fb-shot:nth-child(2) .fb-remove')
  check('removing the big image shows the other one', await page.$eval('.fb-stage', (el) => !el.hidden))
  check('one image left', (await page.$$('.fb-shot')).length === 1)
  check('the keyboard is back in the feedback after removing', (await active()) === 'fb-text', await active())

  // Drawn on in the window itself: a red line, a black box, and what leaves has both in its pixels.
  const pic = await page.locator('.fb-stage-pic canvas').boundingBox()
  const drag = async (x1, y1, x2, y2) => {
    await page.mouse.move(pic.x + pic.width * x1, pic.y + pic.height * y1)
    await page.mouse.down()
    await page.mouse.move(pic.x + pic.width * x2, pic.y + pic.height * y2, { steps: 6 })
    await page.mouse.up()
  }
  await page.click('.fb-stage button:has-text("Entourer")')
  await drag(0.1, 0.5, 0.4, 0.5)
  await page.click('.fb-stage button:has-text("Masquer")')
  await drag(0.6, 0.2, 0.9, 0.8)

  await page.click('.fb-send')
  await page.waitForFunction(() => window.sent.length === 1, null, { timeout: 5000 }).catch(() => {})
  const sent = await page.evaluate(() => window.sent[0])
  check('what is sent is what was seen', sent?.text === 'Très bien' && sent?.shots?.length === 1, JSON.stringify({ text: sent?.text, shots: sent?.shots?.length }))

  const seen = await page.evaluate(async (shot) => {
    const image = new Image()
    image.src = typeof shot === 'string' ? shot : shot.data ?? shot.url
    await image.decode()
    const c = document.createElement('canvas'); c.width = image.naturalWidth; c.height = image.naturalHeight
    const g = c.getContext('2d'); g.drawImage(image, 0, 0)
    const at = (x, y) => [...g.getImageData(Math.round(c.width * x), Math.round(c.height * y), 1, 1).data.slice(0, 3)]
    return { line: at(0.25, 0.5), box: at(0.75, 0.5), plain: at(0.5, 0.1) }
  }, sent?.shots?.[0]).catch((error) => ({ error: String(error) }))
  check('the red line is in the picture sent', seen.line?.[0] > 200 && seen.line?.[2] < 120, JSON.stringify(seen))
  check('what is hidden is black in the picture sent', seen.box?.every((n) => n < 30), JSON.stringify(seen))

  await page.evaluate(() => window.fb.close())
  await page.evaluate(() => document.querySelector('#sayinput').focus())
  check('once closed, the chat takes the keyboard again', (await active()) === 'sayinput', await active())

  await page.evaluate(() => window.fb.open())
  check('a sent message does not return as a draft', await page.inputValue('.fb-text') === '')
  await page.fill('.fb-text', 'Private draft')
  await page.evaluate(() => { window.fb.close(); return window.fb.open() })
  check('closing by accident preserves unsent text', await page.inputValue('.fb-text') === 'Private draft')
  await page.evaluate(() => { window.fb.reset(); return window.fb.open() })
  check('switching accounts discards an unsent draft', await page.inputValue('.fb-text') === '')
  await page.evaluate(() => window.fb.close())

  // Closing the dialog while dictation is active must immediately restore voice room audio.
  await page.evaluate(() => { window.voiceEvents.length = 0; void window.fb.open() })
  await page.waitForSelector('#fbmodal[open] .fb-mic-pill')
  await page.click('.fb-mic-pill')
  await page.waitForSelector('.fb-mic-pill.is-on', { timeout: 5000 })
  await page.evaluate(() => window.fb.close())
  const closeEvents = await page.evaluate(() => window.voiceEvents.slice())
  check(
    'closing modal while dictating restores voice room',
    closeEvents.length === 2 && closeEvents[0] === true && closeEvents[1] === false,
    JSON.stringify(closeEvents),
  )

  // Denied mic permission must show the error banner and give the voice room back as it was. Since 486775b5 the room
  // is isolated as Dictate is clicked, before the microphone answers (no window where the room hears the dictation),
  // so a denial must undo it at once: one isolate, one restore, no deafened banner left.
  await page.evaluate(() => {
    window.voiceEvents.length = 0
    navigator.mediaDevices.getUserMedia = async () => {
      const err = new Error('denied')
      err.name = 'NotAllowedError'
      throw err
    }
    void window.fb.open()
  })
  await page.waitForSelector('#fbmodal[open] .fb-mic-pill')
  await page.click('.fb-mic-pill')
  await page.waitForSelector('.fb-mic-pill.is-denied', { timeout: 5000 })
  const denied = await page.evaluate(() => ({
    voiceEvents: window.voiceEvents.slice(),
    warnHidden: document.querySelector('.fb-mic-warn')?.hidden,
    callBannerHidden: document.querySelector('.fb-call-banner')?.hidden,
  }))
  check(
    'denied mic shows error banner and leaves voice room unmuted and undeafened',
    denied.voiceEvents.join() === 'true,false' && denied.warnHidden === false && denied.callBannerHidden === true,
    JSON.stringify(denied),
  )
  await page.evaluate(() => window.fb.close())

  // Words are written while they are said, stay as corrected by hand, and Send waits for the last sentence.
  await page.evaluate(() => {
    const w = window
    // A voice: half a second of tone, then as long without, for as long as it is on.
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext(); const tone = ctx.createOscillator(); const gain = ctx.createGain(); const out = ctx.createMediaStreamDestination()
      gain.gain.value = 0.4; tone.connect(gain); gain.connect(out); tone.start()
      w.talk = (on) => { gain.gain.value = on ? 0.4 : 0 }
      return out.stream
    }
    w.say = true
    w.asked.length = 0
    w.sent.length = 0
    void w.fb.open()
  })
  await page.fill('.fb-text', 'Avant.')
  await page.click('.fb-mic-pill')
  await page.waitForFunction(() => document.querySelector('.fb-text').value === 'Avant. les mots', null, { timeout: 6000 }).catch(() => {})
  check('words show while they are being said', await page.inputValue('.fb-text') === 'Avant. les mots', await page.inputValue('.fb-text'))
  await page.waitForTimeout(1000)
  const lives = await page.evaluate(() => window.asked.filter((a) => a.live).length)
  check('what is said so far is asked again and again', lives >= 3, `${lives} requests`)
  await page.click('.fb-send')
  await page.waitForFunction(() => window.sent.length === 1, null, { timeout: 5000 }).catch(() => {})
  const spoken = await page.evaluate(() => window.sent[0])
  check('Send waits for the last sentence', spoken?.text === 'Avant. Les mots dits.' && spoken?.spoken === true, JSON.stringify(spoken?.text))
  await page.evaluate(() => { window.fb.close(); return window.fb.open() })
  await page.click('.fb-mic-pill')
  await page.waitForFunction(() => document.querySelector('.fb-text').value === 'les mots', null, { timeout: 6000 }).catch(() => {})
  await page.fill('.fb-text', 'corrigé')
  await page.evaluate(() => window.talk(false))
  await page.waitForTimeout(1100)
  check('a sentence corrected by hand stays as written', await page.inputValue('.fb-text') === 'corrigé', await page.inputValue('.fb-text'))
  await page.evaluate(() => {
    window.voiceEvents.length = 0
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  check('the microphone closes when the page goes behind', await page.evaluate(() => window.voiceEvents.join() === 'false' && document.querySelector('.fb-mic-pill').classList.contains('is-off')))
  // A send that failed keeps its number, the next message has another.
  await page.evaluate(() => { window.sent.length = 0; window.fail = true })
  await page.click('.fb-send')
  await page.waitForSelector('.fb-note.bad')
  await page.evaluate(() => { window.fail = false })
  await page.click('.fb-send')
  await page.waitForSelector('.fb-sent-msg')
  await page.evaluate(() => { window.fb.close(); return window.fb.open() })
  await page.fill('.fb-text', 'Un autre')
  await page.click('.fb-send')
  await page.waitForFunction(() => window.sent.length === 3, null, { timeout: 5000 }).catch(() => {})
  const ids = await page.evaluate(() => window.sent.map((m) => m.id))
  check('tried again, the same feedback; written again, another one', ids.length === 3 && /^[0-9a-f]{32}$/.test(ids[0]) && ids[0] === ids[1] && ids[1] !== ids[2], ids.join(' '))
  await page.evaluate(() => window.fb.reset())
  check('no page error', errors.length === 0, errors.join(' | '))
} finally {
  await browser.close()
  srv.close()
  rmSync(work, { recursive: true, force: true })
}
if (failures.length) { console.log(`\n${failures.length} failed`); process.exit(1) }
console.log('\nall ok')
