/** Choosing what to watch: a link pasted in. */

import { parseWatchTarget } from '../../../shared/protocol'
import { textButton } from '../buttons'
import { el } from './helpers'
import type { WatchStageDeps } from './types'

/** What it uses of createWatchController. */
interface Uses {
  deps: WatchStageDeps
  markLocalStartJoin: (channelId: string) => void
  tr: (fr: string, en: string) => string
}

export function urlFormPart({ deps, markLocalStartJoin, tr }: Uses) {
  function buildUrlForm(channelId: string, hasActive: boolean, onSubmitted?: () => void): HTMLElement {
    const form = el('form', 'wt-form')
    const input = el('input', 'wt-input')
    input.type = 'text'
    input.placeholder = tr('Lien YouTube ou Twitch (live, VOD, clip)…', 'YouTube or Twitch link (live, VOD, clip)…')
    input.autocomplete = 'off'
    input.spellcheck = false
    const playBtn = el('button', 'b b-main b-sm', hasActive ? tr('Lire maintenant', 'Play now') : tr('Lancer', 'Start'))
    playBtn.type = 'submit'
    const submitAs = (op: 'start' | 'queue_add') => {
      const target = parseWatchTarget(input.value)
      if (!target) {
        deps.notify(tr('Lien YouTube ou Twitch invalide.', 'Invalid YouTube or Twitch link.'), 'warn')
        input.focus()
        return
      }
      if (op === 'start') {
        deps.onRadioStopRoom(channelId)
        markLocalStartJoin(channelId)
      }
      deps.sendWatch(channelId, {
        op,
        videoId: target.videoId,
        ...(target.provider === 'twitch' ? { provider: 'twitch', ...(target.kind ? { kind: target.kind } : {}) } : {}),
        ...(target.defaultTitle ? { title: target.defaultTitle } : {}),
        ...(target.live ? { live: true } : {}),
      })
      input.value = ''
      onSubmitted?.()
    }
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      submitAs('start')
    })
    form.append(input, playBtn)
    if (hasActive) {
      const addBtn = textButton('b b-soft b-sm', tr('+ File', '+ Queue'), () => submitAs('queue_add'))
      form.append(addBtn)
    }
    return form
  }
  return { buildUrlForm }
}
