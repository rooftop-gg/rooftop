import { createHash, createPublicKey, timingSafeEqual, verify, type KeyObject } from 'node:crypto'

/**
 * Sovereign Account Passkey verification (WebAuthn Level 2, zero external deps).
 * Supports both native iOS/Apple `ASAuthorizationPlatformPublicKeyCredentialProvider`
 * (CBOR `attestationObject` carrying COSE_Key P-256 / RSA) and browser SPKI `getPublicKey()`.
 */

const b64uToBuf = (raw: unknown): Buffer => {
  if (typeof raw !== 'string' || !raw || raw.length > 65_536) return Buffer.alloc(0)
  return Buffer.from(raw, 'base64url')
}

const sha256 = (data: Uint8Array | string): Buffer => createHash('sha256').update(data).digest()

const eqConst = (a: Buffer, b: Buffer): boolean => a.length === b.length && timingSafeEqual(a, b)

interface CborResult {
  value: unknown
  next: number
}

const MAX_CBOR_DEPTH = 8
const MAX_CBOR_ITEMS = 256

function readUintArg(buf: Buffer, offset: number, ai: number): { val: number; next: number } | null {
  if (ai < 24) return { val: ai, next: offset }
  if (ai === 24) {
    if (offset + 1 > buf.length) return null
    return { val: buf[offset]!, next: offset + 1 }
  }
  if (ai === 25) {
    if (offset + 2 > buf.length) return null
    return { val: buf.readUInt16BE(offset), next: offset + 2 }
  }
  if (ai === 26) {
    if (offset + 4 > buf.length) return null
    return { val: buf.readUInt32BE(offset), next: offset + 4 }
  }
  if (ai === 27) {
    if (offset + 8 > buf.length) return null
    const hi = buf.readUInt32BE(offset)
    const lo = buf.readUInt32BE(offset + 4)
    if (hi > 0x1f_ffff) return null
    return { val: hi * 0x1_0000_0000 + lo, next: offset + 8 }
  }
  return null
}

/** Bounds-checked RFC 8949 minimal CBOR decoder sufficient for WebAuthn attestationObject & COSE_Key. */
export function decodeCbor(buf: Buffer, offset = 0, depth = 0): CborResult | null {
  if (depth > MAX_CBOR_DEPTH || offset < 0 || offset >= buf.length) return null
  const head = buf[offset]!
  const major = head >> 5
  const ai = head & 0x1f
  let pos = offset + 1

  if (major === 0) {
    const arg = readUintArg(buf, pos, ai)
    return arg ? { value: arg.val, next: arg.next } : null
  }
  if (major === 1) {
    const arg = readUintArg(buf, pos, ai)
    return arg ? { value: -1 - arg.val, next: arg.next } : null
  }
  if (major === 2) {
    const arg = readUintArg(buf, pos, ai)
    if (!arg || arg.next + arg.val > buf.length) return null
    return { value: Buffer.from(buf.subarray(arg.next, arg.next + arg.val)), next: arg.next + arg.val }
  }
  if (major === 3) {
    const arg = readUintArg(buf, pos, ai)
    if (!arg || arg.next + arg.val > buf.length) return null
    return { value: buf.subarray(arg.next, arg.next + arg.val).toString('utf8'), next: arg.next + arg.val }
  }
  if (major === 4) {
    const arg = readUintArg(buf, pos, ai)
    if (!arg || arg.val > MAX_CBOR_ITEMS) return null
    pos = arg.next
    const arr: unknown[] = []
    for (let i = 0; i < arg.val; i += 1) {
      const item = decodeCbor(buf, pos, depth + 1)
      if (!item) return null
      arr.push(item.value)
      pos = item.next
    }
    return { value: arr, next: pos }
  }
  if (major === 5) {
    const arg = readUintArg(buf, pos, ai)
    if (!arg || arg.val > MAX_CBOR_ITEMS) return null
    pos = arg.next
    const map = new Map<string | number, unknown>()
    for (let i = 0; i < arg.val; i += 1) {
      const k = decodeCbor(buf, pos, depth + 1)
      if (!k || (typeof k.value !== 'string' && typeof k.value !== 'number')) return null
      const v = decodeCbor(buf, k.next, depth + 1)
      if (!v) return null
      map.set(k.value, v.value)
      pos = v.next
    }
    return { value: map, next: pos }
  }
  if (major === 6) {
    const arg = readUintArg(buf, pos, ai)
    if (!arg) return null
    return decodeCbor(buf, arg.next, depth + 1)
  }
  if (major === 7) {
    if (ai === 20) return { value: false, next: pos }
    if (ai === 21) return { value: true, next: pos }
    if (ai === 22) return { value: null, next: pos }
    if (ai === 23) return { value: undefined, next: pos }
    if (ai === 25 && pos + 2 <= buf.length) return { value: 0, next: pos + 2 }
    if (ai === 26 && pos + 4 <= buf.length) return { value: buf.readFloatBE(pos), next: pos + 4 }
    if (ai === 27 && pos + 8 <= buf.length) return { value: buf.readDoubleBE(pos), next: pos + 8 }
    return null
  }
  return null
}

