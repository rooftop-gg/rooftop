import { SUPPORT_BOT_ID } from '../../../shared/home'
import { cleanReportDetail, GRAVE_WHYS, REPORT_DETAIL_MIN, reportWhyOf } from '../../../shared/protocol'
import { canIn, isPauseMinutes, mayLift, outranks, PERM } from '../../../shared/roles'
import { DEFAULT_REPORT_COOLDOWN_MS, NEW_ACCOUNT_REPORTS_PER_DAY, REPORTS_PER_DAY } from '../../admin/reports'
import type { Handlers, Place } from '../types'

/** Reports, the moderation log, and what a mod does to someone. */
export const moderationMessages = (place: Place) => {
  const { given, store, voices, holders, tell, fail } = place
  return {
    modlog({ ws, id, me }, message) {
      // A room's log, or the unified server-wide audit log (channel === ''): read by leads/admins/staff alone.
      if (!message.channel) {
        if (!place.rights.canReadServerAudit(id, me)) return fail(ws, 'forbidden')
        return tell(ws, { t: 'modlog', channel: '', entries: place.rights.serverAuditFor(id, store.modLogAll(500)) })
      }
      // A voice room's text is read through its room; a text alone is its own.
      const room = place.rights.roomOf(message.channel) ?? store.channel(message.channel)
      if (!room) return fail(ws, 'bad')
      if (!place.rights.channelCaps(id, room, { member: me }).moderate) return fail(ws, 'forbidden')
      return tell(ws, { t: 'modlog', channel: message.channel, entries: store.modLog(room.id) })
    },
    report({ ws, id, me }, message) {
      // About a message, its author; about someone, them. Never oneself, never a message one cannot read.
      const nonce = typeof message.nonce === 'string' && message.nonce.length > 0 && message.nonce.length <= 64 ? message.nonce : undefined
      const n = nonce ? { nonce } : {}
      const refuse = (code: 'bad' | 'detail_required' | 'slow_down', wait?: number) =>
        tell(ws, { t: 'error', code, ...(wait !== undefined ? { wait } : {}), ...n })
      const said = typeof message.message === 'number' ? store.message(message.message) : null
      const target = said ? store.member(said.author) : typeof message.member === 'string' ? store.member(message.member) : null
      const why = reportWhyOf(message.why)
      if (!why || !target || target.id === id) return refuse('bad')
      if (said && !place.rights.mayIn(id, said.channel)) return refuse('bad')
      const detail = cleanReportDetail(message.detail)
      const by = store.accountOfMember(id) ?? `${given.address}#${id}`
      const newAccount = given.isNewReporter ? given.isNewReporter(by) : by.includes('#')
      // Profile-only reports require a short reason on every updated client (where `detail` is sent in the frame);
      // legacy clients that omit `detail` remain backwards-compatible within the tightened 2/day cap.
      const requireDetail = !said && message.detail !== undefined
      if (requireDetail && detail.length < REPORT_DETAIL_MIN) {
        given.onTelemetry?.('safety_guard', 'report_detail_req')
        return refuse('detail_required')
      }
      // Confirmed abusive reporter (or strong linked alt on non-child): thank silently without writing to room queues or paging moderation.
      // Direct abuser `child` reports route to host (profile-only archived as closed `muted`; real message/media evidence kept open as low-trust).
      if (given.reportMuted?.(by, why)) {
        if (why === 'child') {
          given.report({
            why, by, byName: me.name, place: given.address,
            about: store.accountOfMember(target.id), aboutMember: target.id, aboutName: target.name,
            message: said?.id ?? null, note: null, text: said ? said.text : detail,
            files: (said?.files ?? []).map((one) => `${given.address}/files/${one.id}`),
          })
        } else {
          given.onTelemetry?.('safety_guard', 'report_muted')
        }
        return tell(ws, { t: 'reported', ...n })
      }
      const room = said ? store.channel(said.channel) : typeof message.channel === 'string' ? store.channel(message.channel) : null
      const roomId = room?.id ?? ''
      const reportText = said ? said.text : detail
      const graveInput = GRAVE_WHYS.includes(why)
        ? {
            why, by, byName: me.name, place: given.address,
            about: store.accountOfMember(target.id), aboutMember: target.id, aboutName: target.name,
            message: said?.id ?? null, note: null, text: reportText, files: (said?.files ?? []).map((one) => `${given.address}/files/${one.id}`),
          }
        : null
      const isDuplicateOpen = store.hasOpenRoomReport(roomId, by, target.id, said?.id ?? null)
        && (!graveInput || Boolean(given.reportSame?.(graveInput)))
      const cooldownMs = given.reportCooldownMs ?? DEFAULT_REPORT_COOLDOWN_MS
      const isReporterStaff = !by.includes('#') && (Boolean(given.isStaff?.(by)) || Boolean(given.isPlatformOwner?.(by)))
      // Anti-burst 30 s cooldown never blocks `child` safety reports, duplicates, or staff.
      if (why !== 'child' && !isDuplicateOpen && cooldownMs > 0 && !isReporterStaff) {
        const now = Date.now()
        const roomLast = store.lastRoomReportAt(by)
        const roomWait = roomLast !== null && now - roomLast < cooldownMs
          ? Math.max(1, Math.ceil((cooldownMs - (now - roomLast)) / 1000))
          : 0
        const wait = Math.max(roomWait, given.reportWaitSeconds?.(by, now) ?? 0)
        if (wait > 0) {
          given.onTelemetry?.('safety_guard', 'report_cooldown')
          return refuse('slow_down', wait)
        }
      }
      const dailyLimit = newAccount ? NEW_ACCOUNT_REPORTS_PER_DAY : REPORTS_PER_DAY
      const totalToday = store.roomReportsToday(by)
      const usedToday = why === 'child' && newAccount ? store.roomReportsToday(by, Date.now(), 'child') : totalToday
      if (totalToday >= REPORTS_PER_DAY || usedToday >= dailyLimit) {
        given.onTelemetry?.('safety_guard', 'report_throttled')
        return refuse('slow_down')
      }
      // It goes to the channel's owner and mods (the place's own when it is about no channel's message); the grave ones
      // reach the Rooftop team too.
      if (graveInput) {
        const took = given.report(graveInput)
        if (!took) return refuse('slow_down')
      }
      if (!store.addRoomReport(roomId, { why, by, target: target.id, targetName: target.name, ...(said ? { message: said.id } : {}), text: reportText }, Date.now(), dailyLimit)) {
        given.onTelemetry?.('safety_guard', 'report_throttled')
        return refuse('slow_down')
      }
      place.rooms.broadcastChannels()
      place.moderation.pushReports(roomId)
      return tell(ws, { t: 'reported', ...n })
    },
    reports({ ws, id, me }, message) {
      const room = message.channel ? place.rights.roomOf(message.channel) ?? store.channel(message.channel) : null
      if (message.channel && !room) return fail(ws, 'bad')
      const curRoles = store.roles()
      const overrides = room ? store.channelOverrides(room.id) : undefined
      const roomCaps = room ? place.rights.channelCaps(id, room, { member: me, roles: curRoles, overrides }) : null
      const canViewReports = room
        ? (place.rights.leadsHere(room, me) || Boolean(roomCaps?.moderate || roomCaps?.deleteOthersMsg))
        : (place.rights.leadsHere(null, me)
          || canIn(me, null, PERM.MANAGE_MESSAGES, curRoles)
          || canIn(me, null, PERM.TIMEOUT, curRoles)
          || canIn(me, null, PERM.TIMEOUT_BAN, curRoles))
      if (!canViewReports) return fail(ws, 'forbidden')
      return tell(ws, { t: 'reports', channel: message.channel, entries: store.roomReports(room?.id ?? '') })
    },
    report_act({ ws, id, me }, message) {
      const one = typeof message.id === 'number' ? store.roomReport(message.id) : null
      if (!one || one.state !== 'open') return fail(ws, 'bad')
      const room = one.room ? store.channel(one.room) : null
      if (one.room && !room) return fail(ws, 'bad')
      const curRoles = store.roles()
      const overrides = room ? store.channelOverrides(room.id) : undefined
      // Acted on by whoever is above who it is about: a report about a mod is the owner's, one about the owner nobody's
      // here (the grave ones reach the team).
      const target = place.members.roleOf(one.target)
      const roomCaps = room ? place.rights.channelCaps(id, room, { member: me, roles: curRoles, overrides }) : null
      const canActHere = room
        ? (place.rights.leadsHere(room, me) || Boolean(roomCaps?.moderate || roomCaps?.deleteOthersMsg))
        : (place.rights.leadsHere(null, me)
          || canIn(me, null, PERM.MANAGE_MESSAGES, curRoles)
          || canIn(me, null, PERM.TIMEOUT, curRoles)
          || canIn(me, null, PERM.TIMEOUT_BAN, curRoles))
      if (target ? !outranks(room, me, target, curRoles) : !canActHere) return fail(ws, 'forbidden')
      // Never on a room one does not see into: the staff above its maker stay out of a locked one.
      if (room && !canActHere) return fail(ws, 'forbidden')
      if (message.act === 'delete') {
        if (!canIn(me, room, PERM.MANAGE_MESSAGES, curRoles, overrides)) return fail(ws, 'forbidden')
        const said = one.message ? store.message(one.message) : null
        if (!one.message) return fail(ws, 'bad')
        if (said) {
          const guard = place.moderation.guardAntiNuke(me, 'msg_delete', { count: 1 })
          if (!guard.ok) return tell(ws, { t: 'error', code: 'slow_down', wait: guard.wait })
          const wasPinned = !!room?.pins?.includes(said.id)
          store.unsay(said.id)
          place.rooms.toWhoMay(said.channel, { t: 'unsaid', channel: said.channel, message: said.id })
          if (wasPinned) place.rooms.broadcastChannels()
          place.moderation.logMod(one.room, me, 'delete', target, said.text.slice(0, 120), `report:${one.why}`)
        }
        store.closeRoomReports(one.id, 'deleted', me.id)
      } else if (message.act === 'pause') {
        if (!canIn(me, room, PERM.TIMEOUT, curRoles, overrides)) return fail(ws, 'forbidden')
        if (!target || !isPauseMinutes(message.minutes)) return fail(ws, 'bad')
        const guard = place.moderation.guardAntiNuke(me, 'timeout', { target })
        if (!guard.ok) return tell(ws, { t: 'error', code: 'slow_down', wait: guard.wait })
        place.moderation.pause(one.room, target.id, message.minutes * 60_000, `report:${one.why}`, me.id)
        place.moderation.logMod(one.room, me, 'pause', target, String(message.minutes), `report:${one.why}`)
        store.closeRoomReports(one.id, 'paused', me.id)
      } else if (message.act === 'dismiss') {
        const canDismiss = canIn(me, room, PERM.MANAGE_MESSAGES, curRoles, overrides)
          || canIn(me, room, PERM.TIMEOUT, curRoles, overrides)
          || canIn(me, room, PERM.TIMEOUT_BAN, curRoles, overrides)
        if (!canDismiss) return fail(ws, 'forbidden')
        place.moderation.logMod(one.room, me, 'report-dismiss', target, undefined, one.why)
        store.closeRoomReports(one.id, 'dismissed', me.id)
      } else return fail(ws, 'bad')
      place.rooms.broadcastChannels()
      // To all who lead there, the one who acted included.
      return place.moderation.pushReports(one.room)
    },
    moderate({ ws, id, me }, message) {
      const target = typeof message.member === 'string' ? place.members.roleOf(message.member) : null
      if (!target) return fail(ws, 'bad')
      const curRolesMod = store.roles()
      const pCaps = place.rights.placeCaps(id, me, curRolesMod)
      if (message.op === 'transfer') {
        // Only the place's real owner on a non-shared server may transfer ownership, never to a guest/bot/banned/left/barred user.
        const myAcc = store.accountOfMember(id)
        if (!pCaps.transferServer || target.id === id || target.left || target.banned || target.id.startsWith('bot:') || target.id.startsWith('hook:')) return fail(ws, 'forbidden')
        const targetAcc = store.accountOfMember(target.id)
        if (!targetAcc || targetAcc === SUPPORT_BOT_ID || targetAcc.startsWith('bot:') || targetAcc.startsWith('pseudo:')) return fail(ws, 'forbidden')
        if (myAcc && targetAcc === myAcc) return fail(ws, 'forbidden')
        if (given.barred(targetAcc)) return fail(ws, 'forbidden')
        const beforeAccess = place.reads.captureReadableText([target.id])
        if (!store.transferOwnership(me.id, target.id, targetAcc)) return fail(ws, 'forbidden')
        place.reads.baselineNewlyReadable(beforeAccess)
        if (targetAcc) given.onCame?.(targetAcc)
        given.onCardChanged?.(true)
        place.moderation.logMod('', me, 'transfer', target)
        place.members.announce(me.id)
        place.members.announce(target.id)
        place.rights.changed({ memberIds: new Set([me.id, target.id]) })
        return
      }
      if (message.op === 'ban-note') {
        if (!target.banned) return fail(ws, 'bad')
        if (!pCaps.banMembers && !pCaps.removeMembers) return fail(ws, 'forbidden')
        const rawNote = typeof message.note === 'string'
          ? message.note.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240)
          : ''
        if (!store.setBanNote(target.id, rawNote || null)) return fail(ws, 'bad')
        place.moderation.logMod('', me, 'ban-note', target, rawNote || undefined)
        place.members.announce(target.id)
        return
      }
      const naming = message.op === 'mod' || message.op === 'unmod'
      if (
        !outranks(null, me, target, curRolesMod)
        || (naming && !pCaps.manageRoles)
        || (!naming && message.op === 'remove' && !pCaps.removeMembers)
        || (!naming && message.op !== 'remove' && !pCaps.banMembers)
      ) return fail(ws, 'forbidden')
      // The Rooftop team is never banned from the hub by its mods: only from /admin, by the team itself.
      // On private user servers (`!given.open`), the server owner keeps full sovereignty and can ban anyone.
      const targetAccount = message.op === 'ban' ? store.accountOfMember(target.id) : null
      if (given.open && targetAccount && given.isStaff?.(targetAccount)) return fail(ws, 'forbidden')
      if (naming) {
        const beforeAccess = place.reads.captureReadableText([target.id])
        store.setMod(target.id, message.op === 'mod')
        place.reads.baselineNewlyReadable(beforeAccess)
      }
      else if (message.op === 'unban') {
        if (!mayLift(null, me, store.bannedBy(target.id)) && !canIn(me, null, PERM.TIMEOUT_BAN, curRolesMod)) return fail(ws, 'forbidden')
        const beforeAccess = place.reads.captureReadableText([target.id])
        store.setBanned(target.id, false)
        place.reads.baselineNewlyReadable(beforeAccess)
      }
      else if (message.op === 'remove' || message.op === 'ban') {
        const guard = place.moderation.guardAntiNuke(me, 'ban', { target })
        if (!guard.ok) return tell(ws, { t: 'error', code: 'slow_down', wait: guard.wait })
        if (message.op === 'ban') store.setBanned(target.id, true, me.id)
        else store.setLeft(target.id, true)
        place.e2ee.reconcileChannelAccess({ memberIds: new Set([target.id]) })
        const prevVoice = voices.get(target.id)?.channel
        place.moderation.announceSanction(message.op === 'ban' ? 'ban' : 'kick', target.id, prevVoice, me.id)
        place.voice.putOut(target.id, message.op === 'ban' ? 'banned' : 'removed')
      } else return fail(ws, 'bad')
      place.moderation.logMod('', me, message.op, target)
      place.members.announce(target.id)
      if (naming) place.rights.changed({ memberIds: new Set([target.id]) })
    },
    move({ ws, me }, message) {
      const target = typeof message.member === 'string' ? place.members.roleOf(message.member) : null
      const dest = store.channel(message.channel)
      if (!target || dest?.kind !== 'voice') return fail(ws, 'bad')
      // Whoever leads where they go, above them, and above them where they are (honors RBAC v2 roles & MODERATE_VOICE).
      const from = voices.get(target.id)?.channel
      const fromRoom = from ? store.channel(from) : null
      const curRolesMove = store.roles()
      if (
        !outranks(dest, me, target, curRolesMove)
        || !canIn(me, dest, PERM.MODERATE_VOICE, curRolesMove, store.channelOverrides(dest.id))
        || (fromRoom && (!outranks(fromRoom, me, target, curRolesMove) || !canIn(me, fromRoom, PERM.MODERATE_VOICE, curRolesMove, store.channelOverrides(fromRoom.id))))
      ) return fail(ws, 'forbidden')
      // The call is held on one device, and that device walks: it asks for the pass like any other entry.
      const holder = holders.get(target.id)
      if (holder) {
        if (from && from !== dest.id) {
          place.moderation.logMod(from, me, 'move', target, dest.name)
        }
        tell(holder, { t: 'move', channel: message.channel })
      }
    },
    inspect({ ws, id }, message) {
      const myAccount = store.accountOfMember(id)
      if (!myAccount || !given.isStaff?.(myAccount)) {
        tell(ws, { t: 'staff', staff: false })
        return fail(ws, 'forbidden')
      }
      if (!given.inspectMember) return fail(ws, 'forbidden')
      const target = typeof message.member === 'string' ? store.member(message.member) : null
      if (!target) return fail(ws, 'bad')
      const targetAccount = store.accountOfMember(target.id)
      const dossier = given.inspectMember(myAccount, targetAccount, target)
      if (!dossier) return fail(ws, 'bad')
      tell(ws, { t: 'inspected', info: dossier })
    },
  } satisfies Partial<Handlers>
}
