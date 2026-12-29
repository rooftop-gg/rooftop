import { expect, test } from 'bun:test'
import { computeCropRect, sendBanner } from './server-settings'

test('a banner picked for a server is never uploaded to the one the app moved to meanwhile', async () => {
  let here = 'a'
  const uploads: string[] = []
  const sent: string[] = []
  const steps = {
    stillHere: () => here === 'a',
    // The app moves to another server while the picture is made ready.
    prepare: async () => { here = 'b'; return { blob: new Blob(['x']), width: 1, height: 1 } },
    upload: async () => { uploads.push(here); return { id: 'f1' } },
    send: (id: string) => sent.push(`${here}:${id}`),
    refused: () => {},
    done: () => {},
  }
  await sendBanner(new File(['x'], 'b.png'), steps)
  expect(uploads).toEqual([])
  expect(sent).toEqual([])
  // Still there: uploaded and set on that server.
  here = 'a'
  await sendBanner(new File(['x'], 'b.png'), { ...steps, prepare: async () => ({ blob: new Blob(['x']), width: 1, height: 1 }) })
  expect(uploads).toEqual(['a'])
  expect(sent).toEqual(['a:f1'])
})

test('panoramic and icon crops stay inside the source at both zoom limits', () => {
  for (const [w, h] of [[400, 1200], [2000, 100], [600, 600]] as const) {
    for (const zoom of [1, 3]) {
      for (const pan of [-10000, 10000]) {
        for (const height of [80, 240]) {
          const r = computeCropRect(w, h, zoom, pan, pan, 240, height)
          expect(r.side / r.height).toBeCloseTo(240 / height)
          expect(r.sx).toBeGreaterThanOrEqual(0)
          expect(r.sy).toBeGreaterThanOrEqual(0)
          expect(r.sx + r.side).toBeLessThanOrEqual(w)
          expect(r.sy + r.height).toBeLessThanOrEqual(h)
        }
      }
    }
  }
})
