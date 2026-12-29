import { afterEach, describe, expect, test } from 'bun:test'
import {
  HEAVY,
  LONGEST,
  computeSmartTargetDims,
  isAnimatedPng,
  isAnimatedWebp,
  isGifBytes,
  prepare,
  replaceFileExtensionForMime,
} from './pictures'

const origCreateImageBitmap = globalThis.createImageBitmap
const origDocument = globalThis.document
const origCreateObjectURL = URL.createObjectURL

afterEach(() => {
  globalThis.createImageBitmap = origCreateImageBitmap
  globalThis.document = origDocument
  URL.createObjectURL = origCreateObjectURL
})

describe('smart upload image compression guards', () => {
  test('uses unified 2560 px / 600,000 B thresholds and protects extreme-aspect screenshots', () => {
    expect(LONGEST).toBe(2560)
    expect(HEAVY).toBe(600_000)
    expect(computeSmartTargetDims(3840, 2160)).toEqual({ width: 2560, height: 1440 })
    expect(computeSmartTargetDims(1920, 1080)).toEqual({ width: 1920, height: 1080 })
    const tall = computeSmartTargetDims(1080, 12_000)
    expect(tall.width).toBeGreaterThanOrEqual(650)
    expect(tall.height).toBeLessThanOrEqual(8192)
    expect(replaceFileExtensionForMime('photo.png', 'image/jpeg')).toBe('photo.jpg')
    expect(replaceFileExtensionForMime('shot.png', 'image/webp')).toBe('shot.webp')
    expect(replaceFileExtensionForMime('shot.jpeg', 'image/jpeg')).toBe('shot.jpeg')
  })

  test('detects animated WebP, APNG, and GIF magic bytes while ignoring static images', () => {
    const vp8xAnim = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 26, 0, 0, 0,
      0x57, 0x45, 0x42, 0x50,
      0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0,
      0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ])
    expect(isAnimatedWebp(vp8xAnim)).toBe(true)

    const vp8xStatic = new Uint8Array(vp8xAnim)
    vp8xStatic[20] = 0x10
    expect(isAnimatedWebp(vp8xStatic)).toBe(false)

    const apng = new Uint8Array([
      0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
      0, 0, 0, 0, 0x61, 0x63, 0x54, 0x4C, 0, 0, 0, 0,
      0, 0, 0, 0, 0x49, 0x44, 0x41, 0x54, 0, 0, 0, 0,
    ])
    expect(isAnimatedPng(apng)).toBe(true)

    const staticPng = new Uint8Array([
      0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
      0, 0, 0, 0, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 0,
      0, 0, 0, 0, 0x49, 0x44, 0x41, 0x54, 0, 0, 0, 0,
    ])
    expect(isAnimatedPng(staticPng)).toBe(false)
    expect(isGifBytes(new TextEncoder().encode('GIF89a'))).toBe(true)
    expect(isGifBytes(staticPng)).toBe(false)
  })

  test('prepare() resizes opaque 4K uploads to JPEG, preserves alpha as WebP, never bloats unresized, and preserves mislabelled GIFs', async () => {
    URL.createObjectURL = () => 'blob:mock'
    let encodedType = ''
    let fakeAlpha = 255
    let encodedBytes = 42_000
    let drawnW = 0
    let drawnH = 0

    globalThis.document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          drawImage: (_src: unknown, _x: number, _y: number, w: number, h: number) => { drawnW = w; drawnH = h },
          getImageData: () => ({ data: new Uint8ClampedArray([10, 20, 30, fakeAlpha]) }),
        }),
        toBlob: (cb: (b: Blob | null) => void, type: string) => {
          encodedType = type
          cb(new Blob([new Uint8Array(encodedBytes)], { type }))
        },
      }),
    } as unknown as Document

    // 1. Mislabelled GIF (type=image/png, bytes=GIF89a) must stay GIF without rasterization.
    globalThis.createImageBitmap = (async () => ({ width: 3200, height: 1800, close() {} })) as unknown as typeof createImageBitmap
    const gifBlob = new Blob([new TextEncoder().encode('GIF89a\x01\x00\x01\x00')], { type: 'image/png' })
    const gifRes = await prepare(gifBlob)
    expect(gifRes.blob.type).toBe('image/gif')
    expect(drawnW).toBe(0)

    // 2. Oversized 3840x2160 opaque PNG -> downscaled to 2560x1440 JPEG.
    fakeAlpha = 255
    encodedBytes = 120_000
    globalThis.createImageBitmap = (async () => ({ width: 3840, height: 2160, close() {} })) as unknown as typeof createImageBitmap
    const opaqueRes = await prepare(new Blob([new Uint8Array(900_000)], { type: 'image/png' }))
    expect(opaqueRes.width).toBe(2560)
    expect(opaqueRes.height).toBe(1440)
    expect(drawnW).toBe(2560)
    expect(drawnH).toBe(1440)
    expect(encodedType).toBe('image/jpeg')
    expect(opaqueRes.blob.type).toBe('image/jpeg')

    // 3. Oversized 3000x1500 transparent PNG -> preserves alpha via WebP instead of flattening to JPEG.
    fakeAlpha = 0
    encodedBytes = 150_000
    globalThis.createImageBitmap = (async () => ({ width: 3000, height: 1500, close() {} })) as unknown as typeof createImageBitmap
    const alphaRes = await prepare(new Blob([new Uint8Array(900_000)], { type: 'image/png' }))
    expect(alphaRes.width).toBe(2560)
    expect(alphaRes.height).toBe(1280)
    expect(alphaRes.blob.type).toBe('image/webp')

    // 4. Unresized heavy image (2000x1000, 700 KB) where re-encode is LARGER (900 KB) -> keeps original bytes!
    fakeAlpha = 255
    encodedBytes = 900_000
    globalThis.createImageBitmap = (async () => ({ width: 2000, height: 1000, close() {} })) as unknown as typeof createImageBitmap
    const origHeavy = new Blob([new Uint8Array(700_000)], { type: 'image/jpeg' })
    const noBloatRes = await prepare(origHeavy)
    expect(noBloatRes.blob.size).toBe(700_000)
    expect(noBloatRes.blob.type).toBe('image/jpeg')
  })
})
