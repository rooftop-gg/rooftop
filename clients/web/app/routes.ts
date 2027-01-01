/** The address bar and moves between spaces, voice controls, leaving and deleting the account. */
import { baseKey, type SwitchRow } from '../spaces'
import { textButton } from '../buttons'
import { spaceSlug, orderSpaces, spaceBase } from '../../../shared/spaces'
import { play as sound } from '../runtime/sounds'
import { forgetSending } from '../runtime/send-store'
import { resolveHeadToggle, resolveMicToggle } from '../runtime/call-mode'
import type { Channel } from '../../../shared/protocol'
import { stopAllSounds } from '../runtime/soundbox'
import { type AppRoute, formatRoute, parseRoute } from '../../../shared/routes'
import { forgetRecentEmail } from '../../../shared/recent-emails'
import { clearPendingOtp } from '../../../shared/pending-otp'
import { FRIEND_NICKNAMES_KEY } from './friends/nicknames'
import { FRIEND_NOTES_KEY } from './friends/friend-notes'
import { IGNORED_KEY } from './friends/ignored'
import type { AccountAnswer, GoodbyeAnswer } from '../../../shared/account-client'
import { GONE_SHOWS_MS, type Erased } from '../goodbye'
import { closeRate, showRate } from '../rate'
import { lang, locale, t } from '../words'
import { win } from '../scene'
import { addresses, isUniversalLobbyRoom, kept, make, net, rooftop, spacePool, voice, voiceNet } from './core'
import { shell } from './shell'
import { resetAllViewportScrolls } from './shell/viewport-scroll'
import {
  accountState, activeSettingsTab, applySettingsSection, askFreshCode, cancelDeferredHubBoot, checkVoiceMicError, clearAllE2eeOnLogout, clearAvatarCache, clearBookmarksOnLogout, clearPendingSpaceAction, clearPeople, closeDm,
  closeSpaces, conversationsState, desk, discoverPanel, drafts, DRAFTS, enter, feedbackUi, friendNamed, heldHere, home, inboxState, isStandaloneServer, lootPanel,
  joiningState, joinRoom, knownRoomTopics, leaveLinkAddress, leaveRevoked, navigationState, notesOpen, online, roomToOpen,
  openDm, openNotificationKey, otpSendError, paint, paintSettings, PHOTO, PHOTO_DIRTY, PHOTO_HOME, PHOTO_ID, recentErrorSummary, recordRecentRoom, reportError, resolvePendingFriendLink,
  forgetVoiceNote, resetThreadDomCache, resetTranslationSession, roomActionsState, roomIsNew, roomPeopleState, rooms, runMeters, searchState, setLogin, setNotes, setPrefs,
  setTab, settingsControlsState, setWatching, shared, showNoticeToast, sidebarState, stillThem, SPACE_FOLDERS_KEY, SPACE_FOLDERS_OPEN_KEY, SPACE_ORDER_KEY, SPACE_SYNC_KEY, startPairReview, tagCount,
  takePendingOpenLobby, talksHere, textOf, thumb, toHome, tr, voiceAway, voiceRoom, WEB_ONBOARD_CHOICE_DONE_KEY,
  WEB_ONBOARDED_KEY,
} from './index'

export function wantRoutePush(): void {
  if (!accountState.routeApplying) accountState.pendingRoutePush = true
}

export function resolveRouteDm(spec: { dmId?: string; handle?: string }): string | null {
  if (spec.handle) {
    const person = friendNamed(spec.handle)
    if (person) return person.id
  }
  if (spec.dmId) {
    if (home.friends.has(spec.dmId) || home.groups.has(spec.dmId)) return spec.dmId
    const person = friendNamed(spec.dmId)
    if (person) return person.id
  }
  return null
}

