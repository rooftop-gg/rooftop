/**
 * How long a test waits for a message that must come. The wait ends the moment it comes, so this costs nothing when all
 * is well; three seconds failed on a machine doing other work, and said nothing about the server.
 */
export const PATIENCE = 15_000

/** A socket once open. One that cannot open says why: waiting for `onopen` alone would wait for ever, without a word. */
export const opened = (socket: WebSocket): Promise<void> => new Promise((resolve, reject) => {
  const late = setTimeout(() => reject(new Error(`the socket did not open: state ${socket.readyState} after ${PATIENCE} ms`)), PATIENCE)
  const settle = (then: () => void) => (): void => { clearTimeout(late); then() }
  socket.addEventListener('open', settle(resolve), { once: true })
  socket.addEventListener('error', (event) => settle(() => reject(new Error(`the socket did not open: ${(event as ErrorEvent).message}`)))(), { once: true })
  socket.addEventListener('close', (event) => settle(() => reject(new Error(`the socket closed before it opened: ${event.code}`)))(), { once: true })
})
