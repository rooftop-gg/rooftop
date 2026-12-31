/**
 * Calls lived through at random: people come in, leave, lose their network, change device, and the server restarts,
 * all on slow lines, with the real encryption, the real server side and a clock of our own. Whatever happened, those
 * still in the call must hear each other soon after, and a restart alone must never be heard.
 *
 * A failure names its seed: `CHAOS_SEED=17 bun test voice-mls-chaos` plays that very call again, told step by step.
 * `CHAOS=3000` plays that many calls, `CHAOS_FROM=3000` the ones after (the usual run keeps it short).
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { openMlsDeliveryService, type MlsRoomSnapshot } from '../../../../server/calls/mls-ds'
import { appErrorDedupKey } from '../../../../server/services/zenhook'
import { voiceMlsScope, type MlsClientOp } from '../../../../shared/mls'
import type { KeyTrouble } from '../voice/health'
import type { RawHkdfKeyEnvelope } from './sframe-key-wire'
import { createLiveKitSFrameKeyProvider, ensureVoiceCryptoWasm, VoiceMlsController } from './voice-mls'

const ROOM = 'room'
const SCOPE = voiceMlsScope('https://rooftop.test', ROOM)
/** How long after the last trouble everyone must hear everyone. */
const SETTLES_MS = 12_000

/** A clock that jumps from one event to the next: the timers of the code under test live on it. */
class Clock {
  /** From today on: the keys carry the dates they are valid between. */
  now = Date.now()
  private seq = 0
  private readonly due = new Map<number, { at: number; every?: number; run: () => void }>()
  private readonly real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval, now: Date.now, since: performance.now }
  install(): void {
    const g = globalThis as unknown as Record<string, unknown>
    g.setTimeout = (run: () => void, ms = 0) => this.in(ms, run)
    g.setInterval = (run: () => void, ms: number) => this.in(ms, run, ms)
    g.clearTimeout = g.clearInterval = (id: number) => { this.due.delete(id) }
    Date.now = () => this.now
    performance.now = () => this.now
  }
  uninstall(): void {
    Object.assign(globalThis, { setTimeout: this.real.setTimeout, clearTimeout: this.real.clearTimeout, setInterval: this.real.setInterval, clearInterval: this.real.clearInterval })
    Date.now = this.real.now
    performance.now = this.real.since
  }
  in(ms: number, run: () => void, every?: number): number {
    const id = ++this.seq
    this.due.set(id, { at: this.now + Math.max(0, ms), ...(every ? { every } : {}), run })
    return id
  }
  /** Everything due until `end`, in order; the promises of each step settle before the next one. */
  async until(end: number, after: () => void): Promise<void> {
    for (;;) {
      let next: [number, { at: number; every?: number; run: () => void }] | null = null
      for (const one of this.due) if (one[1].at <= end && (!next || one[1].at < next[1].at || (one[1].at === next[1].at && one[0] < next[0]))) next = one
      if (!next) break
      const [id, job] = next
      this.now = Math.max(this.now, job.at)
      if (job.every) job.at += job.every; else this.due.delete(id)
      job.run()
      for (let i = 0; i < 12; i += 1) await Promise.resolve()
      after()
    }
    this.now = end
  }
}

const dice = (seed: number) => { let a = seed >>> 0; return (): number => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }

interface Trouble { joins: number; leaves: number; cuts: number; reloads: number; restarts: number; crashes?: number; faults?: number }

