import { appendFileSync } from 'node:fs'
import { createTransport, type Transporter } from 'nodemailer'

/**
 * Mail: what lets someone have an account the way they have one everywhere else. They give
 * their address, the server mails them a code, the code proves the address is theirs. No
 * password is ever made.
 *
 *   ROOFTOP_MAIL_URL    how mail leaves: smtp://user:pass@host:587 or smtps://user:pass@host:465,
 *                     as any mail provider gives it
 *   ROOFTOP_MAIL_FROM   who it comes from: « Night Shift <hello@example.com> »
 *
 * Without them the server has no mail, and people come in the older ways (a name, a passkey,
 * a code read on another device), unless configured live from `/admin`. `file:/path` instead of
 * an smtp address writes each mail as a line of JSON in that file, for tests and local checks.
 */
export type Mailer = (to: string, subject: string, text: string, html?: string) => Promise<void>

export interface SmtpConfig {
  host: string
  port: number
  secure: boolean
  requireTLS?: boolean
  user: string
  pass: string
  from: string
}

export type SmtpSource = 'admin' | 'env' | 'resend' | 'none'

/** Public view of SMTP configuration returned to `/admin` Owners (never includes the password). */
export interface SmtpPublicConfig {
  configured: boolean
  source: SmtpSource
  host: string
  port: number
  secure: boolean
  requireTLS?: boolean
  user: string
  hasPass: boolean
  from: string
}

export interface SmtpPatch {
  host?: unknown
  port?: unknown
  secure?: unknown
  requireTLS?: unknown
  user?: unknown
  pass?: unknown
  clearPass?: unknown
  from?: unknown
}

export interface SmtpTestInput extends SmtpPatch {
  to?: unknown
}

export interface MailService {
  getMailer(): Mailer | null
  status(): SmtpPublicConfig
  save(patch: SmtpPatch): { ok: true; status: SmtpPublicConfig } | { ok: false; error: string }
  clear(): SmtpPublicConfig
  test(input: SmtpTestInput): Promise<{ ok: true; to: string; source: SmtpSource } | { ok: false; error: string }>
}

/** An address as kept and compared: trimmed, lower case; '' when it is not one. */
export const cleanEmail = (raw: unknown): string => {
  const address = String(raw ?? '').trim().toLowerCase()
  return address.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ? address : ''
}

/** Validate an SMTP host (hostname or IPv4/IPv6 literal, zero whitespace/newlines/slashes). */
export const cleanSmtpHost = (raw: unknown): string => {
  const host = String(raw ?? '').trim().toLowerCase()
  if (!host || host.length > 253 || /[\s/\\@:?#]/.test(host)) return ''
  return /^[a-z0-9._-]+$/.test(host) ? host : ''
}

/** Validate an SMTP port (1..65535); defaults to 465 for implicit TLS or 587 for STARTTLS. */
export const cleanSmtpPort = (raw: unknown, secure: boolean): number | null => {
  if (raw === undefined || raw === null || raw === '') return secure ? 465 : 587
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null
  return n
}

/** Validate a From header (`noreply@example.com` or `Rooftop <noreply@example.com>`), blocking CRLF header injection. */
export const cleanSmtpFrom = (raw: unknown): string => {
  const value = String(raw ?? '').trim()
  if (!value || value.length > 254 || /[\r\n]/.test(value)) return ''
  if (cleanEmail(value)) return value
  const angle = /^([^<>]{1,120})<([^<>]+)>$/.exec(value)
  if (!angle) return ''
  const addr = cleanEmail(angle[2])
  const label = angle[1]!.trim()
  return addr && label ? `${label} <${addr}>` : ''
}

const isLoopbackSmtpHost = (host: string): boolean => {
  const h = host.toLowerCase()
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.localhost')
}

const defaultRequireTls = (host: string, port: number, secure: boolean): boolean =>
  !secure && port !== 25 && !isLoopbackSmtpHost(host)

/** Parse an `smtp://` or `smtps://` URL + From header into a structured `SmtpConfig` (returns null on invalid/file URL). */
export function parseSmtpUrl(url?: string, from?: string): SmtpConfig | null {
  if (!url || url.startsWith('file:')) return null
  try {
    const at = new URL(url)
    if (at.protocol !== 'smtp:' && at.protocol !== 'smtps:') return null
    const host = cleanSmtpHost(at.hostname)
    const secure = at.protocol === 'smtps:'
    const port = cleanSmtpPort(at.port || undefined, secure)
    const cleanFrom = cleanSmtpFrom(from)
    if (!host || !port || !cleanFrom) return null
    return {
      host,
      port,
      secure,
      ...(defaultRequireTls(host, port, secure) ? { requireTLS: true } : {}),
      user: at.username ? decodeURIComponent(at.username) : '',
      pass: at.password ? decodeURIComponent(at.password) : '',
      from: cleanFrom,
    }
  } catch {
    return null
  }
}

function buildTransport(cfg: SmtpConfig): Transporter {
  const enforceStartTls = !cfg.secure && (cfg.requireTLS ?? defaultRequireTls(cfg.host, cfg.port, cfg.secure))
  return createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    ...(enforceStartTls ? { requireTLS: true } : {}),
    ...(cfg.user ? { auth: { user: cfg.user, pass: cfg.pass } } : {}),
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 15_000,
  })
}

