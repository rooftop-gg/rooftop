/** Feedback, reports, and the menus of a person and of a call seat. */
import { syncIosAudioSession, play as sound } from '../../runtime/sounds'
import { cleanReportDetail, type Member, NAME_MAX, REPORT_DETAIL_MAX, REPORT_DETAIL_MIN, REPORT_WHYS, type ReportWhy, formatFileSize } from '../../../../shared/protocol'
import {
  canAssignRoleTo, canBanFromServer, canEditOtherMemberMood, canIn, canRenameOtherMember, isPlaceAdmin, mayKickInRoom, outranks as outranksIn, mayNameRoomMod, PAUSE_MINUTES, PERM, SYSTEM_ROLE_IDS,
} from '../../../../shared/roles'
import { buildRolesSubmenu, memberRolesSummary } from '../../roles-ui'
import { MOOD_MAX, cleanMood } from '../../../../shared/home'
import { nicknameOf, setNickname } from './nicknames'
import { appendVoiceTranslation } from '../voice/translate'
import { isMemberIgnored, setMemberIgnored } from './ignored'
import { verifiedHandle } from './blocked'
import { noteOf, setNote } from './friend-notes'
import { formatClock } from '../../runtime/recorder'
import { createRecUi } from '../../rec-ui'
import { createFeedbackUi } from '../../feedback'
import { win } from '../../scene'
import { t, lang, locale } from '../../words'
import { $, addresses, kept, make, net, rooftop, viewer, voice } from '../core'
import {
  activeMediaContext, openTeamPage, callIn, cameraState, canSendMediaToChat, channelCaps, closeMenu, conversation, friendNamed,
  friendsState, home, inboxState, isAfk, isBlocked, isTrustedRooftopServer, mayOpenTeamPage, me, mediaChatTarget, menu, myRoom, navigationState,
  online, openDm, openProfileCard, openSettingsAt, outranks, paint, paintContactBook, paintControls, paintHomeDock, personFace,
  personHead, personOf, photoItems, placeCaps, popoutStream, recorder, reportTelemetry, rolesModal, rooms, screensState, searchState, sendInviteTo, sendSavedMediaToChat,
  setWatching, showNoticeToast,
  discoverPanel, lootPanel, stamp, stopWatchingStream, streamPopouts, thumb, toggleCamera, togglePinCam, tr,
  translateState, voiceAway, blockIdOf, unblockHomePerson, unblockMember,
} from '../index'

export const feedbackUi = createFeedbackUi({
  dialogEl: $<HTMLDialogElement>('#fbmodal'),
  getPreferredInputDevice: () => voice.devices.input,
  isInVoice: () => Boolean(voice.channel || voice.call),
  getContext: () => ({
    view: discoverPanel.isOpen() ? 'discover' : lootPanel.isOpen() ? 'loot' : conversation() ? 'dm' : inboxState.tab,
    version: addresses.version,
    size: `${window.innerWidth}x${window.innerHeight}`,
    platform: rooftop.platform,
  }),
  onVoiceCapture: (active) => {
    if (active) {
      if (voice.channel || voice.call) {
        if (!translateState.feedbackVoiceRestore) {
          translateState.feedbackVoiceRestore = { muted: voice.muted, deafened: voice.deafened }
        }
        if (!voice.muted) voice.mute(true)
        if (!voice.deafened) voice.deafen(true)
        paint()
        return true
      }
      return false
    } else {
      if (translateState.feedbackVoiceRestore) {
        const prev = translateState.feedbackVoiceRestore
        translateState.feedbackVoiceRestore = null
        if (voice.channel || voice.call) {
          if (voice.deafened !== prev.deafened) voice.deafen(prev.deafened)
          if (!prev.deafened && voice.muted !== prev.muted) voice.mute(prev.muted)
          paint()
        }
      }
      // Always restore ambient iOS audio session when voice feedback stops outside a call so Spotify resumes cleanly.
      syncIosAudioSession(Boolean(voice.channel || voice.call))
    }
    return false
  },
  transcribe: async (wav, live) => {
    const base = (addresses.front || net.base || '').replace(/\/$/, '')
    const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' }
    try {
      const pass = await rooftop.account.pass(new URL(base).hostname)
      if (pass) headers.Authorization = `Bearer ${pass}`
    } catch { /* open server */ }
    return fetch(`${base}/api/f/stt?lang=${encodeURIComponent(locale)}${live ? '&live=1' : ''}`, { method: 'POST', headers, body: wav })
  },
  submit: async (payload) => {
    const base = (addresses.front || net.base || '').replace(/\/$/, '')
    if (!base) return false
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    try {
      const pass = await rooftop.account.pass(new URL(base).hostname)
      if (pass) headers.Authorization = `Bearer ${pass}`
    } catch { /* open server */ }
    const res = await fetch(`${base}/api/feedback`, { method: 'POST', headers, body: JSON.stringify({ ...payload, source: 'web' }) })
    return res.ok
  },
  notify: (msg, kind) => showNoticeToast(msg, kind),
})

