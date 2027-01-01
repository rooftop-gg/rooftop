/** The account: signing in, the door to Settings. */
import type { SettingsSection } from '../../../shared/routes'
import type { AccountAnswer } from '../../../shared/account-client'
import { saveRecentEmail } from '../../../shared/recent-emails'
import { clearPendingOtp } from '../../../shared/pending-otp'
import { t, locale, LOCALES, setLang, type Locale } from '../words'
import { win } from '../scene'
import { kept, rooftop, THEME, FONT_SIZE, FONT_SIZES, type FontSizePx, themeChosen, fontSizeChosen, applyTheme, applyFontSize } from './core'
import { isChatStyleView } from '../../../shared/profiles'
import { normalizeThemeChoice } from '../themes'
import { showGoodbye } from '../goodbye'
import './shell'
import {
  ambianceChosen, applyAccountAmbiance, clearPendingSpaceAction, deleteAccount, goOn, hallState, keysState, leaveNothing, navigationState, online, paint, paintDoor, pairCode, readerStyleView, serverSettings,
  setPrefs, setReaderStyleView, settingsControlsState, showNoticeToast,
} from './index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const accountState = {} as {
  pendingRoutePush: boolean
  lastRoutePath: string
  routeApplying: boolean
  pendingSettingsSec: SettingsSection | null
  pendingRouteDm: { dmId?: string; handle?: string } | null
  pendingNotifyKey: string | null
  pendingNotifyAt: number
  pendingNotifyAccount: string | null
  inside: boolean
  mailing: string
  mailingFromMaskedChip: boolean
  rememberEmail: boolean
  loginMode: 'auto' | 'code' | 'password'
  passwordMode: 'signin' | 'signup'
  otpCooldownUntil: number
  otpSentAt: number
  linkGiven: string
  account: AccountAnswer
  pendingAgentAutoScroll: boolean
  pendingSettingsSub: SettingsSubTarget | null
  currentSettingsSec: SettingsSection
  switching: boolean
}

// ---- the account: the same as on rooftop.gg, asked at the door, and it follows the person to any computer

accountState.account = {}
/** The account's door is behind us: a link asks at once, and servers can be entered. */
accountState.inside = false
accountState.pendingNotifyKey = null
accountState.pendingNotifyAt = 0
accountState.pendingNotifyAccount = null
accountState.mailing = ''
accountState.mailingFromMaskedChip = false
accountState.rememberEmail = false
accountState.loginMode = 'auto'
accountState.passwordMode = 'signin'
accountState.otpCooldownUntil = 0
accountState.otpSentAt = 0
/** « Switch account » was pressed once. */
accountState.switching = false
/** A link waiting while the window reloads into the account's language. */
accountState.linkGiven = ''

/** Until someone is signed in, the window is the way in and nothing else. */
export function setLogin(on: boolean): void {
  win.classList.toggle('login', on)
  if (on) {
    if (accountState.inside) {
      accountState.pendingNotifyKey = null
      accountState.pendingNotifyAt = 0
      accountState.pendingNotifyAccount = null
    }
    clearPendingSpaceAction()
    serverSettings.closeAll()
  }
}

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

/** Signed in: the account's language and servers come here, then a pseudo if it has none, then on. */
/** What a code or a password answered: in, or the reason in the door's words. */
export function signedInNow(now: AccountAnswer, wrong: string): void {
  if (now.error || now.down || !now.signedIn) {
    if (now.error === 'expired') {
      navigationState.note = t.otpExpired
    } else if (now.error === 'max_attempts') {
      navigationState.note = t.otpMaxAttempts
    } else if (now.error === 'busy') {
      if (now.retryAfter && now.retryAfter > 0) {
        accountState.otpCooldownUntil = Math.max(accountState.otpCooldownUntil, Date.now() + now.retryAfter * 1000)
        navigationState.note = t.otpWaitSec(now.retryAfter)
      } else {
        navigationState.note = t.tooMany
      }
    } else if (now.error === 'exists') {
      navigationState.note = t.doorPasswordExists
    } else if (now.error === 'weak_password') {
      navigationState.note = t.doorPasswordWeak
    } else if (now.error === 'password_too_long') {
      navigationState.note = t.doorPasswordTooLong
    } else if (now.error === 'disposable') {
      navigationState.note = t.disposableEmail
    } else if (now.error === 'no_mx') {
      navigationState.note = t.noMxEmail
    } else if (now.error === 'invalid') {
      navigationState.note = t.badEmail
    } else if (now.error === 'method_disabled') {
      navigationState.note = t.doorMethodDisabled
    } else if (now.error === 'wrong') {
      if (typeof now.attemptsLeft === 'number' && now.attemptsLeft > 0 && now.attemptsLeft <= 2) {
        navigationState.note = now.attemptsLeft === 1 ? t.otpWrongLeftOne : t.otpWrongLeft(now.attemptsLeft)
      } else {
        navigationState.note = wrong
      }
    } else if (isBrowserOffline()) {
      navigationState.note = t.netOffline
    } else {
      navigationState.note = t.accountDown
    }
    paintDoor()
    return
  }
  accountState.mailingFromMaskedChip = false
  accountState.otpCooldownUntil = 0
  accountState.otpSentAt = 0
  clearPendingOtp(typeof sessionStorage !== 'undefined' ? sessionStorage : null)
  // A language picked at this very door beats the one the account remembers.
  if (kept.get('rooftop.lang') && now.lang !== locale) { void rooftop.account.save({ lang: locale }); now.lang = locale }
  arrive(now)
}

