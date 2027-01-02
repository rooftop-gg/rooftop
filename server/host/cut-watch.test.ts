import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cutsOf, deviceIn, deviceOut, lookAtCuts, messageRefused, seatLost, startCutWatch, stopCutWatch } from './cut-watch'

const T = Date.UTC(2027, 0, 2, 12)
const LATER = T + 10 * 60_000
let dir = ''
let told: { title: string; message: string }[] = []
let health: { lines: number; waiting: number; resumed: number; dropped: number } | null = null
let hook: ReturnType<typeof Bun.serve>
let gate: ReturnType<typeof Bun.serve>
const before = process.env.ZENHOOK_ERRORS_URL

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cuts-'))
  told = []
  health = { lines: 110, waiting: 0, resumed: 0, dropped: 0 }
  hook = Bun.serve({ port: 0, fetch: async (request) => { told.push(await request.json() as typeof told[number]); return new Response('ok') } })
  gate = Bun.serve({ port: 0, fetch: () => health ? Response.json(health) : new Response('no', { status: 502 }) })
  process.env.ZENHOOK_ERRORS_URL = `http://127.0.0.1:${hook.port}/`
})
afterEach(() => {
  stopCutWatch()
  void hook.stop(true); void gate.stop(true)
  if (before === undefined) delete process.env.ZENHOOK_ERRORS_URL; else process.env.ZENHOOK_ERRORS_URL = before
  rmSync(dir, { recursive: true, force: true })
})
const start = (at = T): void => startCutWatch(dir, at, `http://127.0.0.1:${gate.port}`)
const titles = async (): Promise<string[]> => { await Bun.sleep(60); return told.map((one) => one.title) }
const person = (n: number, net = n, kind = 'desktop') => ({ account: `person-${n}`, sid: `sid-${n}`, ip: `10.0.${net}.7`, kind })

test('an update everyone stays through says nothing, and is counted', async () => {
  start(); stopCutWatch(); start(T + 1000)
  health = { lines: 110, waiting: 0, resumed: 105, dropped: 2 }
  await lookAtCuts(T + 16_000)
  expect(await titles()).toEqual([])
  expect(cutsOf('2027-01-02')).toEqual({ restarts: 1, crashes: 0, held: 105, cut: 2 })
})

test('an update that cuts people says how many and why, once, then that it is over', async () => {
  start(); stopCutWatch(); start(T + 1000)
  health = { lines: 110, waiting: 0, resumed: 2, dropped: 43 }
  await lookAtCuts(T + 16_000)
  await lookAtCuts(T + 31_000)
  expect(await titles()).toEqual(['Rooftop · Connections outage'])
  expect(told[0]!.message).toContain('43 connections were cut')
  expect(told[0]!.message).toContain('restarted on the same version')
  await lookAtCuts(T + 200_000)
  expect(await titles()).toEqual(['Rooftop · Connections outage', 'Rooftop · Connections back online'])
})

test('lines lost a few at a time add up within the minute, and a new doorkeeper counts from zero', async () => {
  start()
  health = { lines: 110, waiting: 0, resumed: 50, dropped: 2 }
  await lookAtCuts(LATER)
  health = { lines: 110, waiting: 0, resumed: 0, dropped: 0 }
  await lookAtCuts(LATER + 120_000)
  expect(await titles()).toEqual([])
  health = { lines: 110, waiting: 0, resumed: 0, dropped: 2 }
  await lookAtCuts(LATER + 135_000)
  health = { lines: 110, waiting: 0, resumed: 0, dropped: 4 }
  await lookAtCuts(LATER + 150_000)
  expect(await titles()).toEqual(['Rooftop · Connections outage'])
  expect(told[0]!.message).toContain('No update was going on')
})

test('a server that did not stop by itself says so at its next start; a first start and a damaged file do not', async () => {
  start()
  start(T + 60_000)
  expect(await titles()).toEqual(['Rooftop · Server outage'])
  stopCutWatch()
  writeFileSync(join(dir, 'cuts.json'), '{half')
  start(T + 120_000)
  expect(await titles()).toEqual(['Rooftop · Server outage'])
})

test('a restart in the middle of an incident does not say it twice, and still says when it ends', async () => {
  start()
  health = { lines: 110, waiting: 0, resumed: 0, dropped: 9 }
  await lookAtCuts(LATER)
  stopCutWatch(); start(LATER + 30_000)
  await lookAtCuts(LATER + 45_000)
  expect(await titles()).toEqual(['Rooftop · Connections outage'])
  await lookAtCuts(LATER + 180_000)
  expect((await titles()).at(-1)).toBe('Rooftop · Connections back online')
})