export const recUi = createRecUi({
  recorder,
  modalEl: $('#recmodal'),
  hudEl: $('#rechud'),
  canSendToChat: canSendMediaToChat,
  getChatTarget: mediaChatTarget,
  sendToChat: sendSavedMediaToChat,
  view: (media, url) => viewer.open({ kind: 'video', url, name: `${media.title}.${media.ext}`, type: media.mimeType, size: formatFileSize(media.size, lang) }),
  saveFile: (name, bytes, mime) => rooftop.save(name, bytes, mime),
  notify: (msg) => showNoticeToast(msg),
  onTelemetry: reportTelemetry,
  onPlaySound: (k) => sound(k),
})
recorder.onChange(() => {
  recUi.paintHud()
  paintControls()
  // The dock's tools button shows the armed clips and the recording: nothing else redraws it when they change.
  paintContactBook(win.classList.contains('has-sidebar'))
  paintHomeDock()
})
recorder.onPeerStarted((name) => {
  showNoticeToast(t.recStartedToast(name), 'warn')
})

export async function triggerStreamClip(peerId: string): Promise<void> {
  const st = recorder.state
  if (!st.supported) { showNoticeToast(t.clipUnsupported, 'warn'); return }
  if (!(voice.channel || voice.call)) return
  if (!st.videoClipsEnabled) {
    showNoticeToast(tr(
      'Les clips vidéo sont désactivés par défaut. Active-les dans Paramètres › Audio & Vidéo.',
      'Video clips are off by default. Enable them in Settings › Audio & Video.',
    ))
    return
  }
  if (st.callIsE2ee && !st.videoClipsInE2ee) {
    showNoticeToast(tr(
      'Clips vidéo désactivés dans les appels chiffrés (E2EE). Autorise-les dans Paramètres › Audio & Vidéo.',
      'Video clips are off in encrypted (E2EE) calls. Allow them in Settings › Audio & Video.',
    ))
    return
  }
  if (recorder.isPeerExcludedFromClips(peerId)) {
    showNoticeToast(tr(
      'Cette personne ne veut pas être dans les clips.',
      'This person does not want to be in clips.',
    ))
    return
  }
  const saved = await recorder.captureStreamClip(peerId, activeMediaContext())
  if (!saved) {
    showNoticeToast(tr(
      'Encore quelques secondes de stream, et tu pourras faire un clip.',
      'A few more seconds of stream and you can make a clip.',
    ))
    return
  }
  sound('tick')
  recUi.showSaved(saved)
}

export async function triggerInstantClip(): Promise<void> {
  const st = recorder.state
  if (!st.supported) { showNoticeToast(t.clipUnsupported, 'warn'); return }
  if (!(voice.channel || voice.call)) return
  // When sharing own screen with video clips active, clip own stream first (exact Desktop parity).
  if (voice.sharing && st.videoClipsActive && voice.line.me) {
    const savedVideo = await recorder.captureStreamClip(voice.line.me, activeMediaContext())
    if (savedVideo) {
      sound('tick')
      recUi.showSaved(savedVideo)
      return
    }
  }
  if (!st.clipArmed) {
    recorder.setClipArmed(true)
    showNoticeToast(t.clipBufferWarming)
    return
  }
  const saved = await recorder.captureClip(activeMediaContext())
  if (!saved) { showNoticeToast(t.clipBufferWarming); return }
  sound('tick')
  showNoticeToast(t.clipCaptured(formatClock(saved.durationMs)))
  recUi.showSaved(saved)
}

/**
 * Report, then why: stacked submenu inside `#menu`, and says when whoever runs Rooftop has it.
 */
