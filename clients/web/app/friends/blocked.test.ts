import { expect, test } from 'bun:test'
import type { Person } from '../../../../shared/home'
import { blockedAs, blockId, snapVolume, verifiedHandle } from './blocked'

const anna = { id: 'anna-id', name: 'Anna', online: false, unread: 0 } as Person

test('someone met on a server is blocked by their verified handle, a friend by their id', () => {
  const met = { accountHandle: 'Anna', player: true }
  expect(blockId(undefined, verifiedHandle(met, true))).toBe('name:Anna')
  expect(blockId(anna, verifiedHandle(met, true))).toBe('anna-id')
  // A guest, a bot, or a server Rooftop does not vouch for: nobody is blocked in their place.
  expect(blockId(undefined, verifiedHandle({ player: false }, true))).toBe('')
  expect(blockId(undefined, verifiedHandle({ ...met, bot: true }, true))).toBe('')
  expect(blockId(undefined, verifiedHandle(met, false))).toBe('')
})

test('a blocked person is known by their handle under any nickname, and nobody else is taken for them', () => {
  const renamed = { name: 'Someone', accountHandle: 'anna' }
  const lookalike = { name: 'Anna', accountHandle: 'Bob' }
  const guest = { name: 'Anna' }
  expect(blockedAs(renamed, [anna])).toBe(anna)
  expect(blockedAs(lookalike, [anna])).toBeUndefined()
  expect(blockedAs(guest, [anna])).toBeUndefined()
  expect(blockedAs(renamed, [])).toBeUndefined()
})

test('the volume finds 100 % again near its mark, and stays between 0 and 200', () => {
  expect([97, 103, 100].map(snapVolume)).toEqual([100, 100, 100])
  expect([95, 106, 140.4, 260, -3].map(snapVolume)).toEqual([95, 106, 140, 200, 0])
})
