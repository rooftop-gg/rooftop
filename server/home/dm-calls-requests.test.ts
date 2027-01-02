import { Database } from 'bun:sqlite'
import { afterAll, expect, test, setDefaultTimeout } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatCallDuration, type HomeClient, type HomeServer } from '../../shared/home'
import { PROTOCOL } from '../../shared/protocol'
import type { PublicKeyJwk } from '../../shared/account'
import type { Push } from '../services/push'
import { start } from '../host/start'

setDefaultTimeout(30_000)

process.env.ROOFTOP_MEDIA_URL = 'wss://media.example.com'
process.env.ROOFTOP_MEDIA_KEY = 'testkey'
process.env.ROOFTOP_MEDIA_SECRET = 'a secret shared with the media server'

const folders: string[] = []
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-dm-calls-req-'))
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

async function device(
  port: number,
  account: string,
  name = account,
  sid?: string,
): Promise<{
  next: <T extends HomeServer['t']>(kind: T, match?: (message: Of<T>) => boolean, timeoutMs?: number) => Promise<Of<T>>
  send: (message: HomeClient) => void
  close: () => void
  inbox: HomeServer[]
}> {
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
  const next = async <T extends HomeServer['t']>(
    kind: T,
    match: (message: Of<T>) => boolean = () => true,
    timeoutMs = 3000,
  ): Promise<Of<T>> => {
    const end = Date.now() + timeoutMs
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
  return { next, send, close: () => socket.close(), inbox }
}

const nap = (ms = 120): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function joinHubServer(port: number, host: string, account: string, name: string, invite?: string): Promise<WebSocket> {
  const devKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const pub = (await crypto.subtle.exportKey('jwk', devKey.publicKey)) as PublicKeyJwk
  const ws = new WebSocket(`ws://localhost:${port}/ws`, { headers: { host } } as unknown as string[])
  const inbox: Record<string, unknown>[] = []
  let wake: (() => void) | null = null
  ws.onmessage = (ev) => {
    inbox.push(JSON.parse(String(ev.data)) as Record<string, unknown>)
    wake?.()
  }
  const next = async (kind: string): Promise<Record<string, unknown>> => {
    const end = Date.now() + 3000
    for (;;) {
      const at = inbox.findIndex((m) => m.t === kind)
      if (at >= 0) return inbox.splice(at, 1)[0]!
      if (Date.now() > end) throw new Error(`${name}: no « ${kind} » came, got ${JSON.stringify(inbox)}`)
      await new Promise<void>((resolve) => {
        wake = resolve
        setTimeout(resolve, 20)
      })
    }
  }
  await new Promise((resolve) => {
    ws.onopen = resolve
  })
  const ch = await next('challenge')
  const sig = b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, devKey.privateKey, new TextEncoder().encode(String(ch.nonce))))
  ws.send(JSON.stringify({ t: 'hello', protocol: PROTOCOL, name, key: { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y }, signature: sig, account: await pass(account, name, host), ...(invite ? { invite } : {}) }))
  const welcome = await next('welcome')
  ;(ws as unknown as { inviteCode?: string }).inviteCode = typeof welcome.invite === 'string' ? welcome.invite : undefined
  return ws
}

async function befriend(port: number) {
  const ada = await device(port, 'ada-id', 'Ada')
  await ada.next('welcome')
  const mat = await device(port, 'mat-id', 'Mat')
  await mat.next('welcome')
  ada.send({ t: 'add', name: 'Mat' })
  await mat.next('person', (m) => m.as === 'ask')
  mat.send({ t: 'accept', id: 'ada-id' })
  await ada.next('person', (m) => m.as === 'friend')
  await mat.next('person', (m) => m.as === 'friend')
  return [ada, mat] as const
}

const hosting = (extra: Partial<Parameters<typeof start>[0]> = {}) =>
  start({
    port: 0,
    data: folder(),
    quiet: true,
    places: 'places.test',
    accountKey,
    accountNamed: async () => null,
    presenceGraceMs: 0,
    ...extra,
  })

test('formatCallDuration formats cleanly in FR and EN', () => {
  expect(formatCallDuration(42, 'fr')).toBe('42 s')
  expect(formatCallDuration(42, 'en')).toBe('42s')
  expect(formatCallDuration(754, 'fr')).toBe('12 min 34 s')
  expect(formatCallDuration(754, 'en')).toBe('12m 34s')
  expect(formatCallDuration(3660, 'fr')).toBe('1 h 1 min')
  expect(formatCallDuration(3660, 'en')).toBe('1h 1m')
})

