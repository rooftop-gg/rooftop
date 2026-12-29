import { createHmac } from 'node:crypto'
import type { AdminInspectInfo } from '../../shared/protocol'
import { IP_TTL_MS } from './keys'
import type { Office } from './types'

/** The accounts that look like one person's: same device, same network, same e-mail. */
export const openAlts = (office: Office) => {
  const { db, hooks, salt } = office

  function reconcileAccount(account: string, now = Date.now(), includePii = false): AdminInspectInfo['linkedAlts'] {
    const ipCutoff = now - IP_TTL_MS
    const matches = new Map<string, { reasons: Set<string>; score: number }>()
    const addMatch = (peer: string, reason: string, points: number) => {
      if (!peer || peer === account) return
      const cur = matches.get(peer) ?? { reasons: new Set<string>(), score: 0 }
      if (!cur.reasons.has(reason)) {
        cur.reasons.add(reason)
        cur.score += points
      }
      matches.set(peer, cur)
    }

    // 1. Exact device / hashed IP / hashed subnet / canonical email signals (spans epoch overlap seamlessly)
    const sigRows = db.query(
      `SELECT s2.account, s2.kind
       FROM account_signals s1
       JOIN account_signals s2 ON s2.kind = s1.kind AND s2.hash = s1.hash AND s2.account <> s1.account
       WHERE s1.account = ? AND (s1.kind NOT IN ('ip', 'subnet') OR (s1.seen >= ? AND s2.seen >= ?))`,
    ).all(account, ipCutoff, ipCutoff) as { account: string; kind: string }[]
    const subnetPeersFromSignals = new Set<string>()
    for (const r of sigRows) {
      if (r.kind === 'device') addMatch(r.account, 'Meme appareil', 85)
      else if (r.kind === 'email_canon') addMatch(r.account, 'Alias e-mail identique', 90)
      else if (r.kind === 'ip') addMatch(r.account, 'Meme IP', 70)
      else if (r.kind === 'subnet') subnetPeersFromSignals.add(r.account)
    }

    // 2. Hashed IP matches (adds opaque ip#<16-hex> fingerprint only for Owners with users.pii; never stores raw IPs)
    const ipMatches = db.query(
      `SELECT i2.account, i1.ip
       FROM account_ips i1
       JOIN account_ips i2 ON i2.ip = i1.ip AND i2.account <> i1.account
       WHERE i1.account = ? AND i1.last_seen >= ? AND i2.last_seen >= ?
       ORDER BY MAX(i1.last_seen, i2.last_seen) DESC`,
    ).all(account, ipCutoff, ipCutoff) as { account: string; ip: string }[]
    for (const r of ipMatches) {
      const label = includePii ? `Meme IP (${r.ip})` : 'Meme IP'
      const cur = matches.get(r.account)
      if (cur && [...cur.reasons].some((x) => x.startsWith('Meme IP'))) {
        if (includePii && cur.reasons.has('Meme IP')) {
          cur.reasons.delete('Meme IP')
          cur.reasons.add(label)
        }
      } else {
        addMatch(r.account, label, 70)
      }
    }

    // 3. Same /24 (IPv4) or /64 (IPv6) subnet matches (catches ISP IP rotation / same home router)
    const subMatches = db.query(
      `SELECT i2.account, i1.subnet
       FROM account_ips i1
       JOIN account_ips i2 ON i2.subnet = i1.subnet AND i2.account <> i1.account
       WHERE i1.account = ? AND i1.subnet != '' AND i1.last_seen >= ? AND i2.last_seen >= ?
       ORDER BY MAX(i1.last_seen, i2.last_seen) DESC`,
    ).all(account, ipCutoff, ipCutoff) as { account: string; subnet: string }[]
    for (const r of subMatches) {
      const cur = matches.get(r.account)
      const alreadyIpOrNet = cur ? [...cur.reasons].some((x) => x.startsWith('Meme IP') || x.startsWith('Meme reseau')) : false
      if (!alreadyIpOrNet) addMatch(r.account, includePii ? `Meme reseau (${r.subnet})` : 'Meme reseau', 35)
    }
    for (const peer of subnetPeersFromSignals) {
      const cur = matches.get(peer)
      const alreadyIpOrNet = cur ? [...cur.reasons].some((x) => x.startsWith('Meme IP') || x.startsWith('Meme reseau')) : false
      if (!alreadyIpOrNet) addMatch(peer, 'Meme reseau', 35)
    }

    // 4. Canonical email match from account_profiles
    const selfProf = office.profiles.profileOf(account)
    if (selfProf?.canonical_email) {
      const emailPeers = db.query(
        'SELECT account FROM account_profiles WHERE canonical_email = ? AND account <> ?',
      ).all(selfProf.canonical_email, account) as { account: string }[]
      for (const r of emailPeers) addMatch(r.account, 'Alias e-mail identique', 90)
    }

    const selfRecent = office.profiles.isRecentAccount(account, now, selfProf)
    const out: AdminInspectInfo['linkedAlts'] = []
    for (const [peer, info] of matches) {
      const peerProf = office.profiles.profileOf(peer)
      const banned = hooks.isBarred(peer)
      const shadowbanned = office.sanctions.isShadowbanned(peer)
      const peerRecent = office.profiles.isRecentAccount(peer, now, peerProf)
      let score = info.score
      if (banned || shadowbanned) {
        info.reasons.add('Compte sanctionne')
        score += 30
      }
      if (peerRecent || selfRecent) {
        if (peerRecent) info.reasons.add('Compte recent (<72h)')
        score += 15
      }
      out.push({
        account: peer,
        name: hooks.nameOf(peer) || peer,
        email: includePii ? (peerProf?.email ?? null) : null,
        createdAt: peerProf?.created_at || null,
        reasons: [...info.reasons],
        score: Math.min(100, score),
        banned,
        shadowbanned,
        recent: peerRecent,
      })
    }
    out.sort((a, b) => b.score - a.score || (b.createdAt ?? 0) - (a.createdAt ?? 0))
    return out
  }

  function linkedAccounts(account: string): { account: string; name: string; kinds: string[]; sanctioned: boolean }[] {
    const ipCutoff = Date.now() - IP_TTL_MS
    const rows = db.query(
      `SELECT s2.account, GROUP_CONCAT(DISTINCT s2.kind) AS kinds
       FROM account_signals s1
       JOIN account_signals s2 ON s2.kind = s1.kind AND s2.hash = s1.hash AND s2.account <> s1.account
       WHERE s1.account = ? AND (s1.kind NOT IN ('ip', 'subnet') OR (s1.seen >= ? AND s2.seen >= ?))
       GROUP BY s2.account`,
    ).all(account, ipCutoff, ipCutoff) as { account: string; kinds: string }[]
    return rows.map((r) => ({
      account: r.account,
      name: hooks.nameOf(r.account) || r.account,
      kinds: r.kinds.split(','),
      sanctioned: hooks.isBarred(r.account) || office.sanctions.isShadowbanned(r.account),
    }))
  }

  function altClusters(includePii = false): {
    kind: string
    label: string
    hash: string
    accounts: { account: string; name: string; email: string | null; createdAt: number; recent: boolean; banned: boolean; shadowbanned: boolean }[]
  }[] {
    const now = Date.now()
    const ipCutoff = now - IP_TTL_MS
    const out: {
      kind: string
      label: string
      hash: string
      accounts: { account: string; name: string; email: string | null; createdAt: number; recent: boolean; banned: boolean; shadowbanned: boolean }[]
    }[] = []
    const seenKeys = new Set<string>()
    const opaqueHash = (kind: string, value: string): string =>
      createHmac('sha256', salt).update(`cluster:${kind}:${value}`).digest('hex').slice(0, 10)
    const buildMembers = (accs: string[]) => accs.map((acc) => {
      const p = office.profiles.profileOf(acc)
      return {
        account: acc,
        name: hooks.nameOf(acc) || acc,
        email: includePii ? (p?.email ?? null) : null,
        createdAt: p?.created_at ?? 0,
        recent: office.profiles.isRecentAccount(acc, now, p),
        banned: hooks.isBarred(acc),
        shadowbanned: office.sanctions.isShadowbanned(acc),
      }
    })

    // Exact hashed IP clusters first (opaque ip# token for Owners, double-hashed for Team; zero raw IPs stored)
    const rawIps = db.query(
      `SELECT ip, GROUP_CONCAT(DISTINCT account) AS accounts
       FROM account_ips
       WHERE last_seen >= ?
       GROUP BY ip
       HAVING COUNT(DISTINCT account) >= 2
       ORDER BY MAX(last_seen) DESC
       LIMIT 35`,
    ).all(ipCutoff) as { ip: string; accounts: string }[]
    for (const r of rawIps) {
      const list = r.accounts.split(',').filter(Boolean)
      seenKeys.add(`ip:${[...list].sort().join(',')}`)
      const h = includePii ? r.ip : opaqueHash('ip', r.ip)
      out.push({ kind: 'ip', label: includePii ? r.ip : `ip:${h}`, hash: h, accounts: buildMembers(list) })
    }

    // Canonical email alias clusters
    const emailClusters = db.query(
      `SELECT canonical_email, GROUP_CONCAT(DISTINCT account) AS accounts
       FROM account_profiles
       WHERE canonical_email IS NOT NULL AND canonical_email != ''
       GROUP BY canonical_email
       HAVING COUNT(DISTINCT account) >= 2
       ORDER BY MAX(created_at) DESC
       LIMIT 20`,
    ).all() as { canonical_email: string; accounts: string }[]
    for (const r of emailClusters) {
      const list = r.accounts.split(',').filter(Boolean)
      const h = includePii ? r.canonical_email : opaqueHash('email', r.canonical_email)
      out.push({ kind: 'email', label: includePii ? r.canonical_email : `email:${h}`, hash: h, accounts: buildMembers(list) })
    }

    // Device signals first (isolated from multiplied IP/subnet overlap rows so device clusters are never starved)
    const deviceRows = db.query(
      `SELECT kind, hash, GROUP_CONCAT(DISTINCT account) AS accounts
       FROM account_signals
       WHERE kind = 'device'
       GROUP BY kind, hash
       HAVING COUNT(DISTINCT account) >= 2
       ORDER BY MAX(seen) DESC
       LIMIT 40`,
    ).all() as { kind: string; hash: string; accounts: string }[]
    for (const r of deviceRows) {
      if (out.length >= 60) break
      const list = r.accounts.split(',').filter(Boolean)
      const dedupe = `device:${[...list].sort().join(',')}`
      if (seenKeys.has(dedupe)) continue
      seenKeys.add(dedupe)
      out.push({ kind: r.kind, label: `${r.kind}:${r.hash.slice(0, 10)}`, hash: r.hash.slice(0, 10), accounts: buildMembers(list) })
    }

    // Cross-epoch IP/subnet overlap signals (bounded headroom above active overlap key multiplier)
    const overlapRows = db.query(
      `SELECT kind, hash, GROUP_CONCAT(DISTINCT account) AS accounts
       FROM account_signals
       WHERE kind IN ('ip', 'subnet') AND seen >= ?
       GROUP BY kind, hash
       HAVING COUNT(DISTINCT account) >= 2
       ORDER BY CASE kind WHEN 'ip' THEN 0 ELSE 1 END, MAX(seen) DESC
       LIMIT 250`,
    ).all(ipCutoff) as { kind: string; hash: string; accounts: string }[]
    for (const r of overlapRows) {
      if (out.length >= 60) break
      const list = r.accounts.split(',').filter(Boolean)
      const dedupe = `ip:${[...list].sort().join(',')}`
      if (seenKeys.has(dedupe)) continue
      seenKeys.add(dedupe)
      out.push({ kind: r.kind, label: `${r.kind}:${r.hash.slice(0, 10)}`, hash: r.hash.slice(0, 10), accounts: buildMembers(list) })
    }

    // /24 or /64 subnet clusters not already covered by exact IP
    const subRows = db.query(
      `SELECT subnet, GROUP_CONCAT(DISTINCT account) AS accounts
       FROM account_ips
       WHERE subnet != '' AND last_seen >= ?
       GROUP BY subnet
       HAVING COUNT(DISTINCT account) >= 2
       ORDER BY MAX(last_seen) DESC
       LIMIT 25`,
    ).all(ipCutoff) as { subnet: string; accounts: string }[]
    for (const r of subRows) {
      const list = r.accounts.split(',').filter(Boolean)
      const key = `ip:${[...list].sort().join(',')}`
      if (seenKeys.has(key)) continue
      const h = includePii ? r.subnet : opaqueHash('subnet', r.subnet)
      out.push({ kind: 'subnet', label: includePii ? r.subnet : `subnet:${h}`, hash: h, accounts: buildMembers(list) })
    }
    return out.slice(0, 60)
  }

  /**
   * Bulk alt reconciliation for the whole user list in O(clusters) SQLite queries + O(1) name/profile lookups,
   * avoiding N*5 SQLite queries and N*M full-table scans when listing hundreds or thousands of accounts.
   */
  function reconcileAll(
    now = Date.now(),
    includePii = false,
    nameMap?: Map<string, string>,
    profMap?: Map<string, import('./types').ProfileRow>,
  ): Map<string, AdminInspectInfo['linkedAlts']> {
    const ipCutoff = now - IP_TTL_MS
    const graph = new Map<string, Map<string, { reasons: Set<string>; score: number }>>()
    const subnetPeers = new Map<string, Set<string>>()

    const addEdge = (account: string, peer: string, reason: string, points: number) => {
      if (!account || !peer || peer === account) return
      let map = graph.get(account)
      if (!map) { map = new Map(); graph.set(account, map) }
      const cur = map.get(peer) ?? { reasons: new Set<string>(), score: 0 }
      if (!cur.reasons.has(reason)) {
        cur.reasons.add(reason)
        cur.score += points
      }
      map.set(peer, cur)
    }

    const linkCluster = (accounts: string[], fn: (a: string, b: string) => void) => {
      if (accounts.length < 2) return
      for (let i = 0; i < accounts.length; i++) {
        for (let j = i + 1; j < accounts.length; j++) {
          fn(accounts[i]!, accounts[j]!)
          fn(accounts[j]!, accounts[i]!)
        }
      }
    }

    // 1. Exact device / hashed IP / hashed subnet / canonical email signals (1 query for all accounts)
    const sigClusters = db.query(
      `SELECT kind, GROUP_CONCAT(DISTINCT account) AS accounts
       FROM account_signals
       WHERE kind NOT IN ('ip', 'subnet') OR seen >= ?
       GROUP BY kind, hash
       HAVING COUNT(DISTINCT account) >= 2`,
    ).all(ipCutoff) as { kind: string; accounts: string }[]
    for (const r of sigClusters) {
      const list = r.accounts.split(',').filter(Boolean)
      if (r.kind === 'device') linkCluster(list, (a, b) => addEdge(a, b, 'Meme appareil', 85))
      else if (r.kind === 'email_canon') linkCluster(list, (a, b) => addEdge(a, b, 'Alias e-mail identique', 90))
      else if (r.kind === 'ip') linkCluster(list, (a, b) => addEdge(a, b, 'Meme IP', 70))
      else if (r.kind === 'subnet') {
        linkCluster(list, (a, b) => {
          let set = subnetPeers.get(a)
          if (!set) { set = new Set(); subnetPeers.set(a, set) }
          set.add(b)
        })
      }
    }

    // 2. Hashed IP matches (1 query for all accounts)
    const ipClusters = db.query(
      `SELECT ip, GROUP_CONCAT(DISTINCT account) AS accounts
       FROM account_ips
       WHERE last_seen >= ?
       GROUP BY ip
       HAVING COUNT(DISTINCT account) >= 2
       ORDER BY MAX(last_seen) DESC`,
    ).all(ipCutoff) as { ip: string; accounts: string }[]
    for (const r of ipClusters) {
      const list = r.accounts.split(',').filter(Boolean)
      const label = includePii ? `Meme IP (${r.ip})` : 'Meme IP'
      linkCluster(list, (a, b) => {
        const cur = graph.get(a)?.get(b)
        if (cur && [...cur.reasons].some((x) => x.startsWith('Meme IP'))) {
          if (includePii && cur.reasons.has('Meme IP')) {
            cur.reasons.delete('Meme IP')
            cur.reasons.add(label)
          }
        } else {
          addEdge(a, b, label, 70)
        }
      })
    }

    // 3. Same /24 or /64 subnet matches (1 query for all accounts)
    const subClusters = db.query(
      `SELECT subnet, GROUP_CONCAT(DISTINCT account) AS accounts
       FROM account_ips
       WHERE subnet != '' AND last_seen >= ?
       GROUP BY subnet
       HAVING COUNT(DISTINCT account) >= 2
       ORDER BY MAX(last_seen) DESC`,
    ).all(ipCutoff) as { subnet: string; accounts: string }[]
    for (const r of subClusters) {
      const list = r.accounts.split(',').filter(Boolean)
      const label = includePii ? `Meme reseau (${r.subnet})` : 'Meme reseau'
      linkCluster(list, (a, b) => {
        const cur = graph.get(a)?.get(b)
        const alreadyIpOrNet = cur ? [...cur.reasons].some((x) => x.startsWith('Meme IP') || x.startsWith('Meme reseau')) : false
        if (!alreadyIpOrNet) addEdge(a, b, label, 35)
      })
    }
    for (const [account, peers] of subnetPeers) {
      for (const peer of peers) {
        const cur = graph.get(account)?.get(peer)
        const alreadyIpOrNet = cur ? [...cur.reasons].some((x) => x.startsWith('Meme IP') || x.startsWith('Meme reseau')) : false
        if (!alreadyIpOrNet) addEdge(account, peer, 'Meme reseau', 35)
      }
    }

    // 4. Canonical email matches from account_profiles (1 query for all accounts)
    const emailClusters = db.query(
      `SELECT GROUP_CONCAT(DISTINCT account) AS accounts
       FROM account_profiles
       WHERE canonical_email IS NOT NULL AND canonical_email != ''
       GROUP BY canonical_email
       HAVING COUNT(DISTINCT account) >= 2`,
    ).all() as { accounts: string }[]
    for (const r of emailClusters) {
      const list = r.accounts.split(',').filter(Boolean)
      linkCluster(list, (a, b) => addEdge(a, b, 'Alias e-mail identique', 90))
    }

    // 5. Score and format using O(1) lookups
    const result = new Map<string, AdminInspectInfo['linkedAlts']>()
    for (const [account, matches] of graph) {
      const selfProf = profMap ? (profMap.get(account) ?? null) : office.profiles.profileOf(account)
      const selfRecent = office.profiles.isRecentAccount(account, now, selfProf)
      const out: AdminInspectInfo['linkedAlts'] = []
      for (const [peer, info] of matches) {
        const peerProf = profMap ? (profMap.get(peer) ?? null) : office.profiles.profileOf(peer)
        const banned = hooks.isBarred(peer)
        const shadowbanned = office.sanctions.isShadowbanned(peer)
        const peerRecent = office.profiles.isRecentAccount(peer, now, peerProf)
        let score = info.score
        if (banned || shadowbanned) {
          info.reasons.add('Compte sanctionne')
          score += 30
        }
        if (peerRecent || selfRecent) {
          if (peerRecent) info.reasons.add('Compte recent (<72h)')
          score += 15
        }
        out.push({
          account: peer,
          name: nameMap?.get(peer) || hooks.nameOf(peer) || peer,
          email: includePii ? (peerProf?.email ?? null) : null,
          createdAt: peerProf?.created_at || null,
          reasons: [...info.reasons],
          score: Math.min(100, score),
          banned,
          shadowbanned,
          recent: peerRecent,
        })
      }
      out.sort((a, b) => b.score - a.score || (b.createdAt ?? 0) - (a.createdAt ?? 0))
      result.set(account, out)
    }
    return result
  }

  return { reconcileAccount, reconcileAll, linkedAccounts, altClusters }
}
