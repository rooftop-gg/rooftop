/**
 * The Rooftop account as a program asks it, wherever it runs: an address and the code mailed to it
 * or the password chosen for it, a pseudo, and from then on nothing to type. Everything here answers rather than throws: `down`
 * means the service did not, and someone known still gets in. Who holds the session (a cookie jar
 * of the desktop app, a browser, a phone) is the business of `ask`.
 */
import type { AgentScope } from './account'
import type { AuthMethodsInfo } from './protocol'

export interface AccountDevice {
  id: string
  label: string
  kind: 'desktop' | 'web' | 'ios' | 'android' | 'agent'
  os: string
  browser?: string
  version?: string
  location?: string
  scopes?: AgentScope[]
  createdAt: number
  lastSeenAt: number
  current: boolean
}
export interface AccountDevicesAnswer { devices?: AccountDevice[]; error?: string }
export interface AgentCreatedAnswer { id?: string; label?: string; scopes?: AgentScope[]; token?: string; createdAt?: number; error?: string }
export interface AgentPairInfoAnswer { code?: string; label?: string; scopes?: AgentScope[]; status?: string; expiresAt?: number; error?: string }
export interface AgentPairApproveAnswer { ok?: boolean; denied?: boolean; id?: string; label?: string; scopes?: AgentScope[]; error?: string }
export interface AccountPrefs {
  theme?: string
  fontSize?: number
  chatStyleView?: 'full' | 'subtle' | 'sober'
  ambiance?: string
  accent?: string
}
/** Why someone deletes their account, as they may tick it; `why` is in their own words. */
export type GoodbyeReason = 'friends' | 'bugs' | 'complicated' | 'missing' | 'trying'
export interface GoodbyeAnswer { reasons?: GoodbyeReason[]; why?: string; version?: string; platform?: string; diag?: string }
export interface AccountAnswer {
  signedIn?: boolean
  name?: string
  email?: string
  lang?: string | null
  servers?: { base: string; name: string }[]
  prefs?: AccountPrefs
  sessionId?: string
  fresh?: boolean
  hasPassword?: boolean
  /** The hosted service asks why someone deletes their account; `mail`: without an answer, it writes once to ask. */
  goodbye?: { mail: boolean }
  forgetToken?: string
  down?: boolean
  error?: string
  retryAfter?: number
  cooldownSec?: number
  attemptsLeft?: number
}

/** The little of a response this needs: what fetch answers, or a phone's native call dressed as it. */
export interface Answer { ok: boolean; status: number; json(): Promise<unknown> }
export type Ask = (path: string, body?: unknown, lang?: string) => Promise<Answer>

