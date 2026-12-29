import type { ServerMessage } from '../../shared/protocol'
import { openToMembers } from '../../shared/roles'
import { classifyDeterministic, shouldRunLlmTriage } from '../services/safety'
import type { MemberRow } from './store'
import type { Place } from './types'

const SCRUB_RECENT_MS = 10 * 60_000
const NEWCOMER_LLM_ACCOUNT_MS = 72 * 3_600_000
const NEWCOMER_LLM_JOIN_MS = 24 * 3_600_000
const NEWCOMER_RAID_ACCOUNT_MS = 24 * 3_600_000
const NEWCOMER_RAID_JOIN_MS = 15 * 60_000
const AUTO_PAUSE_MS = 10 * 60_000
const PLACE_PAUSE_24H_MS = 24 * 3_600_000

export type BeforeWriteResult =
  | { outcome: 'allow' }
  | { outcome: 'shadow_echo' }
  /** Already-shadowbanned user editing an old message with benign text: echo edit only to sender without deleting DB history. */
  | { outcome: 'shadow_noop' }
  | { outcome: 'reject'; code: 'slow_down' | 'paused' | 'bad' }

/**
 * Place-level Auto-Guard coordinator for open hub public channels (`given.open` + `openToMembers` channels).
 * Strictly skips private servers and key/role/staff-restricted channels so no private conversation is ever
 * sent to external LLMs or subjected to global sanctions, while protecting public Hub channels that keep
 * unauthenticated guests out (e.g. `#general` with a `role:guest` view-deny override).
 */
