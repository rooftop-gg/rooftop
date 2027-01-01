/** Errors and telemetry: what goes to the errors channel, and sanctions heard. */
import { createHome } from '../runtime/home'
import { prepareClientErrorReport, reportKey } from '../runtime/error-filter'
import { createInviteFunnelTracker } from '../../../shared/invite-funnel'
import { VOICE_CRYPTO_UNAVAILABLE } from '../runtime/voice/media'
import { play as sound } from '../runtime/sounds'
import type { DeviceHint, DeviceKind } from '../../../shared/home'
import { stopSoundsFrom } from '../runtime/soundbox'
import { createDiscoverPanel } from '../discover-ui'
import { createLootPanel } from '../loot-ui'
import { spaceTile } from '../spaces'
import { spaceBase, spaceSlug } from '../../../shared/spaces'
import { soundsOn, soundCategoryOn, soundVolume } from '../runtime/sounds'
import { lang } from '../words'
import { $, addresses, kept, net, rooftop, voice, voiceNet } from './core'
import './shell'
import { accountState, canLeaveSpace, clearSoundGlow, isFrontInfoResolved, isStandaloneServer, leaveSpaceItem, menu, openAddSpaceModal, openSpace, paint, shared, showNoticeToast, tr } from './index'

// ---- an error on this screen goes to the errors channel: its words, the version and the system, nothing of the person's
const reportedErrors = new Map<string, number>()
const recentClientErrors: string[] = []
const RECENT_CLIENT_ERRORS_MAX = 8
const REPORT_ERROR_TTL_MS = 10 * 60_000
/** Bounded, already-scrubbed recent client errors from this session (attached anonymously on Goodbye). */
export function recentErrorSummary(): string {
  return recentClientErrors.join('\n')
}
function recordRecentClientError(where: string, message: string): void {
  const line = `${where}: ${message}`.replace(/[\r\n]+/g, ' ').trim().slice(0, 140)
  if (!line) return
  if (recentClientErrors[recentClientErrors.length - 1] === line) return
  recentClientErrors.push(line)
  if (recentClientErrors.length > RECENT_CLIENT_ERRORS_MAX) recentClientErrors.shift()
}
function telemetryDeviceId(): string {
  try {
    const key = 'rt_telemetry_id'
    const existing = window.localStorage?.getItem(key)?.trim() ?? ''
    if (/^[a-f0-9]{16}$/i.test(existing)) return existing.toLowerCase()
    const bytes = new Uint8Array(8)
    crypto.getRandomValues(bytes)
    const fresh = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    window.localStorage?.setItem(key, fresh)
    return fresh
  } catch {
    return ''
  }
}
export function reportError(where: string, error: unknown, meta?: { filename?: string; lineno?: number; colno?: number }): void {
  const ownOrigin = typeof window !== 'undefined' ? (window.location?.origin ?? '') : ''
  const message = prepareClientErrorReport(where, error, meta, ownOrigin)
  if (!message) return
  recordRecentClientError(where, message)
  const now = Date.now()
  const key = reportKey(where, message)
  const last = reportedErrors.get(key)
  if (last !== undefined && now - last < REPORT_ERROR_TTL_MS) return
  if (reportedErrors.size > 128) {
    for (const [k, at] of reportedErrors) if (now - at >= REPORT_ERROR_TTL_MS) reportedErrors.delete(k)
  }
  reportedErrors.set(key, now)
  const device = telemetryDeviceId()
  void fetch(`${addresses.front}/api/report`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ where, message, version: addresses.version, system: 'web', ...(device ? { device } : {}) }) }).catch(() => undefined)
}
export const inviteFunnel = createInviteFunnelTracker(typeof sessionStorage !== 'undefined' ? sessionStorage : null)
export function reportTelemetry(event: string, detail = ''): void {
  if (!addresses.front || !isFrontInfoResolved() || isStandaloneServer()) return
  void (async () => {
    const token = await rooftop.account.pass(new URL(addresses.front).hostname).catch(() => null)
    if (!token) return
    await fetch(`${addresses.front}/api/telemetry`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
      body: JSON.stringify({ event, system: rooftop.platform, detail }),
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(4000) : undefined,
    })
  })().catch(() => undefined)
}
export function reportPublicTelemetry(event: 'ux_invite_funnel', detail: 'opened'): void {
  if (!addresses.front || !isFrontInfoResolved() || isStandaloneServer()) return
  void (async () => {
    const token = await rooftop.account.pass(new URL(addresses.front).hostname).catch(() => null)
    const headers: Record<string, string> = { 'content-type': 'text/plain' }
    if (token) headers.authorization = `Bearer ${token}`
    await fetch(`${addresses.front}/api/telemetry`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ event, system: rooftop.platform, detail }),
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(4000) : undefined,
    })
  })().catch(() => undefined)
}
const AUDIO_INCIDENT_COOLDOWN_MS = 30 * 60_000
const AUDIO_INCIDENT_MAX_PER_SESSION = 3
const audioIncidentLastAt = new Map<string, number>()
let audioIncidentCount = 0
function reportAudioIncident(kind: 'mic_open_failed' | 'mic_silent_detected', rawDetail = ''): void {
  if (!addresses.front) return
  if (!accountState.account.signedIn) return
  if (audioIncidentCount >= AUDIO_INCIDENT_MAX_PER_SESSION) return
  const detail = rawDetail.trim()
  const detailKey = detail.toLowerCase().slice(0, 80)
  const key = `${kind}:${detailKey}`
  const now = Date.now()
  const last = audioIncidentLastAt.get(key)
  if (last !== undefined && now - last < AUDIO_INCIDENT_COOLDOWN_MS) return
  void (async () => {
    const pass = await rooftop.account.pass(new URL(addresses.front).hostname).catch(() => null)
    if (!pass || !accountState.account.signedIn) return
    if (audioIncidentCount >= AUDIO_INCIDENT_MAX_PER_SESSION) return
    const ts = Date.now()
    const prev = audioIncidentLastAt.get(key)
    if (prev !== undefined && ts - prev < AUDIO_INCIDENT_COOLDOWN_MS) return
    audioIncidentLastAt.set(key, ts)
    audioIncidentCount += 1
    const diagnostics = [
      `ua=${(navigator.userAgent || '').slice(0, 200)}`,
      `online=${String(navigator.onLine)}`,
      `platform=${rooftop.platform}`,
      `muted=${String(voice.muted)}`,
      `deafened=${String(voice.deafened)}`,
      `inCall=${String(Boolean(voice.call))}`,
      `inRoom=${String(Boolean(voice.channel))}`,
      `inputDevice=${voice.devices.input ? 'custom' : 'default'}`,
      `outputDevice=${voice.devices.output ? 'custom' : 'default'}`,
    ].join('\n')
    await fetch(`${addresses.front}/api/audio-incident`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${pass}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind,
        detail,
        version: addresses.version,
        platform: 'web',
        view: 'web',
        diagnostics,
      }),
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(4000) : undefined,
    })
  })().catch(() => undefined)
}
voice.onTelemetry((ev) => {
  reportTelemetry(ev.event, ev.detail)
  const detailNorm = (ev.detail ?? '').trim().toLowerCase()
  if (ev.event === 'mic_open_failed' && detailNorm !== 'denied' && detailNorm !== 'missing') {
    reportAudioIncident('mic_open_failed', ev.detail ?? '')
  } else if (ev.event === 'mic_silent_detected') {
    reportAudioIncident('mic_silent_detected', ev.detail ?? '')
  }
})
voice.onError((where, error) => {
  reportError(where, error)
  if (error instanceof Error && error.message.startsWith(VOICE_CRYPTO_UNAVAILABLE)) {
    showNoticeToast(
      tr("Le chiffrement de l'appel n'a pas pu se charger. Recharge la page, puis rejoins l'appel.", 'Call encryption could not load. Reload the page, then join the call again.'),
      'warn', { label: tr('Recharger', 'Reload'), run: () => location.reload() }, 20_000,
    )
  }
})
addEventListener('error', (event) => reportError('page', event.error ?? event.message, { filename: event.filename, lineno: event.lineno, colno: event.colno }))
addEventListener('unhandledrejection', (event) => reportError('page', event.reason))
/** Device metadata sent to the front desk so other sessions see what is live right now. */
export function myDeviceHint(): DeviceHint {
  const ua = navigator.userAgent || ''
  const kind: DeviceKind = 'web'
  const os = /iPhone|iPad|iPod/i.test(ua) ? 'iOS'
    : /Android/i.test(ua) ? 'Android'
      : /Windows/i.test(ua) ? 'Windows'
        : /Mac OS X|Macintosh/i.test(ua) ? 'macOS'
          : /Linux/i.test(ua) ? 'Linux'
            : ''
  const browser = /Edg\//i.test(ua) ? 'Edge'
    : /Firefox\//i.test(ua) ? 'Firefox'
      : /Chrome\//i.test(ua) || /Chromium\//i.test(ua) ? 'Chrome'
        : /Safari\//i.test(ua) ? 'Safari'
          : ''
  return { kind, os, ...(browser ? { browser } : {}), version: addresses.version }
}
/** Friends and what they write: the person's, whatever server they are on. */
export const home = createHome(addresses.front, () => rooftop.account.pass(new URL(addresses.front).hostname), myDeviceHint)
/** Members just kicked or banned from a call so their departing voice update does not also play the generic leave cue. */
export const recentSanctioned = new Map<string, number>()
let lastSanctionCue: { kind: 'kick' | 'ban'; at: number } | null = null
export function playSanctionSound(kind: 'kick' | 'ban'): void {
  const now = Date.now()
  if (lastSanctionCue && lastSanctionCue.kind === kind && now - lastSanctionCue.at < 1500) return
  lastSanctionCue = { kind, at: now }
  sound(kind)
}
export function handleSanctionEvent(ev: { kind: 'kick' | 'ban'; channel?: string; member: string; actor?: string }, onVoiceNet: boolean): void {
  const now = Date.now()
  for (const [mid, at] of recentSanctioned) if (now - at > 3000) recentSanctioned.delete(mid)
  recentSanctioned.set(ev.member, now)
  if (ev.kind === 'kick' || ev.kind === 'ban') {
    stopSoundsFrom(ev.member)
    clearSoundGlow(ev.member)
  }
  const meId = onVoiceNet ? voiceNet.me : net.me
  const isActor = !!ev.actor && ev.actor === meId
  const inSameVoice = !!ev.channel && voice.channel === ev.channel && !voice.deafened
  if (isActor || inSameVoice) playSanctionSound(ev.kind)
}

