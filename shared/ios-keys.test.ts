import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const read = (path: string): string => readFileSync(join(resolve(import.meta.dir, '..'), path), 'utf8')
const APP = 'clients/ios/App/RooftopApp/Sources/RooftopApp/'
const between = (text: string, from: string, to: string): string => text.split(from)[1]!.split(to)[0]!

test('the iPhone makes a key for its encryption state only when the Keychain says there is none', () => {
  const model = read(`${APP}State/AppModel.swift`)
  const door = between(model, 'func e2eeStorageKeyB64(', '\n    }\n')
  expect(door.indexOf('classifyE2eeKeychainRead(found.data, status: found.status) { return known }')).toBeGreaterThan(0)
  expect(door.indexOf('classifyE2eeKeychainRead')).toBeLessThan(door.indexOf('SecRandomCopyBytes'))
  const read_ = between(model, 'static func classifyE2eeKeychainRead(', '\n    }\n')
  expect(read_.match(/return nil/g)).toHaveLength(1)
  expect(read_).toContain('case errSecItemNotFound: return nil')
})