export let reportWait: HTMLElement | null = null
type SendReport = (why: ReportWhy, detail?: string) => boolean | void
export function reportItem(send: SendReport, opts?: { requireDetail?: boolean }): HTMLButtonElement {
  return menu.sub({
    icon: 'flag',
    label: t.report,
    title: t.reportTitle,
    danger: true,
    dataset: { act: 'report' },
    build: (box) => reportForm(box, send, opts),
  })
}
/** Why, then what happened when it is asked, in the menu it is given. */
export function reportForm(box: HTMLElement, send: SendReport, opts?: { requireDetail?: boolean }): void {
  const said = menu.note(t.reportTitle, 'menuhead')
  const submit = (why: ReportWhy, detail?: string): void => {
    if (send(why, detail) === false) { said.textContent = t.cantReach; return }
    reportWait = said
    said.textContent = '…'
    box.replaceChildren(said)
    setTimeout(() => { if (reportWait === said) reportAnswered(t.cantReach) }, 8000)
  }
  box.append(said)
  for (const why of REPORT_WHYS) {
    box.append(menu.item({
      label: t.reportWhys[why],
      keepOpen: true,
      dataset: { why },
      run: () => {
        if (!opts?.requireDetail) { submit(why); return }
        said.textContent = t.reportWhys[why]
        const form = make('form', 'menu-form')
        form.addEventListener('click', (ev) => ev.stopPropagation())
        const lbl = make('label', 'menu-form-lbl', t.reportDetailLabel)
        const input = make('input', 'menu-form-in')
        input.type = 'text'
        input.maxLength = REPORT_DETAIL_MAX
        input.placeholder = t.reportDetailPlaceholder
        input.autocomplete = 'off'
        lbl.append(input)
        const go = make('button', 'b b-danger b-sm menu-form-go', t.reportDetailSend)
        go.type = 'submit'
        go.disabled = true
        input.addEventListener('input', () => { go.disabled = cleanReportDetail(input.value).length < REPORT_DETAIL_MIN })
        form.append(lbl, go)
        form.addEventListener('submit', (ev) => {
          ev.preventDefault()
          ev.stopPropagation()
          const cleaned = cleanReportDetail(input.value)
          if (cleaned.length < REPORT_DETAIL_MIN) return
          submit(why, cleaned)
        })
        box.replaceChildren(said, form, menu.note(t.reportAbuseWarn))
        requestAnimationFrame(() => { if (input.isConnected) input.focus() })
      },
    }))
  }
  box.append(menu.note(t.reportAbuseWarn))
}
/** Whoever runs Rooftop has the report, or this person reported enough today. */
function reportAnswered(words: string): void {
  const said = reportWait
  reportWait = null
  if (!said?.isConnected) return
  said.textContent = words
  said.classList.add('thanks')
  setTimeout(() => { if (said.isConnected) closeMenu() }, 3500)
}
net.on((message) => {
  if (message.t === 'reported') reportAnswered(t.reportThanks)
  else if (message.t === 'error' && message.code === 'slow_down' && reportWait) {
    reportAnswered(typeof message.wait === 'number' && message.wait > 0 ? t.reportWait(message.wait) : t.reportSlow)
  } else if (message.t === 'error' && message.code === 'detail_required' && reportWait) reportAnswered(t.reportDetailShort)
  else if (message.t === 'error' && message.code === 'bad' && reportWait) reportAnswered(tr('Signalement refusé, il n’est pas parti.', 'Report refused, it was not sent.'))
})
home.onReported(() => reportAnswered(t.reportThanks))
home.onError((code, wait) => {
  if (code === 'slow' && reportWait) reportAnswered(t.reportSlow)
  else if (code === 'slow_down' && reportWait) reportAnswered(typeof wait === 'number' && wait > 0 ? t.reportWait(wait) : t.reportSlow)
  else if (code === 'detail_required' && reportWait) reportAnswered(t.reportDetailShort)
  else if (code === 'bad' && reportWait) reportAnswered(tr('Signalement refusé, il n’est pas parti.', 'Report refused, it was not sent.'))
})

