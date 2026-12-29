// Calls: passes for a room, its size, AFK, devices, wizz, sounds, and the note after a call.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { createHmac } from 'node:crypto'
import { start } from '../../host/start'
import { CALL_MAX } from '../../../shared/protocol'
import { openStore } from '../../place/store'
import { adminKey, folder, folders, pass, passKey, person, welcomeOf } from './kit'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('in AFK nobody talks, whatever their client says: the pass cannot send and everyone sees the mic off', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const afk = server.store.createChannel('AFK', 'voice').id
  const ada = await person(server.port, 'Ada')
  await ada.next('welcome')
  ada.send({ t: 'voice', state: { channel: afk, muted: false, deafened: false } })
  const pass = await ada.next('media')
  const claims = JSON.parse(Buffer.from(pass.token.split('.')[1]!, 'base64url').toString()) as { video: { canPublish: boolean; canSubscribe: boolean } }
  expect([claims.video.canPublish, claims.video.canSubscribe]).toEqual([false, true])
  expect((await ada.next('member', (message) => message.member.voice?.channel === afk)).member.voice?.muted).toBe(true)
})

test('entering a voice channel gives a pass for its room alone, signed for the media server', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const lounge = server.store.channels().find((channel) => channel.kind === 'voice')!.id
  const general = server.store.channels().find((channel) => channel.kind === 'text')!.id
  const ada = await person(server.port, 'Ada')
  const me = (await ada.next('welcome')).me
  ada.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  const pass = await ada.next('media')
  expect([pass.channel, pass.url]).toEqual([lounge, 'wss://media.example.com'])
  const [head, body, signature] = pass.token.split('.')
  expect(createHmac('sha256', 'a secret shared with the media server').update(`${head}.${body}`).digest('base64url')).toBe(signature!)
  const claims = JSON.parse(Buffer.from(body!, 'base64url').toString()) as { iss: string; sub: string; name: string; exp: number; video: Record<string, unknown> }
  expect([claims.iss, claims.sub, claims.name]).toEqual(['testkey', me, 'Ada'])
  // Data, for the soundbox: a sound played to the room goes to everyone in it through the media server.
  expect(claims.video).toEqual({ room: lounge, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true })
  expect(claims.exp).toBeGreaterThan(Date.now() / 1000)
  // Saying what changed in the call gives no second pass; a text channel is not a room.
  ada.send({ t: 'voice', state: { channel: lounge, muted: true, deafened: false, cam: true } })
  expect((await ada.next('member', (message) => !!message.member.voice?.muted)).member.voice).toEqual({ channel: lounge, muted: true, deafened: false, cam: true })
  // A screen says the layers it goes out in, written again by the server; anything else is left out.
  ada.send({ t: 'voice', state: { channel: lounge, muted: true, deafened: false, screen: true, layers: '360p30,720p60' } })
  expect((await ada.next('member', (message) => !!message.member.voice?.screen)).member.voice).toEqual({ channel: lounge, muted: true, deafened: false, screen: true, layers: '360p30,720p60' })
  ada.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false, screen: true, layers: '<b>Léa</b>' } })
  expect((await ada.next('member', (message) => message.member.voice?.muted === false && !!message.member.voice.screen)).member.voice).toEqual({ channel: lounge, muted: false, deafened: false, screen: true })
  ada.send({ t: 'voice', state: { channel: general, muted: false, deafened: false } })
  expect((await ada.next('error')).code).toBe('bad')
  expect(ada.inbox.some((message) => message.t === 'media')).toBe(false)
  await server.stop()
  // A server without a media server says so, and nobody is shown in a call that cannot be.
  const bare = start({ port: 0, data: folder(), quiet: true, media: false })
  const ben = await person(bare.port, 'Ben')
  await ben.next('welcome')
  ben.send({ t: 'voice', state: { channel: bare.store.channels().find((channel) => channel.kind === 'voice')!.id, muted: false, deafened: false } })
  expect((await ben.next('error')).code).toBe('no_media')
  expect(ben.inbox.some((message) => message.t === 'member' && !!message.member.voice)).toBe(false)
  await bare.stop()
})