export function coseKeyToSpkiBase64Url(coseBytes: Buffer): string | null {
  const decoded = decodeCbor(coseBytes, 0, 0)
  if (!decoded || !(decoded.value instanceof Map)) return null
  const m = decoded.value
  const kty = m.get(1)
  const alg = m.get(3)

  // EC2 P-256 (ES256): kty=2, alg=-7, crv=1, x=-2 (32B), y=-3 (32B)
  if (kty === 2 && alg === -7 && m.get(-1) === 1) {
    const x = m.get(-2)
    const y = m.get(-3)
    if (!Buffer.isBuffer(x) || !Buffer.isBuffer(y) || x.length !== 32 || y.length !== 32) return null
    try {
      const key = createPublicKey({
        key: { kty: 'EC', crv: 'P-256', x: x.toString('base64url'), y: y.toString('base64url') },
        format: 'jwk',
      })
      return (key.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64url')
    } catch {
      return null
    }
  }

  // RSA (RS256): kty=3, alg=-257, n=-1 (>=2048 bits), e=-2
  if (kty === 3 && alg === -257) {
    const n = m.get(-1)
    const e = m.get(-2)
    if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e) || n.length < 256 || e.length < 1 || e.length > 8) return null
    try {
      const key = createPublicKey({
        key: { kty: 'RSA', n: n.toString('base64url'), e: e.toString('base64url') },
        format: 'jwk',
      })
      return (key.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64url')
    } catch {
      return null
    }
  }

  return null
}

function parseSpkiPublicKey(spkiB64u: string): KeyObject | null {
  const der = b64uToBuf(spkiB64u)
  if (!der.length) return null
  try {
    const key = createPublicKey({ key: der, format: 'der', type: 'spki' })
    const details = key.asymmetricKeyDetails
    if (key.asymmetricKeyType === 'ec' && details?.namedCurve === 'prime256v1') return key
    if (key.asymmetricKeyType === 'rsa' && (details?.modulusLength ?? 0) >= 2048) return key
    return null
  } catch {
    return null
  }
}

export interface ExpectedPasskeyContext {
  challenge: string
  rpId: string
}

function verifyClientAndAuthData(
  clientData: Buffer,
  authData: Buffer,
  expected: ExpectedPasskeyContext,
  wantType: 'webauthn.create' | 'webauthn.get',
): { flags: number; counter: number } | null {
  if (!clientData.length || authData.length < 37 || !expected.challenge || !expected.rpId) return null
  let parsed: { type?: unknown; challenge?: unknown; origin?: unknown }
  try {
    parsed = JSON.parse(clientData.toString('utf8')) as typeof parsed
  } catch {
    return null
  }
  if (parsed.type !== wantType || typeof parsed.challenge !== 'string' || typeof parsed.origin !== 'string') return null
  if (!eqConst(Buffer.from(parsed.challenge, 'utf8'), Buffer.from(expected.challenge, 'utf8'))) return null

  const rp = expected.rpId.toLowerCase()
  let from: URL
  try {
    from = new URL(parsed.origin)
  } catch {
    return null
  }
  const host = from.hostname.toLowerCase()
  const hostMatches = host === rp || host.endsWith(`.${rp}`)
  const isLocalRp = rp === 'localhost' || rp === '127.0.0.1'
  const schemeOk = from.protocol === 'https:' || (isLocalRp && from.protocol === 'http:')
  if (!hostMatches || !schemeOk) return null

  if (!eqConst(sha256(rp), authData.subarray(0, 32))) return null
  const flags = authData[32]!
  // User Presence (UP) bit is mandatory.
  if ((flags & 0x01) === 0) return null
  return { flags, counter: authData.readUInt32BE(33) }
}

