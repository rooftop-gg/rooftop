import { join } from 'node:path'
import { version as pkgVersion } from '../../package.json'
import { number as versionNumber } from '../../shared/notes'
import { SYSTEM_ROLE_IDS } from '../../shared/roles'
import { openAdmin } from '../admin/admin'
import { feedbackPictures, serveFeedback } from './feedback'
import type { Host } from './types'

const audOf = (raw: string): string => {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  try { return new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`).hostname.toLowerCase() } catch { return trimmed.replace(/:\d+$/, '').toLowerCase() }
}

/** The back office: what whoever runs the server sees of everyone, and what they decide. */
export const openOffice = (host: Host) => {
  const { dataDir, accountKey, reports, rootAddress, usage, steps, audioIncidents, root, hosted, home } = host
  const hasExtension = Boolean(host.options.adminExtension || process.env.ROOFTOP_ADMIN_EXTENSION?.trim())
  const adminOrigins = new Set<string>(host.allowedOrigins ?? [])
  if (hosted?.domain) {
    adminOrigins.add(`https://${hosted.domain}`)
    adminOrigins.add(`https://new.${hosted.domain}`)
    adminOrigins.add(`https://hub.${hosted.domain}`)
    if (host.main?.name) adminOrigins.add(`https://${host.main.name}.${hosted.domain}`)
  }
  if (host.extensionHost) adminOrigins.add(`https://${host.extensionHost}`)
  return openAdmin(join(dataDir, 'admin.db'), {
    accountKey,
    address: audOf(hosted?.front ?? rootAddress),
    ...(host.options.adminExtension ? { extension: host.options.adminExtension } : {}),
    ...(host.extensionHost ? { extensionHost: host.extensionHost } : {}),
    ...(host.appOrigin ? { appOrigin: host.appOrigin } : {}),
    appHref: hosted?.domain ? '/app/' : '/',
    standalone: !hosted,
    version: versionNumber(pkgVersion),
    serveAdminAsset: host.file,
    smtp: host.mailService,
    authMethods: host.authMethodsService,
    isServerOwner: (account) => !hasExtension && root.store.memberOfAccount(account)?.admin === true,
    serverOwners: () => hasExtension ? [] : root.store.adminAccounts(),
    allowedOrigins: adminOrigins,
    isSidRevoked: host.accounts.isSidRevoked,
    ...(host.accountService ? { proof: host.accountService.proof } : {}),
    ...(home ? { sendSupport: home.tellFromSupport } : {}),
    clientOf: host.accounts.accountClient,
    live: () => host.numbers.liveSnapshot(),
    voiceNodes: () => host.media.nodes?.() ?? Promise.resolve([]),
    nodes: (force) => host.nodeMetrics.snapshot(force),
    usage: () => usage ? { ...usage.report(), activity: home?.activity() ?? null, numbers: home?.numbers() ?? null } : null,
    communicationsUsage: (platform,period,now) => usage?.metrics.individual.communications.report(platform,period,now) ?? null,
    individualUsage: (platform, from, to) => usage?.individualReport(platform, from, to,
      platform === 'all' ? home?.metricHistory(new Date(from).toISOString().slice(0, 10)) ?? [] : []) ?? null,
    filteredUsage: (platform, period) => usage?.metrics.report(platform, period, Date.now(), period === 'live' ? [] : home?.metricHistory(new Date(Date.now()-400*86_400_000).toISOString().slice(0,10)) ?? []) ?? null,
    serversSnapshot: (_platform, period) => {
      if (!hosted) return null
      const now = Date.now()
      const days = ({ '24h': 1, '7d': 7, '30d': 30, '90d': 90, '1y': 365 } as Record<string, number>)[period] ?? null
      const from = days === null ? 0 : Math.floor(now / 86_400_000) * 86_400_000 - (days - 1) * 86_400_000
      const fromDay = from > 0 ? new Date(from).toISOString().slice(0, 10) : ''
      const voicePeriod = usage ? usage.togetherByRoom(from, now) : new Map()
      const voiceAllTime = from === 0 ? voicePeriod : (usage ? usage.togetherByRoom(0, now) : new Map())
      const spaces = hosted.listed().map(({ folder, name, created, card, live }) => {
        const people = live?.people()
        const ownerName = card.owner ? (home?.personName(card.owner) ?? '') : ''
        return {
          folder,
          slug: name,
          created,
          card,
          onlineNow: people?.online ?? 0,
          voiceNow: people?.voice ?? 0,
          ownerName,
        }
      })
      return {
        spaces,
        deleted: hosted.deletedCount(),
        internalIds: host.internal?.ids() ?? new Set(),
        firsts: steps?.placeFirsts() ?? new Map(),
        askedByDay: steps?.askedDays(fromDay) ?? new Map(),
        roomFolders: hosted.roomFolders(),
        voicePeriod,
        voiceAllTime,
        funnelRows: steps?.inviteFunnelRows(fromDay) ?? [],
        funnelFirstDay: steps?.firstInviteFunnelDay() ?? null,
      }
    },
    signupOrigins: () => {
      if (!host.accountService) return null
      const internal = host.internal?.ids() ?? new Set<string>()
      return host.accountService.signupOrigins().flatMap(({ account, ...origin }) => internal.has(account) ? [] : [origin])
    },
    signupJourneys: () => {
      if (!host.accountService || !usage) return null
      const internal = host.internal?.ids() ?? new Set<string>()
      const signups = host.accountService.signupOrigins().filter(({ account }) => !internal.has(account))
      const { since, weeks } = usage.firstWeeks(signups)
      return { since, rows: signups.map(({ account, at, source }) => ({ at, source, ...weeks.get(account)! })) }
    },
    activeAccounts: (now) => {
      if (!home) return null
      const { dau, wau, mau, yau } = home.numbers(now)
      return { dau, wau, mau, yau, series30d: home.rolling(now) }
    },
    adoption: (now) => usage?.adoption(now) ?? null,
    activeVersionCount: (version, now) => usage?.activeAccountsOnVersion(version, now) ?? null,
    ...(hosted?.domain ? { site: hosted.domain } : {}),
    ...(process.env.ZENHOOK_API_KEY ? { zenhookKey: process.env.ZENHOOK_API_KEY } : {}),
    ...(process.env.ZENHOOK_FEEDBACK_SERVER_KEY ? { feedbackDesk: { key: process.env.ZENHOOK_FEEDBACK_SERVER_KEY, origin: process.env.ZENHOOK_FEEDBACK_ORIGIN || undefined, pictures: (id: string) => feedbackPictures(dataDir, id) } } : {}),
    ...(process.env.ROOFTOP_BUILDS_SECRET ? { buildsSecret: process.env.ROOFTOP_BUILDS_SECRET } : {}),
    ...(process.env.ROOFTOP_GITHUB_SECRET ? { githubSecret: process.env.ROOFTOP_GITHUB_SECRET } : {}),
    audioMetrics: () => {
      const now = Date.now()
      const usageReport = usage?.report(now)
      const weekAgo = now - 7 * 86_400_000
      const soundIssuesWeek = usageReport
        ? usageReport.ratings.words.filter((w) => w.at >= weekAgo && w.reasons.includes('sound')).length
        : 0
      return {
        at: now,
        live: usageReport?.live ?? { people: 0, rooms: 0 },
        streamCalls: usageReport?.streamCalls ?? { day: 0, week: 0, totalCallsDay: 0, totalCallsWeek: 0, streamMinutesWeek: 0 },
        ratings: {
          avgWeek: usageReport?.ratings.week.avg ?? null,
          countWeek: usageReport?.ratings.week.count ?? 0,
          soundIssuesWeek,
        },
        frictions7d: steps?.audioReport(7, now) ?? { totals: {}, bySystem: {} },
        incidents: audioIncidents.list(50, now),
      }
    },
    internal: () => host.internal?.ids() ?? new Set(),
    agentMetrics: (days) => home?.agentObs(days) ?? null,
    listReports: (all = false) => reports.list(all).map((r) => ({
      ...r,
      reporterStrikes: reports.abuseStrikes(r.by),
      reporterMuted: host.accounts.reportMuted(r.by),
      reporterNew: host.accounts.isNewReporter(r.by),
    })),
    getReport: (id) => {
      const r = reports.get(id)
      if (!r) return null
      return {
        ...r,
        reporterStrikes: reports.abuseStrikes(r.by),
        reporterMuted: host.accounts.reportMuted(r.by),
        reporterNew: host.accounts.isNewReporter(r.by),
      }
    },
    decideReport: (id, decision) => host.decideReport ? host.decideReport(id, decision) : { ok: false, reason: 'unavailable' },
    listAccounts: () => {
      const byAcc = new Map<string, { account: string; name: string; avatar?: string | null; seen: number }>()
      const authoritative = host.authoritativeAccounts && host.accountService
      if (authoritative) {
        for (const a of host.accountService!.listNamedAccounts()) {
          byAcc.set(a.account, { account: a.account, name: a.name, avatar: null, seen: a.createdAt || 0 })
        }
        for (const p of home?.listPeople() ?? []) {
          const cur = byAcc.get(p.account)
          if (!cur) continue
          cur.avatar = p.avatar ?? cur.avatar ?? null
          cur.seen = Math.max(cur.seen, p.seen || 0)
        }
        for (const m of hosted?.closedMembers() ?? []) {
          const cur = byAcc.get(m.account)
          if (!cur) continue
          cur.seen = Math.max(cur.seen, m.joined || 0)
        }
        for (const live of host.spaces.openPlaces()) {
          for (const m of live.store.activeMembers()) {
            if (!m.account) continue
            const cur = byAcc.get(m.account)
            if (!cur) continue
            cur.avatar = cur.avatar ?? m.avatar ?? null
            cur.seen = Math.max(cur.seen, m.joined || 0)
          }
        }
        return [...byAcc.values()]
      }
      for (const p of home?.listPeople() ?? []) byAcc.set(p.account, { account: p.account, name: p.name, avatar: p.avatar, seen: p.seen })
      // The places closed now are read from the index, the open ones from themselves.
      for (const m of hosted?.closedMembers() ?? []) {
        const existing = byAcc.get(m.account)
        byAcc.set(m.account, { account: m.account, name: existing?.name || m.name, avatar: existing?.avatar ?? null, seen: Math.max(existing?.seen || 0, m.joined || 0) })
      }
      for (const live of host.spaces.openPlaces()) {
        for (const m of live.store.members()) {
          if (!m.account) continue
          const existing = byAcc.get(m.account)
          byAcc.set(m.account, {
            account: m.account,
            name: existing?.name || m.name,
            avatar: existing?.avatar ?? m.avatar ?? null,
            seen: Math.max(existing?.seen || 0, m.joined || 0),
          })
        }
      }
      return [...byAcc.values()]
    },
    pendingSignups: () => (host.authoritativeAccounts ? host.accountService?.pendingSignupCount() ?? 0 : 0),
    accountsNamed: (name) => {
      const found = new Set(home?.peopleNamed(name) ?? [])
      const fromSvc = host.authoritativeAccounts ? host.accountService?.findByName(name) : null
      if (fromSvc) found.add(fromSvc)
      return [...found]
    },
    nameOf: (account) => {
      const fromHome = home?.personName(account)
      if (fromHome) return fromHome
      const fromSvc = host.authoritativeAccounts ? host.accountService?.nameOf(account) : null
      if (fromSvc) return fromSvc
      for (const live of host.spaces.placesWith(account)) {
        const m = live.store.memberOfAccount(account)
        if (m) return m.name
      }
      return account
    },
    serveFeedback: (name, asJson) => serveFeedback(name, dataDir, asJson),
    profileBannerOf: account => home?.profileBannerOf(account),
    serveAvatar: async (id) => {
      let hit = await home?.avatarBytes(id)
      if (!hit) {
        for (const live of host.spaces.openPlaces()) {
          hit = await live.avatarBytes(id)
          if (hit) break
        }
      }
      if (!hit) return null
      return new Response(Buffer.from(hit.bytes), {
        status: 200,
        headers: {
          'content-type': hit.type,
          'cache-control': 'private, max-age=3600',
          'x-content-type-options': 'nosniff',
        },
      })
    },
    listPlaces: () => [
      ...(host.spaces.rootShown() ? [{ slug: root.slug, name: root.info().name || root.slug, address: root.address, open: root.info().open, memberCount: root.store.memberCount() }] : []),
      ...(hosted?.listed().map(({ name, card, live }) => ({ slug: name, name: card.called || name, address: live?.address ?? `https://${name}.${hosted.domain}`, open: card.shared || undefined, memberCount: card.members })) ?? []),
    ],
    placesOf: (account) => {
      const out: { slug: string; name: string; role: 'member' | 'mod' | 'admin' | 'owner'; joined: number }[] = []
      for (const live of host.spaces.placesWith(account)) {
        if (live === root && !host.spaces.rootShown()) continue
        const m = live.store.memberOfAccount(account)
        if (!m || m.left) continue
        const rids = live.store.memberRoles(m.id)
        const role = m.admin || rids.includes(SYSTEM_ROLE_IDS.OWNER)
          ? 'owner'
          : rids.includes(SYSTEM_ROLE_IDS.ADMIN)
            ? 'admin'
            : m.mod || rids.includes(SYSTEM_ROLE_IDS.MOD)
              ? 'mod'
              : 'member'
        out.push({
          slug: live.slug,
          name: live.info().name || live.slug,
          role,
          joined: m.joined || 0,
        })
      }
      return out
    },
    setPlaceRole: (slug, account, role) => {
      const live = slug === root.slug && host.spaces.rootShown()
        ? root
        : hosted?.at(`${slug}.${hosted.domain}`) ?? null
      if (!live) return 'not_found'
      return live.setAccountPlaceRole(account, role) ? 'ok' : 'not_member'
    },
    onStaffChanged: (account, staff) => {
      home?.syncStaff(account, staff)
      for (const live of host.spaces.placesWith(account)) live.syncStaff(account, staff)
    },
    onShadowbanChanged: (account, on) => {
      if (!on) return
      for (const live of host.spaces.openPlaces()) live.hideAccountMessagesLive(account)
      home?.hideAccountNotesLive(account)
    },
    isBarred: host.accounts.barred,
    barAccount: (account) => {
      reports.bar(account, 0)
      for (const live of host.spaces.placesWith(account)) live.putOutAccount(account)
      home?.putOut(account)
    },
    liftAccount: (account) => {
      reports.lift(account)
      for (const live of host.spaces.placesWith(account)) live.unbanAccount(account)
    },
    deleteAccount: (account) => {
      reports.bar(account, 0)
      for (const live of host.spaces.placesWith(account)) live.purgeAccountKeepMessages(account)
      home?.purgeAccountKeepNotes(account)
    },
  })
}
