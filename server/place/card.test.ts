import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { CARD, card, drawable, initialOf, layout, words } from './card'

test('an invitation is titled with the place alone: « Rejoins Squad »', () => {
  expect(words({ name: 'Squad', members: 4, password: false }, 'fr').title).toBe('Rejoins Squad')
  expect(words({ name: 'Squad', members: 4, password: false }, 'en').title).toBe('Join Squad')
  expect(words({ name: 'Rooftop', members: 4, password: false }, 'fr').title).toBe('Rejoins Rooftop')
})

test('the name keeps its own case; a letter the app cannot draw leaves it out', () => {
  expect(drawable('Les  Enchaînés 🔥')).toBe('Les Enchaînés')
  expect(drawable('東京')).toBe('')
  // Polish, Czech, Turkish, Vietnamese: the name stays.
  for (const name of ['Łódź', 'Český Krumlov', 'İstanbul Şehri', 'Đà Nẵng']) expect(drawable(name)).toBe(name)
  // A letter Barlow has no glyph for (the capital sharp s): the name is left out, never drawn as a box.
  expect(drawable('GROẞ')).toBe('')
})

test('the picture is a 1200 x 630 JPEG, and shows the place\'s own picture when it has a readable one', async () => {
  const png = new Uint8Array(await Bun.file(join(import.meta.dir, '../../clients/web/public/assets/badges/early26-front-r-32px.png')).arrayBuffer())
  const draw = (icon: Uint8Array | null) => card({ name: 'Squad', members: 6, password: false, icon }, 'fr')
  const [bare, shown, broken] = await Promise.all([draw(null), draw(png), draw(new Uint8Array([1, 2, 3]))])
  for (const made of [bare, shown, broken]) expect(await new Bun.Image(made).metadata()).toMatchObject({ width: CARD.width, height: CARD.height, format: 'jpeg' })
  // The picture is drawn in; one that cannot be read leaves the plate with the letter, as with none.
  expect(Buffer.from(shown).equals(Buffer.from(bare))).toBe(false)
  expect(Buffer.from(broken).equals(Buffer.from(bare))).toBe(true)
})

test('the accents of a capital never reach the line above the name', async () => {
  for (const name of ['Équipe', 'Ấn Độ', 'Squad']) {
    const at = await layout({ name }, 'fr')
    // The line's own letters go a fifth of their size below it.
    expect(at.top).toBeGreaterThanOrEqual(at.label + 30 * 0.2 + 8)
  }
})

test('the plate\'s letter is a capital the font draws, else the letter as written (Astra)', () => {
  expect(initialOf('squad')).toBe('S')
  expect(initialOf('été')).toBe('É')
  expect(initialOf('ĳssel')).toBe('ĳ')
  expect(initialOf('µClub')).toBe('µ')
  expect(initialOf('ßpiel')).toBe('ß')
  expect(initialOf('  42 club')).toBe('4')
})
