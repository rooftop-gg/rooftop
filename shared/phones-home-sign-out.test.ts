import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8')

/** Between the answer and the first thing written, the account is looked at again. */
function guarded(body: string, asked: string, guard: string, write: string) {
  const ask = body.indexOf(asked)
  const look = body.indexOf(guard)
  expect(ask).toBeGreaterThan(-1)
  expect(look).toBeGreaterThan(ask)
  expect(body.indexOf(write, ask)).toBeGreaterThan(look)
}

test('a catch-up answered after signing out is not written for the next account', () => {
  const vm = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt')
  for (const asked of ['private suspend fun refreshCatchup()', 'fun refreshCatchupForServer(']) {
    guarded(vm.split(asked)[1]!, 'http.fetchCatchupOrNull(', 'if (cacheEpoch.get() != epoch || leavingAccount) return', '_ui.update')
  }
  const app = read('clients/ios/App/RooftopApp/Sources/RooftopApp/State/AppModel.swift')
  guarded(app.split('public func refreshCatchup(')[1]!, 'api.fetchCatchup(', 'guard mine == signOuts else { return }', 'catchup = ')
  expect(app.split('internal func resetInMemoryAccountState(')[1]!.slice(0, 80)).toContain('signOuts += 1')
})
