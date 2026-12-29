import { expect, test } from 'bun:test'
import { parseDeleteCommand, PURGE_MAX } from './protocol'

test('/delete N: the command and its count, 1 to 100; other words are a message', () => {
  expect(parseDeleteCommand('/delete 5')).toBe(5)
  expect(parseDeleteCommand('  /DELETE   12 ')).toBe(12)
  expect(parseDeleteCommand(`/delete ${PURGE_MAX}`)).toBe(PURGE_MAX)
  expect(parseDeleteCommand('/delete')).toBe(0)
  expect(parseDeleteCommand('/delete 0')).toBe(0)
  expect(parseDeleteCommand('/delete 101')).toBe(0)
  expect(parseDeleteCommand('/delete abc')).toBe(0)
  expect(parseDeleteCommand('/delete -3')).toBe(0)
  expect(parseDeleteCommand('/deleted 5')).toBeNull()
  expect(parseDeleteCommand('/delete 5 now')).toBeNull()
  expect(parseDeleteCommand('please /delete 5')).toBeNull()
})
