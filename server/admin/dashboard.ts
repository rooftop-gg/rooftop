import type { Office } from './types'

const DAY = 86_400_000

/** The first page: accounts, live server health, voice nodes, and optional extension data. */
export const openDashboard = (office: Office) => {
  const { db, hooks } = office

  function accounts(now: number) {
    const active = hooks.activeAccounts?.(now)
    if (!active) return null
    const all = hooks.listAccounts()
    const here = new Set(all.map((a) => a.account))
    const since = (days: number): number =>
      (db.query('SELECT account FROM account_profiles WHERE created_at >= ?').all(now - days * DAY) as { account: string }[])
        .filter((a) => here.has(a.account)).length
    return { total: all.length, named: all.filter((a) => a.name.trim() && a.name !== a.account).length, new7d: since(7), new30d: since(30), ...active }
  }

  return async (actor = '', includeExtension = true) => {
    const now = Date.now()
    const here = hooks.live?.()?.totals
    const [voiceNodes, rawExt] = await Promise.all([
      hooks.voiceNodes?.().catch(() => []) ?? Promise.resolve([]),
      includeExtension && office.extension?.dashboardExtra ? Promise.resolve(office.extension.dashboardExtra(actor)) : Promise.resolve({}),
    ])
    const ext = rawExt as Record<string, unknown>
    const latency = typeof ext.serverLatencyMs === 'number' ? ext.serverLatencyMs : null
    const { serverLatencyMs: _ignored, ...restExt } = ext
    return {
      at: now,
      accounts: accounts(now),
      server: { online: true, latencyMs: latency, usersNow: here?.users ?? 0, voiceNow: here?.voice ?? 0, placesOpen: here?.placesOpen ?? 0, version: hooks.version || '' },
      voiceNodes,
      releases: [],
      adoption: hooks.adoption?.(now) ?? { versions: [], os: [] },
      configured: false,
      traffic: null,
      monitors: [],
      alerts: [],
      ...restExt,
    }
  }
}