export function otpSendError(code?: string, retryAfter?: number): string {
  if (code === 'busy') return retryAfter && retryAfter > 0 ? t.otpWaitSec(retryAfter) : t.tooMany
  if (code === 'disposable') return t.disposableEmail
  if (code === 'no_mx') return t.noMxEmail
  if (code === 'invalid') return t.badEmail
  if (code === 'method_disabled') return t.doorMethodDisabled
  if (isBrowserOffline()) return t.netOffline
  return t.accountDown
}

/** The window that deletes the account wants a session minutes old: one left open on a computer gives a new code first. */
export async function askDeletion(): Promise<void> {
  const now = await rooftop.account.me()
  if (!now.down && !stillThem(now, playerOf(accountState.account))) return
  if (now.fresh) { openDeletion(now); return }
  const refused = now.down ? otpSendError() : await askFreshCode(now)
  if (refused) showNoticeToast(refused, 'warn')
}
export function openDeletion(now: AccountAnswer): void {
  const player = playerOf(now)
  if (!stillThem(now, playerOf(accountState.account))) return
  accountState.account = now
  showGoodbye(now.goodbye, (answer) => deleteAccount(player, answer))
}
const playerOf = (one: AccountAnswer): string | undefined => (one as { player?: string }).player
/** Whether the service still knows this page's person. Another tab may have signed out, or in as someone else: the page starts again, and what was typed goes. */
export function stillThem(now: AccountAnswer, player: string | undefined): boolean {
  if (now.signedIn && (!player || playerOf(now) === player)) return true
  if (now.signedIn) location.reload()
  else leaveNothing()
  return false
}
/** A new code is mailed and its door opens, the deletion's window comes back after it; or why no code was sent. */
export async function askFreshCode(now: AccountAnswer): Promise<string> {
  accountState.mailing = now.email ?? accountState.account.email ?? ''
  accountState.mailingFromMaskedChip = false
  const sent = await rooftop.account.askCode(accountState.mailing, locale).catch((): AccountAnswer => ({ error: 'down' }))
  if (sent.error) return otpSendError(sent.error, sent.retryAfter)
  accountState.otpSentAt = Date.now()
  accountState.otpCooldownUntil = accountState.otpSentAt + (sent.cooldownSec ?? 30) * 1000
  hallState.provingDeletion = true
  navigationState.note = ''
  navigationState.door = 'code'
  setPrefs(false)
  paint()
  return ''
}
/** Back from the deletion's code to where it was asked, the settings. */
export function backToSettings(): void {
  navigationState.note = ''
  navigationState.door = online() ? null : 'none'
  paint()
  setPrefs(true)
}

export function arrive(now: AccountAnswer): void {
  accountState.account = now
  if (now.email && accountState.rememberEmail) saveRecentEmail(typeof localStorage !== 'undefined' ? localStorage : null, now.email)
  accountState.rememberEmail = false
  navigationState.note = ''
  // The account's language wins: it was chosen, maybe on another computer. None yet: this window's.
  const accountLocale = LOCALES.find((one) => one.code === now.lang)?.code
  if (accountLocale && accountLocale !== locale) {
    // Legacy accounts squashed all 9 extra UI languages (ja, de, es, ...) to 'en':
    // preserve the user's detected/chosen extra locale and upgrade the account row instead of forcing English.
    if (accountLocale === 'en' && locale !== 'fr' && locale !== 'en') {
      void rooftop.account.save({ lang: locale })
    } else {
      try { if (accountState.linkGiven) sessionStorage.setItem('rooftop.link', accountState.linkGiven) } catch { /* the link is lost, the rest holds */ }
      setLang(accountLocale as Locale)
      return
    }
  }
  if (!accountLocale) void rooftop.account.save({ lang: locale })
  applySyncedAccountPrefs(now.prefs)
  // No pseudo yet: the name used on this computer before there were accounts is offered in the field.
  if (!now.name) { setLogin(true); navigationState.door = 'name'; paint(); return }
  kept.set('rooftop.name', now.name)
  goOn()
}

