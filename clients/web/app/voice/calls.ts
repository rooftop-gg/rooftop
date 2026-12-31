/** Calls with friends: ringing, the call strip and invites. */
import type { Line } from '../../runtime/voice/types'
import { play as sound } from '../../runtime/sounds'
import type { Channel } from '../../../../shared/protocol'
import { isGroupId } from '../../../../shared/home'
import {
  SOUNDBOX_FAVS_STORAGE_KEY, normalizeSoundboxFavorites, normalizeSoundKey, ENTRANCE_SOUND_STORAGE_KEY,
} from '../../../../shared/soundbox'
import { stopAllSounds } from '../../runtime/soundbox'
import { icon } from '../../icons'
import { t, lang } from '../../words'
import { win } from '../../scene'
import { callStripRenderKey, syncCallStripTalking } from './callstrip-sync'
import { linkMs, linkStats } from '../release-notes'
import { $, addresses, hideNonVideoTiles, kept, make, net, rooftop, toggleHideNonVideoTiles, voice } from '../core'
import '../shell'
import {
  activeBase, activeProfileForContext, alertsAllowed, boardMode, cameraState, checkVoiceMicError,
  conversation, dmCallTimerStart, face, home, iconButton, inviteLink, isAfk, isAlertsSilenced, menu, myPhoto, myRoom,
  navigationState, online, openDm, paint, paintBoard, placeName, presenceOf, profileAvatarUrl, resetMicRecovery, resolveAvatarUrl,
  screensState, showNoticeToast, soundboxState, soundScreens, stampVoiceTimer, togglePinCam, told, tr, typingDots,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const callsState = {} as {
  soundboxFavs: string[]
  entranceSoundKey: string | null
  lastEntranceSoundAt: number | null
  lastSoundAt: number
}

// ---- groups, calls and the soundbox: a conversation with friends holds more than words

/** Someone met in one's conversations, by account: oneself or a friend. */
export function personOf(id: string): { name: string; picture?: string } {
  if (id === home.me) {
    const ap = activeProfileForContext(true)
    const pic = profileAvatarUrl(ap) ?? myPhoto()
    return { name: ap.name || kept.get('rooftop.name') || t.you, ...(pic ? { picture: pic } : {}) }
  }
  const known = home.friends.get(id)
  if (known) {
    const pic = known.official || id === 'sys-support' ? 'assets/rooftop-mark.svg' : resolveAvatarUrl(known.avatar, 'home')
    return { name: known.displayName || known.name || '?', ...(pic ? { picture: pic } : {}) }
  }
  const req = home.dmRequests.find((r) => r.from === id)
  if (req) {
    const pic = resolveAvatarUrl(req.avatar, 'home')
    return { name: req.name || '?', ...(pic ? { picture: pic } : {}) }
  }
  // In a group one shares, without being friends.
  for (const group of home.groups.values()) {
    const one = group.people.find((p) => p.id === id)
    const pic = one && resolveAvatarUrl(one.avatar, 'home')
    if (one) return { name: one.name, ...(pic ? { picture: pic } : {}) }
  }
  return { name: '?' }
}
export function personFace(id: string): HTMLElement { const who = personOf(id); return face(who.name, who.picture, 'round') }
/** A conversation's name: the friend's or pending message requester's. */
export function talkName(id: string): string { return home.friends.get(id)?.name ?? home.dmRequests.find((r) => r.from === id)?.name ?? '' }
export function named(name: string, state: string, isTyping = false): HTMLElement {
  const what = make('span', 'what')
  what.append(make('b', '', name))
  if (state) {
    const sub = make('small', isTyping ? 'who is-typing' : 'who')
    if (isTyping) sub.append(typingDots(), make('span', '', state))
    else sub.textContent = state
    what.append(sub)
  }
  return what
}

/** The front desk hands the passes of the calls of one's conversations, as a server does for its rooms. */
const homeLine: Line = {
  get me() { return home.me || null },
  get base() { return addresses.front },
  get online() { return home.connected },
  tell: (state) => { home.voice(state?.target ?? null, state ? { muted: state.muted, deafened: state.deafened, ...(state.listen ? { listen: true } : {}), ...(state.cam ? { cam: true } : {}), ...(state.screen ? { screen: true, ...(state.layers ? { layers: state.layers } : {}) } : {}), ...(state.noClips ? { noClips: true as const } : {}), ...(state.recording ? { recording: true as const } : {}), ...(state.resume ? { resume: true } : {}) } : undefined) },
  ask: () => { if (voice.call) home.media(voice.call) },
  silent: () => false,
  sendMls: (conv, op) => home.mls(conv, op),
  check: () => home.check(),
  get heardAt() { return home.heardAt },
}
home.onMedia((conv, url, token, e2ee) => voice.pass(homeLine, url, token, conv, e2ee))
home.onMls((conv, op) => voice.mls(homeLine, conv, op))
home.onMoved((conv) => {
  voice.ended(homeLine)
  sound('cut')
  showNoticeToast(t.callMovedAway, 'info', { label: t.callTakeBack, run: () => callIn(conv, { keepPrefs: true }) })
  paint()
})
home.onWelcome(() => voice.again(homeLine))

/** The call one started, while it rings the others. */
let ringingOut: string | null = null
let ringTimer = 0
export function callIn(conv: string, opts?: { deafened?: boolean; keepPrefs?: boolean }): void {
  resetMicRecovery()
  if (!home.calls.get(conv)?.length) ringingOut = conv
  home.rings.delete(conv)
  void rooftop.unnotify(`call:${conv}`)
  void voice.join(conv, homeLine, {
    muted: !navigationState.micOn,
    deafened: !!(opts?.deafened || navigationState.headOff),
  }).then(() => {
    checkVoiceMicError()
  })
  if (!opts?.keepPrefs && conversation() !== conv) openDm(conv)
  ringLoop()
  paint()
}
export function hangUp(): void {
  resetMicRecovery()
  if (!voice.call) return
  stopAllSounds()
  ringingOut = null
  sound('hangup')
  voice.leave()
  paint()
}
/** The ring, and one's own call's waiting tone, again and again while they last. */
function ringLoop(): void {
  const once = (): boolean => {
    const incoming = !isAlertsSilenced() && [...home.rings.keys()].some((conv) => voice.call !== conv && !isGroupId(conv))
    const outgoing = !!ringingOut && voice.call === ringingOut && (home.calls.get(ringingOut)?.length ?? 0) <= 1
    if (incoming) sound('ring')
    else if (outgoing) sound('calling')
    return incoming || outgoing
  }
  if (ringTimer || !once()) return
  ringTimer = window.setInterval(() => { if (!once()) { clearInterval(ringTimer); ringTimer = 0 } }, 2400)
}
home.onRing((conv, from) => {
  if (isGroupId(conv)) return
  ringLoop()
  // Out of sight, the system says it too (silenced in Busy mode).
  if (alertsAllowed() && !document.hasFocus()) {
    const who = personOf(from)
    told.add(`call:${conv}`)
    void rooftop.notify({ key: `call:${conv}`, title: who.name, body: t.calling })
  }
  paint()
})
home.onUnring((conv) => { if (ringingOut === conv) ringingOut = null; told.delete(`call:${conv}`); void rooftop.unnotify(`call:${conv}`); paint() })
home.onOpened((id) => openDm(id))
home.onChange(() => {
  if (ringingOut && (home.calls.get(ringingOut)?.length ?? 0) > 1) ringingOut = null
  soundScreens()
  // One's own call is known once the front desk says it: its waiting tone starts then.
  ringLoop()
  // A sound kept or removed shows in the open soundbox.
  if (soundboxState.pendingSoundAdd && home.sounds.some((one) => one.file === soundboxState.pendingSoundAdd)) {
    soundboxState.pendingSoundAdd = null
    soundboxState.boardNote = ''
    showNoticeToast(t.soundAdded, 'info')
  }
  if (boardMode === 'sound') paintBoard()
})

/** Someone calls: their face, and two answers, as a phone shows it. */
export function paintRing(): void {
  const box = $('#ringcard')
  const conv = isAlertsSilenced() ? undefined : [...home.rings.keys()].find((one) => voice.call !== one && !isGroupId(one))
  box.hidden = !conv
  if (!conv) { box.dataset.shown = ''; return }
  const from = home.rings.get(conv)!
  const shown = `${conv}|${from}|${lang}`
  if (box.dataset.shown === shown) return
  box.dataset.shown = shown
  const decline = make('button', 'b b-danger b-icon')
  decline.type = 'button'
  decline.dataset.decline = conv
  iconButton(decline, 'hang-up', t.decline)
  const answer = make('button', 'answer b b-main b-icon')
  answer.type = 'button'
  answer.dataset.answer = conv
  iconButton(answer, 'phone', t.answer)
  box.replaceChildren(personFace(from), named(personOf(from).name, t.calling), decline, answer)
}
/** A conversation's call: interactive seats (volume/mute/profile), live webcam grid when video is on, and join button. */
export function paintCallStrip(): void {
  const box = $('#callstrip')
  const conv = conversation()
  const people = [...(conv ? home.calls.get(conv) ?? [] : [])].sort((a, b) => personOf(a.id).name.localeCompare(personOf(b.id).name, lang))
  box.hidden = !people.length
  // One's own call on a wide window: a stage beside the messages, as in a room; else a strip over them.
  const wide = matchMedia(`(min-width: ${win.classList.contains('col-folded') ? 782 : 1046}px)`).matches
  win.classList.toggle('call-stage', win.classList.contains('extended') && !!people.length && voice.call === conv && !screensState.watching.length && wide)
  if (!conv || !people.length) { box.dataset.shown = ''; box.classList.remove('has-cams'); box.replaceChildren(); return }
  const mine = voice.call === conv
  const cams = mine ? voice.cams : new Map<string, HTMLVideoElement>()
  const anyCam = mine && people.some((one) => cams.has(one.id))
  const callSince = dmCallTimerStart(conv)
  const shown = callStripRenderKey({
    conv,
    people,
    mine,
    callSince: callSince ?? 0,
    anyCam,
    hideNonVideoTiles,
    watching: screensState.watching,
    camMirror: voice.settings.camMirror,
    facing: voice.facing,
    seats: mine ? people.map((one) => ({
      id: one.id,
      hasCam: cams.has(one.id),
      pinned: cameraState.pinnedCams.includes(one.id),
      muted: voice.listenTo(one.id).muted,
    })) : [],
    lang,
  })
  box.classList.toggle('has-cams', anyCam)
  const ping = linkStats?.ms ?? linkMs
  const pingText = mine && ping !== null ? ` · ${ping} ms` : ''
  if (box.dataset.shown === shown) {
    const pingEl = box.querySelector('.callstrip-ping')
    if (pingEl && pingEl.textContent !== pingText) pingEl.textContent = pingText
    syncCallStripTalking(
      (id) => box.querySelector<HTMLElement>(`.seat[data-call-seat="${CSS.escape(id)}"]`),
      people.map((one) => one.id),
      mine,
      (id) => voice.speaking(id),
    )
    if (anyCam) {
      for (const one of people) {
        const v = cams.get(one.id)
        const slot = box.querySelector<HTMLElement>(`.seat[data-call-seat="${CSS.escape(one.id)}"] .call-cam`)
        if (v && slot && slot.firstElementChild !== v) {
          slot.replaceChildren(v)
          void v.play().catch(() => undefined)
        }
      }
    }
    return
  }
  box.dataset.shown = shown
  const seats = people.map((one) => {
    const camVideo = cams.get(one.id)
    const isMe = one.id === home.me
    const seat = make('span', camVideo ? 'seat has-cam' : 'seat')
    seat.dataset.callSeat = one.id
    seat.setAttribute('role', 'button')
    seat.tabIndex = 0
    seat.classList.toggle('talking', mine && voice.speaking(one.id))
    seat.classList.toggle('cut', mine && !isMe && voice.listenTo(one.id).muted)
    seat.title = personOf(one.id).name
    if (camVideo) {
      const camBox = make('div', `call-cam${isMe && voice.settings.camMirror && voice.facing === 'user' ? ' mirrored' : ''}`)
      camBox.append(camVideo)
      void camVideo.play().catch(() => undefined)
      const camActs = make('div', 'stage-cam-acts')
      if (isMe) {
        const flip = make('button', 'b b-quiet b-icon b-sm')
        flip.type = 'button'
        iconButton(flip, 'refresh-cw', t.camFlip)
        flip.addEventListener('click', (ev) => { ev.stopPropagation(); void voice.flipCamera() })
        camActs.append(flip)
      }
      const pinBtn = make('button', `b b-quiet b-icon b-sm${cameraState.pinnedCams.includes(one.id) ? ' on' : ''}`)
      pinBtn.type = 'button'
      iconButton(pinBtn, cameraState.pinnedCams.includes(one.id) ? 'minimize-2' : 'maximize-2', cameraState.pinnedCams.includes(one.id) ? tr('Réduire', 'Minimize') : tr('Agrandir', 'Expand'))
      pinBtn.addEventListener('click', (ev) => { ev.stopPropagation(); togglePinCam(one.id) })
      camBox.addEventListener('dblclick', (ev) => { ev.stopPropagation(); togglePinCam(one.id) })
      camActs.append(pinBtn)
      const foot = make('div', 'stage-cam-foot')
      foot.append(make('span', 'stage-name', personOf(one.id).name))
      if (one.deafened || one.muted) foot.insertAdjacentHTML('beforeend', `<em class="stage-cam-off${one.deafened ? ' both' : ''}">${one.deafened ? icon('mic-off') + icon('headphone-off') : icon('mic-off')}</em>`)
      if (one.screen) {
        const onView = screensState.watching.includes(one.id)
        const live = make('button', onView ? 'watch live b b-badge active' : 'watch live b b-badge', onView ? 'LIVE' : t.liveWatchPill)
        live.type = 'button'
        if (mine) live.dataset.watch = one.id
        live.disabled = !mine
        live.title = onView ? t.stopWatching : t.watchStream
        live.setAttribute('aria-pressed', String(onView))
        foot.append(live)
      }
      seat.append(camBox, camActs, foot)
      return seat
    }
    seat.append(personFace(one.id), make('span', 'stage-name', personOf(one.id).name))
    if (one.deafened || one.muted) seat.insertAdjacentHTML('beforeend', `<i class="off${one.deafened ? ' both' : ''}">${one.deafened ? icon('mic-off') + icon('headphone-off') : icon('mic-off')}</i>`)
    if (one.cam) seat.insertAdjacentHTML('beforeend', `<i class="cam-dot">${icon('video')}</i>`)
    if (one.screen) {
      const onView = screensState.watching.includes(one.id)
      const live = make('button', onView ? 'watch live b b-badge active' : 'watch live b b-badge', onView ? 'LIVE' : t.liveWatchPill)
      live.type = 'button'
      if (mine) live.dataset.watch = one.id
      live.disabled = !mine
      live.title = onView ? t.stopWatching : t.watchStream
      live.setAttribute('aria-pressed', String(onView))
      seat.append(live)
    }
    return seat
  })
  const go: HTMLElement[] = []
  if (!mine) {
    const join = make('button', 'callgo b b-main b-sm', t.joinCall)
    join.type = 'button'
    join.dataset.callin = conv
    go.push(join)
  } else {
    for (const one of people) {
      if (one.id !== home.me && one.screen && !screensState.watching.includes(one.id)) {
        const watchBtn = make('button', 'callstrip-watch b b-main b-sm', `${t.watchStream} · ${personOf(one.id).name}`)
        watchBtn.type = 'button'
        watchBtn.dataset.watch = one.id
        go.push(watchBtn)
      }
    }
  }
  const head = make('small', 'callstrip-meta')
  if (callSince !== null) {
    const timerEl = make('span', 'callstrip-timer')
    stampVoiceTimer(timerEl, callSince)
    head.append(make('span', 'callstrip-count', t.inCall(people.length)), make('span', 'callstrip-voices', tr(`${people.length} en vocal`, `${people.length} in voice`)), ' · ', timerEl, make('span', 'callstrip-ping', pingText))
  } else {
    head.textContent = t.inCall(people.length)
  }
  const callHasVideo = anyCam || (mine && screensState.watching.length > 0)
  const callHideNonVideo = hideNonVideoTiles && callHasVideo
  if (callHasVideo) {
    const hideBtn = make('button', `stage-hide-nonvideo-btn${hideNonVideoTiles ? ' on' : ''}`)
    hideBtn.type = 'button'
    hideBtn.setAttribute('aria-pressed', String(hideNonVideoTiles))
    hideBtn.innerHTML = `${icon(hideNonVideoTiles ? 'video-off' : 'video')}<span></span>`
    hideBtn.querySelector('span')!.textContent = t.hideNonVideo
    hideBtn.addEventListener('click', toggleHideNonVideoTiles)
    go.unshift(hideBtn)
  }
  const visibleSeats = callHideNonVideo
    ? seats.filter((s, idx) => {
        const one = people[idx]
        return s.classList.contains('has-cam') || !!one?.screen
      })
    : seats
  if (anyCam) {
    const grid = make('div', `call-cam-grid${callHideNonVideo ? ' hide-non-video' : ''}`)
    grid.append(...visibleSeats)
    const bar = make('div', 'callstrip-bar')
    bar.append(head, ...go)
    box.replaceChildren(bar, grid)
  } else {
    const row = make('div', 'callstrip-seats')
    row.append(...visibleSeats)
    box.replaceChildren(head, row, ...go)
  }
}





/** The server's link that also says which room: one click there, and the room is joined. */
export function roomLink(room: string): string {
  const link = inviteLink()
  const ch = net.channels.find((c) => c.id === room)
  const rk = ch?.inviteCode ? `&rk=${encodeURIComponent(ch.inviteCode)}` : ''
  const at = link.indexOf('#')
  if (at < 0) return `${link}#r=${encodeURIComponent(room)}${rk}`
  const hash = link.slice(at + 1)
  return `${link.slice(0, at)}#${hash.includes('=') ? hash : `i=${hash}`}&r=${encodeURIComponent(room)}${rk}`
}
/** Send an invitation into a friend or group conversation (renders as a native live invite card, stays readable for older clients). */
export function sendInviteTo(targetId: string, room?: Channel): void {
  const server = (online() ? net.info?.name : undefined) ?? (placeName(activeBase()) || 'Rooftop')
  home.say(targetId, `${room ? t.inviteLine(room.name, server) : t.inviteServerLine(server)} ${room ? roomLink(room.id) : inviteLink()}`)
}
export const hasRealFriends = (): boolean => [...home.friends.values()].some((f) => !f.official)
/** Friends asked into the room one is in, or onto the server: a native invite card in their conversation with one-click join. */
export function inviteMenu(anchor: HTMLElement, forRoom?: Channel): void {
  const room = forRoom ?? myRoom()
  const live = room && !isAfk(room) ? room : undefined
  menu.openFrom(anchor, (box) => {
    box.append(make('h6', 'group', live ? t.inviteTo(live.name) : t.inviteFriends))
    const list = [...home.friends.values()].filter((one) => !one.official).sort((one, other) => Number(other.online) - Number(one.online) || one.name.localeCompare(other.name, lang))
    for (const friend of list.slice(0, 30)) {
      const row = make('div', 'pickrow')
      const send = make('button', 'b b-soft b-sm', t.inviteGo)
      send.type = 'button'
      send.dataset.invite = friend.id
      send.addEventListener('click', (ev) => {
        ev.stopPropagation()
        send.disabled = true
        sendInviteTo(friend.id, live)
        send.textContent = t.invited
      })
      row.append(presenceOf(friend), make('span', 'name', friend.displayName || friend.name), send)
      box.append(row)
    }
    if (!list.length) box.append(menu.note(t.inviteNobody))
    box.append(
      menu.sep(),
      menu.item({
        icon: 'link',
        label: t.copyLink,
        run: () => { void rooftop.copy(live ? roomLink(live.id) : inviteLink()); showNoticeToast(t.copied) },
      }),
      // Last, one's own link: it adds one as a friend, it leads to no room.
      menu.item({
        icon: 'user-plus',
        label: t.myLink,
        run: () => { void rooftop.copy(`${addresses.site}/i/@${encodeURIComponent(kept.get('rooftop.name'))}`); showNoticeToast(t.copied) },
      }),
    )
  }, { tag: `invite:${anchor.id}`, classes: ['pickpeople'], ariaLabel: live ? t.inviteTo(live.name) : t.inviteFriends })
}

// The soundbox, beside the GIFs and the emoji: Rooftop's sounds and one's own, heard by everyone one is with. In one's room or
// one's call it plays to all of them; in a conversation without a call it is sent, and plays where it arrives.
callsState.lastSoundAt = 0
callsState.soundboxFavs = (() => {
  try {
    const raw = JSON.parse(kept.get(SOUNDBOX_FAVS_STORAGE_KEY) || '[]') as unknown
    return Array.isArray(raw) ? normalizeSoundboxFavorites(raw) : []
  } catch {
    return []
  }
})()
callsState.entranceSoundKey = normalizeSoundKey(kept.get(ENTRANCE_SOUND_STORAGE_KEY))
callsState.lastEntranceSoundAt = null
