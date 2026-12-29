// Real Linux Desktop binary E2E against two standalone self-hosted Rooftop servers:
// 1. Fresh standalone server #1 (open with #admin= owner claim link): added via "+", connects natively
//    into the left rail (zero browser launch), claims admin, exchanges a real message, and survives switch.
// 2. Fresh standalone server #2 (ROOFTOP_PASSWORD=s3cr3t): prompts inline for server password inside
//    the modal, recovers from a wrong password refusal, and connects natively on the right password.
// 3. Removing a self-hosted server via its server menu removes it cleanly locally (zero Delete Server button).
import { spawn } from 'node:child_process'
import { createServer as netServer } from 'node:net'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startDesktop } from './desktop.mjs'
import { until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shotDir = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'desktop-selfhost')
mkdirSync(shotDir, { recursive: true })

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(detail ? `${name}: ${detail}` : name)
}

const freePort = async () => {
  for (;;) {
    const port = 22_000 + Math.floor(Math.random() * 10_000)
    const ok = await new Promise((resolve) => {
      const s = netServer().once('error', () => resolve(false)).listen(port, '127.0.0.1', () => s.close(() => resolve(true)))
    })
    if (ok) return port
  }
}

async function startStandaloneServer({ name, password = '' }) {
  const work = mkdtempSync(join(tmpdir(), 'rooftop-sh-desk-'))
  const [port, mediaTcp, mediaUdp] = [await freePort(), await freePort(), await freePort()]
  let stdout = ''
  let stderr = ''
  const env = {
    PATH: process.env.PATH,
    HOME: work,
    HOST: '127.0.0.1',
    PORT: String(port),
    ROOFTOP_NAME: name,
    ROOFTOP_PASSWORD: password,
    ROOFTOP_DATA: join(work, 'data'),
    ROOFTOP_MEDIA_TCP: String(mediaTcp),
    ROOFTOP_MEDIA_UDP: String(mediaUdp),
    ROOFTOP_MEDIA_IP: '127.0.0.1',
  }
  const proc = spawn(process.env.BUN ?? 'bun', [join(root, 'server', 'main.ts')], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  proc.stdout.on('data', (c) => { stdout += c.toString() })
  proc.stderr.on('data', (c) => { stderr += c.toString() })
  const base = `http://127.0.0.1:${port}`
  const ownerLink = await until(async () => {
    const m = /http:\/\/[^\s]+#admin=([A-Za-z0-9_-]+)/.exec(stdout)
    return m ? m[0] : null
  }, 15_000)
  if (!ownerLink) {
    try { proc.kill('SIGKILL') } catch {}
    rmSync(work, { recursive: true, force: true })
    throw new Error(`Standalone server "${name}" did not print owner link.\nstdout:\n${stdout}\nstderr:\n${stderr}`)
  }
  const parsed = new URL(ownerLink)
  const origin = parsed.origin
  const host = parsed.host
  const info = await (await fetch(`${base}/api/info`)).json()
  return {
    base,
    origin,
    host,
    ownerLink,
    info,
    stop: async () => {
      try { proc.kill('SIGTERM') } catch {}
      await wait(300)
      try { proc.kill('SIGKILL') } catch {}
      rmSync(work, { recursive: true, force: true })
    },
  }
}

const openSrv = await startStandaloneServer({ name: 'Clan Paul' })
const lockedSrv = await startStandaloneServer({ name: 'Locked Guild', password: 's3cr3t' })
const r = await startDesktop()
const { desk } = r

try {
  const has = async (id, ms = 4000) => !!(await desk.find({ id }, ms).catch(() => null))
  const clickInput = async (id, ms = 10_000) => {
    const all = await until(async () => {
      const m = (await desk.nodes()).filter((n) => n.element === id)
      return m.length ? m : null
    }, ms)
    if (!all) throw new Error(`input not found: ${id}`)
    const node = all[all.length - 1]
    await desk.ask({ op: 'click', node: node.id })
    await wait(150)
    return node
  }
  const shot = (name) => desk.shot?.(join(shotDir, `${name}.png`))

  await desk.signIn('Bureau')
  if (await has('flc-skip', 3000)) {
    await desk.click({ id: 'flc-skip' })
    await until(async () => !(await has('add-space-modal', 200)), 4000)
  }

  // 1. Add open standalone self-hosted server via its printed #admin= link.
  await desk.click({ id: 'rail-add-space' })
  check('Add Server modal opens from rail "+"', await has('add-space-modal', 5000))
  await clickInput('add-space-invite')
  await desk.type(openSrv.ownerLink)
  await desk.click({ id: 'add-space-join' })

  const joinedOpen = await until(async () => {
    const st = await desk.state()
    const railTile = await desk.find((n) => n.element?.startsWith('rail-space-ext:') && n.label.includes(openSrv.host), 300).catch(() => null)
    return st.space === openSrv.origin && st.connected === 'Online' && railTile ? { st, railTile } : null
  }, 15_000)
  check('Self-hosted server connects natively and appears in left rail', !!joinedOpen, joinedOpen?.railTile?.element ?? '')

  // Send a real chat message on the standalone self-hosted server.
  const composer = await desk.find({ id: 'room-chat-input' }, 10_000).catch(() => null)
  if (composer) {
    await clickInput('room-chat-input')
    await desk.type('Hello self-hosted world')
    await desk.key('Return')
  }
  const msgSeen = await desk.until((s) => (s.lines ?? []).some((l) => String(l.text ?? '').includes('Hello self-hosted world')), 10_000)
  check('Chat message sends and renders live on self-hosted server', !!msgSeen)
  await wait(300)
  await shot('selfhost-1-connected')

  // 2. While inside the self-hosted server, "+" still opens and handles a password-protected server inline.
  await desk.click({ id: 'rail-add-space' })
  check('"+" opens Add Server modal even while viewing a self-hosted server', await has('add-space-modal', 5000))
  await clickInput('add-space-invite')
  await desk.type(lockedSrv.ownerLink)
  await desk.click({ id: 'add-space-join' })
  check('Password-protected self-hosted server shows inline password prompt', await has('add-space-selfhost-pw', 10_000))
  await wait(300)
  await shot('selfhost-2-password')

  // Wrong password -> server refuses -> modal re-opens with inline error.
  await clickInput('add-space-selfhost-pw')
  await desk.type('wrongpw')
  await desk.click({ id: 'add-space-selfhost-pw-submit' })
  const reopenedOnWrong = await until(async () => (await has('add-space-selfhost-pw', 300)) && (await has('add-space-error', 300)), 12_000)
  check('Wrong password refusal re-opens password prompt with error', !!reopenedOnWrong)

  // Right password -> connects natively into the password-protected standalone server.
  await clickInput('add-space-selfhost-pw')
  await desk.type('s3cr3t')
  await desk.click({ id: 'add-space-selfhost-pw-submit' })
  const joinedLocked = await until(async () => {
    const st = await desk.state()
    const railTile = await desk.find((n) => n.element?.startsWith('rail-space-ext:') && n.label.includes(lockedSrv.host), 300).catch(() => null)
    return st.space === lockedSrv.origin && st.connected === 'Online' && railTile ? { st, railTile } : null
  }, 15_000)
  check('Password-protected self-hosted server connects natively after valid password', !!joinedLocked, joinedLocked?.railTile?.element ?? '')
  await desk.click({ id: 'space-srv-head' })
  check('One-shot #admin= owner claim survives password typo retry', await has('ms-settings', 4000))
  await desk.key('Escape')
  await wait(300)
  await shot('selfhost-3-locked-connected')

  // 3. Switch back to Rooftop Hub in 1 click, then back to openSrv in 1 click.
  await desk.click({ id: 'rail-space-hub' })
  const onHub = await until(async () => {
    const st = await desk.state()
    try { return new URL(st.space).port === String(r.port) && st.connected === 'Online' } catch { return false }
  }, 10_000)
  check('1-click switch from self-hosted server back to Rooftop Hub works', !!onHub)

  const clanTileId = joinedOpen?.railTile?.element
  if (clanTileId) {
    await desk.click({ id: clanTileId })
    const backOnClan = await until(async () => {
      const st = await desk.state()
      return st.space === openSrv.origin && st.connected === 'Online'
    }, 10_000)
    check('1-click switch from Hub back to saved self-hosted server works', !!backOnClan)

    // 4. Open server menu -> verify no Delete Server button, click Remove Server -> gone from rail.
    await desk.click({ id: 'space-srv-head' })
    check('Self-hosted server menu shows Remove server and hides Delete server', (await has('ms-leave', 4000)) && !(await has('ms-delete', 300)))
    await desk.click({ id: 'ms-leave' })
    const removed = await until(async () => !(await has(clanTileId, 250)), 8_000)
    check('Remove server deletes self-hosted tile locally without touching rooftop.gg', !!removed)
  }
} finally {
  await r.close()
  await openSrv.stop()
  await lockedSrv.stop()
}

console.log(failures.length ? `${failures.length} failed` : 'all passed')
process.exit(failures.length ? 1 : 0)
