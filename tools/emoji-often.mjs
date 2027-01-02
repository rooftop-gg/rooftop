// Cuts the emoji met all the time (OFTEN, clients/web/runtime/emoji.ts) out of the big sheets, into one small sheet.
// To run with `bun tools/emoji-often.mjs` when that list or a sheet changes; clients/web/runtime/emoji-often.test.ts says so.
import { join } from 'node:path'
import sharp from 'sharp'
import { OFTEN } from '../clients/web/runtime/emoji.ts'
import { EMOJI_SPRITE_COLS, lookupRooftopEmoji } from '../clients/web/runtime/emoji-sprites.ts'

const CELL = 80
const folder = new URL('../clients/web/public/assets/emojis/', import.meta.url)
const file = (name) => join(Bun.fileURLToPath(folder), name)

const cells = await Promise.all(OFTEN.map(async (glyph, i) => {
  const { cat, col, row } = lookupRooftopEmoji(glyph)
  const input = await sharp(file(`cat-${cat}.webp`)).extract({ left: col * CELL, top: row * CELL, width: CELL, height: CELL }).png().toBuffer()
  return { input, left: (i % EMOJI_SPRITE_COLS) * CELL, top: Math.floor(i / EMOJI_SPRITE_COLS) * CELL }
}))
const { size } = await sharp({ create: { width: EMOJI_SPRITE_COLS * CELL, height: Math.ceil(OFTEN.length / EMOJI_SPRITE_COLS) * CELL, channels: 4, background: '#0000' } })
  // Finer than the sheets it copies (86): a copy of a copy at the same quality would show.
  .composite(cells).webp({ quality: 88, effort: 6, smartSubsample: true }).toFile(file('often.webp'))
console.log(`often.webp: ${OFTEN.length} emoji, ${Math.round(size / 1024)} KB. Raise EMOJI_SPRITE_VERSION if it was already released.`)
