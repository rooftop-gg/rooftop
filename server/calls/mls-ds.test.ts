import { describe, expect, test } from 'bun:test'
import { VOICE_MLS_SUITE, voiceMlsScope, type MlsServerOp } from '../../shared/mls'
import { isValidVoiceMlsCommitFrame, openMlsDeliveryService } from './mls-ds'

const FAKE_KP = (tag: string) => Buffer.from(`key-package-xwing-${tag}-0123456789`).toString('base64')
const FAKE_COMMIT = (tag: string, epoch = 0, scope = 'rooftop-voice-v1:test:room') => {
  const gid = Buffer.from(scope, 'utf8')
  const hdr = Buffer.alloc(4 + 1 + gid.length + 8 + 1)
  hdr.writeUInt16BE(0x0001, 0) // ProtocolVersion::mls10
  hdr.writeUInt16BE(0x0002, 2) // WireFormat::mls_private_message
  hdr[4] = gid.length // 1-byte TLS varint (< 64)
  gid.copy(hdr, 5)
  hdr.writeBigUInt64BE(BigInt(epoch), 5 + gid.length)
  hdr[5 + gid.length + 8] = 0x03 // ContentType::commit
  return Buffer.concat([hdr, Buffer.from(`commit-${tag}-0123456789`)]).toString('base64')
}
const FAKE_WELCOME = (tag: string) => {
  const hdr = Buffer.alloc(4)
  hdr.writeUInt16BE(0x0001, 0) // ProtocolVersion::mls10
  hdr.writeUInt16BE(0x0003, 2) // WireFormat::mls_welcome
  return Buffer.concat([hdr, Buffer.from(`welcome-xwing-${tag}-0123456789`)]).toString('base64')
}

