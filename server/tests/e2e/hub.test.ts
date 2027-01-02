// The place everyone shares: rooms of its own, deleting them, topics, the Lobby, pictures, private rooms.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { start } from '../../host/start'
import { openStore } from '../../place/store'
import { DOT, folder, folders, giveRoom, pass, passKey, person } from './kit'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('the place everyone shares: an account comes in with no invitation, a mod makes rooms of its own and leads them', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true, accountKey: passKey, places: 'places.test', main: 'hub' })
  const at = (host: string, path: string, init: RequestInit = {}) => fetch(`http://localhost:${server.port}${path}`, { ...init, headers: { ...init.headers, host } })
  const host = 'hub.places.test'
  expect(await (await at('new.places.test', '/api/info')).json()).toMatchObject({ main: 'http://hub.places.test' })
  // Nobody creates it, and its name is nobody's to take. Open hub welcomes guests without an invite wall.
  expect(await (await at(host, '/api/info')).json()).toMatchObject({ name: 'Rooftop', open: true, rooms: 1 })
  const made = await (await at('new.places.test', '/api/places', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await pass('a-maker', 'Maker', { aud: 'new.places.test' })}` }, body: JSON.stringify({ name: 'hub' }) })).json() as { address: string }
  expect(made.address).not.toContain('//hub.')
  // Before ever coming in, an account sees who is where; a forged pass does not.
  const who = async (account: string, name: string) => at(host, '/api/who', { method: 'POST', body: await pass(account, name, { aud: host }) })
  expect(await (await who('a-1', 'Lea')).json()).toMatchObject({ people: [], rooms: [{ name: 'Lobby', permanent: true }] })
  expect((await at(host, '/api/who', { method: 'POST', body: 'not a pass' })).status).toBe(403)
  // The first account runs it; the next comes in on its account alone; a guest enters the open hub directly with a display name.
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea', { aud: host }), host })
  const hers = await lea.next('welcome')
  expect(hers.members.find((one) => one.id === hers.me)).toMatchObject({ admin: true })
  expect(hers.channels.map((one) => `${one.kind} ${one.name}`)).toEqual(['text Lobby', 'voice Lobby'])
  const ben = await person(server.port, 'x', { account: await pass('a-2', 'Ben', { aud: host }), host })
  const his = await ben.next('welcome')
  expect(his.members.find((one) => one.id === his.me)).toMatchObject({ name: 'Ben', admin: false })
  const guest = await person(server.port, 'Guest', { host })
  const guests = await guest.next('welcome')
  // A member makes no room on the hub (20 Dec. 2026); a mod of the hub does, of his own: no paired text channel is created.
  ben.send({ t: 'channel', op: 'create', name: 'Raid', kind: 'voice' })
  expect((await ben.next('error')).code).toBe('forbidden')
  lea.send({ t: 'moderate', op: 'mod', member: his.me })
  await ben.next('member', (m) => m.member.id === his.me && m.member.mod === true)
  ben.send({ t: 'channel', op: 'create', name: 'Raid', kind: 'voice' })
  const raidList = await ben.next('channels', (message) => message.channels.some((one) => one.kind === 'voice' && one.name === 'Raid'))
  const room = raidList.channels.find((one) => one.kind === 'voice' && one.name === 'Raid')!
  expect(room.owner).toBe(his.me)
  expect(room.textId).toBeUndefined()
  expect(raidList.channels.some((one) => one.kind === 'text' && one.name === 'Raid')).toBe(false)
  ben.send({ t: 'channel', op: 'create', name: 'raid', kind: 'voice' })
  expect((await ben.next('error')).code).toBe('name_taken')
  // Guests cannot create any room (neither text nor voice); a mod makes as many voice rooms as they want.
  guest.send({ t: 'channel', op: 'create', name: 'GuestText', kind: 'text' })
  expect((await guest.next('error')).code).toBe('forbidden')
  guest.send({ t: 'channel', op: 'create', name: 'Mine', kind: 'voice', ephemeral: false })
  expect((await guest.next('error')).code).toBe('forbidden')
  for (const name of ['Two', 'Three', 'Four']) ben.send({ t: 'channel', op: 'create', name, kind: 'voice' })
  const four = await ben.next('channels', (message) => message.channels.some((one) => one.kind === 'voice' && one.name === 'Four'))
  expect(four.channels.filter((one) => one.kind === 'voice' && one.owner === his.me).length).toBe(4)
  // He leads his room: its name; another's room is not his.
  ben.send({ t: 'channel', op: 'rename', id: room.id, name: 'Raid du soir' })
  await ben.next('channels', (message) => message.channels.some((one) => one.id === room.id && one.name === 'Raid du soir'))
  const lobby = hers.channels.find((one) => one.kind === 'voice' && one.name === 'Lobby')!
  ben.send({ t: 'channel', op: 'rename', id: lobby.id, name: 'Mine now' })
  expect((await ben.next('error')).code).toBe('forbidden')
  ben.send({ t: 'channel', op: 'delete', id: lobby.id })
  expect((await ben.next('error')).code).toBe('forbidden')
  // Whoever runs the hub keeps control of a room someone made: she deletes it. The name it shows is Rooftop's whatever is asked.
  lea.send({ t: 'channel', op: 'delete', id: room.id })
  const afterDelete = await lea.next('channels', (message) => !message.channels.some((one) => one.id === room.id))
  expect(afterDelete.channels.some((one) => one.id === room.id)).toBe(false)
  lea.send({ t: 'server', name: 'Mine' })
  expect((await lea.next('info')).info.name).toBe('Rooftop')
  // Whoever runs the shared hub cannot leave it, while any regular member can leave cleanly and walk right back in with explicit rejoin.
  expect((await at(host, '/api/leave', { method: 'POST', body: await pass('a-1', 'Lea', { aud: host }) })).status).toBe(403)
  expect((await at(host, '/api/leave', { method: 'POST', body: await pass('a-2', 'Ben', { aud: host }) })).status).toBe(204)
  expect((await ben.next('refused')).reason).toBe('left')
  expect((await lea.next('member', (message) => message.member.id === his.me && !!message.member.left)).member.name).toBe('Ben')
  expect((await who('a-2', 'Ben')).status).toBe(403)
  const benUnattended = await person(server.port, 'x', { account: await pass('a-2', 'Ben', { aud: host }), host })
  expect((await benUnattended.next('refused')).reason).toBe('left')
  benUnattended.socket.close()
  const benBack = await person(server.port, 'x', { account: await pass('a-2', 'Ben', { aud: host }), host, rejoin: true })
  expect((await benBack.next('welcome')).me).toBe(his.me)
  benBack.socket.close()
  expect(guests.me).toBeTruthy()
  await server.stop()
})

test('deleting a voice room as Rooftop staff removes only that voice room (never Lobby, never unrelated text channels)', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true, accountKey: passKey, places: 'places.test', main: 'hub' })
  server.admin.setRole('system', 'a-staff', 'owner')
  const host = 'hub.places.test'
  const staff = await person(server.port, 'x', { account: await pass('a-staff', 'Ayk', { aud: host }), host })
  const staffWelcome = await staff.next('welcome')
  expect(staffWelcome.staff).toBe(true)
  const bob = await person(server.port, 'x', { account: await pass('a-bob', 'Bob', { aud: host }), host })
  const bobW = await bob.next('welcome')
  // Bob, a mod of the hub, makes rooms of his own (a member makes none).
  staff.send({ t: 'moderate', op: 'mod', member: bobW.me })
  await bob.next('member', (m) => m.member.id === bobW.me && m.member.mod === true)

  bob.send({ t: 'channel', op: 'create', name: 'TestRoom', kind: 'voice' })
  const withVoice = await bob.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'TestRoom'))
  const room = withVoice.channels.find((c) => c.kind === 'voice' && c.name === 'TestRoom')!
  expect(withVoice.channels.some((c) => c.kind === 'text' && c.name === 'TestRoom')).toBe(false)

  const lobby = staffWelcome.channels.find((c) => c.kind === 'voice' && c.name === 'Lobby')!
  staff.send({ t: 'channel', op: 'delete', id: lobby.id })
  expect((await staff.next('error')).code).toBe('forbidden')

  staff.send({ t: 'channel', op: 'delete', id: room.id })
  const after = await staff.next('channels', (m) => !m.channels.some((c) => c.id === room.id))
  expect(after.channels.some((c) => c.id === room.id)).toBe(false)

  // Security regression: deleting a voice room (by owner OR by staff) NEVER touches a same-named text channel.
  staff.send({ t: 'channel', op: 'create', name: 'SecretNotes', kind: 'text' })
  const withSecret = await staff.next('channels', (m) => m.channels.some((c) => c.kind === 'text' && c.name === 'SecretNotes'))
  const secretText = withSecret.channels.find((c) => c.kind === 'text' && c.name === 'SecretNotes')!
  bob.send({ t: 'channel', op: 'create', name: 'SecretNotes', kind: 'voice' })
  const withSpoof = await bob.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'SecretNotes'))
  const spoofVoice = withSpoof.channels.find((c) => c.kind === 'voice' && c.name === 'SecretNotes')!
  bob.send({ t: 'channel', op: 'delete', id: spoofVoice.id })
  bob.send({ t: 'channel', op: 'create', name: 'AfterSpoof', kind: 'voice' })
  const afterSpoof = await bob.next('channels', (m) => m.channels.some((c) => c.name === 'AfterSpoof'))
  expect(afterSpoof.channels.some((c) => c.id === spoofVoice.id)).toBe(false)
  expect(afterSpoof.channels.some((c) => c.id === secretText.id)).toBe(true)

  // Same cross-owner protection when staff deletes Bob's voice room sharing a name with staff's text channel.
  bob.send({ t: 'channel', op: 'create', name: 'SecretNotes', kind: 'voice' })
  const withSpoof2 = await staff.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'SecretNotes'))
  const spoofVoice2 = withSpoof2.channels.find((c) => c.kind === 'voice' && c.name === 'SecretNotes')!
  staff.send({ t: 'channel', op: 'delete', id: spoofVoice2.id })
  staff.send({ t: 'channel', op: 'create', name: 'AfterStaffSpoof', kind: 'voice' })
  const afterStaffSpoof = await staff.next('channels', (m) => m.channels.some((c) => c.name === 'AfterStaffSpoof'))
  expect(afterStaffSpoof.channels.some((c) => c.id === spoofVoice2.id)).toBe(false)
  expect(afterStaffSpoof.channels.some((c) => c.id === secretText.id)).toBe(true)

  // Ownership transfer lets the new owner delete the voice room cleanly.
  const lea = await person(server.port, 'x', { account: await pass('a-lea', 'Lea', { aud: host }), host })
  const leaWelcome = await lea.next('welcome')
  staff.send({ t: 'channel', op: 'create', name: 'Handover', kind: 'voice' })
  const withHandover = await staff.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'Handover'))
  const handoverVoice = withHandover.channels.find((c) => c.kind === 'voice' && c.name === 'Handover')!
  staff.send({ t: 'room', op: 'transfer', channel: handoverVoice.id, member: leaWelcome.me })
  await lea.next('channels', (m) => m.channels.find((c) => c.id === handoverVoice.id)?.owner === leaWelcome.me)
  lea.send({ t: 'channel', op: 'delete', id: handoverVoice.id })
  const afterHandover = await lea.next('channels', (m) => !m.channels.some((c) => c.id === handoverVoice.id))
  expect(afterHandover.channels.some((c) => c.id === handoverVoice.id)).toBe(false)
  await server.stop()
})

test('deleting a voice room on a private place works for place admin, while platform staff without place admin is refused', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true, accountKey: passKey, places: 'places.test', main: 'hub' })
  const createdRes = await fetch(`http://localhost:${server.port}/api/places`, {
    method: 'POST',
    headers: {
      host: `new.places.test:${server.port}`,
      'content-type': 'application/json',
      authorization: `Bearer ${await pass('a-guild-owner', 'GuildOwner', { aud: 'new.places.test' })}`,
    },
    body: JSON.stringify({ name: 'Guild' }),
  })
  expect(createdRes.status).toBe(200)
  const created = (await createdRes.json()) as { address: string; admin: string; invite: string }
  const privateHost = new URL(created.address).hostname
  const owner = await person(server.port, 'GuildOwner', {
    account: await pass('a-guild-owner', 'GuildOwner', { aud: privateHost }),
    host: privateHost,
    admin: created.admin,
    invite: created.invite,
  })
  await owner.next('welcome')
  server.admin.setRole('system', 'a-staff', 'owner')
  const staff = await person(server.port, 'Ayk', {
    account: await pass('a-staff', 'Ayk', { aud: privateHost }),
    host: privateHost,
    invite: created.invite,
  })
  await staff.next('welcome')

  owner.send({ t: 'channel', op: 'create', name: 'RaidNight', kind: 'voice' })
  const made = await owner.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'RaidNight'))
  const raidVoice = made.channels.find((c) => c.kind === 'voice' && c.name === 'RaidNight')!
  expect(made.channels.some((c) => c.kind === 'text' && c.name === 'RaidNight')).toBe(false)

  // Platform staff override is hub-only: refused on a private place they do not own.
  staff.send({ t: 'channel', op: 'delete', id: raidVoice.id })
  expect((await staff.next('error')).code).toBe('forbidden')

  // Voice delete by place admin removes the voice channel cleanly.
  owner.send({ t: 'channel', op: 'delete', id: raidVoice.id })
  const after = await owner.next('channels', (m) => !m.channels.some((c) => c.id === raidVoice.id))
  expect(after.channels.some((c) => c.id === raidVoice.id)).toBe(false)

  // Transferring a voice room on a private place lets the new owner delete it.
  const member = await person(server.port, 'Member', {
    account: await pass('a-guild-member', 'Member', { aud: privateHost }),
    host: privateHost,
    invite: created.invite,
  })
  const memberW = await member.next('welcome')
  owner.send({ t: 'channel', op: 'create', name: 'GuildHandover', kind: 'voice' })
  const made2 = await owner.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'GuildHandover'))
  const handoverVoice = made2.channels.find((c) => c.kind === 'voice' && c.name === 'GuildHandover')!
  owner.send({ t: 'room', op: 'transfer', channel: handoverVoice.id, member: memberW.me })
  await member.next('channels', (m) => m.channels.find((c) => c.id === handoverVoice.id)?.owner === memberW.me)
  member.send({ t: 'channel', op: 'delete', id: handoverVoice.id })
  const afterTransferDel = await member.next('channels', (m) => !m.channels.some((c) => c.id === handoverVoice.id))
  expect(afterTransferDel.channels.some((c) => c.id === handoverVoice.id)).toBe(false)
  await server.stop()
})