function computeCurrentRoute(): AppRoute {
  if (settingsControlsState.prefs || inboxState.tab === 'settings') {
    const sec = accountState.pendingSettingsSec ?? accountState.currentSettingsSec
    return { kind: 'settings', section: sec }
  }
  if (inboxState.tab === 'friends') {
    if (conversationsState.dmWith) {
      const friend = home.friends.get(conversationsState.dmWith)
      if (friend?.name) return { kind: 'messages', handle: friend.name }
      return { kind: 'messages', dmId: conversationsState.dmWith }
    }
    return { kind: 'messages' }
  }
  const activeRoomId = online() && !navigationState.door && !roomPeopleState.browseHall ? (searchState.readRoom || voice.channel || undefined) : undefined
  return activeRoomId ? { kind: 'rooms', roomId: activeRoomId } : { kind: 'rooms' }
}

let lastRouteBase = ''
let lastRouteMe = ''
export const currentRouteBase = (): string => lastRouteBase || (online() ? net.base : '')

function isKnownSpaceBase(base: string): boolean {
  if (!base) return false
  const key = baseKey(base)
  if (online() && baseKey(net.base) === key) return true
  if (shared && baseKey(shared) === key) return true
  if (voice.channel && voiceNet.base && baseKey(voiceNet.base) === key) return true
  return home.spaces.some((sp) => baseKey(spaceBase(addresses.front, sp.slug)) === key)
}

export function syncRoute(mode: 'push' | 'replace' = 'replace'): void {
  if (rooftop.platform !== 'web' || !accountState.inside || win.classList.contains('login')) return
  if (location.pathname.startsWith('/i/') || location.pathname.startsWith('/u/')) return
  if (accountState.routeApplying || accountState.pendingRouteDm) { accountState.pendingRoutePush = false; return }
  const usePush = mode === 'push' || accountState.pendingRoutePush
  accountState.pendingRoutePush = false
  const next = formatRoute(computeCurrentRoute())
  const base = online() ? net.base : ''
  const me = home.me ?? ''
  if (next === location.pathname && lastRouteBase === base && lastRouteMe === me) { accountState.lastRoutePath = next; return }
  try {
    if (usePush && accountState.lastRoutePath && (accountState.lastRoutePath !== next || lastRouteBase !== base)) {
      history.pushState({ rooftop: true, path: next, base, me }, '', next)
    } else {
      history.replaceState({ rooftop: true, path: next, base, me }, '', next)
    }
    accountState.lastRoutePath = next
    lastRouteBase = base
    lastRouteMe = me
  } catch { /* ignore history restrictions */ }
}

