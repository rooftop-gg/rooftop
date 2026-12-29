/** An interpreter for one remote microphone. Nothing here opens the local mic or calls a server. */
type Pack = 'available' | 'downloadable' | 'downloading' | 'unavailable'
type SpeechOptions = { langs: string[]; processLocally: true }
type Pair = { sourceLanguage: string; targetLanguage: string }
interface Recognition {
  processLocally: boolean
  lang: string
  continuous: boolean
  onstart: (() => void) | null
  onresult: ((event: SpeechRecognitionEvent) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start(track: MediaStreamTrack): void
  abort(): void
}
interface Recognizer {
  new(): Recognition
  available(options: SpeechOptions): Promise<Pack>
  install(options: SpeechOptions): Promise<boolean>
}
interface Translator {
  translate(text: string): Promise<string>
  destroy(): void
}
interface Browser {
  SpeechRecognition?: Recognizer
  webkitSpeechRecognition?: Recognizer
  Translator?: {
    availability(pair: Pair): Promise<Pack>
    create(options: Pair & { signal: AbortSignal }): Promise<Translator>
  }
  speechSynthesis: SpeechSynthesis
  SpeechSynthesisUtterance: typeof SpeechSynthesisUtterance
}

export function localInterpreter(browser = globalThis as unknown as Browser) {
  const Speech = browser.SpeechRecognition ?? browser.webkitSpeechRecognition
  const { Translator, speechSynthesis: synth, SpeechSynthesisUtterance: Utterance } = browser
  if (!Speech || !('processLocally' in Speech.prototype) || !Speech.available || !Speech.install ||
    !Translator?.availability || !Translator.create || !synth || !Utterance) return null

  return async (track: MediaStreamTrack, source: string, target: string, signal: AbortSignal, hooks: {
    volume(): number
    download(language: string): Promise<void>
    started(): void
    fail(): void
  }) => {
    const pair = { sourceLanguage: source.split('-')[0]!, targetLanguage: target }
    const options: SpeechOptions = { langs: [source], processLocally: true }
    const speaker = synth.getVoices().find(v => v.localService && v.lang.toLowerCase().split(/[-_]/)[0] === target)
    if (!speaker || track.kind !== 'audio' || track.readyState !== 'live') throw Error('unavailable')
    const [speech, translation] = await Promise.all([Speech.available(options), Translator.availability(pair)])
    if (signal.aborted) return
    if (speech === 'unavailable' || translation === 'unavailable') throw Error('unsupported')
    // A separate click grants browser activation for the first language download.
    if (speech !== 'available') {
      await hooks.download(source)
      if (signal.aborted) return
      if (!await Speech.install(options)) throw Error('install')
    }
    if (signal.aborted) return
    if (translation !== 'available') await hooks.download(source + ' → ' + target)
    if (signal.aborted) return
    const model = await Translator.create({ ...pair, signal })
    if (signal.aborted) { model.destroy(); return }
    signal.addEventListener('abort', () => model.destroy(), { once: true })
    if (!hooks.volume()) return

    const recognition = new Speech()
    recognition.processLocally = true
    if (!recognition.processLocally) throw Error('local_required')
    recognition.continuous = true
    recognition.onstart = () => {
      recognition.onstart = null
      hooks.started()
    }
    recognition.lang = source
    let speaking: SpeechSynthesisUtterance | null = null
    let translating = false
    let pending = ''
    let restart: ReturnType<typeof setTimeout> | undefined
    signal.addEventListener('abort', () => {
      clearTimeout(restart)
      recognition.onstart = recognition.onend = recognition.onerror = recognition.onresult = null
      recognition.abort()
      if (speaking) synth.cancel()
      pending = ''
    }, { once: true })

    // At most one utterance ahead: a fast speaker must not leave a long queue behind.
    const read = async (): Promise<void> => {
      if (!pending || translating || speaking || signal.aborted || !hooks.volume()) return
      translating = true
      try {
        const text = pending
        pending = ''
        const line = await model.translate(text)
        const volume = hooks.volume()
        if (signal.aborted || !volume) return
        const utterance = new Utterance(line)
        utterance.voice = speaker
        utterance.lang = speaker.lang
        utterance.volume = Math.min(1, volume)
        utterance.rate = 1.1
        utterance.onend = () => { speaking = null; void read() }
        utterance.onerror = event => {
          speaking = null
          if (signal.aborted) return
          if (event.error === 'canceled' || event.error === 'interrupted') void read()
          else hooks.fail()
        }
        speaking = utterance
        synth.speak(utterance)
      } catch {
        if (!signal.aborted) hooks.fail()
      } finally { translating = false }
    }
    recognition.onresult = event => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const item = event.results[i]
        if (item?.isFinal && item[0]?.transcript) pending = (pending + ' ' + item[0].transcript).trim().slice(-1000)
      }
      void read()
    }
    recognition.onerror = event => { if (event.error !== 'no-speech') hooks.fail() }
    // Local recognizers end even in continuous mode after a prolonged silence.
    recognition.onend = () => {
      restart = setTimeout(() => {
        if (!signal.aborted && hooks.volume()) {
          try { recognition.start(track) } catch { hooks.fail() }
        }
      }, 350)
    }
    recognition.start(track)
  }
}