test('ring() does NOT ring a busy (DND) user via WebSocket or push notification', async () => {
  const pushed: { key: string; title: string; body: string }[] = []
  const push: Push = {
    async send(_to, what) {
      pushed.push(what)
      return { result: 'sent' }
    },
  }
  const server = hosting({ push })
  try {
    const [ada, mat] = await befriend(server.port)
    // Register a push device for Mat and put Mat in busy (DND)
    mat.send({ t: 'device', token: 'mat-phone-tok', platform: 'ios', key: b64(new Uint8Array(32).fill(7).buffer), lang: 'fr', text: true, sandbox: false })
    mat.send({ t: 'looking', on: false })
    mat.send({ t: 'presence', status: 'busy' })
    await mat.next('self', (m) => m.status === 'busy')
    await ada.next('person', (m) => m.person.id === 'mat-id' && m.person.status === 'busy')

    mat.inbox.length = 0
    ada.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
    await ada.next('note', (m) => m.note.call === true)
    await nap(150)

    // Mat MUST NOT receive a ring WS event or a call push notification while busy
    expect(mat.inbox.some((m) => m.t === 'ring')).toBe(false)
    expect(pushed.some((p) => p.key.startsWith('call:'))).toBe(false)

    // Hang up call, switch Mat back to online, and verify ringing works normally
    ada.send({ t: 'voice', with: null })
    await ada.next('edited', (m) => m.note.call === true && m.note.callMissed === true)

    mat.send({ t: 'presence', status: 'online' })
    await mat.next('self', (m) => m.status === 'online')
    mat.inbox.length = 0

    ada.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
    const rung = await mat.next('ring')
    expect(rung.from).toBe('ada-id')
    expect(rung.with).toBe('ada-id')

    ada.close()
    mat.close()
  } finally {
    await server.stop()
  }
})

test('answered call records callDurationSec; unanswered call records callMissed and re-ring enforces cooldown', async () => {
  const server = hosting()
  try {
    const [ada, mat] = await befriend(server.port)

    // 1. Unanswered call (callee declines) -> callMissed: true
    ada.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
    const callNote1 = (await ada.next('note', (m) => m.note.call === true)).note
    await mat.next('ring')
    mat.send({ t: 'decline', with: 'ada-id' })
    const missedEdit = await ada.next('edited', (m) => m.note.id === callNote1.id)
    expect(missedEdit.note.call).toBe(true)
    expect(missedEdit.note.callMissed).toBe(true)
    expect(missedEdit.note.callDurationSec).toBeUndefined()

    // Re-ring while caller is still seated in the call -> rings Mat again, second immediate re-ring returns 'slow'
    ada.send({ t: 'ring', with: 'mat-id' })
    const reRung = await mat.next('ring')
    expect(reRung.from).toBe('ada-id')
    ada.send({ t: 'ring', with: 'mat-id' })
    expect((await ada.next('error')).code).toBe('slow')

    // Caller hangs up without Mat joining -> stays missed
    ada.send({ t: 'voice', with: null })
    await nap(100)

    // 2. Answered call -> broadcasts startedAt on start/answer, clears on end, and records callDurationSec >= 1
    ada.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
    const callStarted = await ada.next('call', (m) => m.with === 'mat-id' && m.people.length === 1)
    expect(typeof callStarted.startedAt).toBe('number')
    expect(callStarted.startedAt!).toBeGreaterThan(0)
    const callNote2 = (await ada.next('note', (m) => m.note.call === true && m.note.id !== callNote1.id)).note
    await mat.next('ring')
    await nap(25)
    mat.send({ t: 'voice', with: 'ada-id', muted: false, deafened: false })
    const callAnswered = await ada.next('call', (m) => m.people.length === 2)
    expect(typeof callAnswered.startedAt).toBe('number')
    expect(callAnswered.startedAt!).toBeGreaterThan(callStarted.startedAt!)
    await nap(150)

    ada.send({ t: 'voice', with: null })
    mat.send({ t: 'voice', with: null })
    const callEnded = await ada.next('call', (m) => m.with === 'mat-id' && m.people.length === 0)
    expect(callEnded.startedAt).toBeUndefined()
    const endedEdit = await ada.next('edited', (m) => m.note.id === callNote2.id)
    expect(endedEdit.note.call).toBe(true)
    expect(endedEdit.note.callMissed).toBeUndefined()
    expect(typeof endedEdit.note.callDurationSec).toBe('number')
    expect(endedEdit.note.callDurationSec!).toBeGreaterThanOrEqual(1)

    // History replay preserves callDurationSec and callMissed
    ada.send({ t: 'open', with: 'mat-id' })
    const hist = await ada.next('notes', (m) => m.with === 'mat-id')
    const replayed1 = hist.notes.find((n) => n.id === callNote1.id)
    const replayed2 = hist.notes.find((n) => n.id === callNote2.id)
    expect(replayed1?.callMissed).toBe(true)
    expect(replayed2?.callDurationSec).toBeGreaterThanOrEqual(1)

    ada.close()
    mat.close()
  } finally {
    await server.stop()
  }
})

