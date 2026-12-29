/** Reports, ratings of a call and the moderation log. */

/**
 * Why someone reports a message or a person to whoever runs the server, in the order the menu offers them: what the
 * community rules forbid (rooftop.gg/rules). A child in danger comes first, and is never left for later.
 */
export const REPORT_WHYS = ['child', 'hate', 'sexual', 'violence', 'spam', 'other'] as const

export type ReportWhy = (typeof REPORT_WHYS)[number]

export const isReportWhy = (raw: unknown): raw is ReportWhy => (REPORT_WHYS as readonly unknown[]).includes(raw)

/** What the iPhone apps already installed send, by the reason the menus offer today (« Harassment or hate » is `hate`). */
const OLD_REPORT_WHYS = new Map<unknown, ReportWhy>([['harassment', 'hate'], ['abuse', 'other']])

/** The reason a report came with, an old app's word brought to today's; null when it is none. */
export const reportWhyOf = (raw: unknown): ReportWhy | null => (isReportWhy(raw) ? raw : OLD_REPORT_WHYS.get(raw) ?? null)

/** The grave ones: they reach the Rooftop team too. The others stay with the room's owner and mods. */
export const GRAVE_WHYS: readonly ReportWhy[] = ['child', 'hate', 'sexual', 'violence']

/** Short reason bounds required on profile-only reports (when no specific message is cited). */
export const REPORT_DETAIL_MIN = 5
export const REPORT_DETAIL_MAX = 400
export const cleanReportDetail = (raw: unknown): string =>
  typeof raw === 'string' ? raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, REPORT_DETAIL_MAX) : ''

/** A report as a room's owner and mods see it, in their « Reports » list: never who made it. */
export interface RoomReport {
  id: number
  at: number
  why: ReportWhy
  /** Who it is about, and their name as it was. */
  target: string
  targetName: string
  /** The message reported, and what it said when reported. */
  message?: number
  text: string
}

/**
 * The 0-5 note after time in voice with others, the same on every app and on both connections (a place's and the front desk's).
 * The server decides when to ask: `rate_ask` once a voice session ends (ctx 'voice'), or in answer to `rate_check`, sent as one
 * signs out or closes the app (ctx 'leave', or `rate_none`). An ask is answered once, by `rate` or `rate_skip` (closed, let go).
 */
export const RATE_REASONS = ['sound', 'crash', 'complicated', 'other'] as const

export type RateReason = (typeof RATE_REASONS)[number]

export const RATE_TEXT_MAX = 1000

export type RateClient =
  | { t: 'rate_check' }
  /** `reasons` only with a score of 0 to 2; `text` at most RATE_TEXT_MAX characters. */
  | { t: 'rate'; ask: string; score: number; reasons?: RateReason[]; text?: string }
  | { t: 'rate_skip'; ask: string }

export type RateServer =
  | { t: 'rate_ask'; ask: string; ctx: 'voice' | 'leave' }
  | { t: 'rate_none' }

/** `no_media`: this server has no media server, so no calls. `call_moved`: your call went on on another device of yours. */
/** One line of a room's moderation log: who did what to whom, when, and why if they said. Kept 90 days. */
export interface ModLogEntry {
  id: number
  at: number
  /** Who did it: a member's id and their name as it was. */
  actor: string
  actorName: string
  /** Who it was done to, when someone: their id and name as it was. */
  target?: string
  targetName?: string
  /** What: mute, unmute, pause, unpause, kick, ban, unban, remove, move, mod, unmod, transfer, delete, close, open, let, report-dismiss… */
  action: string
  /** How long a pause lasted (minutes), what was deleted, destination room on move, or the new setting. */
  detail?: string
  reason?: string
  /** Channel ID and display name where the action took place (included in server-wide audit log). */
  room?: string
  roomName?: string
}
