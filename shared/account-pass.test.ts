import { expect, test } from 'bun:test'
import { accountClient, type Answer } from './account-client'

const answers = (status: number, body: unknown = {}) => async (): Promise<Answer> => ({ ok: status < 400, status, json: async () => body })

test('a session that is over is an answer: there is nothing to wait for', async () => {
  for (const status of [400, 401, 403, 409]) {
    expect(await accountClient(answers(status)).passOrDown('place.test')).toEqual({ pass: null, down: false })
  }
})

test('a service that does not answer may give the pass later', async () => {
  for (const status of [408, 429, 500, 503]) {
    expect(await accountClient(answers(status)).passOrDown('place.test')).toEqual({ pass: null, down: true })
  }
  const cut = accountClient(async () => { throw new Error('offline') })
  expect(await cut.passOrDown('place.test')).toEqual({ pass: null, down: true })
  expect(await cut.pass('place.test')).toBeNull()
})

test('both ways of asking give the same pass, kept for the next time', async () => {
  let asked = 0
  const client = accountClient(async () => { asked += 1; return answers(200, { token: 'one' })() })
  expect(await client.passOrDown('place.test')).toEqual({ pass: 'one', down: false })
  expect(await client.pass('place.test')).toBe('one')
  expect(asked).toBe(1)
})
