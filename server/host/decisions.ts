import { ABUSE_BAR_STRIKES, type Asked, type Report, type ReportState } from '../admin/reports'
import { serverError } from '../services/zenhook'
import type { Host } from './types'

export type DecideResult =
  | { ok: true; state: ReportState }
  | { ok: false; reason: 'not_found' | 'invalid_state' | 'pending_decision' | 'no_message' | 'unavailable'; state?: ReportState; asked?: Asked }

/** What whoever runs the server decided in a terminal, carried out here. */
export const openDecisions = (host: Host) => {
  const { options, reports, rootAddress, root, home } = host
  /** Isolate best-effort live socket evictions/unbans so a transient room error never leaves SQLite sanctions half-done. */
  const safe = (fn: () => void): void => {
    try { fn() } catch (error) { console.error('[rooftop]', error); void serverError('reports', error) }
  }
  /** What whoever runs the server decided with `rooftop reports`, carried out here, where the people are. */
  function carry(one: Report): Report['state'] {
    // placeAt() loads existing hosted places lazily from disk; null means the place was deleted (so guest room bans no longer apply).
    const place = one.place === 'home' ? null : one.place === rootAddress ? root : host.spaces.placeAt(one.place)
    const revokeAbuseStrike = (): void => {
      // Undo ONLY this report's strike; if active strikes drop below threshold, lift abuse-only bar causes
      // while preserving any independent violation bar causes in `bar_causes`.
      const isGuest = one.by.includes('#')
      if (isGuest && place && reports.onlyAbuseBars(one.by) && reports.abuseStrikes(one.by) <= ABUSE_BAR_STRIKES) {
        const memberId = one.by.slice(one.by.lastIndexOf('#') + 1)
        if (memberId) place.unban(memberId)
      }
      const remaining = reports.undoAbuse(one.by, one.id)
      if (remaining < ABUSE_BAR_STRIKES) {
        if (reports.liftAbuseBars(one.by)) {
          if (!isGuest) {
            for (const live of host.spaces.placesWith(one.by)) safe(() => live.unbanAccount(one.by))
          }
        } else if (!host.options.quiet && reports.barred(one.by)) {
          console.log(`[rooftop] report ${one.id} abuse strike lifted; ${one.by} stays barred by another active sanction`)
        }
      } else if (!host.options.quiet) {
        console.log(`[rooftop] report ${one.id} abuse strike lifted; ${remaining} active strike(s) remain for ${one.by}`)
      }
    }
    // Reclassifying an `abusive` report via `remove`/`bar`/`close`/`lift` always revokes its strike so no orphan strike remains.
    if (one.state === 'abusive' && one.asked !== 'abuse') revokeAbuseStrike()
    switch (one.asked) {
      case 'remove':
        if (one.note !== null) home?.dropNote(one.note)
        else if (one.message !== null) place?.drop(one.message)
        return 'removed'
      case 'bar':
        // An account is turned away from all of it; someone without one, from the place where it happened.
        if (one.about) {
          reports.bar(one.about, one.id, 'violation')
          for (const live of host.spaces.openPlaces()) safe(() => live.putOutAccount(one.about!))
          safe(() => home?.putOut(one.about!))
        } else if (one.aboutMember && place) {
          place.ban(one.aboutMember)
          reports.bar(`${one.place}#${one.aboutMember}`, one.id, 'violation')
        }
        return 'barred'
      case 'abuse': {
        // Only open or closed reports with no active target bar may transition to abusive (never leaving a target barred by an abusive report).
        const targetBarKey = one.about ?? (one.aboutMember ? `${one.place}#${one.aboutMember}` : null)
        if ((one.state !== 'open' && one.state !== 'closed') || (targetBarKey && reports.hasBarCause(targetBarKey, one.id))) return one.state
        const isGuest = one.by.includes('#')
        const protectedStaff = !isGuest && (host.accounts.isStaff(one.by) || host.accounts.isPlatformOwner(one.by))
        if (!protectedStaff && one.by) {
          const strikes = reports.markAbuse(one.by, one.id)
          host.steps?.telemetry('safety_guard', 'server', 'report_abuse')
          if (strikes >= ABUSE_BAR_STRIKES) {
            if (!isGuest) {
              reports.bar(one.by, one.id, 'abuse')
              for (const live of host.spaces.openPlaces()) safe(() => live.putOutAccount(one.by))
              safe(() => home?.putOut(one.by))
              host.steps?.telemetry('safety_guard', 'server', 'report_abuse_bar')
            } else {
              const memberId = one.by.slice(one.by.lastIndexOf('#') + 1)
              if (memberId && place) {
                place.ban(memberId)
                reports.bar(one.by, one.id, 'abuse')
                host.steps?.telemetry('safety_guard', 'server', 'report_abuse_bar')
              } else if (!host.options.quiet) {
                console.log(`[rooftop] report ${one.id} guest ${one.by} hit strike ${strikes}; place ${one.place} was deleted (silent mute kept)`)
              }
            }
          }
        }
        return 'abusive'
      }
      case 'lift': {
        let lifted = one.state === 'abusive'
        // Supports lifting `barred` reports, `bar`->`removed` reports, and any lingering `bar_causes` row alongside an abuse lift.
        if (one.about && (one.state === 'barred' || reports.hasBarCause(one.about, one.id))) {
          lifted = true
          if (reports.liftBarCause(one.about, one.id)) {
            for (const live of host.spaces.placesWith(one.about)) safe(() => live.unbanAccount(one.about!))
          } else if (!host.options.quiet && reports.barred(one.about)) {
            console.log(`[rooftop] report ${one.id} bar lifted; ${one.about} stays barred by another active sanction`)
          }
        } else if (one.aboutMember) {
          const guestKey = `${one.place}#${one.aboutMember}`
          if (one.state === 'barred' || reports.hasBarCause(guestKey, one.id)) {
            if (place && reports.onlyBarCause(guestKey, one.id)) place.unban(one.aboutMember)
            reports.liftBarCause(guestKey, one.id)
            lifted = true
          }
        }
        return lifted ? 'lifted' : one.state
      }
      default:
        return 'closed'
    }
  }
  const decideNow = (id: number, asked: Asked): DecideResult => {
    const found = reports.get(id)
    if (!found) return { ok: false, reason: 'not_found' }
    // Refuse any report with a queued CLI decision so HTTP /admin and the 3 s poller never double-execute.
    if (found.asked) {
      return { ok: false, reason: 'pending_decision', state: found.state, asked: found.asked }
    }
    if (asked === 'lift') {
      // `carry` handles `barred`, `abusive` (reporter `undoAbuse` + `liftAbuseBars`), and any report still holding a `bar_causes` row.
      const barTarget = found.about ?? (found.aboutMember ? `${found.place}#${found.aboutMember}` : null)
      const canLiftBar = found.state === 'barred' || (barTarget !== null && reports.hasBarCause(barTarget, found.id))
      if (!canLiftBar && found.state !== 'abusive') {
        return { ok: false, reason: 'invalid_state', state: found.state }
      }
    } else if (asked === 'abuse') {
      if (found.state !== 'open' && found.state !== 'closed') {
        return { ok: false, reason: 'invalid_state', state: found.state }
      }
    } else if (found.state !== 'open') {
      return { ok: false, reason: 'invalid_state', state: found.state }
    }
    if (asked === 'remove' && found.message === null && found.note === null) {
      return { ok: false, reason: 'no_message' }
    }
    // `carry` isolates best-effort live socket kicks via `safe()` and uses idempotent SQLite writes (`INSERT OR IGNORE`
    // on `bar_causes` and `report_abuse_events`), so retrying after a transient failure cannot double-strike.
    try {
      const nextState = carry({ ...found, asked })
      reports.done(found.id, nextState)
      return { ok: true, state: nextState }
    } catch (error) {
      console.error('[rooftop]', error)
      void serverError('reports', error)
      return { ok: false, reason: 'unavailable' }
    }
  }
  const deciding = setInterval(() => {
    for (const one of reports.pending()) {
      try { reports.done(one.id, carry(one)) } catch (error) { console.error('[rooftop]', error); void serverError('reports', error) }
    }
  }, options.decideEvery ?? 3000)
  deciding.unref()

  return { timer: deciding, decideNow }
}
