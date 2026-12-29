/** The buttons every screen makes: how they look and what they are called. What a click does is the screen's own. */
import { el } from './element'
import { icon } from './icons'

type Click = (event: HTMLElementEventMap['click']) => void

const button = (className: string, onClick?: Click): HTMLButtonElement => {
  const node = el('button', className)
  node.type = 'button'
  if (onClick) node.addEventListener('click', onClick)
  return node
}
/** Words alone. */
export const textButton = (className: string, text: string, onClick: Click): HTMLButtonElement => {
  const node = button(className, onClick)
  node.textContent = text
  return node
}
/** An icon, then words. */
export const iconTextButton = (className: string, glyph: string, text: string, onClick?: Click): HTMLButtonElement => {
  const node = button(className, onClick)
  node.innerHTML = icon(glyph)
  node.append(el('span', '', text))
  return node
}
/** An icon alone, named to a screen reader; nothing more shows under the mouse. */
export const plainGlyphButton = (className: string, glyph: string, says: string, onClick?: Click): HTMLButtonElement => {
  const node = button(className, onClick)
  node.innerHTML = icon(glyph)
  node.setAttribute('aria-label', says)
  return node
}
/** An icon alone: the same words name it to a screen reader and show under the mouse. */
export const glyphButton = (className: string, glyph: string, says: string, onClick?: Click): HTMLButtonElement => {
  const node = plainGlyphButton(className, glyph, says, onClick)
  node.title = says
  return node
}
