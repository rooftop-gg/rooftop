#!/usr/bin/env bun
/**
 * Rooftop CLI for personal AI agents and terminal workflows.
 * Connects using a revocable, scoped agent token (`rta_...`) created in Rooftop Settings -> Devices.
 *
 * Usage:
 *   rooftop login [--name "Claude"] [--scopes read,draft,send]
 *   printf '%s\n' "$TOKEN" | rooftop login --stdin
 *   rooftop whoami [--json]
 *   rooftop chats [--json]
 *   rooftop unread [--json]
 *   rooftop thread <name-or-id> [--max 30] [--before ID] [--json]
 *   rooftop search <query> [--max 20] [--json]
 *   rooftop draft <name-or-id> <text> [--reply ID]
 *   rooftop send <name-or-id> <text> [--file PATH]... [--reply ID] --dry
 *   rooftop send <name-or-id> <text> [--file PATH]... [--reply ID] --confirm <CODE>
 *   rooftop read <name-or-id>
 *   rooftop servers [--json]
 *   rooftop server <slug> [--json]
 *   rooftop server create <name> [--access private|public] [--about "..."] [--tags a,b] [--lang fr|en] [--json]
 *   rooftop logout
 */
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { nextPollDelayMs, parseRetryAfterSec, resolveBasePollMs } from './pair-poll'

const DEFAULT_SITE = 'https://rooftop.gg'
const SITE = (process.env.ROOFTOP_SITE || DEFAULT_SITE).replace(/\/$/, '')
const FRONT = (process.env.ROOFTOP_FRONT || 'https://new.rooftop.gg').replace(/\/$/, '')
const CONFIG_DIR = process.env.ROOFTOP_CLI_DIR || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'rooftop-cli')
const TOKEN_FILE = join(CONFIG_DIR, 'token')
const TOKENS_FILE = join(CONFIG_DIR, 'tokens.json')

/** Strip terminal ANSI escape & control sequences from untrusted remote text before human stdout output. */
function safeTerm(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return h === 'localhost' || h === '127.0.0.1' || h === '::1'
}

function validateEndpointUrl(raw: string, label: string): URL {
  let u: URL
  try { u = new URL(raw) } catch { fail(`Invalid ${label} URL: ${raw}`) }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopbackHost(u.hostname))) {
    fail(`${label} must use https:// (http:// is allowed only for localhost/127.0.0.1/::1).`)
  }
  return u
}

function loadOriginTokens(): Record<string, string> {
  if (!existsSync(TOKENS_FILE)) return {}
  try {
    const parsed = JSON.parse(readFileSync(TOKENS_FILE, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) out[k] = v.trim()
    }
    return out
  } catch { return {} }
}

