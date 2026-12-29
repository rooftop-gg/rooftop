import { expect, test } from 'bun:test'
import { localInterpreter } from './interpreter'

const audio = { kind: 'audio', readyState: 'live' } as MediaStreamTrack
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

function setup() {
  const events: string[] = []
  const controller = new AbortController()
  let result: (text: string, final?: boolean) => void = () => {}
  let done = () => {}
  const state = {
    volume: 0.6,
    localVoice: true,
    installed: true,
    translate: async (text: string) => text.toUpperCase(),
  }
  class Speech {
    private local = false
    get processLocally() { return this.local }
    set processLocally(next: boolean) { this.local = next }
    static async available(opts: { processLocally: boolean }) {
      if (!opts.processLocally) throw Error('cloud')
      return state.installed ? 'available' : 'downloadable'
    }
    static async install() { events.push('install'); return true }
    onresult?: (event: unknown) => void
    onstart?: () => void
    start(track: MediaStreamTrack) {
      expect(track).toBe(audio)
      expect(this.local).toBe(true)
      result = (text, final = true) => this.onresult?.({ resultIndex: 0, results: [{ isFinal: final, 0: { transcript: text } }] })
      this.onstart?.()
    }
    abort() { events.push('abort') }
  }
  class Utterance {
    constructor(readonly text: string) {}
    volume = 0
    onend = () => {}
  }
  const browser = {
    webkitSpeechRecognition: Speech,
    SpeechSynthesisUtterance: Utterance,
    speechSynthesis: {
      getVoices: () => [{ localService: state.localVoice, lang: 'fr-FR' }],
      speak: (u: Utterance) => { events.push(u.text); expect(u.volume).toBe(state.volume); done = u.onend },
      cancel: () => events.push('cancel'),
    },
    Translator: {
      availability: async () => state.installed ? 'available' : 'downloadable',
      create: async () => ({ translate: state.translate, destroy: () => events.push('destroy') }),
    },
  }
  const start = () => localInterpreter(browser as unknown as Parameters<typeof localInterpreter>[0])!(
    audio, 'en-US', 'fr', controller.signal, {
      started: () => events.push('start'), fail: () => events.push('fail'), volume: () => state.volume,
      download: async language => { events.push(language) },
    })
  return { start, state, events, stop: () => controller.abort(), end: () => done(),
    say: (text: string, final = true) => result(text, final) }
}

test('speech and translation downloads require separate confirmation, no network speech fallback', async () => {
  const fixture = setup()
  fixture.state.installed = false
  await fixture.start()
  expect(fixture.events).toEqual(['en-US', 'install', 'en-US → fr', 'start'])
  fixture.stop()
  const remote = setup()
  remote.state.localVoice = false
  await expect(remote.start()).rejects.toThrow('unavailable')
  expect(remote.events).toEqual([])
})

test('only final phrases play and multiple results wait for the voice to finish', async () => {
  const f = setup()
  await f.start()
  f.say('partial', false)
  f.say('first')
  await tick()
  f.say('second')
  f.say('third')
  expect(f.events).toEqual(['start', 'FIRST'])
  f.end()
  await tick()
  expect(f.events).toEqual(['start', 'FIRST', 'SECOND THIRD'])
  f.stop()
  expect(f.events.slice(-3).sort()).toEqual(['abort', 'cancel', 'destroy'])
})

test('a late translation cannot play after leaving the room or silencing the participant', async () => {
  for (const leave of [true, false]) {
    const f = setup()
    let finish!: (text: string) => void
    f.state.translate = async () => new Promise(resolve => { finish = resolve })
    await f.start()
    f.say('first')
    if (leave) f.stop()
    else f.state.volume = 0
    finish('stale')
    await tick()
    expect(f.events).not.toContain('stale')
    f.stop()
  }
})
