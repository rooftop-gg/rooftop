import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const read = (path: string): string => readFileSync(join(resolve(import.meta.dir, '..'), path), 'utf8').replace(/(\d)_(?=\d)/g, '$1')

// A camera at 720p goes out the same from every app.
test('the camera qualities of the phones are those of the web', () => {
  const ios = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Core/CameraQuality.swift')
  const android = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/voice/CameraQuality.kt')
  // Read, not imported: the server checks this folder without the types of a browser.
  const table = /CAM_PRESETS[^=]*= \{([\s\S]*?)\n\}/.exec(read('clients/web/runtime/voice/camera.ts'))?.[1] ?? ''
  const web = [...table.matchAll(/'?(\w+)'?: \{ width: (\d+), height: (\d+), fps: (\d+), bitrate: (\d+)/g)]
  expect(web.length).toBe(3)
  for (const [, wire, width, height, fps, bitrate] of web) {
    const name = new RegExp(`case (\\w+) = "${wire}"`).exec(ios)?.[1]
    expect(ios).toContain(`case .${name}: return (${width}, ${height}, ${fps}, ${bitrate})`)
    expect(android).toContain(`("${wire}", VideoCaptureParameter(${width}, ${height}, ${fps}), VideoEncoding(${bitrate}, ${fps}))`)
  }
})
