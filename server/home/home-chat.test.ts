// Conversations between friends: nothing lost, told just enough.
import { afterAll, expect, test, setDefaultTimeout } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HomeClient, HomeServer } from '../../shared/home'
import type { PublicKeyJwk } from '../../shared/account'
import { start } from '../host/start'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(30_000)

process.env.ROOFTOP_MEDIA_URL = 'wss://media.example.com'
process.env.ROOFTOP_MEDIA_KEY = 'testkey'
process.env.ROOFTOP_MEDIA_SECRET = 'a secret shared with the media server'

const folders: string[] = []
const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-home-chat-')); folders.push(dir); return dir }
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

const FRONT = 'new.places.test'
const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const accountKey = await crypto.subtle.exportKey('jwk', keys.publicKey) as PublicKeyJwk
const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')
async function pass(sub: string, name: string, aud = FRONT, key: CryptoKey = keys.privateKey, sid?: string): Promise<string> {
  const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud, ...(sid ? { sid } : {}), exp: Date.now() / 1000 + 300 }))}`
  return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(body)))}`
}

type Of<T extends HomeServer['t']> = Extract<HomeServer, { t: T }>
/** One device of someone: a socket on the front desk and what it was told. */
async function device(port: number, account: string | null, name = account ?? '', sid?: string): Promise<{ next: <T extends HomeServer['t']>(kind: T, match?: (message: Of<T>) => boolean) => Promise<Of<T>>; send: (message: HomeClient) => void; close: () => void; inbox: HomeServer[] }> {
  const socket = new WebSocket(`ws://localhost:${port}/api/home`, { headers: { host: FRONT } } as unknown as string[])
  const inbox: HomeServer[] = []
  let wake: (() => void) | null = null
  socket.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as HomeServer); wake?.() }
  await new Promise((resolve) => { socket.onopen = resolve })
  const send = (message: HomeClient): void => socket.send(JSON.stringify(message))
  const next = async <T extends HomeServer['t']>(kind: T, match: (message: Of<T>) => boolean = () => true): Promise<Of<T>> => {
    const end = Date.now() + 3000
    for (;;) {
      const at = inbox.findIndex((message) => message.t === kind && match(message as Of<T>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
      if (Date.now() > end) throw new Error(`${name}: no « ${kind} » came, only ${JSON.stringify(inbox)}`)
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 20) })
    }
  }
  if (account) send({ t: 'hello', pass: await pass(account, name, FRONT, keys.privateKey, sid) })
  return { next, send, close: () => socket.close(), inbox }
}
const nap = (ms = 60): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
/** Two people who said yes to each other. */
async function friends(port: number): Promise<[Awaited<ReturnType<typeof device>>, Awaited<ReturnType<typeof device>>]> {
  const ada = await device(port, 'ada-id', 'Ada')
  await ada.next('welcome')
  const mat = await device(port, 'mat-id', 'Mat')
  await mat.next('welcome')
  ada.send({ t: 'add', name: 'mat' })
  await mat.next('person', (message) => message.as === 'ask')
  mat.send({ t: 'accept', id: 'ada-id' })
  await ada.next('person', (message) => message.as === 'friend')
  await mat.next('person', (message) => message.as === 'friend')
  return [ada, mat]
}
/** The accounts the account service knows, as it spells them: having one does not mean having opened the app. */
const ACCOUNTS = ['Ada', 'Mat', 'Zoe', 'MaT2']
let accountsDown = false
const accountNamed = async (name: string): Promise<string | null> => {
  if (accountsDown) throw new Error('down')
  return ACCOUNTS.find((one) => one.toLowerCase() === name.toLowerCase()) ?? null
}
const hosting = (data = folder()) => start({ port: 0, data, quiet: true, places: 'places.test', accountKey, accountNamed })

test('the same send come twice is one note, and its sender hears it back', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  ada.send({ t: 'say', to: 'mat-id', text: 'on y va ?', nonce: 'n-1' })
  const first = await ada.next('note')
  expect(first.note.nonce).toBe('n-1')
  expect((await mat.next('note')).note.text).toBe('on y va ?')
  // The answer was lost with the connection: the app sends it again, from another device of hers.
  const phone = await device(server.port, 'ada-id', 'Ada')
  await phone.next('welcome')
  phone.send({ t: 'say', to: 'mat-id', text: 'on y va ?', nonce: 'n-1' })
  const echoed = await phone.next('note')
  expect(echoed).toMatchObject({ with: 'mat-id', note: { id: first.note.id, nonce: 'n-1' } })
  await nap(200)
  expect(mat.inbox.some((message) => message.t === 'note')).toBe(false)
  // A refused send names its nonce.
  ada.send({ t: 'say', to: 'mat-id', text: '   ', nonce: 'n-2' })
  expect((await ada.next('error')).nonce).toBe('n-2')
  ada.send({ t: 'say', to: 'nobody-id', text: 'hello', nonce: 'n-3' })
  expect((await ada.next('error')).nonce).toBe('n-3')
  // The same nonce with another friend is not the same send: refused, nothing written, the server stands.
  const zoe = await device(server.port, 'zoe-id', 'Zoe')
  await zoe.next('welcome')
  ada.send({ t: 'add', name: 'zoe' })
  await zoe.next('person', (message) => message.as === 'ask')
  zoe.send({ t: 'accept', id: 'ada-id' })
  await ada.next('person', (message) => message.as === 'friend')
  ada.send({ t: 'say', to: 'zoe-id', text: 'salut', nonce: 'n-1' })
  expect(await ada.next('error')).toMatchObject({ code: 'bad', nonce: 'n-1' })
  await nap(200)
  expect(zoe.inbox.some((message) => message.t === 'note')).toBe(false)
  await server.stop()
})

test('open with after returns incremental delta ascending and flags newer when >50 missed', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  const ids: number[] = []
  for (let i = 1; i <= 55; i++) {
    ada.send({ t: 'say', to: 'mat-id', text: `msg-${i}` })
    const sent = await ada.next('note')
    ids.push(sent.note.id)
  }
  // Small delta (<50 missed): returns only ids after ids[51] ascending with newer=false.
  mat.send({ t: 'open', with: 'ada-id', after: ids[51] })
  const small = await mat.next('notes', (m) => m.with === 'ada-id' && m.after === ids[51])
  expect(small.notes.map((n) => n.text)).toEqual(['msg-53', 'msg-54', 'msg-55'])
  expect(small.newer).toBe(false)
  expect(small.after).toBe(ids[51])

  // Large delta (>50 missed): caps at 50 ascending and sets newer=true so client falls back to latest page.
  mat.send({ t: 'open', with: 'ada-id', after: ids[0] })
  const large = await mat.next('notes', (m) => m.with === 'ada-id' && m.after === ids[0])
  expect(large.notes.length).toBe(50)
  expect(large.notes[0]?.text).toBe('msg-2')
  expect(large.notes[49]?.text).toBe('msg-51')
  expect(large.newer).toBe(true)

  // Normal open (without after) still returns latest 50 with after undefined.
  mat.send({ t: 'open', with: 'ada-id' })
  const full = await mat.next('notes', (m) => m.with === 'ada-id' && m.after === undefined)
  expect(full.notes.length).toBe(50)
  expect(full.notes[0]?.text).toBe('msg-6')
  expect(full.notes[49]?.text).toBe('msg-55')
  expect(full.more).toBe(true)
  await server.stop()
})