export function accountClient(ask: Ask, signedIn: () => Promise<void> | void = () => undefined) {
  /** A pass holds five minutes, and the list of servers asks often: each is kept for four. */
  const passes = new Map<string, { pass: string; until: number }>()

  const me = async (): Promise<AccountAnswer> => {
    try {
      const answer = await ask('/account')
      if (!answer.ok) return { down: true }
      return await answer.json() as AccountAnswer
    } catch { return { down: true } }
  }

  /** `down`: the service did not answer, or not for good. When it says no (signed out, no name yet), it is an answer. */
  const askPass = async (address: string, purpose?: 'forget'): Promise<{ pass: string | null; down: boolean }> => {
    if (!purpose) {
      const kept = passes.get(address)
      if (kept && kept.until > Date.now()) return { pass: kept.pass, down: false }
    }
    try {
      const answer = await ask('/account/token', purpose ? { aud: address, purpose } : { aud: address })
      const token = answer.ok ? (await answer.json() as { token?: string }).token ?? null : null
      if (token && !purpose) passes.set(address, { pass: token, until: Date.now() + 240_000 })
      return { pass: token, down: !token && ![400, 401, 403, 409].includes(answer.status) }
    } catch { return { pass: null, down: true } }
  }

  return {
    me,

    authMethods: async (): Promise<AuthMethodsInfo | null> => {
      try {
        const answer = await ask('/account/auth/methods')
        if (!answer.ok) return null
        return await answer.json() as AuthMethodsInfo
      } catch { return null }
    },

    askCode: async (email: string, lang: string): Promise<AccountAnswer> => {
      try {
        const answer = await ask('/account/auth/email-otp/send-verification-otp', { email, type: 'sign-in' }, lang)
        const data = await answer.json().catch(() => ({})) as { error?: string; retryAfter?: number; cooldownSec?: number }
        if (answer.ok) {
          return typeof data.cooldownSec === 'number' ? { cooldownSec: data.cooldownSec } : {}
        }
        const retryAfter = typeof data.retryAfter === 'number' && data.retryAfter > 0 ? data.retryAfter : undefined
        if (answer.status === 429) return { error: 'busy', ...(retryAfter ? { retryAfter } : {}) }
        if (data.error === 'disposable' || data.error === 'no_mx' || data.error === 'invalid' || data.error === 'busy' || data.error === 'method_disabled') {
          return { error: data.error, ...(retryAfter ? { retryAfter } : {}) }
        }
        return { error: 'down' }
      } catch { return { error: 'down' } }
    },

    signUpPassword: async (email: string, password: string, lang: string): Promise<AccountAnswer> => {
      try {
        const answer = await ask('/account/auth/password/sign-up', { email, password }, lang)
        if (!answer.ok) {
          const data = await answer.json().catch(() => ({})) as { error?: string; retryAfter?: number }
          const retryAfter = typeof data.retryAfter === 'number' && data.retryAfter > 0 ? data.retryAfter : undefined
          if (answer.status === 429 || data.error === 'busy') return { error: 'busy', ...(retryAfter ? { retryAfter } : {}) }
          if (data.error === 'exists' || data.error === 'weak_password' || data.error === 'password_too_long' || data.error === 'invalid' || data.error === 'disposable' || data.error === 'no_mx' || data.error === 'method_disabled') {
            return { error: data.error }
          }
          return { error: 'down' }
        }
        passes.clear()
        await signedIn()
        return await me()
      } catch { return { error: 'down' } }
    },

    signInPassword: async (email: string, password: string, lang: string): Promise<AccountAnswer> => {
      try {
        const answer = await ask('/account/auth/password/sign-in', { email, password }, lang)
        if (!answer.ok) {
          const data = await answer.json().catch(() => ({})) as { error?: string; retryAfter?: number }
          const retryAfter = typeof data.retryAfter === 'number' && data.retryAfter > 0 ? data.retryAfter : undefined
          if (answer.status === 429 || data.error === 'busy') return { error: 'busy', ...(retryAfter ? { retryAfter } : {}) }
          if (data.error === 'method_disabled') return { error: 'method_disabled' }
          if (answer.status >= 500) return { error: 'down' }
          return { error: 'wrong' }
        }
        passes.clear()
        await signedIn()
        return await me()
      } catch { return { error: 'down' } }
    },

    setPassword: async (password: string, currentPassword?: string): Promise<{ ok?: boolean; hasPassword?: boolean; error?: string }> => {
      try {
        const answer = await ask('/account/password', { password, ...(currentPassword ? { currentPassword } : {}) })
        const data = await answer.json().catch(() => ({})) as { ok?: boolean; hasPassword?: boolean; error?: string }
        if (!answer.ok) return { error: data.error ?? 'down' }
        return data
      } catch { return { error: 'down' } }
    },

    signIn: async (email: string, otp: string, lang: string): Promise<AccountAnswer> => {
      try {
        const answer = await ask('/account/auth/sign-in/email-otp', { email, otp }, lang)
        if (!answer.ok) {
          const data = await answer.json().catch(() => ({})) as {
            error?: string
            code?: string
            attemptsLeft?: number
            retryAfter?: number
          }
          const retryAfter = typeof data.retryAfter === 'number' && data.retryAfter > 0 ? data.retryAfter : undefined
          const attemptsLeft = typeof data.attemptsLeft === 'number' && data.attemptsLeft >= 0 ? data.attemptsLeft : undefined
          if (data.error === 'expired' || data.code === 'OTP_EXPIRED') return { error: 'expired' }
          if (data.error === 'max_attempts') return { error: 'max_attempts' }
          if (answer.status === 429 || data.error === 'busy') return { error: 'busy', ...(retryAfter ? { retryAfter } : {}) }
          if (answer.status >= 500) return { error: 'down' }
          return { error: 'wrong', ...(attemptsLeft !== undefined ? { attemptsLeft } : {}) }
        }
        passes.clear()
        await signedIn()
        return await me()
      } catch { return { error: 'down' } }
    },

    /** The pseudo, the language, the servers, the synced appearance prefs: only what is given changes. */
    save: async (changes: { name?: string; lang?: string; servers?: { base: string; name: string }[]; prefs?: AccountPrefs }): Promise<AccountAnswer> => {
      try {
        if (changes.name !== undefined) passes.clear()
        const answer = await ask('/account', changes, changes.lang)
        if (answer.ok) return await answer.json() as AccountAnswer
        const { error } = await answer.json().catch(() => ({ error: 'down' })) as { error?: string }
        return { error: error === 'chars' || error === 'reserved' || error === 'taken' ? error : 'down' }
      } catch { return { error: 'down' } }
    },

    /** A pass to one server; none when the service does not answer, and someone known needs none. Pass `purpose: 'forget'` for a fresh, non-cached account-erasure pass. */
    pass: async (address: string, purpose?: 'forget'): Promise<string | null> => (await askPass(address, purpose)).pass,

    /** The same pass, and whether it is worth asking again when there is none. */
    passOrDown: (address: string): Promise<{ pass: string | null; down: boolean }> => askPass(address),

    signOut: async (): Promise<void> => {
      passes.clear()
      await ask('/account/signout', {}).catch(() => undefined)
    },

    /** All active signed-in devices for this account (never includes raw session cookies). */
    devices: async (): Promise<AccountDevicesAnswer> => {
      try {
        const answer = await ask('/account/devices')
        if (!answer.ok) return { error: answer.status === 404 ? 'unsupported' : answer.status === 401 ? 'signed_out' : 'down' }
        const data = await answer.json() as { devices?: AccountDevice[] }
        return { devices: Array.isArray(data.devices) ? data.devices : [] }
      } catch { return { error: 'down' } }
    },

    /** Give a friendly custom label to one of this account's devices (empty clears back to default). */
    renameDevice: async (id: string, label: string): Promise<{ id?: string; label?: string; error?: string }> => {
      try {
        const answer = await ask('/account/devices/rename', { id, label })
        if (!answer.ok) return { error: answer.status === 404 ? 'not_found' : 'down' }
        return await answer.json() as { id: string; label: string }
      } catch { return { error: 'down' } }
    },

    /** Remotely revoke a single other device's session. */
    revokeDevice: async (id: string): Promise<{ revoked?: string[]; error?: string }> => {
      try {
        const answer = await ask('/account/devices/revoke', { id })
        if (!answer.ok) return { error: answer.status === 400 ? 'self' : 'down' }
        return await answer.json() as { revoked: string[] }
      } catch { return { error: 'down' } }
    },

    /** Remotely revoke every other device's session except the current one. */
    revokeOtherDevices: async (): Promise<{ revoked?: string[]; error?: string }> => {
      try {
        const answer = await ask('/account/devices/revoke-others', {})
        if (!answer.ok) return { error: 'down' }
        return await answer.json() as { revoked: string[] }
      } catch { return { error: 'down' } }
    },

    /** Mint a revocable, scoped personal AI agent token (returned once; listed in devices). */
    createAgent: async (label: string, scopes: AgentScope[]): Promise<AgentCreatedAnswer> => {
      try {
        const answer = await ask('/account/agents', { label, scopes })
        if (!answer.ok) {
          const data = await answer.json().catch(() => ({})) as { error?: string }
          return { error: data.error ?? 'down' }
        }
        return await answer.json() as AgentCreatedAnswer
      } catch { return { error: 'down' } }
    },

    /** Inspect a pending CLI device-code pairing request by code (e.g. RT-7K4M). */
    pairInfo: async (code: string): Promise<AgentPairInfoAnswer> => {
      try {
        const answer = await ask(`/account/agents/pair?code=${encodeURIComponent(code)}`)
        if (!answer.ok) {
          const data = await answer.json().catch(() => ({})) as { error?: string }
          return { error: data.error ?? (answer.status === 404 ? 'not_found' : 'down') }
        }
        return await answer.json() as AgentPairInfoAnswer
      } catch { return { error: 'down' } }
    },

    /** Approve or deny a pending CLI device-code pairing request (token is sent directly to the CLI, never to the browser). */
    approvePair: async (code: string, opts: { label?: string; scopes?: AgentScope[]; deny?: boolean } = {}): Promise<AgentPairApproveAnswer> => {
      try {
        const answer = await ask('/account/agents/pair/approve', { code, ...opts })
        if (!answer.ok) {
          const data = await answer.json().catch(() => ({})) as { error?: string }
          return { error: data.error ?? 'down' }
        }
        return await answer.json() as AgentPairApproveAnswer
      } catch { return { error: 'down' } }
    },

    /** The account and all the service keeps of it, gone, minutes after signing in: `stale` means a new code first. */
    remove: async (lang: string, goodbye: GoodbyeAnswer = {}): Promise<AccountAnswer> => {
      try {
        const answer = await ask('/account/delete', goodbye, lang)
        if (answer.ok) {
          passes.clear()
          const data = await answer.json().catch(() => ({})) as { forgetToken?: unknown }
          const forgetToken = typeof data.forgetToken === 'string' && data.forgetToken ? data.forgetToken : undefined
          return { signedIn: false, ...(forgetToken ? { forgetToken } : {}) }
        }
        const { error } = await answer.json().catch(() => ({ error: 'down' })) as { error?: string }
        return { error: error === 'stale' ? 'stale' : 'down' }
      } catch { return { error: 'down' } }
    },
  }
}
