import { describe, expect, test } from 'bun:test'
import { formatRoute, isAppSpaPath, parseRoute } from '../../shared/routes'

describe('app routes', () => {
  test('round-trips rooms, messages, settings, and servers', () => {
    expect(parseRoute('/app')).toEqual({ kind: 'rooms' })
    expect(parseRoute('/app/')).toEqual({ kind: 'rooms' })
    expect(formatRoute({ kind: 'rooms' })).toBe('/app/')

    expect(parseRoute('/app/rooms/salon-1')).toEqual({ kind: 'rooms', roomId: 'salon-1' })
    expect(formatRoute({ kind: 'rooms', roomId: 'salon-1' })).toBe('/app/rooms/salon-1')

    expect(parseRoute('/app/messages')).toEqual({ kind: 'messages' })
    expect(formatRoute({ kind: 'messages' })).toBe('/app/messages')

    expect(parseRoute('/app/messages/@Alice')).toEqual({ kind: 'messages', handle: 'Alice' })
    expect(formatRoute({ kind: 'messages', handle: 'Alice' })).toBe('/app/messages/@Alice')

    expect(parseRoute('/app/messages/group/abc-123')).toEqual({ kind: 'messages', groupId: 'abc-123' })
    expect(formatRoute({ kind: 'messages', groupId: 'abc-123' })).toBe('/app/messages/group/abc-123')

    expect(parseRoute('/app/settings')).toEqual({ kind: 'settings', section: 'profile' })
    expect(parseRoute('/app/settings/agent')).toEqual({ kind: 'settings', section: 'agent' })
    expect(parseRoute('/app/settings/appearance')).toEqual({ kind: 'settings', section: 'prefs' })
    expect(parseRoute('/app/settings/prefs')).toEqual({ kind: 'settings', section: 'prefs' })
    expect(formatRoute({ kind: 'settings', section: 'prefs' })).toBe('/app/settings/appearance')
    expect(formatRoute({ kind: 'settings', section: 'agent' })).toBe('/app/settings/agent')

    expect(parseRoute('/app/s/squad')).toEqual({ kind: 'server', slug: 'squad', base: 'https://squad.rooftop.gg' })
    expect(parseRoute('/app/s/squad/lobby')).toEqual({ kind: 'server', slug: 'squad', base: 'https://squad.rooftop.gg', roomId: 'lobby' })
    expect(parseRoute('/app/s/central-legend.ap')).toEqual({ kind: 'server', slug: 'central-legend.ap', base: 'https://central-legend.ap.rooftop.gg' })
    expect(parseRoute('/app/s/central-legend.ap/lobby')).toEqual({ kind: 'server', slug: 'central-legend.ap', base: 'https://central-legend.ap.rooftop.gg', roomId: 'lobby' })
    expect(formatRoute({ kind: 'server', slug: 'squad', base: 'https://squad.rooftop.gg', roomId: 'lobby' })).toBe('/app/s/squad/lobby')
  })

  test('ignores invite links and non-app paths', () => {
    expect(parseRoute('/i/squad')).toBeNull()
    expect(parseRoute('/i/@Alice')).toBeNull()
    expect(parseRoute('/')).toBeNull()
  })

  test('distinguishes SPA routes from static assets', () => {
    expect(isAppSpaPath('/app/')).toBe(false)
    expect(isAppSpaPath('/app/assets/index-abc.js')).toBe(false)
    expect(isAppSpaPath('/app/icon.png')).toBe(false)
    expect(isAppSpaPath('/app/version.json')).toBe(false)
    expect(isAppSpaPath('/app/settings/agent')).toBe(true)
    expect(isAppSpaPath('/app/messages/@alex.dev')).toBe(true)
    expect(isAppSpaPath('/app/messages/group/g1')).toBe(true)
    expect(isAppSpaPath('/app/s/hub/room1')).toBe(true)
    expect(isAppSpaPath('/app/s/central-legend.ap')).toBe(true)
    expect(isAppSpaPath('/app/s/central-legend.ap/room1')).toBe(true)
  })
})
