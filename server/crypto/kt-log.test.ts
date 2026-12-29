import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureVoiceCryptoWasm } from '../../clients/web/runtime/crypto/voice-mls'
import { verifyKtProofBundleJson, verifyKtSthJson } from '../../clients/web/runtime/crypto/wasm/rooftop_crypto'
import { initE2eeTables } from './e2ee-store'
import { openKtLog } from './kt-log'

test('Server SQLite KT log interoperates byte-for-byte with Rust WASM RFC 6962 & Ed25519 verifier', async () => {
  await ensureVoiceCryptoWasm()
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-kt-'))
  try {
    const db = new Database(join(dir, 'home.db'))
    initE2eeTables(db, true)
    const keyPath = join(dir, 'home.kt.key')
    const origin = 'https://new.rooftop.gg'
    const log = openKtLog({ db, origin, keyPath })

    // Key file persisted outside SQLite with strict 0600 permissions on Unix.
    if (process.platform !== 'win32') {
      expect(statSync(keyPath).mode & 0o777).toBe(0o600)
    }

    // Empty tree STH verifies cleanly.
    const sth0 = log.signSth()
    expect(sth0.treeSize).toBe(0)
    expect(verifyKtSthJson(origin, JSON.stringify(sth0))).toBe(sth0.rootHashHex)

    // Append publish events for Alice and Bob, then verify first checkpoint.
    db.transaction(() => {
      log.appendLeafInTx({ ownerId: 'acc-alice', deviceId: 'dev-a1', event: 'publish', identityPub: 'PUB_A1', ts: 1000 })
      log.appendLeafInTx({ ownerId: 'acc-bob', deviceId: 'dev-b1', event: 'publish', identityPub: 'PUB_B1', ts: 2000 })
    })()

    const proof1 = log.buildOwnerProof('acc-alice')
    const verified1 = JSON.parse(
      verifyKtProofBundleJson(origin, 'acc-alice', JSON.stringify(proof1), undefined),
    ) as {
      checkpoint: { ktPubB64: string; treeSize: number; rootHashHex: string }
      activeDevices: Record<string, string>
      consistencyVerified: boolean
    }
    expect(verified1.checkpoint.treeSize).toBe(2)
    expect(verified1.activeDevices).toEqual({ 'dev-a1': 'PUB_A1' })

    // Append rotation + second device + revocation across multiple leaves, then verify consistency proof from treeSize=2 -> 5!
    db.transaction(() => {
      log.appendLeafInTx({ ownerId: 'acc-alice', deviceId: 'dev-a2', event: 'publish', identityPub: 'PUB_A2', ts: 3000 })
      log.appendLeafInTx({ ownerId: 'acc-bob', deviceId: 'dev-b2', event: 'publish', identityPub: 'PUB_B2', ts: 4000 })
      log.appendLeafInTx({ ownerId: 'acc-alice', deviceId: 'dev-a1', event: 'revoke', identityPub: '', ts: 5000 })
    })()

    const proof2 = log.buildOwnerProof('acc-alice', verified1.checkpoint.treeSize)
    const verified2 = JSON.parse(
      verifyKtProofBundleJson(origin, 'acc-alice', JSON.stringify(proof2), JSON.stringify(verified1.checkpoint)),
    ) as {
      checkpoint: { ktPubB64: string; treeSize: number; rootHashHex: string }
      activeDevices: Record<string, string>
      consistencyVerified: boolean
    }
    expect(verified2.checkpoint.treeSize).toBe(5)
    expect(verified2.consistencyVerified).toBe(true)
    expect(verified2.activeDevices).toEqual({ 'dev-a2': 'PUB_A2' })

    // Rollback (presenting treeSize=2 after pinning treeSize=5) MUST be rejected by Rust WASM verifier!
    expect(() =>
      verifyKtProofBundleJson(origin, 'acc-alice', JSON.stringify(proof1), JSON.stringify(verified2.checkpoint)),
    ).toThrow()

    // Equivocation (tampering a historical root hash in pinned checkpoint) MUST be rejected!
    const forkedCheckpoint = {
      ...verified1.checkpoint,
      rootHashHex: 'ff' + verified1.checkpoint.rootHashHex.slice(2),
    }
    expect(() =>
      verifyKtProofBundleJson(origin, 'acc-alice', JSON.stringify(proof2), JSON.stringify(forkedCheckpoint)),
    ).toThrow()

    // Public consistency endpoint payload verifies across the exact same range.
    const pubCons = log.buildConsistencyProof(2, 5)
    expect(pubCons).not.toBeNull()
    expect(pubCons!.proof.length).toBeGreaterThan(0)
    expect(verifyKtSthJson(origin, JSON.stringify(pubCons!.sth))).toBe(pubCons!.sth.rootHashHex)

    // Reopening from disk preserves identical Ed25519 KT public key and full tree history.
    const reopened = openKtLog({ db, origin, keyPath })
    expect(reopened.ktPubB64).toBe(log.ktPubB64)
    expect(reopened.signSth().rootHashHex).toBe(verified2.checkpoint.rootHashHex)

    // Beyond 512 owner leaves, buildOwnerProof MUST still include the latest key for every device (never oldest-512 truncation).
    db.transaction(() => {
      for (let i = 0; i < 530; i += 1) {
        log.appendLeafInTx({
          ownerId: 'acc-alice',
          deviceId: 'dev-a2',
          event: 'publish',
          identityPub: `PUB_A2_ROT_${i}`,
          ts: 10_000 + i,
        })
      }
      log.appendLeafInTx({
        ownerId: 'acc-alice',
        deviceId: 'dev-a3',
        event: 'publish',
        identityPub: 'PUB_A3_LATEST',
        ts: 99_999,
      })
    })()
    const proofMany = reopened.buildOwnerProof('acc-alice', verified2.checkpoint.treeSize)
    const verifiedMany = JSON.parse(
      verifyKtProofBundleJson(origin, 'acc-alice', JSON.stringify(proofMany), JSON.stringify(verified2.checkpoint)),
    ) as {
      checkpoint: { ktPubB64: string; treeSize: number; rootHashHex: string }
      activeDevices: Record<string, string>
      consistencyVerified: boolean
    }
    expect(verifiedMany.consistencyVerified).toBe(true)
    expect(verifiedMany.activeDevices['dev-a2']).toBe('PUB_A2_ROT_529')
    expect(verifiedMany.activeDevices['dev-a3']).toBe('PUB_A3_LATEST')
    expect(verifiedMany.activeDevices['dev-a1']).toBeUndefined()

    // Subtree-cached proof scaling: 10,000 leaves + 512 inclusion proofs completes in milliseconds.
    db.transaction(() => {
      for (let i = 0; i < 10_000; i += 1) {
        reopened.appendLeafInTx({
          ownerId: 'acc-scale',
          deviceId: `dev-s-${i % 600}`,
          event: 'publish',
          identityPub: `PUB_SCALE_${i}`,
          ts: 100_000 + i,
        })
      }
    })()
    reopened.signSth()
    const t0 = performance.now()
    const bigProof = reopened.buildOwnerProof('acc-scale')
    const elapsedMs = performance.now() - t0
    expect(bigProof.leaves.length).toBe(512)
    expect(elapsedMs).toBeLessThan(250)
    const verifiedBig = JSON.parse(
      verifyKtProofBundleJson(origin, 'acc-scale', JSON.stringify(bigProof), undefined),
    ) as { checkpoint: { treeSize: number } }
    expect(verifiedBig.checkpoint.treeSize).toBe(10_536)

    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
