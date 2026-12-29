/** A voice room's stage, its topic and its radio bar. */
import { createRadioEngine } from '../../radio-engine'
import { createWatchController } from '../../watch-ui'
import { baseKey } from '../../spaces'
import { play as sound } from '../../runtime/sounds'
import { type Channel, TOPIC_MAX, cleanTopic, type Member } from '../../../../shared/protocol'
import { personStatus } from '../../../../shared/home'
import { icon } from '../../icons'
import { setEmojiText } from '../../runtime/emoji-sprites'
import { BANNER_DEFAULT } from '../../../../shared/banners'
import { effectiveStyleView, adaptTextColor } from '../../../../shared/profiles'
import { t, lang } from '../../words'
import { win } from '../../scene'
import {
  $, act, hideNonVideoTiles, isLobbyGuideCollapsed, isUniversalLobbyRoom, make, net, norm,
  toggleHideNonVideoTiles, toggleLobbyGuide, voice, voiceNet,
} from '../core'
import { shell } from '../shell'
import {
  activeProfileForContext, binding, cameraState, channelCaps, copyInvite, defaultAvatar, faceOf, feedbackUi, home, iconButton,
  inboxState, isAfk, isLightTheme, keysState, leavingNote, mayEditTopic, notesOpen, online,
  openSettingsAt, openSpace, paint, paintLines, personMenu, placeCaps, profileAvatarUrl, ranked, rankIn, readerStyleView,
  reportTelemetry, requestJoinRoom, resolveAvatarUrl, roomLink, roomMembers, roomPeopleState, rooms,
  screensState, searchState, sendInviteTo, setNotes, setTab, settingsControlsState, showNoticeToast,
  soundGlowTimers, statusDotClass, statusOrder, tintOf, togglePinCam, tr, voiceAway, voiceRoom,
  openRoomWindow,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const roomStageState = {} as {
  soloFeedback: { room: string; text: string; until: number } | null
  soloFeedbackTimer: ReturnType<typeof setTimeout> | null
  shownLines: string
  watchPickerRoom: string | null
}

/** Live IRC-style room topic beside #Room in the chat header; clickable inline edit when allowed. */
export function paintTalkTopic(room: Channel | undefined): void {
  const box = $('#talktopic')
  const editable = mayEditTopic(room)
  const current = room?.topic ?? ''
  if (!room) { roomPeopleState.headerTopicEditing = false; box.hidden = true; box.dataset.shown = ''; return }
  if (!current && !editable) { roomPeopleState.headerTopicEditing = false; box.hidden = true; box.dataset.shown = ''; return }
  box.hidden = false
  if (roomPeopleState.headerTopicEditing && editable && room) {
    const key = `edit:${room.id}`
    if (box.dataset.shown === key) return
    box.dataset.shown = key
    const input = make('input', 'topicedit')
    input.value = current
    input.placeholder = t.topicPlaceholder
    input.maxLength = TOPIC_MAX
    input.spellcheck = false
    const stop = (): void => { roomPeopleState.headerTopicEditing = false; box.dataset.shown = ''; paintLines() }
    input.addEventListener('blur', stop)
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { stop(); return }
      if (event.key !== 'Enter') return
      const next = cleanTopic(input.value)
      if (next !== current) net.send({ t: 'topic', channel: room.id, topic: next })
      stop()
    })
    box.replaceChildren(input)
    setTimeout(() => { input.focus(); input.select() }, 0)
    return
  }
  roomPeopleState.headerTopicEditing = false
  const key = `view:${room.id}|${current}|${editable}|${lang}`
  if (box.dataset.shown === key) return
  box.dataset.shown = key
  if (editable) {
    const btn = make('button', current ? 'topicbtn' : 'topicbtn empty')
    btn.type = 'button'
    btn.title = current ? `${current} — ${t.setTopic}` : t.setTopic
    // Empty: « + Ajouter un sujet », « + Sujet » on a narrow stage (the stage's own width decides, in the CSS).
    if (current) btn.append(make('span', '', current))
    else btn.append(make('span', 'tt-long', t.addTopic), make('span', 'tt-short', t.addTopicShort))
    if (current) btn.insertAdjacentHTML('beforeend', `<i class="eico">${icon('pencil')}</i>`)
    btn.addEventListener('click', () => { roomPeopleState.headerTopicEditing = true; paintLines() })
    box.replaceChildren(btn)
  } else {
    const span = make('span', 'topictext', current)
    span.title = current
    box.replaceChildren(span)
  }
}

