// Calls between friends and in groups, the device that holds one, the soundbox, sound lines, and the note after a call.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { start } from '../../host/start'
import type { Message } from '../../../shared/protocol'
import type { HomeClient } from '../../../shared/home'
import {
  accountKey, accountNamed, b64, device, folder, folders, friends, FRONT, hosting, keys, nap, placeSocket, three,
} from './kit'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('a call goes on on the device that walked in; another one saying again where it was never takes it back', async () => {
  const server = hosting()
  const { ada } = await three(server.port)
  const phone = await device(server.port, 'ada-id', 'Ada', 'a11ce0000000beef')
  await phone.next('welcome')
  const call = { t: 'voice', with: 'mat-id', muted: false, deafened: false } as const
  ada.send(call)
  await ada.next('media')
  phone.send(call)
  await phone.next('media')
  expect(await ada.next('moved')).toEqual({ t: 'moved', with: 'mat-id' })
  // Back from a dropped connection, the laptop only says where it was: the phone keeps the call.
  ada.send({ ...call, resume: true })
  expect(await ada.next('moved')).toEqual({ t: 'moved', with: 'mat-id' })
  // The phone back on a new connection is the same device, and its call goes on.
  const phoneAgain = await device(server.port, 'ada-id', 'Ada', 'a11ce0000000beef')
  await phoneAgain.next('welcome')
  phoneAgain.send({ ...call, resume: true })
  await phoneAgain.next('media')
  await nap()
  expect(ada.inbox.some((message) => message.t === 'media')).toBe(false)
  for (const one of [phone, phoneAgain]) one.close()
  await server.stop()
})

test('a call between friends rings, is answered, and is over when both left; a group call rings everyone', async () => {
  const server = hosting()
  const { ada, mat, zoe } = await three(server.port)
  ada.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
  const way = await ada.next('media')
  expect(way.with).toBe('mat-id')
  expect(way.url).toBe('wss://media.example.com')
  // Written in the conversation, and it rings on Mat's side.
  expect((await mat.next('note', (message) => message.note.call === true)).with).toBe('ada-id')
  expect(await mat.next('ring')).toEqual({ t: 'ring', with: 'ada-id', from: 'ada-id' })
  expect((await mat.next('call')).people.map((one) => one.id)).toEqual(['ada-id'])
  // A second device of Mat's opening the app hears it ring too.
  const phone = await device(server.port, 'mat-id', 'Mat')
  await phone.next('welcome')
  await phone.next('ring')
  // He answers on the computer: the ringing stops everywhere, Ada's too.
  mat.send({ t: 'voice', with: 'ada-id', muted: true, deafened: false, cam: true, screen: true, layers: '360p30,720p60,1080p60,4320p99' })
  expect((await mat.next('media')).with).toBe('ada-id')
  await phone.next('unring')
  await ada.next('unring')
  const both = await ada.next('call', (message) => message.people.length === 2)
  // Four layers is not an announcement: the server leaves it out rather than pass it on.
  expect(both.people.find((one) => one.id === 'mat-id')).toEqual({ id: 'mat-id', muted: true, deafened: false, cam: true, screen: true })
  // Zoe, not in this conversation, hears nothing of it and cannot come in.
  zoe.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
  expect((await zoe.next('error')).code).toBe('friends')
  mat.send({ t: 'voice', with: null })
  expect((await ada.next('call', (message) => message.people.length === 1)).people[0]?.id).toBe('ada-id')
  ada.send({ t: 'voice', with: null })
  expect((await mat.next('call', (message) => message.people.length === 0)).with).toBe('ada-id')

  ada.send({ t: 'group', with: 'mat-id', add: ['zoe-id'] })
  const { group } = await ada.next('group')
  zoe.send({ t: 'voice', with: group.id, muted: false, deafened: false })
  await zoe.next('media')
  expect((await ada.next('ring', (message) => message.with === group.id)).from).toBe('zoe-id')
  await mat.next('ring', (message) => message.with === group.id)
  // Mat says no: only his ringing stops; Ada's goes on.
  mat.send({ t: 'decline', with: group.id })
  await mat.next('unring', (message) => message.with === group.id)
  await nap(100)
  expect(ada.inbox.some((message) => message.t === 'unring')).toBe(false)
  await server.stop()
})

