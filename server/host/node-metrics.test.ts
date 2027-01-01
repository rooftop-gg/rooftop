import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseLiveKitPrometheus, startMedia } from '../calls/media'
import { parseLinuxMemInfo } from './node-metrics'
import { start } from './start'
import { pass, passKey } from '../tests/testkit'

const dirs: string[] = []
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-nodes-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

test('parseLinuxMemInfo uses MemAvailable so kernel page cache is never misreported as used RAM', () => {
  const sample = [
    'MemTotal:        8192000 kB',
    'MemFree:          512000 kB',
    'MemAvailable:    6144000 kB',
    'Buffers:          200000 kB',
    'Cached:          5200000 kB',
  ].join('\n')
  expect(parseLinuxMemInfo(sample)).toEqual({ totalMb: 8000, usedMb: 2000, pct: 25 })
  expect(parseLinuxMemInfo('')).toBeNull()
  expect(parseLinuxMemInfo('MemTotal: 0 kB\nMemAvailable: 0 kB\n')).toBeNull()
})

test('parseLiveKitPrometheus extracts CPU, cores, memory, and inbound/outbound RTC bytes fail-safely', () => {
  const prom = [
    '# HELP livekit_node_cpu_load CPU load',
    'livekit_node_cpu_load 0.325',
    'livekit_node_num_cpus 2',
    'livekit_node_memory_used 536870912',
    'livekit_node_memory_total 2147483648',
    'process_resident_memory_bytes 134217728',
    'livekit_bytes_total{direction="in",type="audio"} 1000000',
    'livekit_bytes_total{direction="in",type="video"} 5000000',
    'livekit_bytes_total{direction="out",type="video"} 12000000',
  ].join('\n')
  expect(parseLiveKitPrometheus(prom)).toEqual({
    cpuPct: 32.5,
    cpuSeconds: null,
    cpuCores: 2,
    ramUsedMb: 512,
    ramTotalMb: 2048,
    ramPct: 25,
    bytesIn: 6_000_000,
    bytesOut: 12_000_000,
  })

  // LiveKit 1.13+ exposition: livekit_packet_bytes + process_cpu_seconds_total + go_sched_gomaxprocs_threads
  const lk113 = [
    'go_sched_gomaxprocs_threads 2',
    'livekit_packet_bytes{country="",direction="incoming",node_id="ND_1",node_type="SERVER",transmission="initial"} 1.0239234235e+10',
    'livekit_packet_bytes{country="",direction="outgoing",node_id="ND_1",node_type="SERVER",transmission="initial"} 1.9503815851e+10',
    'livekit_packet_bytes{country="",direction="outgoing",node_id="ND_1",node_type="SERVER",transmission="retransmit"} 4.7885272e+07',
    'process_cpu_seconds_total 20970.72',
    'process_network_receive_bytes_total 1.2861901405e+10',
    'process_network_transmit_bytes_total 2.4093862412e+10',
    'process_resident_memory_bytes 1.10678016e+08',
  ].join('\n')
  expect(parseLiveKitPrometheus(lk113)).toEqual({
    cpuPct: null,
    cpuSeconds: 20970.72,
    cpuCores: 2,
    ramUsedMb: 106,
    ramTotalMb: null,
    ramPct: null,
    bytesIn: 10_239_234_235,
    bytesOut: 19_551_701_123,
  })

  // Idle freshly-booted LiveKit 1.13 relay (no RTP packets yet) falls back cleanly to process_network_*_bytes_total
  const lkIdle = [
    'go_sched_gomaxprocs_threads 2',
    'process_cpu_seconds_total 1.5',
    'process_network_receive_bytes_total 2048',
    'process_network_transmit_bytes_total 4096',
    'process_resident_memory_bytes 52428800',
  ].join('\n')
  expect(parseLiveKitPrometheus(lkIdle)).toEqual({
    cpuPct: null,
    cpuSeconds: 1.5,
    cpuCores: 2,
    ramUsedMb: 50,
    ramTotalMb: null,
    ramPct: null,
    bytesIn: 2048,
    bytesOut: 4096,
  })

  expect(parseLiveKitPrometheus('<html>404</html>')).toBeNull()
  expect(parseLiveKitPrometheus('')).toBeNull()
})

