/** Coming back into a call: after a cut, after this server restarted. What each one is told decides who hears whom. */
import { describe, expect, test } from 'bun:test'
import { VOICE_MLS_SUITE, type MlsClientOp, type MlsServerOp } from '../../shared/mls'
import { openMlsDeliveryService } from './mls-ds'

const ROOM = 'room'
const key = (of: string): string => `KeyPackageOf${of}`.padEnd(24, 'A')
const commitFor = (epoch: number): string => {
  const gid = Buffer.from('rooftop-voice-v1:test:room', 'utf8')
  const hdr = Buffer.alloc(4 + 1 + gid.length + 8 + 1)
  hdr.writeUInt16BE(0x0001, 0)
  hdr.writeUInt16BE(0x0002, 2)
  hdr[4] = gid.length
  gid.copy(hdr, 5)
  hdr.writeBigUInt64BE(BigInt(epoch), 5 + gid.length)
  hdr[5 + gid.length + 8] = 0x03
  return Buffer.concat([hdr, Buffer.from('CommitCommitCommitCommit')]).toString('base64')
}
const WELCOME = Buffer.concat([Buffer.from([0x00, 0x01, 0x00, 0x03]), Buffer.from('WelcomeWelcomeWelcomeWelcome')]).toString('base64')

function open() {
  const inbox = new Map<string, MlsServerOp[]>()
  const transport = { send(_room: string, to: string, op: MlsServerOp) { inbox.set(to, [...(inbox.get(to) ?? []), op]) } }
  let ds = openMlsDeliveryService(transport)
  const take = (id: string): MlsServerOp[] => { const all = inbox.get(id) ?? []; inbox.set(id, []); return all }
  const ask = (id: string, op: 'join' | 'rekey' = 'join', n?: number): boolean => ds.handle(ROOM, id, { op, suite: VOICE_MLS_SUITE, keyPackage: key(id), ...(n === undefined ? {} : { ask: n }) })
  const commit = (id: string, more: Partial<Extract<MlsClientOp, { op: 'commit' }>> = {}): boolean => {
    const epoch = ds.inspect(ROOM)!.epoch
    return ds.handle(ROOM, id, { op: 'commit', epoch, commit: commitFor(epoch), ...more })
  }
  return {
    take, ask, commit,
    get ds() { return ds },
    /** Ana keeps the group, the others are let in one by one. */
    meet(...ids: string[]) {
      for (const [i, id] of ids.entries()) {
        ds.seatEntered(ROOM, id)
        ask(id)
        if (i) commit(ids[0]!, { welcome: WELCOME, added: [id] })
      }
      for (const id of ids) take(id)
    },
    crash() { ds = openMlsDeliveryService(transport); inbox.clear() },
    restart(...seated: string[]) {
      const kept = JSON.parse(JSON.stringify(ds.saved()))
      ds = openMlsDeliveryService(transport)
      for (const id of seated) ds.seatRestored(ROOM, id)
      ds.restoreGroups(kept)
      inbox.clear()
    },
  }
}
const state = (ops: MlsServerOp[]) => ops.filter((op): op is Extract<MlsServerOp, { op: 'state' }> => op.op === 'state')