/** Someone on a Rooftop account can be a friend: write, call, accept/cancel request, or invite to room. */
function friendItems(member: Member): HTMLElement[] {
  if (member.id === net.me) return []
  if (!member.player) {
    return [
      menu.note(t.guestNoFriend),
      menu.item({
        icon: 'link',
        label: t.myLink,
        run: () => {
          void rooftop.copy(`${addresses.site}/i/@${encodeURIComponent(kept.get('rooftop.name'))}`)
          showNoticeToast(t.copied)
        },
      }),
    ]
  }
  const friend = friendNamed(member.name)
  if (friend) {
    const out: HTMLElement[] = []
    if (conversation() !== friend.id) out.push(menu.item({ icon: 'message-square', label: t.writeTo, run: () => openDm(friend.id) }))
    if (voice.call !== friend.id) out.push(menu.item({ icon: 'phone', label: t.call, run: () => callIn(friend.id) }))
    // Local nickname, kept on this device only (src/app/friends/nicknames.ts).
    out.push(menu.form({
      label: tr('Surnom', 'Nickname'),
      value: nicknameOf(friend.id),
      placeholder: friend.name,
      maxLength: 32,
      onSubmit: (value) => { setNickname(friend.id, value); paint() },
    }))
    // Private note, kept on this device only (src/app/friends/friend-notes.ts).
    out.push(menu.form({
      label: tr('Note privée', 'Private note'),
      value: noteOf(friend.id),
      maxLength: 200,
      onSubmit: (value) => { setNote(friend.id, value); paint() },
    }))
    const live = myRoom()
    if (live && !isAfk(live) && member.voice?.channel !== live.id) {
      out.push(menu.item({ icon: 'user-plus', label: t.inviteTo(live.name), run: () => { sendInviteTo(friend.id, live); showNoticeToast(t.invited) } }))
    }
    return out
  }
  const handle = verifiedHandle(member, isTrustedRooftopServer(net.base))
  const write = handle && !isBlocked(member)
    ? [menu.item({ icon: 'message-square', label: t.writeTo, run: () => home.startDm(handle) })] : []
  const incoming = friendNamed(member.name, home.asks)
  if (incoming) {
    return [
      ...write,
      menu.item({ icon: 'check', label: t.accept, run: () => home.accept(incoming.id) }),
      menu.item({ icon: 'x', label: t.refuse, run: () => home.remove(incoming.id) }),
    ]
  }
  const outgoing = friendNamed(member.name, home.asked)
  if (outgoing) {
    return [...write, menu.item({ icon: 'x', label: t.cancelAsk, run: () => home.remove(outgoing.id) })]
  }
  const adding = menu.item({
    icon: 'user-plus',
    label: t.addFriend,
    keepOpen: true,
    run: (btn) => {
      friendsState.friendTyped = member.name
      friendsState.friendFromCard = btn
      btn.disabled = true
      const lbl = btn.querySelector('.mi-lbl')
      if (lbl) lbl.textContent = t.friendAsked
      else btn.textContent = t.friendAsked
      home.add(member.name)
    },
  })
  return [...write, adding]
}