export function mailer(url = process.env.ROOFTOP_MAIL_URL, from = process.env.ROOFTOP_MAIL_FROM): Mailer | null {
  if (!url) return null
  if (url.startsWith('file:')) {
    const path = url.slice(5)
    return async (to, subject, text) => { appendFileSync(path, `${JSON.stringify({ to, subject, text, at: Date.now() })}\n`) }
  }
  if (!from) {
    console.error('[rooftop] ROOFTOP_MAIL_URL is set without ROOFTOP_MAIL_FROM: no mail will be sent.')
    return null
  }
  const cfg = parseSmtpUrl(url, from)
  if (!cfg) {
    console.error('[rooftop] Invalid ROOFTOP_MAIL_URL or ROOFTOP_MAIL_FROM: no mail will be sent.')
    return null
  }
  const transport = buildTransport(cfg)
  return async (to, subject, text, html) => {
    await transport.sendMail({ from: cfg.from, to, subject, text, ...(html ? { html } : {}) })
  }
}

interface SettingStore {
  setting(key: string): string | null
  setSetting(key: string, value: string): void
}

const SMTP_SETTING_KEY = 'smtp_config'

function readStoredSmtp(store: SettingStore): SmtpConfig | null {
  const raw = store.setting(SMTP_SETTING_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<SmtpConfig>
    const host = cleanSmtpHost(parsed.host)
    const secure = Boolean(parsed.secure)
    const port = cleanSmtpPort(parsed.port, secure)
    const from = cleanSmtpFrom(parsed.from)
    if (!host || !port || !from) return null
    const requireTLS = secure
      ? false
      : (typeof parsed.requireTLS === 'boolean' ? parsed.requireTLS : defaultRequireTls(host, port, secure))
    return {
      host,
      port,
      secure,
      requireTLS,
      user: typeof parsed.user === 'string' ? parsed.user.trim().slice(0, 254) : '',
      pass: typeof parsed.pass === 'string' ? parsed.pass.slice(0, 512) : '',
      from,
    }
  } catch {
    return null
  }
}

function validateSmtpPatch(patch: SmtpPatch, existing: SmtpConfig | null): { ok: true; cfg: SmtpConfig } | { ok: false; error: string } {
  const host = cleanSmtpHost(patch.host)
  if (!host) return { ok: false, error: 'invalid_host' }
  const secure = patch.secure === true || patch.secure === 'true' || patch.secure === 1
  const port = cleanSmtpPort(patch.port, secure)
  if (!port) return { ok: false, error: 'invalid_port' }
  const from = cleanSmtpFrom(patch.from)
  if (!from) return { ok: false, error: 'invalid_from' }
  const user = typeof patch.user === 'string' ? patch.user.trim().slice(0, 254) : ''
  const clearPass = patch.clearPass === true
  const rawPass = typeof patch.pass === 'string' ? patch.pass : ''
  const explicitRequireTls = patch.requireTLS !== undefined && patch.requireTLS !== null
    ? (patch.requireTLS === true || patch.requireTLS === 'true' || patch.requireTLS === 1)
    : undefined
  const requireTLS = secure ? false : (explicitRequireTls ?? defaultRequireTls(host, port, secure))
  // NEVER reuse the stored SMTP password when host, port, username changed OR when transport security
  // is lowered (prevents exfiltrating or downgrading the saved credential to plaintext).
  const existingRequireTls = existing
    ? (existing.secure ? false : (existing.requireTLS ?? defaultRequireTls(existing.host, existing.port, false)))
    : false
  const loweringSecurity = Boolean(
    existing && ((existing.secure && !secure) || (existingRequireTls && !secure && !requireTLS)),
  )
  const sameTarget = Boolean(
    existing
    && existing.host.toLowerCase() === host.toLowerCase()
    && existing.port === port
    && existing.user === user
    && !loweringSecurity,
  )
  const pass = clearPass ? '' : rawPass.length > 0 ? rawPass.slice(0, 512) : (sameTarget ? (existing?.pass ?? '') : '')
  return { ok: true, cfg: { host, port, secure, requireTLS, user, pass, from } }
}