export function applyUrlRoute(route: AppRoute, fromPop = false, stateBase = ''): void {
  accountState.routeApplying = true
  accountState.pendingRoutePush = false
  try {
    if (route.kind === 'settings') {
      accountState.pendingSettingsSec = route.section
      applySettingsSection(route.section)
      if (!fromPop && !online()) toHome()
      if (!settingsControlsState.prefs) setPrefs(true)
      else {
        accountState.pendingSettingsSec = null
        paintSettings({ scrollTo: activeSettingsTab(), smooth: false })
        runMeters()
      }
    } else if (route.kind === 'messages') {
      if (settingsControlsState.prefs) setPrefs(false)
      if (!fromPop && !online()) toHome()
      if (inboxState.tab !== 'friends') setTab('friends')
      if (route.dmId || route.handle) {
        const resolved = resolveRouteDm(route)
        if (resolved) {
          accountState.pendingRouteDm = null
          openDm(resolved)
        } else {
          accountState.pendingRouteDm = { dmId: route.dmId, handle: route.handle }
          paint()
        }
      } else {
        accountState.pendingRouteDm = null
        if (conversationsState.dmWith) closeDm()
        else paint()
      }
    } else {
      // An old /app/s/<server> address is the one place too: that server's rooms are not there.
      const roomId = route.kind === 'rooms' ? route.roomId : undefined
      accountState.pendingRouteDm = null
      if (settingsControlsState.prefs) setPrefs(false)
      if (conversationsState.dmWith) conversationsState.dmWith = null
      if (inboxState.tab !== 'community') setTab('community')
      if (stateBase && !isKnownSpaceBase(stateBase)) {
        if (online() && !navigationState.door) {
          roomPeopleState.browseHall = true
          if (!voice.channel) searchState.readRoom = null
          paint()
        } else {
          toHome()
        }
      } else {
        if (roomId) shell.closeHome()
        const validBase = stateBase || ''
        if (validBase && (!online() || baseKey(net.base) !== baseKey(validBase))) {
          joiningState.goingTo = roomId ?? ''; joiningState.goingToMessage = 0
          joiningState.wantReadOnly = true
          joiningState.joinedFromInvite = false
          enter(validBase)
        } else if (online() && (!navigationState.door || Boolean(validBase))) {
          if (validBase) navigationState.door = null
          if (roomId) { roomPeopleState.browseHall = false; searchState.readRoom = roomId === voice.channel ? null : roomId; paint() }
          else { roomPeopleState.browseHall = true; if (!voice.channel) searchState.readRoom = null; paint() }
        } else if (roomId && shared) {
          joiningState.goingTo = roomId; joiningState.goingToMessage = 0
          joiningState.wantReadOnly = true
          enter(shared)
        } else toHome()
      }
    }
  } finally {
    accountState.routeApplying = false
  }
  accountState.lastRoutePath = location.pathname
  if (stateBase && isKnownSpaceBase(stateBase)) lastRouteBase = stateBase
  else if (online()) lastRouteBase = net.base
  lastRouteMe = home.me ?? ''
  if (!fromPop && !accountState.pendingRouteDm) syncRoute('replace')
}

export function goOn(): void {
  accountState.inside = true
  navigationState.note = ''
  setLogin(false)
  home.start()
  if (navigationState.befriend) {
    navigationState.firstLaunchFromLink = true
    // If Home WS is already synced, resolve immediately (DM if friend, profile if self, confirm if ask/stranger).
    // Otherwise keep `navigationState.befriend` queued so `home.onWelcome` resolves it once friends/asks arrive.
    if (home.live) {
      resolvePendingFriendLink(navigationState.befriend, { answered: navigationState.answered })
      return
    }
  }
  if (navigationState.asked) {
    navigationState.firstLaunchFromLink = true
    const server = navigationState.asked
    navigationState.asked = null
    leaveLinkAddress()
    shell.closeHome()
    conversationsState.dmWith = null
    if (inboxState.tab !== 'community') setTab('community')
    enter(server.base, { ...(server.invite ? { invite: server.invite } : {}), ...(server.admin ? { admin: server.admin } : {}), rejoin: true })
    return
  }
  // Nobody is connected until they pick a room. Language switch returns to its room.
  let back = ''
  try { back = sessionStorage.getItem('rooftop.back') ?? ''; sessionStorage.removeItem('rooftop.back') } catch { /* the rooms, then */ }
  if (back) { navigationState.firstLaunchFromLink = true; enter(back); return }
  const urlRoute = rooftop.platform === 'web' ? parseRoute(location.pathname) : null
  const pairParam = rooftop.platform === 'web' ? (new URLSearchParams(location.search).get('pair')?.trim() ?? '') : ''
  if (pairParam) {
    accountState.pendingNotifyKey = null
    accountState.pendingNotifyAt = 0
    navigationState.firstLaunchFromLink = true
    const review = startPairReview(pairParam)
    applyUrlRoute({ kind: 'settings', section: 'agent' }, false)
    void review
    return
  }
  if (rooftop.platform === 'web' && location.hash === '#discover' && !isStandaloneServer()) {
    accountState.pendingNotifyKey = null
    accountState.pendingNotifyAt = 0
    navigationState.firstLaunchFromLink = true
    toHome()
    discoverPanel.open()
    paint()
    return
  }
  if (rooftop.platform === 'web' && (location.hash === '#loot' || location.hash === '#inventory')) {
    accountState.pendingNotifyKey = null
    accountState.pendingNotifyAt = 0
    navigationState.firstLaunchFromLink = true
    toHome()
    lootPanel.open()
    paint()
    return
  }
  if (urlRoute && (urlRoute.kind !== 'rooms' || urlRoute.roomId)) {
    accountState.pendingNotifyKey = null
    accountState.pendingNotifyAt = 0
    navigationState.firstLaunchFromLink = true
    applyUrlRoute(urlRoute, false)
    return
  }
  if (accountState.pendingNotifyKey && Date.now() - accountState.pendingNotifyAt < 120_000) {
    navigationState.firstLaunchFromLink = true
    const key = accountState.pendingNotifyKey
    if (key === 'update') {
      toHome()
      shell.openHome(false)
      openNotificationKey(key)
    } else if (!openNotificationKey(key)) {
      toHome()
    }
    syncRoute('replace')
    return
  }
  accountState.pendingNotifyKey = null
  accountState.pendingNotifyAt = 0
  accountState.pendingNotifyAccount = null
  if (isStandaloneServer()) {
    shell.closeHome()
    setTab('community')
    toHome()
    syncRoute('replace')
    return
  }
  toHome()
  setTab('friends')
  syncRoute('replace')
}

