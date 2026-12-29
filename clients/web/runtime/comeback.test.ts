import { expect, test } from 'bun:test'
import { comeBackIn, whenBack } from './comeback'

test('a server back from an update is found within about a second, and within 5 s after a long one', () => {
  for (const chance of [0, 0.5, 1]) {
    let at = 0
    for (let tries = 0; at < 60_000; tries += 1) {
      const wait = comeBackIn(tries, chance)
      expect(wait).toBeLessThanOrEqual(at < 25_000 ? 1050 : 5000)
      at += wait
    }
  }
})

test('one that stays away is asked at leisure, and never by everyone at once', () => {
  expect(comeBackIn(60, 0.5)).toBe(15_000)
  expect(comeBackIn(60, 1) - comeBackIn(60, 0)).toBeGreaterThanOrEqual(5000)
})

test('the line opens once the server answers a plain request, not before, and not at all once the wait is given up', async () => {
  const down = Bun.serve({ port: 0, fetch: () => new Response('', { status: 502 }) })
  let opened = 0
  whenBack(down.url.origin, { count: 0 }, () => { opened += 1 })
  await Bun.sleep(1300)
  expect(opened).toBe(0)
  down.reload({ fetch: () => new Response('{}') })
  const given = whenBack(down.url.origin, { count: 0 }, () => { opened += 10 })
  given()
  await Bun.sleep(1300)
  expect(opened).toBe(1)
  await down.stop(true)
})

test('the desktop, the iPhone and Android come back at the very same pace: whoever is late is deaf meanwhile', async () => {
  const [near, far] = [comeBackIn(0, 0), comeBackIn(60, 0)]
  const from = (path: string) => Bun.file(new URL(`../../../${path}`, import.meta.url)).text()
  const phones = [await from('clients/ios/App/RooftopApp/Sources/RooftopApp/Core/ComeBack.swift'), await from('clients/android/app/src/main/java/gg/rooftop/Rooftop/core/net/ComeBack.kt')]
  for (const said of phones) {
    expect(said).toMatch(/if \(?tries < 30\)? .*950 \+ chance \* 100/)
    expect(said).toMatch(/tries < 45\)? \??\s?4000 (:|else) 15_000\) \* \(0\.75 \+ chance \/ 2\)/)
  }
  const desk = await from('clients/desktop/crates/rooftop-net/src/ws.rs')
  expect(desk).toContain(`0..30 => ${near} + chance / 10`)
  expect(desk).toContain('30..45 => 3000 + chance * 2')
  expect(desk.replace('11_250', '11250')).toContain(`_ => ${far} + chance * 15 / 2`)
  // And each of them uses it for both its lines, to the space and to the front desk.
  expect(phones[0]).toContain('ComeBack.milliseconds(tries: tries)')
  for (const path of ['clients/ios/App/RooftopApp/Sources/RooftopApp/Core/PlaceSocket.swift', 'clients/ios/App/RooftopApp/Sources/RooftopApp/Core/HomeSocket.swift']) expect(await from(path)).toMatch(/(?:ComeBack|reconnectWaiter)\.pause\(tries:/)
  for (const path of ['clients/android/app/src/main/java/gg/rooftop/Rooftop/core/net/PlaceSocket.kt', 'clients/android/app/src/main/java/gg/rooftop/Rooftop/core/net/HomeSocket.kt']) expect(await from(path)).toContain('comeBackIn(')
  for (const path of ['clients/desktop/crates/rooftop-net/src/net.rs', 'clients/desktop/crates/rooftop-net/src/home/mod.rs']) expect(await from(path)).toContain('come_back_in(')
})
