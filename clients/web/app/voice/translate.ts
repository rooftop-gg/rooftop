import { TRANSLATE_LANGS, translateLangInfo, type TranslateLang } from '../../../../shared/translate'
import { localInterpreter } from '../../runtime/voice/interpreter'
import { tr } from '../../words'
import { voice, voiceNet } from '../core'
import { menu, reportError, showNoticeToast, trackZenhook, translateTargetLang } from '../index'

const regions: Record<TranslateLang, string> = {
  fr: 'FR', en: 'US', es: 'ES', pt: 'BR', de: 'DE', tr: 'TR', it: 'IT', nl: 'NL', pl: 'PL',
  ru: 'RU', uk: 'UA', ar: 'SA', ja: 'JP', ko: 'KR', zh: 'CN', hi: 'IN', vi: 'VN', id: 'ID',
}
let active: { id: string; stop(): void } | undefined
const stopLabel = () => tr('Arrêter de traduire', 'Stop translating')

function input(id: string) {
  const member = voiceNet.members.get(id)
  const seat = member?.voice
  // Speech synthesis uses the system output and cannot follow a custom headset route.
  if (!voice.channel || voiceNet.me === id || member?.left || !seat || seat.channel !== voice.channel ||
    seat.noClips || seat.muted || seat.listen || seat.deafened || seat.serverDeafened ||
    (voice.devices.output && voice.devices.output !== 'default')) return null
  return voice.heardVoice(id)
}

export function appendVoiceTranslation(box: HTMLElement, id: string): void {
  if (active?.id === id) {
    box.append(menu.item({ icon: 'globe', label: stopLabel(), run: active.stop }))
    return
  }
  const interpret = localInterpreter()
  if (!interpret || !input(id)) return
  const target = translateTargetLang()
  const destination = translateLangInfo(target)!.native
  // Start loading the system voice list before the user chooses the language.
  window.speechSynthesis.getVoices()
  box.append(menu.sub({
    icon: 'globe', label: tr('Traduire', 'Translate') + ' → ' + destination,
    dataset: { act: 'translate-voice' },
    build: list => {
      list.append(menu.note(tr('Privé (local uniquement)', 'Private (local only)')), menu.section(tr('Langue', 'Language')))
      for (const language of TRANSLATE_LANGS) {
        if (language.code === target) continue
        list.append(menu.item({
          label: language.native,
          dataset: { source: language.code },
          run: () => start(id, language.code, target, interpret),
        }))
      }
    },
  }))
}

function start(id: string, from: TranslateLang, to: TranslateLang, interpret: NonNullable<ReturnType<typeof localInterpreter>>): void {
  const track = input(id)?.track
  const room = voice.channel
  if (!track || !room) return
  active?.stop()
  const controller = new AbortController()
  const { signal } = controller
  const stop = () => controller.abort()
  active = { id, stop }
  let toast: HTMLElement | undefined
  const volume = () => {
    if (signal.aborted) return 0
    const now = input(id)
    if (voice.channel === room && now?.track === track) return now.volume
    stop()
    return 0
  }
  const check = () => { volume() }
  // The game mix may change without a new room or microphone event.
  const checkMix = setInterval(check, 250)
  const offVoice = voice.onChange(check)
  const offNet = voiceNet.onChange(check)
  track.addEventListener('ended', stop, { signal })
  window.addEventListener('pagehide', stop, { signal })
  signal.addEventListener('abort', () => {
    clearInterval(checkMix)
    offVoice()
    offNet()
    toast?.remove()
    active = undefined
  }, { once: true })
  const fail = () => {
    if (signal.aborted) return
    stop()
    reportError('voice_translation', new Error('local_interpreter_unavailable'))
    showNoticeToast(tr('Traduction indisponible pour le moment.', 'Translation is unavailable right now.'), 'warn')
  }
  const startup = setTimeout(fail, 120000)
  signal.addEventListener('abort', () => clearTimeout(startup), { once: true })
  const label = from.toUpperCase() + ' → ' + to.toUpperCase()
  toast = showNoticeToast(tr('Chargement…', 'Loading…') + ' ' + label, 'info', { label: stopLabel(), run: stop })
  void interpret(track, from + '-' + regions[from], to, signal, {
    volume, fail,
    download: language => new Promise<void>((resolve, reject) => {
      const timer = setTimeout(stop, 20000)
      signal.addEventListener('abort', () => { clearTimeout(timer); reject() }, { once: true })
      toast?.remove()
      toast = showNoticeToast(language, 'info', {
        label: tr('Télécharger', 'Download'),
        run: () => {
          clearTimeout(timer)
          toast = showNoticeToast(tr('Téléchargement…', 'Downloading…') + ' ' + language, 'info', { label: stopLabel(), run: stop })
          resolve()
        },
      }, 20000)
    }),
    started: () => {
      clearTimeout(startup)
      toast?.remove()
      toast = showNoticeToast(tr('Traduction…', 'Translating…') + ' ' + label, 'info', { label: stopLabel(), run: stop })
      trackZenhook('voice_translation_started')
    },
  }).catch(fail)
}
