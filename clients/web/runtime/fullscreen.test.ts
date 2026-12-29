import { describe, expect, test } from 'bun:test'
import { currentFullscreenElement, exitDocumentFullscreen } from './fullscreen'

describe('fullscreen helpers (Safari / iOS WebKit safety)', () => {
  test('never throws when document.exitFullscreen is undefined on iOS Safari', async () => {
    const fakeEl = {} as Element
    await expect(exitDocumentFullscreen({ fullscreenElement: fakeEl })).resolves.toBeUndefined()
    await expect(exitDocumentFullscreen({ webkitFullscreenElement: fakeEl })).resolves.toBeUndefined()
    await expect(exitDocumentFullscreen(undefined)).resolves.toBeUndefined()
  })

  test('calls exitFullscreen when present and swallows rejections', async () => {
    const fakeEl = {} as Element
    let called = 0
    await expect(exitDocumentFullscreen({
      fullscreenElement: fakeEl,
      exitFullscreen: () => {
        called += 1
        return Promise.reject(new Error('not active'))
      },
    })).resolves.toBeUndefined()
    expect(called).toBe(1)
  })

  test('falls back to webkitExitFullscreen when exitFullscreen is missing', async () => {
    const fakeEl = {} as Element
    let webkitCalled = 0
    await expect(exitDocumentFullscreen({
      webkitFullscreenElement: fakeEl,
      webkitExitFullscreen: () => { webkitCalled += 1 },
    })).resolves.toBeUndefined()
    expect(webkitCalled).toBe(1)
    expect(currentFullscreenElement({ webkitFullscreenElement: fakeEl })).toBe(fakeEl)
  })

  test('is a no-op when no fullscreen element is active', async () => {
    let called = 0
    await exitDocumentFullscreen({
      fullscreenElement: null,
      exitFullscreen: () => { called += 1 },
    })
    expect(called).toBe(0)
  })
})
