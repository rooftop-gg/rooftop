import { describe, expect, test } from 'bun:test'
import { voiceIsElsewhere } from './voice-switch'

describe('voiceIsElsewhere', () => {
  test('returns false when idle', () => {
    expect(voiceIsElsewhere(null, false, null, 'vc-1')).toBe(false)
    expect(voiceIsElsewhere(undefined, false, undefined, 'vc-1')).toBe(false)
  })

  test('returns false when clicking the same voice channel on the same server', () => {
    expect(voiceIsElsewhere('vc-1', false, null, 'vc-1')).toBe(false)
  })

  test('returns true when switching to a different voice channel on the same server', () => {
    expect(voiceIsElsewhere('vc-1', false, null, 'vc-2')).toBe(true)
  })

  test('returns true when voice is on another server even if channel id collides', () => {
    expect(voiceIsElsewhere('vc-1', true, null, 'vc-1')).toBe(true)
    expect(voiceIsElsewhere('vc-1', true, null, 'vc-2')).toBe(true)
  })

  test('returns true when currently in a DM call', () => {
    expect(voiceIsElsewhere(null, false, 'dm-alice', 'vc-1')).toBe(true)
  })
})
