/** Being welcomed into a space and joining its rooms, and the restart notice. */
import { baseKey } from '../spaces'
import { spaceSlug } from '../../../shared/spaces'
import { play as sound } from '../runtime/sounds'
import { type ModLogEntry, type RoomReport, type WebhookSummary, VOICE_BITRATE_DEFAULT } from '../../../shared/protocol'
import { icon } from '../icons'
import { t } from '../words'
import { win } from '../scene'
import { addresses, isUniversalLobbyRoom, kept, make, net, rooftop, spacePool, voice, voiceNet } from './core'
import { shell } from './shell'
import { onHostingTokenReady } from './spaces/hosting-panel'
import {
  accountState, askRoom, callWhere, carryPhoto, checkVoiceMicError, clearPendingSpaceAction, clearPeople,
  consumePendingSpaceAction, feedTokensByBase, findShared, friendsProfileState, goBackTo, handleSanctionEvent,
  home, inboxState, inviteFunnel, inviteServerFacts, isAfk, isLeavingSpace, liveEventsState, maybePlayEntranceSound, navigationState, openRoomChat, paint,
  playSanctionSound, readWritten, recordRecentRoom, refreshHomeFeed, refreshInviteCards, reportTelemetry, resetMicRecovery, roomActionsState,
  roomLink, roomPeopleState, rooms, searchState, serverSettings, setLogin, shared, showNoticeToast,
  syncActiveProfileToServer, syncFeatureControls, talksHere, textOf, toHome, tr, voiceAway, voiceRoom,
} from './index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const joiningState = {} as {
  pendingOpenLobbyAt: number
  pendingFirstVoiceAndCopy: boolean
  previewRoleId: string | null
  goingTo: string
  goingToMessage: number
  wantReadOnly: boolean
  webhookSecretReveal: { channel: string; id: string; url: string; githubUrl: string; rotated?: boolean } | null
  joinedFromInvite: boolean
  inviteBannerRoom: string | null
  pendingRoomKey: string
  rolePreviewBanner: HTMLElement | null
  /** What waits for a second click in a room's settings: `delete`, `ban:<id>`, `transfer:<id>`, `webhook:<id>`. */
  roomArmed: string | null
  /** What is unfolded in a room's settings: its log, the new webhook's form, one webhook's actions. */
  roomUnfolded: Set<string>
  roomModalId: string | null
  webhookColorIdx: number
}

export async function welcomed(): Promise<void> {
  // Back after a cut while looking at the rooms from outside: they stay, the call came back behind them.
  if (navigationState.door !== 'none') navigationState.door = null
  navigationState.note = ''
  void readWritten(net.base)
  void refreshHomeFeed()
  if (navigationState.joined) return
  navigationState.joined = true
  // Never trigger a cold microphone OS permission popup while connecting (e.g. opening a room read-only);
  // microphone access is requested only when actually entering voice (joinRoom / callIn / explicit mic test).
  void carryPhoto()
  // Come in to make a room: it is asked for, and entered once it is there.
  if (roomActionsState.wantRoom) { joiningState.goingTo = ''
joiningState.goingToMessage = 0; askRoom(roomActionsState.wantRoom); return }
  if (joiningState.goingTo && joiningState.pendingRoomKey) {
    const unlockId = joiningState.goingTo
    const unlockKey = joiningState.pendingRoomKey
    joiningState.pendingRoomKey = ''
    net.send({ t: 'room_unlock', channel: unlockId, key: unlockKey })
    return
  }
  const explicitTarget = joiningState.goingTo ? rooms().find((one) => one.id === joiningState.goingTo || textOf(one).channel?.id === joiningState.goingTo) : undefined
  const targetMessageId = joiningState.goingToMessage
  const readOnly = joiningState.wantReadOnly
  const fromInv = joiningState.joinedFromInvite
  const wantQuickVoice = joiningState.pendingFirstVoiceAndCopy
  joiningState.goingTo = ''
  joiningState.goingToMessage = 0
  joiningState.wantReadOnly = false
  joiningState.joinedFromInvite = false
  joiningState.pendingFirstVoiceAndCopy = false
  if (explicitTarget) {
    joiningState.pendingOpenLobbyAt = 0
    if (fromInv && !explicitTarget.ephemeral) joiningState.inviteBannerRoom = explicitTarget.id
    // Invite links and read-only navigation always land in read-only preview (never surprise hot-mic).
    if (readOnly || fromInv) {
      shell.closeHome()
      searchState.readRoom = explicitTarget.id
      roomPeopleState.browseHall = false
      if (win.classList.contains('compact')) inboxState.reading = true
      recordRecentRoom(explicitTarget.id)
      if (targetMessageId > 0) {
        const ch = textOf(explicitTarget).channel?.id ?? explicitTarget.id
        searchState.dmJump = null
        searchState.jumpTo = { channel: ch, id: targetMessageId }
        searchState.atTheEnd = false
        net.around(ch, targetMessageId)
      }
      paint()
    } else {
      await joinRoom(explicitTarget.id)
    }
  } else if (wantQuickVoice) {
    await joinFirstVoiceAndCopyLink()
  } else if (takePendingOpenLobby() && shared && baseKey(net.base) === baseKey(shared)) {
    const lobby = rooms().find((r) => isUniversalLobbyRoom(r))
    if (lobby) {
      searchState.readRoom = lobby.id
      roomPeopleState.browseHall = false
      recordRecentRoom(lobby.id)
      paint()
    } else {
      roomPeopleState.browseHall = true
      if (!voice.channel) searchState.readRoom = null
      paint()
    }
  } else {
    // Entering a server without explicitly picking a voice room always lands in the Hall (never auto-joins voice).
    roomPeopleState.browseHall = true
    if (!voice.channel) searchState.readRoom = null
    paint()
  }
}


