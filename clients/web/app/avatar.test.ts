import { afterEach, describe, expect, test } from 'bun:test'
import {
  AVATAR_FAILED_RETRY_MS,
  canonicalAvatarFileKey,
  clearAvatarCache,
  isAvatarFailed,
  isAvatarLoaded,
  markAvatarFailed,
  markAvatarLoaded,
  preferredAvatarSrc,
} from './avatar'
import { lineAuthor } from './chat/line-author'

afterEach(() => {
  clearAvatarCache()
})

describe('canonicalAvatarFileKey & cross-server avatar deduplication', () => {
  const fid = '0123456789abcdef0123456789abcdef'

  test('collapses new.rooftop.gg and *.rooftop.gg file URLs onto one key while isolating third-party hosts', () => {
    const home = canonicalAvatarFileKey(`https://new.rooftop.gg/home/files/${fid}`)
    const hub = canonicalAvatarFileKey(`https://hub.rooftop.gg/files/${fid}`)
    const squad = canonicalAvatarFileKey(`https://squad.rooftop.gg/files/${fid}`)
    const upper = canonicalAvatarFileKey(`https://SQUAD.rooftop.gg/files/${fid.toUpperCase()}`)
    expect(home).toBe(`rooftop:file:${fid}`)
    expect(hub).toBe(home)
    expect(squad).toBe(home)
    expect(upper).toBe(home)

    // Third-party self-hosted server MUST NOT collide with Rooftop cache entries.
    const thirdParty = canonicalAvatarFileKey(`https://evil.example/files/${fid}`)
    expect(thirdParty).not.toBe(home)
    expect(thirdParty).toBe(`host:evil.example:443:file:${fid}`)

    // Query-bearing URLs or preset paths do not alias.
    expect(canonicalAvatarFileKey(`https://new.rooftop.gg/home/files/${fid}?v=2`)).toBeNull()
    expect(canonicalAvatarFileKey('assets/avatars/4.webp')).toBeNull()
  })

  test('preferredAvatarSrc reuses already-loaded Rooftop URL across spaces and resets cleanly on failure', () => {
    const homeUrl = `https://new.rooftop.gg/home/files/${fid}`
    const squadUrl = `https://squad.rooftop.gg/files/${fid}`
    expect(preferredAvatarSrc(squadUrl)).toBe(squadUrl)
    expect(isAvatarLoaded(squadUrl)).toBe(false)

    markAvatarLoaded(homeUrl)
    expect(isAvatarLoaded(squadUrl)).toBe(true)
    expect(preferredAvatarSrc(squadUrl)).toBe(homeUrl)

    markAvatarFailed(homeUrl, 1_000)
    expect(isAvatarFailed(homeUrl, 1_000)).toBe(true)
    expect(isAvatarFailed(homeUrl, 1_000 + AVATAR_FAILED_RETRY_MS - 1)).toBe(true)
    expect(isAvatarFailed(homeUrl, 1_000 + AVATAR_FAILED_RETRY_MS)).toBe(false)
    expect(preferredAvatarSrc(squadUrl)).toBe(squadUrl)
  })

  test('cache bounds evict oldest entries past MAX_TRACKED without throwing', () => {
    for (let i = 0; i < 1100; i++) {
      const hex = i.toString(16).padStart(32, '0')
      markAvatarLoaded(`https://hub.rooftop.gg/files/${hex}`)
    }
    const oldest = `https://hub.rooftop.gg/files/${(0).toString(16).padStart(32, '0')}`
    const newest = `https://hub.rooftop.gg/files/${(1099).toString(16).padStart(32, '0')}`
    expect(isAvatarLoaded(newest)).toBe(true)
    expect(isAvatarLoaded(oldest)).toBe(false)
  })
})

describe('lineAuthor avatar fallback', () => {
  test('inherits live author avatar when persona carries only style/color with no explicit persona avatar', () => {
    const res = lineAuthor(
      { author: 'm1', name: 'Ayk', persona: { id: 'default', name: 'Ayk', color: '#E8C15A' } },
      (id) => (id === 'm1' ? 'https://new.rooftop.gg/home/files/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' : undefined),
      (av) => (av ? `https://hub.rooftop.gg/files/${av}` : undefined),
    )
    expect(res.name).toBe('Ayk')
    expect(res.picture).toBe('https://new.rooftop.gg/home/files/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
  })

  test('preserves explicit persona avatar when present', () => {
    const res = lineAuthor(
      { author: 'm1', name: 'Ayk', persona: { id: 'alt-1', name: 'Kael', avatar: 'preset:17' } },
      () => 'https://new.rooftop.gg/home/files/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      (av) => (av === 'preset:17' ? 'assets/avatars/17.webp' : undefined),
    )
    expect(res.name).toBe('Kael')
    expect(res.picture).toBe('assets/avatars/17.webp')
  })

  test('never leaks real account avatar onto an RP alt persona with no explicit avatar', () => {
    const res = lineAuthor(
      { author: 'm1', name: 'Ayk', persona: { id: 'alt-1', name: 'Kael' } },
      () => 'https://new.rooftop.gg/home/files/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      (av) => (av ? `https://hub.rooftop.gg/files/${av}` : undefined),
    )
    expect(res.name).toBe('Kael')
    expect(res.picture).toBeUndefined()
  })
})
