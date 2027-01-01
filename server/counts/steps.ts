import { Database } from 'bun:sqlite'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * How far people get, on a server that hosts places: from a name sent to a call of two.
 * A place nobody else came into did not do its job, and only counting says how many those are.
 *
 *   asked     a name was sent for a place
 *   created   the place exists
 *   entered   its creator came in
 *   friend    a second person came in
 *   call      two people were in a call together
 *
 * Kept beside the places (`steps.db`): a number a day for the first, the moment of each of
 * the others, once per place. No name of a person, no network address, nothing anyone wrote.
 */
export const STEPS = ['asked', 'created', 'entered', 'friend', 'call'] as const
export type Step = (typeof STEPS)[number]
/** What a place does once. */
export type First = Exclude<Step, 'asked'>
export type Numbers = Record<Step, number>

/** Anonymous audio/mic and UX telemetry events: aggregate counts only, zero PII, zero device names. */
export const TELEMETRY_EVENTS = [
  'mic_open_default',
  'mic_open_comms',
  'mic_open_saved',
  'mic_rebound_label',
  'mic_open_failed',
  'mic_manual_switch',
  'mic_silent_detected',
  'mic_suggestion_accepted',
  'mic_suggestion_dismissed',
  'mic_flapping',
  'output_open_failed',
  'output_stream_error',
  'output_flapping',
  'audio_underrun_burst',
  'audio_tx_stalled',
  'ux_directory_query',
  'ux_roles',
  'ux_font_size_changed',
  'ux_lang_changed',
  'ux_translate',
  'ux_onboarding_choice',
  'ux_invite_funnel',
  'ux_feed_loaded',
  'ux_feed_action',
  'ux_lobby_guide_action',
  // Anonymous feature-usage counters (zero PII) so product decisions know what is used vs dead weight
  'feat_voice_join',
  'feat_screen_share',
  'feat_webcam',
  'feat_recording',
  'feat_soundbox',
  'feat_gif',
  'feat_wizz',
  'feat_reaction',
  'feat_custom_emoji',
  'feat_server_card',
  'feat_webhook',
  'feat_dm_call',
  'feat_quick_launch',
  'feat_msg_sort',
  'feat_text_channel_create',
  'feat_space_switch',
  'feat_loot',
  'feat_notify_mute',
  'feat_stream_preview',
  'feat_radio_start',
  'feat_watch_start',
  'feat_dm_bubble',
  'feat_agent_server',
  'feat_ambiance',
  'feat_theme',
  'feat_pins',
  'feat_mentions',
  'feat_video_clip',
  'feat_friend_voice_notify',
  'feat_event',
  // Cross-platform video/streaming performance telemetry (anonymous bucketed metrics, zero PII)
  'perf_hw_probe',
  'perf_stream_enc_init',
  'perf_stream_hw_fallback',
  'perf_stream_hw_reason',
  'perf_stream_enc_health',
  'perf_stream_dec_health',
  'perf_capture_idle_pause',
  'perf_ui_idle_mode',
  // SOTA cross-platform reliability telemetry (anonymous low-cardinality counters, zero PII)
  'stream_tx_freeze',
  'stream_rx_black',
  'stream_track_ended',
  'livekit_flapping',
  'updater_install_failed',
  'app_session_start',
  'app_crash',
  // Automated trust & safety containment counters (anonymous low-cardinality categories, zero PII)
  'safety_guard',
] as const
const TELEMETRY_SET = new Set<string>(TELEMETRY_EVENTS)
const TELEMETRY_SYSTEMS = new Set(['win32', 'darwin', 'linux', 'ios', 'android', 'web', 'native-win32', 'native-darwin', 'native-linux', 'server'])
const TELEMETRY_CAT_RE = /^(?:bluetooth|virtual|webcam|headset|usb|builtin|other|unknown|default|saved)$/
const TELEMETRY_PAIR_RE = /^(?:bluetooth|virtual|webcam|headset|usb|builtin|other|unknown|default|saved)_to_(?:bluetooth|virtual|webcam|headset|usb|builtin|other|unknown|default|saved)$/
const TELEMETRY_FAIL_RE = /^(?:denied|missing|busy|audio_service|format|stalled|flapping|xrun_burst|play|build|default_config|cpal_stream|pipewire_stream|pipewire_open|other|unknown)$/
const TELEMETRY_RELIABILITY_EVENTS = new Set([
  'stream_tx_freeze',
  'stream_rx_black',
  'stream_track_ended',
  'livekit_flapping',
  'mic_flapping',
  'output_flapping',
  'updater_install_failed',
  'app_session_start',
  'app_crash',
])
const TELEMETRY_RELIABILITY_DETAIL_RE =
  /^(?:win32|darwin|linux|web|ios|android|flapping|stalled|xrun_burst|tx_freeze|rx_black|window|monitor|browser|post_quit|clean|after_crash|panic|native_crash|dirty_exit|ios_crash|ios_exception|ios_hang|ios_foom|android_crash|android_native_crash|android_anr|android_oom|web_worker_error|other|unknown)$/
