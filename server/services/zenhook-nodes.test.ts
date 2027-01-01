import { describe, expect, test } from 'bun:test'
import { createInfraAlertWatcher } from './zenhook'

describe('createInfraAlertWatcher (SFU relay & host pressure alerts)', () => {
  test('requires sustained pressure, escalates warning -> critical, honors cooldown, and recovers cleanly', async () => {
    const sent: Array<{ title: string; level: string; collapseKey?: string; message: string }> = []
    const receiver = Bun.serve({
      port: 0,
      async fetch(req) {
        sent.push(await req.json() as typeof sent[number])
        return Response.json({ ok: true })
      },
    })
    const url = `http://127.0.0.1:${receiver.port}/hook`
    const watcher = createInfraAlertWatcher({ url, sustainSamples: 2, cooldownMs: 30 * 60_000 })
    const t0 = 1_800_000_000_000

    try {
      // Single spike on Hong Kong (30 Mbps relay at 24 Mbps = 80%) must NOT spam
      expect(watcher.evaluate({
        now: t0,
        media: [{ id: 'ap-hongkong', label: 'Hong Kong', up: true, rooms: 1, participants: 3, publishers: 1, cpuPct: 40, ramPct: 45, txMbps: 24, maxMbps: 30 }],
      })).toEqual([])

      // 2nd consecutive sample at 80% triggers bandwidth warning
      const ev1 = watcher.evaluate({
        now: t0 + 60_000,
        media: [{ id: 'ap-hongkong', label: 'Hong Kong', up: true, rooms: 1, participants: 3, publishers: 1, cpuPct: 40, ramPct: 45, txMbps: 24, maxMbps: 30 }],
      })
      expect(ev1.length).toBe(1)
      expect(ev1[0]).toMatchObject({ key: 'media-bw:ap-hongkong', kind: 'warning' })

      // 3rd sample still in warning band within 30m cooldown -> suppressed
      expect(watcher.evaluate({
        now: t0 + 120_000,
        media: [{ id: 'ap-hongkong', label: 'Hong Kong', up: true, rooms: 1, participants: 3, publishers: 1, cpuPct: 40, ramPct: 45, txMbps: 25, maxMbps: 30 }],
      })).toEqual([])

      // Escalation to 93% (28/30 Mbps) fires critical immediately
      const ev2 = watcher.evaluate({
        now: t0 + 180_000,
        media: [{ id: 'ap-hongkong', label: 'Hong Kong', up: true, rooms: 1, participants: 4, publishers: 1, cpuPct: 45, ramPct: 48, txMbps: 28, maxMbps: 30 }],
      })
      expect(ev2.length).toBe(1)
      expect(ev2[0]).toMatchObject({ key: 'media-bw:ap-hongkong', kind: 'critical' })

      // Drops to 40% (12/30 Mbps) -> fires green recovery with matching collapseKey
      const ev3 = watcher.evaluate({
        now: t0 + 240_000,
        media: [{ id: 'ap-hongkong', label: 'Hong Kong', up: true, rooms: 1, participants: 2, publishers: 1, cpuPct: 25, ramPct: 45, txMbps: 12, maxMbps: 30 }],
      })
      expect(ev3.length).toBe(1)
      expect(ev3[0]).toMatchObject({ key: 'media-bw:ap-hongkong', kind: 'recovered' })

      // Relay outage (2 consecutive misses) then recovery
      expect(watcher.evaluate({ now: t0 + 300_000, media: [{ id: 'eu-west', label: 'Europe', up: false, rooms: 0, participants: 0 }] })).toEqual([])
      const evDown = watcher.evaluate({ now: t0 + 360_000, media: [{ id: 'eu-west', label: 'Europe', up: false, rooms: 0, participants: 0 }] })
      expect(evDown[0]).toMatchObject({ key: 'media-down:eu-west', kind: 'critical' })
      const evUp = watcher.evaluate({ now: t0 + 420_000, media: [{ id: 'eu-west', label: 'Europe', up: true, rooms: 0, participants: 0, cpuPct: 5, ramPct: 20 }] })
      expect(evUp[0]).toMatchObject({ key: 'media-down:eu-west', kind: 'recovered' })

      await Bun.sleep(100)
      expect(sent.length).toBe(5)
      expect(sent[0]).toMatchObject({ level: 'warning', collapseKey: 'media-bw:ap-hongkong' })
      expect(sent[1]).toMatchObject({ level: 'error', collapseKey: 'media-bw:ap-hongkong' })
      expect(sent[2]).toMatchObject({ level: 'success', collapseKey: 'media-bw:ap-hongkong' })
      expect(sent[3]).toMatchObject({ level: 'error', collapseKey: 'media-down:eu-west' })
      expect(sent[4]).toMatchObject({ level: 'success', collapseKey: 'media-down:eu-west' })
    } finally {
      await receiver.stop(true)
    }
  })
})
