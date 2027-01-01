/**
 * Server-authoritative per-file upload size limit, hot-reloadable on standalone self-hosted VPS
 * servers with `ROOFTOP_UPLOAD_MAX_MB` env fallback and a uniform 1100 MiB default.
 *
 *   ROOFTOP_UPLOAD_MAX_MB   integer MiB override (1 to 10240; default 500)
 */
import {
  UPLOAD_LIMIT_DEFAULT_MB,
  UPLOAD_LIMIT_MAX_MB,
  UPLOAD_LIMIT_MIN_MB,
  type HostingUploadLimit,
} from '../../shared/protocol'

export type UploadLimitSource = 'admin' | 'env' | 'default'

export interface UploadLimitConfig {
  maxMb: number
  maxBytes: number
}

export interface UploadLimitService {
  current(): UploadLimitConfig
  maxBytes(): number
  status(): HostingUploadLimit
  save(patch: { maxMb?: unknown }): { ok: true; status: HostingUploadLimit } | { ok: false; error: 'invalid_upload_limit' }
  clear(): HostingUploadLimit
}

interface SettingStore {
  setting(key: string): string | null
  setSetting(key: string, value: string): void
}

const UPLOAD_LIMIT_SETTING_KEY = 'upload_max_mb'

/** Parse a positive integer MiB value within `[UPLOAD_LIMIT_MIN_MB, UPLOAD_LIMIT_MAX_MB]`. */
export function parseUploadLimitMb(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null
  const str = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' ? String(raw) : ''
  if (!str || !/^\d+$/.test(str)) return null
  const n = Number(str)
  if (!Number.isSafeInteger(n) || n < UPLOAD_LIMIT_MIN_MB || n > UPLOAD_LIMIT_MAX_MB) return null
  return n
}

const toConfig = (maxMb: number): UploadLimitConfig => ({
  maxMb,
  maxBytes: maxMb * 1024 * 1024,
})

export function openUploadLimitService(store: SettingStore, envRaw?: string): UploadLimitService {
  let storedMb: number | null = parseUploadLimitMb(store.setting(UPLOAD_LIMIT_SETTING_KEY))
  const envVal = (): string | undefined => (envRaw !== undefined ? envRaw : process.env.ROOFTOP_UPLOAD_MAX_MB)

  const resolved = (): { source: UploadLimitSource; cfg: UploadLimitConfig } => {
    if (storedMb !== null) return { source: 'admin', cfg: toConfig(storedMb) }
    const fromEnv = parseUploadLimitMb(envVal())
    if (fromEnv !== null) return { source: 'env', cfg: toConfig(fromEnv) }
    return { source: 'default', cfg: toConfig(UPLOAD_LIMIT_DEFAULT_MB) }
  }

  return {
    current: () => resolved().cfg,
    maxBytes: () => resolved().cfg.maxBytes,
    status: () => {
      const { source, cfg } = resolved()
      return { maxMb: cfg.maxMb, maxBytes: cfg.maxBytes, source }
    },
    save: (patch) => {
      const nextMb = parseUploadLimitMb(patch.maxMb)
      if (nextMb === null) return { ok: false, error: 'invalid_upload_limit' }
      storedMb = nextMb
      store.setSetting(UPLOAD_LIMIT_SETTING_KEY, String(nextMb))
      const cfg = toConfig(nextMb)
      return { ok: true, status: { maxMb: cfg.maxMb, maxBytes: cfg.maxBytes, source: 'admin' } }
    },
    clear: () => {
      storedMb = null
      store.setSetting(UPLOAD_LIMIT_SETTING_KEY, '')
      const { source, cfg } = resolved()
      return { maxMb: cfg.maxMb, maxBytes: cfg.maxBytes, source }
    },
  }
}
