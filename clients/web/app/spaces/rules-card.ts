/**
 * The window of a server's rules, drawn from what it is given (no app state here, so a test can
 * draw it alone): what scrolls (banner, logo, welcome, rules) above a button that always shows,
 * whatever the height of the screen (a phone turned sideways is 360 px high).
 */
import { isSafeHttpUrl } from '../../../../shared/links'

export interface RulesCardParts {
  title: string
  rules: readonly string[]
  enter: string
  banner: HTMLElement | null
  logo: HTMLElement
}

export function rulesCard(parts: RulesCardParts): { back: HTMLElement; enter: HTMLButtonElement } {
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
    const one = document.createElement(tag)
    one.className = className
    if (text !== undefined) one.textContent = text
    return one
  }
  const back = el('div', 'asm-back srv-rules-back')
  const card = el('div', 'asm-card srv-rules-card')
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-modal', 'true')
  card.setAttribute('aria-label', parts.title)
  const scroll = el('div', 'srv-rules-scroll')
  if (parts.banner) scroll.append(parts.banner)
  const body = el('div', 'asm-body srv-rules-body')
  const list = el('ol', 'srv-rules-list')
  for (const rule of parts.rules) list.append(el('li', '', rule))
  body.append(parts.logo, el('h3', 'asm-title srv-rules-title', parts.title), list)
  scroll.append(body)
  const foot = el('div', 'srv-rules-foot')
  const enter = el('button', 'b b-main srv-rules-enter', parts.enter)
  enter.type = 'button'
  foot.append(enter)
  card.append(scroll, foot)
  back.append(card)
  return { back, enter }
}

/**
 * A server's site as its card links it: the host whole, on more lines if it must (a look-alike is
 * told by its end, `.example.com`), then what follows it, which may end in dots.
 */
export function siteLink(shown: { href: string; host: string; rest: string }, globe: string): HTMLAnchorElement {
  const link = document.createElement('a')
  link.className = 'srv-card-link srv-card-site'
  link.href = isSafeHttpUrl(shown.href) ? shown.href : '#'
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.innerHTML = globe
  const host = document.createElement('b')
  host.className = 'srv-card-host'
  host.textContent = shown.host
  link.append(host)
  if (shown.rest) {
    const rest = document.createElement('span')
    rest.textContent = shown.rest
    link.append(rest)
  }
  return link
}
