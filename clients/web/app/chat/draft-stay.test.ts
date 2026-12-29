import { describe, expect, test } from 'bun:test'
import { sendDraft, type DraftPlace, type DraftStay } from './draft-stay'

const clear: DraftPlace = { open: true, told: true, encrypted: false }

/** Why the words stayed, null when they left. `then` is what becomes of the conversation while the request is prepared. */
async function stay(before: DraftPlace, then = before): Promise<DraftStay | null> {
  let place = before
  let sent = 0
  const out = await sendDraft(() => place, async () => { place = then }, async () => { sent += 1 })
  expect(sent).toBe(out.stay ? 0 : 1)
  return out.stay
}

describe('a draft sent to be translated', () => {
  test('in clear, it leaves', async () => {
    expect(await stay(clear)).toBeNull()
  })
  test('in an encrypted conversation, it never leaves', async () => {
    expect(await stay({ ...clear, encrypted: true })).toBe('encrypted')
    expect(await stay({ ...clear, encrypted: true, told: false })).toBe('encrypted')
  })
  test('encrypted while the request is prepared, it stays', async () => {
    expect(await stay(clear, { ...clear, encrypted: true })).toBe('encrypted')
  })
  test('what is not known yet counts as encrypted', async () => {
    expect(await stay({ ...clear, told: false })).toBe('unknown')
    expect(await stay(clear, { ...clear, told: false })).toBe('unknown')
  })
  test('the conversation left meanwhile, it stays', async () => {
    expect(await stay(clear, { ...clear, open: false })).toBe('gone')
  })
})
