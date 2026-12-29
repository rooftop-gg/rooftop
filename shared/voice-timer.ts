/** Pure, DOM-free helpers for live voice channel and call duration timers. */

/** Format an elapsed duration in milliseconds as `MM:SS` under one hour or `H:MM:SS` at one hour and above. */
export function formatVoiceDurationMs(elapsedMs: number): string {
  const safeMs = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0
  const totalSec = Math.floor(safeMs / 1000)
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  const pad = (n: number): string => String(n).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`
}

/** Return whether an epoch-ms start timestamp is a valid positive finite number. */
export function isValidVoiceStart(startedAtMs: number | null | undefined): startedAtMs is number {
  return typeof startedAtMs === 'number'
    && Number.isFinite(startedAtMs)
    && startedAtMs > 0
}

/** Prefer the server-authoritative start timestamp when present, falling back to a local join timestamp. */
export function resolveVoiceTimerStart(
  serverStartedAt: number | null | undefined,
  localStartedAt?: number | null,
): number | null {
  if (isValidVoiceStart(serverStartedAt)) return serverStartedAt
  if (isValidVoiceStart(localStartedAt)) return localStartedAt
  return null
}

/** Format a live timer label from a start epoch timestamp, clamping negative clock skew to `00:00`. */
export function formatVoiceTimer(startedAtMs: number | null | undefined, nowMs = Date.now()): string | null {
  if (!isValidVoiceStart(startedAtMs)) return null
  return formatVoiceDurationMs(Math.max(0, nowMs - startedAtMs))
}