/** The call's room with its space: « Guild · Général ». */
export function callWhere(): string {
  const room = voiceRoom()
  return [voiceNet.info?.name ?? '', room?.name ?? ''].filter(Boolean).join(' · ')
}
/** « Revenir »: the room one just left, in its space, the call taken back there. */
export function goBackTo(base: string, room: string): void {
  if (settingsControlsState.prefs) setPrefs(false)
  if (inboxState.tab !== 'community') setTab('community')
  if (online() && baseKey(net.base) === baseKey(base)) { void joinRoom(room); return }
  joiningState.goingTo = room; joiningState.goingToMessage = 0
  joiningState.wantReadOnly = false
  enter(base)
}
/** Under « Rejoindre », when the call is elsewhere: what one leaves, and who stays there. Nothing is asked (E16). */
export function leavingNote(room: Channel): HTMLElement | null {
  if (!voice.channel || (voice.channel === room.id && !voiceAway())) return null
  const self = voiceNet.me
  const staying = [...voiceNet.members.values()].filter((m) => m.id !== self && m.online && m.voice?.channel === voice.channel).map((m) => m.name).sort((a, b) => a.localeCompare(b, lang))
  const note = make('p', 'stage-leaving')
  note.append(make('span', '', t.youLeave(callWhere())))
  if (!staying.length) note.lastElementChild!.textContent += t.aloneThere
  else {
    const shown = staying.slice(0, 3)
    const names = shown.length > 1 && staying.length === shown.length ? `${shown.slice(0, -1).join(', ')} ${t.andWord} ${shown.at(-1)}` : shown.join(', ')
    note.append(make('br'), make('span', '', t.staysThere(t.andOthers(names, staying.length - shown.length), staying.length > 1)))
  }
  return note
}

