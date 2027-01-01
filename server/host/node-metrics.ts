/**
 * Cross-platform host & multi-node telemetry collector for `/admin#nodes` (`GET /api/admin/nodes`).
 * Collects real CPU %, load average, MemAvailable RAM, disk usage, event-loop lag, open FDs,
 * live user/voice/stream counts, remote regional place hosts, and LiveKit SFU voice/video relays
 * with bounded 60-minute rolling history ring buffers (zero DB writes, zero external dependencies).
 */
import { readFileSync, statfsSync } from 'node:fs'
import { arch, cpus, hostname, loadavg, platform, totalmem, freemem } from 'node:os'
import type { VoiceNodeStatus } from '../calls/media'
import { createInfraAlertWatcher } from '../services/zenhook'
import type { Host } from './types'

export interface HostLoadPoint {
  at: number
  cpuPct: number | null
  ramPct: number | null
  lagMs: number
  users: number
  voice: number
  streaming: number
}

export interface MediaLoadPoint {
  at: number
  up: boolean
  latencyMs: number | null
  rooms: number
  participants: number
  publishers: number
  cpuPct: number | null
  ramPct: number | null
  rxMbps: number | null
  txMbps: number | null
  bwPct: number | null
}

export interface HostNodeStatus {
  id: string
  label: string
  domain: string
  role: 'primary' | 'regional' | 'standalone'
  local: boolean
  up: boolean
  latencyMs: number | null
  cpuPct: number | null
  cpuCores: number
  loadAvg: [number, number, number] | null
  ramUsedMb: number | null
  ramTotalMb: number | null
  ramPct: number | null
  diskUsedGb: number | null
  diskTotalGb: number | null
  diskPct: number | null
  rssMb: number | null
  heapMb: number | null
  lagMs: number | null
  files: number | null
  uptimeSec: number | null
  platform: string
  arch: string
  users: number
  voice: number
  streaming: number
  placesOpen: number
  placesTotal: number
  checkedAt: number
  history: HostLoadPoint[]
}

export interface MediaNodeSnapshot extends VoiceNodeStatus {
  history: MediaLoadPoint[]
}

export interface NodesSnapshot {
  at: number
  totals: {
    nodesTotal: number
    nodesUp: number
    nodesDown: number
    hostsTotal: number
    hostsUp: number
    mediaTotal: number
    mediaUp: number
    users: number
    voice: number
    streaming: number
    rooms: number
    participants: number
    publishers: number
    totalRxMbps: number
    totalTxMbps: number
  }
  hosts: HostNodeStatus[]
  media: MediaNodeSnapshot[]
}

/** Parse Linux `/proc/meminfo` using `MemAvailable` so kernel page cache is never miscounted as used RAM. */
export function parseLinuxMemInfo(raw: string): { totalMb: number; usedMb: number; pct: number } | null {
  const totalMatch = /^MemTotal:\s+(\d+)\s+kB/m.exec(raw)
  const availMatch = /^MemAvailable:\s+(\d+)\s+kB/m.exec(raw)
  if (!totalMatch || !availMatch) return null
  const totalKb = Number(totalMatch[1])
  const availKb = Number(availMatch[1])
  if (!Number.isFinite(totalKb) || totalKb <= 0 || !Number.isFinite(availKb)) return null
  const usedKb = Math.max(0, totalKb - Math.min(totalKb, Math.max(0, availKb)))
  const totalMb = Math.round(totalKb / 1024)
  const usedMb = Math.round(usedKb / 1024)
  const pct = Math.round((usedKb / totalKb) * 1000) / 10
  return { totalMb, usedMb, pct }
}

function readSystemMemory(): { totalMb: number; usedMb: number; pct: number } {
  if (platform() === 'linux') {
    try {
      const parsed = parseLinuxMemInfo(readFileSync('/proc/meminfo', 'utf8'))
      if (parsed) return parsed
    } catch { /* fallback to os.totalmem/freemem */ }
  }
  const totalBytes = totalmem()
  const freeBytes = freemem()
  const usedBytes = Math.max(0, totalBytes - freeBytes)
  const totalMb = Math.round(totalBytes / 1048576)
  const usedMb = Math.round(usedBytes / 1048576)
  const pct = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0
  return { totalMb, usedMb, pct }
}

