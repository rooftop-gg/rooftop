import { EARLY_26_BADGE, EARLY_26_CRATE, EARLY_26_CUTOFF_MS, EARLY_26_VOICE_MS, O4B_BADGE, WEREWOLF_BADGE } from '../../shared/badges'
import type { AdminInspectInfo } from '../../shared/protocol'
import {
  DEFAULT_REPORT_COOLDOWN_MS, NEW_ACCOUNT_AGE_MS, NEW_ACCOUNT_REPORTS_PER_DAY, REPORTS_PER_DAY,
  TARGET_BURST_SUMMARY_AT, TARGET_BURST_WINDOW_MS, type ReportInput,
} from '../admin/reports'
import { roomHash, type Rating } from '../counts/usage'
import type { MemberRow } from '../place/store'
import type { Given } from '../place/types'
import { reported, safetyAction, serverError } from '../services/zenhook'
import type { Host } from './types'

/** What a place, the friends and the back office ask about an account: its name elsewhere, its rights, its badges, and whether it is turned away. */
export const openAccounts = (host: Host) => {
  const DIRECT_ALT_KINDS = new Set(['device', 'email_canon'])
  const SEVERE_SAFETY_WHYS = new Set(['child', 'violence', 'sexual'])
  const targetAlerts = new Map<string, { at: number; maxLevel: number; burstNotified: boolean }>()

  const isNewReporter = (by: string, now = Date.now()): boolean => {
    if (!by || by.includes('#')) return true
    const createdAt = host.admin?.accountCreatedAt(by) ?? null
    return createdAt !== null && now - createdAt < NEW_ACCOUNT_AGE_MS
  }
  const reportMuted = (by: string, why?: string): boolean => {
    if (!by) return false
    if (!by.includes('#') && (isStaff(by) || isPlatformOwner(by))) return false
    if (host.reports.isMutedReporter(by)) return true
    // Composite anti-evasion: propagate silent mute ONLY from confirmed report abusers (`isMutedReporter`, never generic bans).
    // Linked alts never silently drop severe safety categories (`child`/`violence`/`sexual`, protecting shared devices/CGNAT); those fall through as low-trust.
    if ((!why || !SEVERE_SAFETY_WHYS.has(why)) && !by.includes('#') && host.admin) {
      const recentAccount = isNewReporter(by)
      for (const alt of host.admin.linkedAccounts(by)) {
        if (!host.reports.isMutedReporter(alt.account)) continue
        const directMatch = alt.kinds.some((k) => DIRECT_ALT_KINDS.has(k))
        if (directMatch) return true
        if (recentAccount && alt.kinds.includes('ip')) return true
      }
    }
    return false
  }
  const hasLinkedAbuserAlt = (by: string): boolean => {
    if (!by || by.includes('#') || !host.admin) return false
    if (isStaff(by) || isPlatformOwner(by)) return false
    const recentAccount = isNewReporter(by)
    for (const alt of host.admin.linkedAccounts(by)) {
      if (!host.reports.isMutedReporter(alt.account)) continue
      if (alt.kinds.some((k) => DIRECT_ALT_KINDS.has(k))) return true
      if (recentAccount && alt.kinds.includes('ip')) return true
    }
    return false
  }
  const reportWaitSeconds = (by: string, now = Date.now()): number => {
    const cooldownMs = host.options.reportCooldownMs ?? DEFAULT_REPORT_COOLDOWN_MS
    if (cooldownMs <= 0 || !by) return 0
    if (!by.includes('#') && (isStaff(by) || isPlatformOwner(by))) return 0
    const last = host.reports.lastReportAt(by)
    if (last === null) return 0
    const elapsed = now - last
    if (elapsed >= cooldownMs) return 0
    return Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000))
  }
  const reportSame = (given: ReportInput): boolean => !!host.reports.same(given)
  const report = (given: ReportInput): boolean => {
    const hasContent = given.message !== null || given.note !== null || given.files.length > 0
    // Confirmed abusive reporter (or strong linked alt on non-child): thank silently without paging moderation or polluting open queues.
    // Exception: a muted reporter attaching concrete message/media evidence on `child` is never buried — kept open (1/24h cap) as low-trust warning.
    const muted = reportMuted(given.by, given.why)
    const mutedChildWithEvidence = muted && given.why === 'child' && hasContent
    if (muted && !mutedChildWithEvidence) {
      host.steps?.telemetry('safety_guard', 'server', 'report_muted')
      if (given.why === 'child') host.reports.addMuted(given)
      return true
    }
    // Already reported by them and not decided yet: thanked as usual, no second alert.
    if (host.reports.same(given)) return true
    // Anti-burst 30 s cooldown never blocks `child` safety reports.
    if (given.why !== 'child' && reportWaitSeconds(given.by) > 0) {
      host.steps?.telemetry('safety_guard', 'server', 'report_cooldown')
      return false
    }
    const newAccount = isNewReporter(given.by)
    const linkedAbuser = SEVERE_SAFETY_WHYS.has(given.why) && hasLinkedAbuserAlt(given.by)
    const maxPerDay = mutedChildWithEvidence ? 1 : (newAccount || linkedAbuser ? NEW_ACCOUNT_REPORTS_PER_DAY : REPORTS_PER_DAY)
    const made = host.reports.add(given, {
      maxPerDay,
      countWhyOnly: given.why === 'child' && maxPerDay < REPORTS_PER_DAY,
    })
    if (!made) {
      host.steps?.telemetry('safety_guard', 'server', 'report_throttled')
      return mutedChildWithEvidence
    }
    const lowTrustReason = mutedChildWithEvidence
      ? 'Abuse-muted reporter (message/media evidence attached)'
      : linkedAbuser
        ? (hasContent ? 'Linked to abuse-muted account (message/media evidence attached)' : 'Linked to abuse-muted account (profile-only)')
        : newAccount && !hasContent
          ? 'New account (<24h), profile-only (no message/media)'
          : undefined
    const lowTrust = lowTrustReason !== undefined
    if (!host.options.quiet) console.log(`[rooftop] report ${made.id} (${made.why}${lowTrust ? ', low-trust' : ''}) about ${made.aboutName}: rooftop reports ${made.id}`)

    // Target-level burst coalescing: keep every report in reports.db, NEVER suppress high-trust `child` (level 3),
    // coalesce equal/lower severity non-child or low-trust duplicates, and escalate immediately on higher severity:
    // 0 = low-trust non-child (info), 1 = low-trust child or high-trust hate/spam/other, 2 = high-trust violence/sexual, 3 = high-trust child (error).
    const alertLevel = lowTrust
      ? (made.why === 'child' ? 1 : 0)
      : (made.why === 'child' ? 3 : made.why === 'violence' || made.why === 'sexual' ? 2 : 1)
    const recent = host.reports.recentOpenOnTarget({ about: made.about, aboutMember: made.aboutMember, place: made.place }, TARGET_BURST_WINDOW_MS, made.at)
    const targetKey = made.about ?? (made.aboutMember ? `${made.place}#${made.aboutMember}` : `${made.place}:${made.aboutName}`)
    if (targetAlerts.size > 1000) {
      for (const [k, v] of targetAlerts) if (made.at - v.at >= TARGET_BURST_WINDOW_MS) targetAlerts.delete(k)
    }
    const prev = targetAlerts.get(targetKey)
    const inActiveBurst = prev !== undefined && made.at - prev.at < TARGET_BURST_WINDOW_MS && recent.openCount > 1
    const trustOpts = { lowTrust, ...(lowTrustReason ? { lowTrustReason } : {}) }
    if (!inActiveBurst) {
      reported(made, trustOpts)
      targetAlerts.set(targetKey, { at: made.at, maxLevel: alertLevel, burstNotified: false })
    } else if (alertLevel === 3 || alertLevel > prev.maxLevel) {
      reported(made, { ...trustOpts, ...(recent.reporters >= 2 ? { burstReporters: recent.reporters } : {}) })
      prev.maxLevel = Math.max(prev.maxLevel, alertLevel)
    } else if (!prev.burstNotified && recent.reporters >= TARGET_BURST_SUMMARY_AT) {
      reported(made, { ...trustOpts, burstReporters: recent.reporters })
      prev.burstNotified = true
    } else {
      host.steps?.telemetry('safety_guard', 'server', 'report_burst_coalesced')
    }
    return true
  }
  const barred = (account: string): boolean => host.reports.barred(account)
  const accountAvatar: NonNullable<Given['accountAvatar']> = {
    bannerOf: (account) => host.home?.profileBannerOf(account),
    of: (account: string): string | null | undefined => host.home?.avatarOf(account),
    serve: (id: string, request: Request): Promise<Response> | Response | null => host.home?.avatarFile(id, request) ?? null,
    has: (id: string): boolean => host.home?.hasAvatar(id) ?? false,
  }
  const accountMoodHub: NonNullable<Given['accountMood']> = {
    of: (account: string): string | null | undefined => host.home?.moodOf(account),
    set: (account: string, mood: string): boolean => host.home?.setAccountMood(account, mood) ?? false,
  }
  const accountMoodRead: NonNullable<Given['accountMood']> = {
    of: (account: string): string | null | undefined => host.home?.moodOf(account),
  }
  const accountDisplayName: NonNullable<Given['accountDisplayName']> = {
    of: (account: string): string | null | undefined => host.home?.displayNameOf(account),
  }
  /** Many accounts looked at in one go: what the front desk and the back office say of them is read once, not person by person. */
  const accountsTogether = <T>(accounts: readonly string[], look: () => T): T => {
    const withTeam = (): T => host.admin ? host.admin.teamTogether(look) : look()
    return host.home ? host.home.peopleTogether(accounts, withTeam) : withTeam()
  }
  const accountOnline = (account: string): boolean => host.home?.isOnline(account) ?? false
  const accountInvisible = (account: string): boolean => host.home?.isInvisible(account) ?? false
  const accountStatus = (account: string): 'away' | 'busy' | undefined => host.home?.shownStatus(account)
  const accountClient = (account: string): string | null => host.home?.clientOf(account) ?? null
  const ownSound: NonNullable<Given['ownSound']> = (account, file) => host.home ? host.home.soundOf(account, file) : undefined
  const roomBanned = (account: string): void => host.home?.reseen(account)
  const hiddenFrom = (author: string | null, viewer: string | null): boolean => {
    if (!author) return false
    if (viewer && author === viewer) return false
    if (host.admin?.isHiddenFrom(author, viewer)) return true
    if (viewer && host.home?.isBlockedEither(author, viewer)) return true
    return false
  }
  /** A seat taken or let go in a place's voice channel, for the usage numbers: someone without an account is a hash. Entering counts as active today. */
  const seatIn = (slug: string) => (account: string | null, member: string, from: string | null, to: string | null): void => {
    if (!host.usage) return
    const person = account ?? `guest:${roomHash(`${slug}/${member}`)}`
    if (from) {
      const hadTogether = host.usage.hasTogetherRoom()
      host.usage.leave(person, `place:${slug}/${from}`)
      if (hadTogether) syncEarly26()
    }
    if (to) {
      if (slug !== 'root') host.hosted?.indexRoom(slug, roomHash(`place:${slug}/${to}`))
      host.usage.enter(person, `place:${slug}/${to}`)
      if (account) host.home?.active(account)
    }
  }
  const metricSeatIn = (slug: string) => (account: string | null, member: string, room: string, sid: string | null, ua: string, screen: boolean, camera?: boolean): void => {
    const u = host.usage
    if (u) u.metricSeat(account ?? `guest:${roomHash(`${slug}/${member}`)}`, `place:${slug}/${room}`, u.platformForSession(account, sid, ua), screen, Date.now(), u.versionForSession(account, sid, ua), camera, undefined, sid)
  }
  /** Gives the 2026 crate to whoever has earned it by now: nothing once its time has passed, unless `force`. */
  const syncEarly26 = (now = Date.now(), force = false): void => {
    if (!host.admin || !host.usage) return
    if (!force && now >= EARLY_26_CUTOFF_MS + 120_000) return
    const eligible = host.usage.togetherEligible(EARLY_26_CUTOFF_MS, EARLY_26_VOICE_MS, now)
    const granted = host.admin.grantLoot(EARLY_26_CRATE, 'badge', EARLY_26_BADGE, eligible, Math.min(now, EARLY_26_CUTOFF_MS - 1))
    for (const acc of granted) host.home?.syncInventory(acc)
  }
  const onSignal = (account: string, kind: 'ip' | 'device', value: string): void => { host.admin?.recordSignal(account, kind, value) }
  const onProfile = (account: string, email?: string, createdAt?: number): void => { host.admin?.recordProfile(account, { email, createdAt }) }
  const onArrived = (account: string, name: string): void => { host.admin?.teamByName(account, name) }
  const isStaff = (account: string): boolean => host.admin?.hasPermission(account, 'users.view') ?? false
  const isPlatformOwner = (account: string): boolean => host.admin?.effectiveRole(account) === 'owner'
  const hasEarly26 = (account: string): boolean => host.admin?.hasBadge(account, EARLY_26_BADGE) ?? false
  const hasO4bBadge = (account: string): boolean => host.admin?.hasBadge(account, O4B_BADGE) ?? false
  const hasWerewolfBadge = (account: string): boolean => host.admin?.hasBadge(account, WEREWOLF_BADGE) ?? false
  const inspectMember = (actor: string, targetAccount: string | null, member: MemberRow): AdminInspectInfo | null => {
    if (targetAccount && host.admin) {
      return host.admin.inspectAccount(targetAccount, {
        memberId: member.id,
        name: member.name,
        joined: member.joined,
        includePii: host.admin.hasPermission(actor, 'users.pii'),
      })
    }
    return {
      member: member.id,
      account: null,
      name: member.name,
      email: null,
      createdAt: null,
      seen: null,
      joined: member.joined || null,
      role: 'user',
      banned: member.banned,
      shadowbanned: false,
      risk: 0,
      recent: member.joined > 0 && Date.now() - member.joined < 72 * 3600_000,
      ips: [],
      linkedAlts: [],
      places: [],
    }
  }
  /** usage.db's note after voice, for the places and the front desk: nothing is asked on a server that hosts no places. */
  const rating: Rating = {
    voiceLeft: (account, now) => host.usage?.voiceLeft(account, now) ?? null,
    rateCheck: (account, now) => host.usage?.rateCheck(account, now) ?? null,
    rate: (account, ask, raw, now) => host.usage?.rate(account, ask, raw, now) ?? false,
    rateSkip: (account, ask, now) => host.usage?.rateSkip(account, ask, now) ?? false,
  }
  const isSidRevoked = (account: string, sid?: string): boolean =>
    (host.home?.isSidRevoked(account, sid) ?? false) || (host.accountService?.isSidRevoked(account, sid) ?? false)
  const stands = (account: string, sid?: string): boolean => !host.authoritativeAccounts || (host.accountService?.stands(account, sid) ?? true)
  const translateEnabled = (): boolean => host.translator?.enabled() ?? false
  const safety: NonNullable<Given['safety']> = {
    engine: host.safety,
    enabled: () => host.admin?.getAutoGuard() ?? true,
    accountCreatedAt: (account) => host.admin?.accountCreatedAt(account) ?? null,
    autoShadowban: (account, reason, durationHours = 24, meta) => host.admin?.autoShadowban(account, reason, durationHours, meta) ?? false,
    isShadowbanned: (account) => host.admin?.isShadowbanned(account) ?? false,
    isAutoExempt: (account) => host.admin?.isAutoExempt(account) ?? false,
    alert: (info) => { safetyAction(info) },
    onError: (err) => { void serverError('safety_enforce', err) },
  }

  return {
    report, isNewReporter, reportMuted, reportWaitSeconds, reportSame, barred, accountAvatar, accountMoodHub, accountMoodRead, accountDisplayName, accountsTogether, accountOnline, accountInvisible, accountStatus, accountClient, ownSound, roomBanned, hiddenFrom, seatIn, metricSeatIn,
    syncEarly26, onSignal, onProfile, onArrived, isStaff, isPlatformOwner, hasEarly26, hasO4bBadge, hasWerewolfBadge, inspectMember, rating, isSidRevoked, stands,
    translateEnabled, safety,
  }
}