test('startup opens a populated hub DB without TDZ error and separates legacy paired voice/text rows cleanly', async () => {
  const data = folder()
  const seed = openStore(data)
  const v = seed.createChannel('LegacyRoom', 'voice', 'new-owner')
  const t = seed.createChannel('LegacyRoom', 'text', 'old-owner')
  seed.setTextId(v.id, t.id)
  seed.write(t.id, 'old-owner', 'keep this message')
  seed.close()

  const server = start({ port: 0, data, quiet: true, open: true })
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/info`)
    expect(res.status).toBe(200)
    expect(server.store.channel(v.id)?.textId).toBeUndefined()
    expect(server.store.channel(t.id)?.kind).toBe('text')
  } finally {
    await server.stop()
  }
})

test('the place everyone shares began as a place of its own: both addresses lead to it, with its people and words', async () => {
  const data = folder()
  const before = start({ port: 0, data, quiet: true, accountKey: passKey, places: 'places.test' })
  const at = (port: number, host: string, path: string, init: RequestInit = {}) => fetch(`http://localhost:${port}${path}`, { ...init, headers: { ...init.headers, host } })
  const made = await (await at(before.port, 'new.places.test', '/api/places', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await pass('a-maker', 'Maker', { aud: 'new.places.test' })}` }, body: JSON.stringify({ name: 'Our Server' }) })).json() as { admin: string }
  const old = 'our-server.places.test'
  const lea = await person(before.port, 'x', { account: await pass('a-1', 'Lea', { aud: old }), admin: made.admin, host: old })
  const hers = await lea.next('welcome')
  const text = hers.channels.find((one) => one.kind === 'text')!.id
  lea.send({ t: 'say', channel: text, text: 'gg' })
  await lea.next('message')
  lea.socket.close()
  await before.stop()
  const after = start({ port: 0, data, quiet: true, accountKey: passKey, places: 'places.test', main: 'hub', mainFolder: 'our-server' })
  const again = await person(after.port, 'x', { account: await pass('a-1', 'Lea', { aud: 'hub.places.test' }), host: 'hub.places.test' })
  const back = await again.next('welcome')
  expect(back.me).toBe(hers.me)
  expect(back.info).toMatchObject({ name: 'Rooftop', open: true })
  again.send({ t: 'history', channel: text })
  expect((await again.next('history')).messages.map((one) => one.text)).toEqual(['gg'])
  // The old address, in links already sent, is the same place.
  expect(await (await at(after.port, old, '/api/info')).json()).toMatchObject({ name: 'Rooftop', online: 1 })
  await after.stop()
})

test('a room carries a live topic set by whoever leads or is inside, shown in /api/who, and cleared when empty', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true, accountKey: passKey, places: 'places.test', main: 'hub' })
  const host = 'hub.places.test'
  const at = (path: string, init: RequestInit = {}) => fetch(`http://localhost:${server.port}${path}`, { ...init, headers: { ...init.headers, host } })
  const ada = await person(server.port, 'x', { account: await pass('a-1', 'Ada', { aud: host }), host })
  const ben = await person(server.port, 'x', { account: await pass('a-2', 'Ben', { aud: host }), host })
  const [a] = await Promise.all([ada.next('welcome'), ben.next('welcome')])
  const lobby = a.channels.find((one) => one.kind === 'voice' && one.name === 'Lobby')!
  // Outside the room and not leading it: forbidden (Ben is not admin).
  ben.send({ t: 'topic', channel: lobby.id, topic: 'Too early' })
  expect((await ben.next('error')).code).toBe('forbidden')
  // Inside the room: anyone there can set its live topic, and /api/who carries it.
  ada.send({ t: 'voice', state: { channel: lobby.id, muted: false, deafened: false } })
  await ada.next('media')
  ben.send({ t: 'voice', state: { channel: lobby.id, muted: false, deafened: false } })
  await ben.next('media')
  ben.send({ t: 'topic', channel: lobby.id, topic: 'TBC Kara 21h · besoin 1 heal' })
  expect((await ada.next('channels', (m) => m.channels.find((c) => c.id === lobby.id)?.topic === 'TBC Kara 21h · besoin 1 heal')).channels.find((c) => c.id === lobby.id)?.topic).toBe('TBC Kara 21h · besoin 1 heal')
  const who = await (await at('/api/who', { method: 'POST', body: await pass('a-3', 'Cy', { aud: host }) })).json() as { rooms: { id: string; topic?: string }[] }
  expect(who.rooms.find((r) => r.id === lobby.id)?.topic).toBe('TBC Kara 21h · besoin 1 heal')
  // One person leaves while another stays: the topic stays.
  ada.send({ t: 'voice', state: null })
  await ben.next('member', (m) => m.member.id === a.me && !m.member.voice)
  const mid = await (await at('/api/who', { method: 'POST', body: await pass('a-3', 'Cy', { aud: host }) })).json() as { rooms: { id: string; topic?: string }[] }
  expect(mid.rooms.find((r) => r.id === lobby.id)?.topic).toBe('TBC Kara 21h · besoin 1 heal')
  // The last person leaves: the topic clears itself automatically.
  ben.send({ t: 'voice', state: null })
  await ada.next('channels', (m) => !m.channels.find((c) => c.id === lobby.id)?.topic)
  const after = await (await at('/api/who', { method: 'POST', body: await pass('a-3', 'Cy', { aud: host }) })).json() as { rooms: { id: string; topic?: string }[] }
  expect(after.rooms.find((r) => r.id === lobby.id)?.topic).toBeUndefined()
  await server.stop()
})

test('shared hub keeps permanent Lobby and auto-closes empty user rooms', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true, accountKey: passKey, places: 'places.test', main: 'hub', ephemeralMs: 120 })
  const host = 'hub.places.test'
  const at = (path: string, init: RequestInit = {}) => fetch(`http://localhost:${server.port}${path}`, { ...init, headers: { ...init.headers, host } })
  const ada = await person(server.port, 'x', { account: await pass('a-1', 'Ada', { aud: host }), host })
  const ben = await person(server.port, 'x', { account: await pass('a-2', 'Ben', { aud: host }), host })
  const [a, b] = await Promise.all([ada.next('welcome'), ben.next('welcome')])
  const lobby = a.channels.find((one) => one.kind === 'voice' && one.name === 'Lobby')!
  // Permanent Lobby cannot be deleted even by admin.
  ada.send({ t: 'channel', op: 'delete', id: lobby.id })
  expect((await ada.next('error')).code).toBe('forbidden')
  // Ben, a mod of the hub, creates an ephemeral room and joins it: everyone sees it in /api/who.
  ada.send({ t: 'moderate', op: 'mod', member: b.me })
  await ben.next('member', (m) => m.member.id === b.me && m.member.mod === true)
  ben.send({ t: 'channel', op: 'create', name: 'Dota', kind: 'voice' })
  ben.send({ t: 'channel', op: 'create', name: 'Dota', kind: 'text' })
  const created = await ben.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'Dota'))
  const dota = created.channels.find((c) => c.kind === 'voice' && c.name === 'Dota')!
  ben.send({ t: 'voice', state: { channel: dota.id, muted: false, deafened: false } })
  await ben.next('media')
  const outsiderWho = await (await at('/api/who', { method: 'POST', body: await pass('a-3', 'Cy', { aud: host }) })).json() as { rooms: { id: string }[] }
  expect(outsiderWho.rooms.some((r) => r.id === dota.id)).toBe(true)
  // Ben leaves: once the grace period passes, both voice and text channels disappear automatically.
  ben.send({ t: 'voice', state: null })
  const cleaned = await ada.next('channels', (m) => !m.channels.some((c) => c.name === 'Dota'))
  expect(cleaned.channels.some((c) => c.name === 'Dota')).toBe(false)
  expect(cleaned.channels.some((c) => c.name === 'Lobby')).toBe(true)
  // Another person creating a room with the same name as an empty ephemeral room reclaims it immediately.
  ben.send({ t: 'channel', op: 'create', name: 'Hopla', kind: 'voice' })
  await ben.next('channels', (m) => m.channels.some((c) => c.name === 'Hopla' && c.owner === b.me))
  ada.send({ t: 'channel', op: 'create', name: 'hopla', kind: 'voice' })
  const reclaimed = await ada.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'hopla' && c.owner === a.me))
  expect(reclaimed.channels.some((c) => c.kind === 'voice' && c.name === 'hopla' && c.owner === a.me)).toBe(true)
  await server.stop()
})

