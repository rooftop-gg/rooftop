/** Friends online, their notes, wizz shakes and the system notifications that open things. */
import { baseKey } from '../../spaces'
import { play as sound, soundActiveChatOn, soundsOn, soundCategoryOn } from '../../runtime/sounds'
import { isImageType, gifIn, extractInvites, inviteTargetName } from '../../../../shared/protocol'
import { type Note, isGroupId, pseudoIn } from '../../../../shared/home'
import { SOUNDS_MAX } from '../../../../shared/soundbox'
import { pings } from '../../../../shared/mentions'
import { BANNER_DEFAULT, bannerColor } from '../../../../shared/banners'
import { spaceBase } from '../../../../shared/spaces'
import { DEFAULT_PROFILE_ID } from '../../../../shared/profiles'
import { shouldNotifyFriendVoice } from '../../../../shared/friend-voice-notify'
import { t } from '../../words'
import { win } from '../../scene'
import { $, addresses, kept, make, net, norm, rooftop, spacePool, viewer, voice, voiceNet } from '../core'
import { shell } from '../shell'
import {
  accountState, blockFailed, isBlocked, boardMode, cancelDeferredHubBoot, closeDm, closeSpaces, conversation, conversationsState, dismissFriendVoiceToast, ensureFrontInfo, enter, erasure, feedbackUi, finishRebootIfActive,
  dmDockArrive, dmDockShows, friendOnlineTold, friendsState, goToRoom, hearSound, home, inboxState, inviteScope, isAlertsSilenced, isLeavingSpace, isStreamerMode, leaveScreen,
  knownBase, leaveNothing, lineRefused, liveEventsState, lookingChanged, discoverPanel, lootPanel, maybeOpenFirstLaunchChoice,
  myMentionAliases, myName, navigationState, noteAsMessage, notesOpen, NOTIFY_TEXT, notifyCallsOn, notifyDmOn, notifyFriendVoiceOn, notifyFriendsOn,
  notifyMentionsOn, online, ONLINE_COOLDOWN, ONLINE_RECONNECT_QUIET, openDm, openRoomChat, openSettingsAt, paint, paintSoon, paintBoard,
  paintSettings, pendingSoundAddAt, playSanctionSound, presenceState, prewarmRecentSpaces, PROFILE_BANNER,
  receiveCallSound, refreshHomeFeed, reportTelemetry, resolvePendingFriendLink, resolveRouteDm, roomModalState, roomPeopleState, scheduleRefreshHomeFeed,
  setNotes, setPrefs, setTab, settingsControlsState, shared, showFriendVoiceToast, showNoticeToast, showOnlineToast,
  sizeBars, soundboxState, soundEmoji, startRebootCountdown, syncActiveProfileToServer, syncFriendsKnown,
  syncFromHomeAvatar, syncRoomPrefsFromHome, syncRoute, syncSendButton, syncSpaceOrderFromHome, tagsAway, tellSystem, toHome, told, tr,
  WEB_ONBOARD_CHOICE_DONE_KEY,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const friendEventsState = {} as {
  liveScope: string
  screensKnown: Set<string>
}

function friendsOnline(): void {
  const nowMs = Date.now()
  if (!home.connected) {
    if (liveEventsState.wasHomeConnected) {
      liveEventsState.wasHomeConnected = false
      // Suppress "just came online" alerts for friends who were already online before this drop.
      for (const id of liveEventsState.onlineKnown ?? []) friendOnlineTold.set(id, nowMs)
      liveEventsState.onlineKnown = null
      liveEventsState.friendRoomsKnown = null
    }
    return
  }
  if (home.me && liveEventsState.lastHomeMe && home.me !== liveEventsState.lastHomeMe) {
    friendOnlineTold.clear()
    liveEventsState.hadHomeBaseline = false
    liveEventsState.homeReconnectQuietUntil = 0
    liveEventsState.onlineKnown = null
    liveEventsState.friendRoomsKnown = null
    liveEventsState.friendVoiceLastToldAt = 0
  }
  if (home.me) liveEventsState.lastHomeMe = home.me
  if (!liveEventsState.wasHomeConnected) {
    liveEventsState.wasHomeConnected = true
    if (liveEventsState.hadHomeBaseline) liveEventsState.homeReconnectQuietUntil = nowMs + ONLINE_RECONNECT_QUIET
  }
  const now = new Set([...home.friends.values()].filter((one) => one.online).map((one) => one.id))
  const nextRooms = new Map<string, string | null>()
  for (const person of home.friends.values()) {
    nextRooms.set(person.id, person.online && person.where?.roomId && person.where.room ? person.where.roomId : null)
  }
  // First snapshot after connecting establishes baseline without firing startup bursts.
  if (!liveEventsState.onlineKnown || !liveEventsState.friendRoomsKnown) {
    liveEventsState.onlineKnown = now
    liveEventsState.friendRoomsKnown = nextRooms
    liveEventsState.hadHomeBaseline = true
    return
  }
  let soundPlayed = false
  let anyVoiceChanged = false
  for (const [id, roomId] of nextRooms) {
    if ((liveEventsState.friendRoomsKnown.get(id) ?? null) !== roomId) { anyVoiceChanged = true; break }
  }
  if (!anyVoiceChanged) {
    for (const [id, prevRoom] of liveEventsState.friendRoomsKnown) {
      if (prevRoom && !nextRooms.has(id)) { anyVoiceChanged = true; break }
    }
  }
  if (anyVoiceChanged) scheduleRefreshHomeFeed(400)
  if (!isAlertsSilenced()) {
    const quietReconnect = nowMs < liveEventsState.homeReconnectQuietUntil
    for (const person of home.friends.values()) {
      if (person.official) continue
      if (person.online && !liveEventsState.onlineKnown.has(person.id)) {
        const last = friendOnlineTold.get(person.id) ?? 0
        if (!quietReconnect && nowMs - last > ONLINE_COOLDOWN) {
          friendOnlineTold.set(person.id, nowMs)
          let cue = false
          if (!soundPlayed && nowMs - liveEventsState.onlineHeard > 4000) { liveEventsState.onlineHeard = nowMs; soundPlayed = true; cue = sound('online') }
          if (notifyFriendsOn()) {
            showOnlineToast(person)
            void tellSystem(`online:${person.id}`, person, t.friendCameOnline, cue)
          }
        }
      }
      const prevRoomId = liveEventsState.friendRoomsKnown.get(person.id) ?? null
      const roomId = nextRooms.get(person.id) ?? null
      if (prevRoomId && !roomId) dismissFriendVoiceToast(person.id)
      if (shouldNotifyFriendVoice({
        enabled: notifyFriendVoiceOn(),
        silenced: isAlertsSilenced(),
        quietReconnect,
        selfInVoice: Boolean(voice.channel || voice.call),
        isOfficial: Boolean(person.official),
        isMutedFriend: home.isDmMuted(person.id),
        prevRoomId,
        nextRoomId: roomId,
        roomName: person.where?.room,
        base: person.where?.base,
        nowMs,
        lastNotifiedAt: liveEventsState.friendVoiceLastToldAt ?? 0,
      }) && roomId && person.where?.base && person.where.room) {
        liveEventsState.friendVoiceLastToldAt = nowMs
        reportTelemetry('feat_friend_voice_notify', 'shown')
        showFriendVoiceToast(person, person.where.base, roomId, person.where.room)
        void tellSystem(`friendvoice:${person.id}|${person.where.base}|${roomId}`, person, t.friendJoinedVoice(person.where.room), false)
      }
    }
  }
  liveEventsState.onlineKnown = now
  liveEventsState.friendRoomsKnown = nextRooms
}
let lastKnownHubLeft: boolean | null = null
const isHubRejoinPending = (): boolean => (navigationState.pendingHubRejoinUntil ?? 0) > Date.now()
function syncHubLeftState(fromServer = false): void {
  if (!home.connected) { lastKnownHubLeft = null; return }
  const nowLeft = home.hubLeft
  // Clear the in-flight rejoin guard ONLY when the Home server itself confirms `hubLeft=false`,
  // never on optimistic local `home.clearHubLeft()` calls.
  if (fromServer && !nowLeft) navigationState.pendingHubRejoinUntil = 0
  if (nowLeft && isHubRejoinPending()) return
  if (!fromServer && lastKnownHubLeft === nowLeft) return
  lastKnownHubLeft = nowLeft
  kept.set('rooftop.hubLeft', nowLeft ? '1' : '')
  if (!nowLeft || !shared) return
  if (kept.get('rooftop.current') && baseKey(kept.get('rooftop.current')) === baseKey(shared)) kept.set('rooftop.current', '')
  // Check voice and Hub view BEFORE removing Hub from the pool so cleanup never gets skipped,
  // including when the Hub socket is offline or refused after sleep/network loss.
  // Checking `net.status !== 'idle'` prevents already-disconnected idle Hub state from re-running cleanup on later frames.
  if (voice.channel && baseKey(voiceNet.base) === baseKey(shared)) voice.leave()
  const wasOnHub = Boolean(net.base) && baseKey(net.base) === baseKey(shared) && net.status !== 'idle'
  if (wasOnHub) {
    const wasInteractiveHubView = !shell.isHomeOpen() && !isLeavingSpace('hub')
    leaveScreen()
    if (wasInteractiveHubView) {
      showNoticeToast(
        tr('Tu as quitté Rooftop. Tu peux le rejoindre depuis « + Ajouter un serveur ».', 'You left Rooftop. You can rejoin anytime from "+ Add a server".'),
        'info',
      )
    }
  }
  spacePool.remove(shared)
}
/** Whose list was last said, and what was on it. */
let lastList: { me: string; slugs: string[] } = { me: '', slugs: [] }
/**
 * A server gone from the list, left from another device say: its kept connection closes, or coming back by itself it would
 * make one a member again. Only what this hub's list had and has no more: never a server hosted elsewhere, nor a regional
 * one (its card may be missing for a moment), nor one whose connection holds on screen or in a call; the hub has its own way.
 */
function closeGoneSpaces(): void {
  const slugs = home.spaces.map((one) => one.slug)
  const gone = lastList.me === home.me ? lastList.slugs.filter((slug) => slug !== 'hub' && !slug.includes('.') && !slugs.includes(slug)) : []
  lastList = { me: home.me, slugs }
  for (const slug of gone) {
    const base = spaceBase(addresses.front, slug)
    const held = spacePool.find(base)
    if (!held || (held === net.current && held.status === 'online') || (held === voiceNet.current && voice.channel)) continue
    if (held === net.current) {
      if (baseKey(kept.get('rooftop.current') ?? '') === baseKey(base)) kept.set('rooftop.current', '')
      leaveScreen()
    }
    spacePool.remove(base)
  }
}
home.onSpaces(() => { closeGoneSpaces(); syncHubLeftState(true); syncSpaceOrderFromHome() })
home.onDmStart(id => openDm(id))
home.onChange((fromServer) => {
  if (home.connected) ensureFrontInfo()
  syncHubLeftState(false)
  if (presenceState.autoAwayActive && (home.manualStatus !== 'online' || home.status === 'online')) presenceState.autoAwayActive = false
  friendsOnline()
  // Read here or on another device, answered, withdrawn, or gone offline: the system stops saying it.
  for (const key of told) {
    const id = key.slice(key.indexOf(':') + 1)
    if (key.startsWith('dm:')
      ? home.friends.get(id)?.unread
      : key.startsWith('ask:')
        ? home.asks.has(id)
        : key.startsWith('online:')
          ? !!home.friends.get(id)?.online
          : key.startsWith('friendvoice:')
            ? !!home.friends.get(id.split('|')[0]!)?.where?.roomId
            : true) continue
    told.delete(key)
    void rooftop.unnotify(key)
  }
  // The pseudo typed went through: the field has done its job.
  if (friendsState.friendTyped && [...home.asked.values(), ...home.friends.values()].some((one) => norm(one.name) === norm(friendsState.friendTyped))) { friendsState.friendTyped = ''; friendsState.friendNote = ''; friendsState.addOpen = false; roomModalState.cbAddFriendOpen = false }
  if (fromServer) paintSoon()
  else paint()
  if (inboxState.tab === 'settings' && !document.activeElement?.closest('#settings input, #settings textarea')) paintSettings({ preserveDom: true })
})
/**
 * The last line of each conversation, kept on this computer: the Friends list shows it, and sorts by it, before the
 * conversation's history is asked for.
 */
interface LastNote { at: number; from: string; text: string }
const LAST_NOTES = (): string => `rooftop.lastNotes.${home.me}`
export const readLastNotes = (): Record<string, LastNote> => { try { return JSON.parse(kept.get(LAST_NOTES()) || '{}') as Record<string, LastNote> } catch { return {} } }
const lastLineOf = (said: Note | undefined): LastNote | null => {
  if (!said || said.wizz || said.call || said.heard || said.pin) return null
  if (said.e2ee) return { at: said.at, from: said.from, text: tr('🔒 Message chiffré', '🔒 Encrypted message') }
  const text = said.text || (said.files?.length ? t.notifyPicture : '')
  return text ? { at: said.at, from: said.from, text } : null
}
/** The last line with a friend: what this session heard, else what this computer kept. */
export function lastNoteWith(id: string, keptLines: Record<string, LastNote>): LastNote | null {
  const heard = lastLineOf(home.talk(id).notes.at(-1))
  const keptLine = keptLines[id] ?? null
  if (!heard || (keptLine && keptLine.at >= heard.at)) return keptLine
  // A history asked for brings a line newer than the one kept: kept in its place.
  if (home.me) { keptLines[id] = heard; kept.set(LAST_NOTES(), JSON.stringify(keptLines)) }
  return heard
}
function keepLastNote(other: string, said: Note): void {
  const line = lastLineOf(said)
  if (!line || !home.me) return
  const all = readLastNotes()
  if ((all[other]?.at ?? 0) > line.at) return
  all[other] = line
  kept.set(LAST_NOTES(), JSON.stringify(all))
}
home.onNote((other, rawSaid) => {
  const groupDm = isGroupId(other)
  if (!groupDm) keepLastNote(other, rawSaid)
  const dec = rawSaid.e2ee ? noteAsMessage(other)(rawSaid) : null
  const said: Note = dec ? { ...rawSaid, text: dec.text, ...(dec.files ? { files: dec.files } : {}) } : rawSaid
  // A wizz says itself, by its shake; a call, by its ring; a sound played to a call, in the call; a pin notifies no one.
  if (said.from === home.me || said.wizz || said.call || said.heard || said.pin) return
  if (home.isDmMuted(other)) return
  const open = (conversation() === other || dmDockShows(other)) && document.hasFocus()
  const grp = groupDm ? home.groups.get(other) : undefined
  const groupNames = grp ? [...grp.people.map((m) => m.name), ...myMentionAliases()] : []
  const groupTagged = groupDm && pings({ text: said.text, ...(said.reply ? { reply: said.reply } : {}) }, home.me, myName(), groupNames, { aliases: myMentionAliases(), allowHere: true, allowEveryone: true })
  // A sound plays as it arrives where it is read, as MSN's did; elsewhere it is a message like another. Busy silences both.
  let cuePlayed = false
  if (!isAlertsSilenced()) {
    if (said.sound && conversation() === other) { hearSound(said.sound, said.from); cuePlayed = true }
    else if (groupTagged && (!open || soundActiveChatOn())) { cuePlayed = sound('mention') }
    else if ((!open || soundActiveChatOn()) && Date.now() - liveEventsState.dmHeard >= 1200) { liveEventsState.dmHeard = Date.now(); cuePlayed = sound('message') }
  }
  const from = groupDm ? undefined : home.friends.get(other)
  const sender = groupDm ? grp?.people.find((m) => m.id === said.from) : from
  const attachLabel = said.files?.length && said.files.every((one) => !isImageType(one.type)) ? t.notifyFile : t.notifyPicture
  const parsedInvite = said.sound || gifIn(said.text) ? null : extractInvites(said.text, inviteScope())
  const inviteWords = parsedInvite?.invites.length
    ? (parsedInvite.text || (parsedInvite.invites[0]!.kind === 'friend' ? t.notifyInviteCard : t.notifyInviteTo(inviteTargetName(parsedInvite.invites[0]!))))
    : ''
  const words = kept.get(NOTIFY_TEXT) === '0' ? (groupTagged ? t.notifyTagged : t.notifyWrote) : said.sound ? `${soundEmoji(said.sound)} ${t.notifySound}` : gifIn(said.text) ? t.notifyGif : inviteWords || said.text || attachLabel
  const senderName = said.persona?.name?.trim() || sender?.name || (groupDm ? (grp?.name || tr('Groupe', 'Group')) : '')
  const senderAvatar = said.persona?.avatar || sender?.avatar
  // In the app, the conversation's bubble says it (chat/dm-dock.ts): one signal, not a card as well.
  // Open in Messages already, it needs no bubble, even with the app in the background.
  const quiet = isAlertsSilenced() || isStreamerMode()
  const shownHere = conversation() === other
  // Someone blocked says nothing here, not even in a group we share: no bubble, no first line.
  const blockedAuthor = home.blocked.has(said.from)
  if (groupDm && !open && !shownHere && !blockedAuthor && ((groupTagged && notifyMentionsOn()) || (!groupTagged && notifyDmOn()))) dmDockArrive(other, `${senderName}: ${words}`, quiet)
  else if (from && !open && !shownHere && !blockedAuthor && notifyDmOn()) dmDockArrive(other, words, quiet)
  if (from && notifyDmOn()) void tellSystem(`dm:${other}`, { name: senderName || from.name, ...(senderAvatar ? { avatar: senderAvatar } : {}) }, words, cuePlayed)
  else if (groupDm && grp && ((groupTagged && notifyMentionsOn()) || (!groupTagged && notifyDmOn()))) {
    void tellSystem(`dm:${other}`, { name: `${senderName} · ${grp.name}`, ...(senderAvatar ? { avatar: senderAvatar } : {}) }, words, cuePlayed)
  }
})
home.onAsk((person) => { const cue = !isAlertsSilenced() ? sound('message') : false; if (notifyFriendsOn()) void tellSystem(`ask:${person.id}`, person, t.notifyAsks, cue) })
/** The window shakes, as a wizz does; with less motion asked, only its sound says it. */
export function shake(): void {
  if (isStreamerMode()) return
  sound('wizz')
  win.classList.remove('wizz')
  void win.offsetWidth
  win.classList.add('wizz')
  setTimeout(() => win.classList.remove('wizz'), 700)
}
export const WIZZ_REST = 10_000
home.onWizz((other) => {
  if (isAlertsSilenced() || isStreamerMode() || home.isDmMuted(other)) return
  const friend = home.friends.get(other)
  if (!friend) return
  shake()
  if (notifyCallsOn()) void tellSystem(`dm:${other}`, friend, t.wizzed, soundsOn() && soundCategoryOn('wizz'))
})
home.onSound((other, from, played) => {
  if (voice.call === other && from !== home.me) receiveCallSound(from, played, true)
})
home.onSoundUi((other, from, played) => {
  if (voice.call === other && from !== home.me) receiveCallSound(from, played, false)
})
home.onAccepted((person) => { const cue = !isAlertsSilenced() ? sound('message') : false; if (notifyFriendsOn()) void tellSystem(`friend:${person.id}`, person, t.notifyAccepted, cue) })
function clearOverlaysForNotify(keepPrefs = false): void {
  if (viewer.shown) viewer.close()
  if (feedbackUi.isOpen) feedbackUi.close()
  discoverPanel.close()
  lootPanel.close()
  if (notesOpen) setNotes(false)
  if (!keepPrefs && settingsControlsState.prefs) setPrefs(false)
}

const PENDING_NOTIFY_TTL_MS = 120_000
const queuePendingNotify = (key: string): void => {
  accountState.pendingNotifyKey = key
  accountState.pendingNotifyAt = Date.now()
  accountState.pendingNotifyAccount = home.me || null
}
export const clearPendingNotify = (): void => {
  accountState.pendingNotifyKey = null
  accountState.pendingNotifyAt = 0
  accountState.pendingNotifyAccount = null
}

/**
 * Route an OS / push notification tap to its exact conversation, room, or screen.
 * Returns `false` when auth or home state is not ready yet so the caller keeps it queued until login/welcome.
 */
export function openNotificationKey(key: string): boolean {
  told.delete(key)
  if (!key) return true
  // Any newer tap supersedes an older queued notification.
  clearPendingNotify()
  if (!accountState.inside) {
    queuePendingNotify(key)
    return false
  }
  clearOverlaysForNotify(key === 'test')
  if (key === 'update') { setNotes(true); return true }
  if (key === 'test') {
    shell.closeHome()
    openSettingsAt('notifications')
    return true
  }
  if (key === 'fallback') {
    shell.closeHome()
    conversationsState.dmWith = null
    setTab('friends')
    paint()
    return true
  }
  if (key.startsWith('room:')) {
    const rest = key.slice('room:'.length)
    const sep = rest.indexOf(':')
    const roomId = sep > 0 ? rest.slice(0, sep) : rest
    const rawBase = sep > 0 ? rest.slice(sep + 1) : ''
    const base = rawBase
      ? (knownBase(rawBase) || (/^https?:\/\//i.test(rawBase) ? rawBase : ''))
      : (shared || net.base)
    if (!base) {
      if (!home.live) queuePendingNotify(key)
      return false
    }
    if (roomId) {
      conversationsState.dmWith = null
      shell.closeHome()
      if (inboxState.tab !== 'community') setTab('community')
      openRoomChat(base, roomId)
    }
    return true
  }
  if (key.startsWith('friendvoice:')) {
    const [friendId, rawBase, roomId] = key.slice('friendvoice:'.length).split('|')
    const base = rawBase ? (knownBase(rawBase) || (/^https?:\/\//i.test(rawBase) ? rawBase : '')) : ''
    if (!base) {
      if (!home.live) queuePendingNotify(key)
      return false
    }
    if (roomId) {
      if (friendId) dismissFriendVoiceToast(friendId)
      reportTelemetry('feat_friend_voice_notify', 'opened')
      conversationsState.dmWith = null
      roomPeopleState.browseHall = false
      shell.closeHome()
      if (inboxState.tab !== 'community') setTab('community')
      goToRoom(base, roomId, { fromInvite: true })
    }
    return true
  }
  // A tag on a server (or room): always close Home, unfold chat, and open the room even after cold start.
  if (key.startsWith('tag:')) {
    const [, channel, , ...rest] = key.split(':')
    const rawBase = rest.join(':')
    const base = rawBase
      ? (knownBase(rawBase) || (/^https?:\/\//i.test(rawBase) ? rawBase : ''))
      : (shared || net.base)
    if (!base) {
      if (!home.live) queuePendingNotify(key)
      return false
    }
    const targetRoom = tagsAway.get(base)?.roomId || channel
    if (targetRoom) openRoomChat(base, targetRoom)
    else { shell.closeHome(); enter(base) }
    return true
  }
  // A tag: its room's text, on the community.
  if (key.startsWith('at:')) {
    const channel = key.split(':')[1]
    const base = net.base || shared
    if (!base) {
      if (!home.live) queuePendingNotify(key)
      return false
    }
    if (channel) openRoomChat(base, channel)
    return true
  }
  if (key.startsWith('ask:')) {
    shell.closeHome()
    conversationsState.dmWith = null
    setTab('friends')
    paint()
    return true
  }
  let id = key.slice(key.indexOf(':') + 1)
  if (key.startsWith('call:') && id.includes('|')) {
    const meId = home.me
    id = id.split('|').find((part) => part && part !== meId) ?? id
  }
  if (id) {
    if (home.friends.has(id) || home.groups.has(id) || home.dmRequests.some((r) => r.from === id)) {
      shell.closeHome()
      openDm(id)
      return true
    }
    if (!home.live) {
      queuePendingNotify(key)
      return false
    }
  }
  shell.closeHome()
  conversationsState.dmWith = null
  setTab('friends')
  paint()
  return true
}
rooftop.onNotifyOpen((key) => {
  void openNotificationKey(key)
})
home.onGone((id, kicked) => {
  if (voice.call === id) voice.leave()
  if (conversationsState.dmWith === id) closeDm()
  if (kicked) {
    playSanctionSound('kick')
    showNoticeToast(t.groupKickedToast)
  }
})
home.onBlockRefused(blockFailed)
// A blocked person's voice is never played, in a call (their account) or a room (their place in it), blocked from another device too.
voice.silence((id) => home.blocked.has(id) || isBlocked(voiceNet.members.get(id)))
home.onChange(() => voice.silenceAgain())
voiceNet.onChange(() => voice.silenceAgain())
home.onError((code) => {
  if (soundboxState.pendingSoundAdd && Date.now() - pendingSoundAddAt > 10_000) soundboxState.pendingSoundAdd = null
  if (code === 'sound_limit' || (soundboxState.pendingSoundAdd && code === 'bad')) {
    soundboxState.pendingSoundAdd = null
    const msg = code === 'sound_limit' ? t.soundMaxReached(SOUNDS_MAX) : t.soundUploadFailed
    soundboxState.boardNote = msg
    if (boardMode === 'sound') { $('#boardbody').dataset.shown = ''; paintBoard() }
    showNoticeToast(msg, 'warn')
    return
  }
  if (lineRefused('dm', code)) return
  if (code === 'request_pending') {
    showNoticeToast(tr('Demande déjà envoyée : attends que la personne accepte.', 'Request already sent: wait for them to accept.'), 'warn')
    return
  }
  if (code === 'request_text_only') {
    showNoticeToast(tr('Une demande de message ne peut contenir que du texte (sans lien ni fichier).', 'Message requests allow plain text only (no links or attachments).'), 'warn')
    return
  }
  if (code === 'request_too_new') {
    showNoticeToast(tr('Les nouveaux comptes doivent attendre 48 h avant d\'envoyer une demande de message.', 'New accounts must wait 48 hours before sending message requests.'), 'warn')
    return
  }
  // Unrelated Home WS errors (rate-limit bursts on reconnect, soundbox cooldowns, re-ring cooldowns, etc.)
  // must never pop open the Add Friend box or display the daily friend-request limit banner.
  const isFriendAddError = code === 'nobody' || code === 'self' || code === 'unsure'
    || (code === 'slow' && (home.hasPendingAdd || !!friendsState.friendFromCard))
  if (!isFriendAddError) return
  home.clearPendingAdd()
  const guest = code === 'nobody' ? [...net.members.values()].find((one) => !one.player && norm(one.name) === norm(pseudoIn(friendsState.friendTyped))) : undefined
  friendsState.friendNote = guest ? t.friendGuest(guest.name) : code === 'nobody' ? t.friendNobody(pseudoIn(friendsState.friendTyped)) : code === 'self' ? t.friendSelf : code === 'slow' ? t.friendSlow : code === 'unsure' ? t.friendUnsure : ''
  // Asked from someone's card, in a room: the answer belongs there, not on a list out of sight.
  if (friendsState.friendFromCard?.isConnected) {
    friendsState.friendFromCard.replaceWith(make('p', 'bad', friendsState.friendNote))
    friendsState.friendFromCard = null
    friendsState.friendNote = ''
    return
  }
  friendsState.friendFromCard = null
  friendsState.addOpen = true
  paint()
})
home.onWelcome(() => {
  cancelDeferredHubBoot()
  syncHubLeftState(true)
  syncSpaceOrderFromHome()
  // Replay cold-start friend profile links once friends/asks/asked are populated (never skips existing-friend check).
  if (accountState.inside && navigationState.befriend) {
    resolvePendingFriendLink(navigationState.befriend, { answered: navigationState.answered })
  }
  // Only finish deferred boot when no door prompt (befriend/linked/name/password) is waiting for user input.
  if (accountState.inside && !online() && !net.base && navigationState.door === null) {
    toHome()
  }
  finishRebootIfActive()
  soundboxState.pendingSoundAdd = null
  syncFriendsKnown()
  syncRoomPrefsFromHome()
  void syncFromHomeAvatar(home.avatarId)
  void refreshHomeFeed()
  prewarmRecentSpaces()
  // Persisted one-time migration: promote locally chosen card banner color once per device
  const defProf = home.profiles.find((p) => p.id === DEFAULT_PROFILE_ID)
  if (defProf) {
    const localBanner = kept.get(PROFILE_BANNER)
    const migrated = kept.get('rooftop.bannerMigrated') === '1'
    if (!migrated && localBanner && defProf.color === BANNER_DEFAULT && bannerColor(localBanner) !== BANNER_DEFAULT) {
      home.saveProfile({ id: DEFAULT_PROFILE_ID, color: bannerColor(localBanner) })
    } else if (defProf.color) {
      kept.set(PROFILE_BANNER, defProf.color)
    }
    if (!migrated) kept.set('rooftop.bannerMigrated', '1')
  }
  syncActiveProfileToServer()
  if (home.me && home.me !== navigationState.firstLaunchCheckedFor) {
    navigationState.firstLaunchCheckedFor = home.me
    navigationState.firstLaunchChecked = false
  }
  if (home.onboardedAt) kept.set(WEB_ONBOARD_CHOICE_DONE_KEY, '1')
  const openedChoice = maybeOpenFirstLaunchChoice()
  if (!openedChoice && shell.isHomeOpen()) shell.paint()
  lookingChanged()
  let handledPendingNotify = false
  if (accountState.pendingNotifyKey) {
    const pendingKey = accountState.pendingNotifyKey
    const pendingAccount = accountState.pendingNotifyAccount
    const fresh = Date.now() - accountState.pendingNotifyAt < PENDING_NOTIFY_TTL_MS
    const sameAccount = !pendingAccount || !home.me || pendingAccount === home.me
    clearPendingNotify()
    const userBusyElsewhere = settingsControlsState.prefs || discoverPanel.isOpen() || lootPanel.isOpen()
    if (fresh && sameAccount && !userBusyElsewhere) handledPendingNotify = openNotificationKey(pendingKey)
  }
  if (accountState.pendingRouteDm) {
    const plan = accountState.pendingRouteDm
    accountState.pendingRouteDm = null
    if (!handledPendingNotify && (shell.isHomeOpen() || inboxState.tab === 'friends') && !settingsControlsState.prefs) {
      const resolved = resolveRouteDm(plan)
      if (resolved) {
        accountState.routeApplying = true
        try { shell.closeHome(); openDm(resolved) } finally { accountState.routeApplying = false }
      }
      syncRoute('replace')
    }
  }
})
home.onAvatar((id) => { void syncFromHomeAvatar(id) })
export let appliedAgentDraft = ''
export function applyAgentDraft(id: string, announce = false): void {
  const d = home.draft(id)
  if (!d?.text || conversation() !== id) return
  const el = $<HTMLTextAreaElement>('#sayinput')
  if (el.value && el.value !== appliedAgentDraft) return
  el.value = d.text
  appliedAgentDraft = d.text
  sizeBars()
  syncSendButton()
  if (announce) showNoticeToast(t.agentDraftReady)
}
home.onDraft((draft) => {
  if (conversation() !== draft.with) return
  if (draft.text) {
    applyAgentDraft(draft.with, true)
  } else {
    const el = $<HTMLTextAreaElement>('#sayinput')
    if (appliedAgentDraft && el.value === appliedAgentDraft) {
      el.value = ''
      appliedAgentDraft = ''
      sizeBars()
      syncSendButton()
    }
  }
})
home.onRevoked(() => {
  // Deleting the account closes its sessions: no news, unless the deletion fails.
  if (erasure.on) erasure.revoked = true
  else leaveRevoked()
})
/** This session was closed from elsewhere: nothing stays, and the door says so. */
export function leaveRevoked(): void {
  clearPendingNotify()
  try { sessionStorage.setItem('rooftop.revoked', '1') } catch { /* ignore */ }
  if (voice.channel || voice.call) voice.leave()
  closeSpaces()
  net.disconnect()
  home.stop()
  void rooftop.account.signOut().finally(() => leaveNothing())
}
home.onServerReboot((info) => startRebootCountdown(info))
addEventListener('focus', () => paint())

/** Someone goes LIVE or ends their live in our voice room or call: everyone inside hears shareOn / shareOff,
 *  never re-fired on entering a room with an existing stream and never spammed during a window switch. */
friendEventsState.liveScope = ''
friendEventsState.screensKnown = new Set<string>()
