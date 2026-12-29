import { createHash, createPublicKey, timingSafeEqual, verify, type KeyObject } from 'node:crypto'
import type { PasskeyMade, PasskeyProof } from '../../shared/protocol'
import { coseKeyToSpkiBase64Url } from '../account/passkey'

/**
 * Passkeys, the server's half (WebAuthn, level 2): a browser's authenticator holds a key pair for
 * this server's address, the server keeps the public half and checks what it signs. Nothing here
 * trusts the page: what was asked, where, and for which address are all read from what the
 * authenticator signed over.
 *
 * No attestation is asked: the server does not care which brand of authenticator it is, only
 * that the same one comes back.
 */

const bytes = (text: string): Buffer => Buffer.from(String(text ?? ''), 'base64url')
const sha256 = (data: Uint8Array | string): Buffer => createHash('sha256').update(data).digest()

export interface Asked {
  /** The nonce the server gave, as it was sent (base64url). */
  challenge: string
  /** The address passkeys of this server are tied to. */
  rp: string
}

/** A public key we accept: P-256, or RSA of 2048 bits and more (some Windows authenticators). */
function publicKey(spki: string): KeyObject | null {
  try {
    const key = createPublicKey({ key: bytes(spki), format: 'der', type: 'spki' })
    const details = key.asymmetricKeyDetails
    if (key.asymmetricKeyType === 'ec' && details?.namedCurve === 'prime256v1') return key
    if (key.asymmetricKeyType === 'rsa' && (details?.modulusLength ?? 0) >= 2048) return key
    return null
  } catch {
    return null
  }
}

/**
 * What every answer of an authenticator must show before anything else: it answered this
 * server's question (the nonce), from a page of this server's address, with someone present.
 * Gives back the flags and the counter, or null.
 */
function context(client: Buffer, data: Buffer, asked: Asked, type: 'webauthn.create' | 'webauthn.get'): { flags: number; counter: number } | null {
  let said: { type?: unknown; challenge?: unknown; origin?: unknown }
  try { said = JSON.parse(client.toString('utf8')) as typeof said } catch { return null }
  if (said.type !== type || said.challenge !== asked.challenge || !asked.challenge || typeof said.origin !== 'string') return null
  let from: URL
  try { from = new URL(said.origin) } catch { return null }
  if (from.hostname !== asked.rp && !from.hostname.endsWith(`.${asked.rp}`)) return null
  if (from.protocol !== 'https:' && from.hostname !== 'localhost') return null
  if (data.length < 37 || !sha256(asked.rp).equals(data.subarray(0, 32))) return null
  const flags = data[32]!
  // Someone was there (a touch, a face, a finger).
  if (!(flags & 0x01)) return null
  return { flags, counter: data.readUInt32BE(33) }
}

/** A passkey just made: checked, and what to keep of it. Extracts the COSE public key directly from authenticatorData. */
export function enrol(made: PasskeyMade, asked: Asked): { id: string; key: string; counter: number } | null {
  const data = bytes(made?.data)
  const seen = context(bytes(made?.client), data, asked, 'webauthn.create')
  // The data must carry the credential it speaks of, and that must be the one handed to us.
  if (!seen || !(seen.flags & 0x40) || data.length < 55) return null
  const length = data.readUInt16BE(53)
  if (length < 1 || length > 1023 || data.length < 55 + length) return null
  const id = data.subarray(55, 55 + length).toString('base64url')
  if (id !== made.id) return null
  const coseSlice = data.subarray(55 + length)
  if (!coseSlice.length) return null
  const extractedSpki = coseKeyToSpkiBase64Url(coseSlice)
  if (!extractedSpki) return null
  const extractedKey = publicKey(extractedSpki)
  if (!extractedKey) return null
  if (made.key) {
    const suppliedKey = publicKey(made.key)
    if (!suppliedKey) return null
    const derA = extractedKey.export({ format: 'der', type: 'spki' }) as Buffer
    const derB = suppliedKey.export({ format: 'der', type: 'spki' }) as Buffer
    if (derA.length !== derB.length || !timingSafeEqual(derA, derB)) return null
  }
  return { id, key: extractedSpki, counter: seen.counter }
}

/** An account proved with a passkey we hold: the new counter, or null. */
export function prove(proof: PasskeyProof, kept: { key: string; counter: number }, asked: Asked): { counter: number } | null {
  const data = bytes(proof?.data)
  const client = bytes(proof?.client)
  const seen = context(client, data, asked, 'webauthn.get')
  const key = publicKey(kept.key)
  if (!seen || !key) return null
  let signed = false
  try { signed = verify('sha256', Buffer.concat([data, sha256(client)]), key, bytes(proof.signature)) } catch { return null }
  if (!signed) return null
  // A counter that goes backwards is a copy of the authenticator. Passkeys kept in sync stay at 0.
  if (seen.counter !== 0 && seen.counter <= kept.counter) return null
  return { counter: seen.counter }
}
