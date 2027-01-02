import { join } from 'node:path'
import type { Channel, ServerMessage } from '../../shared/protocol'
import { accessWho, leads, openToAll, seesRoom, SYSTEM_ROLE_IDS } from '../../shared/roles'
import type { ChannelViewCtx, Place } from './types'

/** The rooms and their texts: what each viewer sees of them, who hears what is said there, and how they are kept and forgotten. */
export const openRooms = (place: Place) => {
  const { given, store, media, filesDir, sockets, voices, hushed, serverDeafened, voiceStartedAt, watchSessions, watchLastAutoNext, radioSessions } = place

  const channelSnapshot = (all: Channel[] = store.channels()): ChannelViewCtx => {
    const waiting = store.openReportCounts()
    const banners = store.roomBanners()
    const hushedIn = new Map<string, string[]>()
    for (const key of hushed) {
      const [room, member] = key.split('\n') as [string, string]
      hushedIn.set(room, [...hushedIn.get(room) ?? [], member])
    }
    const deafenedIn = new Map<string, string[]>()
    for (const key of serverDeafened) {
      const [room, member] = key.split('\n') as [string, string]
      deafenedIn.set(room, [...deafenedIn.get(room) ?? [], member])
    }
    const paused = new Map<string, Record<string, number>>()
    for (const one of store.pauses()) paused.set(one.room, { ...paused.get(one.room), [one.member]: one.until })
    let visitorsByChannel: Map<string, Set<string>> | null = null
    if (given.open) {
      visitorsByChannel = new Map()
      const rawVisitors = store.allRoomVisitors()
      // Only who is active, and who leads: this runs at every arrival, and a whole row for each member is most of its cost.
      const active = store.activeMarks()
      const activeMembers = new Set(active.map((m) => m.id))
      const roleMap = store.allMemberRoles()
      // Server-level staff (owners, admins, moderators) lead official unowned Hub channels (`!ch.owner`)
      // just like per-room `ch.mods` lead user-owned rooms, so members can always @mention staff in official channels.
      const serverStaffIds = new Set<string>()
      for (const m of active) {
        const rids = roleMap.get(m.id)
        const isStaff = Boolean(
          m.admin
          || m.mod
          || rids?.includes(SYSTEM_ROLE_IDS.OWNER)
          || rids?.includes(SYSTEM_ROLE_IDS.ADMIN)
          || rids?.includes(SYSTEM_ROLE_IDS.MOD),
        )
        if (isStaff) serverStaffIds.add(m.id)
      }
      for (const ch of all) {
        const set = new Set<string>()
        for (const v of rawVisitors.get(ch.id) ?? []) if (activeMembers.has(v)) set.add(v)
        if (ch.owner && activeMembers.has(ch.owner)) set.add(ch.owner)
        for (const m of ch.mods ?? []) if (activeMembers.has(m)) set.add(m)
        if (!ch.owner) {
          for (const staffId of serverStaffIds) set.add(staffId)
        }
        if (ch.kind === 'voice') {
          for (const [mId, vState] of voices) if (vState.channel === ch.id && activeMembers.has(mId)) set.add(mId)
        }
        for (const b of ch.bans ?? []) set.delete(b)
        visitorsByChannel.set(ch.id, set)
      }
    }
    const occupiedVoice = new Set<string>()
    for (const [, vState] of voices) occupiedVoice.add(vState.channel)
    const allRoles = store.roles()
    const overrides = store.allChannelOverrides()
    return { all, waiting, banners, hushedIn, deafenedIn, paused, visitorsByChannel, occupiedVoice, roles: allRoles, overrides }
  }
  /** Scope channel list for one viewer: never leak room ban lists, pauses, or visitor history to outsiders. A room
   * one is banned from is not there at all: it comes back when the ban is lifted. */
  const channelsFor = (viewerId: string, allOrCtx?: Channel[] | ChannelViewCtx): Channel[] => {
    const ctx = allOrCtx && !Array.isArray(allOrCtx) ? allOrCtx : channelSnapshot(allOrCtx)
    const { all, waiting, banners, hushedIn, deafenedIn, paused, visitorsByChannel } = ctx
    const viewer = place.members.roleOf(viewerId)
    const barred = (ch: Channel): boolean => {
      // R2 « Voir »: the same rule as entering it.
      const ov = ctx.overrides.get(ch.id) ?? []
      return viewer ? !seesRoom(viewer, ch, ctx.roles, ov) : !openToAll(ch, ov)
    }
    const visibleVisitors = (ch: Channel, canLead: boolean): string[] | undefined => {
      const set = visitorsByChannel?.get(ch.id)
      if (!set) return undefined
      // Only reveal room visitors to members who have already joined this room (or can lead it);
      // outsiders receive an empty array so clients still know the hub enforces visitor-scoped @mentions.
      return set.has(viewerId) || canLead ? [...set] : []
    }
    const textChannelCount = all.reduce((n, c) => n + (c.kind === 'text' ? 1 : 0), 0)
    const viewerPlaceCaps = place.rights.placeCaps(viewerId, viewer, ctx.roles)
    return all.filter((ch) => !barred(ch)).map((ch) => {
      const canLead = leads(ch, viewer)
      const here = paused.get(ch.id)
      const pauses = here && (canLead ? here : here[viewerId] ? { [viewerId]: here[viewerId]! } : null)
      const { bans, keys, inviteCode, ...base } = ch
      if (keys?.includes(viewerId)) base.hasRoomKey = true
      const rawOverrides = ctx.overrides.get(ch.id)
      const chOverrides = rawOverrides && (canLead ? rawOverrides : rawOverrides.filter((o) => o.targetKind === 'role' || o.targetId === viewerId))
      const visitors = visibleVisitors(ch, canLead)
      const mayShareKey = Boolean(accessWho(ch) === 'key' && inviteCode && (canLead || !ch.noInvite))
      const caps = place.rights.channelCaps(viewerId, ch, {
        member: viewer,
        roles: ctx.roles,
        overrides: rawOverrides ?? [],
        textChannelCount,
        pCaps: viewerPlaceCaps,
      })
      if (ch.kind !== 'voice') {
        return {
          ...base,
          caps,
          ...(visitors ? { visitors } : {}),
          ...(chOverrides?.length ? { overrides: chOverrides } : {}),
          ...(keys && canLead ? { keys } : {}),
          ...(mayShareKey ? { inviteCode } : {}),
          ...(bans && canLead ? { bans } : {}),
          ...(canLead && bans && banners.get(ch.id) ? { bannedBy: banners.get(ch.id)! } : {}),
          ...(pauses ? { pauses } : {}),
          ...(canLead && waiting.get(ch.id) ? { reports: waiting.get(ch.id)! } : {}),
        }
      }
      const watch = watchSessions.get(ch.id)
      const radio = radioSessions.get(ch.id)
      const startedAt = ctx.occupiedVoice.has(ch.id) ? voiceStartedAt.get(ch.id) : undefined
      return {
        ...base,
        caps,
        ...(visitors ? { visitors } : {}),
        ...(chOverrides?.length ? { overrides: chOverrides } : {}),
        ...(startedAt ? { voiceStartedAt: startedAt } : {}),
        ...(watch ? { watch } : {}),
        ...(radio ? { radio } : {}),
        ...(keys && canLead ? { keys } : {}),
        ...(mayShareKey ? { inviteCode } : {}),
        ...(bans && canLead ? { bans } : {}),
        ...(canLead && bans && banners.get(ch.id) ? { bannedBy: banners.get(ch.id)! } : {}),
        ...(canLead && hushedIn.get(ch.id) ? { hushed: hushedIn.get(ch.id)! } : {}),
        ...(canLead && deafenedIn.get(ch.id) ? { serverDeafened: deafenedIn.get(ch.id)! } : {}),
        ...(pauses ? { pauses } : {}),
        ...(canLead && waiting.get(ch.id) ? { reports: waiting.get(ch.id)! } : {}),
      }
    })
  }
  const broadcastChannels = (onlyMembers?: Set<string>): void => {
    const ctx = channelSnapshot()
    const cats = store.categories()
    for (const [memberId, theirs] of sockets) {
      if (onlyMembers && !onlyMembers.has(memberId)) continue
      const payload = JSON.stringify({ t: 'channels', channels: channelsFor(memberId, ctx), categories: cats } satisfies ServerMessage)
      for (const socket of theirs) socket.send(payload)
    }
  }
  const broadcastCategories = (): void => {
    const payload = JSON.stringify({ t: 'categories', categories: store.categories() } satisfies ServerMessage)
    for (const theirs of sockets.values()) for (const socket of theirs) socket.send(payload)
  }
  const broadcastRoles = (): void => {
    const payload = JSON.stringify({ t: 'roles', roles: store.roles() } satisfies ServerMessage)
    for (const theirs of sockets.values()) for (const socket of theirs) socket.send(payload)
  }
  const recordRoomVisit = (roomId: string, memberId: string, broadcast = true): void => {
    if (!roomId || !memberId) return
    const added = store.recordRoomVisitor(roomId, memberId)
    if (!added || !broadcast || !given.open) return
    const ctx = channelSnapshot()
    const target = ctx.all.find((ch) => ch.id === roomId)
    const set = target ? ctx.visitorsByChannel?.get(target.id) : undefined
    const recipients = new Set<string>([memberId])
    if (set) for (const v of set) recipients.add(v)
    if (target) {
      for (const mId of sockets.keys()) if (leads(target, place.members.roleOf(mId))) recipients.add(mId)
    }
    for (const mId of recipients) {
      const theirs = sockets.get(mId)
      if (!theirs) continue
      const payload = JSON.stringify({ t: 'channels', channels: channelsFor(mId, ctx) } satisfies ServerMessage)
      for (const socket of theirs) socket.send(payload)
    }
  }
  const toWhoMay = (channelId: string, message: ServerMessage, fromMember?: string): void => {
    const text = JSON.stringify(message)
    const mayRead = place.rights.readersOf(channelId)
    const fromAccount = fromMember && given.hiddenFrom ? store.accountOfMember(fromMember) : null
    for (const [member, theirs] of sockets) {
      const row = store.member(member)
      if (!mayRead(row)) continue
      if (fromAccount && member !== fromMember && given.hiddenFrom?.(fromAccount, row?.account ?? null)) continue
      for (const socket of theirs) socket.send(text)
    }
  }
  /** Kept for compatibility with older two-message clients when deleting channels. */
  const cascadedTexts = new Map<string, { by: string; at: number }>()
  const hiddenTexts = (memberId: string): string[] => store.channels().filter((one) => one.kind === 'text' && !place.rights.mayIn(memberId, one.id)).map((one) => one.id)
  /** A picture nothing shows any more leaves disk and object storage too. */
  const letGo = (file: string): void => {
    if (!/^[0-9a-f]{32}$/.test(file)) return
    const kept = store.file(file)
    if (kept && store.letGoFile(file)) void given.blob.remove(given.blobNamespace, kept, join(filesDir, file))
  }
  /** A channel deleted, and its picture with it when nothing else shows it. */
  const forgetChannel = (id: string): void => {
    for (const key of [...hushed]) if (key.startsWith(`${id}\n`)) hushed.delete(key)
    for (const key of [...serverDeafened]) if (key.startsWith(`${id}\n`)) serverDeafened.delete(key)
    voiceStartedAt.delete(id)
    if (watchSessions.delete(id)) place.persistWatchSessions({ touchedChannelId: id })
    place.watch.cancelHydration(id)
    watchLastAutoNext.delete(id)
    if (radioSessions.delete(id)) place.persistRadioSessions({ touchedChannelId: id })
    const ch = store.channel(id)
    const image = ch?.image
    const banner = ch?.banner
    const hookAvatars = store.webhookAvatarsFor(id)
    store.deleteChannel(id)
    if (image) letGo(image)
    if (banner) letGo(banner)
    for (const av of hookAvatars) letGo(av)
  }
  /** On the shared hub, empty user-created rooms close automatically after a short grace period (5 min default). */
  const EPHEMERAL_MS = given.ephemeralMs ?? 5 * 60_000
  const expiring = new Map<string, ReturnType<typeof setTimeout>>()
  const keepAlive = (channelId: string): void => {
    const timer = expiring.get(channelId)
    if (timer) { clearTimeout(timer); expiring.delete(channelId) }
  }
  const expireIfEmpty = (channelId: string): void => {
    for (const [, voice] of voices) if (voice.channel === channelId) { keepAlive(channelId); return }
    let ch: Channel | null = null
    try { ch = store.channel(channelId) } catch { return }
    if (!ch || ch.kind !== 'voice' || !ch.ephemeral) return
    keepAlive(channelId)
    const timer = setTimeout(() => {
      expiring.delete(channelId)
      for (const [, voice] of voices) if (voice.channel === channelId) return
      try {
        const current = store.channel(channelId)
        if (!current || current.kind !== 'voice' || !current.ephemeral) return
        forgetChannel(current.id)
        media.close(current.id)
        broadcastChannels()
      } catch { /* server stopped */ }
    }, EPHEMERAL_MS)
    timer.unref?.()
    expiring.set(channelId, timer)
  }

  return {
    channelsFor, broadcastChannels, broadcastCategories, broadcastRoles, toWhoMay, recordRoomVisit, cascadedTexts,
    hiddenTexts, letGo, forgetChannel, expiring, keepAlive, expireIfEmpty,
  }
}
