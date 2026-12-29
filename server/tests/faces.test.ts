import { afterEach, expect, test } from 'bun:test'
import type { PublicKeyJwk } from '../../shared/account'
import { avatarPresetSlotOf } from '../../shared/profiles'
import { openAdmin } from '../admin/admin'

const FRONT = 'new.places.test'
const PICTURE = 'a'.repeat(32)
const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const accountKey = await crypto.subtle.exportKey('jwk', keys.publicKey) as PublicKeyJwk
const pass = async (sub: string): Promise<string> => {
  const enc = (obj: object) => Buffer.from(JSON.stringify(obj)).toString('base64url')
  const body = `${enc({ alg: 'ES256' })}.${enc({ sub, name: sub, aud: FRONT, exp: Date.now() / 1000 + 300 })}`
  return `${body}.${Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body))).toString('base64url')}`
}
const opened: { close: () => void }[] = []
afterEach(() => { for (const a of opened.splice(0)) a.close() })

function desk(answer: () => Response = () => new Response('png', { headers: { 'content-type': 'image/png' } })) {
  const fetched: string[] = []
  const knownLogins = new Set<string>()
  const people = [
    { account: 'boss', name: 'Lou', avatar: PICTURE, seen: 1 },
    { account: 'p-1', name: 'Mia', avatar: 'preset:7', seen: 1 },
    { account: 'p-2', name: 'Noa', avatar: null, seen: 1 },
    { account: 'p-3', name: 'Lou', avatar: null, seen: 1 },
  ]
  const admin = openAdmin(':memory:', {
    accountKey,
    address: FRONT,
    nameOf: (a) => people.find((p) => p.account === a)?.name ?? a,
    isBarred: () => false,
    barAccount: () => {},
    liftAccount: () => {},
    listAccounts: () => people,
    serveAvatar: (id) => id === PICTURE ? new Response('own') : null,
    fetch: (async (url: string) => { fetched.push(url); return answer() }) as unknown as typeof fetch,
    extension: () => ({ knowsGithubLogin: (login) => knownLogins.has(login.toLowerCase()) }),
  })
  opened.push(admin)
  admin.setRole('system', 'boss', 'owner')
  const get = async (path: string, who = 'boss'): Promise<Response> => {
    const url = new URL(`https://${FRONT}/api/admin/${path}`)
    return (await admin.handle(new Request(url.href, { headers: { authorization: `Bearer ${await pass(who)}` } }), url))!
  }
  return { fetched, get, allowLogin: (login: string) => knownLogins.add(login.toLowerCase()) }
}

test('a face is the one of the app: chosen, or the portrait of the name', async () => {
  const { get } = desk()
  const at = async (path: string) => { const r = await get(path); return r.headers.get('location') ?? await r.text() }
  expect(await at('face/account/boss')).toBe('own')
  expect(await at('face/account/p-1')).toBe('/app/assets/avatars/7.webp')
  expect(await at('face/account/p-2')).toBe(`/app/assets/avatars/${avatarPresetSlotOf('Noa')}.webp`)
  // A guest who takes a name of the team does not get its face; a card given to that name does.
  expect(await at('face/account/-?name=Lou')).toBe(`/app/assets/avatars/${avatarPresetSlotOf('Lou')}.webp`)
  expect(await at('face/team?name=lou')).toBe('own')
  expect((await get('face/account/%E0%A4%A')).status).toBe(404)
  expect((await get('face/account/boss', 'p-1')).status).toBe(403)
})

test('GitHub is asked once, and only for accounts an extension knows', async () => {
  const { fetched, get, allowLogin } = desk()
  expect((await get('face/github/lou78')).status).toBe(204)
  expect(fetched).toEqual([])
  allowLogin('lou78')
  expect(await Promise.all([get('face/github/lou78'), get('face/github/LOU78')].map(async (r) => (await r).status))).toEqual([200, 200])
  expect(fetched.length).toBe(1)
  expect((await get('face/github/stranger')).status).toBe(204)
  const page = desk(() => new Response('<script>', { headers: { 'content-type': 'text/html' } }))
  page.allowLogin('lou78')
  expect((await page.get('face/github/lou78')).status).toBe(204)
})