test('DM privacy & message requests: private_servers default (public hub OFF, private server ON), read-only preview, accept, ignore, and block', async () => {
  const HUB = 'hub.places.test'
  const server = hosting({ main: 'hub', dmRequestMinAgeMs: 0 })
  try {
    const ada = await device(server.port, 'ada-id', 'Ada')
    const wAda = await ada.next('welcome')
    expect(wAda.dmPrivacy).toBe('private_servers')
    expect(wAda.friendPrivacy).toBe('everyone')
    expect(wAda.dmRequests).toEqual([])

    const mat = await device(server.port, 'mat-id', 'Mat')
    await mat.next('welcome')

    // Not friends and no shared server -> refused under default 'private_servers'
    ada.send({ t: 'say', to: 'mat-id', text: 'stranger without shared server' })
    expect((await ada.next('error')).code).toBe('friends')

    // Both join the open public Hub -> STILL refused under default 'private_servers'
    const wsAda = await joinHubServer(server.port, HUB, 'ada-id', 'Ada')
    const wsMat = await joinHubServer(server.port, HUB, 'mat-id', 'Mat')

    ada.send({ t: 'say', to: 'mat-id', text: 'stranger on public hub under default private_servers' })
    expect((await ada.next('error')).code).toBe('friends')

    ada.send({ t: 'dm_start', name: 'Mat' })
    expect((await ada.next('error')).code).toBe('friends')
    // Mat opts into 'servers' (all shared servers including public Hub) -> now Ada can send a DM message request to Mat!
    mat.send({ t: 'set_privacy', dmPrivacy: 'servers' })
    await mat.next('privacy', (m) => m.dmPrivacy === 'servers')

    ada.send({ t: 'dm_start', name: 'Mat' })
    expect((await ada.next('dm_requests')).start).toMatchObject({ from: 'mat-id', mode: 'compose' })
    ada.send({ t: 'say', to: 'mat-id', text: 'Salut depuis le serveur !' })
    const reqList = await mat.next('dm_requests', (m) => m.requests.length === 1)
    expect(reqList.requests[0]!.from).toBe('ada-id')
    expect(reqList.requests[0]!.name).toBe('Ada')
    expect(reqList.requests[0]!.preview).toContain('Salut depuis le serveur')
    expect(reqList.requests[0]!.unread).toBe(1)

    // Second message before acceptance is refused (1 message max before acceptance)
    ada.send({ t: 'say', to: 'mat-id', text: 'second message before accept' })
    expect((await ada.next('error')).code).toBe('request_pending')

    // Opening the request displays notes in read-only preview WITHOUT marking read
    mat.send({ t: 'open', with: 'ada-id' })
    const previewNotes = await mat.next('notes', (m) => m.with === 'ada-id')
    expect(previewNotes.notes.some((n) => n.text === 'Salut depuis le serveur !')).toBe(true)
    await nap(80)
    expect(mat.inbox.some((m) => m.t === 'read' && m.with === 'ada-id')).toBe(false)

    // Reconnecting still shows the pending request as unread
    const mat2 = await device(server.port, 'mat-id', 'Mat', 'sid-2')
    const wMat2 = await mat2.next('welcome')
    expect(wMat2.dmRequests?.length).toBe(1)
    expect(wMat2.dmRequests?.[0]?.unread).toBe(1)
    mat2.close()

    // Accept -> both can freely DM without forcing a friendship, and pending request clears
    mat.send({ t: 'dm_request_action', from: 'ada-id', action: 'accept' })
    const afterAccept = await mat.next('dm_requests', (m) => m.requests.length === 0)
    expect(afterAccept.requests).toEqual([])
    mat.send({ t: 'say', to: 'ada-id', text: 'Hey Ada, bienvenue !' })
    const reply = await ada.next('note', (m) => m.with === 'mat-id' && m.note.text === 'Hey Ada, bienvenue !')
    expect(reply.note.from).toBe('mat-id')

    // Zoe joins the same server; Mat switches dmPrivacy to 'friends' -> Zoe is refused
    const zoe = await device(server.port, 'zoe-id', 'Zoe')
    await zoe.next('welcome')
    const wsZoe = await joinHubServer(server.port, HUB, 'zoe-id', 'Zoe')

    mat.send({ t: 'set_privacy', dmPrivacy: 'friends' })
    const priv = await mat.next('privacy')
    expect(priv.dmPrivacy).toBe('friends')
    zoe.send({ t: 'say', to: 'mat-id', text: 'should be refused' })
    expect((await zoe.next('error')).code).toBe('friends')

    // Mat switches dmPrivacy back to 'servers' -> Zoe sends request -> Mat ignores silently
    mat.send({ t: 'set_privacy', dmPrivacy: 'servers' })
    await mat.next('privacy', (m) => m.dmPrivacy === 'servers')
    zoe.send({ t: 'say', to: 'mat-id', text: 'coucou mat' })
    await zoe.next('note', (m) => m.note.text === 'coucou mat')
    await mat.next('dm_requests', (m) => m.requests.some((r) => r.from === 'zoe-id'))
    zoe.inbox.length = 0
    mat.send({ t: 'dm_request_action', from: 'zoe-id', action: 'ignore' })
    await mat.next('dm_requests', (m) => !m.requests.some((r) => r.from === 'zoe-id'))
    await nap(80)
    // Zoe is NOT notified of the ignore
    expect(zoe.inbox).toEqual([])
    // Subsequent message from ignored Zoe gets identical 'request_pending' refusal (no leak of ignore state) and NEVER re-pops in Mat's requests
    mat.inbox.length = 0
    zoe.send({ t: 'say', to: 'mat-id', text: 'encore moi' })
    expect((await zoe.next('error')).code).toBe('request_pending')
    await nap(100)
    expect(mat.inbox.some((m) => m.t === 'dm_requests')).toBe(false)

    // Eve with dmPrivacy: 'everyone' -> sends request -> Mat blocks Eve
    const eve = await device(server.port, 'eve-id', 'Eve')
    await eve.next('welcome')
    mat.send({ t: 'set_privacy', dmPrivacy: 'everyone' })
    await mat.next('privacy', (m) => m.dmPrivacy === 'everyone')
    eve.send({ t: 'say', to: 'mat-id', text: 'spam hello' })
    await mat.next('dm_requests', (m) => m.requests.some((r) => r.from === 'eve-id'))
    mat.send({ t: 'dm_request_action', from: 'eve-id', action: 'block' })
    await mat.next('dm_requests', (m) => !m.requests.some((r) => r.from === 'eve-id'))
    // Blocked Eve can no longer send requests even under 'everyone'
    eve.send({ t: 'say', to: 'mat-id', text: 'after block' })
    expect((await eve.next('error')).code).toBe('friends')

    wsAda.close()
    wsMat.close()
    wsZoe.close()
    ada.close()
    mat.close()
    zoe.close()
    eve.close()
  } finally {
    await server.stop()
  }
})

