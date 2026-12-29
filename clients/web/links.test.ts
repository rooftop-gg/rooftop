import { afterEach, describe, expect, test } from 'bun:test'
import { createLinkPreviewer, mayShowCards, wordsAndCards } from './links'

const scope = { site: 'https://rooftop.gg' }
const text = 'regarde https://youtu.be/dQw4w9WgXcQ et https://exemple.fr/secret puis https://rooftop.gg/i/chez-nous#cle'
const e2ee = { v: 1 }

describe('link cards of encrypted messages', () => {
  const realFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = realFetch })

  /** What a line asks of the network when it is drawn: one preview for each card. */
  const asked = (line: { text: string; e2ee?: unknown }, willEncrypt = false): string[] => {
    const urls: string[] = []
    globalThis.fetch = (async (url: string) => { urls.push(String(url)); return new Response('{"preview":null}') }) as unknown as typeof fetch
    const previewer = createLinkPreviewer({ endpoint: () => 'https://new.rooftop.gg', onUpdate: () => {} })
    for (const hint of wordsAndCards(line, scope, willEncrypt).parsed.links) previewer.ensure(hint.href)
    return urls
  }

  test('no preview is asked for an encrypted message, nor for ours before it is encrypted', () => {
    expect(asked({ text })).toHaveLength(2)
    expect(asked({ text, e2ee })).toEqual([])
    expect(asked({ text }, true)).toEqual([])
  })

  test('its links and invites stay in the words, to be clicked', () => {
    const { text: words, invites, parsed } = wordsAndCards({ text, e2ee }, scope)
    expect(words).toBe(text)
    expect(invites).toEqual([])
    expect(parsed.linksOnly).toBe(false)
    expect(parsed.segments.filter((one) => one.type === 'link').map((one) => one.href)).toEqual([
      'https://youtu.be/dQw4w9WgXcQ', 'https://exemple.fr/secret', 'https://rooftop.gg/i/chez-nous#cle',
    ])
    // A link alone hides its words behind its card only when there is a card.
    expect(wordsAndCards({ text: 'https://exemple.fr/secret' }, scope).parsed.linksOnly).toBe(true)
    expect(wordsAndCards({ text: 'https://exemple.fr/secret', e2ee }, scope).parsed.linksOnly).toBe(false)
  })

  test('a message not encrypted is unchanged', () => {
    const { invites, parsed } = wordsAndCards({ text }, scope)
    expect(invites).toHaveLength(1)
    expect(parsed.links).toHaveLength(2)
    expect(mayShowCards({})).toBe(true)
  })
})