const TELEMETRY_UX_DETAIL_RE = /^(?:rooftop|preset|stream|youtube|twitch|all|filtered|staff|pinned|12|14|16|18|20|recent|presence|starter|friend|custom|room|dm|cache|api|quota|error|auto|manual|completed|skipped|shown|quick_voice|quick_voice_ready|zero_friend_voice|zero_friend_server|pick_join|pick_create|pick_selfhost|joined|created|explore|selfhost|directory_join|copied_server|copied_room|copied_friend|opened|signup|joined_server|joined_voice|cta_invite|cta_create_room|normal|returning|j0|open_room|react|lobby_cta|open_lobby|toggle_guide|profile|create_room|feedback|join_voice|role_create|role_update|role_delete|role_reorder|role_assign|room_access|room_cell|role_override|role_clear|loot_open|loot_crate_open|badge_equip|badge_hide|15m|1h|2h|8h|forever|off|hover|bubble_open|bubble_send|bubble_grow|agent_create|agent_settings|agent_category|agent_channel|agent_role|agent_webhook|fr|en|es|es-419|pt|pt-pt|de|ja|zh-cn|zh-tw|ar|nuit|crepuscule|pluie|matin|none|accent|accent_auto|accent_violet|accent_amethyst|accent_cobalt|accent_sky|accent_amber|accent_rose|accent_slate|obsidian|onyx|sumi|ruri|hinoki|paper|system|intensity|clip_save|clip_send_room|clip_send_dm|event_create|event_rsvp|event_invite|event_calendar|event_share)$/
const TELEMETRY_SAFETY_DETAIL_RE = /^(?:self_harm|hate_slur|scam|flood|duplicate|mention_bomb|harassment|threat|llm_delete|llm_pause|llm_shadowban|raid_shield|raid_blocked|report_abuse|report_abuse_bar|report_muted|report_throttled|report_detail_req|report_cooldown|report_burst_coalesced|person_blocked|person_unblocked)$/
const TELEMETRY_PERF_DETAIL_RE =
  /^(?:h264(?:hw|sw)_av1(?:hw|no)|(?:av1|h264)_to_(?:h264|h264hw|vp8)|silent|refused|(?:nvidia|amd|intel|other)_(?:list|activate|unlock|platform|output|input|events|start|event|timeout|feed|encode)_(?:c00d|8007|8000|887a)[0-9a-f]{4}|(?:av1|h264|vp8|vp9|other)_(?:hw|sw)_[1-3]l_(?:360|480|720|1080|1440|2160|other)p(?:15|30|60|120|other)|(?:hw|sw)_fps(?:lt15|15_29|30_49|50plus)_lim(?:none|cpu|bw)_cap(?:lt4|4_10|10plus|na)|(?:av1|h264|vp8|vp9|other)_(?:hw|sw)_fps(?:lt15|15_29|30_49|50plus)_drop(?:ok|warn|high)|paused|tray_paused)$/
const TELEMETRY_PAIR_EVENTS = new Set(['mic_manual_switch', 'mic_silent_detected', 'mic_suggestion_accepted'])
const TELEMETRY_MAX_BUCKETS_PER_DAY = 5000
const TELEMETRY_RETENTION_DAYS = 90

export interface TelemetryBucket {
  day: string
  event: string
  system: string
  detail: string
  count: number
}