/** The room of a friend we go to, while the server is reached. */
joiningState.goingTo = ''
/** True when the user explicitly clicked the 1-click voice launcher and expects auto-join + invite link copy on welcome. */
joiningState.pendingFirstVoiceAndCopy = false

/** Joins the first non-AFK voice room of the active space and copies its direct Web invite link. */
export async function joinFirstVoiceAndCopyLink(): Promise<boolean> {
  const firstVoice = rooms().find((r) => r.kind === 'voice' && !isAfk(r))
  if (!firstVoice) {
    roomPeopleState.browseHall = true
    paint()
    return false
  }
  shell.closeHome()
  searchState.readRoom = null
  roomPeopleState.browseHall = false
  await joinRoom(firstVoice.id)
  const link = roomLink(firstVoice.id)
  if (link) {
    void rooftop.copy(link).catch(() => undefined)
    reportTelemetry('ux_invite_funnel', 'copied_room')
  }
  showNoticeToast(
    tr('Lien copié : envoie-le à un ami pour parler sur le Web.', 'Link copied: send it to a friend to talk on the Web.'),
    'info',
  )
  reportTelemetry('ux_onboarding_choice', 'quick_voice_ready')
  return true
}
/** Timestamp (ms) when returning to the shared hub specifically to open the universal `#Lobby` preview (0 = none). */
joiningState.pendingOpenLobbyAt = 0
const PENDING_OPEN_LOBBY_TTL_MS = 15_000
export const takePendingOpenLobby = (): boolean => {
  const ok = joiningState.pendingOpenLobbyAt > 0 && Date.now() - joiningState.pendingOpenLobbyAt < PENDING_OPEN_LOBBY_TTL_MS
  joiningState.pendingOpenLobbyAt = 0
  return ok
}
/** Secret invite key (`&rk=`) for unlocking a private room once connected. */
joiningState.pendingRoomKey = ''
/** True when opening a permanent channel to read/write WITHOUT joining voice (Lire != Parler). */
joiningState.wantReadOnly = false
/** True when arriving via a room invite link so permanent rooms auto-pin and offer quick friend-adds. */
joiningState.joinedFromInvite = false
/** Room id for which the 1-line post-invite welcome banner is currently shown. */
joiningState.inviteBannerRoom = null
/** Active room settings/members modal target room id (null when closed). */
joiningState.roomModalId = null
joiningState.roomArmed = null
joiningState.roomUnfolded = new Set()
/** Optional role id currently previewed via « Voir comme ce rôle ». */
joiningState.previewRoleId = null
joiningState.rolePreviewBanner = null
/** A room's log and its open reports, as the server last told its owner and mods. */
export const modLogOf = new Map<string, ModLogEntry[]>()
export const reportsOf = new Map<string, RoomReport[]>()
export const webhooksOf = new Map<string, WebhookSummary[]>()
joiningState.webhookSecretReveal = null
joiningState.webhookColorIdx = 0
/** Joins a voice room one clicked, leaving the one we are in. */
export function requestJoinRoom(
  id: string,
  opts?: { keepRead?: boolean; beforeJoin?: () => void; afterJoin?: () => void },
): void {
  opts?.beforeJoin?.()
  void joinRoom(id, 'enter', opts?.keepRead ?? false).then(() => opts?.afterJoin?.()).catch((err) => { console.warn('joinRoom failed', err); paint() })
}