test('a room\'s picture: whoever leads it puts, changes or takes it away, a picture only, sent with the room, and off the disk once nothing shows it', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true, places: 'places.test', main: 'hub', accountKey: passKey })
  const host = 'hub.places.test'
  const upload = (token: string, body: Uint8Array, query = '') => fetch(`http://localhost:${server.port}/api/files${query}`, { method: 'POST', body, headers: { authorization: `Bearer ${token}`, host } })
  const served = (id: string) => fetch(`http://localhost:${server.port}/files/${id}`, { headers: { host } })
  const ada = await person(server.port, 'Ada', { account: await pass('a-1', 'Ada', { aud: host }), host })
  await ada.next('welcome')
  const ben = await person(server.port, 'Ben', { account: await pass('a-2', 'Ben', { aud: host }), host })
  const b = await ben.next('welcome')
  const zoe = await person(server.port, 'Zoe', { account: await pass('a-3', 'Zoe', { aud: host }), host })
  const z = await zoe.next('welcome')
  const eve = await person(server.port, 'Eve', { account: await pass('a-4', 'Eve', { aud: host }), host })
  const e = await eve.next('welcome')
  const squad = await giveRoom(ada, ben, b.me, 'Squad')
  const first = (await (await upload(b.upload!, DOT)).json()) as { id: string }
  // The same picture with a gamma of its own, inside it: what follows its end is taken off on arrival.
  const withGamma = (gamma: number) => new Uint8Array([...DOT.slice(0, 33), 0, 0, 0, 4, 0x67, 0x41, 0x4d, 0x41, 0, 0, 0, gamma, 0, 0, 0, 0, ...DOT.slice(33)])
  const second = (await (await upload(b.upload!, withGamma(1))).json()) as { id: string }
  const pdf = (await (await upload(b.upload!, new TextEncoder().encode('%PDF-1.7\n1 0 obj <<>> endobj\n%%EOF\n'), '?name=guide.pdf')).json()) as { id: string; type: string }
  expect(pdf.type).toBe('application/pdf')
  // Someone who does not lead it: refused.
  eve.send({ t: 'roomcfg', channel: squad.id, image: first.id })
  expect((await eve.next('error')).code).toBe('forbidden')
  // A file that is not a picture, or none at all: refused.
  ben.send({ t: 'roomcfg', channel: squad.id, image: pdf.id })
  expect((await ben.next('error')).code).toBe('bad')
  ben.send({ t: 'roomcfg', channel: squad.id, image: 'nothing' })
  expect((await ben.next('error')).code).toBe('bad')
  // Its owner puts it: everyone has it with the room, and so does who looks from outside.
  ben.send({ t: 'roomcfg', channel: squad.id, image: first.id })
  expect((await eve.next('channels', (m) => !!m.channels.find((c) => c.id === squad.id)?.image)).channels.find((c) => c.id === squad.id)!.image).toBe(first.id)
  const who = await (await fetch(`http://localhost:${server.port}/api/who`, { method: 'POST', body: await pass('a-4', 'Eve', { aud: host }), headers: { host } })).json() as { rooms: { id: string; image?: string }[] }
  expect(who.rooms.find((r) => r.id === squad.id)?.image).toBe(first.id)
  // A moderator of the room changes it: the first picture leaves the disk, nothing shows it any more.
  ben.send({ t: 'room', op: 'mod', channel: squad.id, member: z.me })
  await zoe.next('channels', (m) => !!m.channels.find((c) => c.id === squad.id)?.mods?.includes(z.me))
  zoe.send({ t: 'roomcfg', channel: squad.id, image: second.id })
  await eve.next('channels', (m) => m.channels.find((c) => c.id === squad.id)?.image === second.id)
  expect((await served(first.id)).status).toBe(404)
  // A picture someone also wears as their photo stays when the room lets it go.
  eve.send({ t: 'avatar', file: second.id })
  await eve.next('member', (m) => m.member.id === e.me && m.member.avatar === second.id)
  ben.send({ t: 'roomcfg', channel: squad.id, image: null })
  await eve.next('channels', (m) => !!m.channels.find((c) => c.id === squad.id) && !m.channels.find((c) => c.id === squad.id)!.image)
  expect((await served(second.id)).status).toBe(200)
  expect(existsSync(join(data, 'places', 'hub', 'files', second.id))).toBe(true)
  // The room deleted: its picture goes with it.
  const third = (await (await upload(b.upload!, withGamma(2))).json()) as { id: string }
  ben.send({ t: 'roomcfg', channel: squad.id, image: third.id })
  await eve.next('channels', (m) => m.channels.find((c) => c.id === squad.id)?.image === third.id)
  ben.send({ t: 'channel', op: 'delete', id: squad.id })
  await eve.next('channels', (m) => !m.channels.some((c) => c.id === squad.id))
  expect((await served(third.id)).status).toBe(404)
  expect(existsSync(join(data, 'places', 'hub', 'files', third.id))).toBe(false)
  await server.stop()
})

