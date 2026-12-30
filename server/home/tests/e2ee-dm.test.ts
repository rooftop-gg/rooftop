// End-to-end encrypted 1:1 DMs, Group DMs, encrypted attachments, and zero-knowledge AMK vault on Home.
import { Database } from 'bun:sqlite'
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalDmConvKey, dmMlsScope, encodeDeviceCredential, type EncryptedMessageEnvelope } from '../../../shared/e2ee'
import { SUPPORT_BOT_ID } from '../../../shared/home'
import initCrypto, {
  decryptAttachment,
  encryptAttachment,
  generateAmkB64,
  generateRecoveryKey,
  openVaultBlobBytes,
  parseRecoveryKeyB64,
  sealVaultBlobJson,
  unwrapAmkB64,
  WasmMessagingMlsClient,
  wrapAmkJson,
} from '../../../clients/web/runtime/crypto/wasm/rooftop_crypto'
import { b64, device, folder, folders, friends, FRONT, hosting, keys, three } from './kit'

setDefaultTimeout(60_000)
const wasmPath = join(import.meta.dir, '..', '..', '..', 'clients', 'web', 'runtime', 'crypto', 'wasm', 'rooftop_crypto_bg.wasm')
await initCrypto({ module_or_path: readFileSync(wasmPath) })

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('1:1 DM E2EE over real WebSocket: X-Wing MLS, encrypted attachments, edit anti-downgrade, vault CAS, and zero DB plaintext', async () => {
  const dir = folder()
  const server = hosting(dir)
  const [ada, mat] = await friends(server.port)
  const origin = `http://127.0.0.1:${server.port}`
  const scopeOrigin = `http://${FRONT}`
  const scope = dmMlsScope(scopeOrigin, canonicalDmConvKey('ada-id', 'mat-id'))

  // 1. Both devices generate real OpenMLS X-Wing identities + KeyPackage pools and publish to Home
  const adaMls = new WasmMessagingMlsClient('ada-id', 'dev-ada-1')
  const matMls = new WasmMessagingMlsClient('mat-id', 'dev-mat-1')
  const adaKps = JSON.parse(adaMls.generateKeyPackagesJson(4)) as string[]
  const matKps = JSON.parse(matMls.generateKeyPackagesJson(4)) as string[]

  ada.send({ t: 'e2ee', op: 'publish_device', deviceId: 'dev-ada-1', identityPub: adaMls.identityPubB64, keyPackages: adaKps })
  expect(await ada.next('e2ee')).toMatchObject({ op: 'device_published', deviceId: 'dev-ada-1', remainingKps: 4 })

  mat.send({ t: 'e2ee', op: 'publish_device', deviceId: 'dev-mat-1', identityPub: matMls.identityPubB64, keyPackages: matKps })
  expect(await mat.next('e2ee')).toMatchObject({ op: 'device_published', deviceId: 'dev-mat-1', remainingKps: 4 })

  // Unauthorized outsider Eve cannot fetch Ada & Mat's devices or inject commits into their scope
  const eve = await device(server.port, 'eve-id', 'Eve')
  await eve.next('welcome')
  eve.send({ t: 'e2ee', op: 'fetch_devices', scope, target: 'ada-id' })
  expect(await eve.next('e2ee')).toMatchObject({ op: 'e2ee_error', code: 'unauthorized', scope, opName: 'fetch_devices' })
  eve.close()

  // Origin-spoofed scope is strictly rejected even by an authorized participant
  const spoofedScope = dmMlsScope('https://evil.example', canonicalDmConvKey('ada-id', 'mat-id'))
  ada.send({ t: 'e2ee', op: 'fetch_devices', scope: spoofedScope, target: 'mat-id' })
  expect(await ada.next('e2ee')).toMatchObject({ op: 'e2ee_error', code: 'unauthorized', scope: spoofedScope, opName: 'fetch_devices' })

  // 2. Ada fetches Mat's device bundle (pops 1 one-time KP while leaving 3 remaining)
  ada.send({ t: 'e2ee', op: 'fetch_devices', scope, target: 'mat-id' })
  const devMsg = await ada.next('e2ee', (m) => m.op === 'devices')
  if (devMsg.op !== 'devices') throw new Error('expected devices')
  expect(devMsg.groupEpoch).toBeNull()
  const matBundle = devMsg.devices.find((d) => d.ownerId === 'mat-id')!
  expect(matBundle.keyPackage).toBeTruthy()
  expect(matBundle.remainingKps).toBe(3)

  // 3. Ada creates epoch-0 group, stages adding Mat, sends bootstrap CAS commit -> Mat receives Welcome
  adaMls.createGroupJson(scope)
  const syncRes = JSON.parse(
    adaMls.stageSyncDevicesJson(
      scope,
      JSON.stringify([{ account_id: 'mat-id', device_id: matBundle.deviceId, key_package: matBundle.keyPackage, expected_identity_pub: matBundle.identityPub }]),
      '[]',
    ),
  ) as { commit: { expected_epoch: number; commit_b64: string; welcome_b64: string; added_credentials: string[] } }

  ada.send({
    t: 'e2ee',
    op: 'commit',
    scope,
    target: 'mat-id',
    expectedEpoch: syncRes.commit.expected_epoch,
    commit: syncRes.commit.commit_b64,
    welcome: syncRes.commit.welcome_b64,
    addedCredentials: syncRes.commit.added_credentials,
    isBootstrap: true,
  })
  const ack = await ada.next('e2ee', (m) => m.op === 'commit_ack')
  expect(ack).toMatchObject({ op: 'commit_ack', scope, epoch: 1 })
  const adaSnap = JSON.parse(adaMls.commitConfirmedJson(scope)) as { epoch: number; safety_code: string }

  const matWelcome = await mat.next('e2ee', (m) => m.op === 'welcome')
  if (matWelcome.op !== 'welcome') throw new Error('expected welcome')
  expect(matWelcome.target).toBe('ada-id')
  const matSnap = JSON.parse(
    matMls.joinFromWelcomeVerifiedJson(
      scope,
      matWelcome.welcome,
      JSON.stringify({ [adaMls.ownCredential]: adaMls.identityPubB64 }),
    ),
  ) as { epoch: number; safety_code: string }
  expect(matSnap.epoch).toBe(1)
  expect(matSnap.safety_code).toBe(adaSnap.safety_code)

  // Competing bootstrap at epoch 0 triggers strict CAS conflict with missing events
  mat.send({
    t: 'e2ee',
    op: 'commit',
    scope,
    target: 'ada-id',
    expectedEpoch: 0,
    commit: syncRes.commit.commit_b64,
    isBootstrap: true,
  })
  expect(await mat.next('e2ee', (m) => m.op === 'cas_conflict')).toMatchObject({ op: 'cas_conflict', currentEpoch: 1 })

  // 4. Ada encrypts a secret image attachment client-side, uploads opaque blob (?encrypted=1), and sends E2EE DM
  const secretBytes = new TextEncoder().encode('TOP_SECRET_ATTACHMENT_BYTES_99887766')
  const encAtt = encryptAttachment(secretBytes)
  const attMeta = JSON.parse(encAtt.metaJson) as { key_b64: string; iv_b64: string; sha256_hex: string; plaintext_size: number }
  const adaUp = await device(server.port, 'ada-id', 'Ada')
  const uploadToken = (await adaUp.next('welcome')).upload
  const upRes = await fetch(`${origin}/api/home/files?encrypted=1`, {
    method: 'POST',
    headers: { host: FRONT, authorization: `Bearer ${uploadToken}`, 'content-type': 'application/octet-stream' },
    body: new Uint8Array(encAtt.ciphertext),
  })
  adaUp.close()
  expect(upRes.status).toBe(200)
  const uploadedRef = (await upRes.json()) as { id: string; type: string; encrypted?: true; size: number }
  expect(uploadedRef.encrypted).toBe(true)
  expect(uploadedRef.type).toBe('application/octet-stream')
  encAtt.free()

  const secretText = 'SECRET_DM_BODY_ALPHA_4242'
  const payload = JSON.stringify({
    v: 1,
    text: secretText,
    attachments: [{ id: uploadedRef.id, ...attMeta, name: 'secret.png', mime: 'image/png', size: attMeta.plaintext_size }],
  })
  const env = JSON.parse(adaMls.encryptMessageJson(scope, payload)) as EncryptedMessageEnvelope
  // Intentionally send a malformed client frame carrying plaintext alongside `e2ee` to verify server-side stripping.
  ada.send({ t: 'say', to: 'mat-id', text: 'SHOULD_NEVER_BE_STORED', files: [uploadedRef.id], e2ee: env, nonce: 'n-e2ee-1' } as unknown as Parameters<typeof ada.send>[0])

  const matNote = await mat.next('note')
  expect(matNote.note.text).toBe('')
  expect(matNote.note.e2ee).toEqual(env)
  expect(matNote.note.files?.[0]?.encrypted).toBe(true)

  // Mat decrypts both the message body AND the downloaded encrypted attachment blob
  const decPayload = JSON.parse(matMls.decryptMessage(scope, 'ada-id', JSON.stringify(matNote.note.e2ee))) as {
    text: string
    attachments: Array<{ id: string; key_b64: string; iv_b64: string; sha256_hex: string; name: string }>
  }
  expect(decPayload.text).toBe(secretText)
  expect(decPayload.attachments[0]!.name).toBe('secret.png')

  const dlRes = await fetch(`${origin}/home/files/${decPayload.attachments[0]!.id}`, { headers: { host: FRONT } })
  expect(dlRes.status).toBe(200)
  const dlBytes = new Uint8Array(await dlRes.arrayBuffer())
  const decAttBytes = decryptAttachment(
    dlBytes,
    decPayload.attachments[0]!.key_b64,
    decPayload.attachments[0]!.iv_b64,
    decPayload.attachments[0]!.sha256_hex,
  )
  expect(new TextDecoder().decode(decAttBytes)).toBe('TOP_SECRET_ATTACHMENT_BYTES_99887766')

  // 5. E2EE edit rejects plaintext downgrade and succeeds with a fresh E2EE envelope
  ada.send({ t: 'edit', with: 'mat-id', note: matNote.note.id, text: 'plaintext downgrade attempt' })
  expect(await ada.next('error')).toMatchObject({ code: 'bad' })

  const editedSecret = 'EDITED_SECRET_DM_9999'
  const envEdit = JSON.parse(adaMls.encryptMessageJson(scope, JSON.stringify({ v: 1, text: editedSecret }))) as EncryptedMessageEnvelope
  ada.send({ t: 'edit', with: 'mat-id', note: matNote.note.id, text: '', e2ee: envEdit })
  const matEdited = await mat.next('edited')
  expect(matEdited.note.text).toBe('')
  expect(JSON.parse(matMls.decryptMessage(scope, 'ada-id', JSON.stringify(matEdited.note.e2ee)))).toEqual({ v: 1, text: editedSecret })

  // Server full-text search skips E2EE rows (zero plaintext indexed on server)
  mat.send({ t: 'search_dm', with: 'ada-id', q: 'EDITED_SECRET_DM_9999' })
  expect((await mat.next('dm_search_results')).results).toEqual([])

  // 6. Zero-knowledge Account Key Vault CAS (WebAuthn PRF + Recovery Key + Encrypted Epoch Keyring)
  const matAmk = generateAmkB64()
  const recKey = generateRecoveryKey()
  const recBytesB64 = parseRecoveryKeyB64(recKey)
  const wrappedRec = JSON.parse(wrapAmkJson(origin, 'mat-id', 'recovery', recBytesB64, matAmk))
  const sealedKeyring = JSON.parse(
    sealVaultBlobJson(origin, 'mat-id', 'keyring-v1', matAmk, new TextEncoder().encode(matMls.exportKeyringJson())),
  )

  mat.send({ t: 'e2ee', op: 'vault_put', expectedVersion: 0, wrappedByRecovery: wrappedRec, keyring: sealedKeyring })
  const v1 = await mat.next('e2ee', (m) => m.op === 'vault')
  expect(v1).toMatchObject({ op: 'vault', vault: { version: 1 } })

  // Stale expectedVersion: 0 triggers optimistic CAS conflict without overwriting
  mat.send({ t: 'e2ee', op: 'vault_put', expectedVersion: 0, keyring: sealedKeyring })
  expect(await mat.next('e2ee', (m) => m.op === 'vault_conflict')).toMatchObject({ op: 'vault_conflict', vault: { version: 1 } })

  // Brand-new Mat device fetches vault, unwraps AMK via Recovery Key, and decrypts epoch 1 history immediately!
  const matNewDev = await device(server.port, 'mat-id', 'Mat')
  await matNewDev.next('welcome')
  matNewDev.send({ t: 'e2ee', op: 'vault_get' })
  const fetchedVault = await matNewDev.next('e2ee', (m) => m.op === 'vault')
  if (fetchedVault.op !== 'vault' || !fetchedVault.vault) throw new Error('expected vault')
  const recoveredAmk = unwrapAmkB64(origin, 'mat-id', 'recovery', recBytesB64, JSON.stringify(fetchedVault.vault.wrappedByRecovery))
  expect(recoveredAmk).toBe(matAmk)
  const recoveredKeyring = new TextDecoder().decode(
    openVaultBlobBytes(origin, 'mat-id', 'keyring-v1', recoveredAmk, JSON.stringify(fetchedVault.vault.keyring)),
  )
  const matLaptopMls = new WasmMessagingMlsClient('mat-id', 'dev-mat-laptop')
  expect(matLaptopMls.mergeKeyringJson(recoveredKeyring)).toBe(1)
  expect(JSON.parse(matLaptopMls.decryptMessage(scope, 'ada-id', JSON.stringify(matEdited.note.e2ee)))).toEqual({
    v: 1,
    text: editedSecret,
  })
  matNewDev.close()

  // 7. Forensic SQLite DB proof: ZERO plaintext messages, ZERO original filenames, ZERO raw keys on disk!
  const inspectDb = new Database(join(dir, 'home', 'home.db'), { readonly: true })
  const allNoteText = (inspectDb.query('SELECT text, e2ee FROM notes').all() as { text: string; e2ee: string | null }[])
    .map((r) => `${r.text}|${r.e2ee ?? ''}`)
    .join('\n')
  expect(allNoteText).not.toContain(secretText)
  expect(allNoteText).not.toContain(editedSecret)
  expect(allNoteText).not.toContain('SHOULD_NEVER_BE_STORED')
  expect(allNoteText).not.toContain('secret.png')
  const fileRow = inspectDb.query('SELECT name, type, encrypted FROM files WHERE id = ?').get(uploadedRef.id) as {
    name: string | null
    type: string
    encrypted: number
  }
  expect(fileRow).toEqual({ name: null, type: 'application/octet-stream', encrypted: 1 })
  inspectDb.close()

  adaMls.free()
  matMls.free()
  matLaptopMls.free()
  ada.close()
  mat.close()
  await server.stop()
})

