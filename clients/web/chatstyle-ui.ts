import {
  colorizeRun,
  parseRpSegments,
  resolveStyleForView,
  resolveStylePalette,
  type ChatStyleView,
  type MessagePersona,
  type ResolvedMessageStyle,
  type StyledRun,
  chatTextSurfaces,
} from '../../shared/profiles'

/** Every colour a chat line's words can sit on now (`chatTextSurfaces`), the page's theme read from its CSS. */
export function themeChatSurfaces(isLight: boolean, roomBg = ''): string[] {
  const css = getComputedStyle(document.documentElement)
  const hex = (name: string, fallback: string): string => {
    const v = css.getPropertyValue(name).trim()
    return /^#[0-9a-f]{6}$/i.test(v) ? v.toUpperCase() : fallback
  }
  return chatTextSurfaces({
    s0: hex('--s0', isLight ? '#F4F2ED' : '#111216'),
    s1: hex('--s1', isLight ? '#FCFBF9' : '#18191F'),
    s2: hex('--s2', isLight ? '#ECE9E2' : '#21222A'),
    accent: hex('--accent', isLight ? '#5645E8' : '#6554FA'),
    isLight,
  }, roomBg || undefined)
}

/** Build a non-selectable inline frame glyph span (`« `, `✦ `, etc.) in the resolved frame accent color. */
export function makeFrameGlyph(glyph: string, color: string): HTMLSpanElement {
  const span = document.createElement('span')
  span.className = 'cs-frame'
  span.setAttribute('aria-hidden', 'true')
  span.style.color = color
  span.textContent = glyph
  return span
}

/**
 * Append a plain text segment with expressive 2026 mIRC/MSN styling (fonts, 1/2 letter & word colors,
 * gradients, pill bg, colored underline, native *action* / (( ooc )) RP segments) while keeping plain
 * fallback and safe DOM creation (zero innerHTML).
 * Follows the canonical `resolveStyleForView` contract shared across Web, Desktop, Android, and iOS.
 */
export function appendStyledText(
  host: HTMLElement,
  text: string,
  persona: MessagePersona | undefined,
  view: ChatStyleView,
  isLight: boolean,
  renderMentions: (chunk: string) => (string | Node)[],
  surfaces: readonly string[] = [],
  preResolved?: ResolvedMessageStyle,
): void {
  const resolved = preResolved ?? resolveStyleForView(persona?.style, persona?.color, view, isLight, surfaces)
  if (!resolved.expressive) {
    host.append(...renderMentions(text))
    return
  }

  for (const seg of parseRpSegments(text)) {
    if (seg.kind === 'ooc') {
      const s = document.createElement('span')
      s.className = 'cs-ooc'
      s.append(...renderMentions(seg.text))
      host.append(s)
      continue
    }
    if (seg.kind === 'action') {
      const s = document.createElement('span')
      s.className = 'cs-action'
      s.append(...renderMentions(seg.text))
      host.append(s)
      continue
    }
    // Preserve @mention, #channel, <t:>, and custom emoji nodes cleanly; colorize plain text chunks around them.
    const pieces = renderMentions(seg.text)
    if (resolved.mode === 'plain' || resolved.mode === 'pill') {
      host.append(...pieces)
      continue
    }
    const palette = resolveStylePalette(persona?.style, persona?.color)
    const colorize = (words: string) => colorizeRun(words, resolved.mode, resolved.primary, resolved.secondary, isLight, surfaces, palette)
    for (const run of colorizeAround(pieces, isEmojiPicture, colorize)) {
      if (!('text' in run)) {
        host.append(run.node)
      } else if (!run.color) {
        host.append(document.createTextNode(run.text))
      } else {
        const span = document.createElement('span')
        span.style.color = run.color
        span.textContent = run.text
        host.append(span)
      }
    }
  }
}

/** Stands for one emoji's picture while the words around it get their colours. */
const PICTURE = '\uFFFC'

/**
 * Colours the words of a message, an emoji drawn as a picture counting for one letter: a gradient goes on across it
 * instead of starting again after each one. Any other node (a mention, a channel) ends the run, as it always did.
 */
export function colorizeAround<N extends object>(
  pieces: readonly (string | N)[],
  isPicture: (node: N) => boolean,
  colorize: (words: string) => StyledRun[],
): (StyledRun | { node: N })[] {
  const out: (StyledRun | { node: N })[] = []
  let words = ''
  // What each PICTURE of `words` stands for, in order; null for one the person wrote themselves.
  let pictures: (N | null)[] = []
  const flush = (): void => {
    let next = 0
    for (const run of colorize(words)) {
      let text = ''
      for (const part of run.text.split(/(\uFFFC)/)) {
        const node = part === PICTURE ? pictures[next++] : null
        if (!node) { text += part; continue }
        if (text) out.push({ ...run, text })
        out.push({ node })
        text = ''
      }
      if (text) out.push({ ...run, text })
    }
    words = ''
    pictures = []
  }
  for (const piece of pieces) {
    if (typeof piece === 'string') {
      for (const char of piece) if (char === PICTURE) pictures.push(null)
      words += piece
    } else if (isPicture(piece)) {
      pictures.push(piece)
      words += PICTURE
    } else {
      flush()
      out.push({ node: piece })
    }
  }
  flush()
  return out
}

const isEmojiPicture = (node: Node): boolean => 'classList' in node && (node as Element).classList.contains('rt-emoji')

/** Decorate a message body container with font, bold/italic/underline/strike, pill ribbon, and optional non-selectable mIRC frames. */
export function decorateMsgBody(
  body: HTMLElement,
  persona: MessagePersona | undefined,
  view: ChatStyleView,
  isLight: boolean,
  surfaces: readonly string[] = [],
  attachFrames = true,
  preResolved?: ResolvedMessageStyle,
): void {
  const resolved = preResolved ?? resolveStyleForView(persona?.style, persona?.color, view, isLight, surfaces)
  if (!resolved.expressive) return
  if (resolved.font !== 'modern') body.classList.add(`cs-font-${resolved.font}`)
  if (resolved.bold) body.classList.add('cs-bold')
  if (resolved.italic) body.classList.add('cs-italic')
  if (resolved.underline) {
    body.classList.add('cs-underline')
    body.style.setProperty('--cs-ul', resolved.accent)
  }
  if (resolved.strike) body.classList.add('cs-strike')
  if (resolved.pill) {
    body.classList.add('cs-pill')
    body.style.setProperty('--cs-pill-bg', resolved.pill.pillBg)
    body.style.setProperty('--cs-pill-bd', resolved.pill.border)
    body.style.setProperty('--cs-pill-fg', resolved.pill.pillText)
  }
  if (attachFrames) {
    if (resolved.frameOpen) body.prepend(makeFrameGlyph(resolved.frameOpen, resolved.frameColor))
    if (resolved.frameClose) body.append(makeFrameGlyph(resolved.frameClose, resolved.frameColor))
  }
}