test('an account forgotten takes its pictures off the disk, but never one a room or the server still shows', () => {
  const store = openStore(folder())
  store.admit('m-1', 'Ada')
  const room = store.createChannel('Squad', 'voice', 'm-1')
  const shown = { id: 'a'.repeat(32), type: 'image/png', width: 1, height: 1 }
  const icon = { id: 'b'.repeat(32), type: 'image/png', width: 1, height: 1 }
  const unshown = { id: 'c'.repeat(32), type: 'image/png', width: 1, height: 1 }
  for (const one of [shown, icon, unshown]) store.addFile(one, 10, 'm-1')
  store.setImage(room.id, shown.id)
  store.setSetting('icon', icon.id)
  expect(store.forgetMember('m-1').files).toEqual([unshown.id])
  expect(store.file(shown.id)).not.toBeNull()
  expect(store.file(icon.id)).not.toBeNull()
  store.close()
})

test('an account forgotten leaves nothing read', () => {
  const dir = folder()
  const store = openStore(dir)
  store.admit('m-1', 'Ada')
  store.admit('m-2', 'Mat')
  const room = store.createChannel('general', 'text')
  store.write(room.id, 'm-1', 'mine')
  const his = store.write(room.id, 'm-2', 'his')
  store.setReadUpTo('m-1', room.id, his.id)
  store.forgetMember('m-1')
  expect(store.readUpTo('m-1', room.id)).toBeNull()
  store.close()
})