test('DM privacy v4 migration: upgrades legacy defaults to private_servers, keeps everyone, and preserves explicit friends and servers choices', async () => {
  const dir = folder()
  mkdirSync(join(dir, 'home'), { recursive: true })
  const seed = new Database(join(dir, 'home', 'home.db'), { create: true })
  seed.exec(`
    CREATE TABLE people (account TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL, avatar TEXT, seen INTEGER NOT NULL, dm_privacy TEXT NOT NULL DEFAULT 'servers', friend_privacy TEXT NOT NULL DEFAULT 'everyone');
    INSERT INTO people (account, name, name_key, seen, dm_privacy) VALUES ('legacy-srv', 'LegacySrv', 'legacysrv', 1000, 'servers');
    INSERT INTO people (account, name, name_key, seen, dm_privacy) VALUES ('legacy-all', 'LegacyAll', 'legacyall', 1000, 'everyone');
    PRAGMA user_version = 1;
  `)
  seed.close()

  const s1 = hosting({ data: dir, main: 'hub' })
  try {
    const legacySrv = await device(s1.port, 'legacy-srv', 'LegacySrv')
    expect((await legacySrv.next('welcome')).dmPrivacy).toBe('private_servers')

    const legacyAll = await device(s1.port, 'legacy-all', 'LegacyAll')
    expect((await legacyAll.next('welcome')).dmPrivacy).toBe('everyone')

    // Brand-new account inserted via WebSocket (updateSeen=true) gets 'private_servers'
    const fresh = await device(s1.port, 'fresh-id', 'Fresh')
    expect((await fresh.next('welcome')).dmPrivacy).toBe('private_servers')

    // Brand-new account inserted first via HTTP API (updateSeen=false) also gets 'private_servers'
    const freshHttpTok = await pass('fresh-http', 'FreshHttp')
    const httpRes = await fetch(`http://127.0.0.1:${s1.port}/api/agent/me`, {
      headers: { host: FRONT, authorization: `Bearer ${freshHttpTok}` },
    })
    expect(httpRes.status).toBe(200)
    const freshHttp = await device(s1.port, 'fresh-http', 'FreshHttp')
    expect((await freshHttp.next('welcome')).dmPrivacy).toBe('private_servers')
    freshHttp.close()

    // Explicit choices after upgrade persist across restarts
    legacySrv.send({ t: 'set_privacy', dmPrivacy: 'servers' })
    expect((await legacySrv.next('privacy')).dmPrivacy).toBe('servers')
    fresh.send({ t: 'set_privacy', dmPrivacy: 'friends' })
    expect((await fresh.next('privacy')).dmPrivacy).toBe('friends')

    legacySrv.close()
    legacyAll.close()
    fresh.close()
  } finally {
    await s1.stop()
  }

  // Restarting the server does NOT re-run v4 migration or reset explicit 'servers' / 'friends' choices
  const s2 = hosting({ data: dir, main: 'hub' })
  try {
    const legacySrv2 = await device(s2.port, 'legacy-srv', 'LegacySrv')
    expect((await legacySrv2.next('welcome')).dmPrivacy).toBe('servers')
    const fresh2 = await device(s2.port, 'fresh-id', 'Fresh')
    expect((await fresh2.next('welcome')).dmPrivacy).toBe('friends')
    legacySrv2.close()
    fresh2.close()
  } finally {
    await s2.stop()
  }
})

