import { resolve4, resolve6, resolveMx } from 'node:dns/promises'

const EMAIL_LOCAL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$/
const EMAIL_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const EMAIL_TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9]{2,59})$/

const KNOWN_GOOD_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'outlook.fr', 'outlook.jp', 'hotmail.com', 'hotmail.fr',
  'live.com', 'live.fr', 'icloud.com', 'me.com', 'mac.com', 'proton.me', 'protonmail.com',
  'pm.me', 'yahoo.com', 'yahoo.fr', 'yahoo.co.jp', 'docomo.ne.jp', 'ezweb.ne.jp', 'softbank.ne.jp',
  'naver.com', 'daum.net', 'hanmail.net', 'qq.com', '163.com', '126.com', 'foxmail.com', 'sina.com',
  'mail.ru', 'yandex.ru', 'yandex.com', 'web.de', 'gmx.de', 't-online.de',
  'uol.com.br', 'bol.com.br', 'terra.com.br', 'sapo.pt', 'libero.it', 'wp.pl', 'o2.pl',
  'free.fr', 'orange.fr', 'wanadoo.fr', 'sfr.fr',
  'laposte.net', 'bbox.fr', 'bouygtel.fr', 'gmx.com', 'gmx.fr', 'aol.com', 'zoho.com',
  'fastmail.com', 'hey.com', 'tutanota.com', 'tuta.io', 'tuta.com',
  'rooftop.gg',
])

// Core disposable temp-mail and anonymous forwarding relay domains (subdomain-aware).
const DISPOSABLE_DOMAINS = new Set([
  '10minutemail.com', '10minutemail.net', '10minutemail.org', '10minutemail.de', '10minutemail.co.uk',
  '10minemail.com', '10min.email', '1secmail.com', '1secmail.net', '1secmail.org',
  '20minutemail.com', '20minutemail.it', '30minutemail.com', 'minutemail.com',
  'addy.io', 'anonaddy.com', 'anonaddy.me', 'burnermail.io', 'byom.de',
  'cool.fr.nf', 'courriel.fr.nf', 'crazymailing.com', 'discard.email', 'dispostable.com',
  'dropmail.me', 'duck.com', 'emailfake.com', 'emailondeck.com', 'eyepaste.com',
  'fakemail.net', 'fakemailgenerator.com', 'generator.email', 'getairmail.com', 'getnada.com',
  'grr.la', 'guerrillamail.biz', 'guerrillamail.com', 'guerrillamail.de', 'guerrillamail.info',
  'guerrillamail.net', 'guerrillamail.org', 'guerrillamailblock.com', 'harakirimail.com',
  'hide.biz.st', 'inboxkitten.com', 'incognitomail.com', 'incognitomail.net', 'incognitomail.org',
  'jetable.com', 'jetable.fr.nf', 'jetable.net', 'jetable.org', 'luxusmail.org',
  'mail-temporaire.fr', 'mailcatch.com', 'maildrop.cc', 'mailinator.com', 'mailinator.net',
  'mailinator.org', 'mailinator2.com', 'mailnesia.com', 'mailtm.com',
  'mintemail.com', 'moakt.com', 'moakt.ws', 'mohmal.com', 'moncourrier.fr.nf',
  'monemail.fr.nf', 'monmail.fr.nf', 'mozmail.com', 'mymail.infos.st', 'mytemp.email',
  'nada.email', 'nada.ltd', 'nowmymail.com', 'pokemail.net', 'relay.firefox.com',
  'sharklasers.com', 'simplelogin.co', 'simplelogin.com', 'simplelogin.fr', 'simplelogin.io',
  'slmail.me', 'spam4.me', 'spamgourmet.com', 'temp-mail.io', 'temp-mail.org',
  'tempinbox.com', 'tempmail.com', 'tempmail.de', 'tempmail.net', 'tempmail.org',
  'tempmailo.com', 'tempr.email', 'throwawaymail.com', 'tmailor.com', 'tmpmail.net',
  'tmpmail.org', 'trashmail.at', 'trashmail.com', 'trashmail.de', 'trashmail.me',
  'trashmail.net', 'trashmail.org', 'wegwerfmail.de', 'wegwerfmail.net', 'wegwerfmail.org',
  'yopmail.com', 'yopmail.fr', 'yopmail.net',
])

const mxCache = new Map<string, { ok: boolean; at: number; ttlMs: number }>()
const MX_POSITIVE_TTL_MS = 10 * 60_000
const MX_TRANSIENT_FAIL_TTL_MS = 60_000

/** Normalizes fullwidth IME punctuation (`＠`, `．`, `。`), spaces around `@`, and trailing dots before validation. */
export function normalizeEmailInput(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .replace(/\uFF20/g, '@')
    .replace(/[\uFF0E\u3002]/g, '.')
    .replace(/\s*@\s*/g, '@')
    .replace(/\.+$/, '')
    .toLowerCase()
}

