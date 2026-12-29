/**
 * `bun tools/media.ts [system...]`: the media server (LiveKit) for this machine, or for the
 * systems named. Each is fetched from its release, checked against the checksum pinned here,
 * and kept in `node_modules/.cache/rooftop-media/<system>/`: the program, to run from source, and
 * the program gzipped, which is what the server file carries (build.ts, release.ts).
 *
 * LiveKit publishes no macOS build: there the server uses the one installed on the machine.
 */
import { $ } from 'bun'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const MEDIA_VERSION = '1.13.11'
/** By system, as Node names them: the release file, its sha256, and the program inside. */
const FILES: Record<string, [file: string, sha256: string, program: string]> = {
  'linux-x64': [`livekit_${MEDIA_VERSION}_linux_amd64.tar.gz`, '1e9ee90ca301e1842b2887fc77cb122759756a9c8aeb4334ee91de3325ec43fb', 'livekit-server'],
  'linux-arm64': [`livekit_${MEDIA_VERSION}_linux_arm64.tar.gz`, '2af6ce091d6b3c79d1677f8ff1bbb91a8007f40b2325c059b52d38383c0830b6', 'livekit-server'],
  'win32-x64': [`livekit_${MEDIA_VERSION}_windows_amd64.zip`, '5d071ea43339f0140d24a66f0b2ff8a7bf6c4d0dceb19b30abca835670213667', 'livekit-server.exe'],
}
const cache = join(import.meta.dir, '../node_modules/.cache/rooftop-media')

/** The gzipped program for a system, fetched if it is not there yet; null where none is published. */
export async function media(system: string): Promise<string | null> {
  const known = FILES[system]
  if (!known) return null
  const [file, sha256, program] = known
  const dir = join(cache, system)
  const packed = join(dir, `${program}.gz`)
  const stamp = join(dir, 'version')
  if (existsSync(packed) && existsSync(join(dir, program)) && existsSync(stamp) && readFileSync(stamp, 'utf8') === MEDIA_VERSION) return packed
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const response = await fetch(`https://github.com/livekit/livekit/releases/download/v${MEDIA_VERSION}/${file}`)
  if (!response.ok) throw new Error(`media: ${file} answered ${response.status}`)
  const archive = new Uint8Array(await response.arrayBuffer())
  const got = createHash('sha256').update(archive).digest('hex')
  if (got !== sha256) throw new Error(`media: ${file} is not the file pinned here (${got})`)
  writeFileSync(join(dir, file), archive)
  if (file.endsWith('.zip')) await $`unzip -o -q ${file} ${program}`.cwd(dir)
  else await $`tar -xzf ${file} ${program}`.cwd(dir)
  rmSync(join(dir, file))
  writeFileSync(packed, Bun.gzipSync(readFileSync(join(dir, program))))
  writeFileSync(stamp, MEDIA_VERSION)
  return packed
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const ensure = args.includes('--ensure')
  const asked = args.filter((a) => a !== '--ensure')
  if (ensure && (process.env.ROOFTOP_MEDIA === 'off' || (process.env.ROOFTOP_MEDIA_BIN && existsSync(process.env.ROOFTOP_MEDIA_BIN)))) {
    process.exit(0)
  }
  for (const system of asked.length ? asked : [`${process.platform}-${process.arch}`]) {
    try {
      const packed = await media(system)
      if (!ensure) console.log(packed ? `  ${system}: LiveKit ${MEDIA_VERSION}` : `  ${system}: none is published. On macOS: brew install livekit`)
    } catch (err) {
      if (ensure && Bun.which('livekit-server')) {
        console.warn(`  ${system}: using system livekit-server (${err instanceof Error ? err.message : String(err)})`)
      } else {
        throw err
      }
    }
  }
}
