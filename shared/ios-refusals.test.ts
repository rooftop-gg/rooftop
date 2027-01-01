import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const read = (path: string): string => readFileSync(join(resolve(import.meta.dir, '..'), path), 'utf8')
const APP = 'clients/ios/App/RooftopApp/Sources/RooftopApp/'
const between = (text: string, from: string, to: string): string => text.split(from)[1]!.split(to)[0]!

test('the iPhone says a refusal with the words of the web, never the raw code', () => {
  const swift = read(`${APP}Core/PlaceRefusal.swift`)
  const words = read('clients/web/words.ts')
  const table = read(`${APP}Theme/L10n.swift`)
  const said = [...words.matchAll(/^ {2}refused: \{(.*)\}/gm)].map((line) => new Map([...line[1]!.matchAll(/(\w+): '((?:[^'\\]|\\.)*)'/g)].map((m) => [m[1]!, m[2]!.replaceAll("\\'", "'")])))
  const [fr, en] = said as [Map<string, string>, Map<string, string>]
  const refusals = [...between(read('shared/protocol.ts'), 'export type Refusal = ', '\n').matchAll(/'(\w+)'/g)].map((m) => m[1]!)
  expect(refusals.length).toBeGreaterThan(8)
  for (const code of refusals) {
    const line = new RegExp(`case "${code}": return l10n\\.t\\("([^"]+)", "([^"]+)"\\)`).exec(swift)
    expect([code, line !== null]).toEqual([code, true])
    // The phone already had words of its own for the password.
    if (code !== 'password') expect([line![1], line![2]]).toEqual([fr.get(code), en.get(code)])
    expect(table).toContain(`"${line![2]}": .init(`)
  }
  expect(read(`${APP}State/AppModel.swift`)).toContain('PlaceRefusal.text(lower, l10n: l10n) ?? l10n.t("Connexion refusée par le serveur.", "Connection refused by server.")')
  expect(table).toContain('"Connection refused by server.": .init(')
})

test('a pass turned away is thrown out and asked again a few times, then the refusal is told', () => {
  const loop = between(read(`${APP}Core/PlaceSocket.swift`), 'private func runConnection(', 'private func handleFrame(')
  expect(loop).toMatch(/!welcomed, PlaceRefusal\.isIdentity\(data\), let pace = newPasses\.next\(\) \{\s+api\.store\.invalidatePass\(/)
  expect(loop).toContain('pause(tries: newPassIn ?? tries)')
  expect(loop).toContain('newPasses.over()')
  expect(read(`${APP}Core/PlaceRefusal.swift`)).toContain('guard asked < Self.paces.count else { return nil }')
})
