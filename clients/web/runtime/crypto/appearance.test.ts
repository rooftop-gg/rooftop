import { describe, expect, test } from 'bun:test'
import { resolveStyleForView } from '../../../../shared/profiles'
import { lineAuthor } from '../../app/chat/line-author'
import { cleanAppearance, personaOfAppearance } from './appearance'

const style = { font: 'terminal', bold: true, prefix: '✦', colors: ['#FF0000', '#00FF00'] } as const

describe('the style inside an encrypted message', () => {
  test('goes in with its colour, and never with who wrote it', () => {
    const look = cleanAppearance({ id: 'alt-1', name: 'Kael', handle: 'ada', avatar: 'a'.repeat(32), color: '#F7419B', style })
    expect(look).toEqual({ color: '#F7419B', style: { font: 'terminal', bold: true, prefix: '✦', colors: ['#FF0000', '#00FF00'] } })
  })

  test('is drawn as the same message in clear would be', () => {
    const persona = personaOfAppearance({ color: '#F7419B', style })
    const drawn = (one: typeof persona) => resolveStyleForView(one?.style, one?.color, 'full', false, [])
    expect(drawn(persona)).toEqual(drawn({ name: 'Ada', color: '#F7419B', style: { ...style, colors: [...style.colors] } }))
    expect(drawn(persona).expressive).toBe(true)
  })

  test('keeps the name and the picture of the conversation, whatever it says of them', () => {
    const persona = personaOfAppearance({ name: 'Someone else', avatar: 'b'.repeat(32), id: 'alt-9', handle: 'boss', color: '#F7419B' })
    expect(lineAuthor({ author: 'ada-id', name: 'Ada', persona }, (id) => `picture of ${id}`, (a) => a)).toEqual({ name: 'Ada', picture: 'picture of ada-id' })
    expect(persona?.handle).toBeUndefined()
  })

  test('broken or unknown, it is left out', () => {
    for (const raw of [undefined, null, 'red', 12, [], {}, { color: 'red', style: { font: 'nope' } }, { style: 'x' }]) {
      expect(cleanAppearance(raw)).toBeUndefined()
      expect(personaOfAppearance(raw)).toBeUndefined()
    }
  })
})
