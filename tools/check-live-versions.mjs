#!/usr/bin/env node
/**
 * Live downloadable version checker & reply guardrail for Rooftop.
 *
 * Queries the real public distribution endpoints (zero private credentials):
 *   - iOS (App Store):      iTunes Lookup API for App Store ID 6841462388
 *   - Android (Google Play): public Google Play listing for gg.rooftop.Rooftop
 *   - Windows / macOS / Linux: https://dl.rooftop.gg/latest*.yml
 *   - Web:                  https://rooftop.gg/app/version.json
 *
 * Usage:
 *   node tools/check-live-versions.mjs [--json]
 *   node tools/check-live-versions.mjs --assert <platform[,platform...]> <version> [--json]
 *   node tools/check-live-versions.mjs --check-reply "<text>" --platform <platform[,platform...]> [--closing] [--json]
 */

import { pathToFileURL } from 'node:url'

export const ALL_PLATFORMS = ['ios', 'android', 'windows', 'mac', 'linux', 'web']
export const MOBILE_PLATFORMS = new Set(['ios', 'android'])

export const LIVE_ENDPOINTS = {
  ios: (now = Date.now()) => `https://itunes.apple.com/lookup?id=6841462388&country=fr&_=${now}`,
  android: () => 'https://play.google.com/store/apps/details?id=gg.rooftop.Rooftop&hl=en&gl=US',
  windows: () => 'https://dl.rooftop.gg/latest.yml',
  mac: () => 'https://dl.rooftop.gg/latest-mac.yml',
  linux: () => 'https://dl.rooftop.gg/latest-linux.yml',
  web: () => 'https://rooftop.gg/app/version.json',
}

export const PLATFORM_LABELS = {
  ios: 'iOS (App Store)',
  android: 'Android (Google Play)',
  windows: 'Windows (dl.rooftop.gg)',
  mac: 'macOS (dl.rooftop.gg)',
  linux: 'Linux (dl.rooftop.gg)',
  web: 'Web (rooftop.gg/app)',
}

const UNIT_SUFFIX_RE = /^(?:\s*(?:ms|s|sec|secs|min|mins|h|hr|hrs|mb|mo|gb|go|kb|ko|kbps|mbps|px|dp|hz|fps|%|€|\$|k|m|ans|jours|days|users|membres|members|messages|photos|videos|vidéos|vues|views|abonnés|followers|ping))\b/i
const TAGGED_VERSION_RE =
  /(?:^|[^\p{L}\p{N}_./-])(?:(?:v|ver|version|build)\.?\s*|(?:dans\s+la|sur\s+la|en\s+version|la\s+version|in\s+version|to\s+version|update\s+to|en|in|to|la)\s+)(\d{3,6})(?:\.0\.0)?(?![\d.])/giu
const BARE_VERSION_RE = /(?<![#@$€+.\d/:-])\b(\d{4,6})(?:\.0\.0)?\b(?![./:-]\d)/gu

const FIX_CLAIM_RE =
  /\b(?:fix(?:ed|es)?|corrig[ée]?s?|r[ée]gl[ée]?s?|r[ée]solu[es]?|patch(?:ed)?|shipped|d[ée]ploy[ée]?s?|dispo(?:nible)?s?|live|update\s+(?:now|to|your|the)|mettre\s+[àa]\s+jour|mets\s+[àa]\s+jour|mise\s+[àa]\s+jour|resuelto|corregido|actualiza|behoben|aktualisiere|corrigido|atualize)\b|修正|アップデート|更新/iu

export function parseMajorInteger(raw) {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return raw
  if (typeof raw !== 'string') return null
  const m = raw.trim().match(/^v?(\d{1,6})(?:\.0\.0)?$/)
  if (!m) return null
  const n = Number(m[1])
  return Number.isInteger(n) && n > 0 ? n : null
}

export function parseDesktopYamlVersion(yaml) {
  if (typeof yaml !== 'string') return null
  const m = yaml.match(/^version:\s*["']?(\d{1,6})(?:\.\d+)*["']?\s*$/m)
  return m ? Number(m[1]) : null
}

export function parseWebVersion(raw) {
  if (raw && typeof raw === 'object' && 'version' in raw) {
    return parseMajorInteger(String(raw.version))
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return parseMajorInteger(String(parsed?.version ?? ''))
    } catch {
      return null
    }
  }
  return null
}

export function parseItunesVersion(raw) {
  let obj = raw
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw)
    } catch {
      return null
    }
  }
  const first = Array.isArray(obj?.results) ? obj.results[0] : null
  return parseMajorInteger(String(first?.version ?? ''))
}

