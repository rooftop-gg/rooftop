import { afterAll, beforeEach, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonicalDmConvKey, dmMlsScope, encodeDeviceCredential, type E2eeClientOp } from '../../../../shared/e2ee'
import type { HomeClient } from '../../../../shared/home'
import { device, friends, FRONT, hosting } from '../../../../server/home/tests/kit'
import { DmE2eeController, ktMember } from './dm-e2ee'
import { LocalDecryptedSearchIndex } from './local-search'
import { ensureVoiceCryptoWasm } from './voice-mls'
import { encryptAttachment, WasmMessagingMlsClient } from './wasm/rooftop_crypto'

setDefaultTimeout(30_000)

const dirs: string[] = []
const tmpDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'rooftop-dm-ctrl-'))
  dirs.push(d)
  return d
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
beforeEach(() => {
  // Each test boots a fresh throwaway Home server with a brand-new KT signing key on the same FRONT origin.
  if (typeof localStorage !== 'undefined') {
    try { localStorage.clear() } catch { /* ignore */ }
  }
})

test('DmE2eeController end-to-end: automatic X-Wing DM encryption, encrypted attachment, local search, and Recovery Key new-device history unlock', async () => {
  const dir = tmpDir()
  const server = hosting(dir)
  const origin = `http://localhost:${server.port}`
  const scopeOrigin = `http://${FRONT}`

  const [ada, mat] = await friends(server.port)
  const adaUp = await device(server.port, 'ada-id', 'Ada')
  const adaUploadToken = (await adaUp.next('welcome')).upload
  const matUp = await device(server.port, 'mat-id', 'Mat')
  const matUploadToken = (await matUp.next('welcome')).upload

  const wireController = (
    sock: typeof ada,
    ownerId: string,
    uploadToken: string,
  ) => {
    const ctrl = new DmE2eeController({
      origin: scopeOrigin,
      ownerId,
      withVault: true,
      sendE2ee(op) {
        sock.send({ t: 'e2ee', ...op } as HomeClient)
        return true
      },
      async uploadEncrypted(ciphertext) {
        const res = await fetch(`${origin}/api/home/files?encrypted=1`, {
          method: 'POST',
          headers: {
            host: FRONT,
            authorization: `Bearer ${uploadToken}`,
            'content-type': 'application/octet-stream',
          },
          body: ciphertext,
        })
        if (!res.ok) throw new Error(`upload failed: ${res.status}`)
        return (await res.json()) as { id: string; type: string; width: number; height: number; size: number; encrypted: true }
      },
      fileUrl(id) {
        return `${origin}/home/files/${id}`
      },
    })
    // Drain incoming `e2ee` frames from `sock.inbox` without colliding with `sock.next(...)`.
    const timer = setInterval(() => {
      for (let i = 0; i < sock.inbox.length; ) {
        const msg = sock.inbox[i]!
        if (msg.t === 'e2ee') {
          sock.inbox.splice(i, 1)
          const { t: _t, ...op } = msg
          ctrl.handleServerOp(op)
        } else {
          i += 1
        }
      }
    }, 5)
    return {
      ctrl,
      stop: async () => {
        clearInterval(timer)
        ctrl.dispose()
      },
    }
  }

  const adaWrap = wireController(ada, 'ada-id', adaUploadToken)
  const matWrap = wireController(mat, 'mat-id', matUploadToken)

  try {
    // 1. Both devices start cleanly with zero user clicks (auto KP publish + auto Recovery Key vault init)
    await Promise.all([adaWrap.ctrl.start(), matWrap.ctrl.start()])
    expect(adaWrap.ctrl.currentVaultState).toBe('ready')
    expect(matWrap.ctrl.currentVaultState).toBe('ready')
    const adaRecoveryKey = adaWrap.ctrl.currentRecoveryKey
    expect(adaRecoveryKey).toBeTruthy()
    expect(adaRecoveryKey!.split('-').length).toBe(11)

    // 2. Ada encrypts an attachment + outgoing message -> sent over Home WS
    const scope = dmMlsScope(scopeOrigin, canonicalDmConvKey('ada-id', 'mat-id'))
    const uploaded = await adaWrap.ctrl.encryptAndUploadFile(
      new Blob([new TextEncoder().encode('HELLO_E2EE_PNG_BYTES')], { type: 'image/png' }),
      { name: 'capture-été.png', mime: 'image/png', width: 320, height: 200 },
    )
    expect(uploaded.fileRef.encrypted).toBe(true)

    const env = await adaWrap.ctrl.encryptOutgoing(scope, 'mat-id', 'Rendez-vous café demain à 18h', [uploaded.descriptor])
    expect(env).not.toBeNull()
    ada.send({ t: 'say', to: 'mat-id', text: '', files: [uploaded.fileRef.id], e2ee: env!, nonce: 'n-ctrl-1' })

    const delivered = await mat.next('note')
    expect(delivered.note.text).toBe('')
    expect(delivered.note.e2ee).toBeTruthy()

    // Wait briefly for Mat's pump to apply Ada's Welcome, then decrypt!
    let dec = matWrap.ctrl.decryptEnvelope(scope, 'ada-id', 'ada-id', delivered.note.e2ee!, {
      msgId: delivered.note.id,
      name: 'Ada',
      at: delivered.note.at,
    })
    for (let i = 0; i < 20 && !dec; i += 1) {
      await new Promise((r) => setTimeout(r, 40))
      dec = matWrap.ctrl.decryptEnvelope(scope, 'ada-id', 'ada-id', delivered.note.e2ee!, {
        msgId: delivered.note.id,
        name: 'Ada',
        at: delivered.note.at,
      })
    }
    expect(dec).not.toBeNull()
    expect(dec!.text).toBe('Rendez-vous café demain à 18h')
    expect(dec!.attachments?.[0]?.name).toBe('capture-été.png')

    // 3. Safety Codes match identically across Ada & Mat, AND Mat replies over the same X-Wing MLS group!
    const adaInfo = adaWrap.ctrl.getSessionInfo(scope)
    const matInfo = matWrap.ctrl.getSessionInfo(scope)
    expect(adaInfo?.safetyCode).toBeTruthy()
    expect(adaInfo?.safetyCode).toBe(matInfo?.safetyCode)
    expect(adaInfo?.devices.length).toBe(2)
    expect(matInfo?.devices.length).toBe(2)

    const replyEnv = await matWrap.ctrl.encryptOutgoing(scope, 'ada-id', 'Parfait, reçu en post-quantique !', [], { persona: { color: '#F7419B', style: { bold: true, prefix: '✦' } } })
    expect(replyEnv).not.toBeNull()
    mat.send({ t: 'say', to: 'ada-id', text: '', e2ee: replyEnv!, nonce: 'n-ctrl-2' })
    const replyDelivered = await ada.next('note', (m) => m.note.from === 'mat-id')
    expect(replyDelivered.note.text).toBe('')
    expect(replyDelivered.note.e2ee).toBeTruthy()
    const replyDec = adaWrap.ctrl.decryptEnvelope(scope, 'mat-id', 'mat-id', replyDelivered.note.e2ee!, {
      msgId: replyDelivered.note.id,
      name: 'Mat',
      at: replyDelivered.note.at,
    })
    expect(replyDec?.text).toBe('Parfait, reçu en post-quantique !')
    // The writing style goes with the words, inside the encrypted part: the server never sees it.
    expect(replyDec?.appearance).toEqual({ color: '#F7419B', style: { bold: true, prefix: '✦' } })
    expect(JSON.stringify(replyDelivered)).not.toContain('F7419B')

    // 4. Mat's on-device search index finds accent-insensitive word AND attachment filename locally!
    const hitWord = matWrap.ctrl.searchIndex.search({ target: 'ada-id', rawQuery: 'cafe' })
    expect(hitWord.hits.length).toBe(1)
    expect(hitWord.hits[0]!.msgId).toBe(delivered.note.id)
    const hitImg = matWrap.ctrl.searchIndex.search({ target: 'ada-id', rawQuery: 'has:image ete' })
    expect(hitImg.hits.length).toBe(1)

    // 5. Deterministically flush Ada's cloud keyring sync and dispose device 1 before booting
    // a separate 2nd physical device (so same-process BroadcastChannel never auto-unlocks dev2).
    expect(await adaWrap.ctrl.flushKeyringSync()).toBe(true)
    await adaWrap.stop()
    const adaDev2Sock = await device(server.port, 'ada-id', 'Ada')
    await adaDev2Sock.next('welcome')
    const adaDev2Wrap = wireController(adaDev2Sock, 'ada-id', adaUploadToken)
    try {
      await adaDev2Wrap.ctrl.start()
      expect(adaDev2Wrap.ctrl.currentVaultState).toBe('locked')

      // Unlock 2nd device with Ada's 256-bit Recovery Key -> immediately decrypts historical DM!
      const unlocked = await adaDev2Wrap.ctrl.unlockWithRecoveryKey(adaRecoveryKey!)
      expect(unlocked).toBe(true)
      expect(adaDev2Wrap.ctrl.currentVaultState).toBe('ready')

      const histDec = adaDev2Wrap.ctrl.decryptEnvelope(scope, 'mat-id', 'ada-id', delivered.note.e2ee!, {
        msgId: delivered.note.id,
        name: 'Ada',
        at: delivered.note.at,
      })
      expect(histDec?.text).toBe('Rendez-vous café demain à 18h')

      // 6. Explicit vault reset from a locked device replaces the old recovery wrap atomically
      //    so a future device unlocks with the new key (and the old key no longer unlocks).
      const resetKey = await adaDev2Wrap.ctrl.resetVault()
      expect(resetKey).not.toBe(adaRecoveryKey)
      expect(adaDev2Wrap.ctrl.currentVaultState).toBe('ready')
      await adaDev2Wrap.stop()
      adaDev2Sock.close()

      const adaDev3Sock = await device(server.port, 'ada-id', 'Ada')
      await adaDev3Sock.next('welcome')
      const adaDev3Wrap = wireController(adaDev3Sock, 'ada-id', adaUploadToken)
      try {
        await adaDev3Wrap.ctrl.start()
        expect(adaDev3Wrap.ctrl.currentVaultState).toBe('locked')
        expect(await adaDev3Wrap.ctrl.unlockWithRecoveryKey(adaRecoveryKey!)).toBe(false)
        expect(await adaDev3Wrap.ctrl.unlockWithRecoveryKey(resetKey)).toBe(true)
        expect(adaDev3Wrap.ctrl.currentVaultState).toBe('ready')
      } finally {
        await adaDev3Wrap.stop()
        adaDev3Sock.close()
      }
    } finally {
      await adaDev2Wrap.stop()
      adaDev2Sock.close()
    }
  } finally {
    await adaWrap.stop()
    await matWrap.stop()
    adaUp.close()
    matUp.close()
    ada.close()
    mat.close()
    await server.stop()
  }
})

