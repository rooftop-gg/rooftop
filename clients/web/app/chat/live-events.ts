/** What arrives live: tags, message toasts and the server's messages. */
import { baseKey } from '../../spaces'
import { spaceSlug } from '../../../../shared/spaces'
import { soundActiveChatOn, play as sound } from '../../runtime/sounds'
import { type ChannelRead, isImageType, VOICE_BITRATE_DEFAULT } from '../../../../shared/protocol'
import { isGroupId, type RoomNotifyMode, type Person, personStatus } from '../../../../shared/home'
import { stopAllSounds } from '../../runtime/soundbox'
import { pings } from '../../../../shared/mentions'
import { fromMachine } from '../../../../shared/webhooks'
import { icon } from '../../icons'
import { plainGlyphButton } from '../../buttons'
import { resetRolesSubmenuPending } from '../../roles-ui'
import { showRate } from '../../rate'
import { t } from '../../words'
import { win } from '../../scene'
import { $, addresses, kept, lastRoomCall, make, net, norm, rooftop, voice, voiceNet } from '../core'
import { shell } from '../shell'
import { resolveDeletedReadRoom } from '../shell/mobile-nav'
import { lineAuthor } from './line-author'
import {
  activeProfileForContext, boardMode, closeRoomModal, conversation, conversationsState, defaultAvatar,
  defaultRoomNotify, elsewhere, ensureServerAuditLogRequested, evictOldestTransientToast, passingToast, faceOf, goToRoom, handleSanctionEvent, home, inboxState, isAfk,
  isAlertsSilenced, isSoloInvited, isSpaceMuted, isStreamerMode, joiningState, joinRoom, knownBase, lineRefused, modLogOf, myRoom,
  navigationState, notesOpen, NOTIFY, NOTIFY_TEXT, notifyFace, notifyMentionsOn, notifyRoomOn, online, openDm,
  openRoomChat, paint, paintBoard, paintSoon, paintRolePreviewBanner, paintSettings, pausedIn,
  playSanctionSound, receiveCallSound, recordRecentRoom, renderRoomModal, reportError, reportTelemetry, reportsOf, reportWait, resetServerAuditLogRequest,
  scheduleRefreshHomeFeed,
  resolveAvatarUrl, rolesModal, roomActionsState, roomNotifyOf, roomPeopleState, rooms, roomStageState,
  searchState, sendInviteTo, serverAuditKey, serverSettings, setNotes, setPrefs, setTab, settingsControlsState, shake, shouldNotifyNow,
  showNoticeToast, sidebarState, SOLO_INVITE_TTL, soloInvited, soloInviteKey, soundScreens, staleHomeFeed, stamp, startRebootCountdown,
  statusDotClass, syncMicSuggestionToast, tagsAway, talksHere, textOf, told, tr,
  voiceRoom,
  webhooksOf,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const liveEventsState = {} as {
  talkKnown: boolean
  wasHomeConnected: boolean
  onlineKnown: Set<string> | null
  friendRoomsKnown: Map<string, string | null> | null
  hadHomeBaseline: boolean
  homeReconnectQuietUntil: number
  lastHomeMe: string
  onlineHeard: number
  dmHeard: number
  friendVoiceLastToldAt: number
}

// ---- tags: « @Name » in a room's text tells that person, wherever they are in the app

export const myName = (): string => net.members.get(net.me ?? '')?.name ?? ''
/** All local names belonging to the signed-in user (server name + non-colliding RP/alt profile names). */
export const myMentionAliases = (): string[] => {
  const otherCanonical = new Set<string>()
  for (const m of net.members.values()) {
    if (m.id !== net.me && m.name.trim()) otherCanonical.add(fold(m.name.trim()))
  }
  const out: string[] = []
  const seen = new Set<string>()
  const push = (raw: string | undefined, checkCollision: boolean): void => {
    const clean = raw?.trim()
    if (!clean) return
    const key = fold(clean)
    if (checkCollision && otherCanonical.has(key)) return
    if (seen.has(key)) return
    seen.add(key)
    out.push(clean)
  }
  push(myName(), false)
  push(activeProfileForContext(false).name, true)
  push(activeProfileForContext(true).name, true)
  for (const p of home.profiles) push(p.name, true)
  return out
}
/** The names of the place (plus any active conversation/group participants) that a text can tag. */
export const placeNames = (conv: string | null = conversation()): string[] => {
  const out = [...net.members.values()].map((m) => m.name)
  if (conv && isGroupId(conv)) {
    const grp = home.groups.get(conv)
    if (grp) {
      for (const m of grp.people) out.push(m.name)
    }
  }
  for (const a of myMentionAliases()) out.push(a)
  return out
}
const isBroadTagAllowedForChannel = (channelId: string): boolean => {
  if (isGroupId(channelId) || !net.info?.open) return true
  const inVoice = Boolean(voice.channel && textOf(voiceRoom())?.channel?.id === channelId)
  return inVoice || searchState.shownChannel === channelId
}
export const messagePingsMe = (said: { author?: string; text: string; reply?: { author: string }; quiet?: true }, channelId: string, names: readonly string[] = placeNames()): boolean => {
  const meId = isGroupId(channelId) ? home.me : net.me
  if (said.author && (said.author === meId || said.author === net.me || said.author === home.me)) return false
  const broadOk = isBroadTagAllowedForChannel(channelId)
  return pings(said, meId, myName(), names, { aliases: myMentionAliases(), allowHere: broadOk, allowEveryone: broadOk })
}
export const fold = (text: string): string => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
/** How many lines tagged you in each text channel since you last read it. */
export const taggedIn = new Map<string, number>()
export const tagCount = (channel: string | undefined): number => (channel ? serverMark(channel)?.tagged ?? taggedIn.get(channel) ?? 0 : 0)
/** Where we stopped reading a text channel of the place we are on, as its server keeps it. */
export function serverMark(channel: string | undefined): ChannelRead | undefined {
  return channel && online() ? net.readOf(channel) : undefined
}
/** A text channel's room says how loud it is: all its lines, only the ones that tag you, or nothing at all. */
export function notifyOfChannel(channel: string): RoomNotifyMode {
  // The room whose own text it is; a room without one only lends the server's first text its setting by default.
  const all = rooms()
  const room = all.find((one) => { const text = textOf(one); return text.own && text.channel?.id === channel }) ?? all.find((one) => textOf(one).channel?.id === channel)
  if (online() && isSpaceMuted(spaceSlug(addresses.front, net.base))) return 'muted'
  return room ? roomNotifyOf(room.id) : defaultRoomNotify()
}
export function readTags(channel: string): void {
  const hadTag = taggedIn.delete(channel)
  const room = rooms().find((one) => textOf(one).channel?.id === channel)
  let cleared = false
  for (const key of [...told]) {
    if (
      key.startsWith(`at:${channel}:`)
      || key.startsWith(`tag:${channel}:`)
      || (room && key.startsWith(`room:${room.id}:`))
    ) {
      told.delete(key)
      void rooftop.unnotify(key)
      cleared = true
    }
  }
  if (room) {
    void rooftop.unnotify(`room:${room.id}:${net.base}`)
    void rooftop.unnotify(`tag:${channel}:${net.base}`)
  }
  if (hadTag || cleared) paint()
}
/** A line in a room: crisp sound cue (short burst cooldown) + OS notification when in « Tous » mode. */
let chatHeard = 0
liveEventsState.dmHeard = 0
const roomNotifAt = new Map<string, number>()
// The note after voice, asked by the server once one leaves a room (the place's connection) or a call (the front desk's).
// Closing the tab cannot wait for an answer: only signing out asks as one leaves (switchAccount).
net.on((message) => {
  if (message.t === 'rate_ask' && message.ctx === 'voice') {
    void showRate(message.ask, (answer) => {
      if (answer.t === 'rate' && answer.score <= 1) {
        const reasons = answer.reasons?.length ? answer.reasons.join(',') : 'none'
        reportError('call_rating_low', `ctx=room score=${answer.score} reasons=${reasons}`)
      }
      net.send(answer)
    })
  }
  if (message.t === 'emojis') {
    $('#boardbody').dataset.shown = ''
    if (boardMode === 'emoji') paintBoard()
    if (inboxState.tab === 'settings' && !document.activeElement?.closest('#settings input')) paintSettings()
  }
})
home.onRateAsk((ask, ctx) => {
  if (ctx === 'voice') {
    void showRate(ask, (answer) => {
      if (answer.t === 'rate' && answer.score <= 1) {
        const reasons = answer.reasons?.length ? answer.reasons.join(',') : 'none'
        reportError('call_rating_low', `ctx=dm score=${answer.score} reasons=${reasons}`)
      }
      home.rate(answer)
    })
  }
})
/** floating in-app message / @mention toast card on Web (clickable to jump straight to the room). */
export function showMessageToast(opts: { sender: string; roomName?: string; body: string; photo?: string; isMention: boolean; onOpen: () => void }): void {
  const stack = $('#toaststack')
  if (!stack || win.classList.contains('login') || isAlertsSilenced()) return
  evictOldestTransientToast(stack, 3)
  const card = make('div', `toast-card msg-toast${opts.isMention ? ' is-mention' : ''}`)
  card.setAttribute('role', 'status')
  const ava = make('span', 'msg-toast-ava')
  ava.style.backgroundImage = `url("${opts.photo || defaultAvatar(opts.sender)}")`
  if (opts.isMention) ava.append(make('i', 'msg-toast-at', '@'))
  const copy = make('div', 'msg-toast-copy')
  const headRow = make('div', 'msg-toast-head')
  headRow.append(make('b', '', opts.sender))
  if (opts.roomName) headRow.append(make('small', '', opts.roomName.startsWith('#') ? opts.roomName : `# ${opts.roomName}`))
  copy.append(headRow, make('span', 'msg-toast-body', opts.body))
  const { closeBtn, leave } = passingToast(card, opts.isMention ? 6500 : 4200)
  card.addEventListener('click', () => { leave(); opts.onOpen() })
  card.append(ava, copy, closeBtn)
  stack.append(card)
}

net.on((message) => {
  // A wizz says itself, by its shake; a sound, by being heard.
  if (message.t !== 'message' || message.message.author === net.me || message.message.wizz || message.message.sound || message.message.event || messagePingsMe(message.message, message.message.channel)) return
  const said = message.message
  const mode = notifyOfChannel(said.channel)
  if (mode === 'muted') return
  const inThisVoice = Boolean(voice.channel && textOf(voiceRoom())?.channel?.id === said.channel)
  const inThisRoom = inThisVoice || searchState.shownChannel === said.channel
  // On the shared Hub (default « @mentions »), still play crisp chat sound for the room you are actually in!
  if (mode !== 'all' && !inThisRoom) return
  const chatVisible = searchState.shownChannel === said.channel && !win.classList.contains('chat-closed') && !shell.isHomeOpen() && inboxState.tab === 'community'
  const activelyReading = chatVisible && document.hasFocus()
  // A webhook's card or a bot's line makes no sound: only a tag does (that path is the mentions' one, below).
  const machine = fromMachine(said)
  let cuePlayed = false
  if (!machine && (!activelyReading || soundActiveChatOn()) && !isAlertsSilenced() && Date.now() - chatHeard >= 1200) {
    chatHeard = Date.now()
    cuePlayed = sound('chat')
  }
  const room = rooms().find((one) => textOf(one).channel?.id === said.channel)
  const roomName = room?.name ?? net.channels.find((one) => one.id === said.channel)?.name ?? 'Rooftop'
  const roomId = room?.id ?? said.channel
  const author = net.members.get(said.author)
  const fallbackAttach = said.files?.length && said.files.every((one) => !isImageType(one.type)) ? t.notifyFile : t.notifyPicture
  const authorAv = said.webhook
    ? resolveAvatarUrl(said.webhook.avatar, 'server')
    : lineAuthor(said, () => resolveAvatarUrl(author?.avatar, 'server'), (av) => resolveAvatarUrl(av, 'server')).picture
  const body = (kept.get(NOTIFY_TEXT) === '0' ? t.notifyWrote : said.text || fallbackAttach).slice(0, 180)
  // If user is in voice in this room but currently away on Home/Messages or with chat folded, surface a quiet clickable card.
  if (inThisVoice && !chatVisible && notifyRoomOn()) {
    const prevToast = roomNotifAt.get(`toast:${said.channel}`) ?? 0
    if (Date.now() - prevToast >= 2500) {
      roomNotifAt.set(`toast:${said.channel}`, Date.now())
      showMessageToast({
        sender: said.persona?.name || said.name,
        roomName,
        body,
        photo: authorAv,
        isMention: false,
        onOpen: () => {
          shell.closeHome()
          searchState.readRoom = roomId === voice.channel ? null : roomId
          roomPeopleState.browseHall = false
          setTab('community')
          paint()
        },
      })
    }
  }
  if (mode !== 'all' || !shouldNotifyNow() || !notifyRoomOn()) return
  const prevAt = roomNotifAt.get(said.channel) ?? 0
  if (Date.now() - prevAt < 2500) return
  roomNotifAt.set(said.channel, Date.now())
  const key = `room:${roomId}:${net.base}`
  told.add(key)
  void (authorAv ? notifyFace(authorAv) : Promise.resolve(undefined)).then((photo) =>
    rooftop.notify({ key, title: `${said.persona?.name || said.name} · # ${roomName}`, body, photo, silent: cuePlayed || machine }))
})
net.on((message) => {
  // A wizz or sound line tags/notifies nobody.
  if (message.t !== 'message' || message.message.author === net.me || message.message.wizz || message.message.sound || message.message.event || !messagePingsMe(message.message, message.message.channel)) return
  const said = message.message
  const chatVisible = searchState.shownChannel === said.channel && !win.classList.contains('chat-closed') && !shell.isHomeOpen() && inboxState.tab === 'community'
  const reading = chatVisible && document.hasFocus()
  // A muted room says nothing, not even that it tags you.
  if (notifyOfChannel(said.channel) === 'muted') return
  if (!reading) {
    const mark = serverMark(said.channel)
    if (mark) { if (said.id > mark.upTo) mark.tagged += 1 } else taggedIn.set(said.channel, tagCount(said.channel) + 1)
  }
  const cuePlayed = (!reading || soundActiveChatOn()) && !isAlertsSilenced() ? sound('mention') : false
  const room = rooms().find((one) => textOf(one).channel?.id === said.channel)
  const roomName = room?.name ?? net.channels.find((one) => one.id === said.channel)?.name ?? ''
  const roomId = room?.id ?? said.channel
  const author = net.members.get(said.author)
  const fallbackAttach = said.files?.length && said.files.every((one) => !isImageType(one.type)) ? t.notifyFile : t.notifyPicture
  const authorAv = said.webhook
    ? resolveAvatarUrl(said.webhook.avatar, 'server')
    : lineAuthor(said, () => resolveAvatarUrl(author?.avatar, 'server'), (av) => resolveAvatarUrl(av, 'server')).picture
  const body = (kept.get(NOTIFY_TEXT) === '0' ? t.notifyTagged : said.text || fallbackAttach).slice(0, 180)
  // Always show a clickable in-app mention toast when not actively viewing this chat (even when focused or without OS permission).
  if (!reading && notifyMentionsOn()) {
    showMessageToast({
      sender: said.persona?.name || said.name,
      roomName: roomName || 'Rooftop',
      body,
      photo: authorAv,
      isMention: true,
      onOpen: () => {
        shell.closeHome()
        searchState.readRoom = roomId === voice.channel ? null : roomId
        roomPeopleState.browseHall = false
        settingsControlsState.prefs = false
        if (notesOpen) setNotes(false)
        setTab('community')
        paint()
      },
    })
  }
  if (!shouldNotifyNow() || !notifyMentionsOn()) { paint(); return }
  const key = `at:${said.channel}:${said.id}`
  told.add(key)
  void (authorAv ? notifyFace(authorAv) : Promise.resolve(undefined)).then((photo) =>
    rooftop.notify({ key, title: `${said.persona?.name || said.name} · # ${roomName}`, body, photo, silent: cuePlayed }))
  paint()
})
// A tag on a server one is not on, said by the front desk: the Communities half lights, the server shows @, and the
// notification opens that server's screen on the room's text, read without being seen.
home.onSpaceActivity((what) => {
  const here = online() && inboxState.tab === 'community' && !shell.isHomeOpen() && baseKey(knownBase(what.base)) === baseKey(net.base)
  // Keep the active space entry intact: `paintSpaceRail` hides its pill while active and server `spaces` syncs clears it on read/readall/close.
  if (here) return
  if (what.roomId && roomNotifyOf(what.roomId) === 'muted') return
  const entry = home.spaces.find((s) => s.slug === what.slug)
  if (entry) {
    entry.unread = what.unread > 0 ? what.unread : undefined
    entry.mentions = what.mentions > 0 ? what.mentions : undefined
  }
  homeFeedChanged(150)
  paint()
})
function homeFeedChanged(delayMs: number): void {
  if (shell.isHomeOpen()) scheduleRefreshHomeFeed(delayMs)
  else staleHomeFeed()
}
net.on((message) => {
  if (message.t === 'message') {
    if (message.message.wizz || message.message.sound || message.message.event) return
    homeFeedChanged(150)
  } else if (message.t === 'member' || message.t === 'channels') {
    homeFeedChanged(250)
  }
})
home.onTagged((what) => {
  const base = knownBase(what.base)
  // On that server already, its own line said it: once is enough, for the count as for the notification.
  const here = online() && (() => { try { return new URL(base).host === new URL(net.base).host } catch { return false } })()
  const taggedSlug = spaceSlug(addresses.front, base)
  if (elsewhere(base) || here || (taggedSlug && isSpaceMuted(taggedSlug)) || roomNotifyOf(what.roomId) === 'muted') return
  tagsAway.set(base, { roomId: what.roomId, channel: what.channel, message: what.message })
  {
    const cuePlayed = !isAlertsSilenced() ? sound('mention') : false
    const body = (kept.get(NOTIFY_TEXT) === '0' ? (what.reply ? t.notifyReplied : t.notifyTagged) : what.text || t.notifyPicture).slice(0, 180)
    if (notifyMentionsOn()) {
      showMessageToast({
        sender: what.from,
        roomName: what.server ? `${what.room} · ${what.server}` : what.room,
        body,
        isMention: true,
        onOpen: () => {
          if (settingsControlsState.prefs) setPrefs(false)
          conversationsState.dmWith = null
          if (inboxState.tab !== 'community') setTab('community')
          openRoomChat(base, what.roomId)
        },
      })
    }
    if (shouldNotifyNow() && notifyMentionsOn()) {
      const key = `tag:${what.channel}:${what.message}:${base}`
      told.add(key)
      void rooftop.notify({ key, title: `${what.from} · # ${what.room} · ${what.server}`, body, silent: cuePlayed })
    }
  }
  paint()
})
net.on((message) => {
  // A quoted original can be outside the loaded page, leaving all visible edit timestamps unchanged.
  if (message.t === 'edited' && searchState.shownChannel === message.channel) delete $('#lines').dataset.marks
  if (message.t === 'move') {
    void joinRoom(message.channel, 'moved')
    if (message.afk) showNoticeToast(tr('Déplacé vers le salon AFK après inactivité', 'Moved to AFK channel due to inactivity'))
  }
  if (message.t === 'room_kicked') {
    const ch = rooms().find((one) => one.id === message.channel)
    stopAllSounds()
    if (voice.channel === message.channel) voice.leave()
    playSanctionSound(message.banned ? 'ban' : 'kick')
    if (searchState.readRoom === message.channel) searchState.readRoom = null
    if (joiningState.roomModalId === message.channel) closeRoomModal()
    roomPeopleState.browseHall = true
    showNoticeToast(message.banned ? t.roomBannedToast(ch?.name ?? '') : t.roomKickedToast(ch?.name ?? ''), 'warn')
    paint()
  }
  if (message.t === 'sanction') handleSanctionEvent(message, false)
  if (message.t === 'server_reboot') startRebootCountdown(message)
  // Someone in our call shook it: shake the window with its sound and always show who sent it in a toast.
  if (message.t === 'wizz' && message.channel === voice.channel && !isAlertsSilenced() && !isStreamerMode()) {
    shake()
    const sender = voiceNet.members.get(message.from)?.name ?? net.members.get(message.from)?.name ?? '?'
    showNoticeToast(`${sender} ${t.wizzedGroup}`)
  }
  // Reliable WS soundbox relay alongside LiveKit data packets (deduped per sender in receiveCallSound).
  if (message.t === 'sound' && message.channel === voice.channel) {
    receiveCallSound(message.from, message.sound, true)
  }
  // Real-time WebRTC-streamed soundboard notice: show visual feedback only (audio already arrives via LiveKit voice track).
  if (message.t === 'sound_ui' && message.channel === voice.channel) {
    receiveCallSound(message.from, message.sound, false)
  }
  // Muted or paused by a mod: the mic goes off and stays off, whatever is clicked, until it is lifted (the server holds it too).
  const holdMic = (toast: string): void => {
    if (!voice.muted) {
      navigationState.micOn = false
      kept.set('rooftop.mic', '0')
      voice.mute(true)
      sound('mute')
    }
    showNoticeToast(toast, 'warn')
    paint()
  }
  if (message.t === 'room_muted') {
    if (voice.channel === message.channel) {
      if (navigationState.hushedRoom !== message.channel) navigationState.micOnBeforeHush = navigationState.micOn && !voice.muted
      navigationState.hushedRoom = message.channel
      holdMic(t.roomMutedToast)
    }
  }
  if (message.t === 'room_deafened') {
    if (voice.channel === message.channel) {
      navigationState.serverDeafenedRoom = message.channel
      voice.setServerDeafened(true)
      holdMic(t.roomDeafenedToast)
    }
  }
  // The log and the reports come as they change (to its owner and mods), asked for when its settings open.
  if (message.t === 'staff') { if (joiningState.roomModalId) renderRoomModal(); paint() }
  if (message.t === 'roles') {
    if (joiningState.previewRoleId && !net.roles.some((r) => r.id === joiningState.previewRoleId)) joiningState.previewRoleId = null
    rolesModal.sync()
    paintRolePreviewBanner()
    if (joiningState.roomModalId) renderRoomModal()
    paint()
  }
  if (message.t === 'modlog') {
    const key = message.channel ? message.channel : serverAuditKey(net.base)
    modLogOf.set(key, message.entries)
    if (message.channel && joiningState.roomModalId === message.channel) renderRoomModal()
    if (message.channel === '' && serverSettings.open) serverSettings.onExtraChanged()
  }
  if (message.t === 'reports') { reportsOf.set(message.channel, message.entries); if (joiningState.roomModalId === message.channel) renderRoomModal() }
  if (message.t === 'webhooks') { webhooksOf.set(message.channel, message.hooks); if (joiningState.roomModalId === message.channel) renderRoomModal() }
  if (message.t === 'webhook_secret') {
    joiningState.webhookSecretReveal = { channel: message.channel, id: message.id, url: message.url, githubUrl: message.githubUrl, rotated: message.rotated }
    if (!message.rotated) joiningState.roomUnfolded.delete('hook')
    if (joiningState.roomModalId === message.channel) renderRoomModal()
  }
  // Back in, the list says one's own pauses: they hold from the start.
  if (message.t === 'channels' || message.t === 'welcome') {
    for (const room of message.channels) {
      const until = net.me ? room.pauses?.[net.me] : undefined
      if (until && until > Date.now()) pausedIn.set(room.id, until)
      else if (!until) pausedIn.delete(room.id)
    }
    if (message.t === 'welcome') {
      resetServerAuditLogRequest()
      if (serverSettings.open) ensureServerAuditLogRequested(true)
    }
    if (message.t === 'channels') {
      const stillExists = (id: string): boolean => message.channels.some((c) => c.id === id)
      if (joiningState.roomModalId && !stillExists(joiningState.roomModalId)) closeRoomModal()
      if (searchState.readRoom && !stillExists(searchState.readRoom)) {
        const next = resolveDeletedReadRoom({
          compact: win.classList.contains('compact'),
          tab: inboxState.tab,
          inDm: !!conversation(),
          inPrefs: settingsControlsState.prefs,
          homeOpen: shell.isHomeOpen(),
          browseHall: roomPeopleState.browseHall,
        })
        searchState.readRoom = null
        roomPeopleState.browseHall = next.browseHall
        if (next.clearReading) inboxState.reading = false
        if (next.shouldNavigate) {
          if (next.showToast) showNoticeToast(t.roomDeletedToast, 'info')
          if (win.classList.contains('compact')) {
            sidebarState.mobileMembersOpen = next.mobileMembersOpen
            sidebarState.mobileServersOpen = next.mobileServersOpen
            if (next.closeHome) shell.closeHome()
          }
          paint()
        }
      }
      if (voice.channel) {
        const curVoiceCh = message.channels.find((c) => c.id === voice.channel)
        if (curVoiceCh) voice.setBitrate(curVoiceCh.bitrate ?? VOICE_BITRATE_DEFAULT)
      }
    }
  }
  if (message.t === 'room_unmuted') {
    const restoreMic = navigationState.hushedRoom === message.channel && navigationState.micOnBeforeHush
    if (navigationState.hushedRoom === message.channel) { navigationState.hushedRoom = null; navigationState.micOnBeforeHush = false }
    if (voice.channel === message.channel) {
      if (restoreMic && talksHere() && !voice.deafened && !navigationState.headOff) {
        navigationState.micOn = true
        kept.set('rooftop.mic', '1')
        voice.mute(false)
        sound('unmute')
      }
      showNoticeToast(t.roomUnmutedToast, 'info')
      paint()
    }
  }
  if (message.t === 'room_undeafened') {
    if (navigationState.serverDeafenedRoom === message.channel) {
      navigationState.serverDeafenedRoom = null
      voice.setServerDeafened(false)
    }
    if (voice.channel === message.channel) { showNoticeToast(t.roomUndeafenedToast, 'info'); paint() }
  }
  if (message.t === 'paused') {
    if (message.until === null) {
      pausedIn.delete(message.channel)
      if (voice.channel === message.channel || searchState.readRoom === message.channel) showNoticeToast(t.pauseLiftedToast, 'info')
      paint()
    } else {
      pausedIn.set(message.channel, message.until)
      const until = message.until
      setTimeout(() => { if (pausedIn.get(message.channel) === until) { pausedIn.delete(message.channel); paint() } }, Math.max(0, until - Date.now()) + 500)
      if (voice.channel === message.channel) holdMic(t.pausedToast(stamp(until)))
      else { showNoticeToast(t.pausedToast(stamp(until)), 'warn'); paint() }
    }
  }
  if (message.t === 'error' && lineRefused('room', message.code)) return
  // A refusal is no success: the « warn » tone, never the green check.
  if (message.t === 'error' && message.code === 'banned_room') showNoticeToast(t.roomBannedErr, 'warn')
  if (message.t === 'error' && message.code === 'readonly') showNoticeToast(t.roomReadonlyErr, 'warn')
  if (message.t === 'error') {
    if ((message.code === 'roles_max' || message.code === 'forbidden') && rolesModal.isOpen()) rolesModal.clearPendingCreate()
    resetRolesSubmenuPending()
  }
  if (message.t === 'error' && message.code === 'roles_max') showNoticeToast(tr('Limite de 32 rôles atteinte sur ce serveur.', '32 roles limit reached on this server.'), 'warn')
  if (message.t === 'error' && message.code === 'events_max') showNoticeToast(tr('Limite de 100 événements atteinte sur ce serveur.', '100 events limit reached on this server.'), 'warn')
  if (message.t === 'error' && message.code === 'paused') showNoticeToast(t.pausedErr, 'warn')
  if (message.t === 'error' && message.code === 'slow_down' && message.wait && !reportWait) showNoticeToast(tr(`Trop vite : attends ${message.wait} s.`, `Too fast: wait ${message.wait} s.`), 'warn')
  if (message.t === 'error' && message.code === 'no_guests') showNoticeToast(t.noGuestsErr, 'warn')
  if (message.t === 'error' && message.code === 'private_room') showNoticeToast(tr('Ce salon est privé : demande son lien d’invitation.', 'This room is private: ask for its invite link.'), 'warn')
  if (message.t === 'room_unlocked') {
    const unlocked = rooms().find((one) => one.id === message.channel)
    if (unlocked && (joiningState.goingTo === message.channel || !voice.channel)) {
      const fromInv = joiningState.joinedFromInvite
      joiningState.goingTo = ''
      joiningState.wantReadOnly = false
      joiningState.joinedFromInvite = false
      if (fromInv && !unlocked.ephemeral) joiningState.inviteBannerRoom = unlocked.id
      searchState.readRoom = unlocked.id
      roomPeopleState.browseHall = false
      recordRecentRoom(unlocked.id)
      paint()
    }
  }
  if (message.t === 'error' && message.code === 'webhooks_max') showNoticeToast(t.webhooksMaxErr, 'warn')
  // The call went on on another device of ours: this one let it go (voice/media.ts). Said in words, with the way to take it back.
  if (message.t === 'error' && message.code === 'call_moved') {
    sound('cut')
    const room = lastRoomCall
    showNoticeToast(t.callMovedAway, 'info', room ? { label: t.callTakeBack, run: () => { void joinRoom(room) } } : undefined)
  }
  // A name someone wears, asked for oneself; a room's name taken is said under the rooms.
  if (message.t === 'error' && message.code === 'name_taken' && !roomActionsState.roomAsked && !roomActionsState.roomSaving) { navigationState.door = 'name'; navigationState.note = t.refused.name ?? ''; paint() }
})
/** The change about to be told comes from the server, not from something done here: it may be drawn with the next ones. */
const said = { here: false, call: false }
net.on(() => { said.here = true })
voiceNet.on(() => { said.call = true })
net.onChange(() => { const fromServer = said.here; said.here = false; soundScreens(); if (fromServer) paintSoon(); else paint() })
/** Whether one's voice went out in the room one is in, when last read: a mod's mute or pause, or its end, change it. */
liveEventsState.talkKnown = true
const checkTalk = (): void => {
  if (!voice.channel || voice.call) return
  const now = talksHere()
  if (now === liveEventsState.talkKnown) return
  liveEventsState.talkKnown = now
  if (!now) { voice.mute(true); return }
  // Given the voice where one listened: the microphone opens, nobody leaves the room.
  voice.mute(!navigationState.micOn)
  void voice.micBack().then(() => voice.mute(!navigationState.micOn)).catch((error) => console.warn('[voice] the voice given', error))
}
net.onChange(checkTalk)
// The call's space, while another is on screen: its changes and voice wizz/sound cues still reach us live.
voiceNet.on((message) => {
  if (voiceNet.current === net.current) return
  if (message.t === 'wizz' && message.channel === voice.channel && !isAlertsSilenced() && !isStreamerMode()) {
    shake()
    const sender = voiceNet.members.get(message.from)?.name ?? '?'
    showNoticeToast(`${sender} ${t.wizzedGroup}`)
  }
  if (message.t === 'sound' && message.channel === voice.channel) {
    receiveCallSound(message.from, message.sound, true)
  }
  if (message.t === 'sound_ui' && message.channel === voice.channel) {
    receiveCallSound(message.from, message.sound, false)
  }
})
voiceNet.onChange(() => { const fromServer = said.call; said.call = false; if (voiceNet.current === net.current) return; checkTalk(); if (fromServer) paintSoon(); else paint() })
voice.onChange(() => { soundScreens(); syncMicSuggestionToast(); paint() })
/** Friends come online with a sound, an OS alert when unfocused, and a sleek MSN-style in-app toast. */
export const ONLINE_COOLDOWN = 60_000
export const ONLINE_RECONNECT_QUIET = 45_000
const ONLINE_TOAST_MS = 6500
liveEventsState.onlineKnown = null
liveEventsState.onlineHeard = 0
liveEventsState.friendRoomsKnown = null
liveEventsState.wasHomeConnected = false
liveEventsState.hadHomeBaseline = false
liveEventsState.homeReconnectQuietUntil = 0
liveEventsState.lastHomeMe = ''
export const friendOnlineTold = new Map<string, number>()

export function syncFriendsKnown(): void {
  liveEventsState.onlineKnown = new Set([...home.friends.values()].filter((one) => one.online).map((one) => one.id))
  const roomsMap = new Map<string, string | null>()
  for (const person of home.friends.values()) {
    roomsMap.set(person.id, person.online && person.where?.roomId && person.where.room ? person.where.roomId : null)
  }
  liveEventsState.friendRoomsKnown = roomsMap
}

export function showOnlineToast(person: Person): void {
  const stack = $('#toaststack')
  if (!stack || win.classList.contains('login') || kept.get(NOTIFY) === '0' || isAlertsSilenced()) return
  // Replace any older toast for the same friend and cap stack to 2 visible cards.
  stack.querySelector(`[data-toast="${CSS.escape(person.id)}"]`)?.remove()
  while (stack.children.length >= 2) stack.firstElementChild?.remove()

  const card = make('div', 'toast-card')
  card.dataset.toast = person.id
  card.setAttribute('role', 'button')
  card.tabIndex = 0

  const presence = make('span', 'presence')
  presence.append(faceOf(person), make('i', statusDotClass(personStatus(person))))
  const meta = make('span', 'toast-meta')
  meta.append(make('b', '', person.name), make('small', '', t.friendCameOnline))
  card.append(presence, meta)

  const dismiss = (): void => {
    if (!card.isConnected || card.classList.contains('out')) return
    card.classList.add('out')
    setTimeout(() => card.remove(), 200)
  }
  let timer = setTimeout(dismiss, ONLINE_TOAST_MS)
  card.addEventListener('mouseenter', () => clearTimeout(timer))
  card.addEventListener('mouseleave', () => { timer = setTimeout(dismiss, 2400) })

  const live = myRoom()
  const alreadyHere = !!live && [...net.members.values()].some((m) => m.online && m.voice?.channel === live.id && norm(m.name) === norm(person.name))
  if (live && !isAfk(live) && !alreadyHere) {
    const invited = isSoloInvited(live.id, person.id)
    const inv = make('button', invited ? 'b b-soft b-sm toast-act invited' : 'b b-soft b-sm toast-act')
    if (invited) {
      inv.innerHTML = `${icon('check')}<span></span>`
      inv.lastElementChild!.textContent = t.invited
    } else {
      inv.textContent = `+ ${t.inviteShort}`
    }
    inv.type = 'button'
    inv.disabled = invited
    inv.addEventListener('click', (event) => {
      event.stopPropagation()
      if (isSoloInvited(live.id, person.id)) return
      sendInviteTo(person.id, live)
      const key = soloInviteKey(live.id, person.id)
      soloInvited.set(key, Date.now())
      setTimeout(() => { if (soloInvited.has(key) && !isSoloInvited(live.id, person.id)) paint() }, SOLO_INVITE_TTL + 100)
      sound('tick')
      roomStageState.soloFeedback = { room: live.id, text: t.soloInviteSent(person.name), until: Date.now() + 3600 }
      if (roomStageState.soloFeedbackTimer) clearTimeout(roomStageState.soloFeedbackTimer)
      roomStageState.soloFeedbackTimer = setTimeout(() => { roomStageState.soloFeedback = null; paint() }, 3650)
      inv.disabled = true
      inv.classList.add('invited')
      inv.innerHTML = `${icon('check')}<span></span>`
      inv.lastElementChild!.textContent = t.invited
      paint()
      clearTimeout(timer)
      timer = setTimeout(dismiss, 2000)
    })
    card.append(inv)
  }

  const close = plainGlyphButton('b b-quiet b-icon b-sm toast-x', 'x', t.close, (event) => { event.stopPropagation(); clearTimeout(timer); dismiss() })
  card.append(close)

  const openChat = (): void => { clearTimeout(timer); dismiss(); openDm(person.id) }
  card.addEventListener('click', openChat)
  card.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openChat() } })
  stack.append(card)
}

