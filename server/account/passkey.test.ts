import { describe, expect, test } from 'bun:test'
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAccountService } from './service'

const b64u = (buf: Buffer | Uint8Array): string => Buffer.from(buf).toString('base64url')
const sha256 = (data: Buffer | string): Buffer => createHash('sha256').update(data).digest()

function cborUint(major: number, n: number): Buffer {
  const prefix = major << 5
  if (n < 24) return Buffer.from([prefix | n])
  if (n < 256) return Buffer.from([prefix | 24, n])
  if (n < 65536) {
    const b = Buffer.alloc(3)
    b[0] = prefix | 25
    b.writeUInt16BE(n, 1)
    return b
  }
  const b = Buffer.alloc(5)
  b[0] = prefix | 26
  b.writeUInt32BE(n, 1)
  return b
}

function cborInt(n: number): Buffer {
  return n >= 0 ? cborUint(0, n) : cborUint(1, -1 - n)
}
const cborBytes = (b: Buffer): Buffer => Buffer.concat([cborUint(2, b.length), b])
const cborText = (s: string): Buffer => {
  const utf8 = Buffer.from(s, 'utf8')
  return Buffer.concat([cborUint(3, utf8.length), utf8])
}

/** Build a real Apple/WebAuthn CBOR attestationObject carrying an EC2 P-256 COSE_Key. */
function buildIosAttestation(rpId: string, credId: Buffer, publicJwk: { x: string; y: string }, counter = 0): Buffer {
  const x = Buffer.from(publicJwk.x, 'base64url')
  const y = Buffer.from(publicJwk.y, 'base64url')
  // COSE_Key map: { 1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y }
  const coseKey = Buffer.concat([
    cborUint(5, 5),
    cborInt(1), cborInt(2),
    cborInt(3), cborInt(-7),
    cborInt(-1), cborInt(1),
    cborInt(-2), cborBytes(x),
    cborInt(-3), cborBytes(y),
  ])
  const flags = Buffer.from([0x01 | 0x40]) // UP | AT
  const countBuf = Buffer.alloc(4)
  countBuf.writeUInt32BE(counter, 0)
  const aaguid = Buffer.alloc(16, 0)
  const lenBuf = Buffer.alloc(2)
  lenBuf.writeUInt16BE(credId.length, 0)
  const authData = Buffer.concat([sha256(rpId), flags, countBuf, aaguid, lenBuf, credId, coseKey])
  // Attestation map: { "fmt": "none", "attStmt": {}, "authData": authData }
  return Buffer.concat([
    cborUint(5, 3),
    cborText('fmt'), cborText('none'),
    cborText('attStmt'), cborUint(5, 0),
    cborText('authData'), cborBytes(authData),
  ])
}

function buildAssertion(rpId: string, challenge: string, origin: string, privateKey: KeyObject, counter = 0) {
  const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin }), 'utf8')
  const flags = Buffer.from([0x01]) // UP
  const countBuf = Buffer.alloc(4)
  countBuf.writeUInt32BE(counter, 0)
  const authData = Buffer.concat([sha256(rpId), flags, countBuf])
  const sig = sign('sha256', Buffer.concat([authData, sha256(clientDataJSON)]), privateKey)
  return {
    authenticatorData: b64u(authData),
    clientDataJSON: b64u(clientDataJSON),
    signature: b64u(sig),
  }
}