test('a voice channel takes CALL_MAX people and tells the next one it is full', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const lounge = server.store.channels().find((channel) => channel.kind === 'voice')!.id
  const crowd = await Promise.all(Array.from({ length: CALL_MAX + 1 }, (_, index) => person(server.port, `P${index}`)))
  for (const one of crowd) await one.next('welcome')
  const last = crowd.pop()!
  for (const one of crowd) one.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await new Promise((resolve) => setTimeout(resolve, 200))
  last.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  expect((await last.next('error')).code).toBe('call_full')
  await server.stop()
})

test('a socket that floods is told to slow down', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  const general = (await ada.next('welcome')).channels.find((channel) => channel.kind === 'text')!.id
  for (let index = 0; index < 40; index += 1) ada.send({ t: 'say', channel: general, text: 'again' })
  expect((await ada.next('error')).code).toBe('slow_down')
  expect(server.store.history(general).messages.length).toBeLessThan(25)
  await server.stop()
})

test('the same person from a second place is here twice, and their call is on one device', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, voiceGraceMs: 120 })
  const lounge = server.store.channels().find((channel) => channel.kind === 'voice')!.id
  const first = await person(server.port, 'Ada')
  const welcome = await first.next('welcome')
  const second = await person(server.port, 'Ada', { pair: first.pair })
  expect((await second.next('welcome')).me).toBe(welcome.me)
  expect(server.store.members().length).toBe(1)
  // What one writes, both read.
  second.send({ t: 'say', channel: welcome.channels.find((channel) => channel.kind === 'text')!.id, text: 'from my phone' })
  expect((await first.next('message')).message.text).toBe('from my phone')
  expect((await second.next('message')).message.text).toBe('from my phone')
  // A call entered on the second device moves there, and ends when that device goes after the grace window.
  first.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await first.next('media')
  second.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await second.next('media')
  expect((await first.next('error')).code).toBe('call_moved')
  // The device that lost the call saying « I left » ends nothing.
  first.send({ t: 'voice', state: null })
  const ben = await person(server.port, 'Ben')
  expect((await ben.next('welcome')).members.find((member) => member.id === welcome.me)?.voice?.channel).toBe(lounge)
  second.socket.close()
  const reconnecting = await ben.next('member', (message) => message.member.id === welcome.me && !!message.member.voice?.reconnecting)
  expect(reconnecting.member.online).toBe(true)
  expect(reconnecting.member.voice?.channel).toBe(lounge)
  const gone = await ben.next('member', (message) => message.member.id === welcome.me && !message.member.voice)
  expect(gone.member.online).toBe(true)
  first.socket.close()
  await server.stop()
})

test('a device saying again where it was never takes the call back from the device that holds it', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, voiceGraceMs: 120 })
  const lounge = server.store.channels().find((channel) => channel.kind === 'voice')!.id
  const laptop = await person(server.port, 'Ada')
  const me = (await laptop.next('welcome')).me
  laptop.send({ t: 'device', op: 'code' })
  const { code } = await laptop.next('code')
  const phone = await person(server.port, '', { code })
  expect((await phone.next('welcome')).me).toBe(me)
  const state = { channel: lounge, muted: false, deafened: false }
  laptop.send({ t: 'voice', state })
  await laptop.next('media')
  // Walking in on the phone takes the call there.
  phone.send({ t: 'voice', state })
  await phone.next('media')
  expect((await laptop.next('error')).code).toBe('call_moved')
  // The laptop back from a dropped connection, or muting, only says where it was: the phone keeps the call.
  laptop.send({ t: 'voice', state: { ...state, muted: true }, resume: true })
  expect((await laptop.next('error')).code).toBe('call_moved')
  phone.send({ t: 'voice', state: { ...state, muted: true }, resume: true })
  const ben = await person(server.port, 'Ben')
  expect((await ben.next('welcome')).members.find((member) => member.id === me)?.voice?.muted).toBe(true)
  expect(phone.inbox.some((message) => message.t === 'error')).toBe(false)
  // The same device back on a new connection is still that device: its call goes on.
  const phoneAgain = await person(server.port, '', { pair: phone.pair })
  await phoneAgain.next('welcome')
  phoneAgain.send({ t: 'voice', state, resume: true })
  await phoneAgain.next('media')
  // Asked for on the laptop, it moves back: once, and only when asked.
  laptop.send({ t: 'voice', state })
  await laptop.next('media')
  expect((await phoneAgain.next('error')).code).toBe('call_moved')
  for (const one of [laptop, phone, phoneAgain, ben]) one.socket.close()
  await server.stop()
})

