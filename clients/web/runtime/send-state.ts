/**
 * Where a message with files stands, and when it is tried again (docs/sending.md): no clock, no network and no screen
 * here, so that the rules are read and tested in one place.
 */
import type { Refusal } from './upload'

/** Nobody has to know about what passes this quickly. */
export const QUIET = 10_000
/** Past this, « not sent » is said, and the message still leaves by itself. */
export const LASTS = 60_000
/** Past this, it waits for a tap: nobody wants yesterday's message to go alone. */
export const ALONE = 24 * 3_600_000

/** What stops it now: this device has no connection, or the server cannot take it. */
export type Trouble = 'offline' | 'ours'
/** What people see. */
export type Look = 'sending' | 'offline' | 'ours' | 'failed'

export interface Course {
  /** When it was written, or last tapped: how old it is to leave alone. */
  from: number
  /** Tries in a row that did not pass. */
  tries: number
  trouble?: Trouble
  /** Since when the server cannot take it. Time without a connection is not counted. */
  since?: number
  /** Refused for a reason that may pass, and not by waiting: a tap tries again. */
  held?: true
}

/** The wait before the next try: 2 s, 4 s, 8 s… 60 s at most, drawn between half and all of it. */
export const waitBefore = (tries: number, random: () => number = Math.random): number => {
  const whole = Math.min(60_000, 2000 * 2 ** Math.max(0, tries - 1))
  return Math.round(whole / 2 + random() * whole / 2)
}

/** What a failure asks for: another try, a tap, or nothing but another file. */
export function verdictOf(error: unknown): 'again' | 'tap' | 'file' {
  const { status, code } = (error ?? {}) as Partial<Refusal>
  if (code === 'file_empty' || code === 'bad_picture' || status === 413 || status === 415 || status === 422) return 'file'
  if (status === undefined || status === 401 || status === 408 || status === 429 || status >= 500) return 'again'
  return 'tap'
}

export function lookOf(course: Course, now: number): Look {
  if (course.held) return 'failed'
  if (course.trouble === 'offline') return 'offline'
  if (course.trouble !== 'ours' || course.since === undefined) return 'sending'
  const lasted = now - course.since
  return lasted >= LASTS ? 'failed' : lasted >= QUIET ? 'ours' : 'sending'
}

/** How long until it looks different with nothing else happening, or null. */
export function changesIn(course: Course, now: number): number | null {
  if (course.held || course.trouble !== 'ours' || course.since === undefined) return null
  const lasted = now - course.since
  return lasted < QUIET ? QUIET - lasted : lasted < LASTS ? LASTS - lasted : null
}

export const leavesAlone = (course: Course, now: number): boolean => !course.held && now - course.from < ALONE

/** A try did not pass. `took`: how long it has been failing already, when that is known. */
export function troubled(course: Course, trouble: Trouble, now: number, took = 0): void {
  course.tries += 1
  course.trouble = trouble
  if (trouble === 'offline') delete course.since
  else course.since ??= now - took
}

/** A tap: as if it had just been written. */
export function tapped(course: Course, now: number): void {
  course.from = now
  course.tries = 0
  delete course.trouble
  delete course.since
  delete course.held
}
