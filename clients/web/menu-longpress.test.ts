import { expect, onTestFinished, test } from 'bun:test'

// Testers (2009): a long press on a message opened its menu, then closed it at once. A finger held past
// half a second let the release's click through, and that click closes the menu.
test('a long press eats the click of its release, however long the finger stays', async () => {
  const g = globalThis as unknown as { window?: unknown; localStorage?: unknown; document?: unknown }
  // Another fixture may restore an existing property to undefined. Restore
  // the exact descriptor instead of leaving our partial DOM for audio tests.
  for (const key of ['window', 'localStorage', 'document'] as const) {
    const before = Object.getOwnPropertyDescriptor(g, key)
    onTestFinished(() => {
      if (before) Object.defineProperty(g, key, before)
      else delete g[key]
    })
  }
  g.window ??= globalThis
  g.localStorage ??= { getItem: () => 'en' }
  g.document ??= { documentElement: {} }
  const { bindLongPress } = await import('./menu')
  const root = new EventTarget()
  const target = { isConnected: true, closest: () => null }
  const fire = (type: string, extra: Record<string, unknown> = {}): Event => {
    const ev = new Event(type, { cancelable: true })
    Object.assign(ev, { pointerType: 'touch', pointerId: 7, button: 0, clientX: 10, clientY: 10, ...extra })
    Object.defineProperty(ev, 'target', { value: target })
    root.dispatchEvent(ev)
    return ev
  }
  let opened = 0
  const unbind = bindLongPress(root as unknown as HTMLElement, () => { opened++; return true })
  fire('pointerdown')
  await Bun.sleep(1200)
  expect(opened).toBe(1)
  fire('pointerup')
  expect(fire('click').defaultPrevented).toBe(true)
  // The next tap is a real one.
  expect(fire('click').defaultPrevented).toBe(false)
  unbind()
})
