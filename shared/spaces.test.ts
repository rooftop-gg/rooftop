// The order of one's spaces, the same in every app: the last where one talked first; Récents five, thirty days.
import { expect, test } from 'bun:test'
import { RECENT_MAX, applyCustomSpaceOrder, hasNonHubSpace, ofThisHub, orderSpaces, parseSelfHostUrl, quickVoiceRoomName, shouldShowFirstLaunchChoice, spaceBase, spaceSlug, type FirstLaunchChoiceInput, type SpaceEntry } from './spaces'

const DAY = 24 * 3600 * 1000
const now = Date.UTC(2026, 11, 10, 20)
const one = (slug: string, kind: SpaceEntry['kind'], talked: number, added = 1): SpaceEntry => ({ slug, name: slug, kind, talked, added, access: kind === 'recent' ? 'public' : 'private' })

test('the last where one talked comes first; never talked, the last added', () => {
  const { mine } = orderSpaces([one('a', 'mine', now - 3 * DAY), one('b', 'mine', now - DAY), one('c', 'mine', 0, 5), one('d', 'mine', 0, 9)], now)
  expect(mine.map((space) => space.slug)).toEqual(['b', 'a', 'd', 'c'])
})

test('Récents keeps five, and one silent for thirty days leaves', () => {
  const list = Array.from({ length: 7 }, (_, i) => one(`r${i}`, 'recent', now - i * DAY))
  list.push(one('old', 'recent', now - 31 * DAY))
  const { recent, mine } = orderSpaces(list, now)
  expect(mine).toEqual([])
  expect(recent).toHaveLength(RECENT_MAX)
  expect(recent.map((space) => space.slug)).toEqual(['r0', 'r1', 'r2', 'r3', 'r4'])
})

test('a space address from the front desk address, and back', () => {
  expect(spaceBase('https://new.rooftop.gg', 'squad')).toBe('https://squad.rooftop.gg')
  expect(spaceBase('http://new.localhost:4301', 'hub')).toBe('http://hub.localhost:4301')
  expect(spaceSlug('https://new.rooftop.gg', 'https://cles-mythiques-fr.rooftop.gg')).toBe('cles-mythiques-fr')
  expect(spaceSlug('https://new.rooftop.gg', 'https://new.rooftop.gg')).toBe('')
  expect(spaceSlug('https://new.rooftop.gg', 'https://example.com')).toBe('')
})

test('hasNonHubSpace ignores the shared hub and empty slugs', () => {
  expect(hasNonHubSpace([])).toBe(false)
  expect(hasNonHubSpace([{ slug: 'hub' }, { slug: ' HUB ' }, { slug: '' }])).toBe(false)
  expect(hasNonHubSpace([{ slug: 'main' }], 'main')).toBe(false)
  expect(hasNonHubSpace([{ slug: 'hub' }, { slug: 'squad' }])).toBe(true)
})

test('shouldShowFirstLaunchChoice never interrupts new accounts with a blocking modal', () => {
  const fresh: FirstLaunchChoiceInput = {
    isMobileShell: false,
    isE2e: false,
    fromDeepLink: false,
    onboardedAtServer: false,
    alreadySeenLocally: false,
    justSignedUp: false,
    hasNonHubSpace: false,
    hasFriends: false,
  }
  expect(shouldShowFirstLaunchChoice(fresh)).toBe(false)
  expect(shouldShowFirstLaunchChoice({ ...fresh, justSignedUp: true })).toBe(false)
  expect(shouldShowFirstLaunchChoice({ ...fresh, isMobileShell: true })).toBe(false)
  expect(shouldShowFirstLaunchChoice({ ...fresh, fromDeepLink: true })).toBe(false)
})

test('parseSelfHostUrl enforces HTTPS remotely, allows loopback HTTP, rejects credentials and keeps invite', () => {
  expect(parseSelfHostUrl('voice.example.com')).toEqual({ base: 'https://voice.example.com' })
  expect(parseSelfHostUrl('https://voice.example.com:8443/join#i=abc123')).toEqual({ base: 'https://voice.example.com:8443', invite: 'abc123' })
  expect(parseSelfHostUrl('https://voice.example.com/#secretKey99')).toEqual({ base: 'https://voice.example.com', invite: 'secretKey99' })
  expect(parseSelfHostUrl('http://localhost:4301')).toEqual({ base: 'http://localhost:4301' })
  expect(parseSelfHostUrl('http://127.0.0.1:4301/')).toEqual({ base: 'http://127.0.0.1:4301' })
  expect(parseSelfHostUrl('http://voice.example.com')).toBeNull()
  expect(parseSelfHostUrl('https://user:pass@voice.example.com')).toBeNull()
  expect(parseSelfHostUrl('javascript:alert(1)')).toBeNull()
  expect(parseSelfHostUrl('not a url')).toBeNull()
  expect(parseSelfHostUrl('')).toBeNull()
})

test('applyCustomSpaceOrder respects saved order, appends new spaces, and prunes removed or duplicate slugs', () => {
  expect(applyCustomSpaceOrder(['a', 'b', 'c'], [])).toEqual(['a', 'b', 'c'])
  expect(applyCustomSpaceOrder(['a', 'b', 'c', 'd'], ['c', 'removed', 'a', 'c'])).toEqual(['c', 'a', 'b', 'd'])
  expect(applyCustomSpaceOrder(['a', 'b', 'a', ''], ['b'])).toEqual(['b', 'a'])
  expect(applyCustomSpaceOrder([], ['a', 'b'])).toEqual([])
})

test('the hub and its spaces open in the app; another server does not', () => {
  const front = 'https://new.rooftop.gg'
  const hub = 'https://hub.rooftop.gg'
  expect(ofThisHub(front, hub, 'https://hub.rooftop.gg')).toBe(true)
  expect(ofThisHub(front, hub, 'https://squad.rooftop.gg')).toBe(true)
  expect(ofThisHub(front, hub, 'https://rooftop.example.org')).toBe(false)
  expect(ofThisHub(front, hub, 'https://new.rooftop.gg')).toBe(false)
  expect(ofThisHub(front, hub, 'not an address')).toBe(false)
  // Locally, the spaces are <slug>.localhost beside new.localhost.
  expect(ofThisHub('http://new.localhost:4301', 'http://hub.localhost:4301', 'http://squad.localhost:4301')).toBe(true)
})

test('quickVoiceRoomName builds a clean bounded private room name from the display name', () => {
  expect(quickVoiceRoomName('Alex', true)).toBe('Salon de Alex')
  expect(quickVoiceRoomName('Alex', false)).toBe("Alex's room")
  expect(quickVoiceRoomName('   ', true)).toBe('Mon salon')
  expect(quickVoiceRoomName('', false)).toBe('My room')
  expect(quickVoiceRoomName('A'.repeat(40), false).length).toBeLessThanOrEqual(32)
})