describe('server MLS Delivery Service (untrusted total-order voice E2EE relay)', () => {
  test('bootstraps solo epoch 0, adds peers via strict CAS, broadcasts commits/welcomes, and evicts leavers with committer handoff', () => {
    const inbox = new Map<string, MlsServerOp[]>()
    const take = (id: string): MlsServerOp[] => {
      const items = inbox.get(id) ?? []
      inbox.set(id, [])
      return items
    }
    const ds = openMlsDeliveryService({
      send(_roomKey, memberId, op) {
        const list = inbox.get(memberId) ?? []
        list.push(op)
        inbox.set(memberId, list)
      },
    })

    const room = 'hub.lounge'

    // 1. Alice joins first -> immediately elected epoch-0 committer
    ds.seatEntered(room, 'alice')
    expect(ds.handle(room, 'alice', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('alice') })).toBe(true)
    const aliceInit = take('alice')
    expect(aliceInit.find((m) => m.op === 'state')).toEqual({
      op: 'state',
      suite: VOICE_MLS_SUITE,
      epoch: 0,
      committer: 'alice',
      inGroup: ['alice'],
      pending: [],
      pendingRemoves: [],
      legacyPeers: [],
    })

    // 2. Bob joins -> Alice receives pending KeyPackage; Bob sees Alice as committer
    ds.seatEntered(room, 'bob')
    expect(ds.handle(room, 'bob', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('bob') })).toBe(true)
    expect(take('alice').some((m) => m.op === 'pending' && m.id === 'bob')).toBe(true)
    const bobState = take('bob').find((m) => m.op === 'state')
    expect(bobState).toMatchObject({ op: 'state', epoch: 0, committer: 'alice', inGroup: ['alice'] })

    // 3. Alice commits adding Bob at epoch 0 -> CAS succeeds -> Alice gets commit_ack(1), Bob gets welcome(1)
    expect(
      ds.handle(room, 'alice', {
        op: 'commit',
        epoch: 0,
        commit: FAKE_COMMIT('e1'),
        welcome: FAKE_WELCOME('e1'),
        added: ['bob'],
      }),
    ).toBe(true)
    expect(take('alice')).toEqual([{ op: 'commit_ack', epoch: 1 }])
    expect(take('bob')).toEqual([{ op: 'welcome', epoch: 1, welcome: FAKE_WELCOME('e1'), from: 'alice' }])
    expect(ds.inspect(room)).toEqual({ epoch: 1, committer: 'alice', inGroup: ['alice', 'bob'], pending: [], pendingRemoves: [], legacyPeers: [] })

    // 4. Stale CAS commit (epoch 0 instead of 1) is cleanly rejected with cas_conflict
    expect(ds.handle(room, 'alice', { op: 'commit', epoch: 0, commit: FAKE_COMMIT('stale') })).toBe(true)
    expect(take('alice')).toEqual([{ op: 'cas_conflict', epoch: 1 }])
    expect(take('bob')).toEqual([])

    // 5. Carol joins -> Alice commits epoch 1 -> Bob (existing) receives commit, Carol (new) receives welcome
    ds.seatEntered(room, 'carol')
    ds.handle(room, 'carol', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('carol') })
    take('alice')
    take('bob')
    take('carol')
    expect(
      ds.handle(room, 'alice', {
        op: 'commit',
        epoch: 1,
        commit: FAKE_COMMIT('e2', 1),
        welcome: FAKE_WELCOME('e2'),
        added: ['carol'],
      }),
    ).toBe(true)
    expect(take('alice')).toEqual([{ op: 'commit_ack', epoch: 2 }])
    expect(take('bob')).toEqual([{ op: 'commit', epoch: 2, commit: FAKE_COMMIT('e2', 1), from: 'alice' }])
    expect(take('carol')).toEqual([{ op: 'welcome', epoch: 2, welcome: FAKE_WELCOME('e2'), from: 'alice' }])

    // 6. Committer Alice disconnects -> Bob is deterministically elected committer with pendingRemoves: ['alice']
    ds.seatLeft(room, 'alice')
    const bobHandoff = take('bob').find((m) => m.op === 'state')
    expect(bobHandoff).toMatchObject({
      op: 'state',
      epoch: 2,
      committer: 'bob',
      inGroup: ['bob', 'carol'],
      pendingRemoves: ['alice'],
    })
    expect(take('carol').find((m) => m.op === 'state')).toMatchObject({
      op: 'state',
      epoch: 2,
      committer: 'bob',
      pendingRemoves: [],
    })

    // 7. Bob commits removing Alice -> Carol receives epoch 3 commit, Alice receives nothing
    expect(ds.handle(room, 'bob', { op: 'commit', epoch: 2, commit: FAKE_COMMIT('e3', 2), removed: ['alice'] })).toBe(true)
    expect(take('bob')).toEqual([{ op: 'commit_ack', epoch: 3 }])
    expect(take('carol')).toEqual([{ op: 'commit', epoch: 3, commit: FAKE_COMMIT('e3', 2), from: 'bob' }])
    expect(take('alice')).toEqual([])
  })

  test('rejects garbage, wrong-epoch, non-commit, and malformed-welcome MLS frames without advancing epoch', () => {
    const inbox = new Map<string, MlsServerOp[]>()
    const ds = openMlsDeliveryService({
      send(_roomKey, memberId, op) {
        const list = inbox.get(memberId) ?? []
        list.push(op)
        inbox.set(memberId, list)
      },
    })
    const room = 'hub.validate'
    ds.seatEntered(room, 'alice')
    ds.handle(room, 'alice', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('a') })
    ds.seatEntered(room, 'bob')
    ds.handle(room, 'bob', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('b') })

    // Plain ASCII garbage commit
    expect(ds.handle(room, 'alice', { op: 'commit', epoch: 0, commit: Buffer.from('not-an-mls-commit-frame-00000000').toString('base64'), welcome: FAKE_WELCOME('ok'), added: ['bob'] })).toBe(false)
    // Wrong MLS epoch inside frame header (epoch 7 != room epoch 0)
    expect(ds.handle(room, 'alice', { op: 'commit', epoch: 0, commit: FAKE_COMMIT('wrong-ep', 7), welcome: FAKE_WELCOME('ok'), added: ['bob'] })).toBe(false)
    // Wrong group scope prefix (DM scope instead of voice scope)
    expect(ds.handle(room, 'alice', { op: 'commit', epoch: 0, commit: FAKE_COMMIT('wrong-scope', 0, 'rooftop-dm-v1:alice:bob'), welcome: FAKE_WELCOME('ok'), added: ['bob'] })).toBe(false)
    // Wrong MLS content_type (application 0x01 instead of commit 0x03)
    const appFrame = Buffer.from(FAKE_COMMIT('app', 0), 'base64')
    appFrame[5 + Buffer.byteLength('rooftop-voice-v1:test:room') + 8] = 0x01
    expect(ds.handle(room, 'alice', { op: 'commit', epoch: 0, commit: appFrame.toString('base64'), welcome: FAKE_WELCOME('ok'), added: ['bob'] })).toBe(false)
    // Malformed Welcome header
    expect(ds.handle(room, 'alice', { op: 'commit', epoch: 0, commit: FAKE_COMMIT('good', 0), welcome: Buffer.from('not-a-welcome-frame-0000000').toString('base64'), added: ['bob'] })).toBe(false)
    expect(ds.inspect(room)?.epoch).toBe(0)
    expect(ds.inspect(room)?.inGroup).toEqual(['alice'])
  })

  test('tracks legacy non-E2EE clients explicitly and promotes pending E2EE peers without deadlock when sole committer drops', () => {
    const inbox = new Map<string, MlsServerOp[]>()
    const take = (id: string): MlsServerOp[] => {
      const items = inbox.get(id) ?? []
      inbox.set(id, [])
      return items
    }
    const ds = openMlsDeliveryService({
      send(_roomKey, memberId, op) {
        const list = inbox.get(memberId) ?? []
        list.push(op)
        inbox.set(memberId, list)
      },
    })

    const room = 'call:abcd'
    ds.seatEntered(room, 'alice')
    ds.handle(room, 'alice', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('alice') })
    take('alice')

    // Legacy client enters without sending MLS join -> Alice is explicitly notified of legacyPeers
    ds.seatEntered(room, 'legacy-dave')
    expect(take('alice')).toEqual([{ op: 'legacy_peers', legacyPeers: ['legacy-dave'] }])

    // Bob (E2EE) joins as pending while Alice drops before committing -> Bob is promoted, with nothing to throw away
    ds.seatEntered(room, 'bob')
    ds.handle(room, 'bob', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('bob') })
    take('alice')
    take('bob')

    ds.seatLeft(room, 'alice')
    expect(take('bob')).toEqual([
      {
        op: 'state',
        suite: VOICE_MLS_SUITE,
        epoch: 0,
        committer: 'bob',
        inGroup: ['bob'],
        pending: [],
        pendingRemoves: [],
        legacyPeers: ['legacy-dave'],
      },
    ])

    // Rejects forged commit from non-member or downgrade suite
    expect(ds.handle(room, 'legacy-dave', { op: 'commit', epoch: 0, commit: FAKE_COMMIT('evil') })).toBe(false)
    expect(ds.handle(room, 'legacy-dave', { op: 'join', suite: 'classical-downgrade' as never, keyPackage: FAKE_KP('x') })).toBe(false)
    // Rejects unseated member on non-existent room without leaking a room entry
    expect(ds.handle('ghost-room', 'stranger', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('x') })).toBe(false)
    expect(ds.inspect('ghost-room')).toBeNull()
  })

  test('non-solo committer rekey notifies new committer, queues stale leaf removal, surfaces rejected peers, and resyncs reconnected grace seats', () => {
    const inbox = new Map<string, MlsServerOp[]>()
    const take = (id: string): MlsServerOp[] => {
      const items = inbox.get(id) ?? []
      inbox.set(id, [])
      return items
    }
    const ds = openMlsDeliveryService({
      send(_roomKey, memberId, op) {
        const list = inbox.get(memberId) ?? []
        list.push(op)
        inbox.set(memberId, list)
      },
    })

    const room = 'hub.resync'
    ds.seatEntered(room, 'alice')
    ds.handle(room, 'alice', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('a1') })
    ds.seatEntered(room, 'bob')
    ds.handle(room, 'bob', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('b1') })
    ds.handle(room, 'alice', { op: 'commit', epoch: 0, commit: FAKE_COMMIT('e1'), welcome: FAKE_WELCOME('e1'), added: ['bob'] })
    take('alice')
    take('bob')

    // 1. Committer Alice rekeys while Bob remains -> Bob receives state electing Bob as committer with pendingRemoves: ['alice']!
    expect(ds.handle(room, 'alice', { op: 'rekey', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('a2') })).toBe(true)
    const bobMsgs = take('bob')
    expect(bobMsgs.find((m) => m.op === 'state')).toMatchObject({
      op: 'state',
      committer: 'bob',
      inGroup: ['bob'],
      pendingRemoves: ['alice'],
    })
    expect(bobMsgs.some((m) => m.op === 'pending' && m.id === 'alice')).toBe(true)

    // 2. Bob rejects a bad KeyPackage from Carol without bumping epoch, and replaces Alice (removed + added)
    ds.seatEntered(room, 'carol')
    ds.handle(room, 'carol', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('bad') })
    take('carol')
    expect(ds.handle(room, 'bob', { op: 'reject', rejected: ['carol'] })).toBe(true)
    expect(take('carol')).toEqual([{ op: 'rejected', reason: 'invalid_key_package' }])
    expect(ds.inspect(room)?.pending).not.toContain('carol')
    // Carol can recover cleanly by submitting a fresh valid KeyPackage after rejection
    expect(ds.handle(room, 'carol', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('carol-valid') })).toBe(true)
    expect(ds.inspect(room)?.pending).toContain('carol')
    ds.seatLeft(room, 'carol')
    take('bob')
    expect(ds.inspect(room)?.epoch).toBe(1)

    // Non-committer Alice cannot commit
    expect(ds.handle(room, 'alice', { op: 'commit', epoch: 1, commit: FAKE_COMMIT('rogue', 1) })).toBe(false)

    // Bob atomically replaces Alice's old leaf (`removed: ['alice']`, `added: ['alice']`)
    expect(
      ds.handle(room, 'bob', {
        op: 'commit',
        epoch: 1,
        commit: FAKE_COMMIT('e2', 1),
        welcome: FAKE_WELCOME('e2'),
        removed: ['alice'],
        added: ['alice'],
      }),
    ).toBe(true)

    // 3. Reconnect / device takeover on already-seated Bob (`seatEntered` again) resets Bob cleanly & alerts Alice!
    take('alice')
    take('bob')
    ds.seatEntered(room, 'bob')
    expect(take('bob').some((m) => m.op === 'state' && m.reset === true)).toBe(true)
    expect(take('alice').some((m) => m.op === 'state' && m.committer === 'alice' && m.pendingRemoves.includes('bob'))).toBe(true)
    // Bob re-sending join after reset MUST preserve `pendingRemoves` for Bob's old device leaf!
    ds.handle(room, 'bob', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('b2') })
    expect(ds.inspect(room)?.pendingRemoves).toContain('bob')
    // And if a pending peer departs before being committed, committer receives `left` immediately,
    // AND an already-in-flight commit adding that departed peer queues `pendingRemoves` (no ghost leaf)
    ds.seatEntered(room, 'dave')
    ds.handle(room, 'dave', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('d1') })
    take('alice')
    take('dave')
    ds.seatLeft(room, 'dave')
    expect(take('alice')).toContainEqual({ op: 'left', id: 'dave' })
    expect(
      ds.handle(room, 'alice', {
        op: 'commit',
        epoch: 2,
        commit: FAKE_COMMIT('e3-race', 2),
        welcome: FAKE_WELCOME('e3-race'),
        added: ['dave'],
      }),
    ).toBe(true)
    expect(ds.inspect(room)?.pendingRemoves).toContain('dave')
    expect(take('dave')).toEqual([])
    expect(take('alice')).toContainEqual({ op: 'left', id: 'dave' })

    // Fabricated `added` (never pending) and unauthorized `removed` of a seated active peer are rejected!
    expect(
      ds.handle(room, 'alice', {
        op: 'commit',
        epoch: 3,
        commit: FAKE_COMMIT('forged-add', 3),
        welcome: FAKE_WELCOME('forged-add'),
        added: ['never-pending'],
      }),
    ).toBe(false)
    // Re-adding Bob WITHOUT evicting Bob's stale leaf in `pendingRemoves` is rejected (no split-leaf desync!)
    expect(
      ds.handle(room, 'alice', {
        op: 'commit',
        epoch: 3,
        commit: FAKE_COMMIT('split-add-bob', 3),
        welcome: FAKE_WELCOME('split-add-bob'),
        added: ['bob'],
      }),
    ).toBe(false)
    // Re-admit Bob cleanly (atomically evicting Bob's old leaf + Dave's ghost leaf in the same commit)
    expect(
      ds.handle(room, 'alice', {
        op: 'commit',
        epoch: 3,
        commit: FAKE_COMMIT('e4', 3),
        welcome: FAKE_WELCOME('e4'),
        removed: ['bob', 'dave'],
        added: ['bob'],
      }),
    ).toBe(true)
    expect(
      ds.handle(room, 'alice', {
        op: 'commit',
        epoch: 4,
        commit: FAKE_COMMIT('rogue-kick', 4),
        removed: ['bob'],
      }),
    ).toBe(false)

    // 4. Grace-window disconnect (`seatSuspended`) hands off committer role immediately to online Bob
    take('bob')
    ds.seatSuspended(room, 'alice')
    expect(ds.inspect(room)?.committer).toBe('bob')
    expect(take('bob').some((m) => m.op === 'state' && m.committer === 'bob')).toBe(true)

    // 5. Pending joiner replacing KeyPackage bounces in-flight stale-KP commit via `cas_conflict` + fresh `pending`
    ds.seatEntered(room, 'eve')
    ds.handle(room, 'eve', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('eve-1') })
    ds.handle(room, 'eve', { op: 'rekey', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('eve-2') })
    take('bob')
    expect(
      ds.handle(room, 'bob', {
        op: 'commit',
        epoch: 4,
        commit: FAKE_COMMIT('stale-eve-kp', 4),
        welcome: FAKE_WELCOME('stale-eve-kp'),
        added: ['eve'],
      }),
    ).toBe(true)
    const bobBounce = take('bob')
    expect(bobBounce).toContainEqual({ op: 'cas_conflict', epoch: 4 })
    expect(bobBounce).toContainEqual({ op: 'pending', id: 'eve', keyPackage: FAKE_KP('eve-2') })
    expect(ds.inspect(room)?.epoch).toBe(4)

    // 6. Leave + rapid rejoin before committer's in-flight add-commit lands bounces stale KP cleanly
    ds.seatEntered(room, 'frank')
    ds.handle(room, 'frank', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('frank-old') })
    ds.seatLeft(room, 'frank')
    ds.seatEntered(room, 'frank')
    ds.handle(room, 'frank', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('frank-new') })
    take('bob')
    expect(
      ds.handle(room, 'bob', {
        op: 'commit',
        epoch: 4,
        commit: FAKE_COMMIT('stale-frank', 4),
        welcome: FAKE_WELCOME('stale-frank'),
        added: ['frank'],
      }),
    ).toBe(true)
    expect(take('bob')).toContainEqual({ op: 'cas_conflict', epoch: 4 })

    // 7. Graceful-restart restored seat (`seatRestored`) triggers `state { reset: true }` on first client reattach
    const restarted = 'hub.restarted'
    ds.seatRestored(restarted, 'zoe')
    take('zoe')
    ds.seatEntered(restarted, 'zoe')
    expect(take('zoe')).toContainEqual(expect.objectContaining({ op: 'state', reset: true, committer: '' }))

    // 8. Sole-member reattach NEVER keeps an unproven (possibly legacy) socket as committer
    const takeover = 'hub.takeover'
    ds.seatEntered(takeover, 'solo')
    ds.handle(takeover, 'solo', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('s1') })
    ds.seatEntered(takeover, 'waiter')
    ds.handle(takeover, 'waiter', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('w1') })
    take('solo')
    take('waiter')
    // Solo takes over from another (potentially legacy) device -> waiter is promoted to committer & solo is exposed in legacyPeers!
    ds.seatEntered(takeover, 'solo')
    expect(ds.inspect(takeover)?.committer).toBe('waiter')
    expect(ds.inspect(takeover)?.inGroup).toEqual(['waiter'])
    expect(ds.inspect(takeover)?.legacyPeers).toContain('solo')
    expect(take('waiter').some((m) => m.op === 'state' && m.committer === 'waiter' && m.reset === true)).toBe(true)
    expect(take('solo').some((m) => m.op === 'state' && m.committer === 'waiter' && m.reset === true)).toBe(true)

    // Sole-member reattach with NO pending peers clears `inGroup`/`committer` until the new socket proves MLS
    const soloOnly = 'hub.solo-reattach'
    ds.seatEntered(soloOnly, 'only')
    ds.handle(soloOnly, 'only', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('o1') })
    take('only')
    ds.seatEntered(soloOnly, 'only')
    expect(ds.inspect(soloOnly)?.committer).toBeNull()
    expect(ds.inspect(soloOnly)?.inGroup).toEqual([])
    expect(ds.inspect(soloOnly)?.legacyPeers).toEqual(['only'])
    expect(take('only')).toContainEqual(expect.objectContaining({ op: 'state', reset: true, committer: '' }))

    // 9. Pending joiner reattach drops stale KeyPackage, alerts committer, exposes legacyPeers, and avoids stale Welcome
    const pendReattach = 'hub.pending-reattach'
    ds.seatEntered(pendReattach, 'host')
    ds.handle(pendReattach, 'host', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('h1') })
    ds.seatEntered(pendReattach, 'guest')
    ds.handle(pendReattach, 'guest', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('g-old') })
    take('host')
    take('guest')
    ds.seatEntered(pendReattach, 'guest')
    expect(ds.inspect(pendReattach)?.pending).toEqual([])
    expect(ds.inspect(pendReattach)?.legacyPeers).toEqual(['guest'])
    expect(take('host')).toContainEqual({ op: 'left', id: 'guest' })
    expect(take('guest').some((m) => m.op === 'state' && m.reset === true)).toBe(true)
    // An in-flight commit adding the superseded pending KeyPackage NEVER sends a Welcome to the new socket & queues removal
    expect(
      ds.handle(pendReattach, 'host', {
        op: 'commit',
        epoch: 0,
        commit: FAKE_COMMIT('stale-guest-kp'),
        welcome: FAKE_WELCOME('stale-guest-kp'),
        added: ['guest'],
      }),
    ).toBe(true)
    expect(take('guest')).toEqual([])
    expect(ds.inspect(pendReattach)?.pendingRemoves).toContain('guest')

    // 10. Non-special schemes, bare host:port, and colon collisions are cleanly separated in `voiceMlsScope`
    expect(voiceMlsScope('https://HUB.rooftop.gg/', 'hub.lounge')).toBe('rooftop-voice-v1:22:https://hub.rooftop.gg:hub.lounge')
    expect(voiceMlsScope('tauri://localhost', 'hub.lounge')).toBe('rooftop-voice-v1:17:tauri://localhost:hub.lounge')
    expect(voiceMlsScope('localhost:3000/', 'hub.lounge')).toBe('rooftop-voice-v1:14:localhost:3000:hub.lounge')
    expect(voiceMlsScope('https://h:8080', 'r')).not.toBe(voiceMlsScope('https://h', '8080:r'))
  })

  test('rotates past a stalled committer and recovers from a dead sole committer after 8s rekey', () => {
    let clock = 1_000_000
    const inbox = new Map<string, MlsServerOp[]>()
    const ds = openMlsDeliveryService(
      {
        send(_rk, memberId, op) {
          const list = inbox.get(memberId) ?? []
          list.push(op)
          inbox.set(memberId, list)
        },
      },
      () => clock,
    )
    const take = (id: string) => {
      const list = inbox.get(id) ?? []
      inbox.set(id, [])
      return list
    }

    // 1. Multi-member group: alice is committer, bob is inGroup, carol & dave join and alice stalls.
    const multi = 'hub.stall-multi'
    ds.seatEntered(multi, 'alice')
    ds.handle(multi, 'alice', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('a1') })
    ds.seatEntered(multi, 'bob')
    ds.handle(multi, 'bob', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('b1') })
    ds.handle(multi, 'alice', { op: 'commit', epoch: 0, commit: FAKE_COMMIT('add-b'), welcome: FAKE_WELCOME('b'), added: ['bob'] })
    ds.seatEntered(multi, 'carol')
    ds.handle(multi, 'carol', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('c1') })
    ds.seatEntered(multi, 'dave')
    ds.handle(multi, 'dave', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('d1') })
    take('alice'); take('bob'); take('carol'); take('dave')

    // Rekey before 8s does NOT hijack committer prematurely.
    clock += 3_000
    ds.handle(multi, 'carol', { op: 'rekey', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('c2') })
    expect(ds.inspect(multi)?.committer).toBe('alice')
    take('alice'); take('bob'); take('carol'); take('dave')

    // After >= 8s on the same epoch with no commit, carol's rekey rotates committer from alice -> bob!
    clock += 6_000
    ds.handle(multi, 'carol', { op: 'rekey', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('c3') })
    expect(ds.inspect(multi)?.committer).toBe('bob')
    const bobState = take('bob').find((m) => m.op === 'state')
    expect(bobState).toMatchObject({
      op: 'state',
      committer: 'bob',
      pending: [
        { id: 'carol', keyPackage: FAKE_KP('c3') },
        { id: 'dave', keyPackage: FAKE_KP('d1') },
      ],
    })

    // Dave's immediate rekey right after rotation MUST NOT oscillate committer back to dead alice!
    clock += 500
    ds.handle(multi, 'dave', { op: 'rekey', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('d2') })
    expect(ds.inspect(multi)?.committer).toBe('bob')
    take('alice'); take('bob'); take('carol'); take('dave')

    // If bob ALSO stalls >= 8s on the same epoch, never wrap back to dead alice: reset cleanly to dave.
    clock += 9_000
    ds.handle(multi, 'dave', { op: 'rekey', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('d3') })
    expect(ds.inspect(multi)?.committer).toBe('dave')
    expect(ds.inspect(multi)?.inGroup).toEqual(['dave'])
    expect(ds.inspect(multi)?.epoch).toBe(0)
    expect(take('alice')).toContainEqual(expect.objectContaining({ op: 'state', committer: 'dave', reset: true }))
    expect(take('bob')).toContainEqual(expect.objectContaining({ op: 'state', committer: 'dave', reset: true }))

    // 2. Sole committer stalls (e.g. crashed/unpatched mobile client): after >= 8s pending rekey,
    //    waiting joiner is promoted to epoch-0 committer and stalled sole committer receives `reset: true`.
    const solo = 'hub.stall-solo'
    ds.seatEntered(solo, 'dead-ios')
    ds.handle(solo, 'dead-ios', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('d1') })
    ds.seatEntered(solo, 'web-joiner')
    ds.handle(solo, 'web-joiner', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('w1') })
    take('dead-ios'); take('web-joiner')

    clock += 9_000
    ds.handle(solo, 'web-joiner', { op: 'rekey', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('w2') })
    expect(ds.inspect(solo)?.committer).toBe('web-joiner')
    expect(ds.inspect(solo)?.inGroup).toEqual(['web-joiner'])
    expect(ds.inspect(solo)?.epoch).toBe(0)
    expect(take('web-joiner')).toContainEqual(expect.objectContaining({ op: 'state', epoch: 0, committer: 'web-joiner', inGroup: ['web-joiner'] }))
    expect(take('dead-ios')).toContainEqual(expect.objectContaining({ op: 'state', committer: 'web-joiner', reset: true }))

    // 3. Per-room epoch-0 reset cooldown prevents a flapping peer from thrashing the room every 8s.
    ds.handle(solo, 'dead-ios', { op: 'rekey', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('d2') })
    take('dead-ios'); take('web-joiner')
    clock += 9_000 // >= 8s stall, but < 15s since the previous full epoch-0 reset
    ds.handle(solo, 'dead-ios', { op: 'rekey', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('d3') })
    expect(ds.inspect(solo)?.committer).toBe('web-joiner')
    expect(ds.inspect(solo)?.inGroup).toEqual(['web-joiner'])
  })

  // The two committers in the wild. Web, desktop and Android queue a refused commit's adds again on `cas_conflict` and commit
  // at once, and ignore a `pending` about themselves. An iPhone forgets them, commits only on what the server says next
  // (`pending`, `state`, `left`, `commit_ack`), and drops itself from what it commits.
  for (const committer of ['web, desktop and Android', 'iPhone'] as const) test(`a KeyPackage replaced while its commit is in flight still gets everyone in: ${committer}`, () => {
    const iphone = committer === 'iPhone'
    const room = 'hub.kp-race'
    const inbox: MlsServerOp[] = []
    const ds = openMlsDeliveryService({ send: (_rk, memberId, op) => { if (memberId === 'alice') inbox.push(op) } })
    const queued = new Map<string, string>()
    let inFlight: Map<string, string> | null = null
    let epoch = 0
    let conflicts = 0
    const wire: string[][] = []
    const flush = (): void => {
      if (inFlight || !queued.size) return
      inFlight = new Map(queued)
      queued.clear()
      wire.push([...inFlight.keys()])
    }
    const settle = (): void => {
      for (let i = 0; i < 50 && (inbox.length || wire.length); i += 1) {
        const op = inbox.shift()
        if (op?.op === 'state') for (const p of op.pending) queued.set(p.id, p.keyPackage)
        else if (op?.op === 'pending') { if (op.id !== 'alice') queued.set(op.id, op.keyPackage) }
        else if (op?.op === 'commit_ack') { epoch = op.epoch; inFlight = null }
        else if (op?.op === 'cas_conflict') {
          conflicts += 1
          if (!iphone) for (const [id, kp] of inFlight ?? []) if (!queued.has(id)) queued.set(id, kp)
          inFlight = null
        }
        const wakes = iphone ? op?.op !== 'cas_conflict' : !(op?.op === 'pending' && op.id === 'alice')
        if (op && wakes) flush()
        // What the server already said is read before our commit reaches it.
        const added = inbox.length ? undefined : wire.shift()
        if (added) ds.handle(room, 'alice', { op: 'commit', epoch, commit: FAKE_COMMIT('c', epoch), welcome: FAKE_WELCOME('w'), added })
      }
    }

    ds.seatEntered(room, 'alice')
    ds.handle(room, 'alice', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('a1') })
    settle()
    ds.seatEntered(room, 'bob')
    ds.handle(room, 'bob', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('b1') })
    ds.handle(room, 'bob', { op: 'rekey', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('b2') })
    settle()
    // Bob is in before anyone else comes to wake the committer.
    expect(ds.inspect(room)?.inGroup).toEqual(['alice', 'bob'])

    ds.seatEntered(room, 'carol')
    ds.handle(room, 'carol', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('c1') })
    settle()
    expect(ds.inspect(room)?.inGroup).toEqual(['alice', 'bob', 'carol'])
    expect(conflicts).toBe(1)
  })

  // The iPhone out at the end of 2026: hearing `pending` for someone, it forgets that their old leaf has to go.
  test('someone back from a cut gets in again when an iPhone commits', () => {
    const room = 'hub.back-from-cut'
    const inbox: MlsServerOp[] = []
    const ds = openMlsDeliveryService({ send: (_rk, memberId, op) => { if (memberId === 'alice') inbox.push(op) } })
    const adds = new Set<string>()
    const removes = new Set<string>()
    const wire: { added: string[]; removed: string[] }[] = []
    let inFlight = false
    let epoch = 0
    let conflicts = 0
    const settle = (): void => {
      for (let i = 0; i < 50 && (inbox.length || wire.length); i += 1) {
        const op = inbox.shift()
        if (op?.op === 'state') { for (const p of op.pending) adds.add(p.id); for (const id of op.pendingRemoves) removes.add(id) }
        else if (op?.op === 'pending') { if (op.id !== 'alice') adds.add(op.id); removes.delete(op.id) }
        else if (op?.op === 'left') { adds.delete(op.id); removes.add(op.id) }
        else if (op?.op === 'commit_ack') { epoch = op.epoch; inFlight = false }
        else if (op?.op === 'cas_conflict') { conflicts += 1; inFlight = false }
        if (op && op.op !== 'cas_conflict' && !inFlight && (adds.size || removes.size)) {
          inFlight = true
          wire.push({ added: [...adds], removed: [...removes] })
          adds.clear()
          removes.clear()
        }
        const commit = inbox.length ? undefined : wire.shift()
        if (commit) ds.handle(room, 'alice', { op: 'commit', epoch, commit: FAKE_COMMIT('c', epoch), ...(commit.added.length ? { welcome: FAKE_WELCOME('w') } : {}), ...commit })
      }
    }
    const enter = (id: string, kp: string): void => {
      ds.seatEntered(room, id)
      ds.handle(room, id, { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP(kp) })
    }
    enter('alice', 'a1')
    settle()
    enter('bob', 'b1')
    settle()
    expect(ds.inspect(room)?.inGroup).toEqual(['alice', 'bob'])

    // Its commit for Carol is on its way while Bob drops and comes back.
    enter('carol', 'c1')
    ds.handle(room, 'bob', { op: 'rekey', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('b2') })
    settle()
    expect(ds.inspect(room)?.inGroup).toEqual(['alice', 'bob', 'carol'])
    expect(conflicts).toBe(1)
  })

  test('binds voice MLS commit group_id strictly to the target room name (rejects cross-room replay)', () => {
    const scopeA = voiceMlsScope('https://hub.rooftop.gg:4300', 'hub.room-a')
    const scopeB = voiceMlsScope('https://hub.rooftop.gg:4300', 'hub.room-b')
    const scopeSuffixTrap = voiceMlsScope('https://hub.rooftop.gg:4300', 'x.hub.room-a')

    expect(isValidVoiceMlsCommitFrame(FAKE_COMMIT('ok', 0, scopeA), 0, 'hub.room-a')).toBe(true)
    expect(isValidVoiceMlsCommitFrame(FAKE_COMMIT('cross', 0, scopeB), 0, 'hub.room-a')).toBe(false)
    expect(isValidVoiceMlsCommitFrame(FAKE_COMMIT('suffix', 0, scopeSuffixTrap), 0, 'hub.room-a')).toBe(false)
    expect(isValidVoiceMlsCommitFrame(FAKE_COMMIT('badlen', 0, 'rooftop-voice-v1:test:hub.room-a'), 0, 'hub.room-a')).toBe(false)

    const ds = openMlsDeliveryService({
      send() {},
      expectedRoomName: (rk) => `hub.${rk}`,
    })
    ds.seatEntered('room-a', 'alice')
    ds.seatEntered('room-a', 'bob')
    ds.handle('room-a', 'alice', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('a') })
    ds.handle('room-a', 'bob', { op: 'join', suite: VOICE_MLS_SUITE, keyPackage: FAKE_KP('b') })

    // Replaying room-b's commit into room-a at matching epoch 0 MUST be rejected before advancing epoch.
    expect(ds.handle('room-a', 'alice', {
      op: 'commit',
      epoch: 0,
      commit: FAKE_COMMIT('cross-room', 0, scopeB),
      welcome: FAKE_WELCOME('cross-room'),
      added: ['bob'],
    })).toBe(false)
    expect(ds.inspect('room-a')?.epoch).toBe(0)

    // Matching room-a scope succeeds and advances epoch to 1.
    expect(ds.handle('room-a', 'alice', {
      op: 'commit',
      epoch: 0,
      commit: FAKE_COMMIT('valid-room', 0, scopeA),
      welcome: FAKE_WELCOME('valid-room'),
      added: ['bob'],
    })).toBe(true)
    expect(ds.inspect('room-a')?.epoch).toBe(1)
  })
})