test('LocalDecryptedSearchIndex clears cleanly on logout and respects filters', async () => {
  const idx = new LocalDecryptedSearchIndex('https://selfhost.example', 'acc-1')
  await idx.open()
  idx.indexMessage({
    scope: 's1',
    target: 'u2',
    msgId: 1,
    author: 'u2',
    name: 'Mina',
    text: 'Déploiement réussi https://example.org',
    at: 1000,
    attachmentNames: ['rapport.pdf'],
  })
  idx.indexMessage({
    scope: 's1',
    target: 'u2',
    msgId: 2,
    author: 'u1',
    name: 'Alex',
    text: 'Super nouvelle',
    at: 2000,
  })
  expect(idx.search({ rawQuery: 'deploiement' }).hits.map((h) => h.msgId)).toEqual([1])
  expect(idx.search({ rawQuery: 'has:link' }).hits.map((h) => h.msgId)).toEqual([1])
  expect(idx.search({ rawQuery: 'has:file rapport' }).hits.map((h) => h.msgId)).toEqual([1])
  expect(idx.search({ rawQuery: 'from:alex nouvelle' }).hits.map((h) => h.msgId)).toEqual([2])
  idx.removeMessage('s1', 2)
  expect(idx.size).toBe(1)
  await idx.clearAll()
  expect(idx.size).toBe(0)
})