/** Hot-reloadable mail service backed by SQLite `/admin` SMTP config with env/Resend fallback. */
export function openMailService(store: SettingStore, explicitMail?: Mailer | null): MailService {
  let storedSmtp: SmtpConfig | null = readStoredSmtp(store)
  let cachedSig = ''
  let cachedTransport: Transporter | null = null
  let cachedSend: Mailer | null = null

  const envUrl = (): string => (process.env.ROOFTOP_MAIL_URL ?? '').trim()
  const envFrom = (): string => (process.env.ROOFTOP_MAIL_FROM ?? '').trim()
  const resendOn = (): boolean => Boolean((process.env.RESEND_API_KEY ?? '').trim())

  const activeSmtp = (): { source: 'admin' | 'env'; cfg: SmtpConfig } | null => {
    if (storedSmtp) return { source: 'admin', cfg: storedSmtp }
    const envCfg = parseSmtpUrl(envUrl(), envFrom())
    if (envCfg) return { source: 'env', cfg: envCfg }
    return null
  }

  const transportFor = (cfg: SmtpConfig): { transport: Transporter; send: Mailer } => {
    const sig = JSON.stringify(cfg)
    if (cachedSig === sig && cachedTransport && cachedSend) {
      return { transport: cachedTransport, send: cachedSend }
    }
    const transport = buildTransport(cfg)
    const send: Mailer = async (to, subject, text, html) => {
      await transport.sendMail({ from: cfg.from, to, subject, text, ...(html ? { html } : {}) })
    }
    cachedSig = sig
    cachedTransport = transport
    cachedSend = send
    return { transport, send }
  }

  const invalidate = (): void => {
    cachedSig = ''
    cachedTransport = null
    cachedSend = null
  }

  const getMailer = (): Mailer | null => {
    if (explicitMail) return explicitMail
    const active = activeSmtp()
    if (active) return transportFor(active.cfg).send
    const url = envUrl()
    if (url.startsWith('file:')) return mailer(url, envFrom())
    return null
  }

  const status = (): SmtpPublicConfig => {
    if (storedSmtp) {
      return {
        configured: true,
        source: 'admin',
        host: storedSmtp.host,
        port: storedSmtp.port,
        secure: storedSmtp.secure,
        requireTLS: storedSmtp.secure ? false : (storedSmtp.requireTLS ?? defaultRequireTls(storedSmtp.host, storedSmtp.port, false)),
        user: storedSmtp.user,
        hasPass: storedSmtp.pass.length > 0,
        from: storedSmtp.from,
      }
    }
    const envCfg = parseSmtpUrl(envUrl(), envFrom())
    if (envCfg) {
      return {
        configured: true,
        source: 'env',
        host: envCfg.host,
        port: envCfg.port,
        secure: envCfg.secure,
        requireTLS: envCfg.secure ? false : (envCfg.requireTLS ?? defaultRequireTls(envCfg.host, envCfg.port, false)),
        user: envCfg.user,
        hasPass: envCfg.pass.length > 0,
        from: envCfg.from,
      }
    }
    if (envUrl().startsWith('file:') || explicitMail) {
      return {
        configured: true,
        source: 'env',
        host: envUrl().startsWith('file:') ? 'file' : 'custom',
        port: 587,
        secure: false,
        requireTLS: false,
        user: '',
        hasPass: false,
        from: envFrom(),
      }
    }
    if (resendOn()) {
      return {
        configured: true,
        source: 'resend',
        host: '',
        port: 587,
        secure: false,
        requireTLS: false,
        user: '',
        hasPass: false,
        from: (process.env.MAIL_FROM || envFrom()).trim(),
      }
    }
    return {
      configured: false,
      source: 'none',
      host: '',
      port: 587,
      secure: false,
      requireTLS: false,
      user: '',
      hasPass: false,
      from: '',
    }
  }

  const save = (patch: SmtpPatch): { ok: true; status: SmtpPublicConfig } | { ok: false; error: string } => {
    const checked = validateSmtpPatch(patch, storedSmtp)
    if (!checked.ok) return checked
    store.setSetting(SMTP_SETTING_KEY, JSON.stringify(checked.cfg))
    storedSmtp = checked.cfg
    invalidate()
    return { ok: true, status: status() }
  }

  const clear = (): SmtpPublicConfig => {
    store.setSetting(SMTP_SETTING_KEY, '')
    storedSmtp = null
    invalidate()
    return status()
  }

  const test = async (input: SmtpTestInput): Promise<{ ok: true; to: string; source: SmtpSource } | { ok: false; error: string }> => {
    const to = cleanEmail(input.to)
    if (!to) return { ok: false, error: 'invalid_to' }
    const subject = 'Rooftop SMTP test'
    const text = 'Your Rooftop server SMTP configuration works.\n\nLogin codes will be delivered through this mail server.\n'
    const hasDraft = input.host !== undefined && String(input.host).trim() !== ''
    if (hasDraft) {
      const existing = storedSmtp ?? parseSmtpUrl(envUrl(), envFrom())
      const checked = validateSmtpPatch(input, existing)
      if (!checked.ok) return checked
      const transport = buildTransport(checked.cfg)
      try {
        await transport.verify()
        await transport.sendMail({ from: checked.cfg.from, to, subject, text })
        return { ok: true, to, source: 'admin' }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message.slice(0, 240) : 'smtp_error' }
      }
    }
    const active = activeSmtp()
    if (active) {
      const { transport, send } = transportFor(active.cfg)
      try {
        await transport.verify()
        await send(to, subject, text)
        return { ok: true, to, source: active.source }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message.slice(0, 240) : 'smtp_error' }
      }
    }
    const fallback = getMailer()
    if (fallback) {
      try {
        await fallback(to, subject, text)
        return { ok: true, to, source: 'env' }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message.slice(0, 240) : 'smtp_error' }
      }
    }
    return { ok: false, error: 'not_configured' }
  }

  return { getMailer, status, save, clear, test }
}

