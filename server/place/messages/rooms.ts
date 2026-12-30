import { cleanHex, isChatStyleView } from '../../../shared/profiles'
import {
  cleanTags, cleanTopic, formatSystemEvent, isImageType, isRoomTag, VOICE_BITRATE_MAX, VOICE_BITRATE_MIN,
} from '../../../shared/protocol'
import {
  accessWho, canAdminOwnedRoom, canIn, GUEST_TARGET, highestRolePosition, isPauseMinutes, leads, mayChangeAccess, mayKickInRoom, mayNameRoomMod, outranks, PERM, stepIn, SYSTEM_ROLE_IDS,
} from '../../../shared/roles'
import { same } from '../keys'
import { hasForbiddenIdentityText } from '../../services/safety'
import type { Handlers, Place } from '../types'

/** Rooms: made, closed, transferred, set up, opened with a key, and what is said of them. */
export const roomsMessages = (place: Place) => {
  const { given, store, sockets, voices, tell, fail } = place
  return {
    room({ ws, id, me }, message) {
      const room = store.channel(message.channel)
      const target = typeof message.member === 'string' ? place.members.roleOf(message.member) : null
      if (!room || (room.kind !== 'voice' && room.kind !== 'text') || !target) return fail(ws, 'bad')
      const reason = typeof message.reason === 'string' ? message.reason.trim().slice(0, 240) : ''
      const done = (detail?: string): void => place.moderation.logMod(room.id, me, message.op, target, detail, reason)
      // One room, one owner: the room's maker, Server Owner, or a Place Admin outranking its maker name its mods and transfer it.
      if (message.op === 'mod' || message.op === 'unmod') {
        const curRoles = store.roles()
        const roomOwner = room.owner ? place.members.roleOf(room.owner) : null
        const chCaps = place.rights.channelCaps(id, room, { member: me, roles: curRoles })
        if (!chCaps.manageRoomMods || !mayNameRoomMod(room, me, target, roomOwner, curRoles)) return fail(ws, 'forbidden')
        const beforeAccess = place.reads.captureReadableText([target.id])
        store.setRoomMod(room.id, target.id, message.op === 'mod')
        place.reads.baselineNewlyReadable(beforeAccess)
        done()
        place.rights.changed({ channelId: room.id, memberIds: new Set([target.id]) })
        return
      }
      if (message.op === 'transfer') {
        const curRoles = store.roles()
        const roomOwner = room.owner ? place.members.roleOf(room.owner) : null
        const canSee = room.owner === id || place.rights.mayIn(id, room.id)
        if (!canSee || !canAdminOwnedRoom(room, me, roomOwner, curRoles) || target.id === id || stepIn(room, target) === 'guest' || store.isRoomBanned(room.id, target.id)) return fail(ws, 'forbidden')
        const prevOwner = room.owner
        const beforeAccess = place.reads.captureReadableText([target.id])
        store.setRoomOwner(room.id, target.id)
        store.setRoomMod(room.id, target.id, false)
        if (prevOwner && prevOwner !== target.id) store.setRoomMod(room.id, prevOwner, true)
        place.reads.baselineNewlyReadable(beforeAccess)
        done()
        place.rights.changed({ channelId: room.id })
        return
      }
      if (message.op === 'kick') {
        if (target.id === id) return fail(ws, 'bad')
        const curRolesKick = store.roles()
        const kickOverrides = store.channelOverrides(room.id)
        const isModKick = !store.isRoomBanned(room.id, id)
          && outranks(room, me, target, curRolesKick)
          && canIn(me, room, PERM.MODERATE_VOICE, curRolesKick, kickOverrides)
        if (!isModKick) {
          const sameVoice = voices.get(id)?.channel === room.id && voices.get(target.id)?.channel === room.id
          if (place.voice.isAfk(room) || !mayKickInRoom(room, me, target, sameVoice, curRolesKick) || store.isRoomBanned(room.id, id) || place.moderation.pausedIn(room.id, id) || place.moderation.isHushed(room.id, id)) {
            return fail(ws, 'forbidden')
          }
          const key = `${room.id}:${id}`
          const now = Date.now()
          const elapsed = now - (place.moderation.kickedAt.get(key) ?? 0)
          if (elapsed < place.moderation.KICK_EVERY) {
            return tell(ws, { t: 'error', code: 'slow_down', wait: Math.max(1, Math.ceil((place.moderation.KICK_EVERY - elapsed) / 1000)), channel: room.id })
          }
          if (place.moderation.kickedAt.size > 10_000) for (const [one, at] of place.moderation.kickedAt) if (now - at >= place.moderation.KICK_EVERY) place.moderation.kickedAt.delete(one)
          place.moderation.kickedAt.set(key, now)
        }
        const wasInRoomVoice = voices.get(target.id)?.channel === room.id
        const targetSockets = sockets.get(target.id)
        if (!wasInRoomVoice && (!targetSockets || targetSockets.size === 0)) return fail(ws, 'bad')
        place.moderation.announceSanction('kick', target.id, wasInRoomVoice ? room.id : undefined, me.id)
        if (wasInRoomVoice) place.voice.leave(target.id, true)
        for (const socket of targetSockets ?? []) {
          tell(socket, { t: 'room_kicked', channel: room.id })
        }
        done()
        place.rooms.broadcastChannels()
        return
      }
      const curRolesMod = store.roles()
      const roomOverrides = store.channelOverrides(room.id)
      const modCaps = place.rights.channelCaps(id, room, { member: me, roles: curRolesMod, overrides: roomOverrides })
      if (!modCaps.moderate || store.isRoomBanned(room.id, id)) return fail(ws, 'forbidden')
      if (message.op === 'unban') {
        const canBanHere = canIn(me, room, PERM.TIMEOUT_BAN, curRolesMod, roomOverrides)
        if (target.id === id || !outranks(room, me, target, curRolesMod) || !canBanHere) return fail(ws, 'forbidden')
        const beforeAccess = place.reads.captureReadableText([target.id])
        store.setRoomBanned(room.id, target.id, false)
        place.reads.baselineNewlyReadable(beforeAccess)
        done()
        place.rooms.broadcastChannels()
        const account = store.accountOfMember(target.id)
        if (account) given.roomBanned?.(account)
        return
      }
      if (!outranks(room, me, target, curRolesMod)) return fail(ws, 'forbidden')
      if (message.op === 'mute') {
        if (!canIn(me, room, PERM.MODERATE_VOICE, curRolesMod, roomOverrides)) return fail(ws, 'forbidden')
        place.moderation.hush(room.id, target.id)
        done()
        return
      }
      if (message.op === 'unmute') {
        if (!canIn(me, room, PERM.MODERATE_VOICE, curRolesMod, roomOverrides)) return fail(ws, 'forbidden')
        if (!place.moderation.unhush(room.id, target.id)) return fail(ws, 'bad')
        done()
        return
      }
      if (message.op === 'deafen') {
        if (!canIn(me, room, PERM.MODERATE_VOICE, curRolesMod, roomOverrides)) return fail(ws, 'forbidden')
        place.moderation.deafenInRoom(room.id, target.id)
        done()
        return
      }
      if (message.op === 'undeafen') {
        if (!canIn(me, room, PERM.MODERATE_VOICE, curRolesMod, roomOverrides)) return fail(ws, 'forbidden')
        if (!place.moderation.undeafenInRoom(room.id, target.id)) return fail(ws, 'bad')
        done()
        return
      }
      if (message.op === 'pause') {
        if (!canIn(me, room, PERM.TIMEOUT, curRolesMod, roomOverrides)) return fail(ws, 'forbidden')
        if (!isPauseMinutes(message.minutes)) return fail(ws, 'bad')
        const guard = place.moderation.guardAntiNuke(me, 'timeout', { target })
        if (!guard.ok) return tell(ws, { t: 'error', code: 'slow_down', wait: guard.wait })
        place.moderation.pause(room.id, target.id, message.minutes * 60_000, reason, me.id)
        done(String(message.minutes))
        return
      }
      if (message.op === 'unpause') {
        if (!canIn(me, room, PERM.TIMEOUT, curRolesMod, roomOverrides)) return fail(ws, 'forbidden')
        const canLiftPlacePause = leads(null, me) || canIn(me, null, PERM.TIMEOUT, curRolesMod)
        if (!place.moderation.liftPause(room.id, target.id, canLiftPlacePause)) return fail(ws, 'bad')
        done()
        return
      }
      if (message.op === 'ban') {
        if (!canIn(me, room, PERM.TIMEOUT_BAN, curRolesMod, roomOverrides)) return fail(ws, 'forbidden')
        const guard = place.moderation.guardAntiNuke(me, 'ban', { target })
        if (!guard.ok) return tell(ws, { t: 'error', code: 'slow_down', wait: guard.wait })
        store.setRoomBanned(room.id, target.id, true, me.id)
        // Ban and wipe: what they wrote in the room's text in the last 24 h goes with them.
        let wiped = 0
        const text = message.purge === true && room.kind === 'text' ? room : null
        if (text) {
          for (const said of store.saidSince(text.id, target.id, Date.now() - 86_400_000)) {
            store.unsay(said)
            place.rooms.toWhoMay(text.id, { t: 'unsaid', channel: text.id, message: said })
            wiped += 1
          }
        }
        const wasInRoomVoice = voices.get(target.id)?.channel === room.id
        place.moderation.announceSanction('ban', target.id, wasInRoomVoice ? room.id : undefined, me.id)
        if (wasInRoomVoice) {
          place.voice.leave(target.id, true)
        }
        for (const socket of sockets.get(target.id) ?? []) {
          tell(socket, { t: 'room_kicked', channel: room.id, banned: true as const })
        }
        done(wiped ? String(wiped) : undefined)
        place.e2ee.reconcileChannelAccess({ channelId: room.id, memberIds: new Set([target.id]) })
        place.rooms.broadcastChannels()
        const account = store.accountOfMember(target.id)
        if (account) given.roomBanned?.(account)
        return
      }
      return fail(ws, 'bad')
    },
    roomcfg({ ws, id, me, ownsOrAdmin }, message) {
      if (place.roleRooms && (message.rotateKey || message.grant !== undefined || message.revoke !== undefined || message.closed !== undefined)) return fail(ws, 'forbidden')
      const room = store.channel(message.channel)
      if (!room || (room.kind !== 'voice' && room.kind !== 'text')) return fail(ws, 'bad')
      const isAfkVoice = room.kind === 'voice' && place.voice.isAfk(room)
      const imageOnly = message.image !== undefined
        && message.closed === undefined && message.noGuests === undefined && !message.rotateKey
        && message.grant === undefined && message.revoke === undefined && message.readonly === undefined
        && message.noInvite === undefined && message.muteOnJoin === undefined && message.micLocked === undefined && message.modKickOnly === undefined
        && message.bitrate === undefined && message.stylePolicy === undefined && message.tag === undefined
        && message.tags === undefined && message.pin === undefined && message.unpin === undefined
        && message.banner === undefined && message.bg === undefined
      if (isAfkVoice && !imageOnly) return fail(ws, 'bad')
      const curRoles = store.roles()
      const overrides = store.channelOverrides(room.id)
      const chCaps = place.rights.channelCaps(id, room, { member: me, roles: curRoles, overrides })
      const pinOnly = (message.pin !== undefined || message.unpin !== undefined)
        && message.closed === undefined && message.noGuests === undefined && !message.rotateKey
        && message.grant === undefined && message.revoke === undefined && message.readonly === undefined
        && message.noInvite === undefined && message.muteOnJoin === undefined && message.micLocked === undefined && message.modKickOnly === undefined
        && message.bitrate === undefined && message.stylePolicy === undefined && message.tag === undefined
        && message.tags === undefined && message.image === undefined && message.banner === undefined && message.bg === undefined
      if (pinOnly && room.kind !== 'text') return fail(ws, 'bad')
      const canEditAfkImage = isAfkVoice && (chCaps.moderate || (!room.owner && place.rights.placeCaps(id, me, curRoles).manageChannels))
      if (pinOnly ? !chCaps.pinMessages : isAfkVoice ? !canEditAfkImage : !chCaps.edit) return fail(ws, 'forbidden')
      const roomOwner = room.owner ? place.members.roleOf(room.owner) : null
      const adminRoom = canAdminOwnedRoom(room, me, roomOwner, curRoles)
      // An app from before « Accès »: « no guests » is the guests' line « Voir », for the owner or the admins.
      if (message.noGuests !== undefined && !adminRoom) return fail(ws, 'forbidden')
      // A key given, taken back or changed: R1 (`mayChangeAccess`), never from someone level with or above oneself.
      const asSeen = { ...room, overrides }
      const keyRank = (memberId: string): number => { const one = place.members.roleOf(memberId); return one ? highestRolePosition(one, curRoles) : -Infinity }
      if (message.rotateKey && !chCaps.changeAccessMode) return fail(ws, 'forbidden')
      // Given by one's real rank: to someone strictly below oneself; to oneself only by the room's maker, or
      // by the owner or an admin on a room nobody made.
      if (typeof message.grant === 'string' && message.grant && (message.grant === me.id ? !(room.owner ? room.owner === me.id : ownsOrAdmin(room)) : !mayChangeAccess(me, asSeen, curRoles, { kind: 'key', rank: keyRank(message.grant) }))) return fail(ws, 'forbidden')
      if (typeof message.revoke === 'string' && message.revoke && !mayChangeAccess(me, asSeen, curRoles, { kind: 'key', rank: message.revoke === me.id ? Infinity : keyRank(message.revoke) })) return fail(ws, 'forbidden')
      if (message.closed !== undefined && (!chCaps.changeAccessMode || (message.closed && !chCaps.lockWithKey))) return fail(ws, 'forbidden')
      // An old app's « only the mods write »: a choice of the room's owner or the place's admins, like who comes in (R1).
      if (message.readonly !== undefined && !adminRoom) return fail(ws, 'forbidden')
      // Its picture, as a member's photo: one of the server's pictures, never another file. The one it had goes when nothing shows it.
      const image = message.image === undefined || message.image === null ? null : store.file(String(message.image))
      if (message.image !== undefined && message.image !== null && (!image || !isImageType(image.type))) return fail(ws, 'bad')
      const banner = message.banner === undefined || message.banner === null ? null : store.file(String(message.banner))
      if (message.banner !== undefined && message.banner !== null && (!banner || !isImageType(banner.type))) return fail(ws, 'bad')
      if (message.bg !== undefined && message.bg !== null && !cleanHex(message.bg)) return fail(ws, 'bad')
      if (message.image !== undefined) {
        store.setImage(room.id, image?.id ?? null)
        if (room.image && room.image !== image?.id) place.rooms.letGo(room.image)
      }
      if (message.banner !== undefined) {
        store.setRoomBanner(room.id, banner?.id ?? null)
        if (room.banner && room.banner !== banner?.id) place.rooms.letGo(room.banner)
      }
      if (message.bg !== undefined) {
        store.setRoomBg(room.id, message.bg === null ? null : cleanHex(message.bg) ?? null)
      }
      // An app from before « Accès »: its « Privé » is the key, its « Public » everyone (M1, as the tab sets it).
      if (message.closed !== undefined && place.rights.setWho(room, message.closed ? 'key' : 'all', me) === 'forbidden') return fail(ws, 'forbidden')
      if (message.noGuests !== undefined) {
        const view = PERM.VIEW_CHANNEL
        const cur = store.channelOverrides(room.id).find((o) => o.targetKind === 'role' && o.targetId === GUEST_TARGET)
        const allow = (cur?.allow ?? 0) & ~view
        const deny = ((cur?.deny ?? 0) & ~view) | (message.noGuests ? view : 0)
        if (!allow && !deny) store.clearChannelOverride(room.id, 'role', GUEST_TARGET)
        else store.setChannelOverride(room.id, 'role', GUEST_TARGET, allow, deny)
        place.moderation.logMod(room.id, me, 'role-override', null, `role:${GUEST_TARGET}`)
        place.rights.changed({ channelId: room.id })
      }
      if (message.rotateKey) {
        store.rotateRoomKey(room.id)
        place.moderation.logMod(room.id, me, 'rotate-key')
      }
      if (typeof message.grant === 'string' && message.grant) {
        const target = store.member(message.grant)
        if (!target || store.isRoomBanned(room.id, target.id)) return fail(ws, 'bad')
        store.grantRoomKey(room.id, target.id)
        place.moderation.logMod(room.id, me, 'let', target)
        // Reveal current voice occupants of this private room to the newly admitted member.
        for (const [mId, voice] of voices) {
          if (voice.channel === room.id) {
            const mRow = store.member(mId)
            if (mRow) {
              const viewerStaff = place.members.isViewerStaff(target.id)
              for (const s of sockets.get(target.id) ?? []) tell(s, { t: 'member', member: place.members.memberOf(mRow, target.id, undefined, viewerStaff) })
            }
          }
        }
      }
      if (typeof message.revoke === 'string' && message.revoke) {
        const target = store.member(message.revoke)
        if (!target || target.id === room.owner) return fail(ws, 'bad')
        store.revokeRoomKey(room.id, target.id)
        place.moderation.logMod(room.id, me, 'revoke', target)
        place.rights.changed({ channelId: room.id, memberIds: new Set([target.id]) })
      }
      if (message.readonly !== undefined) {
        const ro = !!message.readonly
        store.setReadonly(room.id, ro)
        if (!ro) {
          const curMemOv = store.channelOverrides(room.id).find((o) => o.targetKind === 'role' && o.targetId === SYSTEM_ROLE_IDS.MEMBER)
          if (curMemOv && (curMemOv.deny & PERM.SEND_MESSAGES) !== 0) {
            const nextDeny = curMemOv.deny & ~PERM.SEND_MESSAGES
            if (curMemOv.allow === 0 && nextDeny === 0) store.clearChannelOverride(room.id, 'role', SYSTEM_ROLE_IDS.MEMBER)
            else store.setChannelOverride(room.id, 'role', SYSTEM_ROLE_IDS.MEMBER, curMemOv.allow, nextDeny)
          }
        }
      }
      if (message.noInvite !== undefined) store.setNoInvite(room.id, !!message.noInvite)
      if (message.muteOnJoin !== undefined) store.setMuteOnJoin(room.id, !!message.muteOnJoin)
      if (message.micLocked !== undefined && room.kind === 'voice') {
        const locked = !!message.micLocked
        store.setMicLocked(room.id, locked)
        if (locked) store.setMuteOnJoin(room.id, true)
        place.moderation.logMod(room.id, me, locked ? 'mic-lock' : 'mic-unlock')
        for (const [mid, seat] of voices) {
          if (seat.channel !== room.id) continue
          if (locked && !seat.muted) {
            voices.set(mid, { ...seat, muted: true })
            place.members.announce(mid)
          }
          place.media.speak(room.id, mid, place.voice.speaksIn(room.id, mid), place.voice.streamsIn(room.id, mid))
        }
      }
      if (message.modKickOnly !== undefined) {
        store.setModKickOnly(room.id, !!message.modKickOnly)
        place.moderation.logMod(room.id, me, message.modKickOnly ? 'kick-mods' : 'kick-open')
      }
      if (message.bitrate !== undefined) {
        if (typeof message.bitrate !== 'number' || !Number.isFinite(message.bitrate)) return fail(ws, 'bad')
        const br = Math.max(VOICE_BITRATE_MIN, Math.min(VOICE_BITRATE_MAX, Math.round(message.bitrate)))
        store.setBitrate(room.id, br)
        place.moderation.logMod(room.id, me, 'bitrate', null, String(br))
      }
      if (message.stylePolicy !== undefined && isChatStyleView(message.stylePolicy)) store.setStylePolicy(room.id, message.stylePolicy)
      if (message.tag !== undefined) store.setTag(room.id, isRoomTag(message.tag) ? message.tag : '')
      if (message.tags !== undefined) store.setRoomTags(room.id, cleanTags(message.tags))
      // A pin added (it comes first), one taken off, or `pin: null`: the latest one taken off, as before there were more.
      if (message.pin !== undefined) {
        if (message.pin === null) { if (room.pinnedMsg) store.removePin(room.id, room.pinnedMsg) }
        else {
          const msg = typeof message.pin === 'number' ? store.message(message.pin) : null
          if (room.kind !== 'text' || !msg || msg.channel !== room.id || msg.event) return fail(ws, 'bad')
          const already = !!room.pins?.includes(msg.id)
          if (!store.addPin(room.id, msg.id)) return fail(ws, 'pins_max')
          // Written in the text: « X pinned a message », its reply leading to the line pinned.
          if (!already) {
            const who = me.name || me.handle || ''
            const line = store.write(room.id, me.id, formatSystemEvent({ kind: 'pin', target: who }, 'fr'), [], msg.id, { event: { kind: 'pin', target: who } })
            place.rooms.toWhoMay(room.id, { t: 'message', message: line }, me.id)
            given.onTelemetry?.('feat_pins', 'room')
          }
        }
      }
      if (typeof message.unpin === 'number') store.removePin(room.id, message.unpin)
      place.rooms.broadcastChannels()
    },
    room_unlock({ ws, id, me }, message) {
      if (place.roleRooms) return fail(ws, 'forbidden')
      const room = store.channel(String(message.channel ?? ''))
      if (!room || (room.kind !== 'voice' && room.kind !== 'text')) return fail(ws, 'bad')
      if (room.bans?.includes(id)) return fail(ws, 'banned_room')
      // Its key opens it (M1), whoever had it before on « Rôles choisis » included; anything else is its own « Voir ».
      if (!place.rights.enters(room, me)) {
        if (accessWho(room) !== 'key') return fail(ws, place.rights.keptOut(id, room.id))
        const provided = String(message.key ?? '')
        if (!room.inviteCode || !same(provided, room.inviteCode)) return fail(ws, 'private_room')
        // Someone unticked by name stays out, key or not: neither « unlocked » nor who is inside.
        const keyed = store.channel(room.id)
        if (!keyed || !place.rights.enters({ ...keyed, keys: [...(keyed.keys ?? []), id] }, me)) return fail(ws, 'private_room')
        store.grantRoomKey(room.id, id)
      }
      place.rooms.recordRoomVisit(room.id, id, false)
      place.rooms.broadcastChannels()
      for (const [mId, voice] of voices) {
        if (voice.channel === room.id) {
          const mRow = store.member(mId)
          if (mRow) {
            const viewerStaff = place.members.isViewerStaff(id)
            for (const s of sockets.get(id) ?? []) tell(s, { t: 'member', member: place.members.memberOf(mRow, id, undefined, viewerStaff) })
          }
        }
      }
      tell(ws, { t: 'room_unlocked', channel: room.id })
    },
    // IRC's /topic: anyone signed-in inside the room (or whoever may edit it via `channelCaps.edit`) says what is going on right now.
    topic({ ws, id, me }, message) {
      const room = store.channel(message.channel)
      if (!room || (room.kind !== 'voice' && room.kind !== 'text') || (room.kind === 'voice' && place.voice.isAfk(room))) return fail(ws, 'bad')
      const chCaps = place.rights.channelCaps(id, room, { member: me })
      const inside = room.kind === 'voice' && voices.get(id)?.channel === room.id && stepIn(room, me) !== 'guest' && place.rights.mayIn(id, room.id)
      if (!chCaps.edit && !inside) return fail(ws, 'forbidden')
      const nextTopic = cleanTopic(message.topic)
      if (nextTopic && hasForbiddenIdentityText(nextTopic)) return fail(ws, 'bad')
      store.setTopic(room.id, nextTopic)
      place.rooms.broadcastChannels()
    },
  } satisfies Partial<Handlers>
}