test('decryptAttachmentUrl coerces active MIME types (HTML/SVG) to application/octet-stream to prevent XSS', async () => {
  await ensureVoiceCryptoWasm()
  const createdBlobs: Blob[] = []
  const origCreate = URL.createObjectURL
  const origRevoke = URL.revokeObjectURL
  const origFetch = globalThis.fetch
  const enc = encryptAttachment(new TextEncoder().encode('<script>alert(1)</script>'))
  const meta = JSON.parse(enc.metaJson) as { key_b64: string; iv_b64: string; sha256_hex: string; plaintext_size: number }
  const ctCopy = new Uint8Array(enc.ciphertext)
  enc.free()

  URL.createObjectURL = ((b: Blob) => {
    createdBlobs.push(b)
    return `blob:test/${createdBlobs.length}`
  }) as typeof URL.createObjectURL
  URL.revokeObjectURL = (() => undefined) as typeof URL.revokeObjectURL
  globalThis.fetch = (async () => new Response(ctCopy)) as unknown as typeof fetch

  try {
    const ctrl = new DmE2eeController({
      origin: 'https://rooftop.gg',
      ownerId: 'u-xss',
      withVault: false,
      sendE2ee: () => true,
      uploadEncryptedBlob: async () => ({ id: 'f1', mime: 'application/octet-stream' }),
      fileUrl: (id) => `https://rooftop.gg/files/${id}`,
    })
    const htmlUrl = await ctrl.decryptAttachmentUrl({
      id: 'f-html',
      key_b64: meta.key_b64,
      iv_b64: meta.iv_b64,
      sha256_hex: meta.sha256_hex,
      name: 'evil.html',
      mime: 'text/html; charset=utf-8',
      size: meta.plaintext_size,
    })
    const svgUrl = await ctrl.decryptAttachmentUrl({
      id: 'f-svg',
      key_b64: meta.key_b64,
      iv_b64: meta.iv_b64,
      sha256_hex: meta.sha256_hex,
      name: 'evil.svg',
      mime: 'image/svg+xml',
      size: meta.plaintext_size,
    })
    const pngUrl = await ctrl.decryptAttachmentUrl({
      id: 'f-png',
      key_b64: meta.key_b64,
      iv_b64: meta.iv_b64,
      sha256_hex: meta.sha256_hex,
      name: 'pic.png',
      mime: 'image/png',
      size: meta.plaintext_size,
    })
    expect(htmlUrl).toBeTruthy()
    expect(svgUrl).toBeTruthy()
    expect(pngUrl).toBeTruthy()
    expect(createdBlobs[0]?.type).toBe('application/octet-stream')
    expect(createdBlobs[1]?.type).toBe('application/octet-stream')
    expect(createdBlobs[2]?.type).toBe('image/png')
    ctrl.dispose({ forLogout: true })
  } finally {
    URL.createObjectURL = origCreate
    URL.revokeObjectURL = origRevoke
    globalThis.fetch = origFetch
  }
})

