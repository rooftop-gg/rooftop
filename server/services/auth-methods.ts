/**
 * Server-authoritative login methods policy, hot-reloadable from `/admin` with env fallback.
 *
 *   ROOFTOP_AUTH_METHODS   comma-separated override, e.g. `code,password,passkey`
 *
 * Defaults:
 *   - Standalone self-hosted servers: `emailCode`, `emailPassword`, `passkey` enabled
 *     (zero-SMTP friendly out of the box: password accounts + passkeys work immediately).
 *   - Hosted multi-place deployments (`ROOFTOP_PLACES` set): `emailCode` + `passkey` enabled,
 *     `emailPassword` opt-in via `/admin` or env.
 *
 * Invariant: guest access is permanently disabled everywhere; every member signs in with a real
 * account, and at least one account method (`emailCode` or `emailPassword`) always stays enabled
 * so owners can never lock themselves out of `/admin`.
 */
import type { AuthMethodsInfo } from '../../shared/protocol'

export interface AuthMethodsConfig {
  emailCode: boolean
  emailPassword: boolean
  passkey: boolean
}

export type AuthMethodsSource = 'admin' | 'env' | 'default'

export interface AuthMethodsStatus extends AuthMethodsConfig {
  source: AuthMethodsSource
}

export interface AuthMethodsPatch {
  emailCode?: unknown
  emailPassword?: unknown
  passkey?: unknown
}

export interface AuthMethodsService {
  current(): AuthMethodsConfig
  status(): AuthMethodsStatus
  save(patch: AuthMethodsPatch): { ok: true; status: AuthMethodsStatus } | { ok: false; error: string }
  clear(): AuthMethodsStatus
}

interface SettingStore {
  setting(key: string): string | null
  setSetting(key: string, value: string): void
}

const AUTH_METHODS_SETTING_KEY = 'auth_methods'

export function defaultAuthMethods(standalone: boolean): AuthMethodsConfig {
  return standalone
    ? { emailCode: true, emailPassword: true, passkey: true }
    : { emailCode: true, emailPassword: false, passkey: true }
}

const asBool = (raw: unknown): boolean => raw === true || raw === 'true' || raw === 1 || raw === '1'

/** Parse comma-separated `ROOFTOP_AUTH_METHODS` tokens (e.g. `code,password,passkey`). */
export function parseAuthMethodsEnv(raw: string | undefined): AuthMethodsConfig | null {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return null
  const tokens = trimmed.toLowerCase().split(/[\s,;]+/).filter(Boolean)
  if (!tokens.length) return null
  const cfg: AuthMethodsConfig = { emailCode: false, emailPassword: false, passkey: false }
  for (const tok of tokens) {
    if (tok === 'code' || tok === 'otp' || tok === 'email_code' || tok === 'emailcode') cfg.emailCode = true
    else if (tok === 'password' || tok === 'pw' || tok === 'email_password' || tok === 'emailpassword') cfg.emailPassword = true
    else if (tok === 'passkey' || tok === 'webauthn') cfg.passkey = true
  }
  if (!cfg.emailCode && !cfg.emailPassword) return null
  return cfg
}

function readStoredAuthMethods(store: SettingStore): AuthMethodsConfig | null {
  const raw = store.setting(AUTH_METHODS_SETTING_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<AuthMethodsConfig>
    const cfg: AuthMethodsConfig = {
      emailCode: Boolean(parsed.emailCode),
      emailPassword: Boolean(parsed.emailPassword),
      passkey: Boolean(parsed.passkey),
    }
    if (!cfg.emailCode && !cfg.emailPassword) return null
    return cfg
  } catch {
    return null
  }
}

export function openAuthMethodsService(store: SettingStore, standalone: boolean, envRaw?: string): AuthMethodsService {
  let stored: AuthMethodsConfig | null = readStoredAuthMethods(store)
  const envVal = (): string | undefined => (envRaw !== undefined ? envRaw : process.env.ROOFTOP_AUTH_METHODS)

  const resolved = (): { source: AuthMethodsSource; cfg: AuthMethodsConfig } => {
    if (stored) return { source: 'admin', cfg: { ...stored } }
    const fromEnv = parseAuthMethodsEnv(envVal())
    if (fromEnv) return { source: 'env', cfg: fromEnv }
    return { source: 'default', cfg: defaultAuthMethods(standalone) }
  }

  return {
    current: () => resolved().cfg,
    status: () => {
      const { source, cfg } = resolved()
      return { ...cfg, source }
    },
    save: (patch) => {
      const base = resolved().cfg
      const next: AuthMethodsConfig = {
        emailCode: patch.emailCode !== undefined ? asBool(patch.emailCode) : base.emailCode,
        emailPassword: patch.emailPassword !== undefined ? asBool(patch.emailPassword) : base.emailPassword,
        passkey: patch.passkey !== undefined ? asBool(patch.passkey) : base.passkey,
      }
      if (!next.emailCode && !next.emailPassword) {
        return { ok: false, error: 'no_account_method' }
      }
      stored = next
      store.setSetting(AUTH_METHODS_SETTING_KEY, JSON.stringify(next))
      return { ok: true, status: { ...next, source: 'admin' } }
    },
    clear: () => {
      stored = null
      store.setSetting(AUTH_METHODS_SETTING_KEY, '')
      const { source, cfg } = resolved()
      return { ...cfg, source }
    },
  }
}

export function toPublicAuthMethods(cfg: AuthMethodsConfig, emailCodeReady: boolean): AuthMethodsInfo {
  return {
    emailCode: cfg.emailCode,
    emailPassword: cfg.emailPassword,
    passkey: cfg.passkey,
    emailCodeReady: cfg.emailCode && emailCodeReady,
  }
}