/** Look at a space: on screen, its rooms in the column; the call, wherever it is, goes on (E11). */
export function openSpace(base: string, openLobby = false, rejoin = false): void {
  accountState.pendingNotifyKey = null
  accountState.pendingNotifyAt = 0
  clearPendingSpaceAction()
  // Before Settings or What's new close: their close paints, and a paint without it reopens Home.
  if (win.classList.contains('compact')) sidebarState.mobileServersOpen = true
  if (settingsControlsState.prefs) setPrefs(false)
  if (notesOpen) setNotes(false)
  discoverPanel.close()
  lootPanel.close()
  shell.closeHome()
  sidebarState.mobileMembersOpen = false
  const stayInMobileList = win.classList.contains('compact') && !openLobby
  roomPeopleState.browseHall = stayInMobileList
  if (inboxState.tab !== 'community') setTab('community')
  joiningState.pendingOpenLobbyAt = openLobby && shared && baseKey(base) === baseKey(shared) ? Date.now() : 0
  if (online() && baseKey(net.base) === baseKey(base)) {
    navigationState.door = null
    if (takePendingOpenLobby()) {
      const lobby = rooms().find((r) => isUniversalLobbyRoom(r))
      if (lobby) {
        searchState.readRoom = lobby.id
        recordRecentRoom(lobby.id)
        paint()
        return
      }
    }
    if (stayInMobileList) {
      searchState.readRoom = null
      paint()
      return
    }
    const inVoiceHere = !!voice.channel && baseKey(voiceNet.base) === baseKey(base)
    if (!inVoiceHere && (!searchState.readRoom || !rooms().some((r) => r.id === searchState.readRoom))) {
      const target = roomToOpen()
      if (target) searchState.readRoom = target
    }
    paint()
    return
  }
  if (online()) {
    const prevSlug = spaceSlug(addresses.front, net.base)
    const prevEntry = home.spaces.find((s) => s.slug === prevSlug)
    if (prevEntry) {
      let u = 0
      let m = 0
      for (const r of rooms()) {
        if (roomIsNew(net.base, r.id)) u += 1
        m += tagCount(textOf(r).channel?.id)
      }
      prevEntry.unread = u > 0 ? u : undefined
      prevEntry.mentions = m > 0 ? m : undefined
    }
  }
  searchState.readRoom = null
  enter(base, rejoin ? { rejoin: true } : {})
}
/** The selector's lines: your spaces, then Récents (the last where you talked first); the hub and the call's space are always there. */
export function switchRows(): SwitchRow[] {
  const { mine, recent } = orderSpaces(home.spaces)
  const rows: SwitchRow[] = []
  const seen = new Set<string>()
  const add = (base: string, name: string): void => {
    const key = baseKey(base)
    if (!base || seen.has(key)) return
    seen.add(key)
    const kept = spacePool.find(base)
    rows.push({ base, name: (kept?.status === 'online' ? kept.info?.name : '') || name, on: online() && baseKey(net.base) === key })
  }
  for (const one of [...mine, ...recent]) add(spaceBase(addresses.front, one.slug), one.name)
  if (voice.channel && voiceNet.base) add(voiceNet.base, voiceNet.info?.name ?? '')
  if (shared && !home.hubLeft && kept.get('rooftop.hubLeft') !== '1') add(shared, 'Rooftop')
  return rows
}
/** The power button: out of the call and of the place, the app stays, and the rooms with who is in each are there again. */
let micRecoverGen = 0
let micRecoverKey: string | null = null
export function resetMicRecovery(): void {
  micRecoverGen += 1
  micRecoverKey = null
}
export function leaveRoomVoice(): void {
  resetMicRecovery()
  const prev = voice.channel
  if (!prev) return
  stopAllSounds()
  sound('out')
  voice.leave()
  searchState.readRoom = prev
  roomPeopleState.browseHall = false
  setWatching(null, true)
}

