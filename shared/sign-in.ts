/** What the three steps of the sign-in share on the web: the code as it is typed, the email shape, and the length of a name. */

export const CODE_LENGTH = 6
/** The longest name an account takes: `PSEUDO_RE`, on the server, refuses the next letter. */
export const PSEUDO_MAX = 16
export const PSEUDO_RE = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{2,15}$/u

const LATIN_SCRIPT_RE = /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/
const CYRILLIC_SCRIPT_RE = /[\u0400-\u052F]/
const GREEK_SCRIPT_RE = /[\u0370-\u03FF]/
const EMAIL_LOCAL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$/
const EMAIL_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const EMAIL_TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9]{2,59})$/

/**
 * The digits to show once the field holds `raw`. A full code takes no more, but after a refusal the next digit starts
 * a new one: nobody has to clear the six by hand.
 */
export function nextCode(before: string, raw: string, refused: boolean): string {
  const digits = raw.replace(/\D/g, '')
  const again = refused && digits.length > before.length && digits.startsWith(before)
  return (again ? digits.slice(before.length) : digits).slice(0, CODE_LENGTH)
}

/** Normalizes fullwidth IME punctuation (`＠`, `．`, `。`), spaces around `@`, and trailing dots on an email input. */
export function normalizeEmail(raw: string): string {
  return raw
    .trim()
    .replace(/\uFF20/g, '@')
    .replace(/[\uFF0E\u3002]/g, '.')
    .replace(/\s*@\s*/g, '@')
    .replace(/\.+$/, '')
    .toLowerCase()
}

/** Matches server `isValidEmail` so clients catch malformed addresses inline instead of sending failing OTP requests. */
export function emailFits(raw: string): boolean {
  const email = normalizeEmail(raw)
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

/** Rejects mixed Latin/Cyrillic/Greek homoglyph combinations while allowing single-script and Latin+CJK handles. */
export function hasConfusableMixedScripts(raw: string): boolean {
  const latin = LATIN_SCRIPT_RE.test(raw)
  const cyrillic = CYRILLIC_SCRIPT_RE.test(raw)
  const greek = GREEK_SCRIPT_RE.test(raw)
  return (latin && cyrillic) || (latin && greek) || (cyrillic && greek)
}

/** Whether the server would take this handle: 3 to 16 Unicode letters/digits plus `_ . -`, without mixed-script spoofing. */
export function pseudoFits(raw: string): boolean {
  const clean = raw.trim().normalize('NFC')
  return PSEUDO_RE.test(clean) && !hasConfusableMixedScripts(clean)
}