test('a group called again: whoever is not rung this time still hears the call end', async () => {
  for (const again of ['one of them', 'the others, one of them now busy'] as const) {
    const server = hosting()
    try {
      const [ada, mat] = await befriend(server.port)
      const zoe = await device(server.port, 'zoe-id', 'Zoe')
      await zoe.next('welcome')
      ada.send({ t: 'add', name: 'Zoe' })
      await zoe.next('person', (m) => m.as === 'ask')
      zoe.send({ t: 'accept', id: 'ada-id' })
      await ada.next('person', (m) => m.as === 'friend' && m.person.id === 'zoe-id')
      ada.send({ t: 'group', with: 'mat-id', add: ['zoe-id'] })
      const group = (await ada.next('group', (m) => m.open === true)).group.id
      ada.send({ t: 'voice', with: group, muted: false, deafened: false })
      await mat.next('ring')
      await zoe.next('ring')
      if (again === 'one of them') ada.send({ t: 'ring', with: group, target: 'mat-id' })
      else {
        zoe.send({ t: 'presence', status: 'busy' })
        await zoe.next('self', (m) => m.status === 'busy')
        ada.send({ t: 'ring', with: group })
      }
      await mat.next('ring')
      ada.send({ t: 'voice', with: null })
      await mat.next('unring')
      await zoe.next('unring')
      for (const one of [ada, mat, zoe]) one.close()
    } finally {
      await server.stop()
    }
  }
})

test('someone blocked from their message request is on the list of blocked people at once, on every device', async () => {
  const server = hosting({ main: 'hub', dmRequestMinAgeMs: 0 })
  try {
    const mat = await device(server.port, 'mat-id', 'Mat')
    await mat.next('welcome')
    const phone = await device(server.port, 'mat-id', 'Mat', 'sid-2')
    await phone.next('welcome')
    mat.send({ t: 'set_privacy', dmPrivacy: 'everyone' })
    await mat.next('privacy')
    const eve = await device(server.port, 'eve-id', 'Eve')
    await eve.next('welcome')
    eve.send({ t: 'say', to: 'mat-id', text: 'spam' })
    await mat.next('dm_requests', (m) => m.requests.length === 1)
    mat.send({ t: 'dm_request_action', from: 'eve-id', action: 'block' })
    expect((await mat.next('blocked')).blocked.map((one) => one.id)).toEqual(['eve-id'])
    expect((await phone.next('blocked')).blocked.map((one) => one.id)).toEqual(['eve-id'])
    for (const one of [mat, phone, eve]) one.close()
  } finally {
    await server.stop()
  }
})

test('a mood taken off from a server stays off, with its emoji, whatever is saved next', async () => {
  const server = hosting({ main: 'hub' })
  try {
    const [ada, mat] = await befriend(server.port)
    const hub = await joinHubServer(server.port, 'hub.places.test', 'ada-id', 'Ada')
    ada.send({ t: 'presence', mood: 'Gros mot', moodEmoji: '🤬' })
    await mat.next('person', (m) => m.person.mood === 'Gros mot')
    mat.inbox.length = 0
    hub.send(JSON.stringify({ t: 'set_mood', mood: '' }))
    expect((await mat.next('person', (m) => m.person.id === 'ada-id' && !m.person.mood)).person.moodEmoji).toBeUndefined()
    ada.inbox.length = 0
    ada.send({ t: 'profile_save', profile: { id: 'default', name: 'Ada B' } })
    expect((await ada.next('profiles', (m) => m.profiles[0]?.name === 'Ada B')).profiles[0]?.mood).toBeUndefined()
    expect((await mat.next('person', (m) => m.person.displayName === 'Ada B')).person.mood).toBeUndefined()
    hub.close()
    ada.close()
    mat.close()
  } finally {
    await server.stop()
  }
})

