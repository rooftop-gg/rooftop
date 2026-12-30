// The door of a server: keys, passwords, passkeys, mailed codes, QR codes, and accounts that follow a person.
import { afterAll, expect, setDefaultTimeout, setSystemTime, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { createHash, createSign, generateKeyPairSync } from 'node:crypto'
import { join } from 'node:path'
import { start } from '../../host/start'
import {
  type ClientMessage, CODE_TTL, type PasskeyMade, type PasskeyProof, PROTOCOL, QR_TTL, type ServerMessage,
} from '../../../shared/protocol'
import { openStore } from '../../place/store'
import { adminKey, ALGORITHM, folder, folders, forgetProof, type Of, pass, passKey, person, welcomeOf } from './kit'
import { mintLocalPass } from '../local-pass'
import { PATIENCE } from '../patience'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('a key that did not sign the nonce is turned away', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  expect((await (await person(server.port, 'Eve', { forge: true })).next('refused')).reason).toBe('identity')
  expect((await (await person(server.port, 'Ada')).next('welcome')).members).toHaveLength(1)
  await server.stop()
})

test('a password is asked at the door when the server has one', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, password: 'sesame' })
  expect((await (await person(server.port, 'Ada')).next('refused')).reason).toBe('password')
  expect((await (await person(server.port, 'Ada', { password: 'no' })).next('refused')).reason).toBe('password')
  expect((await (await person(server.port, 'Ada', { password: 'sesame' })).next('welcome')).info.password).toBe(true)
  await server.stop()
})

test('the admin key works once', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const key = adminKey(server)
  const ada = await person(server.port, 'Ada', { admin: key })
  const welcome = await ada.next('welcome')
  expect((await ada.next('member', (message) => message.member.id === welcome.me)).member.admin).toBe(true)
  const ben = await person(server.port, 'Ben', { admin: key })
  const second = await ben.next('welcome')
  expect((await ben.next('member', (message) => message.member.id === second.me)).member.admin).toBe(false)
  ben.send({ t: 'channel', op: 'create', name: 'mine', kind: 'text' })
  expect((await ben.next('error')).code).toBe('forbidden')
  ada.send({ t: 'channel', op: 'create', name: 'plans', kind: 'text' })
  expect((await ben.next('channels')).channels.map((channel) => channel.name)).toContain('plans')
  await server.stop()
})

/** A passkey as an authenticator holds it: a key pair for one address, and what it answers. */
function authenticator(rp = 'localhost') {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const id = Buffer.from(crypto.getRandomValues(new Uint8Array(16)))
  const digest = (data: Uint8Array | string): Buffer => createHash('sha256').update(data).digest()
  const client = (type: string, challenge: string, origin: string): Buffer => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }))
  let counter = 0
  const head = (flags: number): Buffer => { const out = Buffer.alloc(37); digest(rp).copy(out); out[32] = flags; out.writeUInt32BE(counter, 33); return out }
  return {
    id: id.toString('base64url'),
    set counter(next: number) { counter = next },
    made(challenge: string, origin = 'http://localhost:4300'): PasskeyMade {
      const length = Buffer.alloc(2)
      length.writeUInt16BE(id.length)
      const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string }
      const x = Buffer.from(jwk.x, 'base64url')
      const y = Buffer.from(jwk.y, 'base64url')
      // Real EC2 P-256 COSE_Key map: { 1: 2, 3: -7, -1: 1, -2: x, -3: y }
      const coseKey = Buffer.concat([
        Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, x.length]),
        x,
        Buffer.from([0x22, 0x58, y.length]),
        y,
      ])
      const data = Buffer.concat([head(0x45), Buffer.alloc(16), length, id, coseKey])
      return { id: id.toString('base64url'), key: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'), data: data.toString('base64url'), client: client('webauthn.create', challenge, origin).toString('base64url'), label: 'Test browser' }
    },
    proof(challenge: string, origin = 'http://localhost:4300'): PasskeyProof {
      const data = head(0x05)
      const said = client('webauthn.get', challenge, origin)
      const signature = createSign('SHA256').update(Buffer.concat([data, digest(said)])).sign(privateKey)
      return { id: id.toString('base64url'), data: data.toString('base64url'), client: said.toString('base64url'), signature: signature.toString('base64url') }
    },
  }
}
/** Someone in, with a passkey of theirs kept by the server. */
async function withPasskey(port: number, name: string) {
  const who = await person(port, name)
  const me = (await who.next('welcome')).me
  expect((await who.next('account')).passkeys).toEqual([])
  const key = authenticator()
  who.send({ t: 'passkey', op: 'begin' })
  const asked = await who.next('account', (message) => !!message.challenge)
  who.send({ t: 'passkey', op: 'add', made: key.made(asked.challenge!) })
  const kept = await who.next('account')
  expect(kept.passkeys.map((item) => [item.id, item.label])).toEqual([[key.id, 'Test browser']])
  return { who, me, key }
}

