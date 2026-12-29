import { describe, expect, test } from 'bun:test'
import { formatVoiceDurationMs, formatVoiceTimer, isValidVoiceStart, resolveVoiceTimerStart } from './voice-timer'

describe('voice timer formatting and timestamp resolution', () => {
  test('formatVoiceDurationMs renders MM:SS under one hour and H:MM:SS at one hour and above', () => {
    expect(formatVoiceDurationMs(0)).toBe('00:00')
    expect(formatVoiceDurationMs(999)).toBe('00:00')
    expect(formatVoiceDurationMs(1000)).toBe('00:01')
    expect(formatVoiceDurationMs(59_000)).toBe('00:59')
    expect(formatVoiceDurationMs(60_000)).toBe('01:00')
    expect(formatVoiceDurationMs((59 * 60 + 59) * 1000)).toBe('59:59')
    expect(formatVoiceDurationMs(3_600_000)).toBe('1:00:00')
    expect(formatVoiceDurationMs(((12 * 3600) + (34 * 60) + 56) * 1000)).toBe('12:34:56')
  })

  test('formatVoiceDurationMs clamps negative and non-finite inputs to 00:00', () => {
    expect(formatVoiceDurationMs(-5000)).toBe('00:00')
    expect(formatVoiceDurationMs(Number.NaN)).toBe('00:00')
    expect(formatVoiceDurationMs(Number.POSITIVE_INFINITY)).toBe('00:00')
  })

  test('formatVoiceTimer clamps future clock skew to 00:00 and rejects non-positive timestamps', () => {
    const now = 1_750_000_000_000
    expect(formatVoiceTimer(null, now)).toBeNull()
    expect(formatVoiceTimer(undefined, now)).toBeNull()
    expect(formatVoiceTimer(0, now)).toBeNull()
    expect(formatVoiceTimer(-100, now)).toBeNull()
    expect(formatVoiceTimer(now + 2_500, now)).toBe('00:00')
    expect(formatVoiceTimer(now - 95_000, now)).toBe('01:35')
  })

  test('resolveVoiceTimerStart prefers server timestamp (incl. answered DM call) and falls back to local join', () => {
    const t0 = 1_750_000_000_000
    const answeredAt = t0 + 18_000
    expect(resolveVoiceTimerStart(t0 - 60_000, t0)).toBe(t0 - 60_000)
    expect(resolveVoiceTimerStart(answeredAt, t0)).toBe(answeredAt)
    expect(resolveVoiceTimerStart(undefined, t0)).toBe(t0)
    expect(resolveVoiceTimerStart(0, t0)).toBe(t0)
    expect(resolveVoiceTimerStart(undefined, null)).toBeNull()
    expect(isValidVoiceStart(t0)).toBe(true)
    expect(isValidVoiceStart(0)).toBe(false)
  })
})