test('classifyUnreadable distinguishes pre-join locked/no-key/waiting states and skips sync for past epochs', async () => {
  await ensureVoiceCryptoWasm()
  const sentOps: E2eeClientOp[] = []
  const dir = tmpDir()
  const server = hosting(dir)
  const origin = `http://localhost:${server.port}`
  const scopeOrigin = `http://${FRONT}`
  const [ada, matWeb] = await friends(server.port)

  const wire = (sock: typeof ada, ownerId: string, recordOps?: E2eeClientOp[]) => {
    const ctrl = new DmE2eeController({
      origin: scopeOrigin,
      ownerId,
      withVault: true,
      sendE2ee(op) {
        recordOps?.push(op)
        sock.send({ t: 'e2ee', ...op } as HomeClient)
        return true
      },
      async uploadEncrypted() { throw new Error('unused') },
      fileUrl(id) { return `${origin}/home/files/${id}` },
    })
    const timer = setInterval(() => {
      for (let i = 0; i < sock.inbox.length; ) {
        const msg = sock.inbox[i]!
        if (msg.t === 'e2ee') {
          sock.inbox.splice(i, 1)
          const { t: _t, ...op } = msg
          ctrl.handleServerOp(op)
        } else {
          i += 1
        }
      }
    }, 5)
    return {
      ctrl,
      stop: async () => {
        clearInterval(timer)
        ctrl.dispose({ forLogout: true })
      },
    }
  }

  const adaWrap = wire(ada, 'ada-id')
  const matWebWrap = wire(matWeb, 'mat-id')

  try {
    await Promise.all([adaWrap.ctrl.start(), matWebWrap.ctrl.start()])

    const scope = dmMlsScope(scopeOrigin, canonicalDmConvKey('ada-id', 'mat-id'))
    const env1 = await adaWrap.ctrl.encryptOutgoing(scope, 'mat-id', 'sent before mat desktop')
    expect(env1?.epoch).toBe(1)

    // Close Mat's Web browser before Mat opens Desktop (exact real-world multi-device scenario).
    await matWebWrap.stop()
    matWeb.close()

    // Mat opens a 2nd device (vault locked): server auto-notifies Ada via `rejoin_requested`,
    // Ada adds mat2 at epoch 2, and mat2 receives its Welcome automatically!
    const matDesk = await device(server.port, 'mat-id', 'Mat')
    await matDesk.next('welcome')
    const matDeskWrap = wire(matDesk, 'mat-id', sentOps)
    try {
      await matDeskWrap.ctrl.start()
      expect(matDeskWrap.ctrl.currentVaultState).toBe('locked')

      const deadline = Date.now() + 4000
      while (!matDeskWrap.ctrl.getSessionInfo(scope) && Date.now() < deadline) {
        await Bun.sleep(25)
      }
      expect(matDeskWrap.ctrl.getSessionInfo(scope)?.epoch).toBeGreaterThanOrEqual(2)

      // Attempting to decrypt pre-join epoch 1 must NOT emit a useless `sync` op,
      // and must classify honestly as `pre_join_vault_locked` (not `syncing`)!
      const syncCountBefore = sentOps.filter((o) => o.op === 'sync').length
      expect(matDeskWrap.ctrl.decryptEnvelope(scope, 'ada-id', 'ada-id', env1!)).toBeNull()
      expect(sentOps.filter((o) => o.op === 'sync').length).toBe(syncCountBefore)
      expect(matDeskWrap.ctrl.classifyUnreadable(scope, env1!.epoch)).toBe('pre_join_vault_locked')

      // After vault reset (vault ready, without epoch 1 in keyring), classifies as `pre_join_no_key`.
      await matDeskWrap.ctrl.resetVault()
      expect(matDeskWrap.ctrl.classifyUnreadable(scope, env1!.epoch)).toBe('pre_join_no_key')
    } finally {
      await matDeskWrap.stop()
      matDesk.close()
    }
  } finally {
    await adaWrap.stop()
    await matWebWrap.stop()
    ada.close()
    matWeb.close()
    await server.stop()
  }
})