describe('sovereign account passkeys (iOS CBOR + WebAuthn login)', () => {
  test('full register -> sign-in -> replay/tamper/rollback guards -> agent block -> delete', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-pk-'))
    let lastOtp = ''
    const svc = openAccountService({
      dataDir: dir,
      autoGenerateKey: true,
      domain: 'rooftop.gg',
      appOrigin: 'https://rooftop.gg',
      checkMx: async () => true,
      mail: async (_to, _subj, text) => {
        const m = /\b(\d{6})\b/.exec(text)
        if (m) lastOtp = m[1]!
      },
    })!

    const call = async (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => {
      const url = new URL(`https://rooftop.gg${path}`)
      const req = new Request(url.toString(), {
        method,
        headers: {
          ...(body ? { 'content-type': 'application/json' } : {}),
          'x-rooftop-device': JSON.stringify({ kind: 'ios', os: 'iOS 18', version: '3060' }),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
      })
      return svc.handle(req, url)
    }

    try {
      // 1. Sign in via OTP to bootstrap a real account
      const otpReq = await call('/account/auth/email-otp/send-verification-otp', 'POST', { email: 'alice@rooftop.gg' })
      expect(otpReq.status).toBe(200)
      expect(lastOtp).toMatch(/^\d{6}$/)

      const verifyRes = await call('/account/auth/sign-in/email-otp', 'POST', { email: 'alice@rooftop.gg', otp: lastOtp })
      expect(verifyRes.status).toBe(200)
      const sessionCookie = verifyRes.headers.get('set-cookie')!.split(';')[0]!

      // 2. Request Passkey registration options
      const regOptRes = await call('/account/passkeys/register/options', 'POST', {}, { cookie: sessionCookie })
      expect(regOptRes.status).toBe(200)
      const regOpts = await regOptRes.json() as { challenge: string; rpId: string; userId: string; userName: string }
      expect(regOpts.rpId).toBe('rooftop.gg')
      expect(regOpts.userName).toBe('alice@rooftop.gg')

      // 3. Enroll an iOS P-256 passkey using real CBOR attestationObject
      const kp = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      const pubJwk = kp.publicKey.export({ format: 'jwk' }) as { x: string; y: string }
      const credId = Buffer.from('ios-cred-id-0123456789abcdef', 'utf8')
      const attestation = buildIosAttestation(regOpts.rpId, credId, pubJwk, 1)
      const regClient = Buffer.from(JSON.stringify({
        type: 'webauthn.create',
        challenge: regOpts.challenge,
        origin: 'https://rooftop.gg',
      }), 'utf8')

      const regVerifyRes = await call('/account/passkeys/register/verify', 'POST', {
        id: b64u(credId),
        attestationObject: b64u(attestation),
        clientDataJSON: b64u(regClient),
        label: 'iPhone 16 Pro',
      }, { cookie: sessionCookie })
      expect(regVerifyRes.status).toBe(200)
      const regDone = await regVerifyRes.json() as { ok: boolean; passkey: { id: string; label: string } }
      expect(regDone.ok).toBe(true)
      expect(regDone.passkey.label).toBe('iPhone 16 Pro')

      // 4. List passkeys (never exposes public_key)
      const listRes = await call('/account/passkeys', 'GET', undefined, { cookie: sessionCookie })
      expect(listRes.status).toBe(200)
      const listed = await listRes.json() as { passkeys: Record<string, unknown>[] }
      expect(listed.passkeys.length).toBe(1)
      expect(listed.passkeys[0]!['public_key']).toBeUndefined()

      // 5. Unauthenticated Passkey sign-in
      const loginOptRes = await call('/account/auth/passkey/options', 'POST', {})
      expect(loginOptRes.status).toBe(200)
      const loginOpts = await loginOptRes.json() as { challenge: string; rpId: string }

      const assertion = buildAssertion(loginOpts.rpId, loginOpts.challenge, 'https://rooftop.gg', kp.privateKey, 2)
      const loginRes = await call('/account/auth/passkey/verify', 'POST', {
        id: b64u(credId),
        ...assertion,
      })
      expect(loginRes.status).toBe(200)
      const pkCookie = loginRes.headers.get('set-cookie')!.split(';')[0]!
      expect(pkCookie).toContain('rooftop.session_token=')

      // Verify the new Passkey session resolves GET /account as signed in
      const acctRes = await call('/account', 'GET', undefined, { cookie: pkCookie })
      const acct = await acctRes.json() as { signedIn: boolean; email: string }
      expect(acct.signedIn).toBe(true)
      expect(acct.email).toBe('alice@rooftop.gg')

      // 6. Replay of consumed challenge MUST fail (401)
      const replayRes = await call('/account/auth/passkey/verify', 'POST', {
        id: b64u(credId),
        ...assertion,
      })
      expect(replayRes.status).toBe(401)

      // 7. Counter rollback (counter=2 <= stored 2) MUST fail (401)
      const opt2 = await (await call('/account/auth/passkey/options', 'POST', {})).json() as { challenge: string; rpId: string }
      const rollbackAssertion = buildAssertion(opt2.rpId, opt2.challenge, 'https://rooftop.gg', kp.privateKey, 2)
      expect((await call('/account/auth/passkey/verify', 'POST', { id: b64u(credId), ...rollbackAssertion })).status).toBe(401)

      // 8. Wrong origin MUST fail (401)
      const opt3 = await (await call('/account/auth/passkey/options', 'POST', {})).json() as { challenge: string; rpId: string }
      const phished = buildAssertion(opt3.rpId, opt3.challenge, 'https://evil-rooftop.com', kp.privateKey, 3)
      expect((await call('/account/auth/passkey/verify', 'POST', { id: b64u(credId), ...phished })).status).toBe(401)

      // 9. Tampered signature MUST fail (401)
      const opt4 = await (await call('/account/auth/passkey/options', 'POST', {})).json() as { challenge: string; rpId: string }
      const badSig = buildAssertion(opt4.rpId, opt4.challenge, 'https://rooftop.gg', kp.privateKey, 4)
      const flipped = Buffer.from(badSig.signature, 'base64url')
      flipped[0] = flipped[0]! ^ 0xff
      expect((await call('/account/auth/passkey/verify', 'POST', { id: b64u(credId), ...badSig, signature: b64u(flipped) })).status).toBe(401)

      // 10. Delete passkey & verify deleted passkey can no longer sign in
      const delRes = await call('/account/passkeys/delete', 'POST', { id: b64u(credId) }, { cookie: pkCookie })
      expect(delRes.status).toBe(200)
      const opt5 = await (await call('/account/auth/passkey/options', 'POST', {})).json() as { challenge: string; rpId: string }
      const afterDel = buildAssertion(opt5.rpId, opt5.challenge, 'https://rooftop.gg', kp.privateKey, 5)
      expect((await call('/account/auth/passkey/verify', 'POST', { id: b64u(credId), ...afterDel })).status).toBe(401)

      // 11. Passkey registered on session A is wiped when session B calls /account/devices/revoke-others
      const regOptA = await (await call('/account/passkeys/register/options', 'POST', {}, { cookie: sessionCookie })).json() as { challenge: string; rpId: string }
      const kpA = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      const pubJwkA = kpA.publicKey.export({ format: 'jwk' }) as { x: string; y: string }
      const credIdA = Buffer.from('ios-cred-id-session-a-0123456789', 'utf8')
      const attA = buildIosAttestation(regOptA.rpId, credIdA, pubJwkA, 1)
      const clientA = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: regOptA.challenge, origin: 'https://rooftop.gg' }), 'utf8')
      expect((await call('/account/passkeys/register/verify', 'POST', {
        id: b64u(credIdA),
        attestationObject: b64u(attA),
        clientDataJSON: b64u(clientA),
        label: 'Session A Key',
      }, { cookie: sessionCookie })).status).toBe(200)
      // Open a second session B via OTP and revoke-others (reset OTP cooldown so test runs immediately)
      const { Database } = await import('bun:sqlite')
      const db = new Database(join(dir, 'accounts.db'))
      db.run('UPDATE account_otps SET sent_at = 0')
      db.close()
      expect((await call('/account/auth/email-otp/send-verification-otp', 'POST', { email: 'alice@rooftop.gg' })).status).toBe(200)
      const sessionBRes = await call('/account/auth/sign-in/email-otp', 'POST', { email: 'alice@rooftop.gg', otp: lastOtp })
      expect(sessionBRes.status).toBe(200)
      const cookieB = sessionBRes.headers.get('set-cookie')!.split(';')[0]!
      expect((await call('/account/devices/revoke-others', 'POST', {}, { cookie: cookieB })).status).toBe(200)
      const opt6 = await (await call('/account/auth/passkey/options', 'POST', {})).json() as { challenge: string; rpId: string }
      const afterRevoke = buildAssertion(opt6.rpId, opt6.challenge, 'https://rooftop.gg', kpA.privateKey, 2)
      expect((await call('/account/auth/passkey/verify', 'POST', { id: b64u(credIdA), ...afterRevoke })).status).toBe(401)
    } finally {
      svc.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