function writeTokensAtomic(map: Record<string, string>): void {
  const dir = dirname(TOKENS_FILE)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = join(dir, `.tokens.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
  writeFileSync(tmp, `${JSON.stringify(map, null, 2)}\n`, { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, TOKENS_FILE)
}

function saveOriginToken(origin: string, tok: string): void {
  const map = loadOriginTokens()
  map[origin] = tok
  writeTokensAtomic(map)
}

function deleteOriginToken(origin: string): void {
  const map = loadOriginTokens()
  if (Object.hasOwn(map, origin)) {
    delete map[origin]
    if (Object.keys(map).length === 0) rmSync(TOKENS_FILE, { force: true })
    else writeTokensAtomic(map)
  }
  if (origin === DEFAULT_SITE) rmSync(TOKEN_FILE, { force: true })
}

const args = process.argv.slice(2)
const hasFlag = (name: string): boolean => args.includes(name)
const opt = (name: string): string | undefined => {
  const i = args.indexOf(name)
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined
}
const optAll = (name: string): string[] => {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name && i + 1 < args.length) {
      out.push(args[i + 1]!)
      i++
    }
  }
  return out
}
const positional = (): string[] => {
  const out: string[] = []
  const withVal = new Set(['--max', '--before', '--reply', '--confirm', '--file', '--name', '--scopes', '--access', '--about', '--tags', '--lang', '--kind', '--topic', '--color', '--github-secret'])
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (withVal.has(a)) { i++; continue }
    if (a.startsWith('--')) continue
    out.push(a)
  }
  return out
}

const JSON_OUT = hasFlag('--json')
const fail: (msg: string) => never = (msg) => {
  console.error(JSON_OUT ? JSON.stringify({ error: msg }) : `error: ${msg}`)
  process.exit(1)
}

function readToken(siteOrigin: string): string {
  const env = (process.env.ROOFTOP_AGENT_TOKEN ?? '').trim()
  if (env) return env
  const scoped = loadOriginTokens()
  if (Object.hasOwn(scoped, siteOrigin) && scoped[siteOrigin]) return scoped[siteOrigin]!
  // Legacy unscoped token file is bound exclusively to the default https://rooftop.gg origin
  // so overriding ROOFTOP_SITE can never exfiltrate a rooftop.gg agent token to another host.
  if (siteOrigin === DEFAULT_SITE && existsSync(TOKEN_FILE)) {
    const kept = readFileSync(TOKEN_FILE, 'utf8').trim()
    if (kept) return kept
  }
  fail(`Not signed in to ${siteOrigin}. Run "rooftop login" to pair via your browser (zero secrets in chat).`)
}

async function accountApi(path: string, token: string, body?: unknown): Promise<{ ok: boolean; status: number; data: Record<string, unknown>; retryAfterSec: number | null }> {
  const res = await fetch(`${SITE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'user-agent': 'rooftop-cli/1',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  })
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location') ?? 'unknown'
    fail(`Rooftop account endpoint redirected ${path} (${res.status} -> ${loc}).`)
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  const retryAfterSec = parseRetryAfterSec(res.headers.get('retry-after'), data.retryAfter)
  return { ok: res.ok, status: res.status, data, retryAfterSec }
}

async function mintPass(agentToken: string): Promise<string> {
  const aud = new URL(FRONT).hostname.toLowerCase()
  const res = await accountApi('/account/token', agentToken, { aud })
  if (res.status === 401) fail('Agent token rejected or revoked. Run "rooftop login" to pair again.')
  if (!res.ok || typeof res.data.token !== 'string') fail(`Could not get Rooftop pass (${res.status}): ${String(res.data.error ?? 'unknown')}`)
  return res.data.token
}