/** Someone else's screen in the same call: watch it or stop, then in a window of its own. */
function streamItems(id: string): HTMLElement[] {
  const onView = screensState.watching.includes(id)
  const popped = streamPopouts.has(id)
  return [
    menu.item({
      icon: onView ? 'screen-share-off' : 'screen-share',
      label: onView ? t.stopWatching : t.watch,
      badge: onView ? undefined : 'LIVE',
      run: () => onView ? stopWatchingStream(id) : setWatching(id),
    }),
    ...(thumb ? [] : [menu.item({
      icon: popped ? 'app-window' : 'external-link',
      label: popped ? t.streamRedock : t.streamPopout,
      run: () => popped ? streamPopouts.redock(id) : popoutStream(id),
    })]),
  ]
}
function pinCamItem(id: string): HTMLElement {
  const pinned = cameraState.pinnedCams.includes(id)
  return menu.item({
    icon: pinned ? 'minimize-2' : 'maximize-2',
    label: pinned ? t.camUnpin : t.camPin,
    run: () => togglePinCam(id),
  })
}
/** How loud one hears someone, for oneself alone: cut, and the volume. */
export function hearingItems(id: string): [HTMLElement, HTMLElement] {
  const heard = voice.listenTo(id)
  return [
    menu.item({
      icon: heard.muted ? 'volume-2' : 'volume-x',
      label: heard.muted ? t.unmuteFor : t.muteFor,
      run: () => voice.setListen(id, { ...voice.listenTo(id), muted: !heard.muted }),
    }),
    menu.slider({
      icon: 'sliders',
      label: t.volume,
      min: 0,
      max: 200,
      value: Math.round(heard.volume * 100),
      onInput: (v) => voice.setListen(id, { ...voice.listenTo(id), volume: v / 100 }),
    }),
  ]
}
/** Someone's card in a server room or chat: ONLY valid audio/video, social, and permission-gated moderation actions. */
export function personMenu(id: string, x: number, y: number, anchor?: Element | null): void {
  const self = me()
  const known = net.members.get(id)
  const live = !known ? voice.livePeers.get(id) : undefined
  const member = known ?? (live ? { id: live.id, name: live.name, admin: false, online: true } : undefined)
  const inSameVoice = id !== net.me && !!voice.channel && (member?.voice?.channel === voice.channel || voice.livePeers.has(id))
  const hasScreen = inSameVoice && (!!member?.voice?.screen || voice.shares(id))
  const hasCam = inSameVoice && (!!member?.voice?.cam || voice.cams.has(id))

  menu.openAt(x, y, (box) => {
    box.append(personHead(member))
    if (member?.mood) box.append(make('p', 'mood-note', member.mood))
    if (member) {
      box.append(menu.item({
        icon: 'user',
        label: tr('Voir le profil', 'View profile'),
        run: () => openProfileCard({ memberId: id }),
      }))
    }
    if (id === net.me) {
      box.append(
        menu.sep(),
        ...photoItems(),
        menu.item({
          icon: 'pencil',
          label: t.changeName,
          run: () => { navigationState.door = 'name'; navigationState.note = ''; paint() },
        }),
        menu.item({
          icon: 'settings',
          label: t.profileSettings,
          run: () => openSettingsAt('profile'),
        }),
      )
      return
    }
    const there = member?.voice ? net.channels.find((one) => one.id === member.voice!.channel) : undefined
    const activeCtxRoom = there ?? rooms().find((r) => r.id === searchState.readRoom) ?? myRoom()
    // In the room they are seen in, by the same steps as the server: who is above them acts; its owner names its mods.
    const ctxRoom = activeCtxRoom && !isAfk(activeCtxRoom) ? activeCtxRoom : undefined
    // Allow moving a member OUT of an AFK voice channel too.
    const moveFromRoom = there ?? ctxRoom
    const canMoveMember = !!(moveFromRoom && member && member.voice && outranksIn(moveFromRoom, self, member, net.roles) && canIn(self, moveFromRoom, PERM.MODERATE_VOICE, net.roles))
    const canVoiceKick = !!(inSameVoice && ctxRoom && member && mayKickInRoom(ctxRoom, self, member, true, net.roles))
    if (inSameVoice) {
      const [muteItem, volumeItem] = hearingItems(id)
      box.append(menu.section(t.menuAudio))
      if (!voiceAway()) appendVoiceTranslation(box, id)
      if (hasScreen) {
        box.append(...streamItems(id))
      }
      if (hasCam) {
        box.append(pinCamItem(id))
      }
      box.append(
        muteItem,
        ...(canVoiceKick && ctxRoom && member ? [menu.item({
          icon: 'user-x',
          label: t.roomDisconnectVoice,
          danger: true,
          run: () => net.send({ t: 'room', op: 'kick', channel: ctxRoom.id, member: member.id }),
        })] : []),
        volumeItem,
      )
    }
    if (member) {
      const social = friendItems(member)
      if (social.length) box.append(menu.section(t.menuSocial), ...social)
    }
    const pCaps = placeCaps()
    const canRoomModBase = !!(ctxRoom && member && member.id !== net.me && outranksIn(ctxRoom, self, member, net.roles))
    const canRoomVoiceMod = !!(canRoomModBase && ctxRoom && canIn(self, ctxRoom, PERM.MODERATE_VOICE, net.roles))
    const canRoomTimeout = !!(canRoomModBase && ctxRoom && canIn(self, ctxRoom, PERM.TIMEOUT, net.roles))
    const canRoomBan = !!(canRoomModBase && ctxRoom && canIn(self, ctxRoom, PERM.TIMEOUT_BAN, net.roles))
    const canRoomModAct = canRoomVoiceMod || canRoomTimeout || canRoomBan
    // Only a room with an owner has mods of its own: elsewhere the place's « Nommer modo » is the one line.
    const ctxRoomOwner = ctxRoom?.owner ? net.members.get(ctxRoom.owner) ?? null : null
    const canToggleRoomMod = !!(ctxRoom?.owner && member && channelCaps(ctxRoom).manageRoomMods && mayNameRoomMod(ctxRoom, self, member, ctxRoomOwner, net.roles))
    // Server-wide mod role (allowed on both private servers and the shared hub by `server/place/messages/moderation.ts` `moderate`).
    const canToggleServerMod = !!(member && !member.bot && pCaps.manageRoles && isPlaceAdmin(self) && outranks(member))
    // The place's own kick/ban and ownership transfer: directly from server-authoritative `placeCaps()`.
    const canTransferOwner = !!(
      pCaps.transferServer
      && member
      && member.id !== net.me
      && !member.admin
      && !member.bot
      && !member.left
      && !member.banned
      && member.player
    )
    const canServerBan = pCaps.banMembers && canBanFromServer(self, member, net.roles)
    const canServerRemove = Boolean(pCaps.removeMembers && canServerBan)
    const canRenameTarget = canRenameOtherMember(self, member, pCaps, net.roles)
    const canSetTargetMood = canEditOtherMemberMood(self, member, pCaps, net.roles, true)
    const canClearTargetMood = canEditOtherMemberMood(self, member, pCaps, net.roles, false) && Boolean(cleanMood(member?.mood ?? ''))
    const canEditProfile = canRenameTarget || canSetTargetMood || canClearTargetMood
    const assignableRoles = member && !member.bot && online()
      ? net.roles.filter((r) => canAssignRoleTo(self, member, r, net.roles))
      : []
    const hasRolesSub = assignableRoles.length > 0
    // Suppress duplicate Make/Remove mod when the unified Roles submenu exposes Moderator.
    const showLegacyServerMod = canToggleServerMod && !assignableRoles.some((r) => r.id === SYSTEM_ROLE_IDS.MOD)
    if (canRoomModAct || canToggleRoomMod || showLegacyServerMod || hasRolesSub || canTransferOwner || canServerBan || canEditProfile) {
      box.append(menu.section(t.menuModeration))
      if (hasRolesSub && member) {
        const roleLang = lang === 'fr' ? 'fr' : 'en'
        const canOpenRolesModal = pCaps.manageRoles
        let rolesBtn: HTMLButtonElement | null = null
        rolesBtn = menu.sub({
          icon: 'shield',
          label: tr('Rôles', 'Roles'),
          title: `${tr('Rôles', 'Roles')} · ${member.name}`,
          badge: memberRolesSummary(member, net.roles, roleLang),
          build: (subBox) => {
            subBox.append(buildRolesSubmenu({
              getActor: () => me(),
              getTarget: () => net.members.get(id),
              getRoles: () => net.roles,
              lang: roleLang,
              tr,
              send: (msg) => net.send(msg),
              onSummaryChange: (summary) => {
                if (!rolesBtn?.isConnected) return
                let badge = rolesBtn.querySelector<HTMLElement>('.mi-badge')
                if (summary) {
                  if (!badge) {
                    badge = document.createElement('span')
                    badge.className = 'mi-badge'
                    const chev = rolesBtn.querySelector('.mi-chev')
                    rolesBtn.insertBefore(badge, chev)
                  }
                  badge.textContent = summary
                } else {
                  badge?.remove()
                }
              },
              ...(canOpenRolesModal ? { onManageRoles: () => { menu.close(); rolesModal.open() } } : {}),
            }))
          },
        })
        box.append(rolesBtn)
      }
      if (canEditProfile && member) {
        if (canRenameTarget) {
          box.append(menu.sub({
            icon: 'pencil',
            label: canSetTargetMood ? t.editMemberProfile : t.renameThem,
            title: canSetTargetMood ? t.editMemberProfile : t.renameThem,
            build: (subBox) => {
              subBox.append(menu.form({
                label: t.renameThem,
                value: member.name,
                maxLength: NAME_MAX,
                ...(canSetTargetMood ? {
                  secondary: {
                    label: t.editMemberMood,
                    value: member.mood ?? '',
                    placeholder: t.editMemberMoodPlaceholder,
                    maxLength: MOOD_MAX,
                  },
                } : {}),
                submitLabel: t.menuSave,
                onSubmit: (rawName, rawMood) => {
                  const nextName = rawName.trim()
                  if (nextName && nextName !== member.name) net.send({ t: 'rename', member: id, name: nextName })
                  if (canSetTargetMood && rawMood !== undefined) {
                    const nextMood = cleanMood(rawMood)
                    const prevMood = cleanMood(member.mood ?? '')
                    if (nextMood !== prevMood) net.send({ t: 'set_mood', member: id, mood: nextMood })
                  }
                },
              }))
              if (!canSetTargetMood && canClearTargetMood) {
                subBox.append(menu.sep(), menu.item({
                  icon: 'trash-2',
                  label: tr('Effacer la phrase', 'Clear phrase'),
                  danger: true,
                  run: () => net.send({ t: 'set_mood', member: id, mood: '' }),
                }))
              }
            },
          }))
        } else if (canClearTargetMood) {
          box.append(menu.item({
            icon: 'trash-2',
            label: tr('Effacer la phrase', 'Clear phrase'),
            danger: true,
            run: () => net.send({ t: 'set_mood', member: id, mood: '' }),
          }))
        }
      }
      if (canToggleRoomMod && ctxRoom && member) {
        const isModHere = !!ctxRoom.mods?.includes(member.id)
        box.append(menu.item({
          icon: 'shield',
          label: isModHere ? t.roomUnmakeMod : t.roomMakeMod,
          run: () => net.send({ t: 'room', op: isModHere ? 'unmod' : 'mod', channel: ctxRoom.id, member: member.id }),
        }))
      }
      if (canRoomModAct && ctxRoom && member) {
        const roomOp = (op: 'mute' | 'unmute' | 'deafen' | 'undeafen' | 'unpause' | 'kick' | 'ban', extra: { purge?: boolean } = {}): void =>
          net.send({ t: 'room', op, channel: ctxRoom.id, member: member.id, ...extra })
        if (canRoomVoiceMod) {
          // « Give the floor back » for a mic a mod cut (in the room or gone from it); « mute » for one in the room.
          if (ctxRoom.hushed?.includes(member.id)) box.append(menu.item({ icon: 'mic', label: t.roomUnmuteUser, run: () => roomOp('unmute') }))
          else if (member.voice?.channel === ctxRoom.id) box.append(menu.item({ icon: 'mic-off', label: t.roomMuteUser, run: () => roomOp('mute') }))
          if (ctxRoom.serverDeafened?.includes(member.id)) box.append(menu.item({ icon: 'headphones', label: t.roomUndeafenUser, run: () => roomOp('undeafen') }))
          else if (member.voice?.channel === ctxRoom.id) box.append(menu.item({ icon: 'headphone-off', label: t.roomDeafenUser, run: () => roomOp('deafen') }))
        }
        if (canRoomTimeout) {
          const pausedUntil = ctxRoom.pauses?.[member.id]
          if (pausedUntil && pausedUntil > Date.now()) {
            box.append(menu.item({ icon: 'play', label: t.unpauseUser(stamp(pausedUntil)), run: () => roomOp('unpause') }))
          } else {
            box.append(menu.sub({
              icon: 'pause',
              label: t.pauseUser,
              build: (subBox) => {
                for (const minutes of PAUSE_MINUTES) {
                  subBox.append(menu.item({ label: t.pauseFor(minutes), run: () => net.send({ t: 'room', op: 'pause', channel: ctxRoom.id, member: member.id, minutes }) }))
                }
              },
            }))
          }
        }
        if (canRoomVoiceMod) {
          const destinations = member.voice
            ? rooms().filter((r) => r.id !== member.voice!.channel && outranksIn(r, self, member, net.roles) && canIn(self, r, PERM.MODERATE_VOICE, net.roles))
            : []
          if (destinations.length) {
            box.append(menu.sub({
              icon: 'arrow-right',
              label: t.moveToSub,
              badge: String(destinations.length),
              build: (subBox) => {
                for (const room of destinations) {
                  subBox.append(menu.item({ icon: 'audio-lines', label: room.name, run: () => net.send({ t: 'move', member: id, channel: room.id }) }))
                }
              },
            }))
          }
          if (!canVoiceKick && member.voice?.channel === ctxRoom.id) {
            box.append(menu.item({ icon: 'user-x', label: t.roomKick, danger: true, run: () => roomOp('kick') }))
          }
        }
        if (canRoomBan) {
          box.append(
            menu.item({ icon: 'ban', label: t.roomBan, danger: true, run: () => roomOp('ban') }),
            menu.item({ icon: 'trash-2', label: t.roomBanWipe, danger: true, run: () => roomOp('ban', { purge: true }) }),
          )
        }
      } else if (canMoveMember && member && member.voice) {
        const destinations = rooms().filter((r) => r.id !== member.voice!.channel && outranksIn(r, self, member, net.roles) && canIn(self, r, PERM.MODERATE_VOICE, net.roles))
        if (destinations.length) {
          box.append(menu.sub({
            icon: 'arrow-right',
            label: t.moveToSub,
            badge: String(destinations.length),
            build: (subBox) => {
              for (const room of destinations) {
                subBox.append(menu.item({ icon: 'audio-lines', label: room.name, run: () => net.send({ t: 'move', member: id, channel: room.id }) }))
              }
            },
          }))
        }
      }
      if (showLegacyServerMod && member) {
        const isServerMod = member.roleIds?.length ? member.roleIds.includes(SYSTEM_ROLE_IDS.MOD) : Boolean(member.mod)
        box.append(menu.item({
          icon: 'shield',
          label: isServerMod ? t.unmakeMod : t.makeMod,
          run: () => net.send({ t: 'moderate', op: isServerMod ? 'unmod' : 'mod', member: id }),
        }))
      }
      if (canTransferOwner && member) {
        const targetName = member.name
        const serverName = net.info?.name || tr('ce serveur', 'this server')
        box.append(menu.sub({
          icon: 'crown',
          label: tr('Transférer la propriété', 'Transfer ownership'),
          title: tr('Transférer la propriété', 'Transfer ownership'),
          danger: true,
          build: (subBox) => {
            subBox.append(
              menu.note(tr(
                `${targetName} deviendra propriétaire de ${serverName}. Tu passeras Admin et seul ${targetName} pourra te rendre la propriété.`,
                `${targetName} will become the owner of ${serverName}. You will become Admin and only ${targetName} can transfer ownership back.`,
              )),
              menu.item({
                icon: 'crown',
                label: tr('Confirmer le transfert', 'Confirm transfer'),
                danger: true,
                run: () => net.send({ t: 'moderate', op: 'transfer', member: id }),
              }),
            )
          },
        }))
      }
      if (canServerBan && member) {
        if (canServerRemove) {
          box.append(menu.item({ icon: 'user-x', label: t.remove, danger: true, run: () => net.send({ t: 'moderate', op: 'remove', member: id }) }))
        }
        box.append(menu.item({ icon: 'ban', label: t.ban, danger: true, run: () => net.send({ t: 'moderate', op: 'ban', member: id }) }))
      }
    }
    if (mayOpenTeamPage() && member && !member.bot) {
      box.append(
        menu.sep(),
        menu.item({
          icon: 'shield',
          label: tr('Fiche admin (éditer, sanctions)', 'Admin profile (edit, sanctions)'),
          run: () => openTeamPage(member.name),
        }),
      )
    }
    if (member && member.id !== net.me && !member.bot) {
      const blocked = isBlocked(member)
      const ignored = isMemberIgnored(member.id, member.name)
      box.append(menu.sep(), menu.item({
        icon: 'volume-x',
        label: ignored ? tr('Ne plus ignorer', 'Stop ignoring') : tr('Ignorer', 'Ignore'),
        run: () => { setMemberIgnored(member.id, member.name, !ignored); paint() },
      }))
      if (blocked) box.append(menu.item({ icon: 'ban', label: t.unblock, run: () => unblockMember(member) }))
      else if (home.me && blockIdOf(member)) box.append(menu.item({ icon: 'ban', label: t.block, danger: true, run: () => openProfileCard({ memberId: id, ask: 'block' }) }))
    } else box.append(menu.sep())
    box.append(reportItem((why, detail) => net.send({ t: 'report', why, member: id, ...(ctxRoom ? { channel: ctxRoom.id } : {}), ...(detail ? { detail } : {}) }), { requireDetail: true }))
  }, { tag: `person:${id}`, anchor, classes: ['person'], dataset: { person: id }, ariaLabel: member?.name ?? id })
}

