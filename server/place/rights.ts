import type { Channel, ChannelCapabilities, ChannelOverride, ErrorCode, ModLogEntry, PlaceCapabilities, Role, ServerMessage } from '../../shared/protocol'
import {
  type AccessWho, accessWho, canIn, computeChannelCapabilities, computePlaceCapabilities, isPermanentHubLobby,
  leads, makerOrRoomMod, mayWriteRoom, openToAll, owns, PERM, seenAlike, seesRoom, stepIn,
} from '../../shared/roles'
import type { MemberRow } from './store'
import type { Place, RichMember } from './types'

/** Who may come into a room, read it, write in it, and bring someone. */
export const openRights = (place: Place) => {
  const { given, store } = place

  const isHubStaff = (memberId: string): boolean => {
    if (!given.open || !given.isStaff) return false
    const acc = store.accountOfMember(memberId)
    return !!acc && given.isStaff(acc)
  }

  const isRealServerOwner = (_memberId: string, who: RichMember | null | undefined): boolean =>
    Boolean(!given.open && who && owns(null, who) && who.admin)

  /**
   * Single Source of Truth for place-wide capabilities: enforced by EVERY server handler and shipped
   * to clients in `welcome.caps` and live `{ t: 'caps' }` updates.
   */
  const placeCaps = (
    memberId: string,
    member?: RichMember | null,
    allRoles?: readonly Role[],
  ): PlaceCapabilities => {
    const who = member !== undefined ? member : place.members.roleOf(memberId)
    return computePlaceCapabilities(who, {
      openHub: Boolean(given.open),
      hubStaff: isHubStaff(memberId),
      isRealOwner: isRealServerOwner(memberId, who),
      roles: allRoles ?? store.roles(),
    })
  }

  /**
   * Single Source of Truth for per-channel capabilities: enforced by EVERY channel/room/chat/webhook
   * handler and attached to every `Channel.caps` delivered to clients.
   */
  const channelCaps = (
    memberId: string,
    room: Channel,
    opts?: {
      member?: RichMember | null
      roles?: readonly Role[]
      overrides?: readonly ChannelOverride[]
      textChannelCount?: number
      pCaps?: PlaceCapabilities
    },
  ): ChannelCapabilities => {
    const who = opts?.member !== undefined ? opts.member : place.members.roleOf(memberId)
    const roles = opts?.roles ?? store.roles()
    const overrides = opts?.overrides ?? store.channelOverrides(room.id)
    const pCaps = opts?.pCaps ?? placeCaps(memberId, who, roles)
    const textChannelCount = opts?.textChannelCount ?? store.channels().filter((c) => c.kind === 'text').length
    const caps = computeChannelCapabilities(who, room, {
      openHub: Boolean(given.open),
      hubStaff: isHubStaff(memberId),
      isRealOwner: isRealServerOwner(memberId, who),
      isAfk: room.kind === 'voice' && place.voice.isAfk(room),
      textChannelCount,
      roles,
      overrides,
      placeCaps: pCaps,
      roomOwner: room.owner ? place.members.roleOf(room.owner) : null,
    })
    if (place.roleRooms) caps.lockWithKey = false
    return caps
  }

  /** Single Source of Truth for changing a room's picture: matches `caps.edit`, plus AFK voice channels for staff/channel managers. */
  const canEditChannelImage = (
    memberId: string,
    room: Channel,
    opts?: {
      member?: RichMember | null
      roles?: readonly Role[]
      overrides?: readonly ChannelOverride[]
      chCaps?: ChannelCapabilities
      pCaps?: PlaceCapabilities
    },
  ): boolean => {
    const chCaps = opts?.chCaps ?? channelCaps(memberId, room, opts)
    if (chCaps.edit) return true
    if (room.kind !== 'voice' || !place.voice.isAfk(room)) return false
    const pCaps = opts?.pCaps ?? placeCaps(memberId, opts?.member, opts?.roles)
    return chCaps.moderate || (!room.owner && pCaps.manageChannels)
  }

  /** Push fresh server-authoritative `PlaceCapabilities` to connected sockets (all or a scoped subset). */
  const broadcastCaps = (onlyMembers?: ReadonlySet<string>): void => {
    const roles = store.roles()
    for (const [memberId, theirs] of place.sockets) {
      if (onlyMembers && !onlyMembers.has(memberId)) continue
      const payload = JSON.stringify({ t: 'caps', caps: placeCaps(memberId, undefined, roles) } satisfies ServerMessage)
      for (const socket of theirs) socket.send(payload)
    }
  }

  /** R2 « Voir » (`shared/roles.ts` `seesRoom`). */
  const enters = (room: Channel, row: RichMember | null | undefined, allRoles?: readonly Role[], overrides?: readonly ChannelOverride[]): boolean => {
    if (!row) return false
    const enriched = row.roleIds !== undefined || row.platformOwner !== undefined ? row : place.members.withRole(row)
    return seesRoom(enriched, room, allRoles ?? store.roles(), overrides ?? store.channelOverrides(room.id))
  }
  const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()
  /** Voice rooms and text channels are strictly independent: returns the channel when it is a voice room, null for text. */
  const roomOf = (channelId: string): Channel | null => {
    const found = store.channel(channelId)
    return found?.kind === 'voice' ? found : null
  }
  /** Why someone is kept out of a room: banned from it, a key they lack, or a guest where guests do not come. */
  const keptOut = (memberId: string, channelId: string): ErrorCode => {
    const room = roomOf(channelId) ?? store.channel(channelId)
    if (!room) return 'no_guests'
    if (store.isRoomBanned(room.id, memberId)) return 'banned_room'
    const row = store.member(memberId)
    if (accessWho(room) !== 'key' && row && stepIn(room, row) === 'guest') return 'no_guests'
    return 'private_room'
  }
  const mayIn = (memberId: string, channelId: string): boolean => {
    const room = roomOf(channelId) ?? store.channel(channelId)
    return !room || enters(room, place.members.roleOf(memberId))
  }
  /**
   * `mayIn` for many members in one go (everyone a message reaches): the room, its roles and its boxes are read once,
   * not once per member. What was read lasts as long as the function it gives: ask for a new one at each message.
   * `roleMap`, when every member is asked about, saves one more question for each; for the few connected it would read
   * more than it saves. `platformOwner` is left out: `seesRoom` never counts it.
   */
  const readersOf = (channelId: string, roleMap?: ReadonlyMap<string, string[]>): ((row: MemberRow | null) => boolean) => {
    const room = store.channel(channelId)
    if (!room) return () => true
    const roles = store.roles()
    const overrides = store.channelOverrides(room.id)
    const roleIdsOf = (id: string): string[] => roleMap ? roleMap.get(id) ?? [] : store.memberRoles(id)
    return (row) => !!row && seesRoom({ ...row, roleIds: roleIdsOf(row.id) }, room, roles, overrides)
  }
  /**
   * Whoever leads a room and sees into it: the place's staff lead the rooms people made (`stepIn`) but a locked one
   * stays closed to them, its reports, log and settings included; its maker and their mods always.
   */
  const leadsHere = (room: Channel | null | undefined, who: RichMember | null | undefined): boolean =>
    leads(room, who) && (!room || makerOrRoomMod(room, who) || enters(room, who))
  // `canIn` enforces `room.readonly` unless `leads(room, who)` or an explicit `SEND_MESSAGES` allow override applies.
  const mayWrite = (room: Channel | null | undefined, who: RichMember | null | undefined): boolean =>
    mayWriteRoom(room, who, store.roles(), room ? store.channelOverrides(room.id) : undefined)
  /**
   * R2 « Écrire » for a channel: the room it belongs to (its own when it has none) says it, for a
   * message written, a reply, an edit or a post of the feed alike.
   */
  const writesIn = (who: RichMember | null | undefined, channelId: string): boolean =>
    mayWrite(roomOf(channelId) ?? store.channel(channelId), who)
  /**
   * M3, the one way out of any change of rights (a role given or taken, from here or the back office, a server or a
   * room handed over, a box, who comes in, a key): everyone's list of rooms and capabilities follows, and whoever is
   * in a call where they no longer see or speak leaves it, the others' media following (`voice.recheck`).
   */
  const changed = (scope?: { channelId?: string; memberIds?: ReadonlySet<string> }): void => {
    place.rooms.broadcastChannels()
    broadcastCaps(scope?.memberIds)
    place.voice.recheck(scope)
    place.e2ee.reconcileChannelAccess(scope)
    // Who sees a room's call from outside may have changed with it.
    if (scope?.channelId) for (const [memberId, voice] of place.voices) if (voice.channel === scope.channelId) place.members.announce(memberId)
  }
  /**
   * M1, who comes in, from the « Accès » tab or an app from before it (`roomcfg` `closed`): the mode, and whoever is
   * talking in it when it goes on a key keeps a key, nobody dropped mid-call. The caller checked R1 (`mayChangeAccess`).
   */
  const setWho = (room: Channel, who: AccessWho, by: RichMember): 'ok' | 'forbidden' => {
    if (room.encrypted && who === 'all') return 'forbidden'
    if (who === 'key' && (place.roleRooms || isPermanentHubLobby(room, Boolean(given.open)))) return 'forbidden'
    if (accessWho(room) === who) return 'ok'
    const beforeAccess = place.reads.captureReadableText()
    store.setAccess(room.id, who)
    if (who === 'key') for (const [memberId, voice] of place.voices) if (voice.channel === room.id && !room.bans?.includes(memberId)) store.grantRoomKey(room.id, memberId)
    place.reads.baselineNewlyReadable(beforeAccess)
    place.moderation.logMod(room.id, by, 'access', null, who)
    changed({ channelId: room.id })
    return 'ok'
  }
  /** R2 « Parler »: in its call at all. */
  const maySpeak = (memberId: string, room: Channel): boolean =>
    canIn(place.members.roleOf(memberId), room, PERM.CONNECT_SPEAK, store.roles(), store.channelOverrides(room.id))
  /** R2 « Partager l'écran »: a screen or a camera going out there. */
  const mayStream = (memberId: string, room: Channel): boolean =>
    canIn(place.members.roleOf(memberId), room, PERM.STREAM_VIDEO, store.roles(), store.channelOverrides(room.id))
  const canReadServerAudit = (memberId: string, member: MemberRow | null): boolean => {
    const rich = member ? place.members.withRole(member) : null
    return placeCaps(memberId, rich).viewAuditLog
  }
  /**
   * The server-wide audit log as one reader may read it: a line about a room they do not see (a locked one, its deleted
   * text included) stays out, unless they made it or mod it.
   */
  const serverAuditFor = (memberId: string, entries: readonly ModLogEntry[], limit = 200): ModLogEntry[] => {
    const who = place.members.roleOf(memberId)
    return entries.filter((entry) => {
      if (!entry.room) return true
      // A room gone since: its lines stay out, `mayIn` letting anyone into a room that is no more.
      const room = store.channel(entry.room)
      return !!room && (mayIn(memberId, entry.room) || makerOrRoomMod(room, who))
    }).slice(0, limit)
  }
  /** Who hands the place's link out: follows canonical `placeCaps(id).createInvite`. */
  const mayInvite = (id: string): boolean => placeCaps(id).createInvite

  /** Seen alike by anyone (the directory, voice seen by others), or else person by person (`shared/roles.ts` `openToAll`). */
  const openToAllRoom = (room: Channel): boolean => openToAll(room, store.channelOverrides(room.id))
  /** M4: who talks in it seen alike by everyone, or else person by person (`shared/roles.ts` `seenAlike`). */
  const seenAlikeRoom = (room: Channel): boolean => seenAlike(room, store.channelOverrides(room.id))

  return {
    placeCaps, channelCaps, canEditChannelImage, broadcastCaps, enters, sameName, roomOf, keptOut, mayIn, readersOf, leadsHere,
    mayWrite, writesIn, changed, setWho, maySpeak, mayStream, openToAllRoom, seenAlikeRoom, canReadServerAudit,
    serverAuditFor, mayInvite,
  }
}