test('DM call seats and timer survive a graceful server restart without re-ringing or posting a duplicate call note', async () => {
  const data = folder()
  let server = start({ port: 0, data, quiet: true, places: 'places.test', accountKey, reconcileEvery: 0 })
  try {
    const [ada, mat] = await befriend(server.port)
    ada.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
    const callNote = (await ada.next('note', (m) => m.note.call === true)).note
    await mat.next('ring')
    await nap(25)
    mat.send({ t: 'voice', with: 'ada-id', muted: false, deafened: false })
    const answered = await ada.next('call', (m) => m.with === 'mat-id' && m.people.length === 2)
    const originalStartedAt = answered.startedAt!
    expect(originalStartedAt).toBeGreaterThan(0)

    // Graceful server restart mid-call.
    await server.stop()
    await nap(30)
    server = start({ port: 0, data, quiet: true, places: 'places.test', accountKey, reconcileEvery: 0 })

    // Ada and Mat reconnect: Welcome immediately restores the live call with its original startedAt!
    const adaBack = await device(server.port, 'ada-id', 'Ada')
    await adaBack.next('welcome')
    const restoredCall = await adaBack.next('call', (m) => m.with === 'mat-id' && m.people.length === 2)
    expect(restoredCall.startedAt).toBe(originalStartedAt)

    const matBack = await device(server.port, 'mat-id', 'Mat')
    await matBack.next('welcome')
    await matBack.next('call', (m) => m.with === 'ada-id' && m.people.length === 2)

    adaBack.inbox.length = 0
    matBack.inbox.length = 0
    adaBack.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false, resume: true })
    matBack.send({ t: 'voice', with: 'ada-id', muted: false, deafened: false, resume: true })
    await adaBack.next('media')
    await matBack.next('media')
    await nap(80)

    // Zero duplicate call note, zero re-ring, timer untouched!
    expect(adaBack.inbox.some((m) => m.t === 'note' && m.note.call === true)).toBe(false)
    expect(matBack.inbox.some((m) => m.t === 'ring')).toBe(false)
    const latestCall = [...adaBack.inbox].reverse().find((m) => m.t === 'call' && m.with === 'mat-id')
    if (latestCall && latestCall.t === 'call') {
      expect(latestCall.startedAt).toBe(originalStartedAt)
    }

    // Ending the call finalizes the original callNote cleanly.
    adaBack.send({ t: 'voice', with: null })
    matBack.send({ t: 'voice', with: null })
    const endedEdit = await adaBack.next('edited', (m) => m.note.id === callNote.id)
    expect(endedEdit.note.callDurationSec).toBeGreaterThanOrEqual(1)

    adaBack.close()
    matBack.close()
  } finally {
    await server.stop()
  }
})

test('a friend being rung when the server is replaced is still rung after, and can answer', async () => {
  const data = folder()
  let server = start({ port: 0, data, quiet: true, places: 'places.test', accountKey, reconcileEvery: 0 })
  try {
    const [ada, mat] = await befriend(server.port)
    ada.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
    await mat.next('ring')
    await server.stop()
    server = start({ port: 0, data, quiet: true, places: 'places.test', accountKey, reconcileEvery: 0 })
    const matBack = await device(server.port, 'mat-id', 'Mat')
    await matBack.next('welcome')
    expect(await matBack.next('ring')).toMatchObject({ with: 'ada-id', from: 'ada-id' })
    const adaBack = await device(server.port, 'ada-id', 'Ada')
    await adaBack.next('welcome')
    adaBack.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false, resume: true })
    matBack.send({ t: 'voice', with: 'ada-id', muted: false, deafened: false })
    await matBack.next('unring')
    await adaBack.next('call', (m) => m.with === 'mat-id' && m.people.length === 2)
    adaBack.close()
    matBack.close()
  } finally {
    await server.stop()
  }
})

