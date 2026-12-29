import { join } from 'node:path'
import type { ServerWebSocket } from 'bun'
import { canonicalDmConvKey, dmMlsScope, scopeMatchesTail, type E2eeClientOp } from '../../shared/e2ee'
import { isGroupId, SUPPORT_BOT_ID } from '../../shared/home'
import { openE2eeStore } from '../crypto/e2ee-store'
import type { Home, HomeSession } from './types'

function extractDmTail(scope: string): string | null {
  const lead = 'rooftop-dm-v1:'
  if (!scope.startsWith(lead)) return null
  const afterLead = scope.slice(lead.length)
  const colonIdx = afterLead.indexOf(':')
  if (colonIdx <= 0) return null
  const originBytes = Number(afterLead.slice(0, colonIdx))
  if (!Number.isSafeInteger(originBytes) || originBytes <= 0 || originBytes > 256) return null
  const buf = new TextEncoder().encode(afterLead.slice(colonIdx + 1))
  if (buf.length < originBytes + 2 || buf[originBytes] !== 0x3a) return null
  return new TextDecoder().decode(buf.subarray(originBytes + 1))
}

function is1on1DmScopeForAccount(scope: string, account: string): boolean {
  const tail = extractDmTail(scope)
  if (!tail || tail.startsWith('g:')) return false
  const parts = tail.split(':')
  return parts.length === 2 && (parts[0] === account || parts[1] === account)
}

