import { dirname, join } from 'node:path'
import type { ServerWebSocket } from 'bun'
import { channelMlsScope, scopeMatchesTail, type E2eeClientOp } from '../../shared/e2ee'
import { openE2eeStore } from '../crypto/e2ee-store'
import type { Place, Session } from './types'

/**
 * Persistent post-quantum E2EE Delivery Service for opt-in Encrypted Private Channels on a Place server.
 * Zero external dependencies: embedded in `rooftop.db` with `withVault: false` (key vaults live on Home).
 */
export const openPlaceE2ee = (place: Place) => {
  const { given, store, sockets, tell } = place

  const staticOrigin = ((): string | undefined => {
    const addr = given.address?.trim()
    if (!addr) return undefined
    const normalized = addr.includes('://') ? addr : `https://${addr}`
    try {
      const parsed = new URL(normalized)
      const host = parsed.hostname.toLowerCase()
      const isLocalDevHost =
        host === 'localhost'
        || host === '127.0.0.1'
        || host.endsWith('.localhost')
        || host.endsWith('.test')
      return isLocalDevHost ? undefined : parsed.origin
    } catch {
      return undefined
    }
  })()

  const expectedOriginFor = (ws: ServerWebSocket<Session>): string | undefined =>
    staticOrigin ?? (ws.data.origin || undefined)

  const isAuthorizedChannelMember = (memberId: string, channelId: string): boolean => {
    const member = store.member(memberId)
    return Boolean(member && !member.banned && !member.left && place.rights.mayIn(memberId, channelId))
  }

  const dbFile = (store.db as unknown as { filename?: string }).filename
  const ktKeyPath = dbFile && dbFile !== ':memory:' ? join(dirname(dbFile), 'place.kt.key') : undefined

  const e2eeStore = openE2eeStore<ServerWebSocket<Session>>({
    db: store.db,
    withVault: false,
    ...(ktKeyPath ? { ktKeyPath } : {}),
    originOf: (ws) => expectedOriginFor(ws),
    authorizeKtOwner(_ws, callerMemberId, targetOwner) {
      if (targetOwner === callerMemberId) return true
      const caller = store.member(callerMemberId)
      const target = store.member(targetOwner)
      return Boolean(caller && !caller.banned && !caller.left && target && !target.banned && !target.left)
    },
    deviceOf: (ws) => ws.data.e2eeDeviceId ?? null,
    onDevicePublished(ws, deviceId) {
      ws.data.e2eeDeviceId = deviceId
      // Replay any durable pending MLS revocations for encrypted channels this member is authorized to access.
      const memberId = ws.data.id
      if (!memberId) return
      const pending = e2eeStore.allPendingRevocations()
      for (const { scope, ownerId, deviceId: revDev, reason } of pending) {
        const ch = store.channels().find((c) => c.kind === 'text' && c.encrypted && scopeMatchesTail(scope, 'rooftop-ch-v1', c.id))
        if (!ch) {
          // Prune orphaned pending revocation rows belonging to deleted/non-encrypted channels.
          e2eeStore.clearPendingRevocation(scope, ownerId, revDev)
          continue
        }
        // Clear stale whole-member revocations ONLY when the member is active (!banned && !left) AND authorized again.
        if (reason === 'revoke' && revDev === '*' && isAuthorizedChannelMember(ownerId, ch.id)) {
          e2eeStore.clearPendingRevocation(scope, ownerId, '*')
          continue
        }
        if (ownerId === memberId && revDev === deviceId) continue
        if (isAuthorizedChannelMember(memberId, ch.id)) {
          if (reason === 'rejoin') {
            tell(ws, { t: 'e2ee', op: 'rejoin_requested', scope, target: ch.id, ownerId, deviceId: revDev })
          } else {
            tell(ws, { t: 'e2ee', op: 'device_revoked', ownerId, deviceId: revDev, scope })
          }
        }
      }
    },
    onDeviceRevoked(memberId, deviceId) {
      for (const sock of sockets.get(memberId) ?? []) {
        if (sock.data.e2eeDeviceId === deviceId) sock.data.e2eeDeviceId = undefined
      }
    },
    acceptKeyPackages: () => store.channels().some((c) => c.kind === 'text' && c.encrypted),
    authorizeScope(ws, callerMemberId, scope, target) {
      const ch = store.channel(target)
      if (!ch || ch.kind !== 'text' || !ch.encrypted) return null
      if (!place.rights.mayIn(callerMemberId, ch.id)) return null
      const expectedOrigin = expectedOriginFor(ws)
      if (!scopeMatchesTail(scope, 'rooftop-ch-v1', ch.id, expectedOrigin)) return null
      const members = store
        .members()
        .filter((m) => !m.banned && !m.left && place.rights.mayIn(m.id, ch.id))
        .map((m) => m.id)
      if (!members.includes(callerMemberId)) return null
      return {
        members,
        ...(expectedOrigin ? { expectedScope: channelMlsScope(expectedOrigin, ch.id) } : {}),
        authoritativeScope: Boolean(staticOrigin),
        canonicalKey: `ch:${ch.id}`,
        targetFor: () => ch.id,
      }
    },
    sendDirect(ws, op) {
      tell(ws, { t: 'e2ee', ...op })
    },
    sendToOwner(memberId, op) {
      for (const sock of sockets.get(memberId) ?? []) {
        tell(sock, { t: 'e2ee', ...op })
      }
    },
  })

  function handle(ws: ServerWebSocket<Session>, memberId: string, op: E2eeClientOp): void {
    e2eeStore.handle(ws, memberId, op)
  }

  function clearChannel(channelId: string): void {
    e2eeStore.clearScopesMatching((scope) => scopeMatchesTail(scope, 'rooftop-ch-v1', channelId))
  }

  /**
   * Reconcile encrypted channel MLS membership whenever access rights change (key revoke, room ban,
   * role/override edit, server ban or kick): delete revoked members' pending Welcomes and notify
   * remaining authorized members with `device_revoked` (`deviceId: '*'`) so their clients immediately
   * commit cryptographic MLS leaf removal and rotate epoch keys.
   */
  function reconcileChannelAccess(scope?: { channelId?: string; memberIds?: ReadonlySet<string> }): void {
    const encryptedChannels = store.channels().filter((ch) => {
      if (ch.kind !== 'text' || !ch.encrypted) return false
      return !scope?.channelId || ch.id === scope.channelId
    })
    if (!encryptedChannels.length) return
    const allMembers = store.members()
    for (const ch of encryptedChannels) {
      const authorized = new Set(
        allMembers
          .filter((m) => !m.banned && !m.left && place.rights.mayIn(m.id, ch.id))
          .map((m) => m.id),
      )
      const byScope = e2eeStore.ownersInScopes((s) => scopeMatchesTail(s, 'rooftop-ch-v1', ch.id))
      // Clear stale whole-member pending revocations for members who are currently authorized again
      // so a subsequent revoke -> re-grant -> revoke sequence always records and broadcasts cleanly.
      for (const { scope: pendScope, ownerId: pendOwner, deviceId: pendDev } of e2eeStore.allPendingRevocations()) {
        if (pendDev === '*' && scopeMatchesTail(pendScope, 'rooftop-ch-v1', ch.id) && authorized.has(pendOwner)) {
          e2eeStore.clearPendingRevocation(pendScope, pendOwner, '*')
        }
      }
      for (const [mlsScope, owners] of byScope) {
        for (const ownerId of owners) {
          if (authorized.has(ownerId)) continue
          if (scope?.memberIds && !scope.memberIds.has(ownerId)) continue
          e2eeStore.clearMemberWelcomesForScopes((s) => s === mlsScope, ownerId)
          const newlyRecorded = e2eeStore.recordPendingRevocation(mlsScope, ownerId)
          if (!newlyRecorded) continue
          for (const activeMember of authorized) {
            for (const sock of sockets.get(activeMember) ?? []) {
              tell(sock, { t: 'e2ee', op: 'device_revoked', ownerId, deviceId: '*', scope: mlsScope })
            }
          }
        }
      }
    }
  }

  return {
    handle,
    clearChannel,
    reconcileChannelAccess,
    clearOwner: e2eeStore.clearOwner,
    hasDevices: e2eeStore.hasDevices,
    isActiveDevice: e2eeStore.isActiveDevice,
  }
}
