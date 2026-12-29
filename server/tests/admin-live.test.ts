import { expect, test } from 'bun:test'
import type { PublicKeyJwk } from '../../shared/account'
import { openAdmin } from '../admin/admin'

const FRONT = 'new.places.test'
const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const accountKey = await crypto.subtle.exportKey('jwk', keys.publicKey) as PublicKeyJwk
const pass = async (sub: string): Promise<string> => {
  const enc = (obj: object) => Buffer.from(JSON.stringify(obj)).toString('base64url')
  const body = `${enc({ alg: 'ES256' })}.${enc({ sub, name: sub, aud: FRONT, exp: Date.now() / 1000 + 300 })}`
  return `${body}.${Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body))).toString('base64url')}`
}

test('only the team sees who is here now', async () => {
  const snapshot = { at: 1, totals: { users: 0, connections: 0, voice: 0, streaming: 0, placesOpen: 0 }, places: [], users: [] }
  const nodes = [{ id: 'eu-west', label: 'Europe', primary: true, up: true, latencyMs: 12, rooms: 1, participants: 2, checkedAt: 1 }]
  const admin = openAdmin(':memory:', {
    accountKey, address: FRONT, nameOf: (a) => a, isBarred: () => false, barAccount: () => {}, liftAccount: () => {}, listAccounts: () => [], live: () => snapshot, voiceNodes: async () => nodes,
  })
  try {
    admin.setRole('system', 'mate', 'team')
    const ask = async (who: string | null) => {
      const url = new URL(`https://${FRONT}/api/admin/live`)
      const res = (await admin.handle(new Request(url.href, { headers: who ? { authorization: `Bearer ${await pass(who)}` } : {} }), url))!
      return [res.status, await res.json()]
    }
    expect(await ask('mate')).toEqual([200, { live: snapshot, nodes }])
    expect((await ask('player'))[0]).toBe(403)
    expect((await ask(null))[0]).toBe(401)
  } finally { admin.close() }
})
