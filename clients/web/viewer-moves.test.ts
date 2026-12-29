import { describe, expect, test } from 'bun:test'
import { albumOf, around, axisOf, closes, held, isNotch, keyAct, pulled, shade, turns } from './viewer-moves'

const press = (key: string, more = {}): { key: string } => ({ key, ...more })
const image = { kind: 'image', zoom: 1, count: 3 } as const, video = { kind: 'video', zoom: 1, count: 1 } as const

describe('a zoomed picture', () => {
  test('is neither closed nor turned by a drag, however far and fast', () => {
    expect(closes(900, 5, 1.5)).toBe(false)
    expect(turns(-900, -5, 400, 1.5, 0, 3)).toBe(0)
  })
  test('keeps the point under the pointer, and its edges out of the window', () => {
    const before = { scale: 1, x: 100, y: 50 }, after = around(before, 2.5, 300, 200)
    expect((300 - after.x) / after.scale).toBeCloseTo((300 - before.x) / before.scale)
    expect((200 - after.y) / after.scale).toBeCloseTo((200 - before.y) / before.scale)
    const room = { width: 800, height: 600 }, natural = { width: 1000, height: 300 }
    expect(held({ scale: 1, x: 50, y: 0 }, natural, room)).toEqual({ scale: 1, x: 0, y: 150 })
    expect(held({ scale: 1, x: -900, y: 0 }, natural, room)).toEqual({ scale: 1, x: -200, y: 150 })
  })
  test('moves with the arrows, which turn to the next one at rest', () => {
    expect(keyAct(press('ArrowRight'), { ...image, zoom: 2 })).toBe('right')
    expect(keyAct(press('ArrowRight'), image)).toBe('after')
    expect(keyAct(press('ArrowLeft'), image)).toBe('before')
    expect(keyAct(press('ArrowDown'), image)).toBeNull()
  })
})

describe('at rest', () => {
  test('a drag up or down closes past 120 px or on a flick, never on a flick that comes back', () => {
    expect([closes(121, 0, 1), closes(-121, 0, 1), closes(119, 0, 1)]).toEqual([true, true, false])
    expect([closes(40, 1, 1), closes(40, -1, 1), closes(10, 3, 1)]).toEqual([true, false, false])
    expect([shade(0), shade(200), shade(2000)]).toEqual([1, 0.5, 0.19999999999999996])
  })
  test('a swipe turns past a quarter of the width or on a flick, and stops at both ends', () => {
    expect(turns(-101, 0, 400, 1, 0, 3)).toBe(1)
    expect(turns(-99, 0, 400, 1, 0, 3)).toBe(0)
    expect(turns(-30, -0.6, 400, 1, 0, 3)).toBe(1)
    expect(turns(300, 2, 400, 1, 0, 3)).toBe(0)
    expect(turns(-300, -2, 400, 1, 2, 3)).toBe(0)
    expect([pulled(100, 0, 3), pulled(100, 1, 3), pulled(-100, 2, 3)]).toEqual([30, 100, -30])
  })
  test('a drag has one direction', () => {
    expect([axisOf(3, 3), axisOf(20, 5), axisOf(5, -20)]).toEqual([null, 'x', 'y'])
  })
  test('a mouse wheel is told from two fingers on a trackpad', () => {
    expect(isNotch({ deltaMode: 0, deltaX: 0, deltaY: 120 })).toBe(true)
    expect(isNotch({ deltaMode: 1, deltaX: 0, deltaY: 3 })).toBe(true)
    expect(isNotch({ deltaMode: 0, deltaX: 0, deltaY: 12 })).toBe(false)
    expect(isNotch({ deltaMode: 0, deltaX: 9, deltaY: 90 })).toBe(false)
  })
})

describe('keys', () => {
  test('Space plays or pauses a video, and never closes', () => {
    expect(keyAct(press(' ', { code: 'Space' }), video)).toBe('play')
    expect(keyAct(press(' '), { ...video, count: 4 })).toBe('play')
    expect(keyAct(press(' '), image)).toBeNull()
  })
  test('a video alone is wound by the arrows, one among others is left by them', () => {
    expect([keyAct(press('ArrowLeft'), video), keyAct(press('ArrowRight'), video)]).toEqual(['back', 'forward'])
    expect(keyAct(press('ArrowRight'), { ...video, count: 2 })).toBe('after')
  })
  test('+, - and 0 zoom, whatever the keyboard; with Ctrl they stay the browser\'s', () => {
    expect([press('+'), press('='), press('-'), press('0'), press('à', { code: 'Digit0' })].map((one) => keyAct(one, image))).toEqual(['in', 'in', 'out', 'fit', 'fit'])
    expect(keyAct(press('+', { ctrlKey: true }), image)).toBeNull()
  })
  test('Escape closes everything; a document keeps its arrows and Space to scroll', () => {
    for (const kind of ['image', 'video', 'pdf', 'text'] as const) expect(keyAct(press('Escape'), { kind, zoom: 1, count: 1 })).toBe('close')
    for (const key of [' ', 'ArrowDown', 'ArrowRight']) expect(keyAct(press(key), { kind: 'text', zoom: 1, count: 1 })).toBeNull()
  })
})

test('the album is the message\'s, from the file pressed, without what a spoiler still hides', () => {
  const all = [{ id: 1, hidden: false }, { id: 2, hidden: true }, { id: 3, hidden: false }]
  expect(albumOf(all, all[2]!)).toEqual({ files: [all[0]!, all[2]!], at: 1 })
  const alone = { id: 9, hidden: false }
  expect(albumOf(all, alone)).toEqual({ files: [alone], at: 0 })
})