export const SOLO_INVITE_TTL = 45_000
export const soloInvited = new Map<string, number>()
roomStageState.soloFeedback = null
roomStageState.soloFeedbackTimer = null
export const soloInviteKey = (roomId: string, friendId: string): string => `${roomId}:${friendId}`
export const isSoloInvited = (roomId: string, friendId: string): boolean => {
  const key = soloInviteKey(roomId, friendId)
  const at = soloInvited.get(key)
  if (!at) return false
  if (Date.now() - at > SOLO_INVITE_TTL) { soloInvited.delete(key); return false }
  return true
}


roomStageState.watchPickerRoom = null
export const radioEngine = createRadioEngine(() => {
  if (typeof document !== 'undefined') queueMicrotask(() => paint())
})
export const watchUi = createWatchController({
  lang: () => lang,
  tr,
  icon,
  sendWatch: (channelId, op) => net.send({ t: 'watch', channel: channelId, ...op }),
  sendRadio: (channelId, op) => net.send({ t: 'radio', channel: channelId, ...op }),
  radioSnapshot: () => radioEngine.snapshot(),
  onRadioListen: (room, optimistic) => {
    const target = optimistic ?? room.radio
    if (target) radioEngine.tune(room.id, room.name, target, true)
  },
  onRadioSetVolume: (vol) => radioEngine.setVolume(vol),
  onRadioToggleMute: () => radioEngine.toggleMute(),
  onRadioRetry: () => radioEngine.retryPlay(),
  onRadioDisconnectLocal: () => radioEngine.disconnectLocal(),
  onRadioStopRoom: (channelId) => radioEngine.stopRoom(channelId),
  toggleMuteOnJoin: (channelId, on) => net.send({ t: 'roomcfg', channel: channelId, muteOnJoin: on }),
  toggleMicLocked: (channelId, on) => net.send({ t: 'roomcfg', channel: channelId, micLocked: on, ...(on ? { muteOnJoin: true } : {}) }),
  canLeadRoom: (room) => channelCaps(room).moderate || channelCaps(room).edit,
  roomOwnerName: (room) => (room.owner ? (net.members.get(room.owner)?.name ?? null) : null),
  onCreateRoom: () => {
    openRoomWindow()
  },
  isOpenHub: () => !!net.info?.open,
  isDeafened: () => Boolean(voice.deafened),
  isReconnecting: () => net.status !== 'online' || voice.mediaState === 'reconnecting',
  voiceChannelId: () => voice.channel ?? null,
  activeServerKey: () => net.base,
  notify: (msg, tone) => { showNoticeToast(msg, tone) },
})

// Periodically upload a lightweight 320x180 JPEG preview of our active screen share for sidebar hover cards.
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  let lastUploadAt = 0
  let busy = false
  let hiddenVideo: HTMLVideoElement | null = null
  let hiddenCanvas: HTMLCanvasElement | null = null
  setInterval(() => {
    if (busy || !voice.sharing || !voice.channel || !voice.line.me) return
    const now = Date.now()
    if (now - lastUploadAt < 12_000) return
    const stream = voice.screenStream(voice.line.me)
    if (!stream || !stream.getVideoTracks().some((t) => t.readyState === 'live')) return
    busy = true
    lastUploadAt = now
    void (async () => {
      try {
        if (!hiddenVideo) {
          hiddenVideo = document.createElement('video')
          hiddenVideo.muted = true
          hiddenVideo.playsInline = true
        }
        if (hiddenVideo.srcObject !== stream) {
          hiddenVideo.srcObject = stream
          await hiddenVideo.play().catch(() => {})
        }
        const vw = hiddenVideo.videoWidth
        const vh = hiddenVideo.videoHeight
        if (vw > 0 && vh > 0 && voice.channel) {
          const scale = Math.min(320 / vw, 180 / vh, 1)
          const cw = Math.max(2, Math.round(vw * scale))
          const ch = Math.max(2, Math.round(vh * scale))
          if (!hiddenCanvas) hiddenCanvas = document.createElement('canvas')
          hiddenCanvas.width = cw
          hiddenCanvas.height = ch
          const ctx = hiddenCanvas.getContext('2d')
          if (ctx) {
            ctx.drawImage(hiddenVideo, 0, 0, cw, ch)
            const blob = await new Promise<Blob | null>((r) => hiddenCanvas!.toBlob(r, 'image/jpeg', 0.68))
            if (blob && blob.size <= 96 * 1024 && voice.channel) {
              await voiceNet.postStreamPreview(voice.channel, blob)
            }
          }
        }
      } catch { /* best-effort hover thumbnail */ }
      finally { busy = false }
    })()
  }, 3000)
}