export async function joinRoom(id: string, how: 'enter' | 'moved' = 'enter', keepRead = false): Promise<void> {
  if (voice.channel === id && !voiceAway() && !voice.call) return
  resetMicRecovery()
  const prevChannel = voice.channel
  const room = net.channels.find((one) => one.id === id)
  if (room?.kind === 'text') { openRoomChat(net.base, id); return }
  // Where the call was, for « Revenir » (E16).
  const before = prevChannel ? { base: voiceNet.base, room: prevChannel, where: callWhere() } : null
  // One call at a time: a room of another space ends the call where it was, then the voice moves here (E11).
  if (voiceNet.current !== net.current) {
    if (voice.channel) voice.leave()
    voiceNet.use(net.current)
    spacePool.trim([net.current, voiceNet.current])
  }
  // Until the call is up, the voice stays with this space, whatever is looked at meanwhile.
  const autoMute = !!room?.muteOnJoin || !!room?.micLocked
  if (autoMute && navigationState.micOn) {
    navigationState.micOn = false
    showNoticeToast(
      room?.micLocked
        ? tr('Salon Chill : micro bloqué (écoute seule).', 'Chill room: microphones are locked (listen-only).')
        : tr("Salon écoute : micro coupé à l'entrée (réactive-le quand tu veux).", 'Listening room: mic muted on join (unmute anytime).'),
      'info',
    )
  }
  const initialMuted = autoMute || !navigationState.micOn || isAfk(room)
  navigationState.voiceJoining += 1
  try {
    await voice.join(id, undefined, {
      bitrate: room?.bitrate ?? VOICE_BITRATE_DEFAULT,
      muted: initialMuted,
      deafened: navigationState.headOff,
    })
  } finally {
    navigationState.voiceJoining -= 1
  }
  checkVoiceMicError()
  if (voice.channel !== id) { paint(); return }
  if (voiceNet.base && inviteFunnel.recordJoinedVoice(baseKey(voiceNet.base))) {
    reportTelemetry('ux_invite_funnel', 'joined_voice')
  }
  sound(how)
  // Stepping away is not a place to come back to. Kept for the call's space, which may no longer be the one on screen.
  if (!isAfk(voiceRoom())) {
    kept.set(`rooftop.room.${voiceNet.base}`, id)
    recordRecentRoom(id)
  }
  // Looked elsewhere while the call was starting, or joined in the background from a text channel: keep what is on screen.
  if (!voiceAway() && !keepRead) {
    roomPeopleState.browseHall = false
    searchState.readRoom = null
  }
  if (!talksHere() && !voice.muted) voice.mute(true)
  liveEventsState.talkKnown = talksHere()
  if (voice.channel === id) maybePlayEntranceSound(id, autoMute)
  if (before && prevChannel !== id && room && voice.channel === id) {
    // No question asked before: said after, with the way back for eight seconds.
    const back = before
    // One way back at a time: the last call's.
    for (const old of document.querySelectorAll('.switched-toast')) old.remove()
    showNoticeToast(t.talkingIn(callWhere()), 'info', { label: t.backTo(back.where), run: () => goBackTo(back.base, back.room) }, 8000)?.classList.add('switched-toast')
  }
  paint()
}

/** A call cut by the network, as it holds until the line comes back. */
let cutOff = false

interface RebootNoticeState {
  serverAt: number
  deadlineMs: number
  totalMs: number
  reconnecting: boolean
  spokenDigits: Set<number>
  timer: ReturnType<typeof setInterval> | null
}
let rebootNotice: RebootNoticeState | null = null

function clearRebootNotice(): void {
  if (rebootNotice?.timer) clearInterval(rebootNotice.timer)
  rebootNotice = null
  const bar = document.querySelector<HTMLElement>('#rebootbar')
  if (bar) {
    bar.hidden = true
    bar.replaceChildren()
  }
}