test('DmE2eeController rejects MITM KeyPackage substitution against Key Transparency and does not mask offline-named devices', async () => {
  const dir = tmpDir()
  const server = hosting(dir)
  const scopeOrigin = `http://${FRONT}`
  const [ada, mat] = await friends(server.port)
  const ktAlerts: Array<{ ownerId: string; reason: string }> = []
  let injectMitmKp = false
  let onMatDevices: ((devs: Array<{ ownerId: string; deviceId: string; keyPackage?: string }>) => void) | null = null

  // Attacker crafts a KeyPackage carrying Mat's exact device credential, but with an attacker keypair.
  await ensureVoiceCryptoWasm()
  let attackerClient: WasmMessagingMlsClient | null = null

  const wireAda = () => {
    const ctrl = new DmE2eeController({
      origin: scopeOrigin,
      ownerId: 'ada-id',
      withVault: true,
      sendE2ee(op) {
        ada.send({ t: 'e2ee', ...op } as HomeClient)
        return true
      },
      async uploadEncrypted() { throw new Error('unused') },
      fileUrl() { return '' },
      onKtMismatch(ownerId, reason) { ktAlerts.push({ ownerId, reason }) },
    })
    const timer = setInterval(() => {
      for (let i = 0; i < ada.inbox.length; ) {
        const msg = ada.inbox[i]!
        if (msg.t === 'e2ee') {
          ada.inbox.splice(i, 1)
          const { t: _t, ...op } = msg
          if (injectMitmKp && op.op === 'devices') {
            // Substitute Mat's KeyPackage with attacker's KeyPackage while keeping Mat's real KT identityPub!
            const tampered = {
              ...op,
              devices: op.devices.map((d) => {
                if (d.ownerId === 'mat-id' && d.keyPackage) {
                  attackerClient?.free()
                  attackerClient = new WasmMessagingMlsClient('mat-id', d.deviceId)
                  const evilKps = JSON.parse(attackerClient.generateKeyPackagesJson(1)) as string[]
                  return { ...d, keyPackage: evilKps[0]! }
                }
                return d
              }),
            }
            ctrl.handleServerOp(tampered)
          } else {
            ctrl.handleServerOp(op)
          }
        } else {
          i += 1
        }
      }
    }, 5)
    return {
      ctrl,
      stop: async () => { clearInterval(timer); ctrl.dispose({ forLogout: true }) },
    }
  }

  const wireMat = () => {
    const ctrl = new DmE2eeController({
      origin: scopeOrigin,
      ownerId: 'mat-id',
      withVault: true,
      sendE2ee(op) {
        mat.send({ t: 'e2ee', ...op } as HomeClient)
        return true
      },
      async uploadEncrypted() { throw new Error('unused') },
      fileUrl() { return '' },
    })
    const timer = setInterval(() => {
      for (let i = 0; i < mat.inbox.length; ) {
        const msg = mat.inbox[i]!
        if (msg.t === 'e2ee') {
          mat.inbox.splice(i, 1)
          const { t: _t, ...op } = msg
          if (op.op === 'devices' && onMatDevices) {
            const cb = onMatDevices
            onMatDevices = null
            cb(op.devices)
            continue
          }
          ctrl.handleServerOp(op)
        } else {
          i += 1
        }
      }
    }, 5)
    return {
      ctrl,
      stop: async () => { clearInterval(timer); ctrl.dispose({ forLogout: true }) },
    }
  }

  const adaWrap = wireAda()
  const matWrap = wireMat()
  try {
    await Promise.all([adaWrap.ctrl.start(), matWrap.ctrl.start()])
    const scope = dmMlsScope(scopeOrigin, canonicalDmConvKey('ada-id', 'mat-id'))

    // 1. Server sends Mat's real KT-verified identityPub, but swaps Mat's KeyPackage with an attacker KP.
    //    Ada MUST fail closed and raise a KT mismatch alert!
    injectMitmKp = true
    await expect(
      adaWrap.ctrl.encryptOutgoing(scope, 'mat-id', 'secret that must not be encrypted to attacker', [], { requireE2ee: true }),
    ).rejects.toThrow(/Key Transparency/i)
    expect(ktAlerts.length).toBeGreaterThanOrEqual(1)

    // 2. A server-controlled deviceId containing "offline" with an uncommitted key MUST still alert (never masked as transient).
    const beforeAlerts = ktAlerts.length
    const badKt = await adaWrap.ctrl.verifyOwnerKt('mat-id', [{ deviceId: 'offline-spoof-dev', identityPub: 'WRONG_PUB_KEY' }])
    expect(badKt.status).toBe('mismatch')
    expect(ktAlerts.length).toBeGreaterThan(beforeAlerts)

    // 3. C1: Forged Welcome carrying an uncommitted rogue device (`mat-id:d-evil`) MUST be rejected fail-closed!
    injectMitmKp = false
    const matReal = await adaWrap.ctrl.verifyOwnerKt('mat-id')
    expect(matReal.status).toBe('verified')
    // Send a forged Welcome from a rogue client `mat-id:d-evil` targeting Ada's live device.
    const evilMat = new WasmMessagingMlsClient('mat-id', 'd-evil')
    try {
      const adaResp = await new Promise<Array<{ deviceId: string; identityPub?: string; keyPackage?: string }>>((resolve) => {
        onMatDevices = (devs) => resolve(devs.filter((d) => d.ownerId === 'ada-id'))
        mat.send({ t: 'e2ee', op: 'fetch_devices', scope, target: 'ada-id' } as HomeClient)
      })
      const adaDev = adaResp.find((d) => d.keyPackage)
      expect(adaDev?.keyPackage).toBeTruthy()
      evilMat.createGroupJson(scope)
      const evilSync = JSON.parse(
        evilMat.stageSyncDevicesJson(
          scope,
          JSON.stringify([{ account_id: 'ada-id', device_id: adaDev!.deviceId, key_package: adaDev!.keyPackage, expected_identity_pub: adaDev!.identityPub }]),
          '[]',
        ),
      ) as { commit?: { welcome_b64?: string } }
      expect(evilSync.commit?.welcome_b64).toBeTruthy()
      const alertsBeforeC1 = ktAlerts.length
      adaWrap.ctrl.handleServerOp({
        op: 'welcome',
        scope,
        target: 'mat-id',
        epoch: 1,
        senderOwner: 'unknown-bogus-sender',
        senderDevice: 'd-bogus',
        welcome: evilSync.commit!.welcome_b64!,
        targetCredential: encodeDeviceCredential('ada-id', adaDev!.deviceId),
      })
      // Wait for async KT check & rejection to settle
      await new Promise((r) => setTimeout(r, 80))
      expect(adaWrap.ctrl.snapshot(scope)).toBeNull()
      expect(ktAlerts.length).toBeGreaterThan(alertsBeforeC1)
    } finally {
      evilMat.free()
    }

    // 4. M3: Live edit missing `edit_msg_id` MUST be rejected, while matching edit & historical reload succeed!
    const regularEnv = await adaWrap.ctrl.encryptOutgoing(scope, 'mat-id', 'regular text', [], { requireE2ee: true })
    expect(regularEnv).toBeTruthy()
    expect(
      adaWrap.ctrl.decryptEnvelope(scope, 'mat-id', 'ada-id', regularEnv!, {
        msgId: 101,
        name: 'Ada',
        at: Date.now(),
        isLive: true,
        isEdit: true,
      }),
    ).toBeNull()
    const editEnv = await adaWrap.ctrl.encryptOutgoing(scope, 'mat-id', 'real edit text', [], {
      requireE2ee: true,
      editMsgId: 101,
    })
    expect(editEnv).toBeTruthy()
    expect(
      adaWrap.ctrl.decryptEnvelope(scope, 'mat-id', 'ada-id', editEnv!, {
        msgId: 101,
        name: 'Ada',
        at: Date.now(),
        isLive: true,
        isEdit: true,
      })?.text,
    ).toBe('real edit text')
    // Historical reload (`isLive: false`) of pre-upgrade edited message (no edit_msg_id) AND new edited msg 101 succeed; swap into 202 fails!
    expect(
      adaWrap.ctrl.decryptEnvelope(scope, 'mat-id', 'ada-id', regularEnv!, {
        msgId: 101,
        name: 'Ada',
        at: Date.now(),
        isLive: false,
        isEdit: true,
      })?.text,
    ).toBe('regular text')
    expect(
      adaWrap.ctrl.decryptEnvelope(scope, 'mat-id', 'ada-id', editEnv!, {
        msgId: 101,
        name: 'Ada',
        at: Date.now(),
        isLive: false,
        isEdit: false,
      })?.text,
    ).toBe('real edit text')
    expect(
      adaWrap.ctrl.decryptEnvelope(scope, 'mat-id', 'ada-id', editEnv!, {
        msgId: 202,
        name: 'Ada',
        at: Date.now(),
        isLive: false,
        isEdit: false,
      }),
    ).toBeNull()

    // 5. Anti-replay binds msgId <= 0 (e.g. 0) as well so zero-ID envelopes cannot be replayed onto another message.
    const zeroEnv = await adaWrap.ctrl.encryptOutgoing(scope, 'mat-id', 'zero-id msg', [], { requireE2ee: true })
    expect(zeroEnv).toBeTruthy()
    expect(
      adaWrap.ctrl.decryptEnvelope(scope, 'mat-id', 'ada-id', zeroEnv!, {
        msgId: 0,
        name: 'Ada',
        at: Date.now(),
        isLive: true,
        isEdit: false,
      })?.text,
    ).toBe('zero-id msg')
    expect(
      adaWrap.ctrl.decryptEnvelope(scope, 'mat-id', 'ada-id', zeroEnv!, {
        msgId: 999,
        name: 'Ada',
        at: Date.now(),
        isLive: true,
        isEdit: false,
      }),
    ).toBeNull()
  } finally {
    attackerClient?.free()
    await adaWrap.stop()
    await matWrap.stop()
    ada.close()
    mat.close()
    await server.stop()
  }
})

