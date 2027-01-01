/** Pure deterministic email domain typo suggestions and quick-open webmail hints. */

const EXACT_TYPOS: Readonly<Record<string, string>> = {
  // Gmail
  'gmial.com': 'gmail.com',
  'gamil.com': 'gmail.com',
  'gmal.com': 'gmail.com',
  'gnail.com': 'gmail.com',
  'gmaill.com': 'gmail.com',
  'gmai.com': 'gmail.com',
  'gmaul.com': 'gmail.com',
  'gmil.com': 'gmail.com',
  'gimail.com': 'gmail.com',
  'gmail.co': 'gmail.com',
  'gmail.con': 'gmail.com',
  'gmail.cm': 'gmail.com',
  'gmail.om': 'gmail.com',
  'gmail.cim': 'gmail.com',
  'gmail.fr': 'gmail.com',
  'gmail.cpm': 'gmail.com',
  // Outlook / Hotmail / Live
  'outlok.com': 'outlook.com',
  'outllok.com': 'outlook.com',
  'outloo.com': 'outlook.com',
  'outloook.com': 'outlook.com',
  'outlook.con': 'outlook.com',
  'outlook.co': 'outlook.com',
  'outlook.cm': 'outlook.com',
  'outlok.fr': 'outlook.fr',
  'outlok.jp': 'outlook.jp',
  'hotmial.com': 'hotmail.com',
  'hotmal.com': 'hotmail.com',
  'hotamil.com': 'hotmail.com',
  'hotmaill.com': 'hotmail.com',
  'hotmail.con': 'hotmail.com',
  'hotmail.co': 'hotmail.com',
  'hotmial.fr': 'hotmail.fr',
  'hotmal.fr': 'hotmail.fr',
  'live.con': 'live.com',
  // iCloud
  'iclod.com': 'icloud.com',
  'icoud.com': 'icloud.com',
  'iclould.com': 'icloud.com',
  'icluod.com': 'icloud.com',
  'icloud.con': 'icloud.com',
  'icloud.co': 'icloud.com',
  // Proton
  'protonmial.com': 'protonmail.com',
  'protonmal.com': 'protonmail.com',
  'protonmail.con': 'protonmail.com',
  'proton.em': 'proton.me',
  'protn.me': 'proton.me',
  // Yahoo
  'yaho.com': 'yahoo.com',
  'yahooo.com': 'yahoo.com',
  'yhoo.com': 'yahoo.com',
  'yahoo.con': 'yahoo.com',
  'yaho.fr': 'yahoo.fr',
  'yahoo.co.j': 'yahoo.co.jp',
  'yaho.co.jp': 'yahoo.co.jp',
  // FR / Asia / DE providers
  'orang.fr': 'orange.fr',
  'ornage.fr': 'orange.fr',
  'wanado.fr': 'wanadoo.fr',
  'lapost.net': 'laposte.net',
  'free.f': 'free.fr',
  'navre.com': 'naver.com',
  'naver.con': 'naver.com',
  'qq.con': 'qq.com',
  'qq.cm': 'qq.com',
}

const MAJOR_DOMAINS = [
  'gmail.com',
  'outlook.com',
  'outlook.fr',
  'outlook.jp',
  'hotmail.com',
  'hotmail.fr',
  'icloud.com',
  'proton.me',
  'protonmail.com',
  'yahoo.com',
  'yahoo.fr',
  'yahoo.co.jp',
  'naver.com',
  'orange.fr',
  'wanadoo.fr',
  'laposte.net',
  'free.fr',
  'sfr.fr',
  'live.com',
  'live.fr',
  'qq.com',
  '163.com',
  'web.de',
  'gmx.de',
  't-online.de',
] as const

const MAJOR_SET = new Set<string>(MAJOR_DOMAINS)

const KNOWN_REAL_DOMAINS = new Set<string>([
  'mail.com',
  'ymail.com',
  'email.com',
  'gmx.com',
  'gmx.net',
  'gmx.fr',
  'gmx.at',
  'gmx.ch',
  'msn.com',
  'me.com',
  'mac.com',
  'pm.me',
  'inbox.com',
  'fastmail.com',
  'hey.com',
  'aol.com',
  'zoho.com',
  'mail.ru',
  'yandex.ru',
  'yandex.com',
  'googlemail.com',
  'hotmail.co.uk',
  'outlook.de',
  'outlook.es',
  'yahoo.de',
  'yahoo.es',
  'yahoo.co.uk',
  'live.de',
  'live.co.uk',
  'live.jp',
  'icloud.fr',
  '126.com',
  'sina.com',
  'foxmail.com',
])

