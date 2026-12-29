import { describe, expect, test } from 'bun:test'
import { isClickInVideoLetterbox } from './fullscreen-hit'

describe('isClickInVideoLetterbox', () => {
  test('detects left and right black pillarbox bars on an ultrawide screen with 16:9 video', () => {
    // 2560x1080 container with 1920x1080 video -> drawn area is x=[320, 2240], y=[0, 1080].
    const rect = { left: 0, top: 0, width: 2560, height: 1080 }
    expect(isClickInVideoLetterbox(rect, 1920, 1080, 100, 540)).toBe(true)
    expect(isClickInVideoLetterbox(rect, 1920, 1080, 2400, 540)).toBe(true)
    expect(isClickInVideoLetterbox(rect, 1920, 1080, 1280, 540)).toBe(false)
    expect(isClickInVideoLetterbox(rect, 1920, 1080, 320, 540)).toBe(false)
    expect(isClickInVideoLetterbox(rect, 1920, 1080, 2240, 540)).toBe(false)
  })

  test('detects top and bottom black letterbox bars on a tall screen with 16:9 video', () => {
    // 1000x1000 container with 1600x900 video -> drawnH = 562.5, padY = 218.75 -> y=[218.75, 781.25].
    const rect = { left: 0, top: 0, width: 1000, height: 1000 }
    expect(isClickInVideoLetterbox(rect, 1600, 900, 500, 100)).toBe(true)
    expect(isClickInVideoLetterbox(rect, 1600, 900, 500, 900)).toBe(true)
    expect(isClickInVideoLetterbox(rect, 1600, 900, 500, 500)).toBe(false)
  })

  test('returns false when video fills the container or has unknown dimensions', () => {
    const rect = { left: 0, top: 0, width: 1920, height: 1080 }
    expect(isClickInVideoLetterbox(rect, 1920, 1080, 50, 50)).toBe(false)
    expect(isClickInVideoLetterbox(rect, 0, 0, 50, 50)).toBe(false)
    expect(isClickInVideoLetterbox({ left: 0, top: 0, width: 0, height: 0 }, 1920, 1080, 50, 50)).toBe(false)
  })
})
