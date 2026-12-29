// Mobile screen sharing invariants (restored 2026-12-28):
// - Both Android (MediaProjection via CallService) and iOS (iOS 27+ ScreenCaptureKit) support screen sharing.
// - Android keeps AD_ID and LiveKit's duplicate ScreenCaptureService removed from the merged manifest.
// - shared/parity.json reflects full mobile parity on dock.screen_share.
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const root = new URL('..', import.meta.url).pathname
const read = (path: string) => readFileSync(root + path, 'utf8')

test('both phone apps wire mobile screen sharing', () => {
  expect(read('clients/android/app/src/main/java/gg/rooftop/Rooftop/voice/ScreenShare.kt')).toContain('MediaProjection')
  expect(read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/RooftopApp.kt')).toContain('createScreenCaptureIntent')
  expect(read('clients/ios/App/RooftopApp/Sources/RooftopApp/Core/VoiceEngine.swift')).toContain('setScreenShare(enabled:')
  const plist = read('clients/ios/App/App/Info.plist')
  expect(plist).toContain('NSScreenCaptureUsageDescription')
  expect(plist).toContain('<string>screen-capture</string>')
})

test('Android manifest declares CallService mediaProjection while keeping policy removals intact', () => {
  const manifest = read('clients/android/app/src/main/AndroidManifest.xml')
  expect(manifest).toMatch(/android:foregroundServiceType="[^"]*mediaProjection[^"]*"/)
  expect(manifest).toMatch(/<uses-permission android:name="android\.permission\.FOREGROUND_SERVICE_MEDIA_PROJECTION"\s*\/>/)
  expect(manifest).toMatch(/AD_ID" tools:node="remove"/)
  expect(manifest).toMatch(/ScreenCaptureService"[\s\S]*?tools:node="remove"/)
})

test('parity.json marks dock.screen_share enabled on iOS and Android', () => {
  const list = JSON.parse(read('shared/parity.json'))
  const share = Object.values(list).flat().find((one) => (one as { id?: string } | null)?.id === 'dock.screen_share') as {
    ios: boolean
    android: boolean
  }
  expect([share.ios, share.android]).toEqual([true, true])
})
