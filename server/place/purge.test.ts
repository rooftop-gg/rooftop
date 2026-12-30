// `/delete N`: purges a text channel's last N messages for roles with manage-messages permission.
import { expect, setDefaultTimeout, test } from 'bun:test'
import { hubWithSquad } from '../tests/testkit'

setDefaultTimeout(30_000)

test('purge: a mod takes the last N away for everyone, in one log line; a member never; N from 1 to 100', async () => {
  const { server, heri, nora, liam, tom, text } = await hubWithSquad()
  heri.send({ t: 'room', op: 'mod', channel: text.id, member: nora.id })
  await heri.next('channels', (m) => !!m.channels.find((c) => c.id === text.id)?.mods?.includes(nora.id))
  const ids: number[] = []
  for (let i = 1; i <= 7; i++) {
    tom.send({ t: 'say', channel: text.id, text: `spam ${i}` })
    ids.push((await tom.next('message', (m) => m.message.text === `spam ${i}`)).message.id)
  }
  // A member: refused, nothing goes.
  liam.send({ t: 'purge', channel: text.id, count: 5 })
  expect(await liam.refused()).toBe('forbidden')
  const left = async (): Promise<number[]> => {
    liam.send({ t: 'history', channel: text.id })
    return (await liam.next('history', (m) => m.channel === text.id)).messages.map((one) => one.id).filter((one) => ids.includes(one))
  }
  expect(await left()).toEqual(ids)
  // Out of range: refused.
  nora.send({ t: 'purge', channel: text.id, count: 0 })
  expect(await nora.refused()).toBe('bad')
  nora.send({ t: 'purge', channel: text.id, count: 101 })
  expect(await nora.refused()).toBe('bad')
  // The mod: the five last go, for whoever reads the room.
  nora.send({ t: 'purge', channel: text.id, count: 5 })
  const gone: number[] = []
  while (gone.length < 5) gone.push((await liam.next('unsaid')).message)
  expect(gone.sort()).toEqual(ids.slice(2).sort())
  expect(await left()).toEqual(ids.slice(0, 2))
  // One line in the room's log.
  nora.send({ t: 'modlog', channel: text.id })
  const log = (await nora.next('modlog', (m) => m.channel === text.id && m.entries.some((one) => one.action === 'purge'))).entries.filter((one) => one.action === 'purge')
  expect(log).toHaveLength(1)
  expect(log[0]).toMatchObject({ actor: nora.id, detail: '5' })
  await server.stop()
})

test('purge: a hub mod never empties a locked room he does not see', async () => {
  const { server, lea, heri, tom, liam, text } = await hubWithSquad({ legacyRoomKeys: true })
  lea.send({ t: 'moderate', op: 'mod', member: tom.id })
  await tom.next('member', (m) => m.member.id === tom.id && m.member.mod === true)
  heri.send({ t: 'roomcfg', channel: text.id, closed: true })
  await heri.next('channels', (m) => m.channels.find((c) => c.id === text.id)?.access === 'key')
  heri.send({ t: 'roomcfg', channel: text.id, grant: liam.id })
  await liam.next('channels', (m) => m.channels.some((c) => c.id === text.id && c.access === 'key'))
  liam.send({ t: 'say', channel: text.id, text: 'reste là' })
  await liam.next('message', (m) => m.message.text === 'reste là')
  tom.send({ t: 'purge', channel: text.id, count: 5 })
  expect(await tom.refused()).not.toBeNull()
  expect(await liam.none('unsaid', () => true, 500)).toBe(true)
  await server.stop()
})
