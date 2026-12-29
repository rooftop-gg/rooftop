import { describe, expect, test } from 'bun:test'
import { shouldSuppressPublishError } from './sending'

describe('shouldSuppressPublishError', () => {
  const connected = { roomStillConnected: true, trackEnded: false }

  test('suppresses expected LiveKit unpublish and permission cancellations', () => {
    expect(shouldSuppressPublishError('Cancelled publication by calling unpublish', connected)).toBe(true)
    expect(shouldSuppressPublishError('Publication cancelled', connected)).toBe(true)
    expect(shouldSuppressPublishError('The operation was aborted', connected)).toBe(true)
    expect(shouldSuppressPublishError('NOT_ALLOWED: no permission to publish', connected)).toBe(true)
  })

  test('suppresses errors when room disconnected or track already ended mid-publish', () => {
    expect(shouldSuppressPublishError('ICE failed', { roomStillConnected: false, trackEnded: false })).toBe(true)
    expect(shouldSuppressPublishError('DTLS timeout', { roomStillConnected: true, trackEnded: true })).toBe(true)
  })

  test('keeps reporting genuine publish failures on live tracks in connected rooms', () => {
    expect(shouldSuppressPublishError('negotiation failed: codec unsupported', connected)).toBe(false)
    expect(shouldSuppressPublishError('signal timeout', connected)).toBe(false)
  })
})
