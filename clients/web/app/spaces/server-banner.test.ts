import { beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BANNER_RETRY_MS, createBannerElement, resetBannerLoadStateForTests, type BannerDomFactory } from './banner-el'

const ROOT = join(import.meta.dir, '..', '..', '..', '..')

function parsePx(css: string, pattern: RegExp): number {
  const m = css.match(pattern)
  if (!m) throw new Error(`Missing CSS rule matching ${pattern}`)
  return Number.parseInt(m[1]!, 10)
}

interface FakeEl {
  className: string
  classes: Set<string>
  removed: boolean
  children: FakeEl[]
  listeners: Map<string, Array<() => void>>
  alt: string
  draggable: boolean
  src: string
  complete: boolean
  naturalWidth: number
  classList: {
    add: (c: string) => void
    remove: (c: string) => void
    contains: (c: string) => boolean
  }
  append: (...nodes: FakeEl[]) => void
  remove: () => void
  addEventListener: (ev: string, fn: () => void) => void
  fire: (ev: string) => void
}

function makeFakeEl(cls = ''): FakeEl {
  const classes = new Set(cls.split(/\s+/).filter(Boolean))
  const listeners = new Map<string, Array<() => void>>()
  const el: FakeEl = {
    className: cls,
    classes,
    removed: false,
    children: [],
    listeners,
    alt: '',
    draggable: true,
    src: '',
    complete: false,
    naturalWidth: 0,
    classList: {
      add: (c) => { classes.add(c); el.className = [...classes].join(' ') },
      remove: (c) => { classes.delete(c); el.className = [...classes].join(' ') },
      contains: (c) => classes.has(c),
    },
    append: (...nodes) => { el.children.push(...nodes) },
    remove: () => { el.removed = true },
    addEventListener: (ev, fn) => {
      const list = listeners.get(ev) ?? []
      list.push(fn)
      listeners.set(ev, list)
    },
    fire: (ev) => {
      for (const fn of [...(listeners.get(ev) ?? [])]) fn()
    },
  }
  return el
}