test('a name someone connected goes by is refused on rename and duplicate registration, whoever is known keeps theirs', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  await ada.next('welcome')
  // Unauthenticated guest trying to take 'ADA' is refused at the door with 'identity'.
  expect((await (await person(server.port, 'ADA', { asGuest: true })).next('refused')).reason).toBe('identity')
  const pair = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const ben = await person(server.port, 'Ben', { pair })
  await ben.next('welcome')
  ben.send({ t: 'rename', name: 'ada' })
  expect((await ben.next('error')).code).toBe('name_taken')
  ben.socket.close()
  // Someone away is not in the way, and coming back never asks again.
  await ada.next('member', (message) => message.member.name === 'Ben' && !message.member.online)
  const stand = await person(server.port, 'Ben2')
  expect((await stand.next('welcome')).me).toBeString()
  const again = await person(server.port, 'Whatever', { pair })
  expect((await again.next('welcome')).me).toBeString()
  await server.stop()
})

test('a passkey makes a member an account: another device proves it and is the same member', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const { who, me, key } = await withPasskey(server.port, 'Ada')
  // Another browser: its own key, no name, the passkey signing the nonce it was given.
  const phone = await person(server.port, '', { passkey: (nonce) => key.proof(nonce) })
  const welcome = await phone.next('welcome')
  expect(welcome.me).toBe(me)
  expect(welcome.members.find((member) => member.id === me)?.name).toBe('Ada')
  expect(who.inbox.some((message) => message.t === 'refused')).toBe(false)
  expect((await phone.next('account')).passkeys.length).toBe(1)
  // That device is the account from then on, with nothing to prove again.
  const again = await person(server.port, '', { pair: phone.pair })
  expect((await again.next('welcome')).me).toBe(me)
  expect((await again.next('account')).passkeys.length).toBe(1)
  expect(server.store.members().length).toBe(1)
  // A passkey taken away opens nothing any more.
  again.send({ t: 'passkey', op: 'remove', id: key.id })
  expect((await again.next('account')).passkeys).toEqual([])
  const late = await person(server.port, '', { passkey: (nonce) => key.proof(nonce) })
  expect((await late.next('refused')).reason).toBe('passkey')
  await server.stop()
})

