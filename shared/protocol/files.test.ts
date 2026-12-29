import { expect, test } from 'bun:test'
import { cleanFileMeta, pictureName } from './files'

test('who sends a picture says its name, cleaned like any file\'s', () => {
  expect(cleanFileMeta({ a: { name: '../../toit\u0000.jpg' }, b: { name: 7 }, c: { alt: 'Le toit', name: 'c.png' } })).toEqual({ a: { name: 'toit.jpg' }, c: { alt: 'Le toit', name: 'c.png' } })
})
test('the name ends as what the picture became on its way', () => {
  expect(pictureName('IMG_2034.HEIC', 'image/jpeg')).toBe('IMG_2034.jpg')
  expect(pictureName('toit.jpeg', 'image/jpeg')).toBe('toit.jpeg')
  expect(pictureName('capture 21.12', 'image/png')).toBe('capture 21.png')
  expect(pictureName('toit', 'image/webp')).toBe('toit.webp')
})