async function playCall(seed: number, trouble: Trouble, told = false) {
  const roll = dice(seed)
  const between = (a: number, b: number): number => a + roll() * (b - a)
  const clock = new Clock()
  clock.install()
  const story: string[] = []
  const start = clock.now
  const tell = (line: string): void => { story.push(`${((clock.now - start) / 1000).toFixed(3).padStart(8)} ${line}`) }
  /** A line: nothing overtakes, and what is on its way when it drops is lost. */
  interface Line { up: number; down: number; open: boolean; delay: [number, number]; losesUntil?: number }
  interface Peer {
    id: string; phone: boolean; line: Line | null; controller: VoiceMlsController | null; in: boolean
    /** The keys as the media worker has them: person, slot, key. */
    ring: Map<string, string>; sends: string | null; sendsAt: number; keys: Awaited<ReturnType<typeof createLiveKitSFrameKeyProvider>> | null
  }
  const peers = new Map<string, Peer>()
  const serverLine = new Map<string, Line>()
  let ds: ReturnType<typeof openMlsDeliveryService>
  const openServer = (): void => {
    ds = openMlsDeliveryService({
      send(_room, to, op) {
        const line = serverLine.get(to)
        const peer = peers.get(to)
        if (!line?.open || !peer) return
        if (told) tell(`   -> ${to} ${op.op}${'epoch' in op ? ` ${op.epoch}` : ''}${op.op === 'state' ? ` by ${op.committer || '-'} in [${op.inGroup}]${op.pending.length ? ` waiting [${op.pending.map((p) => p.id)}]` : ''}${op.pendingRemoves.length ? ` to remove [${op.pendingRemoves}]` : ''}${op.reset ? ' RESET' : ''}` : ''}${'id' in op ? ` ${op.id}` : ''}`)
        if (clock.now < (line.losesUntil ?? 0)) return
        line.down = Math.max(line.down, clock.now + between(...line.delay))
        clock.in(line.down - clock.now, () => {
          // A connection closed took what it carried with it. A controller replaced meanwhile hears for the new one.
          if (line.open && peer.line === line && peer.controller) peer.controller.handleServerOp(op)
        })
      },
    }, () => clock.now)
  }
  openServer()

  const say = (peer: Peer, act: () => void): boolean => {
    const line = peer.line
    if (!line?.open) return false
    line.up = Math.max(line.up, clock.now + between(...line.delay))
    clock.in(line.up - clock.now, () => { if (line.open && serverLine.get(peer.id) === line) act() })
    return true
  }
  /** What `enter` in media.ts does with a room to enter afresh. */
  const enterRoom = async (peer: Peer): Promise<void> => {
    peer.controller?.dispose()
    peer.keys?.dispose()
    peer.ring = new Map()
    peer.sends = null
    const mine: { controller: VoiceMlsController | null } = { controller: null }
    const kit = { BaseKeyProvider: class { onSetEncryptionKey(material: unknown, who: string, slot: number): void {
      if (peer.keys !== keys) return
      const words = Buffer.from((material as unknown as RawHkdfKeyEnvelope).__rooftopRawHkdfKey).toString('base64')
      peer.ring.set(`${who}:${slot}`, words)
      if (who === peer.id) peer.sends = `${slot}:${words}`
    } } }
    const keys: Peer['keys'] = await createLiveKitSFrameKeyProvider(kit as never, { wireFormat: 'raw' })
    peer.keys = keys
    const controller = new VoiceMlsController(peer.id, SCOPE, {
      send: (op: MlsClientOp) => {
        if (peer.controller !== mine.controller) return false
        if (told) tell(`<- ${peer.id} ${op.op}${'epoch' in op ? ` ${op.epoch}` : ''}${op.op === 'commit' ? ` +[${op.added ?? ''}] -[${op.removed ?? ''}]` : ''}${peer.line?.open ? '' : ' (no line)'}`)
        return say(peer, () => { ds.handle(ROOM, peer.id, op) })
      },
      onEpochKeys: async (snap) => { await keys!.applyEpochKeys(snap, peer.id, 250) },
      onStateChange: () => undefined,
      onError: (reason, error) => { if (told) tell(`!! ${peer.id} ${reason} ${error instanceof Error ? error.message : error ?? ''}`) },
    })
    mine.controller = controller
    peer.controller = controller
    void controller.start()
    seen()
  }
  const seen = (): void => { const ids = [...peers.values()].filter((one) => one.in).map((one) => one.id); for (const one of peers.values()) one.controller?.setLivePeers(ids) }

  /** Our seat said again on a connection: first entry, or back where we were. */
  const announce = (peer: Peer, resume: boolean, fresh: boolean): void => {
    const line: Line = { up: clock.now, down: clock.now, open: true, delay: peer.line?.delay ?? [between(2, 20), between(25, 200)] }
    const before = serverLine.get(peer.id)
    if (before) before.open = false
    peer.line = line
    serverLine.set(peer.id, line)
    say(peer, () => {
      if (!peer.in) return
      ds.seatEntered(ROOM, peer.id, resume, peer.phone)
      line.down = Math.max(line.down, clock.now + between(...line.delay))
      // The pass comes right behind, on the same line.
      clock.in(line.down - clock.now, () => {
        if (!line.open || peer.line !== line || !peer.in) return
        if (fresh || !peer.controller) void enterRoom(peer)
      })
    })
    if (!fresh) peer.controller?.signallingBack()
  }
  const join = (id: string): void => {
    tell(`${id} comes in`)
    const peer: Peer = { id, phone: roll() < 0.4, line: null, controller: null, in: true, ring: new Map(), sends: null, sendsAt: 0, keys: null }
    peers.set(id, peer)
    announce(peer, false, true)
    seen()
  }
  const leave = (peer: Peer): void => {
    tell(`${peer.id} leaves`)
    peer.in = false
    peer.controller?.dispose(); peer.keys?.dispose(); peer.controller = null
    const line = peer.line
    if (line) clock.in(between(...line.delay), () => { line.open = false; ds.seatLeft(ROOM, peer.id) })
    peers.delete(peer.id)
    seen()
  }
  /** The connection to the server drops and comes back. `reload`: with a page that lost everything. */
  const cut = (peer: Peer, reload: boolean): void => {
    const away = between(50, 6000)
    tell(`${peer.id} ${reload ? 'reloads' : 'loses the server'} for ${Math.round(away)} ms`)
    if (peer.line) peer.line.open = false
    ds.seatSuspended(ROOM, peer.id)
    if (reload) { peer.controller?.dispose(); peer.keys?.dispose(); peer.controller = null; peer.sends = null }
    clock.in(away, () => { if (peer.in) { tell(`${peer.id} is back`); announce(peer, !reload, reload) } })
  }
  /** `crash`: it keeps nothing of the call, neither who was there nor the groups. */
  const restart = (crash = false): void => {
    tell(crash ? 'the server crashes' : 'the server restarts')
    const kept = JSON.parse(JSON.stringify(ds.saved())) as MlsRoomSnapshot[]
    const seated = [...peers.values()].filter((one) => one.in && serverLine.has(one.id)).map((one) => one.id)
    for (const line of serverLine.values()) line.open = false
    openServer()
    if (!crash) {
      for (const id of seated) ds.seatRestored(ROOM, id)
      ds.restoreGroups(kept)
    }
    const back = between(300, 3000)
    // Whoever was already away comes back by their own way.
    for (const peer of peers.values()) if (peer.in) clock.in(back + between(0, 1200), () => { if (peer.in && !peer.line?.open) announce(peer, !!peer.controller, !peer.controller) })
  }

  /** What no reason explains: a fault of ours not known yet. The media layer loses its keys, or messages are lost on a line that holds. */
  const fault = (): void => {
    const here = [...peers.values()].filter((one) => one.in && one.line?.open)
    const peer = here[Math.floor(roll() * here.length)]
    if (!peer) return
    if (roll() < 0.5) { tell(`${peer.id} loses its keys, unseen`); peer.ring.clear() } else { tell(`${peer.id} misses messages, unseen`); peer.line!.losesUntil = clock.now + between(200, 4000) }
  }
  /** As the media worker does: about once a second, it says who it cannot read. */
  const complain = (): void => {
    for (const a of peers.values()) for (const b of peers.values()) if (a !== b && b.sends && a.controller && !hears(a, b)) a.controller.cannotRead(b.id, 'missing')
    clock.in(1000, complain)
  }

  const hears = (a: Peer, b: Peer): boolean => { if (!b.sends) return false; const at = b.sends.indexOf(':'); return a.ring.get(`${b.id}:${b.sends.slice(0, at)}`) === b.sends.slice(at + 1) }
  const deaf = (): string[] => { const out: string[] = []; for (const a of peers.values()) for (const b of peers.values()) if (a !== b && !hears(a, b)) out.push(`${a.id} does not hear ${b.id}`); return out }
  /** The longest anyone stayed unheard while both had their line, among those who had heard each other. */
  let worst = 0
  const silent = new Map<string, number>()
  let here = new Set<string>()
  let measured = clock.now
  const measure = (): void => {
    const passed = clock.now - measured
    measured = clock.now
    for (const pair of here) { const so = silent.get(pair)! + passed; silent.set(pair, so); if (told && so > 2_000 && so - passed <= 2_000) tell(`** ${pair} silent for 2 s`); worst = Math.max(worst, so) }
    here = new Set()
    for (const a of peers.values()) for (const b of peers.values()) {
      if (a === b) continue
      const pair = `${a.id}>${b.id}`
      if (hears(a, b)) silent.set(pair, 0)
      else if (silent.has(pair) && a.line?.open && b.line?.open) here.add(pair)
    }
  }

  try {
    const first = 2 + Math.floor(roll() * 4)
    clock.in(1000, complain)
    // Everyone at once, or one after the other: both happen when a group meets.
    const spread = roll() < 0.5 ? 60 : 3000
    for (let i = 0; i < first; i += 1) clock.in(between(0, spread), () => join(`p${i}`))
    await clock.until(clock.now + spread + SETTLES_MS, measure)
    const metIn = deaf()
    if (metIn.length) return { ok: false, why: `never met: ${metIn.join(', ')}`, story, worst }
    worst = 0
    let count = first
    const from = clock.now
    const anyone = (): Peer | undefined => { const here = [...peers.values()].filter((one) => one.in); return here[Math.floor(roll() * here.length)] }
    for (let i = 0; i < trouble.joins; i += 1) clock.in(between(0, 8000), () => join(`p${count++}`))
    for (let i = 0; i < trouble.leaves; i += 1) clock.in(between(0, 8000), () => { const one = anyone(); if (one && peers.size > 2) leave(one) })
    for (let i = 0; i < trouble.cuts; i += 1) clock.in(between(0, 8000), () => { const one = anyone(); if (one?.line?.open) cut(one, false) })
    for (let i = 0; i < trouble.reloads; i += 1) clock.in(between(0, 8000), () => { const one = anyone(); if (one?.line?.open) cut(one, true) })
    for (let i = 0; i < trouble.restarts; i += 1) clock.in(between(0, 8000), () => restart())
    for (let i = 0; i < (trouble.crashes ?? 0); i += 1) clock.in(between(0, 8000), () => restart(true))
    for (let i = 0; i < (trouble.faults ?? 0); i += 1) clock.in(between(0, 8000), fault)
    // The last trouble may begin at 8 s and last 6 s more.
    await clock.until(from + 14_500 + SETTLES_MS + (trouble.faults ? 20_000 : 0), measure)
    const still = deaf()
    const members = [...peers.keys()].sort().join()
    for (const one of peers.values()) {
      const state = one.controller?.currentState
      if (state?.status !== 'active' || [...state.verifiedMembers].sort().join() !== members) still.push(`${one.id}: ${state?.status} ${state?.warningReason ?? ''} with [${state?.verifiedMembers}]`)
    }
    return { ok: still.length === 0, why: still.join(', '), story, worst }
  } finally {
    for (const one of peers.values()) { one.controller?.dispose(); one.keys?.dispose() }
    clock.uninstall()
  }
}

