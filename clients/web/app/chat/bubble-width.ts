/**
 * A bubble as wide as the longest line of its words, as on the desktop app (chat_line/dm_bubble.rs). CSS alone leaves
 * one whose words wrap at its widest, with an empty strip on its right.
 */

/** What a bubble's words were last measured in: the room they had, and the size of the text. */
const measured = new WeakMap<HTMLElement, string>()
/** Lines whose size is watched: a window resized, the panel of a call opened. */
const watched = new WeakSet<HTMLElement>()
const resized = new ResizeObserver((all) => { for (const { target } of all) hugBubbles(target as HTMLElement) })

const ruler = document.createElement('canvas').getContext('2d')
/** How wide a space is in this typeface: a browser counts the one a line was cut at. */
function spaceIn(font: string): number {
  if (!ruler) return 0
  ruler.font = font
  ruler.textRendering = 'geometricPrecision'
  return ruler.measureText(' ').width
}
/** Only words: a picture, a card, a list or a field keeps the width it asks for. */
const ONLY_WORDS = ':scope > :not(.msgtext, .msg-fold, .msg-expand, .sendstate, .edited)'
const inLine = (el: Element): boolean => /^(inline|contents|none)/.test(getComputedStyle(el).display)
function onlyWords(bubble: HTMLElement): boolean {
  if (bubble.querySelector(ONLY_WORDS)) return false
  return [...bubble.querySelectorAll('.msgtext *')].every(inLine)
}
/** The width of the longest line; 0 when all of it is on one, which CSS already hugs. */
function longestLine(bubble: HTMLElement): number {
  const range = document.createRange()
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity, line = 0
  const add = (rects: Iterable<DOMRect>): void => {
    for (const one of rects) {
      if (!one.width) continue
      left = Math.min(left, one.left); right = Math.max(right, one.right)
      top = Math.min(top, one.top); bottom = Math.max(bottom, one.bottom); line = Math.max(line, one.height)
    }
  }
  const walk = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) { range.selectNodeContents(walk.currentNode); add(range.getClientRects()) }
  for (const picture of bubble.querySelectorAll('img')) add(picture.getClientRects())
  return bottom - top < line * 1.6 ? 0 : right - left
}

export function hugBubbles(lines: HTMLElement): void {
  if (!watched.has(lines)) { watched.add(lines); resized.observe(lines) }
  if (!lines.parentElement?.classList.contains('dm-bubbles')) return
  const key = `${lines.clientWidth}:${document.documentElement.style.getPropertyValue('--font-scale')}`
  if (!lines.clientWidth) return
  const due = [...lines.querySelectorAll<HTMLElement>(':scope > p > .bub')].filter((one) => measured.get(one) !== key)
  if (!due.length) return
  // All written, then all read, then all written: the page is laid out a few times, however many there are.
  for (const one of due) { one.style.width = ''; measured.set(one, key) }
  const found = due.map((one) => {
    const line = onlyWords(one) ? longestLine(one) : 0
    if (!line) return null
    const { paddingLeft, paddingRight, borderLeftWidth, borderRightWidth, font } = getComputedStyle(one)
    const edges = parseFloat(paddingLeft) + parseFloat(paddingRight) + parseFloat(borderLeftWidth) + parseFloat(borderRightWidth)
    return { one, line, edges, space: spaceIn(font), tall: one.offsetHeight }
  }).filter((it) => it !== null)
  // Without that space first, then with it when the longest line had none. Held when the same words are on the same lines.
  let rest = found
  for (const cut of [true, false]) {
    for (const it of rest) it.one.style.width = `${Math.ceil(it.line - (cut ? it.space : 0) + it.edges)}px`
    rest = rest.filter((it) => {
      const now = longestLine(it.one)
      return it.one.offsetHeight !== it.tall || Math.min(Math.abs(now - it.line), Math.abs(now - it.line + it.space)) > 0.6
    })
  }
  // A line that still does not hold (the edge of a mention at its end) keeps its first width.
  for (const it of rest) it.one.style.width = ''
}
// The words measured before their typeface came are measured again with it.
void document.fonts?.ready.then(() => {
  for (const lines of document.querySelectorAll<HTMLElement>('.dm-bubbles > .lines')) {
    for (const one of lines.querySelectorAll<HTMLElement>(':scope > p > .bub')) measured.delete(one)
    hugBubbles(lines)
  }
})