export function toggleMicControl(): void {
  const inCall = Boolean(voice.channel || voice.call)
  const action = resolveMicToggle({
    inCall,
    canTalk: talksHere(),
    pttOnTouch: Boolean(thumb && voice.settings.mode === 'ptt'),
    listening: voice.listening,
    hasLiveMic: voice.hasLiveMic,
    voiceMuted: voice.muted,
    voiceDeafened: voice.deafened,
    savedMicOn: navigationState.micOn,
    savedHeadOff: navigationState.headOff,
  })
  if (action.kind === 'blocked') {
    if (action.reason === 'cannot-talk' && heldHere()) {
      showNoticeToast(navigationState.serverDeafenedRoom === voice.channel ? t.roomDeafenedToast : t.roomMutedToast, 'warn')
    }
    return
  }
  if (action.kind === 'recover-mic') {
    voice.unblock()
    if (action.clearDeafen) {
      navigationState.headOff = false
      voice.deafen(false)
      paint()
    }
    const targetChannel = voice.channel
    const targetCall = voice.call
    const key = `${targetChannel ?? ''}|${targetCall ?? ''}`
    if (micRecoverKey === key) return
    const attempt = ++micRecoverGen
    micRecoverKey = key
    void voice.micBack().then((activated) => {
      if (!activated || attempt !== micRecoverGen || voice.channel !== targetChannel || voice.call !== targetCall || voice.listening) return
      navigationState.micOn = true
      navigationState.headOff = false
      kept.set('rooftop.mic', '1')
      voice.mute(false)
      sound('unmute')
      paint()
    }).catch((error) => {
      if (attempt !== micRecoverGen || voice.channel !== targetChannel || voice.call !== targetCall) return
      console.warn('[voice] micBack', error)
      if (voice.micError) checkVoiceMicError()
      else showNoticeToast(tr("Impossible d'activer le micro.", 'Could not enable microphone.'), 'warn')
      paint()
    }).finally(() => {
      if (attempt === micRecoverGen) micRecoverKey = null
    })
    return
  }
  navigationState.micOn = action.nextMicOn
  if (action.clearHeadOff) navigationState.headOff = false
  kept.set('rooftop.mic', navigationState.micOn ? '1' : '0')
  if (inCall) {
    if (action.unblockAudio) voice.unblock()
    voice.mute(action.nextMuted)
  }
  sound(navigationState.micOn ? 'unmute' : 'mute')
  paint()
}

export function toggleHeadControl(): void {
  const inCall = Boolean(voice.channel || voice.call)
  const action = resolveHeadToggle({
    inCall,
    voiceDeafened: voice.deafened,
    serverDeafened: voice.serverDeafened,
    savedHeadOff: navigationState.headOff,
  })
  if (action.kind === 'blocked-server-deafen') {
    showNoticeToast(t.roomDeafenedToast, 'warn')
    return
  }
  navigationState.headOff = action.nextDeafened
  if (inCall) {
    if (action.unblockAudio) voice.unblock()
    voice.deafen(action.nextDeafened)
    if (!voice.deafened && !voice.listening && talksHere()) {
      navigationState.micOn = !voice.muted
      kept.set('rooftop.mic', navigationState.micOn ? '1' : '0')
    }
    sound(voice.deafened ? 'deafen' : 'undeafen')
  } else {
    sound(navigationState.headOff ? 'deafen' : 'undeafen')
  }
  paint()
}

export function disconnect(): void {
  resetMicRecovery()
  if (voice.channel) sound('out')
  navigationState.entering += 1
  if (voice.channel) voice.leave()
  closeSpaces()
  net.disconnect()
  navigationState.joined = false
  navigationState.note = ''
  knownRoomTopics.clear()
  roomActionsState.knownRoomTopicsBase = ''
  clearPeople()
  navigationState.door = 'none'
  paint()
}

