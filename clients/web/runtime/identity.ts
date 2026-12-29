import type { PublicKey } from '../../../shared/protocol'

/**
 * Who you are on any server: a key pair made on this device the first time (ECDSA P-256), kept
 * in this browser. A server knows you by the public half and asks you to sign a nonce with the
 * other; there is no account and no password of yours anywhere.
 */
export interface Identity {
  key: PublicKey
  sign(nonce: string): Promise<string>
}

const KEY = 'rooftop.identity'
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const

interface Pair { publicKey: JsonWebKey; privateKey: JsonWebKey }

const base64url = (bytes: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export async function loadIdentity(): Promise<Identity> {
  const read = (): Pair | null => {
    try { return JSON.parse(localStorage.getItem(KEY) ?? 'null') as Pair | null } catch { return null }
  }
  let kept = read()
  if (!kept?.publicKey?.x || !kept.privateKey?.d) {
    const pair = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
    kept = { publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey), privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey) }
    localStorage.setItem(KEY, JSON.stringify(kept))
  }
  const privateKey = await crypto.subtle.importKey('jwk', kept.privateKey, ALGORITHM, false, ['sign'])
  const { x, y } = kept.publicKey
  return {
    key: { kty: 'EC', crv: 'P-256', x: x ?? '', y: y ?? '' },
    sign: async (nonce) => base64url(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(nonce))),
  }
}