test('multi-place /api/admin/nodes enforces RBAC and reports live host CPU, RAM, disk, lag, history, and zero secrets (standalone returns 404)', async () => {
  const standalone = start({ port: 0, data: folder(), quiet: true, media: false })
  try {
    expect((await fetch(`http://127.0.0.1:${standalone.port}/api/admin/nodes`)).status).toBe(404)
  } finally {
    await standalone.stop()
  }

  const srv = start({ port: 0, data: folder(), quiet: true, media: false, accountKey: passKey, places: 'nodes-rbac.local', main: 'hub' })
  try {
    const base = `http://127.0.0.1:${srv.port}`
    const frontHost = 'new.nodes-rbac.local'
    const postJson = (path: string, body: unknown) => fetch(`${base}${path}`, {
      method: 'POST',
      headers: { host: frontHost, 'content-type': 'application/json', origin: `http://${frontHost}` },
      body: JSON.stringify(body),
    })

    // Unauthenticated -> 401
    expect((await fetch(`${base}/api/admin/nodes`, { headers: { host: frontHost } })).status).toBe(401)

    // Non-staff user -> 403 on /api/admin/session and 401 on direct Bearer /api/admin/nodes
    const userPass = await pass('acc-plain-user', 'PlainUser', frontHost)
    expect((await postJson('/api/admin/session', { pass: userPass })).status).toBe(403)
    expect((await fetch(`${base}/api/admin/nodes`, { headers: { host: frontHost, authorization: `Bearer ${userPass}` } })).status).toBe(403)

    // Owner -> 200 with real local host telemetry
    srv.admin.setRole('system', 'acc-server-owner', 'owner')
    const ownerPass = await pass('acc-server-owner', 'ServerOwner', frontHost)
    const sess = await postJson('/api/admin/session', { pass: ownerPass })
    expect(sess.status).toBe(200)
    const adminCookie = (/rt_admin=([^;]+)/.exec(sess.headers.get('set-cookie') ?? '') ?? [])[0] ?? ''

    const res = await fetch(`${base}/api/admin/nodes`, { headers: { host: frontHost, cookie: adminCookie } })
    expect(res.status).toBe(200)
    const body = await res.json() as {
      totals: { nodesTotal: number; nodesUp: number; nodesDown: number; hostsTotal: number; mediaTotal: number }
      hosts: { role: string; local: boolean; up: boolean; cpuCores: number; ramTotalMb: number; rssMb: number; lagMs: number; uptimeSec: number; history: unknown[] }[]
      media: unknown[]
    }
    expect(body.totals.hostsTotal).toBe(1)
    expect(body.totals.nodesUp).toBe(1)
    expect(body.totals.nodesDown).toBe(0)
    expect(body.totals.mediaTotal).toBe(0)
    expect(body.hosts.length).toBe(1)
    const h = body.hosts[0]!
    expect(h.role).toBe('primary')
    expect(h.local).toBe(true)
    expect(h.up).toBe(true)
    expect(h.cpuCores).toBeGreaterThanOrEqual(1)
    expect(h.ramTotalMb).toBeGreaterThan(0)
    expect(h.rssMb).toBeGreaterThan(0)
    expect(h.lagMs).toBeGreaterThanOrEqual(0)
    expect(h.uptimeSec).toBeGreaterThanOrEqual(0)
    expect(h.history.length).toBeGreaterThanOrEqual(1)
    const rawJson = JSON.stringify(body)
    expect(rawJson).not.toContain('secret')
    expect(rawJson).not.toContain('ROOFTOP_')
  } finally {
    await srv.stop()
  }
})