test('a wizz in a room\'s call shakes everyone in it but its author, never the rest of the place, one every ten seconds, and is refused outside, in AFK and to the silenced', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey: passKey })
  const host = 'hub.places.test'
  const nap = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms))
  const ada = await person(server.port, 'Ada', { account: await pass('a-1', 'Ada', { aud: host }), host })
  const a = await ada.next('welcome')
  const ben = await person(server.port, 'Ben', { account: await pass('a-2', 'Ben', { aud: host }), host })
  const b = await ben.next('welcome')
  const zoe = await person(server.port, 'Zoe', { account: await pass('a-3', 'Zoe', { aud: host }), host })
  const z = await zoe.next('welcome')
  const eve = await person(server.port, 'Eve', { account: await pass('a-4', 'Eve', { aud: host }), host })
  await eve.next('welcome')
  ada.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'voice', ephemeral: false })
  ada.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'text' })
  const made = await ada.next('channels', (m) => m.channels.some((c) => c.name === 'Squad' && c.kind === 'text'))
  const squad = made.channels.find((c) => c.name === 'Squad' && c.kind === 'voice')!
  const squadText = made.channels.find((c) => c.name === 'Squad' && c.kind === 'text')!
  for (const one of [ada, ben, zoe]) {
    one.send({ t: 'voice', state: { channel: squad.id, muted: true, deafened: false } })
    await one.next('media')
  }
  // Ben and Zoe shake; Ada, who sent it, and Eve, on the place but not in the call, do not. No text message is written anywhere.
  ada.send({ t: 'wizz', channel: squad.id })
  expect(await ben.next('wizz')).toEqual({ t: 'wizz', channel: squad.id, from: a.me })
  expect(await zoe.next('wizz')).toEqual({ t: 'wizz', channel: squad.id, from: a.me })
  await nap()
  expect([...ada.inbox, ...eve.inbox].filter((m) => m.t === 'wizz')).toEqual([])
  expect([...ada.inbox, ...ben.inbox, ...zoe.inbox, ...eve.inbox].filter((m) => m.t === 'message' && m.message.wizz)).toEqual([])
  // Nothing was written to the text channel.
  eve.send({ t: 'history', channel: squadText.id })
  expect((await eve.next('history')).messages).toEqual([])
  // One every ten seconds from one person in one room; another one in the call still may.
  ada.send({ t: 'wizz', channel: squad.id })
  ben.send({ t: 'wizz', channel: squad.id })
  expect(await ada.next('wizz')).toEqual({ t: 'wizz', channel: squad.id, from: b.me })
  await zoe.next('wizz', (m) => m.from === b.me)
  await nap()
  expect(zoe.inbox.filter((m) => m.t === 'wizz')).toEqual([])
  // Outside the call: refused, nobody shaken.
  eve.send({ t: 'wizz', channel: squad.id })
  expect((await eve.next('error')).code).toBe('forbidden')
  // In AFK nobody talks, nor shakes.
  ada.send({ t: 'channel', op: 'create', name: 'AFK', kind: 'voice', ephemeral: false })
  const afk = (await eve.next('channels', (m) => m.channels.some((c) => c.name === 'AFK'))).channels.find((c) => c.name === 'AFK')!.id
  eve.send({ t: 'voice', state: { channel: afk, muted: true, deafened: false } })
  await eve.next('media')
  eve.send({ t: 'wizz', channel: afk })
  expect((await eve.next('error')).code).toBe('bad')
  // Silenced by whoever leads the room: no wizz from them there.
  ada.send({ t: 'room', op: 'mute', channel: squad.id, member: z.me })
  await zoe.next('room_muted')
  zoe.send({ t: 'wizz', channel: squad.id })
  expect((await zoe.next('error')).code).toBe('forbidden')
  await nap()
  expect([...ada.inbox, ...ben.inbox, ...zoe.inbox, ...eve.inbox].filter((m) => m.t === 'wizz')).toEqual([])
  await server.stop()
})

