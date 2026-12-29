import { describe, expect, test } from 'bun:test'
import { appendStyledText, decorateMsgBody } from './chatstyle-ui'
import type { MessagePersona } from '../../shared/profiles'

/** Minimal DOM mock to exercise `appendStyledText` and `decorateMsgBody` under bun test. */
class FakeNode {
  textContent = ''
  className = ''
  children: (FakeNode | string)[] = []
  attrs: Record<string, string> = {}
  styleProps: Record<string, string> = {}
  classList = {
    set: new Set<string>(),
    add: (...names: string[]) => {
      for (const n of names) if (n) this.classList.set.add(n)
    },
    contains: (n: string) => this.classList.set.has(n),
  }
  style = {
    color: '',
    setProperty: (k: string, v: string) => { this.styleProps[k] = v },
    getPropertyValue: (k: string) => this.styleProps[k] ?? '',
  }
  setAttribute(k: string, v: string): void { this.attrs[k] = v }
  append(...items: (FakeNode | string)[]): void { this.children.push(...items) }
  prepend(...items: (FakeNode | string)[]): void { this.children.unshift(...items) }
  allText(): string {
    if (!this.children.length) return this.textContent
    return this.children.map((c) => (typeof c === 'string' ? c : c.allText())).join('')
  }
}

function withFakeDoc<T>(fn: () => T): T {
  const prev = (globalThis as { document?: unknown }).document
  ;(globalThis as { document?: unknown }).document = {
    createElement: () => new FakeNode(),
    createTextNode: (t: string) => t,
  }
  try {
    return fn()
  } finally {
    ;(globalThis as { document?: unknown }).document = prev
  }
}

const msnPersona: MessagePersona = {
  id: 'default',
  name: 'Ayk',
  color: '#EC4899',
  style: { font: 'msn', mode: 'gradient', color2: '#8B5CF6', italic: true, underline: true, frame: 'stars' },
}

describe('Web chatstyle-ui matches canonical resolveStyleForView contract', () => {
  test('full view applies font, gradient colors, italic, colored underline, and stars frame', () => {
    withFakeDoc(() => {
      const body = new FakeNode()
      appendStyledText(body as unknown as HTMLElement, 'Hello (( hrp ))', msnPersona, 'full', false, (s) => [s])
      decorateMsgBody(body as unknown as HTMLElement, msnPersona, 'full', false)

      expect(body.classList.contains('cs-font-msn')).toBe(true)
      expect(body.classList.contains('cs-italic')).toBe(true)
      expect(body.classList.contains('cs-underline')).toBe(true)
      expect(body.styleProps['--cs-ul']).toMatch(/^#[0-9A-F]{6}$/)
      expect(body.allText()).toBe('✦ Hello (( hrp )) ✦')
      // Gradient emits multiple distinct per-character colors on "Hello"
      const colors = new Set(
        body.children
          .filter((c): c is FakeNode => c instanceof FakeNode && c.className === '' && Boolean(c.style.color))
          .map((c) => c.style.color),
      )
      expect(colors.size).toBeGreaterThan(1)
      // (( hrp )) uses .cs-ooc
      expect(body.children.some((c) => c instanceof FakeNode && c.className === 'cs-ooc')).toBe(true)
    })
  })

  test('subtle view downgrades gradient to single solid color, keeps italic/underline, and drops font & frame (Desktop parity)', () => {
    withFakeDoc(() => {
      const body = new FakeNode()
      appendStyledText(body as unknown as HTMLElement, 'Hello', msnPersona, 'subtle', false, (s) => [s])
      decorateMsgBody(body as unknown as HTMLElement, msnPersona, 'subtle', false)

      expect(body.classList.contains('cs-font-msn')).toBe(false)
      expect(body.classList.contains('cs-italic')).toBe(true)
      expect(body.classList.contains('cs-underline')).toBe(true)
      expect(body.allText()).toBe('Hello')
      const coloredRuns = body.children.filter((c): c is FakeNode => c instanceof FakeNode && Boolean(c.style.color))
      expect(coloredRuns).toHaveLength(1)
      expect(coloredRuns[0]!.textContent).toBe('Hello')
    })
  })

  test('sober view strips all persona styling, frames, and fonts completely', () => {
    withFakeDoc(() => {
      const body = new FakeNode()
      appendStyledText(body as unknown as HTMLElement, 'Hello', msnPersona, 'sober', false, (s) => [s])
      decorateMsgBody(body as unknown as HTMLElement, msnPersona, 'sober', false)

      expect(body.classList.set.size).toBe(0)
      expect(body.children).toEqual(['Hello'])
    })
  })
})
