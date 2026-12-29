import { isDmMuted, SNOOZE_MAX, type AgentDraft, type DmPref } from '../../shared/home'
import type { Home } from './types'

/** What someone chose for a conversation: muted, pinned, hidden, and the drafts an agent left. */
export const openPrefs = (home: Home) => {
  const { db, tellAll } = home

  const draftsOf = (account: string): AgentDraft[] =>
    (db.query('SELECT other, text, reply, at FROM agent_drafts WHERE who = ? ORDER BY at DESC').all(account) as { other: string; text: string; reply: number | null; at: number }[])
      .map((r) => ({ with: r.other, text: r.text, ...(r.reply ? { reply: r.reply } : {}), at: r.at }))
  const clearDraft = (account: string, other: string): void => {
    const had = db.query('DELETE FROM agent_drafts WHERE who = ? AND other = ?').run(account, other)
    if (had.changes) tellAll(account, { t: 'draft', with: other, text: '', at: Date.now() })
  }
  // ---- DM preferences: pin, close/hide, mute/snooze (synced per account across all devices)
  type DmPrefRow = { with_id: string; pinned: number; hidden: number; muted: number; muted_until: number | null }
  const DM_PREF_COLS = 'with_id, pinned, hidden, muted, muted_until'
  const dmPrefOfRow = (r: DmPrefRow, now = Date.now()): DmPref => {
    const activeUntil = typeof r.muted_until === 'number' && r.muted_until > now ? r.muted_until : undefined
    return {
      with: r.with_id,
      ...(r.pinned === 1 ? { pinned: true } : {}),
      ...(r.hidden === 1 ? { hidden: true } : {}),
      ...(r.muted === 1 ? { muted: true } : {}),
      ...(activeUntil ? { mutedUntil: activeUntil } : {}),
    }
  }
  const dmPrefsOf = (account: string, now = Date.now()): DmPref[] =>
    (db.query(`SELECT ${DM_PREF_COLS} FROM dm_prefs WHERE me = ? ORDER BY at`).all(account) as DmPrefRow[])
      .map((r) => dmPrefOfRow(r, now))
      .filter((p) => p.pinned || p.hidden || p.muted || p.mutedUntil)
  const dmPrefOf = (me: string, withId: string, now = Date.now()): DmPref | undefined => {
    const found = db.query(`SELECT ${DM_PREF_COLS} FROM dm_prefs WHERE me = ? AND with_id = ?`).get(me, withId) as DmPrefRow | null
    return found ? dmPrefOfRow(found, now) : undefined
  }
  const isDmMutedNow = (me: string, withId: string, now = Date.now()): boolean => isDmMuted(dmPrefOf(me, withId, now), now)
  const isDmMutedOrHidden = (me: string, withId: string, now = Date.now()): boolean => {
    const pref = dmPrefOf(me, withId, now)
    return !!pref && (!!pref.hidden || isDmMuted(pref, now))
  }
  const setDmPref = (me: string, withId: string, patch: { pinned?: boolean; hidden?: boolean; muted?: boolean; mutedUntil?: number | null }): DmPref | null => {
    const clean = withId.trim().slice(0, 128)
    if (!clean) return null
    const now = Date.now()
    const found = db.query(`SELECT ${DM_PREF_COLS} FROM dm_prefs WHERE me = ? AND with_id = ?`).get(me, clean) as DmPrefRow | null
    const cur = found ? dmPrefOfRow(found, now) : undefined
    let pinned = patch.pinned !== undefined ? !!patch.pinned : !!cur?.pinned
    let hidden = patch.hidden !== undefined ? !!patch.hidden : !!cur?.hidden
    if (patch.pinned === true) hidden = false
    if (patch.hidden === true) pinned = false
    let muted = !!cur?.muted
    let mutedUntil: number | undefined = cur?.mutedUntil
    if (patch.muted === false) {
      muted = false
      mutedUntil = undefined
    } else if (patch.mutedUntil === null) {
      mutedUntil = undefined
      if (patch.muted === true) muted = true
    } else if (typeof patch.mutedUntil === 'number' && Number.isSafeInteger(patch.mutedUntil)) {
      if (patch.mutedUntil > now) {
        mutedUntil = Math.min(patch.mutedUntil, now + SNOOZE_MAX)
        muted = false
      } else {
        mutedUntil = undefined
      }
    } else if (patch.muted === true) {
      muted = true
      mutedUntil = undefined
    }
    if (!pinned && !hidden && !muted && !mutedUntil) {
      db.query('DELETE FROM dm_prefs WHERE me = ? AND with_id = ?').run(me, clean)
      return { with: clean }
    }
    db.query(`INSERT INTO dm_prefs (me, with_id, pinned, hidden, muted, muted_until, at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (me, with_id) DO UPDATE SET pinned = excluded.pinned, hidden = excluded.hidden, muted = excluded.muted, muted_until = excluded.muted_until, at = excluded.at`)
      .run(me, clean, pinned ? 1 : 0, hidden ? 1 : 0, muted ? 1 : 0, mutedUntil ?? null, now)
    return {
      with: clean,
      ...(pinned ? { pinned: true } : {}),
      ...(hidden ? { hidden: true } : {}),
      ...(muted ? { muted: true } : {}),
      ...(mutedUntil ? { mutedUntil } : {}),
    }
  }
  const unhideDmIfHidden = (account: string, withId: string): void => {
    const found = db.query('SELECT 1 FROM dm_prefs WHERE me = ? AND with_id = ? AND hidden = 1').get(account, withId)
    if (!found) return
    const next = setDmPref(account, withId, { hidden: false })
    if (next) tellAll(account, { t: 'dm_pref', pref: next })
  }

  return { draftsOf, clearDraft, dmPrefsOf, isDmMutedNow, isDmMutedOrHidden, setDmPref, unhideDmIfHidden }
}