test('3-member Group DM E2EE converges with matching Safety Code and decrypts across all members', async () => {
  const server = hosting()
  const { ada, mat, zoe } = await three(server.port)

  ada.send({ t: 'group', with: 'mat-id', add: ['zoe-id'], name: 'Secret Squad' })
  const grpMsg = await ada.next('group')
  const groupId = grpMsg.group.id
  await mat.next('group')
  await zoe.next('group')

  const scope = dmMlsScope(`http://${FRONT}`, canonicalDmConvKey('ada-id', groupId))
  const adaMls = new WasmMessagingMlsClient('ada-id', 'dev-ada')
  const matMls = new WasmMessagingMlsClient('mat-id', 'dev-mat')
  const zoeMls = new WasmMessagingMlsClient('zoe-id', 'dev-zoe')

  for (const [sock, mls, dev] of [
    [ada, adaMls, 'dev-ada'],
    [mat, matMls, 'dev-mat'],
    [zoe, zoeMls, 'dev-zoe'],
  ] as const) {
    sock.send({
      t: 'e2ee',
      op: 'publish_device',
      deviceId: dev,
      identityPub: mls.identityPubB64,
      keyPackages: JSON.parse(mls.generateKeyPackagesJson(2)) as string[],
    })
    await sock.next('e2ee', (m) => m.op === 'device_published')
  }

  ada.send({ t: 'e2ee', op: 'fetch_devices', scope, target: groupId })
  const bundles = await ada.next('e2ee', (m) => m.op === 'devices')
  if (bundles.op !== 'devices') throw new Error('expected devices')
  const remoteAdds = bundles.devices
    .filter((d) => d.ownerId !== 'ada-id' && d.keyPackage)
    .map((d) => ({ account_id: d.ownerId, device_id: d.deviceId, key_package: d.keyPackage!, expected_identity_pub: d.identityPub }))
  expect(remoteAdds.length).toBe(2)

  adaMls.createGroupJson(scope)
  const staged = JSON.parse(adaMls.stageSyncDevicesJson(scope, JSON.stringify(remoteAdds), '[]')) as {
    commit: { commit_b64: string; welcome_b64: string; added_credentials: string[] }
  }
  ada.send({
    t: 'e2ee',
    op: 'commit',
    scope,
    target: groupId,
    expectedEpoch: 0,
    commit: staged.commit.commit_b64,
    welcome: staged.commit.welcome_b64,
    addedCredentials: [
      encodeDeviceCredential('mat-id', 'dev-mat'),
      encodeDeviceCredential('zoe-id', 'dev-zoe'),
    ],
    isBootstrap: true,
  })
  await ada.next('e2ee', (m) => m.op === 'commit_ack')
  const a1 = JSON.parse(adaMls.commitConfirmedJson(scope)) as { safety_code: string }
  const matW = await mat.next('e2ee', (m) => m.op === 'welcome')
  const zoeW = await zoe.next('e2ee', (m) => m.op === 'welcome')
  if (matW.op !== 'welcome' || zoeW.op !== 'welcome') throw new Error('expected welcomes')
  const grpKtKeys = JSON.stringify({
    [adaMls.ownCredential]: adaMls.identityPubB64,
    [matMls.ownCredential]: matMls.identityPubB64,
    [zoeMls.ownCredential]: zoeMls.identityPubB64,
  })
  const m1 = JSON.parse(matMls.joinFromWelcomeVerifiedJson(scope, matW.welcome, grpKtKeys)) as { safety_code: string }
  const z1 = JSON.parse(zoeMls.joinFromWelcomeVerifiedJson(scope, zoeW.welcome, grpKtKeys)) as { safety_code: string }
  expect(a1.safety_code).toBe(m1.safety_code)
  expect(m1.safety_code).toBe(z1.safety_code)

  const env = JSON.parse(zoeMls.encryptMessageJson(scope, JSON.stringify({ v: 1, text: 'hello encrypted squad' }))) as EncryptedMessageEnvelope
  zoe.send({ t: 'say', to: groupId, text: '', e2ee: env })
  const adaGot = await ada.next('note')
  const matGot = await mat.next('note')
  expect(JSON.parse(adaMls.decryptMessage(scope, 'zoe-id', JSON.stringify(adaGot.note.e2ee)))).toEqual({
    v: 1,
    text: 'hello encrypted squad',
  })
  expect(JSON.parse(matMls.decryptMessage(scope, 'zoe-id', JSON.stringify(matGot.note.e2ee)))).toEqual({
    v: 1,
    text: 'hello encrypted squad',
  })
  // Even after Zoe deletes her account (rewriting `author = 'deleted'` in SQLite), remaining members still decrypt via local epoch_sender_keys!
  expect(JSON.parse(matMls.decryptMessage(scope, 'deleted', JSON.stringify(matGot.note.e2ee)))).toEqual({
    v: 1,
    text: 'hello encrypted squad',
  })

  // Reject garbage / non-MLS commit frames before advancing epoch (anti-wedge DS framing check).
  ada.send({
    t: 'e2ee',
    op: 'commit',
    scope,
    target: groupId,
    expectedEpoch: 1,
    commit: 'AAAA',
    addedCredentials: [],
  })
  const badFrameErr = await ada.next('e2ee', (m) => m.op === 'e2ee_error')
  if (badFrameErr.op !== 'e2ee_error') throw new Error('expected e2ee_error')
  expect(badFrameErr.code).toBe('bad_request')
  // Confirm epoch did NOT advance after rejected garbage frame.
  ada.send({ t: 'e2ee', op: 'fetch_devices', scope, target: groupId })
  const afterBad = await ada.next('e2ee', (m) => m.op === 'devices')
  if (afterBad.op !== 'devices') throw new Error('expected devices')
  expect(afterBad.groupEpoch).toBe(1)

  // Reject over-cap addedCredentials / removedCredentials strictly with bad_request (never silently truncate).
  const overCapCreds = Array.from({ length: 65 }, (_, i) => encodeDeviceCredential('ada-id', `dev-${i}`))
  ada.send({
    t: 'e2ee',
    op: 'commit',
    scope,
    target: groupId,
    expectedEpoch: 1,
    commit: 'AAAA',
    welcome: 'BBBB',
    addedCredentials: overCapCreds,
  })
  const capErr = await ada.next('e2ee', (m) => m.op === 'e2ee_error')
  if (capErr.op !== 'e2ee_error') throw new Error('expected e2ee_error')
  expect(capErr.code).toBe('bad_request')

  // Reinstall reusing the same deviceId with a rotated identityPub triggers rejoin_requested for peers.
  const zoeReinstall = new WasmMessagingMlsClient('zoe-id', 'dev-zoe')
  zoe.send({
    t: 'e2ee',
    op: 'publish_device',
    deviceId: 'dev-zoe',
    identityPub: zoeReinstall.identityPubB64,
    keyPackages: JSON.parse(zoeReinstall.generateKeyPackagesJson(4)),
  })
  const rejoinNotice = await ada.next('e2ee', (m) => m.op === 'rejoin_requested' && m.ownerId === 'zoe-id')
  if (rejoinNotice.op !== 'rejoin_requested') throw new Error('expected rejoin_requested')
  expect(rejoinNotice.deviceId).toBe('dev-zoe')
  zoeReinstall.free()

  adaMls.free()
  matMls.free()
  zoeMls.free()
  ada.close()
  mat.close()
  zoe.close()
  await server.stop()
})

