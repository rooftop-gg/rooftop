import {
  ACCESS_PERMS, accessCell, accessWho, canIn, canManageRole, cleanRoleBadge, cleanRoleColor, cleanRoleName, GUEST_TARGET, highestRolePosition, isAccessWho,
  mayChangeAccess, PERM, PERM_ALL, PERM_ALL_CHANNEL, SERVER_PERM_BITS, SYSTEM_ROLE_IDS,
} from '../../../shared/roles'
import type { Handlers, Place } from '../types'

/** The place's roles: made, changed, ordered, given. */
export const rolesMessages = (place: Place) => {
  const { given, store, tell, fail } = place
  /** Preserve bit 13 (`TIMEOUT`) for legacy clients that omit `permsV2`: sync with bit 11 if bit 11 changed, else keep existing bit 13. */
  const syncLegacyTimeoutBit = (prevMask: number, nextMask: number): number => {
    const hadBan = (prevMask & PERM.TIMEOUT_BAN) !== 0
    const nextBan = (nextMask & PERM.TIMEOUT_BAN) !== 0
    if (hadBan !== nextBan) {
      return nextBan ? (nextMask | PERM.TIMEOUT) : (nextMask & ~PERM.TIMEOUT)
    }
    return (nextMask & ~PERM.TIMEOUT) | (prevMask & PERM.TIMEOUT)
  }
  return {
    role({ ws, id, me, placeOwner, placeAdmin }, message) {
      const curRoles = store.roles()
      const isOwnerActor = placeOwner
      const canRoles = place.rights.placeCaps(id, me, curRoles).manageRoles
      const actorMask = (): number => {
        if (isOwnerActor || placeAdmin) return PERM_ALL
        let m = 0
        for (const bit of SERVER_PERM_BITS) if (canIn(me, null, bit, curRoles)) m |= bit
        return m
      }
      if (message.op === 'create') {
        if (!canRoles) return fail(ws, 'forbidden')
        const name = cleanRoleName(message.name)
        if (!name) return fail(ws, 'bad')
        const color = cleanRoleColor(message.color)
        const badge = cleanRoleBadge(message.badge ?? '')
        let rawPerms = typeof message.perms === 'number' && Number.isFinite(message.perms) ? (Math.trunc(message.perms) & PERM_ALL) : undefined
        if (rawPerms !== undefined && message.permsV2 !== true && (rawPerms & PERM.TIMEOUT_BAN) !== 0) {
          rawPerms |= PERM.TIMEOUT
        }
        const perms = rawPerms === undefined ? undefined : (isOwnerActor ? rawPerms : rawPerms & actorMask())
        const created = store.createRole({ name, color, badge, hoist: Boolean(message.hoist), ...(perms !== undefined ? { perms } : {}) })
        if (created === 'bad' || created === 'roles_max') return fail(ws, created)
        place.moderation.logMod('', me, 'role-create', null, created.name)
        given.onTelemetry?.('ux_roles', 'role_create')
        place.rooms.broadcastRoles()
        return
      }
      if (message.op === 'update') {
        const target = typeof message.id === 'string' ? store.role(message.id) : null
        if (!target) return fail(ws, 'bad')
        if (!canManageRole(me, target, curRoles)) return fail(ws, 'forbidden')
        let nextPerms: number | undefined
        if (message.perms !== undefined) {
          if (typeof message.perms !== 'number' || !Number.isFinite(message.perms)) return fail(ws, 'bad')
          let masked = Math.trunc(message.perms) & PERM_ALL
          if (message.permsV2 !== true) {
            masked = syncLegacyTimeoutBit(target.perms, masked)
          }
          if (!isOwnerActor) {
            const held = actorMask()
            const added = masked & ~target.perms
            if ((added & ~held) !== 0) return fail(ws, 'forbidden')
          }
          if (!isOwnerActor && (target.perms & PERM.MANAGE_ROLES) !== 0 && (masked & PERM.MANAGE_ROLES) === 0) {
            const simulated = curRoles.map((r) => (r.id === target.id ? { ...r, perms: masked } : r))
            if (!canIn(me, null, PERM.MANAGE_ROLES, simulated)) return fail(ws, 'forbidden')
          }
          nextPerms = masked
        }
        const beforeAccess = nextPerms !== undefined
          ? place.reads.captureReadableText(target.isSystem ? undefined : store.membersWithRole(target.id))
          : null
        const updated = store.updateRole(target.id, {
          ...(message.name !== undefined ? { name: cleanRoleName(message.name) } : {}),
          ...(message.color !== undefined ? { color: cleanRoleColor(message.color, target.color) } : {}),
          ...(message.badge !== undefined ? { badge: cleanRoleBadge(message.badge) } : {}),
          ...(message.hoist !== undefined ? { hoist: Boolean(message.hoist) } : {}),
          ...(nextPerms !== undefined ? { perms: nextPerms } : {}),
        })
        if (!updated) return fail(ws, 'bad')
        if (beforeAccess) place.reads.baselineNewlyReadable(beforeAccess)
        place.moderation.logMod('', me, 'role-update', null, updated.name)
        given.onTelemetry?.('ux_roles', 'role_update')
        place.rooms.broadcastRoles()
        if (nextPerms !== undefined) {
          place.rights.changed(target.isSystem ? undefined : { memberIds: new Set(store.membersWithRole(target.id)) })
        }
        return
      }
      if (message.op === 'delete') {
        const target = typeof message.id === 'string' ? store.role(message.id) : null
        if (!target || target.isSystem) return fail(ws, 'bad')
        if (!canManageRole(me, target, curRoles)) return fail(ws, 'forbidden')
        const guard = place.moderation.guardAntiNuke(me, 'role_delete')
        if (!guard.ok) return tell(ws, { t: 'error', code: 'slow_down', wait: guard.wait })
        const affected = store.membersWithRole(target.id)
        const beforeAccess = place.reads.captureReadableText(affected)
        if (!store.deleteRole(target.id)) return fail(ws, 'bad')
        place.reads.baselineNewlyReadable(beforeAccess)
        place.moderation.logMod('', me, 'role-delete', null, target.name)
        given.onTelemetry?.('ux_roles', 'role_delete')
        place.rooms.broadcastRoles()
        for (const mid of affected) place.members.announce(mid)
        place.rights.changed({ memberIds: new Set(affected) })
        return
      }
      if (message.op === 'reorder') {
        if (!canRoles) return fail(ws, 'forbidden')
        if (!Array.isArray(message.ids) || message.ids.some((x) => typeof x !== 'string')) return fail(ws, 'bad')
        const byId = new Map(curRoles.map((r) => [r.id, r]))
        const nextMiddle: string[] = []
        const seen = new Set<string>()
        for (const rid of message.ids) {
          const r = byId.get(rid)
          if (!r || r.id === SYSTEM_ROLE_IDS.OWNER || r.isDefault || seen.has(rid)) continue
          seen.add(rid)
          nextMiddle.push(rid)
        }
        for (const r of curRoles) if (r.id !== SYSTEM_ROLE_IDS.OWNER && !r.isDefault && !seen.has(r.id)) nextMiddle.push(r.id)
        if (!isOwnerActor) {
          const myPos = highestRolePosition(me, curRoles)
          const lockedOrder = curRoles.filter((r) => r.id !== SYSTEM_ROLE_IDS.OWNER && !r.isDefault && r.position >= myPos).map((r) => r.id)
          for (let i = 0; i < lockedOrder.length; i += 1) {
            if (nextMiddle[i] !== lockedOrder[i]) return fail(ws, 'forbidden')
          }
        }
        store.reorderRoles(nextMiddle)
        place.moderation.logMod('', me, 'role-reorder')
        given.onTelemetry?.('ux_roles', 'role_reorder')
        place.rooms.broadcastRoles()
        return
      }
      if (message.op === 'assign') {
        if (!canRoles) return fail(ws, 'forbidden')
        const target = typeof message.member === 'string' ? place.members.roleOf(message.member) : null
        if (!target || target.id.startsWith('bot:') || target.id.startsWith('hook:') || !Array.isArray(message.roleIds) || message.roleIds.some((x) => typeof x !== 'string')) return fail(ws, 'bad')
        if (!isOwnerActor && target.id !== id && highestRolePosition(target, curRoles) >= highestRolePosition(me, curRoles)) {
          return fail(ws, 'forbidden')
        }
        const requested = new Set(message.roleIds)
        const current = new Set(store.memberRoles(target.id))
        if (target.left || target.banned || !target.player) {
          for (const rid of requested) if (!current.has(rid)) return fail(ws, 'bad')
        }
        const next = new Set<string>()
        for (const r of curRoles) {
          if (r.isDefault || r.id === SYSTEM_ROLE_IDS.OWNER) {
            if (current.has(r.id)) next.add(r.id)
            continue
          }
          if (canManageRole(me, r, curRoles)) {
            if (requested.has(r.id)) next.add(r.id)
          } else if (current.has(r.id)) {
            next.add(r.id)
          }
        }
        const nextList = [...next]
        if (!isOwnerActor && !placeAdmin) {
          // Anti-escalation: a non-owner/non-admin role manager cannot grant ANY permission bit
          // (to themselves or to an accomplice) that they do not already hold themselves.
          const after = { ...target, roleIds: nextList, mod: nextList.includes(SYSTEM_ROLE_IDS.MOD) || nextList.includes(SYSTEM_ROLE_IDS.ADMIN) }
          if (target.id === id && !canIn(after, null, PERM.MANAGE_ROLES, curRoles)) return fail(ws, 'forbidden')
          const held = actorMask()
          for (const rid of nextList) {
            if (current.has(rid)) continue
            const addedRole = curRoles.find((r) => r.id === rid)
            if (addedRole && (addedRole.perms & ~held) !== 0) return fail(ws, 'forbidden')
          }
          if (target.id === id) {
            for (const bit of Object.values(PERM)) if (canIn(after, null, bit, curRoles) && !canIn(me, null, bit, curRoles)) return fail(ws, 'forbidden')
            for (const room of store.channels()) {
              const list = store.channelOverrides(room.id)
              const asSeen = { ...room, overrides: list }
              const may = (who: typeof me, bit: number): boolean => (bit === PERM.VIEW_CHANNEL ? place.rights.enters(asSeen, who, curRoles, list) : canIn(who, asSeen, bit, curRoles, list))
              for (const bit of Object.values(PERM)) if ((PERM_ALL_CHANNEL & bit) !== 0 && may(after, bit) && !may(me, bit)) return fail(ws, 'forbidden')
            }
          }
        }
        const beforeAccess = place.reads.captureReadableText([target.id])
        store.setMemberRoles(target.id, nextList)
        if (isOwnerActor) place.moderation.clearAntiNukeFreeze(target.id)
        place.reads.baselineNewlyReadable(beforeAccess)
        place.moderation.logMod('', me, 'role-assign', target, nextList.filter((x) => x !== SYSTEM_ROLE_IDS.OWNER).join(','))
        given.onTelemetry?.('ux_roles', 'role_assign')
        place.members.announce(target.id)
        place.rights.changed({ memberIds: new Set([target.id]) })
        return
      }
      // An app from before « Accès »: its four profiles, for the room's owner or the server's admins as before,
      // said in the new terms: who comes in, and the members' and guests' « Écrire ».
      if (message.op === 'preset') {
        const room = typeof message.channel === 'string' ? store.channel(message.channel) : null
        const preset = message.preset
        if (!room || (room.kind !== 'voice' && room.kind !== 'text') || (room.kind === 'voice' && place.voice.isAfk(room))) return fail(ws, 'bad')
        if (preset !== 'open' && preset !== 'announcements' && preset !== 'private' && preset !== 'calm') return fail(ws, 'bad')
        const chCaps = place.rights.channelCaps(id, room, { member: me, roles: curRoles })
        if (!chCaps.changeAccessMode || (preset === 'private' && !chCaps.lockWithKey)) return fail(ws, 'forbidden')
        const mode = accessWho(room)
        const who = preset === 'private' ? 'key' : preset === 'calm' && mode !== 'key' ? mode : 'all'
        if (place.rights.setWho(room, who, me) === 'forbidden') return fail(ws, 'forbidden')
        const beforeAccess = place.reads.captureReadableText()
        const writes = (roleId: string, refused: boolean): void => {
          const cur = store.channelOverrides(room.id).find((o) => o.targetKind === 'role' && o.targetId === roleId)
          const allow = (cur?.allow ?? 0) & ~PERM.SEND_MESSAGES
          const deny = ((cur?.deny ?? 0) & ~PERM.SEND_MESSAGES) | (refused ? PERM.SEND_MESSAGES : 0)
          if (!allow && !deny) store.clearChannelOverride(room.id, 'role', roleId)
          else store.setChannelOverride(room.id, 'role', roleId, allow, deny)
        }
        store.setReadonly(room.id, false)
        store.setModKickOnly(room.id, preset === 'announcements' || preset === 'calm')
        if (preset === 'open') store.clearChannelOverride(room.id, 'role', SYSTEM_ROLE_IDS.MEMBER)
        else writes(SYSTEM_ROLE_IDS.MEMBER, preset === 'announcements')
        if (preset === 'announcements' || preset === 'open') writes(GUEST_TARGET, preset === 'announcements')
        place.reads.baselineNewlyReadable(beforeAccess)
        place.moderation.logMod(room.id, me, 'access', null, who)
        given.onTelemetry?.('ux_roles', 'room_access')
        place.rights.changed({ channelId: room.id })
        return
      }
      if (message.op === 'access' || message.op === 'cell') {
        const room = typeof message.channel === 'string' ? store.channel(message.channel) : null
        if (!room || (room.kind !== 'voice' && room.kind !== 'text') || (room.kind === 'voice' && place.voice.isAfk(room))) return fail(ws, 'bad')
        const asSeen = { ...room, overrides: store.channelOverrides(room.id) }
        // R1 below: who may change what (`shared/roles.ts` `mayChangeAccess`), the same rule as the site and the desktop app.
        if (message.op === 'access') {
          if (!isAccessWho(message.who)) return fail(ws, 'bad')
          const chCaps = place.rights.channelCaps(id, room, { member: me, roles: curRoles, overrides: asSeen.overrides })
          if (!chCaps.changeAccessMode || (message.who === 'key' && !chCaps.lockWithKey)) return fail(ws, 'forbidden')
          if (place.rights.setWho(room, message.who, me) === 'forbidden') return fail(ws, 'forbidden')
          given.onTelemetry?.('ux_roles', 'room_access')
          return
        }
        const bit = message.perm
        if (!(ACCESS_PERMS as readonly number[]).includes(bit) || typeof message.on !== 'boolean' || typeof message.targetId !== 'string') return fail(ws, 'bad')
        const target = message.targetId
        if (target !== GUEST_TARGET && !store.role(target)) return fail(ws, 'bad')
        if (!mayChangeAccess(me, asSeen, curRoles, { kind: 'bits', target: { role: target }, bits: bit })) return fail(ws, 'forbidden')
        // One bit of a line: allowed, refused, or as the role has it.
        const setBit = (roleId: string, state: 'allow' | 'deny' | 'inherit', which = bit): void => {
          const cur = store.channelOverrides(room.id).find((o) => o.targetKind === 'role' && o.targetId === roleId)
          const allow = ((cur?.allow ?? 0) & ~which) | (state === 'allow' ? which : 0)
          const deny = ((cur?.deny ?? 0) & ~which) | (state === 'deny' ? which : 0)
          if (!allow && !deny) store.clearChannelOverride(room.id, 'role', roleId)
          else store.setChannelOverride(room.id, 'role', roleId, allow, deny)
        }
        const beforeAccess = place.reads.captureReadableText()
        // An announcement room from before the grid: its « only the mods write » becomes the « Écrire » of the lines below
        // the staff (the staff write anyway, M2), each exception it had kept.
        if (bit === PERM.SEND_MESSAGES && room.readonly) {
          store.setReadonly(room.id, false)
          for (const line of [SYSTEM_ROLE_IDS.MEMBER, GUEST_TARGET]) {
            const said = store.channelOverrides(room.id).find((o) => o.targetKind === 'role' && o.targetId === line)
            if (!said || ((said.allow | said.deny) & PERM.SEND_MESSAGES) === 0) setBit(line, 'deny', PERM.SEND_MESSAGES)
          }
        }
        setBit(target, 'inherit')
        const fresh = store.channel(room.id)!
        const asItComes = accessCell({ ...fresh, overrides: store.channelOverrides(room.id) }, store.roles(), target, bit)
        if (asItComes !== message.on) setBit(target, message.on ? 'allow' : 'deny')
        place.moderation.logMod(room.id, me, 'role-override', null, `role:${target}`)
        given.onTelemetry?.('ux_roles', 'room_cell')
        place.reads.baselineNewlyReadable(beforeAccess)
        place.rights.changed({ channelId: room.id })
        return
      }
      if (message.op === 'override' || message.op === 'override_clear') {
        const room = typeof message.channel === 'string' ? store.channel(message.channel) : null
        if (!room || (room.kind !== 'voice' && room.kind !== 'text') || (room.kind === 'voice' && place.voice.isAfk(room))) return fail(ws, 'bad')
        if (message.targetKind !== 'role' && message.targetKind !== 'member') return fail(ws, 'bad')
        if (typeof message.targetId !== 'string' || !message.targetId) return fail(ws, 'bad')
        let targetSpec: { role: string } | { rank: number }
        if (message.targetKind === 'role') {
          if (message.targetId === SYSTEM_ROLE_IDS.OWNER || (message.targetId !== GUEST_TARGET && !store.role(message.targetId))) return fail(ws, 'bad')
          targetSpec = { role: message.targetId }
        } else {
          const targetMem = place.members.roleOf(message.targetId)
          if (!targetMem) return fail(ws, 'bad')
          if (room.owner && targetMem.id === room.owner) return fail(ws, 'forbidden')
          targetSpec = { rank: targetMem.id === id ? Infinity : highestRolePosition(targetMem, curRoles) }
        }
        // R1: every bit it touches, set or cleared, one the author holds there, on a line strictly below theirs.
        const cur = store.channelOverrides(room.id).find((o) => o.targetKind === message.targetKind && o.targetId === message.targetId)
        let nextAllow = message.op === 'override' && typeof message.allow === 'number' ? (Math.trunc(message.allow) & PERM_ALL_CHANNEL) : 0
        let nextDeny = message.op === 'override' && typeof message.deny === 'number' ? (Math.trunc(message.deny) & PERM_ALL_CHANNEL) : 0
        if (message.op === 'override' && message.permsV2 !== true) {
          nextAllow = syncLegacyTimeoutBit(cur?.allow ?? 0, nextAllow)
          nextDeny = syncLegacyTimeoutBit(cur?.deny ?? 0, nextDeny)
          nextAllow &= ~nextDeny
        }
        const touched = ((cur?.allow ?? 0) ^ nextAllow) | ((cur?.deny ?? 0) ^ nextDeny)
        // Nothing it would change: nothing done, nothing written down.
        if (!touched) return
        if (!mayChangeAccess(me, { ...room, overrides: store.channelOverrides(room.id) }, curRoles, { kind: 'bits', target: targetSpec, bits: touched })) return fail(ws, 'forbidden')
        const beforeAccess = place.reads.captureReadableText(message.targetKind === 'member' ? [message.targetId] : undefined)
        if (message.op === 'override_clear') {
          store.clearChannelOverride(room.id, message.targetKind, message.targetId)
          place.moderation.logMod(room.id, me, 'role-override-clear', null, `${message.targetKind}:${message.targetId}`)
          given.onTelemetry?.('ux_roles', 'role_clear')
        } else {
          store.setChannelOverride(room.id, message.targetKind, message.targetId, nextAllow, nextDeny)
          place.moderation.logMod(room.id, me, 'role-override', null, `${message.targetKind}:${message.targetId}`)
          given.onTelemetry?.('ux_roles', 'role_override')
        }
        place.reads.baselineNewlyReadable(beforeAccess)
        place.rights.changed({ channelId: room.id })
        return
      }
      return fail(ws, 'bad')
    },
  } satisfies Partial<Handlers>
}