function paintRebootBanner(): void {
  const bar = document.querySelector<HTMLElement>('#rebootbar')
  if (!bar) return
  const cur = rebootNotice
  if (!cur) {
    bar.hidden = true
    return
  }
  const now = Date.now()
  if (now > cur.deadlineMs + 45_000) {
    clearRebootNotice()
    return
  }
  const remMs = Math.max(0, cur.deadlineMs - now)
  const remSec = Math.ceil(remMs / 1000)
  if (remMs <= 0 && !cur.reconnecting) {
    cur.reconnecting = true
  }
  if (!cur.reconnecting && remSec >= 1 && remSec <= 5 && !cur.spokenDigits.has(remSec)) {
    cur.spokenDigits.add(remSec)
  }
  const pct = cur.reconnecting ? 0 : Math.max(0, Math.min(100, (remMs / Math.max(1000, cur.totalMs)) * 100))
  bar.hidden = false
  let left = bar.querySelector<HTMLElement>('.rbb-left')
  let titleEl = bar.querySelector<HTMLElement>('.rbb-title')
  let subEl = bar.querySelector<HTMLElement>('.rbb-sub')
  let pillEl = bar.querySelector<HTMLElement>('.rbb-pill')
  let fillEl = bar.querySelector<HTMLElement>('.rbb-prog > i')
  if (!left || !titleEl || !subEl || !pillEl || !fillEl) {
    left = make('div', 'rbb-left')
    const ico = make('span', 'rbb-ico')
    ico.innerHTML = icon('refresh-cw')
    const copy = make('div', 'rbb-copy')
    titleEl = make('b', 'rbb-title')
    subEl = make('small', 'rbb-sub')
    copy.append(titleEl, subEl)
    left.append(ico, copy)
    pillEl = make('span', 'rbb-pill')
    const prog = make('div', 'rbb-prog')
    fillEl = make('i', '')
    prog.append(fillEl)
    bar.replaceChildren(left, pillEl, prog)
  }
  if (cur.reconnecting) {
    titleEl.textContent = tr('Serveur Rooftop en cours de redémarrage…', 'Rooftop server is restarting…')
    subEl.textContent = tr('Mise à jour en cours · reconnexion automatique', 'Update in progress · automatic reconnect')
    pillEl.textContent = tr('Reconnexion…', 'Reconnecting…')
  } else {
    titleEl.textContent = tr(`Mise à jour du serveur Rooftop dans ${remSec} s`, `Rooftop server update in ${remSec} s`)
    subEl.textContent = tr('Courte coupure prévue · reconnexion automatique', 'Brief planned restart · automatic reconnect')
    pillEl.textContent = `${remSec} s`
  }
  fillEl.style.width = `${pct.toFixed(1)}%`
}

export function startRebootCountdown(info: { at: number; seconds: number; reason?: string }): void {
  const serverAt = Number(info.at) || Date.now()
  if (rebootNotice && Math.abs(rebootNotice.serverAt - serverAt) < 4000) return
  if (rebootNotice?.timer) clearInterval(rebootNotice.timer)
  const secs = Math.max(1, Math.min(60, Math.round(Number(info.seconds) || 10)))
  const totalMs = secs * 1000
  rebootNotice = {
    serverAt,
    deadlineMs: Date.now() + totalMs,
    totalMs,
    reconnecting: false,
    spokenDigits: new Set<number>(),
    timer: setInterval(paintRebootBanner, 150),
  }
  paintRebootBanner()
}

export function finishRebootIfActive(): boolean {
  const cur = rebootNotice
  if (!cur) return false
  if (!cur.reconnecting && Date.now() < cur.deadlineMs - 2000) return false
  clearRebootNotice()
  showNoticeToast(tr('Serveur Rooftop de retour en ligne !', 'Rooftop server is back online!'), 'info', undefined, 4500)
  return true
}

