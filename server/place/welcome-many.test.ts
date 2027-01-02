// Coming into a big server: what is said of its members is read in one go, and says the same thing as person by person.
import { Database } from 'bun:sqlite'
import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { device, folder, folders, hosting, pass } from '../home/tests/kit'
import { person } from '../tests/e2e/kit'
import { openStore } from './store'

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

const HUB = 'hub.places.test'
/** A server with this many members already known, each with an account. */
const withMembers = (count: number): string => {
  const data = folder(), main = join(data, 'places', 'hub')
  mkdirSync(main, { recursive: true })
  const known = openStore(main, { hub: true })
  for (let i = 0; i < count; i++) {
    known.admit(`m${i}`, `user${i}`, `acc${i}`)
    known.setProfileMeta(`m${i}`, { handle: `user${i}` })
  }
  known.close()
  return data
}
const comeIn = async (port: number, account: string, name: string) => {
  const one = await person(port, name, { host: HUB, account: await pass(account, name, HUB) })
  return { ...one, welcome: await one.next('welcome') }
}

/** Every question asked of a database while `during` runs. */
async function asked(during: () => Promise<void>): Promise<string[]> {
  const real = Database.prototype.query, said: string[] = []
  Database.prototype.query = function (this: Database, sql: string) { said.push(sql); return real.call(this, sql) } as typeof real
  try { await during() } finally { Database.prototype.query = real }
  return said
}

test('coming in costs the same questions about accounts with ten members or three hundred', async () => {
  const cost = async (members: number): Promise<number> => {
    const server = hosting(withMembers(members), { main: 'hub' })
    try {
      const said = await asked(async () => {
        const { welcome, socket } = await comeIn(server.port!, 'acc1', 'user1')
        expect(welcome.members.length).toBeGreaterThanOrEqual(members)
        socket.close()
      })
      return said.filter((sql) => /FROM (people|admin_roles)\b/.test(sql)).length
    } finally { await server.stop() }
  }
  const few = await cost(10), many = await cost(300)
  // The rest of an arrival may ask one more or one less; two per member would be six hundred.
  expect(many).toBeLessThan(few + 10)
}, 30_000)

test('what changed between two arrivals is seen by the second one', async () => {
  const server = hosting(withMembers(5), { main: 'hub' })
  try {
    const seen = async () => {
      const { welcome, socket } = await comeIn(server.port!, 'acc1', 'user1')
      socket.close()
      return welcome.members.find((one) => one.id === 'm2')!
    }
    // Never opened the app: the front desk knows nothing of them, the place still does.
    expect(await seen()).toMatchObject({ name: 'user2', online: false })
    expect((await seen()).rooftopTeam).toBeUndefined()

    const two = await device(server.port!, 'acc2', 'user2')
    await two.next('welcome')
    server.admin!.setRole('system', 'acc2', 'team')
    expect(await seen()).toMatchObject({ online: true, rooftopTeam: true })

    server.admin!.setRole('system', 'acc2', 'user')
    two.close()
    expect((await seen()).rooftopTeam).toBeUndefined()
  } finally { await server.stop() }
}, 30_000)

test('the team read ahead is let go even when the look fails, and a look inside a look sees the same', async () => {
  const server = hosting(withMembers(2), { main: 'hub' })
  const admin = server.admin!
  try {
    admin.setRole('system', 'acc0', 'team')
    expect(() => admin.teamTogether(() => { throw new Error('broken') })).toThrow('broken')
    admin.setRole('system', 'acc1', 'team')
    // Still held from the failed look, this role would be missing.
    expect(admin.effectiveRole('acc1')).toBe('team')
    expect(admin.teamTogether(() => admin.teamTogether(() => [admin.effectiveRole('acc0'), admin.effectiveRole('nobody')]))).toEqual(['team', 'user'])
  } finally { await server.stop() }
}, 30_000)

test('the owner of their own server, with no role written, is an owner in the list too', async () => {
  const server = hosting(withMembers(3), { main: 'hub' })
  try {
    server.store.admit('boss', 'Boss', 'acc-boss')
    server.store.makeAdmin('boss')
    const alone = server.admin!.effectiveRole('acc-boss')
    expect(alone).toBe('owner')
    expect(server.admin!.teamTogether(() => server.admin!.effectiveRole('acc-boss'))).toBe(alone)
  } finally { await server.stop() }
}, 30_000)

test('a room shows the active members who are in it, and the staff, never someone banned or gone', async () => {
  const data = withMembers(6), main = join(data, 'places', 'hub')
  const known = openStore(main, { hub: true })
  known.setMod('m3', true)
  known.setMod('m4', true)
  known.setBanned('m4', true, 'm3')
  known.setMod('m5', true)
  known.setLeft('m5', true)
  known.admit('guest', 'Guest')
  expect(known.activeMarks().map((one) => one.id)).toEqual(known.activeMembers().map((one) => one.id))
  expect(known.activeMarks().find((one) => one.id === 'm3')).toEqual({ id: 'm3', admin: false, mod: true })
  known.close()
  const server = hosting(data, { main: 'hub', open: true })
  try {
    const { welcome, socket } = await comeIn(server.port!, 'acc3', 'user3')
    socket.close()
    const official = welcome.channels.filter((one) => one.kind === 'text' && !one.owner && one.visitors)
    expect(official.length).toBeGreaterThan(0)
    for (const room of official) {
      expect(room.visitors).toContain('m3')
      for (const out of ['m4', 'm5', 'guest']) expect(room.visitors).not.toContain(out)
    }
  } finally { await server.stop() }
}, 30_000)
