import { expect, test } from 'bun:test'
import { MEMBER_ROWS, membersWindow } from './members-window'

const measure = { pitch: 46, gap: 2, head: 44 }
/** Where a person's row starts, with the headings above it. */
const topOf = (index: number, counts: readonly number[]): number => {
  let top = 0, before = 0
  for (const count of counts) {
    top += measure.head
    if (index < before + count) return top + (index - before) * measure.pitch
    top += count * measure.pitch
    before += count
  }
  return top
}

test('at the top, only the first rows are built', () => {
  expect(membersWindow(0, [3, 1997], measure)).toEqual({ from: 0, to: MEMBER_ROWS })
})

test('wherever one is, the rows in sight are built with a margin on both sides, and never the whole server', () => {
  for (const counts of [[2000], [3, 1997], [1, 1, 1, 400, 1, 5000], Array.from({ length: 60 }, () => 20)]) {
    const everyone = counts.reduce((sum, count) => sum + count, 0)
    for (let index = 0; index < everyone; index += 37) {
      const { from, to } = membersWindow(topOf(index, counts), counts, measure)
      expect(from).toBe(Math.max(0, index - MEMBER_ROWS))
      expect(to).toBe(index + MEMBER_ROWS)
    }
  }
})

test('a list that became shorter than where one was still shows its end', () => {
  expect(membersWindow(1e6, [10, 300], measure)).toEqual({ from: 210, to: 410 })
})
