/**
 * All the page can ask of the browser tab where it runs. The page reads it as `window.rooftop`.
 */
import { accountClient, type Answer } from '../../shared/account-client'
import type { ToggleAction } from '../../shared/hotkeys'
import { isSafeHttpUrl } from '../../shared/links'

declare const __ROOFTOP_CONFIG__: { site?: string; front?: string } | null
declare const __ROOFTOP_VERSION__: string

declare global {
  interface Window {
    rooftop: RooftopApi
    /** Addresses for a test: nothing else sets them. */
    rooftopConfig?: { site?: string; front?: string }
  }
}

const platform = 'web' as const
const config = window.rooftopConfig ?? __ROOFTOP_CONFIG__ ?? {}
const isHostedRooftop = location.hostname === 'rooftop.gg' || location.hostname.endsWith('.rooftop.gg')
const SITE = (config.site ?? location.origin).replace(/\/$/, '')
const FRONT = (config.front ?? (isHostedRooftop ? 'https://new.rooftop.gg' : SITE)).replace(/\/$/, '')
const nothing = (): void => undefined
const telling = new Map<string, Notification>()
let openTold: (key: string) => void = nothing

type PushPerm = NotificationPermission | 'none'

const stored = {
  get: (key: string): string | null => { try { return localStorage.getItem(key) } catch { return null } },
  set: (key: string, value: string): void => { try { localStorage.setItem(key, value) } catch { /* for this visit only */ } },
}

const call = (url: string, method: string, headers: Record<string, string>, body: unknown): Promise<Answer> =>
  fetch(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(8000) })

const deviceHeader = (() => {
  const ua = navigator.userAgent || ''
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
  return JSON.stringify({ kind: platform, os, ...(browser ? { browser } : {}), version: __ROOFTOP_VERSION__ })
})()

const account = accountClient((path, body, lang) => call(`${SITE}${path}`, body === undefined ? 'GET' : 'POST', { 'content-type': 'application/json', 'x-rooftop-device': deviceHeader, ...(lang ? { 'x-lang': lang } : {}) }, body))

/** Open a URL in a new browser tab. Rejects non-HTTP(S) schemes (e.g. javascript:, file:, data:). */
const away = (url: string): void => {
  if (!isSafeHttpUrl(url)) return
  window.open(url, '_blank', 'noopener,noreferrer')
}

// A tab has no window to size: its width says which one it is.
// From 1000 wide the column of the big window (A5: it is never lost but on the home), a 1024 screen included.
const size = (): 'compact' | 'extended' => innerWidth >= 1000 ? 'extended' : 'compact'

const PTT = 'rooftop.ptt'
const TOGGLES = 'rooftop.toggles'
// Track browser input activity for automatic Away.
let lastActiveAt = Date.now()
const markActive = (): void => { lastActiveAt = Date.now() }
let lastMoveMark = 0
const markMove = (): void => { const now = Date.now(); if (now - lastMoveMark >= 2000) { lastMoveMark = now; lastActiveAt = now } }
for (const kind of ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const) addEventListener(kind, markActive, { passive: true })
addEventListener('mousemove', markMove, { passive: true })
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') markActive() })