function readDiskUsage(dir: string): { usedGb: number; totalGb: number; pct: number } | null {
  try {
    const st = statfsSync(dir)
    const bsize = Number(st.bsize) || 0
    const blocks = Number(st.blocks) || 0
    const bavail = Number(st.bavail) || 0
    const totalBytes = bsize * blocks
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null
    const availBytes = Math.min(totalBytes, Math.max(0, bsize * bavail))
    const usedBytes = Math.max(0, totalBytes - availBytes)
    const gb = 1024 * 1024 * 1024
    return {
      totalGb: Math.round((totalBytes / gb) * 10) / 10,
      usedGb: Math.round((usedBytes / gb) * 10) / 10,
      pct: Math.round((usedBytes / totalBytes) * 1000) / 10,
    }
  } catch {
    return null
  }
}

interface CpuTotals { idle: number; total: number }

function cpuTotalsNow(): CpuTotals {
  let idle = 0
  let total = 0
  for (const core of cpus()) {
    const t = core.times
    idle += t.idle
    total += t.user + t.nice + t.sys + t.idle + t.irq
  }
  return { idle, total }
}

const HISTORY_MAX = 60
const SAMPLE_EVERY_MS = 60_000
const MEDIA_MIN_GAP_MS = 30_000

const clampPct = (v: number): number => Math.max(0, Math.min(100, Math.round(v * 10) / 10))