test('private hub rooms: hidden from outsiders, voice presence scrubbed, invite key unlock, rotate, revoke, and mid-call toggle', async () => {
  const data = folder()
  const server = start({ legacyRoomKeys: true, port: 0, data, quiet: true, places: 'places.test', main: 'hub', accountKey: passKey })
  const host = 'hub.places.test'
  try {
    const owner = await person(server.port, 'Ayk', { account: await pass('priv-owner', 'Ayk', { aud: host }), host })
    const ownerW = await owner.next('welcome')
    const friend = await person(server.port, 'Heri', { account: await pass('priv-friend', 'Heri', { aud: host }), host })
    const friendW = await friend.next('welcome')
    const outsider = await person(server.port, 'Stranger', { account: await pass('priv-out', 'Stranger', { aud: host }), host })
    const outsiderW = await outsider.next('welcome')

    // 1. Create a private room directly (`closed: true`).
    owner.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'voice', closed: true })
    const createdCh = await owner.next('channels', (m) => m.channels.some((c) => c.name === 'Squad'))
    const priv = createdCh.channels.find((c) => c.name === 'Squad')!
    expect(priv.closed).toBe(true)
    expect(priv.inviteCode).toBeTruthy()
    expect(priv.owner).toBe(ownerW.me)

    // Outsider does NOT see Squad in welcome / channels list or /api/who.
    const out2Pass = await pass('priv-out2', 'Stranger2', { aud: host })
    const outsider2 = await person(server.port, 'Stranger2', { account: out2Pass, host })
    const out2W = await outsider2.next('welcome')
    expect(out2W.channels.some((c) => c.id === priv.id)).toBe(false)
    const who = await fetch(`http://127.0.0.1:${server.port}/api/who`, { method: 'POST', headers: { Host: host }, body: out2Pass }).then((r) => r.json()) as { rooms: { id: string }[] }
    expect(who.rooms.some((r) => r.id === priv.id)).toBe(false)

    // 2. Owner joins voice in the private room -> outsider must NOT see owner's voice location!
    owner.send({ t: 'voice', state: { channel: priv.id, muted: false, deafened: false } })
    await owner.next('member', (m) => m.member.id === ownerW.me && m.member.voice?.channel === priv.id)
    const out3 = await person(server.port, 'Stranger3', { account: await pass('priv-out3', 'Stranger3', { aud: host }), host })
    const out3W = await out3.next('welcome')
    const ownerSeenByOut = out3W.members.find((m) => m.id === ownerW.me)
    expect(ownerSeenByOut?.voice).toBeUndefined()

    // 3. Friend without key cannot join voice, cannot read history, and wrong key fails with `private_room`.
    friend.send({ t: 'voice', state: { channel: priv.id, muted: false, deafened: false } })
    expect((await friend.next('error')).code).toBe('private_room')
    friend.send({ t: 'room_unlock', channel: priv.id, key: 'wrong-key' })
    expect((await friend.next('error')).code).toBe('private_room')

    // 4. Unlocking with the real inviteCode grants persistent access and reveals the room & voice occupant.
    friend.send({ t: 'room_unlock', channel: priv.id, key: priv.inviteCode! })
    const unlocked = await friend.next('room_unlocked')
    expect(unlocked.channel).toBe(priv.id)
    const friendCh = await friend.next('channels', (m) => m.channels.some((c) => c.id === priv.id))
    expect(friendCh.channels.find((c) => c.id === priv.id)?.closed).toBe(true)

    // Friend can now join voice in the private room!
    friend.send({ t: 'voice', state: { channel: priv.id, muted: false, deafened: false } })
    await friend.next('member', (m) => m.member.id === friendW.me && m.member.voice?.channel === priv.id)

    // 5. Rotating the private invite link invalidates the old link for new outsiders while keeping existing unlocked friend.
    const oldKey = priv.inviteCode!
    owner.send({ t: 'roomcfg', channel: priv.id, rotateKey: true })
    const rotated = await owner.next('channels', (m) => m.channels.some((c) => c.id === priv.id && c.inviteCode !== oldKey))
    const newKey = rotated.channels.find((c) => c.id === priv.id)!.inviteCode!
    expect(newKey).not.toBe(oldKey)

    outsider.send({ t: 'room_unlock', channel: priv.id, key: oldKey })
    expect((await outsider.next('error')).code).toBe('private_room')

    // 6. Revoking friend removes their room key and drops them from private voice.
    const beforeRevoke = new Set(friend.inbox)
    owner.send({ t: 'roomcfg', channel: priv.id, revoke: friendW.me })
    await friend.next('member', (m) => !beforeRevoke.has(m) && m.member.id === friendW.me && !m.member.voice)
    friend.send({ t: 'voice', state: { channel: priv.id, muted: false, deafened: false } })
    expect((await friend.next('error')).code).toBe('private_room')

    // 7. Turning an active public room private seeds current voice peers so friends mid-call stay in!
    owner.send({ t: 'channel', op: 'create', name: 'PublicThenPriv', kind: 'voice' })
    const pubChMsg = await owner.next('channels', (m) => m.channels.some((c) => c.name === 'PublicThenPriv'))
    const pub = pubChMsg.channels.find((c) => c.name === 'PublicThenPriv')!
    expect(pub.closed).toBeUndefined()
    friend.send({ t: 'voice', state: { channel: pub.id, muted: false, deafened: false } })
    await friend.next('member', (m) => m.member.id === friendW.me && m.member.voice?.channel === pub.id)
    owner.send({ t: 'roomcfg', channel: pub.id, closed: true })
    const nowPriv = await owner.next('channels', (m) => m.channels.some((c) => c.id === pub.id && c.closed === true))
    expect(nowPriv.channels.find((c) => c.id === pub.id)?.keys).toContain(friendW.me)
    // Friend can leave and re-enter because they were seeded into room_keys.
    friend.send({ t: 'voice', state: null })
    await friend.next('member', (m) => m.member.id === friendW.me && !m.member.voice)
    friend.send({ t: 'voice', state: { channel: pub.id, muted: false, deafened: false } })
    await friend.next('member', (m) => m.member.id === friendW.me && m.member.voice?.channel === pub.id)

    expect(outsiderW.me).toBeTruthy()
    for (const one of [owner, friend, outsider, outsider2, out3]) one.socket.close()
  } finally {
    await server.stop()
  }
})