test('verifyOwnerKt treats transient rate_limited as bounded pending without validating unknown devices, escalates after 3, and keeps mismatch sticky', async () => {
  await ensureVoiceCryptoWasm()
  const ktAlerts: Array<{ ownerId: string; reason: string }> = []
  let mode: 'rate_limited' | 'bad_request' = 'rate_limited'

  const ctrl = new DmE2eeController({
    origin: 'https://rooftop.gg',
    ownerId: 'ada-id',
    withVault: false,
    sendE2ee(op) {
      if (op.op === 'kt_proof') {
        queueMicrotask(() => {
          ctrl.handleServerOp({
            op: 'e2ee_error',
            opName: 'kt_proof',
            code: mode,
          })
        })
      }
      return true
    },
    async uploadEncrypted() { throw new Error('unused') },
    fileUrl() { return '' },
    onKtMismatch(ownerId, reason) { ktAlerts.push({ ownerId, reason }) },
  })

  try {
    // 1..3 consecutive `rate_limited` responses stay `pending` (fail-closed for unknown devices, zero false alert).
    for (let i = 1; i <= 3; i += 1) {
      const st = await ctrl.verifyOwnerKt('mat-id', [{ deviceId: 'new-dev', identityPub: 'PUB_NEW' }])
      expect(st.status).toBe('pending')
      expect(st.verifiedDevices).toEqual({})
      expect(ktAlerts.length).toBe(0)
    }

    // 4th consecutive `rate_limited` escalates fail-closed to `mismatch` + triggers `onKtMismatch`.
    const escalated = await ctrl.verifyOwnerKt('mat-id', [{ deviceId: 'new-dev', identityPub: 'PUB_NEW' }])
    expect(escalated.status).toBe('mismatch')
    expect(ktAlerts.length).toBe(1)

    // Once `mismatch`, a subsequent `rate_limited` NEVER clears or downgrades `mismatch` back to `pending`.
    const sticky = await ctrl.verifyOwnerKt('mat-id')
    expect(sticky.status).toBe('mismatch')
    expect(ctrl.getKtStatus('mat-id')?.status).toBe('mismatch')

    // Non-transient server refusal (`bad_request`) fails closed immediately on a fresh owner.
    mode = 'bad_request'
    const immediate = await ctrl.verifyOwnerKt('bob-id')
    expect(immediate.status).toBe('mismatch')
    expect(ktAlerts.length).toBe(2)
  } finally {
    ctrl.dispose({ forLogout: true })
  }
})