export function paintRadioBar(shownRoomId: string | null): void {
  const away = voiceAway()
  const snapBefore = radioEngine.snapshot()
  const useVoiceNet = away && (!snapBefore.roomId || voiceNet.channels.some((c) => c.id === snapBefore.roomId))
  const radioOnline = useVoiceNet ? voiceNet.status === 'online' : online()
  const radioRooms = useVoiceNet ? voiceNet.channels : rooms()
  const radioVoiceChannel = useVoiceNet ? (voice.channel ?? null) : (away ? null : (voice.channel ?? null))
  if (!radioOnline) {
    if (snapBefore.roomId) radioEngine.stopAll()
  } else {
    radioEngine.syncRooms(radioRooms, radioVoiceChannel, !!voice.deafened)
  }
  const bar = $('#radiobar')
  const snap = radioEngine.snapshot()
  const show = radioOnline && !!snap.roomId && !!snap.radio && (useVoiceNet || snap.roomId !== shownRoomId)
  bar.hidden = !show
  if (!show || !snap.radio || !snap.roomId) {
    bar.dataset.shown = ''
    return
  }
  const volPct = Math.round(snap.volume * 100)
  const sig = JSON.stringify([snap.roomId, snap.roomName, snap.radio.title, snap.status, snap.muted, snap.deafened, volPct, lang])
  if (bar.dataset.shown === sig) return
  bar.dataset.shown = sig

  const targetRoomId = snap.roomId
  const jump = make('button', 'rb-jump')
  jump.type = 'button'
  jump.title = tr('Revenir au salon de la radio', 'Jump back to radio room')
  const rbEq = make('span', `rb-eq${snap.status === 'autoplay_blocked' || snap.status === 'error' || snap.status === 'connecting' ? ' warn' : snap.muted || snap.deafened || snap.status === 'paused' ? ' paused' : ''}`)
  rbEq.setAttribute('aria-hidden', 'true')
  rbEq.append(make('i', ''), make('i', ''), make('i', ''))
  const copy = make('div', 'rb-copy')
  const subTxt = snap.deafened
    ? `${snap.roomName} · ${tr('Casque coupé', 'Deafened')}`
    : snap.status === 'autoplay_blocked'
      ? `${snap.roomName} · ${tr('Activer le son', 'Click to enable audio')}`
      : snap.status === 'connecting'
        ? `${snap.roomName} · ${tr('Connexion…', 'Connecting...')}`
        : snap.status === 'error'
          ? `${snap.roomName} · ${tr('Flux interrompu', 'Stream error')}`
          : snap.muted || snap.status === 'paused'
            ? `${snap.roomName} · ${tr('En pause', 'Paused')}`
            : `${snap.roomName} · ${tr('Radio en fond', 'Background radio')}`
  copy.append(make('b', '', snap.radio.title), make('small', '', subTxt))
  jump.append(rbEq, copy)
  jump.addEventListener('click', () => {
    shell.closeHome()
    if (useVoiceNet && voiceNet.base && baseKey(voiceNet.base) !== baseKey(net.base)) {
      openSpace(voiceNet.base)
    }
    searchState.readRoom = targetRoomId === voice.channel ? null : targetRoomId
    roomPeopleState.browseHall = false
    settingsControlsState.prefs = false
    if (notesOpen) setNotes(false)
    setTab('community')
    paint()
  })

  const acts = make('div', 'rb-acts')
  if (snap.status === 'autoplay_blocked' || snap.status === 'error') {
    const go = make('button', 'b b-main b-sm', snap.status === 'autoplay_blocked' ? tr('Activer', 'Enable') : tr('Réessayer', 'Retry'))
    go.type = 'button'
    go.addEventListener('click', () => radioEngine.retryPlay())
    acts.append(go)
  } else {
    const toggle = make('button', 'b b-soft b-icon b-sm')
    toggle.type = 'button'
    toggle.title = snap.muted ? tr('Reprendre', 'Resume') : tr('Pause', 'Pause')
    toggle.innerHTML = icon(snap.muted ? 'play' : 'pause')
    toggle.addEventListener('click', () => radioEngine.toggleMute())
    const range = make('input', 'rb-vol')
    range.type = 'range'
    range.min = '0'
    range.max = '100'
    range.value = String(volPct)
    range.title = `${tr('Volume radio', 'Radio volume')} (${volPct}%)`
    range.setAttribute('aria-label', tr('Volume radio', 'Radio volume'))
    range.addEventListener('input', () => radioEngine.setVolume(Number(range.value) / 100))
    acts.append(toggle, range)
  }
  const close = make('button', 'b b-quiet b-icon b-sm rb-stop')
  close.type = 'button'
  close.title = tr('Couper la musique pour moi', 'Stop music for me')
  close.setAttribute('aria-label', tr('Couper la musique pour moi', 'Stop music for me'))
  close.innerHTML = icon('volume-x')
  close.addEventListener('click', () => radioEngine.disconnectLocal())
  acts.append(close)

  bar.replaceChildren(jump, acts)
}