export function parsePlayStoreVersion(html) {
  if (typeof html !== 'string' || !html) return null
  // Structured Google Play AF_initDataCallback field 141 holds the live downloadable version string.
  const field141 = html.match(/"141":\[\[\["(\d{1,6})(?:\.\d+)*"\]\]/)
  if (field141) return Number(field141[1])
  // Fallback: version tuple immediately followed by targetSdk / minSdk metadata.
  const tuple = html.match(/\[\[\["(\d{3,6})(?:\.\d+)*"\]\],\s*\[\[\[\d{2}\]\]/)
  if (tuple) return Number(tuple[1])
  return null
}

export function normalizePlatform(raw) {
  if (typeof raw !== 'string') return []
  const s = raw.trim().toLowerCase()
  if (!s) return []
  if (s === 'all') return [...ALL_PLATFORMS]
  if (s === 'mobile' || s === 'phone' || s === 'stores') return ['ios', 'android']
  if (s === 'desktop' || s === 'pc') return ['windows', 'mac', 'linux']
  if (s === 'ios' || s === 'iphone' || s === 'ipad' || s === 'appstore' || s === 'app-store') return ['ios']
  if (s === 'android' || s === 'play' || s === 'playstore' || s === 'google-play') return ['android']
  if (s === 'windows' || s === 'win' || s === 'win32') return ['windows']
  if (s === 'mac' || s === 'macos' || s === 'darwin' || s === 'osx') return ['mac']
  if (s === 'linux' || s === 'appimage') return ['linux']
  if (s === 'web' || s === 'browser') return ['web']
  return []
}

export function normalizePlatforms(rawList) {
  const out = new Set()
  for (const item of rawList ?? []) {
    for (const part of String(item).split(',')) {
      for (const p of normalizePlatform(part)) out.add(p)
    }
  }
  return [...out]
}

export function extractClaimedVersions(text) {
  if (typeof text !== 'string' || !text.trim()) return []
  const found = new Set()

  // Strip ISO / slash dates so "2026-12-22" or "22/12/2026" is never treated as a version.
  const cleaned = text.replace(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, ' ')

  for (const m of cleaned.matchAll(TAGGED_VERSION_RE)) {
    const full = m[0]
    const digits = m[1]
    const n = Number(digits)
    if (!Number.isInteger(n) || n < 100) continue
    const after = cleaned.slice((m.index ?? 0) + full.length)
    if (UNIT_SUFFIX_RE.test(after)) continue
    // Ignore French/English calendar years after bare prepositions ("en 2026", "in 2027").
    const isExplicitTag = /(?:v|ver|version|build)\b/i.test(full)
    if (!isExplicitTag && n >= 2020 && n <= 2035) continue
    found.add(n)
  }

  for (const m of cleaned.matchAll(BARE_VERSION_RE)) {
    const digits = m[1]
    const n = Number(digits)
    if (!Number.isInteger(n) || n < 2100) continue
    const after = cleaned.slice((m.index ?? 0) + m[0].length)
    if (UNIT_SUFFIX_RE.test(after)) continue
    found.add(n)
  }

  return [...found].sort((a, b) => a - b)
}

export function detectFixClaim(text) {
  if (typeof text !== 'string' || !text.trim()) return false
  return FIX_CLAIM_RE.test(text)
}

export async function fetchPlatformLiveVersion(platform, { fetchImpl = globalThis.fetch, now = Date.now(), timeoutMs = 10_000 } = {}) {
  const mkUrl = LIVE_ENDPOINTS[platform]
  if (!mkUrl) return { platform, version: null, error: `Unknown platform "${platform}"` }
  const url = mkUrl(now)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const headers =
      platform === 'android'
        ? {
            'User-Agent':
              'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Accept-Language': 'en-US,en;q=0.9',
          }
        : { 'User-Agent': 'RooftopLiveVersionCheck/1' }
    const res = await fetchImpl(url, { headers, signal: controller.signal })
    if (!res.ok) return { platform, version: null, error: `HTTP ${res.status} from ${url}` }
    const body = await res.text()
    let version = null
    if (platform === 'ios') version = parseItunesVersion(body)
    else if (platform === 'android') version = parsePlayStoreVersion(body)
    else if (platform === 'web') version = parseWebVersion(body)
    else version = parseDesktopYamlVersion(body)
    if (version === null) return { platform, version: null, error: `Could not parse live version from ${url}` }
    return { platform, version, error: null }
  } catch (err) {
    return { platform, version: null, error: err instanceof Error ? err.message : String(err) }
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchLiveVersions({
  fetchImpl = globalThis.fetch,
  now = Date.now(),
  platforms = ALL_PLATFORMS,
  timeoutMs = 10_000,
} = {}) {
  const unique = normalizePlatforms(platforms)
  const target = unique.length ? unique : [...ALL_PLATFORMS]
  const results = await Promise.all(target.map((p) => fetchPlatformLiveVersion(p, { fetchImpl, now, timeoutMs })))
  const versions = {}
  const errors = {}
  for (const r of results) {
    versions[r.platform] = r.version
    if (r.error) errors[r.platform] = r.error
  }
  return { versions, errors }
}

export function verifyVersionAgainstLive({ version, platforms, live, fetchErrors = {} }) {
  const target = normalizePlatforms(platforms)
  const errors = []
  if (!Number.isInteger(version) || version <= 0) {
    errors.push(`Invalid version "${version}" (expected a positive integer Rooftop build number).`)
    return { ok: false, errors, platforms: target }
  }
  if (!target.length) {
    errors.push('No valid target platform provided (use ios, android, windows, mac, linux, web, mobile, or desktop).')
    return { ok: false, errors, platforms: target }
  }
  for (const p of target) {
    const cur = live?.[p] ?? null
    if (cur === null) {
      const detail = fetchErrors[p] ? ` (${fetchErrors[p]})` : ''
      errors.push(`Cannot verify live downloadable version for ${PLATFORM_LABELS[p] ?? p}${detail}.`)
      continue
    }
    if (version > cur) {
      errors.push(
        `Version ${version} is NOT live yet on ${PLATFORM_LABELS[p] ?? p} (currently downloadable: ${cur}). Wait until ${version} is live on the store before replying.`,
      )
    }
  }
  return { ok: errors.length === 0, errors, platforms: target }
}

export function verifyReplyAgainstLive({ text, platforms, live, fetchErrors = {}, isClosing = false }) {
  const target = normalizePlatforms(platforms)
  const claimedVersions = extractClaimedVersions(text)
  const fixClaim = detectFixClaim(text)
  const errors = []

  if (!target.length) {
    return { ok: true, errors, claimedVersions, platforms: target }
  }

  for (const v of claimedVersions) {
    const check = verifyVersionAgainstLive({ version: v, platforms: target, live, fetchErrors })
    for (const err of check.errors) {
      if (!errors.includes(err)) errors.push(err)
    }
  }

  if (isClosing && fixClaim && claimedVersions.length === 0) {
    const mobileTargets = target.filter((p) => MOBILE_PLATFORMS.has(p))
    if (mobileTargets.length > 0) {
      const summary = mobileTargets
        .map((p) => `${PLATFORM_LABELS[p]}: ${live?.[p] ?? 'unavailable'}`)
        .join(', ')
      errors.push(
        `Closing fix reply for mobile must include the exact version number verified live on the store (${summary}).`,
      )
    }
  }

  return { ok: errors.length === 0, errors, claimedVersions, platforms: target }
}

export function parseCliArgs(argv) {
  const out = { json: false, closing: false, assertPlatforms: null, assertVersion: null, checkReply: null, platforms: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--json') {
      out.json = true
    } else if (a === '--closing') {
      out.closing = true
    } else if (a === '--assert') {
      out.assertPlatforms = argv[++i] ?? ''
      out.assertVersion = argv[++i] ?? ''
    } else if (a === '--check-reply') {
      out.checkReply = argv[++i] ?? ''
    } else if (a === '--platform' || a === '--platforms') {
      out.platforms.push(argv[++i] ?? '')
    } else if (a === '--help' || a === '-h') {
      out.help = true
    }
  }
  return out
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2))
  if (args.help) {
    console.log(
      [
        'Usage:',
        '  node tools/check-live-versions.mjs [--json]',
        '  node tools/check-live-versions.mjs --assert <ios|android|mobile|windows|mac|linux|desktop|web> <version> [--json]',
        '  node tools/check-live-versions.mjs --check-reply "<text>" --platform <platform[,...]> [--closing] [--json]',
      ].join('\n'),
    )
    process.exit(0)
  }

  if (args.assertPlatforms !== null) {
    const platforms = normalizePlatforms([args.assertPlatforms])
    const version = parseMajorInteger(args.assertVersion)
    const { versions, errors: fetchErrors } = await fetchLiveVersions({ platforms: platforms.length ? platforms : ALL_PLATFORMS })
    const res = verifyVersionAgainstLive({ version, platforms, live: versions, fetchErrors })
    if (args.json) {
      console.log(JSON.stringify({ ...res, version, live: versions, fetchErrors }, null, 2))
    } else if (res.ok) {
      console.log(`OK: Rooftop ${version} is live on ${platforms.map((p) => `${PLATFORM_LABELS[p]} (${versions[p]})`).join(', ')}.`)
    } else {
      for (const e of res.errors) console.error(`BLOCKED: ${e}`)
    }
    process.exit(res.ok ? 0 : 1)
  }

  if (args.checkReply !== null) {
    const platforms = normalizePlatforms(args.platforms)
    if (!platforms.length) {
      console.error('Missing --platform <ios|android|mobile|windows|mac|linux|desktop|web>.')
      process.exit(1)
    }
    const { versions, errors: fetchErrors } = await fetchLiveVersions({ platforms })
    const res = verifyReplyAgainstLive({
      text: args.checkReply,
      platforms,
      live: versions,
      fetchErrors,
      isClosing: args.closing,
    })
    if (args.json) {
      console.log(JSON.stringify({ ...res, live: versions, fetchErrors }, null, 2))
    } else if (res.ok) {
      console.log(`OK: reply verified against ${platforms.map((p) => `${PLATFORM_LABELS[p]} (${versions[p]})`).join(', ')}.`)
    } else {
      for (const e of res.errors) console.error(`BLOCKED: ${e}`)
    }
    process.exit(res.ok ? 0 : 1)
  }

  const { versions, errors } = await fetchLiveVersions()
  if (args.json) {
    console.log(JSON.stringify({ live: versions, errors }, null, 2))
  } else {
    for (const p of ALL_PLATFORMS) {
      const val = versions[p] !== null ? String(versions[p]) : `ERROR (${errors[p] ?? 'unknown'})`
      console.log(`${PLATFORM_LABELS[p].padEnd(28)} ${val}`)
    }
  }
  process.exit(Object.keys(errors).length === 0 ? 0 : 1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
