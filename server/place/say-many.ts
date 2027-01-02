/** Telling everyone thousands of lines at once, without holding up the server meanwhile. */

import type { ServerWebSocket } from 'bun'
import type { ServerMessage } from '../../shared/protocol'
import type { Session } from './types'

/** How long it may hold the server before letting everyone else's messages through (ms), as a search does. */
const SLICE_MS = 8
/** Lines given to one connection in one write. A line with the longest room id is under 90 bytes, and a write holds 16 KB. */
const TOGETHER = 150

/** One list at a time for the whole server, however many places an account leaves at once: each has its slice, not all of them together. */
let line: Promise<void> = Promise.resolve()

/**
 * Each of `messages`, in order, to every one of `sockets`. It goes on after this returns: only for lines that stay true
 * however late they arrive, such as « this message is gone » (its number is never given again).
 */
export function sayMany(sockets: readonly ServerWebSocket<Session>[], messages: readonly ServerMessage[]): Promise<void> {
  line = line.then(async () => {
    let until = performance.now() + SLICE_MS
    for (let at = 0; at < messages.length; at += TOGETHER) {
      const texts = messages.slice(at, at + TOGETHER).map((message) => JSON.stringify(message))
      for (const socket of sockets) {
        // Gone meanwhile, or the place shut: nobody to tell there any more.
        if (socket.readyState !== 1) continue
        socket.cork(() => { for (const text of texts) socket.send(text) })
        if (performance.now() < until) continue
        await new Promise((resolve) => setImmediate(resolve))
        until = performance.now() + SLICE_MS
      }
    }
  }).catch((err: unknown) => { console.error('[rooftop] telling many lines failed:', err instanceof Error ? err.message : String(err)) })
  return line
}
