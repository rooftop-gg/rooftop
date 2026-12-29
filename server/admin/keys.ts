import { createHmac } from 'node:crypto'

export const IP_HASH_PREFIX = 'ip#'
export const SUBNET_HASH_PREFIX = 'net#'

export const isHashedIp = (raw: string): boolean => /^ip#[a-f0-9]{16}$/.test(raw)
export const isHashedSubnet = (raw: string): boolean => /^net#[a-f0-9]{16}$/.test(raw)

export function hashIpToken(rawIp: string, key: string): string {
  const clean = normalizeIp(rawIp)
  if (!clean) return ''
  if (isHashedIp(clean)) return clean
  return `${IP_HASH_PREFIX}${createHmac('sha256', key).update(`ip:${clean}`).digest('hex').slice(0, 16)}`
}

export function hashSubnetToken(rawSubnet: string, key: string): string {
  const clean = rawSubnet.trim().toLowerCase()
  if (!clean) return ''
  if (isHashedSubnet(clean)) return clean
  return `${SUBNET_HASH_PREFIX}${createHmac('sha256', key).update(`subnet:${clean}`).digest('hex').slice(0, 16)}`
}

export function canonicalEmail(raw: string): string {
  const email = raw.trim().toLowerCase()
  const at = email.lastIndexOf('@')
  if (at < 1) return ''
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

export function normalizeIp(raw: string): string {
  const cleaned = raw.trim().toLowerCase()
  if (cleaned.startsWith('::ffff:')) return cleaned.slice(7)
  return cleaned
}

export function subnetOf(rawIp: string): string {
  const ip = normalizeIp(rawIp)
  if (!ip) return ''
  // Ignore loopback / RFC1918 / link-local so local dev or internal proxies never produce false subnet alerts.
  if (ip === '::1' || ip.startsWith('127.') || ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) {
    return ''
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)
  if (v4) {
    const a = Number(v4[1]), b = Number(v4[2])
    if (a === 172 && b >= 16 && b <= 31) return ''
    return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`
  }
  if (ip.includes(':')) {
    // Expand :: compressed IPv6 into 8 groups to compute canonical /64 prefix.
    const halves = ip.split('::')
    if (halves.length <= 2) {
      const left = halves[0] ? halves[0].split(':').filter(Boolean) : []
      const right = halves[1] ? halves[1].split(':').filter(Boolean) : []
      const missing = Math.max(0, 8 - left.length - right.length)
      const full = [...left, ...Array.from({ length: missing }, () => '0'), ...right].slice(0, 8)
      if (full.length >= 4) {
        return `${full.slice(0, 4).map((g) => g.replace(/^0+/, '') || '0').join(':')}::/64`
      }
    }
  }
  return ''
}

export const canonicalPair = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a])
export const pairKey = (a: string, b: string): string => {
  const [x, y] = canonicalPair(a, b)
  return `${x}\0${y}`
}

export const IP_TTL_MS = 14 * 86400_000
export const RECENT_ACCOUNT_MS = 72 * 3600_000