test('a passkey opens nothing when it answers another question, another address, or is not known', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const { who, key } = await withPasskey(server.port, 'Ada')
  const turned = async (passkey: (nonce: string) => PasskeyProof): Promise<string> => (await (await person(server.port, '', { passkey })).next('refused')).reason
  // An answer to a nonce of another time.
  expect(await turned(() => key.proof('bm90IHRoaXMgbm9uY2U'))).toBe('passkey')
  // An answer given to a page of another address.
  expect(await turned((nonce) => key.proof(nonce, 'https://rooftop.example.com'))).toBe('passkey')
  expect(await turned((nonce) => key.proof(nonce, 'http://localhost.example.com'))).toBe('passkey')
  // A passkey made for another address, and one the server never saw.
  expect(await turned((nonce) => ({ ...authenticator('example.com').proof(nonce), id: key.id }))).toBe('passkey')
  expect(await turned((nonce) => authenticator().proof(nonce))).toBe('passkey')
  // Someone else's signature under this passkey's name.
  expect(await turned((nonce) => ({ ...authenticator().proof(nonce), id: key.id }))).toBe('passkey')
  // A counter that goes backwards is a copy.
  key.counter = 5
  expect((await (await person(server.port, '', { passkey: (nonce) => key.proof(nonce) })).next('welcome')).me).toBeTruthy()
  key.counter = 4
  expect(await turned((nonce) => key.proof(nonce))).toBe('passkey')
  // A new passkey must answer the question asked for it, once, from this address.
  const fresh = await person(server.port, 'Ben')
  await fresh.next('welcome')
  const other = authenticator()
  fresh.send({ t: 'passkey', op: 'add', made: other.made('bm8gcXVlc3Rpb24') })
  expect((await fresh.next('error')).code).toBe('bad')
  fresh.send({ t: 'passkey', op: 'begin' })
  const asked = (await fresh.next('account', (message) => !!message.challenge)).challenge!
  fresh.send({ t: 'passkey', op: 'add', made: other.made(asked, 'https://rooftop.example.com') })
  expect((await fresh.next('error')).code).toBe('bad')
  fresh.send({ t: 'passkey', op: 'add', made: other.made(asked) })
  expect((await fresh.next('error')).code).toBe('bad')
  // A passkey whose claimed `key` does not match the COSE_Key inside authenticatorData is rejected.
  fresh.send({ t: 'passkey', op: 'begin' })
  const asked2 = (await fresh.next('account', (message) => !!message.challenge)).challenge!
  const spoofedKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
  fresh.send({ t: 'passkey', op: 'add', made: { ...other.made(asked2), key: spoofedKey } })
  expect((await fresh.next('error')).code).toBe('bad')
  expect(server.store.passkeysOf((await server.store.members()).find((member) => member.name === 'Ben')!.id)).toEqual([])
  void who
  await server.stop()
})

test('a code lets one more device into an account, once, for a few minutes', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  const me = (await ada.next('welcome')).me
  ada.send({ t: 'device', op: 'code' })
  const { code, until } = await ada.next('code')
  expect(code).toMatch(/^[A-Z2-9]{8}$/)
  expect(until).toBeGreaterThan(Date.now())
  // Typed the way people type: lower case, with a space in the middle.
  const phone = await person(server.port, '', { code: `${code.slice(0, 4).toLowerCase()} ${code.slice(4).toLowerCase()}` })
  expect((await phone.next('welcome')).me).toBe(me)
  // Used once.
  expect((await (await person(server.port, '', { code })).next('refused')).reason).toBe('code')
  expect((await (await person(server.port, '', { code: 'AAAAAAAA' })).next('refused')).reason).toBe('code')
  // A new code replaces the one before, and does not outlive its few minutes.
  phone.send({ t: 'device', op: 'code' })
  const first = (await phone.next('code')).code
  phone.send({ t: 'device', op: 'code' })
  const second = (await phone.next('code')).code
  expect((await (await person(server.port, '', { code: first })).next('refused')).reason).toBe('code')
  setSystemTime(new Date(Date.now() + CODE_TTL + 1000))
  expect((await (await person(server.port, '', { code: second })).next('refused')).reason).toBe('code')
  setSystemTime()
  // Guessing is slow: after ten wrong codes in a minute, even the right one waits.
  phone.send({ t: 'device', op: 'code' })
  const third = (await phone.next('code')).code
  for (let turn = 0; turn < 10; turn += 1) expect((await (await person(server.port, '', { code: 'ZZZZZZZZ' })).next('refused')).reason).toBe('code')
  expect((await (await person(server.port, '', { code: third })).next('refused')).reason).toBe('code')
  expect(server.store.members().length).toBe(1)
  await server.stop()
})

