/**
 * Whether Windows programs carry a signature. Each file given is a PE whose certificate table
 * (data directory 4) is filled, or this says which one is not and fails: an unsigned installer is blocked by Smart App
 * Control on Windows 11, and an unsigned program in it too.
 *   node tools/check-signed.mjs FILE...
 */
import { readFileSync } from 'node:fs'

const unsigned = process.argv.slice(2).filter((file) => {
  const pe = readFileSync(file)
  const at = pe.readUInt32LE(60)
  if (pe.toString('latin1', at, at + 4) !== 'PE\0\0') return true
  const magic = pe.readUInt16LE(at + 24)
  const directories = at + 24 + (magic === 0x20b ? 112 : 96)
  return pe.readUInt32LE(directories + 4 * 8 + 4) === 0
})
if (unsigned.length) {
  console.error(`not signed: ${unsigned.join(', ')}`)
  process.exit(1)
}