export function paintRoomStage(room: Channel | undefined): void {
  const box = $('#roomstage')
  const big = win.classList.contains('extended')
  const keepAlive = !!voice.channel && !!voiceRoom()?.watch
  const stageHidden = (!big && !win.classList.contains('inroom')) || inboxState.tab !== 'community' || !room || room.kind === 'text' || !online() || shell.isHomeOpen() || settingsControlsState.prefs
  if (stageHidden) {
    box.hidden = true
    box.dataset.shown = ''
    box.classList.remove('has-watch', 'has-watch-video', 'has-lobby-guide', 'lobby-guide-collapsed')
    watchUi.hide(keepAlive ? { keepAlive: true } : undefined)
    box.querySelector(':scope > .stage-body')?.replaceChildren()
    return
  }
  const inLiveRoom = !voiceAway() && voice.channel === room.id
  const here = roomMembers(room.id)
  const wantWatch = !!room.watch || !!room.radio || roomStageState.watchPickerRoom === room.id
  const isLobby = isUniversalLobbyRoom(room)
  const guideCollapsed = isLobby ? isLobbyGuideCollapsed() : false
  const inChanRead = win.classList.contains('chanread')
  // Read without voice in the narrow column, nobody in voice there: no stage (unless Watch Together or permanent #Lobby guide is open). The big window always has one.
  if (!here.length && !wantWatch && !isLobby && (!big || inChanRead)) {
    box.hidden = true
    box.dataset.shown = ''
    box.classList.remove('has-watch', 'has-watch-video', 'has-lobby-guide', 'lobby-guide-collapsed')
    watchUi.hide(keepAlive ? { keepAlive: true } : undefined)
    box.querySelector(':scope > .stage-body')?.replaceChildren()
    return
  }
  // Keep dedicated persistent slots inside #roomstage so Watch Together's YouTube iframe NEVER reloads on seat repaints.
  let wtSlot = box.querySelector<HTMLElement>(':scope > .wt-slot')
  let stageBody = box.querySelector<HTMLElement>(':scope > .stage-body')
  if (!wtSlot || !stageBody) {
    box.replaceChildren()
    wtSlot = make('div', 'wt-slot')
    stageBody = make('div', 'stage-body')
    box.append(wtSlot, stageBody)
  }
  let watchMounted = false
  if (!wantWatch && keepAlive && voiceAway()) {
    watchUi.hide({ keepAlive: true })
  } else {
    watchMounted = watchUi.render(wtSlot, room, roomStageState.watchPickerRoom === room.id, () => {
      roomStageState.watchPickerRoom = null
      paint()
    })
  }
  wtSlot.hidden = !watchMounted
  box.classList.toggle('has-watch', watchMounted)
  const needKey = inLiveRoom && voice.settings.mode === 'ptt' && !binding && !voice.listening
  const presentNames = new Set(here.map((m) => norm(m.name)))
  const toPing = here.length === 1 && inLiveRoom
    ? [...home.friends.values()].filter((f) => !f.official && f.online && !presentNames.has(norm(f.name))).sort((a, b) => statusOrder(a) - statusOrder(b) || a.name.localeCompare(b.name, lang)).slice(0, 4)
    : []
  const feedbackText = roomStageState.soloFeedback && roomStageState.soloFeedback.room === room.id && roomStageState.soloFeedback.until > Date.now() ? roomStageState.soloFeedback.text : ''
  const soloFriendsSig = toPing.map((f) => [f.id, f.name, f.avatar ?? '', personStatus(f), isSoloInvited(room.id, f.id)])
  const cams = voice.cams
  const anyCam = here.some((m) => cams.has(m.id))
  const anyScreen = here.some((m) => (m.id === net.me ? voice.sharing : !!m.voice?.screen)) || (inLiveRoom && screensState.watching.length > 0)
  const hasAnyVideo = anyCam || anyScreen
  const hideNonVideo = hideNonVideoTiles && hasAnyVideo
  const stageSelfProf = activeProfileForContext(false)
  const stageStyleView = effectiveStyleView(readerStyleView(), room.stylePolicy)
  const stageLight = isLightTheme()
  const stageCardBg = stageLight ? '#ECE7DF' : '#18181D'
  const stageMemberView = (m: Member) => {
    const isMe = m.id === net.me
    const name = isMe ? stageSelfProf.name : m.name
    const avatarUrl = isMe
      ? (profileAvatarUrl(stageSelfProf) ?? defaultAvatar(name))
      : resolveAvatarUrl(m.avatar, 'server', name)!
    const color = isMe ? stageSelfProf.color : m.color
    const mood = (isMe ? (stageSelfProf.mood || m.mood) : m.mood)?.trim() ?? ''
    return { name, avatarUrl, color, mood }
  }
  const sig = JSON.stringify([room.id, inLiveRoom, big, inChanRead, isLobby, guideCollapsed, watchMounted, hasAnyVideo, hideNonVideo, leavingNote(room)?.textContent ?? '', room.owner ?? '', lang, needKey, keysState.capturing, voice.muted, soloFriendsSig, feedbackText, voice.settings.camMirror, voice.facing, stageStyleView, stageLight, here.map((m) => { const mv = stageMemberView(m); return [m.id, mv.name, mv.avatarUrl, mv.color ?? '', mv.mood, rankIn(m, room.id), !!m.voice?.muted, !!m.voice?.deafened, !!m.voice?.serverDeafened, !!m.voice?.screen, !!m.voice?.cam, cams.has(m.id), cameraState.pinnedCams.includes(m.id), !!m.voice?.reconnecting, screensState.watching.includes(m.id), voice.listenTo(m.id).muted, m.voice?.screen ? voice.viewersOf(m.id).length : 0] })])
  box.hidden = false
  box.classList.toggle('has-cams', anyCam)
  box.classList.toggle('hide-non-video', hideNonVideo)
  box.classList.toggle('has-lobby-guide', isLobby)
  box.classList.toggle('lobby-guide-collapsed', isLobby && guideCollapsed)
  const pinnedInScreen = (id: string): boolean => inLiveRoom && !inChanRead && cameraState.pinnedCams.includes(id)
  if (box.dataset.shown === sig) {
    // Ensure mounted live camera videos match current MediaStreams (never steal a camera currently enlarged in #screenview)
    for (const m of here) {
      if (pinnedInScreen(m.id)) continue
      const camVideo = cams.get(m.id)
      const slot = stageBody.querySelector<HTMLElement>(`.stage-seat[data-id="${CSS.escape(m.id)}"] .stage-cam`)
      if (camVideo && slot && slot.firstElementChild !== camVideo) {
        slot.replaceChildren(camVideo)
        void camVideo.play().catch(() => undefined)
      }
    }
    return
  }
  box.dataset.shown = sig
  const makeSeat = (m: Member): HTMLElement => {
    const camVideo = cams.get(m.id)
    const isMe = m.id === net.me
    const seat = make('div', `stage-seat${camVideo ? ' has-cam' : ''}${soundGlowTimers.has(m.id) ? ' sound-playing' : ''}`)
    seat.dataset.id = m.id
    seat.style.setProperty('--tint', String(tintOf(m.name)))
    seat.setAttribute('role', 'button')
    seat.tabIndex = 0
    if (!isMe && voice.listenTo(m.id).muted) seat.classList.add('cut')
    if (m.voice?.reconnecting) seat.classList.add('reconnecting')
    seat.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault()
        const r = seat.getBoundingClientRect()
        personMenu(m.id, r.left, r.bottom + 4, seat)
      }
    })
    if (camVideo) {
      const inScreen = pinnedInScreen(m.id)
      const camBox = make('div', `stage-cam${isMe && voice.settings.camMirror && voice.facing === 'user' ? ' mirrored' : ''}${inScreen ? ' in-screen' : ''}`)
      if (inScreen) {
        const mv = stageMemberView(m)
        camBox.style.backgroundImage = `url("${mv.avatarUrl}")`
      } else {
        camBox.append(camVideo)
        void camVideo.play().catch(() => undefined)
      }
      const camActs = make('div', 'stage-cam-acts')
      if (isMe) {
        const flip = make('button', 'b b-quiet b-icon b-sm')
        flip.type = 'button'
        iconButton(flip, 'refresh-cw', t.camFlip)
        flip.addEventListener('click', (ev) => { ev.stopPropagation(); void voice.flipCamera() })
        camActs.append(flip)
      }
      const pinBtn = make('button', `b b-quiet b-icon b-sm cam-pin-btn${cameraState.pinnedCams.includes(m.id) ? ' on' : ''}`)
      pinBtn.type = 'button'
      iconButton(pinBtn, cameraState.pinnedCams.includes(m.id) ? 'minimize-2' : 'maximize-2', cameraState.pinnedCams.includes(m.id) ? tr('Réduire', 'Minimize') : tr('Agrandir', 'Expand'))
      pinBtn.addEventListener('click', (ev) => { ev.stopPropagation(); togglePinCam(m.id) })
      camBox.addEventListener('dblclick', (ev) => {
        ev.stopPropagation()
        if (win.classList.contains('watching')) return
        togglePinCam(m.id)
      })
      camActs.append(pinBtn)
      const overlay = make('div', 'stage-cam-foot')
      const name = ranked(make('span', 'stage-name', m.name), rankIn(m, room.id))
      overlay.append(name)
      if (m.voice?.deafened || m.voice?.muted) overlay.insertAdjacentHTML('beforeend', `<em class="stage-cam-off${m.voice.deafened ? ' both' : ''}${m.voice.serverDeafened ? ' srv-deaf' : ''}"${m.voice.serverDeafened ? ` title="${t.roomDeafenUser}"` : ''}>${m.voice.deafened ? icon('mic-off') + icon('headphone-off') : icon('mic-off')}</em>`)
      if (m.voice?.screen) {
        const onView = screensState.watching.includes(m.id)
        const live = make('button', onView ? 'stage-badge live active' : 'stage-badge live', onView ? 'LIVE' : t.liveWatchPill)
        live.type = 'button'
        live.dataset.watch = m.id
        live.title = onView ? t.stopWatching : t.watchStream
        live.setAttribute('aria-pressed', String(onView))
        overlay.append(live)
      }
      seat.append(camBox, camActs, overlay)
      return seat
    }
    const mv = stageMemberView(m)
    const wrap = make('span', 'stage-ava-wrap')
    const ava = make('i', 'stage-ava')
    ava.style.backgroundImage = `url("${mv.avatarUrl}")`
    wrap.append(ava)
    if (m.admin || room.owner === m.id) wrap.insertAdjacentHTML('beforeend', `<em class="stage-badge host">${icon('star')}</em>`)
    if (m.voice?.deafened || m.voice?.muted) wrap.insertAdjacentHTML('beforeend', `<em class="stage-badge off${m.voice.deafened ? ' both' : ''}${m.voice.serverDeafened ? ' srv-deaf' : ''}"${m.voice.serverDeafened ? ` title="${t.roomDeafenUser}"` : ''}>${m.voice.deafened ? icon('mic-off') + icon('headphone-off') : icon('mic-off')}</em>`)
    if (m.voice?.screen) {
      const onView = screensState.watching.includes(m.id)
      const live = make('button', onView ? 'stage-badge live active' : 'stage-badge live', onView ? 'LIVE' : t.liveWatchPill)
      live.type = 'button'
      live.dataset.watch = m.id
      live.title = onView ? t.stopWatching : t.watchStream
      live.setAttribute('aria-pressed', String(onView))
      wrap.append(live)
    }
    const rank = rankIn(m, room.id)
    const name = ranked(make('span', 'stage-name', mv.name), rank)
    if (stageStyleView !== 'sober' && mv.color && mv.color.toUpperCase() !== BANNER_DEFAULT.toUpperCase()) {
      name.style.color = adaptTextColor(mv.color, stageLight, stageCardBg)
    }
    seat.append(wrap, name)
    if (mv.mood) {
      const moodEl = make('span', 'stage-mood')
      setEmojiText(moodEl, mv.mood)
      seat.append(moodEl)
    }
    return seat
  }
  const parts: HTMLElement[] = []
  if (isLobby) {
    const guide = make('section', `lobby-guide-card${guideCollapsed ? ' is-collapsed' : ''}`)
    guide.dataset.feature = 'room.lobby_guide'
    if (guideCollapsed) {
      const pill = make('button', 'lobby-guide-pill')
      pill.type = 'button'
      pill.innerHTML = `<i class="lobby-guide-star" aria-hidden="true">✦</i><span></span>`
      pill.querySelector('span')!.textContent = tr('Guide rapide du Lobby · Afficher', 'Lobby quick guide · Show')
      pill.addEventListener('click', toggleLobbyGuide)
      guide.append(pill)
    } else {
      const head = make('div', 'lobby-guide-head')
      const titleWrap = make('div', 'lobby-guide-title-wrap')
      titleWrap.append(
        make('b', 'lobby-guide-title', tr('✦ Bienvenue dans le Lobby', '✦ Welcome to the Lobby')),
        make('span', 'lobby-guide-badge', tr('Guide rapide', 'Quick guide')),
      )
      const hideBtn = make('button', 'b b-quiet b-sm lobby-guide-toggle', tr('Masquer', 'Hide'))
      hideBtn.type = 'button'
      hideBtn.addEventListener('click', toggleLobbyGuide)
      head.append(titleWrap, hideBtn)

      const grid = make('div', 'lobby-guide-grid')
      // Only whoever may make a room sees « Créer un salon » (20 Dec. 2026), as in the rooms list.
      const canCreate = placeCaps().manageChannels
      const cards: { title: string; desc: string; cta: string; run: () => void }[] = [
        {
          title: tr('Ton profil', 'Your profile'),
          desc: tr('Règle ta photo, ton pseudo et teste ton micro.', 'Set your avatar, name, and test your mic.'),
          cta: tr('Ouvrir mon profil →', 'Open my profile →'),
          run: () => {
            reportTelemetry('ux_lobby_guide_action', 'profile')
            openSettingsAt('profile')
          },
        },
        ...(!canCreate ? [] : [{
          title: tr('Privé ou Public', 'Private or Public'),
          desc: tr('Public : ouvert à tous. Privé : uniquement via ton lien.', 'Public: open to everyone. Private: invite link only.'),
          cta: tr('+ Créer un salon →', '+ Create a room →'),
          run: () => {
            reportTelemetry('ux_lobby_guide_action', 'create_room')
            shell.openHome(true)
          },
        }]),
        {
          title: tr('Feedback vocal', 'Voice feedback'),
          desc: tr('Parle ou écris : on reçoit ton retour + screen et on te répond en DM.', 'Speak or type: we get your note + screenshot and reply via DM.'),
          cta: tr('Envoyer un retour →', 'Send feedback →'),
          run: () => {
            reportTelemetry('ux_lobby_guide_action', 'feedback')
            void feedbackUi.open()
          },
        },
      ]
      for (const item of cards) {
        const card = make('button', 'lobby-guide-item')
        card.type = 'button'
        card.append(
          make('b', 'lobby-guide-item-title', item.title),
          make('p', 'lobby-guide-item-desc', item.desc),
          make('span', 'lobby-guide-item-cta', item.cta),
        )
        card.addEventListener('click', item.run)
        grid.append(card)
      }
      guide.append(head, grid)
    }
    parts.push(guide)
  }
  const lobbyPreviewNoteText = tr(
    'Tu es en mode aperçu — ton micro est coupé tant que tu ne rejoins pas.',
    'Preview mode — your mic stays off until you join.',
  )
  if (inLiveRoom) {
    const unwatchedLive = here.filter((m) => m.id !== net.me && m.voice?.screen && !screensState.watching.includes(m.id))
    if (unwatchedLive.length) {
      const grid = make('div', 'stage-live-grid')
      for (const streamer of unwatchedLive) {
        const avatarUrl = resolveAvatarUrl(streamer.avatar, 'server', streamer.name)!
        const card = make('button', 'stage-live-card')
        card.type = 'button'
        card.dataset.watch = streamer.id
        card.title = t.watchStream
        const bg = make('i', 'stage-live-bg')
        bg.style.backgroundImage = `url("${avatarUrl}")`
        // Who, and how many watch: never a picture of the screen before the click.
        const top = make('div', 'stage-live-top')
        const pill = make('span', 'stage-live-pill')
        pill.append(make('i', 'stage-live-dot'), make('span', '', 'LIVE'))
        top.append(pill)
        const ava = make('i', 'stage-live-face')
        ava.style.backgroundImage = `url("${avatarUrl}")`
        const cta = make('span', 'b b-main stage-live-cta')
        cta.innerHTML = `${icon('eye')}<span></span>`
        cta.querySelector('span')!.textContent = t.watchNowShort
        card.append(bg, top, ava, make('b', 'stage-live-name', streamer.name), make('small', 'stage-live-count', t.watchersCount(voice.viewersOf(streamer.id).length)), cta)
        grid.append(card)
      }
      parts.push(grid)
    }
  }
  if (needKey) {
    const kr = make('div', 'keyrow')
    const pick = act(keysState.capturing ? t.pressKey : t.pickKey, false, () => { keysState.capturing = true; paint() })
    pick.classList.toggle('waiting', keysState.capturing)
    kr.append(make('p', '', t.keyLine), pick)
    parts.push(kr)
  }
  if (hasAnyVideo && (!inChanRead || big)) {
    const stageBar = make('div', 'stage-head-bar')
    const hideBtn = make('button', `stage-hide-nonvideo-btn${hideNonVideoTiles ? ' on' : ''}`)
    hideBtn.type = 'button'
    hideBtn.setAttribute('aria-pressed', String(hideNonVideoTiles))
    hideBtn.innerHTML = `${icon(hideNonVideoTiles ? 'video-off' : 'video')}<span></span>`
    hideBtn.querySelector('span')!.textContent = t.hideNonVideo
    hideBtn.addEventListener('click', toggleHideNonVideoTiles)
    stageBar.append(hideBtn)
    parts.push(stageBar)
  }
  if (here.length && (!inChanRead || big)) {
    const visibleHere = hideNonVideo
      ? here.filter((m) => cams.has(m.id) || (m.id === net.me ? voice.sharing : !!m.voice?.screen))
      : here
    if (visibleHere.length) {
      const row = make('div', 'stage-row')
      for (const m of visibleHere) row.append(makeSeat(m))
      parts.push(row)
    }
  }
  const soloText = voice.muted ? t.soloMuted : t.soloReady
  if (here.length === 1 && inLiveRoom) {
    const solo = make('div', 'stage-solo')
    solo.append(make('p', 'stage-alone', soloText))
    const actions = make('div', 'solo-friends')
    const copyBtn = act(t.soloCopyLink, true, () => copyInvite(copyBtn, t.soloCopyLink, roomLink(room.id)))
    copyBtn.classList.add('solo-copy')
    actions.append(copyBtn)
    for (const f of toPing) {
      const shown = f.displayName || f.name
      const invited = isSoloInvited(room.id, f.id)
      const ping = make('button', invited ? 'b b-soft b-sm solo-ping invited' : 'b b-soft b-sm solo-ping')
      ping.type = 'button'
      ping.disabled = invited
      ping.dataset.invite = f.id
      ping.title = invited ? t.soloInviteSent(shown) : t.inviteTo(room.name)
      const presence = make('span', 'presence')
      presence.append(faceOf(f), make('i', statusDotClass(personStatus(f))))
      const tag = make('span', 'solo-ping-tag')
      if (invited) {
        tag.innerHTML = `${icon('check')}<span></span>`
        tag.lastElementChild!.textContent = t.invited
      } else {
        tag.textContent = '+'
      }
      ping.append(presence, make('span', 'solo-ping-name', shown), tag)
      ping.addEventListener('click', () => {
        if (isSoloInvited(room.id, f.id)) return
        sendInviteTo(f.id, room)
        const key = soloInviteKey(room.id, f.id)
        soloInvited.set(key, Date.now())
        setTimeout(() => {
          if (soloInvited.has(key) && !isSoloInvited(room.id, f.id)) paint()
        }, SOLO_INVITE_TTL + 100)
        sound('tick')
        roomStageState.soloFeedback = { room: room.id, text: t.soloInviteSent(shown), until: Date.now() + 3600 }
        if (roomStageState.soloFeedbackTimer) clearTimeout(roomStageState.soloFeedbackTimer)
        roomStageState.soloFeedbackTimer = setTimeout(() => { roomStageState.soloFeedback = null; paint() }, 3650)
        paint()
      })
      actions.append(ping)
    }
    solo.append(actions)
    if (feedbackText) {
      const fb = make('p', 'solo-feedback')
      fb.innerHTML = `${icon('check')}<span></span>`
      fb.lastElementChild!.textContent = feedbackText
      solo.append(fb)
    }
    parts.push(solo)
  }
  if (!here.length && !isAfk(room) && !watchMounted && (!inChanRead || big)) {
    // Nobody in voice: the way in, and the link that brings the others.
    const express = make('div', 'stage-express')
    express.append(make('b', 'stage-express-title', t.nobodyLiveTitle), make('p', '', t.nobodyLiveBody))
    const start = act(`+ ${t.openRoom}`, true, () => requestJoinRoom(room.id))
    start.classList.add('stage-voice')
    express.append(start)
    if (isLobby && !inLiveRoom) express.append(make('p', 'lobby-preview-note', lobbyPreviewNoteText))
    const leaving = leavingNote(room)
    if (leaving) express.append(leaving)
    parts.push(express)
  } else if (big && !isAfk(room) && !inLiveRoom) {
    // Only show "Rejoindre" under the stage when peeking out of voice; once in voice, the centered dock's red button is the single leave control.
    const toggle = make('button', 'b b-sm stage-voice')
    toggle.type = 'button'
    toggle.innerHTML = `${icon('audio-lines')}<span></span>`
    toggle.querySelector('span')!.textContent = t.enterVoice
    toggle.addEventListener('click', () => { requestJoinRoom(room.id) })
    parts.push(toggle)
    if (isLobby) parts.push(make('p', 'lobby-preview-note', lobbyPreviewNoteText))
    const leaving = leavingNote(room)
    if (leaving) parts.push(leaving)
  } else if (isLobby && !inLiveRoom && inChanRead && !big) {
    parts.push(make('p', 'lobby-preview-note', lobbyPreviewNoteText))
  }
  stageBody.replaceChildren(...parts)
}

/** What is on screen: a channel's id, or @ and a friend's. */
roomStageState.shownLines = ''
