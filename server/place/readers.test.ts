// A message on a big server: who may read it is asked once for everyone, and the answer is the one each would get alone.
import { Database } from 'bun:sqlite'
import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tags, tagsIn, tagsMember } from '../../shared/mentions'
import { GUEST_TARGET, PERM, SYSTEM_ROLE_IDS } from '../../shared/roles'
import { device, folder, folders, hosting, pass } from '../home/tests/kit'
import { person } from '../tests/e2e/kit'
import { openMembers } from './members'
import { openRights } from './rights'
import { openStore } from './store'
import type { Place } from './types'

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

const HUB = 'hub.places.test'
/** A server with this many members already known, each with an account, and a text room « raid ». */
const withMembers = (count: number): { data: string; raid: string } => {
  const data = folder(), main = join(data, 'places', 'hub')
  mkdirSync(main, { recursive: true })
  const known = openStore(main, { hub: true })
  for (let i = 0; i < count; i++) {
    known.admit(`m${i}`, `user${i}`, `acc${i}`)
    known.setProfileMeta(`m${i}`, { handle: `user${i}` })
  }
  const raid = known.createChannel('raid', 'text').id
  known.close()
  return { data, raid }
}
const comeIn = async (port: number, n: number) => {
  const one = await person(port, `user${n}`, { host: HUB, account: await pass(`acc${n}`, `user${n}`, HUB) })
  await one.next('reads')
  return one
}

test('a message asks the database as many questions with ten members or three hundred', async () => {
  const cost = async (members: number, text: string): Promise<number> => {
    const { data, raid } = withMembers(members), server = hosting(data, { main: 'hub' })
    const real = Database.prototype.query
    let asked = 0
    try {
      const one = await comeIn(server.port!, 1)
      Database.prototype.query = function (this: Database, sql: string) {
        if (/FROM (members|member_roles|roles|channels|channel_overrides|room_bans|room_mods|room_keys)\b/.test(sql)) asked++
        return real.call(this, sql)
      } as typeof real
      one.send({ t: 'say', channel: raid, text })
      await one.next('message', (m) => m.message.text === text)
      // Answered once the message before it is wholly dealt with.
      one.send({ t: 'history', channel: raid })
      await one.next('history')
      one.socket.close()
      return asked
    } finally { Database.prototype.query = real; await server.stop() }
  }
  for (const text of ['see you at nine', 'see you at nine @user5']) {
    const few = await cost(10, text), many = await cost(300, text)
    // One question per member would be three hundred more.
    expect(many - few).toBeLessThan(20)
  }
}, 60_000)

test('asked for everyone at once or one by one, who may read a room is the same', () => {
  for (const open of [true, false]) {
    const store = openStore(folder(), { hub: open })
    const place = { given: { open, isPlatformOwner: (account: string) => account === 'acc-boss' }, store, sockets: new Map(), voices: new Map(), pendingLeave: new Map() } as unknown as Place
    place.members = openMembers(place)
    place.rights = openRights(place)
    for (const id of ['boss', 'owner', 'mod', 'healer', 'plain', 'out', 'keyed', 'maker', 'gone']) store.admit(id, id, `acc-${id}`)
    store.admit('guest', 'guest')
    store.makeAdmin('owner')
    store.setMod('mod', true)
    store.setLeft('gone', true)
    const healers = store.createRole({ name: 'Healers' })
    if (typeof healers === 'string') throw new Error(healers)
    store.setMemberRoles('healer', [healers.id])

    const rooms = (['all', 'key', 'roles'] as const).flatMap((access) => (['text', 'voice'] as const).map((kind) => store.createChannel(`${access}-${kind}`, kind, access === 'key' ? 'maker' : undefined, { access }).id))
    for (const room of rooms) {
      store.setRoomBanned(room, 'out', true)
      store.grantRoomKey(room, 'keyed')
      store.setChannelOverride(room, 'role', healers.id, PERM.VIEW_CHANNEL, 0)
    }
    const shut = store.createChannel('shut', 'text').id
    store.setChannelOverride(shut, 'role', SYSTEM_ROLE_IDS.MEMBER, 0, PERM.VIEW_CHANNEL)
    store.setChannelOverride(shut, 'role', GUEST_TARGET, 0, PERM.VIEW_CHANNEL)
    store.setChannelOverride(shut, 'member', 'plain', PERM.VIEW_CHANNEL, 0)

    const people = ['boss', 'owner', 'mod', 'healer', 'plain', 'out', 'keyed', 'maker', 'gone', 'guest', 'nobody']
    const seen = new Set<boolean>()
    for (const room of [...rooms, shut, 'deleted-room']) {
      const few = place.rights.readersOf(room), all = place.rights.readersOf(room, store.allMemberRoles())
      for (const id of people) {
        const alone = place.rights.mayIn(id, room)
        seen.add(alone)
        for (const mayRead of [few, all]) expect(`${room} ${id} ${mayRead(store.member(id))}`).toBe(`${room} ${id} ${alone}`)
      }
    }
    expect(seen.size).toBe(2)
    store.close()
  }
})

test('kept out between two messages: the next one neither reaches them nor tells them they are tagged', async () => {
  const { data, raid } = withMembers(4), server = hosting(data, { main: 'hub' })
  // `server.store` is the front desk's: the place's own is opened a second time, beside the server.
  const place = openStore(join(data, 'places', 'hub'), { hub: true })
  try {
    const home = await device(server.port!, 'acc2', 'user2')
    await home.next('welcome')
    const [one, two] = [await comeIn(server.port!, 1), await comeIn(server.port!, 2)]
    // On a server open to all, only a room one has looked into tells them they are tagged.
    two.send({ t: 'history', channel: raid })
    await two.next('history')
    const say = async (text: string) => {
      one.send({ t: 'say', channel: raid, text })
      await one.next('message', (m) => m.message.text === text)
    }
    await say('@user2 first')
    await two.next('message', (m) => m.message.text === '@user2 first')
    await home.next('tagged', (m) => m.text === '@user2 first')

    place.setRoomBanned(raid, 'm2', true)
    await say('@user2 second')
    place.setRoomBanned(raid, 'm2', false)
    await say('@user2 third')
    // The third one is there: the second would have come before it.
    await two.next('message', (m) => m.message.text === '@user2 third')
    await home.next('tagged', (m) => m.text === '@user2 third')
    expect(two.inbox.some((m) => m.t === 'message' && m.message.text === '@user2 second')).toBe(false)
    expect(home.inbox.some((m) => m.t === 'tagged' && m.text === '@user2 second')).toBe(false)
  } finally { place.close(); await server.stop() }
}, 30_000)

test('a text read once for everyone tags the same people as read for each of them', () => {
  const people = [{ name: 'Ayk', aliases: ['Tank'] }, { name: 'AykAuPaicCitron' }, { name: 'Élodie', aliases: ['Jean'] }, { name: 'Jean Pierre' }, { name: 'here' }, { name: '' }]
  const names = people.flatMap((one) => [one.name, ...one.aliases ?? []])
  for (const text of ['', 'nobody', 'mail@ayk.com', '@ayk', '@AykAuPaicCitron', '@elodie et @Jean Pierre', '@jean, @tank', '@here', '@tous @inconnu', '@', 'ﬁ @Ayk']) {
    const found = tagsIn(text, names)
    for (const { name, aliases } of people) {
      for (const opts of [{ aliases }, { aliases, allowHere: false }, { aliases, allowEveryone: false }]) {
        expect(`${text} ${name} ${tagsMember(found, name, opts)}`).toBe(`${text} ${name} ${tags(text, name, names, opts)}`)
      }
    }
  }
})