function editDistanceOne(a: string, b: string): boolean {
  const la = a.length
  const lb = b.length
  if (Math.abs(la - lb) > 1) return false
  if (la === lb) {
    let diff = 0
    let firstDiff = -1
    for (let i = 0; i < la; i++) {
      if (a[i] !== b[i]) {
        diff++
        if (firstDiff < 0) firstDiff = i
        if (diff > 2) return false
      }
    }
    if (diff === 1) return true
    // Single adjacent transposition (e.g. gmial -> gmail)
    return diff === 2 && firstDiff + 1 < la && a[firstDiff] === b[firstDiff + 1] && a[firstDiff + 1] === b[firstDiff]
  }
  const [shorter, longer] = la < lb ? [a, b] : [b, a]
  let i = 0
  let j = 0
  let skipped = false
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i++
      j++
    } else if (!skipped) {
      skipped = true
      j++
    } else {
      return false
    }
  }
  return true
}

/** Suggests a corrected full email when the domain matches a common provider typo, otherwise null. */
export function suggestEmailTypo(raw: string): string | null {
  const clean = raw.trim().toLowerCase()
  const at = clean.indexOf('@')
  if (at < 1 || at !== clean.lastIndexOf('@')) return null
  const local = clean.slice(0, at)
  const domain = clean.slice(at + 1)
  if (!domain || !domain.includes('.') || MAJOR_SET.has(domain) || KNOWN_REAL_DOMAINS.has(domain)) return null
  const exact = EXACT_TYPOS[domain]
  if (exact) return `${local}@${exact}`
  if (domain.length < 6) return null
  const dot = domain.indexOf('.')
  const sld = dot > 0 ? domain.slice(0, dot) : domain
  const tld = dot > 0 ? domain.slice(dot + 1) : ''
  if (sld.length < 4 || !tld) return null
  for (const target of MAJOR_DOMAINS) {
    if (target.length < 7) continue
    const tDot = target.indexOf('.')
    if (tDot <= 0 || target.slice(tDot + 1) !== tld) continue
    if (editDistanceOne(sld, target.slice(0, tDot))) return `${local}@${target}`
  }
  return null
}

export interface WebmailHint {
  readonly name: string
  readonly url: string
}

const WEBMAIL_BY_DOMAIN: Readonly<Record<string, WebmailHint>> = {
  'gmail.com': { name: 'Gmail', url: 'https://mail.google.com' },
  'googlemail.com': { name: 'Gmail', url: 'https://mail.google.com' },
  'outlook.com': { name: 'Outlook', url: 'https://outlook.live.com/mail/' },
  'outlook.fr': { name: 'Outlook', url: 'https://outlook.live.com/mail/' },
  'outlook.jp': { name: 'Outlook', url: 'https://outlook.live.com/mail/' },
  'hotmail.com': { name: 'Outlook', url: 'https://outlook.live.com/mail/' },
  'hotmail.fr': { name: 'Outlook', url: 'https://outlook.live.com/mail/' },
  'live.com': { name: 'Outlook', url: 'https://outlook.live.com/mail/' },
  'live.fr': { name: 'Outlook', url: 'https://outlook.live.com/mail/' },
  'icloud.com': { name: 'iCloud Mail', url: 'https://www.icloud.com/mail' },
  'me.com': { name: 'iCloud Mail', url: 'https://www.icloud.com/mail' },
  'mac.com': { name: 'iCloud Mail', url: 'https://www.icloud.com/mail' },
  'proton.me': { name: 'Proton Mail', url: 'https://mail.proton.me' },
  'protonmail.com': { name: 'Proton Mail', url: 'https://mail.proton.me' },
  'pm.me': { name: 'Proton Mail', url: 'https://mail.proton.me' },
  'yahoo.com': { name: 'Yahoo Mail', url: 'https://mail.yahoo.com' },
  'yahoo.fr': { name: 'Yahoo Mail', url: 'https://mail.yahoo.com' },
  'yahoo.co.jp': { name: 'Yahoo! Mail', url: 'https://mail.yahoo.co.jp' },
  'orange.fr': { name: 'Orange Mail', url: 'https://mail.orange.fr' },
  'wanadoo.fr': { name: 'Orange Mail', url: 'https://mail.orange.fr' },
  'free.fr': { name: 'Webmail Free', url: 'https://webmail.free.fr' },
  'sfr.fr': { name: 'SFR Mail', url: 'https://webmail.sfr.fr' },
  'laposte.net': { name: 'La Poste', url: 'https://www.laposte.net/accueil' },
  'gmx.de': { name: 'GMX', url: 'https://www.gmx.net' },
  'web.de': { name: 'WEB.DE', url: 'https://web.de' },
  't-online.de': { name: 'T-Online', url: 'https://email.t-online.de' },
  'naver.com': { name: 'Naver Mail', url: 'https://mail.naver.com' },
  'qq.com': { name: 'QQ Mail', url: 'https://mail.qq.com' },
  '163.com': { name: '163 Mail', url: 'https://mail.163.com' },
}

export function webmailHintFor(email: string): WebmailHint | null {
  const clean = email.trim().toLowerCase()
  const at = clean.lastIndexOf('@')
  if (at < 1) return null
  return WEBMAIL_BY_DOMAIN[clean.slice(at + 1)] ?? null
}