function applySyncedAccountPrefs(prefs: AccountAnswer['prefs']): void {
  const seed: NonNullable<AccountAnswer['prefs']> = {}
  if (prefs?.theme) {
    const normalized = normalizeThemeChoice(prefs.theme)
    if (themeChosen() !== normalized) {
      kept.set(THEME, normalized)
      applyTheme()
    }
  } else if (kept.get(THEME)) {
    seed.theme = themeChosen()
  }
  if (typeof prefs?.fontSize === 'number' && (FONT_SIZES as readonly number[]).includes(prefs.fontSize)) {
    const nextSize = prefs.fontSize as FontSizePx
    if (fontSizeChosen() !== nextSize) {
      kept.set(FONT_SIZE, String(nextSize))
      applyFontSize(nextSize)
    }
  } else if (kept.get(FONT_SIZE)) {
    seed.fontSize = fontSizeChosen()
  }
  if (prefs?.chatStyleView && isChatStyleView(prefs.chatStyleView)) {
    if (readerStyleView() !== prefs.chatStyleView) {
      setReaderStyleView(prefs.chatStyleView, false)
    }
  } else if (readerStyleView() !== 'full') {
    seed.chatStyleView = readerStyleView()
  }
  if (prefs?.ambiance || prefs?.accent) {
    applyAccountAmbiance(prefs.ambiance, prefs.accent)
  }
  const curAmb = ambianceChosen()
  if (!prefs?.ambiance && curAmb.kind !== 'none' && curAmb.kind !== 'custom') {
    seed.ambiance = curAmb.kind
  }
  if (!prefs?.accent && curAmb.accent !== null) {
    seed.accent = curAmb.accent
  }
  if (Object.keys(seed).length > 0) {
    void rooftop.account.save({ prefs: seed })
  }
}

export type SettingsTab = 'profile' | 'voice' | 'notifications' | 'prefs' | 'account'
type SettingsSubTarget = 'agent'
accountState.currentSettingsSec = 'profile'
accountState.pendingSettingsSec = null
accountState.pendingSettingsSub = null
accountState.pendingAgentAutoScroll = false

export function defaultSettingsTab(): SettingsTab {
  return accountState.account.signedIn ? 'profile' : 'voice'
}
function resolveSettingsTarget(sec: SettingsSection): { tab: SettingsTab; sub?: SettingsSubTarget } {
  // The overlay was the desktop app's: an old link to it opens the preferences.
  if (sec === 'overlay') return { tab: 'prefs' }
  if (sec === 'agent') return accountState.account.signedIn ? { tab: 'account', sub: 'agent' } : { tab: 'voice' }
  if (sec === 'profile' && !accountState.account.signedIn) return { tab: 'voice' }
  return { tab: sec }
}
export function activeSettingsTab(): SettingsTab {
  return resolveSettingsTarget(accountState.currentSettingsSec).tab
}
export function applySettingsSection(sec: SettingsSection): void {
  const resolved = resolveSettingsTarget(sec)
  const prevTab = activeSettingsTab()
  accountState.currentSettingsSec = sec === 'agent' && accountState.account.signedIn
    ? 'agent'
    : resolved.tab
  if (resolved.sub === 'agent' && pairCode) {
    // Active pairing review card sits at the top of the Account tab: no scroll down to the drawer.
    accountState.pendingSettingsSub = null
    accountState.pendingAgentAutoScroll = false
  } else {
    accountState.pendingSettingsSub = resolved.sub ?? null
    accountState.pendingAgentAutoScroll = resolved.sub === 'agent'
    if (resolved.sub === 'agent') settingsControlsState.agentDrawerOpen = true
  }
  if (prevTab === 'voice' && resolved.tab !== 'voice') { keysState.capturing = false; keysState.capturingToggle = null }
}
accountState.pendingRouteDm = null
accountState.routeApplying = false
accountState.pendingRoutePush = false
accountState.lastRoutePath = ''