/** A WAV of so many seconds of silence, one channel at 48 kHz. */
function wav(seconds: number): Uint8Array {
  const data = Math.round(seconds * 48_000) * 2
  const bytes = new Uint8Array(44 + data)
  const view = new DataView(bytes.buffer)
  const put = (at: number, text: string): void => { for (let i = 0; i < 4; i += 1) bytes[at + i] = text.charCodeAt(i) }
  put(0, 'RIFF'); view.setUint32(4, 36 + data, true); put(8, 'WAVE'); put(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 48_000, true)
  view.setUint32(28, 96_000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); put(36, 'data'); view.setUint32(40, data, true)
  return bytes
}

test('the soundbox: one of Rooftop\'s or one of one\'s own, sent in a conversation, no more than one every three seconds', async () => {
  const server = hosting()
  const [, mat] = await friends(server.port)
  const again = await device(server.port, 'ada-id', 'Ada')
  const { upload, sounds } = await again.next('welcome')
  expect(sounds).toEqual([])
  const post = (body: Uint8Array | string, sound = true): Promise<Response> => fetch(`http://localhost:${server.port}/api/home/files${sound ? '?sound' : ''}`, { method: 'POST', headers: { host: FRONT, authorization: `Bearer ${upload}` }, body })
  // Five seconds at most, a WAV only; and a sound is no picture.
  expect((await post(wav(6))).status).toBe(415)
  expect((await post('not a sound')).status).toBe(415)
  const file = await (await post(wav(1.5))).json() as { id: string; type: string }
  expect(file.type).toBe('audio/wav')
  again.send({ t: 'avatar', file: file.id })
  again.send({ t: 'say', to: 'mat-id', text: 'look', files: [file.id] })
  expect((await mat.next('note')).note.files).toBeUndefined()
  again.send({ t: 'sound', file: file.id, name: '  Mon   cri ', emoji: '🦖' })
  expect((await again.next('sounds')).sounds).toEqual([{ file: file.id, name: 'Mon cri', emoji: '🦖' }])
  again.send({ t: 'say', to: 'mat-id', text: '', sound: { box: 'airhorn' } })
  const horn = await mat.next('note', (message) => !!message.note.sound)
  expect(horn.note.sound).toEqual({ box: 'airhorn' })
  expect(horn.note.text).toBe('🔊 Air horn')
  // Too soon after the last one; then one's own, its name carried.
  again.send({ t: 'say', to: 'mat-id', text: '', sound: { file: file.id, name: 'whatever' } })
  expect((await again.next('error')).code).toBe('slow')
  await nap(1100)
  again.send({ t: 'say', to: 'mat-id', text: '', sound: { box: 'laugh' } })
  const laugh = await mat.next('note', (message) => !!message.note.sound)
  expect(laugh.note.sound).toEqual({ box: 'laugh' })
  expect(laugh.note.text).toBe('🔊 Laughs')
  // Retired starter IDs sent by outdated clients are rejected cleanly instead of crashing.
  await nap(1100)
  again.send({ t: 'say', to: 'mat-id', text: '', sound: { box: 'retired_laugh' as never } })
  expect((await again.next('error')).code).toBe('bad')
  await nap(1100)
  again.send({ t: 'say', to: 'mat-id', text: '', sound: { file: file.id, name: 'whatever' } })
  expect((await mat.next('note', (message) => !!message.note.sound)).note.sound).toEqual({ file: file.id, name: 'Mon cri' })
  // Someone else's sound is not one's own.
  await nap(1100)
  mat.send({ t: 'say', to: 'ada-id', text: '', sound: { file: file.id, name: 'Mon cri' } })
  expect((await mat.next('error')).code).toBe('bad')
  again.send({ t: 'unsound', file: file.id })
  expect((await again.next('sounds')).sounds).toEqual([])
  await server.stop()
}, 20_000)

