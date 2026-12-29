import { DEFAULT_DM_PRIVACY, SUPPORT_BOT_ID, SUPPORT_BOT_NAME, type Person } from '../../shared/home'
import { MESSAGE_MAX } from '../../shared/protocol'
import { pair, SUPPORT_NAME_KEY } from './keys'
import type { Home, SupportReplyPayload } from './types'

const SYSTEM_DM_TEXT_MAX = 2000
/** Dedup window for identical automated/retried Support Rooftop DMs to the same recipient (prevents spam loops). */
const SUPPORT_DEDUP_WINDOW_MS = 5 * 60_000

/** The conversation with Support Rooftop. */
export const openSupport = (home: Home) => {
  const { db } = home
  const { onSupportReply } = home.given

  /** Ensure the official Support Rooftop system account row exists lazily when needed. */
  const ensureSupportBot = (): void => {
    db.query('INSERT OR IGNORE INTO people (account, name, name_key, seen, dm_privacy) VALUES (?, ?, ?, ?, ?)').run(
      SUPPORT_BOT_ID, SUPPORT_BOT_NAME, SUPPORT_NAME_KEY, Date.now(), DEFAULT_DM_PRIVACY,
    )
  }
  const hasSupportNotes = (account: string): boolean => {
    if (!account || account === SUPPORT_BOT_ID) return false
    const [one, two] = pair(account, SUPPORT_BOT_ID)
    return !!db.query('SELECT 1 FROM notes WHERE one = ? AND other = ? LIMIT 1').get(one, two)
  }
  const supportPerson = (viewer: string): Person => {
    const { lastAt, lastPreview } = home.notes.lastSummary(viewer, SUPPORT_BOT_ID)
    return {
      id: SUPPORT_BOT_ID,
      name: SUPPORT_BOT_NAME,
      online: true,
      official: true,
      unread: home.notes.unread(viewer, SUPPORT_BOT_ID),
      ...(lastAt > 0 ? { lastAt } : {}),
      ...(lastPreview ? { lastPreview } : {}),
    }
  }
  const supportHits = new Map<string, number[]>()
  async function forwardSupportReply(payload: SupportReplyPayload): Promise<void> {
    try { await onSupportReply?.(payload) } catch { /* best-effort hook */ }
  }

  return { ensureSupportBot, hasSupportNotes, supportPerson, supportHits, forwardSupportReply }
}

/** And what the rest of the server asks of it. */
export const supportOf = (home: Home) => {
  const { tellAll } = home

  return {
    /** Writes to someone as Support Rooftop, quoting what they had said. False when that account is not here, or the text does not fit. */
    tellFromSupport(to: string, said: string, quoted: string): boolean {
      const text = said.trim()
      if (!to || to === SUPPORT_BOT_ID || to === 'bot:mod' || to.startsWith('pseudo:') || !home.people.row(to)) return false
      if (!text || text.length > SYSTEM_DM_TEXT_MAX) return false
      const quote = quoted.replace(/\s+/g, ' ').trim().slice(0, 300)
      const fullText = (quote ? `> ${quote}\n\n${text}` : text).slice(0, MESSAGE_MAX)
      home.support.ensureSupportBot()
      const [one, two] = pair(to, SUPPORT_BOT_ID)
      const latest = home.db.query(
        'SELECT text, at FROM notes WHERE one = ? AND other = ? AND author = ? ORDER BY id DESC LIMIT 1',
      ).get(one, two, SUPPORT_BOT_ID) as { text: string; at: number } | null
      if (latest && latest.text === fullText && Date.now() - latest.at < SUPPORT_DEDUP_WINDOW_MS) {
        return true
      }
      tellAll(to, { t: 'person', as: 'friend', person: home.support.supportPerson(to) })
      home.say.post(SUPPORT_BOT_ID, to, { text: fullText })
      home.say.notifyPosted(SUPPORT_BOT_ID, to, [to], fullText, [], null)
      return true
    },
  }
}
