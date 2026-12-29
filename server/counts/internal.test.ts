import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { b64, device, folder, folders, FRONT, hosting, keys, nap } from '../home/tests/kit'
import { internalCommand, openInternal } from './internal'

setDefaultTimeout(60_000)
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

const agentPass = async (sub: string, name: string): Promise<string> => {
  const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud: FRONT, sid: `${sub}-sid`, agent: true, scopes: ['servers'], exp: Date.now() / 1000 + 300 }))}`
  return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
}
/** The whole of it: a server is made, a picture goes in and out, the account comes in like anyone. */
const uses = async (port: number, sub: string, name: string): Promise<string> => {
  const headers = { host: FRONT, authorization: `Bearer ${await agentPass(sub, name)}` }
  const made = await fetch(`http://localhost:${port}/api/agent/servers`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ name: `${name} checks` }) })
  expect(made.status).toBe(201)
  const { server } = await made.json() as { server: { slug: string } }
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const sent = await fetch(`http://localhost:${port}/api/agent/servers/${server.slug}/emojis?name=check`, { method: 'POST', headers, body: png })
  expect(sent.status).toBe(201)
  const { emoji } = await sent.json() as { emoji: { id: string } }
  expect((await fetch(`http://localhost:${port}/api/agent/servers/${server.slug}/emojis/${emoji.id}`, { method: 'DELETE', headers })).status).toBe(200)
  const here = await device(port, sub, name)
  await here.next('welcome')
  here.close()
  return server.slug
}
const counted = (server: ReturnType<typeof hosting>) => {
  const { totals, places, telemetry } = server.numbers()!
  const office = server.usage!.report()
  return { totals, places: places.length, features: telemetry?.totals ?? {}, versions: office.versions.length }
}

test('an account of ours uses everything and moves no number, one of someone else moves them', async () => {
  const data = folder()
  const before = openInternal(join(data, 'places'), '')
  before.add('robot-id', 'upload check')
  before.close()
  const server = hosting(data)
  const start = counted(server)
  await uses(server.port, 'robot-id', 'Robot')
  expect(counted(server)).toEqual(start)
  await uses(server.port, 'ada-id', 'Ada')
  const after = counted(server)
  expect(after.totals.created).toBe(start.totals.created + 1)
  expect(after.places).toBe(start.places + 1)
  expect(after.features.feat_custom_emoji).toBe(2)
  await server.stop()
})

test('said to be ours after the fact, on a server that runs: what it left goes at the next look, and the others stay', async () => {
  const data = folder()
  const server = hosting(data)
  const robot = await uses(server.port, 'robot-id', 'Robot')
  await uses(server.port, 'ada-id', 'Ada')
  expect(counted(server).totals.created).toBe(2)
  expect(internalCommand(join(data, 'places'), ['add', 'robot-id', 'upload', 'check'])).toEqual({ said: 'robot-id counts nowhere from now on.', code: 0 })
  await server.stop()
  // The same look is taken every minute, and at each start.
  const again = hosting(data)
  await nap(20)
  expect(counted(again).totals.created).toBe(1)
  expect(again.numbers()!.places.map((one) => one.name)).not.toContain(robot)
  await again.stop()
})

test('the command: a list, one more, one less, and no name taken for an ID', () => {
  const places = join(folder(), 'places')
  expect(internalCommand(places, []).code).toBe(1)
  openInternal(places, '').close()
  expect(internalCommand(places, []).said).toBe('No account is internal.')
  expect(internalCommand(places, ['add', 'two words']).code).toBe(2)
  expect(internalCommand(places, ['add', 'a-1', 'load', 'test']).code).toBe(0)
  expect(internalCommand(places, ['add', 'a-1', 'load', 'test']).code).toBe(0)
  expect(internalCommand(places, []).said).toMatch(/^a-1 {2}since \d{4}-\d\d-\d\d {2}load test$/)
  expect(internalCommand(places, ['remove', 'a-1']).code).toBe(0)
  expect(internalCommand(places, ['remove', 'a-1']).code).toBe(1)
})

test('read again within seconds, no restart; the environment still adds to it', () => {
  const places = join(folder(), 'places')
  const running = openInternal(places, 'env-1, env-2')
  expect([running.has('env-2', 0), running.has('b-1', 0)]).toEqual([true, false])
  internalCommand(places, ['add', 'b-1'])
  expect([running.has('b-1', 1000), running.has('b-1', 6000)]).toEqual([false, true])
  running.close()
})
