import { expect, test } from 'bun:test'
import type { Person } from './home'
import { messagesOrder, messagesRecentOrder } from './messages-order'

const friend = (name: string, online: boolean, room?: string, unread = 0, status?: Person['status']): Person =>
  ({ id: name.toLowerCase(), name, online, unread, status, where: room ? { base: 'https://hub.rooftop.gg', server: 'Rooftop', room } : undefined })

test('Messages lists friends in voice, then online, then offline; unread keeps its place', () => {
  const list = [
    friend('Zoé', false, undefined, 3),
    friend('Lya', true, undefined, 1),
    friend('Kael', true, 'Général'),
    friend('Ayk', false),
    friend('Mila', true),
    friend('Bran', true, 'Raid'),
  ]
  expect(messagesOrder(list).map((p) => p.name)).toEqual(['Bran', 'Kael', 'Lya', 'Mila', 'Ayk', 'Zoé'])
})

test('online friends go online, then away, then busy; an offline one with a stale room is offline', () => {
  const list = [
    friend('Abe', true, undefined, 0, 'busy'),
    friend('Bea', true, undefined, 0, 'away'),
    friend('Cid', true),
    friend('Dov', false, 'Général'),
  ]
  expect(messagesOrder(list).map((p) => p.name)).toEqual(['Cid', 'Bea', 'Abe', 'Dov'])
})

test('Récents puts unread first, then newest messages, then presence fallback', () => {
  const list = [
    friend('Ayk', true),
    friend('Zoé', false, undefined, 2),
    friend('Lya', false),
    friend('Kael', true, 'Lobby'),
    friend('Mila', true, undefined, 1),
  ]
  const times: Record<string, number> = {
    'zoé': 1000,
    mila: 2000,
    lya: 5000,
    ayk: 3000,
  }
  const ordered = messagesRecentOrder(list, (id) => times[id] ?? 0)
  expect(ordered.map((p) => p.name)).toEqual(['Mila', 'Zoé', 'Lya', 'Ayk', 'Kael'])
})
