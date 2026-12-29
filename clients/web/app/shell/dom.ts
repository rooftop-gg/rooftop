/** Small pieces the shell's parts are made of. */
import { make } from '../core'

export const button = (id: string, className = ''): HTMLButtonElement => {
  const one = make('button', className)
  one.type = 'button'
  if (id) one.id = id
  return one
}

/** A press or Enter/Space on a card opens it; its own buttons keep their keys. */
export function opens(el: HTMLElement, open: () => void): void {
  el.tabIndex = 0
  el.setAttribute('role', 'button')
  el.addEventListener('click', open)
  el.addEventListener('keydown', (e) => {
    if (e.target === el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open() }
  })
}

/** Where the cursor is in a field of `box`: called before a drawing takes the field out, gives what puts it back after. */
export function keepCursor(box: HTMLElement): () => void {
  const field = document.activeElement
  if (!(field instanceof HTMLInputElement) || !box.contains(field)) return () => {}
  const { selectionStart, selectionEnd } = field
  return () => {
    if (!field.isConnected) return
    field.focus({ preventScroll: true })
    field.setSelectionRange(selectionStart, selectionEnd)
  }
}

export const badgeText = (count: number): string => (count > 99 ? '99+' : String(count))

export function sectionHead(title: string, count = 0): HTMLElement {
  const h = make('div', 'hv-sechead')
  h.append(make('span', 'hv-sectitle', title))
  if (count > 0) h.append(make('i', 'hv-seccount', String(count)))
  return h
}
