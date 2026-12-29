// Blocking someone by the handle the server verified: friend or not, kept by the account, the same on every device.
import { afterAll, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { accountService, device, folder, folders, friends, heard, hosting, placeSocket } from './kit'

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

const HUB = 'hub.places.test'

test('someone who is not a friend is blocked by their handle, on every device and after a restart', async () => {
  const data = folder()
  let server = hosting(data)
  const ada = await device(server.port, 'ada-id', 'Ada')
  const phone = await device(server.port, 'ada-id', 'Ada')
  await Promise.all([ada.next('welcome'), phone.next('welcome')])
  const mat = await device(server.port, 'mat-id', 'Mat')
  await mat.next('welcome')

  ada.send({ t: 'block', id: 'name:mAt', on: true })
  for (const one of [ada, phone]) expect((await one.next('blocked')).blocked.map((p) => [p.id, p.name])).toEqual([['mat-id', 'Mat']])

  // Said twice, by the handle and by the id: still once on the list.
  ada.send({ t: 'block', id: 'name:Mat', on: true })
  ada.send({ t: 'block', id: 'mat-id', on: true })
  for (let i = 0; i < 2; i++) expect((await ada.next('blocked')).blocked.map((p) => p.id)).toEqual(['mat-id'])
  // They are not told, and what they ask is not shown.
  await heard(mat)
  expect(mat.inbox.filter((m) => m.t === 'gone' || m.t === 'blocked')).toEqual([])
  mat.send({ t: 'add', name: 'Ada' })
  await mat.next('person', (m) => m.as === 'asked')
  await heard(ada)
  expect(ada.inbox.filter((m) => m.t === 'person')).toEqual([])

  for (const one of [ada, phone, mat]) one.close()
  await server.stop()
  server = hosting(data)
  const back = await device(server.port, 'ada-id', 'Ada')
  expect((await back.next('welcome')).blocked?.map((p) => p.id)).toEqual(['mat-id'])
  back.send({ t: 'block', id: 'name:Mat', on: false })
  expect((await back.next('blocked')).blocked).toEqual([])
  // Not blocked any more: saying it again changes nothing.
  back.send({ t: 'block', id: 'name:Mat', on: false })
  expect((await back.next('blocked')).blocked).toEqual([])
  back.close()
  await server.stop()
})

test('a friend blocked by their handle is no longer a friend, and unblocking does not bring the friendship back', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  ada.send({ t: 'block', id: 'name:Mat', on: true })
  await ada.next('gone', (m) => m.id === 'mat-id')
  await mat.next('gone', (m) => m.id === 'ada-id')
  await ada.next('blocked', (m) => m.blocked.length === 1)
  ada.send({ t: 'block', id: 'name:Mat', on: false })
  await ada.next('blocked', (m) => m.blocked.length === 0)
  const again = await device(server.port, 'ada-id', 'Ada')
  const welcome = await again.next('welcome')
  expect([welcome.friends, welcome.asks, welcome.asked]).toEqual([[], [], []])
  for (const one of [ada, mat, again]) one.close()
  await server.stop()
})

test('blocked by handle, a stranger met on a server is no longer read there, either way', async () => {
  const server = hosting(folder(), { main: 'hub' })
  const ada = await device(server.port, 'ada-id', 'Ada')
  const mat = await device(server.port, 'mat-id', 'Mat')
  await Promise.all([ada.next('welcome'), mat.next('welcome')])
  const adaIn = await placeSocket(server.port, HUB, 'ada-id', 'Ada')
  const matIn = await placeSocket(server.port, HUB, 'mat-id', 'Mat')
  const room = (adaIn.welcome.channels as { id: string; kind: string }[]).find((c) => c.kind === 'text')?.id ?? (adaIn.welcome.channels as { id: string }[])[0]!.id
  const text = (m: Record<string, unknown>): string => String((m.message as { text?: string } | undefined)?.text ?? '')
  matIn.send({ t: 'say', channel: room, text: 'before' })
  await adaIn.next('message', (m) => text(m) === 'before')

  ada.send({ t: 'block', id: 'name:Mat', on: true })
  await ada.next('blocked', (m) => m.blocked.length === 1)
  matIn.send({ t: 'say', channel: room, text: 'hidden from ada' })
  await matIn.next('message', (m) => text(m) === 'hidden from ada')
  adaIn.send({ t: 'say', channel: room, text: 'hidden from mat' })
  await adaIn.next('message', (m) => text(m) === 'hidden from mat')

  ada.send({ t: 'block', id: 'name:Mat', on: false })
  await ada.next('blocked', (m) => m.blocked.length === 0)
  matIn.send({ t: 'say', channel: room, text: 'after' })
  // The first line of Mat's Ada is told of is the one after: the other never came.
  expect(text(await adaIn.next('message', (m) => text(m) !== 'hidden from mat'))).toBe('after')
  adaIn.send({ t: 'say', channel: room, text: 'after too' })
  expect(text(await matIn.next('message', (m) => !['before', 'hidden from ada', 'after'].includes(text(m))))).toBe('after too')
  for (const one of [ada, mat, adaIn, matIn]) one.close()
  await server.stop()
})

test('an account that never opened the app can be blocked: the block is on them from their first opening', async () => {
  const server = hosting()
  const ada = await device(server.port, 'ada-id', 'Ada')
  await ada.next('welcome')
  ada.send({ t: 'block', id: 'name:zoe', on: true })
  expect((await ada.next('blocked')).blocked.map((p) => p.name)).toEqual(['Zoe'])
  const zoe = await device(server.port, 'zoe-id', 'Zoe')
  await zoe.next('welcome')
  expect((await ada.next('blocked')).blocked.map((p) => p.id)).toEqual(['zoe-id'])
  zoe.send({ t: 'add', name: 'Ada' })
  await zoe.next('person', (m) => m.as === 'asked')
  await heard(ada)
  expect(ada.inbox.filter((m) => m.t === 'person')).toEqual([])
  for (const one of [ada, zoe]) one.close()
  await server.stop()
})

test('a handle nobody has, one\'s own, and an unknown id are refused, and nothing is kept', async () => {
  const server = hosting()
  const ada = await device(server.port, 'ada-id', 'Ada')
  await ada.next('welcome')
  for (const id of ['name:Nobody', 'name:', 'who-id']) {
    ada.send({ t: 'block', id, on: true, nonce: 'block-1' })
    expect(await ada.next('error')).toMatchObject({ code: 'nobody', nonce: 'block-1' })
  }
  ada.send({ t: 'block', id: 'name:Ada', on: true })
  await heard(ada)
  accountService.down = true
  try {
    ada.send({ t: 'block', id: 'name:Zoe', on: true })
    expect((await ada.next('error')).code).toBe('unsure')
  } finally { accountService.down = false }
  const again = await device(server.port, 'ada-id', 'Ada')
  expect((await again.next('welcome')).blocked).toEqual([])
  for (const one of [ada, again]) one.close()
  await server.stop()
})