export interface Report {
  /** The first day anything was counted. */
  since: string | null
  totals: Numbers
  /** The days something happened, the latest first. */
  days: ({ day: string } & Numbers)[]
  /** Every place that was created, the latest first. */
  places: { name: string; created: number | null; entered: number | null; friend: number | null; call: number | null; members: number | null; last: number | null; gone: boolean }[]
  /** Aggregate mic/audio UX counters over the last 14 days (anonymous, zero PII). */
  telemetry?: { totals: Record<string, number>; recent: TelemetryBucket[] }
  /** Cross-platform streaming/video performance breakdown over the last 14 days (anonymous, zero PII). */
  perf?: { bySystem: Record<string, Record<string, number>>; buckets: TelemetryBucket[] }
}

const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10)
const none = (): Numbers => ({ asked: 0, created: 0, entered: 0, friend: 0, call: 0 })

export function openSteps(folder: string, readonly = false) {
  const db = new Database(join(folder, 'steps.db'), readonly ? { readonly: true } : { create: true })
  if (!readonly) {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY;')
    db.exec(`
      CREATE TABLE IF NOT EXISTS days (day TEXT NOT NULL, step TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, step));
      CREATE TABLE IF NOT EXISTS firsts (place TEXT NOT NULL, step TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (place, step));
      CREATE TABLE IF NOT EXISTS telemetry_days (
        day TEXT NOT NULL,
        event TEXT NOT NULL,
        system TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, event, system, detail)
      );
    `)
  }
  const count = (step: 'asked' | 'told', now = Date.now()): void => {
    db.query('INSERT INTO days (day, step, count) VALUES (?, ?, 1) ON CONFLICT (day, step) DO UPDATE SET count = count + 1').run(dayOf(now), step)
  }
  /** What the days say of one day: the one that is a number, and what places did for the first time. */
  const numbersOf = (day: string): Numbers => {
    const numbers = none()
    for (const row of db.query('SELECT step, count FROM days WHERE day = ?').all(day) as { step: string; count: number }[]) if (row.step === 'asked') numbers[row.step] = row.count
    const from = Date.parse(`${day}T00:00:00Z`)
    for (const row of db.query('SELECT step, count(*) AS count FROM firsts WHERE at >= ? AND at < ? GROUP BY step').all(from, from + 86_400_000) as { step: First; count: number }[]) if (row.step in numbers) numbers[row.step] = row.count
    return numbers
  }

  return {
    asked: (now = Date.now()): void => count('asked', now),
    /** Increment an anonymous daily UX telemetry counter (strict allowlist + bounded cardinality). */
    telemetry(event: string, system = 'other', detail = '', now = Date.now()): boolean {
      if (readonly || !TELEMETRY_SET.has(event)) return false
      const day = dayOf(now)
      const normSys = TELEMETRY_SYSTEMS.has(system) ? system : 'other'
      const rawDetail = detail.trim().toLowerCase()
      const detailOk = TELEMETRY_RELIABILITY_EVENTS.has(event)
        ? TELEMETRY_RELIABILITY_DETAIL_RE.test(rawDetail) || TELEMETRY_FAIL_RE.test(rawDetail)
        : event === 'mic_open_failed' || event.startsWith('output_') || event.startsWith('audio_')
          ? TELEMETRY_FAIL_RE.test(rawDetail)
          : TELEMETRY_PAIR_EVENTS.has(event)
            ? TELEMETRY_PAIR_RE.test(rawDetail)
            : event === 'safety_guard'
              ? TELEMETRY_SAFETY_DETAIL_RE.test(rawDetail)
              : event.startsWith('perf_')
                ? TELEMETRY_PERF_DETAIL_RE.test(rawDetail)
                : event.startsWith('ux_') || event.startsWith('feat_')
                  ? TELEMETRY_UX_DETAIL_RE.test(rawDetail)
                  : TELEMETRY_CAT_RE.test(rawDetail)
      const normDetail = detailOk ? rawDetail : ''
      const existing = db.query('SELECT 1 FROM telemetry_days WHERE day = ? AND event = ? AND system = ? AND detail = ?').get(day, event, normSys, normDetail)
      if (!existing) {
        const buckets = (db.query('SELECT count(*) AS n FROM telemetry_days WHERE day = ?').get(day) as { n: number }).n
        if (buckets >= TELEMETRY_MAX_BUCKETS_PER_DAY) return false
      }
      db.query(
        'INSERT INTO telemetry_days (day, event, system, detail, count) VALUES (?, ?, ?, ?, 1) ON CONFLICT (day, event, system, detail) DO UPDATE SET count = count + 1',
      ).run(day, event, normSys, normDetail)
      db.query('DELETE FROM telemetry_days WHERE day < ?').run(dayOf(now - TELEMETRY_RETENTION_DAYS * 86_400_000))
      return true
    },
    /** Something a place does for the first time; false when it had already. */
    first(place: string, step: First, now = Date.now()): boolean {
      return db.query('INSERT OR IGNORE INTO firsts (place, step, at) VALUES (?, ?, ?)').run(place, step, now).changes > 0
    },
    /** A place of ours: what it did for the first time is nobody's. */
    forget(place: string): void { db.query('DELETE FROM firsts WHERE place = ?').run(place) },
    /** How many places got as far as a step. */
    got: (step: First): number => (db.query('SELECT count(*) AS count FROM firsts WHERE step = ?').get(step) as { count: number }).count,
    /** Always claims the previous UTC day once so the deterministic daily digest fires even when 0 new places were created. */
    claimYesterday(now = Date.now()): ({ day: string } & Numbers) | null {
      const day = dayOf(now - 86_400_000)
      if (db.query("SELECT 1 FROM days WHERE day = ? AND step = 'told'").get(day)) return null
      count('told', now - 86_400_000)
      return { day, ...numbersOf(day) }
    },
    /** `ours`: the places of our own accounts, left out. */
    report(ours: (place: string) => boolean = () => false): Report {
      const days = new Set<string>()
      for (const row of db.query("SELECT DISTINCT day FROM days WHERE step != 'told'").all() as { day: string }[]) days.add(row.day)
      const places = new Map<string, Report['places'][number]>()
      for (const row of db.query('SELECT place, step, at FROM firsts').all() as { place: string; step: First; at: number }[]) {
        days.add(dayOf(row.at))
        const place = places.get(row.place) ?? { name: row.place, created: null, entered: null, friend: null, call: null, members: null, last: null, gone: true }
        if (row.step in place) place[row.step] = row.at
        places.set(row.place, place)
      }
      // A place made before anything was counted is there all the same.
      for (const name of existsSync(folder) ? readdirSync(folder) : []) {
        const file = join(folder, name, 'rooftop.db')
        if (!existsSync(file) || ours(name)) continue
        const place = places.get(name) ?? { name, created: null, entered: null, friend: null, call: null, members: null, last: null, gone: false }
        place.gone = false
        try {
          // Read as it is, without a word of what was written: how many are in, and when someone last wrote.
          const its = new Database(file, { readonly: true })
          // A place nobody opened since members could leave has no such column yet.
          const leaving = its.query("SELECT 1 FROM pragma_table_info('members') WHERE name = 'left'").get()
          place.members = (its.query(`SELECT count(*) AS count FROM members WHERE banned = 0${leaving ? ' AND "left" = 0' : ''}`).get() as { count: number }).count
          place.last = (its.query('SELECT max(at) AS at FROM messages').get() as { at: number | null }).at
          its.close()
        } catch { /* being written this instant, or older than those columns: left out */ }
        places.set(name, place)
      }
      const sorted = [...days].sort().reverse()
      const totals = none()
      const byDay = sorted.map((day) => {
        const numbers = numbersOf(day)
        for (const step of STEPS) totals[step] += numbers[step]
        return { day, ...numbers }
      })
      let telemetry: Report['telemetry']
      let perf: Report['perf']
      try {
        const hasTel = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'telemetry_days'").get()
        if (hasTel) {
          const sinceDay = dayOf(Date.now() - 14 * 86_400_000)
          const recent = db.query(
            'SELECT day, event, system, detail, count FROM telemetry_days WHERE day >= ? ORDER BY day DESC, count DESC LIMIT 200',
          ).all(sinceDay) as TelemetryBucket[]
          const totalRows = db.query('SELECT event, SUM(count) AS count FROM telemetry_days WHERE day >= ? GROUP BY event').all(sinceDay) as { event: string; count: number }[]
          if (totalRows.length) {
            const telTotals: Record<string, number> = {}
            for (const row of totalRows) telTotals[row.event] = row.count
            telemetry = { totals: telTotals, recent }
          }
          const perfRows = db.query(
            "SELECT day, event, system, detail, count FROM telemetry_days WHERE day >= ? AND event LIKE 'perf_%' ORDER BY day DESC, count DESC LIMIT 200",
          ).all(sinceDay) as TelemetryBucket[]
          if (perfRows.length) {
            const bySystem: Record<string, Record<string, number>> = {}
            for (const row of perfRows) {
              const bucket = bySystem[row.system] ?? (bySystem[row.system] = {})
              const key = row.detail ? `${row.event}:${row.detail}` : row.event
              bucket[key] = (bucket[key] ?? 0) + row.count
            }
            perf = { bySystem, buckets: perfRows }
          }
        }
      } catch { /* older readonly db without telemetry_days */ }
      return {
        since: sorted.at(-1) ?? null,
        totals,
        days: byDay,
        places: [...places.values()].sort((a, b) => (b.created ?? 0) - (a.created ?? 0)),
        ...(telemetry ? { telemetry } : {}),
        ...(perf ? { perf } : {}),
      }
    },
    /** Aggregate anonymous mic_*, output_*, and audio_* telemetry counts over the last `days` days. */
    audioReport(days = 7, now = Date.now()): { totals: Record<string, number>; bySystem: Record<string, Record<string, number>> } {
      const totals: Record<string, number> = {}
      const bySystem: Record<string, Record<string, number>> = {}
      const windowDays = Math.max(1, Math.min(TELEMETRY_RETENTION_DAYS, Math.floor(days)))
      const sinceDay = dayOf(now - windowDays * 86_400_000)
      try {
        const hasTel = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'telemetry_days'").get()
        if (!hasTel) return { totals, bySystem }
        const rows = db.query(
          "SELECT event, system, SUM(count) AS count FROM telemetry_days WHERE day >= ? AND (event LIKE 'mic_%' OR event LIKE 'output_%' OR event LIKE 'audio_%') GROUP BY event, system",
        ).all(sinceDay) as { event: string; system: string; count: number }[]
        for (const row of rows) {
          totals[row.event] = (totals[row.event] ?? 0) + row.count
          const sys = bySystem[row.system] ?? (bySystem[row.system] = {})
          sys[row.event] = (sys[row.event] ?? 0) + row.count
        }
      } catch { /* older readonly db without telemetry_days */ }
      return { totals, bySystem }
    },
    /** Fast indexed lookup of first-milestone timestamps per place (reads only steps.db, never opens place DBs). */
    placeFirsts(): Map<string, { created: number | null; entered: number | null; friend: number | null; call: number | null }> {
      const out = new Map<string, { created: number | null; entered: number | null; friend: number | null; call: number | null }>()
      try {
        for (const row of db.query('SELECT place, step, at FROM firsts').all() as { place: string; step: First; at: number }[]) {
          const item = out.get(row.place) ?? { created: null, entered: null, friend: null, call: null }
          if (row.step in item) item[row.step] = row.at
          out.set(row.place, item)
        }
      } catch { /* older or empty readonly db */ }
      return out
    },
    /** Daily creation-request counts (`asked`) from steps.db without touching place DBs. */
    askedDays(fromDay = ''): Map<string, number> {
      const out = new Map<string, number>()
      try {
        const rows = fromDay
          ? db.query("SELECT day, count FROM days WHERE step = 'asked' AND day >= ?").all(fromDay) as { day: string; count: number }[]
          : db.query("SELECT day, count FROM days WHERE step = 'asked'").all() as { day: string; count: number }[]
        for (const row of rows) out.set(row.day, row.count)
      } catch { /* older or empty readonly db */ }
      return out
    },
    /** Anonymous 4-step invite funnel rows (`ux_invite_funnel`) from `fromDay` onwards (fast single query). */
    inviteFunnelRows(fromDay = ''): { day: string; system: string; detail: string; count: number }[] {
      try {
        const hasTel = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'telemetry_days'").get()
        if (!hasTel) return []
        return (fromDay
          ? db.query("SELECT day, system, detail, count FROM telemetry_days WHERE event = 'ux_invite_funnel' AND day >= ?").all(fromDay)
          : db.query("SELECT day, system, detail, count FROM telemetry_days WHERE event = 'ux_invite_funnel'").all()) as { day: string; system: string; detail: string; count: number }[]
      } catch { return [] }
    },
    /** Earliest UTC day with an observed `ux_invite_funnel` row, or null when none recorded yet. */
    firstInviteFunnelDay(): string | null {
      try {
        const hasTel = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'telemetry_days'").get()
        if (!hasTel) return null
        const row = db.query("SELECT min(day) AS day FROM telemetry_days WHERE event = 'ux_invite_funnel'").get() as { day: string | null } | null
        return row?.day ?? null
      } catch { return null }
    },
    close: (): void => db.close(),
  }
}