beforeAll(async () => { await ensureVoiceCryptoWasm() })
const quiet = console.warn
beforeAll(() => { console.warn = () => undefined })
afterAll(() => { console.warn = quiet })

const CALLS = Number(process.env.CHAOS ?? 60)
const FROM = Number(process.env.CHAOS_FROM ?? 0)
const ONE = process.env.CHAOS_SEED === undefined ? null : Number(process.env.CHAOS_SEED)
const seeds = ONE === null ? Array.from({ length: CALLS }, (_, i) => FROM + i + 1) : [ONE]

/** Plays the calls and says which failed, the first one told whole. */
async function play(trouble: (roll: () => number) => Trouble, most: number): Promise<void> {
  const broken: string[] = []
  let story: string[] = []
  const waits: number[] = []
  for (const seed of seeds) {
    const how = trouble(dice(seed * 7919))
    const end = await playCall(seed, how, ONE !== null)
    waits.push(end.worst)
    if (end.ok && end.worst <= most) continue
    broken.push(`seed ${seed} ${JSON.stringify(how)}: ${end.why || `unheard for ${Math.round(end.worst)} ms`}`)
    if (!story.length) story = end.story
  }
  waits.sort((a, b) => a - b)
  if (process.env.CHAOS || ONE !== null || broken.length) console.log(`${seeds.length} calls, ${broken.length} broken; longest silence: half under ${Math.round(waits[Math.floor(waits.length / 2)]!)} ms, 95 % under ${Math.round(waits[Math.floor(waits.length * 0.95)]!)} ms, worst ${Math.round(waits.at(-1)!)} ms`)
  if (ONE !== null) console.log(story.length ? story.join('\n') : 'nothing broke')
  expect(broken.slice(0, 8)).toEqual([])
}