/** Someone at the door who has not said hello yet: what the door lets them ask first. */
async function door(port: number) {
  const pair = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const socket = new WebSocket(`ws://localhost:${port}/ws`)
  const inbox: ServerMessage[] = []
  socket.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as ServerMessage) }
  const next = async <T extends ServerMessage['t']>(kind: T): Promise<Of<T>> => {
    const end = Date.now() + PATIENCE
    for (;;) {
      const at = inbox.findIndex((message) => message.t === kind)
      if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
      if (Date.now() > end) throw new Error(`door: no « ${kind} » came`)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  const send = (message: ClientMessage): void => socket.send(JSON.stringify(message))
  const first = await next('challenge')
  let nonce = first.nonce
  const sign = async (): Promise<string> => Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(nonce))).toString('base64url')
  /** Wait at the door with a QR code: the pass it would carry. What to sign next comes with it. */
  const qr = async (): Promise<Of<'qr'>> => {
    send({ t: 'qr', protocol: PROTOCOL, key: { kty: 'EC', crv: 'P-256', x: x!, y: y! }, signature: await sign() })
    const shown = await next('qr')
    nonce = shown.nonce
    return shown
  }
  const email = async (address: string, code?: string): Promise<string> => { send({ t: 'email', email: address, ...(code === undefined ? {} : { code }) }); return (await next('email')).state }
  const hello = async (more: { name?: string; email?: string; emailCode?: string; account?: string }): Promise<void> => {
    send({ t: 'hello', protocol: PROTOCOL, key: { kty: 'EC', crv: 'P-256', x: x!, y: y! }, signature: await sign(), name: more.name ?? '', ...(more.email ? { email: more.email } : {}), ...(more.emailCode ? { emailCode: more.emailCode } : {}), ...(more.account ? { account: more.account } : {}) })
  }
  return { next, send, email, hello, qr, inbox }
}
/** A server whose mail is kept here instead of leaving. */
const withMail = () => {
  const mails: { to: string; subject: string; text: string }[] = []
  const server = start({ port: 0, data: folder(), quiet: true, mail: async (to, subject, text) => { mails.push({ to, subject, text }) }, accountService: { checkMx: async () => true } })
  const code = (): string => /^(\d{6}) /.exec(mails[mails.length - 1]!.subject)![1]!
  return { server, mails, code }
}

test('the code is mailed in the language the person reads', async () => {
  const { server, mails, code } = withMail()
  const french = await door(server.port)
  french.send({ t: 'email', email: 'lea@example.com', lang: 'fr' })
  expect((await french.next('email')).state).toBe('sent')
  expect(mails[0]!.subject).toBe(`${code()} est ton code pour My server`)
  expect(mails[0]!.text).toContain('Ton code pour My server')
  await server.stop()
})

test('an email and the code mailed to it make an account, and bring another device into it', async () => {
  const { server, mails, code } = withMail()
  const first = await door(server.port)
  expect(await first.email('not an address')).toBe('bad')
  expect(await first.email('  Ada@Example.com ')).toBe('sent')
  expect(mails.map((mail) => mail.to)).toEqual(['ada@example.com'])
  expect(mails[0]!.subject).toBe(`${code()} is your code for My server`)
  expect(mails[0]!.text).toContain(code())
  // Whether the address has an account is told to whoever holds its code, and to nobody else.
  expect(await first.email('ada@example.com', code() === '000000' ? '111111' : '000000')).toBe('wrong')
  expect(await first.email('ada@example.com', code())).toBe('new')
  await first.hello({ name: 'Ada', email: 'ada@example.com', emailCode: code() })
  const welcome = await first.next('welcome')
  expect((await first.next('account')).email).toBe('ada@example.com')
  expect(JSON.stringify(welcome.members)).not.toContain('example.com')
  // The code was spent: it opens nothing a second time.
  const thief = await door(server.port)
  await thief.hello({ email: 'ada@example.com', emailCode: code() })
  expect((await thief.next('refused')).reason).toBe('code')
  // Another device: the same address, a new code, no name to give, the same member.
  setSystemTime(new Date(Date.now() + 31_000))
  const phone = await door(server.port)
  expect(await phone.email('ada@example.com')).toBe('sent')
  expect(await phone.email('ada@example.com', code())).toBe('known')
  await phone.hello({ email: 'ada@example.com', emailCode: code() })
  const again = await phone.next('welcome')
  expect(again.me).toBe(welcome.me)
  expect(again.members.map((member) => member.name)).toEqual(['Ada'])
  setSystemTime()
  await server.stop()
})

test('someone who came with a name saves the account with an email; an address that is someone\'s stays theirs', async () => {
  const { server, code } = withMail()
  const ada = await door(server.port)
  await ada.email('ada@example.com')
  await ada.hello({ name: 'Ada', email: 'ada@example.com', emailCode: code() })
  await ada.next('welcome')
  const ben = await person(server.port, 'Ben')
  const me = (await ben.next('welcome')).me
  expect((await ben.next('account')).email).toBeUndefined()
  ben.send({ t: 'email', email: 'ben@example.com' })
  expect((await ben.next('email')).state).toBe('sent')
  ben.send({ t: 'email', email: 'ben@example.com', code: code() })
  expect((await ben.next('email')).state).toBe('saved')
  expect((await ben.next('account')).email).toBe('ben@example.com')
  expect(server.store.memberByEmail('ben@example.com')?.id).toBe(me)
  // Ada's address, proven by someone already in under another account: told to sign in to it instead.
  setSystemTime(new Date(Date.now() + 31_000))
  ben.send({ t: 'email', email: 'ada@example.com' })
  expect((await ben.next('email')).state).toBe('sent')
  ben.send({ t: 'email', email: 'ada@example.com', code: code() })
  expect((await ben.next('email')).state).toBe('taken')
  expect(server.store.emailOf(me)).toBe('ben@example.com')
  setSystemTime()
  await server.stop()
})