test('multi-region /api/admin/nodes aggregates remote place host + LiveKit Prometheus metrics and degrades cleanly on outage', async () => {
  const SECRET = 'nodes-shared-secret-2026'
  let promTicks = 0
  const fakeLk = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === '/twirp/livekit.RoomService/ListRooms') {
        return Response.json({
          rooms: [
            { name: 'hub-lobby', num_participants: 4, num_publishers: 3 },
            { name: 'clan-raid', num_participants: 2, num_publishers: 2 },
          ],
        })
      }
      if (url.pathname === '/metrics') {
        promTicks += 1
        const rx = promTicks * 1_250_000
        const tx = promTicks * 2_500_000
        return new Response([
          'livekit_node_cpu_load 0.18',
          'livekit_node_num_cpus 2',
          'livekit_node_memory_used 419430400',
          'livekit_node_memory_total 2147483648',
          `livekit_bytes_total{direction="in"} ${rx}`,
          `livekit_bytes_total{direction="out"} ${tx}`,
        ].join('\n'))
      }
      return new Response('ok', { status: 200 })
    },
  })

  const prevUrl = process.env.ROOFTOP_MEDIA_URL
  const prevKey = process.env.ROOFTOP_MEDIA_KEY
  const prevSecret = process.env.ROOFTOP_MEDIA_SECRET
  process.env.ROOFTOP_MEDIA_URL = `http://127.0.0.1:${fakeLk.port}`
  process.env.ROOFTOP_MEDIA_KEY = 'lk-test-key'
  process.env.ROOFTOP_MEDIA_SECRET = 'lk-test-secret'

  const tokyo = start({
    port: 0,
    data: folder(),
    quiet: true,
    media: false,
    places: 'ap.nodes.test',
    placePrimaryRegion: { id: 'ap-tokyo', label: 'Tokyo' },
    placeHostSecret: SECRET,
  })
  let primary: ReturnType<typeof start> | null = null
  try {
    // Direct /api/internal/node-stats refuses missing or wrong secret (404)
    expect((await fetch(`http://127.0.0.1:${tokyo.port}/api/internal/node-stats`, { headers: { host: 'new.ap.nodes.test' } })).status).toBe(404)
    expect((await fetch(`http://127.0.0.1:${tokyo.port}/api/internal/node-stats`, { headers: { host: 'new.ap.nodes.test', authorization: 'Bearer wrong' } })).status).toBe(404)

    const euMedia = startMedia({
      data: folder(),
      store: tokyo.store,
      quiet: true,
      probeEveryMs: 0,
      primaryRegion: { id: 'eu-west', label: 'Europe' },
      regions: [{
        id: 'ap-tokyo',
        label: 'Tokyo',
        url: `http://127.0.0.1:${fakeLk.port}`,
        metricsUrl: `http://127.0.0.1:${fakeLk.port}/metrics`,
        maxMbps: 200,
        monthlyTb: 2,
        key: 'lk-test-key',
        secret: 'lk-test-secret',
      }],
    })
    const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const pubJwk = await crypto.subtle.exportKey('jwk', keys.publicKey) as { kty: 'EC'; crv: 'P-256'; x: string; y: string }
    const enc = (obj: object) => Buffer.from(JSON.stringify(obj)).toString('base64url')
    const signPass = async (sub: string, name: string, aud: string): Promise<string> => {
      const body = `${enc({ alg: 'ES256' })}.${enc({ sub, name, aud, exp: Math.floor(Date.now() / 1000) + 300 })}`
      const sig = Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body))).toString('base64url')
      return `${body}.${sig}`
    }
    primary = start({
      port: 0,
      data: folder(),
      quiet: true,
      media: euMedia,
      accountKey: pubJwk,
      accountService: false,
      places: 'nodes.test',
      placePrimaryRegion: { id: 'eu-west', label: 'Europe' },
      placeHosts: [{
        id: 'ap-tokyo',
        label: 'Tokyo',
        domain: 'ap.nodes.test',
        apiUrl: `http://127.0.0.1:${tokyo.port}`,
        secret: SECRET,
      }],
    })
    const base = `http://127.0.0.1:${primary.port}`
    const frontHeaders = { host: 'new.nodes.test', origin: 'http://new.nodes.test', 'content-type': 'application/json' }
    primary.admin.setRole('system', 'acc-ops-1', 'owner')
    const ownerPass = await signPass('acc-ops-1', 'OpsAdmin', 'new.nodes.test')
    const sess = await fetch(`${base}/api/admin/session`, {
      method: 'POST',
      headers: frontHeaders,
      body: JSON.stringify({ pass: ownerPass }),
    })
    expect(sess.status).toBe(200)
    const adminCookie = (/rt_admin=([^;]+)/.exec(sess.headers.get('set-cookie') ?? '') ?? [])[0] ?? ''

    const res1 = await fetch(`${base}/api/admin/nodes?force=1`, { headers: { host: 'new.nodes.test', cookie: adminCookie } })
    expect(res1.status).toBe(200)
    const snap1 = await res1.json() as {
      totals: { hostsTotal: number; hostsUp: number; mediaTotal: number; mediaUp: number; rooms: number; participants: number; publishers: number; totalTxMbps: number; totalRxMbps: number }
      hosts: { id: string; label: string; role: string; up: boolean }[]
      media: { id: string; rooms: number; participants: number; publishers: number; cpuPct: number | null; ramUsedMb: number | null; ramTotalMb: number | null; maxMbps?: number; monthlyTb?: number; bytesOutGb?: number | null; history: unknown[] }[]
    }
    expect(snap1.totals.hostsTotal).toBe(2)
    expect(snap1.totals.hostsUp).toBe(2)
    expect(snap1.totals.mediaTotal).toBe(2)
    expect(snap1.totals.mediaUp).toBe(2)
    expect(snap1.totals.rooms).toBe(4)
    expect(snap1.totals.participants).toBe(12)
    expect(snap1.totals.publishers).toBe(10)
    expect(snap1.totals.totalTxMbps).toBeGreaterThanOrEqual(0)
    expect(snap1.hosts.map((h) => [h.id, h.role, h.up])).toEqual([['eu-west', 'primary', true], ['ap-tokyo', 'regional', true]])
    const tokyoMedia = snap1.media.find((m) => m.id === 'ap-tokyo')!
    expect(tokyoMedia.cpuPct).toBe(18)
    expect(tokyoMedia.ramUsedMb).toBe(400)
    expect(tokyoMedia.ramTotalMb).toBe(2048)
    expect(tokyoMedia.publishers).toBe(5)
    expect(tokyoMedia.maxMbps).toBe(200)
    expect(tokyoMedia.monthlyTb).toBe(2)
    expect(tokyoMedia.bytesOutGb).toBeGreaterThanOrEqual(0)
    expect(tokyoMedia.history.length).toBeGreaterThanOrEqual(1)
    expect(JSON.stringify(snap1)).not.toContain(SECRET)

    // Take Tokyo regional host offline -> primary still answers 200 and flags Tokyo host as DOWN cleanly
    await tokyo.stop()
    const res2 = await fetch(`${base}/api/admin/nodes?force=1`, { headers: { host: 'new.nodes.test', cookie: adminCookie } })
    expect(res2.status).toBe(200)
    const snap2 = await res2.json() as {
      totals: { hostsTotal: number; hostsUp: number; nodesDown: number }
      hosts: { id: string; up: boolean }[]
    }
    expect(snap2.totals.hostsTotal).toBe(2)
    expect(snap2.totals.hostsUp).toBe(1)
    expect(snap2.totals.nodesDown).toBe(1)
    expect(snap2.hosts.find((h) => h.id === 'ap-tokyo')?.up).toBe(false)
    expect(snap2.hosts.find((h) => h.id === 'eu-west')?.up).toBe(true)
  } finally {
    if (primary) await primary.stop()
    await tokyo.stop().catch(() => {})
    fakeLk.stop(true)
    if (prevUrl === undefined) delete process.env.ROOFTOP_MEDIA_URL; else process.env.ROOFTOP_MEDIA_URL = prevUrl
    if (prevKey === undefined) delete process.env.ROOFTOP_MEDIA_KEY; else process.env.ROOFTOP_MEDIA_KEY = prevKey
    if (prevSecret === undefined) delete process.env.ROOFTOP_MEDIA_SECRET; else process.env.ROOFTOP_MEDIA_SECRET = prevSecret
  }
})