const SLOW = Math.max(60_000, CALLS * 400)
test('the server restarts, once or in a burst: nobody hears anything of it', () => play((roll) => ({ joins: 0, leaves: 0, cuts: 0, reloads: 0, restarts: 1 + Math.floor(roll() * 3) }), 400), SLOW)
test('someone loses the server and comes back: nobody hears anything of it', () => play((roll) => ({ joins: 0, leaves: 0, cuts: 1 + Math.floor(roll() * 3), reloads: 0, restarts: 0 }), 400), SLOW)
test('people come, leave, reload, lose their network while the server restarts: those there hear each other soon after', () => play((roll) => ({ joins: Math.floor(roll() * 4), leaves: Math.floor(roll() * 3), cuts: Math.floor(roll() * 4), reloads: Math.floor(roll() * 3), restarts: Math.floor(roll() * 3) }), 3_000), SLOW)
test('the server crashes and forgets the call: its people find each other again by themselves', () => play((roll) => ({ joins: Math.floor(roll() * 2), leaves: 0, cuts: Math.floor(roll() * 3), reloads: Math.floor(roll() * 2), restarts: Math.floor(roll() * 2), crashes: 1 + Math.floor(roll() * 2) }), 8_000), SLOW)
test('whatever goes wrong unseen, the call repairs itself: nobody stays deaf', () => play((roll) => ({ joins: Math.floor(roll() * 2), leaves: 0, cuts: Math.floor(roll() * 2), reloads: 0, restarts: Math.floor(roll() * 2), faults: 1 + Math.floor(roll() * 2) }), 15_000), SLOW)

