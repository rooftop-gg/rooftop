import { join } from 'node:path'
import { ACCOUNT_KEY_LEGACY, AGENT_SCOPES, type AgentScope, type PublicKeyJwk } from '../../shared/account'
import type { AuthMethodsInfo } from '../../shared/protocol'
import { readBoundedJson } from '../host/front/body'
import { trustedClientIp } from '../place/request'
import type { Listener } from '../place/types'
import { toPublicAuthMethods, type AuthMethodsConfig } from '../services/auth-methods'
import type { Mailer } from '../services/mail'
import { foldConfusables, hasForbiddenIdentityText, isReservedOfficialName } from '../services/safety'
import { hasConfusableMixedScripts } from '../../shared/sign-in'
import {
  hmacHex,
  isHashedToken,
  loadOrCreateSigningKey,
  normalizePairCode,
  randomHex,
  randomOtp,
  randomPairCode,
  sealPairingToken,
  sessionIdOf,
  sha256,
  signAccountPass,
  signEs256Payload,
  timingSafeEqualStr,
  TOKEN_HASH_PREFIX,
  tokenDigest,
  unsealPairingToken,
  type SigningKeyMaterial,
} from './crypto'
import { canonicalEmail, hasValidEmailMx, isDisposableDomain, isValidEmail, normalizeEmailInput } from './email-guard'
import { buildGoodbyeReport, goodbyeAnswer, goodbyeFrom, renderGoodbyeEmail, type GoodbyeAccountContext, type GoodbyeReport } from './goodbye-mail'
import { parseMailLocale, renderOtpEmail, type MailLocale } from './otp-mail'
import { sendWithResend, type SentMail } from './resend'
import { openAccountDb, PENDING_UNVERIFIED_TTL, PENDING_VERIFIED_TTL, TEAM_AGENT_TTL } from './schema'
import { verifyAccountPasskeyAssertion, verifyAccountPasskeyRegistration } from './passkey'
import { countryOf, signupLang } from './signup-alert'

const PSEUDO_RE = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{2,15}$/u
const RESERVED = new Set(['admin', 'rooftop', 'support', 'moderator', 'system'])
const COOKIE = 'rooftop.session_token'
const SESSION_TTL = 90 * 24 * 3600 * 1000
const FRESH_TTL = 15 * 60 * 1000
const OTP_TTL = 10 * 60 * 1000
const OTP_GRACE = 60 * 1000
const OTP_COOLDOWN = 30 * 1000
const OTP_HMAC_PREFIX = 'hmac:'
const RATE_15M = 15 * 60 * 1000
const RATE_24H = 24 * 3600 * 1000
const OTP_IP_15M_MAX = 5
const OTP_IP_24H_MAX = 15
const OTP_CANON_15M_MAX = 5
const OTP_CANON_24H_MAX = 20
const OTP_VERIFY_EMAIL_24H_MAX = 30
const OTP_GLOBAL_15M_DEFAULT = 120
const OTP_GLOBAL_24H_DEFAULT = 1500
const NAMED_IP_15M_MAX = 60
const ACCOUNT_JSON_MAX_BYTES = 32_768
const SIGNUP_IP_24H_MAX = 3
const SIGNUP_STANDALONE_IP_24H_MAX = 10
const PW_MIN_LEN = 8
const PW_MAX_LEN = 128
const PW_SIGNIN_IP_15M_MAX = 20
const PW_SIGNIN_EMAIL_15M_MAX = 10
const PW_SIGNUP_IP_15M_MAX = 15
const PW_HASH_OPTS = { algorithm: 'argon2id', memoryCost: 19456, timeCost: 2 } as const
let dummyPasswordHashPromise: Promise<string> | null = null
const getDummyPasswordHash = (): Promise<string> => {
  if (!dummyPasswordHashPromise) dummyPasswordHashPromise = Bun.password.hash('rooftop-dummy-timing-guard-v1', PW_HASH_OPTS)
  return dummyPasswordHashPromise
}
const DEVICE_LABEL_MAX = 32
const SESSION_TOUCH_EVERY = 60 * 1000
const SESSION_RENEW_EVERY = 24 * 3600 * 1000
const AGENT_TOKEN_PREFIX = 'rta_'
const AGENT_SESSION_TTL = 365 * 24 * 3600 * 1000
const AGENTS_MAX = 10
const agentTtl = (scopes: readonly AgentScope[]): number => scopes.includes('team') ? TEAM_AGENT_TTL : AGENT_SESSION_TTL
const PAIR_TTL = 10 * 60 * 1000
const PAIR_POLL_INTERVAL_SEC = 5
const PAIR_POLL_IP_15M_MAX = 360
const PAIR_POLL_RETRY_AFTER_SEC = 10
const PASSKEY_CHALLENGE_TTL = 5 * 60_000
const proven = (at: number | null, now: number): boolean => at !== null && now - at < FRESH_TTL
const PAIR_POLL_PREFIX = 'rtp_'

type DeviceKind = 'desktop' | 'web' | 'ios' | 'android' | 'agent'
interface DeviceMeta {
  kind: DeviceKind
  os: string
  browser: string
  version: string
  location: string
}

export interface AccountServiceOptions {
  dataDir: string
  /** Explicit ES256 private JWK JSON (ROOFTOP_ACCOUNT_SIGNING_KEY). */
  signingKey?: string
  /** Auto-generate a 0600 `.account-signing.jwk` in dataDir when no explicit key is provided. */
  autoGenerateKey?: boolean
  /** Shared secret authenticating X-Rooftop-Client-IP / Geo / Public-Origin forwarded by the edge proxy. */
  proxySecret?: string
  /** Hosted domain (e.g. `rooftop.gg`), used for first-party pass claims & agent audience checks. */
  domain?: string
  /** Public app origin (e.g. `https://rooftop.gg`). */
  appOrigin?: string
  /** Extra allowed web origins for cookie-authenticated POST calls. */
  allowedOrigins?: Iterable<string>
  /** Optional SMTP/file mailer fallback when RESEND_API_KEY is not set. */
  mail?: Mailer | null
  /** Optional hot-reloadable mailer resolver (takes precedence over static `mail`). */
  getMail?: () => Mailer | null
  /** True when SMTP was explicitly configured from `/admin` (takes precedence over RESEND_API_KEY). */
  hasAdminSmtp?: () => boolean
  /** Hot-reloadable login methods policy (emailCode, emailPassword, passkey). */
  getAuthMethods?: () => AuthMethodsConfig
  /** Optional custom MX verifier (deterministic tests). */
  checkMx?: (domain: string) => Promise<boolean>
  /** Authorizes GET /account/admin/directory directly against local RBAC Owner status. */
  isOwner?: (accountId: string) => boolean
  /** Whether an account is in the team: only then does an agent of theirs get the `team` scope. */
  isStaff?: (accountId: string) => boolean
  /** Our own accounts (a monitor, a load test): in no count of sign-ups or sign-ins (`counts/internal.ts`). */
  internal?: { has(accountId: string): boolean; ids(): ReadonlySet<string> }
  /** Whether this browser has the back office open for that account, and with `recent`, was proved minutes ago. */
  adminOpen?: (request: Request, accountId: string, recent?: boolean) => boolean
  /** Invoked when a user deletes their own account via POST /account/delete. */
  onAccountDeleted?: (accountId: string) => void
  /** Anonymous coarse account context read right before deletion (counts + OS/version only, zero PII). */
  goodbyeContext?: (accountId: string) => GoodbyeAccountContext | null
  /** Why someone deleted their account, in their words and with nothing of who they were; called once the account is gone. */
  onGoodbye?: (report: GoodbyeReport) => void
  /** Invoked when one or more sessions are revoked/signed out so live sockets and in-flight passes terminate immediately. */
  onSessionRevoked?: (accountId: string, opts: { sid?: string; keepSid?: string; all?: boolean }) => void
  /** Invoked when a fresh session is created so Home/Place revocation windows allow the new session immediately. */
  onSessionCreated?: (accountId: string, sid: string) => void
  /** Include legacy `rooftop-account-1` key in `/account/jwks.json` during zero-downtime key rotation. */
  includeLegacyJwks?: boolean
  /** Global OTP send cap per 15 min across all IPs/emails (default 120, env ROOFTOP_OTP_GLOBAL_15M_MAX). */
  globalOtp15mMax?: number
  /** Global OTP send cap per 24 h across all IPs/emails (default 1500, env ROOFTOP_OTP_GLOBAL_24H_MAX). */
  globalOtp24hMax?: number
}

export interface AccountProof {
  /** Whether that session is still open: signed out anywhere, it is not. */
  alive(account: string, sid: string): boolean
  /** The name its owner gave an agent. */
  labelOf(account: string, sid: string): string
  /** When the session was proved by a code from the mail, if minutes ago. */
  provedAt(account: string, sid: string): number | null
  ask(account: string, origin: string): { challenge: string; rpId: string; ids: string[] }
  /** A passkey's answer, with the fingerprint, face or lock checked by the device. */
  check(account: string, sid: string, given: Record<string, unknown>): boolean
}

export interface NamedAccountSummary {
  account: string
  name: string
  createdAt: number
}

/** Where one named account came from, without saying whose it is once the account id is dropped. */
export interface SignupOrigin {
  account: string
  at: number
  /** Cleaned UTM source, or '' when the link carried none. */
  source: string
  /** ISO country of its earliest session still on record, or ''. */
  country: string
}

export interface AccountService {
  readonly publicKey: PublicKeyJwk
  findByName(name: string): string | null
  listUsers(): { id: string; email: string; name: string | null; createdAt: number }[]
  hasUser(userId: string): boolean
  revokeAllSessions(userId: string): void
  deleteUser(userId: string): boolean
  nameOf(id: string): string | null
  listNamedAccounts(): NamedAccountSummary[]
  signupOrigins(): SignupOrigin[]
  pendingSignupCount(): number
  hasAccount(id: string): boolean
  isUploadTrusted(id: string, minAgeMs?: number, now?: number): boolean
  totalUserCount(): number
  isSidRevoked(account: string, sid?: string): boolean
  /** The account is there, and so is this session of it. */
  stands(account: string, sid?: string): boolean
  authMethods(): AuthMethodsInfo
  readonly proof: AccountProof
  flushPendingDeletes(): void
  handle(request: Request, url: URL, bun?: Listener): Promise<Response>
  close(): void
}

const cleanScopes = (raw: unknown): AgentScope[] => {
  if (raw === undefined) return ['read', 'draft', 'send']
  const wanted = new Set<string>(['read'])
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && (AGENT_SCOPES as readonly string[]).includes(item)) wanted.add(item)
    }
  }
  return AGENT_SCOPES.filter((s) => wanted.has(s))
}

const parseScopes = (raw: string | null): AgentScope[] => {
  if (!raw) return ['read']
  const parts = new Set(raw.split(',').map((s) => s.trim()))
  parts.add('read')
  return AGENT_SCOPES.filter((s) => parts.has(s))
}

const cleanDeviceLabel = (raw: unknown): string =>
  typeof raw === 'string' ? raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, DEVICE_LABEL_MAX) : ''

const cleanVersion = (raw: unknown): string => {
  const s = String(raw ?? '').trim().replace(/^v/i, '')
  const major = /^(\d{1,5})(?:\.\d+)*$/.exec(s)?.[1]
  return major ?? s.slice(0, 16)
}

const osName = (raw: string): string => {
  const s = raw.toLowerCase()
  if (s === 'darwin' || s.includes('mac')) return 'macOS'
  if (s === 'win32' || s.includes('win')) return 'Windows'
  if (s === 'linux' || s.includes('linux')) return 'Linux'
  if (s === 'ios' || s.includes('iphone') || s.includes('ipad')) return 'iOS'
  if (s === 'android' || s.includes('android')) return 'Android'
  return ''
}

const cleanUtm = (raw: unknown): string =>
  typeof raw === 'string' ? raw.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '').slice(0, 64) : ''

function parseUtm(request: Request, trustedProxy: boolean): { source: string; medium: string; campaign: string } | null {
  const fromHeader = trustedProxy ? request.headers.get('x-rooftop-utm') : null
  const raw = fromHeader || (() => {
    const c = request.headers.get('cookie') ?? ''
    const m = /(?:^|;\s*)rt_utm=([^;]+)/.exec(c)
    if (!m?.[1]) return ''
    try { return decodeURIComponent(m[1]) } catch { return '' }
  })()
  if (!raw || raw.length > 512) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const source = cleanUtm(parsed.source ?? parsed.s)
    const medium = cleanUtm(parsed.medium ?? parsed.m)
    const campaign = cleanUtm(parsed.campaign ?? parsed.c)
    if (!source && !campaign) return null
    return { source: source || 'direct', medium, campaign }
  } catch {
    return null
  }
}

function cookieToken(request: Request): string | null {
  const raw = request.headers.get('cookie') ?? ''
  const match = new RegExp(`(?:^|;\\s*)${COOKIE.replace('.', '\\.')}=([^;]+)`).exec(raw)
  return match?.[1] ?? null
}

function bearerAgentToken(request: Request): string | null {
  const raw = request.headers.get('authorization') ?? ''
  const match = /^Bearer\s+(rta_[a-f0-9]{32,128})$/i.exec(raw.trim())
  return match?.[1] ?? null
}

