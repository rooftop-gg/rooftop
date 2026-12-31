import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  classifyInviteCopyLink,
  createInviteFunnelTracker,
  INVITE_FUNNEL_TTL_MS,
  inviteTargetKey,
  type InviteFunnelStorage,
} from './invite-funnel'

const ROOT = join(import.meta.dir, '..')

function memoryStorage(initial: Record<string, string> = {}): InviteFunnelStorage {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v) },
    removeItem: (k) => { map.delete(k) },
  }
}

describe('invite funnel classification & session attribution (2A)', () => {
  test('classifyInviteCopyLink distinguishes friend, room, and server links across web, custom scheme, and self-host', () => {
    expect(classifyInviteCopyLink('https://rooftop.gg/i/@Ayk')).toBe('copied_friend')
    expect(classifyInviteCopyLink('https://rooftop.gg/i/%40Rossinni')).toBe('copied_friend')
    expect(classifyInviteCopyLink('https://rooftop.gg/i/t4#i=abc&r=voice1')).toBe('copied_room')
    expect(classifyInviteCopyLink('https://rooftop.gg/i/t4?r=voice1')).toBe('copied_room')
    expect(classifyInviteCopyLink('rooftop://rooftop.gg/i/t4#i=abc&r=voice1&rk=secret')).toBe('copied_room')
    expect(classifyInviteCopyLink('https://rooftop.gg/i/t4#abc')).toBe('copied_server')
    expect(classifyInviteCopyLink('https://rooftop.gg/i/t4')).toBe('copied_server')
    expect(classifyInviteCopyLink('https://rooftop.gg/i/central-legend.ap#secret')).toBe('copied_server')
    expect(inviteTargetKey('https://rooftop.gg/i/central-legend.ap#secret')).toBe('server:central-legend.ap')
    expect(classifyInviteCopyLink('https://chat.example.org/join?lang=fr#i=key123')).toBe('copied_server')
    expect(classifyInviteCopyLink('')).toBe('copied_server')
  })

  test('tracks opened -> signup -> joined_server -> joined_voice once, survives reload, ignores other servers, and expires after TTL', () => {
    let clock = 1_700_000_000_000
    const store = memoryStorage()
    const firstTab = createInviteFunnelTracker(store, () => clock)

    // Without an opened invite, signup / server / voice never misattribute.
    expect(firstTab.recordSignup()).toBe(false)
    expect(firstTab.recordJoinedServer('https://t4.rooftop.gg')).toBe(false)
    expect(firstTab.recordJoinedVoice('https://t4.rooftop.gg')).toBe(false)

    // Opening the invite fires once and deduplicates reloads for the same target.
    expect(firstTab.recordOpened('https://rooftop.gg/i/t4#secret', 'server', 'https://t4.rooftop.gg')).toBe(true)
    expect(firstTab.recordOpened('https://rooftop.gg/i/t4#secret', 'server', 'https://t4.rooftop.gg')).toBe(false)

    // Simulating a page reload reads persisted session state and still attributes signup + join once.
    const reloaded = createInviteFunnelTracker(store, () => clock)
    expect(reloaded.recordOpened('https://rooftop.gg/i/t4#secret', 'server', 'https://t4.rooftop.gg')).toBe(false)
    expect(reloaded.recordSignup()).toBe(true)
    expect(reloaded.recordSignup()).toBe(false)

    // Joining the Hub or an unrelated server must NOT satisfy the invited server step.
    expect(reloaded.recordJoinedServer('https://hub.rooftop.gg')).toBe(false)
    expect(reloaded.recordJoinedVoice('https://hub.rooftop.gg')).toBe(false)

    // Joining the invited server and its voice channel fires once each (case-insensitive origin).
    expect(reloaded.recordJoinedServer('https://T4.ROOFTOP.GG/')).toBe(true)
    expect(reloaded.recordJoinedServer('https://t4.rooftop.gg')).toBe(false)
    expect(reloaded.recordJoinedVoice('https://t4.rooftop.gg')).toBe(true)
    expect(reloaded.recordJoinedVoice('https://t4.rooftop.gg')).toBe(false)

    // After TTL expires, stale funnel state clears automatically.
    const expired = createInviteFunnelTracker(store, () => clock + INVITE_FUNNEL_TTL_MS + 1)
    expect(expired.peek()).toBeNull()
    expect(expired.recordOpened('https://rooftop.gg/i/t4#secret', 'server', 'https://t4.rooftop.gg')).toBe(true)
  })

  test('fails safely in memory when storage throws (private browsing / quota error)', () => {
    const broken: InviteFunnelStorage = {
      getItem: () => { throw new Error('denied') },
      setItem: () => { throw new Error('quota') },
      removeItem: () => { throw new Error('denied') },
    }
    const tracker = createInviteFunnelTracker(broken, () => 1_700_000_000_000)
    expect(tracker.recordOpened('https://rooftop.gg/i/@Ayk', 'friend')).toBe(true)
    expect(tracker.recordOpened('https://rooftop.gg/i/@Ayk', 'friend')).toBe(false)
    expect(tracker.recordSignup()).toBe(true)
    expect(tracker.recordJoinedServer('https://t4.rooftop.gg')).toBe(false)
  })
})