/** How long a mailed code lasts, how many wrong answers it survives, and how often one may be asked for. */
const TTL = 10 * 60 * 1000
const TRIES = 5
// ROOFTOP_MAIL_APART shortens the wait between two mails to one address: for tests, which cannot wait.
const APART = Number(process.env.ROOFTOP_MAIL_APART ?? 30 * 1000)
const PER_HOUR = 5
const EVERYONE_PER_HOUR = 300

/**
 * The codes mailed and not yet used, by address. Kept in memory: a restart asks people to ask
 * again, which costs them one mail.
 */
export function mailCodes(send: Mailer, place: () => string) {
  const held = new Map<string, { code: string; until: number; tries: number; sent: number[] }>()
  const all: number[] = []
  const digits = (): string => {
    let out = ''
    while (out.length < 6) for (const byte of crypto.getRandomValues(new Uint8Array(8))) if (byte < 250 && out.length < 6) out += String(byte % 10)
    return out
  }
  return {
    /** Mail a code to an address. 'slow' when it, or everyone together, asked too often. */
    async ask(address: string, lang: 'fr' | 'en' = 'en'): Promise<'sent' | 'slow' | 'failed'> {
      const now = Date.now()
      while (all.length && now - all[0]! > 3600_000) all.shift()
      const mine = held.get(address) ?? { code: '', until: 0, tries: 0, sent: [] }
      mine.sent = mine.sent.filter((at) => now - at < 3600_000)
      if (all.length >= EVERYONE_PER_HOUR || mine.sent.length >= PER_HOUR || (mine.sent.length && now - mine.sent[mine.sent.length - 1]! < APART)) return 'slow'
      mine.code = digits()
      mine.until = now + TTL
      mine.tries = 0
      mine.sent.push(now)
      all.push(now)
      held.set(address, mine)
      try {
        if (lang === 'fr') await send(address, `${mine.code} est ton code pour ${place()}`, `Ton code pour ${place()} : ${mine.code}\n\nIl marche dix minutes. Si tu ne l'as pas demandé, ignore ce mail : rien ne se passe sans le code.\n`)
        else await send(address, `${mine.code} is your code for ${place()}`, `Your code for ${place()}: ${mine.code}\n\nIt works for ten minutes. If you did not ask for it, ignore this mail: nothing happens without the code.\n`)
        return 'sent'
      } catch (error) {
        console.error('[rooftop] mail', error instanceof Error ? error.message : error)
        mine.code = ''
        return 'failed'
      }
    },
    /** Whether a code is the one mailed to an address. `use` spends it; a wrong answer costs one of its tries. */
    check(address: string, raw: unknown, use: boolean): boolean {
      const mine = held.get(address)
      const code = String(raw ?? '').replace(/\D/g, '')
      if (!mine?.code || mine.until < Date.now()) return false
      if (code.length !== 6 || code !== mine.code) {
        mine.tries += 1
        if (mine.tries >= TRIES) mine.code = ''
        return false
      }
      if (use) mine.code = ''
      return true
    },
  }
}
