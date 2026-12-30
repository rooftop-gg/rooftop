import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  channelMlsScope,
  type E2eeDecryptedMessage,
  type EncryptedMessageEnvelope,
} from '../../shared/e2ee'
import { PROTOCOL, type ClientMessage, type PublicKey, type ServerMessage } from '../../shared/protocol'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'
import * as wasm from '../../clients/web/runtime/crypto/wasm/rooftop_crypto.js'

setDefaultTimeout(30_000)

let wasmReady: Promise<void> | null = null
async function initWasm() {
  if (!wasmReady) {
    const bytes = readFileSync(join(import.meta.dir, '../../clients/web/runtime/crypto/wasm/rooftop_crypto_bg.wasm'))
    wasmReady = wasm.default(bytes).then(() => undefined)
  }
  await wasmReady
}

const folders: string[] = []
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-place-e2ee-'))
  folders.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true })
})

const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const
const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')

async function connectPlace(port: number, name: string, admin?: string) {
  const pair = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const { x = '', y = '' } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const key: PublicKey = { kty: 'EC', crv: 'P-256', x, y }
  const socket = new WebSocket(`ws://localhost:${port}/ws`)
  const inbox: ServerMessage[] = []
  let wake: (() => void) | null = null

  socket.onmessage = (event) => {
    const msg = JSON.parse(String(event.data)) as ServerMessage
    inbox.push(msg)
    wake?.()
    wake = null
  }
  const next = async <T extends ServerMessage['t']>(
    kind: T,
    match: (message: Extract<ServerMessage, { t: T }>) => boolean = () => true,
    timeoutMs = 4000,
  ): Promise<Extract<ServerMessage, { t: T }>> => {
    const end = Date.now() + timeoutMs
    for (;;) {
      const at = inbox.findIndex((m) => m.t === kind && match(m as Extract<ServerMessage, { t: T }>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Extract<ServerMessage, { t: T }>
      if (Date.now() > end) throw new Error(`${name}: timed out waiting for ${kind}`)
      await new Promise<void>((resolve) => {
        wake = resolve
        setTimeout(resolve, 20)
      })
    }
  }
  const send = (message: ClientMessage): void => socket.send(JSON.stringify(message))
  const challenge = await next('challenge')
  const account = await mintLocalPass(port, name, { pair })
  const signature = b64(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(challenge.nonce)),
  )
  send({ t: 'hello', protocol: PROTOCOL, key, signature, name, ...(account ? { account } : {}), ...(admin ? { admin } : {}) })
  const welcome = await next('welcome')
  return {
    id: welcome.me,
    upload: welcome.upload!,
    socket,
    send,
    next,
    close() {
      socket.close()
    },
  }
}

test('Place opt-in Encrypted Private Channel: X-Wing E2EE messaging, encrypted attachment, outsider blocked, anti-downgrade, and zero plaintext in rooftop.db', async () => {
  await initWasm()
  const dir = folder()
  const server = start({ legacyRoomKeys: true, port: 0, data: dir, quiet: true, reconcileEvery: 0 })
  const origin = `http://localhost:${server.port}`

  server.store.setSetting('admin_key', 'test-admin-key')
  const alice = await connectPlace(server.port, 'Alice', 'test-admin-key') // place owner
  const bob = await connectPlace(server.port, 'Bob')
  const outsider = await connectPlace(server.port, 'Outsider')

  try {
    // 1. Refuses encrypted=true on a public (non-closed) channel and on a voice channel
    alice.send({ t: 'channel', op: 'create', name: 'bad-pub', kind: 'text', encrypted: true })
    expect((await alice.next('error')).code).toBe('bad')
    alice.send({ t: 'channel', op: 'create', name: 'bad-voice', kind: 'voice', closed: true, encrypted: true })
    expect((await alice.next('error')).code).toBe('bad')

    // 2. Create opt-in Encrypted Private Text Channel (`closed: true, encrypted: true`) & admit Bob
    alice.send({ t: 'channel', op: 'create', name: 'vault-ops', kind: 'text', closed: true, encrypted: true })
    const chList = await alice.next('channels', (m) => m.channels.some((c) => c.name === 'vault-ops'))
    const secretCh = chList.channels.find((c) => c.name === 'vault-ops')!
    expect(secretCh.encrypted).toBe(true)
    expect(secretCh.access).toBe('key')

    // Cannot downgrade an encrypted channel to public `all`
    alice.send({ t: 'roomcfg', channel: secretCh.id, closed: false })
    expect((await alice.next('error')).code).toBe('forbidden')

    // Grant Bob access
    alice.send({ t: 'roomcfg', channel: secretCh.id, grant: bob.id })
    await bob.next('channels', (m) => m.channels.some((c) => c.id === secretCh.id && c.encrypted === true))

    // 3. Plaintext messages MUST be rejected on encrypted channels
    alice.send({ t: 'say', channel: secretCh.id, text: 'plaintext leak attempt', nonce: 'n-plain' })
    expect((await alice.next('error', (e) => e.nonce === 'n-plain')).code).toBe('bad')

    // 4. Both Alice and Bob publish X-Wing MLS devices on the Place server
    const aliceDev = 'dev-alice-ch'
    const bobDev = 'dev-bob-ch'
    const aliceClient = new wasm.WasmMessagingMlsClient(alice.id, aliceDev)
    const bobClient = new wasm.WasmMessagingMlsClient(bob.id, bobDev)

    alice.send({
      t: 'e2ee',
      op: 'publish_device',
      deviceId: aliceDev,
      identityPub: aliceClient.identityPubB64,
      keyPackages: JSON.parse(aliceClient.generateKeyPackagesJson(4)),
    })
    expect((await alice.next('e2ee', (m) => m.op === 'device_published')).op).toBe('device_published')

    bob.send({
      t: 'e2ee',
      op: 'publish_device',
      deviceId: bobDev,
      identityPub: bobClient.identityPubB64,
      keyPackages: JSON.parse(bobClient.generateKeyPackagesJson(4)),
    })
    expect((await bob.next('e2ee', (m) => m.op === 'device_published')).op).toBe('device_published')

    // 5. Outsider CANNOT fetch devices or inject commits for the encrypted private channel
    const scope = channelMlsScope(origin, secretCh.id)
    outsider.send({ t: 'e2ee', op: 'fetch_devices', scope, target: secretCh.id })
    const outErr = await outsider.next('e2ee', (m) => m.op === 'e2ee_error')
    expect(outErr.op === 'e2ee_error' && outErr.code).toBe('unauthorized')

    // 6. Alice fetches authorized devices, bootstraps X-Wing MLS group, and commits Welcome to Bob
    alice.send({ t: 'e2ee', op: 'fetch_devices', scope, target: secretCh.id })
    const devResp = await alice.next('e2ee', (m) => m.op === 'devices')
    expect(devResp.op).toBe('devices')
    if (devResp.op !== 'devices') throw new Error('expected devices')
    const bobBundle = devResp.devices.find((d) => d.ownerId === bob.id && d.deviceId === bobDev)!
    expect(bobBundle.keyPackage).toBeTruthy()

    aliceClient.createGroupJson(scope)
    const staged = JSON.parse(
      aliceClient.stageSyncDevicesJson(
        scope,
        JSON.stringify([{ account_id: bob.id, device_id: bobDev, key_package: bobBundle.keyPackage!, expected_identity_pub: bobBundle.identityPub }]),
        '[]',
      ),
    ) as {
      commit: { expected_epoch: number; commit_b64: string; welcome_b64: string | null; added_credentials: string[] }
    }
    expect(staged.commit).toBeTruthy()
    alice.send({
      t: 'e2ee',
      op: 'commit',
      scope,
      target: secretCh.id,
      expectedEpoch: staged.commit.expected_epoch,
      commit: staged.commit.commit_b64,
      welcome: staged.commit.welcome_b64!,
      addedCredentials: staged.commit.added_credentials,
      isBootstrap: true,
    })
    await alice.next('e2ee', (m) => m.op === 'commit_ack')
    aliceClient.commitConfirmedJson(scope)

    const bobWelcome = await bob.next('e2ee', (m) => m.op === 'welcome')
    if (bobWelcome.op !== 'welcome') throw new Error('expected welcome')
    bobClient.joinFromWelcomeVerifiedJson(
      scope,
      bobWelcome.welcome,
      JSON.stringify({ [aliceClient.ownCredential]: aliceClient.identityPubB64 }),
    )
    const aliceSnap = JSON.parse(aliceClient.snapshotJson(scope)) as { safety_code: string }
    const bobSnap = JSON.parse(bobClient.snapshotJson(scope)) as { safety_code: string }
    expect(aliceSnap.safety_code).toBe(bobSnap.safety_code)
    expect(aliceSnap.safety_code).toMatch(/^\d{5} \d{5} \d{5} \d{5} \d{5} \d{5}$/)

    // 7. Alice encrypts an attachment client-side, uploads as opaque `?encrypted=1` blob, and sends E2EE message
    const secretFileBytes = new TextEncoder().encode('TOP_SECRET_BLUEPRINT_2027')
    const encFile = wasm.encryptAttachment(secretFileBytes)
    const ctBytes = encFile.ciphertext
    const encMeta = JSON.parse(encFile.metaJson) as { key_b64: string; iv_b64: string; sha256_hex: string }
    encFile.free()
    const upRes = await fetch(`${origin}/api/files?encrypted=1`, {
      method: 'POST',
      headers: { authorization: `Bearer ${alice.upload}` },
      body: ctBytes,
    })
    expect(upRes.status).toBe(200)
    const upMeta = (await upRes.json()) as { id: string; type: string; encrypted: boolean; size: number }
    expect(upMeta.encrypted).toBe(true)
    expect(upMeta.type).toBe('application/octet-stream')

    const secretText = 'OP_XWING_CHANNEL_PAYLOAD_9911'
    const payload: E2eeDecryptedMessage = {
      v: 1,
      text: secretText,
      attachments: [
        {
          id: upMeta.id,
          key_b64: encMeta.key_b64,
          iv_b64: encMeta.iv_b64,
          sha256_hex: encMeta.sha256_hex,
          name: 'secret-blueprint.txt',
          mime: 'text/plain',
          size: secretFileBytes.length,
        },
      ],
    }
    const envelope = JSON.parse(
      aliceClient.encryptMessageJson(scope, JSON.stringify(payload)),
    ) as EncryptedMessageEnvelope

    alice.send({ t: 'say', channel: secretCh.id, text: '', files: [upMeta.id], e2ee: envelope, nonce: 'n-e2ee-1' })
    const bobMsg = await bob.next('message', (m) => m.message.channel === secretCh.id)
    expect(bobMsg.message.text).toBe('')
    expect(bobMsg.message.e2ee).toEqual(envelope)
    expect(bobMsg.message.files?.[0]?.encrypted).toBe(true)

    const decRaw = bobClient.decryptMessage(scope, alice.id, JSON.stringify(bobMsg.message.e2ee))
    const dec = JSON.parse(decRaw) as E2eeDecryptedMessage
    expect(dec.text).toBe(secretText)
    expect(dec.attachments?.[0]?.name).toBe('secret-blueprint.txt')

    // Bob downloads opaque blob and decrypts with AES-256-GCM + SHA-256 verification
    const dlRes = await fetch(`${origin}/files/${upMeta.id}`)
    expect(dlRes.status).toBe(200)
    const dlBytes = new Uint8Array(await dlRes.arrayBuffer())
    const plainBytes = wasm.decryptAttachment(
      dlBytes,
      dec.attachments![0]!.key_b64,
      dec.attachments![0]!.iv_b64,
      dec.attachments![0]!.sha256_hex,
    )
    expect(new TextDecoder().decode(plainBytes)).toBe('TOP_SECRET_BLUEPRINT_2027')

    // 8. Anti-downgrade on edit: plaintext edit refused, E2EE edit succeeds
    alice.send({ t: 'edit', message: bobMsg.message.id, text: 'downgrade plaintext' })
    expect((await alice.next('error')).code).toBe('bad')

    const editedText = 'OP_XWING_EDITED_2027'
    const editEnv = JSON.parse(
      aliceClient.encryptMessageJson(scope, JSON.stringify({ v: 1, text: editedText } satisfies E2eeDecryptedMessage)),
    ) as EncryptedMessageEnvelope
    alice.send({ t: 'edit', message: bobMsg.message.id, text: '', e2ee: editEnv })
    const editedEvt = await bob.next('edited', (m) => m.message.id === bobMsg.message.id)
    expect(editedEvt.message.text).toBe('')
    const decEdit = JSON.parse(
      bobClient.decryptMessage(scope, alice.id, JSON.stringify(editedEvt.message.e2ee)),
    ) as E2eeDecryptedMessage
    expect(decEdit.text).toBe(editedText)

    // 9. Server-side search skips E2EE messages
    bob.send({ t: 'search', q: 'OP_XWING' })
    const found = await bob.next('found')
    expect(found.messages).toEqual([])

    // 10. Forensic check of SQLite `rooftop.db` — ZERO plaintext or filenames anywhere on disk!
    const inspectDb = new Database(join(dir, 'rooftop.db'), { readonly: true })
    const rows = inspectDb.query('SELECT text, search_meta, e2ee, files FROM messages WHERE channel = ?').all(secretCh.id) as {
      text: string
      search_meta: string
      e2ee: string | null
      files: string | null
    }[]
    expect(rows.length).toBe(1)
    expect(rows[0]!.text).toBe('')
    expect(rows[0]!.search_meta).toBe('')
    expect(rows[0]!.e2ee).toBeTruthy()
    expect(rows[0]!.e2ee!).not.toContain('OP_XWING')
    expect(rows[0]!.files!).not.toContain('secret-blueprint.txt')
    const ftsRows = inspectDb.query("SELECT * FROM messages_fts WHERE messages_fts MATCH 'OP_XWING'").all()
    expect(ftsRows).toEqual([])
    const ftsFileRows = inspectDb.query("SELECT * FROM messages_fts WHERE messages_fts MATCH '\"blueprint\"*'").all()
    expect(ftsFileRows).toEqual([])
    inspectDb.close()

    // 10b. Revoking Bob's channel key cleans his welcomes and notifies Alice with `device_revoked` to evict him from MLS
    alice.send({ t: 'roomcfg', channel: secretCh.id, revoke: bob.id })
    const revokedEvt = await alice.next('e2ee', (m) => m.op === 'device_revoked')
    expect(revokedEvt).toMatchObject({ op: 'device_revoked', ownerId: bob.id, deviceId: '*', scope })

    // 11. Deleting the encrypted channel clears its MLS group & events cleanly
    alice.send({ t: 'channel', op: 'delete', id: secretCh.id })
    await alice.next('channels', (m) => !m.channels.some((c) => c.id === secretCh.id))
    const inspectDb2 = new Database(join(dir, 'rooftop.db'), { readonly: true })
    expect(inspectDb2.query('SELECT COUNT(*) AS n FROM e2ee_groups WHERE scope = ?').get(scope)).toEqual({ n: 0 })
    expect(inspectDb2.query('SELECT COUNT(*) AS n FROM e2ee_mls_events WHERE scope = ?').get(scope)).toEqual({ n: 0 })
    inspectDb2.close()
  } finally {
    alice.close()
    bob.close()
    outsider.close()
    server.stop()
  }
})
