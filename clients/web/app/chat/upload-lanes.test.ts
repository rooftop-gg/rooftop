import { expect, test } from 'bun:test'
import { uploadInLanes } from './upload-lanes'

const refusal = (status: number, text = 'no') => Object.assign(new Error(text), { status })

test('never more than two files on the way, answers in order', async () => {
  let now = 0
  let most = 0
  const out = await uploadInLanes([5, 1, 3, 1, 2], async (ms, index) => {
    now += 1
    most = Math.max(most, now)
    await new Promise((done) => setTimeout(done, ms * 4))
    now -= 1
    return `f${index}`
  })
  expect(most).toBe(2)
  expect(out).toEqual(['f0', 'f1', 'f2', 'f3', 'f4'].map((id) => ({ id })))
})

test('a refused file does not cost the others', async () => {
  const out = await uploadInLanes(['a', 'bad', 'c'], async (name) => {
    if (name === 'bad') throw refusal(415)
    return name
  })
  expect(out[0]).toEqual({ id: 'a' })
  expect('error' in out[1]!).toBe(true)
  expect(out[2]).toEqual({ id: 'c' })
})

test('a busy server is asked again, an absent antivirus is not', async () => {
  let asked = 0
  expect(await uploadInLanes(['a'], async () => {
    asked += 1
    if (asked < 3) throw refusal(503, 'server busy, retry shortly')
    return 'a'
  }, [1, 1, 1])).toEqual([{ id: 'a' }])
  let scans = 0
  await uploadInLanes(['a'], async () => { scans += 1; throw refusal(503, 'antivirus unavailable') }, [1, 1, 1])
  expect({ asked, scans }).toEqual({ asked: 3, scans: 1 })
})

test('the network gone: nothing more starts', async () => {
  let started = 0
  await uploadInLanes([1, 2, 3, 4, 5, 6], async () => { started += 1; throw new Error('network error') })
  expect(started).toBe(2)
})