export function dismissFriendVoiceToast(friendId: string): void {
  $(`#toaststack [data-toast="friendvoice:${CSS.escape(friendId)}"]`)?.remove()
}

export function showFriendVoiceToast(person: Person, base: string, roomId: string, roomName: string): void {
  const stack = $('#toaststack')
  if (!stack || win.classList.contains('login') || kept.get(NOTIFY) === '0' || isAlertsSilenced()) return
  const key = `friendvoice:${person.id}`
  stack.querySelector(`[data-toast="${CSS.escape(key)}"]`)?.remove()
  evictOldestTransientToast(stack, 2)

  const card = make('div', 'toast-card')
  card.dataset.toast = key
  card.setAttribute('role', 'status')

  const presence = make('span', 'presence')
  presence.append(faceOf(person), make('i', 'dot on'))
  const meta = make('span', 'toast-meta')
  meta.append(make('b', '', person.displayName || person.name), make('small', '', t.friendJoinedVoice(roomName)))

  const { closeBtn, leave } = passingToast(card, 10_000)
  const previewRoom = (): void => {
    leave()
    reportTelemetry('feat_friend_voice_notify', 'opened')
    conversationsState.dmWith = null
    roomPeopleState.browseHall = false
    shell.closeHome()
    if (inboxState.tab !== 'community') setTab('community')
    goToRoom(base, roomId, { fromInvite: true })
  }
  const joinNow = (): void => {
    leave()
    reportTelemetry('feat_friend_voice_notify', 'joined')
    conversationsState.dmWith = null
    roomPeopleState.browseHall = false
    shell.closeHome()
    if (inboxState.tab !== 'community') setTab('community')
    goToRoom(base, roomId)
  }
  const joinBtn = make('button', 'b b-main b-sm toast-act', tr('Rejoindre', 'Join'))
  joinBtn.type = 'button'
  joinBtn.addEventListener('click', (event) => { event.stopPropagation(); joinNow() })
  card.addEventListener('click', previewRoom)
  card.append(presence, meta, joinBtn, closeBtn)
  stack.append(card)
}

export function showNotice(message: string): void {
  const stack = $('#toaststack')
  if (!stack) return
  stack.querySelector('[data-toast="notice"]')?.remove()
  while (stack.children.length >= 2) stack.firstElementChild?.remove()
  const card = make('div', 'toast-card notice')
  card.dataset.toast = 'notice'
  card.setAttribute('role', 'status')
  const badge = make('span', 'notice-ico')
  badge.innerHTML = icon('info')
  const meta = make('span', 'toast-meta')
  meta.append(make('b', '', message))
  const { closeBtn, leave } = passingToast(card, 3800)
  card.addEventListener('click', leave)
  card.append(badge, meta, closeBtn)
  stack.append(card)
}

export const PREVIEW_TEXT_EXTS = new Set(['txt', 'md', 'markdown', 'json', 'csv', 'log', 'yaml', 'yml', 'toml', 'xml', 'ini'])