test('new second device publishing triggers immediate rejoin_requested for online peers and on offline peer reconnect', async () => {
  const dir = folder()
  const server = hosting(dir)
  const [ada, matWeb] = await friends(server.port)
  const scope = dmMlsScope(`http://${FRONT}`, canonicalDmConvKey('ada-id', 'mat-id'))
  const adaMls = new WasmMessagingMlsClient('ada-id', 'ada-desktop')
  const matWebMls = new WasmMessagingMlsClient('mat-id', 'mat-web')
  const matDeskMls = new WasmMessagingMlsClient('mat-id', 'mat-desktop')
  const matPhoneMls = new WasmMessagingMlsClient('mat-id', 'mat-phone')

  try {
    ada.send({
      t: 'e2ee',
      op: 'publish_device',
      deviceId: 'ada-desktop',
      identityPub: adaMls.identityPubB64,
      keyPackages: JSON.parse(adaMls.generateKeyPackagesJson(4)) as string[],
    })
    await ada.next('e2ee', (m) => m.op === 'device_published')

    matWeb.send({
      t: 'e2ee',
      op: 'publish_device',
      deviceId: 'mat-web',
      identityPub: matWebMls.identityPubB64,
      keyPackages: JSON.parse(matWebMls.generateKeyPackagesJson(4)) as string[],
    })
    await matWeb.next('e2ee', (m) => m.op === 'device_published')

    // Ada bootstraps epoch 1 when only Mat's Web browser is registered.
    ada.send({ t: 'e2ee', op: 'fetch_devices', scope, target: 'mat-id' })
    const devs1 = await ada.next('e2ee', (m) => m.op === 'devices')
    if (devs1.op !== 'devices') throw new Error('expected devices')
    const webBundle = devs1.devices.find((d) => d.ownerId === 'mat-id' && d.deviceId === 'mat-web')
    expect(webBundle?.keyPackage).toBeTruthy()
    adaMls.createGroupJson(scope)
    const boot = JSON.parse(
      adaMls.stageSyncDevicesJson(
        scope,
        JSON.stringify([{ account_id: 'mat-id', device_id: 'mat-web', key_package: webBundle!.keyPackage!, expected_identity_pub: webBundle!.identityPub }]),
        '[]',
      ),
    ) as { commit: { commit_b64: string; welcome_b64: string; added_credentials: string[] } }
    ada.send({
      t: 'e2ee',
      op: 'commit',
      scope,
      target: 'mat-id',
      expectedEpoch: 0,
      commit: boot.commit.commit_b64,
      welcome: boot.commit.welcome_b64,
      addedCredentials: boot.commit.added_credentials,
      isBootstrap: true,
    })
    await ada.next('e2ee', (m) => m.op === 'commit_ack')
    adaMls.commitConfirmedJson(scope)
    const matWebW = await matWeb.next('e2ee', (m) => m.op === 'welcome')
    if (matWebW.op !== 'welcome') throw new Error('expected welcome for mat-web')
    matWebMls.joinFromWelcomeVerifiedJson(
      scope,
      matWebW.welcome,
      JSON.stringify({ [adaMls.ownCredential]: adaMls.identityPubB64 }),
    )

    // Mat opens/updates Desktop for the first time and calls publish_device.
    // Server MUST immediately broadcast `rejoin_requested` to Ada (online peer) BEFORE Mat even opens the DM!
    const matDesk = await device(server.port, 'mat-id', 'Mat')
    await matDesk.next('welcome')
    try {
      matDesk.send({
        t: 'e2ee',
        op: 'publish_device',
        deviceId: 'mat-desktop',
        identityPub: matDeskMls.identityPubB64,
        keyPackages: JSON.parse(matDeskMls.generateKeyPackagesJson(4)) as string[],
      })
      await matDesk.next('e2ee', (m) => m.op === 'device_published')

      const adaRejoin = await ada.next(
        'e2ee',
        (m) => m.op === 'rejoin_requested' && m.ownerId === 'mat-id' && m.deviceId === 'mat-desktop',
      )
      if (adaRejoin.op !== 'rejoin_requested') throw new Error('expected rejoin_requested')
      expect(adaRejoin.scope).toBe(scope)
      expect(adaRejoin.target).toBe('mat-id')

      // Ada reacts by adding mat-desktop at epoch 2, and mat-desktop decrypts epoch 2 cleanly!
      ada.send({ t: 'e2ee', op: 'fetch_devices', scope, target: 'mat-id' })
      const devs2 = await ada.next('e2ee', (m) => m.op === 'devices')
      if (devs2.op !== 'devices') throw new Error('expected devices')
      const deskBundle = devs2.devices.find((d) => d.ownerId === 'mat-id' && d.deviceId === 'mat-desktop')
      expect(deskBundle?.keyPackage).toBeTruthy()
      const addDesk = JSON.parse(
        adaMls.stageSyncDevicesJson(
          scope,
          JSON.stringify([{ account_id: 'mat-id', device_id: 'mat-desktop', key_package: deskBundle!.keyPackage!, expected_identity_pub: deskBundle!.identityPub }]),
          '[]',
        ),
      ) as { commit: { expected_epoch: number; commit_b64: string; welcome_b64: string; added_credentials: string[] } }
      ada.send({
        t: 'e2ee',
        op: 'commit',
        scope,
        target: 'mat-id',
        expectedEpoch: addDesk.commit.expected_epoch,
        commit: addDesk.commit.commit_b64,
        welcome: addDesk.commit.welcome_b64,
        addedCredentials: addDesk.commit.added_credentials,
      })
      await ada.next('e2ee', (m) => m.op === 'commit_ack')
      adaMls.commitConfirmedJson(scope)

      const deskW = await matDesk.next('e2ee', (m) => m.op === 'welcome')
      if (deskW.op !== 'welcome') throw new Error('expected welcome for mat-desktop')
      matDeskMls.joinFromWelcomeVerifiedJson(
        scope,
        deskW.welcome,
        JSON.stringify({
          [adaMls.ownCredential]: adaMls.identityPubB64,
          [matWebMls.ownCredential]: matWebMls.identityPubB64,
        }),
      )

      const env2 = JSON.parse(
        adaMls.encryptMessageJson(scope, JSON.stringify({ v: 1, text: 'auto-enrolled desktop ok' })),
      ) as EncryptedMessageEnvelope
      ada.send({ t: 'say', to: 'mat-id', text: '', e2ee: env2 })
      const deskNote = await matDesk.next('note')
      expect(JSON.parse(matDeskMls.decryptMessage(scope, 'ada-id', JSON.stringify(deskNote.note.e2ee)))).toEqual({
        v: 1,
        text: 'auto-enrolled desktop ok',
      })
    } finally {
      matDesk.close()
    }

    // Offline peer durability: Ada disconnects, Mat registers a 3rd device (`mat-phone`), then Ada reconnects.
    ada.close()
    const matPhone = await device(server.port, 'mat-id', 'Mat')
    await matPhone.next('welcome')
    try {
      matPhone.send({
        t: 'e2ee',
        op: 'publish_device',
        deviceId: 'mat-phone',
        identityPub: matPhoneMls.identityPubB64,
        keyPackages: JSON.parse(matPhoneMls.generateKeyPackagesJson(2)) as string[],
      })
      await matPhone.next('e2ee', (m) => m.op === 'device_published')

      const adaBack = await device(server.port, 'ada-id', 'Ada')
      await adaBack.next('welcome')
      try {
        adaBack.send({
          t: 'e2ee',
          op: 'publish_device',
          deviceId: 'ada-desktop',
          identityPub: adaMls.identityPubB64,
          keyPackages: JSON.parse(adaMls.generateKeyPackagesJson(2)) as string[],
        })
        const replayed = await adaBack.next(
          'e2ee',
          (m) => m.op === 'rejoin_requested' && m.ownerId === 'mat-id' && m.deviceId === 'mat-phone',
        )
        expect(replayed.op).toBe('rejoin_requested')
      } finally {
        adaBack.close()
      }
    } finally {
      matPhone.close()
    }
  } finally {
    adaMls.free()
    matWebMls.free()
    matDeskMls.free()
    matPhoneMls.free()
    matWeb.close()
    await server.stop()
  }
})

