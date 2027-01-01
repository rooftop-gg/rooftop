/** A small window in the middle of the page: a title, a cross, what it holds. One at a time; Escape, a click beside it or the cross closes it. */
import { glyphButton, textButton } from '../../buttons'
import { el } from '../../element'
import { t } from '../../words'

export interface SmallWindow {
  back: HTMLElement
  /** Where what it holds goes, under the title. */
  card: HTMLElement
  title(text: string): void
  close(): void
}
let current: SmallWindow | null = null
let serial = 0

/** Closed, the focus goes back where it was; gone or hidden meanwhile, to what `returnTo` finds. */
export function smallWindow(className: string, title: string, onClose?: () => void, returnTo?: () => HTMLElement | null): SmallWindow {
  current?.close()
  const from = document.activeElement
  const back = el('div', 'fwd-backdrop')
  const card = el('div', `fwd-modal ${className}`)
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-modal', 'true')
  const head = el('div', 'fwd-modal-head')
  const name = el('h3', '', title)
  name.id = `small-window-${++serial}`
  card.setAttribute('aria-labelledby', name.id)
  const close = (): void => {
    if (current !== made) return
    current = null
    document.removeEventListener('keydown', onKey, true)
    back.remove()
    if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true })
    if (from === document.body || document.activeElement !== from) returnTo?.()?.focus({ preventScroll: true })
    onClose?.()
  }
  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    close()
  }
  const made: SmallWindow = { back, card, title: (text) => { name.textContent = text }, close }
  document.addEventListener('keydown', onKey, true)
  back.addEventListener('pointerdown', (event) => { if (event.target === back) close() })
  head.append(name, glyphButton('b b-quiet b-icon b-sm', 'x', t.close, close))
  card.append(head)
  back.append(card)
  document.body.append(back)
  current = made
  return made
}

/** A question before something that cannot be taken back, `about` saying what it changes: nothing is done until its second button. */
export function askFirst(title: string, yes: string, run: () => void, about = '', returnTo?: () => HTMLElement | null): void {
  const asked = smallWindow('ask-first', title, undefined, returnTo)
  if (about) {
    const words = el('p', 'small-about', about)
    words.id = `small-window-about-${serial}`
    asked.card.setAttribute('aria-describedby', words.id)
    asked.card.append(words)
  }
  const foot = el('div', 'small-foot')
  const no = textButton('b b-soft', t.cancel, asked.close)
  foot.append(no, textButton('b b-danger ask-yes', yes, () => { asked.close(); run() }))
  asked.card.append(foot)
  no.focus()
}
