import { describe, expect, test } from 'bun:test'
import cases from './screen-quality.cases.json'
import { announceLayers, layerLabel, offeredSizes, readLayers, recommendScreen, screenLayers, sizeLabel, tighterScreen, totalKbps, type ScreenFps, type ScreenSize } from './screen-quality'

describe('screen quality (same cases as clients/desktop/crates/rooftop-core/src/screen_quality.rs)', () => {
  test('layers sent for a size, a frame rate, an encoder and a source', () => {
    for (const c of cases.layers) {
      const layers = screenLayers(c.size as ScreenSize, c.fps as ScreenFps, c.encoder, c.source)
      expect(layers.map(layerLabel)).toEqual(c.want)
      expect(layers.length).toBeGreaterThanOrEqual(c.encoder ? 2 : 1)
    }
  })
  test('1440p and 4K (2160p) are offered only from a source that tall', () => {
    for (const c of cases.offered) expect(offeredSizes(c.source)).toEqual(c.want as ScreenSize[])
    expect(sizeLabel(2160)).toBe('4K')
    expect(sizeLabel(1440)).toBe('1440p')
  })
  test('recommended size and frame rate for the upload and the encoder', () => {
    for (const c of cases.recommend) {
      const r = recommendScreen(c.uploadKbps, c.encoder, c.source)
      expect(`${r.size}p${r.fps}`).toBe(c.want)
    }
  })
  test('the tile says when the connection holds less than chosen', () => {
    for (const c of cases.tighter) expect(tighterScreen(c.size as ScreenSize, c.fps as ScreenFps, c.uploadKbps, c.encoder, c.source)).toBe(c.want)
  })
  test('what is announced reads back (including 4K 120 fps), and nothing else does', () => {
    const layers = screenLayers(1080, 60, true, 1080)
    expect(announceLayers(layers)).toBe('360p30,720p60,1080p60')
    expect(readLayers('360p30,720p60,1080p60')).toEqual(layers.map(({ height, fps }) => ({ height, fps })))
    const layers4k = screenLayers(2160, 120, true, 2160)
    expect(announceLayers(layers4k)).toBe('360p30,720p60,2160p120')
    expect(readLayers('360p30,720p60,2160p120')).toEqual(layers4k.map(({ height, fps }) => ({ height, fps })))
    expect(readLayers('360p30,<b>')).toEqual([])
    expect(readLayers(42)).toEqual([])
    expect(readLayers('1p1,2p2,3p3,4p4')).toEqual([])
    expect(totalKbps(layers)).toBe(500 + 4000 + 8000)
    expect(totalKbps(layers4k)).toBe(500 + 4000 + 24000)
  })
})
