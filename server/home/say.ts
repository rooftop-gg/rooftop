import type { ServerWebSocket } from 'bun'
import { isValidEncryptedEnvelope, type EncryptedMessageEnvelope } from '../../shared/e2ee'
import { hasLinkInDmRequest, isGroupId, SUPPORT_BOT_ID, type Note } from '../../shared/home'
import { cleanMessagePersona, isPresetAvatar, type MessagePersona } from '../../shared/profiles'
import {
  cleanFileMeta, cleanMessageText, extractInvites, FILES_MAX, gifIn, inviteTargetName, MESSAGE_MAX,
  type FileAttachmentMeta,
} from '../../shared/protocol'
import { isStarter, ROOM_SOUND_EVERY, STARTERS, type OwnSound, type Played } from '../../shared/soundbox'
import { wordsFor } from '../services/push'
import type { Home, HomeSession } from './types'

/** One wizz from one person to another every ten seconds. */
const WIZZ_EVERY = 10_000

/** One sound every second from one person in a conversation. */
const SOUND_EVERY = 1000
const SUPPORT_RATE_WINDOW = 60_000
const SUPPORT_RATE_MAX = 5

/** Writing to someone: the message, its sound, the wizz, and who is typing. */
export const openSay = (home: Home) => {
  const { db, sockets, calls, tell, tellAll } = home
  const { onTelemetry } = home.given

  const soundsOf = (account: string): OwnSound[] =>
    (db.query('SELECT file, name, emoji FROM sounds WHERE account = ? ORDER BY at, rowid').all(account) as { file: string; name: string; emoji: string | null }[]).map((one) => ({ file: one.file, name: one.name, ...(one.emoji ? { emoji: one.emoji } : {}) }))
  /** A note written in a conversation, for everyone in it, read already by whoever wrote it. */
  function post(me: string, to: string, fields: { text: string; files?: string[]; fileMeta?: Record<string, FileAttachmentMeta>; kind?: string; sound?: Played; reply?: number; nonce?: string; persona?: MessagePersona; onlySender?: boolean; e2ee?: EncryptedMessageEnvelope }, exceptWs?: ServerWebSocket<HomeSession>): Note {
    if (!fields.e2ee && !fields.kind && !fields.sound && home.e2ee.isDmE2eeEnabled(me, to)) {
      throw new Error('e2ee_required')
    }
    const [one, other] = home.notes.keyOf(me, to)
    const at = Date.now()
    home.people.touch(me, at)
    const files = fields.files?.length ? JSON.stringify(fields.files) : null
    const fileMeta = fields.fileMeta && Object.keys(fields.fileMeta).length ? JSON.stringify(fields.fileMeta) : null
    const sound = fields.sound ? JSON.stringify(fields.sound) : null
    const persona = fields.persona ? JSON.stringify(fields.persona) : null
    const e2eeJson = fields.e2ee ? JSON.stringify(fields.e2ee) : null
    const storedText = e2eeJson ? '' : fields.text
    const ref = fields.reply ? home.notes.repliesOf(one, other, [fields.reply]).get(fields.reply) : undefined
    const validReply = ref ? ref.id : null
    const prevUnread = home.notes.unread(me, to)
    const { lastInsertRowid } = db.query('INSERT INTO notes (one, other, author, text, files, at, kind, sound, reply, nonce, persona, file_meta, e2ee) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(one, other, me, storedText, files, at, fields.kind ?? null, sound, validReply, fields.nonce ?? null, persona, fileMeta, e2eeJson)
    const written = home.notes.noteOf({ id: Number(lastInsertRowid), author: me, text: storedText, files, at, kind: fields.kind ?? null, sound, reply: validReply, persona, file_meta: fileMeta, e2ee: e2eeJson }, undefined, ref)
    const note = fields.nonce ? { ...written, nonce: fields.nonce } : written
    db.query('INSERT INTO reads (who, other, up_to) VALUES (?, ?, ?) ON CONFLICT (who, other) DO UPDATE SET up_to = excluded.up_to').run(me, to, note.id)
    // Only words written take the place of the words one's agent got ready: a call, a wizz or a sound leaves them waiting.
    if (!fields.kind) home.prefs.clearDraft(me, to)
    // Auto-unhide closed DMs for both sender and recipient(s) so new messages bring the conversation back.
    home.prefs.unhideDmIfHidden(me, to)
    if (!fields.onlySender) {
      if (isGroupId(to)) {
        for (const one of home.groups.membersOf(to)) if (one !== me && !home.rights.isHidden(me, one)) home.prefs.unhideDmIfHidden(one, to)
      } else if (!home.rights.isHidden(me, to)) {
        home.prefs.unhideDmIfHidden(to, me)
      }
      home.rights.tellIn(me, to, (known) => ({ t: 'note', with: known, note }))
    } else {
      tellAll(me, { t: 'note', with: to, note })
    }
    if (prevUnread > 0) {
      for (const socket of sockets.get(me) ?? []) {
        if (socket !== exceptWs) tell(socket, { t: 'read', with: to, unread: 0, upTo: note.id })
      }
      home.push.clearOnPhones(me, [`dm:${to}`])
    }
    return note
  }
  const titleOf = (me: string, to: string, account: string, personaName?: string): string => {
    if (!isGroupId(to)) return personaName?.trim() || home.people.shownName(me)
    const group = home.groups.groupOf(to, account)
    return group?.name || group?.people.filter((one) => one.id !== account).map((one) => one.name).join(', ') || ''
  }
  function notifyPosted(me: string, to: string, reached: string[], said: string, files: string[], played: Played | null, personaName?: string, encrypted = false): void {
    const onlyDocuments = files.length > 0 && files.every((fid) => !home.files.isPicture(fid))
    const parsedInvite = played || encrypted ? { text: said, invites: [] } : extractInvites(said)
    const displayFrom = personaName?.trim() || home.people.shownName(me)
    for (const account of reached) {
      const convId = isGroupId(to) ? to : me
      if (home.prefs.isDmMutedNow(account, convId)) continue
      const who = isGroupId(to) ? `${displayFrom}: ` : ''
      const senderRow = home.people.row(me)
      home.push.reach(account, `dm:${isGroupId(to) ? to : me}`, titleOf(me, to, account, displayFrom), (device) => {
        const w = wordsFor(device.lang)
        if (!device.text || encrypted) return who + w.wrote
        if (played) return who + w.sound
        if (gifIn(said)) return who + w.gif
        if (parsedInvite.invites.length && !parsedInvite.text) {
          const first = parsedInvite.invites[0]!
          return who + (first.kind === 'friend' ? w.invite : w.inviteTo(inviteTargetName(first)))
        }
        const preview = (parsedInvite.invites.length ? parsedInvite.text : said).slice(0, 180)
        return who + (preview || (onlyDocuments ? w.file : w.picture))
      }, false, 0, undefined, { senderId: me, senderName: displayFrom, ...(senderRow?.avatar ? { avatar: senderRow.avatar } : {}) })
    }
  }
  const soundsSent = new Map<string, number>()
  function say(ws: ServerWebSocket<HomeSession>, me: string, to: string, text: string, asked: string[], sound: unknown, reply?: number, call?: boolean, streamed?: boolean, nonce?: string, rawPersona?: unknown, rawFileMeta?: unknown, rawE2ee?: unknown): void {
    let reached = home.rights.othersIn(me, to)
    let isDmRequest = false
    if (!reached) {
      if (!sound && !call && home.rights.maySendDmRequest(me, to)) {
        const gateErr = home.rights.dmRequestGate(me, to)
        if (gateErr) return tell(ws, { t: 'error', code: gateErr, ...(nonce ? { nonce } : {}) })
        isDmRequest = true
        reached = home.rights.isHidden(me, to) || home.rights.isRequestIgnored(me, to) ? [] : [to]
      } else {
        return tell(ws, { t: 'error', code: 'friends', ...(nonce ? { nonce } : {}) })
      }
    }
    if (to === SUPPORT_BOT_ID && (sound || call)) return tell(ws, { t: 'error', code: 'bad', ...(nonce ? { nonce } : {}) })
    // The same send come again (its answer was lost with the connection): the note already written, to the sender.
    if (nonce) {
      const [one, two] = home.notes.keyOf(me, to)
      const raw = db.query(`SELECT ${home.notes.NOTE_COLS} FROM notes WHERE author = ? AND nonce = ? AND one = ? AND other = ?`).get(me, nonce, one, two) as Parameters<typeof home.notes.noteOf>[0] | null
      if (raw) {
        const ref = raw.reply ? home.notes.repliesOf(one, two, [raw.reply]).get(raw.reply) : undefined
        return tell(ws, { t: 'note', with: to, note: { ...home.notes.noteOf(raw, home.notes.reactionsOf([raw.id]).get(raw.id), ref), nonce } })
      }
      // The same nonce already used with someone else is not a send come again: refused, never a write that fails.
      if (db.query('SELECT 1 FROM notes WHERE author = ? AND nonce = ?').get(me, nonce)) return tell(ws, { t: 'error', code: 'bad', nonce })
    }
    let played: Played | null = null
    // A sound played to the conversation's call: only from one sitting in it, which everyone there heard already.
    const heard = !!call && !!sound && typeof sound === 'object' && !!calls.get(home.call.callKey(me, to))?.has(me)
    if (call && !heard) return tell(ws, { t: 'error', code: 'bad' })
    if (sound && typeof sound === 'object') {
      const wanted = sound as { box?: unknown; file?: unknown }
      if (isStarter(wanted.box)) played = { box: wanted.box }
      else if (typeof wanted.file === 'string') {
        const own = soundsOf(me).find((one) => one.file === wanted.file)
        if (own) played = { file: own.file, name: own.name }
      }
      if (!played) return tell(ws, { t: 'error', code: 'bad' })
      const now = Date.now()
      // Live call soundboard triggers every `ROOM_SOUND_EVERY` (500 ms with 100 ms jitter margin),
      // while DM call history notes stay throttled to at most one every 2 seconds per caller.
      const sent = heard ? `call:${me}` : me
      if (heard && now - (soundsSent.get(sent) ?? 0) < ROOM_SOUND_EVERY - 100) return
      if (!heard && now - (soundsSent.get(sent) ?? 0) < SOUND_EVERY - 100) return tell(ws, { t: 'error', code: 'slow' })
      soundsSent.set(sent, now)
    }
    let e2ee: EncryptedMessageEnvelope | undefined
    if (rawE2ee !== undefined) {
      if (
        played
        || call
        || to === SUPPORT_BOT_ID
        || !isValidEncryptedEnvelope(rawE2ee)
        || !home.e2ee.isActiveDevice(me, rawE2ee.sender_device)
      ) {
        return tell(ws, { t: 'error', code: 'bad', ...(nonce ? { nonce } : {}) })
      }
      e2ee = rawE2ee
    } else if (!played && !call && home.e2ee.isDmE2eeEnabled(me, to)) {
      // Fail closed on the server too: reject plaintext messages/attachments while DM E2EE is opted in.
      return tell(ws, { t: 'error', code: 'e2ee_required', ...(nonce ? { nonce } : {}) })
    }
    // A sound's words are for apps from before: its name after a speaker, where « @ » tags or invites nobody.
    const said = e2ee ? '' : played ? `🔊 ${'box' in played ? STARTERS.find((one) => one.id === played.box)!.en : played.name.replaceAll('@', '＠')}` : cleanMessageText(text).slice(0, MESSAGE_MAX)
    const files = played ? [] : asked.slice(0, FILES_MAX).filter(e2ee ? home.files.isEncryptedAttachment : home.files.isAttachment)
    const fileMeta = played || e2ee ? {} : cleanFileMeta(rawFileMeta)
    if (isDmRequest) {
      // Cold message requests allow 1 plain-text message only: zero attachments, zero E2EE, zero links or invites.
      if (asked.length > 0 || files.length > 0 || e2ee || hasLinkInDmRequest(said) || extractInvites(said).invites.length > 0) {
        return tell(ws, { t: 'error', code: 'request_text_only', ...(nonce ? { nonce } : {}) })
      }
    }
    if (!e2ee && !said && !files.length) return nonce ? tell(ws, { t: 'error', code: 'bad', nonce }) : undefined
    if (to === SUPPORT_BOT_ID && me !== SUPPORT_BOT_ID) {
      const now = Date.now()
      const recent = (home.support.supportHits.get(me) ?? []).filter((at) => now - at < SUPPORT_RATE_WINDOW)
      if (recent.length >= SUPPORT_RATE_MAX) return tell(ws, { t: 'error', code: 'slow', ...(nonce ? { nonce } : {}) })
      home.support.supportHits.set(me, [...recent, now])
      if (home.support.supportHits.size > 5000) for (const [k, v] of home.support.supportHits) if (!v.length || now - v[v.length - 1]! >= SUPPORT_RATE_WINDOW) home.support.supportHits.delete(k)
      home.support.ensureSupportBot()
    }
    const realHandle = home.people.row(me)?.name ?? ''
    const cleanedPersona = !played && !e2ee ? cleanMessagePersona(rawPersona, realHandle) : undefined
    if (cleanedPersona?.avatar && !isPresetAvatar(cleanedPersona.avatar) && !home.files.isPicture(cleanedPersona.avatar)) {
      delete cleanedPersona.avatar
    }
    const writeNote = !heard || Date.now() - (soundsSent.get(`callnote:${me}`) ?? 0) >= 2000
    if (heard && writeNote) soundsSent.set(`callnote:${me}`, Date.now())
    let writtenNote: Note | null = null
    const ignoredRequest = isDmRequest && home.rights.isRequestIgnored(me, to)
    if (writeNote) {
      writtenNote = post(me, to, { text: said, files, ...(Object.keys(fileMeta).length ? { fileMeta } : {}), ...(played ? { kind: heard ? 'heard' : 'sound', sound: played } : {}), ...(reply && !played ? { reply } : {}), ...(nonce && !played ? { nonce } : {}), ...(cleanedPersona ? { persona: cleanedPersona } : {}), ...(ignoredRequest ? { onlySender: true } : {}), ...(e2ee ? { e2ee } : {}) }, ws)
    }
    if(writtenNote && !played && !ignoredRequest)try{home.given.onMetricAction?.(me,ws.data.metricPlatform??'unknown','message',(isGroupId(to)?'group:':'dm:')+String(writtenNote.id))}catch{/* telemetry */}
    if (writtenNote) { try { home.given.onMetricActivity?.(me, ws.data.metricPlatform ?? 'unknown') } catch { /* telemetry must not block messages */ } }
    if (isDmRequest && !ignoredRequest) {
      db.query("INSERT INTO dm_requests (from_id, to_id, status, at) VALUES (?, ?, 'pending', ?) ON CONFLICT (from_id, to_id) DO UPDATE SET status = 'pending', at = excluded.at").run(me, to, Date.now())
      if (!home.rights.isHidden(me, to)) home.rights.tellDmRequests(to)
    }
    if (to === SUPPORT_BOT_ID && me !== SUPPORT_BOT_ID && writtenNote) {
      void home.support.forwardSupportReply({
        app: 'rooftop',
        authorAccount: me,
        authorName: realHandle,
        text: said,
        files,
        noteId: writtenNote.id,
      })
    }
    // Relay call soundboard live to every other participant seated in this DM/group call so playback/UI never depends solely on DataChannels.
    if (heard && played) {
      const seats = calls.get(home.call.callKey(me, to))
      const relayType = streamed ? 'sound_ui' : 'sound'
      if (seats) {
        for (const [other, seat] of seats) {
          if (other === me || !seat.ws || home.rights.isHidden(me, other)) continue
          tell(seat.ws, { t: relayType, with: isGroupId(to) ? to : me, from: me, sound: played })
        }
      }
    }
    // The call's line rings no one: who was in the call heard it, who was not sees it when they look.
    // Pending cold DM requests are strictly silent (zero phone push before acceptance).
    if (!heard && !isDmRequest) notifyPosted(me, to, reached, said, files, played, cleanedPersona?.name, Boolean(e2ee))
  }
  /** Ephemeral typing signal in a DM or group: throttled per sender/conversation, never stored or pushed. */
  const typed = new Map<string, number>()
  const TYPING_EVERY = 2000
  function typing(me: string, other: string): void {
    const reached = home.rights.othersIn(me, other)
    if (!reached?.length) return
    const key = `${me}>${other}`
    const now = Date.now()
    if (now - (typed.get(key) ?? 0) < TYPING_EVERY) return
    if (typed.size > 10_000) for (const [one, at] of typed) if (now - at >= TYPING_EVERY) typed.delete(one)
    typed.set(key, now)
    const convForOther = isGroupId(other) ? other : me
    for (const who of reached) {
      if (!home.friends.blocked(who, me)) tellAll(who, { t: 'typing', with: convForOther, from: me })
    }
  }
  /** A wizz shakes a friend's window, or a group's: one every ten seconds from one person to a conversation, and more say nothing. */
  const wizzed = new Map<string, number>()
  function wizz(ws: ServerWebSocket<HomeSession>, me: string, to: string): void {
    if (to === SUPPORT_BOT_ID) return tell(ws, { t: 'error', code: 'bad' })
    const reached = home.rights.othersIn(me, to)
    if (!reached) return tell(ws, { t: 'error', code: 'friends' })
    const group = isGroupId(to)
    const targets = group
      ? reached.filter((account) => !home.friends.blocked(account, me) && sockets.has(account) && home.presence.effectiveStatus(account) !== 'busy')
      : (!reached.length || !sockets.has(to) || home.presence.effectiveStatus(to) === 'busy') ? [] : [to]
    if (!targets.length) return
    const key = `${me}>${to}`
    const now = Date.now()
    if (now - (wizzed.get(key) ?? 0) < WIZZ_EVERY) return
    if (wizzed.size > 10_000) for (const [one, at] of wizzed) if (now - at >= WIZZ_EVERY) wizzed.delete(one)
    wizzed.set(key, now)
    onTelemetry?.('feat_wizz', 'dm')
    // Written in the conversation for everyone, as MSN did: « Mat sent you a nudge ». An app from before reads the words.
    post(me, to, { text: 'Wizz !', kind: 'wizz' })
    const name = home.people.shownName(me)
    if (!group) {
      tellAll(to, { t: 'wizz', with: me })
      home.push.reach(to, `dm:${me}`, name, (device) => wordsFor(device.lang).wizz)
      return
    }
    // In a group, as its messages' typing does: whoever blocked me, is offline, or is busy is not shaken.
    for (const account of targets) {
      tellAll(account, { t: 'wizz', with: to, from: me })
      home.push.reach(account, `dm:${to}`, titleOf(me, to, account), (device) => `${name} ${wordsFor(device.lang).wizzed}`)
    }
  }

  return { soundsOf, post, titleOf, notifyPosted, say, typing, wizz }
}

/** And what the rest of the server asks of it. */
export const wordsOf = (home: Home) => {
  return {
    /** One of someone's own sounds, as they keep it here: null when it is not theirs, or no longer is. */
    soundOf(account: string, file: string): OwnSound | null {
      return home.say.soundsOf(account).find((one) => one.file === file) ?? null
    },
  }
}
