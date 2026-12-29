// A clamd that stops and comes back when a test says so: the server refuses every upload meanwhile, as on 24 December 2026.
//   const clamd = await fakeClamd(); startRooftop({ serverEnv: { ROOFTOP_CLAMD: clamd.address } }); await clamd.stop(); await clamd.start()
import { createServer } from 'node:net'

export async function fakeClamd() {
  let port = 0
  let server = null
  const open = new Set()
  const start = () => new Promise((resolve, reject) => {
    server = createServer((socket) => {
      open.add(socket)
      socket.on('close', () => open.delete(socket))
      socket.on('error', () => {})
      let tail = Buffer.alloc(0)
      socket.on('data', (chunk) => {
        if (chunk.subarray(0, 5).toString('latin1') === 'zPING') { socket.end('PONG\0'); return }
        tail = Buffer.concat([tail, chunk]).subarray(-4)
        if (tail.length === 4 && tail.readUInt32BE(0) === 0) socket.end('stream: OK\0')
      })
    }).once('error', reject).listen(port, '127.0.0.1', () => { port = server.address().port; resolve() })
  })
  await start()
  return {
    address: `127.0.0.1:${port}`,
    start,
    stop: () => new Promise((resolve) => { for (const socket of open) socket.destroy(); server.close(() => resolve()) }),
  }
}
