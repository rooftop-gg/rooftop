/** « + Salon » on the home: a name and a subject. */
import { tr } from '../../words'
import { make } from '../core'
import { button } from './dom'
import type { Home } from './types'

export function launchForm({ deps, state, close, redraw }: Home): HTMLFormElement {
  const form = make('form', 'hv-launch')
  const name = make('input', 'hv-launch-input')
  name.type = 'text'
  name.maxLength = 32
  name.placeholder = tr('Nom du salon (ex : Ranked, Chill, #releases…)', 'Room name (e.g. Ranked, Chill, #releases…)')
  const topic = make('input', 'hv-launch-topic')
  topic.type = 'text'
  topic.maxLength = 120
  topic.placeholder = tr('Sujet (optionnel)', 'Topic (optional)')

  const submit = button('', 'b b-main b-sm')
  submit.type = 'submit'
  submit.textContent = tr('Ouvrir', 'Open')
  const cancel = button('', 'b b-quiet b-sm')
  cancel.textContent = tr('Annuler', 'Cancel')
  cancel.addEventListener('click', () => { state.launchOpen = false; redraw() })
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    const called = name.value.trim()
    if (!called) { name.focus(); return }
    close()
    deps.createRoom(called, topic.value.trim())
  })
  form.append(name, topic, submit, cancel)
  return form
}