test('the soundbox enforces SOUNDS_MAX on both upload and WS save with sound_limit, while still allowing renames at capacity', async () => {
  const { SOUNDS_MAX } = await import('../../../shared/soundbox')
  const server = hosting()
  const [ada] = await friends(server.port)
  const again = await device(server.port, 'ada-id', 'Ada')
  const { upload } = await again.next('welcome')
  const post = (body: Uint8Array): Promise<Response> => fetch(`http://localhost:${server.port}/api/home/files?sound`, { method: 'POST', headers: { host: FRONT, authorization: `Bearer ${upload}` }, body })
  const makeUniqueWav = (seed: number): Uint8Array => {
    const buf = wav(0.5)
    // Stamp distinct PCM bytes past the 44-byte header so each WAV gets a unique SHA-256 id.
    buf[44] = seed & 0xff
    buf[45] = (seed >> 8) & 0xff
    return buf
  }
  let firstId = ''
  // Fill all SOUNDS_MAX slots (also pre-upload one extra WAV before reaching max to test WS sound_limit directly).
  const extraFile = await (await post(makeUniqueWav(999))).json() as { id: string }
  for (let i = 0; i < SOUNDS_MAX; i += 1) {
    const res = await post(makeUniqueWav(i + 1))
    expect(res.status).toBe(200)
    const uploaded = await res.json() as { id: string }
    if (i === 0) firstId = uploaded.id
    // Alternate between Ada's two live sockets so 24 back-to-back saves stay under the 20-token per-socket WS burst cap.
    const sender = i % 2 === 0 ? again : ada
    sender.send({ t: 'sound', file: uploaded.id, name: `Clip ${i + 1}` })
    expect((await again.next('sounds')).sounds).toHaveLength(i + 1)
  }
  // HTTP upload refuses a new sound once at capacity with 409 sound_limit.
  const overHttp = await post(makeUniqueWav(1000))
  expect(overHttp.status).toBe(409)
  expect(await overHttp.json()).toMatchObject({ code: 'sound_limit', max: SOUNDS_MAX })
  // WS save of a previously uploaded extra WAV also returns sound_limit instead of generic bad.
  again.send({ t: 'sound', file: extraFile.id, name: 'One too many' })
  expect((await again.next('error')).code).toBe('sound_limit')
  // Renaming an already-saved sound at capacity still works.
  ada.send({ t: 'sound', file: firstId, name: 'Renamed 1', emoji: '🔥' })
  const renamed = (await again.next('sounds')).sounds
  expect(renamed).toHaveLength(SOUNDS_MAX)
  expect(renamed.find((s) => s.file === firstId)).toEqual({ file: firstId, name: 'Renamed 1', emoji: '🔥' })
  await server.stop()
}, 20_000)

