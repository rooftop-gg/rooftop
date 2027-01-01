import { afterEach, describe, expect, test } from 'bun:test'
import { _resetPlacesCapacityAlerts, placesCapacityBand, placesCapacityWarning } from './zenhook'

describe('placesCapacityWarning', () => {
  afterEach(() => _resetPlacesCapacityAlerts())

  test('classifies capacity bands accurately and stays silent below 80%', () => {
    expect(placesCapacityBand(0, 500)).toBeNull()
    expect(placesCapacityBand(399, 500)).toBeNull()
    expect(placesCapacityBand(400, 500)).toBe(80)
    expect(placesCapacityBand(449, 500)).toBe(80)
    expect(placesCapacityBand(450, 500)).toBe(90)
    expect(placesCapacityBand(475, 500)).toBe(95)
    expect(placesCapacityBand(500, 500)).toBe(100)
    expect(placesCapacityBand(10, 0)).toBeNull()
  })

  test('dispatches once per host and threshold band, escalates cleanly, and honors 12h cooldown', async () => {
    const sent: Array<{ title: string; level: string; collapseKey?: string; message: string }> = []
    const receiver = Bun.serve({
      port: 0,
      async fetch(req) {
        sent.push(await req.json() as typeof sent[number])
        return Response.json({ ok: true })
      },
    })
    const url = `http://127.0.0.1:${receiver.port}/hook`
    const t0 = 1_800_000_000_000
    try {
      expect(placesCapacityWarning('rooftop.gg', 399, 500, { url, now: t0 })).toBeNull()
      expect(placesCapacityWarning('rooftop.gg', 400, 500, { url, now: t0 })).toBe(80)
      // Same band within cooldown is suppressed
      expect(placesCapacityWarning('rooftop.gg', 410, 500, { url, now: t0 + 60_000 })).toBeNull()
      // Escalating to 90% and 95% fires immediately
      expect(placesCapacityWarning('rooftop.gg', 450, 500, { url, now: t0 + 120_000 })).toBe(90)
      expect(placesCapacityWarning('rooftop.gg', 475, 500, { url, now: t0 + 180_000 })).toBe(95)
      // Separate regional host has independent dedup keys
      expect(placesCapacityWarning('ap.rooftop.gg', 800, 1000, { url, now: t0 + 180_000 })).toBe(80)
      // Same band fires again after 12h cooldown expires
      expect(placesCapacityWarning('rooftop.gg', 476, 500, { url, now: t0 + 12 * 3_600_000 + 200_000 })).toBe(95)

      await Bun.sleep(100)
      expect(sent.length).toBe(5)
      expect(sent[0]).toMatchObject({ level: 'warning', collapseKey: 'places-cap:rooftop.gg' })
      expect(sent[2]).toMatchObject({ level: 'error', collapseKey: 'places-cap:rooftop.gg' })
      expect(sent[3]).toMatchObject({ level: 'warning', collapseKey: 'places-cap:ap.rooftop.gg' })
      expect(sent[0]!.message).toContain('400/500')
    } finally {
      await receiver.stop(true)
    }
  })
})