async function frontApi(path: string, pass: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<Record<string, unknown>> {
  const res = await fetch(`${FRONT}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${pass}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    redirect: 'manual',
    signal: AbortSignal.timeout(12_000),
  })
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location') ?? 'unknown'
    fail(`Rooftop server redirected ${path} (${res.status} -> ${loc}). The server may be outdated or the endpoint is unavailable.`)
  }
  const contentType = res.headers.get('content-type') ?? ''
  const isJson = contentType.toLowerCase().includes('application/json')
  const data = (isJson ? await res.json().catch(() => null) : null) as Record<string, unknown> | null
  if (!res.ok) {
    if (data?.error === 'scope_required') fail(`Missing permission "${String(data.scope)}" on this agent token.`)
    if (data?.error === 'ambiguous' && Array.isArray(data.matches)) {
      const names = (data.matches as { id: string; name: string; kind: string }[]).map((m) => `${m.name} (${m.id})`).join(', ')
      fail(`Ambiguous conversation. Matches: ${names}`)
    }
    if (res.status === 401) fail('Agent session expired or revoked.')
    fail(`Rooftop server returned ${res.status}: ${String(data?.error ?? (isJson ? 'unknown' : contentType || 'non-JSON response'))}`)
  }
  if (!isJson || !data || typeof data !== 'object') {
    fail(`Rooftop server returned unexpected non-JSON response for ${path} (${res.status}, content-type: ${contentType || 'none'}).`)
  }
  return data
}

async function frontUpload(path: string, pass: string, bytes: Uint8Array): Promise<Record<string, unknown>> {
  const res = await fetch(`${FRONT}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${pass}`,
      'content-type': 'application/octet-stream',
      'content-length': String(bytes.byteLength),
    },
    body: Buffer.from(bytes),
    redirect: 'manual',
    signal: AbortSignal.timeout(60_000),
  })
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location') ?? 'unknown'
    fail(`Rooftop server redirected ${path} (${res.status} -> ${loc}).`)
  }
  const contentType = res.headers.get('content-type') ?? ''
  const isJson = contentType.toLowerCase().includes('application/json')
  const data = (isJson ? await res.json().catch(() => null) : null) as Record<string, unknown> | null
  if (!res.ok) {
    if (data?.error === 'scope_required') fail(`Missing permission "${String(data.scope)}" on this agent token.`)
    if (res.status === 401) fail('Agent session expired or revoked.')
    const code = typeof data?.code === 'string' ? ` (${data.code})` : ''
    fail(`File upload failed (${res.status}): ${String(data?.error ?? (isJson ? 'unknown' : contentType || 'non-JSON response'))}${code}`)
  }
  if (!isJson || !data || typeof data !== 'object') {
    fail(`Rooftop server returned unexpected non-JSON response for ${path} (${res.status}).`)
  }
  return data
}

const fmtTime = (ms: number): string =>
  new Date(ms).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

const fmtSize = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`

function sendCode(targetId: string, text: string, reply?: number, fileDigests?: string[]): string {
  const payload = fileDigests?.length
    ? { targetId, text, reply: reply ?? null, files: fileDigests }
    : { targetId, text, reply: reply ?? null }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 8)
}

function usage(): void {
  console.log(`rooftop - CLI for Rooftop personal AI agents

  rooftop login [--name X] [--scopes s] Pair in browser (zero secret in chat/clipboard)
  rooftop login --stdin                 Save an rta_... token from stdin (mode 600)
  rooftop logout                        Remove saved token
  rooftop whoami [--json]               Show signed-in Rooftop account and scopes
  rooftop chats [--json]                List friends, groups, and server channels with unread counts
  rooftop unread [--json]               Show unread DM, group, and server channel messages
  rooftop thread <target> [--max N]     Read recent messages (friend, group, or Server/#channel)
  rooftop search <query> [--max N]      Search across DMs, groups, and readable server channels
  rooftop draft <target> <text>         Push a live draft to your Rooftop composer
  rooftop send <target> [text] [--file PATH] --dry    Preview send and print confirmation code
  rooftop send <target> [text] [--file PATH] --confirm CODE
  rooftop read <target>                 Mark a conversation or server channel as read
  rooftop servers [--json]              List your servers and permissions
  rooftop server <slug> [--json]        Inspect a server (categories, channels, roles, invite)
  rooftop server create <name>          Create a new server (private by default; requires scope: servers)
  rooftop server channel create <slug> <name> [--kind text|voice] [--topic "..."]
  rooftop server channel rename <slug> <channelId> <name>
  rooftop server webhooks <slug> <channelId> [list|create <name>|rotate <id>|delete <id>]`)
}

const pos = positional()
const cmd = pos[0] || 'unread'

if (cmd === 'help' || hasFlag('--help') || hasFlag('-h')) {
  usage()
  process.exit(0)
}

const SITE_ORIGIN = validateEndpointUrl(SITE, 'ROOFTOP_SITE').origin
validateEndpointUrl(FRONT, 'ROOFTOP_FRONT')

if (cmd === 'logout') {
  deleteOriginToken(SITE_ORIGIN)
  console.log(JSON_OUT ? JSON.stringify({ ok: true }) : 'Signed out (local token removed).')
  process.exit(0)
}

if (cmd === 'login') {
  let tok = ''
  if (hasFlag('--stdin')) {
    tok = (await Bun.stdin.text()).trim()
    if (!/^rta_[a-f0-9]{32,128}$/i.test(tok)) fail('Invalid token format (expected rta_... from Rooftop Settings -> AI Agent).')
  } else {
    const label = (opt('--name') || 'Rooftop CLI').trim()
    const rawScopes = (opt('--scopes') || 'read,draft,send').split(',').map((s) => s.trim()).filter(Boolean)
    const start = await accountApi('/account/agents/pair', '', { label, scopes: rawScopes })
    if (!start.ok || typeof start.data.pollToken !== 'string' || typeof start.data.verifyUrl !== 'string') {
      fail(`Could not start pairing (${start.status}): ${String(start.data.error ?? 'down')}`)
    }
    const code = String(start.data.code ?? '')
    const verifyUrl = start.data.verifyUrl
    const pollToken = start.data.pollToken
    const expiresIn = Number(start.data.expiresIn ?? 600)
    if (JSON_OUT) console.error(JSON.stringify({ pairing: true, code, verifyUrl, expiresIn }))
    else console.error(`Open ${verifyUrl} (code ${code}) and click Approve. Waiting…`)
    const basePollMs = resolveBasePollMs(start.data.interval, process.env.ROOFTOP_PAIR_POLL_MS)
    const deadline = Date.now() + expiresIn * 1000
    let waitMs = basePollMs
    let warnedThrottle = false
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      await Bun.sleep(Math.min(waitMs, remaining))
      let poll: { ok: boolean; status: number; data: Record<string, unknown>; retryAfterSec: number | null }
      try {
        poll = await accountApi('/account/agents/pair/poll', '', { pollToken })
      } catch {
        waitMs = nextPollDelayMs({ baseMs: basePollMs, currentMs: waitMs, status: 0, ok: false })
        continue
      }
      if (poll.status === 429) {
        waitMs = nextPollDelayMs({ baseMs: basePollMs, currentMs: waitMs, status: 429, ok: false, retryAfterSec: poll.retryAfterSec })
        if (!warnedThrottle && !JSON_OUT) {
          warnedThrottle = true
          console.error(`Rate limited by server, waiting ${Math.ceil(waitMs / 1000)}s before retrying…`)
        }
        continue
      }
      if (!poll.ok && poll.status >= 500) {
        waitMs = nextPollDelayMs({ baseMs: basePollMs, currentMs: waitMs, status: poll.status, ok: false })
        continue
      }
      waitMs = nextPollDelayMs({ baseMs: basePollMs, currentMs: waitMs, status: poll.status, ok: poll.ok })
      const st = String(poll.data.status ?? '')
      if (st === 'approved' && typeof poll.data.token === 'string') { tok = poll.data.token; break }
      if (st === 'denied') fail('Pairing request was declined.')
      if (st === 'expired') fail('Pairing code expired.')
    }
    if (!tok) fail('Timed out waiting for approval.')
  }
  const check = await accountApi('/account', tok)
  if (!check.ok || !check.data.signedIn) fail(`Token rejected (${check.status}).`)
  saveOriginToken(SITE_ORIGIN, tok)
  const out = { ok: true, name: check.data.name, scopes: check.data.scopes, sessionId: check.data.sessionId }
  console.log(JSON_OUT ? JSON.stringify(out, null, 2) : `Connected as ${safeTerm(out.name)} (scopes: ${(out.scopes as string[] | undefined)?.map(safeTerm).join(', ') ?? 'read'}).`)
  process.exit(0)
}

const token = readToken(SITE_ORIGIN)

if (cmd === 'whoami') {
  const res = await accountApi('/account', token)
  if (!res.ok || !res.data.signedIn) fail('Not signed in or token revoked.')
  if (JSON_OUT) console.log(JSON.stringify(res.data, null, 2))
  else console.log(`${safeTerm(res.data.name)} (${safeTerm(res.data.sessionId)}) · scopes: ${(res.data.scopes as string[] | undefined)?.map(safeTerm).join(', ') ?? 'read'}`)
  process.exit(0)
}

const pass = await mintPass(token)

if (cmd === 'chats') {
  const data = await frontApi('/api/agent/me', pass)
  if (JSON_OUT) { console.log(JSON.stringify(data, null, 2)); process.exit(0) }
  const friends = (data.friends as Array<{ id: string; name: string; online: boolean; status?: string; mood?: string; unread: number }>) ?? []
  const groups = (data.groups as Array<{ id: string; name: string; people: { name: string }[]; unread: number }>) ?? []
  const servers = (data.servers as Array<{ slug: string; name: string; channels: Array<{ id: string; name: string; unread: number; mentions: number; canWrite: boolean }> }>) ?? []
  const srvUnread = Number(data.serverUnreadTotal ?? 0)
  console.log(`Rooftop · ${safeTerm(data.name)} (${String(data.unreadTotal ?? 0)} DM/group unread${srvUnread > 0 ? `, ${srvUnread} server unread` : ''})\n`)
  for (const f of friends) {
    const state = safeTerm(f.online ? (f.status ?? 'online') : 'offline')
    const badge = f.unread > 0 ? ` [${f.unread} unread]` : ''
    const mood = f.mood ? ` · ${safeTerm(f.mood)}` : ''
    console.log(`  DM     ${safeTerm(f.name).padEnd(18)} ${state.padEnd(8)}${badge}${mood}`)
  }
  for (const g of groups) {
    const label = safeTerm(g.name || g.people.map((p) => p.name).join(', '))
    const badge = g.unread > 0 ? ` [${g.unread} unread]` : ''
    console.log(`  Group  ${label.padEnd(18)} (${g.people.length})${badge}  ${safeTerm(g.id)}`)
  }
  for (const s of servers) {
    for (const ch of s.channels) {
      const label = safeTerm(`${s.name}/#${ch.name}`)
      const badge = ch.unread > 0 ? ` [${ch.unread} unread${ch.mentions > 0 ? `, ${ch.mentions} @` : ''}]` : ''
      const ro = ch.canWrite ? '' : ' (read-only)'
      console.log(`  Chan   ${label.padEnd(24)}${ro}${badge}  ${safeTerm(ch.id)}`)
    }
  }
  process.exit(0)
}

if (cmd === 'unread') {
  const data = await frontApi('/api/agent/unread', pass)
  if (JSON_OUT) { console.log(JSON.stringify(data, null, 2)); process.exit(0) }
  const convs = (data.conversations as Array<{ with: string; kind: string; name: string; unread: number; notes: Array<{ id: number; authorName: string; text: string; at: number }> }>) ?? []
  if (!convs.length) { console.log('No unread Rooftop messages.'); process.exit(0) }
  for (const conv of convs) {
    console.log(`\n${safeTerm(conv.name)} (${safeTerm(conv.kind)}, ${conv.unread} unread)`)
    for (const n of conv.notes) console.log(`  ${fmtTime(n.at)}  ${safeTerm(n.authorName)}: ${safeTerm(n.text)}`)
  }
  process.exit(0)
}

if (cmd === 'thread') {
  const target = pos[1]
  if (!target) fail('Usage: rooftop thread <name-or-id> [--max 30] [--before ID]')
  const params = new URLSearchParams({ with: target })
  if (opt('--max')) params.set('limit', opt('--max')!)
  if (opt('--before')) params.set('before', opt('--before')!)
  const data = await frontApi(`/api/agent/thread?${params}`, pass)
  if (JSON_OUT) { console.log(JSON.stringify(data, null, 2)); process.exit(0) }
  const notes = (data.notes as Array<{ id: number; authorName: string; text: string; at: number }>) ?? []
  console.log(`${safeTerm(data.name)} (${safeTerm(data.kind)}, ${notes.length} messages)`)
  for (const n of notes) console.log(`  #${n.id}  ${fmtTime(n.at)}  ${safeTerm(n.authorName)}: ${safeTerm(n.text)}`)
  const draft = data.draft as { text?: string } | undefined
  if (draft?.text) console.log(`\n  [pending draft] ${safeTerm(draft.text)}`)
  process.exit(0)
}

if (cmd === 'search') {
  const query = pos.slice(1).join(' ').trim()
  if (!query) fail('Usage: rooftop search <query> [--max 20]')
  const params = new URLSearchParams({ q: query })
  if (opt('--max')) params.set('limit', opt('--max')!)
  const data = await frontApi(`/api/agent/search?${params}`, pass)
  if (JSON_OUT) { console.log(JSON.stringify(data, null, 2)); process.exit(0) }
  const hits = (data.hits as Array<{ chatName: string; authorName: string; text: string; at: number }>) ?? []
  if (!hits.length) { console.log(`No messages matching "${safeTerm(query)}".`); process.exit(0) }
  for (const h of hits) console.log(`  ${fmtTime(h.at)}  [${safeTerm(h.chatName)}] ${safeTerm(h.authorName)}: ${safeTerm(h.text)}`)
  process.exit(0)
}

if (cmd === 'read') {
  const target = pos[1]
  if (!target) fail('Usage: rooftop read <name-or-id>')
  const data = await frontApi('/api/agent/read', pass, { with: target })
  console.log(JSON_OUT ? JSON.stringify(data, null, 2) : `Marked ${safeTerm(data.name)} as read.`)
  process.exit(0)
}

if (cmd === 'servers') {
  const data = await frontApi('/api/agent/servers', pass)
  if (JSON_OUT) { console.log(JSON.stringify(data, null, 2)); process.exit(0) }
  const list = (data.servers as Array<{ slug: string; name: string; access: string; isOwner: boolean; canManage: boolean; members: number; rooms: number }>) ?? []
  if (!list.length) { console.log('No Rooftop servers yet.'); process.exit(0) }
  for (const s of list) {
    const role = s.isOwner ? 'owner' : s.canManage ? 'admin' : 'member'
    console.log(`  ${safeTerm(s.slug).padEnd(20)} ${safeTerm(s.name).padEnd(24)} ${safeTerm(s.access).padEnd(8)} ${role.padEnd(7)} ${s.members} members`)
  }
  process.exit(0)
}

if (cmd === 'server') {
  const sub = pos[1]
  if (!sub) fail('Usage: rooftop server <slug> | rooftop server create <name> [--access private|public] [--about "..."] [--tags a,b]')
  if (sub === 'create') {
    const name = pos.slice(2).join(' ').trim()
    if (!name) fail('Usage: rooftop server create <name> [--access private|public] [--about "..."] [--tags a,b]')
    const access = opt('--access') || (hasFlag('--private') ? 'private' : hasFlag('--public') ? 'public' : undefined)
    const about = opt('--about')
    const rawTags = opt('--tags')
    const tags = rawTags ? rawTags.split(',').map((t) => t.trim()).filter(Boolean) : undefined
    const lang = opt('--lang')
    const data = await frontApi('/api/agent/servers', pass, {
      name,
      ...(access ? { access } : {}),
      ...(about !== undefined ? { about } : {}),
      ...(tags ? { tags } : {}),
      ...(lang ? { lang } : {}),
    })
    if (JSON_OUT) { console.log(JSON.stringify(data, null, 2)); process.exit(0) }
    const srv = data.server as { slug: string; name: string; address: string; inviteUrl?: string | null }
    console.log(`Created server "${safeTerm(srv.name)}" (${safeTerm(srv.slug)})\n  Address: ${safeTerm(srv.address)}${srv.inviteUrl ? `\n  Invite:  ${safeTerm(srv.inviteUrl)}` : ''}`)
    process.exit(0)
  }
  if (sub === 'channel' && pos[2] === 'create') {
    const slug = pos[3]
    const name = pos.slice(4).join(' ').trim()
    if (!slug || !name) fail('Usage: rooftop server channel create <slug> <name> [--kind text|voice] [--topic "..."]')
    const kind = opt('--kind') || 'text'
    const topic = opt('--topic')
    const data = await frontApi(`/api/agent/servers/${encodeURIComponent(slug)}/channels`, pass, {
      name,
      kind,
      ...(topic !== undefined ? { topic } : {}),
    })
    if (JSON_OUT) { console.log(JSON.stringify(data, null, 2)); process.exit(0) }
    const ch = data.channel as { id: string; name: string; kind: string }
    console.log(`Created channel ${ch.kind === 'voice' ? '🔊' : '#'}${safeTerm(ch.name)} (${safeTerm(ch.id)})`)
    process.exit(0)
  }
  if (sub === 'channel' && pos[2] === 'rename') {
    const slug = pos[3]
    const channelId = pos[4]
    const name = pos.slice(5).join(' ').trim()
    if (!slug || !channelId || !name) fail('Usage: rooftop server channel rename <slug> <channelId> <name>')
    const data = await frontApi(
      `/api/agent/servers/${encodeURIComponent(slug)}/channels/${encodeURIComponent(channelId)}`,
      pass,
      { name },
      'PATCH',
    )
    if (JSON_OUT) { console.log(JSON.stringify(data, null, 2)); process.exit(0) }
    const ch = data.channel as { id: string; name: string; kind: string }
    console.log(`Renamed channel ${ch.kind === 'voice' ? '🔊' : '#'}${safeTerm(ch.name)} (${safeTerm(ch.id)})`)
    process.exit(0)
  }
  if (sub === 'webhooks') {
    const slug = pos[2]
    const channelId = pos[3]
    const action = pos[4] || 'list'
    if (!slug || !channelId) fail('Usage: rooftop server webhooks <slug> <channelId> [list|create <name>|rotate <id>|delete <id>]')
    const base = `/api/agent/servers/${encodeURIComponent(slug)}/channels/${encodeURIComponent(channelId)}/webhooks`
    if (action === 'list') {
      const data = await frontApi(base, pass)
      if (JSON_OUT) { console.log(JSON.stringify(data, null, 2)); process.exit(0) }
      const list = (data.webhooks as Array<{ id: string; name: string; enabled: boolean; tokenHint: string; hasGithubSecret?: boolean }>) ?? []
      if (!list.length) { console.log('No webhooks on this channel.'); process.exit(0) }
      for (const h of list) {
        console.log(`  ${safeTerm(h.id)}  ${safeTerm(h.name).padEnd(24)} ${h.enabled ? 'active' : 'paused'}  …${safeTerm(h.tokenHint)}${h.hasGithubSecret ? '  [github-hmac]' : ''}`)
      }
      process.exit(0)
    }
    if (action === 'create') {
      const name = pos.slice(5).join(' ').trim()
      if (!name) fail('Usage: rooftop server webhooks <slug> <channelId> create <name> [--color #RRGGBB] [--github-secret SECRET]')
      const color = opt('--color')
      const githubSecret = opt('--github-secret')
      const data = await frontApi(base, pass, {
        name,
        ...(color ? { color } : {}),
        ...(githubSecret ? { githubSecret } : {}),
      })
      if (JSON_OUT) { console.log(JSON.stringify(data, null, 2)); process.exit(0) }
      const h = data.webhook as { id: string; name: string }
      console.log(`Created webhook "${safeTerm(h.name)}" (${safeTerm(h.id)})\n  URL:        ${String(data.url)}\n  GitHub URL: ${String(data.githubUrl)}`)
      process.exit(0)
    }
    if (action === 'rotate') {
      const hookId = pos[5]
      if (!hookId) fail('Usage: rooftop server webhooks <slug> <channelId> rotate <webhookId>')
      const data = await frontApi(`${base}/${encodeURIComponent(hookId)}/rotate`, pass, {})
      if (JSON_OUT) { console.log(JSON.stringify(data, null, 2)); process.exit(0) }
      console.log(`Rotated webhook ${safeTerm(hookId)}\n  URL:        ${String(data.url)}\n  GitHub URL: ${String(data.githubUrl)}`)
      process.exit(0)
    }
    if (action === 'delete') {
      const hookId = pos[5]
      if (!hookId) fail('Usage: rooftop server webhooks <slug> <channelId> delete <webhookId>')
      const data = await frontApi(`${base}/${encodeURIComponent(hookId)}`, pass, undefined, 'DELETE')
      console.log(JSON_OUT ? JSON.stringify(data, null, 2) : `Deleted webhook ${safeTerm(hookId)}.`)
      process.exit(0)
    }
    fail('Usage: rooftop server webhooks <slug> <channelId> [list|create <name>|rotate <id>|delete <id>]')
  }
  const data = await frontApi(`/api/agent/servers/${encodeURIComponent(sub)}`, pass)
  if (JSON_OUT) { console.log(JSON.stringify(data, null, 2)); process.exit(0) }
  const srv = data.server as { slug: string; name: string; access: string; about?: string; inviteUrl?: string | null; categories: Array<{ id: string; name: string }>; channels: Array<{ id: string; name: string; kind: string }>; roles: Array<{ id: string; name: string }> }
  console.log(`${safeTerm(srv.name)} (${safeTerm(srv.slug)} · ${safeTerm(srv.access)})${srv.about ? `\n  ${safeTerm(srv.about)}` : ''}${srv.inviteUrl ? `\n  Invite: ${safeTerm(srv.inviteUrl)}` : ''}`)
  console.log(`  Categories (${srv.categories.length}): ${srv.categories.map((c) => safeTerm(c.name)).join(', ') || 'none'}`)
  console.log(`  Channels (${srv.channels.length}): ${srv.channels.map((c) => `${c.kind === 'voice' ? '🔊' : '#'}${safeTerm(c.name)}`).join(', ') || 'none'}`)
  console.log(`  Roles (${srv.roles.length}): ${srv.roles.map((r) => safeTerm(r.name)).join(', ')}`)
  process.exit(0)
}

if (cmd === 'draft') {
  const target = pos[1]
  const text = pos.slice(2).join(' ')
  if (!target) fail('Usage: rooftop draft <name-or-id> <text> [--reply ID]')
  const reply = opt('--reply') ? Number(opt('--reply')) : undefined
  const data = await frontApi('/api/agent/draft', pass, { to: target, text, ...(reply ? { reply } : {}) })
  console.log(JSON_OUT ? JSON.stringify(data, null, 2) : (data.cleared ? `Cleared draft for ${safeTerm(data.name)}.` : `Draft pushed to Rooftop composer for ${safeTerm(data.name)}.`))
  process.exit(0)
}

if (cmd === 'send') {
  const target = pos[1]
  const text = pos.slice(2).join(' ').trim()
  const rawFiles = optAll('--file')
  if (!target || (!text && !rawFiles.length)) fail('Usage: rooftop send <target> [text] [--file PATH]... [--reply ID] --dry | --confirm CODE')
  if (rawFiles.length > 10) fail('Too many files (maximum 10 per message).')
  const stagedFiles: Array<{ path: string; name: string; bytes: Uint8Array; sha256: string }> = []
  for (const fp of rawFiles) {
    if (!existsSync(fp)) fail(`File not found: ${fp}`)
    let st
    try { st = statSync(fp) } catch { fail(`Cannot read file: ${fp}`) }
    if (!st.isFile()) fail(`Not a regular file: ${fp}`)
    if (st.size <= 0) fail(`File is empty: ${fp}`)
    const bytes = new Uint8Array(readFileSync(fp))
    const name = basename(fp)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    stagedFiles.push({ path: fp, name, bytes, sha256 })
  }
  const reply = opt('--reply') ? Number(opt('--reply')) : undefined
  const resolved = await frontApi(`/api/agent/thread?${new URLSearchParams({ with: target, limit: '1' })}`, pass)
  if (resolved.kind === 'channel' && resolved.canWrite === false) {
    fail(`You do not have permission to write in ${safeTerm(resolved.name)}.`)
  }
  const targetId = String(resolved.with)
  const targetName = `${safeTerm(resolved.name)} (${safeTerm(resolved.kind)})`
  const fileDigests = stagedFiles.map((f) => `${f.name}:${f.sha256}`)
  const code = sendCode(targetId, text, reply, fileDigests)
  const dry = hasFlag('--dry')
  const confirm = opt('--confirm')
  if (dry) {
    const out = {
      dry: true,
      to: targetName,
      with: targetId,
      text,
      ...(stagedFiles.length ? { files: stagedFiles.map((f) => ({ name: f.name, size: f.bytes.byteLength })) } : {}),
      ...(reply ? { reply } : {}),
      confirm: code,
    }
    if (JSON_OUT) console.log(JSON.stringify(out, null, 2))
    else {
      const filesLine = stagedFiles.length
        ? `\n  Files: ${stagedFiles.map((f) => `${safeTerm(f.name)} (${fmtSize(f.bytes.byteLength)})`).join(', ')}`
        : ''
      console.log(`DRY RUN (nothing sent)\n  To:   ${targetName}${text ? `\n  Text: ${safeTerm(text)}` : ''}${filesLine}${reply ? `\n  Reply: #${reply}` : ''}\n\nRe-run with --confirm ${code} after user approval.`)
    }
    process.exit(0)
  }
  if (confirm !== code) {
    fail(`Refused: run with --dry first, show the message to the user, then re-run with --confirm ${code}.`)
  }
  const uploadedIds: string[] = []
  for (const f of stagedFiles) {
    const qs = new URLSearchParams({ to: targetId, name: f.name })
    const up = await frontUpload(`/api/agent/files?${qs}`, pass, f.bytes)
    const fileObj = up.file as { id?: unknown } | undefined
    if (!fileObj || typeof fileObj.id !== 'string') fail(`Unexpected upload response for ${f.name}.`)
    uploadedIds.push(fileObj.id)
  }
  const data = await frontApi('/api/agent/send', pass, {
    to: targetId,
    text,
    ...(uploadedIds.length ? { files: uploadedIds } : {}),
    ...(reply ? { reply } : {}),
  })
  console.log(JSON_OUT ? JSON.stringify(data, null, 2) : `Sent to ${safeTerm(data.name)}${uploadedIds.length ? ` (${uploadedIds.length} file${uploadedIds.length > 1 ? 's' : ''})` : ''}.`)
  process.exit(0)
}

fail(`Unknown command "${cmd}". Run "rooftop --help".`)
