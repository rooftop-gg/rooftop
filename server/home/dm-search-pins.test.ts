import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HomeClient, HomeServer } from '../../shared/home'
import { PROTOCOL, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import type { PublicKeyJwk } from '../../shared/account'
import { start } from '../host/start'

setDefaultTimeout(30_000)

process.env.ROOFTOP_MEDIA_URL = 'wss://media.example.com'
process.env.ROOFTOP_MEDIA_KEY = 'testkey'
process.env.ROOFTOP_MEDIA_SECRET = 'a secret shared with the media server'

const folders: string[] = []
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-dm-search-pins-'))
  folders.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true })
})

const FRONT = 'new.places.test'
const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const accountKey = (await crypto.subtle.exportKey('jwk', keys.publicKey)) as PublicKeyJwk
const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')

async function pass(sub: string, name: string, aud = FRONT, sid?: string): Promise<string> {
  const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud, ...(sid ? { sid } : {}), exp: Date.now() / 1000 + 300 }))}`
  return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
}

type Of<T extends HomeServer['t']> = Extract<HomeServer, { t: T }>
async function device(port: number, account: string, name: string, sid?: string) {
  const socket = new WebSocket(`ws://localhost:${port}/api/home`, { headers: { host: FRONT } } as unknown as string[])
  const inbox: HomeServer[] = []
  let wake: (() => void) | null = null
  socket.onmessage = (event) => {
    inbox.push(JSON.parse(String(event.data)) as HomeServer)
    wake?.()
  }
  await new Promise((resolve) => {
    socket.onopen = resolve
  })
  const send = (message: HomeClient): void => socket.send(JSON.stringify(message))
  const next = async <T extends HomeServer['t']>(kind: T, match: (message: Of<T>) => boolean = () => true): Promise<Of<T>> => {
    const end = Date.now() + 3000
    for (;;) {
      const at = inbox.findIndex((message) => message.t === kind && match(message as Of<T>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
      if (Date.now() > end) throw new Error(`${name}: no « ${kind} » came, only ${JSON.stringify(inbox)}`)
      await new Promise<void>((resolve) => {
        wake = resolve
        setTimeout(resolve, 20)
      })
    }
  }
  send({ t: 'hello', pass: await pass(account, name, FRONT, sid) })
  const welcome = await next('welcome')
  return { next, send, close: () => socket.close(), inbox, welcome }
}

const ACCOUNTS = ['Ada', 'Mat', 'Zoe', 'Leo']
const accountNamed = async (name: string): Promise<string | null> =>
  ACCOUNTS.find((one) => one.toLowerCase() === name.toLowerCase()) ?? null

const hosting = (data = folder()) =>
  start({ port: 0, data, quiet: true, places: 'places.test', main: 'hub', accountKey, accountNamed })

async function makeFriends(
  a: Awaited<ReturnType<typeof device>>,
  b: Awaited<ReturnType<typeof device>>,
  aId: string,
  bName: string,
) {
  a.send({ t: 'add', name: bName })
  await b.next('person', (m) => m.as === 'ask')
  b.send({ t: 'accept', id: aId })
  await a.next('person', (m) => m.as === 'friend')
  await b.next('person', (m) => m.as === 'friend')
}

// Minimal valid 1x1 PNG bytes for attachment upload tests.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

async function uploadHomeFile(port: number, uploadToken: string, body: Uint8Array | string, contentType: string, name?: string): Promise<string> {
  const qs = name ? `?name=${encodeURIComponent(name)}` : '?w=1&h=1'
  const res = await fetch(`http://localhost:${port}/api/home/files${qs}`, {
    method: 'POST',
    headers: {
      host: `${FRONT}:${port}`,
      authorization: `Bearer ${uploadToken}`,
      'content-type': contentType,
    },
    body,
  })
  expect(res.status).toBe(200)
  const json = (await res.json()) as { id: string }
  return json.id
}

test('DM full-text search supports q, from:, has:image/file/link, pinned:true and enforces authorization', async () => {
  const server = hosting()
  try {
    const ada = await device(server.port, 'ada-id', 'Ada')
    const mat = await device(server.port, 'mat-id', 'Mat')
    const zoe = await device(server.port, 'zoe-id', 'Zoe')
    await makeFriends(ada, mat, 'ada-id', 'Mat')

    const imgId = await uploadHomeFile(server.port, ada.welcome.upload, TINY_PNG, 'image/png')
    const pdfId = await uploadHomeFile(server.port, mat.welcome.upload, '%PDF-1.4\nhello', 'application/pdf', 'specs.pdf')

    ada.send({ t: 'say', to: 'mat-id', text: 'Bonjour café réunion demain' })
    const n1 = (await ada.next('note')).note
    await mat.next('note')

    mat.send({ t: 'say', to: 'ada-id', text: 'Regarde ce lien https://rooftop.gg/docs pour le projet' })
    const n2 = (await mat.next('note')).note
    await ada.next('note')

    ada.send({ t: 'say', to: 'mat-id', text: 'Voici la capture', files: [imgId] })
    const n3 = (await ada.next('note')).note
    await mat.next('note')

    mat.send({ t: 'say', to: 'ada-id', text: 'Le document specs', files: [pdfId] })
    const n4 = (await mat.next('note')).note
    await ada.next('note')

    // Pin n2
    ada.send({ t: 'pin_dm', with: 'mat-id', id: n2.id, on: true })
    await ada.next('dm_pinned', (m) => m.id === n2.id && m.on === true)
    await mat.next('dm_pinned', (m) => m.id === n2.id && m.on === true)

    // 1. Accent-insensitive full-text search
    ada.send({ t: 'search_dm', with: 'mat-id', q: 'cafe reunion' })
    const rText = await ada.next('dm_search_results')
    expect(rText.with).toBe('mat-id')
    expect(rText.results.map((n) => n.id)).toEqual([n1.id])

    // 2. Filter by from: (inline syntax)
    ada.send({ t: 'search_dm', with: 'mat-id', q: 'from:Mat' })
    const rFrom = await ada.next('dm_search_results')
    expect(rFrom.results.map((n) => n.id)).toEqual([n4.id, n2.id])

    // 3. Filter by has:link
    ada.send({ t: 'search_dm', with: 'mat-id', q: 'has:link' })
    const rLink = await ada.next('dm_search_results')
    expect(rLink.results.map((n) => n.id)).toEqual([n2.id])

    // 4. Filter by has:image
    ada.send({ t: 'search_dm', with: 'mat-id', q: '', has: 'image' })
    const rImg = await ada.next('dm_search_results')
    expect(rImg.results.map((n) => n.id)).toEqual([n3.id])

    // 5. Filter by has:file (matches any attachment)
    ada.send({ t: 'search_dm', with: 'mat-id', q: '', has: 'file' })
    const rFile = await ada.next('dm_search_results')
    expect(rFile.results.map((n) => n.id)).toEqual([n4.id, n3.id])

    // 6. Filter by pinned:true
    ada.send({ t: 'search_dm', with: 'mat-id', q: 'pinned:true' })
    const rPinned = await ada.next('dm_search_results')
    expect(rPinned.results.map((n) => n.id)).toEqual([n2.id])
    expect(rPinned.results[0]?.pinned).toBe(true)

    // 7. Authorization isolation: Zoe is not friends with Mat or Ada, cannot search their DM
    zoe.send({ t: 'search_dm', with: 'mat-id', q: 'cafe' })
    const err = await zoe.next('error')
    expect(err.code).toBe('friends')

    ada.close()
    mat.close()
    zoe.close()
  } finally {
    await server.stop()
  }
})

test('DM pinning, unpinning, and dm_pins fetch broadcast to participants and enforce auth', async () => {
  const server = hosting()
  try {
    const ada = await device(server.port, 'ada-id', 'Ada')
    const mat = await device(server.port, 'mat-id', 'Mat')
    const zoe = await device(server.port, 'zoe-id', 'Zoe')
    await makeFriends(ada, mat, 'ada-id', 'Mat')

    ada.send({ t: 'say', to: 'mat-id', text: 'Message 1' })
    const n1 = (await ada.next('note')).note
    await mat.next('note')

    mat.send({ t: 'say', to: 'ada-id', text: 'Message 2' })
    const n2 = (await mat.next('note')).note
    await ada.next('note')

    // Pin n1 and n2
    ada.send({ t: 'pin_dm', with: 'mat-id', id: n1.id, on: true })
    expect(await ada.next('dm_pinned')).toEqual({ t: 'dm_pinned', with: 'mat-id', id: n1.id, on: true })
    expect(await mat.next('dm_pinned')).toEqual({ t: 'dm_pinned', with: 'ada-id', id: n1.id, on: true })
    // Written in the conversation: a system line from who pinned, its reply the note pinned.
    const pinLine = (await mat.next('note', (m) => m.note.pin === true)).note
    expect(pinLine).toMatchObject({ from: 'ada-id', system: true, pin: true, text: 'Ada a épinglé un message.' })
    expect(pinLine.reply?.id).toBe(n1.id)
    expect((await ada.next('note', (m) => m.note.pin === true)).note.id).toBe(pinLine.id)
    // Pinned again: no second line. A pin line itself can be neither pinned nor taken back.
    ada.send({ t: 'pin_dm', with: 'mat-id', id: n1.id, on: true })
    await mat.next('dm_pinned')
    await ada.next('dm_pinned')
    ada.send({ t: 'pin_dm', with: 'mat-id', id: pinLine.id, on: true })
    expect((await ada.next('error')).code).toBe('bad')
    ada.send({ t: 'unsay', with: 'mat-id', note: pinLine.id })
    expect((await ada.next('error')).code).toBe('bad')
    expect(mat.inbox.some((m) => m.t === 'note' && m.note.pin)).toBe(false)

    mat.send({ t: 'pin_dm', with: 'ada-id', id: n2.id, on: true })
    await mat.next('dm_pinned')
    await ada.next('dm_pinned')

    // Fetch dm_pins
    ada.send({ t: 'dm_pins', with: 'mat-id' })
    const pins1 = await ada.next('dm_pins')
    expect(pins1.with).toBe('mat-id')
    expect(pins1.notes.map((n) => n.id).sort()).toEqual([n1.id, n2.id].sort())
    expect(pins1.notes.every((n) => n.pinned === true)).toBe(true)

    // Unpin n1
    mat.send({ t: 'pin_dm', with: 'ada-id', id: n1.id, on: false })
    expect(await ada.next('dm_pinned')).toEqual({ t: 'dm_pinned', with: 'mat-id', id: n1.id, on: false })
    await mat.next('dm_pinned')

    ada.send({ t: 'dm_pins', with: 'mat-id' })
    const pins2 = await ada.next('dm_pins')
    expect(pins2.notes.map((n) => n.id)).toEqual([n2.id])

    // Unauthorized user cannot pin or read pins
    zoe.send({ t: 'pin_dm', with: 'mat-id', id: n2.id, on: false })
    expect((await zoe.next('error')).code).toBe('friends')
    zoe.send({ t: 'dm_pins', with: 'mat-id' })
    expect((await zoe.next('error')).code).toBe('friends')

    ada.close()
    mat.close()
    zoe.close()
  } finally {
    await server.stop()
  }
})

test('Mark DM as unread moves upTo backwards, recalculates unread count, and syncs across devices', async () => {
  const server = hosting()
  try {
    const ada1 = await device(server.port, 'ada-id', 'Ada', 'dev-1')
    const ada2 = await device(server.port, 'ada-id', 'Ada', 'dev-2')
    const mat = await device(server.port, 'mat-id', 'Mat')
    await makeFriends(ada1, mat, 'ada-id', 'Mat')

    // Mat sends 3 messages to Ada
    mat.send({ t: 'say', to: 'ada-id', text: 'First' })
    const m1 = (await mat.next('note')).note
    await ada1.next('note')
    await ada2.next('note')

    mat.send({ t: 'say', to: 'ada-id', text: 'Second' })
    const m2 = (await mat.next('note')).note
    await ada1.next('note')
    await ada2.next('note')

    mat.send({ t: 'say', to: 'ada-id', text: 'Third' })
    const m3 = (await mat.next('note')).note
    await ada1.next('note')
    await ada2.next('note')

    // Ada marks everything read
    ada1.send({ t: 'read', with: 'mat-id' })
    const readAll1 = await ada1.next('read')
    const readAll2 = await ada2.next('read')
    expect(readAll1).toEqual({ t: 'read', with: 'mat-id', unread: 0, upTo: m3.id })
    expect(readAll2).toEqual({ t: 'read', with: 'mat-id', unread: 0, upTo: m3.id })

    // Ada marks DM unread starting at m2 (so upTo = m2.id - 1 => m2 and m3 are unread => unread = 2)
    ada1.send({ t: 'read', with: 'mat-id', upTo: m2.id - 1, force: true })
    const unread1 = await ada1.next('read')
    const unread2 = await ada2.next('read')
    expect(unread1).toEqual({ t: 'read', with: 'mat-id', unread: 2, upTo: m2.id - 1 })
    expect(unread2).toEqual({ t: 'read', with: 'mat-id', unread: 2, upTo: m2.id - 1 })

    // Reconnecting device sees unread = 2 in welcome
    const ada3 = await device(server.port, 'ada-id', 'Ada', 'dev-3')
    const matFriend = ada3.welcome.friends.find((f) => f.id === 'mat-id')
    expect(matFriend?.unread).toBe(2)

    // Marking unread from m1 (upTo = m1.id - 1 => unread = 3)
    ada1.send({ t: 'read', with: 'mat-id', upTo: m1.id - 1, force: true })
    expect(await ada1.next('read')).toEqual({ t: 'read', with: 'mat-id', unread: 3, upTo: m1.id - 1 })

    ada1.close()
    ada2.close()
    ada3.close()
    mat.close()
  } finally {
    await server.stop()
  }
})

test('Mutuals computes shared friends and shared servers accurately', async () => {
  const server = hosting()
  try {
    const ada = await device(server.port, 'ada-id', 'Ada')
    const mat = await device(server.port, 'mat-id', 'Mat')
    const zoe = await device(server.port, 'zoe-id', 'Zoe')
    const leo = await device(server.port, 'leo-id', 'Leo')

    // Ada <-> Mat, Ada <-> Zoe, Mat <-> Zoe (so Zoe is a mutual friend of Ada and Mat)
    // Ada <-> Leo (only Ada's friend, not Mat's)
    await makeFriends(ada, mat, 'ada-id', 'Mat')
    await makeFriends(ada, zoe, 'ada-id', 'Zoe')
    await makeFriends(mat, zoe, 'mat-id', 'Zoe')
    await makeFriends(ada, leo, 'ada-id', 'Leo')

    // Create two spaces on the hub: "Alpha" (Ada creates, Mat joins voice) and "Beta" (only Ada)
    const adaPass = await pass('ada-id', 'Ada', FRONT)

    const createAlpha = await fetch(`http://localhost:${server.port}/api/places`, {
      method: 'POST',
      headers: { host: `${FRONT}:${server.port}`, authorization: `Bearer ${adaPass}`, 'content-type': 'application/json', 'x-forwarded-for': '10.9.0.1' },
      body: JSON.stringify({ name: 'Alpha', access: 'public' }),
    })
    expect(createAlpha.status).toBe(200)

    const createBeta = await fetch(`http://localhost:${server.port}/api/places`, {
      method: 'POST',
      headers: { host: `${FRONT}:${server.port}`, authorization: `Bearer ${adaPass}`, 'content-type': 'application/json', 'x-forwarded-for': '10.9.0.2' },
      body: JSON.stringify({ name: 'Beta', access: 'public' }),
    })
    expect(createBeta.status).toBe(200)

    // Mat visits Alpha and joins a voice channel so Alpha is added to Mat's spaces
    const alphaHost = 'alpha.places.test'
    const pairKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const { x, y } = await crypto.subtle.exportKey('jwk', pairKey.publicKey)
    const placeWs = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: { host: alphaHost } } as unknown as string[])
    const placeInbox: ServerMessage[] = []
    let placeWake: (() => void) | null = null
    placeWs.onmessage = (e) => { placeInbox.push(JSON.parse(String(e.data)) as ServerMessage); placeWake?.() }
    const nextPlace = async <T extends ServerMessage['t']>(kind: T): Promise<Extract<ServerMessage, { t: T }>> => {
      const end = Date.now() + 3000
      for (;;) {
        const at = placeInbox.findIndex((m) => m.t === kind)
        if (at >= 0) return placeInbox.splice(at, 1)[0] as Extract<ServerMessage, { t: T }>
        if (Date.now() > end) throw new Error(`no ${kind}`)
        await new Promise<void>((r) => { placeWake = r; setTimeout(r, 20) })
      }
    }
    const challenge = await nextPlace('challenge')
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pairKey.privateKey, new TextEncoder().encode(challenge.nonce))
    const helloMsg: ClientMessage = {
      t: 'hello',
      protocol: PROTOCOL,
      key: { kty: 'EC', crv: 'P-256', x: x!, y: y! },
      signature: Buffer.from(sig).toString('base64url'),
      name: 'Mat',
      account: await pass('mat-id', 'Mat', alphaHost),
    }
    placeWs.send(JSON.stringify(helloMsg))
    const pWelcome = await nextPlace('welcome')
    const voiceCh = pWelcome.channels.find((c) => c.kind === 'voice')!.id
    placeWs.send(JSON.stringify({ t: 'voice', state: { channel: voiceCh, muted: false, deafened: false } } satisfies ClientMessage))
    await nextPlace('media')
    await mat.next('spaces', (s) => s.list.some((sp) => sp.slug === 'alpha'))
    placeWs.close()

    // Ask mutuals between Ada and Mat (by account ID and by server member `name:` lookup)
    ada.send({ t: 'mutuals', person: 'mat-id' })
    const res = await ada.next('mutuals')
    expect(res.person).toBe('mat-id')
    expect(res.friends.map((f) => f.id)).toEqual(['zoe-id'])
    expect(res.friends[0]?.name).toBe('Zoe')
    expect(res.servers.map((s) => s.name)).toEqual(['Alpha'])
    expect(res.servers[0]?.address).toContain('alpha.places.test')

    ada.send({ t: 'mutuals', person: 'name:Mat' })
    const resByName = await ada.next('mutuals')
    expect(resByName.person).toBe('name:Mat')
    expect(resByName.friends.map((f) => f.id)).toEqual(['zoe-id'])
    expect(resByName.servers.map((s) => s.name)).toEqual(['Alpha'])

    // Ask mutuals between Ada and Leo (no mutual friends, no mutual servers -> name lookup also denied)
    ada.send({ t: 'mutuals', person: 'leo-id' })
    const resLeo = await ada.next('mutuals')
    expect(resLeo.person).toBe('leo-id')
    expect(resLeo.friends).toEqual([])
    expect(resLeo.servers).toEqual([])

    ada.send({ t: 'mutuals', person: 'name:Leo' })
    const resLeoName = await ada.next('mutuals')
    expect(resLeoName.person).toBe('name:Leo')
    expect(resLeoName.friends).toEqual([])
    expect(resLeoName.servers).toEqual([])

    // Blocking suppresses mutuals disclosure (both by ID and by `name:`)
    mat.send({ t: 'block', id: 'ada-id', on: true })
    await mat.next('gone')
    await ada.next('gone')
    ada.send({ t: 'mutuals', person: 'mat-id' })
    const resBlocked = await ada.next('mutuals')
    expect(resBlocked.friends).toEqual([])
    expect(resBlocked.servers).toEqual([])

    ada.send({ t: 'mutuals', person: 'name:Mat' })
    const resBlockedName = await ada.next('mutuals')
    expect(resBlockedName.friends).toEqual([])
    expect(resBlockedName.servers).toEqual([])

    ada.close()
    mat.close()
    zoe.close()
    leo.close()
  } finally {
    await server.stop()
  }
})

