import type { ServerWebSocket } from 'bun'
import type { DesktopEngine, DeviceHint, DeviceKind, LiveDevice } from '../../shared/home'
import type { DesktopClientAlert } from '../services/zenhook'
import type { Home, HomeSession } from './types'

/** The devices of an account: what they are, and the phones that can be reached. */
export const openDevices = (home: Home) => {
  const { db, sockets, tell, tellAll } = home
  const { places, onDesktopClient } = home.given

  const normalizeOs = (raw: string): string => {
    const low = raw.trim().toLowerCase()
    if (low === 'windows' || low === 'win32' || low === 'win') return 'Windows'
    if (low === 'macos' || low === 'darwin' || low === 'osx') return 'macOS'
    if (low === 'linux') return 'Linux'
    return raw.trim().slice(0, 20)
  }
  const detectDesktopEngine = (raw: DeviceHint | undefined, ua: string | undefined): DesktopEngine | undefined => {
    if (!raw || raw.kind !== 'desktop') return undefined
    if (raw.engine === 'rust' || raw.engine === 'electron') return raw.engine
    if (ua && /Electron\//i.test(ua)) return 'electron'
    const verRaw = typeof raw.version === 'string' ? raw.version.trim().replace(/^v/i, '') : ''
    const major = /^\d+/.test(verRaw) ? Number.parseInt(verRaw, 10) : 0
    if (major >= 480) return 'rust'
    if (major > 0) return 'electron'
    if (!ua || !/Mozilla\//i.test(ua)) return 'rust'
    return 'electron'
  }
  const cleanDeviceHint = (raw: DeviceHint | undefined, connectedAt: number, ua?: string): NonNullable<HomeSession['device']> => {
    const kind: DeviceKind = raw?.kind === 'desktop' || raw?.kind === 'web' || raw?.kind === 'ios' || raw?.kind === 'android' ? raw.kind : 'desktop'
    const os = typeof raw?.os === 'string' ? raw.os.trim().slice(0, 20) : ''
    const browser = typeof raw?.browser === 'string' ? raw.browser.trim().slice(0, 20) : ''
    const version = typeof raw?.version === 'string' ? raw.version.trim().replace(/^v/i, '').slice(0, 16) : ''
    const engine = detectDesktopEngine(raw, ua)
    return { kind, os, ...(browser ? { browser } : {}), ...(version ? { version } : {}), ...(engine ? { engine } : {}), connectedAt }
  }
  interface DesktopClientRow { account: string; name: string; engine: DesktopEngine; os: string; version: string; prev_engine: string | null; first_rust_at: number | null; notified_key: string | null; seen_at: number }
  const desktopFleetCounts = () => {
    const rows = db.query('SELECT engine, os, COUNT(*) AS n FROM desktop_clients GROUP BY engine, os').all() as { engine: DesktopEngine; os: string; n: number }[]
    let rust = 0
    let electron = 0
    const byOs: Record<string, { rust: number; electron: number }> = {}
    for (const r of rows) {
      if (r.engine === 'rust') rust += r.n
      else if (r.engine === 'electron') electron += r.n
      const keyOs = r.os || 'Other'
      const bucket = byOs[keyOs] ?? (byOs[keyOs] = { rust: 0, electron: 0 })
      if (r.engine === 'rust') bucket.rust += r.n
      else if (r.engine === 'electron') bucket.electron += r.n
    }
    const total = rust + electron
    return { rust, electron, total, pct: total > 0 ? Math.round((100 * rust) / total) : 0, byOs }
  }
  const recordDesktopClient = (account: string, name: string, hint: DeviceHint | undefined, ua: string | undefined, now: number): void => {
    const engine = detectDesktopEngine(hint, ua)
    if (!engine) return
    const os = typeof hint?.os === 'string' ? normalizeOs(hint.os) : ''
    const rawVer = typeof hint?.version === 'string' ? hint.version.trim().replace(/^v/i, '').slice(0, 16) : ''
    const version = rawVer || (engine === 'rust' ? '490+' : 'unknown')
    const prev = db.query('SELECT account, name, engine, os, version, prev_engine, first_rust_at, notified_key, seen_at FROM desktop_clients WHERE account = ?').get(account) as DesktopClientRow | null
    const firstRustAt = engine === 'rust' ? (prev?.first_rust_at ?? now) : (prev?.first_rust_at ?? null)
    const prevEngine = prev && prev.engine !== engine ? prev.engine : (prev?.prev_engine ?? null)
    // Monotonic per-account notification state (null -> 'electron' -> 'rust' -> 'back_electron'):
    // mathematically bounded to at most 1 alert per transition, even with multiple machines/versions.
    let alertKind: DesktopClientAlert['kind'] | null = null
    let nextNotified = prev?.notified_key ?? null
    if (engine === 'rust') {
      if (!prev?.first_rust_at) {
        alertKind = prev?.engine === 'electron' ? 'migrated_to_rust' : 'first_rust'
        nextNotified = 'rust'
      }
    } else if (prev?.first_rust_at) {
      if (prev.notified_key !== 'back_electron') {
        alertKind = 'back_to_electron'
        nextNotified = 'back_electron'
      }
    } else if (prev?.notified_key !== 'electron') {
      alertKind = 'still_electron'
      nextNotified = 'electron'
    }
    // Once an account has adopted Rust, keep its fleet engine as 'rust' unless explicitly rolled back,
    // while still tracking the latest connection metadata.
    const storedEngine: DesktopEngine = engine
    db.query(
      'INSERT INTO desktop_clients (account, name, engine, os, version, prev_engine, first_rust_at, notified_key, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (account) DO UPDATE SET name = excluded.name, engine = excluded.engine, os = excluded.os, version = excluded.version, prev_engine = excluded.prev_engine, first_rust_at = excluded.first_rust_at, notified_key = excluded.notified_key, seen_at = excluded.seen_at',
    ).run(account, name, storedEngine, os, version, prevEngine, firstRustAt, nextNotified, now)
    if (alertKind && onDesktopClient) {
      const fleet = desktopFleetCounts()
      const remainingNames = (db.query("SELECT name FROM desktop_clients WHERE engine = 'electron' ORDER BY seen_at DESC LIMIT 13").all() as { name: string }[]).map((r) => r.name)
      onDesktopClient({
        kind: alertKind,
        name,
        engine,
        os,
        version,
        ...(prev ? { prevEngine: prev.engine, prevVersion: prev.version } : {}),
        rust: fleet.rust,
        electron: fleet.electron,
        total: fleet.total,
        pct: fleet.pct,
        remainingElectron: remainingNames,
      })
    }
  }
  const DEVICE_KIND_RANK: Record<DeviceKind, number> = { desktop: 4, ios: 3, android: 3, web: 2, agent: 1 }
  const formatClientLabel = (kind: DeviceKind, os: string, version?: string): string | null => {
    const rawVer = (version ?? '').trim().replace(/^v/i, '').replace(/\.0\.0$/, '').slice(0, 16)
    const ver = rawVer.toLowerCase() === 'unknown' ? '' : rawVer
    const cleanOs = os ? normalizeOs(os) : ''
    const shownOs = cleanOs && cleanOs !== 'Other' ? cleanOs : ''
    if (kind === 'desktop') return [ver ? `v${ver}` : 'Desktop', shownOs].filter(Boolean).join(' · ')
    if (kind === 'ios') return ver ? `iOS v${ver}` : 'iOS'
    if (kind === 'android') return ver ? `Android v${ver}` : 'Android'
    if (kind === 'web') return [ver ? `Web v${ver}` : 'Web', shownOs].filter(Boolean).join(' · ')
    return ver ? `v${ver}` : null
  }
  const clientOf = (account: string): string | null => {
    let best: NonNullable<HomeSession['device']> | null = null
    for (const s of sockets.get(account) ?? []) {
      const d = s.data.device
      if (!d) continue
      if (!best || DEVICE_KIND_RANK[d.kind] > DEVICE_KIND_RANK[best.kind] || (DEVICE_KIND_RANK[d.kind] === DEVICE_KIND_RANK[best.kind] && d.connectedAt > best.connectedAt)) {
        best = d
      }
    }
    if (best) return formatClientLabel(best.kind, best.os, best.version)
    const saved = db.query('SELECT os, version FROM desktop_clients WHERE account = ?').get(account) as { os: string; version: string } | null
    if (!saved) return null
    return formatClientLabel('desktop', saved.os, saved.version)
  }
  const liveDevicesOf = (account: string, viewer: ServerWebSocket<HomeSession>): LiveDevice[] => {
    const byId = new Map<string, LiveDevice>()
    for (const s of sockets.get(account) ?? []) {
      const sid = s.data.sid
      if (!sid) continue
      const meta = s.data.device ?? { kind: 'desktop' as const, os: '', connectedAt: Date.now() }
      const st = s.data.where
      const said = st?.base && places.belongs(st.base, account) ? places.describe(st.base, st.room, account) : null
      const where = said && st?.base ? { base: st.base, ...said } : undefined
      const current = sid === viewer.data.sid ? (true as const) : undefined
      const prev = byId.get(sid)
      if (!prev) {
        byId.set(sid, {
          id: sid,
          kind: meta.kind,
          os: meta.os,
          ...(meta.browser ? { browser: meta.browser } : {}),
          ...(meta.version ? { version: meta.version } : {}),
          ...(meta.engine ? { engine: meta.engine } : {}),
          connectedAt: meta.connectedAt,
          ...(where ? { where } : {}),
          ...(current ? { current } : {}),
        })
      } else {
        if (meta.connectedAt < prev.connectedAt) prev.connectedAt = meta.connectedAt
        if (!prev.where && where) prev.where = where
        if (current) prev.current = true
      }
    }
    return [...byId.values()].sort((a, b) => Number(!!b.current) - Number(!!a.current) || a.connectedAt - b.connectedAt)
  }
  const tellDevices = (account: string): void => {
    for (const s of sockets.get(account) ?? []) {
      tell(s, { t: 'devices', devices: liveDevicesOf(account, s) })
    }
  }
  const pushPhonesOf = (account: string): { ios: number; android: number } => {
    const rows = db.query('SELECT platform, COUNT(*) AS n FROM devices WHERE account = ? GROUP BY platform').all(account) as { platform: string; n: number }[]
    let ios = 0, android = 0
    for (const r of rows) {
      if (r.platform === 'ios') ios = r.n
      else if (r.platform === 'android') android = r.n
    }
    return { ios, android }
  }
  const tellPushPhones = (account: string): void => {
    const counts = pushPhonesOf(account)
    tellAll(account, { t: 'push_phones', ...counts })
  }

  return { normalizeOs, cleanDeviceHint, desktopFleetCounts, recordDesktopClient, clientOf, liveDevicesOf, tellDevices, pushPhonesOf, tellPushPhones }
}