describe('back in a call', () => {
  test('after a cut, one is told where the group stands and nothing starts over', () => {
    const call = open()
    call.meet('ana', 'bob', 'cleo')
    call.ds.seatSuspended(ROOM, 'bob')
    call.ds.seatEntered(ROOM, 'bob', true)
    const [told] = state(call.take('bob'))
    expect(told).toMatchObject({ epoch: 2, committer: 'ana', inGroup: ['ana', 'bob', 'cleo'] })
    expect(told!.reset).toBeUndefined()
    expect(call.take('ana')).toEqual([])
    expect(call.take('cleo')).toEqual([])
  })

  test('after a restart of the server, the group is where it was', () => {
    const call = open()
    call.meet('ana', 'bob', 'cleo')
    call.restart('ana', 'bob', 'cleo')
    for (const id of ['cleo', 'ana', 'bob']) {
      call.ds.seatEntered(ROOM, id, true)
      const told = state(call.take(id))
      expect(told.at(-1)).toMatchObject({ epoch: 2, inGroup: ['ana', 'bob', 'cleo'] })
      expect(told.some((one) => one.reset)).toBe(false)
    }
  })

  test('back at a server that crashed and lost everything, each one is told its keys are worth nothing now', () => {
    const call = open()
    call.meet('ana', 'bob')
    call.crash()
    call.ds.seatEntered(ROOM, 'ana', true)
    expect(state(call.take('ana')).at(-1)).toMatchObject({ reset: true, inGroup: [], legacyPeers: ['ana'] })
    call.ask('ana', 'rekey')
    call.ds.seatEntered(ROOM, 'bob', true)
    expect(state(call.take('bob')).at(-1)).toMatchObject({ reset: true, inGroup: ['ana'] })
  })

  test('someone who left for good while the server restarted is to be removed by those who stay', () => {
    const call = open()
    call.meet('ana', 'bob', 'cleo')
    call.restart('ana', 'bob')
    expect(call.ds.inspect(ROOM)).toMatchObject({ inGroup: ['ana', 'bob'], pendingRemoves: ['cleo'] })
  })

  test('a kept group that does not read whole is left out, and never breaks the start', () => {
    for (const broken of [null, 3, 'x', [null], [{}], [{ key: ROOM }], [{ key: ROOM, epoch: -1, inGroup: ['ana'] }], [{ key: ROOM, epoch: 1.5, inGroup: ['ana'] }], [{ key: ROOM, epoch: 2, inGroup: 'ana' }], [{ key: 'elsewhere', epoch: 2, inGroup: ['ana'] }]]) {
      const ds = openMlsDeliveryService({ send() { /* nobody listens */ } })
      ds.seatRestored(ROOM, 'ana')
      ds.restoreGroups(broken)
      expect(ds.inspect(ROOM)).toMatchObject({ epoch: 0, inGroup: [] })
    }
  })

  test('one let in while away has never seen the keys: it starts over instead of being taken for a member', () => {
    const call = open()
    call.meet('ana', 'bob')
    call.ds.seatEntered(ROOM, 'cleo')
    call.ask('cleo')
    call.ds.seatSuspended(ROOM, 'cleo')
    call.commit('ana', { welcome: WELCOME, added: ['cleo'] })
    call.restart('ana', 'bob', 'cleo')
    call.ds.seatEntered(ROOM, 'cleo', true)
    expect(state(call.take('cleo')).at(-1)).toMatchObject({ reset: true, inGroup: ['ana', 'bob'] })
  })

  test('one put out of the group whose connection dropped before it knew is told again', () => {
    const call = open()
    call.meet('ana', 'bob', 'cleo')
    call.ds.seatEntered(ROOM, 'cleo') // another connection of theirs: the leaf goes
    call.commit('ana', { removed: ['cleo'] })
    call.take('cleo')
    call.ds.seatSuspended(ROOM, 'cleo')
    call.ds.seatEntered(ROOM, 'cleo', true)
    expect(state(call.take('cleo')).at(-1)).toMatchObject({ reset: true, inGroup: ['ana', 'bob'] })
  })

  test('the answer to a commit lost with the connection is said again at the return', () => {
    const call = open()
    call.meet('ana', 'bob')
    call.commit('ana')
    call.take('ana') // never reached her
    call.ds.seatSuspended(ROOM, 'ana')
    call.ds.seatEntered(ROOM, 'ana', true)
    expect(call.take('ana').map((op) => op.op)).toEqual(['commit_ack', 'state'])
  })

  test('nobody waits at the door for someone alone and gone', () => {
    const call = open()
    call.meet('ana')
    call.ds.seatSuspended(ROOM, 'ana')
    call.ds.seatEntered(ROOM, 'bob')
    call.ask('bob')
    expect(call.ds.inspect(ROOM)).toMatchObject({ epoch: 0, committer: 'bob', inGroup: ['bob'] })

    const other = open()
    other.meet('ana')
    other.ds.seatEntered(ROOM, 'bob')
    other.ask('bob')
    other.ds.seatSuspended(ROOM, 'ana')
    expect(other.ds.inspect(ROOM)).toMatchObject({ epoch: 0, committer: 'bob', inGroup: ['bob'] })
  })

  test('a phone app of 2026 enters the call again by itself: it is not taken for one that kept its keys', () => {
    const call = open()
    call.meet('ana', 'bob')
    call.ds.seatSuspended(ROOM, 'bob')
    call.ds.seatEntered(ROOM, 'bob', true, true)
    expect(state(call.take('bob')).at(-1)).toMatchObject({ reset: true, inGroup: ['ana'] })

    const next = open()
    next.meet('ana')
    next.ds.seatEntered(ROOM, 'bob')
    next.ask('bob', 'join', 7)
    next.commit('ana', { welcome: WELCOME, added: ['bob'] })
    next.take('bob')
    next.ds.seatSuspended(ROOM, 'bob')
    next.ds.seatEntered(ROOM, 'bob', true, true)
    expect(state(next.take('bob')).at(-1)).toMatchObject({ ask: 7, inGroup: ['ana', 'bob'] })
  })
})

