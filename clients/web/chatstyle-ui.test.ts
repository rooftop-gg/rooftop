import { describe, expect, test } from 'bun:test'
import { appendStyledText, colorizeAround, decorateMsgBody } from './chatstyle-ui'
import { colorizeRun, type ChatColorMode, type MessagePersona } from '../../shared/profiles'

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

describe('colours around an emoji drawn as a picture', () => {
  const emoji = (alt: string) => ({ alt })
  const colours = (mode: ChatColorMode) => (words: string) => colorizeRun(words, mode, '#F472B6', '#38BDF8', false)
  const around = (pieces: (string | { alt: string })[], mode: ChatColorMode) => colorizeAround(pieces, (one) => one.alt !== '@Ana', colours(mode))
  const shown = (runs: ReturnType<typeof around>) => runs.map((run) => 'text' in run ? run.text : `[${run.node.alt}]`).join('')
  const letters = (runs: ReturnType<typeof around>) => runs.flatMap((run) => 'text' in run && run.color ? [run.color] : [])

  test('a gradient goes on across the emoji, as one letter of it', () => {
    const runs = around(['abc ', emoji('🔥'), ' def'], 'gradient')
    expect(shown(runs)).toBe('abc [🔥] def')
    const whole = colorizeRun('abc x def', 'gradient', '#F472B6', '#38BDF8', false).flatMap((run) => run.color ? [run.color] : [])
    expect(letters(runs)).toEqual([...whole.slice(0, 3), ...whole.slice(4)])
  })

  test('words keep their turn, and an emoji stuck to a word leaves it one colour', () => {
    const runs = around(['one', emoji('🔥'), 'two three'], 'alt_word')
    expect(shown(runs)).toBe('one[🔥]two three')
    const [one, two, three] = letters(runs)
    expect(one).toBe(two!)
    expect(three).not.toBe(two!)
  })

  test('a mention still ends the run', () => {
    const runs = around(['abc', emoji('@Ana'), 'abc'], 'gradient')
    expect(letters(runs).slice(0, 3)).toEqual(letters(runs).slice(3))
  })

  test('the stand-in sign written by someone stays theirs, and emoji alone or at the ends are all there', () => {
    expect(shown(around(['a\uFFFCb', emoji('🔥'), '\uFFFC'], 'gradient'))).toBe('a\uFFFCb[🔥]\uFFFC')
    expect(shown(around(['a\uFFFCb', emoji('🔥'), '\uFFFC'], 'solid'))).toBe('a\uFFFCb[🔥]\uFFFC')
    expect(shown(around([emoji('🔥'), emoji('👑')], 'alt_char'))).toBe('[🔥][👑]')
    expect(around([], 'gradient')).toEqual([])
    expect(around([''], 'solid')).toEqual([])
  })
})