test('creating a voice room never auto-creates a text channel, and its wizz shakes peers without writing to any text channel', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey: passKey })
  const host = 'hub.places.test'
  const ada = await person(server.port, 'Ada', { account: await pass('w-1', 'Ada', { aud: host }), host })
  const a = await ada.next('welcome')
  const ben = await person(server.port, 'Ben', { account: await pass('w-2', 'Ben', { aud: host }), host })
  await ben.next('welcome')
  ada.send({ t: 'channel', op: 'create', name: 'Room with Ada', kind: 'voice', ephemeral: false })
  const made = await ada.next('channels', (m) => m.channels.some((c) => c.name === 'Room with Ada' && c.kind === 'voice'))
  const room = made.channels.find((c) => c.name === 'Room with Ada' && c.kind === 'voice')!
  expect(room.textId).toBeUndefined()
  expect(made.channels.some((c) => c.name === 'Room with Ada' && c.kind === 'text')).toBe(false)
  for (const one of [ada, ben]) {
    one.send({ t: 'voice', state: { channel: room.id, muted: true, deafened: false } })
    await one.next('media')
  }
  ada.send({ t: 'wizz', channel: room.id })
  expect(await ben.next('wizz')).toEqual({ t: 'wizz', channel: room.id, from: a.me })
  const firstText = a.channels.find((c) => c.kind === 'text')!
  ben.send({ t: 'history', channel: firstText.id })
  expect((await ben.next('history')).messages.some((m) => m.wizz)).toBe(false)
  await server.stop()
})

test('a standalone voice room stays voice-only at start, and a wizz never writes into any text channel', async () => {
  const data = folder()
  const seed = openStore(data)
  const lonely = seed.createChannel('Room with Heri', 'voice')
  seed.close()
  const server = start({ port: 0, data, quiet: true })
  const ada = await person(server.port, 'Ada', { admin: adminKey(server) })
  const a = await ada.next('welcome')
  const ben = await person(server.port, 'Ben')
  await ben.next('welcome')
  expect(a.channels.some((c) => c.kind === 'text' && c.name === 'Room with Heri')).toBe(false)
  const first = a.channels.filter((c) => c.kind === 'text').sort((x, y) => x.position - y.position)[0]
  for (const one of [ada, ben]) {
    one.send({ t: 'voice', state: { channel: lonely.id, muted: true, deafened: false } })
    await one.next('media')
  }
  ada.send({ t: 'wizz', channel: lonely.id })
  expect(await ben.next('wizz')).toEqual({ t: 'wizz', channel: lonely.id, from: a.me })
  if (first) {
    ben.send({ t: 'history', channel: first.id })
    expect((await ben.next('history')).messages.some((m) => m.wizz)).toBe(false)
  }
  await server.stop()
})

test('a room\'s moderator silences a wizz there until it is lifted, leaving and coming back included, and never in another room', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey: passKey })
  const host = 'hub.places.test'
  const ada = await person(server.port, 'Ada', { account: await pass('a-1', 'Ada', { aud: host }), host })
  await ada.next('welcome')
  const zoe = await person(server.port, 'Zoe', { account: await pass('a-3', 'Zoe', { aud: host }), host })
  const z = await zoe.next('welcome')
  ada.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'voice', ephemeral: false })
  ada.send({ t: 'channel', op: 'create', name: 'Crew', kind: 'voice', ephemeral: false })
  const made = await ada.next('channels', (m) => m.channels.some((c) => c.name === 'Crew'))
  const squad = made.channels.find((c) => c.name === 'Squad')!.id
  const crew = made.channels.find((c) => c.name === 'Crew')!.id
  const enter = async (channel: string) => {
    zoe.send({ t: 'voice', state: { channel, muted: true, deafened: false } })
    await zoe.next('media', (m) => m.channel === channel)
  }
  ada.send({ t: 'voice', state: { channel: squad, muted: true, deafened: false } })
  await ada.next('media')
  await enter(squad)
  ada.send({ t: 'room', op: 'mute', channel: squad, member: z.me })
  await zoe.next('room_muted')
  zoe.send({ t: 'wizz', channel: squad })
  expect((await zoe.next('error')).code).toBe('forbidden')
  // Another room: her wizz goes.
  ada.send({ t: 'voice', state: { channel: crew, muted: true, deafened: false } })
  await ada.next('media', (m) => m.channel === crew)
  await enter(crew)
  zoe.send({ t: 'wizz', channel: crew })
  expect(await ada.next('wizz')).toEqual({ t: 'wizz', channel: crew, from: z.me })
  // Back in the first one, after leaving it: the silence stayed, until Ada lifts it.
  ada.send({ t: 'voice', state: { channel: squad, muted: true, deafened: false } })
  await ada.next('media', (m) => m.channel === squad)
  await enter(squad)
  zoe.send({ t: 'wizz', channel: squad })
  expect((await zoe.next('error')).code).toBe('forbidden')
  ada.send({ t: 'room', op: 'unmute', channel: squad, member: z.me })
  await zoe.next('room_unmuted')
  zoe.send({ t: 'wizz', channel: squad })
  expect(await ada.next('wizz', (m) => m.channel === squad)).toEqual({ t: 'wizz', channel: squad, from: z.me })
  await server.stop()
})

