import { expect, test } from 'bun:test'
import { createServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import { hosting } from '../home/tests/kit'

const v6 = Object.values(networkInterfaces()).some((all) => all?.some((one) => one.address === '::1'))

test.skipIf(!v6)('no other program can take the IPv6 half of a test server\'s port', async () => {
  const server = hosting()
  const other = createServer()
  const taken = await new Promise<string>((resolve) => {
    other.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? 'error'))
    other.listen(server.port, '::1', () => resolve('listening'))
  })
  other.close()
  await server.stop()
  expect(taken).toBe('EADDRINUSE')
})
