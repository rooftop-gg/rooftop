import { expect, test } from 'bun:test'
import { parseMessageLinks } from './links'

const YT = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
const cards = (text: string): string[] => parseMessageLinks(text).links.map((l) => l.href)

test('a link pasted as Markdown shows the same card as the bare link', () => {
  for (const text of [`[Ma vidéo](${YT})`, `[${YT}](${YT})`, `[www.youtube.com/watch?v=dQw4w9WgXcQ](${YT})`, `**[Ma vidéo](${YT})**`, `[Ma vidéo](${YT})!`]) {
    const [first, ...rest] = parseMessageLinks(text).links
    expect(first).toEqual(parseMessageLinks(YT).links[0]!)
    expect(rest).toEqual([])
  }
  expect(cards('[a](https://a.com/x),[b](https://b.com/y)')).toEqual(['https://a.com/x', 'https://b.com/y'])
})

test('nothing of the message is lost around Markdown links', () => {
  for (const text of [`[${YT}](${YT}) ok`, `**[t](${YT})**`, '[a](https://a.com/x),[b](https://b.com/y)']) {
    expect(parseMessageLinks(text).segments.map((s) => s.text).join('')).toBe(text)
  }
})

test('balanced parentheses stay in the link, Markdown or not', () => {
  const wiki = 'https://en.wikipedia.org/wiki/Warcraft_(film)'
  for (const text of [wiki, `(${wiki})`, `[film](${wiki})`, `[${wiki}](${wiki})`, `[film](${wiki}), vu`]) expect(cards(text)).toEqual([wiki])
})

test('angle brackets still turn the card off, inside a Markdown link too', () => {
  for (const text of [`<${YT}>`, `[t](<${YT}>)`, `[${YT}](<${YT}>)`]) {
    const parsed = parseMessageLinks(text)
    expect(parsed.links).toEqual([])
    expect(parsed.segments.filter((s) => s.type === 'link').every((s) => s.href === YT && s.suppressed)).toBe(true)
  }
})
