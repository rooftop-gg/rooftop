/** Each voice room's own text, and the one-time separation of voice rooms from text channels. */

import type { Database } from 'bun:sqlite'
import type { RoomsPart } from './rooms'
import type { ModerationPart } from './moderation'
import type { LayoutPart } from './layout'

/** What it uses of the parts before it. */
type Uses = Pick<RoomsPart, 'mirrorAccess' | 'newRoomInviteCode'>
  & Pick<ModerationPart, 'modLog'>
  & Pick<LayoutPart, 'deleteChannel'>

export function separationPart(
  db: Database,
  hub: boolean,
  { mirrorAccess, newRoomInviteCode, modLog, deleteChannel }: Uses,
) {
  /** Legacy no-op: voice and text channels are strictly independent. */
  const setTextId = (roomId: string, textId: string | null): void => { db.query('UPDATE channels SET text_id = ? WHERE id = ?').run(textId, roomId) }
  /** Many writes as one: all or nothing, written at once. */
  const atOnce = (fn: () => void): void => { db.transaction(fn)() }
  /** Legacy lookup kept for schema migration tests; always null once voice and text are separated. */
  const textIdOf = (roomId: string): string | null =>
    (db.query('SELECT text_id FROM channels WHERE id = ? AND kind = \'voice\'').get(roomId) as { text_id: string | null } | null)?.text_id ?? null
  /**
   * One-time migration separating voice and text channels cleanly:
   * - Clears `channels.text_id` on every voice channel.
   * - Deletes empty, uncategorized, webhook-less ghost text channels auto-created for voice rooms (keeping at least one text channel).
   * - Preserves all categorized text channels and non-empty detached text channels, copying private access, keys,
   *   bans, mods, readonly flags, overrides, and pins from the former voice room so private chats never leak.
   */
  const separateVoiceText = (isOpenHub = hub): void => {
    const rankAccess = (a: string): number => (a === 'key' ? 2 : a === 'roles' ? 1 : 0)
    db.transaction(() => {
      if ((db.query("SELECT value FROM settings WHERE key = 'voice_text_separated_v1'").get() as { value: string } | null)?.value === '1') return
      const hadTextIds = (db.query("SELECT value FROM settings WHERE key = 'text_ids'").get() as { value: string } | null)?.value === '1'
      type VoiceRow = {
        id: string
        name: string
        owner: string | null
        access: string
        invite_code: string
        readonly: number
        no_invite: number
        ephemeral: number
        text_id: string | null
      }
      type TextSummary = { id: string; name: string; owner: string | null }
      type PairedEntry = { voice: VoiceRow; explicit: boolean }
      const allVoices = db.query(
        "SELECT id, name, owner, access, invite_code, readonly, no_invite, ephemeral, text_id FROM channels WHERE kind = 'voice'",
      ).all() as VoiceRow[]
      const byText = new Map<string, PairedEntry[]>()
      const addPair = (textId: string, voice: VoiceRow, explicit: boolean): void => {
        let list = byText.get(textId)
        if (!list) { list = []; byText.set(textId, list) }
        const existing = list.find((x) => x.voice.id === voice.id)
        if (existing) {
          if (explicit) existing.explicit = true
        } else {
          list.push({ voice, explicit })
        }
      }
      for (const v of allVoices) {
        if (v.text_id) addPair(v.text_id, v, true)
      }
      if (!hadTextIds) {
        // Pre-`text_ids` upgrade path (older self-hosted builds or restored backups):
        // 1. Repair text owners for rooms transferred before v1143 when proven by mod_log.
        const allTexts = db.query("SELECT id, name, owner FROM channels WHERE kind = 'text'").all() as TextSummary[]
        const normName = (s: string): string => s.trim().toLowerCase()
        for (const v of allVoices) {
          if (!v.owner) continue
          const vNorm = normName(v.name)
          const paired = allTexts.find((one) =>
            normName(one.name) === vNorm
            && !(isOpenHub && !one.owner && vNorm === 'lobby')
            && one.owner !== v.owner,
          )
          if (!paired) continue
          const transfers = modLog(v.id, 200).filter((entry) => entry.action === 'transfer')
          const matched = paired.owner ? transfers.some((entry) => entry.actor === paired.owner) : transfers.length > 0 && !isOpenHub
          if (matched) {
            db.query('UPDATE channels SET owner = ? WHERE id = ?').run(v.owner, paired.id)
            paired.owner = v.owner
          }
        }
        // 2. Pair unambiguous same-name channels in JS (Unicode-safe case folding; owner-scoped on shared hub).
        const pairKey = (name: string, owner: string | null): string => `${normName(name)}\n${isOpenHub ? owner ?? '' : ''}`
        const textsBy = new Map<string, TextSummary[]>()
        const voicesBy = new Map<string, number>()
        for (const one of allTexts) {
          const k = pairKey(one.name, one.owner)
          textsBy.set(k, [...textsBy.get(k) ?? [], one])
        }
        for (const v of allVoices) {
          const k = pairKey(v.name, v.owner)
          voicesBy.set(k, (voicesBy.get(k) ?? 0) + 1)
        }
        const used = new Set(byText.keys())
        for (const v of allVoices) {
          if (v.text_id) continue
          const k = pairKey(v.name, v.owner)
          const named = textsBy.get(k) ?? []
          if (named.length === 1 && voicesBy.get(k) === 1 && !used.has(named[0]!.id)) {
            addPair(named[0]!.id, v, false)
            used.add(named[0]!.id)
          }
        }
      }
      db.query("UPDATE channels SET text_id = NULL WHERE kind = 'voice' AND text_id IS NOT NULL").run()
      for (const [textId, entries] of byText) {
        const t = db.query(
          "SELECT id, category_id, owner, access, readonly, no_invite FROM channels WHERE id = ? AND kind = 'text'",
        ).get(textId) as {
          id: string
          category_id: string | null
          owner: string | null
          access: string
          readonly: number
          no_invite: number
        } | null
        if (!t) continue
        const voices = entries.map((e) => e.voice)
        // Re-target legacy webhooks stored directly on a paired voice room ID onto its kept text channel before counting.
        for (const v of voices) {
          db.query('UPDATE webhooks SET channel = ?, room = NULL WHERE channel = ?').run(t.id, v.id)
        }
        const directMsgs = (db.query('SELECT COUNT(*) AS n FROM messages WHERE channel = ?').get(t.id) as { n: number }).n
        const threadMsgs = (db.query('SELECT COUNT(*) AS n FROM messages WHERE channel IN (SELECT id FROM threads WHERE parent_channel = ?)').get(t.id) as { n: number }).n
        const hookCount = (db.query('SELECT COUNT(*) AS n FROM webhooks WHERE channel = ?').get(t.id) as { n: number }).n
        const totalTexts = (db.query("SELECT COUNT(*) AS n FROM channels WHERE kind = 'text'").get() as { n: number }).n
        const allExplicit = entries.every((e) => e.explicit)
        const allEphemeral = voices.every((v) => v.ephemeral === 1)
        const emptyGhost = directMsgs === 0 && threadMsgs === 0
        const explicitEphemeralChat = allExplicit && allEphemeral
        if (!t.category_id && hookCount === 0 && totalTexts > 1 && (emptyGhost || explicitEphemeralChat)) {
          deleteChannel(t.id)
          continue
        }
        // Strictest access wins across all legacy voice rooms pointing to this text channel (`key` > `roles` > `all`).
        const sortedVoices = [...voices].sort((a, b) => rankAccess(b.access) - rankAccess(a.access))
        const strictestVoice = sortedVoices[0]!
        const targetAccess = rankAccess(strictestVoice.access) > rankAccess(t.access) ? strictestVoice.access : t.access
        const targetNoInvite = (t.no_invite || voices.some((v) => v.no_invite === 1)) ? 1 : 0
        if (targetAccess !== t.access) {
          db.query('UPDATE channels SET access = ?, invite_code = ?, no_invite = ? WHERE id = ?').run(
            targetAccess,
            targetAccess === 'key' ? newRoomInviteCode() : strictestVoice.invite_code,
            targetNoInvite,
            t.id,
          )
        } else if (targetNoInvite !== t.no_invite) {
          db.query('UPDATE channels SET no_invite = ? WHERE id = ?').run(targetNoInvite, t.id)
        }
        if (!t.readonly && voices.some((v) => v.readonly === 1)) {
          db.query('UPDATE channels SET readonly = 1 WHERE id = ?').run(t.id)
        }
        if (!t.category_id && !t.owner && allExplicit) {
          const owner = sortedVoices.find((v) => v.owner)?.owner ?? null
          if (owner) db.query('UPDATE channels SET owner = ? WHERE id = ?').run(owner, t.id)
        }
        for (const v of sortedVoices) {
          if (v.access === 'key') {
            db.query('INSERT OR IGNORE INTO room_keys (room, member, at) SELECT ?, member, at FROM room_keys WHERE room = ?').run(t.id, v.id)
          }
          db.query('INSERT OR IGNORE INTO room_bans (channel, member, at, by) SELECT ?, member, at, by FROM room_bans WHERE channel = ?').run(t.id, v.id)
          db.query('INSERT OR IGNORE INTO room_mods (channel, member) SELECT ?, member FROM room_mods WHERE channel = ?').run(t.id, v.id)
          db.query('INSERT OR IGNORE INTO pauses (room, member, until, reason, by) SELECT ?, member, until, reason, by FROM pauses WHERE room = ?').run(t.id, v.id)
          db.query('INSERT OR IGNORE INTO room_visitors (room, member, at) SELECT ?, member, at FROM room_visitors WHERE room = ?').run(t.id, v.id)
          // Merge overrides with deny-wins semantics so a restriction active on the voice room is never dropped by a stale text override.
          db.query(
            `INSERT INTO channel_overrides (channel_id, target_kind, target_id, allow_mask, deny_mask)
             SELECT ?, target_kind, target_id, allow_mask, deny_mask FROM channel_overrides WHERE channel_id = ?
             ON CONFLICT (channel_id, target_kind, target_id) DO UPDATE SET
               deny_mask = channel_overrides.deny_mask | excluded.deny_mask,
               allow_mask = (channel_overrides.allow_mask | excluded.allow_mask) & ~(channel_overrides.deny_mask | excluded.deny_mask)`,
          ).run(t.id, v.id)
          db.query(
            'INSERT OR IGNORE INTO room_pins (channel, message, at) SELECT ?, p.message, p.at FROM room_pins p JOIN messages m ON m.id = p.message WHERE p.channel = ? AND m.channel = ?',
          ).run(t.id, v.id, t.id)
          db.query('DELETE FROM room_pins WHERE channel = ?').run(v.id)
          db.query('UPDATE webhooks SET room = NULL WHERE channel = ? AND room = ?').run(t.id, v.id)
        }
        mirrorAccess(t.id)
      }
      // Never redirect orphaned legacy voice-only webhooks to #general; leave unmapped voice hooks inert
      // (`webhookTargetChannel` refuses non-text channels) rather than posting private integrations into public chat.
      db.query("DELETE FROM room_pins WHERE channel IN (SELECT id FROM channels WHERE kind = 'voice')").run()
      db.query("UPDATE webhooks SET room = NULL WHERE room IN (SELECT id FROM channels WHERE kind = 'voice') AND channel != room").run()
      db.query("INSERT INTO settings (key, value) VALUES ('text_ids', '1') ON CONFLICT (key) DO UPDATE SET value = '1'").run()
      db.query("INSERT INTO settings (key, value) VALUES ('voice_text_separated_v1', '1') ON CONFLICT (key) DO UPDATE SET value = '1'").run()
    })()
  }
  return { setTextId, atOnce, textIdOf, separateVoiceText }
}