test('a sound played to a room\'s call goes to the others in the call, never as a line of its text, one every two seconds, refused outside the call or when silenced', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey: passKey })
  const host = 'hub.places.test'
  const nap = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms))
  const ada = await person(server.port, 'Ada', { account: await pass('a-1', 'Ada', { aud: host }), host })
  const a = await ada.next('welcome')
  const ben = await person(server.port, 'Ben', { account: await pass('a-2', 'Ben', { aud: host }), host })
  const b = await ben.next('welcome')
  const eve = await person(server.port, 'Eve', { account: await pass('a-4', 'Eve', { aud: host }), host })
  await eve.next('welcome')
  ada.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'voice', ephemeral: false })
  ada.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'text' })
  const made = await ada.next('channels', (m) => m.channels.some((c) => c.name === 'Squad' && c.kind === 'text'))
  const squad = made.channels.find((c) => c.name === 'Squad' && c.kind === 'voice')!.id
  const squadText = made.channels.find((c) => c.name === 'Squad' && c.kind === 'text')!.id
  for (const one of [ada, ben]) {
    one.send({ t: 'voice', state: { channel: squad, muted: true, deafened: false } })
    await one.next('media')
  }
  const lines = (who: typeof ada) => who.inbox.filter((m) => m.t === 'message' && !m.message.event)
  // One of Rooftop's: to the others in the call (not oneself, not outsiders), and no line in the room's text.
  ada.send({ t: 'sound', channel: squad, sound: { box: 'airhorn' } })
  expect(await ben.next('sound')).toEqual({ t: 'sound', channel: squad, from: a.me, sound: { box: 'airhorn' } })
  await nap()
  expect(ada.inbox.some((m) => m.t === 'sound')).toBe(false)
  expect(eve.inbox.some((m) => m.t === 'sound')).toBe(false)
  expect([...lines(ada), ...lines(ben), ...lines(eve)]).toEqual([])
  eve.send({ t: 'history', channel: squadText })
  expect((await eve.next('history')).messages.some((m) => !!m.sound)).toBe(false)
  // Rate-limited per person and room (ROOM_SOUND_EVERY): another in the call still may.
  ada.send({ t: 'sound', channel: squad, sound: { box: 'boo' } })
  ben.send({ t: 'sound', channel: squad, sound: { box: 'laugh' } })
  expect((await ada.next('sound')).sound).toEqual({ box: 'laugh' })
  await nap()
  expect(ben.inbox.some((m) => m.t === 'sound')).toBe(false)
  await nap(550)
  ada.send({ t: 'sound', channel: squad, sound: { box: 'boo' } })
  expect((await ben.next('sound')).sound).toEqual({ box: 'boo' })
  // Not a sound: refused.
  ben.send({ t: 'sound', channel: squad, sound: { box: 'nothing' } as never })
  expect((await ben.next('error')).code).toBe('bad')
  ben.send({ t: 'sound', channel: squad, sound: { file: '../x', name: 'x' } })
  expect((await ben.next('error')).code).toBe('bad')
  // One's own that the front desk does not keep for one: refused.
  ben.send({ t: 'sound', channel: squad, sound: { file: 'f'.repeat(32), name: 'Mon cri' } })
  expect((await ben.next('error')).code).toBe('bad')
  // Outside the call: refused.
  eve.send({ t: 'sound', channel: squad, sound: { box: 'airhorn' } })
  expect((await eve.next('error')).code).toBe('forbidden')
  // Silenced there by whoever leads it: refused.
  ada.send({ t: 'room', op: 'mute', channel: squad, member: b.me })
  await ben.next('room_muted')
  await nap(2000)
  ben.send({ t: 'sound', channel: squad, sound: { box: 'laugh' } })
  expect((await ben.next('error')).code).toBe('forbidden')
  expect([...lines(ada), ...lines(ben), ...lines(eve)]).toEqual([])
  await server.stop()
})

