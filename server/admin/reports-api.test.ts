import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { start } from '../host/start'
import { folder, folders, pass, passKey } from '../tests/e2e/kit'

setDefaultTimeout(30_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('/api/admin/reports enforces RBAC, state guards (409/400), executes decisions immediately, and records audit entries', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey, places: 'places.test', reportCooldownMs: 0 })
  server.admin.setRole('system', 'acc-owner', 'owner')
  server.admin.setRole('system', 'acc-mod', 'team')
  const ownerPass = await pass('acc-owner', 'Owner', { aud: 'new.places.test' })
  const modPass = await pass('acc-mod', 'Mod', { aud: 'new.places.test' })
  const userPass = await pass('acc-user', 'User', { aud: 'new.places.test' })

  const r1 = server.reports.add({
    why: 'child', by: 'acc-troll', byName: 'Troll', place: 'hub', about: 'acc-victim', aboutMember: null, aboutName: 'Victim',
    message: null, note: null, text: 'bogus report', files: [],
  })!
  const r2 = server.reports.add({
    why: 'hate', by: 'acc-user', byName: 'User', place: 'hub', about: 'acc-victim', aboutMember: null, aboutName: 'Victim',
    message: null, note: null, text: 'another report', files: [],
  })!

  const base = `http://localhost:${server.port}`
  const api = (path: string, token: string | null, init: RequestInit = {}) =>
    fetch(`${base}${path}`, {
      ...init,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        origin: base,
      },
    })

  // Unauthenticated and non-staff are rejected.
  expect((await api('/api/admin/reports', null)).status).toBe(401)
  expect((await api('/api/admin/reports', userPass)).status).toBe(403)

  // Staff moderator can read queue and close a report, but cannot trigger abuse/bar (requires users.ban).
  const modList = await (await api('/api/admin/reports?all=1', modPass)).json() as { reports: { id: number }[]; openCount: number }
  expect(modList.openCount).toBe(2)
  expect(modList.reports).toHaveLength(2)
  expect((await api(`/api/admin/reports/${r1.id}/decide`, modPass, { method: 'POST', body: JSON.stringify({ decision: 'abuse' }) })).status).toBe(403)
  const modClose = await api(`/api/admin/reports/${r2.id}/decide`, modPass, { method: 'POST', body: JSON.stringify({ decision: 'close' }) })
  expect(modClose.status).toBe(200)
  expect(server.reports.get(r2.id)?.state).toBe('closed')

  // Owner executes abuse decision immediately (0ms delay), mutes reporter, and logs audit entry.
  const ownerAbuse = await api(`/api/admin/reports/${r1.id}/decide`, ownerPass, { method: 'POST', body: JSON.stringify({ decision: 'abuse' }) })
  expect(ownerAbuse.status).toBe(200)
  expect(await ownerAbuse.json()).toMatchObject({ ok: true, id: r1.id, decision: 'abuse', state: 'abusive' })
  expect(server.reports.get(r1.id)?.state).toBe('abusive')
  expect(server.reports.isMutedReporter('acc-troll')).toBe(true)

  // Stale / invalid state transitions return 409 Conflict (while `closed -> abuse` is allowed in parity with CLI).
  expect((await api(`/api/admin/reports/${r2.id}/decide`, ownerPass, { method: 'POST', body: JSON.stringify({ decision: 'close' }) })).status).toBe(409)
  expect((await api(`/api/admin/reports/${r1.id}/decide`, ownerPass, { method: 'POST', body: JSON.stringify({ decision: 'bar' }) })).status).toBe(409)
  expect((await api(`/api/admin/reports/${r2.id}/decide`, ownerPass, { method: 'POST', body: JSON.stringify({ decision: 'lift' }) })).status).toBe(409)
  // Retroactively marking a previously closed report as abusive succeeds cleanly, and lifting an abusive report unmutes the reporter.
  expect((await api(`/api/admin/reports/${r2.id}/decide`, ownerPass, { method: 'POST', body: JSON.stringify({ decision: 'abuse' }) })).status).toBe(200)
  expect((await api(`/api/admin/reports/${r2.id}/decide`, ownerPass, { method: 'POST', body: JSON.stringify({ decision: 'abuse' }) })).status).toBe(409)
  const liftAbuse = await api(`/api/admin/reports/${r1.id}/decide`, ownerPass, { method: 'POST', body: JSON.stringify({ decision: 'lift' }) })
  expect(liftAbuse.status).toBe(200)
  expect(server.reports.get(r1.id)?.state).toBe('lifted')
  expect(server.reports.isMutedReporter('acc-troll')).toBe(false)
  // Calling `remove` on a profile-only report returns 400.
  const r3 = server.reports.add({
    why: 'hate', by: 'acc-user', byName: 'User', place: 'hub', about: 'acc-victim', aboutMember: null, aboutName: 'Victim',
    message: null, note: null, text: 'profile only', files: [],
  })!
  expect((await api(`/api/admin/reports/${r3.id}/decide`, ownerPass, { method: 'POST', body: JSON.stringify({ decision: 'remove' }) })).status).toBe(400)

  const auditRes = await (await api('/api/admin/audit?limit=10', ownerPass)).json() as { entries: { action: string; target_account: string | null }[] }
  expect(auditRes.entries.some((e) => e.action === 'report.abuse' && e.target_account === 'acc-troll')).toBe(true)

  await server.stop()
})