export interface AccountPasskeyRegistrationInput {
  id: string
  clientDataJSON: string
  /** CBOR attestationObject from native iOS/Android or WebAuthn create(). */
  attestationObject?: string
  /** Optional browser path: raw authenticatorData + SPKI publicKey. */
  authenticatorData?: string
  publicKey?: string
}

export function verifyAccountPasskeyRegistration(
  input: AccountPasskeyRegistrationInput,
  expected: ExpectedPasskeyContext,
): { id: string; publicKey: string; counter: number } | null {
  const clientData = b64uToBuf(input.clientDataJSON)
  let authData: Buffer
  let suppliedSpki: string | null = null

  if (input.attestationObject) {
    const attBytes = b64uToBuf(input.attestationObject)
    const decoded = decodeCbor(attBytes, 0, 0)
    if (!decoded || !(decoded.value instanceof Map)) return null
    const rawAuth = decoded.value.get('authData')
    if (!Buffer.isBuffer(rawAuth)) return null
    authData = rawAuth
  } else if (input.authenticatorData) {
    authData = b64uToBuf(input.authenticatorData)
    if (input.publicKey) suppliedSpki = input.publicKey
  } else {
    return null
  }

  const ctx = verifyClientAndAuthData(clientData, authData, expected, 'webauthn.create')
  // Attested Credential Data (AT, 0x40) bit must be set.
  if (!ctx || (ctx.flags & 0x40) === 0 || authData.length < 55) return null

  const credIdLen = authData.readUInt16BE(53)
  if (credIdLen < 1 || credIdLen > 1023 || authData.length < 55 + credIdLen) return null
  const credId = authData.subarray(55, 55 + credIdLen).toString('base64url')
  if (credId !== input.id) return null

  // Always derive the public key from the COSE_Key embedded inside authenticatorData.
  // Never trust an unverified client-supplied `publicKey` that does not match authenticatorData.
  const coseSlice = authData.subarray(55 + credIdLen)
  if (!coseSlice.length) return null
  const spkiB64u = coseKeyToSpkiBase64Url(coseSlice)
  if (!spkiB64u) return null
  const parsedCose = parseSpkiPublicKey(spkiB64u)
  if (!parsedCose) return null
  if (suppliedSpki) {
    const parsedSupplied = parseSpkiPublicKey(suppliedSpki)
    if (!parsedSupplied) return null
    const derA = parsedCose.export({ format: 'der', type: 'spki' }) as Buffer
    const derB = parsedSupplied.export({ format: 'der', type: 'spki' }) as Buffer
    if (!eqConst(derA, derB)) return null
  }

  return { id: credId, publicKey: spkiB64u, counter: ctx.counter }
}

export interface AccountPasskeyAssertionInput {
  id: string
  authenticatorData: string
  clientDataJSON: string
  signature: string
}

export function verifyAccountPasskeyAssertion(
  input: AccountPasskeyAssertionInput,
  stored: { publicKey: string; counter: number },
  expected: ExpectedPasskeyContext,
): { counter: number; checked: boolean } | null {
  const authData = b64uToBuf(input.authenticatorData)
  const clientData = b64uToBuf(input.clientDataJSON)
  const sig = b64uToBuf(input.signature)
  if (!sig.length) return null

  const ctx = verifyClientAndAuthData(clientData, authData, expected, 'webauthn.get')
  if (!ctx) return null

  const key = parseSpkiPublicKey(stored.publicKey)
  if (!key) return null

  let ok = false
  try {
    ok = verify('sha256', Buffer.concat([authData, sha256(clientData)]), key, sig)
  } catch {
    return null
  }
  if (!ok) return null

  // Synced passkeys (iCloud Keychain / Google Password Manager) report signCount = 0.
  // Hardware authenticators with non-zero counters must strictly advance.
  if (ctx.counter !== 0 && ctx.counter <= stored.counter) return null
  // User Verification (UV, 0x04): the device checked a fingerprint, a face or its lock, not only a touch.
  return { counter: ctx.counter, checked: (ctx.flags & 0x04) !== 0 }
}
