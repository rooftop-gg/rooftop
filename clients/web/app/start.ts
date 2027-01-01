/** The last steps of the start. */
import { allSounds, loadSounds } from '../runtime/sounds'
import { loadStarters } from '../runtime/soundbox'
import { parseRoute } from '../../../shared/routes'
import { loadPendingOtp } from '../../../shared/pending-otp'
import { createLinkDeduper } from './door-link'
import { icon } from '../icons'
import { t, locale, LOCALES, setLang } from '../words'
import { win, startLoop, calm, rnd } from '../scene'
import { $, addresses, kept, make, net, rooftop, spacePool, viewer, voice, voiceNet } from './core'
import {
  startFileOutbox,
  accountState, activeHomeE2ee, activePlaceE2ee, applyAmbiance, applyUrlRoute, arrive, askJoin, channelScopeFor,
  closeMenu, closeRoomModal, currentRouteBase, dmScopeFor, findShared, forApp, goOn, heroOf, home,
  hydrateCustomAmbiance, iconButton, initE2eeListeners, type Invited, isStreamerMode, joiningState, loadNotes, menu, myStatus, navigationState, notesOpen,
  openPushPrePrompt, openSpace, paint, paintStyle,
  prepareSpace, recorder, recUi, reportTelemetry, rolesModal, searchLocalE2ee, SEEN_VERSION, serverSettings, setHero, setLogin,
  setMyMood, setMyStatus, setNotes, setSize, settle, startWebUpdateWatch, syncFeatureControls, syncSendButton, talk, thumb, tr,
} from './index'

// ---- start

