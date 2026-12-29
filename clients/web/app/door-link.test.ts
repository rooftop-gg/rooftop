import { describe, expect, test } from 'bun:test'
import { createLinkDeduper, extractFriendHandleFromHref, isInviteHref, isRooftopOwnedInviteHref, normalizeInviteHref } from './door-link'
import { inviteInLink } from '../../../shared/protocol/invites'

describe('door-link (iOS/mobile invite link parsing & deduplication)', () => {
  test('normalizeInviteHref handles full URLs, rooftop:// schemes, bare domains, and pasted share text', () => {
    expect(normalizeInviteHref('https://rooftop.gg/i/squad#secretKey')).toBe('https://rooftop.gg/i/squad#secretKey')
    expect(normalizeInviteHref('rooftop://rooftop.gg/i/squad#i=abc&r=room1')).toBe('rooftop://rooftop.gg/i/squad#i=abc&r=room1')
    expect(normalizeInviteHref('rooftop.gg/i/squad#key')).toBe('https://rooftop.gg/i/squad#key')
    expect(normalizeInviteHref('rooftop.gg/u/Capponuts')).toBe('https://rooftop.gg/u/Capponuts')
    expect(normalizeInviteHref('Viens sur Squad : https://rooftop.gg/i/squad#key123!')).toBe('https://rooftop.gg/i/squad#key123')
    expect(normalizeInviteHref('Rejoins rooftop.gg/i/hub#abc.')).toBe('https://rooftop.gg/i/hub#abc')
    expect(normalizeInviteHref('   ')).toBe('')
  })

  test('isInviteHref detects https and rooftop:// /i/, /u/ and /join routes case-insensitively', () => {
    expect(isInviteHref('https://rooftop.gg/i/squad#abc')).toBe(true)
    expect(isInviteHref('https://rooftop.gg/I/Squad/#abc')).toBe(true)
    expect(isInviteHref('rooftop://rooftop.gg/i/squad#i=abc')).toBe(true)
    expect(isInviteHref('rooftop://u/Ayk')).toBe(true)
    expect(isInviteHref('rooftop://i/@Ayk')).toBe(true)
    expect(isInviteHref('https://voice.example.org/join#i=xyz')).toBe(true)
    expect(isInviteHref('https://rooftop.gg/i/@Ayk')).toBe(true)
    expect(isInviteHref('https://rooftop.gg/u/Ayk')).toBe(true)
    expect(isInviteHref('https://example.com/docs')).toBe(false)
    expect(isInviteHref('')).toBe(false)
  })

  test('extractFriendHandleFromHref and inviteInLink handle /i/@, /u/, percent-encoding, and reject foreign hosts or bad escapes', () => {
    expect(extractFriendHandleFromHref('https://rooftop.gg/i/@Ayk')).toBe('Ayk')
    expect(extractFriendHandleFromHref('https://rooftop.gg/i/%40a.b-c_d/')).toBe('a.b-c_d')
    expect(extractFriendHandleFromHref('https://rooftop.gg/u/H%C3%A9ri')).toBe('Héri')
    expect(extractFriendHandleFromHref('https://rooftop.gg/u/@Capponuts')).toBe('Capponuts')
    expect(extractFriendHandleFromHref('rooftop://u/Ayk')).toBe('Ayk')
    expect(extractFriendHandleFromHref('rooftop://i/@Ayk')).toBe('Ayk')
    expect(extractFriendHandleFromHref('https://example.com/u/Ayk')).toBe('')
    expect(extractFriendHandleFromHref('https://rooftop.gg/i/@bad%2Fslash')).toBe('')
    expect(extractFriendHandleFromHref('https://rooftop.gg/i/@bad%ZZ')).toBe('')
    expect(inviteInLink('https://rooftop.gg/u/H%C3%A9ri')?.pseudo).toBe('Héri')
    expect(inviteInLink('https://rooftop.gg/i/@bad%2Fslash')).toBeNull()
  })

  test('isRooftopOwnedInviteHref matches Rooftop invites while excluding third-party /join and /i/ links', () => {
    const site = 'https://rooftop.gg'
    const front = 'https://new.rooftop.gg'
    expect(isRooftopOwnedInviteHref('https://rooftop.gg/i/squad#abc', site, front)).toBe(true)
    expect(isRooftopOwnedInviteHref('rooftop://rooftop.gg/i/squad#abc', site, front)).toBe(true)
    expect(isRooftopOwnedInviteHref('https://squad.rooftop.gg/join#i=abc', site, front)).toBe(true)
    expect(isRooftopOwnedInviteHref('https://github.com/join', site, front)).toBe(false)
    expect(isRooftopOwnedInviteHref('https://zoom.us/join', site, front)).toBe(false)
    expect(isRooftopOwnedInviteHref('https://example.com/i/foo', site, front)).toBe(false)
  })

  test('createLinkDeduper suppresses duplicate cold-launch Universal Link delivery within the window', () => {
    const accept = createLinkDeduper(3000)
    expect(accept('https://rooftop.gg/i/squad#k', 1000)).toBe(true)
    expect(accept('https://rooftop.gg/i/squad#k', 1500)).toBe(false)
    expect(accept('https://rooftop.gg/i/other#k', 1600)).toBe(true)
    expect(accept('https://rooftop.gg/i/other#k', 5000)).toBe(true)
    expect(accept('   ', 5100)).toBe(false)
  })
})
