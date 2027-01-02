import { messageRefused } from '../host/cut-watch'
import { join } from 'node:path'
import type { ServerWebSocket } from 'bun'
import { isDeskState } from '../../shared/desk'
import { VOICE_MLS_SUITE } from '../../shared/mls'
import {
  cleanMood, GROUP_MAX, isDmPrivacy, isFriendPrivacy, isGroupId, isPresenceStatus, SUPPORT_BOT_ID, type DmPrivacy, type FriendPrivacy, type HomeClient,
} from '../../shared/home'
import { DEFAULT_PROFILE_ID, isPresetAvatar } from '../../shared/profiles'
import { cleanNonce, cleanReportDetail, isEmoji, REPORT_DETAIL_MIN, reportWhyOf } from '../../shared/protocol'
import { SOUND_BYTES, SOUND_NAME_MAX, SOUND_SECONDS, SOUNDS_MAX, wavSeconds } from '../../shared/soundbox'
import { rateMessage } from '../counts/usage'
import { goodKey, wordsFor } from '../services/push'
import { hasForbiddenIdentityText } from '../services/safety'
import { SPACE_SLUG_RE } from '../host/place-hosts'
import { DAY, pair } from './keys'
import type { DeviceRow, Home, HomeSession } from './types'

/** What someone sends, each kind to what answers it. */
export const messagesOf = (home: Home) => {
  const { mainSlugClean, blob, filesDir, db, sockets, standing, manualStatus, uploads, revokedSids, revokedAll, calls, tell, tellAll } = home
  const {
    address, places, onAvatar, onMood, onPresence, onKickDevice, onKickOtherDevices, rating, push, report, reportWaitSeconds, reportSame, onTelemetry, isStaff, inspectAccount, media,
    inventoryOf, openLoot, setBadgeEquipped,
  } = home.given

  const handlers = {
    message(ws: ServerWebSocket<HomeSession>, raw: string | Buffer): void {
      let message: HomeClient
      try { message = JSON.parse(String(raw)) as HomeClient } catch { return }
      if (!message || typeof message.t !== 'string') return
      const session = ws.data
      const now = performance.now()
      session.tokens = Math.min(60, session.tokens + (now - session.stamp) / 1000 * 10)
      session.stamp = now
      if (session.tokens < 1) { messageRefused(session.account); return tell(ws, { t: 'error', code: 'slow' }) }
      session.tokens -= 1
      if (message.t === 'ping') { tell(ws, { t: 'pong' }); return }
      if (message.t === 'hello') { if (!session.account) void home.door.hello(ws, message.pass, message.device, message.silent === true); else void home.door.refreshHello(ws, message.pass); return }
      const me = session.account
      if (!me) return
      session.asking = message.t
      try { handlers.answer(ws, session, me, message) } finally { session.asking = undefined }
    },
    answer(ws: ServerWebSocket<HomeSession>, session: HomeSession, me: string, message: HomeClient): void {
      switch (message.t) {
        case 'rate_check':
        case 'rate':
        case 'rate_skip': {
          const answer = rateMessage(rating, me, message)
          if (answer) tell(ws, answer)
          return
        }
        case 'add': return void home.friends.add(ws, me, String(message.name ?? ''))
        case 'accept': return home.friends.accept(me, String(message.id))
        case 'remove': return home.friends.remove(me, String(message.id))
        case 'block': return void home.friends.setBlock(ws, me, String(message.id ?? ''), message.on === true, cleanNonce(message.nonce))
        case 'report': {
          // About someone known here, or one of their messages to me: never mine, never between others.
          const nonce = typeof message.nonce === 'string' && message.nonce.length > 0 && message.nonce.length <= 64 ? message.nonce : undefined
          const n = nonce ? { nonce } : {}
          const other = String(message.with)
          const about = home.people.row(other)
          const why = reportWhyOf(message.why)
          if (!why || other === me || !about) return tell(ws, { t: 'error', code: 'bad', ...n })
          const [one, two] = pair(me, other)
          // One of their notes to me, or in a group I am in.
          const raw = typeof message.note === 'number'
            ? db.query('SELECT id, author, text, files, at FROM notes WHERE id = ? AND author = ? AND ((one = ? AND other = ?) OR (one = other AND one IN (SELECT grp FROM group_members WHERE account = ?)))').get(message.note, other, one, two, me) as Parameters<typeof home.notes.noteOf>[0] | null
            : null
          if (typeof message.note === 'number' && !raw) return tell(ws, { t: 'error', code: 'bad', ...n })
          const note = raw ? home.notes.noteOf(raw) : null
          const detail = cleanReportDetail(message.detail)
          // Updated clients always include `detail` on profile reports; legacy clients omitting `detail` stay backwards-compatible.
          const requireDetail = !note && message.detail !== undefined
          if (requireDetail && detail.length < REPORT_DETAIL_MIN) {
            onTelemetry?.('safety_guard', 'report_detail_req')
            return tell(ws, { t: 'error', code: 'detail_required', ...n })
          }
          const reportInput = {
            why, by: me, byName: home.people.row(me)?.name ?? '', place: 'home', about: other, aboutMember: null, aboutName: about.name,
            message: null, note: note?.id ?? null, text: note ? note.text : detail, files: (note?.files ?? []).map((file) => `https://${address}/home/files/${file.id}`),
          }
          // Anti-burst 30 s cooldown never blocks `child` reports or duplicates, and returns exact wait seconds.
          if (why !== 'child' && !reportSame?.(reportInput)) {
            const wait = reportWaitSeconds?.(me) ?? 0
            if (wait > 0) {
              onTelemetry?.('safety_guard', 'report_cooldown')
              return tell(ws, { t: 'error', code: 'slow_down', wait, ...n })
            }
          }
          const took = report?.(reportInput)
          return tell(ws, took === false ? { t: 'error', code: 'slow', ...n } : { t: 'reported', ...n })
        }
        case 'say': {
          const reply = typeof message.reply === 'number' && Number.isInteger(message.reply) && message.reply > 0 ? message.reply : undefined
          return home.say.say(ws, me, String(message.to), String(message.text ?? ''), Array.isArray(message.files) ? message.files.map(String) : [], message.sound, reply, message.call === true, message.streamed === true, cleanNonce(message.nonce), message.persona, message.fileMeta, message.e2ee)
        }
        case 'group': return home.groups.makeGroup(ws, me, String(message.with ?? ''), Array.isArray(message.add) ? message.add.map(String).slice(0, GROUP_MAX) : [], message.name, message.icon)
        case 'leavegroup': return home.groups.leaveGroup(me, String(message.group))
        case 'kickgroup': return home.groups.kickGroup(ws, me, String(message.group ?? ''), String(message.who ?? ''))
        case 'transfergroup': return home.groups.transferGroup(ws, me, String(message.group ?? ''), String(message.to ?? ''))
        case 'icongroup': {
          const id = String(message.group ?? '')
          if (!home.groups.inGroup(id, me)) return
          const icon = home.groups.cleanGroupIcon(message.icon)
          if (icon === undefined) return tell(ws, { t: 'error', code: 'bad' })
          db.query('UPDATE groups SET icon = ? WHERE id = ?').run(icon, id)
          return home.groups.groupChanged(id)
        }
        case 'namegroup': {
          const id = String(message.group)
          if (!home.groups.inGroup(id, me)) return
          const prev = db.query('SELECT name, icon FROM groups WHERE id = ?').get(id) as { name: string; icon: string | null } | null
          if (!prev) return
          const icon = message.icon === undefined ? undefined : home.groups.cleanGroupIcon(message.icon)
          if (message.icon !== undefined && icon === undefined) return tell(ws, { t: 'error', code: 'bad' })
          let renamedTo: string | null = null
          if (message.name !== undefined) {
            const nextName = String(message.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
            if (nextName && hasForbiddenIdentityText(nextName)) return tell(ws, { t: 'error', code: 'bad' })
            if (nextName !== prev.name) {
              db.query('UPDATE groups SET name = ? WHERE id = ?').run(nextName, id)
              renamedTo = nextName
            }
          }
          if (icon !== undefined) db.query('UPDATE groups SET icon = ? WHERE id = ?').run(icon, id)
          home.groups.groupChanged(id)
          if (renamedTo !== null) {
            const actorName = home.people.row(me)?.display_name || home.people.row(me)?.name || me
            home.groups.postGroupSystem(id, me, renamedTo ? `${actorName} a renommé le groupe en « ${renamedTo} »` : `${actorName} a effacé le nom du groupe`)
          }
          return
        }
        case 'sound': {
          const file = String(message.file ?? '')
          const name = String(message.name ?? '').replace(/\s+/g, ' ').trim().slice(0, SOUND_NAME_MAX)
          const kept = home.say.soundsOf(me)
          const rawSound = /^[a-f0-9]{32}$/.test(file)
            ? db.query('SELECT type, name, size FROM files WHERE id = ?').get(file) as { type: string; name: string | null; size: number } | null
            : null
          if (!name || rawSound?.type !== 'audio/wav' || rawSound.size > SOUND_BYTES) return tell(ws, { t: 'error', code: 'bad' })
          if (!kept.some((one) => one.file === file) && kept.length >= SOUNDS_MAX) return tell(ws, { t: 'error', code: 'sound_limit' })
          const emoji = isEmoji(message.emoji) ? message.emoji : null
          const commitSound = (): void => {
            if (home.shutDown) return
            const nowKept = home.say.soundsOf(me)
            if (!nowKept.some((one) => one.file === file) && nowKept.length >= SOUNDS_MAX) return tell(ws, { t: 'error', code: 'sound_limit' })
            db.query('INSERT INTO sounds (account, file, name, emoji, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (account, file) DO UPDATE SET name = excluded.name, emoji = excluded.emoji').run(me, file, name, emoji, Date.now())
            tellAll(me, { t: 'sounds', sounds: home.say.soundsOf(me) })
          }
          if (!rawSound.name) return commitSound()
          return void blob.readBytes('home', { id: file, type: rawSound.type }, join(filesDir, file)).then((bytes) => {
            if (home.shutDown) return
            const seconds = bytes ? wavSeconds(bytes) : null
            if (!bytes || bytes.length > SOUND_BYTES || seconds === null || seconds > SOUND_SECONDS + 0.25) return tell(ws, { t: 'error', code: 'bad' })
            commitSound()
          }).catch(() => {
            if (!home.shutDown) tell(ws, { t: 'error', code: 'bad' })
          })
        }
        case 'unsound':
          db.query('DELETE FROM sounds WHERE account = ? AND file = ?').run(me, String(message.file ?? ''))
          return tellAll(me, { t: 'sounds', sounds: home.say.soundsOf(me) })
        case 'voice': return home.call.sit(ws, me, message)
        case 'media': {
          const other = String(message.with)
          const key = home.call.callKey(me, other)
          const seat = calls.get(key)?.get(me)
          const pass = seat?.ws === ws && media?.on
            ? media.pass({ id: me, name: home.people.shownName(me) }, home.call.roomOfCall(key), true, true, undefined, { country: ws.data.country, fresh: false })
            : null
          return pass ? tell(ws, { t: 'media', with: other, ...pass, e2eeSuite: VOICE_MLS_SUITE }) : tell(ws, { t: 'error', code: media?.on ? 'bad' : 'no_media' })
        }
        case 'mls': return home.call.handleMls(ws, me, message)
        case 'e2ee': {
          const { t: _t, ...op } = message
          return home.e2ee.handle(ws, me, op)
        }
        case 'decline': return home.call.stopRinging(home.call.callKey(me, String(message.with)), me)
        case 'ring': return home.call.reRing(ws, me, String(message.with ?? ''), typeof message.target === 'string' && message.target ? message.target : undefined)
        case 'set_privacy': {
          const curDm = home.rights.dmPrivacyOf(me)
          const curFriend = home.rights.friendPrivacyOf(me)
          const nextDm: DmPrivacy = message.dmPrivacy !== undefined && isDmPrivacy(message.dmPrivacy) ? message.dmPrivacy : curDm
          const nextFriend: FriendPrivacy = message.friendPrivacy !== undefined && isFriendPrivacy(message.friendPrivacy) ? message.friendPrivacy : curFriend
          if ((message.dmPrivacy !== undefined && !isDmPrivacy(message.dmPrivacy)) || (message.friendPrivacy !== undefined && !isFriendPrivacy(message.friendPrivacy))) {
            return tell(ws, { t: 'error', code: 'bad' })
          }
          if (nextDm !== curDm || nextFriend !== curFriend) {
            db.query('UPDATE people SET dm_privacy = ?, friend_privacy = ? WHERE account = ?').run(nextDm, nextFriend, me)
          }
          return tellAll(me, { t: 'privacy', dmPrivacy: nextDm, friendPrivacy: nextFriend })
        }
        case 'dm_start': {
          const peer = home.people.byName(String(message.name ?? '').trim())
          if (!peer || !home.rights.maySendDmRequest(me, peer.account)
            || home.rights.isHidden(peer.account, me) || home.rights.hasPendingRequest(peer.account, me)) {
            return tell(ws, { t: 'error', code: 'friends' })
          }
          const gateErr = home.rights.dmRequestGate(me, peer.account)
          if (gateErr) return tell(ws, { t: 'error', code: gateErr })
          return tell(ws, {
            t: 'dm_requests', requests: home.rights.dmRequestsOf(me), dmHistory: home.rights.historyOf(me),
            start: { from: peer.account, name: peer.name, mode: 'compose', preview: '', at: 0, unread: 0 },
          })
        }
        case 'dm_request_action': {
          const from = String(message.from ?? '')
          const action = message.action
          if (!from || from === me || (action !== 'accept' && action !== 'ignore' && action !== 'block')) {
            return tell(ws, { t: 'error', code: 'bad' })
          }
          if (action === 'accept') {
            const changed = db.query("UPDATE dm_requests SET status = 'accepted', at = ? WHERE from_id = ? AND to_id = ? AND status = 'pending'").run(Date.now(), from, me).changes
            if (!changed) return
            db.query('DELETE FROM dm_history WHERE one = ? AND other = ?').run(...pair(me, from))
            home.rights.tellDmRequests(from)
            const forMe = home.people.seenBy(from, me, home.friends.friends(me, from))
            const forThem = home.people.seenBy(me, from, home.friends.friends(me, from))
            if (forMe) tellAll(me, { t: 'person', as: 'friend', person: forMe })
            if (forThem) tellAll(from, { t: 'person', as: 'friend', person: forThem })
            home.notes.markRead(me, from)
            return home.rights.tellDmRequests(me)
          }
          if (action === 'ignore') {
            db.query("UPDATE dm_requests SET status = 'ignored', at = ? WHERE from_id = ? AND to_id = ? AND status = 'pending'").run(Date.now(), from, me)
            return home.rights.tellDmRequests(me)
          }
          return home.friends.block(me, from)
        }
        case 'wizz': return home.say.wizz(ws, me, String(message.to))
        case 'typing': return home.say.typing(me, String(message.to ?? ''))
        case 'react': return home.notes.react(ws, me, String(message.with), Number(message.note), message.emoji)
        case 'unsay': return home.notes.unsay(ws, me, String(message.with), Number(message.note))
        case 'edit': return home.notes.edit(ws, me, String(message.with), Number(message.note), message.text, message.e2ee)
        case 'open': {
          const other = String(message.with)
          const limit = home.rights.mayRead(me, other) ? Number.MAX_SAFE_INTEGER : home.rights.historyLimit(me, other)
          if (!limit) return
          home.prefs.unhideDmIfHidden(me, other)
          const around = typeof message.around === 'number' && Number.isSafeInteger(message.around) && message.around > 0 ? message.around : 0
          if (around > 0) {
            const slice = home.notes.pageAround(me, other, around, limit)
            if (!slice) tell(ws, { t: 'notes', with: other, notes: [], more: false, newer: false, around })
            else tell(ws, { t: 'notes', with: other, ...slice, around })
            return
          }
          const after = typeof message.after === 'number' && Number.isSafeInteger(message.after) && message.after > 0 ? message.after : 0
          if (after > 0) {
            const delta = home.notes.pageAfter(me, other, after, limit)
            tell(ws, { t: 'notes', with: other, notes: delta.notes, more: true, newer: delta.newer, after })
          } else {
            tell(ws, { t: 'notes', with: other, ...home.notes.page(me, other, Math.min(Number.MAX_SAFE_INTEGER, limit + 1)) })
          }
          if (limit !== Number.MAX_SAFE_INTEGER) return
          // Read-only preview for pending incoming message requests: never mark read until accepted.
          if (!isGroupId(other) && other !== SUPPORT_BOT_ID && !home.rights.mayDm(me, other) && home.rights.hasPendingRequest(other, me)) return
          return home.notes.markRead(me, other, undefined, undefined, session)
        }
        case 'older': {
          const other = String(message.with)
          const before = typeof message.before === 'number' && Number.isSafeInteger(message.before) && message.before >= 0 ? message.before : 0
          const limit = home.rights.mayRead(me, other) ? Number.MAX_SAFE_INTEGER : home.rights.historyLimit(me, other)
          if (limit) tell(ws, { t: 'notes', with: other, ...home.notes.page(me, other, Math.min(before, limit + 1)), before })
          return
        }
        case 'read': {
          const other = String(message.with)
          if (!home.rights.mayRead(me, other)) return
          if (!isGroupId(other) && other !== SUPPORT_BOT_ID && !home.rights.mayDm(me, other) && home.rights.hasPendingRequest(other, me)) return
          return home.notes.markRead(me, other, typeof message.upTo === 'number' ? message.upTo : undefined, message.force, session, message.unread === true)
        }
        case 'search_dm':
          return void home.search.searchDm(ws, me, String(message.with ?? ''), String(message.q ?? ''), {
            from: message.from,
            has: message.has,
            pinned: message.pinned,
            sort: message.sort,
            limit: message.limit,
          })
        case 'search_all':
          return void home.search.searchAll(ws, me, String(message.q ?? ''), {
            scope: message.scope,
            sort: message.sort,
            limit: message.limit,
          })
        case 'pin_dm':
          return home.notes.pinDm(ws, me, String(message.with ?? ''), Number(message.id), !!message.on)
        case 'dm_pins':
          return home.notes.dmPins(ws, me, String(message.with ?? ''), message.shown === true)
        case 'mutuals':
          return home.friends.sendMutuals(ws, me, String(message.person ?? ''))
        case 'cleardraft': return home.prefs.clearDraft(me, String(message.with ?? ''))
        case 'where': {
          const before = standing.get(me)?.base
          const prevStatus = home.presence.effectiveStatus(me)
          const loc = { ...(message.base ? { base: String(message.base).slice(0, 200) } : {}), ...(message.room ? { room: String(message.room).slice(0, 64) } : {}), ...(message.afk ? { afk: true } : {}) }
          ws.data.where = loc.base || loc.room ? loc : undefined
          standing.set(me, loc)
          if (home.presence.effectiveStatus(me) !== prevStatus) home.presence.tellSelf(me)
          home.presence.spread(me)
          home.devices.tellDevices(me)
          // Someone who just came to a server now sees the friends already on it.
          if (message.base && message.base !== before) for (const found of home.friends.linksOf(me)) {
            if (found.asked_by) continue
            const seen = home.people.seenBy(home.friends.otherOf(found, me), me, true)
            if (seen?.where) tellAll(me, { t: 'person', as: 'friend', person: seen })
          }
          return
        }
        case 'presence': {
          const prevStatus = home.presence.effectiveStatus(me)
          const prevManual = manualStatus.get(me) ?? 'online'
          const prevRow = home.people.row(me)
          const prevActiveMood = home.people.activeMoodOf(prevRow)
          const prevMood = prevActiveMood.mood
          const prevMoodEmoji = prevActiveMood.moodEmoji ?? ''
          const prevMoodUntil = prevActiveMood.moodUntil
          if (message.status !== undefined && !isPresenceStatus(message.status)) return tell(ws, { t: 'error', code: 'bad' })
          if (message.mood !== undefined) {
            const nextMoodCandidate = cleanMood(message.mood)
            if (nextMoodCandidate && hasForbiddenIdentityText(nextMoodCandidate)) return tell(ws, { t: 'error', code: 'bad' })
          }
          if (message.status !== undefined) {
            if (message.auto) {
              session.autoAway = message.status === 'away'
            } else {
              if (message.status === 'online') manualStatus.delete(me)
              else manualStatus.set(me, message.status)
              db.query('UPDATE people SET status = ? WHERE account = ?').run(message.status === 'online' ? null : message.status, me)
              for (const s of sockets.get(me) ?? []) s.data.autoAway = false
            }
          }
          if (home.people.wearMood(me, message)) home.profiles.tellProfiles(me)
          const nextStatus = home.presence.effectiveStatus(me)
          const nextManual = manualStatus.get(me) ?? 'online'
          const nextActiveMood = home.people.activeMoodOf(home.people.row(me))
          const nextMood = nextActiveMood.mood
          const nextMoodEmoji = nextActiveMood.moodEmoji ?? ''
          const nextMoodUntil = nextActiveMood.moodUntil
          const moodChanged = nextMood !== prevMood || nextMoodEmoji !== prevMoodEmoji || nextMoodUntil !== prevMoodUntil
          if (nextStatus !== prevStatus || nextManual !== prevManual || moodChanged) {
            home.presence.tellSelf(me)
            if (nextStatus !== prevStatus || moodChanged) home.presence.spread(me)
            if ((prevStatus === 'invisible') !== (nextStatus === 'invisible')) {
              onPresence?.(me, nextStatus !== 'invisible')
            }
            if (nextMood !== prevMood || nextMoodEmoji !== prevMoodEmoji) onMood?.(me, nextMood)
          }
          return
        }
        case 'looking':
          session.looking = !!message.on
          return
        case 'desk': {
          // Only a computer says it: a phone is the phone.
          const kind = session.device?.kind
          if (!isDeskState(message.state) || session.pushToken || (kind !== 'desktop' && kind !== 'web')) return
          const ago = Math.min(Math.max(0, Number(message.ago) || 0), 86_400_000)
          session.desk = { state: message.state, since: Date.now() - ago }
          if (message.state === 'active') home.push.deskSeen.set(me, Math.max(home.push.deskSeen.get(me) ?? 0, session.desk.since))
          else home.push.reweighHeld(me)
          return
        }
        case 'space_join': {
          const slug = String(message.slug ?? '').trim().toLowerCase().slice(0, 96)
          if (!slug || !SPACE_SLUG_RE.test(slug) || (mainSlugClean && slug === mainSlugClean)) return
          const local = places.card?.(slug)
          if (local) {
            if (local.access === 'public') home.spaces.spaceAdded(me, slug)
            return
          }
          if (places.fetchCard) {
            void places.fetchCard(slug).then((remote) => {
              if (remote?.access === 'public') home.spaces.spaceAdded(me, slug)
            }).catch(() => {})
          }
          return
        }
        case 'space_drop': {
          const slug = String(message.slug ?? '').trim().toLowerCase().slice(0, 96)
          // Leaving the shared hub must go through POST <hub>/api/leave so admin checks, member.left, and socket eviction stay authoritative.
          if (!slug || (mainSlugClean && slug === mainSlugClean)) return
          return home.spaces.spaceDropped(me, slug)
        }
        case 'space_read': {
          const slug = String(message.slug ?? '').trim().toLowerCase().slice(0, 96)
          if (!SPACE_SLUG_RE.test(slug)) return
          const isMain = !!mainSlugClean && slug === mainSlugClean && !home.spaces.hasLeftMain(me)
          if (!isMain && !db.query('SELECT 1 FROM spaces WHERE account = ? AND slug = ?').get(me, slug)) return
          // `hosted.at` loads lazily from disk, so `false` only means deleted/left/banned; clear any stale badge either way.
          places.markAllRead?.(slug, me)
          home.spaces.spaceRead(me, slug)
          return
        }
        case 'space_order': {
          home.spaces.setSpaceOrder(me, message.order)
          return
        }
        case 'space_layout': {
          home.spaces.setSpaceLayout(me, message)
          return
        }
        case 'roompref': {
          if (typeof message.room !== 'string') return
          const next = home.spaces.setRoomPref(me, message.room, {
            ...(message.pinned !== undefined ? { pinned: !!message.pinned } : {}),
            ...(message.notify !== undefined ? { notify: message.notify } : {}),
            ...(typeof message.until === 'number' ? { until: message.until } : {}),
            ...(message.followed !== undefined ? { followed: !!message.followed } : {}),
            ...(message.hidden !== undefined ? { hidden: !!message.hidden } : {}),
            ...(message.visited === true ? { visited: true as const } : {}),
          })
          if (next) tellAll(me, { t: 'roompref', pref: next })
          return
        }
        case 'dm_pref': {
          if (typeof message.with !== 'string') return
          const next = home.prefs.setDmPref(me, message.with, {
            ...(message.pinned !== undefined ? { pinned: !!message.pinned } : {}),
            ...(message.hidden !== undefined ? { hidden: !!message.hidden } : {}),
            ...(message.muted !== undefined ? { muted: !!message.muted } : {}),
            ...(message.mutedUntil !== undefined ? { mutedUntil: message.mutedUntil } : {}),
          })
          if (next) tellAll(me, { t: 'dm_pref', pref: next })
          return
        }
        case 'dm_e2ee': {
          if (typeof message.with !== 'string' || typeof message.enabled !== 'boolean') return
          const proof =
            typeof message.deviceId === 'string' && typeof message.ts === 'number' && typeof message.sig === 'string'
              ? { deviceId: message.deviceId, ts: message.ts, sig: message.sig }
              : undefined
          return home.e2ee.setDmE2ee(ws, me, message.with, message.enabled, proof)
        }
        case 'onboarded': {
          db.query('UPDATE people SET onboarded_at = ? WHERE account = ?').run(Date.now(), me)
          return
        }
        case 'device': {
          const token = String(message.token ?? '').trim()
          if (!token || token.length > 512 || !/^[A-Za-z0-9_.:-]+$/.test(token) || token.includes('..') || (message.platform !== 'ios' && message.platform !== 'android') || !goodKey(message.key)) return
          const rawVoip = typeof message.voipToken === 'string' ? message.voipToken.trim() : ''
          const voipToken = message.platform === 'ios' && rawVoip && rawVoip.length <= 512 && /^[A-Za-z0-9_.:-]+$/.test(rawVoip) && !rawVoip.includes('..') ? rawVoip : null
          const rawLang = typeof message.lang === 'string' ? message.lang.trim().toLowerCase() : 'en'
          const normLang = rawLang.startsWith('fr') ? 'fr'
            : rawLang.startsWith('es') ? 'es'
            : rawLang.startsWith('de') ? 'de'
            : rawLang.startsWith('pt') ? 'pt'
            : rawLang.startsWith('ja') ? 'ja'
            : (rawLang === 'zh-tw' || rawLang.startsWith('zh-tw-') || rawLang === 'zh-hk' || rawLang.startsWith('zh-hk-') || rawLang === 'zh-mo' || rawLang.startsWith('zh-mo-') || rawLang.includes('hant')) ? 'zh-TW'
            : rawLang.startsWith('zh') ? 'zh-CN'
            : rawLang.startsWith('ar') ? 'ar'
            : 'en'
          session.pushToken = token
          db.query(`INSERT INTO devices (token, account, platform, key, lang, text, sandbox, at, voip_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (token) DO UPDATE SET account = excluded.account, platform = excluded.platform, key = excluded.key, lang = excluded.lang, text = excluded.text, sandbox = excluded.sandbox, at = excluded.at, voip_token = COALESCE(excluded.voip_token, devices.voip_token)`)
            .run(token, me, message.platform, message.key, normLang, message.text ? 1 : 0, message.sandbox ? 1 : 0, Date.now(), voipToken)
          // Kept within reason: the most recent ones of a person, and none untouched for a year (a phone says it is there each time it opens).
          db.query('DELETE FROM devices WHERE account = ? AND token NOT IN (SELECT token FROM devices WHERE account = ? ORDER BY at DESC LIMIT 10)').run(me, me)
          db.query('DELETE FROM devices WHERE at < ?').run(Date.now() - 365 * DAY)
          console.log(`[push] registered ${message.platform} device (${token.slice(0, 8)}...) lang=${normLang} sandbox=${!!message.sandbox} voip=${!!voipToken}`)
          home.devices.tellPushPhones(me)
          return
        }
        case 'undevice':
          db.query('DELETE FROM devices WHERE token = ? AND account = ?').run(String(message.token ?? ''), me)
          home.devices.tellPushPhones(me)
          return
        case 'push_test': {
          const devices = db.query('SELECT token, platform, key, lang, text, sandbox FROM devices WHERE account = ?').all(me) as DeviceRow[]
          if (!push || !devices.length) {
            tell(ws, { t: 'push_tested', sent: 0, failed: 0, gone: 0, count: devices.length, ...(!push ? { detail: 'push unconfigured on server' } : {}) })
            return
          }
          void Promise.all(devices.map(async (device) => {
            const res = await push.send(
              { token: device.token, platform: device.platform, key: device.key, lang: device.lang, sandbox: !!device.sandbox },
              { key: 'test', title: 'Rooftop', body: wordsFor(device.lang).testPush },
            )
            if (res.result === 'gone') db.query('DELETE FROM devices WHERE token = ?').run(device.token)
            return { platform: device.platform, ...res }
          })).then((results) => {
            let sent = 0, failed = 0, gone = 0
            const reasons: string[] = []
            for (const r of results) {
              if (r.result === 'sent') sent += 1
              else if (r.result === 'gone') { gone += 1; if (r.why) reasons.push(`${r.platform}: ${r.why}`) }
              else { failed += 1; if (r.why) reasons.push(`${r.platform}: ${r.why}`) }
            }
            if (gone > 0) home.devices.tellPushPhones(me)
            console.log(`[push] test (${me.slice(-6)}) sent=${sent} failed=${failed} gone=${gone} count=${devices.length}${reasons.length ? ` detail=${reasons.join(', ')}` : ''}`)
            tell(ws, { t: 'push_tested', sent, failed, gone, count: devices.length, ...(reasons.length ? { detail: reasons.join(', ') } : {}) })
          })
          return
        }
        case 'inspect': {
          const target = String(message.account ?? '').trim()
          if (!isStaff?.(me)) {
            tell(ws, { t: 'staff', staff: false })
            return tell(ws, { t: 'error', code: 'bad' })
          }
          if (!target || !inspectAccount) return tell(ws, { t: 'error', code: 'bad' })
          const info = inspectAccount(me, target)
          if (!info) return tell(ws, { t: 'error', code: 'nobody' })
          return tell(ws, { t: 'inspected', info })
        }
        case 'inventory_refresh': {
          if (inventoryOf) tell(ws, { t: 'inventory', inventory: inventoryOf(me) })
          return
        }
        case 'loot_open': {
          const id = typeof message.id === 'string' ? message.id.trim().slice(0, 64) : ''
          if (!id || !openLoot || !inventoryOf) return tell(ws, { t: 'error', code: 'bad' })
          const opened = openLoot(me, id)
          if (!opened) return tell(ws, { t: 'error', code: 'nobody' })
          const snapshot = inventoryOf(me)
          tell(ws, { t: 'loot_opened', crate: opened.crate, inventory: snapshot })
          for (const other of sockets.get(me) ?? []) {
            if (other !== ws) tell(other, { t: 'inventory', inventory: snapshot })
          }
          return
        }
        case 'badge_equip': {
          const badge = typeof message.badge === 'string' ? message.badge.trim().slice(0, 40) : ''
          if (!badge || typeof message.equipped !== 'boolean' || !setBadgeEquipped || !inventoryOf) return tell(ws, { t: 'error', code: 'bad' })
          const updated = setBadgeEquipped(me, badge, message.equipped)
          if (!updated) return tell(ws, { t: 'error', code: 'nobody' })
          tellAll(me, { t: 'inventory', inventory: inventoryOf(me) })
          return
        }
        case 'avatar':
          if (message.file === null || (typeof message.file === 'string' && (home.files.isPicture(message.file) || isPresetAvatar(message.file)))) {
            home.profiles.ensureDefaultProfile(me)
            db.query('UPDATE profiles SET avatar = ?, updated = ? WHERE account = ? AND id = ?').run(message.file, Date.now(), me, DEFAULT_PROFILE_ID)
            const prev = home.people.row(me)?.avatar ?? null
            db.query('UPDATE people SET avatar = ? WHERE account = ?').run(message.file, me)
            home.presence.tellSelf(me)
            if (prev !== message.file) {
              home.presence.spread(me)
              for (const gid of home.groups.groupsOf(me)) home.groups.groupChanged(gid)
              onAvatar?.(me, message.file)
            }
            home.profiles.tellProfiles(me)
          }
          return
        case 'profile_save':
          if (message.profile && typeof message.profile === 'object') home.profiles.saveProfile(ws, me, message.profile)
          return
        case 'kick_device': {
          const target = String(message.id ?? '').trim().toLowerCase()
          if (!/^[a-f0-9]{16}$/.test(target) || target === ws.data.sid) return
          const now = Date.now()
          home.door.pruneRevoked(now)
          revokedSids.set(`${me}:${target}`, now + 360_000)
          const mine = sockets.get(me)
          for (const other of [...(mine ?? [])]) {
            if (other === ws || other.data.sid !== target) continue
            mine?.delete(other)
            uploads.delete(other.data.upload)
            const key = home.call.seatOf(me)
            const seat = key ? calls.get(key)?.get(me) : undefined
            if (key && seat?.ws === other) home.call.unseat(key, me)
            tell(other, { t: 'revoked' })
            other.close(4002)
          }
          onKickDevice?.(me, target)
          home.devices.tellDevices(me)
          return
        }
        case 'kick_other_devices': {
          const keep = ws.data.sid
          const keepSet = new Set<string>()
          if (keep) keepSet.add(keep.toLowerCase())
          revokedAll.set(me, { until: Date.now() + 360_000, keep: keepSet })
          const mine = sockets.get(me)
          for (const other of [...(mine ?? [])]) {
            if (other === ws || (keep && other.data.sid === keep)) continue
            mine?.delete(other)
            uploads.delete(other.data.upload)
            const key = home.call.seatOf(me)
            const seat = key ? calls.get(key)?.get(me) : undefined
            if (key && seat?.ws === other) home.call.unseat(key, me)
            tell(other, { t: 'revoked' })
            other.close(4002)
          }
          onKickOtherDevices?.(me, keep)
          home.devices.tellDevices(me)
          return
        }
      }
    },
  }
  return { message: handlers.message }
}
