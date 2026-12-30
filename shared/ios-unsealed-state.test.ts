import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const read = (path: string): string => readFileSync(join(resolve(import.meta.dir, '..'), path), 'utf8')
const APP = 'clients/ios/App/RooftopApp/Sources/RooftopApp/'
const storage = read(`${APP}Core/E2eeStorage.swift`)
const between = (text: string, from: string, to = '\n    }\n'): string => text.split(from)[1]!.split(to)[0]!

test('the iPhone sets aside only a state of the first form, of this server and person', () => {
  const form = between(storage, 'static func isUnsealed(')
  expect(form).toContain('state.v == 1 && frame["sealed"] == nil && state.origin == plainOrigin(origin) && state.owner_id == ownerID')
  const move = between(storage, 'static func setUnsealedStateAside(')
  expect(move).toContain('isUnsealed(data, origin: origin, ownerID: ownerID) else { return false }')
  // Out of the backups first, then renamed; nothing erased, written or copied.
  expect(move.indexOf('try file.setResourceValues(kept)')).toBeGreaterThan(0)
  expect(move.indexOf('try file.setResourceValues(kept)')).toBeLessThan(move.indexOf('try files.moveItem('))
  expect(move).not.toMatch(/removeItem|copyItem|replaceItem|\.write\(/)
})

test('both engines of the iPhone look for one once the key is there, just before they open', () => {
  const model = read(`${APP}State/AppModel.swift`)
  for (const [door, engine] of [['private func initHomeE2ee(', 'homeE2ee = try E2eeEngine('], ['private func initPlaceE2ee(', 'placeE2ee = try E2eeEngine(']] as const) {
    const body = between(model, door)
    const at = ['case .ready(let key):', 'E2eeStorage.setUnsealedStateAside(', engine].map((one) => body.indexOf(one))
    expect(at[0]).toBeGreaterThan(0)
    expect(at).toEqual([...at].sort((a, b) => a - b))
  }
})

test('the iPhone names a state as the engine does', () => {
  const engine = between(read('clients/desktop/crates/rooftop-crypto/src/mobile_engine.rs'), 'fn partition_hash(', '\n}\n')
  const label = /h\.update\(b"(rooftop-[^"]+)"\)/.exec(engine)![1]!
  expect(storage).toContain(`"${label}\\(clean.utf8.count):\\(clean):\\(ownerID.utf8.count):\\(ownerID)"`)
  // The name both phones expect in their tests.
  const told = `${label}22:https://hub.rooftop.gg:6:acc-42`
  const name = `e2ee-${createHash('sha256').update(told).digest('hex').slice(0, 32)}.json`
  expect(read('clients/ios/App/RooftopApp/Tests/RooftopAppTests/E2eeStorageTests.swift')).toContain(name)
  expect(read('clients/android/app/src/test/java/gg/rooftop/Rooftop/E2eeInitRecoveryTest.kt')).toContain(name)
})