test('DM search finds attachment filenames & video/audio, and search_all finds docs across DMs and servers with auth isolation', async () => {
  const server = hosting()
  try {
    const ada = await device(server.port, 'ada-id', 'Ada')
    const mat = await device(server.port, 'mat-id', 'Mat')
    const zoe = await device(server.port, 'zoe-id', 'Zoe')
    await makeFriends(ada, mat, 'ada-id', 'Mat')

    // Upload a PDF and an audio file in DM with NO filename mentioned in message text.
    const pdfId = await uploadHomeFile(server.port, ada.welcome.upload, '%PDF-1.4\nroadmap', 'application/pdf', 'contrat_alpha_v2.pdf')
    const audioId = await uploadHomeFile(server.port, mat.welcome.upload, 'OggS\x00\x02dummy', 'audio/ogg', 'memo_vocal.ogg')

    ada.send({ t: 'say', to: 'mat-id', text: '', files: [pdfId] })
    const nPdf = (await ada.next('note')).note
    await mat.next('note')

    mat.send({ t: 'say', to: 'ada-id', text: 'tiens', files: [audioId] })
    const nAud = (await mat.next('note')).note
    await ada.next('note')

    // 1. Single-DM search finds the attachment by filename fragment even when text is empty.
    ada.send({ t: 'search_dm', with: 'mat-id', q: 'contrat' })
    const rDoc = await ada.next('dm_search_results', (m) => m.q === 'contrat')
    expect(rDoc.results.map((n) => n.id)).toEqual([nPdf.id])

    // 2. Single-DM search supports has:audio (and video).
    ada.send({ t: 'search_dm', with: 'mat-id', q: 'avec:audio' })
    const rAud = await ada.next('dm_search_results', (m) => m.q === 'avec:audio')
    expect(rAud.results.map((n) => n.id)).toEqual([nAud.id])

    // 3. Create a private hosted space "Vault" for Ada and post a markdown doc inside its text channel.
    const adaPass = await pass('ada-id', 'Ada', FRONT)
    const createVault = await fetch(`http://localhost:${server.port}/api/places`, {
      method: 'POST',
      headers: { host: `${FRONT}:${server.port}`, authorization: `Bearer ${adaPass}`, 'content-type': 'application/json', 'x-forwarded-for': '10.9.0.11' },
      body: JSON.stringify({ name: 'Vault', access: 'private' }),
    })
    expect(createVault.status).toBe(200)
    const vaultHost = 'vault.places.test'
    const pairKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const { x, y } = await crypto.subtle.exportKey('jwk', pairKey.publicKey)
    const placeWs = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: { host: vaultHost } } as unknown as string[])
    const placeInbox: ServerMessage[] = []
    let placeWake: (() => void) | null = null
    placeWs.onmessage = (e) => { placeInbox.push(JSON.parse(String(e.data)) as ServerMessage); placeWake?.() }
    const nextPlace = async <T extends ServerMessage['t']>(kind: T): Promise<Extract<ServerMessage, { t: T }>> => {
      const end = Date.now() + 3000
      for (;;) {
        const at = placeInbox.findIndex((m) => m.t === kind)
        if (at >= 0) return placeInbox.splice(at, 1)[0] as Extract<ServerMessage, { t: T }>
        if (Date.now() > end) throw new Error(`no ${kind}`)
        await new Promise<void>((r) => { placeWake = r; setTimeout(r, 20) })
      }
    }
    const challenge = await nextPlace('challenge')
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pairKey.privateKey, new TextEncoder().encode(challenge.nonce))
    placeWs.send(JSON.stringify({
      t: 'hello',
      protocol: PROTOCOL,
      key: { kty: 'EC', crv: 'P-256', x: x!, y: y! },
      signature: Buffer.from(sig).toString('base64url'),
      name: 'Ada',
      account: await pass('ada-id', 'Ada', vaultHost),
    } satisfies ClientMessage))
    const pWelcome = await nextPlace('welcome')
    const textCh = pWelcome.channels.find((c) => c.kind === 'text')!.id
    placeWs.send(JSON.stringify({
      t: 'say',
      channel: textCh,
      text: 'Note sur le contrat_beta.md',
    } satisfies ClientMessage))
    const srvMsg = (await nextPlace('message')).message
    placeWs.close()

    // 4. Unified `search_all` finds BOTH the DM PDF attachment AND the server message in one query!
    ada.send({ t: 'search_all', q: 'contrat', scope: 'all', sort: 'newest' })
    const allRes = await ada.next('search_all_results', (m) => m.q === 'contrat' && m.scope === 'all')
    expect(allRes.results.length).toBe(2)
    expect(allRes.results.some((h) => h.kind === 'dm' && h.with === 'mat-id' && h.id === nPdf.id)).toBe(true)
    expect(allRes.results.some((h) => h.kind === 'channel' && h.serverSlug === 'vault' && h.id === srvMsg.id)).toBe(true)

    // 5. `scope: 'dms'` returns only DM hits, never server hits.
    ada.send({ t: 'search_all', q: 'contrat', scope: 'dms' })
    const dmsOnly = await ada.next('search_all_results', (m) => m.q === 'contrat' && m.scope === 'dms')
    expect(dmsOnly.results.map((h) => `${h.kind}:${h.id}`)).toEqual([`dm:${nPdf.id}`])

    // 6. Outsider Zoe has zero access to Ada's DMs or private Vault server.
    zoe.send({ t: 'search_all', q: 'contrat', scope: 'all' })
    const zoeRes = await zoe.next('search_all_results', (m) => m.q === 'contrat')
    expect(zoeRes.results).toEqual([])

    ada.close()
    mat.close()
    zoe.close()
  } finally {
    await server.stop()
  }
})