const api = {
  platform,
  currentSize: async () => size(),
  // A page has no icon of its own, only its tab title.
  badge: async (count: number) => {
    const safe = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0))
    document.title = safe ? `(${safe}) Rooftop` : 'Rooftop'
  },
  idleTime: async () => Math.max(0, Math.floor((Date.now() - lastActiveAt) / 1000)),
  copy: async (text: string) => {
    try { await navigator.clipboard.writeText(text); return } catch { /* an old way, then */ }
    const field = document.createElement('textarea')
    field.value = text
    document.body.append(field)
    field.select()
    document.execCommand('copy')
    field.remove()
  },
  open: async (url: string) => { if (/^https?:\/\//i.test(url)) away(url) },
  save: async (name: string, bytes: ArrayBuffer, type?: string) => {
    const mime = type
      || (name.endsWith('.pdf') ? 'application/pdf'
        : name.endsWith('.png') ? 'image/png'
          : name.endsWith('.gif') ? 'image/gif'
            : name.endsWith('.webp') ? 'image/webp'
              : /\.(?:jpe?g)$/i.test(name) ? 'image/jpeg'
                : name.endsWith('.webm') ? 'video/webm'
                  : name.endsWith('.mp4') ? 'video/mp4'
                    : name.endsWith('.weba') ? 'audio/webm'
                      : name.endsWith('.m4a') ? 'audio/mp4'
                        : name.endsWith('.ogg') ? 'audio/ogg'
                          : name.endsWith('.mp3') ? 'audio/mpeg'
                            : 'application/octet-stream')
    const file = new File([bytes], name, { type: mime })
    const url = URL.createObjectURL(file)
    Object.assign(document.createElement('a'), { href: url, download: name }).click()
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
    return true
  },
  openFile: async (name: string, bytes: ArrayBuffer, type?: string) => {
    const mime = type || (name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'text/plain;charset=utf-8')
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }))
    away(url)
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
    return true
  },
  /** The share sheet of the system, where the browser has one that takes files. */
  canShare: (name: string, type: string) => !!navigator.canShare?.({ files: [new File([''], name, { type })] }),
  share: async (file: File): Promise<'done' | 'again' | 'refused'> => {
    if (!navigator.canShare?.({ files: [file] })) return 'refused'
    try { await navigator.share({ files: [file] }); return 'done' } catch (error) {
      const why = (error as DOMException).name
      return why === 'AbortError' ? 'done' : why === 'NotAllowedError' ? 'again' : 'refused'
    }
  },
  canSave: () => true,
  waitingLink: async () => {
    // The tab's own address when a link brought it: rooftop.gg/i/<server>, /u/<handle>, /join, or an owner #owner= link.
    const hasOwnerHash = /(?:^|[#&])(?:owner|admin)=/.test(location.hash)
    return (location.pathname.startsWith('/i/') || location.pathname.startsWith('/u/') || location.pathname.replace(/\/$/, '') === '/join' || hasOwnerHash) ? location.href : null
  },
  account,
  addresses: async () => ({ front: FRONT, site: SITE, version: __ROOFTOP_VERSION__ }),
  notifyState: (): PushPerm => (!('Notification' in window) ? 'none' : Notification.permission),
  notifyAsk: async (): Promise<PushPerm> => ('Notification' in window ? await Notification.requestPermission() : 'none'),
  notify: async (one: { key: string; title: string; body: string; photo?: string; silent?: boolean }) => {
    if (!('Notification' in window) || Notification.permission !== 'granted') return
    try {
      telling.get(one.key)?.close()
      const note = new Notification(one.title, { body: one.body, tag: one.key, silent: one.silent ?? true, icon: one.photo ?? new URL('icon.png', document.baseURI).href })
      note.onclick = () => { window.focus(); note.close(); openTold(one.key) }
      telling.set(one.key, note)
    } catch { /* a browser that only lets a worker say it */ }
  },
  unnotify: async (key: string) => {
    telling.get(key)?.close()
    telling.delete(key)
  },
  onNotifyOpen: (handler: (key: string) => void) => { openTold = handler },
  pttBind: async (key: { code: string; label: string }) => { stored.set(PTT, JSON.stringify(key)) },
  pttKey: async () => { try { return JSON.parse(stored.get(PTT) ?? 'null') as { code: string; label: string } | null } catch { return null } },
  keysGet: async () => { try { return JSON.parse(stored.get(TOGGLES) ?? '{}') as Record<string, { code: string; label: string }> } catch { return {} } },
  keysBind: async (action: ToggleAction, key: { code: string; label: string } | null) => {
    let current: Record<string, unknown> = {}
    try { current = JSON.parse(stored.get(TOGGLES) ?? '{}') as Record<string, unknown> } catch { /* a broken value is replaced */ }
    stored.set(TOGGLES, JSON.stringify({ ...current, [action]: key ?? undefined }))
  },
}

export type RooftopApi = typeof api
window.rooftop = api
document.documentElement.classList.add('fluid', ...(matchMedia('(pointer: coarse)').matches ? ['phone'] : []))
