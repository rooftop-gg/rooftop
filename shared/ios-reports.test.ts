import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const read = (path: string): string => readFileSync(join(resolve(import.meta.dir, '..'), path), 'utf8')
const APP = 'clients/ios/App/RooftopApp/Sources/RooftopApp/'
const between = (text: string, from: string, to: string): string => text.split(from)[1]!.split(to)[0]!

test('sound refused in the background because another call holds it waits for the app to come back', () => {
  const door = between(read(`${APP}Core/CallKitManager.swift`), 'static func isBackgroundAudioActivationBlocked(', '\n    }\n')
  for (const code of ['cannotStartPlaying', 'insufficientPriority']) expect(door).toContain(`AVAudioSession.ErrorCode.${code}.rawValue`)
})

test('unit tests of the iPhone app report nothing', () => {
  const api = read(`${APP}Core/RooftopAPI.swift`)
  expect(between(api, 'private static func postErrorReport(', '\n    }\n')).toContain('guard runsInApp,')
  expect(between(api, 'func reportAudioIncident(', '\n    }\n')).toContain('guard Self.runsInApp,')
})

test('a report of the iPhone gives its error before what was going on: two of them are told apart by how they begin', () => {
  const scrubber = read(`${APP}Core/ErrorReporter.swift`)
  expect(between(scrubber, 'public static func describeError(', '\n    }\n')).toContain('[context, base, state]')
  // What comes first is a fixed word: a state in it would push the error out of the beginning.
  for (const file of ['Core/CallKitManager.swift', 'State/AppModel.swift']) {
    expect(read(APP + file).match(/context: "(report_incoming|voip_active|init_home_engine|init_place_engine) /g)).toBeNull()
  }
  expect(read(`${APP}Core/CallKitManager.swift`)).toContain('context: "report_incoming", state: state)')
})
