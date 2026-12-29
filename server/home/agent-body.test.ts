// The body of a call to the agent API and to the MCP door: how much is read, and what is said when it is refused.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { openHome } from './home'
import { accountKey, folder, folders, FRONT } from './tests/kit'

setDefaultTimeout(60_000)
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

const MOST = 65_536

test('a body is read up to its limit, refused past it whether its size is said or not, and a cut one says so', async () => {
  const dir = join(folder(), 'home')
  mkdirSync(dir, { recursive: true })
  const home = openHome({ folder: dir, address: FRONT, places: { agentCreateServer: () => { throw new Error('a refused body makes no server') } }, accountKey, presenceGraceMs: 0 } as unknown as Parameters<typeof openHome>[0])
  const claim = { account: 'ada-id', name: 'Ada', exp: Date.now() / 1000 + 300 } as unknown as NonNullable<Parameters<typeof home.agent>[3]>['claim']
  const ask = async (path: string, body: ReadableStream<Uint8Array> | null, headers: Record<string, string> = {}) => {
    const url = new URL(`https://${FRONT}/api/agent${path}`)
    const request = new Request(url.href, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } })
    const res = await home.agent(request, url, '203.0.113.7', path === '/mcp' ? undefined : { claim })
    return { status: res.status, body: await res.json() as { error: string | { code: number; message: string } } }
  }
  const pieces = (sizes: number[], broken = false) => new ReadableStream<Uint8Array>({
    start(out) {
      for (const size of sizes) out.enqueue(new Uint8Array(size).fill(0x20))
      if (broken) out.error(new Error('cut'))
      else out.close()
    },
  })

  for (const path of ['/servers', '/mcp']) {
    const says = (error: string): unknown => (path === '/mcp' ? { code: -32600, message: error } : error)
    const notJson = path === '/mcp' ? { code: -32700, message: 'Parse error: invalid JSON' } : 'bad_json'
    // At the limit it is read whole (blanks are no JSON); one byte more and it is not.
    expect(await ask(path, pieces([MOST - 10, 10]))).toMatchObject({ status: 400, body: { error: notJson } })
    expect(await ask(path, pieces([MOST - 10, 11]))).toMatchObject({ status: 413, body: { error: says('payload_too_large') } })
    // The size said is believed before a byte is read, and a size that is no size is refused.
    for (const said of [String(MOST + 1), '-1', 'many']) {
      expect(await ask(path, pieces([2]), { 'content-length': said })).toMatchObject({ status: 413, body: { error: says('payload_too_large') } })
    }
    expect(await ask(path, null)).toMatchObject({ status: 400, body: { error: notJson } })
    // The two doors do not say a cut body the same way.
    expect(await ask(path, pieces([5], true))).toMatchObject({ status: 400, body: { error: says(path === '/mcp' ? 'bad_json' : 'bad_body') } })
  }
  home.shut()
})
