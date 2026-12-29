import { expect, test } from 'bun:test'
import { beginMark, boxOf, burnMarks, drawMarks, extendMark, worthKeeping, type Mark } from './shot-marks'

const drawn = (width: number, height: number, marks: Mark[]): string[] => {
  const did: string[] = []
  drawMarks({
    fillStyle: '', strokeStyle: '', lineWidth: 0, lineCap: '', lineJoin: '',
    fillRect: (...at: number[]) => { did.push(`box ${at.join(' ')}`) },
    beginPath: () => {}, moveTo: () => {}, lineTo: () => {},
    stroke: () => { did.push('line') },
  } as unknown as Parameters<typeof drawMarks>[0], width, height, marks)
  return did
}

test('a press without a move is no mark', () => {
  expect(worthKeeping(beginMark('circle', { x: 0.5, y: 0.5 }))).toBe(false)
  const flat = beginMark('hide', { x: 0.1, y: 0.1 })
  extendMark(flat, { x: 0.6, y: 0.1 })
  expect(worthKeeping(flat)).toBe(false)
})

test('a box drawn backwards is the same box, and never leaves the picture', () => {
  const box = beginMark('hide', { x: 0.8, y: 0.9 })
  extendMark(box, { x: 0.4, y: 0.7 })
  extendMark(box, { x: -3, y: 0.5 })
  expect(box.points).toHaveLength(2)
  expect(boxOf(box)).toEqual({ x: 0, y: 0.5, w: 0.8, h: 0.4 })
})

test('a box covers whole pixels outwards, and comes over the lines', () => {
  const hide: Mark = { tool: 'hide', points: [{ x: 0.101, y: 0.101 }, { x: 0.199, y: 0.199 }] }
  const circle: Mark = { tool: 'circle', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }
  expect(drawn(100, 100, [hide, circle])).toEqual(['line', 'box 10 10 10 10'])
})

test('a picture without a mark leaves as it is', async () => {
  expect(await burnMarks('data:image/png;base64,AA', [])).toBe('data:image/png;base64,AA')
})
