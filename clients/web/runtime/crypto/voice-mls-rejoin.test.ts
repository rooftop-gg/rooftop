// Someone whose connection came back, who leaves the call and walks in again at once: their fresh keys and the keys
// they replaced cross on the way. The other person used to be told the fresh one twice, spent it twice, and the one who
// came back stayed without sound for 30 s, then was put out of the call (96 times out of 200 before the fix).
import { expect, test } from 'bun:test'
import { voiceMlsScope, type MlsClientOp } from '../../../../shared/mls'
import { openMlsDeliveryService } from '../../../../server/calls/mls-ds'
import { ensureVoiceCryptoWasm, VoiceMlsController } from './voice-mls'

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/** One call with network delays drawn from `seed`: true when the one who walks in again gets the keys. */
async function rejoin(seed: number, others: string[], slowest: number): Promise<boolean> {
  let state = seed * 7919
  const random = () => { state = (state * 1103515245 + 12345) & 0x7fffffff; return state / 0x7fffffff }
  const room = `room-${seed}`
  const scope = voiceMlsScope('https://hub.example', room)
  const live = new Map<string, VoiceMlsController>()
  // One connection a person: each way keeps its order, each message takes its time.
  const lanes = new Map<string, Promise<void>>()
  const post = (lane: string, run: () => void) => {
    const late = wait(5 + random() * slowest)
    lanes.set(lane, (lanes.get(lane) ?? Promise.resolve()).then(() => late).then(run))
  }
  const service = openMlsDeliveryService({ send: (_room, who, op) => post(`to ${who}`, () => live.get(who)?.handleServerOp(op)) })
  const enter = async (id: string) => {
    post(`from ${id}`, () => service.seatEntered(room, id))
    const one = new VoiceMlsController(id, scope, {
      send: (op: MlsClientOp) => { post(`from ${id}`, () => { service.handle(room, id, op) }) },
      onEpochKeys() {},
      onStateChange() {},
    })
    live.set(id, one)
    await one.start()
    return one
  }
  try {
    for (const id of others) await (await enter(id)).waitForInitialEpoch(2000)
    const before = await enter('m-khaled')
    await before.waitForInitialEpoch(2000)
    // The connection is back within the grace: the server says so, and the app asks for fresh keys by itself.
    post('from m-khaled', () => service.seatEntered(room, 'm-khaled'))
    await wait(random() * 90)
    before.resync()
    await wait(random() * 400)
    before.dispose()
    live.delete('m-khaled')
    post('from m-khaled', () => service.seatLeft(room, 'm-khaled'))
    await wait(random() * 60)
    return await (await enter('m-khaled')).waitForInitialEpoch(3000)
  } finally {
    for (const one of live.values()) one.dispose()
  }
}

test('back from a cut, out of the call and in again at once: the keys come', async () => {
  await ensureVoiceCryptoWasm()
  const runs = Number(process.env.ROOFTOP_REJOIN_RUNS ?? 60)
  const two = await Promise.all(Array.from({ length: runs }, (_, i) => rejoin(i + 1, ['m-lina'], 40)))
  const four = await Promise.all(Array.from({ length: runs / 2 }, (_, i) => rejoin(i + 1001, ['m-lina', 'm-ada', 'm-zoe'], 40)))
  expect({ two: two.filter((ok) => !ok).length, four: four.filter((ok) => !ok).length }).toEqual({ two: 0, four: 0 })
}, 30_000)