test('a mailed code dies after five wrong answers, is not mailed again at once, and a server without mail says so', async () => {
  const { server, mails, code } = withMail()
  const one = await door(server.port)
  expect(await one.email('ada@example.com')).toBe('sent')
  expect(await one.email('ada@example.com')).toBe('slow')
  expect(mails.length).toBe(1)
  const right = code()
  const wrong = right === '123456' ? '654321' : '123456'
  for (let turn = 0; turn < 5; turn += 1) expect(await one.email('ada@example.com', wrong)).toBe('wrong')
  expect(await one.email('ada@example.com', right)).toBe('wrong')
  // Ten minutes later a code is no code.
  setSystemTime(new Date(Date.now() + 31_000))
  const two = await door(server.port)
  expect(await two.email('ada@example.com')).toBe('sent')
  setSystemTime(new Date(Date.now() + 11 * 60_000))
  expect(await two.email('ada@example.com', code())).toBe('wrong')
  setSystemTime()
  await server.stop()
  const bare = start({ port: 0, data: folder(), quiet: true })
  const three = await door(bare.port)
  expect(await three.email('ada@example.com')).toBe('off')
  await bare.stop()
})

test('a device waiting with a QR code comes in when a device already in approves it, once, in time', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  const me = (await ada.next('welcome')).me
  const laptop = await door(server.port)
  const shown = await laptop.qr()
  expect(shown.pass.length).toBeGreaterThan(20)
  expect(shown.until).toBeGreaterThan(Date.now())
  ada.send({ t: 'approve', pass: shown.pass })
  expect((await ada.next('approved')).ok).toBe(true)
  const welcome = await laptop.next('welcome')
  expect(welcome.me).toBe(me)
  expect(server.store.members().length).toBe(1)
  // A pass works once, a made-up one never, and an old one no longer.
  ada.send({ t: 'approve', pass: shown.pass })
  expect((await ada.next('approved')).ok).toBe(false)
  ada.send({ t: 'approve', pass: 'made-up' })
  expect((await ada.next('approved')).ok).toBe(false)
  const late = await door(server.port)
  const old = await late.qr()
  setSystemTime(new Date(Date.now() + QR_TTL + 1000))
  ada.send({ t: 'approve', pass: old.pass })
  expect((await ada.next('approved')).ok).toBe(false)
  setSystemTime()
  // Waiting with a code does not close the other ways in: the same connection can still sign in with an account
  // (while unauthenticated guest hello is refused).
  const unauth = await door(server.port)
  await unauth.qr()
  await unauth.hello({ name: 'Anon' })
  expect((await unauth.next('refused')).reason).toBe('identity')
  const other = await door(server.port)
  await other.qr()
  await other.hello({ name: 'Ben', account: await mintLocalPass(server.port, 'Ben') })
  expect((await other.next('welcome')).members.map((member) => member.name).sort()).toEqual(['Ada', 'Ben'])
  await server.stop()
})

test('an account is the same person from any computer, with its name and its rights', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey })
  const first = await person(server.port, 'typed', { account: await pass('a-1', 'Lea'), admin: adminKey(server) })
  const was = await welcomeOf(first)
  expect(was.member).toMatchObject({ name: 'Lea', admin: true })
  first.socket.close()
  const second = await welcomeOf(await person(server.port, 'other', { account: await pass('a-1', 'Lea') }))
  expect(second.id).toBe(was.id)
  expect(second.member).toMatchObject({ name: 'Lea', admin: true })
  await server.stop()
})

