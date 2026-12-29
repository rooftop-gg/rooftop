import { expect, test } from 'bun:test'
import type { Channel } from '../../../../shared/protocol'
import { roomMade, roomRequest, type RoomDraft } from './room-draft'

const draft: RoomDraft = { kind: 'text', name: 'raid', topic: '', categoryId: null, encrypted: false }
const norm = (text: string): string => text.trim().toLowerCase()
const room = (id: string, name: string, kind: 'text' | 'voice'): Channel => ({ id, name, kind }) as Channel

test('the category picked goes with the room, on a phone as on a computer', () => {
  expect(roomRequest({ ...draft, categoryId: 'c1' })).toMatchObject({ t: 'channel', op: 'create', name: 'raid', kind: 'text', categoryId: 'c1' })
  expect(roomRequest({ ...draft, kind: 'voice', categoryId: 'c1' })).toMatchObject({ kind: 'voice', categoryId: 'c1' })
  expect('closed' in roomRequest(draft)).toBe(false)
  expect('categoryId' in roomRequest(draft)).toBe(false)
})

test('an encrypted room is private, and a voice room is never asked encrypted', () => {
  expect(roomRequest({ ...draft, encrypted: true })).toMatchObject({ closed: true, encrypted: true })
  const voice = roomRequest({ ...draft, kind: 'voice', encrypted: true })
  expect('encrypted' in voice).toBe(false)
  expect('closed' in voice).toBe(false)
})

test('the room made is the new one of that name and kind, never one that was there', () => {
  const asked = { kind: 'text' as const, name: 'Raid', before: new Set(['old']) }
  expect(roomMade([room('old', 'raid', 'text')], asked, norm)).toBeUndefined()
  expect(roomMade([room('old', 'raid', 'text'), room('v', 'raid', 'voice'), room('new', 'raid', 'text')], asked, norm)?.id).toBe('new')
})
