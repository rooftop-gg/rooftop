import { createHash, createHmac, generateKeyPairSync, randomBytes, timingSafeEqual } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { PublicKeyJwk } from '../../shared/account'

export const TOKEN_HASH_PREFIX = 'sha256:'
export const PAIR_SEAL_PREFIX = 'enc:'
const PAIR_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'

export interface PrivateKeyJwk extends PublicKeyJwk {
  d: string
}

export interface SigningKeyMaterial {
  /** Canonical format-independent secret fingerprint (`x:y:d`) used for domain-separated SHA-256 key derivation. */
  canonicalSecret: string
  privateJwk: PrivateKeyJwk
  publicJwk: PublicKeyJwk
  kid: string
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export function hmacHex(secret: string, text: string): string {
  return createHmac('sha256', secret).update(text).digest('hex')
}

export function isHashedToken(stored: string): boolean {
  return stored.startsWith(TOKEN_HASH_PREFIX) && stored.length === TOKEN_HASH_PREFIX.length + 64
}

export function tokenDigest(rawToken: string): string {
  return `${TOKEN_HASH_PREFIX}${sha256(`tok:${rawToken}`)}`
}

export function sessionIdOf(rawToken: string): string {
  return sha256(`sid:${rawToken}`).slice(0, 16)
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  if (!a || !b) return false
  const ba = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  if (ba.length !== bb.length) return false
  return timingSafeEqual(ba, bb)
}

export function randomHex(bytes: number): string {
  return randomBytes(bytes).toString('hex')
}

export function randomOtp(): string {
  let out = ''
  while (out.length < 6) {
    for (const byte of randomBytes(16)) {
      if (byte < 250 && out.length < 6) out += String(byte % 10)
    }
  }
  return out
}

export function randomPairCode(): string {
  const buf = randomBytes(4)
  let out = 'RT-'
  for (const b of buf) out += PAIR_ALPHABET[b % PAIR_ALPHABET.length]
  return out
}

export function normalizePairCode(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const body = clean.startsWith('RT') && clean.length === 6 ? clean.slice(2) : clean.length === 4 ? clean : ''
  if (body.length !== 4) return ''
  for (const ch of body) if (!PAIR_ALPHABET.includes(ch)) return ''
  return `RT-${body}`
}

export function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url')
}

export function jsonPart(v: unknown): string {
  return Buffer.from(JSON.stringify(v), 'utf8').toString('base64url')
}

function fromB64url(input: string): Uint8Array<ArrayBuffer> | null {
  try {
    const raw = Buffer.from(input, 'base64url')
    const out = new Uint8Array(new ArrayBuffer(raw.length))
    out.set(raw)
    return out
  } catch {
    return null
  }
}

export function parseSigningKey(rawJson: string, kid = 'rooftop-account-2'): SigningKeyMaterial {
  const jwk = JSON.parse(rawJson) as Partial<PrivateKeyJwk>
  if (
    jwk.kty !== 'EC'
    || jwk.crv !== 'P-256'
    || typeof jwk.x !== 'string'
    || typeof jwk.y !== 'string'
    || typeof jwk.d !== 'string'
  ) {
    throw new Error('Invalid ES256 P-256 signing key JWK')
  }
  const privateJwk: PrivateKeyJwk = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d }
  return {
    canonicalSecret: `${jwk.x}:${jwk.y}:${jwk.d}`,
    privateJwk,
    publicJwk: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
    kid,
  }
}

/**
 * Loads an explicit ES256 P-256 JWK or, when standalone self-host mode is enabled (`autoGenerate`),
 * persists an auto-generated `0600` `.account-signing.jwk` keyfile outside `accounts.db` via
 * temp file + fsync + `linkSync` (atomic and concurrent-boot-safe on standard POSIX filesystems),
 * falling back to atomic `renameSync` on filesystems that do not support hard links.
 */
