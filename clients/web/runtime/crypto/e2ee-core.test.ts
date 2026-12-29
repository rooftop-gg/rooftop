import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import initCrypto, {
  decryptAttachment,
  encryptAttachment,
  generateAmkB64,
  generateRecoveryKey,
  openVaultBlobBytes,
  parseRecoveryKeyB64,
  prfEvalSaltBytes,
  sealVaultBlobJson,
  unwrapAmkB64,
  WasmMessagingMlsClient,
  wrapAmkJson,
} from './wasm/rooftop_crypto'

const wasmPath = join(import.meta.dir, 'wasm', 'rooftop_crypto_bg.wasm')
await initCrypto({ module_or_path: readFileSync(wasmPath) })

describe('WASM rooftop-crypto Step 4 primitives (Vault, Attachments, Persistent X-Wing Messaging)', () => {
  test('AMK, Recovery Key checksum, WebAuthn PRF salt, and origin-isolated vault wrapping roundtrip', () => {
    const origin = 'https://rooftop.gg'
    const amk = generateAmkB64()
    const recovery = generateRecoveryKey()
    expect(recovery.split('-').length).toBe(11)
    const recB64 = parseRecoveryKeyB64(recovery.toLowerCase().replaceAll('-', ' '))

    const salt1 = prfEvalSaltBytes('https://h:8080', 'r')
    const salt2 = prfEvalSaltBytes('https://h', '8080:r')
    expect(salt1.length).toBe(32)
    expect(Buffer.from(salt1).equals(Buffer.from(salt2))).toBe(false)

    const wrappedRec = wrapAmkJson(origin, 'a-1', 'recovery', recB64, amk)
    expect(unwrapAmkB64(origin, 'a-1', 'recovery', recB64, wrappedRec)).toBe(amk)
    expect(() => unwrapAmkB64('https://other.selfhost.tld', 'a-1', 'recovery', recB64, wrappedRec)).toThrow()

    const prfFake = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64')
    const wrappedPrf = wrapAmkJson(origin, 'a-1', 'prf', prfFake, amk)
    expect(unwrapAmkB64(origin, 'a-1', 'prf', prfFake, wrappedPrf)).toBe(amk)

    const secret = new TextEncoder().encode('{"history":true}')
    const sealed = sealVaultBlobJson(origin, 'a-1', 'keyring-v1', amk, secret)
    const opened = openVaultBlobBytes(origin, 'a-1', 'keyring-v1', amk, sealed)
    expect(new TextDecoder().decode(opened)).toBe('{"history":true}')
    expect(() => openVaultBlobBytes(origin, 'a-1', 'wrong-purpose', amk, sealed)).toThrow()
  })

  test('client-side AES-256-GCM attachment encryption verifies SHA-256 and rejects tampering', () => {
    const raw = new TextEncoder().encode('hello secret screenshot bytes 0123456789')
    const enc = encryptAttachment(raw)
    const meta = JSON.parse(enc.metaJson) as { key_b64: string; iv_b64: string; sha256_hex: string; plaintext_size: number }
    expect(meta.plaintext_size).toBe(raw.length)
    expect(meta.sha256_hex.length).toBe(64)

    const ct = enc.ciphertext
    const dec = decryptAttachment(ct, meta.key_b64, meta.iv_b64, meta.sha256_hex)
    expect(Buffer.from(dec).equals(Buffer.from(raw))).toBe(true)

    const tampered = new Uint8Array(ct)
    tampered[0] ^= 0xff
    expect(() => decryptAttachment(tampered, meta.key_b64, meta.iv_b64, meta.sha256_hex)).toThrow()
    enc.free()
  })

  test('multi-device persistent OpenMLS X-Wing DM encrypts, survives encrypted reload, and recovers history via AMK keyring', () => {
    const scope = 'rooftop-dm-v1:18:https://rooftop.gg:a-1:a-2'
    const alice = new WasmMessagingMlsClient('a-1', 'dev-web')
    const bobPhone = new WasmMessagingMlsClient('a-2', 'dev-phone')
    const bobKps = JSON.parse(bobPhone.generateKeyPackagesJson(3)) as string[]
    expect(bobKps.length).toBe(3)

    alice.createGroupJson(scope)
    // Non-optional KT binding: omitting expected_identity_pub fails closed.
    const unverifiedRes = JSON.parse(
      alice.stageSyncDevicesJson(
        scope,
        JSON.stringify([{ account_id: 'a-2', device_id: 'dev-phone', key_package: bobKps[0] }]),
        '[]',
      ),
    ) as { commit: unknown; rejected_credentials: string[] }
    expect(unverifiedRes.commit).toBeNull()
    expect(unverifiedRes.rejected_credentials.length).toBe(1)

    const syncRes = JSON.parse(
      alice.stageSyncDevicesJson(
        scope,
        JSON.stringify([{ account_id: 'a-2', device_id: 'dev-phone', key_package: bobKps[0], expected_identity_pub: bobPhone.identityPubB64 }]),
        '[]',
      ),
    ) as { commit: { welcome_b64: string } }
    const a1 = JSON.parse(alice.commitConfirmedJson(scope)) as { epoch: number; safety_code: string }
    // C1: Empty KT map MUST fail with KtVerificationRequired AND preserve Bob's KeyPackage!
    expect(() => bobPhone.joinFromWelcomeVerifiedJson(scope, syncRes.commit.welcome_b64, '{}')).toThrow(
      'kt_verification_required:a-1',
    )
    const b1 = JSON.parse(
      bobPhone.joinFromWelcomeVerifiedJson(
        scope,
        syncRes.commit.welcome_b64,
        JSON.stringify({ [alice.ownCredential]: alice.identityPubB64 }),
      ),
    ) as { epoch: number; safety_code: string }
    expect(a1.epoch).toBe(1)
    expect(a1.safety_code).toBe(b1.safety_code)

    const envJson = alice.encryptMessageJson(scope, JSON.stringify({ text: 'secret dm' }))
    expect(bobPhone.decryptMessage(scope, 'a-1', envJson)).toBe(JSON.stringify({ text: 'secret dm' }))
    expect(() => bobPhone.decryptMessage(scope, 'a-forged', envJson)).toThrow()

    // Encrypt Bob's full OpenMLS state under AMK, restore into a fresh WASM instance
    const bobAmk = generateAmkB64()
    const sealedState = bobPhone.exportEncryptedStateJson('https://rooftop.gg', bobAmk)
    expect(() =>
      WasmMessagingMlsClient.importEncryptedState('https://rooftop.gg', 'a-2', 'wrong-dev', bobAmk, sealedState),
    ).toThrow()
    const bobRestored = WasmMessagingMlsClient.importEncryptedState('https://rooftop.gg', 'a-2', 'dev-phone', bobAmk, sealedState)
    expect(bobRestored.decryptMessage(scope, 'a-1', envJson)).toBe(JSON.stringify({ text: 'secret dm' }))

    // New device recovers epoch 1 history purely from AMK-backed keyring
    const bobLaptop = new WasmMessagingMlsClient('a-2', 'dev-laptop')
    expect(bobLaptop.mergeKeyringJson(bobRestored.exportKeyringJson())).toBe(1)
    expect(bobLaptop.decryptMessage(scope, 'a-1', envJson)).toBe(JSON.stringify({ text: 'secret dm' }))

    alice.free()
    bobPhone.free()
    bobRestored.free()
    bobLaptop.free()
  })
})
