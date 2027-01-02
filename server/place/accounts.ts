import { join } from 'node:path'
import type { RoomNotifyMode } from '../../shared/home'
import { cleanMessagePersona, isPresetAvatar } from '../../shared/profiles'
import { cleanMessageText, cleanName, FILES_MAX, isImageType, isSpoilerFileName, isVideoType, MESSAGE_MAX, type FileRef, type Message, type ServerMessage } from '../../shared/protocol'
import { canIn, PERM, SYSTEM_ROLE_IDS } from '../../shared/roles'
import { foldWord, parseSearchTerms, searchAsks, type SearchSort } from '../../shared/search'
import { sayMany } from './say-many'
import type { AgentChannelHit, AgentChannelNote, AgentChannelSummary, Live, Place } from './types'

/** What the front desk and whoever runs the server change here for one account. */
export const accountsOf = (place: Place) => {
  const { given, store, filesDir, sockets, voices, holders, tell, everyone } = place

  const activeMember = (account: string) => {
    const found = store.memberOfAccount(account)
    if (!found || found.banned || found.left) return null
    return found
  }
  const hiddenAuthorSetFor = (memberId: string): Set<string> => {
    const hidden = new Set<string>()
    for (const row of store.members()) {
      if (row.id !== memberId && (row.banned || (given.hiddenFrom && place.members.isHiddenMember(row.id, memberId)))) {
        hidden.add(row.id)
      }
    }
    return hidden
  }
  const toAgentNote = (msg: Message): AgentChannelNote => ({
    id: msg.id,
    from: store.accountOfMember(msg.author) ?? msg.author,
    authorName: msg.persona?.name?.trim() || msg.name,
    text: msg.text,
    at: msg.at,
    ...(msg.files?.length ? { files: msg.files } : {}),
    ...(msg.reply ? { reply: msg.reply } : {}),
    ...(msg.edited ? { edited: msg.edited } : {}),
    ...(msg.reactions?.length ? { reactions: msg.reactions } : {}),
  })
  const unreadCountsFor = (
    memberId: string,
    channelId: string,
    hidden: ReadonlySet<string>,
    roomNotify?: (roomId: string, fallback: RoomNotifyMode) => RoomNotifyMode,
  ): { unread: number; mentions: number } => {
    const defaultNotify: RoomNotifyMode = given.open ? 'mentions' : 'all'
    const paired = place.rights.roomOf(channelId)
    if (roomNotify) {
      if (roomNotify(channelId, defaultNotify) === 'muted') return { unread: 0, mentions: 0 }
      if (paired && paired.id !== channelId && roomNotify(paired.id, defaultNotify) === 'muted') return { unread: 0, mentions: 0 }
    }
    const upTo = store.readUpTo(memberId, channelId) ?? place.reads.initialReadUpTo(memberId, channelId)
    const visibleAfter = store.writtenAfter(channelId, memberId, upTo).filter((r) => !hidden.has(r.author))
    if (!visibleAfter.length) return { unread: 0, mentions: 0 }
    return { unread: visibleAfter.length, mentions: place.reads.countMentionsIn(memberId, channelId, visibleAfter) }
  }
  const checkWritePermission = (account: string, channelId: string) => {
    const found = activeMember(account)
    if (!found) return { ok: false as const, status: 403, error: 'not_member' }
    const ch = store.channel(channelId)
    if (!ch || ch.kind !== 'text') return { ok: false as const, status: 404, error: 'not_found' }
    if (ch.encrypted) return { ok: false as const, status: 400, error: 'encrypted_channel' }
    if (!place.rights.mayIn(found.id, channelId)) return { ok: false as const, status: 403, error: place.rights.keptOut(found.id, channelId) }
    const rich = place.members.roleOf(found.id)
    const pairedRoom = place.rights.roomOf(channelId)
    if (!place.rights.writesIn(rich, channelId)) return { ok: false as const, status: 403, error: 'readonly' }
    if (place.moderation.pausedIn(pairedRoom?.id ?? channelId, found.id)) return { ok: false as const, status: 403, error: 'paused' }
    return { ok: true as const, found, rich, pairedRoom }
  }
  /** Said again to everyone here, when someone is here to hear it and the account is still a member. */
  const announceAgain = (account: string, staffOnly = false): void => {
    if (sockets.size === 0) return
    const found = store.memberOfAccount(account)
    if (!found || found.left || found.banned) return
    place.members.announce(found.id, staffOnly)
  }

  return {
    drop(messageId) {
      const target = store.message(messageId)
      if (!target) return false
      store.unsay(target.id)
      everyone({ t: 'unsaid', channel: target.channel, message: target.id })
      return true
    },
    ban(memberId) {
      if (!store.member(memberId)) return
      store.setBanned(memberId, true)
      const prevVoice = voices.get(memberId)?.channel
      if (prevVoice) place.moderation.announceSanction('ban', memberId, prevVoice)
      place.voice.putOut(memberId, 'banned')
      place.members.announce(memberId)
    },
    unban(memberId) {
      const found = store.member(memberId)
      if (!found?.banned) return
      store.setBanned(memberId, false)
      place.members.announce(memberId)
    },
    putOutAccount(account) {
      const found = store.memberOfAccount(account)
      if (found && (sockets.has(found.id) || voices.has(found.id))) {
        const prevVoice = voices.get(found.id)?.channel
        if (prevVoice) place.moderation.announceSanction('ban', found.id, prevVoice)
        place.voice.putOut(found.id, 'banned')
        place.members.announce(found.id)
      }
    },
    unbanAccount(account) {
      const found = store.memberOfAccount(account)
      if (!found?.banned) return
      store.setBanned(found.id, false)
      place.members.announce(found.id)
    },
    setAccountPlaceRole(account, role) {
      const found = store.memberOfAccount(account)
      if (!found || found.left) return false
      const custom = store.memberRoles(found.id).filter(
        (r) => r !== SYSTEM_ROLE_IDS.OWNER && r !== SYSTEM_ROLE_IDS.ADMIN && r !== SYSTEM_ROLE_IDS.MOD,
      )
      const beforeAccess = place.reads.captureReadableText([found.id])
      const demoted = store.setAdmin(found.id, role === 'owner')
      const nextRoles = role === 'admin'
        ? [...custom, SYSTEM_ROLE_IDS.ADMIN]
        : role === 'mod'
          ? [...custom, SYSTEM_ROLE_IDS.MOD]
          : custom
      store.setMemberRoles(found.id, nextRoles)
      place.reads.baselineNewlyReadable(beforeAccess)
      const affected = new Set([found.id, ...demoted])
      for (const mid of affected) place.members.announce(mid)
      place.rights.changed({ memberIds: affected })
      return true
    },
    forgetAccount(account) {
      const found = store.memberOfAccount(account)
      if (!found) return
      if (sockets.has(found.id) || voices.has(found.id)) place.voice.putOut(found.id, 'gone')
      store.setLeft(found.id, true)
      place.e2ee.reconcileChannelAccess({ memberIds: new Set([found.id]) })
      place.e2ee.clearOwner(found.id)
      place.members.announce(found.id)
      const { said, removed } = store.forgetMember(found.id)
      void sayMany([...sockets.values()].flatMap((theirs) => [...theirs]), said.map((one) => ({ t: 'unsaid', channel: one.channel, message: one.id })))
      for (const item of removed) if (/^[0-9a-f]{32}$/.test(item.id)) void given.blob.remove(given.blobNamespace, item, join(filesDir, item.id))
    },
    purgeAccountKeepMessages(account) {
      const found = store.memberOfAccount(account)
      if (!found) return
      if (sockets.has(found.id) || voices.has(found.id)) place.voice.putOut(found.id, 'banned')
      store.setLeft(found.id, true)
      place.e2ee.reconcileChannelAccess({ memberIds: new Set([found.id]) })
      store.anonymizeMember(found.id)
      place.e2ee.clearOwner(found.id)
      place.members.announce(found.id)
    },
    hideAccountMessagesLive(account) {
      const found = store.memberOfAccount(account)
      if (!found) return 0
      const recent = store.messagesByAuthor(found.id, 500)
      for (const one of recent) {
        place.safety.toOthersIn(one.channel, { t: 'unsaid', channel: one.channel, message: one.id }, found.id)
      }
      return recent.length
    },
    catchupForAccount(account, opts) {
      const found = store.memberOfAccount(account)
      if (!found || found.banned || found.left) return []
      return place.catchup.catchupForMember(found, opts)
    },
    syncAvatar(account, avatar) {
      const found = store.memberOfAccount(account)
      if (!found) return
      if (found.avatar !== avatar) store.setAvatar(found.id, avatar)
      place.members.announce(found.id)
    },
    syncMood(account, _mood) {
      const found = store.memberOfAccount(account)
      if (!found) return
      if (found.mood !== null) store.setMood(found.id, null)
      place.members.announce(found.id)
    },
    syncHandle(account, handle, prevHandle, passExp) {
      const found = store.memberOfAccount(account)
      if (!found) return
      const clean = cleanName(handle)
      if (!clean) return
      const prevExp = store.handleExp(found.id)
      if (typeof passExp === 'number' && Number.isFinite(passExp) && passExp > 0 && prevExp > 0 && passExp < prevExp) return
      if (found.name.toLowerCase() === clean.toLowerCase() && store.localNamed(found.id)) {
        store.setLocalNamed(found.id, false)
      }
      const oldHandle = found.handle || prevHandle || ''
      const rawProfile = given.accountDisplayName?.of(account)
      const homeKnowsDisplay = rawProfile !== undefined
      const followsHandle = !store.localNamed(found.id) && (
        homeKnowsDisplay
          ? !cleanName(rawProfile ?? '')
          : (!oldHandle || found.name.toLowerCase() === oldHandle.toLowerCase())
      )
      const wantsRename = followsHandle && !store.named(found.id) && found.name !== clean
      const canRename = wantsRename && !place.door.nameInUse(clean, found.id)
      if (canRename) store.rename(found.id, clean)
      if (homeKnowsDisplay || !wantsRename || canRename) {
        store.setProfileMeta(found.id, { handle: clean })
        if (typeof passExp === 'number' && passExp > 0) store.setHandleExp(found.id, passExp)
      }
      place.members.announce(found.id)
    },
    syncDisplayName(account, displayName) {
      const found = store.memberOfAccount(account)
      if (!found || store.named(found.id)) return
      const clean = cleanName(displayName)
      if (!clean) return
      if (found.name.toLowerCase() === clean.toLowerCase() && store.localNamed(found.id)) {
        store.setLocalNamed(found.id, false)
      }
      if (found.name === clean || store.localNamed(found.id) || place.door.nameInUse(clean, found.id)) return
      if (!found.handle) store.setProfileMeta(found.id, { handle: found.name })
      store.rename(found.id, clean)
      place.members.announce(found.id)
    },
    syncPresence(account) {
      if (sockets.size === 0) return
      const found = store.memberOfAccount(account)
      if (!found || found.left || found.banned) return
      if (voices.has(found.id)) return
      if (sockets.has(found.id)) {
        const nowOnline = !given.accountInvisible?.(account)
        if (place.members.lastOnline(found.id) === nowOnline) return
      }
      place.members.announce(found.id)
    },
    syncStatus: (account) => announceAgain(account),
    syncBadges: (account) => announceAgain(account),
    syncClient: (account) => announceAgain(account, true),
    kickSession(account, sid) {
      const found = store.memberOfAccount(account)
      if (!found) return
      store.removePasskeysForSid(found.id, sid)
      store.removeDevicesForSid(found.id, sid)
      store.clearEmailForSid(found.id, sid)
      place.door.clearCodesForMember(found.id, { sid })
      const mine = sockets.get(found.id)
      if (!mine) return
      let kicked = false
      for (const socket of [...mine]) {
        const orphanedDevice = !socket.data.accountAuthed && (!socket.data.key || !store.isLocalLinkedDevice(socket.data.key, found.id))
        if (socket.data.sid !== sid && !orphanedDevice) continue
        kicked = true
        mine.delete(socket)
        place.uploads.delete(socket.data.upload)
        if (holders.get(found.id) === socket) place.voice.leave(found.id, true)
        socket.close(4002)
      }
      if (mine.size === 0) sockets.delete(found.id)
      if (kicked) place.members.announce(found.id)
    },
    kickOtherSessions(account, keepSid) {
      const found = store.memberOfAccount(account)
      if (!found) return
      store.removeOtherPasskeys(found.id, keepSid)
      store.removeOtherDevices(found.id, keepSid)
      store.clearOtherEmail(found.id, keepSid)
      place.door.clearCodesForMember(found.id, { keepSid })
      const mine = sockets.get(found.id)
      if (!mine) return
      let kicked = false
      for (const socket of [...mine]) {
        if (keepSid && socket.data.sid === keepSid && socket.data.accountAuthed) continue
        kicked = true
        mine.delete(socket)
        place.uploads.delete(socket.data.upload)
        if (holders.get(found.id) === socket) place.voice.leave(found.id, true)
        socket.close(4002)
      }
      if (mine.size === 0) sockets.delete(found.id)
      if (kicked) place.members.announce(found.id)
    },
    async avatarBytes(id) {
      const found = /^[a-f0-9]{32}$/.test(id) ? store.file(id) : null
      if (!found || !isImageType(found.type)) return null
      const bytes = await given.blob.readBytes(given.blobNamespace, found, join(filesDir, found.id))
      return bytes ? { bytes, type: found.type } : null
    },
    syncStaff(account, staff) {
      const found = store.memberOfAccount(account)
      if (!found) return
      let demoted: string[] = []
      if (given.open && staff && given.isPlatformOwner?.(account)) {
        const currentOwner = store.members().find((m) => m.admin && !m.left && !m.banned) ?? null
        if (!currentOwner || !(currentOwner.account && given.isPlatformOwner(currentOwner.account))) {
          demoted = store.makeAdmin(found.id)
        }
      }
      const theirs = sockets.get(found.id)
      if (theirs && theirs.size > 0) {
        for (const socket of theirs) tell(socket, { t: 'staff', staff })
        if (given.accountClient) {
          const roleMap = store.allMemberRoles()
          for (const row of store.members()) {
            if (row.left || !row.account) continue
            const payload = JSON.stringify({ t: 'member', member: place.members.memberOf(row, found.id, roleMap, staff) } satisfies ServerMessage)
            for (const socket of theirs) socket.send(payload)
          }
        }
      }
      place.members.announce(found.id)
      for (const prevId of demoted) {
        place.members.announce(prevId)
        place.rights.changed({ memberIds: new Set([prevId]) })
      }
      if (theirs && theirs.size > 0) {
        const caps = place.rights.placeCaps(found.id)
        for (const socket of theirs) tell(socket, { t: 'caps', caps })
      }
      if (given.open) {
        for (const socket of theirs ?? []) tell(socket, { t: 'channels', channels: place.rooms.channelsFor(found.id) })
      }
    },
    markAllReadForAccount(account) {
      const found = store.memberOfAccount(account)
      if (!found || found.banned || found.left) return false
      let changed = false
      for (const one of place.rooms.channelsFor(found.id)) {
        if (one.kind !== 'text' || !place.rights.mayIn(found.id, one.id)) continue
        const latest = store.latestIn(one.id)
        const prev = store.readUpTo(found.id, one.id) ?? 0
        if (latest > prev) changed = true
        store.setReadUpTo(found.id, one.id, latest)
      }
      const reads = place.reads.readsOf(found.id)
      if (changed) {
        const theirs = sockets.get(found.id)
        if (theirs && theirs.size > 0) {
          const text = JSON.stringify({ t: 'reads', reads } satisfies ServerMessage)
          for (const socket of theirs) socket.send(text)
        }
      }
      place.reads.syncAccountReads(found.id, reads)
      if (changed) given.onRoomsCleared?.(account, [], true)
      return true
    },
    agentChannelsForAccount(account, roomNotify) {
      const found = activeMember(account)
      if (!found) return null
      const rich = place.members.roleOf(found.id)
      const hidden = hiddenAuthorSetFor(found.id)
      const channels: AgentChannelSummary[] = []
      for (const ch of place.rooms.channelsFor(found.id)) {
        if (ch.kind !== 'text' || !place.rights.mayIn(found.id, ch.id)) continue
        const pairedRoom = place.rights.roomOf(ch.id)
        const canWrite = place.rights.writesIn(rich, ch.id) && !place.moderation.pausedIn(pairedRoom?.id ?? ch.id, found.id)
        const counts = unreadCountsFor(found.id, ch.id, hidden, roomNotify)
        channels.push({ channelId: ch.id, name: ch.name, unread: counts.unread, mentions: counts.mentions, canWrite })
      }
      return { serverName: place.page.info().name, channels }
    },
    agentChannelMeta(account, channelId) {
      const found = activeMember(account)
      if (!found) return null
      const ch = store.channel(channelId)
      if (!ch || ch.kind !== 'text' || !place.rights.mayIn(found.id, ch.id)) return null
      const rich = place.members.roleOf(found.id)
      const pairedRoom = place.rights.roomOf(ch.id)
      const canWrite = place.rights.writesIn(rich, ch.id) && !place.moderation.pausedIn(pairedRoom?.id ?? ch.id, found.id)
      return { serverName: place.page.info().name, channelName: ch.name, canWrite }
    },
    agentReadChannel(account, channelId, opts) {
      const found = activeMember(account)
      if (!found) return null
      const ch = store.channel(channelId)
      if (!ch || ch.kind !== 'text' || !place.rights.mayIn(found.id, ch.id)) return null
      const rich = place.members.roleOf(found.id)
      const pairedRoom = place.rights.roomOf(ch.id)
      const canWrite = place.rights.writesIn(rich, ch.id) && !place.moderation.pausedIn(pairedRoom?.id ?? ch.id, found.id)
      const hidden = hiddenAuthorSetFor(found.id)
      const limit = Math.max(1, Math.min(50, Math.round(opts.limit || 30)))
      const { messages, more } = store.history(ch.id, opts.before)
      const visible = messages.filter((m) => !hidden.has(m.author))
      const notes = visible.slice(-limit).map(toAgentNote)
      const counts = unreadCountsFor(found.id, ch.id, hidden, opts.roomNotify)
      return {
        serverName: place.page.info().name,
        channelName: ch.name,
        canWrite,
        unread: counts.unread,
        mentions: counts.mentions,
        notes,
        more: more || visible.length > limit,
      }
    },
    agentUnreadChannelNotes(account, channelId, limit) {
      const found = activeMember(account)
      if (!found) return []
      const ch = store.channel(channelId)
      if (!ch || ch.kind !== 'text' || !place.rights.mayIn(found.id, ch.id)) return []
      const hidden = hiddenAuthorSetFor(found.id)
      const upTo = store.readUpTo(found.id, ch.id) ?? place.reads.initialReadUpTo(found.id, ch.id)
      const max = Math.max(1, Math.min(50, Math.round(limit || 20)))
      const { messages } = store.history(ch.id)
      return messages
        .filter((m) => m.id > upTo && m.author !== found.id && !hidden.has(m.author) && !m.sound && !m.event)
        .slice(-max)
        .map(toAgentNote)
    },
    agentSearchChannels(account, query, limit, sort: SearchSort = 'newest') {
      const found = activeMember(account)
      if (!found) return null
      const readable = place.rooms.channelsFor(found.id).filter((ch) => ch.kind === 'text' && place.rights.mayIn(found.id, ch.id))
      if (!readable.length) return { serverName: place.page.info().name, hits: [] }
      const { query: parsed, exact } = parseSearchTerms(query)
      if (!searchAsks(parsed)) return { serverName: place.page.info().name, hits: [] }
      let texts = readable
      if (parsed.in) {
        const needle = foldWord(parsed.in.trim())
        const bare = (name: string): string => foldWord(name.trim()).replace(/^[^\p{L}\p{N}]+/gu, '').trim()
        const exactCh = readable.filter((one) => {
          const f = foldWord(one.name.trim())
          return f === needle || bare(one.name) === needle
        })
        texts = exactCh.length ? exactCh : readable.filter((one) => foldWord(one.name.trim()).includes(needle))
      }
      if (!texts.length) return { serverName: place.page.info().name, hits: [] }
      const textIds = texts.map((c) => c.id)
      const threads = store.threadsFor(textIds)
      let authors: string[] | undefined
      if (parsed.from) {
        const needle = foldWord(parsed.from.trim())
        const allMembers = store.members()
        const exactAuthors = allMembers.filter((row) =>
          foldWord(row.name.trim()) === needle
          || (!!row.handle && foldWord(row.handle.trim()) === needle),
        )
        const matched = exactAuthors.length
          ? exactAuthors
          : allMembers.filter((row) =>
              foldWord(row.name.trim()).startsWith(needle)
              || (!!row.handle && foldWord(row.handle.trim()).startsWith(needle)),
            )
        authors = matched.map((row) => row.id)
      }
      const hidden = hiddenAuthorSetFor(found.id)
      const chNameById = new Map(readable.map((c) => [c.id, c.name]))
      const threadById = new Map(threads.map((t) => [t.id, t]))
      const foundMsgs = store.search(
        [...textIds, ...threads.map((t) => t.id)],
        {
          words: parsed.words,
          exact,
          ...(authors ? { authors } : {}),
          ...(parsed.mentions ? { mentions: parsed.mentions } : {}),
          ...(parsed.pinned !== undefined ? { pinned: parsed.pinned } : {}),
          ...(parsed.has ? { has: parsed.has } : {}),
          ...(parsed.since !== undefined ? { since: parsed.since } : {}),
          ...(parsed.until !== undefined ? { until: parsed.until } : {}),
        },
        undefined,
        sort,
      )
      const max = Math.max(1, Math.min(50, Math.round(limit || 20)))
      const hits: AgentChannelHit[] = []
      for (const m of foundMsgs.messages) {
        if (hidden.has(m.author)) continue
        const thread = threadById.get(m.channel)
        const parentName = thread ? chNameById.get(thread.parent) : undefined
        hits.push({
          channelId: m.channel,
          channelName: thread ? (parentName ? `${parentName} › ${thread.name}` : thread.name) : (chNameById.get(m.channel) ?? m.channel),
          ...(thread ? { parentChannelId: thread.parent } : {}),
          id: m.id,
          from: store.accountOfMember(m.author) ?? m.author,
          authorName: m.persona?.name?.trim() || m.name,
          text: m.text,
          at: m.at,
          ...(m.files?.length ? { files: m.files } : {}),
          ...(m.embeds?.length ? { embeds: m.embeds } : {}),
        })
        if (hits.length >= max) break
      }
      return { serverName: place.page.info().name, hits }
    },
    agentMarkChannelRead(account, channelId) {
      const found = activeMember(account)
      if (!found) return false
      const ch = store.channel(channelId)
      if (!ch || ch.kind !== 'text' || !place.rights.mayIn(found.id, ch.id)) return false
      const latest = store.latestIn(ch.id)
      const prev = store.readUpTo(found.id, ch.id) ?? 0
      const prevUnread = place.reads.readOf(found.id, ch.id).unread
      store.setReadUpTo(found.id, ch.id, latest)
      const reads = place.reads.readsOf(found.id)
      if (latest > prev) {
        const theirs = sockets.get(found.id)
        if (theirs && theirs.size > 0) {
          const payload = JSON.stringify({ t: 'reads', reads } satisfies ServerMessage)
          for (const socket of theirs) socket.send(payload)
        }
      }
      place.reads.syncAccountReads(found.id, reads)
      if (prevUnread > 0) given.onRoomsCleared?.(account, [ch.id])
      return true
    },
    agentCanWriteChannel(account, channelId) {
      const perm = checkWritePermission(account, channelId)
      return perm.ok ? { ok: true } : perm
    },
    async agentUploadChannelFile(account, channelId, request, url) {
      const perm = checkWritePermission(account, channelId)
      if (!perm.ok) return perm
      const { found, rich, pairedRoom } = perm
      const ch = store.channel(channelId)
      const policyRoom = pairedRoom ?? ch
      if (policyRoom && ((rich ?? found).player || given.open) && !canIn(rich ?? found, policyRoom, PERM.ATTACH_FILES, store.roles(), store.channelOverrides(policyRoom.id))) {
        return { ok: false, status: 403, error: 'forbidden' }
      }
      const cleanUrl = new URL('/api/files', 'http://localhost')
      for (const k of ['name', 'w', 'h'] as const) {
        const v = url.searchParams.get(k)
        if (v !== null) cleanUrl.searchParams.set(k, v)
      }
      const res = await place.files.upload(request, cleanUrl, { member: found.id, allowDirect: false })
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          error: String(data.error ?? 'upload_failed'),
          ...(typeof data.code === 'string' ? { code: data.code } : {}),
        }
      }
      return { ok: true, file: data as unknown as FileRef }
    },
    agentSendChannel(account, channelId, rawText, reply, rawPersona, rawFiles) {
      const perm = checkWritePermission(account, channelId)
      if (!perm.ok) return perm
      const { found, rich, pairedRoom } = perm
      const text = cleanMessageText(rawText)
      const wanted = Array.isArray(rawFiles) ? rawFiles : []
      if (wanted.length > FILES_MAX) return { ok: false, status: 400, error: 'too_many_files' }
      const files: FileRef[] = []
      for (const fileId of wanted) {
        const kept = typeof fileId === 'string' ? store.file(fileId) : null
        if (!kept || kept.encrypted) return { ok: false, status: 400, error: 'bad_file' }
        const spoiler = isSpoilerFileName(kept.name ?? undefined)
        files.push(isImageType(kept.type)
          ? { id: kept.id, type: kept.type, width: kept.width, height: kept.height, size: kept.size, ...(spoiler ? { spoiler: true } : {}) }
          : { id: kept.id, type: kept.type, width: isVideoType(kept.type) ? kept.width : 0, height: isVideoType(kept.type) ? kept.height : 0, ...(kept.name ? { name: kept.name } : {}), size: kept.size, ...(isVideoType(kept.type) && kept.poster ? { poster: kept.poster } : {}), ...(spoiler ? { spoiler: true } : {}) })
      }
      if (!text && !files.length) return { ok: false, status: 400, error: 'empty' }
      if (text.length > MESSAGE_MAX) return { ok: false, status: 400, error: 'too_long' }
      const ch = store.channel(channelId)
      const policyRoom = pairedRoom ?? ch
      if (files.length > 0 && policyRoom && ((rich ?? found).player || given.open) && !canIn(rich ?? found, policyRoom, PERM.ATTACH_FILES, store.roles(), store.channelOverrides(policyRoom.id))) {
        return { ok: false, status: 403, error: 'forbidden' }
      }
      const policyChId = pairedRoom?.id ?? channelId
      const guard = place.safety.screenBeforeWrite({
        id: found.id,
        me: rich ?? found,
        channelId,
        scopedChannelId: channelId,
        policyChannelId: policyChId,
        text,
      })
      if (guard.outcome === 'reject') {
        return { ok: false, status: guard.code === 'slow_down' ? 429 : guard.code === 'paused' ? 403 : 400, error: guard.code }
      }
      const rawReply = typeof reply === 'number' && Number.isInteger(reply) && reply > 0 ? reply : undefined
      const replyTarget = rawReply ? store.message(rawReply) : null
      const validReply = replyTarget && replyTarget.channel === channelId ? rawReply : undefined
      const realHandle = (rich ?? found).handle || found.name
      const persona = cleanMessagePersona(rawPersona, realHandle)
      if (persona?.avatar) {
        const av = persona.avatar
        const ok = isPresetAvatar(av) || !!store.file(av)?.type.startsWith('image/') || !!given.accountAvatar?.has?.(av) || av === place.members.avatarOf(rich ?? found)
        if (!ok) delete persona.avatar
      }
      const broadcast = place.notify.broadcastOf(found.id, text, false)
      const said = store.write(channelId, found.id, text, files, validReply, undefined, undefined, false, persona ?? null, undefined, broadcast)
      if (guard.outcome === 'shadow_echo') {
        store.unsay(said.id, false)
        return { ok: true, note: toAgentNote(said) }
      }
      place.rooms.toWhoMay(channelId, { t: 'message', message: said }, found.id)
      store.setReadUpTo(found.id, channelId, said.id)
      place.rooms.recordRoomVisit(policyChId, found.id)
      place.reads.tellRead(found.id, channelId)
      const taggedAccounts = place.notify.tellTagged(said, broadcast)
      place.notify.tellRoomMessage(said, taggedAccounts)
      if (text) {
        place.safety.reviewAfterWrite({
          id: found.id,
          me: rich ?? found,
          channelId,
          scopedChannelId: channelId,
          policyChannelId: policyChId,
          messageId: said.id,
          text,
        })
      }
      return { ok: true, note: toAgentNote(said) }
    },
  } satisfies Partial<Live>
}