export const openPlaceSafety = (place: Place) => {
  const { given, store, sockets } = place
  const nowFn = (): number => given.now?.() ?? Date.now()

  const isProtectedChannel = (scopedChannelId: string, policyChannelId?: string): boolean => {
    if (!given.open || !given.safety || !given.safety.enabled() || !given.safety.engine.enabled()) return false
    const roles = store.roles()
    const ch = store.channel(scopedChannelId)
    if (!ch || !openToMembers(ch, roles, store.channelOverrides(ch.id))) return false
    const paired = place.rights.roomOf(ch.id)
    if (paired && paired.id !== ch.id && !openToMembers(paired, roles, store.channelOverrides(paired.id))) return false
    if (policyChannelId && policyChannelId !== ch.id) {
      const policyCh = store.channel(policyChannelId)
      if (!policyCh || !openToMembers(policyCh, roles, store.channelOverrides(policyCh.id))) return false
    }
    return true
  }

  const isExempt = (id: string, me: MemberRow): boolean => {
    if (id.startsWith('bot:') || id.startsWith('hook:')) return true
    if (me.admin || me.mod) return true
    const acc = store.accountOfMember(id)
    return Boolean(acc && (given.isPlatformOwner?.(acc) || given.isStaff?.(acc)))
  }

  const newcomerStatus = (id: string, me: MemberRow, now: number): { forLlm: boolean; forRaid: boolean } => {
    const acc = store.accountOfMember(id)
    const createdAt = acc ? (given.safety?.accountCreatedAt(acc) ?? null) : null
    const forLlm = createdAt && createdAt > 0
      ? now - createdAt < NEWCOMER_LLM_ACCOUNT_MS
      : (me.joined > 0 && now - me.joined < NEWCOMER_LLM_JOIN_MS)
    const forRaid = createdAt && createdAt > 0
      ? now - createdAt < NEWCOMER_RAID_ACCOUNT_MS
      : (me.joined > 0 && now - me.joined < NEWCOMER_RAID_JOIN_MS)
    return { forLlm, forRaid }
  }

  const toOthersIn = (channelId: string, message: ServerMessage, excludeMemberId: string): void => {
    const payload = JSON.stringify(message)
    const room = place.rights.roomOf(channelId) ?? store.channel(channelId)
    for (const [member, theirs] of sockets) {
      if (member === excludeMemberId) continue
      if (room && !place.rights.enters(room, store.member(member))) continue
      for (const socket of theirs) socket.send(payload)
    }
  }

  const safePause = (roomId: string, memberId: string, durationMs: number, reason: string): void => {
    const existing = store.pauseOf(roomId, memberId)
    if (existing && existing.until >= nowFn() + durationMs) return
    place.moderation.pause(roomId, memberId, durationMs, reason, null)
  }

  const unsayAndCheckPin = (msgId: number, policyChannelId: string): boolean => {
    const policyCh = store.channel(policyChannelId)
    const wasPinned = Boolean(policyCh?.pins?.includes(msgId))
    store.unsay(msgId)
    return wasPinned
  }

  const scrubRecentToOthers = (channelId: string, scopedChannelId: string, policyChannelId: string, authorId: string, now: number, excludeMsgId?: number): void => {
    const recentIds = store.saidSince(channelId, authorId, now - SCRUB_RECENT_MS)
    let unpinned = false
    for (const prevId of recentIds) {
      if (prevId === excludeMsgId) continue
      if (unsayAndCheckPin(prevId, policyChannelId)) unpinned = true
      toOthersIn(scopedChannelId, { t: 'unsaid', channel: channelId, message: prevId }, authorId)
    }
    if (unpinned) place.rooms.broadcastChannels()
  }

  const recordRaidSignal = (actorKey: string, policyChannelId: string): void => {
    const safety = given.safety
    if (!safety) return
    const raid = safety.engine.recordRaidOffender(given.slug, actorKey)
    if (raid.triggered) {
      place.moderation.logMod(policyChannelId, null, 'auto_raid_shield', null, `${raid.offenders} offenders`, 'Bouclier anti-raid active (10m) contre les nouveaux comptes')
      given.onTelemetry?.('safety_guard', 'raid_shield')
      safety.alert({ place: given.address || given.slug, category: 'raid_shield', action: 'raid_shield_10m', source: 'raid' })
    }
  }

  const applyCriticalShadowban = (opts: {
    id: string
    me: MemberRow
    channelId: string
    scopedChannelId: string
    policyChannelId: string
    category: string
    reason: string
    durationHours: number
    source: 'local' | 'llm'
    purgeMessageId?: number
  }): 'shadowbanned' | 'already_sanctioned' | 'guest_contained' | 'exempt_blocked' | 'exempt' => {
    const safety = given.safety
    if (!safety) return 'exempt'
    const now = nowFn()
    const account = store.accountOfMember(opts.id)
    const actorKey = account || `m:${opts.id}`

    const purgeExemptMessage = (): void => {
      if (!opts.purgeMessageId) return
      const unpinned = unsayAndCheckPin(opts.purgeMessageId, opts.policyChannelId)
      place.rooms.toWhoMay(opts.scopedChannelId, { t: 'unsaid', channel: opts.channelId, message: opts.purgeMessageId })
      if (unpinned) place.rooms.broadcastChannels()
    }

    let outcome: 'shadowbanned' | 'already_sanctioned' | 'guest_contained' | 'exempt_blocked' | 'exempt' = 'exempt'
    if (account) {
      if (safety.isAutoExempt(account)) {
        purgeExemptMessage()
        place.moderation.logMod(opts.policyChannelId, null, 'auto_exempt_hit', opts.me, `${opts.category} (${opts.source})`, `Compte exempte par admin (message bloque) : ${opts.reason}`)
        given.onTelemetry?.('safety_guard', opts.source === 'llm' ? 'llm_delete' : opts.category)
        return 'exempt_blocked'
      }
      if (safety.isShadowbanned(account)) {
        outcome = 'already_sanctioned'
      } else if (safety.autoShadowban(account, opts.reason, opts.durationHours, { place: given.slug, channel: opts.channelId, category: opts.category, source: opts.source })) {
        outcome = 'shadowbanned'
      } else if (given.isPlatformOwner?.(account) || given.isStaff?.(account)) {
        return 'exempt'
      } else {
        purgeExemptMessage()
        place.moderation.logMod(opts.policyChannelId, null, 'auto_exempt_hit', opts.me, `${opts.category} (${opts.source})`, `Compte exempte par admin (message bloque) : ${opts.reason}`)
        given.onTelemetry?.('safety_guard', opts.source === 'llm' ? 'llm_delete' : opts.category)
        return 'exempt_blocked'
      }
    } else {
      const alreadyPaused = place.moderation.pausedIn('', opts.id)
      if (alreadyPaused) {
        outcome = 'already_sanctioned'
      } else {
        safePause('', opts.id, Math.max(1, opts.durationHours) * 3_600_000, opts.reason)
        outcome = 'guest_contained'
      }
    }

    let unpinned = false
    if (opts.purgeMessageId) {
      if (unsayAndCheckPin(opts.purgeMessageId, opts.policyChannelId)) unpinned = true
      toOthersIn(opts.scopedChannelId, { t: 'unsaid', channel: opts.channelId, message: opts.purgeMessageId }, opts.id)
    }
    scrubRecentToOthers(opts.channelId, opts.scopedChannelId, opts.policyChannelId, opts.id, now, opts.purgeMessageId)
    if (unpinned) place.rooms.broadcastChannels()

    if (outcome !== 'already_sanctioned') {
      const modAction = outcome === 'guest_contained' ? 'auto_guest_pause' : 'auto_shadowban'
      const alertAction = outcome === 'guest_contained' ? `guest_pause_${opts.durationHours}h` : `shadowban_${opts.durationHours}h`
      place.moderation.logMod(opts.policyChannelId, null, modAction, opts.me, `${opts.category} (${opts.source})`, opts.reason)
      given.onTelemetry?.('safety_guard', opts.source === 'llm' ? 'llm_shadowban' : opts.category)
      safety.alert({ place: given.address || given.slug, category: opts.category, action: alertAction, source: opts.source })
      recordRaidSignal(actorKey, opts.policyChannelId)
    }
    return outcome
  }

  const screenBeforeWrite = (opts: {
    id: string
    me: MemberRow
    channelId: string
    scopedChannelId: string
    policyChannelId: string
    text: string
    parts?: string[]
    skipFlood?: boolean
    isEdit?: boolean
  }): BeforeWriteResult => {
    const safety = given.safety
    if (!safety || !isProtectedChannel(opts.scopedChannelId, opts.policyChannelId)) return { outcome: 'allow' }
    if (isExempt(opts.id, opts.me)) return { outcome: 'allow' }
    const account = store.accountOfMember(opts.id)

    if (account && safety.isShadowbanned(account)) {
      // Never persist new messages while under a timed shadowban (prevents history leak on expiry),
      // and never delete an existing historical message on a harmless edit!
      if (opts.isEdit) return classifyDeterministic(opts.text) ? { outcome: 'shadow_echo' } : { outcome: 'shadow_noop' }
      return { outcome: 'shadow_echo' }
    }

    const now = nowFn()
    const actorKey = account || `m:${opts.id}`
    const { forRaid } = newcomerStatus(opts.id, opts.me, now)
    const decision = safety.engine.screenSync({
      placeKey: given.slug,
      channelId: opts.channelId,
      actorKey,
      text: opts.text,
      parts: opts.parts,
      isNewcomer: forRaid,
      skipFlood: opts.skipFlood,
    })

    if (decision.action === 'allow') return { outcome: 'allow' }
    if (decision.action === 'raid_blocked') {
      given.onTelemetry?.('safety_guard', 'raid_blocked')
      return { outcome: 'reject', code: 'slow_down' }
    }

    if (decision.action === 'shadowban') {
      const contained = applyCriticalShadowban({
        id: opts.id, me: opts.me, channelId: opts.channelId, scopedChannelId: opts.scopedChannelId, policyChannelId: opts.policyChannelId,
        category: decision.category, reason: decision.reason, durationHours: decision.durationHours, source: 'local',
      })
      if (contained === 'exempt') return { outcome: 'allow' }
      if (contained === 'exempt_blocked') return { outcome: 'reject', code: 'bad' }
      return contained === 'guest_contained' ? { outcome: 'reject', code: 'paused' } : { outcome: 'shadow_echo' }
    }

    // Flood / duplicate / scam / mention_bomb: place-scoped pause (never global shadowban) so unrelated servers stay unaffected.
    if (decision.escalate === 'pause_24h') {
      safePause('', opts.id, PLACE_PAUSE_24H_MS, `${decision.reason} (recidive x${decision.strikes})`)
      place.moderation.logMod(opts.policyChannelId, null, 'auto_pause', opts.me, `${decision.category} (24h)`, decision.reason)
      given.onTelemetry?.('safety_guard', decision.category)
      safety.alert({ place: given.address || given.slug, category: decision.category, action: 'pause_24h', source: 'local' })
      recordRaidSignal(actorKey, opts.policyChannelId)
      return { outcome: 'reject', code: 'paused' }
    }
    if (decision.escalate === 'pause') {
      safePause(opts.policyChannelId, opts.id, AUTO_PAUSE_MS, decision.reason)
      place.moderation.logMod(opts.policyChannelId, null, 'auto_pause', opts.me, `${decision.category} (10m)`, decision.reason)
      given.onTelemetry?.('safety_guard', decision.category)
      recordRaidSignal(actorKey, opts.policyChannelId)
      return { outcome: 'reject', code: 'paused' }
    }

    place.moderation.logMod(opts.policyChannelId, null, 'auto_block', opts.me, decision.category, decision.reason)
    given.onTelemetry?.('safety_guard', decision.category)
    recordRaidSignal(actorKey, opts.policyChannelId)
    return { outcome: 'reject', code: decision.errorCode }
  }

  const reviewAfterWrite = (opts: {
    id: string
    me: MemberRow
    channelId: string
    scopedChannelId: string
    policyChannelId: string
    messageId: number
    text: string
  }): void => {
    const safety = given.safety
    if (!safety || !isProtectedChannel(opts.scopedChannelId, opts.policyChannelId) || !safety.engine.llmEnabled()) return
    if (isExempt(opts.id, opts.me)) return
    const account = store.accountOfMember(opts.id)
    if (account && safety.isShadowbanned(account)) return

    const now = nowFn()
    const actorKey = account || `m:${opts.id}`
    const { forLlm } = newcomerStatus(opts.id, opts.me, now)
    if (!shouldRunLlmTriage(opts.text, forLlm)) return
    const recent = store.history(opts.channelId).messages
      .filter((m) => m.id !== opts.messageId && !m.event && !m.wizz && !m.sound)
      .slice(-5)
      .map((m) => ({ author: m.name, text: m.text }))

    void safety.engine
      .reviewAsync({ placeKey: given.slug, channelId: opts.channelId, actorKey, authorName: opts.me.name, text: opts.text, recent, isNewcomer: forLlm })
      .then((verdict) => {
        if (!verdict || verdict.action === 'allow' || place.shutDown || !isProtectedChannel(opts.scopedChannelId, opts.policyChannelId)) return
        const existingMsg = store.message(opts.messageId)
        const stillThere = Boolean(existingMsg && existingMsg.author === opts.id && existingMsg.channel === opts.channelId)
        const freshMe = place.members.roleOf(opts.id) ?? opts.me
        if (isExempt(opts.id, freshMe)) return
        const reason = verdict.reason || `Auto-Guard IA (${verdict.category})`

        if (verdict.action === 'shadowban') {
          applyCriticalShadowban({
            id: opts.id, me: freshMe, channelId: opts.channelId, scopedChannelId: opts.scopedChannelId, policyChannelId: opts.policyChannelId,
            category: verdict.category, reason, durationHours: 24, source: 'llm', ...(stillThere ? { purgeMessageId: opts.messageId } : {}),
          })
          return
        }

        if (stillThere) {
          const wasPinned = unsayAndCheckPin(opts.messageId, opts.policyChannelId)
          place.rooms.toWhoMay(opts.scopedChannelId, { t: 'unsaid', channel: opts.channelId, message: opts.messageId })
          if (wasPinned) place.rooms.broadcastChannels()
        }

        const strikes = safety.engine.recordStrike(given.slug, actorKey, verdict.action === 'pause' ? 2 : 1)
        if (strikes >= 3) {
          safePause('', opts.id, PLACE_PAUSE_24H_MS, `${reason} (recidive x${strikes})`)
          place.moderation.logMod(opts.policyChannelId, null, 'auto_pause', freshMe, `${verdict.category} (llm 24h)`, reason)
          given.onTelemetry?.('safety_guard', 'llm_pause')
          safety.alert({ place: given.address || given.slug, category: verdict.category, action: 'pause_24h', source: 'llm' })
          recordRaidSignal(actorKey, opts.policyChannelId)
          return
        }
        if (verdict.action === 'pause' || strikes >= 2) {
          safePause(opts.policyChannelId, opts.id, AUTO_PAUSE_MS, reason)
          place.moderation.logMod(opts.policyChannelId, null, 'auto_pause', freshMe, `${verdict.category} (llm)`, reason)
          given.onTelemetry?.('safety_guard', 'llm_pause')
          safety.alert({ place: given.address || given.slug, category: verdict.category, action: 'pause_10m', source: 'llm' })
          recordRaidSignal(actorKey, opts.policyChannelId)
          return
        }

        place.moderation.logMod(opts.policyChannelId, null, 'auto_delete', freshMe, `${verdict.category} (llm)`, reason)
        given.onTelemetry?.('safety_guard', 'llm_delete')
        recordRaidSignal(actorKey, opts.policyChannelId)
      })
      .catch((err) => { safety.onError(err) })
  }

  return { isProtectedChannel, screenBeforeWrite, reviewAfterWrite, toOthersIn }
}
