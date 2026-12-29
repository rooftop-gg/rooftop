import { expect, test } from 'bun:test'
import type { Channel } from '../../../../shared/protocol'
import { roomIcon } from './room-icon'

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