/** Two people with the same keys, then one of them says at each of these moments (ms) that the other cannot be read. How often it asks for new keys in 20 s, when it has the line to the server checked, and what it reports. */
async function afterUnreadableAt(moments: number[], trouble: KeyTrouble = 'missing'): Promise<{ asked: number; checked: number[]; reports: string[] }> {
  const clock = new Clock()
  clock.install()
  const people = new Map<string, VoiceMlsController>()
  let asked = 0
  const checked: number[] = []
  const reports: string[] = []
  let from = 0
  const ds = openMlsDeliveryService({ send(_room, to, op) { clock.in(10, () => people.get(to)?.handleServerOp(op)) } }, () => clock.now)
  try {
    for (const id of ['alice', 'bob']) {
      const one = new VoiceMlsController(id, SCOPE, {
        send(op: MlsClientOp) { if (id === 'alice' && op.op === 'rekey') asked += 1; clock.in(10, () => { ds.handle(ROOM, id, op) }) },
        onEpochKeys() {}, onStateChange() {},
        onUnreadable() { checked.push(clock.now - from) },
        onReport(words) { reports.push(words) },
      })
      people.set(id, one)
      ds.seatEntered(ROOM, id)
      await one.start()
      await clock.until(clock.now + 1_000, () => {})
    }
    people.get('alice')!.setLivePeers(['alice', 'bob', 'carol'])
    from = clock.now
    expect(people.get('alice')!.currentSnapshot?.members).toEqual(['alice', 'bob'])
    expect(asked).toBe(0)
    for (const at of moments) clock.in(at, () => people.get('alice')!.cannotRead('bob', trouble))
    await clock.until(from + 20_000, () => {})
    return { asked, checked, reports }
  } finally {
    for (const one of people.values()) one.dispose()
    clock.uninstall()
  }
}