test('saving a custom sound that collides with another user\'s WAV attachment preserves the attachment filename and enforces WAV duration limits', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  const ada2 = await device(server.port, 'ada-id', 'Ada')
  const { upload: adaUpload } = await ada2.next('welcome')
  const mat2 = await device(server.port, 'mat-id', 'Mat')
  const { upload: matUpload } = await mat2.next('welcome')

  // 1. User A (Ada) uploads a valid short WAV as a DM attachment with filename `airhorn.wav`.
  const clip = wav(1.5)
  const attRes = await fetch(`http://localhost:${server.port}/api/home/files?name=airhorn.wav`, {
    method: 'POST',
    headers: { host: FRONT, authorization: `Bearer ${adaUpload}` },
    body: clip,
  })
  expect(attRes.status).toBe(200)
  const attFile = await attRes.json() as { id: string; type: string; name?: string; size?: number }
  expect(attFile.type).toBe('audio/wav')
  expect(attFile.name).toBe('airhorn.wav')
  ada.send({ t: 'say', to: 'mat-id', text: '', files: [attFile.id] })
  const dmNote = await mat.next('note', (m) => (m.note.files?.length ?? 0) > 0)
  expect(dmNote.note.files?.[0]?.name).toBe('airhorn.wav')

  // 2. User B (Mat) uploads the exact same WAV bytes with `?sound` and saves it as a custom sound.
  const sndRes = await fetch(`http://localhost:${server.port}/api/home/files?sound`, {
    method: 'POST',
    headers: { host: FRONT, authorization: `Bearer ${matUpload}` },
    body: clip,
  })
  expect(sndRes.status).toBe(200)
  const sndFile = await sndRes.json() as { id: string; type: string; name?: string }
  expect(sndFile.id).toBe(attFile.id)
  // The existing attachment row must NOT have its filename wiped out.
  expect(sndFile.name).toBe('airhorn.wav')

  mat2.send({ t: 'sound', file: sndFile.id, name: 'Klaxon', emoji: '📯' })
  expect((await mat2.next('sounds')).sounds).toEqual([{ file: sndFile.id, name: 'Klaxon', emoji: '📯' }])

  // 3. Re-reading Ada's DM note still shows the preserved filename `airhorn.wav`.
  ada.send({ t: 'open', with: 'mat-id' })
  const history = await ada.next('notes')
  const found = history.notes.find((n) => n.id === dmNote.note.id)
  expect(found?.files?.[0]?.name).toBe('airhorn.wav')

  // 4. A long low-bitrate WAV DM attachment (<= SOUND_BYTES, > SOUND_SECONDS) must NOT bypass soundbox duration limits.
  const longLowRateWav = (seconds: number): Uint8Array => {
    const rate = 8_000
    const data = Math.round(seconds * rate) * 2
    const bytes = new Uint8Array(44 + data)
    const view = new DataView(bytes.buffer)
    const put = (at: number, text: string): void => { for (let i = 0; i < 4; i += 1) bytes[at + i] = text.charCodeAt(i) }
    put(0, 'RIFF'); view.setUint32(4, 36 + data, true); put(8, 'WAVE'); put(12, 'fmt ')
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true)
    view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); put(36, 'data'); view.setUint32(40, data, true)
    return bytes
  }
  const longRes = await fetch(`http://localhost:${server.port}/api/home/files?name=long.wav`, {
    method: 'POST',
    headers: { host: FRONT, authorization: `Bearer ${adaUpload}` },
    body: longLowRateWav(10),
  })
  expect(longRes.status).toBe(200)
  const longFile = await longRes.json() as { id: string }
  mat2.send({ t: 'sound', file: longFile.id, name: 'Trop long' })
  expect((await mat2.next('error')).code).toBe('bad')

  ada2.close(); mat2.close()
  await server.stop()
})

test('one\'s own sound played to a room\'s call goes under the name one keeps it by, and only while one keeps it', async () => {
  const HUB = 'hub.places.test'
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey, accountNamed })
  const ada = await device(server.port, 'ada-id', 'Ada')
  const { upload } = await ada.next('welcome')
  const file = await (await fetch(`http://localhost:${server.port}/api/home/files?sound`, { method: 'POST', headers: { host: FRONT, authorization: `Bearer ${upload}` }, body: wav(1.5) })).json() as { id: string }
  ada.send({ t: 'sound', file: file.id, name: 'Mon cri @Mat' })
  await ada.next('sounds')
  const adaHub = await placeSocket(server.port, HUB, 'ada-id', 'Ada')
  const matHub = await placeSocket(server.port, HUB, 'mat-id', 'Mat')
  adaHub.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'voice', ephemeral: false })
  adaHub.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'text' })
  type Listed = { id: string; name: string; kind: string }[]
  const made = (await matHub.next('channels', (m) => (m.channels as Listed).some((c) => c.name === 'Squad' && c.kind === 'text'))).channels as Listed
  const squad = made.find((c) => c.name === 'Squad' && c.kind === 'voice')!.id
  for (const one of [adaHub, matHub]) {
    one.send({ t: 'voice', state: { channel: squad, muted: true, deafened: false } })
    await one.next('media')
  }
  // Its name as kept, whatever the app says; and no line in the room's text.
  adaHub.send({ t: 'sound', channel: squad, sound: { file: file.id, name: 'Autre chose' } })
  expect((await matHub.next('sound')).sound).toEqual({ file: file.id, name: 'Mon cri @Mat' })
  const squadText = made.find((c) => c.name === 'Squad' && c.kind === 'text')!.id
  matHub.send({ t: 'history', channel: squadText })
  expect(((await matHub.next('history')).messages as Message[]).some((m) => !!m.sound)).toBe(false)
  // Someone else's is not one's own.
  matHub.send({ t: 'sound', channel: squad, sound: { file: file.id, name: 'Mon cri' } })
  expect((await matHub.next('error')).code).toBe('bad')
  // Let go of, it is no longer anyone's.
  ada.send({ t: 'unsound', file: file.id })
  await ada.next('sounds')
  await nap(2000)
  adaHub.send({ t: 'sound', channel: squad, sound: { file: file.id, name: 'Mon cri' } })
  expect((await adaHub.next('error')).code).toBe('bad')
  await server.stop()
})

