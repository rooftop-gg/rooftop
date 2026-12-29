/** Presence: status, mood, auto-away, streamer mode, and browser notifications. */
import { setStreamerModeMuted } from '../runtime/sounds'
import { type PresenceStatus, type Person, personStatus } from '../../../shared/home'
import { pageDesk, deskNews } from '../../../shared/desk'
import { icon } from '../icons'
import { t } from '../words'
import { win } from '../scene'
import { kept, make, rooftop } from './core'
import './shell'
import {
  accountState, activeProfileForContext, home, inboxState, isAfk, online, paint, paintSettings, paintSotaModal,
  reportTelemetry, resolveAvatarUrl, sotaModalMode, tr, voiceRoom,
} from './index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const presenceState = {} as {
  autoAwayActive: boolean
  lastPermState: NotificationPermission | 'none'
  lastVoiceTalkAt: number
}

// ---- the system's own notification: a friend's word or request while Rooftop is not what the person is looking at

export const NOTIFY = 'rooftop.notify', NOTIFY_TEXT = 'rooftop.notifyText', NOTIFY_ASKED = 'rooftop.notifyAsked', AUTO_AWAY = 'rooftop.autoAway'
export const NOTIFY_MUTED_UNTIL = 'rooftop.notifyMutedUntil'
export const NOTIFY_WHEN_FOCUSED = 'rooftop.notifyWhenFocused'
export const NOTIFY_DM = 'rooftop.notifyDm'
export const NOTIFY_ROOM = 'rooftop.notifyRoom'
export const NOTIFY_MENTIONS = 'rooftop.notifyMentions'
export const NOTIFY_CALLS = 'rooftop.notifyCalls'
export const NOTIFY_FRIEND_VOICE = 'rooftop.notifyFriendVoice'
export const NOTIFY_FRIENDS = 'rooftop.notifyFriends'
export const notifyWhenFocusedOn = (): boolean => kept.get(NOTIFY_WHEN_FOCUSED) === '1'
export const notifyDmOn = (): boolean => kept.get(NOTIFY_DM) !== '0'
export const notifyRoomOn = (): boolean => kept.get(NOTIFY_ROOM) !== '0'
export const notifyMentionsOn = (): boolean => kept.get(NOTIFY_MENTIONS) !== '0'
export const notifyCallsOn = (): boolean => kept.get(NOTIFY_CALLS) !== '0'
export const notifyFriendVoiceOn = (): boolean => kept.get(NOTIFY_FRIEND_VOICE) !== '0'
export const notifyFriendsOn = (): boolean => kept.get(NOTIFY_FRIENDS) !== '0'
const AUTO_AWAY_SEC = 5 * 60
export const autoAwayOn = (): boolean => kept.get(AUTO_AWAY) !== '0'
presenceState.autoAwayActive = false
presenceState.lastVoiceTalkAt = 0
export const myStatus = (): PresenceStatus => {
  if (home.manualStatus === 'invisible') return 'invisible'
  if (home.manualStatus === 'busy') return 'busy'
  if (home.manualStatus === 'away') return 'away'
  if (isAfk(voiceRoom())) return 'away'
  if (presenceState.autoAwayActive) return 'away'
  return home.status
}
const STREAMER_MODE = 'rooftop.streamerMode'
export const isStreamerMode = (): boolean => kept.get(STREAMER_MODE) === '1'
export function maskEmail(email: string): string {
  const trimmed = email.trim()
  const at = trimmed.indexOf('@')
  if (at < 0) return '***'
  const local = trimmed.slice(0, at)
  const domain = trimmed.slice(at + 1)
  const localMasked = local ? `${local[0]}***` : '***'
  const dot = domain.lastIndexOf('.')
  const domainMasked = dot >= 0 && dot < domain.length - 1 ? `***.${domain.slice(dot + 1)}` : '***'
  return `${localMasked}@${domainMasked}`
}
function syncStreamerModeUi(): void {
  const active = isStreamerMode()
  setStreamerModeMuted(active)
  win.classList.toggle('streamer-mode', active)
  let banner = document.getElementById('streamer-banner')
  if (active) {
    if (!banner) {
      banner = document.createElement('div')
      banner.id = 'streamer-banner'
      banner.className = 'streamer-banner'
      banner.setAttribute('role', 'status')
      const left = document.createElement('span')
      left.className = 'streamer-banner-text'
      left.innerHTML = `${icon('eye-off')} <span></span>`
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'streamer-banner-btn'
      btn.addEventListener('click', () => setStreamerMode(false))
      banner.append(left, btn)
      const ui = win.querySelector('.ui')
      if (ui) ui.prepend(banner)
      else win.prepend(banner)
    }
    const textEl = banner.querySelector('.streamer-banner-text span')
    if (textEl) {
      textEl.textContent = tr('Mode Streamer actif · Infos sensibles masquées', 'Streamer Mode active · Sensitive info hidden')
    }
    const btnEl = banner.querySelector<HTMLButtonElement>('.streamer-banner-btn')
    if (btnEl) btnEl.textContent = tr('Désactiver', 'Disable')
    banner.hidden = false
  } else if (banner) {
    banner.hidden = true
  }
}
export function setStreamerMode(on: boolean): void {
  kept.set(STREAMER_MODE, on ? '1' : '0')
  syncStreamerModeUi()
  paint()
  if (inboxState.tab === 'settings') paintSettings()
}
syncStreamerModeUi()
let globalMuteTimer: ReturnType<typeof setTimeout> | null = null
function readNotifyMutedUntil(): number | null {
  const raw = kept.get(NOTIFY_MUTED_UNTIL)
  if (!raw) return null
  if (raw === 'forever') return Number.POSITIVE_INFINITY
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= Date.now()) {
    kept.set(NOTIFY_MUTED_UNTIL, '')
    return null
  }
  return n
}
function scheduleGlobalMuteExpiry(): void {
  if (globalMuteTimer) { clearTimeout(globalMuteTimer); globalMuteTimer = null }
  const until = readNotifyMutedUntil()
  if (until && Number.isFinite(until)) {
    const delay = Math.max(500, Math.min(2_147_000_000, until - Date.now() + 250))
    globalMuteTimer = setTimeout(() => {
      globalMuteTimer = null
      if (!isNotifyGloballyMuted()) {
        paint()
        if (inboxState.tab === 'settings') paintSettings()
      } else {
        scheduleGlobalMuteExpiry()
      }
    }, delay)
  }
}
scheduleGlobalMuteExpiry()
export const isNotifyGloballyMuted = (): boolean => readNotifyMutedUntil() !== null
export function notifyMuteRemainingLabel(): string | null {
  const until = readNotifyMutedUntil()
  if (until === null) return null
  if (!Number.isFinite(until)) return tr("jusqu'à réactivation", 'until unmuted')
  const mins = Math.max(1, Math.ceil((until - Date.now()) / 60_000))
  if (mins < 60) return `${mins} min`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, '0')}`
}
export function setNotifyGloballyMuted(durationMs: number | null): void {
  let detail = 'off'
  if (durationMs === null) {
    kept.set(NOTIFY_MUTED_UNTIL, '')
  } else if (!Number.isFinite(durationMs)) {
    kept.set(NOTIFY_MUTED_UNTIL, 'forever')
    detail = 'forever'
  } else {
    kept.set(NOTIFY_MUTED_UNTIL, String(Date.now() + Math.max(60_000, durationMs)))
    detail = durationMs <= 15 * 60_000 ? '15m' : durationMs <= 3_600_000 ? '1h' : durationMs <= 2 * 3_600_000 ? '2h' : '8h'
  }
  reportTelemetry('feat_notify_mute', detail)
  scheduleGlobalMuteExpiry()
  paint()
  if (inboxState.tab === 'settings') paintSettings()
}
export const isBusy = (): boolean => myStatus() === 'busy'
export const isAlertsSilenced = (): boolean => isBusy() || isNotifyGloballyMuted()
export const notifying = (): boolean => kept.get(NOTIFY) !== '0' && rooftop.notifyState() === 'granted'
export const alertsAllowed = (): boolean => notifying() && !isAlertsSilenced() && !isStreamerMode()
export const shouldNotifyNow = (): boolean => alertsAllowed() && (!document.hasFocus() || notifyWhenFocusedOn())
export const statusDotClass = (st: PresenceStatus | 'offline'): string => (st === 'offline' || st === 'invisible' ? 'dot off' : st === 'busy' ? 'dot busy' : st === 'away' ? 'dot afk' : 'dot')
export const statusLabel = (st: PresenceStatus | 'offline'): string => (st === 'offline' ? t.friendOff : st === 'invisible' ? t.statusInvisible : st === 'busy' ? t.statusBusy : st === 'away' ? t.statusAway : t.statusOnline)
export const formatMoodText = (mood?: string, emoji?: string): string => [emoji?.trim(), mood?.trim()].filter(Boolean).join(' ')
/** The line under one's own name: the active profile's personal message (with the state when not online), else the state. */
export function myStatusLine(): string {
  const muteRem = notifyMuteRemainingLabel()
  if (muteRem) return tr(`Muet · ${muteRem}`, `Muted · ${muteRem}`)
  const st = myStatus()
  const rawMood = activeProfileForContext(!online() || inboxState.tab === 'friends').mood || home.mood
  const mood = formatMoodText(rawMood, home.moodEmoji)
  return mood ? (st === 'online' ? mood : `${statusLabel(st)} · ${mood}`) : statusLabel(st)
}
/** The top pill's tooltip: the name, then that line; online with no message, the name alone. */
export function myStatusTip(name: string): string {
  const rawMood = activeProfileForContext(!online() || inboxState.tab === 'friends').mood || home.mood
  const mood = formatMoodText(rawMood, home.moodEmoji)
  const line = myStatus() === 'online' && !mood ? '' : myStatusLine()
  return line ? `${name} · ${line}` : name
}
export const statusOrder = (person: Person): number => {
  const st = personStatus(person)
  return st === 'online' ? 0 : st === 'away' ? 1 : st === 'busy' ? 2 : 3
}
export function setMyStatus(next: PresenceStatus): void {
  presenceState.autoAwayActive = false
  home.setStatus(next, false)
  paint()
  if (inboxState.tab === 'settings') paintSettings()
}
export function setMyMood(raw: string, emoji?: string | null, until?: number | null): void {
  home.setMood(raw, emoji, until)
  paint()
  if (inboxState.tab === 'settings') paintSettings()
}
let idleTimer: ReturnType<typeof setTimeout> | undefined
function scheduleIdleCheck(): void {
  clearTimeout(idleTimer)
  idleTimer = setTimeout(() => void checkIdle(), presenceState.autoAwayActive ? 3000 : 15_000)
}
async function checkIdle(): Promise<void> {
  try {
    if (accountState.inside && home.connected && home.manualStatus === 'online') {
      if (!autoAwayOn()) {
        if (presenceState.autoAwayActive) { presenceState.autoAwayActive = false; home.setStatus('online', true); paint() }
      } else {
        const sysIdle = await rooftop.idleTime().catch(() => 0)
        const voiceIdle = presenceState.lastVoiceTalkAt ? Math.floor((Date.now() - presenceState.lastVoiceTalkAt) / 1000) : Infinity
        const idle = Math.min(sysIdle, voiceIdle)
        if (!presenceState.autoAwayActive && idle >= AUTO_AWAY_SEC) {
          presenceState.autoAwayActive = true
          home.setStatus('away', true)
          paint()
        } else if (presenceState.autoAwayActive && idle < 15) {
          presenceState.autoAwayActive = false
          home.setStatus('online', true)
          paint()
        }
      }
    } else if (presenceState.autoAwayActive && home.manualStatus !== 'online') {
      presenceState.autoAwayActive = false
    }
  } finally {
    scheduleIdleCheck()
  }
}
function wakeAutoAway(): void {
  if (!presenceState.autoAwayActive || !accountState.inside || !home.connected || home.manualStatus !== 'online') return
  presenceState.autoAwayActive = false
  home.setStatus('online', true)
  paint()
  scheduleIdleCheck()
}
for (const kind of ['pointerdown', 'keydown', 'focus'] as const) addEventListener(kind, wakeAutoAway, { passive: true })
scheduleIdleCheck()
// Whether one is at this computer, for the phone: a page sees only itself, so in sight and in focus it is « active »
// since its last input, elsewhere it does not know (the phone rings). A phone's page says nothing: it is the phone.
async function tellDesk(): Promise<void> {
  if (rooftop.platform !== 'web' || !accountState.inside || !home.connected) return
  const idleMs = (await rooftop.idleTime().catch(() => 0)) * 1000
  const now = pageDesk(document.visibilityState === 'visible', document.hasFocus(), idleMs)
  if (deskNews(home.deskTold, { state: now.state, since: Date.now() - now.ago })) home.desk(now.state, now.ago)
}
setInterval(() => void tellDesk(), 15_000)
for (const kind of ['focus', 'blur', 'pointerdown', 'keydown'] as const) addEventListener(kind, () => void tellDesk(), { passive: true })
document.addEventListener('visibilitychange', () => void tellDesk())
// The system asks only once, so a "not now" stays ours: it comes back a week later, the system's own question untouched.
export const askNotifyLater = (): void => kept.set(NOTIFY_ASKED, String(Date.now() + 7 * 86_400_000))
export const told = new Set<string>()
const notifyFaces = new Map<string, string>()
/** A friend's photo, round, whole in the message: the system fetches nothing, and a slow picture never holds the words back. */
export async function notifyFace(address: string): Promise<string | undefined> {
  if (notifyFaces.has(address)) return notifyFaces.get(address)
  const picture = new Image()
  picture.crossOrigin = 'anonymous'
  picture.src = address
  try {
    await Promise.race([picture.decode(), new Promise((_resolve, reject) => setTimeout(reject, 1500))])
    const canvas = make('canvas')
    canvas.width = canvas.height = 128
    const pen = canvas.getContext('2d')!
    pen.arc(64, 64, 64, 0, Math.PI * 2)
    pen.clip()
    const side = Math.min(picture.naturalWidth, picture.naturalHeight)
    pen.drawImage(picture, (picture.naturalWidth - side) / 2, (picture.naturalHeight - side) / 2, side, side, 0, 0, 128, 128)
    const made = canvas.toDataURL('image/png')
    notifyFaces.set(address, made)
    return made
  } catch { return undefined }
}
/**
 * The server tells phones only when nobody is looking at Rooftop. A browser window still counts for five minutes after
 * the person left it, so a word is not said twice to someone at their desk.
 */
let lookingAway: ReturnType<typeof setTimeout> | undefined
export function lookingChanged(): void {
  clearTimeout(lookingAway)
  if (document.hasFocus()) home.looking(true)
  else lookingAway = setTimeout(() => home.looking(false), 5 * 60_000)
}
presenceState.lastPermState = rooftop.notifyState()
let lastResumeSyncAt = 0
function syncPermissionsOnResume(): void {
  const now = Date.now()
  if (now - lastResumeSyncAt < 800) return
  lastResumeSyncAt = now
  const prev = presenceState.lastPermState
  const cur = rooftop.notifyState()
  presenceState.lastPermState = cur
  if (prev !== cur || inboxState.tab === 'settings' || sotaModalMode) {
    paint()
    if (inboxState.tab === 'settings' && !document.activeElement?.closest('#settings input, #settings textarea')) {
      paintSettings({ preserveDom: true })
    }
    if (sotaModalMode) paintSotaModal()
  }
}
addEventListener('focus', () => { lookingChanged(); syncPermissionsOnResume() })
addEventListener('blur', lookingChanged)
document.addEventListener('visibilitychange', () => {
  lookingChanged()
  if (document.visibilityState === 'visible') syncPermissionsOnResume()
})
export async function tellSystem(key: string, person: Pick<Person, 'name' | 'displayName' | 'avatar'>, body: string, silent = true): Promise<void> {
  if (!shouldNotifyNow()) return
  told.add(key)
  const shown = person.displayName || person.name
  const avatarSrc = resolveAvatarUrl(person.avatar, 'home', shown)!
  await rooftop.notify({ key, title: shown, body: body.slice(0, 180), photo: await notifyFace(avatarSrc), silent })
}