describe('empty-server copy removes guest-without-account promise across all 11 locales (1B)', () => {
  const NEW_KEY = 'Nobody else here. Send the link: your friends join from Rooftop or their browser.'
  const FORBIDDEN_PATTERNS = [
    /just a first name/i,
    /juste un pr[ée]nom/i,
    /nur mit vornamen/i,
    /solo un nombre/i,
    /s[óo] com um nome/i,
    /名前だけ/,
    /只需填个名字/,
    /只填名字/,
    /باسم أول/,
  ]

  test('clients/web/words.ts FR and EN aloneLine make no guest/first-name promise', () => {
    const words = readFileSync(join(ROOT, 'clients/web/words.ts'), 'utf8')
    const aloneLines = words.match(/aloneLine:\s*'[^']*'/g) ?? []
    expect(aloneLines.length).toBe(2)
    for (const line of aloneLines) {
      for (const bad of FORBIDDEN_PATTERNS) {
        expect(bad.test(line)).toBe(false)
      }
    }
    expect(words).toContain(NEW_KEY)
  })

  test('all 9 shared/lang/*.json locale packs translate the updated aloneLine cleanly with zero guest promise', () => {
    const locales = ['ar', 'de', 'es', 'es-419', 'ja', 'pt', 'pt-PT', 'zh-CN', 'zh-TW']
    for (const loc of locales) {
      const json = JSON.parse(readFileSync(join(ROOT, 'shared/lang', `${loc}.json`), 'utf8')) as Record<string, string>
      expect(typeof json[NEW_KEY]).toBe('string')
      expect(json[NEW_KEY]!.trim().length).toBeGreaterThan(10)
      for (const bad of FORBIDDEN_PATTERNS) {
        expect(bad.test(json[NEW_KEY]!)).toBe(false)
      }
      // Old misleading key must be gone.
      expect(json['Nobody else here. Send the link: your friends come in from Rooftop, or from a browser with just a first name.']).toBeUndefined()
    }
  })
})

describe('Add Server modal no longer steals focus into server name field (4A)', () => {
  test('Web and Native desktop leave the 1-click voice launcher unobstructed on modal open', () => {
    const webModal = readFileSync(join(ROOT, 'clients/web/app/spaces/add-space.ts'), 'utf8')
    expect(webModal).not.toMatch(/^\s*nameInput\.focus\(\)\s*$/m)

    const nativeAdd = readFileSync(join(ROOT, 'clients/desktop/src/ui/app/spaces/add_server.rs'), 'utf8')
    const resetBlock = nativeAdd.slice(
      nativeAdd.indexOf('fn reset_add_server'),
      nativeAdd.indexOf('fn say_add_server_error'),
    )
    expect(resetBlock).not.toContain('space_name_input.focus_handle')
  })
})
