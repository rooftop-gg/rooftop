import { bannerColor } from '../../shared/banners'
import { SUPPORT_BOT_ID } from '../../shared/home'
import type { Member, ServerMessage } from '../../shared/protocol'
import type { MemberRow } from './store'
import type { Place, RichMember } from './types'

/** The people of a place: who they are, what others see of them, and telling everyone when it changes. */
export const openMembers = (place: Place) => {
  const { given, store, sockets, voices, pendingLeave, everyone } = place
  const announcedOnline = new Map<string, boolean>()
  const lastOnline = (id: string): boolean | undefined => announcedOnline.get(id)
  const visibleOnlineCount = (): number => {
    if (place.shutDown) return 0
    const ids = new Set([...sockets.keys(), ...voices.keys()])
    if (!given.accountInvisible) return ids.size
    let count = 0
    for (const id of ids) {
      if (voices.has(id)) {
        count++
        continue
      }
      const acc = store.accountOfMember(id)
      if (acc && given.accountInvisible(acc)) continue
      count++
    }
    return count
  }

  const avatarOf = (row: MemberRow): string | null => {
    if (row.personaAvatar === 'none') return null
    if (row.personaAvatar) return row.personaAvatar
    if (given.accountAvatar && row.account) {
      const canonical = given.accountAvatar.of(row.account)
      if (canonical !== undefined) return canonical
    }
    return row.avatar
  }
  const moodOf = (row: MemberRow): string => {
    if (row.mood !== null) return row.mood
    if (given.accountMood && row.account) {
      return given.accountMood.of(row.account) ?? ''
    }
    return ''
  }
  const isHubOwner = (row: Pick<MemberRow, 'admin' | 'account'>): boolean =>
    !!(given.open && row.account && given.isPlatformOwner?.(row.account) && (row.admin || !store.hasAdmin()))
  const withRole = <T extends MemberRow>(row: T | null | undefined, roleMap?: Map<string, string[]>): (T & { platformOwner?: true; roleIds?: string[] }) | null => {
    if (!row) return null
    const roleIds = roleMap ? (roleMap.get(row.id) ?? []) : store.memberRoles(row.id)
    const platformOwner = isHubOwner(row)
    return { ...row, ...(platformOwner ? { platformOwner: true as const } : {}), ...(roleIds.length ? { roleIds } : {}) }
  }
  const roleOf = (id: string, roleMap?: Map<string, string[]>): RichMember | null => withRole(store.member(id), roleMap)
  const isViewerStaff = (viewerId?: string): boolean => {
    if (!viewerId || !given.isStaff) return false
    const acc = store.accountOfMember(viewerId)
    return !!acc && given.isStaff(acc)
  }
  const canViewerSeeBanNotes = (viewerId?: string, viewerIsStaff = false, roleMap?: Map<string, string[]>): boolean => {
    if (viewerIsStaff) return true
    if (!viewerId) return false
    const viewer = roleOf(viewerId, roleMap)
    if (!viewer) return false
    const caps = place.rights.placeCaps(viewerId, viewer, store.roles())
    return caps.banMembers || caps.removeMembers || caps.viewAuditLog
  }
  const isHiddenMember = (authorId: string, viewerId: string): boolean => {
    if (authorId === viewerId || !given.hiddenFrom) return false
    const a = store.accountOfMember(authorId)
    const v = store.accountOfMember(viewerId)
    return !!a && given.hiddenFrom(a, v)
  }
  /** Voice seen from outside: only in a room seen alike by all (R2, M4). */
  const openRoom = (channelId: string): boolean => { const room = store.channel(channelId); return !room || place.rights.seenAlikeRoom(room) }
  const memberOf = (row: MemberRow, viewerId?: string, roleMap?: Map<string, string[]>, viewerIsStaff = false): Member => {
    const rawVoice = voices.get(row.id)
    const voice = rawVoice && viewerId && viewerId !== row.id && !openRoom(rawVoice.channel) && !place.rights.mayIn(viewerId, rawVoice.channel)
      ? undefined
      : rawVoice
    const held = pendingLeave.get(row.id)
    const shownVoice = voice
      ? {
        ...voice,
        ...(held && !held.restart ? { reconnecting: true } : {}),
      }
      : undefined
    const avatar = avatarOf(row)
    const profileBanner = row.account && given.accountAvatar?.bannerOf?.(row.account)
    const invisible = !!(row.account && given.accountInvisible?.(row.account))
    const mood = invisible && !rawVoice ? '' : moodOf(row)
    const platformOwner = isHubOwner(row)
    const rooftopTeam = row.id !== SUPPORT_BOT_ID && !!row.account && !!(given.isPlatformOwner?.(row.account) || given.isStaff?.(row.account))
    const early26 = row.id !== SUPPORT_BOT_ID && !!row.account && !!given.hasEarly26?.(row.account)
    const o4b = row.id !== SUPPORT_BOT_ID && !!row.account && !!given.hasO4bBadge?.(row.account)
    const werewolf = row.id !== SUPPORT_BOT_ID && !!row.account && !!given.hasWerewolfBadge?.(row.account)
    const roleIds = roleMap ? (roleMap.get(row.id) ?? []) : store.memberRoles(row.id)
    const clientVersion = viewerIsStaff && row.account && given.accountClient ? (given.accountClient(row.account) || undefined) : undefined
    // Member online presence follows the global front-desk session () while `info().online`/`people().online`
    // stay place-local so directory rankings and aggregate health counters never double-count the same account.
    // An account in invisible mode stays offline in server member lists too (unless actively seated in a voice room).
    const online = !!rawVoice || (!invisible && (sockets.has(row.id) || (!row.left && !row.banned && !!(row.account && given.accountOnline?.(row.account)))))
    // The status chosen on the account (away, busy) shows here too, as beside its own name.
    const status = online && row.account ? given.accountStatus?.(row.account) : undefined
    const banNote = row.banned && row.banNote && canViewerSeeBanNotes(viewerId, viewerIsStaff, roleMap) ? row.banNote : undefined
    return { id: row.id, name: row.name, admin: row.admin, ...(row.mod ? { mod: true } : {}), ...(platformOwner ? { platformOwner: true as const } : {}), ...(rooftopTeam ? { rooftopTeam: true as const } : {}), ...(early26 ? { early26: true as const } : {}), ...(o4b ? { o4b: true as const } : {}), ...(werewolf ? { werewolf: true as const } : {}), ...(roleIds.length ? { roleIds } : {}), ...(row.banned ? { banned: true } : {}), ...(banNote ? { banNote } : {}), online, ...(status ? { status } : {}), ...(avatar ? { avatar } : {}), ...(profileBanner ? { profileBanner } : {}), ...(mood ? { mood } : {}), ...(row.color ? { color: bannerColor(row.color) } : {}), ...(row.handle && row.handle !== row.name ? { handle: row.handle } : {}), ...(row.account && row.handle ? { accountHandle: row.handle } : {}), player: Boolean(row.player), ...(row.left ? { left: true } : {}), ...(clientVersion ? { clientVersion } : {}), ...(shownVoice ? { voice: shownVoice } : {}) }
  }
  /** A whole list of members as one viewer sees it: what the host says of their accounts is read in one go. */
  const membersOf = (rows: readonly MemberRow[], viewerId: string, viewerIsStaff: boolean): Member[] => {
    const roleMap = store.allMemberRoles()
    const look = (): Member[] => rows.map((row) => memberOf(row, viewerId, roleMap, viewerIsStaff))
    return given.accountsTogether ? given.accountsTogether(rows.flatMap((row) => row.account ?? []), look) : look()
  }
  const announce = (id: string, staffOnly = false): void => {
    if (sockets.size === 0) return
    const row = store.member(id)
    if (!row) return
    const base = memberOf(row)
    announcedOnline.set(id, base.online)
    const clientVersion = row.account && given.accountClient ? (given.accountClient(row.account) || undefined) : undefined
    const banNote = row.banned && row.banNote ? row.banNote : undefined
    const buildFor = (withBan: boolean, withClient: boolean, hideVoice: boolean): Member => {
      let m: Member = base
      if (withBan && banNote) m = { ...m, banNote }
      if (withClient && clientVersion) m = { ...m, clientVersion }
      if (hideVoice) m = { ...m, voice: undefined }
      return m
    }
    const v = voices.get(id)
    const privRoom = v ? store.channel(v.channel) : null
    if (privRoom && !place.rights.seenAlikeRoom(privRoom)) {
      const cache = new Map<string, string>()
      for (const [viewerId, theirs] of sockets) {
        const staff = isViewerStaff(viewerId)
        if (staffOnly && !staff) continue
        const canSeeVoice = viewerId === id || place.rights.enters(privRoom, store.member(viewerId))
        const showBan = Boolean(banNote) && canViewerSeeBanNotes(viewerId, staff)
        const showClient = staff && Boolean(clientVersion)
        const key = `${showBan ? 1 : 0}${showClient ? 1 : 0}${canSeeVoice ? 1 : 0}`
        let payload = cache.get(key)
        if (!payload) {
          payload = JSON.stringify({ t: 'member', member: buildFor(showBan, showClient, !canSeeVoice) } satisfies ServerMessage)
          cache.set(key, payload)
        }
        for (const socket of theirs) socket.send(payload)
      }
      return
    }
    if (!staffOnly && !clientVersion && !banNote) {
      everyone({ t: 'member', member: base })
      return
    }
    const cache = new Map<string, string>()
    for (const [viewerId, theirs] of sockets) {
      const staff = isViewerStaff(viewerId)
      if (staffOnly && !staff) continue
      const showBan = Boolean(banNote) && canViewerSeeBanNotes(viewerId, staff)
      const showClient = staff && Boolean(clientVersion)
      const key = `${showBan ? 1 : 0}${showClient ? 1 : 0}`
      let payload = cache.get(key)
      if (!payload) {
        payload = JSON.stringify({ t: 'member', member: buildFor(showBan, showClient, false) } satisfies ServerMessage)
        cache.set(key, payload)
      }
      for (const socket of theirs) socket.send(payload)
    }
  }

  return { avatarOf, withRole, roleOf, isViewerStaff, memberOf, membersOf, announce, isHiddenMember, lastOnline, visibleOnlineCount }
}
