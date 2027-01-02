import type { ServerWebSocket } from 'bun'
import { readPass } from '../../shared/account'
import { deviceIn } from '../host/cut-watch'
import { readHeldPass } from '../gate/held-pass'
import { platformOf, platformFromUA } from '../counts/usage-metrics'
import { isPresenceStatus, SUPPORT_BOT_ID, type DeviceHint, type Person } from '../../shared/home'
import { DEFAULT_PROFILE_ID } from '../../shared/profiles'
import { isSupportName } from './keys'
import { hasForbiddenIdentityText } from '../services/safety'
import type { Home, HomeSession, Link } from './types'

/** The door: who comes in, by which pass, and what they are told first. */
export const openDoor = (home: Home) => {
  const { sockets, manualStatus, uploads, revokedSids, revokedAll, calls, ringing, tell } = home
  const { address, accountKey, onHandle, onPresence, onClient, onAppDay, barred, onSignal, onProfile, onArrived, isStaff, inventoryOf } = home.given

  const pruneRevoked = (now: number): void => {
    if (revokedSids.size > 500) {
      for (const [k, until] of revokedSids) if (until <= now) revokedSids.delete(k)
    }
    if (revokedAll.size > 500) {
      for (const [k, entry] of revokedAll) if (entry.until <= now) revokedAll.delete(k)
    }
  }
  const isSidRevoked = (account: string, sid?: string): boolean => {
    const now = Date.now()
    const cleanSid = sid?.trim().toLowerCase() ?? ''
    if (cleanSid) {
      const k = `${account}:${cleanSid}`
      const until = revokedSids.get(k)
      if (until) {
        if (until > now) return true
        revokedSids.delete(k)
      }
    }
    const all = revokedAll.get(account)
    if (all) {
      if (all.until > now) return !cleanSid || !all.keep.has(cleanSid)
      revokedAll.delete(account)
    }
    return false
  }
  async function hello(ws: ServerWebSocket<HomeSession>, pass: unknown, deviceHint?: DeviceHint, silent = false): Promise<void> {
    const claim = await readHeldPass(pass, accountKey, address || ws.data.audience || '', ws.data.line, home.given.stands)
    // Gone while its pass was read: nothing would ever say it left. Already in by another pass: that one is who it is.
    if (ws.readyState !== WebSocket.OPEN || home.shutDown) return
    if (ws.data.account) return refreshHello(ws, pass)
    if (!claim || claim.agent || claim.act === 'forget' || barred?.(claim.account) || isSidRevoked(claim.account, claim.sid) || (claim.account !== SUPPORT_BOT_ID && (isSupportName(claim.name) || hasForbiddenIdentityText(claim.name)))) { tell(ws, { t: 'refused' }); ws.close(4001); return }
    const { account, name } = claim
    if (ws.data.ip) onSignal?.(account, 'ip', ws.data.ip)
    if (claim.email || claim.createdAt) onProfile?.(account, claim.email, claim.createdAt)
    onArrived?.(account, name)
    const now = Date.now()
    const { renamed, prevName } = home.people.applyAccountHandle(account, name, now, false, { updateSeen: true, passExp: claim.exp })
    home.people.touch(account, now)
    home.people.adopt(account, name)
    ws.data.account = account
    ws.data.sid = claim.sid ?? crypto.randomUUID().replaceAll('-', '').slice(0, 16)
    ws.data.silent = Boolean(silent)
    if (!ws.data.silent) deviceIn({ account, sid: ws.data.sid, ip: ws.data.ip, kind: deviceHint?.kind })
    const prevClient = home.devices.clientOf(account)
    ws.data.device = home.devices.cleanDeviceHint(deviceHint, now, ws.data.ua)
    ws.data.metricPlatform = deviceHint?.kind ? platformOf(deviceHint.kind) : platformFromUA(ws.data.ua ?? '')
    try { home.devices.recordDesktopClient(account, name, deviceHint, ws.data.ua, now) } catch { /* telemetry must never block sign-in */ }
    try { onAppDay?.(account, ws.data.device.version ?? '', ws.data.device.engine ? `${ws.data.device.kind}-${ws.data.device.engine}` : ws.data.device.kind, ws.data.sid, ws.data.metricPlatform) } catch { /* nor counting */ }
    const first = !sockets.has(account)
    const wasPresent = home.presence.isPresent(account)
    if (!ws.data.silent) home.presence.clearPendingOffline(account)
    const prevStatus = wasPresent ? home.presence.effectiveStatus(account) : null
    home.profiles.ensureDefaultProfile(account)
    if (home.people.row(account)?.active_profile && home.people.row(account)?.active_profile !== DEFAULT_PROFILE_ID) {
      home.profiles.syncActiveToPeople(account)
    }
    const selfRow = home.people.row(account)
    if (!manualStatus.has(account) && selfRow?.status && isPresenceStatus(selfRow.status) && selfRow.status !== 'online') {
      manualStatus.set(account, selfRow.status)
    }
    if (first) sockets.set(account, new Set())
    sockets.get(account)!.add(ws)
    uploads.set(ws.data.upload, account)
    const links = home.friends.linksOf(account)
    const list = (keep: (found: Link) => boolean, showState: boolean): Person[] => links.filter(keep).flatMap((found) => { const person = home.people.seenBy(home.friends.otherOf(found, account), account, showState); return person ? [person] : [] })
    const status = home.presence.effectiveStatus(account)
    const manual = manualStatus.get(account) ?? 'online'
    const activeMood = home.people.activeMoodOf(selfRow)
    tell(ws, {
      t: 'welcome', me: account, upload: ws.data.upload,
      friends: home.friends.friendsOf(account),
      asks: list((found) => !!found.asked_by && found.asked_by !== account && !home.friends.blocked(account, found.asked_by), false),
      asked: list((found) => found.asked_by === account, false),
      blocked: home.friends.blockedOf(account),
      groups: home.groups.groupsOf(account).flatMap((id) => { const group = home.groups.groupOf(id, account); return group ? [group] : [] }),
      sounds: home.say.soundsOf(account),
      status,
      manual,
      ...(activeMood.mood ? { mood: activeMood.mood } : {}),
      ...(activeMood.moodEmoji ? { moodEmoji: activeMood.moodEmoji } : {}),
      ...(activeMood.moodUntil ? { moodUntil: activeMood.moodUntil } : {}),
      avatar: selfRow?.avatar ?? null,
      deviceId: ws.data.sid,
      devices: home.devices.liveDevicesOf(account, ws),
      drafts: home.prefs.draftsOf(account),
      roomPrefs: home.spaces.roomPrefsOf(account),
      dmPrefs: home.prefs.dmPrefsOf(account),
      dmE2ee: home.e2ee.dmE2eeTargetsOf(account),
      ...(selfRow && selfRow.onboarded_at > 0 ? { onboardedAt: selfRow.onboarded_at } : {}),
      spaces: home.spaces.spacesOf(account),
      ...(() => { const order = home.spaces.spaceOrderOf(account); return order.length ? { spaceOrder: order } : {} })(),
      spaceLayout: home.spaces.spaceLayoutOf(account),
      ...(home.spaces.hasLeftMain(account) ? { hubLeft: true as const } : {}),
      pushPhones: home.devices.pushPhonesOf(account),
      ...(isStaff?.(account) ? { staff: true as const } : {}),
      profiles: home.profiles.profilesOf(account),
      dmPrivacy: home.rights.dmPrivacyOf(account),
      friendPrivacy: home.rights.friendPrivacyOf(account),
      dmRequests: home.rights.dmRequestsOf(account),
      dmHistory: home.rights.historyOf(account),
      ...(inventoryOf ? { inventory: inventoryOf(account) } : {}),
    })
    // The calls going on in its conversations, and the ones ringing for it.
    for (const key of calls.keys()) {
      if (!home.call.peopleOfCall(key).includes(account)) continue
      const people = home.call.callOf(key)
      const startedAt = people.length ? home.call.callStartedAt(key) : undefined
      tell(ws, { t: 'call', with: home.call.knownAs(key, account), people, ...(startedAt ? { startedAt } : {}) })
    }
    for (const [key, rings] of ringing) if (rings.to.has(account) && home.presence.effectiveStatus(account) !== 'busy') tell(ws, { t: 'ring', with: home.call.knownAs(key, account), from: rings.from })
    const crossedOnline = !ws.data.silent && !wasPresent
    if ((!ws.data.silent && (crossedOnline || status !== prevStatus)) || renamed) {
      home.presence.spread(account)
      if (crossedOnline) onPresence?.(account, status !== 'invisible')
      if (!first && !ws.data.silent) home.presence.tellSelf(account)
    }
    if (renamed) {
      for (const gid of home.groups.groupsOf(account)) home.groups.groupChanged(gid)
      onHandle?.(account, name, prevName, claim.exp)
    }
    if (!first && !ws.data.silent) home.devices.tellDevices(account)
    if (!ws.data.silent && home.devices.clientOf(account) !== prevClient) onClient?.(account)
  }
  /** In-band handle refresh on an already-authenticated socket (e.g. after changing @handle in Settings -> Account). */
  async function refreshHello(ws: ServerWebSocket<HomeSession>, pass: unknown): Promise<void> {
    const account = ws.data.account
    if (!account) return
    const claim = await readPass(pass, accountKey, address || ws.data.audience || '')
    if (!claim || claim.agent || claim.account !== account || barred?.(account) || isSidRevoked(account, claim.sid) || (account !== SUPPORT_BOT_ID && (isSupportName(claim.name) || hasForbiddenIdentityText(claim.name)))) return
    home.people.applyAccountHandle(account, claim.name, Date.now(), true, { updateSeen: true, passExp: claim.exp })
  }

  return { pruneRevoked, isSidRevoked, hello, refreshHello }
}