export const openNodeMetrics = (host: Host) => {
  const hostHistory: HostLoadPoint[] = []
  const mediaHistory = new Map<string, MediaLoadPoint[]>()
  const infraAlerts = createInfraAlertWatcher()
  let prevCpu = cpuTotalsNow()
  let lastCpuPct: number | null = null
  let lastSampleAt = 0

  const sampleCpuPct = (): number | null => {
    const next = cpuTotalsNow()
    const totalDiff = next.total - prevCpu.total
    const idleDiff = next.idle - prevCpu.idle
    if (totalDiff > 0) {
      prevCpu = next
      lastCpuPct = clampPct(((totalDiff - idleDiff) / totalDiff) * 100)
    }
    return lastCpuPct
  }

  const pushHistory = <T>(arr: T[], point: T): void => {
    arr.push(point)
    if (arr.length > HISTORY_MAX) arr.splice(0, arr.length - HISTORY_MAX)
  }

  const recordMediaPoints = (nodes: VoiceNodeStatus[], now: number): void => {
    for (const n of nodes) {
      let arr = mediaHistory.get(n.id)
      if (!arr) {
        arr = []
        mediaHistory.set(n.id, arr)
      }
      const prev = arr.at(-1)
      if (prev && now - prev.at < MEDIA_MIN_GAP_MS) continue
      pushHistory(arr, {
        at: now,
        up: n.up,
        latencyMs: n.latencyMs,
        rooms: n.rooms,
        participants: n.participants,
        publishers: n.publishers ?? 0,
        cpuPct: n.cpuPct ?? null,
        ramPct: n.ramPct ?? null,
        rxMbps: n.rxMbps ?? null,
        txMbps: n.txMbps ?? null,
        bwPct: n.bwPct ?? null,
      })
    }
    if (mediaHistory.size > 64) {
      const active = new Set(nodes.map((n) => n.id))
      for (const k of mediaHistory.keys()) if (!active.has(k)) mediaHistory.delete(k)
    }
  }

  const localNode = (recordPoint = false): HostNodeStatus => {
    const now = Date.now()
    const cpuPct = sampleCpuPct()
    const mem = readSystemMemory()
    const disk = readDiskUsage(host.dataDir)
    const nums = host.numbers.liveNumbers()
    const live = host.numbers.liveSnapshot()
    const coreCount = Math.max(1, cpus().length)
    const rawLoad = platform() === 'win32' ? null : loadavg()
    const loadAvg: [number, number, number] | null = rawLoad
      ? [
          Math.round(rawLoad[0]! * 100) / 100,
          Math.round(rawLoad[1]! * 100) / 100,
          Math.round(rawLoad[2]! * 100) / 100,
        ]
      : null
    const role: HostNodeStatus['role'] = !host.hosted
      ? 'standalone'
      : host.placeHosts && host.placeHosts.remotes.length > 0
        ? 'primary'
        : host.placeHostSecret
          ? 'regional'
          : 'primary'
    const primaryMeta = host.placeHosts?.primary
    const id = primaryMeta?.id || (process.env.ROOFTOP_PLACE_REGION ?? process.env.ROOFTOP_MEDIA_REGION ?? '').trim() || 'local'
    const label = primaryMeta?.label && primaryMeta.label !== 'Default'
      ? primaryMeta.label
      : (process.env.ROOFTOP_PLACE_REGION_LABEL ?? process.env.ROOFTOP_MEDIA_REGION_LABEL ?? '').trim() || host.root.info().name || hostname()
    const domain = primaryMeta?.domain || host.domain || (() => {
      if (!host.rootAddress) return hostname()
      try { return new URL(host.rootAddress.includes('://') ? host.rootAddress : `https://${host.rootAddress}`).hostname } catch { return hostname() }
    })()

    if (recordPoint || hostHistory.length === 0 || now - lastSampleAt >= SAMPLE_EVERY_MS) {
      lastSampleAt = now
      pushHistory(hostHistory, {
        at: now,
        cpuPct,
        ramPct: mem.pct,
        lagMs: nums.lagMs,
        users: live.totals.users,
        voice: live.totals.voice,
        streaming: live.totals.streaming,
      })
    }

    return {
      id,
      label,
      domain,
      role,
      local: true,
      up: true,
      latencyMs: 0,
      cpuPct,
      cpuCores: coreCount,
      loadAvg,
      ramUsedMb: mem.usedMb,
      ramTotalMb: mem.totalMb,
      ramPct: mem.pct,
      diskUsedGb: disk?.usedGb ?? null,
      diskTotalGb: disk?.totalGb ?? null,
      diskPct: disk?.pct ?? null,
      rssMb: nums.rssMb,
      heapMb: nums.heapMb,
      lagMs: nums.lagMs,
      files: nums.files,
      uptimeSec: Math.floor(process.uptime()),
      platform: platform(),
      arch: arch(),
      users: live.totals.users,
      voice: live.totals.voice,
      streaming: live.totals.streaming,
      placesOpen: host.hosted ? nums.spacesOpen : 1,
      placesTotal: host.hosted ? nums.spacesKept : 1,
      checkedAt: now,
      history: [...hostHistory],
    }
  }

  const tick = setInterval(() => {
    let local: HostNodeStatus | null = null
    try {
      local = localNode(true)
    } catch { /* best effort */ }
    void host.media.nodes?.(true).then((nodes) => {
      const now = Date.now()
      if (nodes.length) recordMediaPoints(nodes, now)
      infraAlerts.evaluate({ media: nodes, hosts: local ? [local] : [], now })
    }).catch(() => {
      if (local) infraAlerts.evaluate({ hosts: [local], now: Date.now() })
    })
  }, SAMPLE_EVERY_MS)
  tick.unref?.()

  const snapshot = async (force = false): Promise<NodesSnapshot> => {
    const now = Date.now()
    const local = localNode(false)
    const [rawMedia, remoteHosts] = await Promise.all([
      host.media.nodes?.(force).catch(() => [] as VoiceNodeStatus[]) ?? Promise.resolve([] as VoiceNodeStatus[]),
      host.placeHosts?.remoteNodeStats(force).catch(() => [] as HostNodeStatus[]) ?? Promise.resolve([] as HostNodeStatus[]),
    ])
    recordMediaPoints(rawMedia, now)
    const media: MediaNodeSnapshot[] = rawMedia.map((m) => ({
      ...m,
      publishers: m.publishers ?? 0,
      history: [...(mediaHistory.get(m.id) ?? [])],
    }))
    const hosts: HostNodeStatus[] = [local, ...remoteHosts]
    const hostsUp = hosts.filter((h) => h.up).length
    const mediaUp = media.filter((m) => m.up).length
    const nodesTotal = hosts.length + media.length
    const nodesUp = hostsUp + mediaUp
    return {
      at: now,
      totals: {
        nodesTotal,
        nodesUp,
        nodesDown: nodesTotal - nodesUp,
        hostsTotal: hosts.length,
        hostsUp,
        mediaTotal: media.length,
        mediaUp,
        users: hosts.reduce((acc, h) => acc + (h.up ? h.users : 0), 0),
        voice: hosts.reduce((acc, h) => acc + (h.up ? h.voice : 0), 0),
        streaming: hosts.reduce((acc, h) => acc + (h.up ? h.streaming : 0), 0),
        rooms: media.reduce((acc, m) => acc + (m.up ? m.rooms : 0), 0),
        participants: media.reduce((acc, m) => acc + (m.up ? m.participants : 0), 0),
        publishers: media.reduce((acc, m) => acc + (m.up ? (m.publishers ?? 0) : 0), 0),
        totalRxMbps: Math.round(media.reduce((acc, m) => acc + (m.up && m.rxMbps ? m.rxMbps : 0), 0) * 10) / 10,
        totalTxMbps: Math.round(media.reduce((acc, m) => acc + (m.up && m.txMbps ? m.txMbps : 0), 0) * 10) / 10,
      },
      hosts,
      media,
    }
  }

  const stop = (): void => {
    clearInterval(tick)
  }

  return { localNode, snapshot, stop }
}

export type NodeMetrics = ReturnType<typeof openNodeMetrics>
