import { expect, test } from 'bun:test'
import type { Channel } from '../../../../shared/protocol'
import { classifyRgbaTone, roomIcon } from './room-icon'

const room = (over: Partial<Channel>): Channel => ({ id: 'r1', name: 'Général', kind: 'voice', ...over } as Channel)

test('the AFK room shows the speaker struck through, by its setting or its name', () => {
  expect(roomIcon(room({ id: 'afk1', name: 'Pause' }), { afkChannelId: 'afk1' }, false)).toBe('volume-x')
  expect(roomIcon(room({ name: 'AFK' }), null, false)).toBe('volume-x')
  expect(roomIcon(room({ name: 'AFK' }), null, true)).toBe('volume-x')
})

test('other rooms keep their icons', () => {
  expect(roomIcon(room({}), { afkChannelId: 'afk1' }, false)).toBe('volume-2')
  expect(roomIcon(room({}), null, true)).toBe('audio-lines')
  expect(roomIcon(room({ kind: 'text', name: 'AFK' }), null, false)).toBe('hash')
})

test('classifyRgbaTone detects transparent black and white logos without altering colorful or opaque icons', () => {
  const dark = new Uint8ClampedArray(4 * 100)
  for (let i = 0; i < 50; i += 1) { dark[i * 4] = 8; dark[i * 4 + 1] = 10; dark[i * 4 + 2] = 14; dark[i * 4 + 3] = 255 }
  expect(classifyRgbaTone(dark)).toBe('dark-on-transparent')

  const light = new Uint8ClampedArray(4 * 100)
  for (let i = 0; i < 50; i += 1) { light[i * 4] = 248; light[i * 4 + 1] = 248; light[i * 4 + 2] = 252; light[i * 4 + 3] = 255 }
  expect(classifyRgbaTone(light)).toBe('light-on-transparent')

  const opaque = new Uint8ClampedArray(4 * 100)
  for (let i = 0; i < 100; i += 1) opaque[i * 4 + 3] = 255
  expect(classifyRgbaTone(opaque)).toBe('normal')

  const gold = new Uint8ClampedArray(4 * 100)
  for (let i = 0; i < 50; i += 1) { gold[i * 4] = 212; gold[i * 4 + 1] = 155; gold[i * 4 + 2] = 40; gold[i * 4 + 3] = 255 }
  expect(classifyRgbaTone(gold)).toBe('normal')
})
