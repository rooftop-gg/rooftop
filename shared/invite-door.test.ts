import { describe, expect, test } from 'bun:test'
import { inviteDoorStats, inviteIconUrl, readInvitedCounts } from './invite-door'

const words = {
  hereNow: (n: number) => `${n} connected`,
  inVoiceCount: (n: number) => `${n} in voice`,
  members: (n: number) => `${n} member${n > 1 ? 's' : ''}`,
}

describe('invite-door helpers', () => {
  test('inviteIconUrl resolves safe file ids, sub-path bases, and trims trailing slashes', () => {
    expect(inviteIconUrl('https://guild.rooftop.gg/', '09756c355e86f866a64d8d9bd1b9c22c', false, '/hub.svg'))
      .toBe('https://guild.rooftop.gg/files/09756c355e86f866a64d8d9bd1b9c22c')
    expect(inviteIconUrl('https://example.org/rooftop/', 'abc_123', false, '/hub.svg'))
      .toBe('https://example.org/rooftop/files/abc_123')
  })

  test('inviteIconUrl rejects traversal, query, credentials, or non-http bases and falls back to hub mark or undefined', () => {
    expect(inviteIconUrl('https://guild.rooftop.gg', '../secret', false, '/hub.svg')).toBeUndefined()
    expect(inviteIconUrl('https://guild.rooftop.gg', 'abc?x=1', false, '/hub.svg')).toBeUndefined()
    expect(inviteIconUrl('https://guild.rooftop.gg?a=1', 'abc123', false, '/hub.svg')).toBeUndefined()
    expect(inviteIconUrl('https://user:pass@guild.rooftop.gg', 'abc123', false, '/hub.svg')).toBeUndefined()
    expect(inviteIconUrl('javascript://evil', 'abc123', false, '/hub.svg')).toBeUndefined()
    expect(inviteIconUrl('https://hub.rooftop.gg', undefined, true, '/hub.svg')).toBe('/hub.svg')
    expect(inviteIconUrl('https://hub.rooftop.gg', '../bad', true, '/hub.svg')).toBe('/hub.svg')
    expect(inviteIconUrl('https://team.rooftop.gg', '', false, '/hub.svg')).toBeUndefined()
  })

  test('readInvitedCounts keeps finite non-negative counts and floors floats', () => {
    expect(readInvitedCounts({ online: 0, voice: 2, members: 12.9 })).toEqual({ online: 0, voice: 2, members: 12 })
    expect(readInvitedCounts({ online: -1, voice: Number.NaN, members: Number.POSITIVE_INFINITY })).toEqual({})
    expect(readInvitedCounts({})).toEqual({})
  })

  test('inviteDoorStats shows 0 online as offline, hides 0 voice/members, and orders online/voice/members', () => {
    expect(inviteDoorStats({ online: 0, voice: 0, members: 1 }, words)).toEqual([
      { kind: 'offline', label: '0 connected' },
      { kind: 'members', label: '1 member' },
    ])
    expect(inviteDoorStats({ online: 10, voice: 3, members: 125 }, words)).toEqual([
      { kind: 'online', label: '10 connected' },
      { kind: 'voice', label: '3 in voice' },
      { kind: 'members', label: '125 members' },
    ])
    expect(inviteDoorStats({}, words)).toEqual([])
  })
})
