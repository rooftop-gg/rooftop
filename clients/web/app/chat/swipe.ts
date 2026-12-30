/** Swipe gestures on phones. */
import { ATTACHMENT_ACCEPT } from '../../../../shared/protocol'
import { clampSwipeReplyOffset, shouldTriggerSwipeReply } from '../../../../shared/mobile-gestures'
import { navigationSwipe } from '../shell/navigation-swipe'
import { win } from '../../scene'
import { $ } from '../core'
import '../shell'
import { closeDm, conversation, followLink, mainView, setReply, stage } from '../index'
import type { TalkView } from './talk-view'

// ---- Mobile Swipe Gestures (Swipe-to-Reply) ----
function isInsideHorizontalScroller(target: Element | null): boolean {
  let el: Element | null = target
  while (el && el !== document.body) {
    if (el.matches('pre, code, input[type="range"], textarea, .linebar, .carousel, .audio-player')) return true
    if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 4) {
      const ov = getComputedStyle(el).overflowX
      if (ov === 'auto' || ov === 'scroll') return true
    }
    el = el.parentElement
  }
  return false
}

// 1. Swipe-to-Reply (left-swipe >= 56px, vertical drift under half of it, on any message line)
let swipeReplyLine: HTMLElement | null = null
let swipeReplyStartX = 0
let swipeReplyStartY = 0
let swipeReplyDx = 0
let swipeReplyDy = 0
let swipeReplyLock: 'none' | 'horizontal' | 'vertical' = 'none'
let swipeReplyBuzzed = false

function resetSwipeReply(): void {
  if (swipeReplyLine) {
    swipeReplyLine.style.transform = ''
    swipeReplyLine.classList.remove('swipe-replying', 'swipe-reply-ready')
    swipeReplyLine = null
  }
  swipeReplyDx = 0
  swipeReplyDy = 0
  swipeReplyLock = 'none'
  swipeReplyBuzzed = false
}

/** A line swept left is answered; Enter on a link or a card opens it. */
export function wireSwipe(view: TalkView): void {
  const { lines } = view
  lines.addEventListener('touchstart', (ev) => {
    if (ev.touches.length !== 1) { resetSwipeReply(); return }
    const target = ev.target as Element | null
    if (!target || isInsideHorizontalScroller(target)) return
    const line = target.closest<HTMLElement>('.lines > p[data-message]')
    if (!line || !line.dataset.message) return
    if (target.closest('a, button, input, textarea')) return
    const pt = ev.touches[0]!
    swipeReplyLine = line
    swipeReplyStartX = pt.clientX
    swipeReplyStartY = pt.clientY
    swipeReplyDx = 0
    swipeReplyDy = 0
    swipeReplyLock = 'none'
    swipeReplyBuzzed = false
  }, { passive: true })

  lines.addEventListener('touchmove', (ev) => {
    if (!swipeReplyLine || ev.touches.length !== 1) return
    const pt = ev.touches[0]!
    swipeReplyDx = pt.clientX - swipeReplyStartX
    swipeReplyDy = pt.clientY - swipeReplyStartY
    if (swipeReplyLock === 'none') {
      if (Math.abs(swipeReplyDy) >= 24 || (Math.abs(swipeReplyDy) > 10 && Math.abs(swipeReplyDy) > Math.abs(swipeReplyDx))) {
        swipeReplyLock = 'vertical'
        return
      }
      if (swipeReplyDx < -12 && Math.abs(swipeReplyDx) > Math.abs(swipeReplyDy)) {
        swipeReplyLock = 'horizontal'
        swipeReplyLine.classList.add('swipe-replying')
      } else {
        return
      }
    }
    if (swipeReplyLock !== 'horizontal') return
    // Only claim a horizontal reply. Keep native scrolling, pinch and double-tap otherwise.
    if (ev.cancelable) ev.preventDefault()
    const offset = clampSwipeReplyOffset(swipeReplyDx)
    swipeReplyLine.style.transform = offset < 0 ? `translateX(${offset}px)` : ''
    const ready = shouldTriggerSwipeReply(swipeReplyDx, swipeReplyDy)
    swipeReplyLine.classList.toggle('swipe-reply-ready', ready)
    if (ready && !swipeReplyBuzzed) {
      swipeReplyBuzzed = true
      navigator.vibrate?.(10)
    }
  }, { passive: false })

  const finishSwipeReply = (cancelled: boolean): void => {
    if (!swipeReplyLine) return
    const line = swipeReplyLine
    const trigger = !cancelled && swipeReplyLock === 'horizontal' && shouldTriggerSwipeReply(swipeReplyDx, swipeReplyDy)
    resetSwipeReply()
    if (trigger) {
      const msgId = Number(line.dataset.message)
      if (Number.isFinite(msgId) && msgId > 0) {
        setReply(view, msgId)
      }
    }
  }
  lines.addEventListener('touchend', () => finishSwipeReply(false), { passive: true })
  lines.addEventListener('touchcancel', () => finishSwipeReply(true), { passive: true })

  lines.addEventListener('keydown', (event) => {
    const ke = event as KeyboardEvent
    if (ke.key !== 'Enter' && ke.key !== ' ') return
    const target = ke.target as Element
    const link = target.closest<HTMLElement>('a.invitecard-go[data-href], a.msglink[data-href]')
    if (link) {
      ke.preventDefault()
      void followLink(link.dataset.href!)
      return
    }
    const card = target.closest<HTMLElement>('.linkcard[data-link-href]')
    if (card && target === card) {
      ke.preventDefault()
      void followLink(card.dataset.linkHref!)
    }
  })
}
wireSwipe(mainView)

// Return to the list without affecting calls: left gestures remain available for replies.
navigationSwipe($('#talk'), target => {
  if (!win.classList.contains('compact') || win.classList.contains('mobile-tile-fs')) return
  if (target.closest('a, button, input, textarea, select, video, [contenteditable], #say, #dminfo, .tile') || isInsideHorizontalScroller(target)) return
  const dm = conversation()
  if (dm) return dx => { if (dx > 0 && conversation() === dm && !getSelection()?.toString()) closeDm() }
  const back = $('#roomback')
  if (back.hidden) return
  return dx => { if (dx > 0 && !back.hidden && !getSelection()?.toString()) back.click() }
})

/** Files chosen go to the conversation they were chosen in. */
export function pickFiles(input: HTMLInputElement, accept: string, view: TalkView): void {
  const where = view.where()
  input.accept = accept
  input.value = ''
  input.multiple = true
  input.onchange = () => {
    stage(where, [...(input.files ?? [])])
    input.multiple = false
    if (!document.documentElement.classList.contains('phone')) view.say.field.focus()
  }
  input.click()
}
export const triggerAttachmentPick = (view: TalkView): void => pickFiles($<HTMLInputElement>('#attachment'), ATTACHMENT_ACCEPT, view)

