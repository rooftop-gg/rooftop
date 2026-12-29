import { expect, test } from 'bun:test'
import { DIRECTORY_FEW, directoryShown, discoverFilterAndSort } from './spaces'

const place = (slug: string) => ({ slug, name: slug, address: `https://${slug}.example`, online: 0, members: 1 })
const places = ['a', 'b', 'c', 'd', 'e'].map(place)
const slugs = (mine: string[], searching: boolean, all: boolean): string => directoryShown(places, new Set(mine), searching, all).rows.map((p) => p.slug).join('')

test('a few public servers one is not in, in the order of the server', () => {
  expect(slugs(['b'], false, false)).toBe('acd')
  expect(directoryShown(places, new Set(['b']), false, false).more).toBe(true)
  expect(directoryShown(places.slice(0, DIRECTORY_FEW), new Set(), false, false).more).toBe(false)
})
test('« Show all » gives the rest, a search gives every match, even one\'s own', () => {
  expect(slugs(['b'], false, true)).toBe('acde')
  expect(slugs(['b'], true, false)).toBe('abcde')
  expect(directoryShown(places, new Set(['b']), true, false).more).toBe(false)
})

test('discoverFilterAndSort sorts by live voice/online/members, filters voice & tags, and computes totals', () => {
  const list = [
    { slug: 'hub', name: 'Rooftop', about: 'Official community', online: 21, voice: 0, members: 982, tags: ['Community', 'Voice'] },
    { slug: 't4', name: 'T4', about: 'FPS squad', online: 3, voice: 3, members: 10, tags: ['FPS', 'Gaming'] },
    { slug: 'wolf', name: 'Werewolf', about: 'Party games', online: 0, voice: 0, members: 7, tags: ['Gaming'] },
    { slug: 'raid', name: 'Raid Night', about: 'WoW raids', online: 6, voice: 5, members: 40, tags: ['gaming', 'WoW'] },
  ]

  const active = discoverFilterAndSort(list, { sort: 'active' })
  expect(active.rows.map((p) => p.slug)).toEqual(['raid', 't4', 'hub', 'wolf'])
  expect(active.totalServers).toBe(4)
  expect(active.totalOnline).toBe(30)
  expect(active.totalVoice).toBe(8)
  expect(active.tags[0]?.toLowerCase()).toBe('gaming')

  const inVoice = discoverFilterAndSort(list, { sort: 'voice' })
  expect(inVoice.rows.map((p) => p.slug)).toEqual(['raid', 't4'])

  const popular = discoverFilterAndSort(list, { sort: 'popular' })
  expect(popular.rows.map((p) => p.slug)).toEqual(['hub', 'raid', 't4', 'wolf'])

  const byTag = discoverFilterAndSort(list, { sort: 'popular', tag: 'GAMING' })
  expect(byTag.rows.map((p) => p.slug)).toEqual(['raid', 't4', 'wolf'])

  const byQuery = discoverFilterAndSort(list, { query: 'wow' })
  expect(byQuery.rows.map((p) => p.slug)).toEqual(['raid'])

  const noneVoice = discoverFilterAndSort(list.filter((p) => p.voice === 0), { sort: 'voice' })
  expect(noneVoice.rows).toEqual([])
})