const WORDS: Record<Step, string> = {
  asked: 'Sent a name',
  created: 'Place created',
  entered: 'Its creator came in',
  friend: 'A friend came in',
  call: 'A call of two',
}

/** The report as a terminal shows it. */
export function printed(report: Report, front = ''): string {
  if (!report.since && !report.places.length) return 'Nothing counted yet: nobody asked for a place.'
  const share = (step: First): string => (step === 'created' || !report.totals.created ? '' : `${Math.round((100 * report.totals[step]) / report.totals.created)} % of the places`)
  const when = (at: number | null): string => (at ? new Date(at).toISOString().slice(5, 16).replace('T', ' ') : '.')
  const after = (from: number | null, to: number | null): string => {
    if (!to) return '.'
    if (!from || to < from) return 'yes'
    const minutes = Math.round((to - from) / 60_000)
    return minutes < 1 ? 'at once' : minutes < 90 ? `${minutes} min` : minutes < 2880 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} d`
  }
  const lines = [`Since ${report.since ?? 'the first place'}${front ? ` at ${front}` : ''} (days and times in UTC)`, '']
  for (const step of STEPS) lines.push(`  ${WORDS[step].padEnd(22)}${String(report.totals[step]).padStart(6)}   ${step === 'asked' ? '' : share(step)}`.trimEnd())
  if (report.days.length) {
    lines.push('', `  ${'Day'.padEnd(12)}${STEPS.map((step) => step.padStart(9)).join('')}`)
    for (const day of report.days.slice(0, 14)) lines.push(`  ${day.day.padEnd(12)}${STEPS.map((step) => String(day[step]).padStart(9)).join('')}`)
  }
  if (report.places.length) {
    const wide = Math.max(8, ...report.places.map((place) => place.name.length)) + 2
    lines.push('', `  ${'Place'.padEnd(wide)}${'created'.padEnd(14)}${'members'.padStart(7)}   ${'friend after'.padEnd(14)}${'call after'.padEnd(12)}last written`)
    for (const place of report.places) lines.push(`  ${place.name.padEnd(wide)}${when(place.created).padEnd(14)}${String(place.gone ? 'gone' : place.members ?? '?').padStart(7)}   ${after(place.created, place.friend).padEnd(14)}${after(place.created, place.call).padEnd(12)}${when(place.last)}`.trimEnd())
  }
  if (report.telemetry?.recent.length) {
    lines.push('', '  Audio / Mic telemetry (14d)')
    for (const [ev, cnt] of Object.entries(report.telemetry.totals).sort((a, b) => b[1] - a[1])) {
      lines.push(`    ${ev.padEnd(28)}${String(cnt).padStart(6)}`)
    }
  }
  if (report.perf?.buckets.length) {
    lines.push('', '  Performance / Streaming telemetry (14d)')
    for (const [sys, entries] of Object.entries(report.perf.bySystem).sort((a, b) => a[0].localeCompare(b[0]))) {
      lines.push(`    [${sys}]`)
      for (const [key, cnt] of Object.entries(entries).sort((a, b) => b[1] - a[1]).slice(0, 25)) {
        lines.push(`      ${key.padEnd(52)}${String(cnt).padStart(6)}`)
      }
    }
  }
  return lines.join('\n')
}
