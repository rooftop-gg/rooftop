import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  filterDiscoverableVoiceRooms,
  splitHeroAndDiscover,
  type HomeSectionRoom,
} from './home-sections'

interface FixtureRoom {
  id: string
  name: string
  members: string[]
  hasStream: boolean
  inThisRoom: boolean
  pinned: boolean
}

interface HomeFixtures {
  hero_cases: Array<{
    name: string
    friends: string[]
    rooms: FixtureRoom[]
    expectedHero: string | null
    expectedRest: string[]
  }>
}

const fixtures = JSON.parse(
  readFileSync(join(resolve(import.meta.dir, '..'), 'shared/fixtures/home-sections.json'), 'utf8'),
) as HomeFixtures

const toRooms = (rooms: FixtureRoom[]): HomeSectionRoom[] =>
  rooms.map((r) => ({
    id: r.id,
    name: r.name,
    members: r.members.map((name) => ({ name })),
    hasStream: r.hasStream,
    inThisRoom: r.inThisRoom,
    pinned: r.pinned,
  }))

test('splitHeroAndDiscover matches every shared TS/Rust golden vector', () => {
  for (const c of fixtures.hero_cases) {
    const friends = new Set(c.friends.map((f) => f.toLowerCase()))
    const { hero, rest } = splitHeroAndDiscover(toRooms(c.rooms), friends)
    expect(hero?.id ?? null).toBe(c.expectedHero)
    expect(rest.map((r) => r.id)).toEqual(c.expectedRest)
  }
})

test('filterDiscoverableVoiceRooms excludes standalone text channels and AFK voice rooms', () => {
  const channels = [
    { id: 'c1', name: 'welcome', kind: 'text' },
    { id: 'c2', name: 'feedback', kind: 'text' },
    { id: 'c3', name: 'Lobby', kind: 'voice' },
    { id: 'c4', name: 'AFK', kind: 'voice' },
    { id: 'c5', name: 'Hangout', kind: 'voice' },
  ]
  const kept = filterDiscoverableVoiceRooms(channels, (c) => c.name.toLowerCase() === 'afk')
  expect(kept.map((c) => c.id)).toEqual(['c3', 'c5'])
})