test('a friend who installed the app again is no tampering, a key the log never had is', () => {
  const ctrl = new DmE2eeController({ origin: `http://${FRONT}`, ownerId: 'acc-a', withVault: false, sendE2ee: () => true })
  const cred = encodeDeviceCredential('acc-b', 'phone')
  const inside = ctrl as unknown as {
    client: unknown
    scopeTargets: Map<string, string>
    rejoinCredsByScope: Map<string, Set<string>>
    snapshot(scope: string): { devices: string[]; deviceKeys: Record<string, string> }
    auditActiveGroupsAgainstKt(
      owner: string,
      active: Record<string, string>,
      leaves: { event: string; deviceId: string; identityPub: string }[],
    ): string | null
  }
  inside.client = {}
  inside.scopeTargets.set('dm', 'acc-b')
  inside.snapshot = () => ({ devices: [cred], deviceKeys: { [cred]: 'OLD' } })
  const published = (identityPub: string) => ({ event: 'publish', deviceId: 'phone', identityPub })

  expect(inside.auditActiveGroupsAgainstKt('acc-b', { phone: 'NEW' }, [published('OLD'), published('NEW')])).toBeNull()
  // The old one is on its way out of the conversation.
  expect([...inside.rejoinCredsByScope.get('dm')!]).toEqual([cred])
  expect(inside.auditActiveGroupsAgainstKt('acc-b', { phone: 'NEW' }, [published('NEW')])).toContain('was never in')
  // Gone from the log is fine, never there is not, even with no key of today to compare with.
  expect(inside.auditActiveGroupsAgainstKt('acc-b', {}, [published('OLD')])).toBeNull()
  expect(inside.auditActiveGroupsAgainstKt('acc-b', {}, [])).toContain('was never in')
  // This device, before the log has it.
  inside.client = { ownCredential: cred }
  expect(inside.auditActiveGroupsAgainstKt('acc-b', {}, [])).toBeNull()
})

test('ktMember tells a key of today, an older one, a gone one and one the log never had', () => {
  const leaves = [
    { event: 'publish', deviceId: 'phone', identityPub: 'OLD' },
    { event: 'publish', deviceId: 'phone', identityPub: 'NEW' },
    { event: 'publish', deviceId: 'laptop', identityPub: 'GONE' },
    { event: 'revoke', deviceId: 'laptop', identityPub: 'GONE' },
  ]
  const active = { phone: 'NEW' }
  expect(ktMember(leaves, active, 'phone', 'NEW')).toBe('current')
  expect(ktMember(leaves, active, 'phone', 'OLD')).toBe('replaced')
  expect(ktMember(leaves, active, 'laptop', 'GONE')).toBe('revoked')
  expect(ktMember(leaves, active, 'phone', 'GONE')).toBe('unknown')
  expect(ktMember(leaves, active, 'laptop', 'NEW')).toBe('unknown')
})