function setCookie(token: string, secure: boolean, maxAge = 7776000): string {
  return `${COOKIE}=${token}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
}

function detectDevice(request: Request, trustedLocation: string): DeviceMeta {
  let kind: DeviceKind | '' = ''
  let os = ''
  let browser = ''
  let version = ''
  const rawHeader = request.headers.get('x-rooftop-device')
  if (rawHeader && rawHeader.length <= 512) {
    try {
      const parsed = JSON.parse(rawHeader) as Record<string, unknown>
      if (parsed.kind === 'desktop' || parsed.kind === 'web' || parsed.kind === 'ios' || parsed.kind === 'android') {
        kind = parsed.kind
      }
      if (typeof parsed.os === 'string') os = osName(parsed.os) || parsed.os.trim().slice(0, 20)
      if (typeof parsed.browser === 'string') browser = parsed.browser.trim().slice(0, 20)
      if (parsed.version !== undefined) version = cleanVersion(parsed.version)
    } catch { /* ignore malformed device hint */ }
  }
  const ua = request.headers.get('user-agent') ?? ''
  const desktop = /Rooftop\/([0-9.]+)\s*\(([^)]+)\)/i.exec(ua)
  if (desktop) {
    if (!kind) kind = 'desktop'
    if (!version) version = cleanVersion(desktop[1])
    if (!os) os = osName(desktop[2] ?? '')
  } else {
    if (!os) {
      if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS'
      else if (/Android/i.test(ua)) os = 'Android'
      else if (/Windows/i.test(ua)) os = 'Windows'
      else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS'
      else if (/Linux/i.test(ua)) os = 'Linux'
    }
    if (!kind) kind = 'web'
    if (kind === 'web' && !browser) {
      if (/Edg\//i.test(ua)) browser = 'Edge'
      else if (/Firefox\//i.test(ua)) browser = 'Firefox'
      else if (/Chrome\//i.test(ua) || /Chromium\//i.test(ua)) browser = 'Chrome'
      else if (/Safari\//i.test(ua)) browser = 'Safari'
    }
  }
  return { kind: kind || 'web', os, browser, version, location: trustedLocation }
}

interface UserRow {
  id: string
  email: string
  name: string | null
  lang: string | null
  servers: string
  prefs: string | null
  created_at: number
  utm_source: string | null
  utm_medium: string | null
  utm_campaign: string | null
  password_hash: string | null
  pair_revoked_at: number
  session_id: string | null
  session_kind: string | null
  session_version: string | null
  session_location: string | null
  session_scopes: string | null
  /** When this session last proved who holds it: a code read in their mail, or a passkey made that way. */
  session_proved_at: number | null
  session_created_at: number
  session_expires_at: number
  session_last_seen_at: number | null
  stored_token: string
  is_pending?: boolean
  email_verified_at?: number | null
}

interface ActiveUser extends UserRow {
  sessionId: string
  storedToken: string
  isAgent: boolean
  scopes: AgentScope[]
}

/**
 * Opens the built-in sovereign `/account/*` service backed by `${dataDir}/accounts.db`.
 * Returns `null` when neither an explicit signing key nor standalone auto-generation is enabled.
 */
export function openAccountService(options: AccountServiceOptions): AccountService | null {
  const signing: SigningKeyMaterial | null = loadOrCreateSigningKey(
    options.dataDir,
    options.signingKey,
    Boolean(options.autoGenerateKey),
  )
  if (!signing) return null

  const db = openAccountDb(join(options.dataDir, 'accounts.db'))
  const rateSecret = sha256(`rooftop-account-rate-v1:${signing.canonicalSecret}`)
  const otpSecret = sha256(`rooftop-account-otp-v1:${signing.canonicalSecret}`)
  const otpDigest = (email: string, code: string): string => `${OTP_HMAC_PREFIX}${hmacHex(otpSecret, `${email}:${code}`)}`
  const matchesOtp = (stored: string | null | undefined, email: string, code: string): boolean => {
    if (!stored) return false
    if (stored.startsWith(OTP_HMAC_PREFIX)) return timingSafeEqualStr(stored, otpDigest(email, code))
    // Backwards-compatible verification for in-flight 10-min OTP rows created before HMAC upgrade.
    return timingSafeEqualStr(stored, sha256(`${email}:${code}`))
  }
  const domain = (options.domain ?? '').trim().toLowerCase()
  const appOrigin = (options.appOrigin ?? '').trim().replace(/\/$/, '')
  const extraOrigins = new Set<string>()
  const parseCap = (opt: number | undefined, envVal: string | undefined, fallback: number): number => {
    if (typeof opt === 'number' && Number.isFinite(opt) && opt > 0) return Math.floor(opt)
    const n = Number(envVal ?? '')
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
  }
  const otpGlobal15mMax = parseCap(options.globalOtp15mMax, process.env.ROOFTOP_OTP_GLOBAL_15M_MAX, OTP_GLOBAL_15M_DEFAULT)
  const otpGlobal24hMax = parseCap(options.globalOtp24hMax, process.env.ROOFTOP_OTP_GLOBAL_24H_MAX, OTP_GLOBAL_24H_DEFAULT)
  let lastGlobalOtpAlertAt = 0
  if (appOrigin) {
    try { extraOrigins.add(new URL(appOrigin).origin) } catch { /* ignore */ }
  }
  for (const o of options.allowedOrigins ?? []) {
    try { extraOrigins.add(new URL(o).origin) } catch { /* ignore */ }
  }

  const countHits = (key: string, since: number): number => {
    const row = db.query('SELECT COUNT(*) AS n FROM account_rate_hits WHERE key = ? AND at > ?').get(key, since) as { n: number } | null
    return Number(row?.n ?? 0)
  }

  let rateHitWrites = 0
  const recordHit = (key: string, now: number): void => {
    db.query('INSERT INTO account_rate_hits (key, at) VALUES (?, ?)').run(key, now)
    rateHitWrites += 1
    if (rateHitWrites % 50 === 0) db.query('DELETE FROM account_rate_hits WHERE at < ?').run(now - RATE_24H)
  }

  let otpWrites = 0
  let authEventWrites = 0
  const recordAuthEvent = (event: string, detail: string, platform: string, locale: string): void => {
    const now = Date.now()
    const day = new Date(now).toISOString().slice(0, 10)
    try {
      db.query(
        `INSERT INTO account_auth_events (day, event, detail, platform, lang, count) VALUES (?, ?, ?, ?, ?, 1)
         ON CONFLICT(day, event, detail, platform, lang) DO UPDATE SET count = count + 1`,
      ).run(day, event, detail, platform, locale)
      authEventWrites += 1
      if (authEventWrites % 200 === 0) {
        const keepSinceDay = new Date(now - 90 * 24 * 3600 * 1000).toISOString().slice(0, 10)
        db.query('DELETE FROM account_auth_events WHERE day < ?').run(keepSinceDay)
      }
    } catch {
      /* never fail auth flow on telemetry insert */
    }
  }

  const isTrustedProxy = (request: Request): boolean => {
    const secret = (options.proxySecret ?? process.env.ROOFTOP_ACCOUNT_PROXY_SECRET ?? '').trim()
    if (!secret) return false
    const provided = (request.headers.get('x-rooftop-proxy-secret') ?? '').trim()
    return Boolean(provided) && timingSafeEqualStr(provided, secret)
  }

  const publicOriginOf = (request: Request, url: URL, trustedProxy: boolean): string => {
    if (trustedProxy) {
      const raw = (request.headers.get('x-rooftop-public-origin') ?? '').trim()
      if (raw) {
        try {
          const parsed = new URL(raw)
          if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin
        } catch { /* fallback */ }
      }
    }
    return appOrigin || url.origin
  }

  const clientIpHash = (request: Request, bun: Listener | undefined, trustedProxy: boolean): string => {
    const rawIp = trustedProxy
      ? (request.headers.get('x-rooftop-client-ip') ?? '').trim().slice(0, 64)
      : (bun ? trustedClientIp(request, bun) : '')
    return rawIp ? hmacHex(rateSecret, `ip:${rawIp}`) : ''
  }

  const allowedOrigin = (request: Request, url: URL, publicOrigin: string): boolean => {
    if (request.method !== 'POST') return true
    if (bearerAgentToken(request)) return true
    const path = url.pathname.replace(/\/+$/, '') || '/account'
    const origin = request.headers.get('origin')
    if (!origin) {
      if (path === '/account/agents/pair' || path === '/account/agents/pair/poll') return true
      // Non-browser native clients (desktop/iOS/Android) may omit Origin; browsers always send Origin or Sec-Fetch-* on POST
      // and cannot attach custom x-rooftop-device headers cross-origin without triggering a CORS preflight with Origin.
      const isBrowserFetch = Boolean(request.headers.get('sec-fetch-site') || request.headers.get('sec-fetch-mode'))
      const hasNativeMarker = Boolean(request.headers.get('x-rooftop-device') || /^Rooftop\//i.test(request.headers.get('user-agent') ?? ''))
      return !isBrowserFetch && hasNativeMarker
    }
    return origin === url.origin || origin === publicOrigin || extraOrigins.has(origin)
  }

  const isReviewAccount = (candidate: string): boolean => {
    const revEmail = (process.env.REVIEW_EMAIL ?? '').trim().toLowerCase()
    const revCode = (process.env.REVIEW_CODE ?? '').trim()
    return !!revEmail && !!revCode && /^\d{6}$/.test(revCode) && candidate === revEmail
  }

  /** Who writes to this person if they delete their account without saying why; nobody for our own accounts, or without a name. */
  const goodbyeWriter = (who: ActiveUser): string =>
    domain && who.name && !who.is_pending && !who.isAgent && !isReviewAccount(who.email) && !options.internal?.has(who.id) ? goodbyeFrom() : ''

  const postZenhook = (url: string | undefined, payload: Record<string, unknown>): void => {
    const target = url?.trim()
    if (!target) return
    void fetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'rooftop-account', ...payload }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => undefined)
  }

  const currentAuthMethods = (): AuthMethodsConfig =>
    options.getAuthMethods
      ? options.getAuthMethods()
      : { emailCode: true, emailPassword: false, passkey: true }

  const isEmailCodeReady = (): boolean => {
    const activeMail = options.getMail ? options.getMail() : (options.mail ?? null)
    if (activeMail || (process.env.RESEND_API_KEY ?? '').trim() || process.env.ROOFTOP_MAIL_LOG === '1') return true
    const countRow = db.query('SELECT COUNT(*) AS n FROM account_users').get() as { n: number } | null
    return (countRow?.n ?? 0) === 0
  }

  const authMethods = (): AuthMethodsInfo => toPublicAuthMethods(currentAuthMethods(), isEmailCodeReady())

  const canLogCode = (email: string): boolean => {
    if (process.env.ROOFTOP_MAIL_LOG === '1') return true
    const countRow = db.query('SELECT COUNT(*) AS n FROM account_users').get() as { n: number } | null
    if ((countRow?.n ?? 0) === 0) return true
    const row = db.query('SELECT id FROM account_users WHERE email = ?').get(email) as { id: string } | null
    return Boolean(row && options.isOwner?.(row.id))
  }

  const sendCodeEmail = async (
    email: string,
    code: string,
    mailLocale: MailLocale,
  ): Promise<SentMail> => {
    const { subject, text, html } = renderOtpEmail(code, mailLocale)
    const activeMail = options.getMail ? options.getMail() : (options.mail ?? null)
    const adminSmtp = Boolean(activeMail && options.hasAdminSmtp?.())
    if (adminSmtp && activeMail) {
      try {
        await activeMail(email, subject, text, html)
        return { ok: true }
      } catch {
        return { ok: false, code: 'smtp_error' }
      }
    }
    if ((process.env.RESEND_API_KEY ?? '').trim()) {
      const from = (process.env.MAIL_FROM || process.env.ROOFTOP_MAIL_FROM || '').trim()
      if (!from) return { ok: false, code: 'missing_from' }
      const replyTo = (process.env.MAIL_REPLY_TO || '').trim()
      return sendWithResend({ from, replyTo, to: email, subject, text, html })
    }
    if (activeMail) {
      try {
        await activeMail(email, subject, text, html)
        return { ok: true }
      } catch {
        return { ok: false, code: 'smtp_error' }
      }
    }
    if (canLogCode(email)) {
      console.log(`\n  [rooftop] Login code for ${email}: ${code} (valid 10 min; configure ROOFTOP_MAIL_URL for SMTP email delivery)\n`)
      return { ok: true }
    }
    return { ok: false, code: 'missing_key' }
  }

  const purgeExpiredPending = (now = Date.now()) => {
    const expired = db.query('SELECT id FROM pending_signups WHERE expires_at < ?').all(now) as { id: string }[]
    if (expired.length === 0) return
    db.transaction(() => {
      const delSess = db.query('DELETE FROM account_sessions WHERE user_id = ?')
      const delPk = db.query('DELETE FROM account_passkeys WHERE user_id = ?')
      const delCh = db.query('DELETE FROM account_passkey_challenges WHERE user_id = ?')
      const delPair = db.query('DELETE FROM agent_pairings WHERE approved_user_id = ?')
      const queueDel = options.onAccountDeleted
        ? db.query('INSERT OR REPLACE INTO account_pending_deletes (account_id, requested_at) VALUES (?, ?)')
        : null
      for (const p of expired) {
        delSess.run(p.id)
        delPk.run(p.id)
        delCh.run(p.id)
        delPair.run(p.id)
        queueDel?.run(p.id, now)
      }
      db.query('DELETE FROM pending_signups WHERE expires_at < ?').run(now)
    })()
    for (const p of expired) markRevoked(p.id, { all: true })
    if (options.onAccountDeleted) flushPendingDeletes()
  }

  const currentSession = (token: string | null, asAgent: boolean, request: Request, trustedLocation: string): ActiveUser | null => {
    if (!token) return null
    const hashed = tokenDigest(token)
    const legacyCandidate = isHashedToken(token) ? hashed : token
    const sql = asAgent
      ? `SELECT u.id, u.email, u.name, u.lang, u.servers, u.prefs, u.created_at, u.utm_source, u.utm_medium, u.utm_campaign, u.password_hash,
                COALESCE(u.pair_revoked_at, 0) AS pair_revoked_at,
                s.id AS session_id, s.kind AS session_kind, s.version AS session_version, s.location AS session_location,
                s.scopes AS session_scopes, s.proved_at AS session_proved_at, s.created_at AS session_created_at, s.expires_at AS session_expires_at,
                s.last_seen_at AS session_last_seen_at, s.token AS stored_token
         FROM account_sessions s JOIN account_users u ON u.id = s.user_id
         WHERE s.token IN (?, ?) AND s.kind = 'agent'
         ORDER BY CASE WHEN s.token = ? THEN 0 ELSE 1 END LIMIT 1`
      : `SELECT u.id, u.email, u.name, u.lang, u.servers, u.prefs, u.created_at, u.utm_source, u.utm_medium, u.utm_campaign, u.password_hash,
                COALESCE(u.pair_revoked_at, 0) AS pair_revoked_at,
                s.id AS session_id, s.kind AS session_kind, s.version AS session_version, s.location AS session_location,
                s.scopes AS session_scopes, s.proved_at AS session_proved_at, s.created_at AS session_created_at, s.expires_at AS session_expires_at,
                s.last_seen_at AS session_last_seen_at, s.token AS stored_token
         FROM account_sessions s JOIN account_users u ON u.id = s.user_id
         WHERE s.token IN (?, ?) AND (s.kind IS NULL OR s.kind != 'agent')
         ORDER BY CASE WHEN s.token = ? THEN 0 ELSE 1 END LIMIT 1`
    let row = db.query(sql).get(hashed, legacyCandidate, hashed) as UserRow | null
    if (!row) {
      const nowCheck = Date.now()
      const kindFilter = asAgent ? "s.kind = 'agent'" : "(s.kind IS NULL OR s.kind != 'agent')"
      const pendingRow = db.query(
        `SELECT p.id, p.email, NULL AS name, p.lang, p.servers, p.prefs, p.created_at, p.utm_source, p.utm_medium, p.utm_campaign, p.password_hash,
                p.email_verified_at, COALESCE(p.pair_revoked_at, 0) AS pair_revoked_at,
                s.id AS session_id, s.kind AS session_kind, s.version AS session_version, s.location AS session_location,
                s.scopes AS session_scopes, s.proved_at AS session_proved_at, s.created_at AS session_created_at, s.expires_at AS session_expires_at,
                s.last_seen_at AS session_last_seen_at, s.token AS stored_token
         FROM account_sessions s JOIN pending_signups p ON p.id = s.user_id
         WHERE s.token IN (?, ?) AND ${kindFilter} AND p.expires_at >= ?
         ORDER BY CASE WHEN s.token = ? THEN 0 ELSE 1 END LIMIT 1`,
      ).get(hashed, legacyCandidate, nowCheck, hashed) as UserRow | null
      if (pendingRow) {
        pendingRow.is_pending = true
        row = pendingRow
      }
    }
    if (!row) return null
    let storedToken = row.stored_token
    const now = Date.now()
    if (row.session_expires_at < now) {
      db.query('DELETE FROM account_sessions WHERE token = ?').run(storedToken)
      return null
    }
    const sid = row.session_id || sessionIdOf(token)
    if (storedToken !== hashed) {
      try {
        db.query('UPDATE account_sessions SET token = ?, id = COALESCE(id, ?) WHERE token = ?').run(hashed, sid, storedToken)
        storedToken = hashed
      } catch {
        const exists = db.query('SELECT 1 AS ok FROM account_sessions WHERE token = ?').get(hashed) as { ok: number } | null
        if (exists?.ok === 1) {
          db.query('DELETE FROM account_sessions WHERE token = ?').run(storedToken)
          storedToken = hashed
        }
      }
    }
    const meta = detectDevice(request, trustedLocation)
    if (asAgent) {
      if (!row.session_id || now - (row.session_last_seen_at ?? 0) >= SESSION_TOUCH_EVERY || (meta.location && meta.location !== (row.session_location ?? ''))) {
        db.query(
          `UPDATE account_sessions
           SET id = COALESCE(id, ?), location = CASE WHEN ? != '' THEN ? ELSE COALESCE(location, '') END, last_seen_at = ?
           WHERE token = ?`,
        ).run(sid, meta.location, meta.location, now, storedToken)
      }
      return { ...row, sessionId: sid, storedToken, isAgent: true, scopes: parseScopes(row.session_scopes) }
    }
    const needsUpdate =
      !row.session_id
      || !row.session_kind
      || now - (row.session_last_seen_at ?? 0) >= SESSION_TOUCH_EVERY
      || (meta.version && meta.version !== (row.session_version ?? ''))
      || (meta.location && meta.location !== (row.session_location ?? ''))
    if (needsUpdate) {
      db.query(
        `UPDATE account_sessions
         SET id = COALESCE(id, ?), kind = ?, os = ?, browser = ?, version = ?, location = CASE WHEN ? != '' THEN ? ELSE COALESCE(location, '') END, last_seen_at = ?
         WHERE token = ?`,
      ).run(sid, meta.kind, meta.os, meta.browser, meta.version, meta.location, meta.location, now, storedToken)
    }
    // Used, a session lasts: its 90 days start again, at most once a day. Only one left unused for that long ends.
    if (row.session_expires_at < now + SESSION_TTL - SESSION_RENEW_EVERY) db.query('UPDATE account_sessions SET expires_at = ? WHERE token = ?').run(now + SESSION_TTL, storedToken)
    return { ...row, sessionId: sid, storedToken, isAgent: false, scopes: ['read', 'draft', 'send', 'servers'] }
  }

  const rpIdOf = (origin: string): string => {
    if (domain) return domain.replace(/^\.+/, '')
    try {
      return new URL(origin).hostname.toLowerCase()
    } catch {
      return 'rooftop.gg'
    }
  }
  const sessionRow = (account: string, sid: string) => db
    .query("SELECT proved_at, label FROM account_sessions WHERE id = ? AND user_id = ? AND expires_at > ?")
    .get(sid, account, Date.now()) as { proved_at: number | null; label: string | null } | null

  /** What the back office asks before it opens: a session still open, and proof of who holds it. */
  const proof: AccountProof = {
    alive: (account, sid) => sessionRow(account, sid) !== null,
    labelOf: (account, sid) => sessionRow(account, sid)?.label ?? '',
    provedAt: (account, sid) => {
      const at = sessionRow(account, sid)?.proved_at ?? null
      return proven(at, Date.now()) ? at : null
    },
    ask: (account, origin) => {
      const now = Date.now()
      const challenge = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
      const rpId = rpIdOf(origin)
      db.query('DELETE FROM account_passkey_challenges WHERE expires_at < ?').run(now)
      db.query('INSERT INTO account_passkey_challenges (challenge, kind, user_id, rp_id, expires_at) VALUES (?, ?, ?, ?, ?)')
        .run(challenge, 'prove', account, rpId, now + PASSKEY_CHALLENGE_TTL)
      const ids = (db.query('SELECT id FROM account_passkeys WHERE user_id = ? AND trusted = 1').all(account) as { id: string }[]).map((r) => r.id)
      return { challenge, rpId, ids }
    },
    check: (account, sid, given) => {
      const now = Date.now()
      const text = (v: unknown): string => typeof v === 'string' ? v : ''
      const sent = { id: text(given.id), authenticatorData: text(given.authenticatorData), clientDataJSON: text(given.clientDataJSON), signature: text(given.signature) }
      let challenge = ''
      try { challenge = text((JSON.parse(Buffer.from(sent.clientDataJSON, 'base64url').toString('utf8')) as { challenge?: unknown }).challenge) } catch { return false }
      const asked = db.query("DELETE FROM account_passkey_challenges WHERE challenge = ? AND kind = 'prove' AND user_id = ? RETURNING rp_id, expires_at")
        .get(challenge, account) as { rp_id: string; expires_at: number } | null
      if (!asked || asked.expires_at < now) return false
      const key = db.query('SELECT public_key, counter, trusted FROM account_passkeys WHERE id = ? AND user_id = ?').get(sent.id, account) as { public_key: string; counter: number; trusted: number } | null
      // A passkey added by a session that proved nothing could be a thief's: it counts once a code from the mail stands beside it.
      if (!key || !(key.trusted || proven(sessionRow(account, sid)?.proved_at ?? null, now))) return false
      const right = verifyAccountPasskeyAssertion(sent, { publicKey: key.public_key, counter: key.counter }, { challenge, rpId: asked.rp_id })
      if (!right?.checked) return false
      db.query('UPDATE account_passkeys SET counter = ?, last_used_at = ?, trusted = 1 WHERE id = ?').run(right.counter, now, sent.id)
      return true
    },
  }

  const findByName = (name: string): string | null => {
    const clean = name.trim().toLowerCase()
    if (!clean) return null
    const row = db.query('SELECT name FROM account_users WHERE name_key = ?').get(clean) as { name: string } | null
    return row?.name ?? null
  }

  const revokedSids = new Map<string, number>()
  const revokedAll = new Map<string, { until: number; keep: Set<string> }>()
  const REVOKE_TTL_MS = 360_000

  /** Purges approved agent pairings and advances this user's monotonic pairing cutoff so pre-existing pending codes cannot be approved by this user (without affecting other users). */
  const revokeUserPairings = (userId: string, now: number): void => {
    const maxPairTs =
      (db.query('SELECT COALESCE(MAX(created_at), 0) AS m FROM agent_pairings').get() as { m: number } | null)?.m ?? 0
    const cutoff = Math.max(now, maxPairTs)
    db.query('UPDATE account_users SET pair_revoked_at = MAX(COALESCE(pair_revoked_at, 0), ?) WHERE id = ?').run(cutoff, userId)
    db.query('UPDATE pending_signups SET pair_revoked_at = MAX(COALESCE(pair_revoked_at, 0), ?) WHERE id = ?').run(cutoff, userId)
    db.query('DELETE FROM agent_pairings WHERE approved_user_id = ?').run(userId)
  }

  /** Allows a newly created session to pass `isSidRevoked` after an earlier `revoke-others` / password change. */
  const allowFreshSid = (accountId: string, sid: string): void => {
    const entry = revokedAll.get(accountId)
    if (entry) {
      if (entry.until <= Date.now()) {
        revokedAll.delete(accountId)
      } else {
        entry.keep.add(sid.toLowerCase())
      }
    }
    try { options.onSessionCreated?.(accountId, sid) } catch (err) {
      console.error(`[rooftop] session creation hook failed for ${accountId}:`, err instanceof Error ? err.message : err)
    }
  }

  const markRevoked = (accountId: string, opts: { sid?: string; keepSid?: string; all?: boolean }): void => {
    const now = Date.now()
    if (revokedSids.size > 500) {
      for (const [k, until] of revokedSids) if (until <= now) revokedSids.delete(k)
    }
    if (revokedAll.size > 500) {
      for (const [k, entry] of revokedAll) if (entry.until <= now) revokedAll.delete(k)
    }
    if (opts.sid) {
      revokedSids.set(`${accountId}:${opts.sid.toLowerCase()}`, now + REVOKE_TTL_MS)
    } else {
      const keep = new Set<string>()
      if (!opts.all && opts.keepSid) keep.add(opts.keepSid.toLowerCase())
      revokedAll.set(accountId, { until: now + REVOKE_TTL_MS, keep })
    }
    try { options.onSessionRevoked?.(accountId, opts) } catch (err) {
      console.error(`[rooftop] session revocation hook failed for ${accountId}:`, err instanceof Error ? err.message : err)
    }
  }

  const isSidRevoked = (account: string, sid?: string): boolean => {
    const now = Date.now()
    const cleanSid = sid?.trim().toLowerCase()
    if (cleanSid) {
      const k = `${account}:${cleanSid}`
      const until = revokedSids.get(k)
      if (until) {
        if (until > now) return true
        revokedSids.delete(k)
      }
    }
    const all = revokedAll.get(account)
    if (all) {
      if (all.until > now) return !cleanSid || !all.keep.has(cleanSid)
      revokedAll.delete(account)
    }
    // Persistent SQLite check: survives closed hosted places, 6-minute in-memory TTL expiry, and server restarts.
    const userRow = (db
      .query('SELECT COALESCE(pair_revoked_at, 0) AS pair_revoked_at FROM account_users WHERE id = ?')
      .get(account) as { pair_revoked_at: number } | null)
      ?? (db
        .query('SELECT COALESCE(pair_revoked_at, 0) AS pair_revoked_at FROM pending_signups WHERE id = ?')
        .get(account) as { pair_revoked_at: number } | null)
    if (!userRow) return false
    if (cleanSid) return !proof.alive(account, cleanSid)
    return userRow.pair_revoked_at > 0
  }

  const flushPendingDeletes = (): void => {
    if (!options.onAccountDeleted) return
    const pending = db.query('SELECT account_id FROM account_pending_deletes').all() as { account_id: string }[]
    for (const row of pending) {
      try {
        options.onAccountDeleted(row.account_id)
        db.query('DELETE FROM account_pending_deletes WHERE account_id = ?').run(row.account_id)
      } catch (err) {
        console.error(`[rooftop] deferred account cleanup failed for ${row.account_id}:`, err instanceof Error ? err.message : err)
      }
    }
  }
  const deleteRetryTick = setInterval(() => flushPendingDeletes(), 60_000)
  deleteRetryTick.unref()

  const handle = async (request: Request, url: URL, bun?: Listener): Promise<Response> => {
    const path = url.pathname.replace(/\/+$/, '') || '/account'
    if (path === '/account/jwks.json' && request.method === 'GET') {
      const keys: Record<string, string>[] = [
        { ...signing.publicJwk, alg: 'ES256', use: 'sig', kid: signing.kid },
      ]
      if (options.includeLegacyJwks && signing.publicJwk.x !== ACCOUNT_KEY_LEGACY.x) {
        keys.push({ ...ACCOUNT_KEY_LEGACY, alg: 'ES256', use: 'sig', kid: 'rooftop-account-1' })
      }
      return Response.json(
        { keys },
        { headers: { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' } },
      )
    }

    const trustedProxy = isTrustedProxy(request)
    // POST /account/internal/lookup-email -> trusted server-to-server lookup for site feedback attribution.
    // Authenticated via a domain-separated HMAC derived from proxySecret that the public /account/* proxy
    // never computes or injects, and explicitly rejects any public-proxy or browser forwarded headers.
    if (path === '/account/internal/lookup-email') {
      const noStore = { 'cache-control': 'no-store' }
      if (request.method !== 'POST') return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: noStore })
      const proxySecret = (options.proxySecret ?? process.env.ROOFTOP_ACCOUNT_PROXY_SECRET ?? '').trim()
      const providedAuth = (request.headers.get('x-rooftop-internal-auth') ?? '').trim()
      const expectedAuth = proxySecret ? hmacHex(proxySecret, 'rooftop-internal-lookup-v1') : ''
      const hasPublicProxyOrBrowserHeader = Boolean(
        request.headers.get('x-rooftop-proxy-secret')
        || request.headers.get('x-rooftop-public-origin')
        || request.headers.get('x-rooftop-client-ip')
        || request.headers.get('x-rooftop-geo')
        || request.headers.get('x-rooftop-utm')
        || request.headers.get('origin')
        || request.headers.get('cookie')
        || request.headers.get('authorization')
        || request.headers.get('sec-fetch-site')
        || request.headers.get('sec-fetch-mode'),
      )
      if (
        !expectedAuth
        || !providedAuth
        || !timingSafeEqualStr(providedAuth, expectedAuth)
        || request.headers.get('x-rooftop-internal') !== 'site-feedback'
        || hasPublicProxyOrBrowserHeader
      ) {
        return Response.json({ error: 'forbidden' }, { status: 403, headers: noStore })
      }
      const contentLen = Number(request.headers.get('content-length') ?? '')
      if (Number.isFinite(contentLen) && contentLen > 2048) {
        return Response.json({ error: 'too_large' }, { status: 413, headers: noStore })
      }
      let payload: Record<string, unknown> = {}
      try {
        let raw = ''
        const reader = request.body?.getReader()
        if (reader) {
          const chunks: Uint8Array[] = []
          let total = 0
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (!value) continue
            total += value.byteLength
            if (total > 2048) {
              await reader.cancel().catch(() => undefined)
              return Response.json({ error: 'too_large' }, { status: 413, headers: noStore })
            }
            chunks.push(value)
          }
          const buf = new Uint8Array(total)
          let offset = 0
          for (const chunk of chunks) {
            buf.set(chunk, offset)
            offset += chunk.byteLength
          }
          raw = new TextDecoder().decode(buf)
        }
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>
      } catch {
        return Response.json({ error: 'bad_json' }, { status: 400, headers: noStore })
      }
      const email = String(payload.email ?? '').trim().toLowerCase()
      if (!isValidEmail(email)) return Response.json({ error: 'invalid' }, { status: 400, headers: noStore })
      const row = db
        .query('SELECT id, name FROM account_users WHERE email = ? LIMIT 1')
        .get(email) as { id: string; name: string | null } | null
      if (!row) return Response.json({ found: false }, { status: 404, headers: noStore })
      return Response.json({ found: true, id: row.id, name: row.name }, { status: 200, headers: noStore })
    }

    const publicOrigin = publicOriginOf(request, url, trustedProxy)
    const secure = publicOrigin.startsWith('https:') || url.protocol === 'https:'
    const trustedLocation = trustedProxy ? (request.headers.get('x-rooftop-geo') ?? '').trim().slice(0, 48) : ''
    const reqOrigin = request.headers.get('origin')
    const corsAllowed = Boolean(reqOrigin && (reqOrigin === url.origin || reqOrigin === publicOrigin || extraOrigins.has(reqOrigin)))
    const corsHeaders: Record<string, string> = corsAllowed
      ? {
          'access-control-allow-origin': reqOrigin!,
          'access-control-allow-credentials': 'true',
          vary: 'Origin',
        }
      : {}
    if (request.method === 'OPTIONS') {
      if (!corsAllowed) return new Response(null, { status: 403, headers: { 'cache-control': 'no-store' } })
      return new Response(null, {
        status: 204,
        headers: {
          ...corsHeaders,
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': 'Content-Type, Authorization, X-Lang, X-Rooftop-Device',
          'access-control-max-age': '600',
          'cache-control': 'no-store',
        },
      })
    }
    const baseHeaders = { 'cache-control': 'no-store', ...corsHeaders }
    const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
      Response.json(body, { status, headers: { ...baseHeaders, ...extra } })

    if (!allowedOrigin(request, url, publicOrigin)) return json({ error: 'another origin' }, 403)
const ACCOUNT_UI_LANGS: Record<string, string> = {
  fr: 'fr',
  en: 'en',
  es: 'es',
  'es-419': 'es-419',
  pt: 'pt',
  'pt-pt': 'pt-PT',
  de: 'de',
  ja: 'ja',
  'zh-cn': 'zh-CN',
  'zh-tw': 'zh-TW',
  ar: 'ar',
}

function cleanAccountLang(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().replaceAll('_', '-')
  if (!trimmed) return null
  const exact = ACCOUNT_UI_LANGS[trimmed.toLowerCase()]
  if (exact) return exact
  const lower = trimmed.toLowerCase()
  if (lower.startsWith('es-') && lower !== 'es-es' && !lower.startsWith('es-es-')) return 'es-419'
  if (lower.startsWith('pt-pt')) return 'pt-PT'
  if (lower.startsWith('zh-tw') || lower.startsWith('zh-hk') || lower.startsWith('zh-mo') || lower.startsWith('zh-hant')) return 'zh-TW'
  if (lower === 'zh' || lower.startsWith('zh-')) return 'zh-CN'
  return ACCOUNT_UI_LANGS[lower.slice(0, 2)] ?? null
}

const ACCOUNT_PREF_THEMES: Readonly<Record<string, string>> = {
  obsidian: 'obsidian',
  onyx: 'onyx',
  sumi: 'sumi',
  ruri: 'ruri',
  hinoki: 'hinoki',
  paper: 'paper',
  system: 'system',
  dark: 'obsidian',
  light: 'paper',
}
const ACCOUNT_PREF_FONT_SIZES = new Set([12, 14, 16, 18, 20])
const ACCOUNT_PREF_STYLE_VIEWS = new Set(['full', 'subtle', 'sober'])
const ACCOUNT_PREF_AMBIANCES: Readonly<Record<string, string>> = {
  none: 'none',
  nuit: 'nuit',
  night: 'nuit',
  crepuscule: 'crepuscule',
  dusk: 'crepuscule',
  pluie: 'pluie',
  rain: 'pluie',
  matin: 'matin',
  morning: 'matin',
}
const ACCOUNT_PREF_ACCENTS: Readonly<Record<string, string>> = {
  none: 'none',
  auto: 'none',
  violet: 'violet',
  amethyst: 'amethyst',
  cobalt: 'cobalt',
  sky: 'sky',
  amber: 'amber',
  rose: 'rose',
  slate: 'slate',
}

interface CleanAccountPrefs {
  theme?: string
  fontSize?: number
  chatStyleView?: 'full' | 'subtle' | 'sober'
  ambiance?: string
  accent?: string
}

function cleanAccountPrefsPatch(raw: unknown): CleanAccountPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const src = raw as Record<string, unknown>
  const out: CleanAccountPrefs = {}
  if (typeof src.theme === 'string') {
    const mapped = ACCOUNT_PREF_THEMES[src.theme.trim().toLowerCase()]
    if (mapped) out.theme = mapped
  }
  if (typeof src.fontSize === 'number' && Number.isFinite(src.fontSize)) {
    const rounded = Math.round(src.fontSize)
    if (ACCOUNT_PREF_FONT_SIZES.has(rounded)) out.fontSize = rounded
  }
  if (typeof src.chatStyleView === 'string') {
    const view = src.chatStyleView.trim().toLowerCase()
    if (ACCOUNT_PREF_STYLE_VIEWS.has(view)) out.chatStyleView = view as 'full' | 'subtle' | 'sober'
  }
  if (typeof src.ambiance === 'string') {
    const mapped = ACCOUNT_PREF_AMBIANCES[src.ambiance.trim().toLowerCase()]
    if (mapped) out.ambiance = mapped
  }
  if (typeof src.accent === 'string') {
    const mapped = ACCOUNT_PREF_ACCENTS[src.accent.trim().toLowerCase()]
    if (mapped) out.accent = mapped
  }
  return out
}