export function loadOrCreateSigningKey(
  dataDir: string,
  explicitRaw: string | undefined,
  autoGenerate: boolean,
): SigningKeyMaterial | null {
  const trimmed = explicitRaw?.trim()
  if (trimmed) return parseSigningKey(trimmed, 'rooftop-account-2')
  if (!autoGenerate) return null
  const keyFile = join(dataDir, '.account-signing.jwk')
  if (existsSync(keyFile)) {
    return parseSigningKey(readFileSync(keyFile, 'utf8').trim(), 'rooftop-account-local')
  }
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const privJwk = privateKey.export({ format: 'jwk' }) as Partial<PrivateKeyJwk>
  const rawJson = JSON.stringify(privJwk)
  mkdirSync(dirname(keyFile), { recursive: true })
  const tmpFile = `${keyFile}.tmp.${process.pid}.${randomHex(6)}`
  const fd = openSync(tmpFile, 'wx', 0o600)
  try {
    writeSync(fd, `${rawJson}\n`, undefined, 'utf8')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  try {
    linkSync(tmpFile, keyFile)
    unlinkSync(tmpFile)
    return parseSigningKey(rawJson, 'rooftop-account-local')
  } catch (err) {
    const code = (err as { code?: string })?.code ?? ''
    if (code === 'EEXIST') {
      try { unlinkSync(tmpFile) } catch { /* ignore cleanup failure */ }
      return parseSigningKey(readFileSync(keyFile, 'utf8').trim(), 'rooftop-account-local')
    }
    // Fallback for filesystems without hard-link support (e.g., FAT/SMB/some container mounts):
    // atomic rename of the already-fsynced temp file prevents partial/corrupt keyfiles on crash.
    if (code === 'EPERM' || code === 'ENOTSUP' || code === 'ENOSYS' || code === 'EXDEV') {
      try {
        if (existsSync(keyFile)) {
          try { unlinkSync(tmpFile) } catch { /* ignore cleanup failure */ }
          return parseSigningKey(readFileSync(keyFile, 'utf8').trim(), 'rooftop-account-local')
        }
        renameSync(tmpFile, keyFile)
        return parseSigningKey(readFileSync(keyFile, 'utf8').trim(), 'rooftop-account-local')
      } catch (renErr) {
        try { unlinkSync(tmpFile) } catch { /* ignore cleanup failure */ }
        throw renErr
      }
    }
    try { unlinkSync(tmpFile) } catch { /* ignore cleanup failure */ }
    throw err
  }
}

async function pairingAesKey(canonicalSecret: string): Promise<CryptoKey> {
  const raw = createHash('sha256').update(`rooftop-pair-seal-v1:${canonicalSecret}`).digest()
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

export async function sealPairingToken(rawToken: string, canonicalSecret: string | undefined): Promise<string | null> {
  if (!canonicalSecret) return null
  const key = await pairingAesKey(canonicalSecret)
  const iv = new Uint8Array(new ArrayBuffer(12))
  crypto.getRandomValues(iv)
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(rawToken)),
  )
  return `${PAIR_SEAL_PREFIX}${b64url(iv)}.${b64url(ct)}`
}

export async function unsealPairingToken(stored: string, canonicalSecret: string | undefined): Promise<string | null> {
  if (!stored.startsWith(PAIR_SEAL_PREFIX)) return stored
  if (!canonicalSecret) return null
  const parts = stored.slice(PAIR_SEAL_PREFIX.length).split('.')
  if (parts.length !== 2) return null
  const iv = fromB64url(parts[0]!)
  const ct = fromB64url(parts[1]!)
  if (!iv || iv.length !== 12 || !ct || ct.length < 16) return null
  try {
    const key = await pairingAesKey(canonicalSecret)
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct)
    return new TextDecoder().decode(pt)
  } catch {
    return null
  }
}

export async function signEs256Payload(material: SigningKeyMaterial, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey('jwk', material.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(payload))
  return b64url(new Uint8Array(sig))
}

export async function signAccountPass(
  material: SigningKeyMaterial,
  claims: Record<string, unknown>,
): Promise<string> {
  const head = `${jsonPart({ alg: 'ES256', typ: 'JWT', kid: material.kid })}.${jsonPart(claims)}`
  const sig = await signEs256Payload(material, head)
  return `${head}.${sig}`
}