test('streamed soundboard relays sound_ui without double-play and works in readonly voice rooms', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada', { admin: adminKey(server) })
  const ben = await person(server.port, 'Ben')
  const [a, b] = await Promise.all([ada.next('welcome'), ben.next('welcome')])
  const squad = a.channels.find((c) => c.kind === 'voice')!.id

  ada.send({ t: 'voice', state: { channel: squad, muted: false, deafened: false } })
  ben.send({ t: 'voice', state: { channel: squad, muted: false, deafened: false } })
  await Promise.all([ada.next('media'), ben.next('media')])
  ada.inbox.splice(0)
  ben.inbox.splice(0)

  // 1. Streamed soundboard relays `sound_ui` (never legacy `sound`) so peers do not double-play WebRTC audio.
  ada.send({ t: 'sound', channel: squad, sound: { box: 'airhorn' }, streamed: true })
  const ui = await ben.next('sound_ui')
  expect(ui).toEqual({ t: 'sound_ui', channel: squad, from: a.me, sound: { box: 'airhorn' } })
  await Bun.sleep(80)
  expect(ben.inbox.some((m) => m.t === 'sound')).toBe(false)
  expect(ada.inbox.some((m) => m.t === 'sound_ui' || m.t === 'sound')).toBe(false)

  // 2. Legacy (non-streamed) soundboard still relays `sound` for backwards compatibility.
  ben.send({ t: 'sound', channel: squad, sound: { box: 'laugh' } })
  const legacy = await ada.next('sound')
  expect(legacy).toEqual({ t: 'sound', channel: squad, from: b.me, sound: { box: 'laugh' } })

  // 3. In a readonly room (text locked, voice speaking open), a non-admin speaker can still cast in voice
  //    without writing a text line to the readonly chat.
  ada.send({ t: 'roomcfg', channel: squad, readonly: true })
  await ben.next('channels', (m) => m.channels.some((c) => c.id === squad && c.readonly === true))
  await Bun.sleep(2100)
  ada.inbox.splice(0)
  ben.inbox.splice(0)
  ben.send({ t: 'sound', channel: squad, sound: { box: 'rimshot' }, streamed: true })
  const roUi = await ada.next('sound_ui')
  expect(roUi).toEqual({ t: 'sound_ui', channel: squad, from: b.me, sound: { box: 'rimshot' } })
  await Bun.sleep(80)
  expect(ada.inbox.some((m) => m.t === 'message')).toBe(false)

  await server.stop()
})

test('the note after voice in a room: asked once to the signed-in account that leaves by its own hand; guests are refused at the door', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey, places: 'places.test', usage: { rateAlways: true }, reconcileEvery: 0 })
  const lounge = server.store.channels().find((channel) => channel.kind === 'voice')!.id
  const guest = await person(server.port, 'Gus', { asGuest: true })
  expect((await guest.next('refused')).reason).toBe('identity')
  guest.socket.close()
  const lea = await person(server.port, 'Lea', { account: await pass('a-1', 'Lea') })
  await welcomeOf(lea)
  const ben = await person(server.port, 'Ben', { account: await pass('a-2', 'Ben') })
  await welcomeOf(ben)
  for (const one of [lea, ben]) {
    one.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
    await one.next('media')
  }
  await Bun.sleep(30)
  lea.send({ t: 'voice', state: null })
  const asked = await lea.next('rate_ask')
  expect(asked.ctx).toBe('voice')
  // Already asked for that session: signing out asks nothing more.
  lea.send({ t: 'rate_check' })
  await lea.next('rate_none')
  lea.send({ t: 'rate', ask: asked.ask, score: 2, reasons: ['crash'], text: 'ça a planté' })
  lea.send({ t: 'rate', ask: asked.ask, score: 5 })
  await Bun.sleep(50)
  const ratings = server.usage!.report().ratings
  expect(ratings.week).toMatchObject({ count: 1, asks: 1, avg: 2 })
  expect(ratings.words[0]).toMatchObject({ score: 2, reasons: ['crash'], text: 'ça a planté' })
  await server.stop()
})