function parseStoredPrefs(raw: string | null | undefined): CleanAccountPrefs {
  if (!raw) return {}
  try {
    return cleanAccountPrefsPatch(JSON.parse(raw))
  } catch {
    return {}
  }
}

    const mailLocale = parseMailLocale(request.headers.get('x-lang'))
    const accountLang = cleanAccountLang(request.headers.get('x-lang')) ?? mailLocale
    const lang: 'fr' | 'en' = mailLocale === 'fr' ? 'fr' : 'en'
    const reqDevice = detectDevice(request, trustedLocation)

    // GET /account/auth/methods
    if (path === '/account/auth/methods' && request.method === 'GET') {
      return json(authMethods())
    }

    // GET /account/named/:name
    const named = /^\/account\/named\/(.+)$/.exec(path)
    if (named && request.method === 'GET') {
      const now = Date.now()
      const namedIp = clientIpHash(request, bun, trustedProxy)
      if (namedIp) {
        const k = `named:ip:${namedIp}`
        if (countHits(k, now - RATE_15M) >= NAMED_IP_15M_MAX) {
          return json({ error: 'busy' }, 429, { 'retry-after': '120' })
        }
        recordHit(k, now)
      }
      let raw = ''
      try { raw = decodeURIComponent(named[1]!).trim() } catch { return json({ error: 'bad' }, 400) }
      const found = findByName(raw)
      return found ? json({ name: found }) : json({ error: 'no such player' }, 404)
    }

    let body: Record<string, unknown> = {}
    if (request.method === 'POST') {
      const parsed = await readBoundedJson(request, ACCOUNT_JSON_MAX_BYTES)
      if (!parsed.ok) {
        if (parsed.reason === 'too_large') return json({ error: 'too_large' }, 413)
        body = {}
      } else if (parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
        body = parsed.value as Record<string, unknown>
      }
    }

    // POST /account/auth/email-otp/send-verification-otp
    if (path === '/account/auth/email-otp/send-verification-otp' && request.method === 'POST') {
      if (!currentAuthMethods().emailCode) return json({ error: 'method_disabled' }, 403)
      const email = normalizeEmailInput(body.email)
      if (!isValidEmail(email)) {
        recordAuthEvent('otp_send', 'invalid', reqDevice.kind, mailLocale)
        return json(
          {
            error: 'invalid',
            message: lang === 'en' ? 'This email address is not valid.' : "Cette adresse e-mail n'est pas valide.",
          },
          400,
        )
      }
      if (isReviewAccount(email)) return json({ success: true, cooldownSec: Math.round(OTP_COOLDOWN / 1000) })
      const mailDomain = email.slice(email.lastIndexOf('@') + 1)
      const ipHash = clientIpHash(request, bun, trustedProxy)
      const canonKey = `otp:em:${sha256(canonicalEmail(email))}`
      const checkOtpLimits = (at: number): Response | null => {
        const prev = db.query('SELECT sent_at FROM account_otps WHERE email = ?').get(email) as { sent_at: number } | null
        if (prev && at - prev.sent_at < OTP_COOLDOWN) {
          const retryAfter = Math.max(1, Math.ceil((OTP_COOLDOWN - (at - prev.sent_at)) / 1000))
          recordAuthEvent('otp_send', 'cooldown', reqDevice.kind, mailLocale)
          return json(
            {
              error: 'busy',
              reason: 'cooldown',
              retryAfter,
              message:
                lang === 'en'
                  ? `Please wait ${retryAfter}s before requesting a new code.`
                  : `Patiente ${retryAfter} s avant de redemander un code.`,
            },
            429,
            { 'retry-after': String(retryAfter) },
          )
        }
        if (ipHash) {
          const ipKey = `otp:ip:${ipHash}`
          if (countHits(ipKey, at - RATE_15M) >= OTP_IP_15M_MAX) {
            recordAuthEvent('otp_send', 'ip_limit_15m', reqDevice.kind, mailLocale)
            return json(
              {
                error: 'busy',
                reason: 'rate_limit',
                retryAfter: 120,
                message:
                  lang === 'en'
                    ? 'Too many attempts. Wait a few minutes and try again.'
                    : 'Trop de tentatives. Attends quelques minutes avant de réessayer.',
              },
              429,
              { 'retry-after': '120' },
            )
          }
          if (countHits(ipKey, at - RATE_24H) >= OTP_IP_24H_MAX) {
            recordAuthEvent('otp_send', 'ip_limit_24h', reqDevice.kind, mailLocale)
            return json(
              {
                error: 'busy',
                reason: 'rate_limit',
                retryAfter: 600,
                message:
                  lang === 'en'
                    ? 'Too many attempts today. Try again later.'
                    : "Trop de tentatives aujourd'hui. Réessaie plus tard.",
              },
              429,
              { 'retry-after': '600' },
            )
          }
        }
        if (countHits(canonKey, at - RATE_15M) >= OTP_CANON_15M_MAX) {
          recordAuthEvent('otp_send', 'email_limit', reqDevice.kind, mailLocale)
          return json(
            {
              error: 'busy',
              reason: 'rate_limit',
              retryAfter: 120,
              message:
                lang === 'en'
                  ? 'Too many attempts for this address. Wait a few minutes and try again.'
                  : 'Trop de tentatives pour cette adresse. Attends quelques minutes avant de réessayer.',
            },
            429,
            { 'retry-after': '120' },
          )
        }
        if (countHits(canonKey, at - RATE_24H) >= OTP_CANON_24H_MAX) {
          recordAuthEvent('otp_send', 'email_limit_24h', reqDevice.kind, mailLocale)
          return json(
            {
              error: 'busy',
              reason: 'rate_limit',
              retryAfter: 600,
              message:
                lang === 'en'
                  ? 'Too many attempts for this address today. Try again later.'
                  : "Trop de tentatives pour cette adresse aujourd'hui. Réessaie plus tard.",
            },
            429,
            { 'retry-after': '600' },
          )
        }
        const g15 = countHits('otp:global', at - RATE_15M)
        const g24 = countHits('otp:global', at - RATE_24H)
        if (g15 >= otpGlobal15mMax || g24 >= otpGlobal24hMax) {
          recordAuthEvent('otp_send', 'global_limit', reqDevice.kind, mailLocale)
          if (at - lastGlobalOtpAlertAt > RATE_15M) {
            lastGlobalOtpAlertAt = at
            postZenhook(process.env.ZENHOOK_ERRORS_URL || process.env.ZENHOOK_URL, {
              title: 'Rooftop · Global OTP flood guard triggered',
              emoji: '🛡️',
              level: 'warning',
              message: `Global OTP cap hit (${g15}/${otpGlobal15mMax} in 15m, ${g24}/${otpGlobal24hMax} in 24h).`,
              fields: [
                { label: 'Product', value: 'Rooftop' },
                { label: '15m count', value: String(g15) },
                { label: '24h count', value: String(g24) },
              ],
            })
          }
          return json(
            {
              error: 'busy',
              reason: 'rate_limit',
              retryAfter: 300,
              message:
                lang === 'en'
                  ? 'Sign-in service is temporarily busy. Try again in a few minutes.'
                  : 'Le service de connexion est temporairement saturé. Réessaie dans quelques minutes.',
            },
            429,
            { 'retry-after': '300' },
          )
        }
        return null
      }
      const preBlocked = checkOtpLimits(Date.now())
      if (preBlocked) return preBlocked
      // Run MX check before reading account_users so DNS latency never leaks whether an email already has an account.
      // When no external mail transport is configured and the server is in zero-SMTP bootstrap/log mode, skip public DNS MX lookups.
      const disposable = isDisposableDomain(mailDomain)
      const activeMailer = options.getMail ? options.getMail() : (options.mail ?? null)
      const noExternalMailer = !(process.env.RESEND_API_KEY ?? '').trim() && !activeMailer
      const mxOk = disposable
        ? false
        : (noExternalMailer && !options.checkMx && canLogCode(email))
          ? true
          : await hasValidEmailMx(mailDomain, options.checkMx)
      purgeExpiredPending()
      const existing = db.query('SELECT 1 FROM account_users WHERE email = ?').get(email)
        ?? db.query('SELECT 1 FROM pending_signups WHERE email = ?').get(email)
      if (!existing && disposable) {
        recordAuthEvent('otp_send', 'disposable', reqDevice.kind, mailLocale)
        return json(
          {
            error: 'disposable',
            message:
              lang === 'en'
                ? 'Disposable or alias email providers are not accepted. Use a personal address (Gmail, Outlook, iCloud, Proton...).'
                : 'Les adresses jetables ou alias ne sont pas acceptées. Utilise une adresse personnelle (Gmail, Outlook, iCloud, Proton...).',
          },
          400,
        )
      }
      if (!existing && !mxOk) {
        recordAuthEvent('otp_send', 'no_mx', reqDevice.kind, mailLocale)
        return json(
          {
            error: 'no_mx',
            message:
              lang === 'en'
                ? 'This email domain cannot receive mail. Check the spelling of your address.'
                : "Ce domaine ne peut pas recevoir d'e-mails. Vérifie l'orthographe de ton adresse.",
          },
          400,
        )
      }
      const code = randomOtp()
      const hash = otpDigest(email, code)
      const now = Date.now()
      // Re-check all rate limits and reserve the OTP cooldown atomically AFTER the async MX lookup
      // so parallel requests for the same new address or IP can never race past cooldown/quotas.
      // Preserve a valid un-locked previous code for a 60 s grace window in case a delayed email arrives after resend.
      const raced = db.transaction((): Response | null => {
        const blocked = checkOtpLimits(now)
        if (blocked) return blocked
        db.query(
          `INSERT INTO account_otps (email, code, expires_at, attempts, sent_at, prev_code, prev_expires_at)
           VALUES (?, ?, ?, 0, ?, NULL, NULL)
           ON CONFLICT(email) DO UPDATE SET
             prev_code = CASE WHEN account_otps.expires_at > excluded.sent_at AND account_otps.attempts < 5 THEN account_otps.code ELSE NULL END,
             prev_expires_at = CASE WHEN account_otps.expires_at > excluded.sent_at AND account_otps.attempts < 5 THEN MIN(account_otps.expires_at, excluded.sent_at + ?) ELSE NULL END,
             code = excluded.code,
             expires_at = excluded.expires_at,
             attempts = 0,
             sent_at = excluded.sent_at`,
        ).run(email, hash, now + OTP_TTL, now, OTP_GRACE)
        otpWrites += 1
        if (otpWrites % 50 === 0) db.query('DELETE FROM account_otps WHERE expires_at < ?').run(now)
        if (ipHash) recordHit(`otp:ip:${ipHash}`, now)
        recordHit(canonKey, now)
        recordHit('otp:global', now)
        return null
      })()
      if (raced) return raced
      const sent = await sendCodeEmail(email, code, mailLocale)
      if (!sent.ok) {
        const definitiveReject =
          Boolean(sent.invalidRecipient) ||
          sent.code === 'missing_from' ||
          sent.code === 'missing_key' ||
          sent.code.startsWith('http_4')
        db.transaction(() => {
          if (!definitiveReject) {
            // Timeout or 5xx/network blip: remote delivery may still succeed, so keep the new code
            // (and any previous grace code) intact while clearing cooldown so the user can retry.
            db.query('UPDATE account_otps SET sent_at = 0 WHERE email = ? AND code = ?').run(email, hash)
            return
          }
          const row = db
            .query('SELECT prev_code, prev_expires_at FROM account_otps WHERE email = ? AND code = ?')
            .get(email, hash) as { prev_code: string | null; prev_expires_at: number | null } | null
          if (row?.prev_code && (row.prev_expires_at ?? 0) > now) {
            db.query(
              'UPDATE account_otps SET code = ?, expires_at = ?, prev_code = NULL, prev_expires_at = NULL, sent_at = 0 WHERE email = ? AND code = ?',
            ).run(row.prev_code, row.prev_expires_at, email, hash)
          } else {
            db.query('DELETE FROM account_otps WHERE email = ? AND code = ?').run(email, hash)
          }
        })()
        if (sent.invalidRecipient) {
          recordAuthEvent('otp_send', 'invalid_recipient', reqDevice.kind, mailLocale)
          return json(
            {
              error: 'invalid',
              message: lang === 'en' ? 'This email address is not valid.' : "Cette adresse e-mail n'est pas valide.",
            },
            400,
          )
        }
        recordAuthEvent('otp_send', 'mail_fail', reqDevice.kind, mailLocale)
        recordHit('otp:mail_fail', now)
        const fail10m = countHits('otp:mail_fail', now - 10 * 60 * 1000)
        if (fail10m === 1 || fail10m === 3 || fail10m === 10 || fail10m % 25 === 0) {
          const incident = fail10m >= 3
          postZenhook(process.env.ZENHOOK_ERRORS_URL || process.env.ZENHOOK_URL, {
            title: incident ? 'Rooftop · Signups broken (OTP)' : 'Rooftop · OTP mail failed',
            emoji: incident ? '🚨' : '📧',
            level: incident ? 'error' : 'warning',
            message: incident
              ? `OTP delivery failed (${fail10m} failures in 10 min, code ${sent.code}).`
              : `OTP mail refused (${sent.code}).`,
            fields: [
              { label: 'Product', value: 'Rooftop' },
              { label: 'Error', value: sent.code },
              { label: 'Failures (10m)', value: String(fail10m) },
            ],
          })
        }
        return json({ error: 'down' }, 502)
      }
      recordAuthEvent('otp_send', 'ok', reqDevice.kind, mailLocale)
      return json({ success: true, cooldownSec: Math.round(OTP_COOLDOWN / 1000) })
    }

    /** Too many codes tried from there, or for that address. */
    const codeLimits = (email: string, verifyIpHash: string, now: number): Response | null => {
      if (verifyIpHash) {
        const verifyKey = `otp_verify:ip:${verifyIpHash}`
        if (countHits(verifyKey, now - RATE_15M) >= 15) {
          recordAuthEvent('otp_verify', 'rate_limit', reqDevice.kind, mailLocale)
          return json({ code: 'INVALID_OTP', error: 'busy', retryAfter: 120 }, 429, { 'retry-after': '120' })
        }
        recordHit(verifyKey, now)
      }
      const verifyEmailKey = `otp_verify:em:${sha256(email)}`
      if (countHits(verifyEmailKey, now - RATE_15M) >= 10) {
        recordAuthEvent('otp_verify', 'rate_limit', reqDevice.kind, mailLocale)
        return json({ code: 'INVALID_OTP', error: 'busy', retryAfter: 120 }, 429, { 'retry-after': '120' })
      }
      if (countHits(verifyEmailKey, now - RATE_24H) >= OTP_VERIFY_EMAIL_24H_MAX) {
        recordAuthEvent('otp_verify', 'rate_limit_24h', reqDevice.kind, mailLocale)
        return json({ code: 'INVALID_OTP', error: 'busy', retryAfter: 600 }, 429, { 'retry-after': '600' })
      }
      recordHit(verifyEmailKey, now)
      return null
    }
    /** Reads the code sent to an address, once: a right one is used up. */
    const readCode = (email: string, otp: string, now: number): { grace: boolean } | Response => {
      const check = db.transaction(():
        | { ok: true; grace: boolean }
        | { ok: false; kind: 'expired' | 'max_attempts' | 'wrong'; attemptsLeft?: number } => {
        const row = db
          .query('SELECT code, expires_at, attempts, prev_code, prev_expires_at FROM account_otps WHERE email = ?')
          .get(email) as {
            code: string
            expires_at: number
            attempts: number
            prev_code: string | null
            prev_expires_at: number | null
          } | null
        if (!row) return { ok: false, kind: 'wrong' }
        if (row.attempts >= 5) return { ok: false, kind: 'max_attempts', attemptsLeft: 0 }
        if (row.expires_at < now) {
          db.query('DELETE FROM account_otps WHERE email = ?').run(email)
          return { ok: false, kind: 'expired' }
        }
        const nextAttempts = row.attempts + 1
        db.query('UPDATE account_otps SET attempts = ? WHERE email = ?').run(nextAttempts, email)
        const hitCurrent = matchesOtp(row.code, email, otp)
        const hitGrace = !hitCurrent && Boolean(row.prev_code && (row.prev_expires_at ?? 0) >= now && matchesOtp(row.prev_code, email, otp))
        if (hitCurrent || hitGrace) {
          db.query('DELETE FROM account_otps WHERE email = ?').run(email)
          return { ok: true, grace: hitGrace }
        }
        const attemptsLeft = Math.max(0, 5 - nextAttempts)
        if (attemptsLeft === 0) return { ok: false, kind: 'max_attempts', attemptsLeft: 0 }
        return { ok: false, kind: 'wrong', attemptsLeft }
      })()
      if (!check.ok) {
        recordAuthEvent('otp_verify', check.kind, reqDevice.kind, mailLocale)
        if (check.kind === 'expired') return json({ code: 'OTP_EXPIRED', error: 'expired' }, 400)
        if (check.kind === 'max_attempts') return json({ code: 'INVALID_OTP', error: 'max_attempts', attemptsLeft: 0 }, 429)
        return json({ code: 'INVALID_OTP', error: 'wrong', ...(check.attemptsLeft !== undefined ? { attemptsLeft: check.attemptsLeft } : {}) }, 400)
      }
      return { grace: check.grace }
    }

    // POST /account/auth/sign-in/email-otp
    if (path === '/account/auth/sign-in/email-otp' && request.method === 'POST') {
      if (!currentAuthMethods().emailCode) return json({ error: 'method_disabled' }, 403)
      const email = normalizeEmailInput(body.email)
      const otp = String(body.otp ?? '').replace(/[\s-]+/g, '')
      if (!email || !/^\d{6}$/.test(otp)) {
        recordAuthEvent('otp_verify', 'malformed', reqDevice.kind, mailLocale)
        return json({ code: 'INVALID_OTP', error: 'wrong' }, 400)
      }
      const now = Date.now()
      const verifyIpHash = clientIpHash(request, bun, trustedProxy)
      const tooMany = codeLimits(email, verifyIpHash, now)
      if (tooMany) return tooMany
      const reviewMatch = isReviewAccount(email)
      let verifiedGrace = false
      if (reviewMatch) {
        if (!timingSafeEqualStr(otp, (process.env.REVIEW_CODE ?? '').trim())) {
          return json({ code: 'INVALID_OTP', error: 'wrong' }, 400)
        }
      } else {
        const check = readCode(email, otp, now)
        if (check instanceof Response) return check
        verifiedGrace = check.grace
      }

      purgeExpiredPending(now)
      let user = db.query('SELECT id, email_verified_at, password_hash, lang, created_at, utm_source, utm_medium, utm_campaign, COALESCE(pair_revoked_at, 0) AS pair_revoked_at FROM account_users WHERE email = ?').get(email) as {
        id: string
        email_verified_at: number | null
        password_hash: string | null
        lang?: string | null
        created_at?: number
        utm_source?: string | null
        utm_medium?: string | null
        utm_campaign?: string | null
        pair_revoked_at?: number
      } | null
      if (!user) {
        const pending = db.query('SELECT id, email_verified_at, password_hash FROM pending_signups WHERE email = ?').get(email) as {
          id: string
          email_verified_at: number | null
          password_hash: string | null
        } | null
        if (pending && !reviewMatch) {
          if (pending.email_verified_at === null && pending.password_hash) {
            // Reclaim an unverified password-only pre-claim atomically on first real mailbox OTP proof:
            // wipe any attacker-chosen credentials, sessions, passkeys, and pairings.
            db.transaction(() => {
              db.query(
                "UPDATE pending_signups SET password_hash = NULL, servers = '[]', prefs = NULL, email_verified_at = ?, expires_at = ? WHERE id = ?",
              ).run(now, now + PENDING_VERIFIED_TTL, pending.id)
              db.query('DELETE FROM account_sessions WHERE user_id = ?').run(pending.id)
              db.query('DELETE FROM account_passkeys WHERE user_id = ?').run(pending.id)
              db.query('DELETE FROM account_passkey_challenges WHERE user_id = ?').run(pending.id)
              revokeUserPairings(pending.id, now)
            })()
            markRevoked(pending.id, { all: true })
          } else {
            db.query('UPDATE pending_signups SET email_verified_at = COALESCE(email_verified_at, ?), expires_at = ? WHERE id = ?').run(
              now,
              now + PENDING_VERIFIED_TTL,
              pending.id,
            )
          }
          user = { id: pending.id, email_verified_at: now, password_hash: null }
        } else {
          if (!reviewMatch && verifyIpHash) {
            const signupKey = `signup:ip:${verifyIpHash}`
            if (countHits(signupKey, now - RATE_24H) >= SIGNUP_IP_24H_MAX) {
              recordAuthEvent('signup', 'ip_limit', reqDevice.kind, mailLocale)
              return json({ error: 'busy', retryAfter: 600 }, 429, { 'retry-after': '600' })
            }
            recordHit(signupKey, now)
          }
          const id = `r-${crypto.randomUUID()}`
          const utm = reviewMatch ? null : parseUtm(request, trustedProxy)
          if (pending) {
            db.transaction(() => {
              db.query('DELETE FROM account_sessions WHERE user_id = ?').run(pending.id)
              db.query('DELETE FROM account_passkeys WHERE user_id = ?').run(pending.id)
              db.query('DELETE FROM account_passkey_challenges WHERE user_id = ?').run(pending.id)
              db.query('DELETE FROM agent_pairings WHERE approved_user_id = ?').run(pending.id)
              db.query('DELETE FROM pending_signups WHERE id = ?').run(pending.id)
            })()
            markRevoked(pending.id, { all: true })
          }
          if (reviewMatch) {
            db.query(
              'INSERT INTO account_users (id, email, name, name_key, lang, servers, created_at, utm_source, utm_medium, utm_campaign, email_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            ).run(id, email, 'StoreReview', 'storereview', accountLang, '[]', now, null, null, null, null)
            user = { id, email_verified_at: null, password_hash: null }
          } else {
            db.query(
              'INSERT INTO pending_signups (id, email, lang, servers, created_at, expires_at, utm_source, utm_medium, utm_campaign, email_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            ).run(
              id,
              email,
              accountLang,
              '[]',
              now,
              now + PENDING_VERIFIED_TTL,
              utm?.source || null,
              utm?.medium || null,
              utm?.campaign || null,
              now,
            )
            user = { id, email_verified_at: now, password_hash: null }
          }
          recordAuthEvent('signup', 'created', reqDevice.kind, mailLocale)
        }
      } else if (!reviewMatch && user.email_verified_at === null) {
        // Reclaim an unverified password-only pre-claim atomically on first real mailbox OTP proof:
        // move back to pending_signups (so account_users never holds unnamed rows) and wipe all attacker state.
        if (user.password_hash) {
          db.transaction(() => {
            db.query('DELETE FROM account_users WHERE id = ?').run(user!.id)
            db.query(
              `INSERT OR REPLACE INTO pending_signups
               (id, email, lang, servers, prefs, created_at, expires_at, utm_source, utm_medium, utm_campaign, password_hash, email_verified_at, pair_revoked_at)
               VALUES (?, ?, ?, '[]', NULL, ?, ?, ?, ?, ?, NULL, ?, ?)`,
            ).run(
              user!.id,
              email,
              user!.lang ?? accountLang,
              user!.created_at ?? now,
              now + PENDING_VERIFIED_TTL,
              user!.utm_source ?? null,
              user!.utm_medium ?? null,
              user!.utm_campaign ?? null,
              now,
              user!.pair_revoked_at ?? 0,
            )
            db.query('DELETE FROM account_passkeys WHERE user_id = ?').run(user!.id)
            db.query('DELETE FROM account_passkey_challenges WHERE user_id = ?').run(user!.id)
            db.query('DELETE FROM account_sessions WHERE user_id = ?').run(user!.id)
            revokeUserPairings(user!.id, now)
          })()
          markRevoked(user.id, { all: true })
        } else {
          db.query('UPDATE account_users SET email_verified_at = ? WHERE id = ?').run(now, user.id)
        }
      }
      if (!options.internal?.has(user.id)) recordAuthEvent('otp_verify', verifiedGrace ? 'ok_grace' : 'ok', reqDevice.kind, mailLocale)
      const token = crypto.randomUUID()
      const storedToken = tokenDigest(token)
      const sid = sessionIdOf(token)
      const meta = reqDevice
      db.query(
        `INSERT INTO account_sessions (token, id, user_id, kind, os, browser, version, location, created_at, last_seen_at, expires_at, proved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(storedToken, sid, user.id, meta.kind, meta.os, meta.browser, meta.version, meta.location, now, now, now + SESSION_TTL, reviewMatch ? null : now)
      allowFreshSid(user.id, sid)
      return json({ token, sessionId: sid }, 200, { 'set-cookie': setCookie(token, secure) })
    }

    // POST /account/auth/password/sign-up
    if (path === '/account/auth/password/sign-up' && request.method === 'POST') {
      if (!currentAuthMethods().emailPassword) return json({ error: 'method_disabled' }, 403)
      const email = normalizeEmailInput(body.email)
      const password = typeof body.password === 'string' ? body.password : ''
      if (!isValidEmail(email)) {
        recordAuthEvent('pw_signup', 'invalid', reqDevice.kind, mailLocale)
        return json({ error: 'invalid' }, 400)
      }
      if (!password.trim() || password.length < PW_MIN_LEN) {
        recordAuthEvent('pw_signup', 'weak_password', reqDevice.kind, mailLocale)
        return json({ error: 'weak_password' }, 400)
      }
      if (password.length > PW_MAX_LEN) {
        recordAuthEvent('pw_signup', 'password_too_long', reqDevice.kind, mailLocale)
        return json({ error: 'password_too_long' }, 400)
      }
      const now = Date.now()
      const ipHash = clientIpHash(request, bun, trustedProxy)
      const signupLimit = domain ? SIGNUP_IP_24H_MAX : SIGNUP_STANDALONE_IP_24H_MAX
      if (ipHash) {
        const pwSignUpKey = `pw_signup:ip:${ipHash}`
        if (countHits(pwSignUpKey, now - RATE_15M) >= PW_SIGNUP_IP_15M_MAX) {
          recordAuthEvent('pw_signup', 'rate_limit', reqDevice.kind, mailLocale)
          return json({ error: 'busy', retryAfter: 120 }, 429, { 'retry-after': '120' })
        }
        recordHit(pwSignUpKey, now)
      }
      const mailDomain = email.slice(email.lastIndexOf('@') + 1)
      const disposable = isDisposableDomain(mailDomain)
      if (disposable) {
        recordAuthEvent('pw_signup', 'disposable', reqDevice.kind, mailLocale)
        return json({ error: 'disposable' }, 400)
      }
      const activeMailer = options.getMail ? options.getMail() : (options.mail ?? null)
      const noExternalMailer = !(process.env.RESEND_API_KEY ?? '').trim() && !activeMailer
      const mxOk = (noExternalMailer && !options.checkMx) ? true : await hasValidEmailMx(mailDomain, options.checkMx, { failClosed: true })
      if (!mxOk) {
        recordAuthEvent('pw_signup', 'no_mx', reqDevice.kind, mailLocale)
        return json({ error: 'no_mx' }, 400)
      }
      purgeExpiredPending(now)
      const existing = db.query('SELECT id FROM account_users WHERE email = ?').get(email) as { id: string } | null
      const existingPending = existing ? null : (db.query('SELECT id FROM pending_signups WHERE email = ?').get(email) as { id: string } | null)
      if (existing || existingPending) {
        recordAuthEvent('pw_signup', 'exists', reqDevice.kind, mailLocale)
        return json({ error: 'exists' }, 409)
      }
      if (ipHash) {
        const signupKey = `signup:ip:${ipHash}`
        if (countHits(signupKey, now - RATE_24H) >= signupLimit) {
          recordAuthEvent('signup', 'ip_limit', reqDevice.kind, mailLocale)
          return json({ error: 'busy', retryAfter: 600 }, 429, { 'retry-after': '600' })
        }
      }
      const passwordHash = await Bun.password.hash(password, PW_HASH_OPTS)
      const id = `r-${crypto.randomUUID()}`
      const utm = parseUtm(request, trustedProxy)
      const inserted = db.transaction((): boolean => {
        if (db.query('SELECT 1 FROM account_users WHERE email = ?').get(email)) return false
        if (db.query('SELECT 1 FROM pending_signups WHERE email = ?').get(email)) return false
        if (ipHash) recordHit(`signup:ip:${ipHash}`, now)
        db.query(
          'INSERT INTO pending_signups (id, email, lang, servers, created_at, expires_at, utm_source, utm_medium, utm_campaign, password_hash, email_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)',
        ).run(id, email, accountLang, '[]', now, now + PENDING_UNVERIFIED_TTL, utm?.source || null, utm?.medium || null, utm?.campaign || null, passwordHash)
        return true
      })()
      if (!inserted) {
        recordAuthEvent('pw_signup', 'exists', reqDevice.kind, mailLocale)
        return json({ error: 'exists' }, 409)
      }
      recordAuthEvent('signup', 'created_password', reqDevice.kind, mailLocale)
      const token = crypto.randomUUID()
      const storedToken = tokenDigest(token)
      const sid = sessionIdOf(token)
      const meta = reqDevice
      db.query(
        `INSERT INTO account_sessions (token, id, user_id, kind, os, browser, version, location, created_at, last_seen_at, expires_at, proved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(storedToken, sid, id, meta.kind, meta.os, meta.browser, meta.version, meta.location, now, now, now + SESSION_TTL, now)
      return json({ token, sessionId: sid }, 200, { 'set-cookie': setCookie(token, secure) })
    }

    // POST /account/auth/password/sign-in
    if (path === '/account/auth/password/sign-in' && request.method === 'POST') {
      if (!currentAuthMethods().emailPassword) return json({ error: 'method_disabled' }, 403)
      const email = normalizeEmailInput(body.email)
      const password = typeof body.password === 'string' ? body.password : ''
      const now = Date.now()
      const ipHash = clientIpHash(request, bun, trustedProxy)
      if (ipHash) {
        const ipKey = `pw_signin:ip:${ipHash}`
        if (countHits(ipKey, now - RATE_15M) >= PW_SIGNIN_IP_15M_MAX) {
          recordAuthEvent('pw_signin', 'rate_limit', reqDevice.kind, mailLocale)
          return json({ error: 'busy', retryAfter: 120 }, 429, { 'retry-after': '120' })
        }
        recordHit(ipKey, now)
      }
      if (email) {
        const emKey = `pw_signin:em:${sha256(email)}`
        if (countHits(emKey, now - RATE_15M) >= PW_SIGNIN_EMAIL_15M_MAX) {
          recordAuthEvent('pw_signin', 'rate_limit', reqDevice.kind, mailLocale)
          return json({ error: 'busy', retryAfter: 120 }, 429, { 'retry-after': '120' })
        }
        recordHit(emKey, now)
      }
      if (!isValidEmail(email) || !password || password.length > PW_MAX_LEN) {
        recordAuthEvent('pw_signin', 'wrong', reqDevice.kind, mailLocale)
        return json({ error: 'wrong' }, 401)
      }
      purgeExpiredPending(now)
      const userRow = db.query('SELECT id, password_hash FROM account_users WHERE email = ?').get(email) as { id: string; password_hash: string | null } | null
      const pendingRow = userRow ? null : (db.query('SELECT id, password_hash FROM pending_signups WHERE email = ?').get(email) as { id: string; password_hash: string | null } | null)
      const row = userRow ?? pendingRow
      const isPendingLogin = Boolean(!userRow && pendingRow)
      const hashToCheck = row?.password_hash ?? await getDummyPasswordHash()
      const verified = await Bun.password.verify(password, hashToCheck).catch(() => false)
      if (!row?.password_hash || !verified) {
        recordAuthEvent('pw_signin', 'wrong', reqDevice.kind, mailLocale)
        return json({ error: 'wrong' }, 401)
      }
      const token = crypto.randomUUID()
      const storedToken = tokenDigest(token)
      const sid = sessionIdOf(token)
      const meta = reqDevice
      // Re-validate password_hash atomically inside a transaction so a concurrent OTP reclaim or password
      // change during async Argon2id verification cannot be raced to insert a surviving attacker session.
      const inserted = db.transaction((): boolean => {
        const live = isPendingLogin
          ? ((db.query('SELECT password_hash FROM pending_signups WHERE id = ?').get(row.id) as { password_hash: string | null } | null)
            ?? (db.query('SELECT password_hash FROM account_users WHERE id = ?').get(row.id) as { password_hash: string | null } | null))
          : (db.query('SELECT password_hash FROM account_users WHERE id = ?').get(row.id) as { password_hash: string | null } | null)
        if (!live?.password_hash || live.password_hash !== row.password_hash) return false
        db.query(
          `INSERT INTO account_sessions (token, id, user_id, kind, os, browser, version, location, created_at, last_seen_at, expires_at, proved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(storedToken, sid, row.id, meta.kind, meta.os, meta.browser, meta.version, meta.location, now, now, now + SESSION_TTL, now)
        return true
      })()
      if (!inserted) {
        recordAuthEvent('pw_signin', 'wrong', reqDevice.kind, mailLocale)
        return json({ error: 'wrong' }, 401)
      }
      if (!options.internal?.has(row.id)) recordAuthEvent('pw_signin', 'ok', reqDevice.kind, mailLocale)
      allowFreshSid(row.id, sid)
      return json({ token, sessionId: sid }, 200, { 'set-cookie': setCookie(token, secure) })
    }

    const passkeyRpId = (): string => rpIdOf(publicOrigin)

    // POST /account/auth/passkey/options (unauthenticated WebAuthn login challenge)
    if (path === '/account/auth/passkey/options' && request.method === 'POST') {
      if (!currentAuthMethods().passkey) return json({ error: 'method_disabled' }, 403)
      const now = Date.now()
      const ipHash = clientIpHash(request, bun, trustedProxy)
      if (ipHash) {
        const key = `pk_opt:ip:${ipHash}`
        if (countHits(key, now - RATE_15M) >= 30) {
          return json({ error: 'busy', retryAfter: 120 }, 429, { 'retry-after': '120' })
        }
        recordHit(key, now)
      }
      const challenge = crypto.getRandomValues(new Uint8Array(32))
      const challengeStr = Buffer.from(challenge).toString('base64url')
      const rpId = passkeyRpId()
      db.query('DELETE FROM account_passkey_challenges WHERE expires_at < ?').run(now)
      db.query(
        'INSERT INTO account_passkey_challenges (challenge, kind, user_id, rp_id, expires_at) VALUES (?, ?, NULL, ?, ?)',
      ).run(challengeStr, 'login', rpId, now + PASSKEY_CHALLENGE_TTL)
      return json({ challenge: challengeStr, rpId })
    }

    // POST /account/auth/passkey/verify (unauthenticated WebAuthn assertion -> session cookie)
    if (path === '/account/auth/passkey/verify' && request.method === 'POST') {
      if (!currentAuthMethods().passkey) return json({ error: 'method_disabled' }, 403)
      const now = Date.now()
      const ipHash = clientIpHash(request, bun, trustedProxy)
      if (ipHash) {
        const key = `pk_verify:ip:${ipHash}`
        if (countHits(key, now - RATE_15M) >= 20) {
          recordAuthEvent('passkey_verify', 'rate_limit', reqDevice.kind, mailLocale)
          return json({ error: 'busy', retryAfter: 120 }, 429, { 'retry-after': '120' })
        }
        recordHit(key, now)
      }
      const id = String(body.id ?? '').trim()
      const authenticatorData = String(body.authenticatorData ?? '').trim()
      const clientDataJSON = String(body.clientDataJSON ?? '').trim()
      const signature = String(body.signature ?? '').trim()
      if (!id || !authenticatorData || !clientDataJSON || !signature) {
        return json({ error: 'invalid_passkey' }, 400)
      }
      let claimedChallenge = ''
      try {
        const parsed = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8')) as { challenge?: unknown }
        if (typeof parsed.challenge === 'string') claimedChallenge = parsed.challenge
      } catch {
        return json({ error: 'invalid_passkey' }, 400)
      }
      if (!claimedChallenge) return json({ error: 'invalid_passkey' }, 400)

      // Consume challenge atomically before verifying signature to guarantee single-use.
      const consumed = db.transaction((): { challenge: string; rp_id: string } | null => {
        const row = db
          .query('SELECT challenge, rp_id, expires_at FROM account_passkey_challenges WHERE challenge = ? AND kind = ?')
          .get(claimedChallenge, 'login') as { challenge: string; rp_id: string; expires_at: number } | null
        if (!row) return null
        db.query('DELETE FROM account_passkey_challenges WHERE challenge = ?').run(claimedChallenge)
        if (row.expires_at < now) return null
        return { challenge: row.challenge, rp_id: row.rp_id }
      })()
      if (!consumed) {
        recordAuthEvent('passkey_verify', 'expired', reqDevice.kind, mailLocale)
        return json({ error: 'challenge_expired' }, 401)
      }

      const kept = db
        .query('SELECT id, user_id, public_key, counter, trusted FROM account_passkeys WHERE id = ?')
        .get(id) as { id: string; user_id: string; public_key: string; counter: number; trusted: number } | null
      if (!kept) {
        recordAuthEvent('passkey_verify', 'unknown_key', reqDevice.kind, mailLocale)
        return json({ error: 'invalid_passkey' }, 401)
      }

      const verified = verifyAccountPasskeyAssertion(
        { id, authenticatorData, clientDataJSON, signature },
        { publicKey: kept.public_key, counter: kept.counter },
        { challenge: consumed.challenge, rpId: consumed.rp_id },
      )
      if (!verified) {
        recordAuthEvent('passkey_verify', 'bad_sig', reqDevice.kind, mailLocale)
        return json({ error: 'invalid_passkey' }, 401)
      }

      purgeExpiredPending(now)
      const user = (db.query('SELECT id FROM account_users WHERE id = ?').get(kept.user_id) as { id: string } | null)
        ?? (db.query('SELECT id FROM pending_signups WHERE id = ? AND expires_at >= ?').get(kept.user_id, now) as { id: string } | null)
      if (!user) return json({ error: 'invalid_passkey' }, 401)

      db.query('UPDATE account_passkeys SET counter = ?, last_used_at = ? WHERE id = ?').run(verified.counter, now, kept.id)
      recordAuthEvent('passkey_verify', 'ok', reqDevice.kind, mailLocale)
      const token = crypto.randomUUID()
      const storedToken = tokenDigest(token)
      const sid = sessionIdOf(token)
      const meta = reqDevice
      db.query(
        `INSERT INTO account_sessions (token, id, user_id, kind, os, browser, version, location, created_at, last_seen_at, expires_at, proved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(storedToken, sid, user.id, meta.kind, meta.os, meta.browser, meta.version, meta.location, now, now, now + SESSION_TTL, kept.trusted && verified.checked ? now : null)
      allowFreshSid(user.id, sid)
      return json({ token, sessionId: sid }, 200, { 'set-cookie': setCookie(token, secure) })
    }

    const agentBearer = bearerAgentToken(request)
    const token = agentBearer ?? cookieToken(request)
    const who = currentSession(token, Boolean(agentBearer), request, trustedLocation)

    /** The team's access is given by someone of the team who just proved it is them: a stolen session cannot hand it on. */
    const teamScope = (scopes: AgentScope[]): AgentScope[] | null => {
      if (!who || !options.isStaff || !scopes.includes('team')) return scopes
      if (!options.isStaff(who.id)) return scopes.filter((s) => s !== 'team')
      return proven(who.session_proved_at, Date.now()) || options.adminOpen?.(request, who.id, true) ? scopes : null
    }

    // POST /account/reauth: the code sent to this account's address (or its password) proves again who holds this session
    if (path === '/account/reauth' && request.method === 'POST') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      const now = Date.now()
      if (typeof body.password === 'string' && body.password.length > 0 && currentAuthMethods().emailPassword) {
        const ipHash = clientIpHash(request, bun, trustedProxy)
        if (ipHash) {
          const ipKey = `pw_signin:ip:${ipHash}`
          if (countHits(ipKey, now - RATE_15M) >= PW_SIGNIN_IP_15M_MAX) return json({ error: 'busy', retryAfter: 120 }, 429, { 'retry-after': '120' })
          recordHit(ipKey, now)
        }
        const emKey = `pw_signin:em:${sha256(who.email)}`
        if (countHits(emKey, now - RATE_15M) >= PW_SIGNIN_EMAIL_15M_MAX) return json({ error: 'busy', retryAfter: 120 }, 429, { 'retry-after': '120' })
        recordHit(emKey, now)
        const hashToCheck = who.password_hash ?? await getDummyPasswordHash()
        const ok = body.password.length <= PW_MAX_LEN && await Bun.password.verify(body.password, hashToCheck).catch(() => false)
        if (!who.password_hash || !ok) return json({ error: 'wrong' }, 401)
        recordAuthEvent('reauth', 'ok_password', reqDevice.kind, mailLocale)
        db.query('UPDATE account_sessions SET proved_at = ? WHERE token = ?').run(now, who.storedToken)
        return json({ ok: true })
      }
      if (!currentAuthMethods().emailCode) return json({ error: 'method_disabled' }, 403)
      const otp = String(body.otp ?? '').replace(/[\s-]+/g, '')
      // The stores' reviewers sign in with a code that is not sent to them: it proves nothing.
      if (!/^\d{6}$/.test(otp) || isReviewAccount(who.email)) return json({ code: 'INVALID_OTP', error: 'wrong' }, 400)
      const tooMany = codeLimits(who.email, clientIpHash(request, bun, trustedProxy), now)
      if (tooMany) return tooMany
      const check = readCode(who.email, otp, now)
      if (check instanceof Response) return check
      recordAuthEvent('reauth', 'ok', reqDevice.kind, mailLocale)
      db.transaction(() => {
        db.query('UPDATE account_sessions SET proved_at = ? WHERE token = ?').run(now, who.storedToken)
        if (who.is_pending) {
          db.query('UPDATE pending_signups SET email_verified_at = COALESCE(email_verified_at, ?), expires_at = ? WHERE id = ?').run(now, now + PENDING_VERIFIED_TTL, who.id)
        } else {
          db.query('UPDATE account_users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?').run(now, who.id)
        }
      })()
      return json({ ok: true })
    }

    // POST /account/password: set or change password on the signed-in account
    if (path === '/account/password' && request.method === 'POST') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      if (!currentAuthMethods().emailPassword) return json({ error: 'method_disabled' }, 403)
      const newPassword = typeof body.password === 'string' ? body.password : ''
      const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : ''
      if (!newPassword.trim() || newPassword.length < PW_MIN_LEN) return json({ error: 'weak_password' }, 400)
      if (newPassword.length > PW_MAX_LEN) return json({ error: 'password_too_long' }, 400)
      const now = Date.now()
      // Always rate-limit password writes (Argon2id CPU guard) before verifying or hashing.
      const ipHash = clientIpHash(request, bun, trustedProxy)
      if (ipHash) {
        const ipKey = `pw_signin:ip:${ipHash}`
        if (countHits(ipKey, now - RATE_15M) >= PW_SIGNIN_IP_15M_MAX) return json({ error: 'busy', retryAfter: 120 }, 429, { 'retry-after': '120' })
        recordHit(ipKey, now)
      }
      const emKey = `pw_signin:em:${sha256(who.email)}`
      if (countHits(emKey, now - RATE_15M) >= PW_SIGNIN_EMAIL_15M_MAX) return json({ error: 'busy', retryAfter: 120 }, 429, { 'retry-after': '120' })
      recordHit(emKey, now)
      const hadPassword = Boolean(who.password_hash)
      let provedWithPassword = false
      if (hadPassword) {
        if (currentPassword) {
          const ok = currentPassword.length <= PW_MAX_LEN && await Bun.password.verify(currentPassword, who.password_hash!).catch(() => false)
          if (!ok) return json({ error: 'wrong_password' }, 403)
          provedWithPassword = true
        } else if (!proven(who.session_proved_at, now)) {
          return json({ error: 'stale' }, 403)
        }
      } else if (!proven(who.session_proved_at, now)) {
        return json({ error: 'stale' }, 403)
      }
      const nextHash = await Bun.password.hash(newPassword, PW_HASH_OPTS)
      const applied = db.transaction((): boolean => {
        // Re-verify inside the transaction that the calling session is still alive and the prior
        // password hash was not wiped/changed (e.g. by a concurrent OTP reclaim during Argon2id).
        const liveSess = db.query('SELECT 1 FROM account_sessions WHERE token = ? AND user_id = ? AND expires_at >= ?').get(who.storedToken, who.id, now)
        if (!liveSess) return false
        const livePw = (db.query('SELECT password_hash FROM account_users WHERE id = ?').get(who.id) as { password_hash: string | null } | null)
          ?? (db.query('SELECT password_hash FROM pending_signups WHERE id = ?').get(who.id) as { password_hash: string | null } | null)
        if (!livePw || (livePw.password_hash ?? null) !== (who.password_hash ?? null)) return false
        // Update both tables by id so a concurrent pending->account promotion during Argon2id never drops the hash.
        db.query('UPDATE pending_signups SET password_hash = ? WHERE id = ?').run(nextHash, who.id)
        db.query('UPDATE account_users SET password_hash = ? WHERE id = ?').run(nextHash, who.id)
        // Refresh `proved_at` ONLY when the caller actively proved `currentPassword` (never self-extend an expiring window).
        if (provedWithPassword) {
          db.query('UPDATE account_sessions SET proved_at = ? WHERE token = ?').run(now, who.storedToken)
        }
        if (hadPassword) {
          if (currentPassword) {
            db.query('DELETE FROM account_passkeys WHERE user_id = ? AND (created_sid IS NULL OR created_sid != ?)').run(who.id, who.sessionId)
          } else {
            // Password reset via fresh OTP reauth clears all passkeys so a previously planted key cannot survive recovery.
            db.query('DELETE FROM account_passkeys WHERE user_id = ?').run(who.id)
          }
        }
        // Always revoke ALL other sessions (including `rta_` agent sessions), approved pairings,
        // and pre-existing pending pairings for this user on BOTH initial password set and password change.
        db.query('DELETE FROM account_sessions WHERE user_id = ? AND token != ?').run(who.id, who.storedToken)
        revokeUserPairings(who.id, now)
        return true
      })()
      if (!applied) return json({ error: 'signed out' }, 401)
      markRevoked(who.id, { keepSid: who.sessionId })
      return json({ ok: true, hasPassword: true })
    }

    // GET /account
    if (path === '/account' && request.method === 'GET') {
      if (!who) return json({ signedIn: false })
      if (who.isAgent) {
        return json({
          signedIn: true,
          player: who.id,
          name: who.name,
          lang: cleanAccountLang(who.lang),
          sessionId: who.sessionId,
          agent: true,
          scopes: who.scopes,
        })
      }
      let servers: unknown[] = []
      try { servers = JSON.parse(who.servers) as unknown[] } catch { servers = [] }
      const prefs = parseStoredPrefs(who.prefs)
      return json({
        signedIn: true,
        player: who.id,
        name: who.name,
        email: who.email,
        lang: cleanAccountLang(who.lang),
        servers,
        ...(Object.keys(prefs).length > 0 ? { prefs } : {}),
        sessionId: who.sessionId,
        fresh: Date.now() - who.session_created_at < FRESH_TTL,
        hasPassword: Boolean(who.password_hash),
        // Why they leave is asked on the hosted service alone.
        ...(domain ? { goodbye: { mail: Boolean(goodbyeWriter(who)) } } : {}),
      // The browser's cookie starts its 90 days again too: it opens the app with this request.
      }, 200, token ? { 'set-cookie': setCookie(token, secure) } : {})
    }

    // POST /account
    if (path === '/account' && request.method === 'POST') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      let nextName = who.name
      let nextLang = who.lang
      let nextServers = who.servers
      const currentPrefs = parseStoredPrefs(who.prefs)
      let nextPrefs: CleanAccountPrefs = currentPrefs
      let prefsChanged = false

      const parsedBodyLang = cleanAccountLang(body.lang)
      if (parsedBodyLang) nextLang = parsedBodyLang
      if (Array.isArray(body.servers)) {
        const serialized = JSON.stringify(body.servers.slice(0, 50))
        if (serialized.length > 8192) return json({ error: 'too_large' }, 413)
        nextServers = serialized
      }
      if (body.prefs && typeof body.prefs === 'object' && !Array.isArray(body.prefs)) {
        const patch = cleanAccountPrefsPatch(body.prefs)
        if (Object.keys(patch).length > 0) {
          nextPrefs = { ...currentPrefs, ...patch }
          prefsChanged = true
        }
      }
      let changingName = false
      if (body.name !== undefined) {
        const candidate = String(body.name).trim().normalize('NFC')
        if (!PSEUDO_RE.test(candidate) || hasConfusableMixedScripts(candidate)) {
          recordAuthEvent('pseudo', 'chars', reqDevice.kind, mailLocale)
          return json({ error: 'chars' }, 400)
        }
        changingName = candidate.toLowerCase() !== (who.name?.toLowerCase() ?? '')
        const foldedReserved = foldConfusables(candidate).replace(/[^a-z0-9]/g, '')
        if (
          RESERVED.has(candidate.toLowerCase())
          || RESERVED.has(foldedReserved)
          || (changingName && isReservedOfficialName(candidate))
          || hasForbiddenIdentityText(candidate)
        ) {
          recordAuthEvent('pseudo', 'reserved', reqDevice.kind, mailLocale)
          return json({ error: 'reserved' }, 400)
        }
        const taken = db.query('SELECT id FROM account_users WHERE name_key = ? AND id != ?').get(candidate.toLowerCase(), who.id) as { id: string } | null
        if (taken) {
          recordAuthEvent('pseudo', 'taken', reqDevice.kind, mailLocale)
          return json({ error: 'taken' }, 409)
        }
        nextName = candidate
      }
      const isFirstPseudo = !who.name && Boolean(nextName)
      const nextPrefsJson = prefsChanged ? JSON.stringify(nextPrefs) : who.prefs
      let promotedNow = false
      try {
        if (who.is_pending) {
          if (nextName) {
            const promoted = db.transaction((): 'promoted' | 'updated' | 'taken' | 'missing' => {
              const takenNow = db.query('SELECT id FROM account_users WHERE name_key = ? AND id != ?').get(nextName.toLowerCase(), who.id) as { id: string } | null
              if (takenNow) return 'taken'
              const livePending = db
                .query(
                  'SELECT email, created_at, utm_source, utm_medium, utm_campaign, password_hash, email_verified_at, COALESCE(pair_revoked_at, 0) AS pair_revoked_at FROM pending_signups WHERE id = ?',
                )
                .get(who.id) as {
                email: string
                created_at: number
                utm_source: string | null
                utm_medium: string | null
                utm_campaign: string | null
                password_hash: string | null
                email_verified_at: number | null
                pair_revoked_at: number
              } | null
              if (livePending) {
                db.query('DELETE FROM pending_signups WHERE id = ?').run(who.id)
                db.query(
                  `INSERT INTO account_users
                   (id, email, name, name_key, lang, servers, prefs, created_at, utm_source, utm_medium, utm_campaign, password_hash, email_verified_at, pair_revoked_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                ).run(
                  who.id,
                  livePending.email,
                  nextName,
                  nextName.toLowerCase(),
                  nextLang,
                  nextServers,
                  nextPrefsJson,
                  livePending.created_at,
                  livePending.utm_source,
                  livePending.utm_medium,
                  livePending.utm_campaign,
                  livePending.password_hash,
                  livePending.email_verified_at,
                  livePending.pair_revoked_at,
                )
                return 'promoted'
              }
              if (db.query('SELECT 1 FROM account_users WHERE id = ?').get(who.id)) {
                db.query('UPDATE account_users SET name = ?, name_key = ?, lang = ?, servers = ?, prefs = ? WHERE id = ?').run(
                  nextName,
                  nextName.toLowerCase(),
                  nextLang,
                  nextServers,
                  nextPrefsJson,
                  who.id,
                )
                return 'updated'
              }
              return 'missing'
            })()
            if (promoted === 'taken') {
              recordAuthEvent('pseudo', 'taken', reqDevice.kind, mailLocale)
              return json({ error: 'taken' }, 409)
            }
            if (promoted === 'missing') return json({ error: 'signed out' }, 401)
            promotedNow = promoted === 'promoted'
          } else {
            db.query('UPDATE pending_signups SET lang = ?, servers = ?, prefs = ? WHERE id = ?').run(
              nextLang,
              nextServers,
              nextPrefsJson,
              who.id,
            )
          }
        } else {
          db.query('UPDATE account_users SET name = ?, name_key = ?, lang = ?, servers = ?, prefs = ? WHERE id = ?').run(
            nextName,
            nextName ? nextName.toLowerCase() : null,
            nextLang,
            nextServers,
            nextPrefsJson,
            who.id,
          )
        }
      } catch (err) {
        if (String(err).includes('UNIQUE constraint failed') && String(err).includes('name_key')) {
          recordAuthEvent('pseudo', 'taken', reqDevice.kind, mailLocale)
          return json({ error: 'taken' }, 409)
        }
        throw err
      }
      const isFirstRealPromo = who.is_pending ? promotedNow : isFirstPseudo
      if (body.name !== undefined && nextName && (isFirstRealPromo || changingName)) {
        recordAuthEvent('pseudo', isFirstRealPromo ? 'set' : 'changed', reqDevice.kind, mailLocale)
      }
      const activityUrl = process.env.ZENHOOK_ACTIVITY_URL || process.env.ZENHOOK_URL
      if (isFirstRealPromo && nextName && !isReviewAccount(who.email) && !options.internal?.has(who.id) && activityUrl) {
        const startOfUtcDay = Math.floor(Date.now() / RATE_24H) * RATE_24H
        const people = "SELECT COUNT(*) AS n FROM account_users WHERE name IS NOT NULL AND name <> '' AND id NOT IN (SELECT value FROM json_each(?))"
        const ours = JSON.stringify([...(options.internal?.ids() ?? [])])
        const total = Number((db.query(people).get(ours) as { n: number } | null)?.n ?? 0)
        const today = Number((db.query(`${people} AND created_at >= ?`).get(ours, startOfUtcDay) as { n: number } | null)?.n ?? 0)
        const meta = detectDevice(request, trustedLocation)
        const client = [meta.kind, meta.os].filter(Boolean).join(' / ') || 'unknown'
        const utmSource = cleanUtm(who.utm_source)
        const utmMedium = cleanUtm(who.utm_medium)
        // Behind the edge proxy Zenhook would place every signup at the proxy's country: name the visitor's
        // country ourselves, read only from the proxy-authenticated x-rooftop-geo (trustedLocation).
        const country = countryOf(trustedLocation)
        const signupLanguage = signupLang(request, nextLang)
        const fields = [
          { label: 'Product', value: 'Rooftop' },
          { label: 'Accounts', value: String(total) },
          { label: 'Today (UTC)', value: String(today) },
          { label: 'Client', value: client },
        ]
        if (utmSource) fields.push({ label: 'Source', value: utmMedium ? `${utmSource} (${utmMedium})` : utmSource })
        if (signupLanguage) fields.push({ label: 'Lang', value: signupLanguage })
        postZenhook(activityUrl, {
          title: 'Rooftop · New account',
          emoji: '🪪',
          level: 'success',
          actor: country ? { name: nextName, location: country } : nextName,
          message: `${nextName} signed up on Rooftop${utmSource ? ` via ${utmSource}` : ''} (${today} today, ${total} total).`,
          fields,
        })
      }
      return json({
        signedIn: true,
        player: who.id,
        name: nextName,
        moved: 0,
        lang: nextLang,
        ...(Object.keys(nextPrefs).length > 0 ? { prefs: nextPrefs } : {}),
      })
    }

    // POST /account/token
    if (path === '/account/token' && request.method === 'POST') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (!who.name) return json({ error: 'no name yet' }, 409)
      const aud = String(body.aud ?? '').trim().toLowerCase()
      if (!aud || aud.length > 253 || !/^[a-z0-9.-]+$/.test(aud)) return json({ error: 'aud' }, 400)
      const purpose = body.purpose === 'forget' ? 'forget' : ''
      if (purpose === 'forget') {
        if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
        const now = Date.now()
        const isFresh = now - who.session_created_at < FRESH_TTL || proven(who.session_proved_at, now)
        if (!isFresh) return json({ error: 'stale' }, 403)
      }
      // Derive authoritative host from server-configured domain/appOrigin (never trusting arbitrary public Host headers).
      // On unconfigured local/LAN standalone servers, permit loopback or RFC1918 LAN host matching the request URL.
      let configuredHost = ''
      if (appOrigin) { try { configuredHost = new URL(appOrigin).hostname.toLowerCase() } catch { /* ignore */ } }
      const isPrivateLanHost = (h: string): boolean =>
        h === '127.0.0.1'
        || h === 'localhost'
        || h === '::1'
        || /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
        || /^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)
        || /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(h)
      const reqHost = url.hostname.toLowerCase()
      const allowedAgentAuds = new Set<string>(
        domain
          ? [`new.${domain}`]
          : configuredHost
            ? [configuredHost]
            : ['127.0.0.1', 'localhost', ...(isPrivateLanHost(reqHost) ? [reqHost] : [])],
      )
      if (who.isAgent && !allowedAgentAuds.has(aud)) {
        return json({ error: 'agent_forbidden' }, 403)
      }
      const firstPartyAud = domain
        ? (aud === domain || aud === `new.${domain}` || aud.endsWith(`.${domain}`))
        : configuredHost
          ? aud === configuredHost
          : (aud === '127.0.0.1' || aud === 'localhost' || (isPrivateLanHost(reqHost) && aud === reqHost))
      const signed = await signAccountPass(signing, {
        sub: who.id,
        name: who.name,
        sid: who.sessionId,
        aud,
        exp: Math.floor(Date.now() / 1000) + (purpose === 'forget' ? 120 : 300),
        ...(!who.isAgent && firstPartyAud ? { email: who.email, cat: who.created_at } : {}),
        ...(who.isAgent ? { agent: true, scopes: who.scopes } : {}),
        ...(purpose === 'forget' ? { act: 'forget' } : {}),
      })
      return json({ token: signed })
    }

    // GET /account/admin/directory -> Owner-only signed account directory verified directly against local RBAC
    if (path === '/account/admin/directory' && request.method === 'GET') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      if (!who.name) return json({ error: 'forbidden' }, 403)
      if (!options.isOwner?.(who.id)) return json({ error: 'forbidden' }, 403)
      if (options.adminOpen && !options.adminOpen(request, who.id)) return json({ error: 'admin_closed' }, 403)
      const now = Date.now()
      const userRows = db
        .query('SELECT id, email, name, created_at FROM account_users ORDER BY created_at DESC LIMIT 2000')
        .all() as { id: string; email: string; name: string | null; created_at: number }[]
      const sessRows = db
        .query(
          `SELECT user_id, os, location, MAX(COALESCE(last_seen_at, created_at)) AS last_seen
           FROM account_sessions
           WHERE (kind IS NULL OR kind != 'agent') AND expires_at > ?
           GROUP BY user_id`,
        )
        .all(now) as { user_id: string; os: string | null; location: string | null }[]
      const sessMap = new Map(sessRows.map((s) => [s.user_id, s]))
      const users = userRows.map((u) => {
        const s = sessMap.get(u.id)
        return {
          id: u.id,
          email: u.email,
          name: u.name ?? '',
          createdAt: Number(u.created_at) || 0,
          ...(s?.location ? { location: s.location } : {}),
          ...(s?.os ? { os: s.os } : {}),
        }
      })
      const payload = JSON.stringify({
        aud: 'admin-directory',
        exp: Math.floor(now / 1000) + 120,
        users,
      })
      const dirSig = await signEs256Payload(signing, `rooftop-admin-directory-v1\n${payload}`)
      return json({ users, payload, sig: dirSig })
    }

    // GET /account/admin/auth-stats -> Owner-only anonymized auth funnel & error counters (zero PII)
    if (path === '/account/admin/auth-stats' && request.method === 'GET') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      if (!who.name) return json({ error: 'forbidden' }, 403)
      if (!options.isOwner?.(who.id)) return json({ error: 'forbidden' }, 403)
      if (options.adminOpen && !options.adminOpen(request, who.id)) return json({ error: 'admin_closed' }, 403)
      const daysParam = Number(url.searchParams.get('days') ?? 7)
      const days = Number.isFinite(daysParam) ? Math.min(90, Math.max(1, Math.floor(daysParam))) : 7
      const sinceDay = new Date(Date.now() - (days - 1) * 24 * 3600 * 1000).toISOString().slice(0, 10)
      const rows = db
        .query(
          `SELECT day, event, detail, platform, lang, count
           FROM account_auth_events
           WHERE day >= ?
           ORDER BY day DESC, count DESC`,
        )
        .all(sinceDay) as { day: string; event: string; detail: string; platform: string; lang: string; count: number }[]
      const totals: Record<string, number> = {}
      for (const r of rows) {
        const key = r.detail ? `${r.event}:${r.detail}` : r.event
        totals[key] = (totals[key] ?? 0) + Number(r.count)
      }
      return json({ days, sinceDay, totals, rows })
    }

    // POST /account/agents/pair
    if (path === '/account/agents/pair' && request.method === 'POST') {
      const now = Date.now()
      const pairIp = clientIpHash(request, bun, trustedProxy)
      if (pairIp) {
        const k = `pair_start:ip:${pairIp}`
        if (countHits(k, now - RATE_15M) >= 10) return json({ error: 'busy' }, 429)
        recordHit(k, now)
      }
      db.query('DELETE FROM agent_pairings WHERE expires_at < ?').run(now)
      const label = cleanDeviceLabel(body.label) || (lang === 'en' ? 'AI Agent' : 'Agent IA')
      const scopes = cleanScopes(body.scopes)
      const pollToken = `${PAIR_POLL_PREFIX}${randomHex(32)}`
      const pollHash = sha256(`pair:${pollToken}`)
      let code = ''
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const candidate = randomPairCode()
        const existing = db.query('SELECT user_code FROM agent_pairings WHERE user_code = ?').get(candidate)
        if (!existing) { code = candidate; break }
      }
      if (!code) return json({ error: 'busy' }, 503)
      const expiresAt = now + PAIR_TTL
      // Strictly monotonic `created_at` guarantees pairings started after a user's revocation cutoff
      // always sort strictly above `pair_revoked_at`, even inside the same millisecond.
      db.transaction(() => {
        const maxPairTs =
          (db.query('SELECT COALESCE(MAX(created_at), 0) AS m FROM agent_pairings').get() as { m: number } | null)?.m ?? 0
        const maxRevTs = Math.max(
          (db.query('SELECT COALESCE(MAX(pair_revoked_at), 0) AS m FROM account_users').get() as { m: number } | null)?.m ?? 0,
          (db.query('SELECT COALESCE(MAX(pair_revoked_at), 0) AS m FROM pending_signups').get() as { m: number } | null)?.m ?? 0,
        )
        const createdAt = Math.max(now, maxPairTs + 1, maxRevTs + 1)
        db.query(
          `INSERT INTO agent_pairings (poll_hash, user_code, label, scopes, status, approved_token, approved_sid, created_at, expires_at)
           VALUES (?, ?, ?, ?, 'pending', NULL, NULL, ?, ?)`,
        ).run(pollHash, code, label, scopes.join(','), createdAt, expiresAt)
      })()
      return json({
        code,
        pollToken,
        verifyUrl: `${publicOrigin}/app/settings/agent?pair=${encodeURIComponent(code)}`,
        label,
        scopes,
        expiresIn: Math.floor(PAIR_TTL / 1000),
        interval: PAIR_POLL_INTERVAL_SEC,
      })
    }

    // POST /account/agents/pair/poll
    if (path === '/account/agents/pair/poll' && request.method === 'POST') {
      const rawPoll = typeof body.pollToken === 'string' ? body.pollToken.trim() : ''
      if (!/^rtp_[a-f0-9]{64}$/i.test(rawPoll)) return json({ status: 'expired' }, 400)
      const now = Date.now()
      const pollIp = clientIpHash(request, bun, trustedProxy)
      if (pollIp) {
        const k = `pair_poll:ip:${pollIp}`
        if (countHits(k, now - RATE_15M) >= PAIR_POLL_IP_15M_MAX) {
          return json(
            { status: 'pending', error: 'busy', retryAfter: PAIR_POLL_RETRY_AFTER_SEC },
            429,
            { 'retry-after': String(PAIR_POLL_RETRY_AFTER_SEC) },
          )
        }
        recordHit(k, now)
      }
      db.query('DELETE FROM agent_pairings WHERE expires_at < ?').run(now)
      const pollHash = sha256(`pair:${rawPoll}`)
      interface PairRow {
        user_code: string
        label: string
        scopes: string
        status: string
        approved_token: string | null
        approved_sid: string | null
        approved_user_id: string | null
        approved_location: string | null
        expires_at: number
      }
      const row = db
        .query('SELECT user_code, label, scopes, status, approved_token, approved_sid, approved_user_id, approved_location, expires_at FROM agent_pairings WHERE poll_hash = ?')
        .get(pollHash) as PairRow | null
      if (!row || row.expires_at < now) return json({ status: 'expired' })
      if (row.status === 'pending') return json({ status: 'pending' })
      if (row.status === 'denied') {
        db.query('DELETE FROM agent_pairings WHERE poll_hash = ?').run(pollHash)
        return json({ status: 'denied' })
      }
      if (row.status === 'approved' && row.approved_token && row.approved_sid && row.approved_user_id) {
        // Unseal BEFORE mutating DB so a key mismatch never deletes the pairing or leaves a phantom session.
        const plainToken = await unsealPairingToken(row.approved_token, signing.canonicalSecret)
        if (!plainToken) return json({ status: 'expired' })
        const storedToken = tokenDigest(plainToken)
        const claimed = db.transaction(() => {
          const del = db.query("DELETE FROM agent_pairings WHERE poll_hash = ? AND status = 'approved'").run(pollHash)
          if (del.changes < 1) return false
          db.query('DELETE FROM account_sessions WHERE user_id = ? AND expires_at < ?').run(row.approved_user_id, now)
          const countRow = db
            .query("SELECT COUNT(*) AS n FROM account_sessions WHERE user_id = ? AND kind = 'agent'")
            .get(row.approved_user_id) as { n: number } | null
          if ((countRow?.n ?? 0) >= AGENTS_MAX) return 'limit' as const
          db.query(
            `INSERT INTO account_sessions (token, id, user_id, label, kind, os, browser, version, location, scopes, created_at, last_seen_at, expires_at)
             VALUES (?, ?, ?, ?, 'agent', 'CLI', '', '', ?, ?, ?, ?, ?)`,
          ).run(storedToken, row.approved_sid, row.approved_user_id, row.label, row.approved_location ?? '', row.scopes, now, now, now + agentTtl(parseScopes(row.scopes)))
          return true
        })()
        if (claimed === 'limit') return json({ status: 'denied', error: 'limit' })
        if (!claimed) return json({ status: 'expired' })
        allowFreshSid(row.approved_user_id, row.approved_sid)
        return json({
          status: 'approved',
          id: row.approved_sid,
          label: row.label,
          scopes: parseScopes(row.scopes),
          token: plainToken,
        })
      }
      return json({ status: 'expired' })
    }

    // GET /account/agents/pair?code=RT-XXXX
    if (path === '/account/agents/pair' && request.method === 'GET') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      const now = Date.now()
      const userRateKey = `pair_lookup:u:${who.id}`
      if (countHits(userRateKey, now - RATE_15M) >= 15) return json({ error: 'busy' }, 429)
      const ipHash = clientIpHash(request, bun, trustedProxy)
      if (ipHash && countHits(`pair_lookup:ip:${ipHash}`, now - RATE_15M) >= 20) return json({ error: 'busy' }, 429)
      recordHit(userRateKey, now)
      if (ipHash) recordHit(`pair_lookup:ip:${ipHash}`, now)
      const code = normalizePairCode(url.searchParams.get('code'))
      if (!code) return json({ error: 'not_found' }, 404)
      db.query('DELETE FROM agent_pairings WHERE expires_at < ?').run(now)
      const row = db
        .query('SELECT user_code, label, scopes, status, created_at, expires_at FROM agent_pairings WHERE user_code = ?')
        .get(code) as { user_code: string; label: string; scopes: string; status: string; created_at: number; expires_at: number } | null
      if (!row || row.expires_at < now || row.status !== 'pending' || row.created_at <= who.pair_revoked_at) return json({ error: 'not_found' }, 404)
      return json({
        code: row.user_code,
        label: row.label,
        scopes: parseScopes(row.scopes),
        status: row.status,
        expiresAt: row.expires_at,
      })
    }

    // POST /account/agents/pair/approve
    if (path === '/account/agents/pair/approve' && request.method === 'POST') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      const now = Date.now()
      const userRateKey = `pair_approve:u:${who.id}`
      if (countHits(userRateKey, now - RATE_15M) >= 10) return json({ error: 'busy' }, 429)
      const ipHash = clientIpHash(request, bun, trustedProxy)
      if (ipHash && countHits(`pair_approve:ip:${ipHash}`, now - RATE_15M) >= 15) return json({ error: 'busy' }, 429)
      recordHit(userRateKey, now)
      if (ipHash) recordHit(`pair_approve:ip:${ipHash}`, now)
      const code = normalizePairCode(body.code)
      if (!code) return json({ error: 'not_found' }, 404)
      db.query('DELETE FROM agent_pairings WHERE expires_at < ?').run(now)
      const row = db
        .query('SELECT poll_hash, label, scopes, status, created_at, expires_at FROM agent_pairings WHERE user_code = ?')
        .get(code) as { poll_hash: string; label: string; scopes: string; status: string; created_at: number; expires_at: number } | null
      if (!row || row.expires_at < now || row.status !== 'pending' || row.created_at <= who.pair_revoked_at) return json({ error: 'not_found' }, 404)
      if (body.deny === true) {
        db.query("UPDATE agent_pairings SET status = 'denied' WHERE poll_hash = ? AND status = 'pending'").run(row.poll_hash)
        return json({ ok: true, denied: true })
      }
      db.query('DELETE FROM account_sessions WHERE user_id = ? AND expires_at < ?').run(who.id, now)
      const countRow = db
        .query("SELECT COUNT(*) AS n FROM account_sessions WHERE user_id = ? AND kind = 'agent'")
        .get(who.id) as { n: number } | null
      const pendingApproved = db
        .query("SELECT COUNT(*) AS n FROM agent_pairings WHERE approved_user_id = ? AND status = 'approved' AND expires_at >= ?")
        .get(who.id, now) as { n: number } | null
      if ((countRow?.n ?? 0) + (pendingApproved?.n ?? 0) >= AGENTS_MAX) return json({ error: 'limit' }, 400)
      const label = cleanDeviceLabel(body.label) || row.label || (lang === 'en' ? 'AI Agent' : 'Agent IA')
      const scopes = teamScope(body.scopes !== undefined ? cleanScopes(body.scopes) : parseScopes(row.scopes))
      if (!scopes) return json({ error: 'prove' }, 403)
      const agentToken = `${AGENT_TOKEN_PREFIX}${randomHex(32)}`
      const sealedPairingToken = await sealPairingToken(agentToken, signing.canonicalSecret)
      if (!sealedPairingToken) return json({ error: 'down' }, 503)
      const sid = sessionIdOf(agentToken)
      const meta = detectDevice(request, trustedLocation)
      // Do NOT create the 365-day account_sessions row until the CLI claims it in /agents/pair/poll,
      // preventing abandoned pairings from leaving phantom agent sessions against AGENTS_MAX.
      const updated = db
        .query(
          `UPDATE agent_pairings
           SET status = 'approved', label = ?, scopes = ?, approved_token = ?, approved_sid = ?, approved_user_id = ?, approved_location = ?
           WHERE poll_hash = ? AND status = 'pending' AND expires_at > ?
             AND created_at > MAX(
               COALESCE((SELECT pair_revoked_at FROM account_users WHERE id = ?), 0),
               COALESCE((SELECT pair_revoked_at FROM pending_signups WHERE id = ?), 0)
             )`,
        )
        .run(label, scopes.join(','), sealedPairingToken, sid, who.id, meta.location, row.poll_hash, now, who.id, who.id)
      if (updated.changes < 1) return json({ error: 'not_found' }, 404)
      return json({ ok: true, id: sid, label, scopes })
    }

    // POST /account/agents
    if (path === '/account/agents' && request.method === 'POST') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      const now = Date.now()
      db.query('DELETE FROM account_sessions WHERE user_id = ? AND expires_at < ?').run(who.id, now)
      const countRow = db
        .query("SELECT COUNT(*) AS n FROM account_sessions WHERE user_id = ? AND kind = 'agent'")
        .get(who.id) as { n: number } | null
      if ((countRow?.n ?? 0) >= AGENTS_MAX) return json({ error: 'limit' }, 400)
      const label = cleanDeviceLabel(body.label) || (lang === 'en' ? 'AI Agent' : 'Agent IA')
      const scopes = teamScope(cleanScopes(body.scopes))
      if (!scopes) return json({ error: 'prove' }, 403)
      const agentToken = `${AGENT_TOKEN_PREFIX}${randomHex(32)}`
      const storedToken = tokenDigest(agentToken)
      const sid = sessionIdOf(agentToken)
      const meta = detectDevice(request, trustedLocation)
      db.query(
        `INSERT INTO account_sessions (token, id, user_id, label, kind, os, browser, version, location, scopes, created_at, last_seen_at, expires_at)
         VALUES (?, ?, ?, ?, 'agent', 'CLI', '', '', ?, ?, ?, ?, ?)`,
      ).run(storedToken, sid, who.id, label, meta.location, scopes.join(','), now, now, now + agentTtl(scopes))
      allowFreshSid(who.id, sid)
      return json({ id: sid, label, kind: 'agent', os: 'CLI', scopes, token: agentToken, createdAt: now })
    }

    // GET /account/devices
    if (path === '/account/devices' && request.method === 'GET') {
      if (!who || !token) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      const now = Date.now()
      db.query('DELETE FROM account_sessions WHERE user_id = ? AND expires_at < ?').run(who.id, now)
      interface SessionRow {
        token: string
        id: string | null
        label: string | null
        kind: string | null
        os: string | null
        browser: string | null
        version: string | null
        location: string | null
        scopes: string | null
        created_at: number
        last_seen_at: number | null
      }
      const rows = db
        .query(
          `SELECT token, id, label, kind, os, browser, version, location, scopes, created_at, last_seen_at
           FROM account_sessions WHERE user_id = ?
           ORDER BY CASE WHEN token = ? THEN 0 ELSE 1 END, COALESCE(last_seen_at, created_at) DESC`,
        )
        .all(who.id, who.storedToken) as SessionRow[]
      const devices = rows.map((row) => {
        let sid = row.id
        if (!sid) {
          sid = isHashedToken(row.token) ? row.token.slice(TOKEN_HASH_PREFIX.length, TOKEN_HASH_PREFIX.length + 16) : sessionIdOf(row.token)
          db.query('UPDATE account_sessions SET id = ? WHERE token = ?').run(sid, row.token)
        }
        const kind: DeviceKind =
          row.kind === 'desktop' || row.kind === 'web' || row.kind === 'ios' || row.kind === 'android' || row.kind === 'agent'
            ? row.kind
            : 'desktop'
        return {
          id: sid,
          label: row.label ?? '',
          kind,
          os: row.os ?? '',
          ...(row.browser ? { browser: row.browser } : {}),
          ...(row.version ? { version: row.version } : {}),
          ...(row.location ? { location: row.location } : {}),
          ...(kind === 'agent' ? { scopes: parseScopes(row.scopes) } : {}),
          createdAt: row.created_at,
          lastSeenAt: row.last_seen_at ?? row.created_at,
          current: row.token === who.storedToken,
        }
      })
      return json({ devices })
    }

    // POST /account/devices/rename
    if (path === '/account/devices/rename' && request.method === 'POST') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      const id = String(body.id ?? '').trim().toLowerCase()
      if (!/^[a-f0-9]{16}$/.test(id)) return json({ error: 'bad' }, 400)
      const label = cleanDeviceLabel(body.label)
      const updated = db.query('UPDATE account_sessions SET label = ? WHERE user_id = ? AND id = ?').run(label || null, who.id, id)
      if (updated.changes < 1) return json({ error: 'not found' }, 404)
      return json({ id, label })
    }

    // POST /account/devices/revoke
    if (path === '/account/devices/revoke' && request.method === 'POST') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      const id = String(body.id ?? '').trim().toLowerCase()
      if (!/^[a-f0-9]{16}$/.test(id)) return json({ error: 'bad' }, 400)
      if (id === who.sessionId) return json({ error: 'self' }, 400)
      const removed = db.transaction(() => {
        const del = db.query('DELETE FROM account_sessions WHERE user_id = ? AND id = ?').run(who.id, id)
        if (del.changes) {
          db.query('DELETE FROM account_passkeys WHERE user_id = ? AND created_sid = ?').run(who.id, id)
        }
        return del
      })()
      if (removed.changes) markRevoked(who.id, { sid: id })
      return json({ revoked: removed.changes ? [id] : [] })
    }

    // POST /account/devices/revoke-others
    if (path === '/account/devices/revoke-others' && request.method === 'POST') {
      if (!who || !token) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      const others = db
        .query('SELECT token, id FROM account_sessions WHERE user_id = ? AND token != ?')
        .all(who.id, who.storedToken) as { token: string; id: string | null }[]
      const revoked = others.map((row) =>
        row.id || (isHashedToken(row.token) ? row.token.slice(TOKEN_HASH_PREFIX.length, TOKEN_HASH_PREFIX.length + 16) : sessionIdOf(row.token)),
      )
      db.transaction(() => {
        db.query('DELETE FROM account_sessions WHERE user_id = ? AND token != ?').run(who.id, who.storedToken)
        db.query('DELETE FROM account_passkeys WHERE user_id = ? AND (created_sid IS NULL OR created_sid != ?)').run(who.id, who.sessionId)
        revokeUserPairings(who.id, Date.now())
      })()
      // Trigger full other-session cleanup across places (including legacy NULL-sid devices/passkeys/emails)
      // while keeping the current session alive; allowFreshSid still admits any newly created session afterward.
      markRevoked(who.id, { keepSid: who.sessionId })
      return json({ revoked })
    }

    // GET /account/passkeys
    if (path === '/account/passkeys' && request.method === 'GET') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      const rows = db
        .query('SELECT id, label, created_at, last_used_at FROM account_passkeys WHERE user_id = ? ORDER BY created_at DESC')
        .all(who.id) as { id: string; label: string | null; created_at: number; last_used_at: number | null }[]
      return json({
        passkeys: rows.map((r) => ({
          id: r.id,
          label: r.label || 'Passkey',
          createdAt: r.created_at,
          lastUsedAt: r.last_used_at ?? null,
        })),
      })
    }

    // POST /account/passkeys/register/options
    if (path === '/account/passkeys/register/options' && request.method === 'POST') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      const now = Date.now()
      if (!proven(who.session_proved_at, now)) return json({ error: 'stale' }, 403)
      const existing = db
        .query('SELECT id FROM account_passkeys WHERE user_id = ?')
        .all(who.id) as { id: string }[]
      if (existing.length >= 10) return json({ error: 'too_many_passkeys' }, 400)
      const challengeStr = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
      const rpId = passkeyRpId()
      db.query('DELETE FROM account_passkey_challenges WHERE expires_at < ?').run(now)
      db.query(
        'INSERT INTO account_passkey_challenges (challenge, kind, user_id, rp_id, expires_at) VALUES (?, ?, ?, ?, ?)',
      ).run(challengeStr, 'register', who.id, rpId, now + PASSKEY_CHALLENGE_TTL)
      return json({
        challenge: challengeStr,
        rpId,
        userId: who.id,
        userName: who.email,
        displayName: who.name || who.email,
        excludeIds: existing.map((e) => e.id),
      })
    }

    // POST /account/passkeys/register/verify
    if (path === '/account/passkeys/register/verify' && request.method === 'POST') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      const now = Date.now()
      if (!proven(who.session_proved_at, now)) return json({ error: 'stale' }, 403)
      const id = String(body.id ?? '').trim()
      const clientDataJSON = String(body.clientDataJSON ?? '').trim()
      const attestationObject = typeof body.attestationObject === 'string' ? body.attestationObject.trim() : undefined
      const authenticatorData = typeof body.authenticatorData === 'string' ? body.authenticatorData.trim() : undefined
      const publicKey = typeof body.publicKey === 'string' ? body.publicKey.trim() : undefined
      const label = String(body.label ?? '').trim().slice(0, 64) || `${reqDevice.os} (${reqDevice.kind})`
      if (!id || !clientDataJSON) return json({ error: 'invalid_passkey' }, 400)

      let claimedChallenge = ''
      try {
        const parsed = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8')) as { challenge?: unknown }
        if (typeof parsed.challenge === 'string') claimedChallenge = parsed.challenge
      } catch {
        return json({ error: 'invalid_passkey' }, 400)
      }
      if (!claimedChallenge) return json({ error: 'invalid_passkey' }, 400)

      const consumed = db.transaction((): { challenge: string; rp_id: string } | null => {
        const row = db
          .query('SELECT challenge, rp_id, expires_at FROM account_passkey_challenges WHERE challenge = ? AND kind = ? AND user_id = ?')
          .get(claimedChallenge, 'register', who.id) as { challenge: string; rp_id: string; expires_at: number } | null
        if (!row) return null
        db.query('DELETE FROM account_passkey_challenges WHERE challenge = ?').run(claimedChallenge)
        if (row.expires_at < now) return null
        return { challenge: row.challenge, rp_id: row.rp_id }
      })()
      if (!consumed) return json({ error: 'challenge_expired' }, 400)

      const verified = verifyAccountPasskeyRegistration(
        { id, clientDataJSON, attestationObject, authenticatorData, publicKey },
        { challenge: consumed.challenge, rpId: consumed.rp_id },
      )
      if (!verified) return json({ error: 'invalid_passkey' }, 400)

      const existingCount = Number(
        (db.query('SELECT COUNT(*) AS n FROM account_passkeys WHERE user_id = ?').get(who.id) as { n: number } | null)?.n ?? 0,
      )
      if (existingCount >= 10) return json({ error: 'too_many_passkeys' }, 400)

      const collision = db.query('SELECT user_id FROM account_passkeys WHERE id = ?').get(verified.id) as { user_id: string } | null
      if (collision) return json({ error: 'passkey_exists' }, 409)

      db.query(
        'INSERT INTO account_passkeys (id, user_id, public_key, counter, label, created_at, last_used_at, trusted, created_sid) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)',
      ).run(verified.id, who.id, verified.publicKey, verified.counter, label, now, proven(who.session_proved_at, now) ? 1 : 0, who.sessionId)
      return json({ ok: true, passkey: { id: verified.id, label, createdAt: now, lastUsedAt: null } })
    }

    // POST /account/passkeys/delete
    if (path === '/account/passkeys/delete' && request.method === 'POST') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      const id = String(body.id ?? '').trim()
      if (!id) return json({ error: 'missing_id' }, 400)
      db.query('DELETE FROM account_passkeys WHERE id = ? AND user_id = ?').run(id, who.id)
      return json({ ok: true })
    }

    // POST /account/signout
    if (path === '/account/signout' && request.method === 'POST') {
      if (who?.isAgent) return json({ error: 'agent_forbidden' }, 403)
      if (token) {
        const hashed = tokenDigest(token)
        if (isHashedToken(token)) {
          db.query('DELETE FROM account_sessions WHERE token = ?').run(hashed)
        } else {
          db.query('DELETE FROM account_sessions WHERE token = ? OR token = ?').run(hashed, token)
        }
      }
      if (who) markRevoked(who.id, { sid: who.sessionId })
      return json({ signedIn: false }, 200, { 'set-cookie': setCookie('', secure, 0) })
    }

    // POST /account/delete
    if (path === '/account/delete' && request.method === 'POST') {
      if (!who) return json({ error: 'signed out' }, 401)
      if (who.isAgent) return json({ error: 'agent_forbidden' }, 403)
      if (Date.now() - who.session_created_at >= FRESH_TTL) return json({ error: 'stale' }, 403)
      // Read while the account is still there, used once it is gone.
      const answer = domain ? goodbyeAnswer(body) : ''
      const writer = answer ? '' : goodbyeWriter(who)
      const now = Date.now()
      const ageDays = Math.max(0, Math.floor((now - who.created_at) / RATE_24H))
      const goodbyeReport = answer
        ? buildGoodbyeReport({
            text: answer,
            ageDays,
            device: detectDevice(request, ''),
            body,
            context: (() => { try { return options.goodbyeContext?.(who.id) ?? null } catch { return null } })(),
            redact: [who.email, who.name, who.id],
          })
        : null
      db.transaction(() => {
        db.query('DELETE FROM account_sessions WHERE user_id = ?').run(who.id)
        db.query('DELETE FROM account_passkeys WHERE user_id = ?').run(who.id)
        db.query('DELETE FROM account_passkey_challenges WHERE user_id = ?').run(who.id)
        db.query('DELETE FROM account_otps WHERE email = ?').run(who.email)
        db.query('DELETE FROM agent_pairings WHERE approved_user_id = ?').run(who.id)
        db.query('DELETE FROM account_users WHERE id = ?').run(who.id)
        db.query('DELETE FROM pending_signups WHERE id = ?').run(who.id)
        if (options.onAccountDeleted) {
          db.query('INSERT OR REPLACE INTO account_pending_deletes (account_id, requested_at) VALUES (?, ?)').run(who.id, now)
        }
      })()
      markRevoked(who.id, { all: true })
      flushPendingDeletes()
      if (goodbyeReport) {
        try { options.onGoodbye?.(goodbyeReport) } catch (err) { console.error('[rooftop] an answer of a deleted account was not kept:', err instanceof Error ? err.message : err) }
      } else if (writer) {
        const mailLang = cleanAccountLang(who.lang) ?? cleanAccountLang(request.headers.get('x-lang')) ?? 'en'
        void sendWithResend({ from: writer, replyTo: writer, to: who.email, ...renderGoodbyeEmail(mailLang as MailLocale) })
      }
      const activityUrl = process.env.ZENHOOK_ACTIVITY_URL || process.env.ZENHOOK_URL
      if (!who.is_pending && !isReviewAccount(who.email) && activityUrl) {
        const ageDays = Math.max(0, Math.floor((Date.now() - who.created_at) / RATE_24H))
        const remaining = Number((db.query("SELECT COUNT(*) AS n FROM account_users WHERE name IS NOT NULL AND name <> '' AND id NOT IN (SELECT value FROM json_each(?))").get(JSON.stringify([...(options.internal?.ids() ?? [])])) as { n: number } | null)?.n ?? 0)
        postZenhook(activityUrl, {
          title: 'Rooftop · Account deleted',
          emoji: '🗑️',
          level: 'info',
          // Never who: its time would say whose the anonymous answer is.
          message: `A Rooftop account was deleted after ${ageDays}d (${remaining} left).`,
          fields: [
            { label: 'Product', value: 'Rooftop' },
            { label: 'Age', value: `${ageDays}d` },
            { label: 'Accounts', value: String(remaining) },
          ],
        })
      }
      let forgetAud = ''
      if (domain) {
        forgetAud = `new.${domain}`
      } else if (appOrigin) {
        try { forgetAud = new URL(appOrigin).hostname.toLowerCase() } catch { /* ignore */ }
      }
      if (!forgetAud) forgetAud = url.hostname.toLowerCase()
      const forgetToken = forgetAud
        ? await signAccountPass(signing, {
            sub: who.id,
            act: 'account-deleted',
            aud: forgetAud,
            exp: Math.floor(Date.now() / 1000) + 60,
          })
        : undefined
      return json({ signedIn: false, deleted: true, ...(forgetToken ? { forgetToken } : {}) }, 200, { 'set-cookie': setCookie('', secure, 0) })
    }

    return json({ error: 'not found' }, 404)
  }

  /** Lists all local accounts stored in this server's accounts.db (owner-only standalone hosting view). */
  function listUsers(): { id: string; email: string; name: string | null; createdAt: number }[] {
    const rows = db
      .query('SELECT id, email, name, created_at FROM account_users ORDER BY created_at DESC LIMIT 2000')
      .all() as { id: string; email: string; name: string | null; created_at: number }[]
    return rows.map((r) => ({ id: r.id, email: r.email, name: r.name, createdAt: r.created_at }))
  }

  /** True when `userId` exists in this server's local accounts.db. */
  function hasUser(userId: string): boolean {
    return Boolean(db.query('SELECT 1 FROM account_users WHERE id = ? LIMIT 1').get(userId))
  }

  /** Revokes every active session of an account immediately (used when banning a local account). */
  function revokeAllSessions(userId: string): void {
    db.transaction(() => {
      db.query('DELETE FROM account_sessions WHERE user_id = ?').run(userId)
      revokeUserPairings(userId, Date.now())
    })()
    markRevoked(userId, { all: true })
  }

  /** Permanently deletes a local account, its sessions, passkeys, OTPs, and triggers place cleanup. */
  function deleteUser(userId: string): boolean {
    const existing = db.query('SELECT id, email FROM account_users WHERE id = ? LIMIT 1').get(userId) as { id: string; email: string } | null
    if (!existing) return false
    const now = Date.now()
    db.transaction(() => {
      db.query('DELETE FROM account_sessions WHERE user_id = ?').run(existing.id)
      db.query('DELETE FROM account_passkeys WHERE user_id = ?').run(existing.id)
      db.query('DELETE FROM account_passkey_challenges WHERE user_id = ?').run(existing.id)
      db.query('DELETE FROM account_otps WHERE email = ?').run(existing.email)
      db.query('DELETE FROM agent_pairings WHERE approved_user_id = ?').run(existing.id)
      db.query('DELETE FROM account_users WHERE id = ?').run(existing.id)
      if (options.onAccountDeleted) {
        db.query('INSERT OR REPLACE INTO account_pending_deletes (account_id, requested_at) VALUES (?, ?)').run(existing.id, now)
      }
    })()
    markRevoked(existing.id, { all: true })
    flushPendingDeletes()
    return true
  }

  const nameOf = (id: string): string | null =>
    (db.query('SELECT name FROM account_users WHERE id = ?').get(id) as { name: string | null } | null)?.name ?? null

  const listNamedAccounts = (): NamedAccountSummary[] =>
    db.query("SELECT id AS account, name, created_at AS createdAt FROM account_users WHERE name IS NOT NULL AND trim(name) != '' ORDER BY created_at DESC").all() as NamedAccountSummary[]

  const signupOrigins = (): SignupOrigin[] => {
    const rows = db.query(`
      WITH located AS (
        SELECT user_id, location, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at) AS nth
        FROM account_sessions WHERE COALESCE(location, '') != ''
      )
      SELECT u.id AS account, u.created_at AS at, COALESCE(u.utm_source, '') AS source, COALESCE(l.location, '') AS location
      FROM account_users u LEFT JOIN located l ON l.user_id = u.id AND l.nth = 1
      WHERE u.name IS NOT NULL AND trim(u.name) != ''
    `).all() as { account: string; at: number; source: string; location: string }[]
    return rows.map(({ location, source, ...r }) => ({ ...r, source: cleanUtm(source), country: countryOf(location) }))
  }

  const pendingSignupCount = (): number => {
    purgeExpiredPending()
    return Number((db.query('SELECT COUNT(*) AS n FROM pending_signups').get() as { n: number } | null)?.n ?? 0)
  }

  const hasAccount = (id: string): boolean => hasUser(id)

  /** Whether an account has a verified email and is at least `minAgeMs` old (unlocks > 25 MiB uploads). */
  const isUploadTrusted = (id: string, minAgeMs = 7 * 24 * 3600 * 1000, now = Date.now()): boolean => {
    const row = db
      .query('SELECT created_at, email_verified_at FROM account_users WHERE id = ? LIMIT 1')
      .get(id) as { created_at: number | null; email_verified_at: number | null } | null
    if (!row || row.email_verified_at === null || row.created_at === null) return false
    return now - row.created_at >= minAgeMs
  }

  const totalUserCount = (): number =>
    Number((db.query('SELECT COUNT(*) AS n FROM account_users').get() as { n: number } | null)?.n ?? 0)

  return {
    publicKey: signing.publicJwk,
    findByName,
    listUsers,
    hasUser,
    revokeAllSessions,
    deleteUser,
    nameOf,
    listNamedAccounts,
    signupOrigins,
    pendingSignupCount,
    hasAccount,
    isUploadTrusted,
    totalUserCount,
    isSidRevoked,
    stands: (account, sid) => hasUser(account) && !isSidRevoked(account, sid),
    authMethods,
    proof,
    flushPendingDeletes,
    handle,
    close: () => { clearInterval(deleteRetryTick); db.close(true) },
  }
}