export function isValidEmail(email: string): boolean {
  if (!email || email.length > 254) return false
  const at = email.indexOf('@')
  if (at < 1 || at !== email.lastIndexOf('@')) return false
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  if (!EMAIL_LOCAL_RE.test(local)) return false
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false
  if (domain.length > 253 || domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) return false
  const labels = domain.split('.')
  if (labels.length < 2) return false
  if (!EMAIL_TLD_RE.test(labels[labels.length - 1]!)) return false
  return labels.every((l) => EMAIL_LABEL_RE.test(l))
}

export function canonicalEmail(email: string): string {
  const at = email.lastIndexOf('@')
  if (at < 1) return email
  let local = email.slice(0, at)
  const domain = email.slice(at + 1)
  const plus = local.indexOf('+')
  if (plus > 0) local = local.slice(0, plus)
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replace(/\./g, '')
    return `${local}@gmail.com`
  }
  return `${local}@${domain}`
}

export function isDisposableDomain(domain: string): boolean {
  let cur = String(domain ?? '').trim().toLowerCase().replace(/\.+$/, '')
  if (!cur) return false
  while (true) {
    if (DISPOSABLE_DOMAINS.has(cur)) return true
    const dot = cur.indexOf('.')
    if (dot < 0) return false
    cur = cur.slice(dot + 1)
  }
}

/** Verifies via native system DNS MX lookup that a signup domain can receive mail. Pass `{ failClosed: true }` to reject DNS timeouts and transient errors (used for unverified password sign-up). */
export async function hasValidEmailMx(
  domain: string,
  customCheck?: (domain: string) => Promise<boolean>,
  options: { failClosed?: boolean; resolveMxFn?: typeof resolveMx } = {},
): Promise<boolean> {
  const clean = domain.trim().toLowerCase().replace(/\.+$/, '')
  if (!clean || !clean.includes('.')) return false
  if (customCheck) return customCheck(clean)
  if (KNOWN_GOOD_DOMAINS.has(clean)) return true
  const failClosed = Boolean(options.failClosed)
  const lookupMx = options.resolveMxFn ?? resolveMx
  const now = Date.now()
  const cached = mxCache.get(clean)
  if (!options.resolveMxFn && cached && now - cached.at < cached.ttlMs) return cached.ok
  const store = (ok: boolean, ttlMs = MX_POSITIVE_TTL_MS): boolean => {
    if (!options.resolveMxFn) {
      if (mxCache.size > 1000) mxCache.clear()
      mxCache.set(clean, { ok, at: now, ttlMs })
    }
    return ok
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const records = await Promise.race([
      lookupMx(clean),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 2000) }),
    ])
    if (records === null) return failClosed ? store(false, MX_TRANSIENT_FAIL_TTL_MS) : true
    const ok = records.some((r) => typeof r.exchange === 'string' && r.exchange.trim() !== '' && r.exchange.trim() !== '.')
    return store(ok)
  } catch (err) {
    const code = (err as { code?: string })?.code ?? ''
    if (code === 'ENODATA') {
      // RFC 5321 §5.1: domains with no MX record can still receive mail via an A or AAAA record.
      const checkRecord = async (fn: (h: string) => Promise<string[]>): Promise<'ok' | 'none' | 'transient'> => {
        let t: ReturnType<typeof setTimeout> | undefined
        try {
          const res = await Promise.race([
            fn(clean).then((addrs) => (Array.isArray(addrs) && addrs.length > 0 ? 'ok' as const : 'none' as const)),
            new Promise<'transient'>((resolve) => { t = setTimeout(() => resolve('transient'), 1500) }),
          ])
          return res
        } catch (aErr) {
          const aCode = (aErr as { code?: string })?.code ?? ''
          return (aCode === 'ENODATA' || aCode === 'ENOTFOUND' || aCode === 'NXDOMAIN') ? 'none' : 'transient'
        } finally {
          if (t) clearTimeout(t)
        }
      }
      const [v4, v6] = await Promise.all([checkRecord(resolve4), checkRecord(resolve6)])
      if (v4 === 'ok' || v6 === 'ok') return store(true)
      if (v4 === 'none' && v6 === 'none') return store(false)
      return failClosed ? store(false, MX_TRANSIENT_FAIL_TTL_MS) : true
    }
    if (code === 'ENOTFOUND' || code === 'NXDOMAIN') {
      return store(false)
    }
    return failClosed ? store(false, MX_TRANSIENT_FAIL_TTL_MS) : true
  } finally {
    if (timer) clearTimeout(timer)
  }
}
