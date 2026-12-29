import { networkInterfaces } from 'node:os'
import { setDefaultTimeout } from 'bun:test'

// A test's limit is there for what never ends, not for a busy machine: see patience.ts.
setDefaultTimeout(60_000)

// Test safety guard: strip inherited ZENHOOK_* env vars and refuse live zenhook.dev network posts during bun test.
for (const key of Object.keys(process.env)) {
  if (/^ZENHOOK_/i.test(key)) delete process.env[key]
}

const realFetch = globalThis.fetch
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (/^https?:\/\/(?:[^/]+\.)?zenhook\.dev\b/i.test(url)) {
    throw new Error(`Refused live Zenhook network request during test: ${url}`)
  }
  return realFetch(input, init)
}) as typeof fetch

// The tests call `localhost`, which is also `::1`: a server on IPv4 alone leaves that half of its port to any other
// program, and the test then talks to it. Here a server holds both halves.
if (Object.values(networkInterfaces()).some((all) => all?.some((one) => one.address === '::1'))) process.env.HOST ??= '::'
