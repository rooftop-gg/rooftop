/** Who is live, the call funnel, and the toasts about voice and the microphone. */
import { play as sound } from '../../runtime/sounds'
import { icon } from '../../icons'
import { plainGlyphButton, textButton } from '../../buttons'
import { t } from '../../words'
import { win } from '../../scene'
import { $, make, net, voice, voiceNet } from '../core'
import '../shell'
import {
  defaultAvatar, friendEventsState, home, isAlertsSilenced, personOf, resolveAvatarUrl, screensState, setWatching,
  trackZenhook,
} from '../index'

export function isStreamerLive(id: string): boolean {
  if (id === voice.line.me) return voice.sharing
  if (voice.shares(id)) return true
  if (voice.channel) {
    const m = net.members.get(id)
    return Boolean(m?.online && m.voice?.channel === voice.channel && m.voice?.screen)
  }
  if (voice.call) {
    return Boolean(home.calls.get(voice.call)?.some((p) => p.id === id && p.screen))
  }
  return false
}
function activeStreamers(): { scope: string; ids: Set<string> } {
  const ids = new Set<string>()
  if (voice.channel) {
    const scope = `room:${net.base}:${voice.channel}`
    if (voice.sharing && voice.line.me) ids.add(voice.line.me)
    for (const m of net.members.values()) {
      if (m.online && m.voice?.channel === voice.channel && (m.voice?.screen || voice.shares(m.id))) ids.add(m.id)
    }
    return { scope, ids }
  }
  if (voice.call) {
    const scope = `call:${voice.call}`
    if (voice.sharing && voice.line.me) ids.add(voice.line.me)
    for (const p of home.calls.get(voice.call) ?? []) {
      if (p.screen || voice.shares(p.id)) ids.add(p.id)
    }
    return { scope, ids }
  }
  return { scope: '', ids }
}
/** Zenhook call funnel deduplication: each call session fires call_joined and call_with_stream at most once. */
let funnelCallScope = ''
let funnelCallJoined = false
let funnelCallStream = false
export function syncCallFunnel(): void {
  if (!voice.channel && !voice.call) {
    funnelCallScope = ''
    funnelCallJoined = false
    funnelCallStream = false
    return
  }
  const mode: 'room' | 'dm' = voice.call ? 'dm' : 'room'
  const scope = voice.call ? `dm:${voice.call}` : `room:${voiceNet.base}:${voice.channel}`
  if (scope !== funnelCallScope) {
    funnelCallScope = scope
    funnelCallJoined = false
    funnelCallStream = false
  }
  const peerIds = new Set<string>()
  const meId = voice.call ? (home.me || voice.line.me || '') : (voiceNet.me || voice.line.me || '')
  if (meId) peerIds.add(meId)
  if (voice.call) {
    for (const p of home.calls.get(voice.call) ?? []) peerIds.add(p.id)
  } else if (voice.channel) {
    for (const m of voiceNet.members.values()) {
      if (m.voice?.channel === voice.channel && (m.online || !!m.voice.reconnecting)) peerIds.add(m.id)
    }
  }
  for (const peer of voice.livePeers.values()) peerIds.add(peer.id)
  const peers = peerIds.size
  if (peers < 2) return
  if (!funnelCallJoined) {
    funnelCallJoined = true
    trackZenhook('call_joined', { mode, peers })
  }
  if (!funnelCallStream) {
    const selfStreaming = voice.sharing
    const otherStreaming = voice.call
      ? [...peerIds].some((id) => id !== meId && (voice.shares(id) || Boolean(home.calls.get(voice.call!)?.some((p) => p.id === id && p.screen))))
      : [...peerIds].some((id) => id !== meId && (voice.shares(id) || Boolean(voiceNet.members.get(id)?.voice?.screen)))
    if (selfStreaming || otherStreaming) {
      funnelCallStream = true
      trackZenhook('call_with_stream', { mode, role: selfStreaming ? 'streamer' : 'viewer' })
    }
  }
}
export function dismissLiveToast(id: string): void {
  $(`#toaststack [data-toast="live:${CSS.escape(id)}"]`)?.remove()
}
export function evictOldestTransientToast(stack: Element, limit: number): void {
  while (stack.children.length >= limit) {
    const victim = [...stack.children].find((el) => (el as HTMLElement).dataset?.toast !== 'mic-suggest')
    if (!victim) break
    victim.remove()
  }
}
/** A card that leaves by itself after `ms`, or at once by its cross or by `leave`. */
export function passingToast(card: HTMLElement, ms: number): { closeBtn: HTMLButtonElement; leave: () => void } {
  const leave = (): void => {
    clearTimeout(timer)
    if (!card.isConnected || card.classList.contains('out')) return
    card.classList.add('out')
    setTimeout(() => card.remove(), 200)
  }
  const timer = setTimeout(leave, ms)
  const closeBtn = plainGlyphButton('b b-quiet b-icon b-sm toast-x', 'x', t.close, (event) => { event.stopPropagation(); leave() })
  return { closeBtn, leave }
}
export function showNoticeToast(message: string, tone: 'info' | 'warn' = 'info', action?: { label: string; run: () => void }, ms?: number): HTMLElement | undefined {
  const stack = $('#toaststack')
  if (!stack || !message) return undefined
  // Said once: the same words still on screen (two refusals of one click, two connections) are not said again.
  const same = [...stack.querySelectorAll<HTMLElement>('.notice-toast:not(.out) .notice-toast-text')].find((one) => one.textContent === message)
  if (same && !action) return same.closest<HTMLElement>('.notice-toast') ?? undefined
  evictOldestTransientToast(stack, 3)
  const card = make('div', `toast-card notice-toast ${tone}`)
  card.setAttribute('role', 'status')
  const ico = make('i', 'notice-toast-ico')
  ico.innerHTML = icon(tone === 'warn' ? 'info' : 'check')
  const body = make('span', 'notice-toast-text', message)
  const { closeBtn, leave } = passingToast(card, ms ?? (action ? 6500 : 3600))
  card.append(ico, body)
  if (action) {
    const actBtn = textButton('b b-soft b-sm notice-toast-act', action.label, (event) => { event.stopPropagation(); leave(); action.run() })
    card.append(actBtn)
  }
  card.append(closeBtn)
  stack.append(card)
  return card
}
export function showPermissionBlockedToast(kind: 'mic' | 'camera' | 'notify'): void {
  const msg = kind === 'camera' ? t.camDenied : kind === 'notify' ? t.notifyBlocked : t.micDenied
  showNoticeToast(msg, 'warn')
}
export function checkVoiceMicError(): void {
  if (!voice.micError) return
  if (voice.micError === 'denied') showPermissionBlockedToast('mic')
  else showNoticeToast(t.micMissing, 'warn')
  voice.clearMicError()
}
export function syncMicSuggestionToast(): void {
  const stack = $('#toaststack')
  if (!stack) return
  const existing = stack.querySelector<HTMLElement>('[data-toast="mic-suggest"]')
  const s = voice.micSuggestion
  if (!s) {
    existing?.remove()
    return
  }
  if (existing && existing.dataset.deviceId === s.deviceId) return
  existing?.remove()
  evictOldestTransientToast(stack, 4)
  const card = make('div', 'toast-card notice-toast warn mic-suggest-toast')
  card.dataset.toast = 'mic-suggest'
  card.dataset.deviceId = s.deviceId
  card.setAttribute('role', 'status')
  const ico = make('i', 'notice-toast-ico')
  ico.innerHTML = icon('mic')
  const body = make('span', 'notice-toast-text', t.micSwitchDetected(s.label))
  const actBtn = textButton('b b-pri b-sm notice-toast-act', t.micSwitchBtn, (event) => {
    event.stopPropagation()
    const chosenId = s.deviceId
    const chosenLabel = s.label
    const prevInput = voice.devices.input
    card.remove()
    void voice.acceptMicSuggestion().then((res) => {
      if (res === 'switched') {
        showNoticeToast(t.micSwitchedToast(chosenLabel), 'info', {
          label: t.undo,
          run: () => {
            if (voice.devices.input === chosenId) void voice.choose('input', prevInput, { silent: true, dismissId: chosenId })
          },
        })
      } else if (res === 'failed') showNoticeToast(t.micSwitchFailed, 'warn')
    }).catch(() => showNoticeToast(t.micSwitchFailed, 'warn'))
  })
  const closeBtn = plainGlyphButton('b b-quiet b-icon b-sm toast-x', 'x', t.close, (event) => {
    event.stopPropagation()
    card.remove()
    voice.dismissMicSuggestion()
  })
  card.append(ico, body, actBtn, closeBtn)
  stack.append(card)
}
function showLiveToast(id: string): void {
  const stack = $('#toaststack')
  if (!stack || win.classList.contains('login') || screensState.watching.includes(id) || isAlertsSilenced()) return
  const member = voice.call ? undefined : net.members.get(id)
  const person = voice.call ? personOf(id) : undefined
  const name = member?.name ?? person?.name
  if (!name) return
  const key = `live:${id}`
  stack.querySelector(`[data-toast="${CSS.escape(key)}"]`)?.remove()
  evictOldestTransientToast(stack, 2)

  const card = make('div', 'toast-card live-toast')
  card.dataset.toast = key
  card.setAttribute('role', 'status')

  const ava = make('span', 'live-toast-ava')
  const photo = resolveAvatarUrl(member?.avatar, 'server') ?? person?.picture ?? defaultAvatar(name)
  ava.style.backgroundImage = `url("${photo}")`
  const meta = make('span', 'toast-meta')
  const title = make('span', 'live-toast-head')
  title.append(make('b', '', name), make('em', 'live-pill-mini', 'LIVE'))
  meta.append(title, make('small', '', t.wentLive))

  const go = make('button', 'b b-danger b-sm toast-act', t.watchNow)
  go.type = 'button'
  const { closeBtn, leave } = passingToast(card, 6500)
  const watchNow = (): void => {
    leave()
    if (!screensState.watching.includes(id) && isStreamerLive(id)) setWatching(id)
  }
  go.addEventListener('click', (event) => { event.stopPropagation(); watchNow() })
  card.addEventListener('click', watchNow)
  card.append(ava, meta, go, closeBtn)
  stack.append(card)
}
export function soundScreens(): void {
  const { scope, ids: now } = activeStreamers()
  if (scope !== friendEventsState.liveScope) {
    friendEventsState.liveScope = scope
    friendEventsState.screensKnown = now
    return
  }
  if (!scope) { friendEventsState.screensKnown = now; return }
  const started = [...now].filter((id) => !friendEventsState.screensKnown.has(id))
  const stopped = [...friendEventsState.screensKnown].filter((id) => !now.has(id))
  if (started.length) {
    if (!isAlertsSilenced() || started.includes(voice.line.me ?? '')) sound('shareOn')
    for (const id of started) {
      if (id !== voice.line.me && !screensState.watching.includes(id)) showLiveToast(id)
    }
  } else if (stopped.length) {
    if (!isAlertsSilenced() || stopped.includes(voice.line.me ?? '')) sound('shareOff')
    for (const id of stopped) dismissLiveToast(id)
  }
  friendEventsState.screensKnown = now
}
