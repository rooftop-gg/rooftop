import { describe, expect, test } from 'bun:test'
import { isNewerWebVersion, parseWebVersion, webVersionUrl } from './web-update'

describe('web stale-tab version check', () => {
  test('parses valid version payloads and rejects malformed input', () => {
    expect(parseWebVersion({ version: '3984.0.0' })).toBe('3984.0.0')
    expect(parseWebVersion({ version: ' 3985 ' })).toBe('3985')
    expect(parseWebVersion({ version: 'dev' })).toBeNull()
    expect(parseWebVersion({ version: '' })).toBeNull()
    expect(parseWebVersion(null)).toBeNull()
    expect(parseWebVersion('3984')).toBeNull()
  })

  test('compares integer and semver versions accurately', () => {
    expect(isNewerWebVersion('3985.0.0', '3984.0.0')).toBe(true)
    expect(isNewerWebVersion('3985', '3984.0.0')).toBe(true)
    expect(isNewerWebVersion('3984.0.0', '3984.0.0')).toBe(false)
    expect(isNewerWebVersion('3983.0.0', '3984.0.0')).toBe(false)
    expect(isNewerWebVersion('3985.0.0', 'dev')).toBe(false)
    expect(isNewerWebVersion(null, '3984.0.0')).toBe(false)
  })

  test('scopes automatic checks to rooftop.gg hosts unless overridden', () => {
    expect(webVersionUrl('rooftop.gg')).toBe('/app/version.json')
    expect(webVersionUrl('hub.rooftop.gg')).toBe('/app/version.json')
    expect(webVersionUrl('localhost')).toBeNull()
    expect(webVersionUrl('chat.example.com')).toBeNull()
    expect(webVersionUrl('localhost', '/custom-version.json')).toBe('/custom-version.json')
  })
})
