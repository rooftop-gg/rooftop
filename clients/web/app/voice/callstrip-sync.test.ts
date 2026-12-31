import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { callStripRenderKey, syncCallStripTalking, type CallStripKeyInput } from './callstrip-sync'

const baseInput = (): CallStripKeyInput => ({
  conv: 'dm-1',
  people: [{ id: 'a-1', screen: true }, { id: 'a-2', screen: false }],
  mine: true,
  callSince: 1000,
  anyCam: false,
  hideNonVideoTiles: false,
  watching: [],
  camMirror: true,
  facing: 'user',
  seats: [
    { id: 'a-1', hasCam: false, pinned: false, muted: false },
    { id: 'a-2', hasCam: false, pinned: false, muted: false },
  ],
  lang: 'fr',
})

describe('callstrip-sync', () => {
  test('structural key ignores speaking changes but changes when watching or stream state changes', () => {
    const a = callStripRenderKey(baseInput())
    const b = callStripRenderKey(baseInput())
    expect(a).toBe(b)

    const watchingA = callStripRenderKey({ ...baseInput(), watching: ['a-1'] })
    const watchingB = callStripRenderKey({ ...baseInput(), watching: ['a-2'] })
    expect(watchingA).not.toBe(a)
    expect(watchingB).not.toBe(watchingA)

    const muted = callStripRenderKey({
      ...baseInput(),
      seats: [
        { id: 'a-1', hasCam: false, pinned: false, muted: true },
        { id: 'a-2', hasCam: false, pinned: false, muted: false },
      ],
    })
    expect(muted).not.toBe(a)
  })

  test('syncCallStripTalking toggles .talking in place on existing seat nodes', () => {
    const classes = new Map<string, Set<string>>([
      ['a-1', new Set()],
      ['a-2', new Set(['talking'])],
    ])
    const findSeat = (id: string) => {
      const set = classes.get(id)
      if (!set) return null
      return {
        classList: {
          toggle(name: string, force?: boolean) {
            const on = force === undefined ? !set.has(name) : force
            if (on) set.add(name)
            else set.delete(name)
            return on
          },
        },
      }
    }

    syncCallStripTalking(findSeat, ['a-1', 'a-2', 'missing'], true, (id) => id === 'a-1')
    expect(classes.get('a-1')!.has('talking')).toBe(true)
    expect(classes.get('a-2')!.has('talking')).toBe(false)

    // When not in the call (`mine=false`), nobody stays highlighted.
    syncCallStripTalking(findSeat, ['a-1', 'a-2'], false, () => true)
    expect(classes.get('a-1')!.has('talking')).toBe(false)
    expect(classes.get('a-2')!.has('talking')).toBe(false)
  })

  test('paintCallStrip uses callStripRenderKey + syncCallStripTalking instead of rebuilding DOM on voice.speaking', () => {
    const src = readFileSync(new URL('./calls.ts', import.meta.url), 'utf8')
    const fn = src.slice(src.indexOf('export function paintCallStrip()'), src.indexOf('export function roomLink('))
    expect(fn).toContain('callStripRenderKey(')
    expect(fn).toContain('syncCallStripTalking(')
    const shownBlock = fn.slice(fn.indexOf('const shown ='), fn.indexOf('box.classList.toggle(\'has-cams\''))
    expect(shownBlock).not.toContain('voice.speaking')
  })
})