test('a sound played to a conversation\'s call is written there once, rings no phone, never waits to be read, one every two seconds, only from inside', async () => {
  const told: { token: string; body: string }[] = []
  const push = { send: async (device: { token: string }, words: { body: string }) => { told.push({ token: device.token, body: words.body }); return { result: 'sent' as const } } }
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, accountNamed, push })
  const [ada, mat] = await friends(server.port)
  mat.send({ t: 'device', token: 'mat-phone', platform: 'android', key: Buffer.alloc(32, 7).toString('base64'), lang: 'en', text: true, sandbox: false })
  mat.send({ t: 'looking', on: false })
  await nap()
  // Outside the call, nothing is written as heard there.
  ada.send({ t: 'say', to: 'mat-id', text: '', sound: { box: 'airhorn' }, call: true })
  expect((await ada.next('error')).code).toBe('bad')
  ada.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
  await ada.next('media')
  await mat.next('note', (message) => message.note.call === true)
  await nap()
  const rung = told.length
  ada.send({ t: 'say', to: 'mat-id', text: '', sound: { box: 'airhorn' }, call: true })
  const line = (await mat.next('note', (message) => !!message.note.heard)).note
  expect(line.heard).toEqual({ box: 'airhorn' })
  expect(line.sound).toBeUndefined()
  expect(line.text).toBe('🔊 Air horn')
  expect((await ada.next('note', (message) => !!message.note.heard)).note.id).toBe(line.id)
  // Played again too soon: heard in the call, written once.
  ada.send({ t: 'say', to: 'mat-id', text: '', sound: { box: 'airhorn' }, call: true })
  await nap(150)
  expect(mat.inbox.some((message) => message.t === 'note')).toBe(false)
  expect(ada.inbox.some((message) => message.t === 'error')).toBe(false)
  expect(told.length).toBe(rung)
  // One's own, under the name one keeps it by, where « @ » tags nobody; someone else's, refused.
  const again = await device(server.port, 'ada-id', 'Ada')
  const { upload } = await again.next('welcome')
  const file = await (await fetch(`http://localhost:${server.port}/api/home/files?sound`, { method: 'POST', headers: { host: FRONT, authorization: `Bearer ${upload}` }, body: wav(1) })).json() as { id: string }
  again.send({ t: 'sound', file: file.id, name: 'hi @mat' })
  await again.next('sounds')
  ada.send({ t: 'say', to: 'mat-id', text: '', sound: { file: 'f'.repeat(32), name: 'Mon cri' }, call: true })
  expect((await ada.next('error')).code).toBe('bad')
  await nap(1950)
  ada.send({ t: 'say', to: 'mat-id', text: '', sound: { file: file.id, name: 'whatever' }, call: true })
  const own = (await mat.next('note', (message) => !!message.note.heard)).note
  expect(own.heard).toEqual({ file: file.id, name: 'hi @mat' })
  expect(own.text).toBe('🔊 hi ＠mat')
  await nap()
  expect(told.length).toBe(rung)
  // Read back as a line of the call; only the call's start waits to be read.
  mat.close()
  await nap()
  const matBack = await device(server.port, 'mat-id', 'Mat')
  expect((await matBack.next('welcome')).friends[0]).toMatchObject({ id: 'ada-id', unread: 1 })
  matBack.send({ t: 'open', with: 'ada-id' })
  const kept = (await matBack.next('notes')).notes.filter((note) => note.heard)
  expect(kept.map((note) => [note.heard, note.sound])).toEqual([[{ box: 'airhorn' }, undefined], [{ file: file.id, name: 'hi @mat' }, undefined]])
  // Blocked: nothing written.
  matBack.send({ t: 'block', id: 'ada-id', on: true })
  await nap()
  await nap(2000)
  ada.send({ t: 'say', to: 'mat-id', text: '', sound: { box: 'airhorn' }, call: true })
  expect((await ada.next('error')).code).toBe('friends')
  await server.stop()
})