test('opt-in dm_e2ee toggle persists across reconnect, posts system line, and rejects unauthorized callers', async () => {
  const dir = folder()
  const server = hosting(dir)
  const [ada, mat] = await friends(server.port)
  try {
    // Unauthorized outsider Eve cannot toggle E2EE on Ada's DM.
    const eve = await device(server.port, 'eve-id', 'Eve')
    const eveWelcome = await eve.next('welcome')
    expect(eveWelcome.dmE2ee ?? []).toEqual([])
    eve.send({ t: 'dm_e2ee', with: 'ada-id', enabled: true })
    expect(await eve.next('error')).toMatchObject({ code: 'friends' })
    eve.close()

    // Official support bot is rejected with `bad`.
    ada.send({ t: 'dm_e2ee', with: SUPPORT_BOT_ID, enabled: true })
    expect(await ada.next('error')).toMatchObject({ code: 'bad' })

    // Pre-opt-in plaintext note created before enabling E2EE (used to verify plaintext edits are rejected once E2EE is on).
    ada.send({ t: 'say', to: 'mat-id', text: 'PRE_OPT_IN_NOTE' })
    const preOptInAda = await ada.next('note')
    await mat.next('note')

    // Ada enables opt-in E2EE on her 1:1 DM with Mat.
    ada.send({ t: 'dm_e2ee', with: 'mat-id', enabled: true })
    const adaOn = await ada.next('dm_e2ee')
    const matOn = await mat.next('dm_e2ee')
    expect(adaOn).toEqual({ t: 'dm_e2ee', with: 'mat-id', enabled: true, by: 'ada-id' })
    expect(matOn).toEqual({ t: 'dm_e2ee', with: 'ada-id', enabled: true, by: 'ada-id' })
    const adaSysOn = await ada.next('note')
    const matSysOn = await mat.next('note')
    expect(adaSysOn.note.system).toBe(true)
    expect(matSysOn.note.system).toBe(true)
    expect(matSysOn.note.text).toContain('activé le chiffrement')

    // Reconnecting Mat receives `dmE2ee: ['ada-id']` in welcome.
    const matReconn = await device(server.port, 'mat-id', 'Mat')
    const matWelcome = await matReconn.next('welcome')
    expect(matWelcome.dmE2ee).toEqual(['ada-id'])
    matReconn.close()

    // Re-enabling an already-enabled DM is idempotent (no duplicate system note).
    ada.send({ t: 'dm_e2ee', with: 'mat-id', enabled: true })
    expect(await ada.next('dm_e2ee')).toEqual({ t: 'dm_e2ee', with: 'mat-id', enabled: true, by: 'ada-id' })
    expect(await mat.next('dm_e2ee')).toEqual({ t: 'dm_e2ee', with: 'ada-id', enabled: true, by: 'ada-id' })

    // Server MUST refuse plaintext `say`, plaintext `edit`, and AI agent `/send` & `/draft` while dm_e2ee is active.
    ada.send({ t: 'say', to: 'mat-id', text: 'SHOULD_BE_REJECTED_PLAINTEXT' })
    expect(await ada.next('error')).toMatchObject({ code: 'e2ee_required' })

    ada.send({ t: 'edit', with: 'mat-id', note: preOptInAda.note.id, text: 'SHOULD_BE_REJECTED_PLAINTEXT_EDIT' })
    expect(await ada.next('error')).toMatchObject({ code: 'e2ee_required' })

    const agentBody = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub: 'ada-id', name: 'Ada', aud: FRONT, sid: 'e2eeagent0000001', agent: true, scopes: ['read', 'draft', 'send'], exp: Date.now() / 1000 + 300 }))}`
    const agentJwt = `${agentBody}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(agentBody)))}`
    const agentSend = await fetch(`http://localhost:${server.port}/api/agent/send`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${agentJwt}`, 'content-type': 'application/json' },
      body: JSON.stringify({ to: 'mat-id', text: 'AGENT_SHOULD_NOT_LEAK_PLAINTEXT' }),
    })
    expect(agentSend.status).toBe(400)
    expect(await agentSend.json()).toMatchObject({ error: 'e2ee_required' })

    const agentDraft = await fetch(`http://localhost:${server.port}/api/agent/draft`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${agentJwt}`, 'content-type': 'application/json' },
      body: JSON.stringify({ to: 'mat-id', text: 'AGENT_DRAFT_SHOULD_NOT_LEAK_PLAINTEXT' }),
    })
    expect(agentDraft.status).toBe(400)
    expect(await agentDraft.json()).toMatchObject({ error: 'e2ee_required' })

    const agentUpload = await fetch(`http://localhost:${server.port}/api/agent/files?to=mat-id&name=secret.pdf`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${agentJwt}`, 'content-type': 'application/octet-stream' },
      body: new TextEncoder().encode('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n'),
    })
    expect(agentUpload.status).toBe(400)
    expect(await agentUpload.json()).toMatchObject({ error: 'e2ee_required' })

    // Revoking a non-existent device MUST be rejected with `bad_request` (never appending phantom KT leaves).
    ada.send({ t: 'e2ee', op: 'revoke_device', deviceId: 'dev-never-existed-999' })
    const revErr = await ada.next('e2ee', (m) => m.op === 'e2ee_error')
    if (revErr.op !== 'e2ee_error') throw new Error('expected e2ee_error')
    expect(revErr.code).toBe('bad_request')

    // Mat publishes a real device and disables opt-in E2EE with a real Ed25519 signed toggle proof forwarded to Ada.
    const matSignMls = new WasmMessagingMlsClient('mat-id', 'dev-mat-1')
    const adaVerifyMls = new WasmMessagingMlsClient('ada-id', 'dev-ada-1')
    mat.send({
      t: 'e2ee',
      op: 'publish_device',
      deviceId: 'dev-mat-1',
      identityPub: matSignMls.identityPubB64,
      keyPackages: JSON.parse(matSignMls.generateKeyPackagesJson(2)) as string[],
    })
    await mat.next('e2ee', (m) => m.op === 'device_published')
    const toggleScope = dmMlsScope(`http://${FRONT}`, canonicalDmConvKey('ada-id', 'mat-id'))
    const toggleTs = Date.now()
    const toggleSig = matSignMls.signDmToggle(toggleScope, false, toggleTs)
    mat.send({
      t: 'dm_e2ee',
      with: 'ada-id',
      enabled: false,
      deviceId: 'dev-mat-1',
      ts: toggleTs,
      sig: toggleSig,
    })
    const adaOff = await ada.next('dm_e2ee')
    expect(adaOff).toEqual({
      t: 'dm_e2ee',
      with: 'mat-id',
      enabled: false,
      by: 'mat-id',
      deviceId: 'dev-mat-1',
      ts: toggleTs,
      sig: toggleSig,
    })
    expect(
      adaVerifyMls.verifyDmToggle(
        toggleScope,
        'mat-id',
        'dev-mat-1',
        false,
        toggleTs,
        toggleSig,
        matSignMls.identityPubB64,
      ),
    ).toBe(true)
    expect(await mat.next('dm_e2ee')).toEqual({
      t: 'dm_e2ee',
      with: 'ada-id',
      enabled: false,
      by: 'mat-id',
      deviceId: 'dev-mat-1',
      ts: toggleTs,
      sig: toggleSig,
    })
    matSignMls.free()
    adaVerifyMls.free()
    const adaSysOff = await ada.next('note')
    expect(adaSysOff.note.system).toBe(true)
    expect(adaSysOff.note.text).toContain('désactivé le chiffrement')

    // Reconnecting Ada sees empty `dmE2ee` and exactly 2 system notes (no duplicate from idempotent repeat).
    const adaReconn = await device(server.port, 'ada-id', 'Ada')
    const adaWelcome = await adaReconn.next('welcome')
    expect(adaWelcome.dmE2ee ?? []).toEqual([])
    adaReconn.send({ t: 'open', with: 'mat-id' })
    const hist = await adaReconn.next('notes')
    const sysNotes = hist.notes.filter((n) => n.system)
    expect(sysNotes.length).toBe(2)
    adaReconn.close()
  } finally {
    ada.close()
    mat.close()
    await server.stop()
  }
})
