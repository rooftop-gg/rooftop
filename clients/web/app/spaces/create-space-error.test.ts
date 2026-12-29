import { describe, expect, test } from 'bun:test'
import { classifyCreatePlaceError, placeHttpErrorCode } from './create-space-error'

describe('create-space-error', () => {
  test('placeHttpErrorCode maps server codes and HTTP status fallbacks cleanly', () => {
    expect(placeHttpErrorCode(400, { error: 'name' })).toBe('name')
    expect(placeHttpErrorCode(403, { error: 'limit', max: 5 })).toBe('limit:5')
    expect(placeHttpErrorCode(429, { error: 'slow' })).toBe('slow')
    expect(placeHttpErrorCode(503, { error: 'full' })).toBe('full')
    expect(placeHttpErrorCode(401, {})).toBe('account')
    expect(placeHttpErrorCode(429, {})).toBe('slow')
    expect(placeHttpErrorCode(503, {})).toBe('full')
    expect(placeHttpErrorCode(500, {})).toBe('http:500')
    expect(placeHttpErrorCode(405, { error: 'bad' })).toBe('http:405')
  })

  test('classifyCreatePlaceError separates timeouts, network/CORS failures, user errors, and server HTTP codes', () => {
    expect(classifyCreatePlaceError(new TypeError('Failed to fetch'))).toEqual({ kind: 'network', reportCode: 'network_error' })
    expect(classifyCreatePlaceError(new DOMException('Aborted', 'AbortError'))).toEqual({ kind: 'timeout' })
    expect(classifyCreatePlaceError(new Error('timeout'))).toEqual({ kind: 'timeout' })
    expect(classifyCreatePlaceError(new Error('limit:7'))).toEqual({ kind: 'limit', limitMax: 7 })
    expect(classifyCreatePlaceError(new Error('name'))).toEqual({ kind: 'name' })
    expect(classifyCreatePlaceError(new Error('account'))).toEqual({ kind: 'account' })
    expect(classifyCreatePlaceError(new Error('http:502'))).toEqual({ kind: 'place', reportCode: 'http:502' })
    expect(classifyCreatePlaceError(new Error('place'))).toEqual({ kind: 'place', reportCode: 'place' })
  })
})