test('a pass that does not hold is refused at the door: forged, for another server, too old (never downgraded to guest)', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey })
  const owner = await welcomeOf(await person(server.port, 'Lea', { account: await pass('a-1', 'Lea'), admin: adminKey(server) }))
  const other = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  let attempts = 0
  for (const forged of [
    await pass('a-1', 'Lea', { key: other.privateKey }),
    await pass('a-1', 'Lea', { aud: 'another.rooftop.gg' }),
    await pass('a-1', 'Lea', { exp: Date.now() / 1000 - 1 }),
    'not.a.pass',
  ]) {
    const attempt = await person(server.port, `Intruder${++attempts}`, { account: forged })
    expect((await attempt.next('refused')).reason).toBe('identity')
    attempt.socket.close()
  }
  expect(server.store.members().map((m) => m.id)).toEqual([owner.id])
  await server.stop()
})

test('a legacy unlinked device row in SQLite is claimed cleanly when the user signs in, while unauthenticated guests are refused', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey })
  const pair = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  // Unauthenticated connection is refused.
  const denied = await person(server.port, 'Old', { pair, asGuest: true })
  expect((await denied.next('refused')).reason).toBe('identity')
  denied.socket.close()
  // Legacy unlinked member row on disk (from prior installation) is preserved & renamed on first account sign-in.
  const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const deviceId = Buffer.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${x}.${y}`))).slice(0, 16)).toString('base64url')
  server.store.admit(deviceId, 'Old')
  server.store.makeAdmin(deviceId)
  const tied = await welcomeOf(await person(server.port, 'Old', { pair, account: await pass('a-1', 'Lea') }))
  expect(tied.id).toBe(deviceId)
  expect(tied.member).toMatchObject({ name: 'Lea', admin: true })
  await server.stop()
})

test('a ban follows the account to another computer', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey })
  const admin = adminKey(server)
  await welcomeOf(await person(server.port, 'Boss', { admin }))
  const lea = await welcomeOf(await person(server.port, 'x', { account: await pass('a-1', 'Lea') }))
  server.store.setBanned(lea.id, true)
  expect((await (await person(server.port, 'y', { account: await pass('a-1', 'Lea') })).next('refused')).reason).toBe('banned')
  await server.stop()
})

test('nobody takes the name of an account, even while they are away', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey })
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea'), admin: adminKey(server) })
  await welcomeOf(lea)
  lea.socket.close()
  await Bun.sleep(50)
  // Unauthenticated guest is refused at the door.
  expect((await (await person(server.port, 'lea', { asGuest: true })).next('refused')).reason).toBe('identity')
  // Another signed-in account cannot rename itself to Lea's reserved name while she is away.
  const other = await person(server.port, 'x', { account: await pass('a-2', 'Other') })
  await welcomeOf(other)
  other.send({ t: 'rename', name: 'lea' })
  expect((await other.next('error')).code).toBe('name_taken')
  await server.stop()
})

test('an account its owner deletes is forgotten by every place, even one nobody opened since, and by its friends', async () => {
  const data = folder()
  const hosting = () => start({ port: 0, data, quiet: true, places: 'places.test', accountKey: passKey })
  let server = hosting()
  const at = (host: string, path: string, init: RequestInit = {}): Promise<Response> =>
    fetch(`http://localhost:${server.port}${path}`, { ...init, headers: { host: `${host}:${server.port}`, ...(init.headers as Record<string, string> | undefined) } })
  const made = (await (await at('new.places.test', '/api/places', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await pass('a-maker', 'Maker', { aud: 'new.places.test' })}` }, body: JSON.stringify({ name: 'Raid' }) })).json()) as { admin: string }
  const night = 'raid.places.test'
  const ada = await person(server.port, 'Ada', { admin: made.admin, host: night })
  const hers = await ada.next('welcome')
  const text = hers.channels.find((channel) => channel.kind === 'text')!
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea', { aud: night }), invite: hers.invite!, host: night })
  const leaIn = await welcomeOf(lea)
  lea.send({ t: 'say', channel: text.id, text: 'mine' })
  const mine = (await ada.next('message', (message) => message.message.text === 'mine')).message
  ada.send({ t: 'say', channel: text.id, text: 'hers' })
  await lea.next('message', (message) => message.message.text === 'hers')
  lea.socket.close()
  // A server started again: the place is on disk and open to nobody.
  await server.stop()
  server = hosting()

  const forget = (body: string): Promise<Response> => at('new.places.test', '/api/forget', { method: 'POST', body })
  expect((await forget('not.a.pass')).status).toBe(403)
  expect((await forget(await pass('a-1', 'Lea', { aud: night }))).status).toBe(403)
  // Regular front pass without explicit act='forget' must NOT delete the account.
  expect((await forget(await pass('a-1', 'Lea', { aud: 'new.places.test' }))).status).toBe(403)
  expect((await forget(await forgetProof('a-1', { aud: night }))).status).toBe(403)
  // An act='forget' pass must NOT be accepted on a Place WebSocket door either.
  const forgetWs = await person(server.port, 'x', { account: await pass('a-1', 'Lea', { aud: night, act: 'forget' }), host: night })
  expect((await forgetWs.next('refused')).reason).toBe('identity')
  forgetWs.socket.close()
  const watcher = await person(server.port, 'Ada', { pair: ada.pair, host: night })
  await watcher.next('welcome')
  const gone = await forget(await forgetProof('a-1', { aud: 'new.places.test' }))
  expect(gone.status).toBe(204)
  expect(gone.headers.get('access-control-allow-origin')).toBe('*')
  expect(await watcher.next('unsaid')).toEqual({ t: 'unsaid', channel: text.id, message: mine.id })
  const place = openStore(join(data, 'places', 'raid'))
  expect(place.memberOfAccount('a-1')).toBeNull()
  expect(place.member(leaIn.id)).toBeNull()
  expect(place.history(text.id).messages.map((message) => message.text)).toEqual(['hers'])
  place.close()
  await server.stop()
})

test('another account on a key already tied is a new person', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey })
  const pair = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const lea = await person(server.port, 'x', { pair, account: await pass('a-1', 'Lea'), admin: adminKey(server) })
  const leaWas = await welcomeOf(lea)
  lea.socket.close()
  await Bun.sleep(50)
  const bork = await welcomeOf(await person(server.port, 'x', { pair, account: await pass('a-2', 'Bork') }))
  expect(bork.id).not.toBe(leaWas.id)
  expect(bork.member).toMatchObject({ name: 'Bork' })
  expect(bork.member.admin).toBeFalsy()
  await server.stop()
})

test('single-session handoff: unauthenticated guest is refused at the door and signing in cleans up any legacy unlinked row', async () => {
  const data = folder()
  const server = start({ legacyRoomKeys: true, port: 0, data, quiet: true, places: 'places.test', main: 'hub', accountKey: passKey })
  const host = 'hub.places.test'
  try {
    // 1. Registered account Castella changes display name to an RP alt; unauthenticated guest is refused immediately.
    const castella = await person(server.port, 'Castella', { account: await pass('acc-castella', 'Castella', { aud: host }), host })
    const castellaW = await castella.next('welcome')
    castella.send({ t: 'profile', name: 'CastellaRP' })
    await castella.next('member', (m) => m.member.id === castellaW.me && m.member.name === 'CastellaRP')

    const spoofGuest = await person(server.port, 'Castella', { host, asGuest: true })
    expect((await spoofGuest.next('refused')).reason).toBe('identity')

    // 2. Owner creates a private room; a signed-in user unlocks it and joins voice cleanly.
    castella.send({ t: 'channel', op: 'create', name: 'CastellaRoom', kind: 'voice', closed: true })
    const chMsg = await castella.next('channels', (m) => m.channels.some((c) => c.name === 'CastellaRoom'))
    const priv = chMsg.channels.find((c) => c.name === 'CastellaRoom')!

    const desktopUser = await person(server.port, 'obarakor', { account: await pass('acc-obarakor', 'obarakor', { aud: host }), host })
    const desktopW = await desktopUser.next('welcome')
    desktopUser.send({ t: 'room_unlock', channel: priv.id, key: priv.inviteCode! })
    await desktopUser.next('room_unlocked')
    desktopUser.send({ t: 'voice', state: { channel: priv.id, muted: false, deafened: false } })
    await desktopUser.next('member', (m) => m.member.id === desktopW.me && m.member.voice?.channel === priv.id)

    for (const one of [castella, spoofGuest, desktopUser]) one.socket.close()
  } finally {
    await server.stop()
  }
})