test('sanction audio broadcast: room kick/ban and server remove/ban notify peers in voice and actor without hitting outsiders', async () => {
  const srv = start({ port: 0, data: folder(), quiet: true })
  try {
    const ada = await person(srv.port, 'Ada', { admin: adminKey(srv) })
    const a = await ada.next('welcome')
    const ben = await person(srv.port, 'Ben')
    const b = await ben.next('welcome')
    const zoe = await person(srv.port, 'Zoe')
    const z = await zoe.next('welcome')
    const eve = await person(srv.port, 'Eve')
    const e = await eve.next('welcome')
    const squad = a.channels.find((c) => c.kind === 'voice')!

    // Ada, Ben, Zoe join the same voice room; Eve stays outside voice.
    ada.send({ t: 'voice', state: { channel: squad.id, muted: false, deafened: false } })
    ben.send({ t: 'voice', state: { channel: squad.id, muted: false, deafened: false } })
    zoe.send({ t: 'voice', state: { channel: squad.id, muted: false, deafened: false } })
    await eve.next('member', (m) => m.member.id === z.me && m.member.voice?.channel === squad.id)
    eve.inbox.length = 0

    // 1. Room kick: target gets room_kicked (no banned), peer Ben and actor Ada get sanction kind=kick, outsider Eve gets none.
    ada.send({ t: 'room', op: 'kick', channel: squad.id, member: z.me })
    expect(await zoe.next('room_kicked')).toEqual({ t: 'room_kicked', channel: squad.id })
    expect(await ben.next('sanction')).toEqual({ t: 'sanction', kind: 'kick', channel: squad.id, member: z.me, actor: a.me })
    expect(await ada.next('sanction')).toEqual({ t: 'sanction', kind: 'kick', channel: squad.id, member: z.me, actor: a.me })
    await eve.next('member', (m) => m.member.id === z.me && !m.member.voice)
    expect(eve.inbox.filter((m) => m.t === 'sanction')).toEqual([])

    // 2. Room ban while Ada is outside voice: Zoe rejoins voice, Ada leaves voice, then Ada bans Zoe from room.
    zoe.send({ t: 'voice', state: { channel: squad.id, muted: false, deafened: false } })
    ada.send({ t: 'voice', state: null })
    await ben.next('member', (m) => m.member.id === z.me && m.member.voice?.channel === squad.id)
    await ben.next('member', (m) => m.member.id === a.me && !m.member.voice)
    eve.inbox.length = 0

    ada.send({ t: 'room', op: 'ban', channel: squad.id, member: z.me })
    expect(await zoe.next('room_kicked')).toEqual({ t: 'room_kicked', channel: squad.id, banned: true })
    expect(await ben.next('sanction')).toEqual({ t: 'sanction', kind: 'ban', channel: squad.id, member: z.me, actor: a.me })
    expect(await ada.next('sanction')).toEqual({ t: 'sanction', kind: 'ban', channel: squad.id, member: z.me, actor: a.me })
    await eve.next('member', (m) => m.member.id === z.me && !m.member.voice)
    expect(eve.inbox.filter((m) => m.t === 'sanction')).toEqual([])

    // 3. Server ban: Ben is in voice, Ada bans Ben from server -> Ben gets refused(banned), actor Ada gets sanction(ban).
    ada.send({ t: 'moderate', op: 'ban', member: b.me })
    expect((await ben.next('refused')).reason).toBe('banned')
    expect(await ada.next('sanction')).toEqual({ t: 'sanction', kind: 'ban', channel: squad.id, member: b.me, actor: a.me })
    expect(e.me).toBeTruthy()

    ada.socket.close(); ben.socket.close(); zoe.socket.close(); eve.socket.close()
  } finally {
    await srv.stop()
  }
})
