import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { WS_PING_EVERY_MS, WS_PONG_TIMEOUT_MS } from './net'

test('Web WebSocket heartbeat detects silent disconnects strictly within 20 seconds', () => {
  // Worst-case silent disconnect detection = one ping interval + one pong timeout.
  expect(WS_PING_EVERY_MS).toBeGreaterThanOrEqual(5_000)
  expect(WS_PONG_TIMEOUT_MS).toBeGreaterThanOrEqual(3_000)
  expect(WS_PING_EVERY_MS + WS_PONG_TIMEOUT_MS).toBeLessThan(20_000)

  // Both place (`net.ts`) and home (`home.ts`) sockets must arm pong detection immediately on heartbeat start.
  const homeSrc = readFileSync(join(import.meta.dir, 'home.ts'), 'utf8')
  const netSrc = readFileSync(join(import.meta.dir, 'net.ts'), 'utf8')
  const homePing = Number(homeSrc.match(/PING_EVERY\s*=\s*([0-9_]+)/)?.[1]?.replace(/_/g, ''))
  const homePong = Number(homeSrc.match(/PONG_TIMEOUT\s*=\s*([0-9_]+)/)?.[1]?.replace(/_/g, ''))
  expect(homePing + homePong).toBeLessThan(20_000)
  expect(netSrc).toContain('pongSupported = true')
  expect(homeSrc).toContain('pongSupported = true')
  expect(netSrc).toContain("addEventListener('visibilitychange'")
  expect(homeSrc).toContain("addEventListener('visibilitychange'")
})