/** Someone else at this computer: nothing of the last person stays. */
export async function switchAccount(): Promise<void> {
  // A card still up from leaving voice is answered with what it holds; then maybe the moment to ask how it went:
  // the server says so within 1.5 s, or the app goes on without asking.
  closeRate()
  forgetVoiceNote()
  const ask = await home.rateCheck()
  await rooftop.account.signOut()
  if (ask) {
    // Out of everything first, as if gone: the card is answered on the front desk's connection, still open until the page reloads.
    setPrefs(false)
    disconnect()
    await showRate(ask, (message) => {
      if (message.t === 'rate' && message.score <= 1) {
        const reasons = message.reasons?.length ? message.reasons.join(',') : 'none'
        reportError('call_rating_low', `ctx=leave score=${message.score} reasons=${reasons}`)
      }
      home.rate(message)
    })
  }
  leaveNothing()
}
/** Nothing of the account stays here, and the page starts again, `after` that long at least. */
export function leaveNothing(after = 0): void {
  forgetVoiceNote()
  resetAllViewportScrolls()
  resetThreadDomCache()
  feedbackUi.reset()
  resetTranslationSession()
  accountState.mailing = ''
  accountState.mailingFromMaskedChip = false
  accountState.rememberEmail = false
  accountState.otpCooldownUntil = 0
  accountState.otpSentAt = 0
  accountState.pendingNotifyKey = null
  accountState.pendingNotifyAt = 0
  accountState.pendingNotifyAccount = null
  clearAvatarCache()
  try {
    cancelDeferredHubBoot()
    navigationState.pendingHubRejoinUntil = 0
    localStorage.removeItem('rooftop.translatedMsgs')
    localStorage.removeItem('rooftop.recentTranslateLangs')
    for (const key of Object.keys(localStorage)) if (key === 'rooftop.identity' || key === 'rooftop.servers' || key === 'rooftop.current' || key === 'rooftop.hubLeft' || key === 'rooftop.guest' || key === SPACE_ORDER_KEY || key === SPACE_SYNC_KEY || key === SPACE_FOLDERS_KEY || key === SPACE_FOLDERS_OPEN_KEY || key === 'rooftop.name' || key === FRIEND_NICKNAMES_KEY || key === FRIEND_NOTES_KEY || key === IGNORED_KEY || key === 'rooftop.blocked' || key === PHOTO || key === PHOTO_ID || key === PHOTO_HOME || key === PHOTO_DIRTY || key === WEB_ONBOARD_CHOICE_DONE_KEY || key === WEB_ONBOARDED_KEY || key === DRAFTS || key === 'rooftop.bookmarks' || key === 'rooftop.savedStyles.v2' || key.startsWith('rooftop.room.') || key.startsWith('rooftop.lastNotes.') || key.startsWith('rooftop.e2eeTargets:') || key.startsWith('rooftop.outbox:') || key === 'rooftop.dmoutbox') localStorage.removeItem(key)
    drafts.clear()
    desk.clear()
    clearBookmarksOnLogout()
  } catch { /* nothing kept to clear */ }
  try {
    disconnect()
    home.stop()
  } catch { /* ignore disconnect errors during logout */ }
  const shown = new Promise((resolve) => { setTimeout(resolve, after) })
  // Bound the E2EE wipe with an explicit 5s timeout so logout can never hang indefinitely.
  const runWipe = () => {
    let wipeTimer: ReturnType<typeof setTimeout> | null = null
    const timedWipe = Promise.race<boolean>([
      Promise.all([clearAllE2eeOnLogout(), forgetSending()]).then(([ok]) => ok).finally(() => {
        if (wipeTimer) { clearTimeout(wipeTimer); wipeTimer = null }
      }),
      new Promise<boolean>((resolve) => {
        wipeTimer = setTimeout(() => { wipeTimer = null; resolve(false) }, 5_000)
      }),
    ])
    void shown.then(() => timedWipe)
      .then((ok) => {
        if (ok) {
          location.reload()
          return
        }
        showE2eeLogoutRetryDialog(runWipe)
      })
      .catch((err) => {
        console.warn('[logout] E2EE key wipe failed:', err)
        showE2eeLogoutRetryDialog(runWipe)
      })
  }
  runWipe()
}