/** Someone in a 1:1 DM or Group call strip: per-person volume, mute, screen/cam watch, and social actions. */
export function callSeatMenu(id: string, x: number, y: number, anchor?: Element | null): void {
  const conv = conversation()
  const who = personOf(id)
  const isMe = id === home.me
  const inThisCall = !!conv && voice.call === conv
  const seat = conv ? home.calls.get(conv)?.find((p) => p.id === id) : undefined
  const isFriend = home.friends.has(id)

  menu.openAt(x, y, (box) => {
    box.append(menu.head(personFace(id), isMe ? `${who.name} (${t.you})` : who.name, inThisCall ? t.inCall(home.calls.get(conv!)?.length ?? 1) : undefined))
    if (isMe) {
      box.append(
        menu.sep(),
        menu.item({ icon: voice.camera ? 'video-off' : 'video', label: voice.camera ? t.camOff : t.camOn, run: () => void toggleCamera() }),
        ...(voice.camera ? [menu.item({ icon: 'refresh-cw', label: t.camFlip, run: () => void voice.flipCamera() })] : []),
        menu.item({ icon: 'settings', label: t.profileSettings, run: () => openSettingsAt('profile') }),
      )
      return
    }
    if (inThisCall) {
      box.append(menu.section(t.menuAudio))
      if (seat?.screen || voice.shares(id)) {
        box.append(...streamItems(id))
      }
      if (seat?.cam || voice.cams.has(id)) {
        box.append(pinCamItem(id))
      }
      box.append(...hearingItems(id))
    }
    if (isFriend && conversation() !== id) {
      box.append(menu.section(t.menuSocial), menu.item({ icon: 'message-square', label: t.writeTo, run: () => openDm(id) }))
    } else if (!isFriend && !home.asked.has(id) && !home.asks.has(id)) {
      box.append(menu.section(t.menuSocial), menu.item({ icon: 'user-plus', label: t.addFriend, run: () => { home.add(who.name); showNoticeToast(t.friendAsked) } }))
    }
    if (conv) {
      box.append(
        menu.sep(),
        menu.item({ icon: 'user', label: tr('Voir le profil', 'View profile'), run: () => openProfileCard({ friendId: id }) }),
        reportItem((why, detail) => home.report(id, why, undefined, detail), { requireDetail: true }),
        home.blocked.has(id)
          ? menu.item({ icon: 'ban', label: t.unblock, run: () => unblockHomePerson(home.blocked.get(id)!) })
          : menu.item({ icon: 'ban', label: t.block, danger: true, run: () => openProfileCard({ friendId: id, ask: 'block' }) }),
      )
    }
  }, { tag: `callseat:${id}`, anchor, classes: ['person'], dataset: { person: id }, ariaLabel: who.name })
}
