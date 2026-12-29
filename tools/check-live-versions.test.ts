import { expect, test } from 'bun:test'
import {
  detectFixClaim,
  extractClaimedVersions,
  fetchLiveVersions,
  normalizePlatforms,
  parseDesktopYamlVersion,
  parseItunesVersion,
  parsePlayStoreVersion,
  parseWebVersion,
  verifyReplyAgainstLive,
  verifyVersionAgainstLive,
} from './check-live-versions.mjs'

test('parsers extract live versions from App Store, Google Play, desktop YAML, and Web JSON', () => {
  expect(parseItunesVersion({ results: [{ version: '2792' }] })).toBe(2792)
  expect(parseItunesVersion('{"results":[]}')).toBeNull()

  const playSnippet =
    'x6"]],"You can request that data be deleted"]],1],"141":[[["2843"]],[[[36]],[[[24,"7.0"]]]]],"145":[null,[null,"Rooftop 2843"]]'
  expect(parsePlayStoreVersion(playSnippet)).toBe(2843)
  expect(parsePlayStoreVersion('<html>no version</html>')).toBeNull()

  expect(parseDesktopYamlVersion('version: 2855.0.0\nfiles:\n  - url: rooftop-2855.0.0-windows-setup.exe\n')).toBe(2855)
  expect(parseWebVersion('{"version":"2845.0.0"}')).toBe(2845)
})

test('extractClaimedVersions detects Rooftop build numbers while ignoring years, dates, units, semver, and counts', () => {
  expect(extractClaimedVersions('Corrigé dans la 2843, mets à jour sur le store')).toEqual([2843])
  expect(extractClaimedVersions('Tu es en 2780, la 2843 native est dispo sur Google Play')).toEqual([2780, 2843])
  expect(extractClaimedVersions('Fixed in v2855.0.0 on Windows')).toEqual([2855])
  expect(extractClaimedVersions('2843 is live now')).toEqual([2843])

  // Non-versions must never trigger false positives
  expect(extractClaimedVersions('En 2026 on sortira ça, merci pour les 3000 messages et 1500ms de ping')).toEqual([])
  expect(extractClaimedVersions('Test du 2026-12-22 avec 2048px et 10 min en vocal avant 2027')).toEqual([])
  expect(extractClaimedVersions('Fixed in v1.9.3 and v2.4.1')).toEqual([])
})

test('verifyVersionAgainstLive blocks unreleased store versions and fails closed when store lookup fails', () => {
  const live = { ios: 2792, android: 2843, windows: 2855, mac: 2855, linux: 2855, web: 2845 }

  // Regression: iOS 2843 waiting for Apple review while App Store live is 2792
  const iosUnreleased = verifyVersionAgainstLive({ version: 2843, platforms: ['ios'], live })
  expect(iosUnreleased.ok).toBe(false)
  expect(iosUnreleased.errors[0]).toContain('2843 is NOT live yet on iOS (App Store)')
  expect(iosUnreleased.errors[0]).toContain('2792')

  // Regression: Android 2845 desktop/notes version while Google Play live is 2843
  const androidUnreleased = verifyVersionAgainstLive({ version: 2845, platforms: ['android'], live })
  expect(androidUnreleased.ok).toBe(false)
  expect(androidUnreleased.errors[0]).toContain('Android (Google Play)')
  expect(androidUnreleased.errors[0]).toContain('2843')

  // Passing live versions
  expect(verifyVersionAgainstLive({ version: 2792, platforms: ['ios'], live }).ok).toBe(true)
  expect(verifyVersionAgainstLive({ version: 2843, platforms: ['android'], live }).ok).toBe(true)
  expect(verifyVersionAgainstLive({ version: 2855, platforms: ['desktop'], live }).ok).toBe(true)

  // Fail-closed when store cannot be read
  const unreachable = verifyVersionAgainstLive({
    version: 2843,
    platforms: ['android'],
    live: { android: null },
    fetchErrors: { android: 'HTTP 503' },
  })
  expect(unreachable.ok).toBe(false)
  expect(unreachable.errors[0]).toContain('Cannot verify live downloadable version')
})

test('verifyReplyAgainstLive blocks misleading mobile fix replies and allows valid or non-fix replies', () => {
  const live = { ios: 2792, android: 2843, windows: 2855, mac: 2855, linux: 2855, web: 2845 }

  // Blocked: iOS reply claiming 2843 before Apple approves it
  const badIos = verifyReplyAgainstLive({
    text: 'Corrigé en 2843, mets à jour depuis l App Store !',
    platforms: ['ios'],
    live,
    isClosing: true,
  })
  expect(badIos.ok).toBe(false)

  // Blocked: mobile closing fix claim without any exact version number
  const missingVer = verifyReplyAgainstLive({
    text: 'C est corrigé, mets à jour ton app sur le store !',
    platforms: ['mobile'],
    live,
    isClosing: true,
  })
  expect(missingVer.ok).toBe(false)
  expect(missingVer.errors[0]).toContain('exact version number')

  // Allowed: valid live Android version mentioning old 2780 -> live 2843
  const okAndroid = verifyReplyAgainstLive({
    text: 'Tu es encore sur 2780, la 2843 native est dispo sur Google Play, dis-nous si c est bon.',
    platforms: ['android'],
    live,
    isClosing: false,
  })
  expect(okAndroid.ok).toBe(true)

  // Allowed neighboring case: simple question without fix claim
  const okQuestion = verifyReplyAgainstLive({
    text: 'Merci pour ton retour, tu es sur quel téléphone en 2026 ?',
    platforms: ['ios'],
    live,
    isClosing: false,
  })
  expect(okQuestion.ok).toBe(true)
  expect(detectFixClaim('Merci pour ton retour, tu es sur quel téléphone ?')).toBe(false)
  expect(normalizePlatforms(['mobile', 'pc'])).toEqual(['ios', 'android', 'windows', 'mac', 'linux'])
})

test('fetchLiveVersions reads mocked endpoints in parallel and reports errors cleanly', async () => {
  const mockFetch = async (url) => {
    if (String(url).includes('itunes.apple.com')) return new Response(JSON.stringify({ results: [{ version: '2792' }] }))
    if (String(url).includes('play.google.com')) return new Response('"141":[[["2843"]],[[[36]]]]')
    if (String(url).includes('latest.yml')) return new Response('version: 2855.0.0\n')
    if (String(url).includes('version.json')) return new Response('{"version":"2845.0.0"}')
    return new Response('err', { status: 503 })
  }
  const res = await fetchLiveVersions({
    fetchImpl: mockFetch,
    platforms: ['ios', 'android', 'windows', 'web', 'mac'],
    now: 12345,
  })
  expect(res.versions).toEqual({ ios: 2792, android: 2843, windows: 2855, web: 2845, mac: null })
  expect(res.errors.mac).toContain('HTTP 503')
})