initE2eeListeners()
$('#home').innerHTML = icon('arrow-left')
$('#home').title = t.known
$('#home').setAttribute('aria-label', t.known)
$('#invite').textContent = t.invite
iconButton($('#newroom'), 'plus', t.openRoom)
iconButton($('#dmclose'), 'x', t.close)
iconButton($('#roomback'), 'arrow-left', tr('Retour au serveur', 'Back to server'), tr('Serveur', 'Server'))
iconButton($('#micmore'), 'chevron-up', t.micOptions)
iconButton($('#headmore'), 'chevron-up', t.headsetOptions)
iconButton($('#docktools'), 'sliders', t.dockTools)
iconButton($('#viewerclose'), 'x', t.close)
iconButton($('#vieweropen'), 'external-link', t.openOutside)
iconButton($('#viewercopy'), 'copy', t.copyImage)
iconButton($('#viewersave'), 'download', t.downloadFile)
iconButton($('#viewershare'), 'send', tr('Partager', 'Share'))
iconButton($('#viewerbefore'), 'chevron-left', tr('Précédent', 'Previous'))
iconButton($('#viewerafter'), 'chevron-right', tr('Suivant', 'Next'))
iconButton($('#gear'), 'settings', t.settings)
$<HTMLTextAreaElement>('#sayinput').placeholder = t.write
// The thread is a log for screen readers: what comes in is read out, politely; the words one types are checked.
$('#lines').setAttribute('aria-label', t.chatLog)
syncSendButton()
paintStyle()
syncFeatureControls()
for (const tab of document.querySelectorAll<HTMLElement>('#board [data-board]')) tab.textContent = tab.dataset.board === 'gif' ? t.gifs : tab.dataset.board === 'sound' ? t.soundbox : t.emojis
$('#talk').dataset.drop = t.dropHere
// KLIPY asks its name in its search field.
$<HTMLInputElement>('#gifind').placeholder = tr('Chercher un GIF (KLIPY)…', 'Search KLIPY…')
$<HTMLInputElement>('#emojifind').placeholder = t.emojiSearch
$<HTMLInputElement>('#soundfind').placeholder = tr('Filtrer les sons…', 'Filter sounds…')
setSize(await rooftop.currentSize())
const acceptIncomingLink = createLinkDeduper()
applyAmbiance()
void hydrateCustomAmbiance()
// Browser Back & Forward follow real /app/* URL routes; transient overlays close first before leaving the route.
function closeTransientOverlay(): boolean {
  if (viewer.shown) { viewer.close(); return true }
  if (serverSettings.closeTop()) return true
  if (joiningState.roomModalId) { closeRoomModal(); return true }
  if (recUi.open) { recUi.close(); return true }
  if (menu.open) { if (!menu.popSub()) closeMenu(); return true }
  if (heroOf) { setHero(null); return true }
  if (notesOpen) { setNotes(false); return true }
  return false
}
if (rooftop.platform === 'web') {
  addEventListener('popstate', () => {
    if (!accountState.inside || win.classList.contains('login')) return
    if (closeTransientOverlay()) {
      if (accountState.lastRoutePath) history.pushState({ rooftop: true, path: accountState.lastRoutePath, base: currentRouteBase(), me: home.me ?? '' }, '', accountState.lastRoutePath)
      return
    }
    const route = parseRoute(location.pathname)
    if (route) {
      accountState.lastRoutePath = location.pathname
      const poppedState = history.state as { base?: unknown; me?: unknown } | null
      const stateMe = typeof poppedState?.me === 'string' ? poppedState.me : ''
      if (stateMe && home.me && stateMe !== home.me) {
        applyUrlRoute({ kind: 'rooms' }, true, '')
      } else {
        const stateBase = typeof poppedState?.base === 'string' ? poppedState.base : ''
        applyUrlRoute(route, true, stateBase)
      }
    }
  })
}
// On a touch screen, held down, the thumb talks.
if (thumb) {
  const mic = $('#mic')
  const pushMute = () => voice.settings.mode === 'voice' && voice.settings.pushToMute && !!(voice.channel || voice.call)
  mic.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary) return
    if (pushMute()) mic.setPointerCapture(event.pointerId)
    if (voice.settings.mode === 'ptt' || pushMute()) talk(true)
  })
  for (const end of ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture'] as const) {
    mic.addEventListener(end, event => {
      if (event.isPrimary && (voice.settings.mode === 'ptt' || voice.pushMuted)) talk(false)
    })
  }
  // The synthetic click after a hold must not toggle the permanent mute.
  mic.addEventListener('click', event => { if (pushMute() && event.detail) event.stopPropagation() })
  mic.addEventListener('contextmenu', (event) => event.preventDefault())
}
for (const ev of ['pointerdown', 'touchend'] as const) {
  window.addEventListener(ev, () => {
    if ((voice.channel || voice.call) && voice.blocked) voice.unblock()
  }, { capture: true, passive: true })
}
// Someone who was here looks at their app at once, while the account answers.
setLogin(!kept.get('rooftop.name'))
// The language, a list: there are more of them than fit in a row.
{
  const box = make('div', 'loginlang-box')
  const leftIco = make('span', 'loginlang-ico left')
  leftIco.setAttribute('aria-hidden', 'true')
  leftIco.innerHTML = icon('globe')
  const pick = make('select', 'loginlang-pick') as HTMLSelectElement
  pick.setAttribute('aria-label', t.language)
  for (const { code, name } of LOCALES) {
    const opt = document.createElement('option')
    opt.value = code
    opt.textContent = name
    opt.lang = code
    opt.dataset.lang = code
    pick.append(opt)
  }
  pick.value = locale
  pick.addEventListener('change', () => {
    const one = LOCALES.find((l) => l.code === pick.value)?.code
    if (one) setLang(one)
  })
  const rightIco = make('span', 'loginlang-ico right')
  rightIco.setAttribute('aria-hidden', 'true')
  rightIco.innerHTML = icon('chevron-down')
  box.append(leftIco, pick, rightIco)
  $('#loginlang').append(box)
}
// A language was just picked: counted once the window opened again in it.
try { if (sessionStorage.getItem('rooftop.langPicked')) { sessionStorage.removeItem('rooftop.langPicked'); reportTelemetry('ux_lang_changed', locale) } } catch { /* not counted */ }
// Opened by a link: that question comes first, once the person is signed in.
let held: string | null = null
try { held = sessionStorage.getItem('rooftop.link'); sessionStorage.removeItem('rooftop.link') } catch { /* no link held */ }
const opening = await rooftop.waitingLink() ?? held
if (opening && acceptIncomingLink(opening)) await askJoin(opening)
const initialSharedReady = findShared()
export async function comeIn(): Promise<void> {
  const [me] = await Promise.all([rooftop.account.me(), initialSharedReady])
  accountState.account = me
  // Someone who was never signed in here is new, not updated: nothing to tell them about the versions before theirs.
  if (!kept.get(SEEN_VERSION) && !accountState.account.signedIn) kept.set(SEEN_VERSION, addresses.version)
  if (accountState.account.signedIn) arrive(accountState.account)
  // The service does not answer: someone who was here goes on with what this computer knows.
  else if (accountState.account.down && kept.get('rooftop.name')) goOn()
  else {
    if (navigationState.asked?.admin) accountState.passwordMode = 'signup'
    setLogin(true)
    const resumed = !accountState.account.down && !navigationState.asked?.admin
      ? loadPendingOtp(typeof sessionStorage !== 'undefined' ? sessionStorage : null, Date.now(), isStreamerMode())
      : null
    if (resumed) {
      accountState.mailing = resumed.email
      accountState.otpSentAt = resumed.sentAt
      accountState.otpCooldownUntil = resumed.cooldownUntil
      navigationState.door = 'code'
      navigationState.note = ''
    } else {
      navigationState.door = 'account'
      navigationState.note = accountState.account.down ? t.accountDown : ''
    }
    paint()
  }
}
// A browser's tab opened by a link: the app first, if it is there. Chrome and Edge ask to open it by themselves, once;
// the others answer an app they do not know with an error page, so there it waits for the press.
const openingInvite = navigationState.asked as Invited | null
if ((openingInvite && !openingInvite.admin) || navigationState.befriend) {
  await initialSharedReady
  setLogin(true)
  navigationState.door = 'linked'
  paint()
  let tried = true
  try { tried = !!sessionStorage.getItem('rooftop.opened'); sessionStorage.setItem('rooftop.opened', '1') } catch { /* then no attempt */ }
  if (!tried && !thumb && 'userAgentData' in navigator) location.href = forApp()
} else await comeIn()
// Where the place everyone shares is, asked again each launch: the last answer served meanwhile.
settle()
startLoop()

