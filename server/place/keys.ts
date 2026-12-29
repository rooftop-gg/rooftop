/** Keys and secrets: made, compared, and proven. */
import { createHash, timingSafeEqual } from 'node:crypto'
import type { PublicKey } from '../../shared/protocol'

export const base64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url')

export const newKey = (): string => base64url(crypto.getRandomValues(new Uint8Array(15)))

export const same = (a: string, b: string): boolean =>
  timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())

/** Who holds the key that signed the nonce: their id (a digest of the public key), or null. */
export async function identify(key: PublicKey, signature: string, nonce: string): Promise<string | null> {
  try {
    if (key?.kty !== 'EC' || key.crv !== 'P-256' || typeof key.x !== 'string' || typeof key.y !== 'string') return null
    const publicKey = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: key.x, y: key.y }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    const signed = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, Buffer.from(signature, 'base64url'), new TextEncoder().encode(nonce))
    if (!signed) return null
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${key.x}.${key.y}`))
    return base64url(new Uint8Array(digest).slice(0, 16))
  } catch {
    return null
  }
}
