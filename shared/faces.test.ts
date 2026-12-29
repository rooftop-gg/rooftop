import { describe, expect, test } from 'bun:test'
import type { Person } from './home'
import { namesList, onlineAndOffline } from './faces'

const friend = (name: string, online: boolean, base?: string, room?: string): Person => ({
  id: name.toLowerCase(), name, online, unread: 0,
  ...(base ? { where: { base, server: 'Rooftop', ...(room ? { room } : {}) } } : {}),
})
const hub = 'https://hub.rooftop.gg'

describe('friends as the home lists them', () => {
  test('online not in voice, then offline, each by name', () => {
    const { online, offline } = onlineAndOffline([friend('Tom', false), friend('mila', true, hub), friend('Kael', true, hub), friend('Liam', true, hub, 'Général'), friend('Bao', false)])
    expect(online.map((f) => f.name)).toEqual(['Kael', 'mila'])
    expect(offline.map((f) => f.name)).toEqual(['Bao', 'Tom'])
  })

  test('names said as a sentence', () => {
    expect(namesList([], 'et')).toBe('')
    expect(namesList(['Nora'], 'et')).toBe('Nora')
    expect(namesList(['Nora', 'Liam'], 'et')).toBe('Nora et Liam')
    expect(namesList(['Nora', 'Liam', 'Nox'], 'and')).toBe('Nora, Liam and Nox')
  })
})
