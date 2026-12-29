/** Live voice channel & call timer resolution and zero-thrash 1-second DOM ticker. */
import type { Channel } from '../../../../shared/protocol'
import { formatVoiceTimer, resolveVoiceTimerStart } from '../../../../shared/voice-timer'
import { net, voice, voiceNet } from '../core'
import { home, voiceAway } from '../index'

const VTIMER_ATTR = 'data-vtimer-since'
let tickHandle: number | null = null

function tickVisibleTimers(): void {
  if (typeof document === 'undefined') {
    stopVoiceTimerTicker()
    return
  }
  syncVoiceTimerTicker()
}

export function stopVoiceTimerTicker(): void {
  if (tickHandle !== null) {
    window.clearInterval(tickHandle)
    tickHandle = null
  }
}

export function ensureVoiceTimerTicker(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  if (tickHandle !== null) return
  tickHandle = window.setInterval(tickVisibleTimers, 1000)
}

/**
 * Re-sync visible voice timers after layout changes (e.g. closing Settings/Games/Loot):
 * immediately refreshes visible nodes and restarts the 1s ticker whenever any live timer is visible.
 */
export function syncVoiceTimerTicker(): void {
  if (typeof document === 'undefined') return
  const nodes = document.querySelectorAll<HTMLElement>(`[${VTIMER_ATTR}]`)
  if (!nodes.length) {
    stopVoiceTimerTicker()
    return
  }
  const now = Date.now()
  let visibleCount = 0
  for (const el of nodes) {
    if (el.closest('[hidden]')) {
      if (el.closest('.menu')) el.removeAttribute(VTIMER_ATTR)
      continue
    }
    const raw = Number(el.getAttribute(VTIMER_ATTR))
    const text = formatVoiceTimer(raw, now)
    if (text === null) {
      el.removeAttribute(VTIMER_ATTR)
      if (el.textContent !== '') el.textContent = ''
      continue
    }
    visibleCount += 1
    if (el.textContent !== text) el.textContent = text
  }
  if (visibleCount > 0) ensureVoiceTimerTicker()
  else stopVoiceTimerTicker()
}

/** Resolve the authoritative start timestamp (epoch ms) for the user's currently active voice channel or DM call. */
export function activeVoiceTimerStart(): number | null {
  if (voice.call) {
    return resolveVoiceTimerStart(home.callStartedAt.get(voice.call), voice.joinedAt)
  }
  if (voice.channel) {
    const room = voiceNet.channels.find((c) => c.id === voice.channel)
      ?? (!voiceAway() ? net.channels.find((c) => c.id === voice.channel) : undefined)
    return resolveVoiceTimerStart(room?.voiceStartedAt, voice.joinedAt)
  }
  return null
}

/** Resolve the live start timestamp (epoch ms) for a voice channel row/header (`null` when unoccupied). */
export function roomVoiceTimerStart(room: Channel | undefined, occupantCount: number): number | null {
  if (!room || room.kind !== 'voice' || occupantCount <= 0) return null
  const isMine = !voiceAway() && voice.channel === room.id
  return resolveVoiceTimerStart(room.voiceStartedAt, isMine ? voice.joinedAt : null)
}

/** Resolve the live start timestamp (epoch ms) for an active DM or group call. */
export function dmCallTimerStart(convId: string): number | null {
  const isMine = voice.call === convId
  return resolveVoiceTimerStart(home.callStartedAt.get(convId), isMine ? voice.joinedAt : null)
}

/** Stamp an element with a live-ticking voice timer (or clear it when `since` is null). */
export function stampVoiceTimer(el: HTMLElement, since: number | null, nowMs = Date.now()): boolean {
  const text = formatVoiceTimer(since, nowMs)
  if (text === null || since === null) {
    el.removeAttribute(VTIMER_ATTR)
    if (el.textContent !== '') el.textContent = ''
    el.hidden = true
    return false
  }
  el.hidden = false
  el.setAttribute(VTIMER_ATTR, String(Math.floor(since)))
  if (el.textContent !== text) el.textContent = text
  ensureVoiceTimerTicker()
  return true
}
