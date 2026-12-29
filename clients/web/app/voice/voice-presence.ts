/** Who is in voice and the invite banner. */
import { play as sound, announce } from '../../runtime/sounds'
import { VoicePresenceTracker } from '../../runtime/voice/presence-tracker'
import { type Channel } from '../../../../shared/protocol'
import { t, lang } from '../../words'
import { win } from '../../scene'
import { $, make, net, voice } from '../core'
import '../shell'
import {
  defaultAvatar, friendNamed, home, iconButton, isAlertsSilenced, joiningState, online,
  paint, personOf, recentSanctioned, resolveAvatarUrl, roomMembers, showNoticeToast,
} from '../index'

function showVoicePresenceToast(name: string, photo: string | undefined, kind: 'join' | 'leave'): void {
  const stack = $('#toaststack')
  if (!stack || win.classList.contains('login') || isAlertsSilenced()) return
  while (stack.children.length >= 3) stack.firstElementChild?.remove()
  const cardEl = make('div', `toast-card voice-toast ${kind}`)
  cardEl.setAttribute('role', 'status')
  const ava = make('span', 'voice-toast-ava')
  ava.style.backgroundImage = `url("${photo || defaultAvatar(name)}")`
  const dot = make('i', 'voice-toast-dot')
  ava.append(dot)
  const body = make('span', 'voice-toast-text', kind === 'join' ? t.voiceJoinedToast(name) : t.voiceLeftToast(name))
  const dismiss = (): void => {
    if (!cardEl.isConnected || cardEl.classList.contains('out')) return
    cardEl.classList.add('out')
    setTimeout(() => cardEl.remove(), 200)
  }
  setTimeout(dismiss, 3200)
  cardEl.append(ava, body)
  stack.append(cardEl)
}

/** Tab-independent tracker for people arriving in or leaving our active voice room or DM/group call. */
const voicePresenceTracker = new VoicePresenceTracker()
export function syncVoicePresence(): void {
  let scope = ''
  const current = new Map<string, { name: string; photo?: string }>()
  if (voice.channel) {
    if (!online()) {
      voicePresenceTracker.markOffline()
      return
    }
    scope = `room:${net.base}:${voice.channel}`
    for (const m of roomMembers(voice.channel)) {
      if (m.id === net.me) continue
      current.set(m.id, { name: m.name, photo: resolveAvatarUrl(m.avatar, 'server', m.name)! })
    }
  } else if (voice.call) {
    if (!home.connected) {
      voicePresenceTracker.markOffline()
      return
    }
    scope = `call:${voice.call}`
    for (const seat of home.calls.get(voice.call) ?? []) {
      if (seat.id === home.me) continue
      const who = personOf(seat.id)
      current.set(seat.id, { name: who.name, photo: who.picture ?? defaultAvatar(who.name) })
    }
  }

  const { joined: joinedPeers, left: leftPeers } = voicePresenceTracker.update(scope, current)

  if (joinedPeers.length) {
    const first = joinedPeers[0]!
    const labelName = joinedPeers.length > 1 ? `${first.name} (+${joinedPeers.length - 1})` : first.name
    if (!voice.deafened) {
      sound('join')
      announce(t.voiceJoinedToast(first.name), lang)
    }
    showVoicePresenceToast(labelName, first.photo, 'join')
  } else if (leftPeers.length) {
    const first = leftPeers[0]!
    const labelName = leftPeers.length > 1 ? `${first.name} (+${leftPeers.length - 1})` : first.name
    const now = Date.now()
    const onlySanctioned = leftPeers.every((p) => {
      const at = recentSanctioned.get(p.id)
      return at !== undefined && now - at < 3000
    })
    if (!voice.deafened && !onlySanctioned) {
      sound('leave')
      announce(t.voiceLeftToast(first.name), lang)
    }
    showVoicePresenceToast(labelName, first.photo, 'leave')
  }
}

export function paintInviteBanner(room: Channel | undefined): void {
  const host = $('#invitebanner')
  if (!room || joiningState.inviteBannerRoom !== room.id) {
    host.hidden = true
    if (host.dataset.shown) { host.dataset.shown = ''; host.replaceChildren() }
    return
  }
  const strangers = roomMembers(room.id).filter((m) => m.id !== net.me && m.player && !friendNamed(m.name) && !friendNamed(m.name, home.asked) && !friendNamed(m.name, home.asks))
  const sig = `${room.id}|${room.name}|${strangers.map((s) => s.name).join(',')}|${lang}`
  host.hidden = false
  if (host.dataset.shown === sig) return
  host.dataset.shown = sig
  const txt = make('span', 'ib-txt', t.invitedBanner(room.name))
  const acts = make('div', 'ib-acts')
  if (strangers.length) {
    const label = strangers.slice(0, 2).map((s) => s.name).join(', ') + (strangers.length > 2 ? ` +${strangers.length - 2}` : '')
    const addBtn = make('button', 'b b-soft b-sm ib-add', t.inviteAddPeople(label))
    addBtn.type = 'button'
    addBtn.addEventListener('click', () => {
      for (const s of strangers) home.add(s.name)
      showNoticeToast(t.friendAsked)
      joiningState.inviteBannerRoom = null
      paint()
    })
    acts.append(addBtn)
  }
  const dismiss = make('button', 'b b-quiet b-icon b-sm ib-x')
  dismiss.type = 'button'
  iconButton(dismiss, 'x', t.close)
  dismiss.addEventListener('click', () => { joiningState.inviteBannerRoom = null; paint() })
  acts.append(dismiss)
  host.replaceChildren(txt, acts)
}
