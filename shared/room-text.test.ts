import { expect, test } from 'bun:test'
import { roomTextIn } from './room-text'

test('voice and text channels are strictly separated: roomTextIn returns only text channels', () => {
  const channels: { id: string; kind: string; name: string; textId?: string }[] = [
    { id: 'general', kind: 'text', name: 'general' },
    { id: 'lounge', kind: 'voice', name: 'Lounge' },
    { id: 'lounge-t', kind: 'text', name: 'Lounge' },
    { id: 'raid', kind: 'voice', name: 'Raid', textId: 'raid-t' },
    { id: 'raid-t', kind: 'text', name: 'Raid' },
  ]
  expect(roomTextIn(channels, channels[1])).toBeUndefined()
  expect(roomTextIn(channels, channels[3])).toBeUndefined()
  expect(roomTextIn(channels, channels[0])?.id).toBe('general')
  expect(roomTextIn(channels, channels[4])?.id).toBe('raid-t')
})

test('same-name voice and text channels remain independent', () => {
  const channels: { id: string; kind: string; name: string; textId?: string }[] = [
    { id: 'pub-t', kind: 'text', name: 'Raid' },
    { id: 'priv-t', kind: 'text', name: 'Raid' },
    { id: 'pub', kind: 'voice', name: 'Raid', textId: 'pub-t' },
    { id: 'priv', kind: 'voice', name: 'Raid', textId: 'priv-t' },
  ]
  expect(roomTextIn(channels, channels[2])).toBeUndefined()
  expect(roomTextIn(channels, channels[3])).toBeUndefined()
  expect(roomTextIn(channels, channels[0])?.id).toBe('pub-t')
  expect(roomTextIn(channels, channels[1])?.id).toBe('priv-t')
})