function showE2eeLogoutRetryDialog(onRetry: () => void): void {
  if (typeof document === 'undefined') return
  const prev = document.getElementById('e2ee-logout-retry')
  if (prev) prev.remove()
  const overlay = make('div', 'e2ee-logout-retry')
  overlay.id = 'e2ee-logout-retry'
  overlay.setAttribute('role', 'alertdialog')
  overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.72);padding:16px;'
  const card = make('div', '')
  card.style.cssText = 'max-width:420px;width:100%;background:var(--s1,#18191e);border:1px solid var(--hairline,#2b2d36);border-radius:14px;padding:20px;display:flex;flex-direction:column;gap:12px;color:var(--t1,#f4f5f7);'
  card.append(
    make('h3', '', tr('Effacement des clés locales bloqué', 'Local E2EE key wipe blocked')),
    make('p', '', tr(
      'Impossible d’effacer les clés locales E2EE — ferme les autres onglets Rooftop et réessaie. Recharger quand même peut laisser des clés locales sur cet appareil.',
      'Failed to wipe local E2EE keys — close other Rooftop tabs and retry. Reloading anyway may leave local keys on this device.',
    )),
  )
  const actions = make('div', '')
  actions.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;'
  const reloadBtn = textButton('b b-quiet b-sm', tr('Recharger quand même', 'Reload anyway'), () => location.reload())
  const retryBtn = textButton('b b-main b-sm', tr('Réessayer', 'Retry'), () => {
    retryBtn.disabled = true
    overlay.remove()
    onRetry()
  })
  actions.append(reloadBtn, retryBtn)
  card.append(actions)
  overlay.append(card)
  document.body.append(overlay)
}

/** A deletion asked from here: `on` until its answer, `asked` once it was sent, `revoked` when the sessions closed meanwhile. */
export const erasure = { on: false, asked: false, revoked: false }
/**
 * The account gone at its owner's word: first the account service deletes it (requiring a fresh session and
 * triggering server-side cleanup), then any split-host front desk is notified with the signed deletion receipt.
 * `player`: whose window it is, the only account it may delete.
 */
export async function deleteAccount(player: string | undefined, answer: GoodbyeAnswer): Promise<Erased> {
  const now = await rooftop.account.me()
  if (now.down) return { refused: otpSendError() }
  // Asked before, and its answer was lost: the account is gone.
  if (erasure.asked && !now.signedIn) return erased({})
  if (!stillThem(now, player)) return 'elsewhere'
  let stale = !now.fresh
  if (!stale) {
    if (online()) disconnect()
    erasure.on = true
    const hasAnswer = Boolean(answer.reasons?.length || answer.why?.trim())
    const diag = hasAnswer ? recentErrorSummary() : ''
    const payload: GoodbyeAnswer = hasAnswer
      ? {
          ...answer,
          ...(addresses.version ? { version: addresses.version } : {}),
          platform: `web · ${rooftop.platform}`,
          ...(diag ? { diag } : {}),
        }
      : answer
    const done = await rooftop.account.remove(locale, payload)
    if (!done.error) return erased(done)
    stale = done.error === 'stale'
    if (!stale) {
      erasure.asked = true
      const after = await rooftop.account.me()
      if (!after.down && !after.signedIn) return erased({})
    }
    erasure.on = false
    if (erasure.revoked) { leaveRevoked(); return 'elsewhere' }
  }
  const refused = stale ? await askFreshCode(now) : otpSendError()
  return refused ? { refused } : 'elsewhere'
}
async function erased(done: AccountAnswer): Promise<Erased> {
  if (done.forgetToken) {
    await fetch(`${addresses.front}/api/forget`, { method: 'POST', body: done.forgetToken, signal: AbortSignal.timeout(15_000) }).catch(() => {})
  }
  const deletedEmail = accountState.account.email || accountState.mailing
  if (deletedEmail) forgetRecentEmail(typeof localStorage !== 'undefined' ? localStorage : null, deletedEmail)
  clearPendingOtp(typeof sessionStorage !== 'undefined' ? sessionStorage : null)
  accountState.mailing = ''
  // The page starts again at its door, not at the address of the settings.
  setPrefs(false)
  leaveNothing(GONE_SHOWS_MS)
  return 'gone'
}