test('connections that stay frozen, and a doorkeeper that does not answer, are said', async () => {
  start()
  health = { lines: 110, waiting: 12, resumed: 0, dropped: 0 }
  for (let n = 0; n < 3; n += 1) await lookAtCuts(LATER + n * 15_000)
  expect(await titles()).toEqual([])
  for (let n = 3; n < 8; n += 1) await lookAtCuts(LATER + n * 15_000)
  expect(await titles()).toEqual(['Rooftop · Frozen connections outage'])
  health = null
  for (let n = 8; n < 12; n += 1) await lookAtCuts(LATER + n * 15_000)
  expect((await titles()).at(-1)).toBe('Rooftop · Doorkeeper outage')
})

test('the few asleep when an update comes are not cut by the next one; whoever is awake is', async () => {
  start()
  for (let n = 0; n < 8; n += 1) { health = { lines: 110, waiting: 4, resumed: 109, dropped: 0 }; await lookAtCuts(LATER + n * 15_000) }
  stopCutWatch(); start(LATER + 180_000)
  health = { lines: 110, waiting: 0, resumed: 218, dropped: 4 }
  await lookAtCuts(LATER + 195_000)
  expect(await titles()).toEqual([])
  expect(cutsOf('2027-01-02')?.cut).toBe(0)
  stopCutWatch(); start(LATER + 400_000)
  health = { lines: 110, waiting: 0, resumed: 320, dropped: 8 }
  await lookAtCuts(LATER + 415_000)
  expect(await titles()).toEqual(['Rooftop · Connections outage'])
})

test('many people gone and back within the minute is a cut', async () => {
  start()
  for (let n = 0; n < 9; n += 1) deviceIn(person(n), LATER)
  for (let n = 0; n < 9; n += 1) deviceOut(person(n), LATER + 1000)
  for (let n = 0; n < 9; n += 1) deviceIn(person(n), LATER + 5000)
  expect(await titles()).toEqual(['Rooftop · Connections outage'])
})

test('people who leave, one home that blinks, phones and a page opened again are not', async () => {
  start()
  const blink = (who: (n: number) => ReturnType<typeof person>, at: number): void => {
    for (let n = 0; n < 20; n += 1) deviceIn(who(n), at)
    for (let n = 0; n < 20; n += 1) deviceOut(who(n), at + 1000)
    for (let n = 0; n < 20; n += 1) deviceIn(who(n), at + 5000)
  }
  for (let n = 0; n < 20; n += 1) deviceIn(person(n), LATER)
  for (let n = 0; n < 20; n += 1) deviceOut(person(n), LATER + 1000)
  blink((n) => person(100 + n, 1), LATER + 200_000)
  blink((n) => person(200 + n, n, 'ios'), LATER + 400_000)
  blink((n) => person(300 + n, n, 'web'), LATER + 600_000)
  expect(await titles()).toEqual([])
})

test('calls lost by people still there are said; by people who left, not', async () => {
  start()
  for (let n = 0; n < 4; n += 1) seatLost(`person-${n}`, LATER)
  expect(await titles()).toEqual([])
  for (let n = 0; n < 4; n += 1) deviceIn(person(n), LATER)
  // The line that replaces another comes in first: the person is still there once the old one closes.
  deviceIn(person(0), LATER); deviceOut(person(0), LATER)
  for (let n = 0; n < 3; n += 1) seatLost(`person-${n}`, LATER + 1000)
  expect(await titles()).toEqual(['Rooftop · Calls outage'])
})

test('one person writing too fast is theirs, several at once are ours', async () => {
  start()
  for (let n = 0; n < 50; n += 1) messageRefused('person-1', LATER)
  expect(await titles()).toEqual([])
  messageRefused('person-2', LATER); messageRefused('person-3', LATER)
  expect(await titles()).toEqual(['Rooftop · Messages outage'])
})

test('no account nor address leaves the server or stays on its disk', async () => {
  start()
  for (let n = 0; n < 9; n += 1) { deviceIn(person(n), LATER); deviceOut(person(n), LATER); deviceIn(person(n), LATER + 1000); seatLost(`person-${n}`, LATER + 1000) }
  await titles()
  expect(told.length).toBe(2)
  const all = JSON.stringify(told) + readFileSync(join(dir, 'cuts.json'), 'utf8')
  expect(all).not.toMatch(/person-|sid-|10\.0\./)
})