test('someone who goes quiet on a word that came before its key is not unreadable, a voice that goes on is', async () => {
  expect((await afterUnreadableAt([0])).asked).toBe(0)
  // The media worker says it six times, a second apart, then keeps quiet for a minute.
  expect((await afterUnreadableAt([0, 1_020, 2_040, 3_060, 4_080, 5_100])).asked).toBe(1)
})

test('a decoding error that is not about the keys does not make the call take them again', async () => {
  const moments = [0, 1_020, 2_040, 3_060, 4_080, 5_100]
  expect((await afterUnreadableAt(moments, 'invalid')).asked).toBe(1)
  // Lasting, it is reported under a name of its own; passing, it is not.
  const lasting = await afterUnreadableAt(moments, 'other')
  expect(lasting).toMatchObject({ asked: 0, checked: [] })
  expect(lasting.reports).toHaveLength(1)
  expect(lasting.reports[0]).toMatch(/^media_unreadable more: .* unread=0\/2 trouble=none$/)
  expect(await afterUnreadableAt([0, 1_020, 9_000], 'other')).toEqual({ asked: 0, checked: [], reports: [] })
})

test('the line to the server is checked at the first voice that cannot be read, once until all can be again', async () => {
  expect((await afterUnreadableAt([0, 1_020, 2_040, 3_060])).checked).toEqual([0])
  expect((await afterUnreadableAt([0, 9_000])).checked).toEqual([0, 9_000])
})

test('what it repaired is reported with where the call stood before it asked again, and no name', async () => {
  const { reports } = await afterUnreadableAt([0, 1_020, 2_040, 3_060, 4_080, 5_100])
  expect(reports).toHaveLength(1)
  expect(reports[0]).toMatch(/^mls_unreadable more: seen=yes committer=(yes|no) rekeys=0 group=\S+ pending=0 back=never said=\d+ states=\d+ backs=0 open=\d+s word=\d+ms keys=\d+ms unread=1\/2 trouble=missing$/)
  expect(reports[0]).not.toMatch(/alice|bob|carol/)
  // The server counts it as the same trouble as the short report.
  expect(appErrorDedupKey('voice_web', `voice_keys: ${reports[0]} line=120ms hidden=no (index-a.js:1:2)`)).toBe(appErrorDedupKey('voice_web', 'voice_keys: mls_unreadable'))
})
