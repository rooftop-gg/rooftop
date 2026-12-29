// Two real local WebRTC participants. Substitute the browser's optional language packs
// and speech output so CI needs neither an OS voice nor network access to language services.
import assert from 'node:assert/strict'
import { startRooftop, until } from './harness.mjs'

const r = await startRooftop()
try {
  const listener = await r.person('Listener')
  const speaker = await r.person('Speaker')
  const page = listener.page
  page.setDefaultTimeout(6000)
  await r.talk(listener)
  await r.talk(speaker)
  const id = await speaker.page.evaluate(() => window.__rooftop.voiceNet.me)
  await page.click('#spacerail [data-space-slug=hub]')
  assert.ok(await until(() => page.evaluate(id => !!window.__rooftop.voice.heardVoice(id), id)))
  await page.evaluate(id => {
    const log = window.interpreterLog = []
    const replace = (key, value) => Object.defineProperty(window, key, { configurable: true, value })
    replace('SpeechRecognition', class {
      get processLocally() { return this.local }
      set processLocally(on) { this.local = on }
      static async available(opts) { return opts.processLocally ? 'available' : 'unavailable' }
      static async install() { throw Error('already installed') }
      start(track) {
        log.push([this.local, this.lang, track === window.__rooftop.voice.heardVoice(id).track])
        this.onstart()
        this.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'hello' } }] })
      }
      abort() { log.push('abort') }
    })
    replace('Translator', {
      availability: async () => 'available',
      create: async ({ sourceLanguage, targetLanguage }) => ({
        translate: async text => { log.push([sourceLanguage, targetLanguage, text]); return 'bonjour' },
        destroy: () => log.push('destroy'),
      }),
    })
    replace('SpeechSynthesisUtterance', class { constructor(text) { this.text = text } })
    replace('speechSynthesis', {
      getVoices: () => [{ lang: 'fr-FR', localService: false }, { lang: 'fr-FR', localService: true }],
      speak: u => log.push([u.text, u.voice.localService]),
      cancel: () => log.push('cancel'),
    })
  }, id)
  const person = page.locator('[data-cb-person="' + id + '"]').first()
  const events = () => page.evaluate(() => window.interpreterLog)
  const begin = async () => {
    await page.evaluate(() => { window.interpreterLog.length = 0 })
    await person.click({ button: 'right' })
    await page.locator('[data-act=translate-voice]').hover()
    await page.locator('[data-source=en]').click()
    assert.ok(await until(async () => (await events()).length >= 3, 3000))
    assert.deepEqual(await events(), [[true, 'en-US', true], ['en', 'fr', 'hello'], ['bonjour', true]])
  }
  const stopped = async () => {
    assert.ok(await until(async () => (await events()).length >= 6, 3000))
    assert.deepEqual((await events()).slice(3).sort(), ['abort', 'cancel', 'destroy'])
  }
  await begin()
  await page.evaluate(id => {
    const v = window.__rooftop.voice
    v.setListen(id, { ...v.listenTo(id), muted: true })
  }, id)
  await stopped()
  await page.evaluate(id => {
    const v = window.__rooftop.voice
    v.setListen(id, { ...v.listenTo(id), muted: false })
  }, id)
  await begin()
  await speaker.page.evaluate(() => window.__rooftop.voice.setAllowVoiceInClips(false))
  await stopped()
  await speaker.page.evaluate(() => window.__rooftop.voice.setAllowVoiceInClips(true))
  assert.ok(await until(() => page.evaluate(id => !window.__rooftop.voiceNet.members.get(id)?.voice?.noClips, id)))
  await begin()
  await page.evaluate(() => window.__rooftop.voice.leave())
  await stopped()
  assert.deepEqual(listener.errors, [])
  console.log('Voice translation uses the selected remote microphone and stops on mute, opt-out or leave')
} finally { await r.close() }