/** The team's page opens in the browser, on someone's file when it is asked for (an account, or a name). */
export function openTeamPage(who?: string): void {
  void rooftop.open(`${addresses.site || 'https://rooftop.gg'}/admin${who ? `/users/${encodeURIComponent(who)}` : ''}`)
}
/** Full-pane public server directory (`/list`), opened from the rail button right above Crates. */
export const discoverPanel = createDiscoverPanel($('#discoverpanel'), {
  tr,
  front: () => addresses.front,
  mine: () => {
    const hubUrl = shared || spaceBase(addresses.front, 'hub')
    const left = (home.hubLeft || kept.get('rooftop.hubLeft') === '1') && !home.spaces.some((s) => s.slug === 'hub')
    return new Set([...home.spaces.map((s) => s.slug), ...(left ? [] : ['hub', spaceSlug(addresses.front, hubUrl)])])
  },
  hubLeft: () => (home.hubLeft || kept.get('rooftop.hubLeft') === '1') && !home.spaces.some((s) => s.slug === 'hub'),
  hubUrl: () => shared || spaceBase(addresses.front, 'hub'),
  tile: spaceTile,
  onOpenPlace: (place) => {
    if (place.slug !== 'hub' && !home.spaces.some((s) => s.slug === place.slug)) {
      home.joinSpace(place.slug)
    }
    discoverPanel.close()
    openSpace(place.address)
  },
  canLeave: (slug) => canLeaveSpace(slug),
  onMore: (slug, from) => menu.openFrom(from, (box) => box.append(leaveSpaceItem(slug, () => document.querySelector(`#discoverpanel .dp-row[data-slug="${slug}"] .dp-more`))), { tag: `discover:${slug}` }),
  onRejoinHub: () => {
    const hubUrl = shared || spaceBase(addresses.front, 'hub')
    if (!hubUrl) return
    home.clearHubLeft()
    kept.set('rooftop.hubLeft', '')
    discoverPanel.close()
    openSpace(hubUrl, true, true)
  },
  onCreateServer: () => openAddSpaceModal(),
  onTelemetry: (action) => reportTelemetry('feat_discover', action),
  onChange: () => paint(),
})
/** In-client Loot & Inventory tab (collector lootboxes & collectible badges). */
export const lootPanel = createLootPanel($('#lootpanel'), {
  lang: () => (lang === 'fr' ? 'fr' : 'en'),
  tr,
  inventory: () => home.inventory,
  soundsMuted: () => !soundsOn() || !soundCategoryOn('ui') || soundVolume() <= 0.001,
  onToast: (msg) => showNoticeToast(msg, 'warn'),
  onRefresh: () => {
    reportTelemetry('feat_loot', 'loot_open')
    home.refreshInventory()
  },
  onOpenCrate: (crateId) => home.openLoot(crateId),
  onToggleBadge: (badgeId, equipped) => home.setBadgeEquipped(badgeId, equipped),
  onJoinHub: () => {
    lootPanel.close()
    if (shared) openSpace(shared, true)
  },
  onChange: () => paint(),
})
home.onLootOpened((crate) => {
  lootPanel.handleOpened(crate)
})
/** A touch screen, whose thumb is the key. */
export const thumb = document.documentElement.classList.contains('phone')
