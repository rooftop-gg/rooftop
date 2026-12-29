// A room cut for a while: when the cut ends, and what the room says before and after.
import { expect, test } from 'bun:test'
import { notifyNow, snoozeEnd, spaceNotifyKey } from './home'

test('15 min, 1 h, 8 h from now; « tomorrow » is tomorrow at 8 h, device time', () => {
  const now = new Date(2026, 11, 10, 21, 30, 0)
  expect(snoozeEnd('15m', now) - now.getTime()).toBe(15 * 60_000)
  expect(snoozeEnd('1h', now) - now.getTime()).toBe(60 * 60_000)
  expect(snoozeEnd('8h', now) - now.getTime()).toBe(8 * 60 * 60_000)
  expect(new Date(snoozeEnd('tomorrow', now))).toEqual(new Date(2026, 11, 11, 8, 0, 0))
  // Just after midnight, the night is still the evening before: « tomorrow » is this morning.
  expect(new Date(snoozeEnd('tomorrow', new Date(2026, 11, 31, 0, 30)))).toEqual(new Date(2026, 11, 31, 8, 0, 0))
  expect(new Date(snoozeEnd('tomorrow', new Date(2026, 11, 31, 23, 50)))).toEqual(new Date(2027, 0, 1, 8, 0, 0))
})

test('cut until a time: muted before it, back to what it was after', () => {
  expect(notifyNow(undefined)).toBe('all')
  expect(notifyNow({ notify: 'muted' })).toBe('muted')
  expect(notifyNow({ notify: 'muted', until: 2000, back: 'mentions' }, 1999)).toBe('muted')
  expect(notifyNow({ notify: 'muted', until: 2000, back: 'mentions' }, 2000)).toBe('mentions')
  expect(notifyNow({ notify: 'muted', until: 2000 }, 3000)).toBe('all')
})

test('spaceNotifyKey normalizes server slugs into account-synced room_prefs keys', () => {
  expect(spaceNotifyKey('Squad')).toBe('space:squad')
  expect(spaceNotifyKey('  hub  ')).toBe('space:hub')
  expect(spaceNotifyKey('   ')).toBe('')
})