test('unfriending keeps both histories read-only, including after reconnect, until a block', async () => {
  const server = hosting({ dmRequestMinAgeMs: 0 })
  try {
    const [ada, mat] = await befriend(server.port)
    ada.send({ t: 'say', to: 'mat-id', text: 'before' })
    const { note } = await mat.next('note')
    mat.send({ t: 'remove', id: 'ada-id' })
    for (const [user, peer] of [[ada, 'mat-id'], [mat, 'ada-id']] as const) {
      await user.next('gone')
      const list = await user.next('dm_requests')
      expect(list.requests).toEqual([])
      expect(list.dmHistory).toMatchObject([{ from: peer, mode: 'history', unread: 0 }])
      user.send({ t: 'open', with: peer })
      expect((await user.next('notes')).notes.map(n => n.text)).toEqual(['before'])
      user.send({ t: 'older', with: peer, before: note.id + 1 })
      expect((await user.next('notes')).notes[0]?.id).toBe(note.id)
      user.send({ t: 'say', to: peer, text: 'after' })
      expect((await user.next('error')).code).toBe('friends')
    }
    const again = await device(server.port, 'ada-id', 'Ada')
    const welcome = await again.next('welcome')
    expect(welcome.friends).toEqual([])
    expect(welcome.dmHistory?.[0]?.from).toBe('mat-id')
    mat.send({ t: 'set_privacy', dmPrivacy: 'everyone' })
    await mat.next('privacy')
    ada.send({ t: 'say', to: 'mat-id', text: 'request' })
    await mat.next('dm_requests', m => m.requests.length === 1)
    mat.send({ t: 'dm_request_action', from: 'ada-id', action: 'ignore' })
    await mat.next('dm_requests', m => !!m.dmHistory?.length)
    mat.send({ t: 'open', with: 'ada-id', around: note.id })
    expect((await mat.next('notes')).notes.map(n => n.text)).toEqual(['before'])
    ada.send({ t: 'block', id: 'mat-id', on: true })
    await mat.next('dm_requests', m => m.dmHistory?.length === 0)
    mat.send({ t: 'open', with: 'ada-id' })
    mat.send({ t: 'ping' })
    await mat.next('pong')
    expect(mat.inbox.some(m => m.t === 'notes')).toBe(false)
    ada.close(); mat.close(); again.close()
  } finally {
    await server.stop()
  }
})

test('upgrading an existing history skips ignored requests, blocked peers and current friends', async () => {
  const dir = folder()
  const original = hosting({ data: dir })
  await original.stop()
  const db = new Database(join(dir, 'home', 'home.db'))
  db.exec(`
    DROP TABLE dm_history;
    PRAGMA user_version = 2;
    INSERT INTO people (account,name,name_key,seen) VALUES ('b','Ben','ben',0),('c','Cyd','cyd',0),('d','Dee','dee',0),('e','Eve','eve',0);
    INSERT INTO notes (one,other,author,text,at) VALUES ('a','b','a','old',1),('a','c','c','ignored',2),('a','d','a','blocked',3),('a','e','a','friend',4);
    INSERT INTO dm_requests VALUES ('c','a','ignored',2);
    INSERT INTO blocks VALUES ('d','a');
    INSERT INTO links VALUES ('a','e',NULL,4);
  `)
  db.close()
  const server = hosting({ data: dir })
  try {
    const ada = await device(server.port, 'a', 'Ada')
    const welcome = await ada.next('welcome')
    expect(welcome.dmHistory?.map(r => r.from)).toEqual(['b'])
    ada.send({ t: 'open', with: 'b' })
    expect((await ada.next('notes')).notes[0]?.text).toBe('old')
    ada.close()
  } finally {
    await server.stop()
  }
})