test('an app installed again loses its old key before the next message, even with no KeyPackage yet', async () => {
  const ctrl = new DmE2eeController({ origin: `http://${FRONT}`, ownerId: 'acc-a', withVault: false, sendE2ee: () => true })
  const cred = encodeDeviceCredential('acc-b', 'phone')
  const own = encodeDeviceCredential('acc-a', 'web')
  let members = [own, cred]
  const removed: string[][] = []
  Object.assign(ctrl as unknown as Record<string, unknown>, {
    start: async () => undefined,
    deviceId: 'web',
    client: {
      ownCredential: own,
      hasGroup: () => true,
      hasPendingCommit: () => false,
      stageSyncDevicesJson: (_scope: string, _add: string, remove: string) => JSON.stringify({
        commit: {
          expected_epoch: 1, commit_b64: '', welcome_b64: null, added_credentials: [], removed_credentials: JSON.parse(remove),
        },
      }),
    },
    snapshot: () => ({ epoch: 1, devices: members, deviceKeys: { [own]: 'OWN', [cred]: 'OLD' } }),
    requestOp: async () => ({
      op: 'devices', scope: 'dm', groupEpoch: 1, events: [], hasMore: false,
      devices: [{ ownerId: 'acc-b', deviceId: 'phone', identityPub: 'NEW', remainingKps: 0 }],
    }),
    verifyOwnerKt: async () => ({ status: 'verified', verifiedDevices: { phone: 'NEW' } }),
    applyStoredEvents: async () => undefined,
    recordKnownDevices: () => undefined,
    submitCommit: async (_scope: string, _target: string, commit: { removedCredentials: string[] }) => {
      removed.push(commit.removedCredentials)
      members = members.filter((c) => !commit.removedCredentials.includes(c))
      return 'ok'
    },
  })
  expect(await ctrl.ensureSession('dm', 'acc-b', { requireE2ee: true })).toBe('ready')
  expect(removed).toEqual([[cred]])
})

test('a device gone while a commit is in flight leaves before the next message', async () => {
  const ctrl = new DmE2eeController({ origin: `http://${FRONT}`, ownerId: 'acc-a', withVault: false, sendE2ee: () => true })
  const own = encodeDeviceCredential('acc-a', 'web')
  const phone = encodeDeviceCredential('acc-b', 'phone')
  const tablet = encodeDeviceCredential('acc-b', 'tablet')
  const keys: Record<string, string> = { [own]: 'OWN', [phone]: 'PHONE', [tablet]: 'TABLET' }
  let members = [own, phone]
  let listed = ['phone', 'tablet']
  const removed: string[][] = []
  const inside = ctrl as unknown as Record<string, unknown> & {
    auditActiveGroupsAgainstKt(owner: string, active: Record<string, string>, leaves: unknown[]): string | null
  }
  Object.assign(inside, {
    start: async () => undefined,
    deviceId: 'web',
    client: {
      ownCredential: own,
      hasGroup: () => true,
      hasPendingCommit: () => false,
      stageSyncDevicesJson: (_scope: string, add: string, remove: string) => JSON.stringify({
        commit: {
          expected_epoch: 1, commit_b64: '', welcome_b64: null, removed_credentials: JSON.parse(remove),
          added_credentials: (JSON.parse(add) as { device_id: string }[]).map((d) => encodeDeviceCredential('acc-b', d.device_id)),
        },
      }),
    },
    snapshot: () => ({ epoch: 1, devices: members, deviceKeys: Object.fromEntries(members.map((c) => [c, keys[c]])) }),
    requestOp: async () => ({
      op: 'devices', scope: 'dm', groupEpoch: 1, events: [], hasMore: false,
      devices: listed.map((deviceId) => ({
        ownerId: 'acc-b', deviceId, identityPub: deviceId.toUpperCase(), keyPackage: deviceId === 'tablet' ? 'KP' : undefined,
        remainingKps: 0,
      })),
    }),
    verifyOwnerKt: async () => ({ status: 'verified', verifiedDevices: { phone: 'PHONE', tablet: 'TABLET' } }),
    applyStoredEvents: async () => undefined,
    recordKnownDevices: () => undefined,
    submitCommit: async (
      _scope: string, _target: string, commit: { addedCredentials: string[]; removedCredentials: string[] },
    ) => {
      removed.push(commit.removedCredentials)
      if (removed.length === 1) {
        // The phone is revoked before the answer to the commit that adds the tablet.
        listed = ['tablet']
        const leaves = [
          { event: 'publish', deviceId: 'phone', identityPub: 'PHONE' },
          { event: 'publish', deviceId: 'tablet', identityPub: 'TABLET' },
          { event: 'revoke', deviceId: 'phone', identityPub: '' },
        ]
        expect(inside.auditActiveGroupsAgainstKt('acc-b', { tablet: 'TABLET' }, leaves)).toBeNull()
      }
      members = [...members.filter((c) => !commit.removedCredentials.includes(c)), ...commit.addedCredentials]
      return 'ok'
    },
  })
  expect(await ctrl.ensureSession('dm', 'acc-b', { requireE2ee: true })).toBe('ready')
  expect(removed).toEqual([[], [phone]])
  expect(members).toEqual([own, tablet])
})
