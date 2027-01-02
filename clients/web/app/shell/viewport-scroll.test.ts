import { beforeEach, expect, test } from 'bun:test'
import {
  captureVisibleChatScroll, enterChatScrollScope, isProgrammaticScroll, resetAllViewportScrolls, restoreChatScrollPosition, scrollBoxHidden, scrollBoxShown,
} from './viewport-scroll'

const scope = 'room:https://a.test:1'
/** Lines as the page has them: 45 of 40 px, in a box of this height. */
function linesOf(clientHeight: number, scrollTop: number): HTMLElement {
  const box = { clientHeight, scrollTop, scrollHeight: 1800, getBoundingClientRect: () => ({ top: 0 }) }
  const rows = Array.from({ length: 45 }, (_, i) => ({ dataset: { message: String(i + 1) }, getBoundingClientRect: () => ({ top: i * 40 - box.scrollTop, bottom: (i + 1) * 40 - box.scrollTop }) }))
  return Object.assign(box, {
    querySelectorAll: () => rows,
    querySelector: (what: string) => rows.find((row) => what.includes(`"${row.dataset.message}"`)) ?? null,
  }) as unknown as HTMLElement
}

beforeEach(() => { resetAllViewportScrolls(); enterChatScrollScope(scope) })

test('a box shown again and scrolled by the browser keeps the last line', () => {
  const lines = linesOf(600, 1200)
  captureVisibleChatScroll(lines, scope, true)
  scrollBoxHidden(lines)
  // Shown while the writing bar has no height yet: the browser stops 46 px short, and says it scrolled.
  lines.scrollTop = 1154
  expect(isProgrammaticScroll(lines)).toBe(true)
  captureVisibleChatScroll(lines, scope, false)
  scrollBoxShown(lines)
  expect(restoreChatScrollPosition(lines, scope)).toBe('pinned_bottom')
})

test('and the line being read, when it was higher up', () => {
  const lines = linesOf(600, 405)
  captureVisibleChatScroll(lines, scope, false)
  scrollBoxHidden(lines)
  lines.scrollTop = 0
  captureVisibleChatScroll(lines, scope, false)
  scrollBoxShown(lines)
  expect(restoreChatScrollPosition(lines, scope)).toBe('restored_up')
  expect(lines.scrollTop).toBe(405)
})

test('once shown, the reader scrolls for real; another box never stopped', async () => {
  const lines = linesOf(600, 1200), bubble = linesOf(300, 0)
  scrollBoxHidden(lines); scrollBoxHidden(lines)
  expect(isProgrammaticScroll(bubble)).toBe(false)
  scrollBoxShown(lines)
  expect(isProgrammaticScroll(lines)).toBe(false)
  lines.scrollTop = 400
  captureVisibleChatScroll(lines, scope, false)
  lines.scrollTop = 1200
  expect(restoreChatScrollPosition(lines, scope)).toBe('restored_up')
  expect(lines.scrollTop).toBe(400)
})