test('Usage counts a signed-in Hub reader once, excludes guests and stops counting after a post', async () => {
  const host = 'hub.places.test'
  const server = start({
    port: 0,
    data: folder(),
    quiet: true,
    media: false,
    accountKey: passKey,
    places: 'places.test',
    main: 'hub',
    adminExtension: ({ office }) => ({
      route: ({ json }, path) => path === '/api/admin/usage' ? json({ usage: office.hooks.usage?.() }) : null,
    }),
  })
  try {
    server.admin.setRole('system', 'acc-boss', 'team')
    const token = await pass('acc-boss', 'Boss', { aud: 'new.places.test' })
    const counts = async () => {
      const url = new URL('https://new.places.test/api/admin/usage')
      const res = await server.admin.handle(new Request(url.href, { headers: { authorization: 'Bearer ' + token } }), url)
      return ((await res!.json()) as { usage: { silentHub: unknown } }).usage.silentHub
    }
    const reader = await person(server.port, 'x', { account: await pass('acc-reader', 'Ada', { aud: host }), host })
    const channel = (await reader.next('welcome')).channels.find(c => c.kind === 'text')!.id
    const guest = await person(server.port, 'Guest', { host, asGuest: true })
    expect((await guest.next('refused')).reason).toBe('identity')
    guest.socket.close()
    expect(await counts()).toEqual({ day: 0, week: 0 })
    for (let i = 0; i < 2; i++) {
      reader.send({ t: 'history', channel })
      await reader.next('history')
    }
    expect(await counts()).toEqual({ day: 1, week: 1 })
    reader.send({ t: 'say', channel, text: 'hello' })
    await reader.next('message')
    expect(await counts()).toEqual({ day: 0, week: 0 })
  } finally { await server.stop() }
})