test('DM requests anti-spam guards: private server allowed by default, 48h new-account gate, 1 plain-text msg (no links/files), 5/day cap, and silent push suppression', async () => {
  const pushed: Array<{ token: string; body: string }> = []
  const fakePush = {
    send: async (d: { token: string }, p: { body: string }) => { pushed.push({ token: d.token, body: p.body }); return { result: 'sent' as const } },
  }
  const dir = folder()
  const server = start({ port: 0, data: dir, quiet: true, places: 'places.test', main: 'hub', accountKey, reconcileEvery: 0, push: fakePush })
  try {
    // 1. Brand-new account (< 48h) cannot send DM requests -> 'request_too_new'
    const newbie = await device(server.port, 'newbie-id', 'Newbie')
    await newbie.next('welcome')
    const target = await device(server.port, 'target-id', 'Target')
    await target.next('welcome')
    target.send({ t: 'set_privacy', dmPrivacy: 'everyone' })
    await target.next('privacy')
    newbie.send({ t: 'dm_start', name: 'Target' })
    expect((await newbie.next('error')).code).toBe('request_too_new')
    newbie.send({ t: 'say', to: 'target-id', text: 'hello from brand new account' })
    expect((await newbie.next('error')).code).toBe('request_too_new')

    // 2. Aged accounts (>= 48h) sharing a PRIVATE server can send a silent DM request under default 'private_servers'
    const ada = await device(server.port, 'ada-id', 'Ada')
    await ada.next('welcome')
    const mat = await device(server.port, 'mat-id', 'Mat')
    await mat.next('welcome')
    // Age Ada & Mat past 48h in home.db
    const agedAt = Date.now() - 49 * 60 * 60 * 1000
    const hdb = new Database(join(dir, 'home', 'home.db'))
    hdb.query("UPDATE people SET created_at = ? WHERE account IN ('ada-id', 'mat-id')").run(agedAt)
    hdb.close()

    // Register a push device for Mat (offline phone) to verify pending requests are 100% SILENT (0 pushes)
    mat.send({ t: 'device', token: 'mat-ios-silent', platform: 'ios', key: b64(new Uint8Array(32).fill(7).buffer), lang: 'en', text: true, sandbox: false })
    await nap(50)

    // Create a PRIVATE hosted server via POST /api/places and join both Ada and Mat
    const createRes = await fetch(`http://127.0.0.1:${server.port}/api/places`, {
      method: 'POST',
      headers: { host: FRONT, 'content-type': 'application/json', authorization: `Bearer ${await pass('ada-id', 'Ada')}` },
      body: JSON.stringify({ name: 'Private Squad', access: 'private' }),
    })
    expect(createRes.status).toBe(200)
    const created = await createRes.json() as { address?: string; slug?: string; name?: string; invite?: string }
    const privHost = created.address ? new URL(created.address).host : `${created.slug || created.name}.places.test`
    const wsAdaPriv = await joinHubServer(server.port, privHost, 'ada-id', 'Ada')
    const inviteCode = (wsAdaPriv as unknown as { inviteCode?: string }).inviteCode
    const wsMatPriv = await joinHubServer(server.port, privHost, 'mat-id', 'Mat', inviteCode)

    // Under default 'private_servers', Ada CAN start a DM request with Mat!
    ada.send({ t: 'dm_start', name: 'Mat' })
    expect((await ada.next('dm_requests')).start).toMatchObject({ from: 'mat-id', mode: 'compose' })

    // Links & files are refused before acceptance -> 'request_text_only'
    ada.send({ t: 'say', to: 'mat-id', text: 'check https://evil.example/phish' })
    expect((await ada.next('error')).code).toBe('request_text_only')
    ada.send({ t: 'say', to: 'mat-id', text: 'visit scam.com/free' })
    expect((await ada.next('error')).code).toBe('request_text_only')
    ada.send({ t: 'say', to: 'mat-id', text: 'pic', files: ['fake-file-id'] })
    expect((await ada.next('error')).code).toBe('request_text_only')

    // Disconnect Mat's active desktop socket so push notifications WOULD fire if not suppressed
    mat.close()
    await nap(50)
    pushed.length = 0

    // Clean plain-text 1st message succeeds and triggers ZERO push notifications!
    ada.send({ t: 'say', to: 'mat-id', text: 'Hey Mat, want to play tonight?' })
    await ada.next('note', (m) => m.note.text === 'Hey Mat, want to play tonight?')
    await nap(100)
    expect(pushed).toEqual([])

    // 2nd message before acceptance is refused -> 'request_pending'
    ada.send({ t: 'say', to: 'mat-id', text: 'ping again' })
    expect((await ada.next('error')).code).toBe('request_pending')

    // Once Mat accepts the request, subsequent DMs DO fire push notifications normally
    const matAccept = await device(server.port, 'mat-id', 'Mat')
    await matAccept.next('welcome')
    matAccept.send({ t: 'dm_request_action', from: 'ada-id', action: 'accept' })
    await matAccept.next('dm_requests', (m) => m.requests.length === 0)
    matAccept.close()
    await nap(50)
    pushed.length = 0
    ada.send({ t: 'say', to: 'mat-id', text: 'awesome see you at 9' })
    await ada.next('note', (m) => m.note.text === 'awesome see you at 9')
    await nap(100)
    expect(pushed.length).toBeGreaterThanOrEqual(1)

    // 3. Daily cap: max 5 new DM requests per 24h (Ada already sent 1 to Mat; send 4 more, 6th is refused with 'slow')
    const extraPeers: Awaited<ReturnType<typeof device>>[] = []
    for (let i = 1; i <= 5; i += 1) {
      const p = await device(server.port, `peer-${i}`, `Peer${i}`)
      await p.next('welcome')
      p.send({ t: 'set_privacy', dmPrivacy: 'everyone' })
      await p.next('privacy')
      extraPeers.push(p)
    }
    for (let i = 1; i <= 4; i += 1) {
      ada.send({ t: 'say', to: `peer-${i}`, text: `hi peer ${i}` })
      await ada.next('note', (m) => m.with === `peer-${i}`)
    }
    // 6th new DM request within 24h -> refused with 'slow'
    ada.send({ t: 'say', to: 'peer-5', text: 'hi peer 5 over cap' })
    expect((await ada.next('error')).code).toBe('slow')

    wsAdaPriv.close()
    wsMatPriv.close()
    newbie.close()
    target.close()
    ada.close()
    for (const p of extraPeers) p.close()
  } finally {
    await server.stop()
  }
})
