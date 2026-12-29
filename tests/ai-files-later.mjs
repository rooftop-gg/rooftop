// The AI noise suppression weighs 11 MB (its model and engine). A page only looked at, the sign-in screen, does not
// take them; someone signed in gets them on their own before a call, and the first call goes through it.
import { signIn } from './account-service.mjs'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
// The files themselves, not the small modules that name them.
const BIG = /assets\/(DeepFilterNet3_onnx)[^/]*\.gz$|assets\/(df_bg)[^/]*\.wasm$|assets\/(livekit-client)[^/]*\.js$/

const r = await startRooftop()
try {
  const context = await r.browser.newContext({ locale: 'fr-FR', viewport: { width: 1280, height: 800 }, permissions: ['microphone'] })
  await context.addInitScript((address) => { window.rooftopConfig = { front: address } }, r.front)
  await context.route('https://zenhook.dev/**', (route) => route.abort())
  const asked = []
  context.on('request', (request) => { const one = BIG.exec(request.url()); if (one) asked.push(one.slice(1).find(Boolean)) })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`${r.accounts.url}/app/?e2e=1`)
  await page.waitForSelector('#door input')
  // Longer than the idle moment the app waits for (2.5 s at most).
  await wait(5000)
  check('the sign-in screen alone takes none of it', asked.length === 0, asked.join(' '))

  await signIn(page, 'ana@example.com', 'Ana')
  await until(() => page.evaluate(() => window.__rooftop?.net.status === 'online'))
  check('signed in, it comes by itself', !!(await until(() => Promise.resolve(['DeepFilterNet3_onnx', 'df_bg', 'livekit-client'].every((one) => asked.includes(one))), 8000)), asked.join(' '))
  check('once each', asked.length === 3, asked.join(' '))

  // The first call: the voice goes out through the AI suppression. (The suppression asks for its files again: the
  // site answers « not changed » from what is there, this test's server has no such answer.)
  await page.evaluate(() => window.__rooftop.voice.setSettings({ noise: 'ai' }))
  await r.talk({ page })
  const label = await until(() => page.evaluate(() => window.__rooftop.voice.mediaLive && window.__rooftop.voice.recordingSources().localMic?.label), 10_000)
  check('the first call goes through the AI suppression', label === 'MediaStreamAudioDestinationNode' && !(await page.evaluate(() => window.__rooftop.voice.noiseTrouble)), String(label))
  check('no page error', !errors.length, errors.join(' | '))
} catch (error) { check('ran to the end', false, error.stack) } finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
