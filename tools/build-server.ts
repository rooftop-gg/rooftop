/**
 * `bun run build`: the web client, then one file that is the whole server with the client inside
 * (`dist/rooftop-server`). `--web` stops after the client, for running the server from source.
 */
import { $ } from 'bun'
import { readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { media } from './media'

const root = join(import.meta.dir, '..')
const out = join(root, 'dist/server-web')

await $`${process.execPath} tools/build-web.mjs server`.cwd(root)
// The media server for this machine: to run from source, and for the file built below to carry.
const carried = await media(`${process.platform}-${process.arch}`)
if (process.argv.includes('--web')) process.exit(0)

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
  .sort((a, b) => a.name.localeCompare(b.name))
  .flatMap((entry) => entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)])
// The binary's entry: every file of the client imported as an embedded file, then the server.
const list = files(out)
const entry = join(root, 'dist/entry.gen.ts')
await Bun.write(entry, [
  ...list.map((path, index) => `import f${index} from ${JSON.stringify(path)} with { type: 'file' }`),
  ...(carried ? [`import media from ${JSON.stringify(carried)} with { type: 'file' }`] : []),
  `import { run } from '../server/main.ts'`,
  `run({ ${carried ? 'media, ' : ''}embedded: { ${list.map((path, index) => `${JSON.stringify(`/${relative(out, path)}`)}: f${index}`).join(', ')} } })`,
  '',
].join('\n'))
const target = process.env.ROOFTOP_TARGET ? [`--target=${process.env.ROOFTOP_TARGET}`] : []
await $`bun build --compile --minify ${target} ${entry} --outfile ${join(root, 'dist/rooftop-server')}`.cwd(root)
console.log(`\n  dist/rooftop-server: run it, it prints the address to open.`)
