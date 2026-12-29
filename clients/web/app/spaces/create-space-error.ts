/** Shared error classification & timeout helper for `POST /api/places` server creation (Web & Mobile). */

export type CreatePlaceErrorKind =
  | 'name'
  | 'limit'
  | 'full'
  | 'slow'
  | 'account'
  | 'timeout'
  | 'network'
  | 'place'

export interface ClassifiedCreatePlaceError {
  kind: CreatePlaceErrorKind
  limitMax?: number
  reportCode?: string
}

/** Extracts a deterministic error code from a failed `POST /api/places` HTTP response. */
export function placeHttpErrorCode(status: number, data: { error?: unknown; max?: unknown } | null): string {
  const err = typeof data?.error === 'string' ? data.error : ''
  if (err === 'limit' && typeof data?.max === 'number' && Number.isFinite(data.max) && data.max > 0) {
    return `limit:${Math.floor(data.max)}`
  }
  if (err === 'name' || err === 'limit' || err === 'full' || err === 'slow' || err === 'account') return err
  if (status === 401) return 'account'
  if (status === 429) return 'slow'
  if (status === 503) return 'full'
  return status > 0 ? `http:${status}` : 'place'
}

/** Classifies a thrown create-server error into a user-facing category and optional telemetry token. */
export function classifyCreatePlaceError(err: unknown): ClassifiedCreatePlaceError {
  const errName = err instanceof Error ? err.name : ''
  const code = err instanceof Error ? err.message : ''
  if (errName === 'AbortError' || errName === 'TimeoutError' || code === 'timeout') {
    return { kind: 'timeout' }
  }
  if (code === 'name') return { kind: 'name' }
  if (code === 'limit' || code.startsWith('limit:')) {
    const parsed = code.startsWith('limit:') ? Number(code.slice(6)) : 5
    return { kind: 'limit', limitMax: Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 5 }
  }
  if (code === 'full') return { kind: 'full' }
  if (code === 'slow') return { kind: 'slow' }
  if (code === 'account') return { kind: 'account' }
  if (err instanceof TypeError || code === 'network') {
    return { kind: 'network', reportCode: 'network_error' }
  }
  if (/^http:\d{3}$/.test(code)) {
    return { kind: 'place', reportCode: code }
  }
  return { kind: 'place', reportCode: code === 'place' ? 'place' : 'request_failed' }
}

/** Cross-WebView fetch timeout (avoids `AbortSignal.timeout` which is absent on older Android/iOS WebViews). */
export function fetchWithTimeout(url: string, init: RequestInit, ms: number): Promise<Response> {
  const ac = typeof AbortController === 'function' ? new AbortController() : null
  const id = setTimeout(() => ac?.abort(), ms)
  return fetch(url, ac ? { ...init, signal: ac.signal } : init).finally(() => clearTimeout(id))
}