describe('requests and answers', () => {
  test('the number of the last request comes back in all that is said, a restart included', () => {
    const call = open()
    call.ds.seatEntered(ROOM, 'ana')
    call.ask('ana', 'join', 41)
    expect(call.take('ana').every((op) => op.ask === 41)).toBe(true)
    call.ask('ana', 'rekey', 42)
    expect(call.take('ana').every((op) => op.ask === 42)).toBe(true)
    call.restart('ana')
    call.ds.seatEntered(ROOM, 'ana', true)
    expect(call.take('ana').map((op) => op.ask)).toContain(42)
  })

  test('an app that sends no number is sent none', () => {
    const call = open()
    call.ds.seatEntered(ROOM, 'ana')
    call.ask('ana')
    expect(call.take('ana').some((op) => 'ask' in op)).toBe(false)
  })

  test('asked twice in a row by someone alone: never told to throw away the group it has just begun', () => {
    const call = open()
    call.ds.seatEntered(ROOM, 'ana')
    call.ask('ana')
    call.ask('ana', 'rekey')
    expect(state(call.take('ana')).some((one) => one.reset)).toBe(false)
  })

  test('the same refused commit again and again: someone else commits, and who waits gets in', () => {
    const call = open()
    call.meet('ana', 'bob')
    call.ds.seatEntered(ROOM, 'cleo')
    call.ask('cleo')
    // Ana wants out someone nobody asked her to remove: refused, and an app may send it for ever.
    for (let i = 0; i < 7 && call.ds.inspect(ROOM)!.committer === 'ana'; i += 1) call.commit('ana', { welcome: WELCOME, added: ['cleo'], removed: ['bob'] })
    expect(call.ds.inspect(ROOM)!.committer).toBe('bob')
    expect(call.commit('bob', { welcome: WELCOME, added: ['cleo'] })).toBe(true)
    expect(call.ds.inspect(ROOM)!.inGroup).toEqual(['ana', 'bob', 'cleo'])
  })

  test('a resuming peer always receives a reset state even when no committer is present (prevents mls_back_unanswered)', () => {
    const call = open()
    call.meet('ana', 'bob')
    call.ds.seatSuspended(ROOM, 'ana')
    call.ds.seatSuspended(ROOM, 'bob')
    // Both members are suspended when bob resumes after a missed epoch / forced eviction.
    // Even if seatLeft cleared bob's seated entry while bob lingered, resuming MUST still get a state reply.
    call.ds.seatLeft(ROOM, 'bob')
    call.ds.seatLeft(ROOM, 'ana')
    call.take('bob')
    call.ds.seatEntered(ROOM, 'bob', true)
    const bobStates = state(call.take('bob'))
    expect(bobStates.length).toBeGreaterThanOrEqual(1)
    expect(bobStates.at(-1)).toMatchObject({ reset: true })
  })
})
