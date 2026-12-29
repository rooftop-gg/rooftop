import { expect, test } from 'bun:test'
import { comesBack, nextTryIn } from './pace'

/** The moments of each try, from the cut on, a try itself taking `takes`. */
const tries = (chance: number, takes = 50): number[] => {
  const at: number[] = []
  let now = 0
  for (let n = 0; ; n += 1) {
    const wait = nextTryIn(n, now, () => chance)
    if (wait === null) return at
    now += wait
    at.push(now)
    now += takes
  }
}

test('a media server that comes back is found within 3 s, whenever it does in the first half minute', () => {
  for (const chance of [0, 0.5, 0.999]) {
    const at = tries(chance)
    for (let back = 0; back < 28_000; back += 250) expect(at.find((one) => one >= back)! - back).toBeLessThanOrEqual(3_100)
  }
})

test('Firefox, which holds a page back a little longer after each line that failed, knocks fewer times', () => {
  const at = (firefox: boolean): number => { let now = 0; let n = 0; while (now < 20_000) now += nextTryIn(n++, now, () => 0.5, firefox)!; return n }
  expect(at(true)).toBeLessThan(10)
  expect(at(true)).toBeLessThan(at(false))
})

test('it goes on for more than a minute and a half, then lets go so that a new way in is asked for', () => {
  for (const chance of [0, 0.5, 0.999]) {
    const at = tries(chance)
    expect(at.at(-1)!).toBeGreaterThan(90_000)
    expect(at.at(-1)!).toBeLessThan(110_000)
    expect(at.length).toBeLessThan(75)
  }
})

test('a room full of people does not knock at the same moment', () => {
  const first = Array.from({ length: 50 }, () => nextTryIn(1, 100)!)
  expect(Math.max(...first) - Math.min(...first)).toBeGreaterThan(100)
})

test('a call that cannot be taken up again though the server answers is started over, and not before it answers', async () => {
  let up = false
  let over = 0
  const next = comesBack(async () => up, () => { over += 1 })
  const fails = async (tries: number): Promise<number | null> => { const wait = next(tries, tries * 1000); await Promise.resolve(); await new Promise((done) => setTimeout(done)); return wait }
  for (let tries = 0; tries < 6; tries += 1) await fails(tries)
  expect(over).toBe(0) // The server is away: the voices may still flow, nothing is thrown away.
  up = true
  await fails(6) // This one may have been made before it was back.
  expect(over).toBe(0)
  expect(await fails(7)).toBeLessThanOrEqual(300)
  expect(over).toBe(1)
  await fails(0) // Another cut, later: counted from the start.
  expect(over).toBe(1)
})

test('a server that cannot be asked is a server that is away', async () => {
  let over = 0
  const next = comesBack(() => Promise.reject(new Error('no network')), () => { over += 1 })
  for (let tries = 0; tries < 9; tries += 1) { next(tries, tries * 1000); await new Promise((done) => setTimeout(done)) }
  expect(over).toBe(0)
})

test('the desktop and the iPhone look for the media server as often as the web does', async () => {
  const from = (path: string) => Bun.file(new URL(`../../../../${path}`, import.meta.url)).text()
  const desk = await from('clients/desktop/patches/livekit/src/rtc_engine/reconnect_strategy.rs')
  for (const said of ['from_millis(800)', 'from_millis(1500)', '4..=15 => Duration::from_secs(2)']) expect(desk).toContain(said)
  expect(await from('clients/ios/App/RooftopApp/Sources/RooftopApp/Core/VoiceEngine.swift')).toContain('ConnectOptions(reconnectAttempts: 30, reconnectMaxDelay: 2)')
})