test('a sound played to a group\'s call is written for the whole group, who was in the call or not', async () => {
  const server = hosting()
  const { ada, mat, zoe } = await three(server.port)
  ada.send({ t: 'group', with: 'mat-id', add: ['zoe-id'] })
  const { group } = await ada.next('group')
  ada.send({ t: 'voice', with: group.id, muted: false, deafened: false })
  await ada.next('media')
  ada.send({ t: 'say', to: group.id, text: '', sound: { box: 'airhorn' }, call: true })
  for (const one of [mat, zoe]) expect((await one.next('note', (message) => !!message.note.heard)).note).toMatchObject({ from: 'ada-id', heard: { box: 'airhorn' } })
  // Zoe, not in the call, writes no line of it.
  zoe.send({ t: 'say', to: group.id, text: '', sound: { box: 'airhorn' }, call: true })
  expect((await zoe.next('error')).code).toBe('bad')
  await server.stop()
})

test('a conversation\'s call keeps a line of a sound only: words told as one are refused, not written unrung', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  ada.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
  await ada.next('media')
  await mat.next('note', (message) => message.note.call === true)
  ada.send({ t: 'say', to: 'mat-id', text: 'unrung words', sound: 'airhorn', call: true } as unknown as HomeClient)
  expect((await ada.next('error')).code).toBe('bad')
  await nap()
  expect(mat.inbox.some((message) => message.t === 'note')).toBe(false)
  await server.stop()
})

test('a sound line of one\'s call and a sound sent to another conversation hold each other back in nothing', async () => {
  const server = hosting()
  const { ada, mat, zoe } = await three(server.port)
  ada.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
  await ada.next('media')
  await mat.next('note', (message) => message.note.call === true)
  // A sound sent to Zoe does not keep the call's line from being written right after.
  ada.send({ t: 'say', to: 'zoe-id', text: '', sound: { box: 'airhorn' } })
  await zoe.next('note', (message) => !!message.note.sound)
  ada.send({ t: 'say', to: 'mat-id', text: '', sound: { box: 'airhorn' }, call: true })
  expect((await mat.next('note', (message) => !!message.note.heard)).note.heard).toEqual({ box: 'airhorn' })
  // Nor does the call's line, which rang no one, get the next sound sent to Zoe refused.
  await nap(3100)
  ada.send({ t: 'say', to: 'mat-id', text: '', sound: { box: 'airhorn' }, call: true })
  await mat.next('note', (message) => !!message.note.heard)
  ada.send({ t: 'say', to: 'zoe-id', text: '', sound: { box: 'airhorn' } })
  expect((await zoe.next('note', (message) => !!message.note.sound)).note.sound).toEqual({ box: 'airhorn' })
  expect(ada.inbox.some((message) => message.t === 'error')).toBe(false)
  await server.stop()
})

test('a conversation\'s call, and a sound played to it, leave the words one\'s agent got ready there', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub: 'ada-id', name: 'Ada', aud: FRONT, sid: '4444444444444444', agent: true, scopes: ['read', 'draft'], exp: Date.now() / 1000 + 300 }))}`
  const jwt = `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
  const drafted = await fetch(`http://localhost:${server.port}/api/agent/draft`, { method: 'POST', headers: { host: FRONT, authorization: `Bearer ${jwt}`, 'content-type': 'application/json' }, body: JSON.stringify({ to: 'Mat', text: 'On se voit demain ?' }) })
  expect(drafted.status).toBe(200)
  await ada.next('draft', (message) => message.text === 'On se voit demain ?')
  ada.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
  await ada.next('media')
  ada.send({ t: 'say', to: 'mat-id', text: '', sound: { box: 'airhorn' }, call: true })
  await mat.next('note', (message) => !!message.note.heard)
  await nap()
  expect(ada.inbox.some((message) => message.t === 'draft')).toBe(false)
  const back = await device(server.port, 'ada-id', 'Ada')
  expect((await back.next('welcome')).drafts?.[0]).toMatchObject({ with: 'mat-id', text: 'On se voit demain ?' })
  await server.stop()
})