describe('server banner placeholder and unified dock geometry', () => {
  beforeEach(() => resetBannerLoadStateForTests())

  test('mobile server card banner is tall enough for a 3:1 server banner', () => {
    const phoneCss = readFileSync(join(ROOT, 'clients/web/app/shell/phone.css'), 'utf8')
    const columnCss = readFileSync(join(ROOT, 'clients/web/app/spaces/column.css'), 'utf8')
    const mobHeight = parsePx(phoneCss, /\.mob-srv-card\s+\.srv-card-banner\s*\{[^}]*height:\s*(\d+)px/)
    const compactHeight = parsePx(columnCss, /#win\.compact\s+\.srv-card-banner\s*\{[^}]*height:\s*(\d+)px/)
    expect(mobHeight).toBeGreaterThanOrEqual(112)
    expect(compactHeight).toBeGreaterThanOrEqual(108)
  })

  test('CSS reserves fixed 96px banner height, unifies 30px dock geometry, fixes light contrast and RTL divider', () => {
    const columnCss = readFileSync(join(ROOT, 'clients/web/app/spaces/column.css'), 'utf8')
    expect(parsePx(columnCss, /\.srv-card-banner\s*\{[^}]*height:\s*(\d+)px/)).toBe(96)
    expect(columnCss).toContain('.srv-card-banner.loading')
    expect(columnCss).toContain('prefers-reduced-motion: reduce')

    // Unified user dock control geometry: 41x30, 41x30, 30x30 matching desktop.
    expect(parsePx(columnCss, /\.udock-split\s*\{[^}]*height:\s*(\d+)px/)).toBe(30)
    expect(parsePx(columnCss, /\.udock-gear\s*\{[^}]*height:\s*(\d+)px/)).toBe(30)
    expect(parsePx(columnCss, /\.udock-gear\s*\{[^}]*width:\s*(\d+)px/)).toBe(30)
    expect(parsePx(columnCss, /\.udock-smain\s*\{[^}]*width:\s*(\d+)px/)).toBe(26)
    expect(parsePx(columnCss, /\.udock-schev\s*\{[^}]*width:\s*(\d+)px/)).toBe(12)

    // Light theme contrast (var(--red-hi), never raw #ff8590) + RTL logical inset + large-font min-height.
    expect(columnCss).toContain('.udock-leave')
    expect(columnCss).not.toMatch(/\.udock-leave\s*\{[^}]*#ff8590/)
    expect(columnCss).not.toMatch(/\.udock-split\.off[^}]*#ff8590/)
    expect(columnCss).toContain('margin-inline-start: 1px')
    expect(columnCss).toContain('inset-inline-start: -1px')
    expect(columnCss).toContain('.udock-bar { min-height: 52px')
  })

  test('banner DOM lifecycle: loading -> load reveals once, cached never double-fades, error stays collapsed across repaints until off-screen recovery', () => {
    const imgs: FakeEl[] = []
    const probes: FakeEl[] = []
    const makeDom = (completeOnCreate = false): BannerDomFactory => ({
      div: (cls) => makeFakeEl(cls) as unknown as HTMLElement,
      img: () => {
        const el = makeFakeEl()
        if (completeOnCreate) {
          el.complete = true
          el.naturalWidth = 300
        }
        imgs.push(el)
        return el as unknown as HTMLImageElement
      },
      probeImage: () => {
        const el = makeFakeEl()
        probes.push(el)
        return el as unknown as HTMLImageElement
      },
    })

    // 1. Fresh banner starts in `.loading`, then transitions cleanly to `.ready` on `load`.
    const goodUrl = 'https://atelier.rooftop.gg/files/good123'
    const first = createBannerElement(goodUrl, makeDom(false)) as unknown as FakeEl
    expect(first).not.toBeNull()
    expect(first.classList.contains('loading')).toBe(true)
    expect(first.classList.contains('ready')).toBe(false)
    imgs[0]!.fire('load')
    expect(first.classList.contains('loading')).toBe(false)
    expect(first.classList.contains('ready')).toBe(true)

    // 2. Cached image (complete=true before load event) never starts `.loading` and never replays `.ready` even if `load` fires later.
    const cached = createBannerElement(goodUrl, makeDom(true)) as unknown as FakeEl
    expect(cached.classList.contains('loading')).toBe(false)
    expect(cached.classList.contains('ready')).toBe(false)
    imgs[1]!.fire('load')
    expect(cached.classList.contains('ready')).toBe(false)

    // 3. Failed banner collapses on `error` and stays collapsed (`null`) on immediate repaints (zero 96 px jump!).
    const badUrl = 'https://atelier.rooftop.gg/files/broken404'
    const t0 = 1_000_000
    const broken = createBannerElement(badUrl, makeDom(false), { now: t0 }) as unknown as FakeEl
    expect(broken.classList.contains('loading')).toBe(true)
    imgs[2]!.fire('error')
    expect(broken.removed).toBe(true)
    expect(createBannerElement(badUrl, makeDom(false), { now: t0 + 1_000 })).toBeNull()
    expect(probes.length).toBe(0)

    // 4. After retry backoff, repaint stays collapsed (`null`) while probing off-screen; recovery calls `onRecovered` and next paint succeeds without `.loading`.
    let recovered = 0
    expect(createBannerElement(badUrl, makeDom(false), { now: t0 + BANNER_RETRY_MS + 1, onRecovered: () => { recovered += 1 } })).toBeNull()
    expect(probes.length).toBe(1)
    probes[0]!.fire('load')
    expect(recovered).toBe(1)
    const back = createBannerElement(badUrl, makeDom(true), { now: t0 + BANNER_RETRY_MS + 10 }) as unknown as FakeEl
    expect(back).not.toBeNull()
    expect(back.classList.contains('loading')).toBe(false)
  })
})