/** Persistent post-quantum E2EE messaging Delivery Service & opaque Account Key Vault on Home. */
export const openHomeE2ee = (home: Home) => {
  const { db, sockets, tell, tellAll } = home

  const expectedOriginFor = (ws: ServerWebSocket<HomeSession>): string | undefined => {
    const addr = home.given.address?.trim()
    if (addr) {
      const normalized = addr.includes('://') ? addr : `https://${addr}`
      try {
        const parsed = new URL(normalized)
        const host = parsed.hostname.toLowerCase()
        const isLocalDevHost =
          host === 'localhost'
          || host === '127.0.0.1'
          || host.endsWith('.localhost')
          || host.endsWith('.test')
        if (!isLocalDevHost) return parsed.origin
      } catch { /* fall back to ws.data.origin */ }
    }
    return ws.data.origin || undefined
  }

  const staticKtOrigin = (() => {
    const addr = home.given.address?.trim()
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

  const ktKeyPath = home.given.folder
    ? join(home.given.folder, 'home.kt.key')
    : undefined

  const store = openE2eeStore<ServerWebSocket<HomeSession>>({
    db,
    withVault: true,
    ...(staticKtOrigin ? { ktOrigin: staticKtOrigin } : {}),
    ...(ktKeyPath ? { ktKeyPath } : {}),
    originOf: (ws) => expectedOriginFor(ws),
    authorizeKtOwner(_ws, callerAccount, targetOwner) {
      if (targetOwner === callerAccount) return true
      if (targetOwner === SUPPORT_BOT_ID) return false
      return (
        !!home.rights.othersIn(callerAccount, targetOwner)
        || home.rights.mayRead(callerAccount, targetOwner)
        || home.rights.maySendDmRequest(callerAccount, targetOwner)
      )
    },
    deviceOf: (ws) => ws.data.e2eeDeviceId ?? null,
    onDevicePublished(ws, deviceId) {
      ws.data.e2eeDeviceId = deviceId
      const account = ws.data.account
      if (!account) return
      for (const rev of store.pendingRevocationsForMember(account)) {
        if (rev.ownerId === account && rev.deviceId === deviceId) continue
        if (rev.reason === 'rejoin') {
          const tail = extractDmTail(rev.scope)
          if (!tail) continue
          const target = tail.startsWith('g:')
            ? tail
            : tail.split(':').find((p) => p !== account) ?? ''
          if (!target) continue
          tell(ws, { t: 'e2ee', op: 'rejoin_requested', scope: rev.scope, target, ownerId: rev.ownerId, deviceId: rev.deviceId })
        } else {
          tell(ws, { t: 'e2ee', op: 'device_revoked', ownerId: rev.ownerId, deviceId: rev.deviceId, scope: rev.scope })
        }
      }
    },
    onDeviceRevoked(accountId, deviceId) {
      for (const sock of sockets.get(accountId) ?? []) {
        if (sock.data.e2eeDeviceId === deviceId) sock.data.e2eeDeviceId = undefined
      }
    },
    authorizeScope(ws, callerAccount, scope, target) {
      if (!target || target === SUPPORT_BOT_ID || target === callerAccount) return null
      const expectedOrigin = expectedOriginFor(ws)
      if (isGroupId(target)) {
        if (!home.groups.inGroup(target, callerAccount)) return null
        if (!scopeMatchesTail(scope, 'rooftop-dm-v1', target, expectedOrigin)) return null
        return {
          members: home.groups.membersOf(target),
          ...(expectedOrigin ? { expectedScope: dmMlsScope(expectedOrigin, target) } : {}),
          authoritativeScope: Boolean(staticKtOrigin),
          canonicalKey: `dm:${target}`,
          targetFor: () => target,
        }
      }
      const isFriendOrMember =
        !!home.rights.othersIn(callerAccount, target)
        || home.rights.mayRead(callerAccount, target)
      const canRequest =
        !isFriendOrMember
        && home.rights.maySendDmRequest(callerAccount, target)
        && !home.rights.isHidden(callerAccount, target)
        && !home.rights.isHidden(target, callerAccount)
        && !home.rights.isRequestIgnored(callerAccount, target)
      if (!isFriendOrMember && !canRequest) return null
      const convKey = canonicalDmConvKey(callerAccount, target)
      if (!scopeMatchesTail(scope, 'rooftop-dm-v1', convKey, expectedOrigin)) return null
      return {
        members: [callerAccount, target],
        ...(expectedOrigin ? { expectedScope: dmMlsScope(expectedOrigin, convKey) } : {}),
        authoritativeScope: Boolean(staticKtOrigin),
        canonicalKey: `dm:${convKey}`,
        limited: !isFriendOrMember,
        targetFor: (recipient) => (recipient === callerAccount ? target : callerAccount),
      }
    },
    sendDirect(ws, op) {
      tell(ws, { t: 'e2ee', ...op })
    },
    sendToOwner(accountId, op) {
      tellAll(accountId, { t: 'e2ee', ...op })
    },
  })

  function dmE2eeTargetsOf(account: string): string[] {
    const rows = db
      .query('SELECT conv_key FROM dm_e2ee_optin WHERE enabled = 1')
      .all() as { conv_key: string }[]
    const out: string[] = []
    for (const { conv_key } of rows) {
      if (isGroupId(conv_key)) {
        if (home.groups.inGroup(conv_key, account)) out.push(conv_key)
      } else {
        const parts = conv_key.split(':')
        if (parts.length === 2) {
          if (parts[0] === account) out.push(parts[1]!)
          else if (parts[1] === account) out.push(parts[0]!)
        }
      }
    }
    return out
  }

  function isDmE2eeEnabled(me: string, target: string): boolean {
    const clean = target.trim()
    if (!clean || clean === SUPPORT_BOT_ID || clean === me) return false
    const convKey = canonicalDmConvKey(me, clean)
    const row = db
      .query('SELECT enabled FROM dm_e2ee_optin WHERE conv_key = ?')
      .get(convKey) as { enabled: number } | null
    return row?.enabled === 1
  }

  function setDmE2ee(
    ws: ServerWebSocket<HomeSession>,
    me: string,
    target: string,
    enabled: boolean,
    proof?: { deviceId?: string; ts?: number; sig?: string },
  ): void {
    const clean = target.trim()
    if (!clean || clean === SUPPORT_BOT_ID || clean === me) {
      return tell(ws, { t: 'error', code: 'bad' })
    }
    if (isGroupId(clean)) {
      if (!home.groups.inGroup(clean, me)) return tell(ws, { t: 'error', code: 'friends' })
    } else {
      const allowed = !!home.rights.othersIn(me, clean) || home.rights.mayRead(me, clean)
      if (!allowed) return tell(ws, { t: 'error', code: 'friends' })
    }
    let cleanProof: { deviceId: string; ts: number; sig: string } | undefined
    if (
      proof
      && typeof proof.deviceId === 'string'
      && proof.deviceId.trim().length > 0
      && proof.deviceId.length <= 128
      && typeof proof.ts === 'number'
      && Number.isSafeInteger(proof.ts)
      && proof.ts > 0
      && typeof proof.sig === 'string'
      && proof.sig.length >= 64
      && proof.sig.length <= 256
      && store.isActiveDevice(me, proof.deviceId)
    ) {
      cleanProof = { deviceId: proof.deviceId, ts: proof.ts, sig: proof.sig }
    }
    const convKey = canonicalDmConvKey(me, clean)
    const prev = db
      .query('SELECT enabled FROM dm_e2ee_optin WHERE conv_key = ?')
      .get(convKey) as { enabled: number } | null
    const wasEnabled = prev?.enabled === 1
    const now = Date.now()
    if (enabled) {
      db.query(
        `INSERT INTO dm_e2ee_optin (conv_key, enabled, updated_by, updated_at)
         VALUES (?, 1, ?, ?)
         ON CONFLICT (conv_key) DO UPDATE SET enabled = 1, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      ).run(convKey, me, now)
    } else {
      db.query('DELETE FROM dm_e2ee_optin WHERE conv_key = ?').run(convKey)
    }
    home.rights.tellIn(me, clean, (known) => ({
      t: 'dm_e2ee',
      with: known,
      enabled,
      by: me,
      ...(cleanProof ? cleanProof : {}),
    }))
    if (wasEnabled !== enabled) {
      const actorName = home.people.shownName(me) || me
      const text = enabled
        ? `${actorName} a activé le chiffrement de bout en bout`
        : `${actorName} a désactivé le chiffrement de bout en bout pour les nouveaux messages`
      home.say.post(me, clean, { text, kind: 'system' })
    }
  }

  function handle(ws: ServerWebSocket<HomeSession>, account: string, op: E2eeClientOp): void {
    store.handle(ws, account, op)
  }

  function clearGroup(groupId: string): void {
    db.transaction(() => clearGroupInTx(groupId))()
  }

  function clearGroupInTx(groupId: string): void {
    db.query('DELETE FROM dm_e2ee_optin WHERE conv_key = ?').run(groupId)
    store.clearScopesMatchingInTx((scope) => scopeMatchesTail(scope, 'rooftop-dm-v1', groupId))
  }

  function onGroupMemberRemoved(groupId: string, removedAccount: string, remainingMembers: string[]): void {
    const matchedScopes = store.clearMemberWelcomesForScopes(
      (scope) => scopeMatchesTail(scope, 'rooftop-dm-v1', groupId),
      removedAccount,
    )
    if (!matchedScopes.length) return
    for (const scope of matchedScopes) {
      store.recordPendingRevocation(scope, removedAccount, '*')
      for (const member of remainingMembers) {
        if (member === removedAccount) continue
        tellAll(member, { t: 'e2ee', op: 'device_revoked', ownerId: removedAccount, deviceId: '*', scope })
      }
    }
  }

  function clearOwnerInTx(account: string): void {
    const prefix = `${account}:`
    const suffix = `:${account}`
    const rows = db.query('SELECT conv_key FROM dm_e2ee_optin').all() as { conv_key: string }[]
    const delOpt = db.query('DELETE FROM dm_e2ee_optin WHERE conv_key = ?')
    for (const { conv_key } of rows) {
      if (!isGroupId(conv_key) && (conv_key.startsWith(prefix) || conv_key.endsWith(suffix))) {
        const parts = conv_key.split(':')
        if (parts.length === 2 && (parts[0] === account || parts[1] === account)) delOpt.run(conv_key)
      }
    }
    store.clearOwnerInTx(account)
    store.clearScopesMatchingInTx((scope) => is1on1DmScopeForAccount(scope, account))
  }

  function clearOwner(account: string): void {
    db.transaction(() => clearOwnerInTx(account))()
  }

  return {
    handle,
    isDmE2eeEnabled,
    dmE2eeTargetsOf,
    setDmE2ee,
    clearScope: store.clearScope,
    clearGroup,
    clearGroupInTx,
    onGroupMemberRemoved,
    clearOwner,
    clearOwnerInTx,
    hasDevices: store.hasDevices,
    isActiveDevice: store.isActiveDevice,
    readVault: store.readVault,
    ktSth: (originHint?: string) => store.ktLog.signSth(originHint ?? staticKtOrigin),
    ktConsistency: (fromSize: number, toSize?: number, originHint?: string) =>
      store.ktLog.buildConsistencyProof(fromSize, toSize, originHint ?? staticKtOrigin),
  }
}