test('DM and group call soundboard relays sound_ui when streamed and legacy sound otherwise only to seated call peers', async () => {
  const server = hosting()
  const { ada, mat, zoe } = await three(server.port)

  // 1. DM call: Ada and Mat seated.
  ada.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
  await ada.next('media')
  mat.send({ t: 'voice', with: 'ada-id', muted: false, deafened: false })
  await mat.next('media')
  ada.inbox.splice(0)
  mat.inbox.splice(0)

  // Streamed DM sound -> Mat gets `sound_ui` (never `sound`) + chat note marked `heard`.
  ada.send({ t: 'say', to: 'mat-id', text: '', sound: { box: 'airhorn' }, call: true, streamed: true })
  const dmUi = await mat.next('sound_ui')
  expect(dmUi).toEqual({ t: 'sound_ui', with: 'ada-id', from: 'ada-id', sound: { box: 'airhorn' } })
  await mat.next('note', (m) => !!m.note.heard)
  await nap(80)
  expect(mat.inbox.some((m) => m.t === 'sound')).toBe(false)
  expect(ada.inbox.some((m) => m.t === 'sound_ui' || m.t === 'sound')).toBe(false)

  // Legacy (non-streamed) DM sound -> Ada gets `sound`.
  mat.send({ t: 'say', to: 'ada-id', text: '', sound: { box: 'rimshot' }, call: true })
  const dmLegacy = await ada.next('sound')
  expect(dmLegacy).toEqual({ t: 'sound', with: 'mat-id', from: 'mat-id', sound: { box: 'rimshot' } })

  // 2. Group call: Ada and Mat seated, Zoe NOT in the call.
  ada.send({ t: 'group', with: 'mat-id', add: ['zoe-id'] })
  const gid = (await ada.next('group')).group.id
  await mat.next('group', (m) => m.group.id === gid)
  await zoe.next('group', (m) => m.group.id === gid)
  ada.send({ t: 'voice', with: gid, muted: false, deafened: false })
  await ada.next('media')
  mat.send({ t: 'voice', with: gid, muted: false, deafened: false })
  await mat.next('media')
  await nap(2100)
  ada.inbox.splice(0)
  mat.inbox.splice(0)
  zoe.inbox.splice(0)

  ada.send({ t: 'say', to: gid, text: '', sound: { box: 'laugh' }, call: true, streamed: true })
  const grpUi = await mat.next('sound_ui')
  expect(grpUi).toEqual({ t: 'sound_ui', with: gid, from: 'ada-id', sound: { box: 'laugh' } })
  await zoe.next('note', (m) => m.with === gid && !!m.note.heard)
  await nap(80)
  expect(zoe.inbox.some((m) => m.t === 'sound_ui' || m.t === 'sound')).toBe(false)

  await server.stop()
})

test('the note after a call: the one who hangs up is asked, the one still in it is asked as they leave the app', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, accountNamed, usage: { rateAlways: true } })
  const [ada, mat] = await friends(server.port)
  ada.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
  await ada.next('media')
  mat.send({ t: 'voice', with: 'ada-id', muted: false, deafened: false })
  await mat.next('media')
  await nap(30)
  ada.send({ t: 'voice', with: null })
  const asked = await ada.next('rate_ask')
  expect(asked.ctx).toBe('voice')
  ada.send({ t: 'rate_check' })
  await ada.next('rate_none')
  ada.send({ t: 'rate_skip', ask: asked.ask })
  // Skipped: the ask is used.
  ada.send({ t: 'rate', ask: asked.ask, score: 4 })
  // Mat closes the app while still in the call.
  mat.send({ t: 'rate_check' })
  const leaving = await mat.next('rate_ask')
  expect(leaving.ctx).toBe('leave')
  // Not Mat's ask to answer for Ada, and an off note is dropped.
  ada.send({ t: 'rate', ask: leaving.ask, score: 1 })
  mat.send({ t: 'rate', ask: leaving.ask, score: 9 })
  mat.send({ t: 'rate', ask: leaving.ask, score: 5, text: 'nickel' })
  await nap()
  const ratings = server.usage!.report().ratings
  expect(ratings.week).toEqual({ avg: 5, count: 1, asks: 2 })
  expect(ratings.words.map((one) => one.text)).toEqual(['nickel'])
  await server.stop()
})
