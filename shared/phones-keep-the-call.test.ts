import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const model = readFileSync(join(resolve(import.meta.dir, '..'), 'clients/ios/App/RooftopApp/Sources/RooftopApp/State/AppModel.swift'), 'utf8')

test("the iPhone puts a server on screen by one door, which keeps the call's connection", () => {
  const door = model.split('private func show(serverURL')[1]!.split('\n    }\n')[0]!
  expect(door).toContain('placeSocket.parkVoiceConnection()')
  // Anywhere else, the address on screen only changes back to nothing or as the app starts.
  const lines = model.split('\n')
  const connects = lines.flatMap((line, i) => (line.includes('placeSocket.connect(serverURL') ? [lines.slice(Math.max(0, i - 4), i).join('\n')] : []))
  expect(connects.length).toBeGreaterThan(1)
  for (const before of connects) expect(before).toContain('show(serverURL')
})

test('a phone call that holds ours stops the soundbox of the iPhone', () => {
  const box = readFileSync(join(resolve(import.meta.dir, '..'), 'clients/ios/App/RooftopApp/Sources/RooftopApp/State/SoundboxModel.swift'), 'utf8')
  expect(box).toMatch(/callKit\.\$isHeld\.sink \{[^\n]*if held \{ self\?\.player\.stopAll\(\) \}/)
  // Nor does one start while it is held.
  expect(box).toContain('app.callKit.isAudioReady && !app.callKit.isHeld')
})

test('on Android, a wizz or a sound of a private call leaves now or is said not sent, never kept for later', () => {
  const socket = readFileSync(join(resolve(import.meta.dir, '..'), 'clients/android/app/src/main/java/gg/rooftop/Rooftop/core/net/HomeSocket.kt'), 'utf8')
  expect(socket).toMatch(/fun wizz\(to: String\): Boolean = sendLive\(/)
  expect(socket).toMatch(/fun sendCallSound\(to: String, sound: PlayedSound\): Boolean = sendLive\(/)
  // The door both take keeps nothing: it writes to the open line, or answers false.
  expect(socket).toContain('fun sendLive(payload: JsonObject): Boolean = sendNow(socket, _connected.value, payload)')
  expect(socket).toMatch(/fun sendNow\(ws: WebSocket\?, connected: Boolean, payload: JsonObject\): Boolean =\s+ws != null && connected && runCatching \{ ws\.send\(payload\.toString\(\)\) \}\.getOrDefault\(false\)\n/)
})

test('on Android, a passing message keeps the button it was given', () => {
  const app = readFileSync(join(resolve(import.meta.dir, '..'), 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/RooftopApp.kt'), 'utf8')
  const host = app.split('private fun RooftopSnackbarHost(')[1]!.split('\n}\n')[0]!
  expect(host).toContain('data.visuals.actionLabel')
  expect(host).toContain('data::performAction')
})

test('a phone call that holds ours stops the video watched together on Android too', () => {
  const stage = readFileSync(join(resolve(import.meta.dir, '..'), 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/watch/WatchStage.kt'), 'utf8')
  expect(stage).toContain('if (view.phoneHeld) player.hidden()')
  expect(stage).toContain('ON_START && !view.phoneHeld) player.shown()')
})

test('on Android, every window of the call closes when another call rings', () => {
  const ui = join(resolve(import.meta.dir, '..'), 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui')
  const screen = readFileSync(join(ui, 'screens/VoiceRoomScreen.kt'), 'utf8')
  const rings = screen.split('LaunchedEffect(ringing) {')[1]!.split('\n    }\n')[0]!
  const windows = [...screen.split('\n@Composable\nprivate fun FullscreenVideoDialog')[0]!.matchAll(/var (show\w+) by remember/g)].map((found) => found[1]!)
  expect(windows.length).toBeGreaterThan(3)
  for (const one of windows) expect(rings).toContain(`${one} = false`)
  expect(rings).toContain('fullscreenFeedKey = null')
  expect(readFileSync(join(ui, 'components/CallToolsMenu.kt'), 'utf8')).toContain('if (ringing) open = false')
})

test('on the iPhone, no way into a room where one already is joins it again', () => {
  // The widget has no door of its own.
  const widget = model.split('case "voice":')[1]!.split('case "dm":')[0]!
  expect(widget).toMatch(/joinVoice\(\s*slug: slug[^)]*(\([^)]*\)[^)]*)*forceMuted: true/)
  expect(widget).not.toContain('voice.join(')
  for (const door of ['func joinVoice(slug', 'public func joinVoiceChannel(']) {
    const body = model.split(door)[1]!.split('\n    }\n')[0]!
    expect(body.indexOf('isInRoom(')).toBeGreaterThan(0)
    expect(body.indexOf('isInRoom(')).toBeLessThan(body.indexOf('voice.join('))
  }
})

test('on the iPhone, a room made from the home does not take one out of a call answered meanwhile', () => {
  const home = readFileSync(join(resolve(import.meta.dir, '..'), 'clients/ios/App/RooftopApp/Sources/RooftopApp/State/HomeActions.swift'), 'utf8')
  expect(home.split('func makeRoom(')[1]).toMatch(/let during = voice\.session\?\.startedAt[\s\S]*await create\(draft\)[\s\S]*startedAt == during else \{ return \}[\s\S]*joinVoice\(/)
  expect(model.split('func launchQuickVoice()')[1]!.split('\n    }\n')[0]).toMatch(/let during[\s\S]*await makeServer[\s\S]*startedAt == during \{ openFirstVoice/)
})
