import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start } from './start'

const folder = mkdtempSync(join(tmpdir(), 'rooftop-stop-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

// From another process: this one is held, as the real one is while it closes its places.
const knock = (port: number): boolean => Bun.spawnSync([process.execPath, '-e',
  `const s = require('net').connect(${port}, '127.0.0.1'); s.on('connect', () => process.exit(0)); s.on('error', () => process.exit(7))`]).exitCode === 0

// Pick a free port strictly below OS ephemeral `port: 0` ranges (32768+ on Linux, 49152+ on macOS/Windows)
// so a parallel `bun test` server cannot be assigned the port right after `server.stop()` releases it.
function pickNonEphemeralPort(): number {
  const hostname = process.env.HOST ?? '0.0.0.0'
  for (let i = 0; i < 64; i++) {
    const port = 20_000 + Math.floor(Math.random() * 10_000)
    try {
      const probe = Bun.serve({ port, hostname, fetch: () => new Response() })
      probe.stop(true)
      return port
    } catch { /* port busy, try another */ }
  }
  throw new Error('Could not find a free non-ephemeral port in 20000..29999')
}

test('a server that stops lets nobody in while it closes its places', async () => {
  const port = pickNonEphemeralPort()
  const server = start({ port, data: folder, quiet: true, places: 'places.test', reconcileEvery: 0 })
  expect(knock(server.port)).toBe(true)
  const close = server.store.close.bind(server.store)
  const entered: boolean[] = []
  server.store.close = () => { entered.push(knock(server.port)); close() }
  await server.stop()
  expect(entered).toEqual([false])
})