const isHttpLocal =
  location.protocol === 'http:'
  && (
    location.hostname === 'localhost'
    || location.hostname === '127.0.0.1'
    || (location.hostname.endsWith('.localhost') && location.hostname !== 'tauri.localhost')
  )
const isE2eHarness =
  new URLSearchParams(location.search).get('e2e') === '1'
  && (import.meta.env.DEV || isHttpLocal)
const e2eeDebug = isE2eHarness
  ? {
      home: () => activeHomeE2ee(),
      place: () => activePlaceE2ee(),
      dmInfo: (target: string) => {
        const scope = dmScopeFor(target)
        return scope ? activeHomeE2ee()?.getSessionInfo(scope) ?? null : null
      },
      dmKtStatus: (ownerId: string) => activeHomeE2ee()?.getKtStatus(ownerId) ?? null,
      verifyOwnerKt: (ownerId: string) => activeHomeE2ee()?.verifyOwnerKt(ownerId) ?? null,
      channelInfo: (channelId: string) => {
        const scope = channelScopeFor(channelId)
        return scope ? activePlaceE2ee()?.getSessionInfo(scope) ?? null : null
      },
      vaultState: () => activeHomeE2ee()?.currentVaultState ?? 'uninitialized',
      ensureRecoveryKey: () => activeHomeE2ee()?.ensureRecoveryKey(),
      flushKeyringSync: () => activeHomeE2ee()?.flushKeyringSync(),
      unlockWithRecoveryKey: (key: string) => activeHomeE2ee()?.unlockWithRecoveryKey(key),
      searchLocal: (dmTarget: string | null, rawQuery: string) =>
        searchLocalE2ee({ dmTarget, rawQuery, sort: 'newest' }),
    }
  : undefined

startFileOutbox()

window.__rooftop = { net, voiceNet, voice, home, ...(e2eeDebug ? { e2ee: e2eeDebug } : {}), openSpace, prepareSpace, spacePool, calm, rnd, allSounds, viewer, recUi, recorder, setMyStatus, setMyMood, myStatus, openPushPrompt: openPushPrePrompt, rolesModal }

// What the first screen does without comes right after it: half the weight of the app, sounds and the notes of every version.
const afterFirstScreen = (): void => {
  void loadSounds().catch(() => undefined)
  void loadStarters().catch(() => undefined)
  void loadNotes()
  startWebUpdateWatch()
}
if (document.readyState === 'complete') afterFirstScreen()
else addEventListener('load', afterFirstScreen, { once: true })
