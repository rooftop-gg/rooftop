import { beforeAll, describe, expect, test } from 'bun:test'
import sharp from 'sharp'
import { EMOJI_CATEGORIES, OFTEN, QUICK, STARTING } from './emoji'
import { EMOJI_SPRITE_COLS, lookupRooftopEmoji, oftenPlace, spriteBackgroundStyle } from './emoji-sprites'

const CELL = 80
const sheet = (name: string) => sharp(new URL(`../public/assets/emojis/${name}.webp`, import.meta.url).pathname.replace(/^\/(?=[A-Z]:)/, ''))

describe('the small sheet of the emoji met all the time', () => {
  test('holds what the app shows by itself: the tabs of the board, the emoji offered first, the events of a server', () => {
    for (const glyph of [...EMOJI_CATEGORIES.map((one) => one.icon), ...QUICK, ...STARTING, '📅', '🔴', '📍']) expect({ glyph, in: OFTEN.includes(glyph) }).toEqual({ glyph, in: true })
  })

  test('each has one place, whichever way it is written', () => {
    expect(new Set(OFTEN).size).toBe(OFTEN.length)
    OFTEN.forEach((glyph, i) => {
      const place = { col: i % EMOJI_SPRITE_COLS, row: Math.floor(i / EMOJI_SPRITE_COLS), rows: Math.ceil(OFTEN.length / EMOJI_SPRITE_COLS) }
      expect(oftenPlace(lookupRooftopEmoji(glyph)!)).toEqual(place)
      expect(oftenPlace(lookupRooftopEmoji(glyph.replace(/\uFE0F/g, ''))!)).toEqual(place)
    })
    expect(spriteBackgroundStyle(oftenPlace(lookupRooftopEmoji(OFTEN[16]!)!)!).pos).toBe('0.0000% 50.0000%')
  })

  test('a skin tone is never drawn yellow, and a rarer emoji stays in its own sheet', () => {
    for (const glyph of ['👍🏿', '👋🏻', '🙏🏽', '🦖', '❤️‍🔥', '🇵🇹']) {
      const slot = lookupRooftopEmoji(glyph)
      expect(slot).toBeDefined()
      expect(oftenPlace(slot!)).toBeUndefined()
    }
  })

  describe('its picture', () => {
    let small: Buffer
    const big = new Map<number, { data: Buffer; width: number }>()
    beforeAll(async () => {
      const meta = await sheet('often').metadata()
      expect([meta.width, meta.height]).toEqual([EMOJI_SPRITE_COLS * CELL, Math.ceil(OFTEN.length / EMOJI_SPRITE_COLS) * CELL])
      small = await sheet('often').ensureAlpha().raw().toBuffer()
      for (const cat of new Set(OFTEN.map((glyph) => lookupRooftopEmoji(glyph)!.cat))) {
        const { data, info } = await sheet(`cat-${cat}`).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
        big.set(cat, { data, width: info.width })
      }
    })
    test('is the one of the big sheets (else: bun tools/emoji-often.mjs)', () => {
      const far = OFTEN.filter((glyph, i) => {
        const { cat, col, row } = lookupRooftopEmoji(glyph)!
        const from = big.get(cat)!
        let sum = 0
        for (let y = 0; y < CELL; y++) for (let x = 0; x < CELL; x++) {
          const a = ((Math.floor(i / EMOJI_SPRITE_COLS) * CELL + y) * EMOJI_SPRITE_COLS * CELL + (i % EMOJI_SPRITE_COLS) * CELL + x) * 4
          const b = ((row * CELL + y) * from.width + col * CELL + x) * 4
          // What is seen: a colour counts as much as it is opaque.
          for (let c = 0; c < 3; c++) sum += Math.abs(small[a + c]! * small[a + 3]! - from.data[b + c]! * from.data[b + 3]!) / 255
        }
        return sum / (CELL * CELL * 3) > 4
      })
      expect(far).toEqual([])
    })
  })
})
