import { cleanMessagePersona, isPresetAvatar } from '../../../shared/profiles'
import { isValidEncryptedEnvelope, type EncryptedMessageEnvelope } from '../../../shared/e2ee'
import {
  cleanFileMeta, cleanMessageText, cleanNonce, customEmojiTokenName, FILES_MAX, isEmoji, isImageType, isSpoilerFileName,
  isVideoType, MESSAGE_MAX, pictureName, PURGE_MAX, REACTIONS_MAX, type ErrorCode, type FileRef, type Message,
  type ServerMessage,
} from '../../../shared/protocol'
import { canIn, PERM } from '../../../shared/roles'
import { foldWord, parseSearchTerms, searchAsks, type SearchSort } from '../../../shared/search'
import type { Handlers, Place } from '../types'

/** Writing in a text channel: messages, reactions, pins, search, and how far one has read. */
export const chatMessages = (place: Place) => {
  const { given, store, sockets, tell, fail } = place
  const hubActivity = (roomId: string, id: string, posted: boolean, sid: string | null, ua: string): void => {
    const writer = store.accountOfMember(id)
    if (writer && posted) { try { given.onMetricActivity?.(writer, sid, ua) } catch { /* telemetry */ } }
    if (!given.onHubActivity) return
    const room = store.channel(roomId)
    if (!room || room.owner) return
    const account = store.accountOfMember(id)
    if (account) { try { given.onHubActivity(account, posted, sid, ua) } catch { /* telemetry */ } }
  }
  return {
    say({ ws, id, me }, message) {
      const nonce = cleanNonce(message.nonce)
      // The same send come again (its answer was lost with the connection): the message already written, to the sender.
      const already = nonce ? store.sentAs(id, nonce) : null
      if (already) return tell(ws, { t: 'message', message: already })
      const failSay = (code: ErrorCode): void => tell(ws, { t: 'error', code, ...(nonce ? { nonce } : {}) })
      const ch = store.channel(message.channel)
      if (!ch || ch.kind !== 'text') return failSay('bad')
      const isEncryptedChannel = Boolean(ch.encrypted)
      let e2ee: EncryptedMessageEnvelope | null = null
      if (message.e2ee !== undefined) {
        if (
          !isEncryptedChannel
          || !isValidEncryptedEnvelope(message.e2ee)
          || !place.e2ee.isActiveDevice(id, message.e2ee.sender_device)
        ) return failSay('bad')
        e2ee = message.e2ee
      } else if (isEncryptedChannel) {
        return failSay('bad')
      }
      const text = e2ee ? '' : cleanMessageText(message.text)
      const fileMeta = e2ee ? {} : cleanFileMeta(message.fileMeta)
      // Files are named by the id the upload gave back; anything else is not one of ours.
      const wanted = Array.isArray(message.files) ? message.files.slice(0, FILES_MAX) : []
      const files: FileRef[] = []
      for (const fileId of wanted) {
        const found = typeof fileId === 'string' ? store.file(fileId) : null
        if (!found) return failSay('bad')
        if (isEncryptedChannel && !found.encrypted) return failSay('bad')
        if (!isEncryptedChannel && found.encrypted) return failSay('bad')
        if (found.encrypted) {
          files.push({ id: found.id, type: 'application/octet-stream', width: 0, height: 0, size: found.size, encrypted: true })
          continue
        }
        const meta = fileMeta[found.id]
        const spoiler = meta?.spoiler === true || isSpoilerFileName(found.name ?? undefined)
        const alt = meta?.alt
        files.push(isImageType(found.type)
          ? { id: found.id, type: found.type, width: found.width, height: found.height, ...(meta?.name ? { name: pictureName(meta.name, found.type) } : {}), size: found.size, ...(spoiler ? { spoiler: true } : {}), ...(alt ? { alt } : {}) }
          : { id: found.id, type: found.type, width: isVideoType(found.type) ? found.width : 0, height: isVideoType(found.type) ? found.height : 0, ...(found.name ? { name: found.name } : {}), size: found.size, ...(isVideoType(found.type) && found.poster ? { poster: found.poster } : {}), ...(spoiler ? { spoiler: true } : {}), ...(alt ? { alt } : {}) })
      }
      if (!e2ee && ((!text && !files.length) || text.length > MESSAGE_MAX)) return failSay('bad')
      const pairedRoom = place.rights.roomOf(message.channel)
      const policyRoom = pairedRoom ?? ch
      if (!place.rights.mayIn(id, message.channel)) return failSay(place.rights.keptOut(id, message.channel))
      if (!place.rights.writesIn(me, message.channel)) return failSay('readonly')
      if (files.length > 0 && policyRoom && (me.player || given.open) && !canIn(me, policyRoom, PERM.ATTACH_FILES, store.roles(), store.channelOverrides(policyRoom.id))) return failSay('forbidden')
      // Paused there by a mod: read, never written. A text with no room of its own is its own scope.
      if (place.moderation.pausedIn(pairedRoom?.id ?? message.channel, id)) return failSay('paused')
      const reply = typeof message.reply === 'number' && Number.isInteger(message.reply) && message.reply > 0 ? message.reply : undefined
      const policyChId = pairedRoom?.id ?? message.channel
      // Run flood control and member shadow-containment even on E2EE messages, passing empty text
      // so zero content screening inspects ciphertext while moderation & rate limits stay intact.
      const guard = place.safety.screenBeforeWrite({
        id,
        me,
        channelId: message.channel,
        scopedChannelId: message.channel,
        policyChannelId: policyChId,
        text: e2ee ? '' : text,
      })
      if (guard.outcome === 'reject') return failSay(guard.code)
      const realHandle = me.handle || me.name
      const persona = e2ee ? undefined : cleanMessagePersona(message.persona, realHandle)
      if (persona?.avatar) {
        const av = persona.avatar
        const ok = isPresetAvatar(av) || !!store.file(av)?.type.startsWith('image/') || !!given.accountAvatar?.has?.(av) || av === place.members.avatarOf(me)
        if (!ok) delete persona.avatar
      }
      const broadcast = place.notify.broadcastOf(id, text, Boolean(e2ee))
      const said = store.write(message.channel, id, text, files, reply, undefined, nonce, message.quiet === true, persona ?? null, e2ee, broadcast)
      if (guard.outcome === 'shadow_echo') {
        // Silent containment: purge severe content from DB immediately and echo only to sender so zero other users ever see it.
        store.unsay(said.id, false)
        for (const socket of sockets.get(id) ?? []) tell(socket, { t: 'message', message: said })
        return
      }
      place.rooms.toWhoMay(message.channel, { t: 'message', message: said }, id)
      // Writing in a channel is having read it.
      const prevUnreadBeforeSay = place.reads.readOf(id, message.channel).unread
      store.setReadUpTo(id, message.channel, said.id)
      place.rooms.recordRoomVisit(policyChId, id)
      hubActivity(policyChId, id, true, ws.data.sid, ws.data.metricUA ?? '')
      {const account=store.accountOfMember(id); if(account)try{given.onMetricAction?.(account,ws.data.sid,ws.data.metricUA??'','message',String(said.id))}catch{/* telemetry */}}
      place.reads.tellRead(id, message.channel)
      if (prevUnreadBeforeSay > 0) {
        place.reads.syncAccountReads(id)
        const acc = store.accountOfMember(id)
        if (acc) given.onRoomsCleared?.(acc, [message.channel])
      }
      const taggedAccounts = place.notify.tellTagged(said, broadcast)
      place.notify.tellRoomMessage(said, taggedAccounts)
      if (text) {
        place.safety.reviewAfterWrite({
          id,
          me,
          channelId: message.channel,
          scopedChannelId: message.channel,
          policyChannelId: policyChId,
          messageId: said.id,
          text,
        })
      }
    },
    edit({ ws, id, me }, message) {
      const target = typeof message.message === 'number' ? store.message(message.message) : null
      if (!target) return fail(ws, 'bad')
      if (target.author !== id) return fail(ws, 'forbidden')
      const ch = store.channel(target.channel)
      const needsE2ee = Boolean(target.e2ee || ch?.encrypted)
      let e2ee: EncryptedMessageEnvelope | null = null
      if (needsE2ee) {
        if (!isValidEncryptedEnvelope(message.e2ee) || !place.e2ee.isActiveDevice(id, message.e2ee.sender_device)) return fail(ws, 'bad')
        e2ee = message.e2ee
      } else if (message.e2ee !== undefined) {
        return fail(ws, 'bad')
      }
      const text = e2ee ? '' : cleanMessageText(message.text)
      if (target.wizz || target.sound || target.event || (!e2ee && ((!text && !target.files?.length) || text.length > MESSAGE_MAX))) return fail(ws, 'bad')
      const pairedRoom = place.rights.roomOf(target.channel)
      if (!place.rights.mayIn(id, target.channel)) return fail(ws, place.rights.keptOut(id, target.channel))
      if (!place.rights.writesIn(me, target.channel)) return fail(ws, 'readonly')
      const policyChId = pairedRoom?.id ?? target.channel
      if (place.moderation.pausedIn(policyChId, id)) return fail(ws, 'paused')
      const guard = place.safety.screenBeforeWrite({
        id,
        me,
        channelId: target.channel,
        scopedChannelId: target.channel,
        policyChannelId: policyChId,
        text: e2ee ? '' : text,
        skipFlood: true,
        isEdit: true,
      })
      if (guard.outcome === 'reject') return fail(ws, guard.code)
      if (guard.outcome === 'shadow_noop') {
        const ghost: Message = { ...target, text, edited: Date.now() }
        for (const socket of sockets.get(id) ?? []) tell(socket, { t: 'edited', channel: target.channel, message: ghost })
        return
      }
      if (guard.outcome === 'shadow_echo') {
        const policyCh = pairedRoom ?? store.channel(target.channel)
        const wasPinned = Boolean(policyCh?.pins?.includes(target.id))
        store.unsay(target.id)
        place.safety.toOthersIn(target.channel, { t: 'unsaid', channel: target.channel, message: target.id }, id)
        if (wasPinned) place.rooms.broadcastChannels()
        const ghost: Message = { ...target, text, edited: Date.now() }
        for (const socket of sockets.get(id) ?? []) tell(socket, { t: 'edited', channel: target.channel, message: ghost })
        return
      }
      const edited = store.edit(target.id, text, e2ee)
      if (!edited) return fail(ws, 'bad')
      place.rooms.toWhoMay(target.channel, { t: 'edited', channel: target.channel, message: edited }, id)
      if (text) {
        place.safety.reviewAfterWrite({
          id,
          me,
          channelId: target.channel,
          scopedChannelId: target.channel,
          policyChannelId: policyChId,
          messageId: edited.id,
          text,
        })
      }
    },
    unsay({ ws, id, me }, message) {
      const target = typeof message.message === 'number' ? store.message(message.message) : null
      if (!target) return fail(ws, 'bad')
      const policyCh = place.rights.roomOf(target.channel) ?? store.channel(target.channel)
      if (target.author !== id && (!policyCh || !place.rights.channelCaps(id, policyCh, { member: me }).deleteOthersMsg)) return fail(ws, 'forbidden')
      if (target.author !== id) {
        const guard = place.moderation.guardAntiNuke(me, 'msg_delete', { count: 1 })
        if (!guard.ok) return tell(ws, { t: 'error', code: 'slow_down', wait: guard.wait })
      }
      const wasPinned = !!policyCh?.pins?.includes(target.id)
      store.unsay(target.id)
      place.rooms.toWhoMay(target.channel, { t: 'unsaid', channel: target.channel, message: target.id })
      if (target.author !== id) place.moderation.logMod(policyCh?.id ?? '', me, 'delete', store.member(target.author), target.text.slice(0, 120))
      if (wasPinned) place.rooms.broadcastChannels()
    },
    purge({ ws, id, me }, message) {
      // `/delete N`: a text channel's last N messages, by whoever may manage messages there; one line in its log.
      const channel = typeof message.channel === 'string' ? store.channel(message.channel) : null
      const count = message.count
      if (!channel || channel.kind !== 'text' || typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > PURGE_MAX) return fail(ws, 'bad')
      if (!place.rights.mayIn(id, channel.id)) return fail(ws, place.rights.keptOut(id, channel.id))
      if (!place.rights.channelCaps(id, channel, { member: me }).purgeMessages) return fail(ws, 'forbidden')
      const guard = place.moderation.guardAntiNuke(me, 'purge', { count: 1 })
      if (!guard.ok) return tell(ws, { t: 'error', code: 'slow_down', wait: guard.wait })
      const ids = store.lastSaid(channel.id, count)
      const wasPinned = ids.some((one) => channel.pins?.includes(one))
      // All of them or none, then everyone told.
      store.atOnce(() => { for (const one of ids) store.unsay(one) })
      for (const one of ids) place.rooms.toWhoMay(channel.id, { t: 'unsaid', channel: channel.id, message: one })
      if (ids.length) place.moderation.logMod(channel.id, me, 'purge', null, String(ids.length))
      if (wasPinned) place.rooms.broadcastChannels()
    },
    react({ ws, id }, message) {
      const target = typeof message.message === 'number' ? store.message(message.message) : null
      if (!target || !isEmoji(message.emoji)) return fail(ws, 'bad')
      if (!place.rights.mayIn(id, target.channel)) return fail(ws, place.rights.keptOut(id, target.channel))
      const under = target.reactions ?? []
      const customName = customEmojiTokenName(message.emoji)
      const alreadyMine = under.some((item) => item.emoji === message.emoji && item.by.includes(id))
      if (customName && !alreadyMine && !store.customEmojiByName(customName)) return fail(ws, 'bad')
      if (!under.some((item) => item.emoji === message.emoji) && under.length >= REACTIONS_MAX) return fail(ws, 'bad')
      store.react(target.id, id, message.emoji)
      if(!alreadyMine){const account=store.accountOfMember(id);if(account)try{given.onMetricAction?.(account,ws.data.sid,ws.data.metricUA??'','reaction',JSON.stringify([target.id,message.emoji]))}catch{/* telemetry */}}
      given.onTelemetry?.('feat_reaction', 'room')
      place.rooms.toWhoMay(target.channel, { t: 'reactions', channel: target.channel, message: target.id, reactions: store.reactionsOf([target.id]).get(target.id) ?? [] }, id)
    },
    typing({ ws, id }, message) {
      if (store.channel(message.channel)?.kind !== 'text' || !place.rights.mayIn(id, message.channel)) return
      const text = JSON.stringify({ t: 'typing', channel: message.channel, member: id } satisfies ServerMessage)
      for (const [member, theirs] of sockets) {
        if (!place.rights.mayIn(member, message.channel) || place.members.isHiddenMember(id, member)) continue
        for (const socket of theirs) if (socket !== ws) socket.send(text)
      }
    },
    pins({ ws, id }, message) {
      const room = typeof message.channel === 'string' ? store.channel(message.channel) : null
      if (!room || (room.kind !== 'voice' && room.kind !== 'text')) return fail(ws, 'bad')
      if (!place.rights.mayIn(id, room.id)) return fail(ws, place.rights.keptOut(id, room.id))
      const messages = (room.pins ?? []).map((one) => store.message(one)).filter((one): one is Message => !!one && place.rights.mayIn(id, one.channel) && !place.members.isHiddenMember(one.author, id))
      if (message.shown === true) given.onTelemetry?.('feat_pins', 'shown')
      return tell(ws, { t: 'pins', channel: room.id, messages })
    },
    search({ ws, id }, message) {
      if (typeof message.q !== 'string' || message.q.length > 500) return fail(ws, 'bad')
      const { query, exact } = parseSearchTerms(message.q)
      const before = typeof message.before === 'number' && Number.isSafeInteger(message.before) && message.before > 0 ? message.before : undefined
      const sort: SearchSort = message.sort === 'oldest' ? 'oldest' : 'newest'
      if (!searchAsks(query)) return tell(ws, { t: 'found', q: message.q, messages: [], more: false, words: [], sort, ...(before ? { before } : {}) })
      if (!before && query.mentions && foldWord(query.mentions) === foldWord(store.member(id)?.name ?? '')) {
        given.onTelemetry?.('feat_mentions', 'self_search')
      }
      // The texts this member may read (including voice-paired chats and child threads), or the one named.
      const readableTexts = place.rooms.channelsFor(id).filter((one) => one.kind === 'text' && place.rights.mayIn(id, one.id))
      let texts = readableTexts
      if (query.in) {
        const needle = foldWord(query.in.trim())
        const bare = (name: string): string => foldWord(name.trim()).replace(/^[^\p{L}\p{N}]+/gu, '').trim()
        const exactCh = readableTexts.filter((one) => {
          const f = foldWord(one.name.trim())
          return f === needle || bare(one.name) === needle
        })
        texts = exactCh.length
          ? exactCh
          : readableTexts.filter((one) => foldWord(one.name.trim()).includes(needle))
      }
      const textIds = texts.map((one) => one.id)
      const threadIds = store.threadsFor(textIds).map((t) => t.id)
      let authors: string[] | undefined
      if (query.from) {
        const needle = foldWord(query.from.trim())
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
      const found = store.search(
        [...textIds, ...threadIds],
        {
          words: query.words,
          exact,
          ...(authors ? { authors } : {}),
          ...(query.mentions ? { mentions: query.mentions } : {}),
          ...(query.pinned !== undefined ? { pinned: query.pinned } : {}),
          ...(query.has ? { has: query.has } : {}),
          ...(query.since !== undefined ? { since: query.since } : {}),
          ...(query.until !== undefined ? { until: query.until } : {}),
        },
        before,
        sort,
      )
      return tell(ws, { t: 'found', q: message.q, messages: found.messages.filter((m) => !place.members.isHiddenMember(m.author, id)), more: found.more, words: query.words, sort, ...(before ? { before } : {}) })
    },
    history({ ws, id }, message) {
      if (store.channel(message.channel)?.kind !== 'text') return fail(ws, 'bad')
      if (!place.rights.mayIn(id, message.channel)) return fail(ws, place.rights.keptOut(id, message.channel))
      const roomId = place.rights.roomOf(message.channel)?.id ?? message.channel
      place.rooms.recordRoomVisit(roomId, id)
      hubActivity(roomId, id, false, ws.data.sid, ws.data.metricUA ?? '')
      const shown = (list: Message[]): Message[] => list.filter((m) => !place.members.isHiddenMember(m.author, id))
      const at = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined)
      const around = at(message.around), after = at(message.after)
      if (around) {
        const page = store.historyAround(message.channel, around)
        // Deleted, or never there: an empty page around it says so.
        if (!page) return tell(ws, { t: 'history', channel: message.channel, messages: [], more: false, newer: false, around })
        return tell(ws, { t: 'history', channel: message.channel, messages: shown(page.messages), more: page.more, newer: page.newer, around })
      }
      if (after) {
        const page = store.historyAfter(message.channel, after)
        return tell(ws, { t: 'history', channel: message.channel, messages: shown(page.messages), more: true, newer: page.newer, after })
      }
      const before = typeof message.before === 'number' && Number.isSafeInteger(message.before) && message.before >= 0 ? message.before : undefined
      const hist = store.history(message.channel, before)
      tell(ws, { t: 'history', channel: message.channel, messages: shown(hist.messages), more: hist.more, ...(before !== undefined ? { before } : {}) })
    },
    read({ ws, id }, message) {
      const channelId = String(message.channel ?? '')
      if (store.channel(channelId)?.kind !== 'text' || !place.rights.mayIn(id, channelId)) return fail(ws, 'bad')
      const upTo = Number(message.upTo)
      if (!Number.isSafeInteger(upTo) || upTo < 0) return fail(ws, 'bad')
      const rewind = message.rewind === true
      const clamped = Math.min(upTo, store.latestIn(channelId))
      const prev = store.readUpTo(id, channelId)
      const prevUnread = !rewind ? place.reads.readOf(id, channelId).unread : 0
      store.setReadUpTo(id, channelId, clamped, rewind)
      const moved = prev === null ? clamped > 0 : (rewind ? clamped !== prev : clamped > prev)
      if (!rewind) {
        const roomId = place.rights.roomOf(channelId)?.id ?? channelId
        place.rooms.recordRoomVisit(roomId, id)
        if (moved) hubActivity(roomId, id, false, ws.data.sid, ws.data.metricUA ?? '')
      }
      const mark = place.reads.tellRead(id, channelId, rewind)
      if (ws.data.phone && !mark.unread) given.onReadOnPhone?.(store.accountOfMember(id) ?? '', channelId)
      if (!rewind && moved && !mark.unread && prevUnread > 0) {
        // Sync spaces.unread synchronously BEFORE sending silent clear push so the iOS badge count is exact (0, not stale).
        place.reads.syncAccountReads(id)
        const acc = store.accountOfMember(id)
        if (acc) given.onRoomsCleared?.(acc, [channelId])
      } else if (moved) {
        place.reads.scheduleSyncAccountReads(id)
      }
    },
    readall({ id }) {
      let clearedAny = false
      for (const one of place.rooms.channelsFor(id)) {
        if (one.kind !== 'text' || !place.rights.mayIn(id, one.id)) continue
        const latest = store.latestIn(one.id)
        if (place.reads.readOf(id, one.id).unread > 0) clearedAny = true
        store.setReadUpTo(id, one.id, latest)
      }
      const reads = place.reads.readsOf(id)
      const text = JSON.stringify({ t: 'reads', reads } satisfies ServerMessage)
      for (const socket of sockets.get(id) ?? []) socket.send(text)
      place.reads.syncAccountReads(id, reads)
      if (clearedAny) {
        const acc = store.accountOfMember(id)
        if (acc) given.onRoomsCleared?.(acc, [], true)
      }
    },
  } satisfies Partial<Handlers>
}
