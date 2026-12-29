import { describe, expect, test } from 'bun:test'
import { broadTagKind, choose, pings, suggestTyping, tags, tagsIn } from './mentions'

describe('Discord-style @mentions, @here/@everyone, aliases & autocomplete', () => {
  test('tagsIn resolves user names longest-first, plus @here/@ici/@everyone/@tous without matching inside words', () => {
    const found = tagsIn('Salut @Jean Pierre, @here et @everyone ! mail@here.com @hereford', ['Jean', 'Jean Pierre', 'hereford'])
    expect(found.map((t) => ({ name: t.name, kind: t.kind ?? 'user' }))).toEqual([
      { name: 'Jean Pierre', kind: 'user' },
      { name: 'here', kind: 'here' },
      { name: 'everyone', kind: 'everyone' },
      { name: 'hereford', kind: 'user' },
    ])
    expect(broadTagKind('ICI')).toBe('here')
    expect(broadTagKind('tous')).toBe('everyone')
    expect(broadTagKind('Ayk')).toBeNull()
  })

  test('pings matches canonical name, active alt aliases, @here/@everyone gates, and reply pings', () => {
    const names = ['Ayk', 'ladyboy', 'Alt 2']
    expect(pings({ text: 'yo @Alt 2 viens' }, 'm1', 'ladyboy', names, { aliases: ['Alt 2'] })).toBe(true)
    expect(pings({ text: 'yo @here on lance' }, 'm1', 'Ayk', names, { allowHere: true })).toBe(true)
    expect(pings({ text: 'yo @here on lance' }, 'm1', 'Ayk', names, { allowHere: false })).toBe(false)
    expect(pings({ text: 'annonce @everyone' }, 'm1', 'Ayk', names, { allowEveryone: true })).toBe(true)
    expect(pings({ text: 'annonce @everyone' }, 'm1', 'Ayk', names, { allowEveryone: false })).toBe(false)
    expect(pings({ text: 'salut @tous' }, 'm1', 'Ayk', names, { allowEveryone: true })).toBe(true)
    expect(pings({ text: 'ok', reply: { author: 'm1' } }, 'm1', 'Ayk', names)).toBe(true)
    expect(pings({ text: 'ok', reply: { author: 'm1' }, quiet: true }, 'm1', 'Ayk', names)).toBe(false)
    expect(tags('bonjour @Ayk!', 'Ayk', names)).toBe(true)
  })

  test('suggestTyping + choose completes spaced nicknames and special broad tags cleanly', () => {
    const people = [
      { name: 'Jean Pierre', online: true },
      { name: 'Ayk', online: true },
      { name: 'here', online: true },
      { name: 'everyone', online: true },
    ]
    const s1 = suggestTyping('hello @Jean P', 13, people)
    expect(s1?.found.map((p) => p.name)).toEqual(['Jean Pierre'])
    const done = choose('hello @Jean P', s1!.at, 'Jean Pierre')
    expect(done.value).toBe('hello @Jean Pierre ')

    const s2 = suggestTyping('yo @her', 7, people)
    expect(s2?.found.map((p) => p.name)).toEqual(['here'])
  })
})
