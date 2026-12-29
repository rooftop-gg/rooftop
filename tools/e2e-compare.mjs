// Did my change break a browser test, or was it broken already? Builds this tree and a reference (origin/main by
// default), says whether the built web app is the same, runs the browser tests here, and reruns those that fail on
// the reference, in the same conditions. Only a test that passes there and fails here counts against the change.
//   node tools/e2e-compare.mjs [--base REF] [--jobs 2] [test names...]     e.g. web chat home
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)
const option = (name, fallback) => { const i = args.indexOf(name); return i < 0 ? fallback : args.splice(i, 2)[1] }
const base = option('--base', 'origin/main')
const jobs = Number(option('--jobs', 2))
if (process.platform === 'win32') { console.error('Runs on macOS and Linux only.'); process.exit(2) }
if (!Number.isInteger(jobs) || jobs < 1 || !base) { console.error('--jobs takes a whole number from 1, --base a git reference'); process.exit(2) }
// More than 2 at once starves the pages: tests then fail on time alone.
const known = [...new Set([...readFileSync(join(root, 'tools/verify.ts'), 'utf8').matchAll(/tests\/([a-z0-9-]+)\.mjs/g)].map((m) => m[1]))]
const tests = args.length ? args : known
for (const name of tests) if (!existsSync(join(root, 'tests', `${name}.mjs`))) { console.error(`no tests/${name}.mjs`); process.exit(2) }

const work = mkdtempSync(join(tmpdir(), 'rooftop-compare-'))
const old = join(work, 'base')
const logs = join(work, 'logs')
mkdirSync(old); mkdirSync(logs)
// Whatever ends this (done, a failed build, Ctrl+C), no test server and no copy stays behind.
const running = new Set()
const killGroup = (pid) => { try { process.kill(-pid, 'SIGKILL') } catch {} }
process.on('exit', () => { for (const pid of running) killGroup(pid); rmSync(old, { recursive: true, force: true }) })
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(130))
execFileSync('git', ['archive', '-o', join(work, 'base.tar'), base], { cwd: root })
execFileSync('tar', ['-xf', join(work, 'base.tar'), '-C', old])
rmSync(join(work, 'base.tar'))
symlinkSync(join(root, 'node_modules'), join(old, 'node_modules'))

// Each command gets its own process group, ended with it: a failed test leaves its servers running otherwise.
const run = (cwd, cmd, log, ms = 300_000) => new Promise((resolve) => {
  const child = spawn(cmd[0], cmd.slice(1), { cwd, detached: true })
  const out = []
  child.stdout.on('data', (d) => out.push(d)); child.stderr.on('data', (d) => out.push(d))
  if (child.pid) running.add(child.pid)
  const end = () => { if (child.pid) { killGroup(child.pid); running.delete(child.pid) } }
  const timer = setTimeout(end, ms)
  child.on('error', (error) => out.push(Buffer.from(String(error))))
  child.on('exit', end)
  child.on('close', (code) => { clearTimeout(timer); writeFileSync(join(logs, log), Buffer.concat(out)); resolve(code === 0) })
})
const build = async (dir, name) => {
  // The server's build also fetches the media server's program, without which every call test fails.
  for (const [cmd, log] of [[['node', 'tools/build-web.mjs', 'web'], 'web'], [['bun', 'tools/build-server.ts'], 'server']]) {
    if (!await run(dir, cmd, `build-${log}-${name}.log`)) { console.error(`build failed: ${logs}/build-${log}-${name}.log`); process.exit(2) }
  }
}
/** The built app's content, file names' hashes set aside: they follow the sources' paths, not the code. */
const content = (dir) => {
  const at = join(dir, 'dist/web/app')
  const files = readdirSync(at, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name))
  const names = files.map((f) => f.match(/-([A-Za-z0-9_-]{8})\.(?:js|css)$/)?.[1]).filter(Boolean)
  const plain = (text) => names.reduce((t, n) => t.replaceAll(n, '#'), text)
  return files.map((f) => `${plain(f.slice(at.length))} ${createHash('sha256').update(plain(readFileSync(f, 'latin1'))).digest('hex')}`).sort().join('\n')
}
const pool = async (names, each) => { const left = [...names]; await Promise.all(Array.from({ length: jobs }, async () => { for (let n; (n = left.shift());) await each(n) })) }

// One after the other: both fill the same media cache in node_modules.
await build(root, 'here'); await build(old, 'base')
console.log(`Built web app: ${content(root) === content(old) ? 'same code as' : 'differs from'} ${base}`)
const failed = []
await pool(tests, async (n) => { if (!await run(root, ['node', `tests/${n}.mjs`], `${n}.here.log`)) failed.push(n) })
const mine = []
// A test the reference does not have is new here: its failure is ours.
await pool(failed, async (n) => { if (!existsSync(join(old, 'tests', `${n}.mjs`)) || await run(old, ['node', `tests/${n}.mjs`], `${n}.base.log`)) mine.push(n) })
for (const n of tests) console.log(`${!failed.includes(n) ? 'ok      ' : mine.includes(n) ? 'BROKEN  ' : 'already '} ${n}`)
if (mine.length) console.log(`BROKEN = fails here, passes on ${base} (or is not there). Rerun those alone first: a test can fail by chance.`)
console.log(`logs: ${logs}`)
process.exit(mine.length ? 1 : 0)