// The call's connection says it: the space on screen may be another one (E11).
// When LiveKit media stays live across a decoupled server restart, keep the signaling reconnect 100% silent.
voiceNet.onStatus((status) => {
  if (status === 'offline' && voice.channel && !cutOff) {
    cutOff = true
    if (rebootNotice) { rebootNotice.reconnecting = true; paintRebootBanner() }
    else if (!voice.mediaLive) sound('cut')
  }
  if (status === 'online' && cutOff) {
    cutOff = false
    if (!finishRebootIfActive() && !voice.mediaLive) sound('back')
  }
})
voiceNet.on((message) => {
  if (message.t === 'server_reboot') startRebootCountdown(message)
  if (!voiceAway()) return
  if (message.t === 'sanction') handleSanctionEvent(message, true)
})
net.on((message) => {
  if (message.t === 'welcome' && message.upload && net.base) {
    feedTokensByBase.set(baseKey(net.base), message.upload)
    onHostingTokenReady()
    void refreshHomeFeed()
  }
  if (message.t === 'welcome' || message.t === 'info') syncFeatureControls()
  if (message.t === 'welcome') {
    consumePendingSpaceAction()
    if (net.base && inviteFunnel.recordJoinedServer(baseKey(net.base))) {
      reportTelemetry('ux_invite_funnel', 'joined_server')
    }
  }
  if (message.t === 'info') {
    if (net.base) {
      inviteServerFacts.set(net.base, { at: Date.now(), info: message.info })
      refreshInviteCards()
    }
    serverSettings.onInfo()
  }
  if (message.t === 'invite') serverSettings.onInvite()
  if (message.t === 'error') serverSettings.onError(message.code)
})
net.onStatus((status) => {
  if ((status === 'offline' || status === 'idle' || status === 'refused') && net.base) {
    feedTokensByBase.delete(baseKey(net.base))
  }
  if (status === 'offline' && rebootNotice) {
    rebootNotice.reconnecting = true
    paintRebootBanner()
  }
  if (status === 'offline') serverSettings.onOffline()
  if (status === 'online') {
    finishRebootIfActive()
    friendsProfileState.lastSyncedServerProfileSig = ''
    void welcomed()
    syncActiveProfileToServer()
    consumePendingSpaceAction()
  }
  if (status === 'refused') {
    navigationState.pendingHubRejoinUntil = 0
    clearPendingSpaceAction()
    const reason = net.refusal ?? 'identity'
    if (reason === 'gone') {
      const goneBase = net.base
      serverSettings.closeAll()
      if (voice.channel && voiceNet.current === net.current) voice.leave()
      spacePool.drop(net.current)
      clearPeople()
      navigationState.door = null
      navigationState.note = ''
      showNoticeToast(tr('Ce serveur a été supprimé.', 'This server has been deleted.'), 'info')
      shell.openHome(false)
      toHome(goneBase)
      paint()
      return
    }
    const refusedBase = net.base
    const refusedSlug = spaceSlug(addresses.front, refusedBase)
    const intentionalLeave = reason === 'left' || (
      reason === 'removed' && (
        isLeavingSpace(refusedSlug)
        || (refusedSlug === 'hub' && (home.hubLeft || kept.get('rooftop.hubLeft') === '1'))
      )
    )
    if (intentionalLeave) {
      const wasInteractiveView = !shell.isHomeOpen() && !isLeavingSpace(refusedSlug)
      if (refusedSlug === 'hub') {
        home.markHubLeft()
        kept.set('rooftop.hubLeft', '1')
      }
      if (refusedBase && kept.get('rooftop.current') && baseKey(kept.get('rooftop.current')) === baseKey(refusedBase)) {
        kept.set('rooftop.current', '')
      }
      serverSettings.closeAll()
      if (voice.channel && voiceNet.current === net.current) voice.leave()
      net.disconnect()
      if (refusedBase) spacePool.remove(refusedBase)
      clearPeople()
      navigationState.door = null
      navigationState.note = ''
      if (!shell.isHomeOpen()) shell.openHome(false)
      if (wasInteractiveView) {
        showNoticeToast(
          refusedSlug === 'hub'
            ? tr('Tu as quitté Rooftop. Tu peux le rejoindre depuis « + Ajouter un serveur ».', 'You left Rooftop. You can rejoin anytime from "+ Add a server".')
            : tr('Tu as quitté ce serveur.', 'You left this server.'),
          'info',
        )
      }
      paint()
      return
    }
    if (reason === 'banned') playSanctionSound('ban')
    else if (reason === 'removed') playSanctionSound('kick')
    else if (navigationState.joined) sound('cut')
    navigationState.note = t.refused[reason] ?? t.down
    if (reason === 'password') navigationState.door = 'password'
    else if (reason === 'name') navigationState.door = 'name'
    else if (reason === 'identity' && !accountState.account.signedIn) {
      kept.set('rooftop.guest', '')
      accountState.inside = false
      setLogin(true)
      navigationState.note = ''
      navigationState.door = 'account'
      void findShared()
    }
    // Refused here: said on the door, not asked again in a loop.
    else navigationState.door = 'none'
    clearPeople()
  }
  if (status === 'offline' && navigationState.door === 'connecting') navigationState.note = t.cantReach
  paint()
})
