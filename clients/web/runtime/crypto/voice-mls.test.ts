import { describe, expect, test } from 'bun:test'
import { voiceMlsScope, type MlsClientOp, type VoiceE2eeState } from '../../../../shared/mls'
import { openMlsDeliveryService } from '../../../../server/calls/mls-ds'
import {
  createLiveKitSFrameKeyProvider,
  ensureVoiceCryptoWasm,
  VoiceMlsController,
  type VoiceEpochSnapshot,
} from './voice-mls'
import { isRawHkdfKeyEnvelope, safeWorkerPostMessage, wrapSFrameWorkerOnMessage } from './sframe-key-wire'
import { WasmVoiceMlsSession } from './wasm/rooftop_crypto'

describe('WASM OpenMLS X-Wing (ML-KEM-768 + X25519) + Server MLS Delivery Service end-to-end', () => {
  test('3 browser/WASM peers converge through untrusted server DS with matching privacy codes, per-sender keys, PCS eviction, and ghost-peer warning', async () => {
    const scope = voiceMlsScope('https://hub.rooftop.gg', 'hub.lounge')
    const roomKey = 'ch-lounge'
    const controllers = new Map<string, VoiceMlsController>()
    const snapshots = new Map<string, VoiceEpochSnapshot[]>()
    const states = new Map<string, VoiceE2eeState>()
    const errors: string[] = []

    const ds = openMlsDeliveryService({
      send(_rk, memberId, op) {
        // Async microtask delivery mirrors real WebSocket framing order.
        queueMicrotask(() => {
          controllers.get(memberId)?.handleServerOp(op)
        })
      },
    })

    const spawnPeer = async (id: string) => {
      const snaps: VoiceEpochSnapshot[] = []
      snapshots.set(id, snaps)
      const ctrl = new VoiceMlsController(id, scope, {
        send(op: MlsClientOp) {
          ds.handle(roomKey, id, op)
        },
        onEpochKeys(snap) {
          snaps.push(snap)
        },
        onStateChange(st) {
          states.set(id, st)
        },
        onError(reason) {
          errors.push(`${id}:${reason}`)
        },
      })
      controllers.set(id, ctrl)
      ds.seatEntered(roomKey, id)
      await ctrl.start()
      return ctrl
    }

    const flush = async () => {
      for (let i = 0; i < 8; i += 1) await Promise.resolve()
    }

    try {
      // 1. Alice joins solo -> immediate epoch 0 X-Wing E2EE
      const alice = await spawnPeer('m-alice')
      await flush()
      expect(alice.currentSnapshot?.epoch).toBe(0)
      expect(alice.currentSnapshot?.members).toEqual(['m-alice'])
      expect(states.get('m-alice')?.status).toBe('active')

      // 2. Bob and Carol join concurrently -> single or sequential commits converge all 3 peers cleanly
      const bob = await spawnPeer('m-bob')
      const carol = await spawnPeer('m-carol')
      await flush()

      const aSnap = alice.currentSnapshot!
      const bSnap = bob.currentSnapshot!
      const cSnap = carol.currentSnapshot!
      expect(aSnap.epoch).toBeGreaterThanOrEqual(1)
      expect(aSnap).toEqual(bSnap)
      expect(bSnap).toEqual(cSnap)
      expect(aSnap.members).toEqual(['m-alice', 'm-bob', 'm-carol'])
      expect(aSnap.privacy_code).toMatch(/^\d{5} \d{5} \d{5} \d{5} \d{5} \d{5}$/)
      expect(aSnap.sender_keys.map((k) => k.identity)).toEqual(['m-alice', 'm-bob', 'm-carol'])
      expect(new Set(aSnap.sender_keys.map((k) => k.key_b64)).size).toBe(3)

      // 3. Ghost-peer injection by malicious SFU triggers immediate 'warning' (ghost_peer)
      bob.setLivePeers(['m-alice', 'm-bob', 'm-carol', 'm-ghost-sfu-spy'])
      expect(states.get('m-bob')?.status).toBe('warning')
      expect(states.get('m-bob')?.warningReason).toBe('ghost_peer')
      expect(states.get('m-bob')?.unverifiedPeers).toEqual(['m-ghost-sfu-spy'])

      // Clearing ghost restores verified 'active' state
      bob.setLivePeers(['m-alice', 'm-bob', 'm-carol'])
      expect(states.get('m-bob')?.status).toBe('active')

      // 4. Committer Alice leaves -> Bob takes over, evicts Alice, rotates all sender keys (PCS)
      const epochBeforeLeave = bSnap.epoch
      const bobKeyBeforeLeave = bSnap.sender_keys.find((k) => k.identity === 'm-bob')!.key_b64
      alice.dispose()
      controllers.delete('m-alice')
      ds.seatLeft(roomKey, 'm-alice')
      await flush()

      expect(bob.currentSnapshot?.epoch).toBe(epochBeforeLeave + 1)
      expect(bob.currentSnapshot).toEqual(carol.currentSnapshot)
      expect(bob.currentSnapshot?.members).toEqual(['m-bob', 'm-carol'])
      const bobKeyAfterLeave = bob.currentSnapshot!.sender_keys.find((k) => k.identity === 'm-bob')!.key_b64
      expect(bobKeyAfterLeave).not.toBe(bobKeyBeforeLeave)
      expect(errors).toEqual([])
    } finally {
      for (const ctrl of controllers.values()) ctrl.dispose()
    }
  })

  test('the handshake report tells the cause and coarse sizes, never an id nor a key', async () => {
    const sent: MlsClientOp[] = []
    const ctrl = new VoiceMlsController('m-secret', 'scope', { send(op) { sent.push(op) }, onEpochKeys() {}, onStateChange() {} })
    try {
      await ctrl.start()
      const state = { op: 'state', suite: 'mls-xwing-sframe-v1', epoch: 3, committer: 'm-boss', inGroup: ['m-boss', 'm-b', 'm-c'], pending: [], pendingRemoves: [], legacyPeers: [] } as const
      ctrl.handleServerOp({ ...state, inGroup: [...state.inGroup], pending: [], pendingRemoves: [], legacyPeers: [] })
      ctrl.handleServerOp({ op: 'rejected', reason: 'invalid_key_package' })
      expect(sent.map((op) => op.op)).toEqual(['join', 'rekey'])
      expect(ctrl.handshakeReport).toBe('last=mls_key_package_rejected wasm=yes seen=yes committer=no rekeys=1 group=2-4 pending=0')
    } finally { ctrl.dispose() }
  })

  test('a KeyPackage announced twice while its commit is in flight is not committed again', async () => {
    const roomKey = 'ch-twice'
    const scope = voiceMlsScope('https://hub.rooftop.gg', 'hub.twice')
    const controllers = new Map<string, VoiceMlsController>()
    const commits: string[] = []
    const ds = openMlsDeliveryService({
      send(_rk, id, op) {
        for (let i = 0; i < (op.op === 'pending' ? 2 : 1); i += 1) queueMicrotask(() => controllers.get(id)?.handleServerOp(op))
      },
    })
    const join = async (id: string) => {
      const ctrl = new VoiceMlsController(id, scope, {
        send(op) {
          if (op.op === 'commit' && commits.push(id) > 20) return
          queueMicrotask(() => { ds.handle(roomKey, id, op) })
        },
        onEpochKeys() {},
        onStateChange() {},
      })
      controllers.set(id, ctrl)
      ds.seatEntered(roomKey, id)
      await ctrl.start()
      for (let i = 0; i < 60; i += 1) await Promise.resolve()
      return ctrl
    }
    try {
      await join('m-alice')
      await join('m-bob')
      const carol = await join('m-carol')
      expect(carol.currentSnapshot?.members).toEqual(['m-alice', 'm-bob', 'm-carol'])
      expect(commits).toEqual(['m-alice', 'm-alice'])
    } finally {
      for (const ctrl of controllers.values()) ctrl.dispose()
    }
  })

  test('rejects impersonated BasicCredential KeyPackage without evicting victim and installs LiveKit HKDF SFrame keys', async () => {
    await ensureVoiceCryptoWasm()
    const scope = voiceMlsScope('https://hub.rooftop.gg', 'hub.raid')
    const roomKey = 'ch-raid'
    const controllers = new Map<string, VoiceMlsController>()
    const ds = openMlsDeliveryService({
      send(_rk, memberId, op) {
        queueMicrotask(() => {
          controllers.get(memberId)?.handleServerOp(op)
        })
      },
    })

    const flush = async () => {
      for (let i = 0; i < 8; i += 1) await Promise.resolve()
    }

    const alice = new VoiceMlsController('m-alice', scope, {
      send(op) { ds.handle(roomKey, 'm-alice', op) },
      onEpochKeys() {},
      onStateChange() {},
    })
    const bob = new VoiceMlsController('m-bob', scope, {
      send(op) { ds.handle(roomKey, 'm-bob', op) },
      onEpochKeys() {},
      onStateChange() {},
    })
    controllers.set('m-alice', alice)
    controllers.set('m-bob', bob)

    const eveForgingBob = new WasmVoiceMlsSession('m-bob', scope)
    const carol = new VoiceMlsController('m-carol', scope, {
      send(op) { ds.handle(roomKey, 'm-carol', op) },
      onEpochKeys() {},
      onStateChange() {},
    })
    controllers.set('m-carol', carol)

    try {
      ds.seatEntered(roomKey, 'm-alice')
      await alice.start()
      ds.seatEntered(roomKey, 'm-bob')
      await bob.start()
      await flush()
      expect(alice.currentSnapshot?.members).toEqual(['m-alice', 'm-bob'])

      // Malicious peer authenticated as m-eve submits a KeyPackage forged with m-bob's BasicCredential,
      // while honest m-carol joins concurrently.
      ds.seatEntered(roomKey, 'm-eve')
      ds.handle(roomKey, 'm-eve', {
        op: 'join',
        suite: 'mls-xwing-sframe-v1',
        keyPackage: eveForgingBob.keyPackageB64(),
      })
      ds.seatEntered(roomKey, 'm-carol')
      await carol.start()
      await flush()

      // Alice, Bob, and Carol converge cleanly; Bob was NEVER evicted and Eve was NEVER admitted!
      expect(alice.currentSnapshot).toEqual(bob.currentSnapshot)
      expect(bob.currentSnapshot).toEqual(carol.currentSnapshot)
      expect(alice.currentSnapshot?.members).toEqual(['m-alice', 'm-bob', 'm-carol'])

      // Verify LiveKit SFrame HKDF key provider installs distinct per-sender HKDF CryptoKeys at epoch % 16.
      const kit = await import('livekit-client')
      const provider = await createLiveKitSFrameKeyProvider(kit)
      const installed = new Map<string, { key: CryptoKey; keyIndex?: number; setCurrent: boolean }>()
      provider.on('setKey', (keyInfo: { key: CryptoKey; participantIdentity?: string; keyIndex?: number }, setCurrent: boolean) => {
        if (keyInfo.participantIdentity) {
          installed.set(keyInfo.participantIdentity, {
            key: keyInfo.key,
            keyIndex: keyInfo.keyIndex,
            setCurrent,
          })
        }
      })
      const snap = alice.currentSnapshot!
      await provider.applyEpochKeys(snap)
      expect([...installed.keys()].sort()).toEqual(['m-alice', 'm-bob', 'm-carol'])
      expect(installed.get('m-alice')?.key.algorithm.name).toBe('HKDF')
      expect(installed.get('m-bob')?.key.algorithm.name).toBe('HKDF')
      expect(installed.get('m-alice')?.keyIndex).toBe(snap.key_index)
      expect(installed.get('m-alice')?.setCurrent).toBe(true)
      expect(installed.get('m-alice')?.key).not.toBe(installed.get('m-bob')?.key)
      expect(provider.getKeys().length).toBe(3)
      expect(provider.getLatestManuallySetKeyIndex()).toBe(snap.key_index)

      // Verify Safari/iOS WebKit raw wire format produces structured-cloneable envelopes and
      // `wrapSFrameWorkerOnMessage` imports HKDF CryptoKeys inside the worker in strict FIFO order.
      const rawProvider = await createLiveKitSFrameKeyProvider(kit, { wireFormat: 'raw' })
      const wireMessages: Array<{ kind: string; data: { participantIdentity?: string; key: unknown; keyIndex?: number } }> = []
      rawProvider.on('setKey', (keyInfo: { key: unknown; participantIdentity?: string; keyIndex?: number }) => {
        expect(isRawHkdfKeyEnvelope(keyInfo.key)).toBe(true)
        // Must survive WebKit/standard `structuredClone` without throwing DataCloneError.
        const cloned = structuredClone(keyInfo)
        wireMessages.push({
          kind: 'setKey',
          data: { participantIdentity: cloned.participantIdentity, key: cloned.key, keyIndex: cloned.keyIndex },
        })
      })
      await rawProvider.applyEpochKeys(snap)
      expect(wireMessages.length).toBe(3)

      const workerEvents: Array<{ kind: string; id?: string; algo?: string }> = []
      const wrapped = wrapSFrameWorkerOnMessage((ev) => {
        const msg = ev.data as { kind: string; data?: { participantIdentity?: string; key?: CryptoKey } }
        workerEvents.push({
          kind: msg.kind,
          id: msg.data?.participantIdentity,
          algo: msg.data?.key?.algorithm?.name,
        })
      })
      for (const msg of wireMessages) {
        wrapped({ data: msg } as MessageEvent)
      }
      wrapped({ data: { kind: 'enable', data: { enabled: true } } } as MessageEvent)
      await new Promise((r) => setTimeout(r, 20))
      expect(workerEvents.map((e) => e.kind)).toEqual(['setKey', 'setKey', 'setKey', 'enable'])
      expect(workerEvents.slice(0, 3).every((e) => e.algo === 'HKDF')).toBe(true)

      // `wrapSFrameWorkerOnMessage` surfaces import errors via `onError` without breaking subsequent FIFO messages.
      const importErrors: unknown[] = []
      const postErrorEvents: string[] = []
      const wrappedWithError = wrapSFrameWorkerOnMessage(
        (ev) => { postErrorEvents.push((ev.data as { kind: string }).kind) },
        () => Promise.reject(new Error('bad_key_bytes')),
        (err) => { importErrors.push(err) },
      )
      wrappedWithError({ data: wireMessages[0] } as MessageEvent)
      wrappedWithError({ data: { kind: 'enable', data: { enabled: true } } } as MessageEvent)
      await new Promise((r) => setTimeout(r, 20))
      expect(importErrors.length).toBe(1)
      expect((importErrors[0] as Error).message).toBe('bad_key_bytes')
      expect(postErrorEvents).toEqual(['enable'])

      // `safeWorkerPostMessage` strips non-cloneable HKDF CryptoKey on `ratchetKey` fallback.
      const posted: unknown[] = []
      const safePost = safeWorkerPostMessage((msg: unknown) => {
        const m = msg as { data?: { ratchetResult?: { cryptoKey?: unknown } } }
        if (m.data?.ratchetResult && 'cryptoKey' in m.data.ratchetResult) {
          throw new DOMException('The object can not be cloned.', 'DataCloneError')
        }
        posted.push(msg)
      })
      const chainKey = new ArrayBuffer(32)
      safePost({ kind: 'ratchetKey', data: { participantIdentity: 'm-alice', keyIndex: 0, ratchetResult: { chainKey, cryptoKey: {} } } })
      expect(posted).toEqual([{ kind: 'ratchetKey', data: { participantIdentity: 'm-alice', keyIndex: 0, ratchetResult: { chainKey } } }])
      rawProvider.dispose()

      // dispose() emits terminal 'off' state cleanly (zero lingering E2EE shield/code)
      let lastAliceState: VoiceE2eeState | null = null
      const aliceProbe = new VoiceMlsController('m-probe', scope, {
        send() {},
        onEpochKeys() {},
        onStateChange(st) { lastAliceState = st },
      })
      await aliceProbe.start()
      expect((lastAliceState as VoiceE2eeState | null)?.status).toBe('negotiating')
      aliceProbe.dispose()
      expect((lastAliceState as VoiceE2eeState | null)?.status).toBe('off')
    } finally {
      alice.dispose()
      bob.dispose()
      carol.dispose()
      eveForgingBob.free()
    }
  })
})
